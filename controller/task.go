package controller

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/dto"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/relay"
	relaychannel "github.com/QuantumNous/new-api/relay/channel"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/types"
	"github.com/gin-gonic/gin"
)

type taskArtifactResponse struct {
	Key        string `json:"key"`
	Type       string `json:"type"`
	MimeType   string `json:"mime_type,omitempty"`
	ContentURL string `json:"content_url"`
}

var (
	taskArtifactKeyPattern           = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$`)
	errTaskArtifactPluginUnavailable = errors.New("task artifact plugin unavailable")
	errTaskArtifactPlugin            = errors.New("task artifact plugin error")
)

func GetTask(c *gin.Context) {
	task, exists, err := model.GetByTaskId(c.GetInt("id"), c.Param("key"))
	if err != nil {
		videoProxyError(c, http.StatusInternalServerError, "server_error", "Failed to query task")
		return
	}
	if !exists || task.IsSubmissionLog() {
		videoProxyError(c, http.StatusNotFound, "invalid_request_error", "Task not found")
		return
	}
	createdAt := task.CreatedAt
	if createdAt == 0 {
		createdAt = task.SubmitTime
	}
	failReason := task.FailReason
	platform := task.Platform
	if service.IsGeneratedMediaTask(task.Action) {
		platform = "media"
		failReason = ""
		if task.Status == model.TaskStatusFailure {
			failReason = "Media generation failed"
			if code := service.TaskMediaPolicyFailureCode(task); code != "" {
				failReason = i18n.MediaPolicyMessage(c, code)
			}
		}
	}
	if task.Status == model.TaskStatusSuccess && taskFailReasonIsLegacyResultURL(task.FailReason) {
		failReason = ""
	}
	c.JSON(http.StatusOK, gin.H{
		"task_id":     task.TaskID,
		"platform":    platform,
		"status":      task.Status,
		"progress":    task.Progress,
		"fail_reason": failReason,
		"created_at":  createdAt,
		"finished_at": task.FinishTime,
	})
}

func GetTaskArtifacts(c *gin.Context) {
	task, exists, err := model.GetByTaskId(c.GetInt("id"), c.Param("key"))
	if err != nil {
		writeTaskArtifactError(c, http.StatusInternalServerError, "artifact_internal_error", "Failed to query task")
		return
	}
	if !exists || task == nil {
		writeTaskArtifactError(c, http.StatusNotFound, "artifact_not_found", "Task or artifact not found")
		return
	}
	writeTaskArtifacts(c, task, false)
}

func GetDashboardTaskArtifacts(c *gin.Context) {
	task, exists, err := getTaskForArtifactRequest(c, c.Param("task_id"))
	if err != nil {
		writeTaskArtifactError(c, http.StatusInternalServerError, "artifact_internal_error", "Failed to query task")
		return
	}
	if !exists || task == nil {
		writeTaskArtifactError(c, http.StatusNotFound, "artifact_not_found", "Task or artifact not found")
		return
	}
	writeTaskArtifacts(c, task, true)
}

// GetDashboardTaskClientRequest shares the dashboard's owner/admin boundary.
// Artifact access signatures never authorize reading client request bodies.
func GetDashboardTaskClientRequest(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	if middleware.IsTaskArtifactAccess(c) {
		writeTaskArtifactError(c, http.StatusNotFound, "artifact_not_found", "Task or artifact not found")
		return
	}
	task, exists, err := getTaskForArtifactRequest(c, c.Param("task_id"))
	if err != nil {
		writeTaskArtifactError(c, http.StatusInternalServerError, "artifact_internal_error", "Failed to query task")
		return
	}
	if !exists || task == nil {
		writeTaskArtifactError(c, http.StatusNotFound, "artifact_not_found", "Task or artifact not found")
		return
	}
	common.ApiSuccess(c, gin.H{
		"recorded":  task.PrivateData.ClientRequest != nil,
		"snapshot":  task.PrivateData.ClientRequest,
		"max_bytes": service.MaxTaskClientRequestSnapshotBytes,
		"retention": "task_lifetime",
	})
}

func writeTaskArtifacts(c *gin.Context, task *model.Task, dashboard bool) {
	c.Header("Cache-Control", "private, no-store")
	if dashboard && task.Status == model.TaskStatusSuccess && (taskHasPluginExecution(task) || len(task.PrivateData.ImageArtifacts) > 0) {
		service.ScheduleTaskArtifactArchive(task)
	}
	archiveStatus := service.TaskArtifactArchiveStatus(task)
	var artifacts []relaychannel.TaskArtifact
	var err error
	if dashboard && archiveStatus == model.TaskArchiveCompleted {
		artifacts, err = archivedTaskArtifacts(c.Request.Context(), task)
	} else {
		artifacts, err = projectTaskArtifacts(task)
		if dashboard && task.PrivateData.ResultDiscarded {
			artifacts = hostImageTaskArtifacts(task)
		}
	}
	if err != nil {
		logger.LogTaskArtifactFailure(c.Request.Context(), task.TaskID, "projection", 0)
		writeTaskArtifactProjectionError(c, err)
		return
	}
	items := make([]taskArtifactResponse, 0, len(artifacts))
	var deliveries map[string]service.TaskVideoDelivery
	var images map[string]string
	if !dashboard && service.TaskUsesOSSDelivery(task) {
		deliveries, err = resolveTaskVideoDelivery(c.Request.Context(), task)
		if err != nil {
			writeTaskMediaProxyError(c, err)
			return
		}
		images, err = resolveTaskImageDelivery(c.Request.Context(), task)
		if err != nil {
			writeTaskArtifactError(c, http.StatusBadGateway, "image_delivery_failed", "Image delivery failed")
			return
		}
	}
	for _, artifact := range artifacts {
		var contentURL string
		if delivery, ok := deliveries[artifact.Key]; ok {
			contentURL = delivery.URL
		} else if url, ok := images[artifact.Key]; ok {
			contentURL = url
		} else {
			var buildErr error
			contentURL, buildErr = service.BuildTaskArtifactContentURL(task.TaskID, artifact.Key)
			if buildErr != nil {
				writeTaskArtifactError(c, http.StatusInternalServerError, "artifact_url_error", "Failed to build artifact content URL")
				return
			}
		}
		if dashboard && archiveStatus != "" && (artifact.Type == "image" || artifact.Type == "video") {
			stored := archiveStatus != model.TaskArchiveCompleted
			for _, archived := range task.PrivateData.ArtifactArchive.Artifacts {
				if archived.Key == artifact.Key {
					stored = archived.Backend != "" || !archived.Direct && archiveStatus != model.TaskArchiveCompleted
					break
				}
			}
			if stored {
				contentURL += "&archive=1"
			}
		}
		items = append(items, taskArtifactResponse{
			Key:        artifact.Key,
			Type:       artifact.Type,
			MimeType:   artifact.MimeType,
			ContentURL: contentURL,
		})
	}
	response := gin.H{"task_id": task.TaskID, "artifacts": items}
	if dashboard && task.Status == model.TaskStatusSuccess && task.Platform == constant.TaskPlatformSuno {
		response["legacy_audio_clips"] = legacySunoAudioClips(task.Data)
	}
	if legacyVideoAvailable(task) {
		if !dashboard && service.TaskUsesOSSDelivery(task) {
			response["legacy_content_url"] = deliveries["video"].URL
		} else {
			legacyContentURL, buildErr := service.BuildTaskArtifactContentURL(task.TaskID, "video")
			if buildErr != nil {
				writeTaskArtifactError(c, http.StatusInternalServerError, "artifact_url_error", "Failed to build artifact content URL")
				return
			}
			response["legacy_content_url"] = legacyContentURL
		}
	}
	if dashboard {
		response["archive_status"] = archiveStatus
		common.ApiSuccess(c, response)
		return
	}
	c.JSON(http.StatusOK, response)
}

// legacySunoAudioClips projects a pre-plugin Suno task's persisted snapshot
// into the clips the dashboard audio preview renders. Task lists no longer
// carry the snapshot, so the dashboard reads it here on demand. The snapshot
// is either a clip array or a JSON string holding one; only clips with an
// audio URL are kept and only preview fields are exposed.
func legacySunoAudioClips(data json.RawMessage) []map[string]any {
	clips := make([]map[string]any, 0)
	if len(data) == 0 {
		return clips
	}
	var items []map[string]any
	if err := common.Unmarshal(data, &items); err != nil {
		var encoded string
		if common.Unmarshal(data, &encoded) != nil || common.UnmarshalJsonStr(encoded, &items) != nil {
			return clips
		}
	}
	for _, item := range items {
		audioURL, _ := item["audio_url"].(string)
		if strings.TrimSpace(audioURL) == "" {
			continue
		}
		clip := map[string]any{"audio_url": audioURL}
		for _, key := range []string{"clip_id", "id", "title", "tags", "duration", "image_url", "image_large_url", "metadata"} {
			if value, ok := item[key]; ok {
				clip[key] = value
			}
		}
		clips = append(clips, clip)
	}
	return clips
}

func projectTaskArtifacts(task *model.Task) ([]relaychannel.TaskArtifact, error) {
	if task == nil || task.Status != model.TaskStatusSuccess || !task.ResultRetrievable() {
		return []relaychannel.TaskArtifact{}, nil
	}
	if len(task.PrivateData.ImageArtifacts) > 0 {
		return validateProjectedTaskArtifacts(hostImageTaskArtifacts(task))
	}
	if !taskHasPluginExecution(task) {
		return []relaychannel.TaskArtifact{}, nil
	}
	adaptor := relay.GetTaskAdaptor(task.Platform)
	if adaptor == nil {
		return nil, errTaskArtifactPluginUnavailable
	}
	provider, ok := adaptor.(relaychannel.TaskArtifactProvider)
	if !ok {
		return []relaychannel.TaskArtifact{}, nil
	}
	artifacts, err := provider.ListArtifacts(task)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", errTaskArtifactPlugin, err)
	}
	return validateProjectedTaskArtifacts(artifacts)
}

func hostImageTaskArtifacts(task *model.Task) []relaychannel.TaskArtifact {
	artifacts := make([]relaychannel.TaskArtifact, 0, len(task.PrivateData.ImageArtifacts))
	for _, image := range task.PrivateData.ImageArtifacts {
		if image.Stored || image.SourceURL != "" {
			artifacts = append(artifacts, imageLogArtifact(image))
		}
	}
	return artifacts
}

func validateProjectedTaskArtifacts(artifacts []relaychannel.TaskArtifact) ([]relaychannel.TaskArtifact, error) {
	if len(artifacts) > 64 {
		return nil, fmt.Errorf("%w: too many artifacts", errTaskArtifactPlugin)
	}
	seen := make(map[string]struct{}, len(artifacts))
	for i := range artifacts {
		if artifacts[i].Key != strings.TrimSpace(artifacts[i].Key) ||
			artifacts[i].Type != strings.TrimSpace(artifacts[i].Type) {
			return nil, fmt.Errorf("%w: invalid artifact identity", errTaskArtifactPlugin)
		}
		if !taskArtifactKeyPattern.MatchString(artifacts[i].Key) {
			return nil, fmt.Errorf("%w: invalid artifact key", errTaskArtifactPlugin)
		}
		if _, exists := seen[artifacts[i].Key]; exists {
			return nil, fmt.Errorf("%w: duplicate artifact key", errTaskArtifactPlugin)
		}
		seen[artifacts[i].Key] = struct{}{}
		switch artifacts[i].Type {
		case "video", "audio", "image", "file":
		default:
			return nil, fmt.Errorf("%w: invalid artifact type", errTaskArtifactPlugin)
		}
		if len(artifacts[i].MimeType) > 255 || strings.ContainsAny(artifacts[i].MimeType, "\r\n") {
			return nil, fmt.Errorf("%w: invalid artifact mime type", errTaskArtifactPlugin)
		}
	}
	return artifacts, nil
}

func initTaskArtifactAdaptor(task *model.Task) (relaychannel.TaskAdaptor, error) {
	if task == nil || !taskHasPluginExecution(task) {
		return nil, errTaskArtifactPluginUnavailable
	}
	channelModel, err := model.CacheGetChannel(task.ChannelId)
	if err != nil {
		return nil, fmt.Errorf("%w: channel unavailable", errTaskArtifactPluginUnavailable)
	}
	adaptor := relay.GetTaskAdaptor(task.Platform)
	if adaptor == nil {
		return nil, errTaskArtifactPluginUnavailable
	}
	pluginKey := task.PrivateData.Key
	if pluginKey == "" {
		pluginKey = channelModel.Key
	}
	baseURL := channelModel.GetBaseURL()
	if baseURL == "" {
		baseURL = constant.GetChannelBaseURL(channelModel.Type)
	}
	adaptor.Init(&relaycommon.RelayInfo{
		ChannelMeta: &relaycommon.ChannelMeta{
			ChannelType:     channelModel.Type,
			ChannelBaseUrl:  baseURL,
			ApiKey:          pluginKey,
			ChannelSetting:  channelModel.GetSetting(),
			HeadersOverride: channelModel.GetHeaderOverride(),
		},
	})
	return adaptor, nil
}

func taskHasPluginExecution(task *model.Task) bool {
	return task != nil &&
		task.PrivateData.Execution != nil &&
		task.PrivateData.Execution.TaskPlugin != nil &&
		strings.TrimSpace(task.PrivateData.Execution.TaskPlugin.Key) != ""
}

func legacyVideoAvailable(task *model.Task) bool {
	if task == nil || task.Status != model.TaskStatusSuccess ||
		taskHasPluginExecution(task) || task.Platform == constant.TaskPlatformSuno ||
		strings.TrimSpace(task.GetResultURL()) == "" {
		return false
	}
	return service.IsVideoTask(task.Action)
}

func getTaskForArtifactRequest(c *gin.Context, taskID string) (*model.Task, bool, error) {
	if strings.HasPrefix(taskID, "mjlog_") {
		public := middleware.IsTaskArtifactAccess(c)
		admin := c.GetInt("token_id") == 0 && c.GetInt("role") >= common.RoleAdminUser
		task, exists, err := model.GetMidjourneyImageLog(taskID, c.GetInt("id"), public || admin)
		if err != nil || !exists || task == nil {
			return task, exists, err
		}
		if public {
			owner, err := model.GetUserCache(task.UserId)
			if err != nil || owner == nil || owner.Status != common.UserStatusEnabled {
				return nil, false, err
			}
		}
		return task, true, nil
	}
	if middleware.IsTaskArtifactAccess(c) {
		task, exists, err := model.GetUniqueByOnlyTaskId(taskID)
		if err != nil || !exists || task == nil {
			return task, exists, err
		}
		owner, err := model.GetUserCache(task.UserId)
		if err != nil || owner == nil || owner.Status != common.UserStatusEnabled {
			return nil, false, err
		}
		return task, true, nil
	}
	if c.GetInt("token_id") == 0 && c.GetInt("role") >= common.RoleAdminUser {
		return model.GetByOnlyTaskId(taskID)
	}
	return model.GetByTaskId(c.GetInt("id"), taskID)
}

func writeTaskArtifactProjectionError(c *gin.Context, err error) {
	if errors.Is(err, errTaskArtifactPluginUnavailable) {
		writeTaskArtifactError(c, http.StatusServiceUnavailable, "artifact_plugin_unavailable", "Artifact preview plugin is unavailable")
		return
	}
	writeTaskArtifactError(c, http.StatusInternalServerError, "artifact_plugin_error", "Artifact preview plugin failed")
}

func writeTaskArtifactError(c *gin.Context, status int, code, message string) {
	c.Header("Cache-Control", "private, no-store")
	if middleware.IsTaskArtifactAccess(c) {
		status = http.StatusNotFound
		code = "artifact_not_found"
		message = "Task or artifact not found"
	}
	if strings.HasPrefix(c.Request.URL.Path, "/api/") {
		c.JSON(status, gin.H{"success": false, "code": code, "message": message})
		return
	}
	c.JSON(status, gin.H{
		"error": gin.H{
			"message": message,
			"type":    code,
			"code":    code,
		},
	})
}

func TaskArtifactContent(c *gin.Context) {
	task, exists, err := getTaskForArtifactRequest(c, c.Param("key"))
	if err != nil {
		writeTaskArtifactError(c, http.StatusInternalServerError, "artifact_internal_error", "Failed to query task")
		return
	}
	if !exists || task == nil {
		writeTaskArtifactError(c, http.StatusNotFound, "artifact_not_found", "Task or artifact not found")
		return
	}
	artifactKey := strings.TrimSpace(c.Param("artifact_key"))
	if c.Query("archive") == "1" {
		if !taskArtifactKeyPattern.MatchString(artifactKey) || task.Status != model.TaskStatusSuccess {
			writeTaskArtifactError(c, http.StatusNotFound, "artifact_not_found", "Task or artifact not found")
			return
		}
		status := service.TaskArtifactArchiveStatus(task)
		stored, direct := false, false
		if task.PrivateData.ArtifactArchive != nil {
			for _, artifact := range task.PrivateData.ArtifactArchive.Artifacts {
				if artifact.Key == artifactKey {
					stored, direct = artifact.Backend == "oss", artifact.Direct && artifact.Type == "video"
					break
				}
			}
		}
		if stored || status == model.TaskArchiveCompleted && !direct {
			if store, err := service.GetTaskArtifactReadStore(task, artifactKey); err == nil {
				if ref, err := store.Resolve(task, artifactKey); err == nil && ref != nil && store.Serve(c, task, ref) == nil {
					return
				}
			}
		}
		if !direct {
			if !stored && (status == model.TaskArchivePending || status == model.TaskArchiveRunning) {
				writeTaskArtifactError(c, http.StatusConflict, "artifact_archiving", "Artifacts are being archived")
				return
			}
			writeTaskArtifactError(c, http.StatusServiceUnavailable, "artifact_archive_failed", "Artifact archival failed")
			return
		}
	}
	hostArtifacts := hostImageTaskArtifacts(task)
	if !taskArtifactKeyPattern.MatchString(artifactKey) || !task.ResultRetrievable() && len(hostArtifacts) == 0 {
		writeTaskArtifactError(c, http.StatusNotFound, "artifact_not_found", "Task or artifact not found")
		return
	}
	if task.Status != model.TaskStatusSuccess {
		writeTaskArtifactError(c, http.StatusConflict, "artifact_not_ready", "Task artifacts are not ready")
		return
	}
	if !taskHasPluginExecution(task) && len(hostArtifacts) == 0 {
		if artifactKey != "video" || !legacyVideoAvailable(task) {
			writeTaskArtifactError(c, http.StatusNotFound, "artifact_not_found", "Task or artifact not found")
			return
		}
		if !service.TaskUsesOSSDelivery(task) {
			descriptor := &relaychannel.TaskContentRequest{URL: task.GetResultURL(), Method: c.Request.Method, Credentialless: true}
			if err := proxyTaskMedia(c, task, descriptor); err != nil {
				writeTaskMediaProxyError(c, err)
			}
			return
		}
		deliveries, err := resolveTaskVideoDelivery(c.Request.Context(), task)
		if err != nil {
			logger.LogTaskArtifactFailure(c.Request.Context(), task.TaskID, "delivery_proxy_fallback", 0)
			if fallbackErr := proxyTaskVideoArtifact(c, task, relaychannel.TaskArtifact{Key: artifactKey, Type: "video", MimeType: "video/mp4"}); fallbackErr == nil {
				return
			} else {
				writeTaskMediaProxyError(c, fallbackErr)
			}
			return
		}
		if delivery, ok := deliveries[artifactKey]; ok {
			if err := delivery.Serve(c, task); err != nil {
				if !c.Writer.Written() {
					logger.LogTaskArtifactFailure(c.Request.Context(), task.TaskID, "delivery_proxy_fallback", 0)
					if fallbackErr := proxyTaskVideoArtifact(c, task, relaychannel.TaskArtifact{Key: artifactKey, Type: "video", MimeType: "video/mp4"}); fallbackErr == nil {
						return
					} else {
						writeTaskMediaProxyError(c, fallbackErr)
						return
					}
				}
				writeTaskMediaProxyError(c, err)
			}
			return
		}
		writeTaskMediaProxyError(c, service.ErrTaskVideoDelivery)
		return
	}
	artifacts, err := projectTaskArtifacts(task)
	if len(hostArtifacts) > 0 {
		artifacts = hostArtifacts
	}
	if err != nil {
		logger.LogTaskArtifactFailure(c.Request.Context(), task.TaskID, "projection", 0)
		writeTaskArtifactProjectionError(c, err)
		return
	}
	var selected *relaychannel.TaskArtifact
	for _, artifact := range artifacts {
		if artifact.Key == artifactKey {
			selected = &artifact
			break
		}
	}
	if selected == nil {
		logger.LogTaskArtifactFailure(c.Request.Context(), task.TaskID, "projection", http.StatusNotFound)
		writeTaskArtifactError(c, http.StatusNotFound, "artifact_not_found", "Task or artifact not found")
		return
	}
	if selected.Type == "video" && service.TaskUsesOSSDelivery(task) {
		delivery, err := taskVideoDelivery(c.Request.Context(), task, *selected, service.GetTaskArtifactStore())
		if err != nil {
			logger.LogTaskArtifactFailure(c.Request.Context(), task.TaskID, "delivery_proxy_fallback", 0)
			if fallbackErr := proxyTaskVideoArtifact(c, task, *selected); fallbackErr == nil {
				return
			} else {
				writeTaskMediaProxyError(c, fallbackErr)
			}
			return
		}
		if err := delivery.Serve(c, task); err != nil {
			if !c.Writer.Written() {
				logger.LogTaskArtifactFailure(c.Request.Context(), task.TaskID, "delivery_proxy_fallback", 0)
				if fallbackErr := proxyTaskVideoArtifact(c, task, *selected); fallbackErr == nil {
					return
				} else {
					writeTaskMediaProxyError(c, fallbackErr)
					return
				}
			}
			writeTaskMediaProxyError(c, err)
		}
		return
	}
	if selected.Type == "image" {
		if service.TaskArtifactOSSRequired() {
			store, ref, err := storedTaskImage(c.Request.Context(), task, *selected)
			if err != nil || store.Serve(c, task, ref) != nil {
				writeTaskArtifactError(c, http.StatusBadGateway, "image_delivery_failed", "Image delivery failed")
			}
			return
		}
		for _, image := range task.PrivateData.ImageArtifacts {
			if image.Key == artifactKey && image.SourceURL != "" {
				descriptor := &relaychannel.TaskContentRequest{URL: image.SourceURL, Method: c.Request.Method, Credentialless: true}
				if err := proxyTaskMedia(c, task, descriptor); err != nil {
					writeTaskMediaProxyError(c, err)
				}
				return
			}
		}
	}
	adaptor, err := initTaskArtifactAdaptor(task)
	if err != nil {
		writeTaskArtifactProjectionError(c, err)
		return
	}
	provider, ok := adaptor.(relaychannel.TaskContentRequestProvider)
	if !ok {
		writeTaskArtifactError(c, http.StatusServiceUnavailable, "artifact_plugin_unavailable", "Artifact content plugin is unavailable")
		return
	}
	clientRequest := relaychannel.TaskArtifactClientRequest{
		Method:  c.Request.Method,
		Headers: taskArtifactClientHeaders(c.Request.Header),
	}
	descriptor, err := provider.BuildContentRequest(c.Request.Context(), task, artifactKey, clientRequest)
	if err != nil || descriptor == nil {
		writeTaskArtifactError(c, http.StatusInternalServerError, "artifact_plugin_error", "Artifact content plugin failed")
		return
	}
	if err := proxyTaskMedia(c, task, descriptor); err != nil {
		writeTaskMediaProxyError(c, err)
	}
}

func taskArtifactClientHeaders(headers http.Header) map[string]string {
	result := make(map[string]string, 4)
	for _, name := range []string{"Range", "If-Range", "If-None-Match", "If-Modified-Since"} {
		if value := strings.TrimSpace(headers.Get(name)); value != "" {
			result[name] = value
		}
	}
	return result
}

/*
	The task list handlers below deliberately do not call projectTaskArtifacts.
	Artifact projection is confined to the explicit endpoints above.
*/

func GetAllTask(c *gin.Context) {
	pageInfo := common.GetPageQuery(c)
	startTimestamp, _ := strconv.ParseInt(c.Query("start_timestamp"), 10, 64)
	endTimestamp, _ := strconv.ParseInt(c.Query("end_timestamp"), 10, 64)
	queryParams := model.SyncTaskQueryParams{Platform: constant.TaskPlatform(c.Query("platform")), TaskID: c.Query("task_id"), ModelName: c.Query("model_name"), Status: c.Query("status"), Action: c.Query("action"), StartTimestamp: startTimestamp, EndTimestamp: endTimestamp, ChannelID: c.Query("channel_id")}
	items := model.TaskGetAllTasks(pageInfo.GetStartIdx(), pageInfo.GetPageSize(), queryParams)
	pageInfo.SetTotal(int(model.TaskCountAllTasks(queryParams)))
	pageInfo.SetItems(tasksToDto(items, true, c.GetInt("role")))
	common.ApiSuccess(c, pageInfo)
}

func GetUserTask(c *gin.Context) {
	pageInfo := common.GetPageQuery(c)
	userID := c.GetInt("id")
	startTimestamp, _ := strconv.ParseInt(c.Query("start_timestamp"), 10, 64)
	endTimestamp, _ := strconv.ParseInt(c.Query("end_timestamp"), 10, 64)
	queryParams := model.SyncTaskQueryParams{Platform: constant.TaskPlatform(c.Query("platform")), TaskID: c.Query("task_id"), ModelName: c.Query("model_name"), Status: c.Query("status"), Action: c.Query("action"), StartTimestamp: startTimestamp, EndTimestamp: endTimestamp}
	items := model.TaskGetAllUserTask(userID, pageInfo.GetStartIdx(), pageInfo.GetPageSize(), queryParams)
	pageInfo.SetTotal(int(model.TaskCountAllUserTask(userID, queryParams)))
	pageInfo.SetItems(tasksToDto(items, false, common.RoleCommonUser))
	common.ApiSuccess(c, pageInfo)
}

func tasksToDto(tasks []*model.Task, fillUser bool, viewerRole int) []*dto.TaskDto {
	var userIDMap map[int]*model.UserBase
	if fillUser {
		userIDMap = make(map[int]*model.UserBase)
		userIDs := types.NewSet[int]()
		for _, task := range tasks {
			userIDs.Add(task.UserId)
		}
		for _, userID := range userIDs.Items() {
			if cacheUser, err := model.GetUserCache(userID); err == nil {
				userIDMap[userID] = cacheUser
			}
		}
	}
	result := make([]*dto.TaskDto, len(tasks))
	for i, task := range tasks {
		if fillUser {
			if user, ok := userIDMap[task.UserId]; ok {
				task.Username = user.Username
			}
		}
		item := relay.TaskModel2Dto(task)
		item.LegacyVideoAvailable = legacyVideoAvailable(task)
		item.ResultDiscarded = task.PrivateData.ResultDiscarded
		item.RequestMode = task.PrivateData.ImageRequestMode
		if item.RequestMode == "" && task.PrivateData.ResultDiscarded {
			item.RequestMode = "synchronous"
		} else if item.RequestMode == "" && model.IsImageTaskAction(task.Action) && task.Status != model.TaskStatusSuccess && task.Status != model.TaskStatusFailure {
			item.RequestMode = "asynchronous"
		}
		item.ImageArtifactsAvailable = len(hostImageTaskArtifacts(task)) > 0
		item.ArtifactArchiveStatus = service.TaskArtifactArchiveStatus(task)
		if task.Status == model.TaskStatusSuccess {
			item.ResultURL = ""
			if taskFailReasonIsLegacyResultURL(task.FailReason) {
				item.FailReason = ""
			}
		}
		mediaTask := service.IsGeneratedMediaTask(task.Action)
		if viewerRole < common.RoleAdminUser && (mediaTask || task.IsSubmissionLog()) {
			item.Platform = "media"
			properties := task.Properties
			properties.UpstreamModelName = ""
			item.Properties = properties
			item.Data = nil
			item.ResultURL = ""
			item.FailReason = ""
			if task.Status == model.TaskStatusFailure {
				item.FailReason = "Media generation failed"
			}
		}
		if task.Status == model.TaskStatusSubmitFailed && viewerRole < common.RoleAdminUser {
			item.FailReason = taskSubmissionFailedMessage
		}
		if mediaTask {
			if code := service.TaskMediaPolicyFailureCode(task); code != "" {
				item.FailReason = common.MediaPolicyFailureMessage(code)
			}
		}
		if viewerRole >= common.RoleAdminUser {
			adminInfo := &dto.TaskAdminInfo{}
			if execution := task.PrivateData.Execution; execution != nil {
				adminInfo.RequestID = execution.RequestID
				adminInfo.RequestPath = execution.RequestPath
				if snapshot := execution.TaskPlugin; snapshot != nil {
					adminInfo.TaskPlugin = &dto.TaskPluginInfo{
						Key:     snapshot.Key,
						Name:    snapshot.Name,
						Version: snapshot.Version,
					}
					if snapshot.Author != nil {
						adminInfo.TaskPlugin.Author = &dto.TaskPluginAuthorInfo{
							Name: snapshot.Author.Name,
							URL:  snapshot.Author.URL,
						}
					}
				}
			}
			if adminInfo.RequestID != "" || adminInfo.RequestPath != "" || adminInfo.TaskPlugin != nil {
				item.AdminInfo = adminInfo
			}
		}
		if viewerRole >= common.RoleRootUser {
			rootInfo := &dto.TaskRootInfo{
				UpstreamTaskID: task.PrivateData.UpstreamTaskID,
				NodeName:       task.PrivateData.NodeName,
			}
			if execution := task.PrivateData.Execution; execution != nil {
				if snapshot := execution.TaskPlugin; snapshot != nil {
					rootInfo.TaskPlugin = &dto.TaskPluginRuntimeInfo{
						Key:        snapshot.Key,
						Version:    snapshot.Version,
						APIVersion: snapshot.APIVersion,
						Generation: snapshot.Generation,
					}
				}
			}
			if rootInfo.TaskPlugin != nil || rootInfo.UpstreamTaskID != "" || rootInfo.NodeName != "" {
				item.RootInfo = rootInfo
			}
		}
		result[i] = item
	}
	return result
}

func taskFailReasonIsLegacyResultURL(value string) bool {
	value = strings.TrimSpace(value)
	return len(value) >= len("https://") && strings.EqualFold(value[:len("https://")], "https://") ||
		len(value) >= len("http://") && strings.EqualFold(value[:len("http://")], "http://") ||
		len(value) >= len("data:") && strings.EqualFold(value[:len("data:")], "data:")
}
