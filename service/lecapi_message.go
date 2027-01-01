package service

import (
	"regexp"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
)

var lecAPIPrivateDetail = regexp.MustCompile(`(?i)(?:https?|file|ftp)://|\b(?:\d{1,3}\.){3}\d{1,3}\b|authorization|bearer\s|cookie|api[ _-]?key|password|secret|credential|(?:token|prompt|signature)\s*[=:]|(?:request|trace|task)[ _-]?id\b|\btask[_-][a-z0-9]+|purchase_cost|balance|quota|billing|credits?|payment|余额|额度|配额|密钥|密码|令牌|堆栈|stack trace|traceback|dial tcp|[<>{}\x00]`)

// LecAPIErrorMessage projects message text only. Never forward a raw response,
// request echo, diagnostic object, signed URL or credential to the caller.
func LecAPIErrorMessage(c *gin.Context, body []byte, task *model.Task) string {
	var envelope map[string]any
	if len(body) == 0 || len(body) > 64<<10 || common.Unmarshal(body, &envelope) != nil {
		return ""
	}
	// Only a failed nested task can supply details from data. Other data
	// may contain a request echo or a previous successful result.
	data, _ := envelope["data"].(map[string]any)
	status, _ := envelope["status"].(string)
	nestedStatus, _ := data["status"].(string)
	nested := status == "" && nestedStatus != "" && envelope["object"] != "lecapi.task"
	if nested {
		status = nestedStatus
	}
	failed := false
	switch strings.ToLower(status) {
	case "failed", "failure", "cancelled", "canceled":
		failed = true
	case "":
		failed = envelope["success"] == false || envelope["error"] != nil
	}
	redactor := taskSnapshotRedactor(c)
	if task != nil {
		if !failed {
			return ""
		}
		redactor.secrets = append(redactor.secrets, task.PrivateData.Key, task.PrivateData.UpstreamTaskID)
	}
	var messages []string
	seen := make(map[string]bool)
	var collect func(any, int)
	collect = func(value any, depth int) {
		if depth > 8 {
			return
		}
		switch v := value.(type) {
		case map[string]any:
			for _, key := range []string{"error", "fail_reason", "error_message", "message", "messages", "msg"} {
				if field, exists := v[key]; exists {
					collect(field, depth+1)
				}
			}
		case []any:
			for _, item := range v {
				collect(item, depth+1)
			}
		case string:
			text := strings.TrimSpace(v)
			if strings.HasPrefix(text, "{") || strings.HasPrefix(text, "[") {
				var nested any
				if common.UnmarshalJsonStr(text, &nested) == nil {
					collect(nested, depth+1)
				}
				return
			}
			if text == "" || seen[text] || strings.EqualFold(text, "success") || strings.EqualFold(text, "ok") {
				return
			}
			// task_mode is a public parameter, not a private task identifier.
			if lecAPIPrivateDetail.MatchString(strings.ReplaceAll(text, "task_mode", "")) || redactor.text(text) != text {
				return
			}
			seen[text] = true
			messages = append(messages, text)
		}
	}
	if envelope["object"] == "lecapi.task" {
		// Only an object can carry error fields. A scalar output is content.
		if output, ok := envelope["output"].(map[string]any); ok {
			collect(output, 0)
		}
	} else if nested && failed {
		collect(data, 0)
	}
	collect(envelope, 0)
	return strings.Join(messages, "\n")
}

// LecAPITaskMessage only uses terminal responses. A timeout or failed poll can
// leave a previous, nonterminal snapshot on the task.
func LecAPITaskMessage(c *gin.Context, task *model.Task) string {
	if task.Platform != "lecapi" && task.Platform != constant.TaskPlatformAsyncImage {
		return ""
	}
	if task.Status != model.TaskStatusFailure && task.Status != model.TaskStatusSubmitFailed {
		return ""
	}
	if message := task.PrivateData.LecAPIMessage; message != "" {
		return message
	}
	if task.Platform != "lecapi" || task.Status != model.TaskStatusFailure {
		return ""
	}
	return LecAPIErrorMessage(c, task.Data, task)
}
