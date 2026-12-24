package system_setting

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/url"
	"os"
	"regexp"
	"strings"

	"github.com/QuantumNous/new-api/common"
)

type R2ArtifactConfig struct {
	AccountID      string `json:"account_id"`
	EndpointURL    string `json:"endpoint"`
	Region         string `json:"region"`
	MediaOriginURL string `json:"media_origin"`
	Bucket         string `json:"bucket"`
	Prefix         string `json:"prefix"`
	MaxBytes       int64  `json:"max_bytes"`
	Credentials    string `json:"credentials,omitempty"`
}

var r2Account = regexp.MustCompile(`^[0-9a-f]{32}$`)
var r2Prefix = regexp.MustCompile(`^[a-zA-Z0-9_-]+(/[a-zA-Z0-9_-]+)*$`)
var mediaOrigin = regexp.MustCompile(`^https://([a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$`)

func (r R2ArtifactConfig) Endpoint() string {
	if endpoint := strings.TrimRight(strings.TrimSpace(r.EndpointURL), "/"); endpoint != "" {
		return endpoint
	}
	if accountID := strings.TrimSpace(r.AccountID); accountID != "" {
		return "https://" + accountID + ".r2.cloudflarestorage.com"
	}
	return ""
}

// R2AccountIDFromEndpoint extracts an account ID from Cloudflare's standard
// S3 endpoint. Custom S3-compatible endpoints do not have an account ID in
// their hostname and can leave AccountID empty.
func R2AccountIDFromEndpoint(endpoint string) string {
	parsed, err := url.Parse(strings.TrimRight(strings.TrimSpace(endpoint), "/"))
	if err != nil {
		return ""
	}
	host := strings.ToLower(parsed.Hostname())
	const suffix = ".r2.cloudflarestorage.com"
	if !strings.HasSuffix(host, suffix) {
		return ""
	}
	accountID := strings.TrimSuffix(host, suffix)
	if !r2Account.MatchString(accountID) {
		return ""
	}
	return accountID
}

func (r R2ArtifactConfig) RegionName() string {
	if region := strings.TrimSpace(r.Region); region != "" {
		return region
	}
	return "auto"
}

func (r R2ArtifactConfig) Origin() string {
	if origin := strings.TrimRight(strings.TrimSpace(r.MediaOriginURL), "/"); origin != "" {
		return origin
	}
	return MediaOrigin()
}

// The environment value remains the fallback for older profiles. A saved R2
// profile may override it with the custom media origin configured by an admin.
func MediaOrigin() string {
	return strings.TrimRight(common.GetEnvOrDefaultString("STOLAS_MEDIA_ORIGIN", "https://media.stolas.cc"), "/")
}

func (r R2ArtifactConfig) Validate() error {
	if (r.AccountID != "" && !r2Account.MatchString(r.AccountID)) || !taskArtifactStoreBucketPattern.MatchString(r.Bucket) ||
		strings.Contains(r.Bucket, ".") || r.Bucket == "stolas-canvas" ||
		len(r.Prefix) > 512 || !r2Prefix.MatchString(r.Prefix) ||
		r.MaxBytes < 1 || r.MaxBytes > 4<<30 || r.Credentials == "" {
		return errors.New("invalid R2 storage profile")
	}
	endpoint := r.Endpoint()
	parsedEndpoint, err := url.Parse(endpoint)
	if err != nil || parsedEndpoint.Host == "" || parsedEndpoint.User != nil || parsedEndpoint.Opaque != "" ||
		parsedEndpoint.Scheme != "https" || (parsedEndpoint.Path != "" && parsedEndpoint.Path != "/") ||
		parsedEndpoint.RawQuery != "" || parsedEndpoint.ForceQuery || parsedEndpoint.Fragment != "" {
		return errors.New("invalid R2 endpoint")
	}
	if !taskArtifactStoreRegionPattern.MatchString(r.RegionName()) {
		return errors.New("invalid R2 region")
	}
	origin := r.Origin()
	u, err := url.Parse(origin)
	if err != nil || !mediaOrigin.MatchString(origin) || strings.HasSuffix(u.Host, ".r2.dev") || strings.HasSuffix(u.Host, ".cloudflarestorage.com") {
		return errors.New("invalid R2 media origin")
	}
	return nil
}

// Derive a purpose-specific key and bind encrypted credentials to their
// account endpoint and bucket.
func (r R2ArtifactConfig) credentialCipher() (cipher.AEAD, error) {
	if os.Getenv("CRYPTO_SECRET") == "" || common.CryptoSecret == "" {
		return nil, errors.New("R2 requires a persistent CRYPTO_SECRET")
	}
	key, err := hkdf.Key(sha256.New, []byte(common.CryptoSecret), nil, "task-artifact-r2-v1", 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func (r R2ArtifactConfig) credentialBinding() []byte {
	if accountID := strings.TrimSpace(r.AccountID); accountID != "" {
		return []byte(accountID + "/" + r.Bucket)
	}
	return []byte(r.Endpoint() + "/" + r.Bucket)
}

func (r *R2ArtifactConfig) SetCredentials(id, secret string) error {
	if !r2Account.MatchString(id) || len(secret) != 64 || strings.ContainsAny(secret, "\x00\r\n ") {
		return errors.New("invalid R2 credentials")
	}
	aead, err := r.credentialCipher()
	if err != nil {
		return err
	}
	data := aead.Seal(nil, nil, []byte(id+":"+secret), r.credentialBinding())
	r.Credentials = base64.RawStdEncoding.EncodeToString(data)
	return nil
}

func (r R2ArtifactConfig) OpenCredentials() (string, string, error) {
	aead, err := r.credentialCipher()
	if err != nil {
		return "", "", err
	}
	raw, err := base64.RawStdEncoding.DecodeString(r.Credentials)
	if err != nil {
		return "", "", err
	}
	data, err := aead.Open(nil, nil, raw, r.credentialBinding())
	if err != nil {
		return "", "", err
	}
	id, secret, ok := strings.Cut(string(data), ":")
	if !ok {
		return "", "", errors.New("invalid R2 credentials")
	}
	return id, secret, nil
}
