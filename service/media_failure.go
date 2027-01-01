package service

import (
	"fmt"
	"net/http"
	"regexp"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/dto"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	relaydto "github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/gin-gonic/gin"
	"github.com/tidwall/gjson"
)

const MediaFailureContextKey = "media_failure"
const ImageItemErrorsContextKey = "image_item_errors"

// Index is the original zero-based data slot, before storage flattens the batch.
type ImageItemError struct {
	Index int                  `json:"index"`
	Error *relaydto.MediaError `json:"error"`
}

func ImageItemErrors(c *gin.Context) []ImageItemError {
	value, _ := c.Get(ImageItemErrorsContextKey)
	items, _ := value.([]model.ImageItemFailure)
	return PublicImageItemErrors(c, items)
}

func PublicImageItemErrors(c *gin.Context, items []model.ImageItemFailure) []ImageItemError {
	if len(items) == 0 {
		return nil
	}
	failures := make([]ImageItemError, 0, len(items))
	for _, item := range items {
		failures = append(failures, ImageItemError{Index: item.Index, Error: PublicMediaError(c, item.Reason)})
	}
	return failures
}

// The key identifies a fixed message, including any verified constraint.
// Neither a provider's text nor a stored key is copied into the public DTO.
var mediaErrors = map[string]relaydto.MediaError{
	common.MediaContentPolicyViolation:   {Message: i18n.MsgMediaContentPolicyViolation, Code: common.MediaContentPolicyViolation, Action: "change_request"},
	common.MediaContentSimilarityBlocked: {Message: i18n.MsgMediaContentSimilarityBlocked, Code: common.MediaContentSimilarityBlocked, Action: "change_request"},
	"image_count_one":                    {Message: i18n.MsgMediaImageCountOne, Code: "invalid_image_count", Action: "change_request", Param: "n"},
	"image_count_range":                  {Message: i18n.MsgMediaImageCountRange, Code: "invalid_image_count", Action: "change_request", Param: "n"},
	"invalid_image_count":                {Message: i18n.MsgMediaInvalidImageCount, Code: "invalid_image_count", Action: "change_request", Param: "n"},
	"image_size_separator":               {Message: i18n.MsgMediaImageSizeSeparator, Code: "invalid_image_size", Action: "change_request", Param: "size"},
	"invalid_image_size":                 {Message: i18n.MsgMediaInvalidImageSize, Code: "invalid_image_size", Action: "change_request", Param: "size"},
	"unsupported_image_resolution":       {Message: i18n.MsgMediaUnsupportedImageResolution, Code: "unsupported_image_resolution", Action: "change_request", Param: "size"},
	"invalid_resolution":                 {Message: i18n.MsgMediaInvalidResolution, Code: "invalid_resolution", Action: "change_request", Param: "resolution"},
	"invalid_aspect_ratio":               {Message: i18n.MsgMediaInvalidAspectRatio, Code: "invalid_aspect_ratio", Action: "change_request", Param: "aspect_ratio"},
	"invalid_output_format":              {Message: i18n.MsgMediaInvalidOutputFormat, Code: "invalid_output_format", Action: "change_request", Param: "output_format"},
	"invalid_quality":                    {Message: i18n.MsgMediaInvalidQuality, Code: "invalid_quality", Action: "change_request", Param: "quality"},
	"reference_image_required":           {Message: i18n.MsgMediaReferenceImageRequired, Code: "reference_image_required", Action: "change_request"},
	"reference_video_required":           {Message: i18n.MsgMediaReferenceVideoRequired, Code: "reference_video_required", Action: "change_request"},
	"prompt_required":                    {Message: i18n.MsgMediaPromptRequired, Code: "prompt_required", Action: "change_request", Param: "prompt"},
	"unsupported_input":                  {Message: i18n.MsgMediaUnsupportedInput, Code: "unsupported_input", Action: "change_request", Param: "input"},
	"invalid_duration":                   {Message: i18n.MsgMediaInvalidDuration, Code: "invalid_duration", Action: "change_request"},
	"invalid_seconds":                    {Message: i18n.MsgMediaInvalidSeconds, Code: "invalid_duration", Action: "change_request", Param: "seconds"},
	"reference_media_limit_exceeded":     {Message: i18n.MsgMediaReferenceMediaLimitExceeded, Code: "reference_media_limit_exceeded", Action: "change_request"},
	"unsupported_reference_type":         {Message: i18n.MsgMediaUnsupportedReferenceType, Code: "unsupported_reference_type", Action: "change_request"},
	"reference_unavailable":              {Message: i18n.MsgMediaReferenceUnavailable, Code: "reference_unavailable", Action: "change_request"},
	"insufficient_user_quota":            {Message: i18n.MsgMediaInsufficientUserQuota, Code: "insufficient_user_quota", Action: "check_account"},
	"rate_limit_exceeded":                {Message: i18n.MsgMediaRateLimitExceeded, Code: "rate_limit_exceeded", Action: "retry_later"},
	"service_unavailable":                {Message: i18n.MsgMediaServiceUnavailable, Code: "service_unavailable", Action: "retry_later"},
	"submission_status_unknown":          {Message: i18n.MsgMediaSubmissionStatusUnknown, Code: "submission_status_unknown", Action: "contact_support"},
	"task_status_unavailable":            {Message: i18n.MsgMediaTaskStatusUnavailable, Code: "task_status_unavailable", Action: "contact_support"},
	"task_timeout":                       {Message: i18n.MsgMediaTaskTimeout, Code: "task_timeout", Action: "poll"},
	"image_delivery_failed":              {Message: i18n.MsgMediaImageDeliveryFailed, Code: "image_delivery_failed", Action: "contact_support"},
	"image_download":                     {Message: i18n.MsgMediaImageDownload, Code: "image_delivery_failed", Action: "retry_download"},
	"video_download":                     {Message: i18n.MsgMediaVideoDownload, Code: "video_delivery_failed", Action: "retry_download"},
	"artifact_expired":                   {Message: i18n.MsgMediaArtifactExpired, Code: "artifact_expired", Action: "contact_support"},
	"missing_model":                      {Message: i18n.MsgMediaMissingModel, Code: "invalid_request", Action: "change_request", Param: "model"},
	"invalid_request":                    {Message: i18n.MsgMediaInvalidRequest, Code: "invalid_request", Action: "change_request"},
	"image_generation_failed":            {Message: i18n.MsgMediaImageGenerationFailed, Code: "image_generation_failed", Action: "contact_support"},
	"video_generation_failed":            {Message: i18n.MsgMediaVideoGenerationFailed, Code: "video_generation_failed", Action: "contact_support"},
	"media_generation_failed":            {Message: i18n.MsgMediaMediaGenerationFailed, Code: "media_generation_failed", Action: "contact_support"},
}

// PublicMediaError renders a fresh response for the current reader. The console
// translates English source strings, so callers without a request use English.
func PublicMediaError(c *gin.Context, reason string) *relaydto.MediaError {
	var snapshot *model.TaskClientRequestSnapshot
	if c != nil && reason == "unsupported_image_resolution" {
		raw, _ := c.Get(TaskClientRequestContextKey)
		snapshot, _ = raw.(*model.TaskClientRequestSnapshot)
	}
	return localizedMediaError(c, reason, snapshot)
}

var imageDimensions = regexp.MustCompile(`^[1-9][0-9]{0,4}x[1-9][0-9]{0,4}$`)

func localizedMediaError(c *gin.Context, reason string, snapshot *model.TaskClientRequestSnapshot) *relaydto.MediaError {
	failure, ok := mediaErrors[reason]
	if !ok {
		reason = "media_generation_failed"
		failure = mediaErrors[reason]
	}
	lang := i18n.LangEn
	if c != nil && c.Request != nil {
		lang = i18n.StatedLang(c)
	}
	// Workers and offline receipt builders can run before HTTP startup.
	_ = i18n.Init()
	// Only echo dimensions from the bounded client snapshot, never a model
	// alias, substituted value or diagnostic returned by the provider.
	if reason == "unsupported_image_resolution" && snapshot != nil && len(snapshot.Body) <= MaxTaskClientRequestSnapshotBytes {
		path := "size"
		if snapshot.BodyKind == "multipart" || snapshot.BodyKind == "form" {
			path = "fields.size.0"
		}
		size := gjson.GetBytes(snapshot.Body, path).Str
		if imageDimensions.MatchString(size) {
			failure.Message = i18n.Translate(lang, i18n.MsgMediaUnsupportedImageResolutionSize, map[string]any{"Size": size})
			return &failure
		}
	}
	failure.Message = i18n.Translate(lang, failure.Message)
	return &failure
}

// Provider codes are untrusted. In particular, provider balances, credentials
// and numeric provider-specific codes say nothing about the caller's account.
func upstreamMediaFailure(code, kind, message, param string) string {
	if policy := common.MediaPolicyFailureCode(code, message); policy != "" {
		return policy
	}
	if policy := common.MediaPolicyFailureCode(kind, ""); policy != "" {
		return policy
	}
	code = strings.ToLower(strings.TrimSpace(code))
	kind = strings.ToLower(strings.TrimSpace(kind))
	if code == "" || code == "unknown_error" {
		code = kind
	}
	message = strings.TrimSpace(message)
	// LecAPI may wrap a failed reference-image download in a generic
	// PROVIDER_REJECTED envelope. Match the stable, user-actionable phrase and
	// return our fixed message instead of exposing provider diagnostics.
	if code == "provider_rejected" && strings.Contains(message, "张参考图无法下载：连接图片服务器失败。请确认图片地址可以公开访问") {
		return "reference_unavailable"
	}
	// Pricing/configuration details can contain the provider's model alias,
	// identifiers and balances. Only this explicit constraint is actionable.
	if (code == "model_price_error" || code == "invalid_request") && strings.HasPrefix(message, "unsupported image resolution for user quality pricing:") {
		return "unsupported_image_resolution"
	}
	switch code {
	case "datainspectionfailed", "inputtextsensitivecontentdetected", "inputimagesensitivecontentdetected",
		"outputvideosensitivecontentdetected", "outputimagesensitivecontentdetected", "inputvideosensitivecontentdetected",
		"inputaudiosensitivecontentdetected", "content_policy_violation", "content_filter", "moderation_blocked", "upstream_policy_refusal_text":
		return common.MediaContentPolicyViolation
	case "video_canvas_media_count_limit", "reference_media_limit_exceeded":
		return "reference_media_limit_exceeded"
	case "unsupported_reference_type", "invalidparameter.referencetype":
		return "unsupported_reference_type"
	case "reference_unavailable", "reference_expired", "invalidparameter.imageurl", "image_url_expired":
		return "reference_unavailable"
	case "invalid_duration", "invalidparameter.duration":
		return "invalid_duration"
	case "invalidparameter.seconds":
		return "invalid_seconds"
	case "invalid_image_size", "invalidparameter.size":
		return "invalid_image_size"
	case "invalid_image_count", "invalidparameter.n":
		return "invalid_image_count"
	case "upstream_missing_image_target", "reference_image_required":
		return "reference_image_required"
	case "reference_video_required":
		return "reference_video_required"
	case "model_price_error":
		return "service_unavailable"
	case "unsupported_image_resolution", "unsupported_image_size":
		return "unsupported_image_resolution"
	case "invalid_resolution", "unsupported_resolution", "invalidparameter.resolution":
		return "invalid_resolution"
	case "invalid_aspect_ratio", "unsupported_aspect_ratio", "invalidparameter.aspectratio":
		return "invalid_aspect_ratio"
	case "invalid_output_format", "unsupported_output_format":
		return "invalid_output_format"
	case "invalid_quality", "unsupported_quality":
		return "invalid_quality"
	case "prompt_required", "missing_prompt":
		return "prompt_required"
	case "native_compaction_disabled", "unsupported_input":
		return "unsupported_input"
	case "bad_request":
		if param != "" {
			return mediaParameterFailure(param, message)
		}
	case "invalidparameter", "invalid_parameter", "invalid_request", "invalid_request_error", "invalid_value",
		"unsupported_value", "unsupported_parameter", "missing_required_parameter":
		return mediaParameterFailure(param, message)
	}
	if kind == "invalid_request_error" && param != "" {
		return mediaParameterFailure(param, message)
	}
	// Some image providers return 422 with a field-prefixed message and no
	// structured code or parameter, such as `output_format: Input should be a
	// valid string`. Recover only an allowlisted field name. Never copy the
	// provider's detail publicly.
	if param == "" {
		field, _, found := strings.Cut(message, ":")
		if found {
			field = strings.TrimSpace(field)
			switch field {
			case "n", "size", "seconds", "duration", "resolution", "aspect_ratio", "quality", "output_format", "input":
				return mediaParameterFailure(field, message)
			}
		}
	}
	return ""
}

// Only translate allowlisted public parameters. A field name, like a
// provider message, can contain an arbitrary string or a private alias.
func mediaParameterFailure(param, message string) string {
	switch strings.TrimSuffix(message, ".") {
	case "n must be 1":
		return "image_count_one"
	case "extend and edit modes require exactly 1 reference video and no image or audio inputs":
		return "reference_video_required"
	}
	if strings.HasPrefix(message, "非常抱歉，生成的图片可能违反了我们的内容政策") {
		return common.MediaContentPolicyViolation
	}
	switch param {
	case "n":
		return "invalid_image_count"
	case "size":
		return "invalid_image_size"
	case "seconds":
		return "invalid_seconds"
	case "duration":
		return "invalid_duration"
	case "resolution":
		return "invalid_resolution"
	case "aspect_ratio":
		return "invalid_aspect_ratio"
	case "quality":
		return "invalid_quality"
	case "output_format":
		return "invalid_output_format"
	case "input":
		return "unsupported_input"
	}
	return "invalid_request"
}

// MediaFailureFromResponse handles both rejected submissions and in-band
// errors. Bound the additional work even on endpoints that carry base64 data.
func MediaFailureFromResponse(body []byte) string {
	if len(body) == 0 || len(body) > 64<<10 {
		return ""
	}
	upstream := common.UpstreamTaskError(body)
	code, _ := upstream.Code.(string)
	return upstreamMediaFailure(code, upstream.Type, upstream.Message, upstream.Param)
}

// MediaValidationFailure matches gateway validators and the public rules in
// built-in decoders. Do not include a hook's arbitrary text or resolved model.
func MediaValidationFailure(message string) string {
	switch message {
	case "n must be 1", "n must be 1; use sequential_image_generation for multiple images":
		return "image_count_one"
	case "Unsupported video duration", "use only one duration field", "2K supports at most 15 seconds":
		return "invalid_duration"
	case "Missing reference URL":
		return "reference_unavailable"
	case "Audio references require an image or video", "Audio references require an image or video for Seedance 2.0",
		"frame inputs cannot be combined with other reference materials", "480p does not support reference videos",
		"reference files exceed the model's supported types or counts", "uploaded files cannot be combined with JSON references":
		return "unsupported_reference_type"
	case "size must contain positive pixel dimensions", "size must be a string", "size must be a resolution preset or width x height pixels",
		"size is outside the model's pixel and aspect-ratio limits", "Unsupported image size", "size must contain positive safe integer pixel dimensions",
		"size must contain pixel dimensions, a supported aspect ratio or a resolution":
		return "invalid_image_size"
	case "Unsupported image aspect ratio":
		return "invalid_aspect_ratio"
	case "prompt is required", "field prompt is required":
		return "prompt_required"
	case "image is required":
		return "reference_image_required"
	case "model is required", "field model is required":
		return "missing_model"
	case "size an unexpected error occurred in the parameter, please use 'x' instead of the multiplication sign '×'":
		return "image_size_separator"
	case fmt.Sprintf("n must be an integer between 1 and %d", relaydto.MaxImageN):
		return "image_count_range"
	}
	switch {
	case strings.HasPrefix(message, "seconds must be "):
		return "invalid_seconds"
	case strings.HasPrefix(message, "duration must be "):
		return "invalid_duration"
	}
	if field, _, found := strings.Cut(message, " must be one of "); found {
		return mediaParameterFailure(field, message)
	}
	return mediaParameterFailure("", message)
}

func rejectedMediaFailure(status int, body []byte, fallback string) string {
	switch status {
	case http.StatusTooManyRequests:
		return "rate_limit_exceeded"
	case http.StatusUnauthorized, http.StatusPaymentRequired:
		return "service_unavailable"
	case http.StatusRequestTimeout:
		return "submission_status_unknown"
	}
	if status >= 500 {
		return "submission_status_unknown"
	}
	if reason := MediaFailureFromResponse(body); reason != "" {
		return reason
	}
	if status == http.StatusForbidden {
		return "service_unavailable"
	}
	return fallback
}

func ImageRelayFailure(err *types.NewAPIError) string {
	if err.GetErrorType() == types.ErrorTypeNewAPIError {
		switch err.GetErrorCode() {
		case types.ErrorCodeInsufficientUserQuota:
			return "insufficient_user_quota"
		case types.ErrorCodeInvalidRequest:
			return MediaValidationFailure(err.Error())
		case types.ErrorCodeGetChannelFailed, types.ErrorCodeModelPriceError:
			return "service_unavailable"
		}
	}
	if err.StatusCode == http.StatusTooManyRequests {
		return "rate_limit_exceeded"
	}
	if err.StatusCode >= 500 {
		switch err.GetErrorCode() {
		case types.ErrorCodeDoRequestFailed, types.ErrorCodeReadResponseBodyFailed, types.ErrorCodeBadResponseBody:
			return "submission_status_unknown"
		}
	} else if upstream, ok := err.RelayError.(types.OpenAIError); ok {
		if reason := upstreamMediaFailure(string(err.GetErrorCode()), upstream.Type, upstream.Message, upstream.Param); reason != "" {
			return reason
		}
	}
	return "image_generation_failed"
}

// SubmissionMediaFailure is evaluated after routing and retry decisions.
// A transport error or unreadable acknowledgement does not prove rejection.
func SubmissionMediaFailure(err *dto.TaskError, fallback string) string {
	if _, known := mediaErrors[err.MediaFailure]; known {
		return err.MediaFailure
	}
	if !err.UpstreamSubmit {
		switch err.Code {
		case string(types.ErrorCodeInsufficientUserQuota):
			return "insufficient_user_quota"
		case "task_insert_failed", "task_billing_settlement_failed", "task_submit_failed":
			return "submission_status_unknown"
		case "get_channel_failed", "channel_no_available_key", "task_route_over_budget", "model_price_error":
			return "service_unavailable"
		case "invalid_request", "plugin_request_invalid":
			if policy := common.MediaPolicyFailureCode(err.Code, err.Message); policy != "" {
				return policy
			}
			return MediaValidationFailure(err.Message)
		}
	}
	if err.StatusCode == http.StatusTooManyRequests {
		return "rate_limit_exceeded"
	}
	if err.StatusCode >= 400 && err.StatusCode < 500 {
		if err.Code == "fail_to_fetch_task" {
			return rejectedMediaFailure(err.StatusCode, []byte(err.Message), fallback)
		}
		if reason := upstreamMediaFailure(err.Code, "", err.Message, ""); reason != "" {
			return reason
		}
	}
	if err.UpstreamSubmit && (err.NoRetry || err.StatusCode >= 500 || err.StatusCode == http.StatusRequestTimeout) {
		return "submission_status_unknown"
	}
	return fallback
}

func IsMediaRequestChangeFailure(reason string) bool {
	failure, known := mediaErrors[reason]
	return known && failure.Action == "change_request"
}

// RecordTaskMediaFailure runs before the winning status write. FailReason is
// preserved for diagnostics and existing provider health classification.
func RecordTaskMediaFailure(task *model.Task, result *relaycommon.TaskInfo) {
	if !IsGeneratedMediaTask(task.Action) {
		return
	}
	reason := upstreamMediaFailure(result.UpstreamErrorCode, result.UpstreamErrorType, result.Reason, "")
	if reason == "" {
		switch result.Reason {
		case "Failed to query the upstream task status", "Upstream task not found":
			reason = "task_status_unavailable"
		default:
			reason = common.StoredMediaPolicyFailureCode(result.Reason)
		}
	}
	task.PrivateData.MediaFailure = reason
}

// TaskMediaFailure reads only known keys, fixed historical policy sentences
// and the documented failed Video Specials receipt. Never scan old prompts.
func TaskMediaFailure(task *model.Task) string {
	if task.Status != model.TaskStatusFailure && task.Status != model.TaskStatusSubmitFailed {
		return ""
	}
	if task.PrivateData.MediaFailure == "task_timeout" {
		// A linked async source can disappear after its retention window.
		// A failed receipt cannot promise that polling will recover it.
		return "task_status_unavailable"
	}
	if reason := task.PrivateData.MediaFailure; mediaErrors[reason].Code != "" {
		return reason
	}
	if reason := common.StoredMediaPolicyFailureCode(task.FailReason); reason != "" {
		return reason
	}
	if task.Platform == constant.TaskPlatformVideoSpecials && len(task.Data) <= 64<<10 {
		var stored struct {
			Status  string `json:"status"`
			Code    string `json:"error_code"`
			Message string `json:"error_message"`
		}
		if common.Unmarshal(task.Data, &stored) == nil && stored.Status == "failed" {
			return upstreamMediaFailure(stored.Code, "", stored.Message, "")
		}
	}
	return ""
}

// MediaReceiptError keeps the public ID tied to this HTTP request, not to
// the request that created the task or to a provider's request.
func MediaReceiptError(c *gin.Context, task *model.Task, fallback string) (*relaydto.MediaError, string) {
	if task.Status != model.TaskStatusFailure {
		return nil, ""
	}
	reason := TaskMediaFailure(task)
	if reason == "" {
		reason = fallback
	}
	var id string
	if c != nil {
		id = c.GetString(common.RequestIdKey)
	}
	failure := localizedMediaError(c, reason, task.PrivateData.ClientRequest)
	if message := LecAPITaskMessage(c, task); message != "" {
		failure.Message = message
	}
	return failure, id
}
