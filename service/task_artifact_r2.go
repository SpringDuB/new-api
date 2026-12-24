package service

import (
	"context"
	"crypto/rand"
	"errors"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/QuantumNous/new-api/types"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/aws/signer/v4"
	"github.com/aws/smithy-go/encoding/httpbinding"
	"github.com/gin-gonic/gin"
)

var ErrR2Lifecycle = errors.New("R2 media lifecycle is missing or invalid")

type r2ArtifactStore struct {
	config   system_setting.R2ArtifactConfig
	auth     aws.Credentials
	client   *http.Client
	origin   string
	readOnly bool
}

func newR2ArtifactStore(config system_setting.R2ArtifactConfig, readOnly bool) (*r2ArtifactStore, error) {
	if err := config.Validate(); err != nil {
		return nil, err
	}
	id, secret, err := config.OpenCredentials()
	if err != nil {
		return nil, errors.New("R2 credentials unavailable")
	}
	return &r2ArtifactStore{
		config: config, readOnly: readOnly, origin: config.Origin(),
		auth:   aws.Credentials{AccessKeyID: id, SecretAccessKey: secret},
		client: &http.Client{Timeout: TaskArtifactTransferTimeout(), CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	}, nil
}

func (s *r2ArtifactStore) Enabled() bool { return !s.readOnly }

// Only the account's S3 API receives SigV4 requests. The media domain has
// read-only capabilities and never receives storage credentials.
func (s *r2ArtifactStore) request(ctx context.Context, method, key, mime string, body io.Reader, size int64) (*http.Response, error) {
	if s.readOnly && method != http.MethodHead {
		return nil, ErrTaskArtifactStoreDisabled
	}
	target := s.config.Endpoint() + "/" + s.config.Bucket + "/" + httpbinding.EscapePath(key, false)
	req, err := http.NewRequestWithContext(ctx, method, target, body)
	if err != nil {
		return nil, errors.New("invalid R2 request")
	}
	if method == http.MethodPut {
		req.ContentLength = size
		req.Header.Set("If-None-Match", "*")
		req.Header.Set("Content-Type", mime)
	}
	const hash = "UNSIGNED-PAYLOAD"
	req.Header.Set("X-Amz-Content-Sha256", hash)
	signer := v4.NewSigner(func(o *v4.SignerOptions) { o.DisableURIPathEscaping = true })
	if err := signer.SignHTTP(ctx, s.auth, req, hash, "s3", s.config.RegionName(), time.Now()); err != nil {
		return nil, errors.New("R2 request signing failed")
	}
	res, err := s.client.Do(req)
	if err != nil {
		return nil, errors.New("R2 transfer failed")
	}
	defer res.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
	return res, nil
}

func (s *r2ArtifactStore) Resolve(task *model.Task, artifactKey string) (*StoredArtifactRef, error) {
	key, err := artifactObjectKey(s.config.Prefix, task, artifactKey)
	if err != nil {
		return nil, err
	}
	if taskMediaExpiredAt(task, time.Now()) {
		return nil, ErrTaskMediaExpired
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	res, err := s.request(ctx, http.MethodHead, key, "", nil, 0)
	if err != nil {
		return nil, err
	}
	if res.StatusCode == http.StatusNotFound {
		return nil, nil
	}
	if res.StatusCode != http.StatusOK || res.ContentLength <= 0 {
		return nil, errors.New("R2 object lookup failed")
	}
	return s.reference(key, artifactKey, res.Header.Get("Content-Type"), res.ContentLength), nil
}

func (s *r2ArtifactStore) reference(key, artifactKey, mime string, size int64) *StoredArtifactRef {
	return &StoredArtifactRef{Backend: system_setting.TaskArtifactStoreModeR2, Endpoint: s.config.Endpoint(), Region: s.config.RegionName(),
		Bucket: s.config.Bucket, Prefix: s.config.Prefix, ObjectKey: key, ArtifactKey: artifactKey, MimeType: mime, Size: size}
}

func (s *r2ArtifactStore) Persist(ctx context.Context, task *model.Task, artifact types.TaskArtifact, content io.Reader) (*StoredArtifactRef, error) {
	if s.readOnly {
		return nil, ErrTaskArtifactStoreDisabled
	}
	key, err := artifactObjectKey(s.config.Prefix, task, artifact.Key)
	if err != nil {
		return nil, err
	}
	if taskMediaExpiredAt(task, time.Now()) {
		return nil, ErrTaskMediaExpired
	}
	file, size, err := spoolArtifact(content, s.config.MaxBytes)
	if err != nil {
		return nil, err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	mime := artifact.MimeType
	if mime == "" {
		mime = "application/octet-stream"
	}
	res, err := s.request(ctx, http.MethodPut, key, mime, io.LimitReader(file, size), size)
	if err != nil {
		return nil, err
	}
	switch res.StatusCode {
	case http.StatusOK:
		return s.reference(key, artifact.Key, mime, size), nil
	case http.StatusPreconditionFailed, http.StatusConflict:
		if ref, err := s.Resolve(task, artifact.Key); err == nil && ref != nil {
			return ref, nil
		}
	}
	return nil, errors.New("R2 object upload failed")
}

func (s *r2ArtifactStore) SignedURL(_ context.Context, task *model.Task, ref *StoredArtifactRef, method string) (string, error) {
	if ref == nil || ref.Backend != "r2" || ref.Endpoint != s.config.Endpoint() || ref.Bucket != s.config.Bucket || (method != http.MethodGet && method != http.MethodHead) {
		return "", errors.New("invalid R2 artifact")
	}
	key, err := artifactObjectKey(s.config.Prefix, task, ref.ArtifactKey)
	if err != nil || ref.ObjectKey != key {
		return "", errors.New("invalid stored artifact ownership")
	}
	if taskMediaExpiredAt(task, time.Now()) {
		return "", ErrTaskMediaExpired
	}
	return s.mediaURL(key), nil
}

// R2 native custom domains serve public bucket objects directly. The bucket's
// lifecycle policy controls how long generated media remains available.
func (s *r2ArtifactStore) mediaURL(key string) string {
	return s.origin + "/" + httpbinding.EscapePath(key, false)
}

func (s *r2ArtifactStore) Serve(c *gin.Context, task *model.Task, ref *StoredArtifactRef) error {
	return redirectTaskArtifact(c, s, task, ref)
}

func (s *r2ArtifactStore) Probe(ctx context.Context) error {
	token := rand.Text()
	key := s.config.Prefix + "/.connection-test/" + token
	res, err := s.request(ctx, http.MethodPut, key, "text/plain", strings.NewReader(token), int64(len(token)))
	if err != nil || res.StatusCode != http.StatusOK {
		return errors.New("R2 write test failed")
	}
	// Check the effective policy on a new object, without granting the API
	// account permission to change bucket rules.
	head, headErr := s.request(ctx, http.MethodHead, key, "", nil, 0)
	// Verify that the native custom domain can read the public test object.
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.mediaURL(key), nil)
	ok := false
	if err == nil {
		if reply, readErr := s.client.Do(req); readErr == nil {
			data, readErr := io.ReadAll(io.LimitReader(reply.Body, 128))
			reply.Body.Close()
			ok = readErr == nil && reply.StatusCode == http.StatusOK && string(data) == token
		}
	}
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	res, err = s.request(cleanup, http.MethodDelete, key, "", nil, 0)
	if err != nil || res.StatusCode != http.StatusNoContent {
		return errors.New("R2 cleanup test failed")
	}
	if !ok {
		return errors.New("R2 media domain test failed")
	}
	if headErr != nil || head.StatusCode != http.StatusOK {
		return errors.New("R2 metadata test failed")
	}
	// The S3 date can be rounded up to the next UTC midnight.
	uploaded, err := http.ParseTime(head.Header.Get("Last-Modified"))
	if err != nil {
		return ErrR2Lifecycle
	}
	_, value, _ := strings.Cut(head.Header.Get("X-Amz-Expiration"), `expiry-date="`)
	date, _, _ := strings.Cut(value, `"`)
	expires, err := http.ParseTime(date)
	expected := uploaded.Add(taskMediaRetention)
	if err != nil || expires.Before(expected.Add(-time.Second)) || !expires.Before(expected.Add(24*time.Hour)) {
		return ErrR2Lifecycle
	}
	return nil
}
