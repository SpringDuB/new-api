package service

import (
	"bytes"
	"context"
	"errors"
	"io"
	"slices"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	relaydto "github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/QuantumNous/new-api/types"
	"github.com/bytedance/gopkg/util/gopool"
	"github.com/gin-gonic/gin"
)

// StoredArtifactRef identifies a stored object without persisting delivery URLs.
type StoredArtifactRef struct {
	Backend     string
	Endpoint    string
	Region      string
	Bucket      string
	Prefix      string
	ObjectKey   string
	MimeType    string
	Size        int64
	ArtifactKey string
}

// TaskArtifactStore is the persistence boundary for generated artifact bytes.
// types.TaskArtifact is re-exported by relay/channel as channel.TaskArtifact.
type TaskArtifactStore interface {
	Enabled() bool
	Resolve(task *model.Task, artifactKey string) (*StoredArtifactRef, error)
	Persist(ctx context.Context, task *model.Task, artifact types.TaskArtifact, content io.Reader) (*StoredArtifactRef, error)
	Serve(c *gin.Context, task *model.Task, ref *StoredArtifactRef) error
}

var ErrTaskArtifactStoreDisabled = errors.New("task artifact store is disabled")

var ErrTaskMediaExpired = errors.New("task media expired")

const taskMediaRetention = 15 * 24 * time.Hour

// Retention starts at completion, never at the last download or repair.
// Older successful tasks may only have a submission timestamp. Synchronous
// images can be signed before insertion and have no timestamps yet.
func mediaRetentionDeadline(task *model.Task) time.Time {
	if task == nil {
		return time.Time{}
	}
	start := task.FinishTime
	if start <= 0 && task.Status == model.TaskStatusSuccess {
		start = max(task.SubmitTime, task.CreatedAt)
	}
	if start <= 0 {
		return time.Time{}
	}
	return time.Unix(start, 0).Add(taskMediaRetention)
}

func taskMediaExpiredAt(task *model.Task, now time.Time) bool {
	deadline := mediaRetentionDeadline(task)
	return !deadline.IsZero() && !now.Before(deadline)
}

func TaskUsesR2(task *model.Task) bool {
	if task != nil {
		if archive := task.PrivateData.ArtifactArchive; archive != nil {
			if archive.Status == model.TaskArchiveExpired {
				return true
			}
			// Completed archives without a manifest predate R2. Changing the
			// writer must not shorten retention on historical OSS objects.
			hasOSS := false
			for _, item := range archive.Artifacts {
				switch item.Backend {
				case system_setting.TaskArtifactStoreModeR2:
					return true
				case system_setting.TaskArtifactStoreModeOSS:
					hasOSS = true
				}
			}
			if hasOSS || archive.Status == model.TaskArchiveCompleted {
				return false
			}
		}
	}
	return system_setting.LoadTaskArtifactStoreConfig().Mode == system_setting.TaskArtifactStoreModeR2
}

func TaskMediaDeadline(task *model.Task) time.Time {
	if !TaskUsesR2(task) {
		return time.Time{}
	}
	return mediaRetentionDeadline(task)
}

func TaskMediaExpired(task *model.Task) bool {
	if task == nil || task.Status != model.TaskStatusSuccess {
		return false
	}
	if a := task.PrivateData.ArtifactArchive; a != nil && a.Status == model.TaskArchiveExpired {
		return true
	}
	if !taskMediaExpiredAt(task, time.Now()) {
		return false
	}
	media := IsGeneratedMediaTask(task.Action) || task.Action == constant.TaskActionAudioGeneration || len(task.PrivateData.ImageArtifacts) > 0
	if a := task.PrivateData.ArtifactArchive; a != nil {
		media = media || slices.ContainsFunc(a.Artifacts, func(item model.TaskArchivedArtifact) bool {
			return item.Type == "image" || item.Type == "video" || item.Type == "audio"
		})
	}
	return media && TaskUsesR2(task)
}

var ErrTaskVideoDelivery = errors.New("video delivery failed")
var ErrTaskImageDelivery = errors.New("image delivery failed")

type disabledArtifactStore struct{}

func (disabledArtifactStore) Enabled() bool {
	return false
}

func (disabledArtifactStore) Resolve(*model.Task, string) (*StoredArtifactRef, error) {
	return nil, nil
}

func (disabledArtifactStore) Persist(context.Context, *model.Task, types.TaskArtifact, io.Reader) (*StoredArtifactRef, error) {
	return nil, ErrTaskArtifactStoreDisabled
}

func (disabledArtifactStore) Serve(*gin.Context, *model.Task, *StoredArtifactRef) error {
	return ErrTaskArtifactStoreDisabled
}

var taskArtifactStore TaskArtifactStore = &disabledArtifactStore{}

var taskArtifactStoreMutex sync.Mutex
var taskArtifactStoreConfig system_setting.TaskArtifactStoreConfig

// The host registers its media downloader without a service -> controller
// dependency. Archival runs after durable completion and never affects quota.
var ArchiveTaskArtifacts func(context.Context, *model.Task, TaskArtifactStore) error

// ResolveTaskVideoDelivery is registered by the host media downloader. Keys are
// artifact identities; source URLs are replaced only in public presentation.
var ResolveTaskVideoDelivery func(context.Context, *model.Task) (map[string]TaskVideoDelivery, error)

type TaskVideoDelivery struct {
	URL        string
	SourceURLs []string
	Store      TaskArtifactStore
	Ref        *StoredArtifactRef
}

// PublicURL keeps approved Ark TOS links visible on routes that expose upstream URLs.
func (delivery TaskVideoDelivery) PublicURL(task *model.Task) string {
	if task.Platform == constant.TaskPlatformVideoSpecials || delivery.Ref != nil && delivery.Ref.Backend == "r2" {
		return delivery.URL
	}
	for _, source := range delivery.SourceURLs {
		if IsVolcengineArkSourceURL(source) {
			return source
		}
	}
	return delivery.URL
}

func (d TaskVideoDelivery) Serve(c *gin.Context, task *model.Task) error {
	if d.Ref == nil {
		return ErrTaskVideoDelivery
	}
	return d.Store.Serve(c, task, d.Ref)
}

func PrimaryTaskVideoKey(deliveries map[string]TaskVideoDelivery) string {
	if _, ok := deliveries["video"]; ok {
		return "video"
	}
	key := ""
	for candidate := range deliveries {
		if key == "" || candidate < key {
			key = candidate
		}
	}
	return key
}

func IsGeneratedMediaTask(action string) bool {
	return model.IsImageTaskAction(action) || IsVideoTask(action)
}

func IsVideoTask(action string) bool {
	return slices.Contains(constant.VideoTaskActions, action)
}

type PublicVideoTask struct {
	*relaydto.OpenAIVideo
	URL    string            `json:"url,omitempty"`
	Videos map[string]string `json:"videos,omitempty"`
}

func BuildPublicVideoTask(ctx context.Context, task *model.Task) (PublicVideoTask, error) {
	return buildPublicVideoTask(ctx, nil, task)
}

func VideoTaskReceipt(c *gin.Context, task *model.Task) (PublicVideoTask, error) {
	return buildPublicVideoTask(c.Request.Context(), c, task)
}

func buildPublicVideoTask(ctx context.Context, c *gin.Context, task *model.Task) (PublicVideoTask, error) {
	response := PublicVideoTask{OpenAIVideo: task.ToOpenAIVideo()}
	if task.Status == model.TaskStatusFailure {
		response.Error, response.RequestID = MediaReceiptError(c, task, "video_generation_failed")
	}
	if task.Status != model.TaskStatusSuccess || TaskMediaExpired(task) {
		return response, nil
	}
	if task.Platform == constant.TaskPlatformVideoSpecials && !TaskUsesStoredDelivery(task) {
		// Clients get the video through the authenticated content endpoint.
		return response, nil
	}
	if ResolveTaskVideoDelivery == nil {
		return response, ErrTaskVideoDelivery
	}
	deliveries, err := ResolveTaskVideoDelivery(ctx, task)
	primary := PrimaryTaskVideoKey(deliveries)
	if err != nil || primary == "" {
		return response, ErrTaskVideoDelivery
	}
	response.URL = deliveries[primary].PublicURL(task)
	if len(deliveries) > 1 {
		response.Videos = make(map[string]string, len(deliveries))
		for key, delivery := range deliveries {
			response.Videos[key] = delivery.PublicURL(task)
		}
	}
	return response, nil
}

// Preserve the provider's order in receipts, including image-10 and later.
var ResolveTaskImageDelivery func(context.Context, *model.Task) (TaskImages, error)

// ResolveTaskArtifactURL signs an individual image or audio track selected
// from the validated projection. A failed sibling cannot block its delivery.
var ResolveTaskArtifactURL func(context.Context, *model.Task, types.TaskArtifact) (string, error)

type PublicImageTask struct {
	ImageErrors []ImageItemError     `json:"image_errors,omitempty"`
	RequestID   string               `json:"request_id,omitempty"`
	Error       *relaydto.MediaError `json:"error,omitempty"`
	ID          string               `json:"id"`
	TaskID      string               `json:"task_id"`
	Status      string               `json:"status"`
	Model       string               `json:"model"`
	Data        TaskImages           `json:"data,omitempty"`
}

type TaskImages []TaskImageURL

type TaskImageURL struct {
	Key string `json:"-"`
	URL string `json:"url"`
}

func (images TaskImages) URLFor(key string) string {
	for _, image := range images {
		if image.Key == key {
			return image.URL
		}
	}
	return ""
}

func BuildPublicImageTask(ctx context.Context, task *model.Task) (PublicImageTask, error) {
	return buildPublicImageTask(ctx, nil, task)
}

func ImageTaskReceipt(c *gin.Context, task *model.Task) (PublicImageTask, error) {
	return buildPublicImageTask(c.Request.Context(), c, task)
}

func buildPublicImageTask(ctx context.Context, c *gin.Context, task *model.Task) (PublicImageTask, error) {
	response := PublicImageTask{ID: task.TaskID, TaskID: task.TaskID, Status: string(task.Status), Model: task.Properties.OriginModelName}
	response.Error, response.RequestID = MediaReceiptError(c, task, "image_generation_failed")
	if task.Status != model.TaskStatusSuccess || TaskMediaExpired(task) {
		return response, nil
	}
	if ResolveTaskImageDelivery == nil {
		return response, ErrTaskImageDelivery
	}
	urls, err := ResolveTaskImageDelivery(ctx, task)
	if err != nil || len(urls) == 0 {
		return response, ErrTaskImageDelivery
	}
	response.ImageErrors = PublicImageItemErrors(c, task.PrivateData.ImageItemFailures)
	response.Data = urls
	return response, nil
}

// Read the process-wide limit on first use, after startup loads .env.
var taskArtifactTransferSlots = sync.OnceValue(func() chan struct{} {
	const defaultConcurrency = 64
	limit := common.GetEnvOrDefault("TASK_ARTIFACT_TRANSFER_CONCURRENCY", defaultConcurrency)
	if limit < 1 {
		limit = defaultConcurrency
	}
	return make(chan struct{}, limit)
})

func TaskArtifactTransferConcurrency() int {
	return cap(taskArtifactTransferSlots())
}

var videoArchiveWake = make(chan struct{}, 1)

// Transient image jobs can hold unpersisted inline bytes. Bound their memory separately.
var taskArtifactArchiveQueue = make(chan struct{}, 8)
var taskArtifactArchiveJobs sync.Map

// TaskArtifactTransferTimeout bounds complete media transfers, including the
// download and OSS upload. Cross-region uploads can take several minutes.
func TaskArtifactTransferTimeout() time.Duration {
	seconds := common.GetEnvOrDefault("TASK_ARTIFACT_TRANSFER_TIMEOUT_SECONDS", 30*60)
	if seconds <= 0 || seconds > 24*60*60 {
		seconds = 30 * 60
	}
	return time.Duration(seconds) * time.Second
}

// AcquireTaskArtifactTransfer bounds media downloads and spooling for both
// request-driven delivery and background archival.
func AcquireTaskArtifactTransfer(ctx context.Context) (func(), error) {
	slots := taskArtifactTransferSlots()
	select {
	case slots <- struct{}{}:
		return func() { <-slots }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func ScheduleTaskArtifactArchive(task *model.Task) {
	if task == nil || task.ID <= 0 || task.Status != model.TaskStatusSuccess || task.PrivateData.ArtifactArchive != nil || ArchiveTaskArtifacts == nil || TaskMediaExpired(task) {
		return
	}
	store := GetTaskArtifactStore()
	if !store.Enabled() {
		return
	}
	if IsVideoTask(task.Action) && !task.PrivateData.ResultDiscarded {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_, err := model.UpdateTaskArtifactArchive(ctx, task, model.TaskArtifactArchive{Status: model.TaskArchivePending, UpdatedAt: time.Now().Unix()})
		if err != nil {
			logger.LogTaskArtifactFailure(ctx, task.TaskID, "archive_state", 0)
		}
		select {
		case videoArchiveWake <- struct{}{}:
		default:
		}
		return
	}
	if _, loaded := taskArtifactArchiveJobs.LoadOrStore(task.ID, struct{}{}); loaded {
		task.PrivateData.ArtifactArchive = &model.TaskArtifactArchive{Status: model.TaskArchivePending, UpdatedAt: time.Now().Unix()}
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	archive := model.TaskArtifactArchive{Status: model.TaskArchivePending, UpdatedAt: time.Now().Unix()}
	claimed, err := model.UpdateTaskArtifactArchive(ctx, task, archive)
	cancel()
	if err != nil || !claimed {
		taskArtifactArchiveJobs.Delete(task.ID)
		if err != nil {
			logger.LogTaskArtifactFailure(context.Background(), task.TaskID, "archive_state", 0)
		}
		return
	}
	task.PrivateData.ArtifactArchive = &archive
	select {
	case taskArtifactArchiveQueue <- struct{}{}:
	default:
		archive.Status = model.TaskArchiveFailed
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		_, _ = model.UpdateTaskArtifactArchive(ctx, task, archive)
		cancel()
		taskArtifactArchiveJobs.Delete(task.ID)
		logger.LogTaskArtifactFailure(context.Background(), task.TaskID, "archive_queue", 0)
		return
	}
	// Own transient media deliberately omitted from SQL. The response
	// observer can continue modifying its task after enqueueing this copy.
	snapshot := *task
	archiveSnapshot := archive
	snapshot.PrivateData.ArtifactArchive = &archiveSnapshot
	snapshot.Data = bytes.Clone(task.Data)
	snapshot.PrivateData.ImageArtifacts = append([]model.TaskImageArtifact(nil), task.PrivateData.ImageArtifacts...)
	archiveTask := ArchiveTaskArtifacts
	gopool.Go(func() {
		defer func() {
			<-taskArtifactArchiveQueue
			taskArtifactArchiveJobs.Delete(snapshot.ID)
		}()
		ctx, cancel := context.WithTimeout(context.Background(), TaskArtifactTransferTimeout())
		defer cancel()
		status := model.TaskArchiveFailed
		defer func() {
			if recover() != nil {
				status = model.TaskArchiveFailed
				logger.LogTaskArtifactFailure(context.Background(), snapshot.TaskID, "archive_worker", 0)
			}
			writeCtx, stop := context.WithTimeout(context.Background(), 10*time.Second)
			defer stop()
			finalArchive := *snapshot.PrivateData.ArtifactArchive
			finalArchive.Status, finalArchive.UpdatedAt = status, time.Now().Unix()
			if _, err := model.UpdateTaskArtifactArchive(writeCtx, &snapshot, finalArchive); err != nil {
				logger.LogTaskArtifactFailure(writeCtx, snapshot.TaskID, "archive_state", 0)
			}
		}()
		if _, err := model.UpdateTaskArtifactArchive(ctx, &snapshot, model.TaskArtifactArchive{Status: model.TaskArchiveRunning, UpdatedAt: time.Now().Unix()}); err != nil {
			return
		}
		if err := archiveTask(ctx, &snapshot, store); err == nil {
			status = model.TaskArchiveCompleted
		}
	})
}

// RunVideoArchiveWorker dispatches durable jobs from one scanner per instance.
// Reserve local capacity before claiming a row so queued tasks keep their full lease.
func RunVideoArchiveWorker(ctx context.Context) {
	running := make(chan struct{}, TaskArtifactTransferConcurrency())
	var transfers sync.WaitGroup
	defer transfers.Wait()
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		store := GetTaskArtifactStore()
		if store.Enabled() && ArchiveTaskArtifacts != nil {
			timeout := TaskArtifactTransferTimeout()
			lease := timeout + time.Minute
			ids, err := model.DueVideoArchiveIDs(ctx, time.Now(), lease)
			if err != nil {
				logger.LogTaskArtifactFailure(ctx, "", "archive_scan", 0)
			}
			processed := false
			for _, id := range ids {
				select {
				case running <- struct{}{}:
				case <-ctx.Done():
					return
				}
				task, err := model.ClaimVideoArchive(ctx, id, time.Now(), lease)
				if err != nil {
					<-running
					logger.LogTaskArtifactFailure(ctx, "", "archive_claim", 0)
					break
				}
				if task == nil {
					<-running
					continue
				}
				processed = true
				transfers.Go(func() {
					defer func() { <-running }()
					archiveClaimedVideo(ctx, task, store, timeout)
				})
			}
			if processed {
				continue
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-videoArchiveWake:
		case <-ticker.C:
		}
	}
}

func archiveClaimedVideo(ctx context.Context, task *model.Task, store TaskArtifactStore, timeout time.Duration) {
	transfer, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	ownership := *task.PrivateData.ArtifactArchive
	success := false
	defer func() {
		if recover() != nil {
			logger.LogTaskArtifactFailure(ctx, task.TaskID, "archive_worker", 0)
		}
		archive := *task.PrivateData.ArtifactArchive
		archive.Attempt, archive.UpdatedAt = ownership.Attempt, time.Now().Unix()
		archive.Status, archive.RetryAt = model.TaskArchiveCompleted, 0
		if ownership.Status == model.TaskArchiveExpired {
			archive.Status = model.TaskArchiveExpired
		} else if !success {
			archive.Status = model.TaskArchiveFailed
			archive.RetryAt = archive.UpdatedAt + int64(15<<min(archive.Attempt-1, 6))
		}
		writeCtx, stop := context.WithTimeout(context.Background(), 10*time.Second)
		defer stop()
		if _, err := model.UpdateTaskArtifactArchive(writeCtx, task, archive); err != nil {
			logger.LogTaskArtifactFailure(writeCtx, task.TaskID, "archive_state", 0)
		}
	}()
	if TaskMediaExpired(task) {
		ownership.Status = model.TaskArchiveExpired
		return
	}
	success = ArchiveTaskArtifacts(transfer, task, store) == nil
}

// GetTaskArtifactReadStore uses current credentials with the immutable storage
// identity recorded during archival. Disabling new writes leaves reads intact.
func GetTaskArtifactReadStore(task *model.Task, artifactKey string) (TaskArtifactStore, error) {
	if TaskMediaExpired(task) {
		return nil, ErrTaskMediaExpired
	}
	config := system_setting.LoadTaskArtifactStoreConfig()
	if config.Mode == system_setting.TaskArtifactStoreModeR2 && (task == nil || task.PrivateData.ArtifactArchive == nil ||
		len(task.PrivateData.ArtifactArchive.Artifacts) == 0 && task.PrivateData.ArtifactArchive.Status != model.TaskArchiveCompleted) {
		return newR2ArtifactStore(config.R2, true)
	}
	var stored *model.TaskArchivedArtifact
	if task != nil && task.PrivateData.ArtifactArchive != nil && len(task.PrivateData.ArtifactArchive.Artifacts) > 0 {
		for i := range task.PrivateData.ArtifactArchive.Artifacts {
			artifact := &task.PrivateData.ArtifactArchive.Artifacts[i]
			if artifact.Key == artifactKey {
				stored = artifact
				break
			}
		}
		if stored == nil || !stored.InObjectStore() {
			return nil, errors.New("stored artifact is unavailable")
		}
		if stored.Backend == system_setting.TaskArtifactStoreModeR2 {
			config.R2.Prefix = stored.Prefix
			key, err := artifactObjectKey(stored.Prefix, task, artifactKey)
			if err != nil || stored.ObjectKey != key || stored.Endpoint != config.R2.Endpoint() || stored.Bucket != config.R2.Bucket {
				return nil, errors.New("invalid stored artifact ownership")
			}
			return newR2ArtifactStore(config.R2, true)
		}
		config.OSSEndpoint, config.OSSRegion = stored.Endpoint, stored.Region
		config.OSSBucket, config.OSSPrefix = stored.Bucket, stored.Prefix
	}
	config.Mode = system_setting.TaskArtifactStoreModeOSS
	if err := system_setting.ValidateTaskArtifactStoreConfig(config); err != nil {
		return nil, errors.New("artifact read configuration is unavailable")
	}
	store, err := newOSSArtifactStore(config, nil)
	if err != nil {
		return nil, err
	}
	reader := store.(*ossArtifactStore)
	key, err := artifactObjectKey(config.OSSPrefix, task, artifactKey)
	if err != nil || stored != nil && stored.ObjectKey != key {
		return nil, errors.New("invalid stored artifact ownership")
	}
	reader.readOnly = true
	return reader, nil
}

// Interrupted workers cannot leave the dashboard displaying progress forever.
func TaskArtifactArchiveStatus(task *model.Task) string {
	if TaskMediaExpired(task) {
		return model.TaskArchiveExpired
	}
	archive := task.PrivateData.ArtifactArchive
	if archive == nil {
		return ""
	}
	if IsVideoTask(task.Action) && !task.PrivateData.ResultDiscarded && archive.Status == model.TaskArchivePending {
		return model.TaskArchivePending
	}
	staleAfter := int64((TaskArtifactTransferTimeout() + time.Minute) / time.Second)
	status := archive.Status
	if (status == model.TaskArchivePending || status == model.TaskArchiveRunning) && time.Now().Unix()-archive.UpdatedAt > staleAfter {
		status = model.TaskArchiveFailed
	}
	if status == model.TaskArchiveFailed && slices.ContainsFunc(archive.Artifacts, func(item model.TaskArchivedArtifact) bool {
		return item.InObjectStore() || item.Direct && item.Type == "video"
	}) {
		return model.TaskArchivePartial
	}
	return status
}

type TaskArtifactURLProvider interface {
	SignedURL(context.Context, *model.Task, *StoredArtifactRef, string) (string, error)
}

func init() {
	_ = system_setting.LoadTaskArtifactStoreConfig()
}

// Private delivery must remain required even if the selected store is unavailable.
func TaskArtifactStorageRequired() bool {
	mode := system_setting.LoadTaskArtifactStoreConfig().Mode
	return mode == system_setting.TaskArtifactStoreModeOSS || mode == system_setting.TaskArtifactStoreModeR2
}

// TaskUsesStoredDelivery follows the configured mode for new results and preserves
// reads of private videos that have already been archived.
func TaskUsesStoredDelivery(task *model.Task) bool {
	if archive := task.PrivateData.ArtifactArchive; archive != nil {
		if archive.Status == model.TaskArchiveExpired || slices.ContainsFunc(archive.Artifacts, func(artifact model.TaskArchivedArtifact) bool {
			return artifact.Backend == "r2" || task.Platform == constant.TaskPlatformVideoSpecials && artifact.Type == "video" && artifact.Backend == "oss"
		}) {
			return true
		}
	}
	return TaskArtifactStorageRequired()
}

// TaskUsesPublicVideoReceipt keeps private task metadata behind the gateway in either mode.
func TaskUsesPublicVideoReceipt(task *model.Task) bool {
	return task.Platform == constant.TaskPlatformVideoSpecials || TaskUsesStoredDelivery(task)
}

// GetTaskArtifactStore applies the current administrator storage configuration.
func GetTaskArtifactStore() TaskArtifactStore {
	config := system_setting.LoadTaskArtifactStoreConfig()
	taskArtifactStoreMutex.Lock()
	defer taskArtifactStoreMutex.Unlock()
	if config == taskArtifactStoreConfig {
		return taskArtifactStore
	}
	taskArtifactStoreConfig = config
	taskArtifactStore = &disabledArtifactStore{}
	if config.Mode == system_setting.TaskArtifactStoreModeR2 {
		if store, err := newR2ArtifactStore(config.R2, false); err == nil {
			taskArtifactStore = store
		}
	} else if config.Mode == system_setting.TaskArtifactStoreModeOSS && system_setting.ValidateTaskArtifactStoreConfig(config) == nil {
		if store, err := newOSSArtifactStore(config, nil); err == nil {
			taskArtifactStore = store
		}
	}
	return taskArtifactStore
}

// Test the submitted profile without changing the process-wide writer.
func ProbeTaskArtifactStore(ctx context.Context, config system_setting.TaskArtifactStoreConfig) error {
	if err := system_setting.ValidateTaskArtifactStoreConfig(config); err != nil {
		return err
	}
	switch config.Mode {
	case system_setting.TaskArtifactStoreModeR2:
		store, err := newR2ArtifactStore(config.R2, false)
		if err != nil {
			return err
		}
		return store.Probe(ctx)
	case system_setting.TaskArtifactStoreModeOSS:
		store, err := newOSSArtifactStore(config, nil)
		if err != nil {
			return err
		}
		return store.(*ossArtifactStore).Probe(ctx)
	default:
		return ErrTaskArtifactStoreDisabled
	}
}
