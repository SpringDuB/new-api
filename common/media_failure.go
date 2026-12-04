package common

import "strings"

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
	case MediaContentPolicyViolation, "content_filter", "moderation_blocked", "safety_violations", "safety", "prompt_blocked", "sensitive_words_detected":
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

// MediaPolicyFailureFromResponse reads the two common JSON error envelopes.
func MediaPolicyFailureFromResponse(body []byte) string {
	type failure struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	}
	var response struct {
		failure
		Error failure `json:"error"`
	}
	if Unmarshal(body, &response) != nil {
		return ""
	}
	if code := MediaPolicyFailureCode(response.Error.Code, response.Error.Message); code != "" {
		return code
	}
	return MediaPolicyFailureCode(response.Code, response.Message)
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
