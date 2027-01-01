package controller

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/dto"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	pluginruntime "github.com/QuantumNous/new-api/pkg/jsplugin"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
	"github.com/tidwall/gjson"
)

const taskSubmissionLogKey = "task_submission_log"

const (
	taskSubmissionFailedMessage = "Task submission failed"
	maxTaskSubmissionErrorBytes = 8 << 10
)

type taskSubmissionLog struct {
	task     *model.Task
	err      *dto.TaskError
	accepted bool
}

type taskSubmissionErrorWriter struct {
	gin.ResponseWriter
	body []byte
}

func (w *taskSubmissionErrorWriter) Write(body []byte) (int, error) {
	if w.Status() >= http.StatusBadRequest {
		w.body = append(w.body, body[:min(len(body), maxTaskSubmissionErrorBytes-len(w.body))]...)
	}
	return w.ResponseWriter.Write(body)
}

func (w *taskSubmissionErrorWriter) WriteString(body string) (int, error) {
	if w.Status() >= http.StatusBadRequest {
		w.body = append(w.body, body[:min(len(body), maxTaskSubmissionErrorBytes-len(w.body))]...)
	}
	return w.ResponseWriter.WriteString(body)
}

func (w *taskSubmissionErrorWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

// TrackTaskSubmission wraps the remaining handlers on a known submit route.
func TrackTaskSubmission(c *gin.Context) {
	withTaskSubmissionLog(c, (*gin.Context).Next)
}

// withTaskSubmissionLog creates one owner-visible row before attempting to submit.
// A storage failure here leaves the existing submission path available.
func withTaskSubmissionLog(c *gin.Context, next gin.HandlerFunc) {
	userID := c.GetInt("id")
	if _, tracked := c.Get(taskSubmissionLogKey); tracked || userID <= 0 || model.DB == nil {
		next(c)
		return
	}
	service.CaptureTaskClientRequest(c, nil, nil)
	started := time.Now().Unix()
	task := &model.Task{
		TaskID: model.GenerateTaskID(), UserId: userID, Status: model.TaskStatusSubmitting,
		Progress: "0%", SubmitTime: started,
	}
	updateTaskSubmissionLogContext(c, task)
	ctx, cancel := context.WithTimeout(context.WithoutCancel(c.Request.Context()), 2*time.Second)
	err := task.InsertWithContext(ctx)
	cancel()
	if err != nil {
		logger.LogWarn(c, "Failed to create task submission log")
		next(c)
		return
	}

	entry := &taskSubmissionLog{task: task}
	c.Set(taskSubmissionLogKey, entry)
	writer := &taskSubmissionErrorWriter{ResponseWriter: c.Writer}
	c.Writer = writer
	defer func() {
		c.Writer = writer.ResponseWriter
		if entry.accepted {
			return
		}
		updateTaskSubmissionLogContext(c, task)
		status, code, message := writer.Status(), "", ""
		if entry.err != nil {
			status, code, message = entry.err.StatusCode, entry.err.Code, entry.err.Message
		} else if c.Request.Context().Err() != nil && status < http.StatusBadRequest {
			status, code = http.StatusRequestTimeout, "request_cancelled"
		} else {
			message = gjson.GetBytes(writer.body, "error.message").String()
			if message == "" {
				message = gjson.GetBytes(writer.body, "message").String()
			}
			code = gjson.GetBytes(writer.body, "error.code").String()
			if code == "" {
				code = gjson.GetBytes(writer.body, "code").String()
			}
		}
		if status < http.StatusBadRequest || status > 599 {
			status = http.StatusInternalServerError
		}
		task.FailReason = service.TaskSubmissionLogFailure(c, code, message)
		task.PrivateData.LecAPIMessage = c.GetString(lecAPIMessageKey)
		if reason := c.GetString(service.MediaFailureContextKey); reason != "media_generation_failed" && reason != "image_generation_failed" {
			task.PrivateData.MediaFailure = reason
		}
		task.Status = model.TaskStatusSubmitFailed
		task.Progress = "100%"
		task.FinishTime = time.Now().Unix()
		// Keep the status in the public-facing snapshot. Provider error text
		// is redacted separately and restricted to the admin task view.
		task.PrivateData.SubmissionResponse = service.BuildTaskResponseSnapshot(c, nil, status, writer.Header().Get("Content-Type"), "json")
		ctx, cancel := context.WithTimeout(context.WithoutCancel(c.Request.Context()), 3*time.Second)
		defer cancel()
		if err := task.FinishSubmission(ctx); err != nil {
			logger.LogWarn(c, "Failed to finish task submission log")
		}
	}()
	next(c)
}

func updateTaskSubmissionLogContext(c *gin.Context, task *model.Task) {
	task.Group = common.GetContextKeyString(c, constant.ContextKeyUsingGroup)
	task.ChannelId = common.GetContextKeyInt(c, constant.ContextKeyChannelId)
	task.Action = c.GetString("task_action")
	task.Properties.OriginModelName = c.GetString("resolved_task_model")
	if task.Properties.OriginModelName == "" {
		task.Properties.OriginModelName = common.GetContextKeyString(c, constant.ContextKeyOriginalModel)
	}
	task.PrivateData.Execution = service.TaskExecutionSnapshotFromContext(c)
	if execution := task.PrivateData.Execution; execution != nil && execution.TaskPlugin != nil {
		task.Platform = constant.TaskPlatform(execution.TaskPlugin.Key)
	}
	if task.Action == "" {
		value, _ := c.Get(pluginruntime.ContextKeyPinnedEndpoint)
		endpoint, _ := value.(pluginruntime.PinnedEndpoint)
		value, _ = c.Get(pluginruntime.ContextKeyPinnedRoute)
		route, _ := value.(pluginruntime.PinnedRoute)
		task.Action = route.Route.Action
		if task.Action == "" && (endpoint.Protocol == pluginruntime.ProtocolOpenAIImage || imageLogRequestIntent(c)) {
			task.Action = "image_generation"
			if strings.HasSuffix(c.Request.URL.Path, "/edits") {
				task.Action = "image_edit"
			}
		}
	}
	if snapshot, exists := c.Get(service.TaskClientRequestContextKey); exists {
		task.PrivateData.ClientRequest, _ = snapshot.(*model.TaskClientRequestSnapshot)
		if task.Properties.OriginModelName == "" && task.PrivateData.ClientRequest != nil {
			task.Properties.OriginModelName = gjson.GetBytes(task.PrivateData.ClientRequest.Body, "model").String()
		}
	}
}
