package plugins

import (
	"bytes"
	"context"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/billingexpr"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	taskplugin "github.com/QuantumNous/new-api/relay/channel/task/jsplugin"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/service"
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
		price                    float64
	}{
		{"sd25-flash-1080p-per-video-4", 4, 30, 5, 4}, {"sd2-fast-720p-per-video-0.8", 4, 15, 15, 0.8},
		{"sd25-flash-720p-per-video-2.3", 5, 30, 5, 2.3},
	} {
		t.Run(tc.model, func(t *testing.T) {
			bindings := generation.LookupEndpointCandidates(http.MethodPost, "/v1/videos", tc.model)
			require.True(t, slices.ContainsFunc(bindings, func(b jsplugin.ProtocolBinding) bool { return b.Plugin == plugin }))
			body := map[string]any{"model": "channel-alias", "prompt": "a boat", "face_privacy": false, "input_reference": "https://cdn.example/ref.png"}
			driver := map[string]any{"model": "channel-alias", "upstreamModel": tc.model, "baseUrl": base, "apiKey": "fixture", "publicTaskId": "task_public_0", "requestBody": body}
			var req struct {
				URL     string
				Headers map[string]string
				Body    map[string]any
			}
			require.NoError(t, plugin.Engine.CallInto(t.Context(), &req, "buildSubmitRequest", driver))
			assert.Equal(t, base+"videos", req.URL)
			assert.Equal(t, "Bearer fixture", req.Headers["Authorization"])
			assert.Equal(t, "task_public_0", req.Headers["Idempotency-Key"])
			wantBody := map[string]any{"model": tc.model, "prompt": "a boat", "face_privacy": false,
				"billing_mode": "per_video", "seconds": float64(tc.defaultSeconds), "files": []any{map[string]any{"url": "https://cdn.example/ref.png"}}}
			if tc.model == "sd25-flash-720p-per-video-2.3" {
				wantBody["model"], wantBody["ratio"] = "seedance_v2.5_full", "16:9"
			}
			if tc.model == "sd2-fast-720p-per-video-0.8" {
				wantBody["model"], wantBody["ratio"] = "seedance_v2.0_fast", "16:9"
			}
			if tc.model == "sd25-flash-1080p-per-video-4" {
				wantBody["model"], wantBody["ratio"] = "jw-seedance2.5-flash", "16:9"
				wantBody["resolution"] = "1080p"
				defaults := plugin.Meta.ModelDefaults[tc.model]
				assert.Equal(t, "Seedance 2.5 Flash · 1080p · 特惠低价", defaults.DisplayName)
				specs := defaults.VideoSpecs
				require.Len(t, specs, 1)
				require.NotEmpty(t, specs[0].Combinations)
				assert.Equal(t, "1080p", specs[0].Resolution)
				assert.Equal(t, 20, specs[0].Combinations[0].Total)
			}
			assert.Equal(t, wantBody, req.Body)
			for _, seconds := range []int{tc.min, tc.max} {
				body["seconds"] = seconds
				require.NoError(t, plugin.Engine.CallInto(t.Context(), &req, "buildSubmitRequest", driver))
				assert.Equal(t, float64(seconds), req.Body["seconds"])
				var usage map[string]float64
				require.NoError(t, plugin.Engine.CallInto(t.Context(), &usage, "extractUsage", driver))
				assert.Equal(t, map[string]float64{"requests": 1}, usage)
				expr, priced := adaptor.ResolveBillingExpression(tc.model, tc.model)
				require.True(t, priced)
				amount, _, err := billingexpr.RunExprWithRequest(expr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: map[string]any{"requests": usage["requests"]}})
				require.NoError(t, err)
				assert.InDelta(t, tc.price, amount, 1e-9)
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
		{"n", 2, "one video"}, {"billing_mode", "per_second", "per_video"}, {"max_cost", 4.5, "unsupported video field: max_cost"},
		{"face_privacy", "false", "boolean"}, {"metadata", map[string]any{"seconds": 4000}, "unsupported"},
		{"files", []any{map[string]any{"url": "https://cdn.example/ref.png", "data": "abc"}}, "each reference"},
	} {
		t.Run(tc.field, func(t *testing.T) {
			ctx := map[string]any{"model": "sd25-flash-1080p-per-video-4", "body": map[string]any{"kind": "json", "value": map[string]any{"prompt": "boat", tc.field: tc.value}}}
			_, err := plugin.Engine.CallPath(t.Context(), "protocols", []string{"openai_video", "decodeRequest"}, ctx)
			require.ErrorContains(t, err, tc.errorText)
		})
	}
}

func TestG7ZYFullStrengthVideoResolutionPricing(t *testing.T) {
	const model = "sd25-full-per-video"
	const wire = "seedance_v2.5_full"
	generation := jsplugin.DefaultRegistry.Generation()
	plugin, found := generation.Get("g7zy")
	require.True(t, found)
	bindings := generation.LookupEndpointCandidates(http.MethodPost, "/v1/videos", model)
	require.True(t, slices.ContainsFunc(bindings, func(b jsplugin.ProtocolBinding) bool { return b.Plugin == plugin }))
	defaults, found := plugin.Meta.DefaultsForModel(model)
	require.True(t, found)
	require.Len(t, defaults.VideoSpecs, 4)
	assert.True(t, defaults.VideoSpecs[0].Preferred)
	schema, _ := plugin.Meta.UsageForModel(model)
	assert.Equal(t, []string{"720p", "1080p", "2k", "4k"}, schema["resolution"].Enum)
	adaptor := taskplugin.New(plugin)
	expr, priced := adaptor.ResolveBillingExpression(model, wire)
	require.True(t, priced)
	for _, tc := range []struct {
		name, resolution string
		fields           map[string]any
		price            float64
	}{
		{"default", "720p", nil, 3.5},
		{"explicit 1080p", "1080p", map[string]any{"resolution": "1080p"}, 5},
		{"2K from size", "2k", map[string]any{"size": "2560x1440"}, 6},
		{"4K with matching size", "4k", map[string]any{"resolution_name": "4K", "size": "2160x3840"}, 7.5},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := map[string]any{"prompt": "harbor", "audios": []string{"https://cdn.example/clip.wav"}}
			for k, v := range tc.fields {
				req[k] = v
			}
			driver := map[string]any{"model": model, "upstreamModel": wire, "baseUrl": "https://gateway.example", "apiKey": "fixture", "publicTaskId": "task_full", "requestBody": req}
			var submit struct{ Body map[string]any }
			require.NoError(t, plugin.Engine.CallInto(t.Context(), &submit, "buildSubmitRequest", driver))
			assert.Equal(t, wire, submit.Body["model"])
			assert.Equal(t, tc.resolution, submit.Body["resolution"])
			assert.EqualValues(t, 30, submit.Body["seconds"])
			assert.Equal(t, "per_video", submit.Body["billing_mode"])
			var facts map[string]any
			require.NoError(t, plugin.Engine.CallInto(t.Context(), &facts, "extractUsage", driver))
			assert.Equal(t, tc.resolution, facts["resolution"])
			assert.EqualValues(t, 1, facts["requests"])
			amount, _, err := billingexpr.RunExprWithRequest(expr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
			require.NoError(t, err)
			assert.InDelta(t, tc.price, amount, 1e-9)
		})
	}
	for _, fields := range []map[string]any{
		{"resolution": "8k"},
		{"resolution": "720p", "resolution_name": "4K"},
		{"resolution": "720p", "size": "3840x2160"},
	} {
		fields["prompt"] = "harbor"
		driver := map[string]any{"model": model, "requestBody": fields}
		_, err := plugin.Engine.Call(t.Context(), "extractUsage", driver)
		require.ErrorContains(t, err, "resolution")
	}
	_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", map[string]any{
		"model": model, "upstreamModel": "seedance_v2.5", "requestBody": map[string]any{"prompt": "harbor"},
	})
	require.ErrorContains(t, err, "Model mapping")
}

func TestG7ZYPooledRoutesAndReferenceLimits(t *testing.T) {
	gen := jsplugin.DefaultRegistry.Generation()
	plugin, ok := gen.Get("g7zy")
	require.True(t, ok)
	assert.NotContains(t, plugin.Meta.Models, "seedance_v2.5_full")
	const pool = "sd25-flash-720p-per-video-2.3"
	assert.NotContains(t, plugin.Meta.Models, "sd25-720p-per-video-4")
	assert.NotContains(t, plugin.Meta.Models, "seedance_v2.5")
	for _, mapping := range []string{pool, "seedance_v2.5", "seedance_v2.5_full"} {
		ctx := map[string]any{
			"model": pool, "upstreamModel": mapping, "baseUrl": "https://vendor.example", "publicTaskId": "task_b",
			"requestBody": map[string]any{"prompt": "sea", "resolution": "720p", "seconds": 5},
		}
		var submit struct {
			Body    struct{ Model string }
			Headers map[string]string
		}
		require.NoError(t, plugin.Engine.CallInto(t.Context(), &submit, "buildSubmitRequest", ctx))
		assert.Equal(t, "seedance_v2.5_full", submit.Body.Model)
		assert.Equal(t, "task_b", submit.Headers["Idempotency-Key"])
	}
	for _, tc := range []struct {
		model  string
		fields map[string]any
		want   string
	}{
		{"sd25-flash-1080p-per-video-4", map[string]any{"audios": []string{"https://cdn.example/clip.wav"}}, "require an image or video"},
		{"sd25-flash-1080p-per-video-4", map[string]any{"resolution": "720p"}, "outputs 1080p"},
		{"sd25-flash-1080p-per-video-4", map[string]any{"size": "1280x720"}, "1080p video model"},
		{"sd2-fast-720p-per-video-0.8", map[string]any{"videos": []string{"https://cdn.example/video"}}, "types"},
		{pool, map[string]any{"documents": slices.Repeat([]string{"https://cdn.example/text.md"}, 5)}, "counts"},
		{pool, map[string]any{"resolution": "1080p"}, "outputs 720p"},
	} {
		tc.fields["prompt"] = "sea"
		_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", map[string]any{"model": tc.model, "requestBody": tc.fields})
		require.ErrorContains(t, err, tc.want)
	}
}

func TestG7ZYSeedance25CombinedReferenceLimits(t *testing.T) {
	plugin, found := jsplugin.DefaultRegistry.Generation().Get("g7zy")
	require.True(t, found)
	const model = "sd25-flash-720p-per-video-2.3"
	specs := plugin.Meta.ModelDefaults[model].VideoSpecs
	require.NotEmpty(t, specs)
	require.NotEmpty(t, specs[0].Combinations)
	assert.Equal(t, 20, specs[0].Combinations[0].Total)

	const cdn = "https://cdn.example/"
	for _, tc := range []struct {
		name                           string
		images, videos, audios, opaque int
		wantError                      string
	}{
		{"at all limits with documents", 10, 5, 5, 0, ""},
		{"audio and video over limit", 0, 6, 5, 0, "Reference audio and video files are limited to 10 in total"},
		{"single reference type over limit", 1, 6, 0, 0, "counts"},
		{"opaque reference counts toward total", 10, 5, 5, 1, "Reference media files are limited to 20 in total"},
		{"audio needs a visual reference", 0, 0, 1, 0, "require an image or video"},
	} {
		urls := slices.Concat(
			slices.Repeat([]string{cdn + "image.png"}, tc.images),
			slices.Repeat([]string{cdn + "video.mp4"}, tc.videos),
			slices.Repeat([]string{cdn + "audio.wav"}, tc.audios),
			slices.Repeat([]string{cdn + "opaque"}, tc.opaque),
			slices.Repeat([]string{cdn + "notes.txt"}, 4),
		)
		for _, kind := range []string{"json", "multipart"} {
			t.Run(kind+"/"+tc.name, func(t *testing.T) {
				body := map[string]any{"kind": kind}
				if kind == "json" {
					body["value"] = map[string]any{"prompt": "sea", "files": urls}
				} else {
					files := make([]map[string]any, len(urls))
					for i, url := range urls {
						files[i] = map[string]any{"field": "files[]", "filename": strings.TrimPrefix(url, cdn)}
					}
					body["fields"] = map[string][]string{"prompt": {"sea"}}
					body["files"] = files
				}
				ctx := map[string]any{"model": model, "body": body}
				_, err := plugin.Engine.CallPath(t.Context(), "protocols", []string{"openai_video", "decodeRequest"}, ctx)
				if tc.wantError != "" {
					require.ErrorContains(t, err, tc.wantError)
					return
				}
				require.NoError(t, err)
			})
		}
	}
	t.Run("JSON uses URL types for extensionless names", func(t *testing.T) {
		files := slices.Concat(
			slices.Repeat([]map[string]any{{"name": "video", "url": cdn + "video.mp4"}}, 6),
			slices.Repeat([]map[string]any{{"name": "audio", "url": cdn + "audio.wav"}}, 5),
		)
		body := map[string]any{"kind": "json", "value": map[string]any{"prompt": "sea", "files": files}}
		ctx := map[string]any{"model": model, "body": body}
		_, err := plugin.Engine.CallPath(t.Context(), "protocols", []string{"openai_video", "decodeRequest"}, ctx)
		require.ErrorContains(t, err, "Reference audio and video files are limited to 10 in total")
	})
	t.Run("multipart uses MIME types for extensionless audio and video", func(t *testing.T) {
		files := slices.Concat(
			slices.Repeat([]map[string]any{{"field": "files[]", "filename": "video", "mimeType": "video/mp4"}}, 6),
			slices.Repeat([]map[string]any{{"field": "files[]", "filename": "audio", "mimeType": "audio/wav"}}, 5),
		)
		body := map[string]any{"kind": "multipart", "fields": map[string][]string{"prompt": {"sea"}}, "files": files}
		ctx := map[string]any{"model": model, "body": body}
		_, err := plugin.Engine.CallPath(t.Context(), "protocols", []string{"openai_video", "decodeRequest"}, ctx)
		require.ErrorContains(t, err, "Reference audio and video files are limited to 10 in total")
	})
}

func TestG7ZYMultipartThroughAdaptor(t *testing.T) {
	plugin, found := jsplugin.DefaultRegistry.Generation().Get("g7zy")
	require.True(t, found)
	const model = "sd25-flash-720p-per-video-2.3"
	var input bytes.Buffer
	writer := multipart.NewWriter(&input)
	fields := map[string][]string{"model": {model}, "prompt": {"harbor"}, "seconds": {"6"}, "face_privacy": {"false"}, "size": {"1280x720"}}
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
	assert.Equal(t, "https://vendor.example/v1/videos/with-references/seedance_v2.5_full", url)
	body, err := adaptor.BuildRequestBody(c, info)
	require.NoError(t, err)
	upstream := httptest.NewRequest(http.MethodPost, url, body)
	require.NoError(t, adaptor.BuildRequestHeader(c, upstream, info))
	assert.Equal(t, "task_pricing_test", upstream.Header.Get("Idempotency-Key"))
	require.NoError(t, upstream.ParseMultipartForm(1<<20))
	t.Cleanup(func() { _ = upstream.MultipartForm.RemoveAll() })
	for name, value := range map[string]string{"seconds": "6", "face_privacy": "false", "ratio": "16:9", "billing_mode": "per_video", "model": "seedance_v2.5_full"} {
		assert.Equal(t, value, upstream.FormValue(name), name)
	}
	assert.NotContains(t, upstream.MultipartForm.Value, "max_cost")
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
	// A task submitted before the price-tier rename still polls by its stored upstream ID.
	ctx := map[string]any{"model": "seedance-2-5-special", "taskId": "vid_123", "baseUrl": "https://vendor.example", "apiKey": "fixture"}
	var req map[string]any
	require.NoError(t, plugin.Engine.CallInto(t.Context(), &req, "buildQueryRequest", ctx))
	assert.Equal(t, "https://vendor.example/v1/videos/vid_123", req["url"])
	var public map[string]any
	require.NoError(t, plugin.Engine.CallPathInto(t.Context(), &public, "protocols", []string{"openai_video", "render"}, nil, map[string]any{
		"task_id": "task_public", "status": "SUCCESS",
		"data": map[string]any{"content_url": "https://download.example/private", "seconds": 4, "actual_cost": 0.5},
	}))
	assert.Equal(t, map[string]any{"content_url": "/v1/videos/task_public/content", "seconds": float64(4)}, public)
	const policyReason = "Content was rejected by the upstream safety check. Change the prompt or reference media and try again."
	const policyResponse = `{"id":"vid_123","status":"failed","error_code":"VIDEO_GENERATION_EXECUTION_FAILED","error_message":"审核被卡，请调整提示词、参考素材后重新提交。"}`
	task := &model.Task{TaskID: "task_public", Platform: constant.TaskPlatformVideoSpecials, Status: model.TaskStatusInProgress}
	task.PrivateData.UpstreamTaskID = "vid_123"
	adaptor := taskplugin.New(plugin)
	moderation, err := adaptor.ParseTaskResult(task, &http.Response{StatusCode: http.StatusOK}, []byte(policyResponse))
	require.NoError(t, err)
	assert.Equal(t, "FAILURE", moderation.Status)
	assert.Equal(t, "content_policy_violation", moderation.UpstreamErrorCode)
	assert.Equal(t, policyReason, moderation.Reason)

	// A previously persisted terminal result still presents a safe reason.
	task.Status = model.TaskStatusFailure
	task.FailReason = "Video generation failed"
	task.Data = []byte(policyResponse)
	query, err := service.BuildPublicVideoTask(t.Context(), task)
	require.NoError(t, err)
	require.NotNil(t, query.Error)
	assert.Equal(t, "content_policy_violation", query.Error.Code)
	assert.Equal(t, policyReason, query.Error.Message)
	upstreamMode, err := common.Marshal(service.PublicUpstreamVideoTask(task, false))
	require.NoError(t, err)
	assert.Contains(t, string(upstreamMode), `"code":"content_policy_violation"`)
	assert.NotContains(t, string(upstreamMode), "error_message")
	assert.NotContains(t, string(upstreamMode), "VIDEO_GENERATION_EXECUTION_FAILED")
	for _, tc := range []struct{ id, status, want string }{
		{"vid_123", "processing", "IN_PROGRESS"}, {"vid_123", "completed", "SUCCESS"}, {"vid_123", "failed", "FAILURE"},
		{"vid_123", "cancelled", "FAILURE"}, {"vid_unknown", "completed", "UNKNOWN"}, {"vid_123", "unexpected", "UNKNOWN"},
	} {
		var result map[string]any
		body := map[string]any{"id": tc.id, "status": tc.status, "error_code": "VIDEO_GENERATION_EXECUTION_FAILED", "error_message": "generation worker failed"}
		require.NoError(t, plugin.Engine.CallInto(t.Context(), &result, "parseTaskResult", ctx, body))
		assert.Equal(t, tc.want, result["status"])
		if tc.want == "FAILURE" {
			assert.Equal(t, "Video generation "+tc.status, result["reason"])
			assert.NotContains(t, result, "errorCode")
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
}

func TestG7ZYVideoArchive(t *testing.T) {
	source, err := Source("g7zy")
	require.NoError(t, err)
	engine, err := jsplugin.Compile(source, jsplugin.Options{Key: "g7zy", Now: func() time.Time {
		return time.Date(2026, 11, 29, 14, 0, 0, 0, time.UTC)
	}})
	require.NoError(t, err)

	const taskID = "vid_123"
	const queryURL = "https://vendor.example/v1/videos/" + taskID
	const contentURL = "https://dl.example/v/retained"
	const storageURL = "https://r2.example/m/vid_storage_object.mp4?X-Amz-Credential=fixture%2Fscope&X-Amz-Date="
	const signature = "&X-Amz-SignedHeaders=host&X-Amz-Signature=abc"
	const cached = storageURL + "20261129T130000Z&X-Amz-Expires=7200" + signature
	const expired = storageURL + "20261129T130000Z&X-Amz-Expires=600" + signature
	const nearExpiry = storageURL + "20261129T130000Z&X-Amz-Expires=3630" + signature
	const fresh = storageURL + "20261129T140000Z&X-Amz-Expires=900" + signature
	snapshot := func(id, status, url string) map[string]any {
		return map[string]any{"id": id, "status": status, "download_url": url, "content_url": contentURL}
	}
	refreshed := snapshot(taskID, "completed", fresh)
	for _, tc := range []struct {
		name        string
		stored      map[string]any
		response    map[string]any
		httpStatus  int
		wantURL     string
		wantQueries int
	}{
		{"reuse signed URL", snapshot(taskID, "completed", cached), nil, 0, cached, 0},
		{"refresh expired URL", snapshot(taskID, "completed", expired), refreshed, 200, fresh, 1},
		{"refresh at 30 seconds remaining", snapshot(taskID, "completed", nearExpiry), refreshed, 200, fresh, 1},
		{"refresh missing URL", nil, refreshed, 200, fresh, 1},
		{"refresh wrong stored task", snapshot("other", "completed", cached), refreshed, 200, fresh, 1},
		{"wrong refreshed task", snapshot(taskID, "completed", expired), snapshot("other", "completed", fresh), 200, contentURL, 1},
		{"unfinished task", nil, snapshot(taskID, "processing", fresh), 200, queryURL + "/content", 1},
		{"HTTP download URL", nil, snapshot(taskID, "completed", strings.Replace(fresh, "https://", "http://", 1)), 200, queryURL + "/content", 1},
		{"expired refreshed URL", snapshot(taskID, "completed", expired), snapshot(taskID, "completed", expired), 200, contentURL, 1},
		{"HTTP failure with wrong stored task", snapshot("other", "completed", cached), refreshed, 503, queryURL + "/content", 1},
		{"fetch error with unsigned URL", snapshot(taskID, "completed", "https://r2.example/video"), nil, 0, contentURL, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body, err := common.Marshal(tc.response)
			require.NoError(t, err)
			queries := 0
			callCtx := jsplugin.WithFetcher(t.Context(), func(_ context.Context, req jsplugin.FetchRequest) (jsplugin.FetchResponse, error) {
				queries++
				assert.Equal(t, queryURL, req.URL)
				assert.Equal(t, http.MethodGet, req.Method)
				assert.Equal(t, "Bearer fixture", req.Headers["Authorization"])
				if tc.httpStatus == 0 {
					return jsplugin.FetchResponse{}, io.ErrUnexpectedEOF
				}
				return jsplugin.FetchResponse{Status: tc.httpStatus, Body: body}, nil
			})
			var content map[string]any
			require.NoError(t, engine.CallInto(callCtx, &content, "buildContentRequest", map[string]any{
				"baseUrl": "https://vendor.example/v1/", "apiKey": "fixture", "upstreamTaskId": taskID, "publicTaskId": "task_public",
				"artifactKey": "video", "clientRequest": map[string]any{"method": "HEAD"}, "data": tc.stored,
			}))
			assert.Equal(t, tc.wantQueries, queries)
			want := map[string]any{"url": tc.wantURL, "method": "GET", "credentialless": true}
			switch tc.wantURL {
			case contentURL:
				want["method"] = "HEAD"
			case queryURL + "/content":
				want = map[string]any{"url": tc.wantURL, "method": "GET", "headers": map[string]any{"Authorization": "Bearer fixture"}}
			}
			assert.Equal(t, want, content)
		})
	}
}
