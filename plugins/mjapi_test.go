package plugins_test

import (
	"bytes"
	"context"
	"io"
	"maps"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/billingexpr"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	taskplugin "github.com/QuantumNous/new-api/relay/channel/task/jsplugin"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestMJAPITokenPricingAndSettlement(t *testing.T) {
	p, ok := jsplugin.DefaultRegistry.Get("doubao")
	require.True(t, ok)
	mappingJSON, err := os.ReadFile("../deploy/mjapi-ark-model-mapping.json")
	require.NoError(t, err)
	var mappings map[string]string
	require.NoError(t, common.Unmarshal(mappingJSON, &mappings))
	require.Len(t, mappings, 5)
	for _, tc := range []struct {
		model, resolution   string
		textRate, videoRate float64
	}{
		{"doubao-seedance-2-0-260128", "720p", 25.392, 15.456},
		{"doubao-seedance-2-0-260128", "1080p", 28.152, 17.112},
		{"doubao-seedance-2-0-260128", "4k", 14.352, 8.832},
		{"doubao-seedance-2-0-fast-260128", "720p", 20.424, 12.144},
		{"doubao-seedance-2-0-mini-260615", "720p", 12.696, 7.728},
		{"doubao-seedance-2-5-260628", "720p", 38.64, 23.184},
		{"doubao-seedance-2-5-260628", "1080p", 42.504, 25.392},
		{"doubao-seedance-2-5-260628", "4k", 17.112, 10.488},
		{"doubao-seedance-2-5-flash-261115", "720p", 25.392, 15.456},
	} {
		t.Run(tc.model+"/"+tc.resolution, func(t *testing.T) {
			const path = "/api/v3/contents/generations/tasks"
			mapped := mappings[tc.model]
			require.NotEmpty(t, mapped)
			binding, ok := jsplugin.DefaultRegistry.Generation().LookupDeclaredRoute(http.MethodPost, path)
			require.True(t, ok)
			require.Equal(t, "doubao", binding.Plugin.Meta.Key)
			content := []any{map[string]any{"type": "text", "text": "coast"}}
			body := map[string]any{"model": tc.model, "content": content, "duration": 5, "resolution": tc.resolution, "ratio": "16:9"}
			var intent struct {
				Model, Action string
				RequestBody   map[string]any
			}
			require.NoError(t, p.Engine.CallPathInto(t.Context(), &intent, "native", []string{binding.Route.Decode}, map[string]any{"body": map[string]any{"kind": "json", "value": body}}))
			assert.Equal(t, tc.model, intent.Model)
			driver := map[string]any{"model": intent.Model, "upstreamModel": mapped, "action": intent.Action, "requestBody": intent.RequestBody, "publicTaskId": "job_1", "baseUrl": "https://mjapi.top", "apiKey": "fixture"}
			var facts map[string]any
			require.NoError(t, p.Engine.CallInto(t.Context(), &facts, "extractUsage", driver))
			assert.Equal(t, "none", facts["video_input"])
			estimate := map[string]int{"720p": 108000, "1080p": 243000, "4k": 972000}[tc.resolution]
			assert.EqualValues(t, estimate, facts["tokens"])
			ref := map[string]any{"type": "video_url", "role": "reference_video", "video_url": map[string]any{"url": "asset://private-library-1"}}
			body["content"] = append(content, ref)
			driver["requestBody"] = map[string]any{"model": tc.model, "vendorBody": body}
			require.NoError(t, p.Engine.CallInto(t.Context(), &facts, "extractUsage", driver))
			assert.Equal(t, "video", facts["video_input"])
			assert.Greater(t, facts["tokens"], float64(estimate))
			probe := jsplugin.WithMediaProber(t.Context(), func(_ context.Context, r jsplugin.FetchRequest) (jsplugin.FetchResponse, error) {
				assert.Equal(t, "https://cdn.example/cut.mp4", r.URL)
				return jsplugin.FetchResponse{Status: 200, Body: []byte("4")}, nil
			})
			canvas := maps.Clone(driver)
			canvas["requestBody"] = map[string]any{"prompt": "coast", "seconds": 5, "resolution": tc.resolution, "videos": []string{"https://cdn.example/cut.mp4"}}
			var referenceFacts map[string]any
			require.NoError(t, p.Engine.CallInto(probe, &referenceFacts, "extractUsage", canvas))
			assert.EqualValues(t, estimate*9/5, referenceFacts["tokens"])
			assert.Equal(t, "video", referenceFacts["video_input"])
			var submit struct {
				URL, RewriteModel string
				Body              map[string]any
				Headers           map[string]string
			}
			require.NoError(t, p.Engine.CallInto(t.Context(), &submit, "buildSubmitRequest", driver))
			assert.Equal(t, "https://mjapi.top"+path, submit.URL)
			assert.Equal(t, "Bearer fixture", submit.Headers["Authorization"])
			assert.Equal(t, tc.model, submit.Body["model"])
			assert.Equal(t, mapped, submit.RewriteModel)
			assert.Equal(t, ref, submit.Body["content"].([]any)[1])
			query := map[string]any{"taskId": "vendor_1", "model": tc.model, "upstreamModel": mapped, "baseUrl": "https://mjapi.top", "apiKey": "fixture"}
			var poll struct{ URL string }
			require.NoError(t, p.Engine.CallInto(t.Context(), &poll, "buildQueryRequest", query))
			assert.Equal(t, submit.URL+"/vendor_1", poll.URL)
			result := map[string]any{"status": "SUCCESS"}
			usage := map[string]any{"total_tokens": 1000000, "completion_tokens": 10}
			data := map[string]any{"id": "vendor_1", "status": "succeeded", "usage": usage, "content": map[string]any{"video_url": "https://cdn.example/result.mp4"}}
			var public map[string]any
			require.NoError(t, p.Engine.CallPathInto(t.Context(), &public, "native", []string{"taskStatus"}, map[string]any{}, map[string]any{"task_id": "job_1", "status": "SUCCESS", "data": data}))
			assert.Equal(t, "job_1", public["id"])
			assert.Equal(t, "succeeded", public["status"])
			assert.NotNil(t, public["content"])
			var overlay map[string]any
			require.NoError(t, p.Engine.CallInto(t.Context(), &overlay, "extractUsageOnComplete", query, result, data))
			assert.EqualValues(t, 1000000, overlay["tokens"])
			assert.NotContains(t, overlay, "video_input")
			maps.Copy(facts, overlay)
			standard, direct := taskplugin.New(p).ResolveBillingExpression(tc.model, tc.model)
			require.True(t, direct)
			defaults := p.Meta.ModelDefaults[tc.model]
			assert.NotEmpty(t, defaults.Description["zh"])
			assert.NotEmpty(t, defaults.Description["en"])
			assert.NotEmpty(t, defaults.VideoSpecs)
			for mode, price := range map[string]float64{"none": tc.textRate, "video": tc.videoRate} {
				facts["video_input"] = mode
				amount, _, err := billingexpr.RunExprWithRequest(standard, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
				require.NoError(t, err)
				assert.InDelta(t, price/0.552, amount, 1e-9)
			}
			expr, ok := taskplugin.New(p).ResolveBillingExpression(tc.model, mapped)
			require.True(t, ok)
			for mode, price := range map[string]float64{"none": tc.textRate, "video": tc.videoRate} {
				facts["video_input"] = mode
				amount, _, err := billingexpr.RunExprWithRequest(expr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
				require.NoError(t, err)
				assert.InDelta(t, price, amount, 1e-9)
			}
			for _, invalid := range []any{nil, -1, 0, 2.2, 3e12} {
				usage["total_tokens"] = invalid
				overlay = nil
				require.NoError(t, p.Engine.CallInto(t.Context(), &overlay, "extractUsageOnComplete", query, result, data))
				assert.NotContains(t, overlay, "tokens")
			}
			body["resolution"] = "480p"
			require.Error(t, p.Engine.CallInto(t.Context(), &submit, "buildSubmitRequest", driver))
			for _, spec := range p.Meta.ModelDefaults[mapped].VideoSpecs {
				assert.NotEqual(t, "480p", spec.Resolution)
			}
		})
	}
}

// Use the host adaptor and separate public/private IDs so an overwritten mapping
// cannot silently select the ordinary Ark rate during polling and settlement.
func TestMJAPIArkFlashNativeRoundTrip(t *testing.T) {
	const name = "doubao-seedance-2-5-flash-261115"
	const mapped = name + "-tier46"
	const path = "/api/v3/contents/generations/tasks"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, "Bearer fixture", r.Header.Get("Authorization"))
		w.Header().Set("Content-Type", "application/json")
		switch r.Method + " " + r.URL.Path {
		case "POST " + path:
			var payload map[string]any
			if !assert.NoError(t, common.DecodeJson(r.Body, &payload)) {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			assert.Equal(t, name, payload["model"])
			assert.Equal(t, false, payload["watermark"])
			assert.Equal(t, "720p", payload["resolution"])
			_, _ = io.WriteString(w, `{"id":"ark_private"}`)
		case "GET " + path + "/ark_private":
			_, _ = io.WriteString(w, `{"id":"ark_private","status":"succeeded","content":{"video_url":"https://cdn.example/clip.mp4"},"usage":{"total_tokens":85000,"completion_tokens":70000}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(upstream.Close)
	g := jsplugin.DefaultRegistry.Generation()
	route, ok := g.LookupDeclaredRoute(http.MethodPost, path)
	require.True(t, ok)
	queryRoute, ok := g.LookupDeclaredRoute(http.MethodGet, path+"/:task_id")
	require.True(t, ok)
	assert.Same(t, route.Plugin, queryRoute.Plugin)
	var intent struct {
		Model, Action string
		RequestBody   map[string]any
	}
	raw := map[string]any{"model": name, "content": []any{map[string]any{"type": "text", "text": "waves"}}, "duration": 5, "watermark": false}
	require.NoError(t, route.Plugin.Engine.CallPathInto(t.Context(), &intent, "native", []string{route.Route.Decode}, map[string]any{"body": map[string]any{"kind": "json", "value": raw}}))
	info := &relaycommon.RelayInfo{OriginModelName: intent.Model, ChannelMeta: &relaycommon.ChannelMeta{ChannelBaseUrl: upstream.URL, UpstreamModelName: mapped, ApiKey: "fixture"}, TaskRelayInfo: &relaycommon.TaskRelayInfo{PublicTaskID: "task_public", Action: intent.Action}}
	adaptor := taskplugin.New(route.Plugin)
	adaptor.Init(info)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, path, nil)
	c.Set("task_request", intent.RequestBody)
	require.Nil(t, adaptor.ValidateRequestAndSetAction(c, info))
	body, err := adaptor.BuildRequestBody(c, info)
	require.NoError(t, err)
	assert.Equal(t, mapped, info.UpstreamModelName)
	facts, err := adaptor.ExtractUsageFactsValidated(c, info)
	require.NoError(t, err)
	assert.EqualValues(t, 108000, facts["tokens"])
	reqURL, err := adaptor.BuildRequestURL(info)
	require.NoError(t, err)
	assert.Equal(t, upstream.URL+path, reqURL)
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, reqURL, body)
	require.NoError(t, err)
	require.NoError(t, adaptor.BuildRequestHeader(c, req, info))
	resp, err := upstream.Client().Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	created, taskErr := adaptor.ParseResponse(c, resp, info)
	require.Nil(t, taskErr)
	require.Equal(t, "ark_private", created.UpstreamTaskID)
	task := &model.Task{TaskID: info.PublicTaskID, Action: intent.Action, Data: created.TaskData, Properties: model.Properties{OriginModelName: name, UpstreamModelName: info.UpstreamModelName}, PrivateData: model.TaskPrivateData{UpstreamTaskID: created.UpstreamTaskID}}
	poll, err := adaptor.FetchTask(info.ChannelBaseUrl, info.ApiKey, task, "")
	require.NoError(t, err)
	defer poll.Body.Close()
	payload, err := io.ReadAll(poll.Body)
	require.NoError(t, err)
	result, err := adaptor.ParseTaskResult(task, poll, payload)
	require.NoError(t, err)
	assert.Equal(t, "SUCCESS", result.Status)
	assert.EqualValues(t, 85000, result.UsageFacts["tokens"])
}

func TestMJAPIImageAndVideoOrders(t *testing.T) {
	gen := jsplugin.DefaultRegistry.Generation()
	p, ok := gen.Get("mjapi")
	require.True(t, ok)
	require.Len(t, p.Meta.Models, 6)
	for _, tc := range []struct {
		model, wire, path, res string
		amount                 float64
	}{
		{"sd25-720p-per-video-4", "Seedance2.5-满血满参-无极", "/v1/videos", "720p", 4},
		{"sd25-all-resolutions-per-second", "Seedance 2.5-全分辨率", "/v1/videos", "480p", 1.2},
		{"sd25-all-resolutions-per-second", "Seedance 2.5-全分辨率", "/v1/videos", "720p", 1.5},
		{"sd25-all-resolutions-per-second", "Seedance 2.5-全分辨率", "/v1/videos", "1080p", 1.92},
		{"sd25-all-resolutions-per-second", "Seedance 2.5-全分辨率", "/v1/videos", "4k", 2.1},
		{"Magi-2-30s", "Magi-2-30s", "/v1/videos", "1080p", 3},
		{"gpt-image-2-per-image-0.02", "gpt-image-2", "/v1/images/generations", "", 0.02},
		{"gpt-image-2.5", "gpt-image-2.5", "/v1/images/generations", "", 0.02},
		{"gpt-image-2.6", "gpt-image-2.6", "/v1/images/generations", "", 0.02},
	} {
		t.Run(tc.model+"/"+tc.res, func(t *testing.T) {
			req := map[string]any{"model": tc.model, "prompt": "coast"}
			protocol := "openai_image"
			wrongPath := "/v1/videos"
			if tc.res != "" {
				req["resolution"], req["seconds"], protocol, wrongPath = tc.res, 5, "openai_video", "/v1/images/generations"
			}
			require.True(t, slices.ContainsFunc(gen.LookupEndpointCandidates(http.MethodPost, tc.path, tc.model), func(c jsplugin.ProtocolBinding) bool { return c.Plugin == p }))
			for _, candidate := range gen.LookupEndpointCandidates(http.MethodPost, wrongPath, tc.model) {
				assert.NotEqual(t, "mjapi", candidate.Plugin.Meta.Key)
			}
			spec := p.Meta.ModelDefaults[tc.model]
			assert.NotEmpty(t, spec.Description)
			assert.NotContains(t, spec.DisplayName, "MJAPI")
			var intent map[string]any
			require.NoError(t, p.Engine.CallPathInto(t.Context(), &intent, "protocols", []string{protocol, "decodeRequest"}, map[string]any{"model": tc.model, "body": map[string]any{"kind": "json", "value": req}}))
			driver := map[string]any{"model": tc.model, "requestBody": intent["requestBody"], "baseUrl": "https://channel.example/v1/", "publicTaskId": "task_public", "apiKey": "fixture"}
			var submit struct {
				URL     string
				Body    map[string]any
				Headers map[string]string
			}
			require.NoError(t, p.Engine.CallInto(t.Context(), &submit, "buildSubmitRequest", driver))
			assert.Equal(t, "https://channel.example"+tc.path, submit.URL)
			assert.Equal(t, tc.wire, submit.Body["model"])
			assert.Equal(t, "task_public", submit.Headers["Idempotency-Key"])
			var facts map[string]any
			require.NoError(t, p.Engine.CallInto(t.Context(), &facts, "extractUsage", driver))
			expr, ok := taskplugin.New(p).ResolveBillingExpression(tc.model, "")
			require.True(t, ok)
			amount, _, err := billingexpr.RunExprWithRequest(expr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
			require.NoError(t, err)
			assert.InDelta(t, tc.amount, amount, 1e-9)
			if tc.res != "" {
				assert.EqualValues(t, 5, submit.Body["duration"])
				return
			}
			assert.Equal(t, tc.wire, spec.DisplayName)
			assert.Equal(t, "1024x1024", submit.Body["size"])
			wants := []struct{ tier, size string }{{"1K", "1024x1024"}, {"2K", "2048x2048"}, {"4K", "3072x3072"}}
			require.Len(t, spec.ImageSpecs, len(wants))
			for i, want := range wants {
				row := spec.ImageSpecs[i]
				assert.Equal(t, want.tier, row.Resolution)
				assert.Zero(t, row.MinImages)
				require.NotNil(t, row.MaxImages)
				assert.Equal(t, 10, *row.MaxImages)
				assert.Equal(t, 2, row.MaxOutputs)
				driver["requestBody"] = map[string]any{"prompt": "coast", "resolution": want.tier}
				require.NoError(t, p.Engine.CallInto(t.Context(), &submit, "buildSubmitRequest", driver))
				assert.Equal(t, want.size, submit.Body["size"])
			}
			for _, shape := range []any{[]any{map[string]any{"url": "https://cdn.example/img.png"}}, map[string]any{"url": "https://cdn.example/img.png"}} {
				response := map[string]any{"body": map[string]any{"data": shape}}
				var parsed struct {
					Immediate map[string]any
					TaskData  map[string]any
				}
				require.NoError(t, p.Engine.CallInto(t.Context(), &parsed, "parseSubmitResponse", driver, response))
				assert.Equal(t, "SUCCESS", parsed.Immediate["status"])
				var image map[string]any
				require.NoError(t, p.Engine.CallPathInto(t.Context(), &image, "protocols", []string{protocol, "render"}, driver, map[string]any{"data": parsed.TaskData}))
				assert.Len(t, image["data"], 1)
			}
			var empty struct{ Immediate map[string]any }
			require.NoError(t, p.Engine.CallInto(t.Context(), &empty, "parseSubmitResponse", driver, map[string]any{"body": map[string]any{"data": []any{map[string]any{"revised_prompt": "no image"}}}}))
			assert.Equal(t, "FAILURE", empty.Immediate["status"])
			req["n"], req["resolution"], req["aspect_ratio"] = 2, "2K", "16:9"
			driver["requestBody"] = req
			require.NoError(t, p.Engine.CallInto(t.Context(), &submit, "buildSubmitRequest", driver))
			assert.Equal(t, "2560x1440", submit.Body["size"])
			assert.EqualValues(t, 2, submit.Body["n"])
			require.NoError(t, p.Engine.CallInto(t.Context(), &facts, "extractUsage", driver))
			assert.EqualValues(t, 2, facts["image_count"])
			req["n"] = 3
			require.Error(t, p.Engine.CallInto(t.Context(), &submit, "buildSubmitRequest", driver))
		})
	}
}

func TestMJAPIImageDataURL(t *testing.T) {
	const encoded = "iVBORw0KGgo="
	const inline = "data:image/png;base64," + encoded
	const remote = "https://cdn.example/image.png"
	plugin, ok := jsplugin.DefaultRegistry.Get("mjapi")
	require.True(t, ok)
	driver := gin.H{"model": "gpt-image-2.5", "publicTaskId": "task_image"}
	for _, tc := range []struct {
		name string
		data any
		want []gin.H
	}{
		{"inline PNG in URL field", []gin.H{{"url": inline, "revised_prompt": "red square"}}, []gin.H{{"b64_json": encoded, "revised_prompt": "red square"}}},
		{"split representations of one image", []gin.H{{"url": remote}, {"url": inline}}, []gin.H{{"url": remote, "b64_json": encoded}}},
		{"two inline images", []gin.H{{"url": inline}, {"revised_prompt": "no output"}, {"url": "data:image/png;base64,AQID"}}, []gin.H{{"b64_json": encoded}, {"b64_json": "AQID"}}},
		{"two images and alternate formats", []gin.H{{"url": remote}, {"url": remote + "?second"}, {"url": inline}, {"b64_json": "AQID"}}, []gin.H{{"url": remote, "b64_json": encoded}, {"url": remote + "?second", "b64_json": "AQID"}}},
		{"empty image", gin.H{"url": "data:image/png;base64,"}, nil},
		{"malformed base64", gin.H{"url": "data:image/png;base64,!!??"}, nil},
		{"non-image data", gin.H{"url": "data:text/plain;base64," + encoded}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := gin.H{"data": tc.data}
			var submitted struct {
				Immediate struct{ Status string }
				TaskData  gin.H
			}
			require.NoError(t, plugin.Engine.CallInto(t.Context(), &submitted, "parseSubmitResponse", driver, gin.H{"body": body}))
			var usage map[string]int
			require.NoError(t, plugin.Engine.CallInto(t.Context(), &usage, "extractUsageOnSubmit", driver, body))
			if tc.want == nil {
				assert.Equal(t, "FAILURE", submitted.Immediate.Status)
				assert.Empty(t, usage)
				return
			}
			require.Equal(t, "SUCCESS", submitted.Immediate.Status)
			assert.Equal(t, map[string]int{"image_count": len(tc.want)}, usage)
			var complete map[string]int
			require.NoError(t, plugin.Engine.CallInto(t.Context(), &complete, "extractUsageOnComplete", driver, gin.H{"status": "SUCCESS"}, submitted.TaskData))
			assert.Equal(t, usage, complete)
			var rendered struct{ Data []gin.H }
			require.NoError(t, plugin.Engine.CallPathInto(t.Context(), &rendered, "protocols", []string{"openai_image", "render"}, driver, gin.H{"data": submitted.TaskData}))
			assert.Equal(t, tc.want, rendered.Data)
		})
	}
}

func TestMJAPIInlineImageResponseSize(t *testing.T) {
	p, ok := jsplugin.DefaultRegistry.Get("mjapi")
	require.True(t, ok)
	previous := constant.MaxFileDownloadMB
	constant.MaxFileDownloadMB = 2
	t.Cleanup(func() { constant.MaxFileDownloadMB = previous })
	for _, tc := range []struct {
		path     string
		bytes    int
		accepted bool
	}{
		{"/v1/images/generations", (1 << 20) + 4, true},
		{"/v1/images/edits", (1 << 20) + 4, true},
		{"/v1/images/generations", 2 << 20, false},
	} {
		t.Run(tc.path+"/"+strconv.Itoa(tc.bytes), func(t *testing.T) {
			const name = "gpt-image-2.5"
			c, _ := gin.CreateTestContext(httptest.NewRecorder())
			c.Request = httptest.NewRequest(http.MethodPost, tc.path, nil)
			c.Set(jsplugin.ContextKeyPinnedEndpoint, jsplugin.PinnedEndpoint{Plugin: p, Protocol: jsplugin.ProtocolOpenAIImage, Model: name})
			info := &relaycommon.RelayInfo{OriginModelName: name, ChannelMeta: &relaycommon.ChannelMeta{UpstreamModelName: name}, TaskRelayInfo: &relaycommon.TaskRelayInfo{PublicTaskID: "task_image"}}
			a := taskplugin.New(p)
			a.Init(info)
			image := strings.Repeat("A", tc.bytes)
			body := `{"data":[{"b64_json":"` + image + `"}]}`
			result, taskErr := a.ParseResponse(c, &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, info)
			if !tc.accepted {
				require.NotNil(t, taskErr)
				require.ErrorContains(t, taskErr.Error, "exceeds size limit")
				assert.True(t, taskErr.NoRetry, "a successful upstream image order must not be resubmitted")
				return
			}
			require.Nil(t, taskErr)
			require.NotNil(t, result.Immediate)
			assert.Equal(t, "SUCCESS", result.Immediate.Status)
			assert.EqualValues(t, 1, result.Immediate.UsageFacts["image_count"])
			var data map[string]any
			require.NoError(t, common.Unmarshal(result.TaskData, &data))
			var presented struct {
				Data []struct {
					Base64 string `json:"b64_json"`
				}
			}
			require.NoError(t, p.Engine.CallPathInto(t.Context(), &presented, "protocols", []string{"openai_image", "render"}, map[string]any{"model": name}, map[string]any{"data": data}))
			require.Len(t, presented.Data, 1)
			assert.True(t, image == presented.Data[0].Base64, "the image must reach the caller intact")
		})
	}
}

func TestMJAPIImageEditReferences(t *testing.T) {
	const modelName = "gpt-image-2.5"
	p, ok := jsplugin.DefaultRegistry.Get("mjapi")
	require.True(t, ok)
	refs := make([]any, 11)
	files := make([]gin.H, 11)
	for i := range refs {
		url := "https://cdn.example/" + strconv.Itoa(i) + ".png"
		refs[i] = gin.H{"image_url": url}
		files[i] = gin.H{"field": "image[]", "ref": strconv.Itoa(i), "mimeType": "image/png"}
	}
	for _, tc := range []struct {
		name         string
		body         gin.H
		files        []gin.H
		quantity     int
		upstreamSize string
		wantError    string
		operation    string
	}{
		{name: "canvas URL references", body: gin.H{"images": refs[:10], "size": "2k"}, quantity: 10, upstreamSize: "2048x2048", operation: "generate"},
		{name: "multipart reference files", body: gin.H{"resolution": "4k"}, files: files[:10], quantity: 10, upstreamSize: "3072x3072"},
		{name: "existing pixel size and URL", body: gin.H{"image": "https://cdn.example/0.png", "size": "3840x2160"}, quantity: 1, upstreamSize: "3840x2160"},
		{name: "too many URLs", body: gin.H{"images": refs}, wantError: "At most 10 reference images"},
		{name: "too many files", files: files, wantError: "At most 10 reference images"},
		{name: "empty edit", wantError: "requires a reference image"},
		{name: "unsupported size", body: gin.H{"size": "3k"}, wantError: "Unsupported image size"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := gin.H{"model": modelName, "prompt": "coast"}
			maps.Copy(body, tc.body)
			protocolBody := gin.H{"kind": "json", "value": body}
			if tc.files != nil {
				fields := map[string][]string{}
				for key, value := range body {
					fields[key] = []string{value.(string)}
				}
				protocolBody = gin.H{"kind": "multipart", "fields": fields, "files": tc.files}
			}
			var intent struct {
				Action      string
				RequestBody gin.H
			}
			operation := tc.operation
			if operation == "" {
				operation = "edit"
			}
			decodeErr := p.Engine.CallPathInto(t.Context(), &intent, "protocols", []string{"openai_image", "decodeRequest"}, gin.H{"model": modelName, "body": protocolBody, "operation": operation})
			driver := gin.H{"model": modelName, "requestBody": body, "action": "edit", "files": tc.files, "publicTaskId": "task_public", "baseUrl": "https://channel.example"}
			var facts map[string]any
			if tc.wantError != "" {
				require.ErrorContains(t, decodeErr, tc.wantError)
				require.ErrorContains(t, p.Engine.CallInto(t.Context(), &facts, "extractUsage", driver), tc.wantError)
				return
			}
			require.NoError(t, decodeErr)
			assert.Equal(t, "edit", intent.Action)
			driver["requestBody"] = intent.RequestBody
			require.NoError(t, p.Engine.CallInto(t.Context(), &facts, "extractUsage", driver))
			assert.Equal(t, map[string]any{"image_count": float64(1)}, facts)
			var submit struct {
				URL, BodyType string
				Parts         []map[string]any
			}
			require.NoError(t, p.Engine.CallInto(t.Context(), &submit, "buildSubmitRequest", driver))
			assert.Equal(t, "https://channel.example/v1/images/edits", submit.URL)
			assert.Equal(t, "multipart", submit.BodyType)
			assert.Contains(t, submit.Parts, map[string]any{"name": "size", "value": tc.upstreamSize})
			field := "image"
			if tc.quantity > 1 {
				field = "image[]"
			}
			var submitted []map[string]any
			for _, part := range submit.Parts {
				if part["name"] == field {
					submitted = append(submitted, part)
				}
			}
			require.Len(t, submitted, tc.quantity)
			for i, part := range submitted {
				if tc.files == nil {
					assert.Equal(t, map[string]any{"name": field, "imageURL": "https://cdn.example/" + strconv.Itoa(i) + ".png"}, part)
				} else {
					assert.Equal(t, map[string]any{"name": field, "fileRef": strconv.Itoa(i)}, part)
				}
			}
		})
	}
}

func TestMJAPIImageEditSendsReferenceFiles(t *testing.T) {
	service.InitHttpClient()
	fetchSetting := system_setting.GetFetchSetting()
	previousFetch := *fetchSetting
	*fetchSetting = system_setting.FetchSetting{
		EnableSSRFProtection: true,
		AllowPrivateIp:       true,
		AllowedPorts:         []string{"1-65535"},
	}
	t.Cleanup(func() { *fetchSetting = previousFetch })

	const image = "\x89PNG\r\n\x1a\nreference fixture"
	const modelName = "gpt-image-2.5"
	const path = "/v1/images/edits"
	asset := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Empty(t, r.Header.Get("Authorization"))
		assert.Empty(t, r.Header.Get("Cookie"))
		assert.Equal(t, "fixture+value", r.URL.Query().Get("Signature"))
		switch r.URL.Path {
		case "/reference.png":
			_, _ = io.WriteString(w, image)
		case "/bad.png":
			_, _ = io.WriteString(w, "not an image")
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(asset.Close)
	for _, tc := range []struct {
		name, imagePath, wantError string
	}{
		{name: "reference URL", imagePath: "/reference.png"},
		{name: "uploaded file"},
		{name: "invalid image URL response", imagePath: "/bad.png", wantError: "Reference image must be PNG, JPEG, or WebP"},
		{name: "blocked reference URL", imagePath: "/reference.png", wantError: "Could not download the reference image"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fetchSetting.AllowPrivateIp = tc.name != "blocked reference URL"
			var body io.Reader
			contentType := "application/json"
			if tc.imagePath == "" {
				var buffer bytes.Buffer
				writer := multipart.NewWriter(&buffer)
				require.NoError(t, writer.WriteField("model", modelName))
				require.NoError(t, writer.WriteField("prompt", "make the reference monochrome"))
				require.NoError(t, writer.WriteField("resolution", "4K"))
				file, err := writer.CreatePart(textproto.MIMEHeader{
					"Content-Disposition": {`form-data; name="image[]"; filename="fixture.png"`},
					"Content-Type":        {"image/png"},
				})
				require.NoError(t, err)
				_, err = io.WriteString(file, image)
				require.NoError(t, err)
				require.NoError(t, writer.Close())
				body, contentType = &buffer, writer.FormDataContentType()
			} else {
				payload, err := common.Marshal(gin.H{"model": modelName, "prompt": "make the reference monochrome", "resolution": "4K", "aspect_ratio": "1:1", "images": []string{asset.URL + tc.imagePath + "?Signature=fixture%2Bvalue"}})
				require.NoError(t, err)
				body = bytes.NewReader(payload)
			}
			router := gin.New()
			router.POST(path, middleware.PinTaskPluginEndpoint(), middleware.PrepareTaskPluginEndpoint(), func(c *gin.Context) {
				pin := c.MustGet(jsplugin.ContextKeyPinnedEndpoint).(jsplugin.PinnedEndpoint)
				info := &relaycommon.RelayInfo{
					OriginModelName: modelName,
					ChannelMeta:     &relaycommon.ChannelMeta{ChannelBaseUrl: "https://channel.example", UpstreamModelName: modelName, ApiKey: "vendor-key"},
					TaskRelayInfo:   &relaycommon.TaskRelayInfo{PublicTaskID: "task_fixture"},
				}
				adaptor := taskplugin.New(pin.Plugin)
				adaptor.Init(info)
				taskErr := adaptor.ValidateRequestAndSetAction(c, info)
				if tc.wantError != "" {
					require.NotNil(t, taskErr)
					require.ErrorContains(t, taskErr.Error, tc.wantError)
					assert.Equal(t, http.StatusBadRequest, taskErr.StatusCode)
					c.Status(taskErr.StatusCode)
					return
				}
				require.Nil(t, taskErr)
				facts, err := adaptor.ExtractUsageFactsValidated(c, info)
				require.NoError(t, err)
				assert.EqualValues(t, 1, facts["image_count"])
				built, err := adaptor.BuildRequestBody(c, info)
				require.NoError(t, err)
				address, err := adaptor.BuildRequestURL(info)
				require.NoError(t, err)
				assert.Equal(t, "https://channel.example"+path, address)
				upstream, err := http.NewRequestWithContext(t.Context(), http.MethodPost, address, built)
				require.NoError(t, err)
				require.NoError(t, adaptor.BuildRequestHeader(c, upstream, info))
				assert.Equal(t, "Bearer vendor-key", upstream.Header.Get("Authorization"))
				require.NoError(t, upstream.ParseMultipartForm(1<<20))
				t.Cleanup(func() { require.NoError(t, upstream.MultipartForm.RemoveAll()) })
				assert.Equal(t, "3072x3072", upstream.FormValue("size"))
				file, header, err := upstream.FormFile("image")
				require.NoError(t, err)
				t.Cleanup(func() { require.NoError(t, file.Close()) })
				sent, err := io.ReadAll(file)
				require.NoError(t, err)
				assert.Equal(t, "image/png", header.Header.Get("Content-Type"))
				assert.Equal(t, image, string(sent))
				c.Status(http.StatusNoContent)
			})
			request := httptest.NewRequest(http.MethodPost, path, body)
			request.Header.Set("Content-Type", contentType)
			request.Header.Set("Authorization", "Bearer client-key")
			request.Header.Set("Cookie", "session=client-session")
			recorder := httptest.NewRecorder()
			router.ServeHTTP(recorder, request)
			if tc.wantError != "" {
				assert.Equal(t, http.StatusBadRequest, recorder.Code, recorder.Body.String())
			} else {
				assert.Equal(t, http.StatusNoContent, recorder.Code, recorder.Body.String())
			}
		})
	}
}
