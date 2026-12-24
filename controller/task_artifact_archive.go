package controller

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	relaychannel "github.com/QuantumNous/new-api/relay/channel"
	"github.com/QuantumNous/new-api/service"
	"golang.org/x/sync/singleflight"
)

var taskArtifactArchives singleflight.Group

func init() {
	service.ResolveTaskImageDelivery = resolveTaskImageDelivery
	service.ResolveTaskArtifactURL = resolveTaskArtifactURL
	service.ArchiveTaskArtifacts = func(ctx context.Context, task *model.Task, store service.TaskArtifactStore) error {
		artifacts, err := taskStorageArtifacts(task)
		if err != nil {
			return err
		}
		var failures []error
		archive := *task.PrivateData.ArtifactArchive
		archive.Artifacts = make([]model.TaskArchivedArtifact, len(artifacts))
		for i, artifact := range artifacts {
			archive.Artifacts[i] = taskArchivedArtifact(artifact, nil)
		}
		defer func() { task.PrivateData.ArtifactArchive = &archive }()
		for i, artifact := range artifacts {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if artifact.Type != "video" && artifact.Type != "image" && artifact.Type != "audio" {
				continue
			}
			var ref *service.StoredArtifactRef
			if artifact.Type == "video" {
				delivery, deliveryErr := taskVideoDelivery(ctx, task, artifact, store)
				ref, err = delivery.Ref, deliveryErr
			} else {
				ref, err = archiveTaskArtifact(ctx, task, artifact, store)
			}
			if err != nil || ref == nil {
				logger.LogTaskArtifactFailure(ctx, task.TaskID, "storage", 0)
				failures = append(failures, errors.New("artifact archival failed"))
				continue
			}
			archive.Artifacts[i] = taskArchivedArtifact(artifact, ref)
			for i := range task.PrivateData.ImageArtifacts {
				if task.PrivateData.ImageArtifacts[i].Key == artifact.Key {
					task.PrivateData.ImageArtifacts[i].Stored = true
				}
			}
			// Publish completed siblings while the next transfer is in progress.
			// The caller owns the final write and video workers own their leases.
			if i+1 < len(artifacts) && task.ID > 0 && task.Status == model.TaskStatusSuccess &&
				archive.Status == model.TaskArchiveRunning && archive.Attempt == 0 {
				progress := archive
				progress.Artifacts = slices.Clone(archive.Artifacts)
				if _, err := model.UpdateTaskArtifactArchive(ctx, task, progress); err != nil {
					logger.LogTaskArtifactFailure(ctx, task.TaskID, "archive_state", 0)
				}
			}
		}
		return errors.Join(failures...)
	}
}

func resolveTaskImageDelivery(ctx context.Context, task *model.Task) (service.TaskImages, error) {
	artifacts, err := taskStorageArtifacts(task)
	if err != nil {
		return nil, errImageDelivery
	}
	var images service.TaskImages
	// A native immediate result has no snapshot to query later. Keep the
	// original slots, including failures, before compacting the public URLs.
	var archive *model.TaskArtifactArchive
	if task.PrivateData.ResultDiscarded && model.IsImageTaskAction(task.Action) && len(artifacts) > 0 &&
		!slices.ContainsFunc(artifacts, func(a relaychannel.TaskArtifact) bool { return a.Type != "image" }) {
		archive = &model.TaskArtifactArchive{Status: model.TaskArchiveCompleted, UpdatedAt: time.Now().Unix()}
	}
	for _, artifact := range artifacts {
		if artifact.Type != "image" {
			continue
		}
		url, ref, err := signedTaskMedia(ctx, task, artifact)
		if archive != nil {
			archive.Artifacts = append(archive.Artifacts, taskArchivedArtifact(artifact, ref))
			if ref == nil {
				archive.Status = model.TaskArchiveFailed
			}
		}
		if err != nil || url == "" {
			continue
		}
		images = append(images, service.TaskImageURL{Key: artifact.Key, URL: url})
	}
	if archive != nil {
		task.PrivateData.ArtifactArchive = archive
	}
	if len(images) == 0 {
		return nil, errImageDelivery
	}
	return images, nil
}

func resolveTaskArtifactURL(ctx context.Context, task *model.Task, artifact relaychannel.TaskArtifact) (string, error) {
	url, _, err := signedTaskMedia(ctx, task, artifact)
	return url, err
}

func signedTaskMedia(ctx context.Context, task *model.Task, artifact relaychannel.TaskArtifact) (string, *service.StoredArtifactRef, error) {
	store, ref, err := storedTaskMedia(ctx, task, artifact)
	if err != nil {
		return "", nil, err
	}
	signer, ok := store.(service.TaskArtifactURLProvider)
	if !ok {
		return "", ref, errors.New("artifact store cannot sign delivery URLs")
	}
	url, err := signer.SignedURL(ctx, task, ref, http.MethodGet)
	return url, ref, err
}

func storedTaskMedia(ctx context.Context, task *model.Task, artifact relaychannel.TaskArtifact) (service.TaskArtifactStore, *service.StoredArtifactRef, error) {
	if service.TaskMediaExpired(task) {
		return nil, nil, service.ErrTaskMediaExpired
	}
	store, err := service.GetTaskArtifactReadStore(task, artifact.Key)
	if err == nil {
		ref, lookupErr := store.Resolve(task, artifact.Key)
		if lookupErr == nil && ref != nil {
			return store, ref, nil
		}
	}
	store = service.GetTaskArtifactStore()
	ref, err := archiveTaskArtifact(ctx, task, artifact, store)
	if err != nil || ref == nil {
		return nil, nil, errors.New("stored media unavailable")
	}
	return store, ref, nil
}

func taskArchivedArtifact(artifact relaychannel.TaskArtifact, ref *service.StoredArtifactRef) model.TaskArchivedArtifact {
	stored := model.TaskArchivedArtifact{Key: artifact.Key, Type: artifact.Type, MimeType: artifact.MimeType}
	if ref != nil {
		if ref.MimeType != "" {
			stored.MimeType = ref.MimeType
		}
		stored.Backend, stored.Endpoint, stored.Region = ref.Backend, ref.Endpoint, ref.Region
		stored.Bucket, stored.Prefix, stored.ObjectKey = ref.Bucket, ref.Prefix, ref.ObjectKey
		stored.Size = ref.Size
	}
	return stored
}

// Recover objects written before a worker saved its final manifest. Only
// inspect storage for known result keys, never re-fetch upstream on preview.
func archivedTaskArtifacts(ctx context.Context, task *model.Task) ([]relaychannel.TaskArtifact, error) {
	archive := *task.PrivateData.ArtifactArchive
	if archive.Status == model.TaskArchivePending || archive.Status == model.TaskArchiveRunning {
		status := service.TaskArtifactArchiveStatus(task)
		if status == model.TaskArchiveFailed || status == model.TaskArchivePartial {
			archive.Status = model.TaskArchiveFailed
		}
	}
	legacy := len(archive.Artifacts) == 0
	terminal := archive.Status == model.TaskArchiveFailed || archive.Status == model.TaskArchiveCompleted
	var expected []relaychannel.TaskArtifact
	// A retained plugin result can be the only remaining list of output
	// keys. A missing or changed plugin must never hide a recorded object.
	if legacy || terminal && (len(task.PrivateData.ImageArtifacts) > len(archive.Artifacts) ||
		len(task.PrivateData.ImageArtifacts) == 0 && taskHasPluginExecution(task) && task.ResultRetrievable() && len(task.Data) > 0 &&
			slices.ContainsFunc(archive.Artifacts, func(item model.TaskArchivedArtifact) bool {
				return item.Type == "image" || item.Type == "audio"
			})) {
		var err error
		expected, err = taskStorageArtifacts(task)
		if err != nil && legacy {
			return nil, err
		}
	}
	if len(expected) > len(archive.Artifacts) {
		// A partial manifest may contain only the objects an older worker
		// finished. Use the original result order and retain every known identity.
		known := make(map[string]model.TaskArchivedArtifact, len(archive.Artifacts))
		for _, item := range archive.Artifacts {
			known[item.Key] = item
		}
		ordered := make([]model.TaskArchivedArtifact, 0, len(expected))
		for _, artifact := range expected {
			item, ok := known[artifact.Key]
			if !ok {
				item = taskArchivedArtifact(artifact, nil)
			}
			ordered = append(ordered, item)
			delete(known, artifact.Key)
		}
		// Ignore incompatible key sets from a newer plugin version.
		if len(known) == 0 {
			archive.Artifacts = ordered
		}
	}
	artifacts := make([]relaychannel.TaskArtifact, 0, len(archive.Artifacts))
	for _, artifact := range archive.Artifacts {
		artifacts = append(artifacts, relaychannel.TaskArtifact{Key: artifact.Key, Type: artifact.Type, MimeType: artifact.MimeType})
	}
	artifacts, err := validateProjectedTaskArtifacts(artifacts)
	if err != nil || len(artifacts) == 0 {
		return nil, err
	}
	if !legacy && archive.Status != model.TaskArchiveFailed &&
		(archive.Status != model.TaskArchiveCompleted || !slices.ContainsFunc(archive.Artifacts, func(item model.TaskArchivedArtifact) bool {
			return (item.Type == "image" || item.Type == "audio" && service.TaskUsesR2(task)) && !item.InObjectStore()
		})) {
		return artifacts, nil
	}
	archive.Artifacts = slices.Clone(archive.Artifacts)
	missing, recovered := false, false
	for i, artifact := range artifacts {
		item := archive.Artifacts[i]
		if item.InObjectStore() || item.Direct || artifact.Type == "file" {
			continue
		}
		if archive.Status == model.TaskArchiveFailed {
			// Completed legacy audio used the plugin content route. A failed
			// video job is retried by the video worker, which owns its lease.
			if artifact.Type == "video" {
				continue
			}
		} else if artifact.Type == "audio" && !service.TaskUsesR2(task) {
			continue
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		lookup := *task
		if !legacy {
			// Missing items have no recorded storage identity. Check the
			// current destination using the original owner, task and key.
			lookup.PrivateData.ArtifactArchive = nil
			if !service.TaskUsesR2(task) && archive.Status == model.TaskArchiveCompleted {
				lookup.PrivateData.ArtifactArchive = &model.TaskArtifactArchive{Status: model.TaskArchiveCompleted}
			}
		}
		store, lookupErr := service.GetTaskArtifactReadStore(&lookup, artifact.Key)
		if lookupErr != nil {
			missing = true
			continue
		}
		ref, lookupErr := store.Resolve(task, artifact.Key)
		if lookupErr != nil || ref == nil {
			missing = true
			continue
		}
		recovered = true
		archive.Artifacts[i] = taskArchivedArtifact(artifact, ref)
		artifacts[i].MimeType = archive.Artifacts[i].MimeType
		for j, image := range task.PrivateData.ImageArtifacts {
			if image.Key == artifact.Key {
				task.PrivateData.ImageArtifacts[j].Stored = true
				break
			}
		}
	}
	// The content request reloads the task. Persist verified siblings even
	// when another object could not be found in this pass.
	if recovered {
		if _, err := model.UpdateTaskArtifactArchive(ctx, task, archive); err != nil {
			return nil, err
		}
	}
	if archive.Status == model.TaskArchiveCompleted && missing {
		// A transient HEAD failure affects this preview only. Keep the
		// original completion state so the next read can check again.
		archive.Status = model.TaskArchiveFailed
		task.PrivateData.ArtifactArchive = &archive
	}
	return artifacts, nil
}

// A synchronous response still holds its result in memory even when the
// submission deliberately omitted it from the database. Only this storage
// projection can read that transient result; retrieval keeps its usual rules.
func taskStorageArtifacts(task *model.Task) ([]relaychannel.TaskArtifact, error) {
	if task != nil && task.PrivateData.ResultDiscarded && len(task.Data) > 0 {
		transient := *task
		transient.PrivateData.ResultDiscarded = false
		task = &transient
	}
	if task != nil && len(task.PrivateData.ImageArtifacts) > 0 {
		artifacts := make([]relaychannel.TaskArtifact, 0, len(task.PrivateData.ImageArtifacts))
		for _, image := range task.PrivateData.ImageArtifacts {
			artifacts = append(artifacts, imageLogArtifact(image))
		}
		return validateProjectedTaskArtifacts(artifacts)
	}
	return projectTaskArtifacts(task)
}

func archiveTaskArtifact(ctx context.Context, task *model.Task, artifact relaychannel.TaskArtifact, store service.TaskArtifactStore) (*service.StoredArtifactRef, error) {
	if service.TaskMediaExpired(task) {
		return nil, service.ErrTaskMediaExpired
	}
	identity := fmt.Sprintf("%d/%d/%s/%s", task.UserId, task.ID, task.TaskID, artifact.Key)
	value, err, _ := taskArtifactArchives.Do(identity, func() (any, error) {
		if !store.Enabled() {
			return nil, service.ErrTaskArtifactStoreDisabled
		}
		if ref, err := store.Resolve(task, artifact.Key); err != nil || ref != nil {
			return ref, err
		}
		bounded, cancel := context.WithTimeout(ctx, service.TaskArtifactTransferTimeout())
		defer cancel()
		release, err := service.AcquireTaskArtifactTransfer(bounded)
		if err != nil {
			return nil, err
		}
		defer release()
		var descriptor *relaychannel.TaskContentRequest
		for _, image := range task.PrivateData.ImageArtifacts {
			if image.Key != artifact.Key {
				continue
			}
			if strings.HasPrefix(image.SourceURL, "data:") {
				header, encoded, ok := strings.Cut(image.SourceURL, ",")
				mediaType, isDataURL := strings.CutPrefix(header, "data:")
				mediaType, isBase64 := strings.CutSuffix(mediaType, ";base64")
				if !ok || !isDataURL || !isBase64 || mediaType != image.MimeType {
					return nil, errors.New("invalid inline image artifact")
				}
				content := base64.NewDecoder(base64.StdEncoding, strings.NewReader(encoded))
				return store.Persist(bounded, task, artifact, content)
			}
			descriptor = &relaychannel.TaskContentRequest{URL: image.SourceURL, Method: http.MethodGet, Credentialless: true}
			break
		}
		if descriptor == nil {
			adaptor, err := initTaskArtifactAdaptor(task)
			if err != nil {
				return nil, err
			}
			provider, ok := adaptor.(relaychannel.TaskContentRequestProvider)
			if !ok {
				return nil, errTaskArtifactPluginUnavailable
			}
			descriptor, err = provider.BuildContentRequest(bounded, task, artifact.Key, relaychannel.TaskArtifactClientRequest{Method: http.MethodGet})
			if err != nil {
				return nil, err
			}
		}
		return persistTaskMedia(bounded, task, artifact, store, descriptor)
	})
	if err != nil {
		return nil, err
	}
	ref, _ := value.(*service.StoredArtifactRef)
	return ref, nil
}
