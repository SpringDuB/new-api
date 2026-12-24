package service

import (
	"bytes"
	"context"
	"net/url"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/dto"
	"github.com/QuantumNous/new-api/model"
	relaydto "github.com/QuantumNous/new-api/relaykit/dto"
)

// Ark's native query can finish before the poller. Project the provider
// receipt on a copy so a read cannot change the persisted task or settlement.
func ArkMediaReceipt(ctx context.Context, task *model.Task, body []byte) ([]byte, error) {
	if !TaskUsesR2(task) {
		return body, nil
	}
	if TaskMediaExpired(task) {
		return nil, ErrTaskMediaExpired
	}
	var receipt map[string]common.RawMessage
	if common.Unmarshal(body, &receipt) != nil {
		return nil, ErrTaskVideoDelivery
	}
	raw, ok := receipt["content"]
	if !ok || string(raw) == "null" {
		return body, nil
	}
	var content map[string]common.RawMessage
	if common.Unmarshal(raw, &content) != nil {
		return nil, ErrTaskVideoDelivery
	}
	snapshot := *task
	snapshot.Data = body
	if snapshot.Status != model.TaskStatusSuccess {
		snapshot.Status = model.TaskStatusSuccess
		snapshot.FinishTime = time.Now().Unix()
	}
	for _, field := range []string{"video_url", "last_frame_url"} {
		value, present := content[field]
		if !present || string(value) == "null" || string(value) == `""` {
			continue
		}
		var url string
		if field == "video_url" {
			if ResolveTaskVideoDelivery == nil {
				return nil, ErrTaskVideoDelivery
			}
			deliveries, err := ResolveTaskVideoDelivery(ctx, &snapshot)
			if err != nil || deliveries["video"].URL == "" {
				return nil, ErrTaskVideoDelivery
			}
			url = deliveries["video"].URL
		} else {
			if ResolveTaskImageDelivery == nil {
				return nil, ErrTaskImageDelivery
			}
			images, err := ResolveTaskImageDelivery(ctx, &snapshot)
			if err != nil || images.URLFor("last_frame") == "" {
				return nil, ErrTaskImageDelivery
			}
			url = images.URLFor("last_frame")
		}
		content[field], _ = common.Marshal(url)
	}
	receipt["content"], _ = common.Marshal(content)
	return common.Marshal(receipt)
}

// BuildTaskPluginDeliveryView leaves the upstream snapshot intact for polling
// and content refreshes while presenting usable video addresses to clients.
func BuildTaskPluginDeliveryView(ctx context.Context, task *model.Task) (dto.TaskView, error) {
	view, err := BuildTaskPluginView(task)
	if err != nil {
		return view, err
	}
	view.Data, err = ApplyTaskVideoDelivery(ctx, task, view.Data)
	return view, err
}

// IsVolcengineArkSourceURL identifies Ark TOS links that should remain direct
// in public responses while the delivery path still archives them.
func IsVolcengineArkSourceURL(source string) bool {
	parsed, err := url.Parse(source)
	if err != nil || parsed.User != nil || parsed.Port() != "" || !strings.EqualFold(parsed.Scheme, "https") ||
		!strings.EqualFold(parsed.Hostname(), "ark-acg-beijing.tos-cn-beijing.volces.com") {
		return false
	}
	return true
}

// ApplyTaskVideoDelivery replaces artifact sources in a decoded public response.
// Renewed download signatures retain their resource identity. Callers own value;
// the persisted upstream data is untouched.
func ApplyTaskVideoDelivery(ctx context.Context, task *model.Task, value any) (any, error) {
	if TaskMediaExpired(task) {
		return nil, ErrTaskMediaExpired
	}
	if task.Status != model.TaskStatusSuccess || !TaskUsesStoredDelivery(task) {
		return value, nil
	}
	if ResolveTaskVideoDelivery == nil {
		return nil, ErrTaskVideoDelivery
	}
	deliveries, err := ResolveTaskVideoDelivery(ctx, task)
	if err != nil {
		return nil, err
	}
	replacements := make(map[string]string)
	identities := make(map[string]string)
	for _, delivery := range deliveries {
		for _, source := range delivery.SourceURLs {
			if source != "" && (delivery.Ref != nil && delivery.Ref.Backend == "r2" || !IsVolcengineArkSourceURL(source)) {
				replacements[source] = delivery.URL
				if identity := taskVideoSourceIdentity(source); identity != "" {
					previous, exists := identities[identity]
					if exists && previous != delivery.URL {
						identities[identity] = "" // Ambiguous resources still require an exact match.
					} else if !exists {
						identities[identity] = delivery.URL
					}
				}
			}
		}
	}
	if len(replacements) == 0 {
		return value, nil
	}
	return replaceTaskVideoURLs(value, replacements, identities), nil
}

// taskVideoSourceIdentity ignores only established signing parameters, retaining
// the origin, path and every resource/transform parameter. A token or arbitrary
// query value may identify a different resource and is deliberately retained.
func taskVideoSourceIdentity(source string) string {
	parsed, err := url.Parse(source)
	if err != nil || parsed.User != nil || parsed.Host == "" || parsed.Scheme != "http" && parsed.Scheme != "https" {
		return ""
	}
	query, err := url.ParseQuery(parsed.RawQuery)
	if err != nil {
		return ""
	}
	signed := false
	for key := range query {
		switch strings.ToLower(key) {
		case "signature", "sig", "x-amz-signature", "x-oss-signature", "x-goog-signature":
			signed = true
		}
	}
	if !signed {
		return ""
	}
	for key := range query {
		switch strings.ToLower(key) {
		case "signature", "expires", "ossaccesskeyid", "googleaccessid", "security-token",
			"x-amz-signature", "x-amz-algorithm", "x-amz-credential", "x-amz-date", "x-amz-expires", "x-amz-security-token", "x-amz-signedheaders",
			"x-oss-signature", "x-oss-signature-version", "x-oss-credential", "x-oss-date", "x-oss-expires", "x-oss-security-token", "x-oss-additional-headers",
			"x-goog-signature", "x-goog-algorithm", "x-goog-credential", "x-goog-date", "x-goog-expires", "x-goog-signedheaders",
			"sig", "se", "st":
			query.Del(key)
		}
	}
	parsed.Scheme, parsed.Host = strings.ToLower(parsed.Scheme), strings.ToLower(parsed.Host)
	parsed.RawQuery, parsed.Fragment = query.Encode(), ""
	return parsed.String()
}

func replaceTaskVideoURLs(value any, replacements, identities map[string]string) any {
	switch typed := value.(type) {
	case common.RawMessage:
		trimmed := bytes.TrimSpace(typed)
		if len(trimmed) == 0 {
			return value
		}
		switch trimmed[0] {
		case '"':
			var source string
			if common.Unmarshal(trimmed, &source) == nil {
				if replacement := replaceTaskVideoURLs(source, replacements, identities).(string); replacement != source {
					encoded, _ := common.Marshal(replacement)
					return common.RawMessage(encoded)
				}
			}
		case '{':
			var object map[string]common.RawMessage
			if common.Unmarshal(trimmed, &object) == nil {
				for key, item := range object {
					object[key] = replaceTaskVideoURLs(item, replacements, identities).(common.RawMessage)
				}
				encoded, _ := common.Marshal(object)
				return common.RawMessage(encoded)
			}
		case '[':
			var items []common.RawMessage
			if common.Unmarshal(trimmed, &items) == nil {
				for i, item := range items {
					items[i] = replaceTaskVideoURLs(item, replacements, identities).(common.RawMessage)
				}
				encoded, _ := common.Marshal(items)
				return common.RawMessage(encoded)
			}
		}
	case string:
		if replacement, ok := replacements[typed]; ok {
			return replacement
		}
		if replacement := identities[taskVideoSourceIdentity(typed)]; replacement != "" {
			return replacement
		}
	case []any:
		for i, item := range typed {
			typed[i] = replaceTaskVideoURLs(item, replacements, identities)
		}
	case map[string]any:
		for key, item := range typed {
			typed[key] = replaceTaskVideoURLs(item, replacements, identities)
		}
	}
	return value
}

// BuildTaskPluginView converts a persisted task into the deliberately narrow
// public shape permitted at JavaScript plugin boundaries.
func BuildTaskPluginView(task *model.Task) (dto.TaskView, error) {
	createdAt := task.CreatedAt
	if createdAt == 0 {
		createdAt = task.SubmitTime
	}
	view := dto.TaskView{
		TaskID:     task.TaskID,
		Platform:   string(task.Platform),
		Status:     string(task.Status),
		Progress:   task.Progress,
		FailReason: task.FailReason,
		CreatedAt:  createdAt,
		UpdatedAt:  task.UpdatedAt,
		FinishedAt: task.FinishTime,
	}
	if len(task.Data) > 0 {
		if err := common.Unmarshal(task.Data, &view.Data); err != nil {
			return dto.TaskView{}, err
		}
		view.Data = replacePrivateTaskID(view.Data, task.PrivateData.UpstreamTaskID, task.TaskID)
	}
	return view, nil
}

// TaskMediaPolicyFailureCode also recognizes existing Video Specials tasks
// whose upstream snapshot predates normalized failure reasons.
func TaskMediaPolicyFailureCode(task *model.Task) string {
	if task.Status != model.TaskStatusFailure {
		return ""
	}
	if code := common.StoredMediaPolicyFailureCode(task.FailReason); code != "" {
		return code
	}
	if task.Platform == constant.TaskPlatformVideoSpecials {
		var stored struct {
			Status  string `json:"status"`
			Code    string `json:"error_code"`
			Message string `json:"error_message"`
		}
		if common.Unmarshal(task.Data, &stored) == nil && stored.Status == "failed" {
			return common.MediaPolicyFailureCode(stored.Code, stored.Message)
		}
	}
	return ""
}

func PublicVideoTaskError(task *model.Task) *relaydto.OpenAIVideoError {
	if code := TaskMediaPolicyFailureCode(task); code != "" {
		return &relaydto.OpenAIVideoError{Code: code, Message: common.MediaPolicyFailureMessage(code)}
	}
	return &relaydto.OpenAIVideoError{Code: "video_generation_failed", Message: "Video generation failed"}
}

// PublicUpstreamVideoTask preserves provider result URLs in upstream mode.
// The gateway owns identity and lifecycle fields on every query.
func PublicUpstreamVideoTask(task *model.Task, legacy bool) map[string]any {
	view, _ := BuildTaskPluginView(task)
	result, _ := view.Data.(map[string]any)
	if result == nil {
		result = make(map[string]any)
	}
	video := task.ToOpenAIVideo()
	result["id"], result["object"], result["model"] = video.ID, video.Object, video.Model
	result["status"], result["progress"], result["created_at"] = video.Status, video.Progress, video.CreatedAt
	if legacy || result["task_id"] != nil {
		result["task_id"] = video.ID
	}
	if video.CompletedAt > 0 {
		result["completed_at"] = video.CompletedAt
	} else {
		delete(result, "completed_at")
	}
	if task.Status != model.TaskStatusFailure {
		delete(result, "error")
	} else {
		delete(result, "error_code")
		delete(result, "error_message")
		result["error"] = PublicVideoTaskError(task)
	}
	return result
}

// replacePrivateTaskID rewrites exact private IDs only in known task-ID fields.
// Map keys and opaque strings, including URLs containing the ID, are preserved.
func replacePrivateTaskID(value any, privateTaskID, publicTaskID string) any {
	if privateTaskID == "" || privateTaskID == publicTaskID {
		return value
	}
	switch typed := value.(type) {
	case []any:
		replaced := make([]any, len(typed))
		for index, item := range typed {
			replaced[index] = replacePrivateTaskID(item, privateTaskID, publicTaskID)
		}
		return replaced
	case map[string]any:
		replaced := make(map[string]any, len(typed))
		for key, item := range typed {
			if (key == "id" || key == "task_id" || key == "taskId") && item == privateTaskID {
				replaced[key] = publicTaskID
				continue
			}
			replaced[key] = replacePrivateTaskID(item, privateTaskID, publicTaskID)
		}
		return replaced
	default:
		return value
	}
}
