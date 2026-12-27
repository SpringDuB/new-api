package openai

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relay/helper"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"

	"github.com/MoeForge/moego/ojson"
	"github.com/gin-gonic/gin"
)

// OpenaiImageHandler handles non-streaming OpenAI image responses
// (generations/edits), returning the parsed usage for billing.
func OpenaiImageHandler(c *gin.Context, info *relaycommon.RelayInfo, resp *http.Response) (*dto.Usage, *types.NewAPIError) {
	defer service.CloseResponseBodyGracefully(resp)

	responseBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, types.NewOpenAIError(err, types.ErrorCodeReadResponseBodyFailed, http.StatusInternalServerError)
	}

	var usageResp dto.SimpleResponse
	err = common.Unmarshal(responseBody, &usageResp)
	if err != nil {
		return nil, types.NewOpenAIError(err, types.ErrorCodeBadResponseBody, http.StatusInternalServerError)
	}

	count := openaiImageResponseCount(responseBody)
	responseBody, apiErr := publicImageResponse(c, responseBody, usageResp.GetOpenAIError(), resp.StatusCode, count)
	if apiErr != nil {
		return nil, apiErr
	}
	info.UpdateImageCount(count)
	service.IOCopyBytesGracefully(c, resp, responseBody)

	normalizeOpenAIUsage(&usageResp.Usage)
	applyUsagePostProcessing(info, &usageResp.Usage, responseBody)
	return &usageResp.Usage, nil
}

// A completed payload can also contain an error or diagnostic fields. Keep
// the actual image and its protocol fields without copying those diagnostics.
func cleanImageOutput(item ojson.Result) ([]byte, error) {
	fields := make(map[string]common.RawMessage)
	for _, key := range []string{"type", "created", "created_at", "background", "output_format", "size", "quality", "usage",
		"url", "b64_json", "revised_prompt", "image_url", "image_urls", "images", "data"} {
		if field := item.Get(key); field.Exists() {
			fields[key] = common.StringToByteSlice(field.Raw)
		}
	}
	return common.Marshal(fields)
}

// Some providers send errors in HTTP 200 responses, including individual
// data slots. Never replace a usable image with a failure or bill a failed
// slot. The original count is shared with the normal settlement path.
func publicImageResponse(c *gin.Context, body []byte, upstream *types.OpenAIError, status int, count int64) ([]byte, *types.NewAPIError) {
	if upstream == nil && !bytes.Contains(body, []byte(`"error`)) && !bytes.Contains(body, []byte(`"code"`)) {
		return body, nil
	}
	code := ojson.GetBytesNoCopy(body, "error_code").String()
	hasError := upstream != nil && (upstream.Type != "" || upstream.Code != nil || upstream.Message != "") || code != "" && code != "0"
	if count == 0 {
		reason := service.MediaFailureFromResponse(body)
		if reason != "" {
			c.Set(service.MediaFailureContextKey, reason)
		}
		if hasError || reason != "" {
			if upstream != nil {
				return nil, types.WithOpenAIError(*upstream, status)
			}
			if len(body) <= 64<<10 {
				return nil, types.WithOpenAIError(common.UpstreamTaskError(body), status)
			}
			return nil, types.WithOpenAIError(types.OpenAIError{Type: "upstream_error", Message: "Image generation failed"}, status)
		}
	} else if hasError {
		var err error
		body, err = cleanImageOutput(ojson.GetBytesNoCopy(body, "@this"))
		if err != nil {
			return nil, types.NewOpenAIError(err, types.ErrorCodeBadResponseBody, http.StatusInternalServerError)
		}
	}
	items := ojson.GetBytesNoCopy(body, "data")
	if !items.IsArray() && !items.IsObject() {
		return body, nil
	}
	var failures []model.ImageItemFailure
	var doc *ojson.Doc
	var apiErr *types.NewAPIError
	index := 0
	visit := func(_, item ojson.Result) bool {
		slot := index
		index++
		if failure := item.Get("error"); !failure.Exists() || failure.Raw == "null" {
			return true
		}
		raw := common.StringToByteSlice(item.Raw)
		reason := service.MediaFailureFromResponse(raw)
		if reason == "" {
			reason = "image_generation_failed"
		}
		if count == 0 {
			c.Set(service.MediaFailureContextKey, reason)
			diagnostic := types.OpenAIError{Type: "upstream_error", Message: "Image generation failed"}
			if len(raw) <= 64<<10 {
				diagnostic = common.UpstreamTaskError(raw)
			}
			apiErr = types.WithOpenAIError(diagnostic, status)
			return false
		}
		if doc == nil {
			doc = ojson.NewDoc(body)
		}
		path := "data"
		if items.IsArray() {
			path = fmt.Sprintf("data.%d", slot)
		}
		var safe []byte
		var err error
		for range service.OpenAIImagePayloads(item) {
			safe, err = cleanImageOutput(item)
			break
		}
		if safe == nil && err == nil {
			failures = append(failures, model.ImageItemFailure{Index: slot, Reason: reason})
			safe, err = common.Marshal(gin.H{"error": service.PublicMediaError(c, reason)})
		}
		if err == nil {
			err = doc.SetRawBytes(path, safe)
		}
		if err != nil {
			apiErr = types.NewOpenAIError(err, types.ErrorCodeBadResponseBody, http.StatusInternalServerError)
			return false
		}
		return true
	}
	if items.IsArray() {
		items.ForEach(visit)
	} else {
		visit(ojson.Result{}, items)
	}
	if apiErr != nil {
		return nil, apiErr
	}
	if len(failures) > 0 {
		c.Set(service.ImageItemErrorsContextKey, failures)
	}
	if doc != nil {
		body = doc.Bytes()
	}
	return body, nil
}

// openaiImageResponseCount counts billable images in an OpenAI-format image
// response body. After expanding grouped outputs into individual payloads,
// the count is the larger of the url-bearing and the
// b64_json-bearing entry counts: a standard response uses one response_format
// so this equals the entry count, an upstream that splits one image into a url
// entry and a b64_json entry bills once, and entries without any image payload
// bill nothing. A zero result leaves the requested quantity in place because
// UpdateImageCount ignores non-positive counts.
func openaiImageResponseCount(responseBody []byte) int64 {
	var urls, b64s int64
	for item := range service.OpenAIImagePayloads(service.OpenAIImageOutput(responseBody)) {
		if item.URL.Str != "" {
			urls++
		}
		if item.Base64.Str != "" {
			b64s++
		}
	}
	return max(urls, b64s)
}

// normalizeOpenAIUsage maps the OpenAI Images usage shape (input_tokens /
// output_tokens / input_tokens_details / output_tokens_details) onto the
// canonical prompt/completion fields. It is used only on the OpenAI image
// relay paths (generations/edits, streaming and non-streaming): the image
// API never returns prompt_tokens / completion_tokens, so the overwrite (=)
// semantics here are equivalent to the previous additive (+=) behavior while
// avoiding any future double-counting if both field sets are ever populated.
// Do not reuse this on chat/embedding paths without revisiting the overwrite
// semantics.
func normalizeOpenAIUsage(usage *dto.Usage) {
	if usage == nil {
		return
	}
	if usage.InputTokens != 0 {
		usage.PromptTokens = usage.InputTokens
	}
	if usage.OutputTokens != 0 {
		usage.CompletionTokens = usage.OutputTokens
	}
	if usage.InputTokensDetails != nil {
		usage.PromptTokensDetails = usage.InputTokensDetails.Clone()
	}
	if usage.OutputTokensDetails != nil {
		usage.CompletionTokenDetails = *usage.OutputTokensDetails
	}
	if usage.TotalTokens == 0 {
		usage.TotalTokens = usage.PromptTokens + usage.CompletionTokens
	}
}

func OpenaiImageStreamHandler(c *gin.Context, info *relaycommon.RelayInfo, resp *http.Response) (*dto.Usage, *types.NewAPIError) {
	if resp == nil || resp.Body == nil {
		logger.LogError(c, common.LogText("invalid image stream response"))
		return nil, types.NewOpenAIError(fmt.Errorf("invalid response"), types.ErrorCodeBadResponse, http.StatusInternalServerError)
	}

	contentType := strings.ToLower(resp.Header.Get("Content-Type"))
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return OpenaiImageHandler(c, info, resp)
	}
	if !strings.Contains(contentType, "text/event-stream") {
		return openaiImageJSONAsStreamHandler(c, info, resp)
	}
	// Reuse the shared streaming engine (helper.StreamScannerHandler) so the
	// image streaming path gets the same ping keepalive, streaming-timeout
	// watchdog, client-disconnect detection, panic recovery and goroutine
	// cleanup as every other relay stream. The scanner delivers only the
	// "data:" payload, so the SSE "event:" line is rebuilt from the JSON "type"
	// field (real OpenAI image events keep event == type).
	usage := &dto.Usage{}
	var lastStreamData []byte
	var completedImages int64

	helper.StreamScannerHandler(c, resp, info, func(data string, sr *helper.StreamResult) {
		raw := common.StringToByteSlice(data)
		lastStreamData = raw
		isError := isOpenAIImageStreamErrorEvent(raw)
		var chunk struct {
			Type  string    `json:"type"`
			Usage dto.Usage `json:"usage"`
		}
		if err := common.Unmarshal(raw, &chunk); err == nil {
			normalizeOpenAIUsage(&chunk.Usage)
			if service.ValidUsage(&chunk.Usage) {
				usage = &chunk.Usage
			}
			if chunk.Type == "image_generation.completed" || chunk.Type == "image_edit.completed" {
				completedImages++
				if isError {
					item := ojson.GetBytesNoCopy(raw, "@this")
					for range service.OpenAIImagePayloads(item) {
						if safe, err := cleanImageOutput(item); err == nil {
							raw, isError = safe, false
						}
						break
					}
				}
			}
		}
		if isError {
			sr.Error(fmt.Errorf("%s", extractOpenAIImageStreamErrorMessage(raw)))
			reason := service.MediaFailureFromResponse(raw)
			if reason == "" {
				reason = "image_generation_failed"
			}
			c.Set(service.MediaFailureContextKey, reason)
			event := "error"
			if chunk.Type == "upstream_error" {
				event = chunk.Type
			}
			failure := service.PublicMediaError(c, reason)
			payload := gin.H{"type": event, "error": failure, "code": failure.Code, "message": failure.Message}
			if id := c.GetString(common.RequestIdKey); id != "" {
				payload["request_id"] = id
			}
			raw, _ = common.Marshal(payload)
		}
		if err := writeOpenaiImageStreamChunk(c, raw); err != nil {
			sr.Stop(err)
		}
	})

	// StreamScannerHandler consumes the upstream [DONE]; re-emit it so the
	// client still receives a terminal data: [DONE].
	if info.StreamStatus != nil && info.StreamStatus.EndReason == relaycommon.StreamEndReasonDone {
		helper.Done(c)
	}

	applyUsagePostProcessing(info, usage, lastStreamData)
	// Only trust completedImages when upstream finished the stream (done/eof).
	// On client-side aborts (client_gone, or handler_stop from a failed client
	// write) the counter undercounts what upstream actually generated and
	// charged, so keep the requested n — otherwise a client could pay for one
	// image by disconnecting right after the first completed event. The abort
	// guard only blocks lowering the charge: if completed events already
	// exceed the recorded n, bill the higher actual count regardless.
	if info.StreamStatus != nil {
		upstreamFinished := info.StreamStatus.EndReason == relaycommon.StreamEndReasonDone ||
			info.StreamStatus.EndReason == relaycommon.StreamEndReasonEOF
		if upstreamFinished || completedImages > int64(info.RequestedImageCount()) {
			info.UpdateImageCount(completedImages)
		}
	}
	return usage, nil
}

// writeOpenaiImageStreamChunk rebuilds the SSE frame for an image stream chunk:
// it emits an "event:" line derived from the JSON "type" field (when present)
// followed by the verbatim "data:" payload, mirroring helper.ResponseChunkData.
func writeOpenaiImageStreamChunk(c *gin.Context, data []byte) error {
	var payload struct {
		Type string `json:"type"`
	}
	_ = common.Unmarshal(data, &payload)
	if eventName := strings.TrimSpace(payload.Type); eventName != "" {
		return helper.ResponseChunkData(c, dto.ResponsesStreamResponse{Type: eventName}, string(data))
	}
	return helper.StringData(c, string(data))
}

// isOpenAIImageStreamErrorEvent detects upstream error chunks by JSON content
// only ("type" of error/upstream_error, or a non-empty "error" field). The SSE
// "event:" line is not available here: StreamScannerHandler delivers only the
// "data:" payload. A payload carrying just a "message" key is deliberately NOT
// treated as an error to avoid false positives.
func isOpenAIImageStreamErrorEvent(data []byte) bool {
	var payload struct {
		Type  string            `json:"type"`
		Error common.RawMessage `json:"error"`
	}
	if err := common.Unmarshal(data, &payload); err != nil {
		return false
	}
	payloadType := strings.ToLower(strings.TrimSpace(payload.Type))
	return payloadType == "error" || payloadType == "upstream_error" || len(payload.Error) > 0 && string(payload.Error) != "null"
}

func extractOpenAIImageStreamErrorMessage(data []byte) string {
	if len(data) == 0 {
		return "upstream image stream returned error event"
	}
	var payload struct {
		Message string            `json:"message"`
		Error   common.RawMessage `json:"error"`
	}
	if err := common.Unmarshal(data, &payload); err != nil {
		return "upstream image stream returned error event"
	}
	if msg := strings.TrimSpace(payload.Message); msg != "" {
		return msg
	}
	if len(payload.Error) > 0 {
		var nested struct {
			Message string `json:"message"`
		}
		if err := common.Unmarshal(payload.Error, &nested); err == nil {
			if msg := strings.TrimSpace(nested.Message); msg != "" {
				return msg
			}
		}
		if msg := strings.TrimSpace(common.JsonRawMessageToString(payload.Error)); msg != "" {
			return msg
		}
	}
	return "upstream image stream returned error event"
}

func openaiImageJSONAsStreamHandler(c *gin.Context, info *relaycommon.RelayInfo, resp *http.Response) (*dto.Usage, *types.NewAPIError) {
	c.Set(relaycommon.ImageJSONAsStreamKey, true)
	defer service.CloseResponseBodyGracefully(resp)

	responseBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, types.NewOpenAIError(err, types.ErrorCodeReadResponseBodyFailed, http.StatusInternalServerError)
	}

	// Only decode usage/error. Do not Unmarshal data[] into dto.ImageResponse —
	// b64_json values are large and would be copied into Go strings then
	// re-marshaled for each SSE event.
	var usageResp dto.SimpleResponse
	if err := common.Unmarshal(responseBody, &usageResp); err != nil {
		return nil, types.NewOpenAIError(err, types.ErrorCodeBadResponseBody, http.StatusInternalServerError)
	}
	count := openaiImageResponseCount(responseBody)
	responseBody, apiErr := publicImageResponse(c, responseBody, usageResp.GetOpenAIError(), resp.StatusCode, count)
	if apiErr != nil {
		return nil, apiErr
	}
	normalizeOpenAIUsage(&usageResp.Usage)
	applyUsagePostProcessing(info, &usageResp.Usage, responseBody)

	info.UpdateImageCount(count)

	helper.SetEventStreamHeaders(c)
	c.Status(http.StatusOK)

	created := ojson.GetBytes(responseBody, "created").Int()
	if created == 0 {
		created = time.Now().Unix()
	}
	if info != nil {
		info.SetFirstResponseTime()
	}

	validUsage := service.ValidUsage(&usageResp.Usage)
	var usageJSON []byte
	if validUsage {
		usageJSON, err = common.Marshal(usageResp.Usage)
		if err != nil {
			return nil, types.NewOpenAIError(err, types.ErrorCodeBadResponseBody, http.StatusInternalServerError)
		}
	}

	emitted := 0
	failures := service.ImageItemErrors(c)
	for image := range service.OpenAIImagePayloads(service.OpenAIImageOutput(responseBody)) {
		payload := ojson.NewDocString(`{"type":"image_generation.completed"}`)
		if err := payload.Set("created_at", created); err != nil {
			return nil, types.NewOpenAIError(err, types.ErrorCodeBadResponseBody, http.StatusInternalServerError)
		}
		if emitted == 0 && len(failures) > 0 {
			encoded, _ := common.Marshal(failures)
			if err := payload.SetRawBytes("image_errors", encoded); err != nil {
				return nil, types.NewOpenAIError(err, types.ErrorCodeBadResponseBody, http.StatusInternalServerError)
			}
		}
		if validUsage {
			if err := payload.SetRawBytes("usage", usageJSON); err != nil {
				return nil, types.NewOpenAIError(err, types.ErrorCodeBadResponseBody, http.StatusInternalServerError)
			}
		}
		// The event keeps its field order with b64_json last. The Doc writes
		// the event once, so the large blob is copied only into the output.
		for _, field := range []struct {
			name  string
			value ojson.Result
		}{{"url", image.URL}, {"revised_prompt", image.RevisedPrompt}, {"b64_json", image.Base64}} {
			if field.value.Str == "" {
				continue
			}
			if err := payload.SetRaw(field.name, field.value.Raw); err != nil {
				return nil, types.NewOpenAIError(err, types.ErrorCodeBadResponseBody, http.StatusInternalServerError)
			}
		}
		if writeErr := helper.ResponseChunkData(c, dto.ResponsesStreamResponse{Type: "image_generation.completed"}, payload.String()); writeErr != nil {
			if info != nil && info.StreamStatus != nil {
				info.StreamStatus.SetEndReason(relaycommon.StreamEndReasonClientGone, writeErr)
			}
			return &usageResp.Usage, nil
		}
		emitted++
	}
	if err := writeOpenaiImageStreamDone(c); err != nil {
		if info != nil && info.StreamStatus != nil {
			info.StreamStatus.SetEndReason(relaycommon.StreamEndReasonClientGone, err)
		}
		return &usageResp.Usage, nil
	}
	if info != nil {
		info.ReceivedResponseCount += emitted
		if info.StreamStatus == nil {
			info.StreamStatus = relaycommon.NewStreamStatus()
		}
		info.StreamStatus.SetEndReason(relaycommon.StreamEndReasonDone, nil)
	}
	return &usageResp.Usage, nil
}

func writeOpenaiImageStreamDone(c *gin.Context) error {
	return helper.StringData(c, "[DONE]")
}
