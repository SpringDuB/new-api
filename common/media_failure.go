package common

import (
	"cmp"
	"strings"

	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
)

const (
	MediaContentPolicyViolation   = "content_policy_violation"
	MediaContentSimilarityBlocked = "content_similarity_blocked"
	mediaContentPolicyMessage     = "Content was rejected by the upstream safety check. Change the prompt or reference media and try again."
	mediaContentSimilarityMessage = "The generated image was blocked because it may resemble third-party content. Change the prompt and try again."
)

// MediaPolicyFailureCode recognizes explicit policy signals. Generic upstream
// codes require a known policy message, and do not suffice on their own.
func MediaPolicyFailureCode(code, message string) string {
	switch strings.ToLower(strings.TrimSpace(code)) {
	case MediaContentSimilarityBlocked:
		return MediaContentSimilarityBlocked
	case MediaContentPolicyViolation, "content_filter", "moderation_blocked", "safety_violations", "safety", "prompt_blocked", "sensitive_words_detected", "media_content_rejected":
		return MediaContentPolicyViolation
	case "invalid_request":
		message, _ = strings.CutPrefix(strings.TrimSpace(message), "400 ")
		if strings.HasPrefix(message, "非常抱歉，生成的图片可能违反了关于与第三方内容相似性的防护限制") {
			return MediaContentSimilarityBlocked
		}
	case "video_generation_execution_failed":
		if strings.HasPrefix(strings.TrimSpace(message), "审核被卡，请调整提示词、参考素材后重新提交") {
			return MediaContentPolicyViolation
		}
	}
	return ""
}

// UpstreamTaskError reads only error fields. A gateway may also wrap a
// fail_to_fetch_task response in invalid_request. Never unwrap arbitrary text.
func UpstreamTaskError(body []byte) types.OpenAIError {
	upstream := decodeTaskError(body)
	for range 2 {
		if upstream.Code != "fail_to_fetch_task" && upstream.Code != "invalid_request" {
			break
		}
		if !strings.HasPrefix(strings.TrimSpace(upstream.Message), "{") {
			break
		}
		next := decodeTaskError([]byte(upstream.Message))
		if upstream.Code == "invalid_request" && next.Code != "fail_to_fetch_task" {
			break
		}
		upstream = next
	}
	return upstream
}

// A provider may return just an error code, with no message, or a flat
// error_code/error_message pair. Only inspect error fields, never echoed input.
func decodeTaskError(body []byte) types.OpenAIError {
	var response struct {
		dto.GeneralErrorResponse
		Code         any    `json:"code"`
		Type         string `json:"type"`
		ErrorCode    any    `json:"error_code"`
		Param        string `json:"param"`
		ErrorType    string `json:"error_type"`
		ErrorMessage string `json:"error_message"`
	}
	if Unmarshal(body, &response) != nil {
		return types.OpenAIError{Message: string(body)}
	}
	var upstream types.OpenAIError
	if len(response.Error) > 0 && GetJsonType(response.Error) == "object" {
		_ = Unmarshal(response.Error, &upstream)
	}
	if upstream.Code == nil {
		upstream.Code = cmp.Or(response.ErrorCode, response.Code)
	}
	upstream.Type = cmp.Or(upstream.Type, response.ErrorType, response.Type)
	if upstream.Message == "" {
		upstream.Message = cmp.Or(response.ErrorMessage, response.ToMessage())
	}
	// Only classify the error itself, never metadata appended by WithOpenAIError.
	return types.OpenAIError{Code: upstream.Code, Type: upstream.Type, Message: upstream.Message, Param: cmp.Or(upstream.Param, response.Param)}
}

// MediaPolicyFailureMessage returns the safe English source text for a known code.
func MediaPolicyFailureMessage(code string) string {
	switch code {
	case MediaContentPolicyViolation:
		return mediaContentPolicyMessage
	case MediaContentSimilarityBlocked:
		return mediaContentSimilarityMessage
	default:
		return ""
	}
}

// StoredMediaPolicyFailureCode accepts only the gateway's fixed public text.
func StoredMediaPolicyFailureCode(reason string) string {
	switch reason {
	case mediaContentPolicyMessage:
		return MediaContentPolicyViolation
	case mediaContentSimilarityMessage:
		return MediaContentSimilarityBlocked
	default:
		return ""
	}
}
