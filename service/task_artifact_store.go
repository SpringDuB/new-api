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

// StoredArtifactRef identifies a private object without persisting signed URLs.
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
	if task.Platform == constant.TaskPlatformVideoSpecials {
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
	response := PublicVideoTask{OpenAIVideo: task.ToOpenAIVideo()}
	if task.Status == model.TaskStatusFailure {
		response.Error = &relaydto.OpenAIVideoError{Code: "video_generation_failed", Message: "Video generation failed"}
	}
	if task.Status != model.TaskStatusSuccess {
		return response, nil
	}
	if task.Platform == constant.TaskPlatformVideoSpecials && !TaskUsesOSSDelivery(task) {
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

// ResolveTaskImageDelivery returns stored URLs keyed by the task's projected
// image artifacts. The download stays inside the host, as with video delivery.
var ResolveTaskImageDelivery func(context.Context, *model.Task) (map[string]string, error)

type PublicImageTask struct {
	ID     string         `json:"id"`
	TaskID string         `json:"task_id"`
	Status string         `json:"status"`
	Model  string         `json:"model"`
	Data   []TaskImageURL `json:"data,omitempty"`
}

type TaskImageURL struct {
	URL string `json:"url"`
}

func BuildPublicImageTask(ctx context.Context, task *model.Task) (PublicImageTask, error) {
	response := PublicImageTask{ID: task.TaskID, TaskID: task.TaskID, Status: string(task.Status), Model: task.Properties.OriginModelName}
	if task.Status != model.TaskStatusSuccess {
		return response, nil
	}
	if ResolveTaskImageDelivery == nil {
		return response, ErrTaskImageDelivery
	}
	urls, err := ResolveTaskImageDelivery(ctx, task)
	if err != nil || len(urls) == 0 {
		return response, ErrTaskImageDelivery
	}
	keys := make([]string, 0, len(urls))
	for key := range urls {
		keys = append(keys, key)
	}
	slices.Sort(keys)
	for _, key := range keys {
		response.Data = append(response.Data, TaskImageURL{URL: urls[key]})
	}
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
	if task == nil || task.ID <= 0 || task.Status != model.TaskStatusSuccess || task.PrivateData.ArtifactArchive != nil || ArchiveTaskArtifacts == nil {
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
		if !success {
			archive.Status = model.TaskArchiveFailed
			archive.RetryAt = archive.UpdatedAt + int64(15<<min(archive.Attempt-1, 6))
		}
		writeCtx, stop := context.WithTimeout(context.Background(), 10*time.Second)
		defer stop()
		if _, err := model.UpdateTaskArtifactArchive(writeCtx, task, archive); err != nil {
			logger.LogTaskArtifactFailure(writeCtx, task.TaskID, "archive_state", 0)
		}
	}()
	success = ArchiveTaskArtifacts(transfer, task, store) == nil
}

// GetTaskArtifactReadStore uses current credentials with the immutable storage
// identity recorded during archival. Disabling new writes leaves reads intact.
func GetTaskArtifactReadStore(task *model.Task, artifactKey string) (TaskArtifactStore, error) {
	config := system_setting.LoadTaskArtifactStoreConfig()
	var stored *model.TaskArchivedArtifact
	if task != nil && task.PrivateData.ArtifactArchive != nil && len(task.PrivateData.ArtifactArchive.Artifacts) > 0 {
		for i := range task.PrivateData.ArtifactArchive.Artifacts {
			artifact := &task.PrivateData.ArtifactArchive.Artifacts[i]
			if artifact.Key == artifactKey {
				stored = artifact
				break
			}
		}
		if stored == nil || stored.Backend != "oss" {
			return nil, errors.New("stored artifact is unavailable")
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
	key, err := reader.objectKey(task, artifactKey)
	if err != nil || stored != nil && stored.ObjectKey != key {
		return nil, errors.New("invalid stored artifact ownership")
	}
	reader.readOnly = true
	return reader, nil
}

// Interrupted workers cannot leave the dashboard displaying progress forever.
func TaskArtifactArchiveStatus(task *model.Task) string {
	archive := task.PrivateData.ArtifactArchive
	if archive == nil {
		return ""
	}
	if IsVideoTask(task.Action) && !task.PrivateData.ResultDiscarded && archive.Status == model.TaskArchivePending {
		return model.TaskArchivePending
	}
	staleAfter := int64((TaskArtifactTransferTimeout() + time.Minute) / time.Second)
	if (archive.Status == model.TaskArchivePending || archive.Status == model.TaskArchiveRunning) && time.Now().Unix()-archive.UpdatedAt > staleAfter {
		return model.TaskArchiveFailed
	}
	return archive.Status
}

type TaskArtifactURLProvider interface {
	SignedURL(context.Context, *model.Task, *StoredArtifactRef, string) (string, error)
}

func init() {
	_ = system_setting.LoadTaskArtifactStoreConfig()
}

// TaskArtifactOSSRequired remains true when OSS is selected but unavailable.
func TaskArtifactOSSRequired() bool {
	return system_setting.LoadTaskArtifactStoreConfig().Mode == system_setting.TaskArtifactStoreModeOSS
}

// TaskUsesOSSDelivery follows the configured mode for new results and preserves
// reads of private videos that have already been archived.
func TaskUsesOSSDelivery(task *model.Task) bool {
	if task.Platform == constant.TaskPlatformVideoSpecials && task.PrivateData.ArtifactArchive != nil &&
		slices.ContainsFunc(task.PrivateData.ArtifactArchive.Artifacts, func(artifact model.TaskArchivedArtifact) bool {
			return artifact.Type == "video" && artifact.Backend == "oss"
		}) {
		return true
	}
	return TaskArtifactOSSRequired()
}

// TaskUsesPublicVideoReceipt keeps private task metadata behind the gateway in either mode.
func TaskUsesPublicVideoReceipt(task *model.Task) bool {
	return task.Platform == constant.TaskPlatformVideoSpecials || TaskUsesOSSDelivery(task)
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
	if config.Mode == system_setting.TaskArtifactStoreModeOSS && system_setting.ValidateTaskArtifactStoreConfig(config) == nil {
		if store, err := newOSSArtifactStore(config, nil); err == nil {
			taskArtifactStore = store
		}
	}
	return taskArtifactStore
}
