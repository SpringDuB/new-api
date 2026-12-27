package controller

import (
	"net/http"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relay/helper"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

func mediaTaskFallback(task *model.Task) string {
	if reason := service.TaskMediaFailure(task); reason != "" {
		return reason
	}
	if model.IsImageTaskAction(task.Action) {
		return "image_generation_failed"
	}
	return "video_generation_failed"
}

// Signed artifact links retain their existing indistinguishable 404 response.
func writeFailedMediaTask(c *gin.Context, task *model.Task) bool {
	if task.Status != model.TaskStatusFailure || !service.IsGeneratedMediaTask(task.Action) || middleware.IsTaskArtifactAccess(c) {
		return false
	}
	writeMediaError(c, http.StatusBadRequest, mediaTaskFallback(task), nil)
	return true
}

// Only advertise recovery when there is an accepted, retrievable task. A
// submission log or an upstream request ID cannot be used to poll the gateway.
func writeMediaError(c *gin.Context, status int, reason string, task *model.Task) {
	body := gin.H{}
	if task != nil && task.TaskID != "" && task.ResultRetrievable() && !service.TaskMediaExpired(task) {
		path := "/v1/tasks/" + task.TaskID
		if task.Platform == constant.TaskPlatformAsyncImage {
			path = "/v1/images/tasks/" + task.TaskID
		}
		body["task_id"], body["status_url"] = task.TaskID, path
		c.Header("X-New-Api-Task-Id", task.TaskID)
		if reason == "image_delivery_failed" {
			reason = "image_download"
		}
	} else if reason == "task_timeout" {
		reason = "task_status_unavailable"
	}
	c.Set(service.MediaFailureContextKey, reason)

	failure := service.PublicMediaError(c, reason)
	failure.Type = "new_api_error"
	if status >= 400 && status < 500 || failure.Action == "change_request" {
		failure.Type = "invalid_request_error"
	}
	body["error"] = failure
	if id := c.GetString(common.RequestIdKey); id != "" {
		body["request_id"] = id
	}
	if c.Writer.Written() {
		if strings.HasPrefix(c.Writer.Header().Get("Content-Type"), "text/event-stream") {
			stream, _ := common.GetContextKeyType[*relaycommon.StreamStatus](c, constant.ContextKeyResponseStreamStatus)
			if stream != nil {
				stream.MarkFailed(failure.Code, failure.Type, status)
			}
			_ = helper.ObjectData(c, body)
			helper.Done(c)
		}
		return
	}
	if c.Request.Method == http.MethodPost && failure.Action != "retry_later" {
		c.Header("x-should-retry", "false")
	}
	c.Header("Cache-Control", "private, no-store")
	c.JSON(status, body)
}
