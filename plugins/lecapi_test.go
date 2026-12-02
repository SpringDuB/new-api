package plugins_test

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/billingexpr"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	builtinplugins "github.com/QuantumNous/new-api/plugins"
	"github.com/QuantumNous/new-api/relay"
	relaychannel "github.com/QuantumNous/new-api/relay/channel"
	taskplugin "github.com/QuantumNous/new-api/relay/channel/task/jsplugin"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/billing_setting"
	"github.com/QuantumNous/new-api/setting/config"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func loadLecAPIPlugin(t *testing.T) *jsplugin.LoadedPlugin {
	t.Helper()
	source, err := builtinplugins.Source("lecapi")
	require.NoError(t, err)
	plugin, err := jsplugin.NewRegistry().RegisterFactory(source, jsplugin.Options{Key: "lecapi"})
	require.NoError(t, err)
	return plugin
}

func lecAPIHook(t *testing.T, plugin *jsplugin.LoadedPlugin, hook string, args ...any) map[string]any {
	t.Helper()
	value, err := plugin.Engine.Call(t.Context(), hook, args...)
	require.NoError(t, err)
	encoded, err := common.Marshal(value)
	require.NoError(t, err)
	var result map[string]any
	require.NoError(t, common.Unmarshal(encoded, &result))
	return result
}

func lecAPIContext(model string, body map[string]any) map[string]any {
	return map[string]any{"model": model, "upstreamModel": model, "requestBody": body, "baseUrl": "https://lec.example/", "apiKey": "test-key"}
}

func TestLecAPICatalogDelistsUnavailableModelsAndPreservesHistoricalQueries(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, model := range []string{
		"sd25-720p-per-video-4", "seedance-2-5-per-second", "tt-gemini-omni-1-2-flash", "seedance-2-5-flash-per-second", "mf-video-upscale",
		"ap-muse-video-720-10s", "muse-zr-700", "mg-magi-2", "st-gpt-image-2", "st-image-2.5", "st-gpt-image-2.6",
	} {
		assert.Contains(t, plugin.Meta.Models, model)
	}
	const pooled = "sd25-720p-per-video-4"
	request := lecAPIHook(t, plugin, "buildSubmitRequest", lecAPIContext(pooled, map[string]any{"prompt": "boat", "duration": 5}))
	routes := []string{request["body"].(map[string]any)["model"].(string)}
	for _, alternative := range request["lecapiRouteAlternatives"].([]any) {
		routes = append(routes, alternative.(map[string]any)["model"].(string))
	}
	assert.NotContains(t, routes, "lec-mj-seedance-2-5-fd-720p")
	assert.NotContains(t, routes, "lec-zy-seedance-2-5-discount")
	assert.Contains(t, routes, "lec-ap-seedance-2-5-wj")
	assert.NotContains(t, routes, "lec-shuikule-seedance-2-5-bd")
	defaults, found := plugin.Meta.DefaultsForModel(pooled)
	require.True(t, found)
	for _, text := range []string{"支持 5–30 秒", "可选 720p", "images：参考图片", "最多 30 张", "videos：参考视频", "最多 10 段", "audios：参考音频"} {
		assert.Contains(t, defaults.Description["zh"], text)
	}
	_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", lecAPIContext(pooled, map[string]any{
		"prompt": "boat", "resolution": "720p", "images": slices.Repeat([]any{"https://media.example/source.png"}, 31),
	}))
	require.Error(t, err)
	for _, old := range []string{
		"seedance-2-5-per-request", "seedance-2-5-per-token", "mf-gemini-omni-1-2-flash",
		"magi-2-per-second", "jw-magi-2-sec", "lec-mg-magi-2", "vg-minimax-h3-2k",
		"seedance-2-0-per-token", "seedance-2-0-fast-per-token", "seedance-2-0-mini-per-token",
		"ap-seedance-2-0-ot", "ap-seedance-2-0-ot-fast", "ap-seedance-2-0-ot-mini",
		"vg-seedance-2-0-fast-cc", "vg-seedance-2-5-op", "vg-seedance-2-0-full-933",
		"wan-3-0-h2", "am-seedance-2-0-fast-dola", "vg-sd-2-0-900-720p-mini",
		"qora-seedance-2-5-flash", "vg-seedance-2-5-flash-eco",
		"mm-seedance-2-5", "seedance-2-5-request-480",
		"haya-seedance-2-5-vc-480p", "mf-seedance-2-5-special", "mj-seedance-2-5-fd-720p",
		"mw-seedance-2-0-full", "omni-video-redraw", "shuikule-seedance-2-5-u",
		"md-seedance-2-5-900-720p", "md-seedance-2-0-900-720p", "ap-kling-4-yz", "mw-seedance-2-0-mini",
		"vp-seedance-2-5-fp", "vp-seedance-2-5-vip-37",
		"ap-seedance-2-0-image-audio", "rs-seedance-2-0-fast",
		"vw-seedance-2-0-fast", "vp-seedance-2-5-flash-t", "ap-seedance-2-5-pf", "ap-seedance-2-0-mini-pf",
	} {
		assert.NotContains(t, plugin.Meta.Models, old)
		ctx := lecAPIContext(old, map[string]any{"prompt": "boat"})
		_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", ctx)
		require.Error(t, err)
		ctx["taskId"] = "historical/id"
		assert.Equal(t, "https://lec.example/v1/videos/historical%2Fid", lecAPIHook(t, plugin, "buildQueryRequest", ctx)["url"])
	}
	var retryRoutes []string
	require.NoError(t, plugin.Engine.CallInto(t.Context(), &retryRoutes, "filterLecAPIRetryRoutes", []string{
		"lec-mf-seedance-2-5-std", "lec-am-seedance-2-0-fast-dola", "lec-wan-3-0-h2",
		"lec-vg-sd-2-0-900-720p-fast", "lec-vg-sd-2-0-900-720p-mini", "lec-mf-seedance-2-5-mo", "lec-ap-seedance-2-5-wj",
	}))
	assert.Equal(t, []string{"lec-ap-seedance-2-5-wj"}, retryRoutes)
	for _, name := range []string{"nano-banana-2", "image2"} {
		assert.NotContains(t, plugin.Meta.Models, name)
		ctx := lecAPIContext(name, map[string]any{"prompt": "boat"})
		_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", ctx)
		require.Error(t, err)
		ctx["upstream"] = map[string]any{"kind": "new_api"}
		ctx["taskId"] = "old/image"
		assert.Equal(t, "https://lec.example/lecapi/v1/images/old%2Fimage", lecAPIHook(t, plugin, "buildQueryRequest", ctx)["url"])
	}
	for _, name := range []string{"seedance-2-0-per-token", "seedance-2-0-fast-per-token", "seedance-2-0-mini-per-token"} {
		facts := lecAPIHook(t, plugin, "extractUsageOnComplete", lecAPIContext(name, nil), map[string]any{"status": "SUCCESS"}, map[string]any{"total_tokens": 128})
		assert.Equal(t, map[string]any{"tokens": float64(128)}, facts)
	}
}

func TestLecAPICurrentVideoModelsExposePricingAndRequestContracts(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, tc := range []struct {
		model, upstream string
		body            map[string]any
		price           float64
	}{
		{"am-minimax-h3-official", "lec-am-minimax-h3-official", map[string]any{"prompt": "boat"}, 1.8},
		{"am-minimax-h3-official", "lec-am-minimax-h3-official", map[string]any{"prompt": "boat", "duration": 15, "resolution": "1440p", "first_frame": "https://media.example/first.png", "last_frame": "https://media.example/last.png"}, 1.8},
		{"ap-minimax-h3", "lec-ap-minimax-h3", map[string]any{"prompt": "boat"}, 1},
		{"seedance-2-0-fast-per-second", "lec-mf-seedance-2-0-fast-gz", map[string]any{"prompt": "boat", "duration": 5, "resolution": "720p"}, 1.25},
		{"seedance-2-0-fast-per-second", "lec-ll-seedance-2-0-fast", map[string]any{"prompt": "boat", "duration": 5, "resolution": "720p", "videos": []any{"https://media.example/ref.mp4"}}, 1.25},
		{"seedance-2-0-fast-per-second", "lec-mf-seedance-2-0-fast-gz", map[string]any{"prompt": "boat", "duration": 5, "resolution": "480p", "aspect_ratio": "4:3"}, 1.0},
		{"seedance-2-0-per-second", "lec-mf-seedance-2-0-gz", map[string]any{"prompt": "boat", "duration": 5, "resolution": "720p"}, 1.75},
		{"seedance-2-0-per-second", "lec-ll-seedance-2-0", map[string]any{"prompt": "boat", "duration": 5, "resolution": "720p", "videos": []any{"https://media.example/ref.mp4"}}, 1.75},
		{"seedance-2-0-per-second", "lec-mf-seedance-2-0-gz", map[string]any{"prompt": "boat", "duration": 5, "resolution": "480p", "aspect_ratio": "4:3"}, 1.3},
		{"seedance-2-0-per-second", "lec-mf-seedance-2-0-gz", map[string]any{"prompt": "boat", "duration": 5, "resolution": "1080p"}, 2.85},
		{"seedance-2-0-per-second", "lec-mf-seedance-2-0-gz", map[string]any{"prompt": "boat", "duration": 5, "resolution": "1080p", "videos": []any{"https://media.example/ref.mp4"}}, 5.65},
		{"seedance-2-5-flash-per-second", "lec-ll-seedance-2-5-flash", map[string]any{"prompt": "boat", "duration": 5, "resolution": "480p"}, 1.25},
		{"seedance-2-5-flash-per-second", "lec-ll-seedance-2-5-flash", map[string]any{"prompt": "boat", "duration": 5, "resolution": "720p", "videos": []any{"https://media.example/ref.mp4"}}, 1.75},
		{"seedance-2-5-per-second", "lec-mw-seedance-2-5-slow", map[string]any{"prompt": "boat", "duration": 5, "resolution": "480p"}, 1.45},

		{"seedance-2-5-per-second", "lec-mw-seedance-2-5-slow", map[string]any{"prompt": "boat", "duration": 5, "resolution": "720p"}, 1.95},
		{"seedance-2-5-per-second", "lec-mf-seedance-2-5-gz", map[string]any{"prompt": "boat", "duration": 5, "resolution": "1080p"}, 3.25},
		{"seedance-2-5-per-second", "lec-mw-seedance-2-5-slow", map[string]any{"prompt": "boat", "duration": 5, "resolution": "4k"}, 13},
		{"mf-magi-2", "lec-mf-magi-2", map[string]any{"prompt": "boat", "duration": 30, "videos": slices.Repeat([]any{"https://media.example/ref.mp4"}, 5)}, 4},
		{"mg-magi-2", "lec-jw-magi-2", map[string]any{"prompt": "boat", "duration": 12}, 2},
		{"mg-magi-2", "lec-jw-magi-2", map[string]any{"prompt": "boat", "duration": 4, "videos": []any{"https://media.example/ref.mp4"}}, 2},
	} {
		t.Run(tc.model+"/"+tc.upstream, func(t *testing.T) {
			assert.Contains(t, plugin.Meta.Models, tc.model)
			defaults, found := plugin.Meta.DefaultsForModel(tc.model)
			require.True(t, found)
			require.NotEmpty(t, defaults.BillingExpr)

			ctx := lecAPIContext(tc.model, tc.body)
			request := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)
			body := request["body"].(map[string]any)
			assert.Equal(t, tc.upstream, body["model"])
			if ratio, specified := tc.body["aspect_ratio"]; specified {
				assert.Equal(t, ratio, body["aspect_ratio"])
				assert.Equal(t, tc.body["videos"], body["videos"])
			}
			facts := lecAPIHook(t, plugin, "extractUsage", ctx)
			switch tc.model {
			case "vg-seedance-2-0-fast-cc", "md-seedance-2-5-900-720p", "md-seedance-2-0-900-720p", "vw-seedance-2-0-fast",
				"ap-kling-4-yz", "shuikule-seedance-2-5-bd":
				assert.NotContains(t, body, "resolution", "upstream fixes the resolution")
				assert.Equal(t, "720p", facts["resolution"])
			case "mf-magi-2":
				assert.NotContains(t, body, "resolution")
				assert.Equal(t, "1080p", facts["resolution"])
				assert.Equal(t, tc.body["videos"], body["videos"])
			case "vg-minimax-h3-2k":
				assert.NotContains(t, body, "resolution")
				assert.Equal(t, "1440p", facts["resolution"])
			case "vp-seedance-2-5-flash-t":
				assert.NotContains(t, body, "resolution", "upstream fixes the resolution")
				assert.Equal(t, "480p", facts["resolution"])
			}
			switch tc.model {
			case "am-minimax-h3-official":
				if tc.body["resolution"] == nil {
					assert.Equal(t, "768p", body["resolution"])
					assert.Equal(t, float64(5), body["duration"])
					assert.Equal(t, "16:9", body["aspect_ratio"])
				} else {
					assert.Equal(t, "1440p", body["resolution"])
					assert.Equal(t, float64(15), body["duration"])
					assert.Equal(t, tc.body["first_frame"], body["first_frame"])
					assert.Equal(t, tc.body["last_frame"], body["last_frame"])
				}
			case "vw-seedance-2-0-fast":
				assert.NotContains(t, body, "duration", "upstream fixes the duration")
				assert.Equal(t, float64(15), facts["seconds"])
			}
			cost, _, err := billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
			require.NoError(t, err)
			assert.InDelta(t, tc.price, cost, 1e-12)
		})
	}
}

func TestLecAPIMagiEntries(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	{
		const id, title = "mg-magi-2", "Magi-2"
		d := plugin.Meta.ModelDefaults[id]
		assert.Equal(t, title, d.DisplayName)
		assert.Equal(t, "Magi-2", d.Icon)
		require.Len(t, d.VideoSpecs, 1)
		assert.Equal(t, "1080p", d.VideoSpecs[0].Resolution)
		ctx := lecAPIContext(id, map[string]any{"prompt": "boat", "aspect_ratio": "auto"})
		assert.Empty(t, lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["lecapiRouteAlternatives"])
		ctx["upstream"] = map[string]any{"kind": "new_api"}
		req := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)
		assert.Equal(t, id, req["body"].(map[string]any)["model"])
		assert.NotContains(t, req, "lecapiRouteAlternatives")
	}
	for _, body := range []map[string]any{{"prompt": "boat", "videos": []any{"https://media.example/clip.mp4"}}, {"prompt": "boat", "audios": []any{"https://media.example/music.mp3"}}} {
		req := lecAPIHook(t, plugin, "buildSubmitRequest", lecAPIContext("mg-magi-2", body))
		assert.Equal(t, "lec-jw-magi-2", req["body"].(map[string]any)["model"])
		assert.Empty(t, req["lecapiRouteAlternatives"], "only the JW request route is active")
	}
	_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", lecAPIContext("mg-magi-2", map[string]any{"prompt": "boat", "duration": 13}))
	require.Error(t, err)
	for _, private := range []string{"jw-magi-2", "jw-magi-2-sec", "lec-mg-magi-2", "magi-2-per-second"} {
		assert.NotContains(t, plugin.Meta.Models, private)
		_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", lecAPIContext(private, map[string]any{"prompt": "boat"}))
		require.Error(t, err)
	}
}

func TestLecAPIMLWan3FrameInputsAndReferenceVideoLimit(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	const firstFrame = "https://media.example/start.png"
	const lastFrame = "https://media.example/end.png"
	ctx := lecAPIContext("wan-3-0-per-second", map[string]any{"prompt": "boat", "start_image": firstFrame, "end_image": lastFrame})
	request := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)
	assert.Equal(t, firstFrame, request["start_image"])
	assert.Equal(t, lastFrame, request["end_image"])

	defaults, found := plugin.Meta.DefaultsForModel("wan-3-0-per-second")
	require.True(t, found)
	assert.Contains(t, defaults.Description["zh"], "参考视频输入按秒计费")

	ctx = lecAPIContext("wan-3-0-per-second", map[string]any{
		"prompt": "boat",
		"videos": []any{"https://media.example/first.mp4", "https://media.example/second.mp4"},
	})
	for _, tc := range []struct{ duration, primary string }{
		{"7.4", "lec-ml-wan-3"}, {"8", "lec-aj-wan-3-0"},
	} {
		probe := jsplugin.WithMediaProber(t.Context(), func(_ context.Context, _ jsplugin.FetchRequest) (jsplugin.FetchResponse, error) {
			return jsplugin.FetchResponse{Status: http.StatusOK, Body: []byte(tc.duration)}, nil
		})
		value, err := plugin.Engine.Call(probe, "buildSubmitRequest", ctx)
		require.NoError(t, err)
		submit := value.(map[string]any)
		assert.Equal(t, tc.primary, submit["body"].(map[string]any)["model"])
		if tc.primary == "lec-ml-wan-3" {
			assert.Len(t, submit["lecapiRouteAlternatives"], 1)
			assert.Equal(t, "lec-aj-wan-3-0", submit["lecapiRouteAlternatives"].([]any)[0].(map[string]any)["model"])
		} else {
			assert.Empty(t, submit["lecapiRouteAlternatives"])
		}
		facts, err := plugin.Engine.Call(probe, "extractUsage", ctx)
		require.NoError(t, err)
		assert.EqualValues(t, 16, facts.(map[string]any)["reference_seconds"])
	}
}

func TestLecAPIOpenAIVideoFrameRoles(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	const first, last = "https://media.example/a.png", "https://media.example/b.png"
	for _, name := range []string{"ap-seedance-2-5-ot", "ap-muse-video-720-10s", "am-minimax-h3-official", "wan-3-0-per-second", "gt-seedance-2-0-full", "ms-minimax-h3"} {
		t.Run(name, func(t *testing.T) {
			for _, pair := range [][2]string{{first, ""}, {first, last}, {last, first}} {
				fields := map[string]any{"model": name, "prompt": "transition", "first_frame": pair[0]}
				if pair[1] != "" {
					fields["last_frame"] = pair[1]
				}
				decoded, err := plugin.Engine.CallPath(t.Context(), "protocols", []string{"openai_video", "decodeRequest"}, map[string]any{"body": map[string]any{"kind": "json", "value": fields}})
				require.NoError(t, err)
				request := lecAPIHook(t, plugin, "buildSubmitRequest", lecAPIContext(name, decoded.(map[string]any)["requestBody"].(map[string]any)))
				body := request["body"].(map[string]any)
				if name == "gt-seedance-2-0-full" || name == "ms-minimax-h3" {
					want, mode := []any{pair[0]}, "singleImage2video"
					if pair[1] != "" {
						want, mode = append(want, pair[1]), "frames2video"
					}
					assert.Equal(t, want, body["images"])
					if name == "gt-seedance-2-0-full" {
						assert.Equal(t, mode, body["mode"])
					} else {
						assert.NotContains(t, body, "mode")
					}
					assert.NotContains(t, body, "first_frame")
					continue
				}
				startKey, endKey := "first_frame", "last_frame"
				if name == "wan-3-0-per-second" {
					startKey, endKey = "start_image", "end_image"
				}
				assert.Equal(t, pair[0], body[startKey])
				if pair[1] == "" {
					assert.NotContains(t, body, endKey)
				} else {
					assert.Equal(t, pair[1], body[endKey])
				}
				assert.NotContains(t, body, "images")
			}
			refs := []any{first, last}
			body := lecAPIHook(t, plugin, "buildSubmitRequest", lecAPIContext(name, map[string]any{"prompt": "reference", "images": refs}))["body"].(map[string]any)
			assert.Equal(t, refs, body["images"])
			assert.NotContains(t, body, "first_frame")
			assert.NotContains(t, body, "start_image")
			assert.NotContains(t, body, "mode")
		})
	}
	for _, fields := range []map[string]any{{"last_frame": last}, {"first_frame": first, "images": []any{last}}, {"first_frame": first, "mode": "mixed2video"}, {"first_frame": first, "metadata": map[string]any{"first_frame_url": last}}} {
		fields["prompt"] = "transition"
		_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", lecAPIContext("gt-seedance-2-0-full", fields))
		require.Error(t, err)
	}
}

func TestLecAPITemporaryMarkupCapAppliesOnlyToPerRequestPricing(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, tc := range []struct {
		model string
		body  map[string]any
		want  float64
	}{
		{"ms-minimax-h3", map[string]any{"prompt": "boat", "duration": 5}, 0.7},
	} {
		t.Run(tc.model, func(t *testing.T) {
			ctx := lecAPIContext(tc.model, tc.body)
			request := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)
			assert.Equal(t, "lec-"+tc.model, request["body"].(map[string]any)["model"])
			facts := lecAPIHook(t, plugin, "extractUsage", ctx)
			defaults, found := plugin.Meta.DefaultsForModel(tc.model)
			require.True(t, found)
			cost, _, err := billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
			require.NoError(t, err)
			assert.InDelta(t, tc.want, cost, 1e-12)
		})
	}
}

func TestLecAPIImagePoolsBillAndRouteByRequestedResolution(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, tc := range []struct {
		model, displayName, nw, batch string
		prices                        [3]float64
	}{
		{"st-gpt-image-2", "gpt-image-2", "lec-nw-image-2", "lec-s9-image-2", [3]float64{0.032, 0.036, 0.060}},
		{"st-image-2.5", "gpt-image-2.5", "lec-nw-image-2-5", "lec-s9-image-2-5", [3]float64{0.032, 0.036, 0.060}},
		{"st-gpt-image-2.6", "gpt-image-2.6", "lec-nw-image-2-6", "", [3]float64{0.048, 0.060, 0.084}},
	} {
		t.Run(tc.model, func(t *testing.T) {
			defaults, ok := plugin.Meta.DefaultsForModel(tc.model)
			require.True(t, ok)
			assert.Equal(t, tc.displayName, defaults.DisplayName)
			for i, resolution := range []string{"1K", "2K", "4K"} {
				for _, n := range []int{1, 3} {
					ctx := lecAPIContext(tc.model, map[string]any{"prompt": "boat", "metadata": map[string]any{"resolution": strings.ToLower(resolution), "n": n}})
					if n > 1 && tc.batch == "" {
						_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", ctx)
						require.Error(t, err)
						continue
					}
					request := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)
					body := request["body"].(map[string]any)
					want := tc.nw
					if tc.batch != "" && (n > 1 || resolution == "4K") {
						want = tc.batch
					}
					assert.Equal(t, want, body["model"])
					assert.Equal(t, resolution, body["resolution"])
					facts := lecAPIHook(t, plugin, "extractUsage", ctx)
					assert.Equal(t, resolution, facts["resolution"])
					assert.Equal(t, float64(n), facts["image_count"])
					cost, _, err := billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
					require.NoError(t, err)
					assert.InDelta(t, tc.prices[i]*float64(n), cost, 1e-12)
					ctx["upstream"] = map[string]any{"kind": "new_api"}
					chained := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)
					assert.Equal(t, tc.model, chained["body"].(map[string]any)["model"])
					assert.NotContains(t, chained, "lecapiImageAlternatives")
				}
			}
		})
	}
	for _, old := range []string{"s9-image-2", "s9-image-2-5", "ac-image-2", "ac-image-2-5-flare", "ac-image-2-5-sunburst", "nw-image-2", "nw-image-2-5", "nw-image-2-6", "tinysnow-image-2", "tinysnow-image-2-5-flare", "tinysnow-image-2-5-sunburst", "image-2", "image2"} {
		assert.NotContains(t, plugin.Meta.Models, old)
		ctx := lecAPIContext(old, map[string]any{"prompt": "boat"})
		_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", ctx)
		require.ErrorContains(t, err, "public LecAPI image")
	}
}

func TestLecAPIVideoPoolsBillAndRouteByRequestedResolution(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, tc := range []struct {
		entry, resolution, vendor string
		body                      map[string]any
		price                     float64
	}{

		{"seedance-2-5-per-request", "720p", "lec-mm-seedance-2-5", map[string]any{"duration": 5}, 5.5},
		{"seedance-2-5-per-request", "480p", "lec-ty-seedance-2-5-1050-flxd", map[string]any{"duration": 5, "images": []any{"http://media.example/image.png"}}, 4.2},
		{"seedance-2-5-per-request", "480p", "lec-am-seedance-2-5-nn", map[string]any{"duration": 30, "videos": []any{"https://media.example/ref.mp4"}}, 4.2},

		{"seedance-2-0-per-request", "720p", "lec-ty-seedance-2-0-full-933-w-720p", map[string]any{"duration": 5, "images": []any{"https://media.example/image.png"}, "videos": []any{"https://media.example/ref.mp4"}}, 3.3},
		{"seedance-2-0-fast-per-request", "720p", "lec-jw-seedance-2-0-fast", nil, 1.9},
		{"seedance-2-0-fast-per-request", "720p", "lec-seedance-2-0-fast-933-720p", map[string]any{"videos": []any{"https://media.example/ref.mp4"}}, 4.8},
		{"seedance-2-0-mini-per-request", "480p", "lec-seedance-2-0-mini-b1-480p", nil, 1.8},
		{"seedance-2-0-mini-per-request", "720p", "lec-seedance-2-0-mini-c9-933-720p", nil, 3},
		{"seedance-2-0-mini-per-second", "480p", "lec-ll-seedance-2-0-mini", nil, 0.4},
		{"seedance-2-0-mini-per-second", "720p", "lec-ll-seedance-2-0-mini", nil, 0.6},
		{"wan-3-0-per-request", "480p", "lec-am-wan-3-0-480p", map[string]any{"duration": 5}, 3},
		{"wan-3-0-per-request", "720p", "lec-mw-wan-3-0-s", map[string]any{"duration": 5}, 4},
		{"wan-3-0-per-request", "1080p", "lec-mw-wan-3-0-s", map[string]any{"duration": 30}, 4.2},
		{"wan-3-0-per-second", "480p", "lec-ml-wan-3", map[string]any{"duration": 5}, 1.1},
		{"wan-3-0-per-second", "720p", "lec-ml-wan-3", map[string]any{"duration": 5}, 1.95},
		{"wan-3-0-per-second", "1080p", "lec-aj-wan-3-0", map[string]any{"duration": 2}, 1.48},
		{"wan-3-0-prime-per-second", "480p", "lec-aj-wan-3-0-prime", map[string]any{"duration": 5}, 1.5},
		{"wan-3-0-prime-per-second", "1080p", "lec-aj-wan-3-0-prime", map[string]any{"duration": 5}, 5.9},
	} {
		t.Run(tc.entry+"/"+tc.resolution, func(t *testing.T) {
			body := map[string]any{"prompt": "boat", "resolution": tc.resolution}
			maps.Copy(body, tc.body)
			ctx := lecAPIContext(tc.entry, body)
			submit := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)
			request := submit["body"].(map[string]any)
			assert.Equal(t, tc.vendor, request["model"])
			if tc.entry == "seedance-2-5-per-request" && tc.resolution == "720p" {
				alternatives, ok := submit["lecapiRouteAlternatives"].([]any)
				require.True(t, ok)
				require.NotEmpty(t, alternatives)
				for _, alternative := range alternatives {
					assert.NotEqual(t, "lec-ty-seedance-2-5-1050-flxd", alternative.(map[string]any)["model"])
				}
			}
			if tc.entry == "seedance-2-0-per-request" {
				assert.Empty(t, submit["lecapiRouteAlternatives"], "the reduced tiers must not fall back to higher-cost routes")
			}
			if tc.entry == "wan-3-0-per-request" {
				if tc.vendor == "lec-am-wan-3-0-480p" {
					assert.NotContains(t, request, "resolution")
				}
				assert.Empty(t, submit["lecapiRouteAlternatives"])
			}
			ctx["upstream"] = map[string]any{"kind": "new_api"}
			chained := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)
			assert.Equal(t, tc.entry, chained["model"])
			assert.Equal(t, tc.resolution, chained["resolution"])
			defaults, found := plugin.Meta.DefaultsForModel(tc.entry)
			require.True(t, found)
			facts := lecAPIHook(t, plugin, "extractUsage", ctx)
			assert.Equal(t, tc.resolution, facts["resolution"])
			cost, _, err := billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
			require.NoError(t, err)
			assert.InDelta(t, tc.price, cost, 1e-12)
		})
	}
	const fastPool = "seedance-2-0-fast-per-request"
	for _, tc := range []struct {
		duration int
		videos   []string
		wantVP   bool
	}{
		{duration: 5, wantVP: true},
		{duration: 4},
		{duration: 5, videos: []string{"https://media.example/ref.mp4"}},
	} {
		body := map[string]any{"prompt": "boat", "duration": tc.duration}
		if len(tc.videos) > 0 {
			body["videos"] = tc.videos
		}
		var submit struct {
			Dispatch struct{ Costs map[string]float64 } `json:"lecapiDispatch"`
		}
		require.NoError(t, plugin.Engine.CallInto(t.Context(), &submit, "buildSubmitRequest", lecAPIContext(fastPool, body)))
		assert.Equal(t, 1.0, submit.Dispatch.Costs["lec-jw-seedance-2-0-fast"])
		if tc.wantVP {
			assert.Equal(t, 1.3, submit.Dispatch.Costs["lec-vp-seedance-2-0-fast"])
		} else {
			assert.NotContains(t, submit.Dispatch.Costs, "lec-vp-seedance-2-0-fast")
		}
	}
	_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", lecAPIContext("wan-3-0-per-request", map[string]any{
		"prompt": "boat", "resolution": "480p", "duration": 2,
	}))
	require.ErrorContains(t, err, "No LecAPI route supports this combination")
	for _, tc := range []struct {
		entry, resolution string
	}{
		{"seedance-2-0-per-request", "480p"},
		{"seedance-2-5-per-request", "4k"},
		{"seedance-2-5-per-request", "1080p"},
		{"seedance-2-5-flash-per-second", "1080p"},
	} {
		_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", lecAPIContext(tc.entry, map[string]any{"prompt": "boat", "resolution": tc.resolution}))
		require.Error(t, err)
	}
	for _, body := range []map[string]any{
		{"prompt": "boat", "duration": 5, "videos": []any{"https://media.example/ref.mp4"}},
		{"prompt": "boat", "duration": 4, "images": []any{"https://media.example/image.png"}, "videos": []any{"https://media.example/ref.mp4"}},
	} {
		_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", lecAPIContext("seedance-2-0-per-request", body))
		require.ErrorContains(t, err, "No LecAPI route supports this combination")
	}
}

func TestLecAPISeedancePoolsSupportMappedLegacyIDs(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, tc := range []struct{ short, display, legacy, vendor string }{
		{"seedance-2-0-per-request", "Seedance 2.0 · 按次", "seedance-2-0-request-420", "lec-ty-seedance-2-0-full-933-w-720p"},
	} {
		t.Run(tc.short, func(t *testing.T) {
			assert.Contains(t, plugin.Meta.Models, tc.short)
			assert.NotContains(t, plugin.Meta.Models, tc.legacy)
			defaults, ok := plugin.Meta.DefaultsForModel(tc.short)
			require.True(t, ok)
			assert.Equal(t, tc.display, defaults.DisplayName)
			ctx := lecAPIContext(tc.legacy, map[string]any{"model": tc.legacy, "prompt": "boat", "images": []string{"https://media.example/i.png"}, "videos": []string{"https://media.example/v.mp4"}})
			ctx["upstreamModel"] = tc.short
			request := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)
			assert.Equal(t, tc.vendor, request["model"])
			ctx["taskId"] = "old/task"
			ctx["upstreamModel"] = tc.legacy
			ctx["upstream"] = map[string]any{"kind": "new_api"}
			assert.Equal(t, "https://lec.example/lecapi/v1/videos/old%2Ftask", lecAPIHook(t, plugin, "buildQueryRequest", ctx)["url"])
		})
	}
	for _, name := range []string{
		"seedance-2-5-03", "seedance-2-5-request-600-480p-480-1080p-960-4k-1080",
		"seedance-2-5-04", "seedance-2-5-request-600-480p-600",
	} {
		assert.NotContains(t, plugin.Meta.Models, name)
		ctx := lecAPIContext(name, map[string]any{"prompt": "boat"})
		_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", ctx)
		require.ErrorContains(t, err, "No LecAPI route is currently available")
		ctx["taskId"] = "old/task"
		assert.Equal(t, "https://lec.example/v1/videos/old%2Ftask", lecAPIHook(t, plugin, "buildQueryRequest", ctx)["url"])
	}

	source, err := builtinplugins.Source("lecapi")
	require.NoError(t, err)
	source = strings.ReplaceAll(source, "\r\n", "\n")
	prefix := `"lec-mf-seedance-2-5-30ref": {` + "\n    kind:"
	require.Contains(t, source, prefix)
	source = strings.Replace(source, prefix, strings.Replace(prefix, "kind:", "retired: true,\n    kind:", 1), 1)
	updated, err := jsplugin.NewRegistry().RegisterFactory(source, jsplugin.Options{Key: "lecapi"})
	require.NoError(t, err)
	require.Contains(t, updated.Meta.Models, "seedance-2-5-per-request")
	ctx := lecAPIContext("seedance-2-5-request-720", map[string]any{"prompt": "boat", "images": []any{"https://media.example/ref.png"}, "resolution": "720p"})
	ctx["upstreamModel"] = "seedance-2-5-per-request"
	ctx["requestBody"].(map[string]any)["duration"] = 5
	request := lecAPIHook(t, updated, "buildSubmitRequest", ctx)["body"].(map[string]any)
	assert.Equal(t, "lec-mm-seedance-2-5", request["model"])
}

func TestLecAPISeedance25RoutesByResolutionAndMaterials(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	const name = "seedance-2-5-per-request"
	defaults, found := plugin.Meta.DefaultsForModel(name)
	require.True(t, found)
	for _, text := range []string{"720p：最多 30 张图", "videos：参考视频"} {
		assert.Contains(t, defaults.Description["zh"], text)
	}
	assert.Contains(t, defaults.Description["zh"], "480p：最多 20 张图")
	var published []struct {
		Model, Route string
		Resolutions  []string
	}
	require.NoError(t, plugin.Engine.CallInto(t.Context(), &published, "listLecAPIVideoRoutes"))
	for _, tc := range []struct {
		model, resolution string
		routes            []string
	}{
		{name, "480p", []string{"lec-hj-seedance-2-5-1", "lec-am-seedance-2-5-nn", "lec-ty-seedance-2-5-1050-flxd"}},
		{name, "720p", []string{"lec-hj-seedance-2-5-2", "lec-am-seedance-2-5-nn", "lec-jw-seedance-2-5-full", "lec-mf-seedance-2-5-mo", "lec-mg-seedance-2-5", "lec-mf-seedance-2-5-30ref", "lec-mm-seedance-2-5", "lec-mm-seedance-2-5-full", "lec-vp-seedance-2-5-301010-49", "lec-mj-seedance-2-5-bd-720p", "lec-shuikule-seedance-2-5-bd", "lec-vp-seedance-2-5-bd"}},
		{"seedance-2-5-per-second", "480p", []string{"lec-ll-seedance-2-5", "lec-vg-seedance-2-5-pa", "lec-mf-seedance-2-5-gz", "lec-shuikule-seedance-2-5-m", "lec-mw-seedance-2-5-slow"}},
		{"seedance-2-5-per-second", "720p", []string{"lec-haya-seedance-2-5-m", "lec-mg-seedance-2-5-6", "lec-vg-seedance-2-5-pa", "lec-shuikule-seedance-2-5-m", "lec-mw-seedance-2-5-slow"}},
		{"seedance-2-5-per-second", "1080p", []string{"lec-mf-seedance-2-5-gz", "lec-shuikule-seedance-2-5-m"}},
		{"seedance-2-5-per-second", "4k", []string{"lec-mw-seedance-2-5-slow"}},
		{"seedance-2-5-flash-per-second", "480p", []string{"lec-ll-seedance-2-5-flash", "lec-mf-seedance-2-5-flash-gz", "lec-qora-seedance-2-5-flash"}},
		{"seedance-2-5-flash-per-second", "720p", []string{"lec-ll-seedance-2-5-flash", "lec-mf-seedance-2-5-flash-gz"}},
		{"seedance-2-0-mini-per-second", "720p", []string{"lec-ll-seedance-2-0-mini"}},
	} {
		t.Run(tc.model+"/"+tc.resolution, func(t *testing.T) {
			var listed []string
			for _, entry := range published {
				if entry.Model == tc.model && slices.Contains(entry.Resolutions, tc.resolution) {
					listed = append(listed, entry.Route)
				}
			}
			assert.ElementsMatch(t, tc.routes, listed)
			ctx := lecAPIContext(tc.model, map[string]any{"prompt": "boat", "duration": 5, "resolution": tc.resolution})
			submit := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)
			assert.Contains(t, listed, submit["body"].(map[string]any)["model"])
			alternatives, _ := submit["lecapiRouteAlternatives"].([]any)
			for _, alternative := range alternatives {
				assert.Contains(t, listed, alternative.(map[string]any)["model"])
			}
		})
	}
	for _, tc := range []struct {
		seconds int
		media   map[string]any
		routes  []string
	}{
		{5, map[string]any{"images": []any{"https://media.example/image.png"}}, []string{"lec-hj-seedance-2-5-1", "lec-am-seedance-2-5-nn", "lec-ty-seedance-2-5-1050-flxd"}},
		{9, map[string]any{"videos": []any{"https://media.example/ref.mp4"}}, []string{"lec-am-seedance-2-5-nn"}},
		{10, map[string]any{}, []string{"lec-am-seedance-2-5-nn"}},
	} {
		body := map[string]any{"prompt": "boat", "resolution": "480p", "duration": tc.seconds}
		maps.Copy(body, tc.media)
		submit := lecAPIHook(t, plugin, "buildSubmitRequest", lecAPIContext(name, body))
		routes := []any{submit["body"]}
		alternatives, _ := submit["lecapiRouteAlternatives"].([]any)
		var got []string
		for _, route := range append(routes, alternatives...) {
			wire := route.(map[string]any)
			got = append(got, wire["model"].(string))
			if wire["model"] == "lec-hj-seedance-2-5-1" {
				assert.NotContains(t, wire, "resolution")
			} else {
				assert.Equal(t, "480p", wire["resolution"])
			}
		}
		assert.ElementsMatch(t, tc.routes, got)
	}
	const referenceVideo = "https://media.example/reference.mp4"
	videoCtx := lecAPIContext(name, map[string]any{"prompt": "boat", "videos": []any{referenceVideo}})
	probe := jsplugin.WithMediaProber(t.Context(), func(_ context.Context, request jsplugin.FetchRequest) (jsplugin.FetchResponse, error) {
		assert.Equal(t, referenceVideo, request.URL)
		return jsplugin.FetchResponse{Status: http.StatusOK, Body: []byte("8")}, nil
	})
	value, err := plugin.Engine.Call(probe, "buildSubmitRequest", videoCtx)
	require.NoError(t, err)
	videoBody := value.(map[string]any)["body"].(map[string]any)
	assert.Equal(t, "lec-mm-seedance-2-5", videoBody["model"])
	assert.Equal(t, []any{referenceVideo}, videoBody["videos"])
	assert.Equal(t, "720p", videoBody["resolution"])
	facts, err := plugin.Engine.Call(probe, "extractUsage", videoCtx)
	require.NoError(t, err)
	assert.Equal(t, "720p", facts.(map[string]any)["resolution"])
	cost, _, err := billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts.(map[string]any)})
	require.NoError(t, err)
	assert.InDelta(t, 5.5, cost, 1e-12)
	videoCtx["requestBody"].(map[string]any)["images"] = slices.Repeat([]any{"https://media.example/ref.png"}, 31)
	_, err = plugin.Engine.Call(probe, "buildSubmitRequest", videoCtx)
	require.ErrorContains(t, err, "supports this combination")

	for _, renderer := range []struct {
		export string
		path   []string
	}{
		{"native", []string{"task"}},
		{"protocols", []string{"openai_video", "render"}},
	} {
		result, err := plugin.Engine.CallPath(t.Context(), renderer.export, renderer.path, map[string]any{"model": name}, map[string]any{
			"data": map[string]any{"model": "lec-mf-seedance-2-5-30ref", "result": map[string]any{"model_name": "lec-mf-seedance-2-5-30ref"}},
		})
		require.NoError(t, err)
		encoded, err := common.Marshal(result)
		require.NoError(t, err)
		assert.NotContains(t, string(encoded), "mf-seedance")
		assert.Contains(t, string(encoded), `"model":"seedance-2-5-per-request"`)
	}
	for _, input := range []map[string]any{
		{"resolution": "1080p"},
		{"metadata": map[string]any{"duration": 31}},
		{"metadata": map[string]any{"model": "lec-hc-seedance-2-5-3010"}},
		{"resolution": "480p", "images": []any{"http://media.example/image.png"}, "duration": 4},
		{"resolution": "480p", "videos": []any{"http://media.example/source.mp4"}},
		{"resolution": "480p", "duration": 5, "images": slices.Repeat([]any{"https://media.example/image.png"}, 21)},
	} {
		input["prompt"] = "boat"
		_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", lecAPIContext(name, input))
		require.Error(t, err)
	}
	for _, old := range []string{"mj-seedance-2-5-fd-720p", "lec-mf-seedance-2-5-std", "lec-vg-sd-2-0-900-720p-fast", "lec-ty-seedance-2-5-1050-flxd"} {
		assert.NotContains(t, plugin.Meta.Models, strings.TrimPrefix(old, "lec-"))
		ctx := lecAPIContext(old, map[string]any{"prompt": "boat"})
		_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", ctx)
		require.Error(t, err)
		mapped := lecAPIContext(name, map[string]any{"prompt": "boat"})
		mapped["upstreamModel"] = old
		_, err = plugin.Engine.Call(t.Context(), "buildSubmitRequest", mapped)
		require.Error(t, err)
		_, err = plugin.Engine.CallPath(t.Context(), "native", []string{"createVideo"}, map[string]any{
			"body": map[string]any{"kind": "json", "value": map[string]any{"model": old, "prompt": "boat"}},
		})
		require.Error(t, err)
		ctx["taskId"] = "historical/id"
		assert.Equal(t, "https://lec.example/v1/videos/historical%2Fid", lecAPIHook(t, plugin, "buildQueryRequest", ctx)["url"])
	}
}

func TestLecAPIInlineImageArtifactsRemainAvailableForStorage(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	data := map[string]any{"data": []any{map[string]any{"b64_json": "aW1hZ2U="}, map[string]any{"url": "https://cdn.example/second.png"}}}
	ctx := lecAPIContext("image2", nil)
	ctx["status"], ctx["action"], ctx["data"] = "SUCCESS", "imagine", data
	ctx["state"] = map[string]any{"queryable": false}
	ctx["upstreamTaskId"] = "sync-local-id"
	artifacts, err := plugin.Engine.Call(t.Context(), "listArtifacts", ctx)
	require.NoError(t, err)
	require.Len(t, artifacts, 2)
	for index, expected := range []string{"data:image/png;base64,aW1hZ2U=", "https://cdn.example/second.png"} {
		ctx["artifactKey"] = []string{"image-b64-1", "image-1"}[index]
		descriptor := lecAPIHook(t, plugin, "buildContentRequest", ctx)
		assert.Equal(t, expected, descriptor["url"])
		assert.Equal(t, true, descriptor["credentialless"])
		assert.NotContains(t, descriptor, "headers")
	}
}

func TestLecAPIBindsCatalogModelsToTheirMediaProtocol(t *testing.T) {
	source, err := builtinplugins.Source("lecapi")
	require.NoError(t, err)
	registry := jsplugin.NewRegistry()
	plugin, err := registry.RegisterFactory(source, jsplugin.Options{Key: "lecapi"})
	require.NoError(t, err)
	assert.Contains(t, plugin.Meta.RequiredCapabilities, "submit-no-retry@1")
	assert.True(t, plugin.Meta.SupportsUpstream(jsplugin.UpstreamKindNewAPI))
	priced := 0
	displayNames := make(map[string]struct{})
	for _, modelName := range plugin.Meta.Models {
		assert.False(t, strings.HasPrefix(modelName, "lec-"), "vendor prefixes are private")
		defaults, found := plugin.Meta.ModelDefaults[modelName]
		require.True(t, found)
		assert.NotEmpty(t, defaults.DisplayName, modelName)
		assert.False(t, strings.HasPrefix(defaults.DisplayName, "Stolas "), modelName)
		assert.NotRegexp(t, ` · [0-9]{2}$`, defaults.DisplayName, modelName)
		assert.NotContains(t, displayNames, defaults.DisplayName, "duplicate public title for %s", modelName)
		displayNames[defaults.DisplayName] = struct{}{}
		if defaults.BillingExpr != "" {
			priced++
		}
		for _, description := range defaults.Description {
			assert.NotContains(t, description, "lec-")
		}
	}
	assert.Equal(t, len(plugin.Meta.Models), priced)
	usage, _ := plugin.Meta.UsageForModel("seedance-2-5-per-second")
	assert.Equal(t, "Reference video input unit price", usage["reference_seconds"].Description["en"])
	assert.Equal(t, "参考视频输入单价", usage["reference_seconds"].Description["zh"])
	assert.Equal(t, "Wan 3.0 · 按秒", plugin.Meta.ModelDefaults["wan-3-0-per-second"].DisplayName)
	for _, name := range []string{
		"ap-seedance-2-0", "haya-seedance-2-0-vc-720p", "jl-wan-3-0-1055-720p",
		"mj-seedance-2-5-zd", "nzt-wan-3-0-prime",
		"mf-seedance-2-5-t1", "h3video-2k", "am-wan-3-0", "jm-seedance-2-5", "jm-seedance-2-5-flash", "MiniMax-H3", "gt-seedance-2-5-720p",
		"ac-seedance-2-0-fast-2-720p", "wan-3-0", "ap-wan-3-0-720p", "qs-wan-3-0-cc-720p",
		"vg-seedance-2-5-vg-720p", "haya-seedance-2-5-flash",
		"59-seedance-2-5-flash", "59-seedance-2-0-mini", "59-seedance-2-0-full", "59-seedance-2-0-fast",
		"haya-seedance-2-0-xg-720", "vg-seedance-2-0-mini-cc",
		"mj-seedance-2-0-full-933-jd",
		"jl-seedance-2-0-fast-auto", "jl-seedance-2-0-full",
		"hc-seedance-2-0-903", "vg-wan-3-0", "md-seedance-2-0-fast-900-720p",
		"ap-seedance-2-0-image-audio", "rs-seedance-2-0-fast",
		"vw-seedance-2-0-fast", "vp-seedance-2-5-flash-t",
		"zy-seedance-2-5-discount2", "zy-seedance-2-5-discount", "mf-seedance-2-5-x", "hc-seedance-2-5-3010",
		"vv-seedance-2-5-r2", "vv-seedance-2-5-r2-plus", "haya-seedance-2-5-xg-480p",
		"seedance-2-5-301010", "mj-seedance-2-5-qn", "vp-seedance-2-5-flash", "vp-seedance-2-5-flash-m",
		"seedance-2-0-request-156", "seedance-2-0-request-240", "seedance-2-0-request-360",
	} {
		assert.NotContains(t, plugin.Meta.Models, name)
		assert.NotContains(t, plugin.Meta.ModelDefaults, name)
		_, bound := registry.Generation().LookupEndpoint("POST", "/v1/videos", name)
		assert.False(t, bound, name)
		for _, hook := range []string{"buildSubmitRequest", "extractUsage"} {
			_, err := plugin.Engine.Call(t.Context(), hook, lecAPIContext(name, map[string]any{"prompt": "boat"}))
			require.ErrorContains(t, err, "is no longer available", name)
		}
		_, err := plugin.Engine.CallPath(t.Context(), "native", []string{"createVideo"}, map[string]any{
			"body": map[string]any{"kind": "json", "value": map[string]any{"model": name, "prompt": "boat"}},
		})
		require.ErrorContains(t, err, "is no longer available", name)
		query := lecAPIContext(name, nil)
		query["taskId"] = "historical/id"
		assert.Equal(t, "https://lec.example/v1/videos/historical%2Fid", lecAPIHook(t, plugin, "buildQueryRequest", query)["url"])
	}
	for _, tc := range []struct{ name, vendor string }{
		{"wan-3-0-per-second", "Wan"}, {"ms-minimax-h3", "Minimax"}, {"st-gpt-image-2", "OpenAI"},
		{"ac-seedream-5-0-lite", "ByteDance"}, {"seedance-2-0-per-request", "ByteDance"},
		{"nw-nano-banana-2-1", "Google"}, {"sl-midjourney", "Midjourney"},
	} {
		assert.Equal(t, tc.vendor, plugin.Meta.ModelDefaults[tc.name].Vendor, tc.name)
	}
	schema, _ := plugin.Meta.UsageForModel("wan-3-0-per-second")
	assert.ElementsMatch(t, []string{"480p", "720p", "1080p"}, schema["resolution"].Enum)
	for _, name := range []string{"nw-nano-banana-2-1", "tinysnow-banana-3"} {
		facts := lecAPIHook(t, plugin, "extractUsage", lecAPIContext(name, map[string]any{"prompt": "boat"}))
		schema, _ := plugin.Meta.UsageForModel(name)
		assert.Contains(t, schema["resolution"].Enum, facts["resolution"], "omitting an optional resolution must remain valid for %s", name)
	}
	for _, name := range []string{
		"seedance-2-5-per-request", "seedance-2-5-per-second", "seedance-2-5-per-token", "seedance-2-5-flash-per-second",
		"seedance-2-0-per-request", "mw-vidu-q4-nopeak", "seedance-2-0-mini-per-request",
		"wan-3-0-per-request", "wan-3-0-per-second", "wan-3-0-prime-per-second",
	} {
		assert.Contains(t, plugin.Meta.Models, name)
		binding, found := registry.Generation().LookupEndpoint("POST", "/v1/videos", name)
		require.True(t, found, name)
		assert.Equal(t, "lecapi", binding.Plugin.Meta.Key)
		_, bound := registry.Generation().LookupEndpoint("POST", "/v1/images/generations", name)
		assert.False(t, bound, name)
	}
	var seedance20, seedance25 []string
	for _, name := range plugin.Meta.Models {
		if strings.Contains(name, "seedance-2-0") {
			seedance20 = append(seedance20, name)
		}
		if strings.Contains(name, "seedance-2-5") {
			seedance25 = append(seedance25, name)
		}
	}
	assert.ElementsMatch(t, []string{
		"seedance-2-0-per-request", "seedance-2-0-per-second",
		"seedance-2-0-fast-per-request", "seedance-2-0-fast-per-second",
		"seedance-2-0-mini-per-request", "seedance-2-0-mini-per-second",
	}, seedance20)
	assert.ElementsMatch(t, []string{
		"seedance-2-5-per-request", "seedance-2-5-per-second",
		"seedance-2-5-per-token", "seedance-2-5-flash-per-second",
	}, seedance25)
	var wan []string
	for _, name := range plugin.Meta.Models {
		if strings.Contains(name, "wan-3") {
			wan = append(wan, name)
		}
	}
	assert.ElementsMatch(t, []string{"wan-3-0-per-request", "wan-3-0-per-second", "wan-3-0-prime-per-second"}, wan)
	for _, spelling := range []string{"WAN-3-0-PER-SECOND", "wan-3-0-per-second"} {
		canonical, found := registry.Generation().CanonicalModel(spelling)
		require.True(t, found)
		assert.Equal(t, "wan-3-0-per-second", canonical)
		binding, found := registry.Generation().LookupEndpoint("POST", "/v1/videos", canonical)
		require.True(t, found)
		assert.Equal(t, "lecapi", binding.Plugin.Meta.Key)
	}
	imageModels := []string{"st-gpt-image-2", "st-image-2.5", "st-gpt-image-2.6", "nw-nano-banana-2-1", "sl-midjourney", "sl-midjourney-niji", "ac-seedream-5-0-lite", "ac-seedream-5-0-pro", "ty-seedream-5-pro", "tinysnow-banana-3-1", "tinysnow-banana-3", "ty-seedream-5-5"}
	for _, modelName := range plugin.Meta.Models {
		path, protocol := "/v1/videos", "openai_video"
		for _, imageModel := range imageModels {
			if modelName == imageModel {
				path, protocol = "/v1/images/generations", "openai_image"
				break
			}
		}
		binding, found := registry.Generation().LookupEndpoint("POST", path, modelName)
		require.True(t, found, modelName)
		assert.Equal(t, protocol, binding.Protocol, modelName)
	}
	for _, tc := range []struct{ model, path, protocol string }{
		{"st-gpt-image-2", "/v1/images/generations", "openai_image"},
		{"st-image-2.5", "/v1/images/generations", "openai_image"},
		{"ty-seedream-5-pro", "/v1/images/generations", "openai_image"},
		{"ty-seedream-5-5", "/v1/images/generations", "openai_image"},
		{"seedance-2-0-per-request", "/v1/videos", "openai_video"},
		{"seedance-2-5-per-request", "/v1/videos", "openai_video"},

		{"ms-minimax-h3-upscale", "/v1/videos", "openai_video"},
	} {
		binding, found := registry.Generation().LookupEndpoint("POST", tc.path, tc.model)
		require.True(t, found, tc.model)
		assert.Equal(t, tc.protocol, binding.Protocol)
	}
}

func TestLecAPIPublicModelsPreserveVendorRoutingAndGatewayChaining(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, tc := range []struct{ public, vendor string }{
		{"ac-seedream-5-0-pro", "lec-ac-seedream-5-0-pro"}, {"ty-seedream-5-5", "lec-ty-seedream-5-5"},
		{"ap-seedance-2-5-ot", "lec-ap-seedance-2-5-ot"},
	} {
		ctx := lecAPIContext(tc.public, map[string]any{"prompt": "boat"})
		assert.Equal(t, tc.vendor, lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)["model"])
		ctx["upstream"] = map[string]any{"kind": "new_api"}
		assert.Equal(t, tc.public, lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)["model"], "a chained gateway accepts the public plugin identity")
		ctx["model"], ctx["upstreamModel"] = "local-alias", tc.vendor
		delete(ctx, "upstream")
		assert.Equal(t, tc.vendor, lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)["model"], "an explicit final vendor mapping retains its original wire identity")
		ctx["upstream"] = map[string]any{"kind": "new_api"}
		assert.Equal(t, tc.public, lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)["model"])
	}
	data := map[string]any{"model": "lec-aj-wan-3-0", "status": "completed", "url": "https://media.example/a.mp4", "result": map[string]any{"model_name": "lec-ac-image-2"}}
	value, err := plugin.Engine.CallPath(t.Context(), "native", []string{"task"}, map[string]any{}, map[string]any{"task_id": "task_public", "status": "SUCCESS", "data": data})
	require.NoError(t, err)
	encoded, err := common.Marshal(value)
	require.NoError(t, err)
	assert.NotContains(t, string(encoded), `"lec-aj-wan-3-0"`)
	assert.NotContains(t, string(encoded), `"lec-ac-image-2"`)
	assert.Contains(t, string(encoded), `"model":"aj-wan-3-0"`)
	value, err = plugin.Engine.CallPath(t.Context(), "protocols", []string{"openai_video", "render"}, map[string]any{"model": "client-alias"}, map[string]any{"data": data})
	require.NoError(t, err)
	assert.Equal(t, "client-alias", value.(map[string]any)["model"])
}

func TestLecAPIBuildsAndMetersTheFinalMappedBody(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	ctx := lecAPIContext("wan-3-0-per-second", map[string]any{"prompt": "A red boat", "metadata": map[string]any{"duration": 7, "resolution": "1080p"}})
	ctx["model"] = "local-video-alias"
	submit := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)
	assert.Equal(t, "https://lec.example/v1/videos", submit["url"])
	assert.NotContains(t, submit, "model")
	body := submit["body"].(map[string]any)
	assert.Equal(t, "lec-ml-wan-3", body["model"])
	assert.Equal(t, float64(7), body["duration"])
	assert.Equal(t, "1080p", body["resolution"])
	facts := lecAPIHook(t, plugin, "extractUsage", ctx)
	assert.Equal(t, float64(7), facts["seconds"])
	assert.Equal(t, "1080p", facts["resolution"])
	assert.Equal(t, float64(1), facts["requests"])
	ctx["upstream"] = map[string]any{"kind": "new_api"}
	assert.Equal(t, "https://lec.example/lecapi/v1/videos", lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["url"])
	for _, invalid := range []map[string]any{
		{"duration": -1}, {"duration": 31}, {"duration": 5.5}, {"n": 2}, {"parameters": map[string]any{"duration": 9000000000000000000}},
		{"extra": map[string]any{"parameters": map[string]any{"n": 128}}}, {"videos": []any{"http://media.example/ref.mp4"}},
	} {
		request := maps.Clone(invalid)
		request["prompt"] = "A red boat"
		for _, hook := range []string{"buildSubmitRequest", "extractUsage"} {
			_, err := plugin.Engine.Call(t.Context(), hook, lecAPIContext("wan-3-0-per-second", request))
			require.Error(t, err, "%s must validate all parameter containers: %v", hook, invalid)
		}
	}
}

func TestLecAPIOfficialSeedanceReservesSmartDurationAndPreservesMode(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	images := []any{"https://media.example/first.png", "https://media.example/last.png"}
	ctx := lecAPIContext("gt-seedance-2-0-full", map[string]any{"prompt": "boat", "images": images, "metadata": map[string]any{
		"duration": -1, "mode": "frames2video", "aspect_ratio": "adaptive",
	}})
	body := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)
	assert.Equal(t, float64(-1), body["duration"])
	assert.Equal(t, "frames2video", body["mode"])
	assert.Equal(t, "adaptive", body["aspect_ratio"])
	assert.Equal(t, images, body["images"])
	facts := lecAPIHook(t, plugin, "extractUsage", ctx)
	assert.Equal(t, float64(15), facts["seconds"], "smart duration reserves the longest supported output")
	completion := lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, map[string]any{"status": "SUCCESS"}, map[string]any{"seconds": 7})
	assert.Equal(t, float64(7), completion["seconds"])
	ctx["requestBody"] = map[string]any{"prompt": "boat", "images": images}
	body = lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)
	assert.NotContains(t, body, "mode", "omitted mode lets upstream infer production mode from references")
}

func TestLecAPIConvertsImageSizesWithoutChangingGenerationSettings(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, protocol := range plugin.Meta.Protocols {
		if protocol.Name != jsplugin.ProtocolOpenAIImage {
			continue
		}
		require.NotEmpty(t, protocol.Models)
		for _, name := range protocol.Models {
			t.Run(name, func(t *testing.T) {
				ctx := lecAPIContext(name, map[string]any{"prompt": "boat", "size": "1792x1024"})
				body := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)
				assert.Equal(t, "16:9", body["aspect_ratio"])
				assert.NotContains(t, body, "size")
				facts := lecAPIHook(t, plugin, "extractUsage", ctx)
				if resolution, ok := body["resolution"]; ok {
					assert.Equal(t, resolution, facts["resolution"])
				}
				assert.Equal(t, float64(1), facts["image_count"])
			})
		}
	}
	for _, tc := range []struct{ size, ratio string }{
		{"1024x1024", "1:1"}, {"3840x2160", "16:9"}, {"2160x3840", "9:16"},
		{"2048x1536", "4:3"}, {"1536x2048", "3:4"}, {"1536x1024", "3:2"}, {"1024x1536", "2:3"},
		{" 3840 X 2160 ", "16:9"}, {"3840×2160", "16:9"}, {"16:9", "16:9"},
		{"1792x1024", "16:9"}, {"1024x1792", "9:16"}, {"1100x1000", "1:1"},
		{"1200x1000", "4:3"}, {"1000x1200", "3:4"},
		{"1280x1024", "4:3"}, {"1024x1280", "3:4"},
	} {
		t.Run(tc.size, func(t *testing.T) {
			ctx := lecAPIContext("st-image-2.5", map[string]any{"prompt": "boat", "size": tc.size, "resolution": "4k", "quality": "high", "n": 2})
			body := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)
			assert.Equal(t, "lec-s9-image-2-5", body["model"])
			assert.Equal(t, tc.ratio, body["aspect_ratio"])
			assert.Equal(t, "4K", body["resolution"])
			assert.Equal(t, "high", body["quality"])
			assert.Equal(t, float64(2), body["n"])
			assert.NotContains(t, body, "size")
			facts := lecAPIHook(t, plugin, "extractUsage", ctx)
			assert.Equal(t, body["resolution"], facts["resolution"])
			assert.Equal(t, body["n"], facts["image_count"])
		})
	}
	for _, name := range []string{"st-gpt-image-2", "st-image-2.5"} {
		ctx := lecAPIContext(name, map[string]any{"prompt": "boat", "ratio": "16:9", "metadata": map[string]any{
			"size": "1920x1080", "extra": map[string]any{"parameters": map[string]any{"resolution_name": "2k", "quality": "HIGH", "n": 10}},
		}})
		ctx["model"] = "canvas-alias"
		body := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)
		assert.Equal(t, "16:9", body["aspect_ratio"])
		assert.Equal(t, "2K", body["resolution"])
		assert.Equal(t, "high", body["quality"])
		assert.NotContains(t, body, "size")
		assert.Equal(t, float64(10), lecAPIHook(t, plugin, "extractUsage", ctx)["image_count"])
		ctx["upstream"] = map[string]any{"kind": "new_api"}
		assert.Equal(t, name, lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)["model"])
	}
	for _, tc := range []struct{ model, size, resolution string }{
		{"st-gpt-image-2", "4k", "4K"}, {"st-gpt-image-2", "1536x1024", "1K"},
		{"st-image-2.5", "3840x2160", "4K"}, {"ac-seedream-5-0-pro", "1920x1080", "2K"},
		{"wan-3-0-per-second", "1080p", "1080p"},
	} {
		request := map[string]any{"prompt": "boat", "size": tc.size}
		if tc.model == "st-image-2.5" || tc.model == "ac-seedream-5-0-pro" {
			request["resolution"] = strings.ToLower(tc.resolution)
		}
		ctx := lecAPIContext(tc.model, request)
		body := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)
		assert.Equal(t, tc.resolution, body["resolution"], "%s must retain its resolution rules", tc.model)
		assert.Equal(t, tc.resolution, lecAPIHook(t, plugin, "extractUsage", ctx)["resolution"])
		if tc.model == "st-image-2.5" || tc.model == "ac-seedream-5-0-pro" {
			assert.Equal(t, "16:9", body["aspect_ratio"])
			assert.NotContains(t, body, "size")
		}
	}
	for _, name := range []string{"sl-midjourney", "sl-midjourney-niji"} {
		for _, tc := range []struct{ size, ratio string }{
			{"2520x1080", "21:9"}, {"1792x768", "21:9"}, {"2500x1080", "21:9"},
			{"1024x1280", "4:5"}, {"1280x1024", "5:4"}, {"1000x1280", "4:5"}, {"1280x1000", "5:4"},
			{"4:5", "4:5"}, {"5:4", "5:4"},
		} {
			body := lecAPIHook(t, plugin, "buildSubmitRequest", lecAPIContext(name, map[string]any{"prompt": "boat", "size": tc.size}))["body"].(map[string]any)
			assert.Equal(t, tc.ratio, body["aspect_ratio"], "%s must match the closest supported canvas ratio for %s", name, tc.size)
		}
	}
	seedream := lecAPIHook(t, plugin, "buildSubmitRequest", lecAPIContext("ty-seedream-5-pro", map[string]any{"prompt": "boat", "size": "1536x1024"}))["body"].(map[string]any)
	assert.Equal(t, "4:3", seedream["aspect_ratio"], "the nearest ratio must also be supported by the selected model")
	for _, invalid := range []map[string]any{
		{"size": "0x2160"}, {"size": "3840x-2160"}, {"size": "9007199254740992x9007199254740992"},
		{"size": "auto"}, {"size": "3840x2160", "aspect_ratio": "1:1"},
		{"size": "3840x2160", "metadata": map[string]any{"ratio": "9:16"}},
		{"size": "4k", "resolution": "2K"}, {"size": "3840x2160", "quality": "ultra"},
		{"size": "3840x2160", "resolution": "8K"}, {"size": "3840x2160", "metadata": map[string]any{"n": 11}},
	} {
		request := maps.Clone(invalid)
		request["prompt"] = "boat"
		for _, hook := range []string{"buildSubmitRequest", "extractUsage"} {
			_, err := plugin.Engine.Call(t.Context(), hook, lecAPIContext("st-gpt-image-2", request))
			require.Error(t, err, "%s must reject invalid or conflicting settings: %v", hook, invalid)
		}
	}
}

func TestLecAPIEnforcesModelSpecificMaterialsAndOptions(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, tc := range []struct {
		model string
		body  map[string]any
	}{
		{"am-minimax-h3-official", map[string]any{"prompt": "boat", "metadata": map[string]any{"duration": 16}}},
		{"am-minimax-h3-official", map[string]any{"prompt": "boat", "last_frame": "https://media.example/last.png"}},
		{"am-minimax-h3-official", map[string]any{"prompt": "boat", "first_frame": "https://media.example/first.png", "videos": []any{"https://media.example/source.mp4"}}},
		{"ad-minimax-h3-replace", map[string]any{"images": []any{"https://media.example/person.png"}}},
		{"mf-video-upscale", map[string]any{"prompt": "upscale", "videos": []any{"https://media.example/source.mp4"}}},
		{"ms-minimax-h3", map[string]any{"prompt": "boat", "duration": 16, "resolution": "2K"}},
		{"ms-minimax-h3", map[string]any{"prompt": "boat", "resolution": "480p", "videos": []any{"https://media.example/source.mp4"}}},
		{"sl-midjourney", map[string]any{"prompt": "boat", "action": "blend"}},
		{"sl-midjourney", map[string]any{"prompt": "boat", "version": "8.2", "draft": true}},
		{"st-gpt-image-2", map[string]any{"prompt": "boat", "n": 11}},
		{"st-image-2.5", map[string]any{"prompt": "boat", "metadata": map[string]any{"n": 11}}},
		{"ap-muse-video-720-10s", map[string]any{"prompt": "boat", "duration": 5}},
		{"seedance-2-0-01", map[string]any{"prompt": "boat", "images": []any{"https://media.example/source.png"}, "duration": 16}},
		{"mw-vidu-q4-nopeak", map[string]any{"prompt": "boat"}},
		{"mw-vidu-q4-nopeak", map[string]any{"prompt": "boat", "images": []any{"https://media.example/ref.png"}, "metadata": map[string]any{"duration": 17}}},
		{"seedance-2-0-01", map[string]any{"prompt": "boat", "videos": []any{"https://media.example/ref.mp4"}}},
		{"wan-3-0-per-request", map[string]any{"prompt": "boat", "resolution": "480p", "duration": 30}},
		{"gt-seedance-2-0-full", map[string]any{"prompt": "boat", "metadata": map[string]any{"duration": -2}}},
		{"gt-seedance-2-0-full", map[string]any{"prompt": "boat", "duration": 0}},
		{"gt-seedance-2-0-full", map[string]any{"prompt": "boat", "duration": 3}},
		{"gt-seedance-2-0-full", map[string]any{"prompt": "boat", "duration": 16}},
		{"gt-seedance-2-0-full", map[string]any{"prompt": "boat", "mode": "frames2video", "images": []any{"https://media.example/ref.png"}}},
		{"gt-seedance-2-0-full", map[string]any{"prompt": "boat", "videos": []any{"https://media.example/ref.mp4"}}},
		{"gt-seedance-2-0-full", map[string]any{"prompt": "boat", "audios": []any{"https://media.example/ref.mp3"}}},

		{"ty-seedream-5-5", map[string]any{"prompt": "boat", "resolution": "4K"}},
		{"ac-seedream-5-0-pro", map[string]any{"prompt": "boat", "resolution": "4K"}},
		{"haya-seedance-2-5-m", map[string]any{"prompt": "boat", "videos": []any{"https://media.example/source.mp4"}}},
		{"shuikule-seedance-2-5-m", map[string]any{"prompt": "boat", "duration": 4}},
		{"mf-video-upscale", map[string]any{"tier": "fast", "resolution": "8k", "videos": []any{"https://media.example/source.mp4"}}},
		{"mf-video-upscale", map[string]any{"fps": 240, "videos": []any{"https://media.example/source.mp4"}}},

		{"vg-seedance-2-0-fast-cc", map[string]any{"prompt": "boat", "videos": []any{"https://media.example/ref.mp4"}}},
		{"md-seedance-2-5-900-720p", map[string]any{"prompt": "boat", "duration": 20}},
		{"md-seedance-2-5-900-720p", map[string]any{"prompt": "boat", "resolution": "1080p"}},
		{"rs-seedance-2-0-fast", map[string]any{"prompt": "boat", "parameters": map[string]any{"duration": 7}}},
		{"rs-seedance-2-0-fast", map[string]any{"prompt": "boat", "images": []any{"data:image/png;base64,aW1hZ2U="}}},
		{"rs-seedance-2-0-fast", map[string]any{"prompt": "boat", "images": slices.Repeat([]any{"https://media.example/source.png"}, 10)}},

		{"ap-kling-4-yz", map[string]any{"prompt": "boat", "metadata": map[string]any{"duration": 31}}},
		{"vp-seedance-2-5-flash-t", map[string]any{"prompt": "boat", "images": slices.Repeat([]any{"https://media.example/ref.png"}, 11)}},

		{"ty-seedream-5-pro", map[string]any{"prompt": "boat", "images": []any{"https://media.example/1.png", "https://media.example/2.png", "https://media.example/3.png", "https://media.example/4.png", "https://media.example/5.png", "https://media.example/6.png", "https://media.example/7.png", "https://media.example/8.png", "https://media.example/9.png"}}},
	} {
		for _, hook := range []string{"buildSubmitRequest", "extractUsage"} {
			_, err := plugin.Engine.Call(t.Context(), hook, lecAPIContext(tc.model, tc.body))
			require.Error(t, err, "%s %s", hook, tc.model)
		}
	}
	ctx := lecAPIContext("sl-midjourney", map[string]any{"prompt": "boat", "seed": 0, "stylize": 0, "style": false, "hd": false})
	body := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)
	assert.Equal(t, float64(0), body["seed"])
	assert.Equal(t, float64(0), body["stylize"])
	assert.Equal(t, false, body["style"])
	assert.Equal(t, false, body["hd"])
}

func TestLecAPIVideoReferenceLimitsMatchTheCatalog(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, tc := range []struct {
		model                  string
		images, videos, audios int
		image                  string
	}{
		{"seedance-2-0-mini-b1-480p", 9, 0, 3, "https://media.example/source.png"},
		{"mw-seedance-2-5-slow", 30, 0, 10, "http://media.example/source.png"},
		{"shuikule-seedance-2-5-m", 30, 10, 10, "https://media.example/source.png"},
		{"haya-seedance-2-5-m", 30, 0, 10, "https://media.example/source.png"},
	} {
		t.Run(tc.model, func(t *testing.T) {
			request := map[string]any{"prompt": "boat", "images": slices.Repeat([]any{tc.image}, tc.images)}
			if tc.videos > 0 {
				request["videos"] = slices.Repeat([]any{"https://media.example/source.mp4"}, tc.videos)
			}
			if tc.audios > 0 {
				request["audios"] = slices.Repeat([]any{"https://media.example/source.mp3"}, tc.audios)
			}
			ctx := lecAPIContext(tc.model, map[string]any{"metadata": request})
			body := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)
			assert.Equal(t, request["images"], body["images"])
			if tc.videos > 0 {
				assert.Equal(t, request["videos"], body["videos"])
			}
			if tc.audios > 0 {
				assert.Equal(t, request["audios"], body["audios"])
			}
			ctx["upstream"] = map[string]any{"kind": "new_api"}
			assert.Equal(t, tc.model, lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)["model"])
		})
	}
}

func TestLecAPICurrentModelParametersAndDescriptions(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	images := []any{"https://media.example/first.png", "https://media.example/second.png"}
	for _, tc := range []struct {
		model      string
		duration   float64
		resolution string
	}{
		{"ap-muse-video-720-10s", 10, "720p"},

		{"mw-vidu-q4-nopeak", 5, "720p"},
		{"ap-seedance-2-5-ot", 4, "720p"},
	} {
		ctx := lecAPIContext(tc.model, map[string]any{"prompt": "boat", "images": images})
		body := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)
		assert.Equal(t, "lec-"+tc.model, body["model"])
		assert.Equal(t, tc.duration, body["duration"], tc.model)
		assert.Equal(t, tc.resolution, body["resolution"], tc.model)
		assert.Equal(t, images, body["images"], "reference order must survive normalization")
		facts := lecAPIHook(t, plugin, "extractUsage", ctx)
		assert.Equal(t, tc.duration, facts["seconds"], tc.model)
		assert.Equal(t, tc.resolution, facts["resolution"], tc.model)
	}
	description := plugin.Meta.ModelDefaults["ad-minimax-h3-replace-multi"].Description["zh"]
	for _, text := range []string{
		"prompt：提示词，字符串类型，用来描述生成内容",
		"subjects：主体列表，数组类型，支持 1–9 个主体",
		"duration：生成时长，整数类型，支持 5–25 秒，默认 5 秒",
		"aspect_ratio：画面比例，可选 16:9 / 9:16，默认 9:16",
		"images：参考图片，数组类型，必填，支持 1–9 张，链接须使用公网 HTTPS 地址",
		"videos：参考视频，数组类型，必填，需传入 1 段，链接须使用公网 HTTPS 地址",
		"参考素材按传入顺序使用，请保持顺序",
	} {
		assert.Contains(t, description, text)
	}
	assert.NotContains(t, description, "* 为必填")
}

func TestLecAPIMidjourneySelectsAndBillsActionsFromReferenceImages(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, name := range []string{"sl-midjourney", "sl-midjourney-niji"} {
		for _, tc := range []struct {
			name   string
			body   map[string]any
			action string
			images int
			price  float64
		}{
			{"prompt only", map[string]any{}, "imagine", 0, 0.54},
			{"empty references", map[string]any{"images": []any{}}, "imagine", 0, 0.54},
			{"single reference", map[string]any{"images": []any{"https://media.example/a.png"}}, "edits", 1, 0.576},
			{"single image alias", map[string]any{"image": map[string]any{"url": "https://media.example/a.png"}}, "edits", 1, 0.576},
			{"multiple references", map[string]any{"images": []any{"https://media.example/a.png", "https://media.example/b.png"}}, "blend", 2, 0.576},
			{"nested references", map[string]any{"image_url": "https://media.example/a.png", "metadata": map[string]any{"extra": map[string]any{"image_urls": []any{"https://media.example/b.png"}}}}, "blend", 2, 0.576},
			{"explicit imagine", map[string]any{"action": "imagine", "images": []any{"https://media.example/a.png"}}, "imagine", 1, 0.54},
			{"explicit nested edits", map[string]any{"images": []any{"https://media.example/a.png", "https://media.example/b.png"}, "parameters": map[string]any{"action": "edits"}}, "edits", 2, 0.576},
		} {
			t.Run(name+"/"+tc.name, func(t *testing.T) {
				request := maps.Clone(tc.body)
				request["prompt"], request["size"] = "A red boat", "3840x2160"
				ctx := lecAPIContext(name, request)
				ctx["model"] = "canvas-mj-alias"
				submit := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)
				body := submit["body"].(map[string]any)
				assert.Equal(t, "https://lec.example/v1/images/generations", submit["url"])
				assert.Equal(t, tc.action, submit["action"])
				assert.Equal(t, tc.action, body["action"])
				assert.Equal(t, "16:9", body["aspect_ratio"])
				if tc.images > 0 {
					assert.Len(t, body["images"], tc.images)
				} else {
					assert.NotContains(t, body, "images")
				}
				facts := lecAPIHook(t, plugin, "extractUsage", ctx)
				assert.Equal(t, tc.action, facts["action"])
				assert.Equal(t, float64(1), facts["requests"])
				defaults, ok := plugin.Meta.DefaultsForModel(name)
				require.True(t, ok)
				cost, trace, err := billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
				require.NoError(t, err)
				assert.Equal(t, tc.action, trace.MatchedTier)
				assert.InDelta(t, tc.price, cost, 1e-12)
				ctx["upstream"] = map[string]any{"kind": "new_api"}
				chained := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)
				assert.Equal(t, "https://lec.example/lecapi/v1/images/tasks", chained["url"])
				assert.Equal(t, tc.action, chained["body"].(map[string]any)["action"])
			})
		}
		references := make([]any, 10)
		for i := range references {
			references[i] = "https://media.example/reference.png"
		}
		ctx := lecAPIContext(name, map[string]any{"prompt": "boat", "images": references})
		assert.Equal(t, "blend", lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["action"])
		ctx = lecAPIContext(name, map[string]any{"prompt": "boat", "images": append(references, "https://media.example/extra.png")})
		for _, hook := range []string{"buildSubmitRequest", "extractUsage"} {
			_, err := plugin.Engine.Call(t.Context(), hook, ctx)
			require.ErrorContains(t, err, "unsupported number of items")
			_, err = plugin.Engine.Call(t.Context(), hook, lecAPIContext(name, map[string]any{"images": []any{"https://media.example/a.png"}}))
			require.ErrorContains(t, err, "prompt is required")
		}
	}
}

func TestLecAPIImageSettlementCountsPayloads(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	ctx := lecAPIContext("st-gpt-image-2", map[string]any{"prompt": "boat", "n": 3})
	assert.Equal(t, float64(3), lecAPIHook(t, plugin, "extractUsage", ctx)["image_count"])
	for _, tc := range []struct {
		data  any
		count float64
	}{
		{map[string]any{"url": "https://media.example/a.png"}, 1},
		{map[string]any{"url": "https://media.example/a.png", "status": "ready"}, 1},
		{[]any{map[string]any{"url": "https://media.example/a.png"}, map[string]any{"b64_json": "YWJj"}, map[string]any{"revised_prompt": "boat"}}, 1},
		{[]any{map[string]any{"url": "https://media.example/a.png"}, map[string]any{"url": "https://media.example/b.png"}}, 2},
		{[]any{map[string]any{"revised_prompt": "boat"}}, 0},
	} {
		facts := lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, map[string]any{"status": "SUCCESS"}, map[string]any{"data": tc.data})
		if tc.count == 0 {
			assert.NotContains(t, facts, "image_count")
		} else {
			assert.Equal(t, tc.count, facts["image_count"])
		}
	}
}

func TestLecAPIImageRoutesRetainOnlyAsyncJobs(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, route := range plugin.Meta.Routes {
		if route.Path == "/lecapi/v1/images/generations" {
			require.NotNil(t, route.RetainResult)
			assert.False(t, *route.RetainResult, "synchronous Base64 results may exceed persisted task limits")
		}
	}
	for _, name := range []string{"ty-seedream-5-pro", "ty-seedream-5-5"} {
		ctx := lecAPIContext(name, map[string]any{"prompt": "boat"})
		parsed := lecAPIHook(t, plugin, "parseSubmitResponse", ctx, map[string]any{"body": map[string]any{"id": "seedream-job", "status": "queued"}})
		assert.Equal(t, "seedream-job", parsed["taskId"])
		assert.Equal(t, true, parsed["state"].(map[string]any)["queryable"])
		assert.NotContains(t, parsed, "immediate")
		ctx["upstream"] = map[string]any{"kind": "new_api"}
		assert.Equal(t, "https://lec.example/lecapi/v1/images/tasks", lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["url"])
		ctx["taskId"] = parsed["taskId"]
		assert.Equal(t, "https://lec.example/lecapi/v1/images/seedream-job", lecAPIHook(t, plugin, "buildQueryRequest", ctx)["url"])
	}
	ctx := lecAPIContext("ac-image-2", map[string]any{"prompt": "boat"})
	parsed := lecAPIHook(t, plugin, "parseSubmitResponse", ctx, map[string]any{"body": map[string]any{"data": []any{map[string]any{"url": "https://media.example/image.png"}}}})
	content := map[string]any{"model": "ac-image-2", "upstreamModel": "ac-image-2", "baseUrl": "https://lec.example", "artifactKey": "image-1", "upstreamTaskId": parsed["taskId"], "state": parsed["state"], "data": parsed["taskData"]}
	descriptor := lecAPIHook(t, plugin, "buildContentRequest", content)
	assert.Equal(t, "https://media.example/image.png", descriptor["url"], "a synchronous request UUID is not a queryable upstream job")

	for _, tc := range []struct {
		name, artifactKey, expectedURL string
		image                          map[string]any
	}{
		{"URL result", "image-1", "https://media.example/seedream.png", map[string]any{"url": "https://media.example/seedream.png"}},
		{"Base64 result", "image-b64-1", "data:image/png;base64,YWJj", map[string]any{"b64_json": "YWJj"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			submitCtx := lecAPIContext("ty-seedream-5-5", map[string]any{"prompt": "boat"})
			submitCtx["publicTaskId"] = "task_gateway-generated"
			parsed := lecAPIHook(t, plugin, "parseSubmitResponse", submitCtx, map[string]any{"body": map[string]any{"completed_at": time.Now().Add(-126 * time.Second).Unix(), "data": []any{tc.image}}})
			require.Equal(t, "task_gateway-generated", parsed["taskId"])
			assert.Equal(t, false, parsed["state"].(map[string]any)["queryable"])
			assert.Equal(t, "SUCCESS", parsed["immediate"].(map[string]any)["status"])

			for _, withState := range []bool{true, false} {
				contentCtx := lecAPIContext("ty-seedream-5-5", nil)
				contentCtx["artifactKey"] = tc.artifactKey
				contentCtx["upstreamTaskId"] = parsed["taskId"]
				contentCtx["publicTaskId"] = parsed["taskId"]
				contentCtx["data"] = parsed["taskData"]
				if withState {
					contentCtx["state"] = parsed["state"]
				}
				queries := 0
				callCtx := jsplugin.WithFetcher(t.Context(), func(context.Context, jsplugin.FetchRequest) (jsplugin.FetchResponse, error) {
					queries++
					return jsplugin.FetchResponse{Status: 400, Body: []byte(`{"error":"invented task id"}`)}, nil
				})
				value, err := plugin.Engine.Call(callCtx, "buildContentRequest", contentCtx)
				require.NoError(t, err)
				assert.Zero(t, queries)
				assert.Equal(t, tc.expectedURL, value.(map[string]any)["url"])
			}
		})
	}

	asyncCtx := lecAPIContext("ty-seedream-5-5", nil)
	asyncCtx["upstream"] = map[string]any{"kind": "new_api"}
	asyncCtx["upstreamTaskId"] = "seedream-job"
	asyncCtx["artifactKey"] = "image-1"
	asyncCtx["state"] = map[string]any{"kind": "image", "queryable": true}
	asyncCtx["data"] = map[string]any{"id": "seedream-job", "status": "queued"}
	asyncCallCtx := jsplugin.WithFetcher(t.Context(), func(_ context.Context, request jsplugin.FetchRequest) (jsplugin.FetchResponse, error) {
		assert.Equal(t, "https://lec.example/lecapi/v1/images/seedream-job", request.URL)
		return jsplugin.FetchResponse{Status: 200, Body: []byte(`{"object":"lecapi.task","id":"seedream-job","status":"completed","output":{"data":[{"url":"https://media.example/refreshed-seedream.png"}]}}`)}, nil
	})
	value, err := plugin.Engine.Call(asyncCallCtx, "buildContentRequest", asyncCtx)
	require.NoError(t, err)
	assert.Equal(t, "https://media.example/refreshed-seedream.png", value.(map[string]any)["url"])
}

func TestLecAPICompletionDurationsStayWithinTheModelContract(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, tc := range []struct {
		model   string
		seconds any
	}{
		{"wan-3-0-per-second", 31}, {"wan-3-0-per-second", 5.5}, {"ms-minimax-h3", 31}, {"mf-video-upscale", 2},
		{"59-seedance-2-0-fast", 12}, {"mj-seedance-2-5-fd-720p", 6}, {"gt-seedance-2-0-full", -1},
	} {
		facts := lecAPIHook(t, plugin, "extractUsageOnComplete", lecAPIContext(tc.model, nil), map[string]any{"status": "SUCCESS"}, map[string]any{"seconds": tc.seconds})
		assert.Empty(t, facts, "invalid or output-dependent source usage must retain the reserved facts: %s", tc.model)
	}
}

func TestLecAPIPollingRejectsUnknownAndMissingArtifacts(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	ctx := map[string]any{"model": "aj-wan-3-0", "upstreamModel": "aj-wan-3-0", "taskId": "upstream/id", "baseUrl": "https://lec.example", "apiKey": "key"}
	assert.Equal(t, "https://lec.example/v1/videos/upstream%2Fid", lecAPIHook(t, plugin, "buildQueryRequest", ctx)["url"])
	for _, tc := range []struct {
		body   map[string]any
		status string
	}{
		{map[string]any{"status": "unrecognized"}, "UNKNOWN"},
		{map[string]any{"status": "in_progress", "progress": 42}, "IN_PROGRESS"},
		{map[string]any{"status": "failed", "error": map[string]any{"message": "reference rejected"}}, "FAILURE"},
		{map[string]any{"status": "completed"}, "FAILURE"},
		{map[string]any{"status": "completed", "url": "https://media.example/video.mp4"}, "SUCCESS"},
	} {
		result := lecAPIHook(t, plugin, "parseTaskResult", ctx, tc.body)
		assert.Equal(t, tc.status, result["status"])
	}
	parsed := lecAPIHook(t, plugin, "parseSubmitResponse", ctx, map[string]any{"body": map[string]any{"id": "task_upstream", "status": "queued"}})
	assert.Equal(t, "task_upstream", parsed["taskId"])
	ctx["upstream"] = map[string]any{"kind": "new_api"}
	assert.Equal(t, "https://lec.example/lecapi/v1/videos/upstream%2Fid", lecAPIHook(t, plugin, "buildQueryRequest", ctx)["url"])
	for _, name := range []string{"hc-seedance-2-5-3010", "vg-seedance-2-0-full-933", "vg-seedance-2-0-mini-cc", "vg-seedance-2-5-pa"} {
		ctx["model"], ctx["upstreamModel"] = "historical-video-alias", "lec-"+name
		assert.Equal(t, "https://lec.example/lecapi/v1/videos/upstream%2Fid", lecAPIHook(t, plugin, "buildQueryRequest", ctx)["url"])
		result := lecAPIHook(t, plugin, "parseTaskResult", ctx, map[string]any{"status": "completed", "url": "https://media.example/video.mp4"})
		assert.Equal(t, "SUCCESS", result["status"], "retiring a model must preserve historical task polling: %s", name)
		facts := lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, result, map[string]any{"seconds": 5})
		assert.Equal(t, float64(5), facts["seconds"], "historical tasks must retain completion usage: %s", name)
	}
}

func TestLecAPIChargesThePublishedBillingUnit(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, tc := range []struct {
		model string
		body  map[string]any
		want  float64
	}{

		{"mw-vidu-q4-nopeak", map[string]any{"prompt": "boat", "resolution": "480p", "images": []any{"https://media.example/ref.png"}}, 0.9},
		{"mw-vidu-q4-nopeak", map[string]any{"prompt": "boat", "images": []any{"https://media.example/ref.png"}}, 1.1},
		{"mw-vidu-q4-nopeak", map[string]any{"prompt": "boat", "resolution": "1080p", "images": []any{"https://media.example/ref.png"}}, 1.4},

		{"st-gpt-image-2", map[string]any{"prompt": "boat", "n": 3}, 0.096},
		{"st-gpt-image-2", map[string]any{"prompt": "boat", "n": 3, "resolution": "4K", "quality": "high"}, 0.18},
		{"st-image-2.5", map[string]any{"prompt": "boat", "size": "3840x2160", "resolution": "4k"}, 0.06},
		{"st-image-2.5", map[string]any{"prompt": "boat", "size": "3840x2160"}, 0.032},
		{"st-gpt-image-2", map[string]any{"prompt": "boat", "size": "1920x1080", "resolution": "2k", "quality": "high"}, 0.036},
		{"ms-minimax-h3", map[string]any{"prompt": "boat", "duration": 16, "resolution": "480p"}, 2.72},
		{"ms-minimax-h3", map[string]any{"prompt": "boat", "duration": 16, "resolution": "768P"}, 3.84},
		{"ap-muse-video-720-10s", map[string]any{"prompt": "boat"}, 0.6},

		{"minimax-h3-768p", map[string]any{"prompt": "boat", "duration": 15}, 1.2},

		{"ty-seedream-5-5", map[string]any{"prompt": "boat", "resolution": "2K"}, 0.156},

		{"ac-seedream-5-0-pro", map[string]any{"prompt": "boat", "resolution": "2K"}, 0.18},
	} {
		facts := lecAPIHook(t, plugin, "extractUsage", lecAPIContext(tc.model, tc.body))
		defaults, ok := plugin.Meta.DefaultsForModel(tc.model)
		require.True(t, ok)
		require.NotEmpty(t, defaults.BillingExpr)
		cost, _, err := billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
		require.NoError(t, err)
		assert.InDelta(t, tc.want, cost, 1e-12)
	}
}

func TestLecAPITokenVideoReservationAndSettlement(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, tc := range []struct {
		model, resolution string
		seconds           int
		video             bool
		tokens, unitPrice float64
	}{

		{"seedance-2-5-per-token", "720p", 4, false, 86400, 44.352},
		{"seedance-2-5-per-token", "1080p", 4, true, 388800, 29.1456},
		{"seedance-2-5-per-token", "720p", 15, true, 583200, 26.6112},
	} {
		t.Run(tc.model+"/"+tc.resolution+"/"+map[bool]string{false: "text", true: "video"}[tc.video], func(t *testing.T) {
			request := map[string]any{"prompt": "boat", "duration": tc.seconds, "resolution": tc.resolution}
			if tc.video {
				request["videos"] = []any{"https://media.example/reference.mp4"}
			}
			ctx := lecAPIContext(tc.model, map[string]any{"metadata": request})
			ctx["model"] = "token-video-alias"
			body := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)
			assert.Equal(t, "lec-ap-seedance-2-5-ot", body["model"])
			assert.Equal(t, float64(tc.seconds), body["duration"])
			facts := lecAPIHook(t, plugin, "extractUsage", ctx)
			assert.Equal(t, tc.tokens, facts["tokens"])
			assert.Equal(t, tc.resolution, facts["resolution"])
			assert.Equal(t, map[bool]string{false: "none", true: "video"}[tc.video], facts["video_input"])
			schema, _ := plugin.Meta.UsageForModel(tc.model)
			assert.Equal(t, "token", schema["tokens"].Unit)
			defaults, found := plugin.Meta.DefaultsForModel(tc.model)
			require.True(t, found)
			cost, _, err := billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
			require.NoError(t, err)
			assert.InDelta(t, tc.tokens*tc.unitPrice/1000000, cost, 1e-10)
			complete := lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, map[string]any{"status": "SUCCESS"}, map[string]any{
				"seconds": 4, "resolution": "480p", "usage": map[string]any{"total_tokens": 1000000},
			})
			assert.Equal(t, map[string]any{"tokens": float64(1000000)}, complete, "completion must preserve the frozen resolution and video-input tier")
			maps.Copy(facts, complete)
			cost, _, err = billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
			require.NoError(t, err)
			assert.InDelta(t, tc.unitPrice, cost, 1e-10)
		})
	}
	ctx := lecAPIContext("seedance-2-5-per-token", nil)
	for _, value := range []any{nil, false, "", "1e6", -1, 1.5, 2147483648} {
		facts := lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, map[string]any{"status": "SUCCESS"}, map[string]any{"seconds": 8, "usage": map[string]any{"total_tokens": value}})
		assert.Empty(t, facts, "missing or malformed tokens must retain the reservation: %v", value)
	}
	for _, tc := range []struct {
		body   map[string]any
		tokens float64
	}{
		{map[string]any{"usage": map[string]any{"total_tokens": 0}}, 0},
		{map[string]any{"usage": map[string]any{"total_tokens": "120000"}}, 120000},
		{map[string]any{"total_tokens": 240000}, 240000},
		{map[string]any{"object": "lecapi.task", "output": map[string]any{"usage": map[string]any{"total_tokens": 360000}}}, 360000},
	} {
		facts := lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, map[string]any{"status": "SUCCESS"}, tc.body)
		assert.Equal(t, map[string]any{"tokens": tc.tokens}, facts)
	}
	assert.Empty(t, lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, map[string]any{"status": "FAILURE"}, map[string]any{"usage": map[string]any{"total_tokens": 1000000}}))
}

func TestLecAPINativeGatewayRepliesRoundTripAsyncImages(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	const modelName = "ty-seedream-5-pro"
	ctx := lecAPIContext(modelName, map[string]any{"prompt": "boat"})
	upstream := map[string]any{"id": "private-id", "status": "completed", "data": []any{map[string]any{"url": "https://media.example/a.png"}}}
	native, err := plugin.Engine.CallPath(t.Context(), "native", []string{"task"}, map[string]any{}, map[string]any{"task_id": "task_public", "status": "SUCCESS", "data": upstream})
	require.NoError(t, err)
	ctx["taskId"] = "task_public"
	result := lecAPIHook(t, plugin, "parseTaskResult", ctx, native)
	assert.Equal(t, "SUCCESS", result["status"])
	parsed := lecAPIHook(t, plugin, "parseSubmitResponse", ctx, map[string]any{"body": native})
	assert.Equal(t, "task_public", parsed["taskId"])
	assert.Equal(t, "SUCCESS", parsed["immediate"].(map[string]any)["status"])
	assert.Equal(t, float64(1), lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, result, native)["image_count"])
	images, err := plugin.Engine.CallPath(t.Context(), "protocols", []string{"openai_image", "render"}, map[string]any{}, map[string]any{"data": native})
	require.NoError(t, err)
	encoded, err := common.Marshal(images)
	require.NoError(t, err)
	assert.JSONEq(t, `{"data":[{"url":"https://media.example/a.png"}]}`, string(encoded))
	rootURL, err := plugin.Engine.CallPath(t.Context(), "protocols", []string{"openai_image", "render"}, map[string]any{}, map[string]any{"data": map[string]any{"id": "lec-image-task", "object": "video", "status": "completed", "url": "https://media.example/async-image.png"}})
	require.NoError(t, err)
	encoded, err = common.Marshal(rootURL)
	require.NoError(t, err)
	assert.JSONEq(t, `{"data":[{"url":"https://media.example/async-image.png"}]}`, string(encoded), "the shared async task envelope can contain an image URL at the root")
	failed := lecAPIHook(t, plugin, "parseSubmitResponse", ctx, map[string]any{"body": map[string]any{"object": "lecapi.task", "id": "task_failed", "status": "failed", "output": map[string]any{}, "error": map[string]any{"message": "reference rejected"}}})
	require.Contains(t, failed, "immediate")
	assert.Equal(t, "FAILURE", failed["immediate"].(map[string]any)["status"])
	assert.Equal(t, "reference rejected", failed["immediate"].(map[string]any)["reason"])
	pending := lecAPIHook(t, plugin, "parseSubmitResponse", ctx, map[string]any{"body": map[string]any{"id": "lec-pending", "status": "queued", "url": "https://media.example/preview.png"}})
	assert.NotContains(t, pending, "immediate", "a preview on a queued job is not a completed output")
}

func TestLecAPIResolvesOwnedOriginsAndPreservesZeroIndex(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	ctx := lecAPIContext("sl-midjourney-niji", map[string]any{"action": "hd_upscale", "original_task_id": "task_original", "index": 0})
	_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", ctx)
	require.ErrorContains(t, err, "completed task")
	ctx["originTasks"] = []any{map[string]any{"taskId": "task_original", "upstreamTaskId": "lec-original", "status": "SUCCESS", "data": map[string]any{"model": "sl-midjourney-niji"}}}
	body := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)
	assert.Equal(t, "lec-original", body["original_task_id"])
	assert.Equal(t, float64(0), body["index"])
	ctx = lecAPIContext("ms-minimax-h3-upscale", map[string]any{"source_task_id": "task_original"})
	ctx["originTasks"] = []any{map[string]any{"taskId": "task_original", "upstreamTaskId": "lec-source", "status": "SUCCESS", "data": map[string]any{"model": "ms-minimax-h3", "resolution": "768P", "seconds": "12"}}}
	assert.Equal(t, float64(12), lecAPIHook(t, plugin, "extractUsage", ctx)["seconds"])
	assert.Equal(t, "lec-source", lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)["source_task_id"])

}

func TestLecAPIMaterialUploadsKeepFileRefsAndRejectCountBypasses(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	ctx := lecAPIContext("ac-seedream-5-0-pro", map[string]any{"prompt": "boat"})
	ctx["files"] = []any{map[string]any{"ref": "request_file:image[]", "field": "image[]", "filename": "boat.png", "mimeType": "image/png", "size": 12}}
	body := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)
	images := body["images"].([]any)
	require.Len(t, images, 1)
	assert.Equal(t, "request_file:image[]", images[0].(map[string]any)["__fileRef"])
	assert.Equal(t, "dataUrl", images[0].(map[string]any)["encoding"])
	ctx["files"].([]any)[0].(map[string]any)["size"] = 52428800
	_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", ctx)
	require.ErrorContains(t, err, "size limit")
}

func TestLecAPIOmitsHostCountForModelsWithoutAnUpstreamCountParameter(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	ctx := lecAPIContext("ty-seedream-5-pro", map[string]any{"prompt": "boat", "n": 1})
	assert.NotContains(t, lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any), "n")
	assert.Equal(t, float64(1), lecAPIHook(t, plugin, "extractUsage", ctx)["image_count"])
}

func TestLecAPIRefreshesArtifactsWithoutSendingCredentialsToStorage(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	ctx := map[string]any{"model": "aj-wan-3-0", "upstreamModel": "aj-wan-3-0", "baseUrl": "https://lec.example", "apiKey": "secret", "upstreamTaskId": "lec-task", "artifactKey": "video", "data": map[string]any{"url": "https://old.example/expired.mp4"}}
	callCtx := jsplugin.WithFetcher(context.Background(), func(_ context.Context, request jsplugin.FetchRequest) (jsplugin.FetchResponse, error) {
		assert.Equal(t, "https://lec.example/v1/videos/lec-task", request.URL)
		assert.Equal(t, "Bearer secret", request.Headers["Authorization"])
		return jsplugin.FetchResponse{Status: 200, Body: []byte(`{"id":"lec-task","status":"completed","metadata":{"url":"https://storage.example/video.mp4?signature=abc"}}`)}, nil
	})
	value, err := plugin.Engine.Call(callCtx, "buildContentRequest", ctx)
	require.NoError(t, err)
	encoded, err := common.Marshal(value)
	require.NoError(t, err)
	assert.JSONEq(t, `{"url":"https://storage.example/video.mp4?signature=abc","method":"GET","credentialless":true}`, string(encoded))
}

func TestLecAPIRecentCompletedArtifactsAvoidDuplicateQueries(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	now := time.Now().Unix()
	signedAt := time.Unix(now-120, 0).UTC().Format("20060102T150405Z")
	for _, tc := range []struct {
		name        string
		completedAt int64
		url         string
		refresh     bool
	}{
		{"just completed", now - 5, "https://storage.example/current.mp4", false},
		{"historical result with valid signed URL", now - 3600, fmt.Sprintf("https://storage.example/current.mp4?Expires=%d&Signature=abc", now+600), false},
		{"historical result with valid relative signed URL", now - 3600, fmt.Sprintf("https://storage.example/current.mp4?X-Amz-Date=%s&X-Amz-Expires=3600&X-Amz-Signature=abc", signedAt), false},
		{"signed URL expired", now - 5, fmt.Sprintf("https://storage.example/expired.mp4?expires=%d&signature=abc", now-60), true},
		{"signed URL near expiry", now - 5, fmt.Sprintf("https://storage.example/soon.mp4?expires=%d&signature=abc", now+10), true},
		{"historical result", 1, "https://storage.example/expired.mp4", true},
		{"missing completion time", 0, "https://storage.example/expired.mp4", true},
		{"missing result", now - 5, "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := lecAPIContext("aj-wan-3-0", nil)
			ctx["upstreamTaskId"], ctx["artifactKey"] = "lec-task", "video"
			ctx["data"] = map[string]any{"id": "lec-task", "status": "completed", "completed_at": tc.completedAt, "url": tc.url}
			queries := 0
			callCtx := jsplugin.WithFetcher(t.Context(), func(context.Context, jsplugin.FetchRequest) (jsplugin.FetchResponse, error) {
				queries++
				if !tc.refresh {
					return jsplugin.FetchResponse{Status: 429, Body: []byte(`{"error":"query rate limit"}`)}, nil
				}
				return jsplugin.FetchResponse{Status: 200, Body: []byte(`{"id":"lec-task","status":"completed","url":"https://storage.example/refreshed.mp4"}`)}, nil
			})
			value, err := plugin.Engine.Call(callCtx, "buildContentRequest", ctx)
			require.NoError(t, err)
			encoded, err := common.Marshal(value)
			require.NoError(t, err)
			if tc.refresh {
				assert.Equal(t, 1, queries)
				assert.Contains(t, string(encoded), "refreshed.mp4")
			} else {
				assert.Zero(t, queries)
				var descriptor map[string]any
				require.NoError(t, common.Unmarshal(encoded, &descriptor))
				assert.Equal(t, tc.url, descriptor["url"])
				assert.Equal(t, "GET", descriptor["method"])
				assert.Equal(t, true, descriptor["credentialless"])
			}
		})
	}
}

func TestLecAPIStoredTaskContentUsesPersistedModelMapping(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, tc := range []struct {
		name, model, key, path, response string
		channelType                      int
	}{
		{"vendor video", "aj-wan-3-0", "video", "/v1/videos/upstream-id", `{"id":"upstream-id","object":"video","status":"completed","url":"https://cdn.example/fresh.mp4"}`, constant.ChannelTypeTaskPlugin},
		{"gateway image", "ty-seedream-5-pro", "image-1", "/lecapi/v1/images/upstream-id", `{"id":"upstream-id","object":"lecapi.task","status":"SUCCESS","output":{"data":[{"url":"https://cdn.example/fresh.png"}]}}`, constant.ChannelTypeNewAPI},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				assert.Equal(t, tc.path, r.URL.Path)
				assert.Equal(t, "Bearer test-key", r.Header.Get("Authorization"))
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, tc.response)
			}))
			defer server.Close()
			adaptor := taskplugin.New(plugin)
			adaptor.Init(&relaycommon.RelayInfo{ChannelMeta: &relaycommon.ChannelMeta{ChannelType: tc.channelType, ChannelBaseUrl: server.URL, ApiKey: "test-key"}})
			task := &model.Task{TaskID: "task-public", Status: model.TaskStatusSuccess,
				Properties:  model.Properties{OriginModelName: "client-alias", UpstreamModelName: tc.model},
				PrivateData: model.TaskPrivateData{UpstreamTaskID: "upstream-id"}, Data: []byte(`{"url":"https://cdn.example/expired"}`)}
			for _, method := range []string{http.MethodGet, http.MethodHead} {
				descriptor, err := adaptor.BuildContentRequest(t.Context(), task, tc.key, relaychannel.TaskArtifactClientRequest{Method: method, Headers: map[string]string{"Range": "bytes=0-1"}})
				require.NoError(t, err)
				require.NotNil(t, descriptor)
				assert.True(t, descriptor.Credentialless)
				assert.Empty(t, descriptor.Headers)
				assert.Contains(t, descriptor.URL, "/fresh.")
			}
		})
	}
}

func TestLecAPIHistoricalSynchronousImageDoesNotQueryInventedTaskID(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	ctx := lecAPIContext("ac-image-2", nil)
	ctx["upstreamTaskId"], ctx["artifactKey"] = "generated-local-id", "image-1"
	ctx["data"] = map[string]any{"data": []any{map[string]any{"url": "https://cdn.example/image.png"}}}
	callCtx := jsplugin.WithFetcher(t.Context(), func(context.Context, jsplugin.FetchRequest) (jsplugin.FetchResponse, error) {
		t.Error("historical synchronous image has no upstream query task")
		return jsplugin.FetchResponse{Status: 404}, nil
	})
	value, err := plugin.Engine.Call(callCtx, "buildContentRequest", ctx)
	require.NoError(t, err)
	encoded, err := common.Marshal(value)
	require.NoError(t, err)
	assert.JSONEq(t, `{"url":"https://cdn.example/image.png","method":"GET","credentialless":true}`, string(encoded))
}

func TestLecAPIContentRefreshRejectsInvalidResults(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, tc := range []struct {
		name, body string
		status     int
	}{
		{"query forbidden", `{"message":"secret https://cdn.example/?signature=secret"}`, 403},
		{"wrong id", `{"id":"wrong","status":"completed","url":"https://cdn.example/video.mp4"}`, 200},
		{"missing id", `{"status":"completed","url":"https://cdn.example/video.mp4"}`, 200},
		{"unfinished", `{"id":"vendor-id","status":"running","url":"https://cdn.example/video.mp4"}`, 200},
		{"no deliverable", `{"id":"vendor-id","status":"completed"}`, 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := lecAPIContext("aj-wan-3-0", nil)
			ctx["upstreamTaskId"], ctx["artifactKey"] = "vendor-id", "video"
			callCtx := jsplugin.WithFetcher(t.Context(), func(context.Context, jsplugin.FetchRequest) (jsplugin.FetchResponse, error) {
				return jsplugin.FetchResponse{Status: tc.status, Body: []byte(tc.body)}, nil
			})
			_, err := plugin.Engine.Call(callCtx, "buildContentRequest", ctx)
			require.Error(t, err)
			assert.NotContains(t, err.Error(), "secret")
			assert.NotContains(t, err.Error(), "https://")
		})
	}
}

func TestLecAPIReferenceVideoBillingUsesMeasuredDuration(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	video := yueqiReferenceVideoFixture(t, 3.5)
	longVideo := yueqiReferenceVideoFixture(t, 1000.25)
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Empty(t, r.Header.Get("Authorization"), "media probes must not forward channel credentials")
		w.Header().Set("Content-Type", "video/mp4")
		if r.URL.Path == "/broken.mp4" {
			_, _ = w.Write([]byte("invalid video"))
			return
		}
		if r.URL.Path == "/long.mp4" {
			_, _ = w.Write(longVideo)
			return
		}
		_, _ = w.Write(video)
	}))
	defer server.Close()
	fetch := system_setting.GetFetchSetting()
	previous := *fetch
	fetch.EnableSSRFProtection = false
	service.InitHttpClient()
	t.Cleanup(func() { *fetch = previous; service.InitHttpClient() })
	client := service.GetHttpClient()
	previousTransport := client.Transport
	client.Transport = server.Client().Transport
	t.Cleanup(func() { client.Transport = previousTransport })
	for _, tc := range []struct {
		model string
		price float64
	}{
		{"wan-3-0-per-second", 0.39}, {"wan-3-0-prime-per-second", 0.6},
	} {
		t.Run(tc.model, func(t *testing.T) {
			c, _ := gin.CreateTestContext(httptest.NewRecorder())
			c.Request = httptest.NewRequest(http.MethodPost, "/v1/videos", nil)
			c.Set("task_request", map[string]any{"prompt": "boat", "metadata": map[string]any{
				"duration": 7, "videos": []any{server.URL + "/first.mp4", server.URL + "/second.mp4"},
			}})
			info := &relaycommon.RelayInfo{TaskRelayInfo: &relaycommon.TaskRelayInfo{}, OriginModelName: "local-wan-alias", ChannelMeta: &relaycommon.ChannelMeta{UpstreamModelName: tc.model, ApiKey: "test-key", ChannelBaseUrl: "https://lec.example"}}
			adaptor := taskplugin.New(plugin)
			adaptor.Init(info)
			facts, err := adaptor.ExtractUsageFactsValidated(c, info)
			require.NoError(t, err)
			assert.Equal(t, float64(7), facts["seconds"])
			assert.Equal(t, float64(8), facts["reference_seconds"], "each 3.5-second clip rounds up separately")
			defaults, ok := plugin.Meta.DefaultsForModel(tc.model)
			require.True(t, ok)
			cost, _, err := billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
			require.NoError(t, err)
			assert.InDelta(t, tc.price*15, cost, 1e-12)
			completion := lecAPIHook(t, plugin, "extractUsageOnComplete", lecAPIContext(tc.model, nil), map[string]any{"status": "SUCCESS"}, map[string]any{"seconds": 5})
			maps.Copy(facts, completion)
			cost, _, err = billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
			require.NoError(t, err)
			assert.InDelta(t, tc.price*13, cost, 1e-12, "completion preserves the frozen reference duration")
			for _, videos := range [][]any{
				{server.URL + "/broken.mp4"},
				{server.URL + "/long.mp4", server.URL + "/long.mp4", server.URL + "/long.mp4", server.URL + "/long.mp4"},
			} {
				c.Set("task_request", map[string]any{"prompt": "boat", "videos": videos})
				_, err := adaptor.ExtractUsageFactsValidated(c, info)
				require.Error(t, err, "unmeasurable or excessive reference duration must fail before reservation")
			}
		})
	}
	t.Run("Seedance 2.5 per-second pool bills measured reference input separately", func(t *testing.T) {
		const name = "seedance-2-5-per-second"
		defaults, ok := plugin.Meta.DefaultsForModel(name)
		require.True(t, ok)
		require.NotEmpty(t, defaults.BillingExpr)
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		c.Request = httptest.NewRequest(http.MethodPost, "/v1/videos", nil)
		c.Set("task_request", map[string]any{"prompt": "boat", "metadata": map[string]any{
			"duration": 7, "resolution": "720p", "videos": []any{server.URL + "/first.mp4", server.URL + "/second.mp4"},
		}})
		info := &relaycommon.RelayInfo{
			TaskRelayInfo: &relaycommon.TaskRelayInfo{}, OriginModelName: name,
			ChannelMeta: &relaycommon.ChannelMeta{UpstreamModelName: name, ApiKey: "test-key", ChannelBaseUrl: "https://lec.example"},
		}
		adaptor := taskplugin.New(plugin)
		adaptor.Init(info)
		facts, err := adaptor.ExtractUsageFactsValidated(c, info)
		require.NoError(t, err)
		assert.Equal(t, float64(7), facts["seconds"])
		assert.InDelta(t, 7.0, facts["reference_seconds"], 1e-12)
		for _, tc := range []struct {
			resolution string
			cost       float64
		}{
			{"480p", 3.57}, {"720p", 4.90}, {"1080p", 4.55}, {"4k", 37.1},
		} {
			usage := maps.Clone(facts)
			usage["resolution"] = tc.resolution
			cost, _, err := billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: usage})
			require.NoError(t, err)
			assert.InDelta(t, tc.cost, cost, 1e-12, tc.resolution)
		}

		c.Set("task_request", map[string]any{"prompt": "boat", "duration": 7, "resolution": "4k", "videos": []any{server.URL + "/first.mp4", server.URL + "/second.mp4"}})
		require.Nil(t, adaptor.ValidateRequestAndSetAction(c, info))
		facts, err = adaptor.ExtractUsageFactsValidated(c, info)
		require.NoError(t, err)
		for _, tc := range []struct {
			expression string
			eligible   bool
		}{
			{`u("seconds") * 3.0`, false},
			{`u("seconds") * 3.0 + u("reference_seconds") * 2.7`, true},
		} {
			charge, _, err := billingexpr.RunExprWithRequest(tc.expression, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
			require.NoError(t, err)
			info.TieredBillingSnapshot = &billingexpr.BillingSnapshot{
				ExprString: tc.expression, ExprHash: billingexpr.ExprHashString(tc.expression), GroupRatio: 1,
				QuotaPerUnit: common.QuotaPerUnit, TaskUsageBilling: true, UsageFacts: facts,
				EstimatedQuotaAfterGroup: common.QuotaRound(charge * common.QuotaPerUnit),
			}
			if tc.eligible {
				require.NoError(t, adaptor.FilterPricedTaskRoutes(info))
			} else {
				require.Error(t, adaptor.FilterPricedTaskRoutes(info), "the 4K upstream also charges for reference input")
			}
		}

		c.Set("task_request", map[string]any{"prompt": "boat", "metadata": map[string]any{
			"duration": 4, "resolution": "4k", "videos": []any{server.URL + "/first.mp4", server.URL + "/second.mp4"},
		}})
		_, err = adaptor.ExtractUsageFactsValidated(c, info)
		require.Error(t, err, "combined reference duration cannot exceed generated duration")
	})
	t.Run("Video upscaling", func(t *testing.T) {
		const name = "mf-video-upscale"
		defaults, ok := plugin.Meta.DefaultsForModel(name)
		require.True(t, ok)
		for _, tc := range []struct {
			params                map[string]any
			tier, resolution, fps string
			price                 float64
		}{
			{nil, "fast", "720p", "30", 0.01},
			{map[string]any{"tier": "standard", "resolution": "6K", "fps": 60}, "standard", "6k", "60", 0.70},
			{map[string]any{"tier": "generative", "resolution": "4k", "fps": 120}, "generative", "4k", "120", 2.14},
		} {
			c, _ := gin.CreateTestContext(httptest.NewRecorder())
			c.Request = httptest.NewRequest(http.MethodPost, "/v1/videos", nil)
			body := map[string]any{"videos": []any{server.URL + "/source.mp4"}}
			maps.Copy(body, tc.params)
			c.Set("task_request", body)
			info := &relaycommon.RelayInfo{
				TaskRelayInfo: &relaycommon.TaskRelayInfo{}, OriginModelName: name,
				ChannelMeta: &relaycommon.ChannelMeta{UpstreamModelName: name, ApiKey: "test-key", ChannelBaseUrl: "https://lec.example"},
			}
			adaptor := taskplugin.New(plugin)
			adaptor.Init(info)
			facts, err := adaptor.ExtractUsageFactsValidated(c, info)
			require.NoError(t, err)
			assert.Equal(t, float64(4), facts["seconds"])
			assert.Equal(t, tc.tier, facts["upscale_tier"])
			assert.Equal(t, tc.resolution, facts["resolution"])
			assert.Equal(t, tc.fps, facts["fps"])
			cost, _, err := billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
			require.NoError(t, err)
			assert.InDelta(t, tc.price*4, cost, 1e-12)

			ctx := lecAPIContext(name, body)
			submission := lecAPIHook(t, plugin, "parseSubmitResponse", ctx, map[string]any{"body": map[string]any{"id": "task-upscale", "status": "queued"}})
			ctx["state"] = submission["state"]
			completion := lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, map[string]any{"status": "SUCCESS"}, map[string]any{"seconds": 3.5})
			maps.Copy(facts, completion)
			cost, _, err = billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
			require.NoError(t, err)
			assert.InDelta(t, tc.price*3.5, cost, 1e-12)
		}
	})
}

type lecAPIFixtureTransport func(*http.Request) (*http.Response, error)

func (transport lecAPIFixtureTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	return transport(request)
}

func TestLecAPIImagePoolRetriesOnlyBeforeAcceptance(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	service.InitHttpClient()
	client := service.GetHttpClient()
	previous := client.Transport
	t.Cleanup(func() { client.Transport = previous })
	for _, tc := range []struct {
		name     string
		status   int
		reply    string
		fallback bool
	}{
		{"explicit rejection", http.StatusTooManyRequests, `{"error":{"code":"rate_limit_exceeded"}}`, true},
		{"ambiguous timeout", http.StatusGatewayTimeout, `{"error":{"message":"timeout"}}`, false},
		{"already accepted", http.StatusTooManyRequests, `{"task_id":"accepted","error":{"code":"rate_limit_exceeded"}}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var routes []string
			client.Transport = lecAPIFixtureTransport(func(r *http.Request) (*http.Response, error) {
				var body map[string]any
				require.NoError(t, common.DecodeJson(r.Body, &body))
				routes = append(routes, body["model"].(string))
				assert.Equal(t, "4K", body["resolution"])
				assert.Equal(t, "boat", body["prompt"])
				assert.Equal(t, []any{"https://media.example/ref.png"}, body["images"])
				status, reply := tc.status, tc.reply
				if len(routes) == 2 {
					status, reply = http.StatusOK, `{"data":[{"url":"https://media.example/out.png"}]}`
				}
				return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(reply)), Request: r}, nil
			})
			c, _ := gin.CreateTestContext(httptest.NewRecorder())
			c.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", nil)
			c.Set("task_request", map[string]any{"prompt": "boat", "resolution": "4k", "images": []string{"https://media.example/ref.png"}})
			info := &relaycommon.RelayInfo{OriginModelName: "st-gpt-image-2", TaskRelayInfo: &relaycommon.TaskRelayInfo{}, ChannelMeta: &relaycommon.ChannelMeta{UpstreamModelName: "st-gpt-image-2", ChannelBaseUrl: "https://lec.example", ApiKey: "stub"}}
			adaptor := taskplugin.New(plugin)
			adaptor.Init(info)
			body, err := adaptor.BuildRequestBody(c, info)
			require.NoError(t, err)
			resp, err := adaptor.DoRequest(c, info, body)
			require.NoError(t, err)
			defer resp.Body.Close()
			if tc.fallback {
				assert.Equal(t, []string{"lec-s9-image-2", "lec-nw-image-2"}, routes)
				assert.Equal(t, http.StatusOK, resp.StatusCode)
			} else {
				assert.Equal(t, []string{"lec-s9-image-2"}, routes)
				assert.Equal(t, tc.status, resp.StatusCode)
			}
		})
	}
}

func TestLecAPIPoolOnlyRetriesDefinitiveRouteRejections(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	t.Setenv("SQL_DSN", "")
	previousDB, previousPath, previousMaster := model.DB, common.SQLitePath, common.IsMasterNode
	previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
	common.SQLitePath = filepath.Join(t.TempDir(), "lecapi-route-metrics.db")
	common.IsMasterNode = false
	require.NoError(t, model.InitDB())
	sqlDB, err := model.DB.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() {
		model.DB, common.SQLitePath, common.IsMasterNode = previousDB, previousPath, previousMaster
		common.SetDatabaseTypes(previousMain, previousLog)
		require.NoError(t, sqlDB.Close())
	})
	require.NoError(t, model.DB.AutoMigrate(&model.PerfMetric{}))
	service.InitHttpClient()
	client := service.GetHttpClient()
	previous := client.Transport
	t.Cleanup(func() { client.Transport = previous })
	for _, tc := range []struct {
		name, entry   string
		status        int
		response      string
		attempts      []string
		prefer        string
		gatewayTaskID string
	}{
		{name: "explicit throttling", status: 429, response: `{"error":{"code":"rate_limit_exceeded"}}`, attempts: []string{"lec-am-seedance-2-5-nn", "lec-ty-seedance-2-5-1050-flxd"}},
		{name: "gateway error with upstream task id", status: 502, response: `{"task_id":"recoverable","error":{"message":"bad gateway"}}`, attempts: []string{"lec-am-seedance-2-5-nn"}, gatewayTaskID: "recoverable"},
		{name: "gateway timeout without task id", status: 504, response: `{"id":"proxy-trace-id","error":{"message":"timeout"}}`, attempts: []string{"lec-am-seedance-2-5-nn"}, gatewayTaskID: "task_public"},
		{name: "ambiguous server failure", status: 503, response: `{"error":{"message":"upstream timed out"}}`, attempts: []string{"lec-am-seedance-2-5-nn"}},
		{name: "task id present", status: 429, response: `{"task_id":"accepted","error":{"code":"rate_limit_exceeded"}}`, attempts: []string{"lec-am-seedance-2-5-nn"}},
		{name: "business rejection", status: 400, response: `{"error":{"code":"content_policy_violation"}}`, attempts: []string{"lec-am-seedance-2-5-nn"}},
		{name: "last compatible route rejection", entry: "wan-3-0-per-request", status: 429, response: `{"error":{"code":"rate_limit_exceeded"}}`, attempts: []string{"lec-mw-wan-3-0-s"}, prefer: "lec-am-wan-3-0-480p"},
		{name: "Magi ignores retired MG despite previous success", entry: "mg-magi-2", status: 429, response: `{"error":{"code":"rate_limit_exceeded"}}`, attempts: []string{"lec-jw-magi-2"}, prefer: "lec-mg-magi-2"},
		{name: "higher success rate first", status: 202, response: `{"id":"accepted","status":"queued"}`, attempts: []string{"lec-ty-seedance-2-5-1050-flxd"}, prefer: "lec-ty-seedance-2-5-1050-flxd"},
		{name: "unmatched route cannot override resolution", entry: "wan-3-0-per-request", status: 202, response: `{"id":"accepted","status":"queued"}`, attempts: []string{"lec-mw-wan-3-0-s"}, prefer: "lec-am-wan-3-0-480p"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			// Only the ranking cases load counters; other cases keep the same order.
			channelID := 0
			if tc.prefer != "" {
				channelID = 31
				if tc.name == "last compatible route rejection" || tc.name == "unmatched route cannot override resolution" {
					channelID++
				}
				require.NoError(t, model.RecordLecAPIRouteOutcome(channelID, tc.prefer, true))
			}
			var attempts []string
			client.Transport = lecAPIFixtureTransport(func(request *http.Request) (*http.Response, error) {
				var body map[string]any
				require.NoError(t, common.DecodeJson(request.Body, &body))
				attempts = append(attempts, body["model"].(string))
				status, response := tc.status, tc.response
				if len(attempts) > 1 {
					status, response = 202, `{"id":"accepted","status":"queued"}`
				}
				return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(response)), Request: request}, nil
			})
			ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
			ctx.Request = httptest.NewRequest(http.MethodPost, "/v1/videos", nil)
			params := map[string]any{"prompt": "boat", "duration": 5, "resolution": "480p", "images": []any{"https://media.example/ref.png"}}

			entry := tc.entry
			if entry == "" {
				entry = "seedance-2-5-per-request"
			} else if entry == "mg-magi-2" {
				params["resolution"] = "1080p"
			} else {
				params["resolution"] = "720p"
			}
			ctx.Set("task_request", params)
			info := &relaycommon.RelayInfo{TaskRelayInfo: &relaycommon.TaskRelayInfo{PublicTaskID: "task_public"}, OriginModelName: entry,
				ChannelMeta: &relaycommon.ChannelMeta{UpstreamModelName: entry, ChannelId: channelID, ApiKey: "stub", ChannelBaseUrl: "https://lec.example"}}
			adaptor := taskplugin.New(plugin)
			adaptor.Init(info)
			body, err := adaptor.BuildRequestBody(ctx, info)
			require.NoError(t, err)
			response, err := adaptor.DoRequest(ctx, info, body)
			require.NoError(t, err)
			defer response.Body.Close()
			assert.Equal(t, tc.attempts, attempts)
			if response.StatusCode == http.StatusAccepted {
				assert.Equal(t, http.StatusAccepted, response.StatusCode)
				parsed, taskErr := adaptor.ParseResponse(ctx, response, info)
				require.Nil(t, taskErr)
				var pluginState map[string]any
				require.NoError(t, common.Unmarshal(parsed.PluginState, &pluginState))
				assert.Equal(t, tc.attempts[len(tc.attempts)-1], pluginState["lecapiSubmitRoute"])
				if tc.gatewayTaskID != "" {
					assert.Nil(t, parsed.Immediate)
					assert.Equal(t, tc.gatewayTaskID, parsed.UpstreamTaskID)
					assert.Equal(t, tc.gatewayTaskID == "task_public", parsed.LecAPIPoll.CreateGatewayError)
					assert.Greater(t, parsed.LecAPIPoll.RecheckAt, time.Now().UnixMilli())
					assert.NotEmpty(t, parsed.LecAPIRetryPayload)
				}
				if tc.name == "higher success rate first" {
					assert.NotEmpty(t, pluginState["lecapiRetryCandidates"], "compatible fallback routes must survive the submission barrier")
				}
			} else if tc.name == "last compatible route rejection" {
				parsed, taskErr := adaptor.ParseResponse(ctx, response, info)
				require.Nil(t, taskErr)
				require.NotNil(t, parsed.Immediate)
				var metric model.PerfMetric
				require.NoError(t, model.DB.Where("model_name = ? AND `group` = ?", model.LecAPIRouteMetricPrefix+"lec-mw-wan-3-0-s", "32").First(&metric).Error)
				assert.Equal(t, int64(1), metric.RequestCount, "submit refusal and immediate failure must not double count")
				assert.Zero(t, metric.SuccessCount)
			} else {
				data, err := io.ReadAll(response.Body)
				require.NoError(t, err)
				assert.JSONEq(t, tc.response, string(data))
			}
		})
	}
}

func TestLecAPIPoolRetriesTerminalPollFailureOnRemainingRoute(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	t.Setenv("SQL_DSN", "")
	previousDB, previousPath, previousMaster := model.DB, common.SQLitePath, common.IsMasterNode
	previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
	common.SQLitePath = filepath.Join(t.TempDir(), "lecapi-delayed-retry.db")
	common.IsMasterNode = false
	require.NoError(t, model.InitDB())
	sqlDB, err := model.DB.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() {
		model.DB, common.SQLitePath, common.IsMasterNode = previousDB, previousPath, previousMaster
		common.SetDatabaseTypes(previousMain, previousLog)
		require.NoError(t, sqlDB.Close())
	})
	require.NoError(t, model.DB.AutoMigrate(&model.PerfMetric{}, &model.Task{}))
	service.InitHttpClient()
	client := service.GetHttpClient()
	previousTransport := client.Transport
	t.Cleanup(func() { client.Transport = previousTransport })

	const channelID = 79
	for _, route := range []string{"lec-mm-seedance-2-5", "lec-mj-seedance-2-5-bd-720p", "lec-mm-seedance-2-5-full"} {
		require.NoError(t, model.DB.Where("model_name = ? AND `group` = ?", model.LecAPIRouteMetricPrefix+route, "79").Delete(&model.PerfMetric{}).Error)
	}
	require.NoError(t, model.RecordLecAPIRouteOutcome(channelID, "lec-mj-seedance-2-5-bd-720p", false))
	require.NoError(t, model.RecordLecAPIRouteOutcome(channelID, "lec-mm-seedance-2-5-full", true))
	largeImage := "data:image/png;base64," + strings.Repeat("AAAA", 400_000)
	retainedBodies, err := common.Marshal(map[string]any{
		"shared": map[string]any{"prompt": "boat", "duration": 5, "images": []string{largeImage}},
		"routes": map[string]any{
			"lec-mj-seedance-2-5-bd-720p": map[string]any{"model": "lec-mj-seedance-2-5-bd-720p", "resolution": "720p"},
			"lec-mm-seedance-2-5-full":    map[string]any{"model": "lec-mm-seedance-2-5-full", "resolution": "720p"},
		},
	})
	require.NoError(t, err)
	var requestedRoutes []string
	client.Transport = lecAPIFixtureTransport(func(request *http.Request) (*http.Response, error) {
		var body map[string]any
		require.NoError(t, common.DecodeJson(request.Body, &body))
		route, _ := body["model"].(string)
		requestedRoutes = append(requestedRoutes, route)
		image, ok := body["images"].([]any)
		require.True(t, ok)
		require.Len(t, image, 1)
		assert.True(t, image[0] == largeImage, "retained reference must be replayed byte for byte")
		assert.Equal(t, "720p", body["resolution"])
		assert.Equal(t, http.MethodPost, request.Method)
		assert.Equal(t, "https://lec.example/v1/videos", request.URL.String())
		assert.Equal(t, "Bearer stub", request.Header.Get("Authorization"))
		if route == "lec-mm-seedance-2-5-full" {
			return &http.Response{StatusCode: http.StatusTooManyRequests, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(`{"error":{"code":"rate_limit_exceeded"}}`)), Request: request}, nil
		}
		return &http.Response{StatusCode: http.StatusAccepted, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(`{"id":"replacement-task","status":"queued"}`)), Request: request}, nil
	})

	info := &relaycommon.RelayInfo{OriginModelName: "seedance-2-5-01", ChannelMeta: &relaycommon.ChannelMeta{
		ChannelId: channelID, ApiKey: "stub", ChannelBaseUrl: "https://lec.example",
	}}
	adaptor := taskplugin.New(plugin)
	adaptor.Init(info)
	task := &model.Task{
		TaskID: "task_public", Platform: "lecapi", Status: model.TaskStatusInProgress, ChannelId: channelID, SubmitTime: time.Now().Unix(),
		Properties: model.Properties{OriginModelName: "seedance-2-5-01", UpstreamModelName: "seedance-2-5-01"},
		PrivateData: model.TaskPrivateData{
			UpstreamTaskID:     "failed-task",
			LecAPIRetryPayload: retainedBodies,
			Execution:          &model.TaskExecutionSnapshot{TaskPlugin: &model.TaskPluginSnapshot{Key: "lecapi"}},
			PluginState:        []byte(`{"kind":"video","queryable":true,"lecapiSubmitRoute":"lec-mm-seedance-2-5","lecapiRetryURL":"https://lec.example/v1/videos","lecapiRetryCandidates":[{"route":"lec-vg-seedance-2-5-op","body":{"model":"lec-vg-seedance-2-5-op"}},{"route":"lec-mj-seedance-2-5-bd-720p","body":{"model":"lec-mj-seedance-2-5-bd-720p"}},{"route":"lec-mm-seedance-2-5-full","body":{"model":"lec-mm-seedance-2-5-full"}}]}`),
		},
	}
	require.NoError(t, model.DB.Create(task).Error)
	// A fresh poll reads the retained material after the original request is gone.
	require.NoError(t, model.DB.First(task, task.ID).Error)
	ready, alreadyInFlight := adaptor.PrepareTaskFailureRetry(task, false)
	require.True(t, ready)
	assert.False(t, alreadyInFlight)
	task.Status = model.TaskStatusSubmitted
	claimed, err := task.UpdateWithStatus(model.TaskStatusInProgress)
	require.NoError(t, err)
	require.True(t, claimed)
	result := relaycommon.FailTaskInfo("upstream generation failed")
	retried, err := adaptor.RetryTaskAfterFailure(context.Background(), task, result)
	require.NoError(t, err)
	require.True(t, retried)
	assert.Equal(t, []string{"lec-mm-seedance-2-5-full", "lec-mj-seedance-2-5-bd-720p"}, requestedRoutes)
	assert.Equal(t, "replacement-task", task.GetUpstreamTaskID())
	assert.EqualValues(t, model.TaskStatusSubmitted, task.Status)

	var state map[string]any
	require.NoError(t, common.Unmarshal(task.PrivateData.PluginState, &state))
	assert.Equal(t, "lec-mj-seedance-2-5-bd-720p", state["lecapiSubmitRoute"])
	assert.Empty(t, state["lecapiRetryCandidates"])
	var metric model.PerfMetric
	require.NoError(t, model.DB.Where("model_name = ? AND `group` = ?", model.LecAPIRouteMetricPrefix+"lec-mm-seedance-2-5", "79").First(&metric).Error)
	assert.Equal(t, int64(1), metric.RequestCount)
	assert.Zero(t, metric.SuccessCount)
	var rejected model.PerfMetric
	require.NoError(t, model.DB.Where("model_name = ? AND `group` = ?", model.LecAPIRouteMetricPrefix+"lec-mm-seedance-2-5-full", "79").First(&rejected).Error)
	assert.Equal(t, int64(2), rejected.RequestCount)
	assert.Equal(t, int64(1), rejected.SuccessCount)

	t.Run("restart resumes only a route that was never dispatched", func(t *testing.T) {
		retryAdaptor := taskplugin.New(plugin)
		retryAdaptor.Init(info)
		ambiguousTask := &model.Task{
			TaskID: "task_ambiguous", Platform: "lecapi", Status: model.TaskStatusInProgress, ChannelId: channelID,
			Properties: task.Properties,
			PrivateData: model.TaskPrivateData{
				UpstreamTaskID: "failed-task",
				Execution:      task.PrivateData.Execution,
				PluginState:    []byte(`{"kind":"video","queryable":true,"lecapiSubmitRoute":"lec-mm-seedance-2-5","lecapiRetryURL":"https://lec.example/v1/videos","lecapiRetryCandidates":[{"route":"lec-mj-seedance-2-5-bd-720p","body":{"model":"lec-mj-seedance-2-5-bd-720p","prompt":"boat","resolution":"720p","duration":5}},{"route":"lec-mm-seedance-2-5-full","body":{"model":"lec-mm-seedance-2-5-full","prompt":"boat","resolution":"720p","duration":5}}]}`),
			},
		}
		require.NoError(t, model.DB.Create(ambiguousTask).Error)
		ready, alreadyInFlight := retryAdaptor.PrepareTaskFailureRetry(ambiguousTask, false)
		require.True(t, ready)
		assert.False(t, alreadyInFlight)
		ambiguousTask.Status = model.TaskStatusSubmitted
		ambiguousTask.PrivateData.LecAPIPoll = model.LecAPIPollState{
			Revision:      ambiguousTask.PrivateData.LecAPIPoll.Revision,
			RetryInFlight: true, RetryUntil: time.Now().Add(-time.Minute).UnixMilli(),
		}
		claimed, err := ambiguousTask.UpdateWithStatus(model.TaskStatusInProgress)
		require.NoError(t, err)
		require.True(t, claimed)

		var routes []string
		client.Transport = lecAPIFixtureTransport(func(req *http.Request) (*http.Response, error) {
			var requestBody map[string]any
			require.NoError(t, common.DecodeJson(req.Body, &requestBody))
			route, ok := requestBody["model"].(string)
			require.True(t, ok)
			routes = append(routes, route)
			var dispatched model.Task
			require.NoError(t, model.DB.First(&dispatched, ambiguousTask.ID).Error)
			require.True(t, dispatched.PrivateData.LecAPIPoll.RetryDispatched, "dispatch must be durable before POST")
			deadline, ok := req.Context().Deadline()
			require.True(t, ok)
			assert.GreaterOrEqual(t, dispatched.PrivateData.LecAPIPoll.RetryUntil, deadline.Add(model.LecAPIGatewayRecheckDelay).UnixMilli())
			if len(routes) == 1 {
				return nil, fmt.Errorf("connection reset after write")
			}
			return &http.Response{StatusCode: http.StatusAccepted, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(`{"id":"replacement-after-restart","status":"queued"}`)), Request: req}, nil
		})
		for range 2 {
			var reloaded model.Task
			require.NoError(t, model.DB.First(&reloaded, ambiguousTask.ID).Error)
			ambiguousTask = &reloaded
			retryAdaptor = taskplugin.New(plugin)
			retryAdaptor.Init(info)
			ready, alreadyInFlight := retryAdaptor.PrepareTaskFailureRetry(ambiguousTask, true)
			require.True(t, ready)
			require.False(t, alreadyInFlight)
			ambiguousTask.PrivateData.LecAPIPoll = model.LecAPIPollState{
				Revision:      ambiguousTask.PrivateData.LecAPIPoll.Revision,
				RetryInFlight: true, RetryUntil: time.Now().Add(time.Minute).UnixMilli(),
			}
			claimed, err := ambiguousTask.UpdateWithStatus(model.TaskStatusSubmitted)
			require.NoError(t, err)
			require.True(t, claimed)

			result := relaycommon.FailTaskInfo("upstream generation failed")
			retried, err := retryAdaptor.RetryTaskAfterFailure(context.Background(), ambiguousTask, result)
			require.True(t, retried)
			if len(routes) == 1 {
				require.Error(t, err)
				ready, alreadyInFlight := retryAdaptor.PrepareTaskFailureRetry(ambiguousTask, false)
				assert.False(t, ready)
				assert.True(t, alreadyInFlight)
				ambiguousTask.PrivateData.LecAPIPoll.RetryUntil = time.Now().Add(-time.Minute).UnixMilli()
			} else {
				require.NoError(t, err)
			}
			updated, err := ambiguousTask.UpdateWithStatus(model.TaskStatusSubmitted)
			require.NoError(t, err)
			require.True(t, updated)
		}
		assert.Equal(t, []string{"lec-mm-seedance-2-5-full", "lec-mj-seedance-2-5-bd-720p"}, routes)
		assert.Equal(t, "task_ambiguous", ambiguousTask.TaskID)
		assert.Equal(t, "replacement-after-restart", ambiguousTask.GetUpstreamTaskID())
		assert.False(t, ambiguousTask.PrivateData.LecAPIPoll.RetryInFlight)
	})
}

func TestLecAPIHostReservesAndSettlesDefaultPricesWithoutSavedConfiguration(t *testing.T) {
	plugin, found := jsplugin.DefaultRegistry.Get("lecapi")
	require.True(t, found)
	source, err := builtinplugins.Source("lecapi")
	require.NoError(t, err)
	require.NoError(t, i18n.Init())
	saved := map[string]string{}
	require.NoError(t, config.GlobalConfig.SaveToDB(func(key, value string) error { saved[key] = value; return nil }))
	t.Cleanup(func() { require.NoError(t, config.GlobalConfig.LoadFromDB(saved)) })
	require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{
		"billing_setting.billing_mode": `{}`, "billing_setting.billing_expr": `{}`, "billing_setting.plugin_billing_expr": `{}`,
	}))
	service.InitHttpClient()
	client := service.GetHttpClient()
	previousTransport := client.Transport
	t.Cleanup(func() { client.Transport = previousTransport })
	for _, tc := range []struct {
		name      string
		update    bool
		current   bool
		disable   bool
		free      bool
		unitPrice float64
	}{
		{name: "active version", unitPrice: 0.032},
		{name: "updated after pinning", update: true, unitPrice: 0.032},
		{name: "new request after update", update: true, current: true, unitPrice: 0.040},
		{name: "disabled after pinning", disable: true, unitPrice: 0.032},
		{name: "explicit free override after update", update: true, free: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pinned := jsplugin.PinnedPlugin{Plugin: plugin, Generation: jsplugin.DefaultRegistry.Generation()}
			if tc.update {
				updated := strings.Replace(source, `const IMAGE_2_PRICES = { "1K": 0.032`, `const IMAGE_2_PRICES = { "1K": 0.040`, 1)
				require.NotEqual(t, source, updated)
				newPlugin, err := jsplugin.DefaultRegistry.Register(updated, jsplugin.Options{Key: "lecapi"})
				require.NoError(t, err)
				t.Cleanup(func() { require.NoError(t, jsplugin.DefaultRegistry.Unregister("lecapi")) })
				if tc.current {
					pinned = jsplugin.PinnedPlugin{Plugin: newPlugin, Generation: jsplugin.DefaultRegistry.Generation()}
				}
			}
			if tc.disable {
				enabled := jsplugin.DefaultRegistry.Enabled()
				jsplugin.DefaultRegistry.SetEnabled(false)
				t.Cleanup(func() { jsplugin.DefaultRegistry.SetEnabled(enabled) })
			}
			if tc.free {
				require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{
					"billing_setting.plugin_billing_expr": `{"lecapi::local-lecapi-alias":"tier(\"free\", u(\"image_count\") * 0)"}`,
				}))
				t.Cleanup(func() {
					require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{"billing_setting.plugin_billing_expr": `{}`}))
				})
			}
			calls := 0
			// The fixture transport never opens a socket or calls a vendor endpoint.
			client.Transport = lecAPIFixtureTransport(func(request *http.Request) (*http.Response, error) {
				calls++
				assert.Equal(t, "https://lecapi-fixture.invalid/v1/images/generations", request.URL.String())
				assert.Equal(t, "Bearer test-key", request.Header.Get("Authorization"))
				var body map[string]any
				require.NoError(t, common.DecodeJson(request.Body, &body))
				assert.Equal(t, "lec-s9-image-2", body["model"])
				assert.Equal(t, float64(3), body["n"])
				return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(`{"data":[{"url":"https://media.example/a.png"},{"url":"https://media.example/b.png"},{"revised_prompt":"two pictures"}]}`)), Request: request}, nil
			})
			c, _ := gin.CreateTestContext(httptest.NewRecorder())
			c.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", nil)
			c.Set("task_request", map[string]any{"model": "local-lecapi-alias", "prompt": "boat", "n": 3})
			c.Set("model_mapping", `{"local-lecapi-alias":"st-gpt-image-2"}`)
			c.Set(jsplugin.ContextKeyPinnedPlugin, pinned)
			common.SetContextKey(c, constant.ContextKeyChannelType, constant.ChannelTypeTaskPlugin)
			common.SetContextKey(c, constant.ContextKeyChannelBaseUrl, "https://lecapi-fixture.invalid")
			common.SetContextKey(c, constant.ContextKeyChannelKey, "test-key")
			reservation := &xogpuReservation{}
			info := &relaycommon.RelayInfo{OriginModelName: "local-lecapi-alias", UserGroup: "default", UsingGroup: "default", Billing: reservation, TaskRelayInfo: &relaycommon.TaskRelayInfo{}}
			result, taskErr := relay.RelayTaskSubmit(c, info)
			require.Nil(t, taskErr, "%+v", taskErr)
			require.NotNil(t, result)
			assert.Equal(t, 1, calls)
			assert.Equal(t, common.QuotaRound(tc.unitPrice*3*common.QuotaPerUnit), reservation.held)
			assert.Equal(t, common.QuotaRound(tc.unitPrice*2*common.QuotaPerUnit), result.Quota)
			assert.Equal(t, float64(2), info.TieredBillingSnapshot.UsageFacts["image_count"])
			assert.Equal(t, "local-lecapi-alias", info.OriginModelName)
		})
	}
	for _, tc := range []struct {
		name, entry, resolution, route string
		price, finalPrice              float64
	}{
		{"720p request", "seedance-2-5-per-request", "720p", "lec-mm-seedance-2-5", 5.5, 5.5},
		{"480p request", "seedance-2-5-per-request", "480p", "lec-ty-seedance-2-5-1050-flxd", 4.2, 4.2},
		{"1080p with reference video", "seedance-2-5-per-second", "1080p", "lec-shuikule-seedance-2-5-m", 3.9, 3.25},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reservation := &xogpuReservation{}
			var attempted []string
			params := map[string]any{"model": tc.entry, "prompt": "boat", "resolution": tc.resolution, "duration": 6}
			const reference = "https://media.example/ref.mp4"
			if tc.resolution == "1080p" {
				params["videos"] = []string{reference}
				fetch := system_setting.GetFetchSetting()
				previous := fetch.EnableSSRFProtection
				fetch.EnableSSRFProtection = false
				t.Cleanup(func() { fetch.EnableSSRFProtection = previous })
			} else {
				if tc.resolution == "480p" {
					params["images"] = []string{"http://media.example/ref.png"}
				} else {
					params["images"] = []string{"https://media.example/ref.png"}
				}
			}
			client.Transport = lecAPIFixtureTransport(func(request *http.Request) (*http.Response, error) {
				if request.URL.String() == reference {
					assert.Equal(t, http.MethodGet, request.Method)
					assert.Empty(t, request.Header.Get("Authorization"))
					return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(yueqiReferenceVideoFixture(t, 3.5))), Request: request}, nil
				}
				assert.Equal(t, "https://lecapi-fixture.invalid/v1/videos", request.URL.String())
				assert.Equal(t, common.QuotaRound(tc.price*common.QuotaPerUnit), reservation.held)
				var body map[string]any
				require.NoError(t, common.DecodeJson(request.Body, &body))
				attempted = append(attempted, body["model"].(string))
				assert.Equal(t, tc.resolution, body["resolution"])
				return &http.Response{
					StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}},
					Body:    io.NopCloser(strings.NewReader(`{"id":"vendor-video","status":"completed","url":"https://media.example/video.mp4","seconds":5}`)),
					Request: request,
				}, nil
			})
			c, _ := gin.CreateTestContext(httptest.NewRecorder())
			c.Request = httptest.NewRequest(http.MethodPost, "/v1/videos", nil)
			c.Set("task_request", params)
			c.Set(jsplugin.ContextKeyPinnedPlugin, jsplugin.PinnedPlugin{Plugin: plugin, Generation: jsplugin.DefaultRegistry.Generation()})
			common.SetContextKey(c, constant.ContextKeyChannelType, constant.ChannelTypeTaskPlugin)
			common.SetContextKey(c, constant.ContextKeyChannelBaseUrl, "https://lecapi-fixture.invalid")
			common.SetContextKey(c, constant.ContextKeyChannelKey, "test-key")
			info := &relaycommon.RelayInfo{OriginModelName: tc.entry, UserGroup: "default", UsingGroup: "default", Billing: reservation, TaskRelayInfo: &relaycommon.TaskRelayInfo{}}
			result, taskErr := relay.RelayTaskSubmit(c, info)
			require.Nil(t, taskErr, "%+v", taskErr)
			require.NotNil(t, result)
			assert.Equal(t, []string{tc.route}, attempted)
			assert.Equal(t, common.QuotaRound(tc.finalPrice*common.QuotaPerUnit), result.Quota)
			assert.Equal(t, tc.resolution, info.TieredBillingSnapshot.UsageFacts["resolution"])
			if tc.resolution == "1080p" {
				assert.Equal(t, 3.5, info.TieredBillingSnapshot.UsageFacts["reference_seconds"])
			}
		})
	}
	t.Run("per-second pool filters routes against the effective customer charge", func(t *testing.T) {
		const sd25 = "seedance-2-5-per-second"
		for _, tc := range []struct {
			name, model, resolution, expression string
			seconds                             int
			routes                              []string
			accept                              bool
		}{
			{"480p at cost", sd25, "480p", `u("seconds") * 0.24`, 4, []string{"lec-vg-seedance-2-5-pa"}, false},
			{"720p using only eligible fallbacks", sd25, "720p", `u("seconds") * 0.34`, 4, []string{"lec-mw-seedance-2-5-slow", "lec-vg-seedance-2-5-pa"}, false},
			{"720p stores only the affordable retry", sd25, "720p", `u("seconds") * 0.34`, 4, []string{"lec-mw-seedance-2-5-slow", "lec-vg-seedance-2-5-pa"}, true},
			{"1080p uses lower-cost routes", sd25, "1080p", `u("seconds") * 0.60`, 5, []string{"lec-mf-seedance-2-5-gz", "lec-shuikule-seedance-2-5-m"}, false},
			{"4K has no affordable route", sd25, "4k", `u("seconds") * 2.49`, 5, nil, false},
			{"later settlement may not run at a loss", sd25, "480p", `u("seconds") == 5 ? u("seconds") * 0.31 : u("seconds") * 0.10`, 5, nil, false},
			{"2.0 filters by the configured price", "seedance-2-0-per-second", "720p", `u("seconds") * 0.32`, 5, []string{"lec-ll-seedance-2-0"}, false},
			{"2.0 Fast keeps both routes at cost or below", "seedance-2-0-fast-per-second", "480p", `u("seconds") * 0.19`, 5, []string{"lec-mf-seedance-2-0-fast-gz", "lec-ll-seedance-2-0-fast"}, false},
			{"2.0 Mini has no affordable alternative", "seedance-2-0-mini-per-second", "720p", `u("seconds") * 0.11`, 5, nil, false},
		} {
			t.Run(tc.name, func(t *testing.T) {
				prices, err := common.Marshal(map[string]string{billing_setting.PluginBillingExprKey("lecapi", tc.model): tc.expression})
				require.NoError(t, err)
				require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{billing_setting.PluginBillingExprOption: string(prices)}))
				var attempted []string
				client.Transport = lecAPIFixtureTransport(func(request *http.Request) (*http.Response, error) {
					var body map[string]any
					require.NoError(t, common.DecodeJson(request.Body, &body))
					attempted = append(attempted, body["model"].(string))
					if tc.accept {
						return &http.Response{StatusCode: http.StatusAccepted, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"id":"accepted-video","status":"queued"}`)), Request: request}, nil
					}
					return &http.Response{StatusCode: http.StatusTooManyRequests, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"error":{"code":"rate_limit_exceeded"}}`)), Request: request}, nil
				})
				c, _ := gin.CreateTestContext(httptest.NewRecorder())
				c.Request = httptest.NewRequest(http.MethodPost, "/v1/videos", nil)
				c.Set("task_request", map[string]any{"model": tc.model, "prompt": "boat", "duration": tc.seconds, "resolution": tc.resolution})
				c.Set(jsplugin.ContextKeyPinnedPlugin, jsplugin.PinnedPlugin{Plugin: plugin, Generation: jsplugin.DefaultRegistry.Generation()})
				common.SetContextKey(c, constant.ContextKeyChannelType, constant.ChannelTypeTaskPlugin)
				common.SetContextKey(c, constant.ContextKeyChannelBaseUrl, "https://lecapi-fixture.invalid")
				common.SetContextKey(c, constant.ContextKeyChannelKey, "test-key")
				reservation := &xogpuReservation{}
				info := &relaycommon.RelayInfo{OriginModelName: tc.model, UserGroup: "default", UsingGroup: "default", Billing: reservation, TaskRelayInfo: &relaycommon.TaskRelayInfo{}}
				result, taskErr := relay.RelayTaskSubmit(c, info)
				if tc.accept {
					require.Nil(t, taskErr, "%+v", taskErr)
					require.NotNil(t, result)
					assert.Equal(t, tc.routes[:1], attempted)
					var saved struct {
						Routes map[string]any `json:"routes"`
					}
					require.NoError(t, common.Unmarshal(result.LecAPIRetryPayload, &saved))
					assert.ElementsMatch(t, tc.routes[1:], slices.Collect(maps.Keys(saved.Routes)))
					return
				}
				require.NotNil(t, taskErr)
				assert.Equal(t, tc.routes, attempted)
				if tc.routes == nil {
					assert.Equal(t, http.StatusServiceUnavailable, taskErr.StatusCode)
					assert.Equal(t, 0, reservation.held)
				} else {
					assert.Equal(t, http.StatusTooManyRequests, taskErr.StatusCode)
					assert.Positive(t, reservation.held)
				}
			})
		}
		require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{billing_setting.PluginBillingExprOption: `{}`}))
	})
	t.Run("AP token reservation and completion quota", func(t *testing.T) {
		reservation := &xogpuReservation{}
		calls := 0
		client.Transport = lecAPIFixtureTransport(func(request *http.Request) (*http.Response, error) {
			calls++
			assert.Equal(t, "https://lecapi-fixture.invalid/v1/videos", request.URL.String())
			assert.Equal(t, common.QuotaRound(3.8320128*common.QuotaPerUnit), reservation.held, "estimated tokens must be reserved before the upstream call")
			var body map[string]any
			require.NoError(t, common.DecodeJson(request.Body, &body))
			assert.Equal(t, "lec-ap-seedance-2-5-ot", body["model"])
			assert.Equal(t, float64(4), body["duration"])
			return &http.Response{
				StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}},
				Body:    io.NopCloser(strings.NewReader(`{"id":"vendor-video","status":"completed","url":"https://media.example/video.mp4","usage":{"total_tokens":100000}}`)),
				Request: request,
			}, nil
		})
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		c.Request = httptest.NewRequest(http.MethodPost, "/v1/videos", nil)
		c.Set("task_request", map[string]any{"model": "local-lecapi-token-alias", "prompt": "boat", "duration": 4})
		c.Set("model_mapping", `{"local-lecapi-token-alias":"seedance-2-5-per-token"}`)
		c.Set(jsplugin.ContextKeyPinnedPlugin, jsplugin.PinnedPlugin{Plugin: plugin, Generation: jsplugin.DefaultRegistry.Generation()})
		common.SetContextKey(c, constant.ContextKeyChannelType, constant.ChannelTypeTaskPlugin)
		common.SetContextKey(c, constant.ContextKeyChannelBaseUrl, "https://lecapi-fixture.invalid")
		common.SetContextKey(c, constant.ContextKeyChannelKey, "test-key")
		info := &relaycommon.RelayInfo{OriginModelName: "local-lecapi-token-alias", UserGroup: "default", UsingGroup: "default", Billing: reservation, TaskRelayInfo: &relaycommon.TaskRelayInfo{}}
		result, taskErr := relay.RelayTaskSubmit(c, info)
		require.Nil(t, taskErr, "%+v", taskErr)
		require.NotNil(t, result)
		assert.Equal(t, 1, calls)
		assert.Equal(t, common.QuotaRound(4.4352*common.QuotaPerUnit), result.Quota)
		assert.Greater(t, result.Quota, reservation.held, "the completion quota carries the increase to the host submission barrier")
		assert.Equal(t, float64(100000), info.TieredBillingSnapshot.UsageFacts["tokens"])
	})
}

func TestLecAPISharedSeedanceRequestTiers(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	assert.Equal(t, `tier("720p", u("requests") * 3.5)`, plugin.Meta.ModelDefaults["sd2-720p-per-video-3.5"].BillingExpr)
	for _, description := range plugin.Meta.ModelDefaults["sd25-720p-per-video-3"].Description {
		assert.Contains(t, description, "16:9 / 9:16")
		assert.NotContains(t, description, " / auto")
	}
	const hc = "lec-hc-seedance-2-5-720p"
	const jw = "lec-jw-seedance-2-5-full"
	const vp = "lec-vp-seedance-2-5-n"
	for _, tc := range []struct {
		id      string
		price   float64
		wire    string
		enabled []string
	}{
		{"sd25-720p-per-video-3", 3, hc, []string{hc, jw}},
		{"sd25-720p-per-video-4", 4, "lec-mm-seedance-2-5-full", []string{"lec-mm-seedance-2-5-full", "lec-mg-seedance-2-5", "lec-io-seedance-2-5", "lec-ap-seedance-2-5-wj"}},
		{"sd25-480p-per-video-4", 4, vp, nil},
		{"sd25-720p-per-video-4.5", 4.5, vp, []string{vp, "lec-zv-seedance-2-5"}},
		{"sd25-720p-per-video-5.5", 5.5, "lec-mm-seedance-2-5", nil},
		{"sd2-mini-720p-per-video-0.96", 0.96, "lec-vg-sd-2-0-mini-cc", nil},
	} {
		t.Run(tc.id, func(t *testing.T) {
			require.Contains(t, plugin.Meta.Models, tc.id)
			defaults, ok := plugin.Meta.DefaultsForModel(tc.id)
			require.True(t, ok)
			res := strings.Split(tc.id, "-per-video-")[0]
			res = res[strings.LastIndex(res, "-")+1:]
			assert.Equal(t, fmt.Sprintf(`tier("%s", u("requests") * %g)`, res, tc.price), defaults.BillingExpr)
			ctx := lecAPIContext(tc.id, map[string]any{"prompt": "boat", "duration": 5, "resolution": res})
			out := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)
			routes := []string{out["body"].(map[string]any)["model"].(string)}
			for _, v := range out["lecapiRouteAlternatives"].([]any) {
				routes = append(routes, v.(map[string]any)["model"].(string))
			}
			assert.Contains(t, routes, tc.wire)
			if tc.enabled != nil {
				assert.ElementsMatch(t, tc.enabled, routes)
			}
			assert.Equal(t, map[string]any{"requests": float64(1)}, lecAPIHook(t, plugin, "extractUsage", ctx))
		})
	}
	_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", lecAPIContext("sd25-720p-per-video-3", map[string]any{"prompt": "boat", "resolution": "480p"}))
	require.Error(t, err)
	ctx := lecAPIContext("sd25-720p-per-video-3", map[string]any{"prompt": "boat"})
	ctx["upstreamModel"] = "sd25-720p-per-video-5.5"
	_, err = plugin.Engine.Call(t.Context(), "buildSubmitRequest", ctx)
	require.Error(t, err)
	var retry []string
	require.NoError(t, plugin.Engine.CallInto(t.Context(), &retry, "filterLecAPIRetryRoutes", []string{jw, hc, vp}, "sd25-720p-per-video-3"))
	assert.Equal(t, []string{jw, hc}, retry)
	for _, old := range []string{"sd25-720p-per-video-3.3", "sd25-720p-per-video-3.5"} {
		assert.NotContains(t, plugin.Meta.Models, old)
		require.NoError(t, plugin.Engine.CallInto(t.Context(), &retry, "filterLecAPIRetryRoutes", []string{jw, hc}, old))
		assert.Empty(t, retry)
	}
	assert.NotContains(t, plugin.Meta.Models, "seedance-2-5-per-request")
	ctx = lecAPIContext("seedance-2-5-per-request", map[string]any{"prompt": "boat"})
	ctx["taskId"] = "previous"
	assert.Equal(t, "https://lec.example/v1/videos/previous", lecAPIHook(t, plugin, "buildQueryRequest", ctx)["url"])
}
