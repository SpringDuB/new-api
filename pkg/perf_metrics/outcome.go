package perfmetrics

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"github.com/QuantumNous/new-api/common"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/types"
)

type Outcome string

const (
	OutcomeSuccess Outcome = "success"
	OutcomeFailure Outcome = "failure"
	OutcomeIgnored Outcome = "ignored"
)

// ClassifyRelayOutcome decides whether one finished relay counts as a health
// sample. Business rejections and cancellations during generation are not
// samples; a stream already completed normally without errors remains eligible
// after its context is canceled, and so does an error-free non-stream response,
// since a proxy may close the connection right after it is written.
// Classification is independent of retries, channel disabling and billing.
func ClassifyRelayOutcome(ctx context.Context, info *relaycommon.RelayInfo, apiErr *types.NewAPIError) Outcome {
	if info == nil || info.PerformanceBusinessRejection {
		return OutcomeIgnored
	}
	stream := info.StreamStatus.OutcomeSnapshot()
	completedNormally := apiErr == nil
	if info.StreamStatus != nil {
		completedNormally = completedNormally &&
			stream.Response == relaycommon.ResponseOutcomeCompleted &&
			(stream.EndReason == relaycommon.StreamEndReasonEOF || stream.EndReason == relaycommon.StreamEndReasonDone) &&
			!stream.HasErrors && info.StreamStatus.EndError == nil
	}
	if ctx != nil && ctx.Err() == context.Canceled && !completedNormally {
		return OutcomeIgnored
	}
	if apiErr != nil && errors.Is(apiErr, context.Canceled) {
		return OutcomeIgnored
	}
	if stream.Response == relaycommon.ResponseOutcomeFailed {
		var reason string
		if apiErr != nil {
			reason = rootAPIError(apiErr).Error()
		} else if info.StreamStatus.EndError != nil {
			reason = info.StreamStatus.EndError.Error()
		}
		return ClassifyStreamFailure(stream, reason)
	}
	if apiErr != nil {
		root := rootAPIError(apiErr)
		local := root.GetErrorType() == types.ErrorTypeNewAPIError
		return classifyFailure(local, string(root.GetErrorCode()), root.ToOpenAIError().Type, root.StatusCode, root.Error())
	}
	deadlineExceeded := info.StreamStatus != nil && errors.Is(info.StreamStatus.EndError, context.DeadlineExceeded)
	if stream.Response == relaycommon.ResponseOutcomeCancelled || stream.EndReason == relaycommon.StreamEndReasonPingFail {
		return OutcomeIgnored
	}
	if stream.EndReason == relaycommon.StreamEndReasonClientGone && !deadlineExceeded {
		return OutcomeIgnored
	}
	if stream.Response == relaycommon.ResponseOutcomeIncomplete {
		if stream.IncompleteReason == "max_output_tokens" || stream.IncompleteReason == "max_tokens" {
			return OutcomeSuccess
		}
		if isRequestRejectionCode(stream.IncompleteReason) {
			return OutcomeIgnored
		}
		return OutcomeFailure
	}
	if stream.HasErrors || deadlineExceeded {
		return OutcomeFailure
	}
	switch stream.EndReason {
	case relaycommon.StreamEndReasonTimeout, relaycommon.StreamEndReasonScannerErr, relaycommon.StreamEndReasonPanic:
		return OutcomeFailure
	}
	if stream.ExpectsTerminal && stream.Response == relaycommon.ResponseOutcomeUnknown && stream.EndReason != relaycommon.StreamEndReasonDone {
		return OutcomeFailure
	}
	return OutcomeSuccess
}

// rootAPIError follows host wrappers back to the error that describes what
// actually happened, e.g. an upstream credential error re-wrapped as a local
// invalid request.
func rootAPIError(apiErr *types.NewAPIError) *types.NewAPIError {
	for {
		var inner *types.NewAPIError
		if !errors.As(apiErr.Unwrap(), &inner) || inner == apiErr {
			return apiErr
		}
		apiErr = inner
	}
}

// Providers use both snake_case and CamelCase, sometimes with a parameter
// suffix (e.g. InvalidParameter.Seed). Keep the accepted subjects explicit:
// invalid credentials, model IDs and upstream responses are provider failures.
var invalidInputCode = regexp.MustCompile(`^(?:invalid|missing|unsupported|illegal)(?:` +
	`(?:request)?param(?:eter)?s?|argument|input|prompt|duration|resolution|aspectratio|references?|` +
	`(?:reference|input)?(?:image|video|audio|file|media|material)(?:s|url|type|format|size|duration|resolution|aspectratio|count)?` +
	`)$`)

func isRequestRejectionCode(code string) bool {
	if code == "" || len(code) > 128 {
		return false
	}
	if common.MediaPolicyFailureCode(code, "") != "" {
		return true
	}
	code = strings.ToLower(strings.TrimSpace(code))
	code = strings.ReplaceAll(strings.ReplaceAll(code, "_", ""), "-", "")
	switch code {
	case "contentmoderationfailed", "moderationfailed", "moderationblocked", "contentfiltered", "contentblocked",
		"contentfilter", "contentpolicyviolation", "contentpolicyrejection", "contentpolicyerror", "contentmoderationblocked",
		"safetyviolation", "responsibleaipolicyviolation", "datainspectionfailed", "inputdatainspectionfailed", "outputdatainspectionfailed",
		"copyrightviolation", "copyrightinfringement", "copyrightrestricted", "copyrightrestriction", "copyrightblocked",
		"contentcopyrightviolation", "copyrightedcontent", "copyrightpolicyviolation", "thirdpartycontent", "contentsimilarityblocked",
		"outputpolicyrejected", "inputpolicyrejected", "upstreampolicyrefusaltext", "videocanvasmediacountlimit",
		"invalidrequest", "invalidrequesterror", "contextlengthexceeded", "parametervalidationfailed", "parameteroutofrange",
		"imagetoolarge", "filetoolarge", "videotoolong", "prompttoolong", "toomanyimages", "toomanyreferenceimages":
		return true
	}
	subject, _, _ := strings.Cut(code, ".")
	return strings.HasSuffix(subject, "sensitivecontentdetected") || invalidInputCode.MatchString(subject)
}

// Require both an input subject and an explicit constraint failure. A timeout
// while fetching a reference file or calling a checker remains a failure.
var invalidInputReason = regexp.MustCompile(`(?i)` +
	`(?:参数|提示词|素材|参考图|图片|图像|视频|音频|文件|分辨率|宽高比|时长)(?:格式|类型|尺寸|大小|时长|数量|比例|分辨率|宽高比)?` +
	`(?:不合规|不合法|无效|不符合要求|不符合规范|不支持|超出限制|超过限制|超出范围)|` +
	`(?:无效的?|不支持的?|缺少(?:必填)?)(?:参数|参考素材|参考图|图片格式|视频格式|音频格式|文件格式|分辨率)|` +
	`(?:素材|参考图(?:片)?|参考视频|参考音频|音视频)(?:合计)?数量(?:超过所选模型限制|超限)|` +
	`(?:参考图(?:片)?|参考视频|参考音频)最多(?:上传)?\s*\d+\s*(?:张|段|个)|` +
	`时长\s*(?:超过\s*\d+(?:\.\d+)?\s*秒上限|\d+(?:\.\d+)?\s*秒超出范围)|` +
	`\b(?:invalid|missing|unsupported) (?:request parameters?|parameters?|arguments?|resolution|aspect ratio|duration|` +
	`(?:reference|input) (?:image|video|audio|file|media)|(?:image|video|audio|file|media) (?:format|size|type|duration))\b|` +
	`\b(?:duration|resolution|aspect_ratio) must be (?:one of|between)|` +
	`\bparameter [^\r\n]{1,80} (?:is not valid|is invalid|is required|is out of range)\b`)

// Older task drivers may provide only a reason, including a code prefix like
// DataInspectionFailed: ... . Do not search arbitrary response or request JSON.
func isRequestRejectionReason(code, reason string) bool {
	// Scan only the start of a diagnostic, which can include a very large payload.
	reason = strings.TrimSpace(reason[:min(len(reason), 4096)])
	reason, _, _ = strings.Cut(reason, ", body: ")
	if reason == "" || strings.HasPrefix(reason, "{") || strings.HasPrefix(reason, "[") {
		return false
	}
	if common.StoredMediaPolicyFailureCode(reason) != "" || common.MediaPolicyFailureCode(code, reason) != "" {
		return true
	}
	prefix, _, hasDetail := strings.Cut(reason, ":")
	// "Safety: service unavailable" names a component, not a moderation result.
	if isRequestRejectionCode(prefix) && (!hasDetail || !strings.EqualFold(strings.TrimSpace(prefix), "safety")) {
		return true
	}
	reason = strings.ToLower(reason)
	switch strings.TrimRight(reason, ".。!！") {
	case "内容审核失败", "内容审查失败", "content moderation failed", "content filtered":
		return true
	}
	for _, refusal := range []string{
		"审核被卡，请调整提示词", "未通过审核", "未通过上游审核", "审核未通过", "审核不通过", "审查未通过", "未通过内容审核", "未通过内容审查",
		"内容审核拦截", "内容审查拦截", "内容被拦截", "内容违规", "内容不合规", "素材违规", "违反内容政策", "违反了内容政策", "內容未通過上游審查",
		"违反了我们的内容政策", "生成的图片可能违反了关于", "版权限制", "受版权保护", "版权违规", "涉嫌侵权", "侵犯版权", "与第三方内容相似",
		"参数错误", "参数不正确", "缺少必填参数", "请求参数或格式不正确", "请求字段或类型不符合当前接口契约",
		"素材的组合或文件信息不符合生成要求", "提示词内容要求生成的画面比例和分辨率档次不一致",
		"blocked by content moderation", "blocked by the content filter", "rejected as a result of our safety system",
		"violates our content policy", "content policy violation", "content was filtered", "blocked by our safety system",
		"copyright restriction", "copyright infringement", "copyright violation", "blocked due to copyright", "similarity to third-party content",
		"may contain inappropriate content", "failed the safety check", "does not comply with our content policy", "rejected by the safety system",
		"image placeholders must match the number of reference files", "request parameters or format are invalid", "please check the request parameters",
		"no lecapi route supports this combination of resolution, duration and reference materials",
		"does not support video reference assets", "video references are not supported", "does not allow reference videos",
	} {
		if strings.Contains(reason, refusal) {
			return true
		}
	}
	return invalidInputReason.MatchString(reason)
}

// ClassifyStreamFailure accepts an optional diagnostic while it is still
// available to the event handler. StreamOutcome never retains the text.
func ClassifyStreamFailure(stream relaycommon.StreamOutcome, message string) Outcome {
	return classifyFailure(false, stream.ErrorCode, stream.ErrorType, stream.ErrorStatus, message)
}

// IsTaskBusinessRejection classifies a task from its structured error and
// any diagnostic supplied by the task adaptor.
func IsTaskBusinessRejection(code, errorType string, reasons ...string) bool {
	return classifyFailure(false, code, errorType, 0, reasons...) == OutcomeIgnored
}

func classifyFailure(local bool, code, errorType string, status int, reasons ...string) Outcome {
	code, errorType = strings.ToLower(strings.TrimSpace(code)), strings.ToLower(strings.TrimSpace(errorType))
	if local {
		if strings.HasPrefix(code, "violation_fee.") || isRequestRejectionCode(code) {
			return OutcomeIgnored
		}
		switch types.ErrorCode(code) {
		case types.ErrorCodeInvalidRequest, types.ErrorCodeSensitiveWordsDetected, types.ErrorCodeReadRequestBodyFailed,
			types.ErrorCodeConvertRequestFailed, types.ErrorCodeAccessDenied, types.ErrorCodeBadRequestBody,
			types.ErrorCodeInsufficientUserQuota, types.ErrorCodePreConsumeTokenQuotaFailed, types.ErrorCodePromptBlocked:
			return OutcomeIgnored
		}
		return OutcomeFailure
	}
	// Specific codes take precedence over broad protocol types, because
	// providers also report invalid credentials as invalid_request_error.
	for _, value := range []string{code, errorType} {
		switch value {
		case "invalid_api_key", "api_key_invalid", "api_key_expired", "api_key_service_blocked", "invalid_authentication",
			"authentication_error", "unauthenticated", "permission_denied", "permission_error", "access_denied",
			"insufficient_quota", "quota_exceeded", "resource_exhausted", "rate_limit_exceeded", "rate_limit_error",
			"overloaded_error", "server_error", "internal_error", "service_unavailable", "model_not_found", "model_unavailable", "no_available_channel",
			"provider_timeout", "video_channel_unavailable", "video_quota_exhausted", "model_unpublished", "upstream_service_unavailable",
			"insufficient_user_quota", "pre_consume_token_quota_failed":
			return OutcomeFailure
		}
		if strings.HasPrefix(value, "violation_fee.") || isRequestRejectionCode(value) {
			return OutcomeIgnored
		}
	}
	for _, reason := range reasons {
		if isRequestRejectionReason(code, reason) {
			return OutcomeIgnored
		}
	}
	switch status {
	case 400, 405, 409, 413, 415, 422:
		return OutcomeIgnored
	}
	return OutcomeFailure
}
