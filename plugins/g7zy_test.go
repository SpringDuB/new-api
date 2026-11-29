package plugins

import (
	"bytes"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	taskplugin "github.com/QuantumNous/new-api/relay/channel/task/jsplugin"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestG7ZYVideoSubmission(t *testing.T) {
	generation := jsplugin.DefaultRegistry.Generation()
	plugin, found := generation.Get("g7zy")
	require.True(t, found)
	adaptor := taskplugin.New(plugin)
	assert.True(t, adaptor.DisableSubmitRetry())
	const base = "https://gateway.example/v1/"
	for _, tc := range []struct {
		model                    string
		min, max, defaultSeconds int
	}{
		{"fh-magi2", 4, 30, 5}, {"vm-magi2", 4, 12, 5}, {"seedance_v2.0_fast", 4, 15, 15},
		{"seedance_v2.5", 4, 30, 30}, {"seedance_v2.5_full", 5, 30, 30},
	} {
		t.Run(tc.model, func(t *testing.T) {
			binding, ok := generation.LookupEndpoint(http.MethodPost, "/v1/videos", tc.model)
			require.True(t, ok)
			assert.Same(t, plugin, binding.Plugin)
			body := map[string]any{"model": "channel-alias", "prompt": "a boat", "face_privacy": false, "max_cost": 0.5, "input_reference": "https://cdn.example/ref.png"}
			driver := map[string]any{"model": "channel-alias", "upstreamModel": tc.model, "baseUrl": base, "apiKey": "fixture", "publicTaskId": "task_public_1", "requestBody": body}
			var req struct {
				URL     string
				Headers map[string]string
				Body    map[string]any
			}
			require.NoError(t, plugin.Engine.CallInto(t.Context(), &req, "buildSubmitRequest", driver))
			assert.Equal(t, base+"videos", req.URL)
			assert.Equal(t, "Bearer fixture", req.Headers["Authorization"])
			assert.Equal(t, "task_public_1", req.Headers["Idempotency-Key"])
			assert.Equal(t, map[string]any{"model": tc.model, "prompt": "a boat", "face_privacy": false, "max_cost": 0.5,
				"billing_mode": "per_video", "seconds": float64(tc.defaultSeconds), "files": []any{map[string]any{"url": "https://cdn.example/ref.png"}}}, req.Body)
			for _, seconds := range []int{tc.min, tc.max} {
				body["seconds"] = seconds
				require.NoError(t, plugin.Engine.CallInto(t.Context(), &req, "buildSubmitRequest", driver))
				assert.Equal(t, float64(seconds), req.Body["seconds"])
				var usage map[string]float64
				require.NoError(t, plugin.Engine.CallInto(t.Context(), &usage, "extractUsage", driver))
				assert.Equal(t, map[string]float64{"requests": 1}, usage)
			}
			for _, invalid := range []any{nil, 4.5, tc.min - 1, tc.max + 1} {
				body["seconds"] = invalid
				_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", driver)
				require.ErrorContains(t, err, "seconds must be an integer")
			}
		})
	}

	for _, tc := range []struct {
		field     string
		value     any
		errorText string
	}{
		{"n", 2, "one video"}, {"billing_mode", "per_second", "per_video"}, {"max_cost", -1, "max_cost"},
		{"face_privacy", "false", "boolean"}, {"metadata", map[string]any{"seconds": 4000}, "unsupported"},
		{"files", []any{map[string]any{"url": "https://cdn.example/ref.png", "data": "abc"}}, "each reference"},
	} {
		t.Run(tc.field, func(t *testing.T) {
			ctx := map[string]any{"model": "vm-magi2", "body": map[string]any{"kind": "json", "value": map[string]any{"prompt": "boat", tc.field: tc.value}}}
			_, err := plugin.Engine.CallPath(t.Context(), "protocols", []string{"openai_video", "decodeRequest"}, ctx)
			require.ErrorContains(t, err, tc.errorText)
		})
	}
}

func TestG7ZYMultipartThroughAdaptor(t *testing.T) {
	plugin, found := jsplugin.DefaultRegistry.Generation().Get("g7zy")
	require.True(t, found)
	const model = "seedance_v2.5_full"
	var input bytes.Buffer
	writer := multipart.NewWriter(&input)
	fields := map[string][]string{"model": {model}, "prompt": {"harbor"}, "seconds": {"6"}, "face_privacy": {"false"}, "max_cost": {"3.75"}, "size": {"1280x720"}}
	for name, values := range fields {
		require.NoError(t, writer.WriteField(name, values[0]))
	}
	for _, file := range []string{"one.png", "two.mp4"} {
		part, err := writer.CreateFormFile("files[]", file)
		require.NoError(t, err)
		_, err = io.WriteString(part, file+"-bytes")
		require.NoError(t, err)
	}
	require.NoError(t, writer.Close())
	var decoded struct {
		Action      string
		RequestBody map[string]any
	}
	ctx := map[string]any{"model": model, "body": map[string]any{"kind": "multipart", "fields": fields, "files": []map[string]any{
		{"field": "files[]", "filename": "one.png"}, {"field": "files[]", "filename": "two.mp4"},
	}}}
	require.NoError(t, plugin.Engine.CallPathInto(t.Context(), &decoded, "protocols", []string{"openai_video", "decodeRequest"}, ctx))
	assert.Equal(t, "image_to_video", decoded.Action)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/videos", &input)
	c.Request.Header.Set("Content-Type", writer.FormDataContentType())
	c.Set("task_request", decoded.RequestBody)
	info := &relaycommon.RelayInfo{OriginModelName: model, TaskRelayInfo: &relaycommon.TaskRelayInfo{PublicTaskID: "task_pricing_test"}, ChannelMeta: &relaycommon.ChannelMeta{
		ChannelType: constant.ChannelTypeTaskPlugin, UpstreamModelName: model, ChannelBaseUrl: "https://vendor.example", ApiKey: "fixture",
	}}
	adaptor := taskplugin.New(plugin)
	adaptor.Init(info)
	require.Nil(t, adaptor.ValidateRequestAndSetAction(c, info))
	url, err := adaptor.BuildRequestURL(info)
	require.NoError(t, err)
	assert.Equal(t, "https://vendor.example/v1/videos/with-references/"+model, url)
	body, err := adaptor.BuildRequestBody(c, info)
	require.NoError(t, err)
	upstream := httptest.NewRequest(http.MethodPost, url, body)
	require.NoError(t, adaptor.BuildRequestHeader(c, upstream, info))
	assert.Equal(t, "task_pricing_test", upstream.Header.Get("Idempotency-Key"))
	require.NoError(t, upstream.ParseMultipartForm(1<<20))
	t.Cleanup(func() { _ = upstream.MultipartForm.RemoveAll() })
	for name, value := range map[string]string{"seconds": "6", "face_privacy": "false", "max_cost": "3.75", "size": "1280x720", "billing_mode": "per_video", "model": model} {
		assert.Equal(t, value, upstream.FormValue(name), name)
	}
	files := upstream.MultipartForm.File["files[]"]
	require.Len(t, files, 2)
	for i, file := range files {
		assert.Equal(t, []string{"one.png", "two.mp4"}[i], file.Filename)
		reader, err := file.Open()
		require.NoError(t, err)
		data, err := io.ReadAll(reader)
		require.NoError(t, err)
		require.NoError(t, reader.Close())
		assert.Equal(t, file.Filename+"-bytes", string(data))
	}
}

func TestG7ZYVideoLifecycle(t *testing.T) {
	plugin, ok := jsplugin.DefaultRegistry.Generation().Get("g7zy")
	require.True(t, ok)
	ctx := map[string]any{"taskId": "vid_123", "baseUrl": "https://vendor.example", "apiKey": "fixture"}
	var req map[string]any
	require.NoError(t, plugin.Engine.CallInto(t.Context(), &req, "buildQueryRequest", ctx))
	assert.Equal(t, "https://vendor.example/v1/videos/vid_123", req["url"])
	var public map[string]any
	require.NoError(t, plugin.Engine.CallPathInto(t.Context(), &public, "protocols", []string{"openai_video", "render"}, nil, map[string]any{
		"task_id": "task_public", "status": "SUCCESS",
		"data": map[string]any{"content_url": "https://download.example/private", "seconds": 4, "actual_cost": 0.5},
	}))
	assert.Equal(t, map[string]any{"content_url": "/v1/videos/task_public/content", "seconds": float64(4)}, public)
	for _, tc := range []struct{ id, status, want string }{
		{"vid_123", "processing", "IN_PROGRESS"}, {"vid_123", "completed", "SUCCESS"}, {"vid_123", "failed", "FAILURE"},
		{"vid_123", "cancelled", "FAILURE"}, {"vid_unknown", "completed", "UNKNOWN"}, {"vid_123", "unexpected", "UNKNOWN"},
	} {
		var result map[string]any
		body := map[string]any{"id": tc.id, "status": tc.status, "error_message": "input rejected"}
		require.NoError(t, plugin.Engine.CallInto(t.Context(), &result, "parseTaskResult", ctx, body))
		assert.Equal(t, tc.want, result["status"])
		if tc.want == "FAILURE" {
			assert.Equal(t, "input rejected", result["reason"])
		}
		var submitted struct {
			TaskID    string
			Immediate map[string]any
		}
		require.NoError(t, plugin.Engine.CallInto(t.Context(), &submitted, "parseSubmitResponse", ctx, map[string]any{"statusCode": 202, "body": body}))
		assert.Equal(t, tc.id, submitted.TaskID)
		if tc.id == "vid_123" && (tc.want == "SUCCESS" || tc.want == "FAILURE") {
			assert.Equal(t, tc.want, submitted.Immediate["status"])
		}
	}
	for _, data := range []map[string]any{{"id": "vid_123", "content_url": "https://download.example/video", "download_url": "https://cdn.example/short"}, {}} {
		var content map[string]any
		require.NoError(t, plugin.Engine.CallInto(t.Context(), &content, "buildContentRequest", map[string]any{
			"baseUrl": ctx["baseUrl"], "apiKey": "fixture", "upstreamTaskId": "vid_123", "artifactKey": "video", "clientRequest": map[string]any{"method": "GET"}, "data": data,
		}))
		if len(data) > 0 {
			assert.Equal(t, map[string]any{"url": "https://download.example/video", "method": "GET", "credentialless": true}, content)
		} else {
			assert.Equal(t, "https://vendor.example/v1/videos/vid_123/content", content["url"])
			assert.Equal(t, map[string]any{"Authorization": "Bearer fixture"}, content["headers"])
		}
	}
}
