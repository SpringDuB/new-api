package plugins_test

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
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

func TestLecAPIDirectCatalogAndHistoricalTasks(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	var bindings map[string][]string
	require.NoError(t, plugin.Engine.CallInto(t.Context(), &bindings, "listConfiguredModelRoutes"))
	require.Len(t, bindings, len(plugin.Meta.Models))
	for id, members := range bindings {
		require.Len(t, members, 1, id)
		wire := members[0]
		assert.Equal(t, strings.ReplaceAll(strings.TrimPrefix(wire, "lec-"), "-qn-", "-seedance-"), id)
		assert.NotContains(t, wire, "-seedance-")
		assert.NotContains(t, id, "-per-video-")
		assert.NotContains(t, id, "-per-second")
	}
	for _, id := range []string{"sd25-720p-per-video-4", "wan-3-0-per-second", "seedance-2-5-per-second", "lec-mg-seedance-2-5", "st-gpt-image-2"} {
		assert.NotContains(t, plugin.Meta.Models, id)
		ctx := lecAPIContext(id, map[string]any{"prompt": "boat"})
		_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", ctx)
		require.Error(t, err, id)
		ctx["taskId"] = "historical/id"
		assert.Equal(t, "https://lec.example/v1/videos/historical%2Fid", lecAPIHook(t, plugin, "buildQueryRequest", ctx)["url"])
	}
	historical := lecAPIContext("st-gpt-image-2", nil)
	historical["upstream"], historical["taskId"] = map[string]any{"kind": "new_api"}, "old"
	assert.Equal(t, "https://lec.example/v1/images/tasks/old", lecAPIHook(t, plugin, "buildQueryRequest", historical)["url"])
	for _, id := range []string{"seedance-2-0-per-token", "seedance-2-0-fast-per-token", "seedance-2-0-mini-per-token"} {
		facts := lecAPIHook(t, plugin, "extractUsageOnComplete", lecAPIContext(id, nil), map[string]any{"status": "SUCCESS"}, map[string]any{"total_tokens": 128})
		assert.Equal(t, map[string]any{"tokens": float64(128)}, facts)
	}
}

func TestLecAPISyncedVideoModesRequireExplicitSelection(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	const wire = "lec-ll-qn-2-0-fast"
	params := []gin.H{
		{"name": "prompt", "type": "string", "required": true},
		{"name": "duration", "type": "integer", "min": 4, "max": 15, "default": 5},
		{"name": "task_mode", "type": "enum", "values": []string{"extend", "edit"}, "default": "extend"},
		{"name": "images", "type": "array", "constraints": gin.H{"max_items": 9}},
		{"name": "videos", "type": "array", "constraints": gin.H{"max_items": 3}},
	}
	operation := gin.H{"endpoint": "/v1/videos", "parameters": params, "fixed_capabilities": gin.H{"billing_unit": "second", "resolution": "720p"}}
	media := []gin.H{{"id": wire, "kind": "video", "status": "supported", "availability": gin.H{"routable": true}, "operations": []gin.H{operation}}}
	var plan struct{ Rows map[string]common.RawMessage }
	require.NoError(t, plugin.Engine.CallInto(t.Context(), &plan, "planLecAPISync", media, []gin.H{{"model_name": wire, "model_price": 0.17}}, []string{wire}))
	require.Contains(t, plan.Rows, wire)
	var saved gin.H
	require.NoError(t, common.Unmarshal(plan.Rows[wire], &saved))
	// A previously synced row can survive an upgrade if pricing is skipped.
	mode := saved["parameters"].(map[string]any)["task_mode"].(map[string]any)
	assert.NotContains(t, mode, "default")
	mode["default"] = "extend"
	book, err := common.Marshal(gin.H{"version": "", "tables": gin.H{"models": gin.H{wire: saved}}})
	require.NoError(t, err)
	source, err := builtinplugins.Source("lecapi")
	require.NoError(t, err)
	source = strings.Replace(source, `/*@model-config*/{"version":"","tables":{}}`, "/*@model-config*/"+string(book), 1)
	synced, err := jsplugin.NewRegistry().RegisterFactory(source, jsplugin.Options{Key: "lecapi"})
	require.NoError(t, err)
	const public = "ll-seedance-2-0-fast"
	image := []any{"https://media.example/ref.png"}
	video := []any{"https://media.example/ref.mp4"}
	for _, body := range []map[string]any{{"prompt": "boat"}, {"prompt": "boat", "images": image}, {"prompt": "boat", "videos": video}} {
		request := lecAPIHook(t, synced, "buildSubmitRequest", lecAPIContext(public, body))
		assert.NotContains(t, request["body"], "task_mode")
	}
	for _, mode := range []string{"edit", "extend"} {
		input := map[string]any{"prompt": "boat", "task_mode": mode, "videos": video}
		request := lecAPIHook(t, synced, "buildSubmitRequest", lecAPIContext(public, input))
		assert.Equal(t, mode, request["body"].(map[string]any)["task_mode"])
		input["metadata"] = map[string]any{"images": image}
		_, err := synced.Engine.Call(t.Context(), "extractUsage", lecAPIContext(public, input))
		require.ErrorContains(t, err, "exactly 1 reference video")
	}
}

func TestLecAPICurrentVideoModelsExposePricingAndRequestContracts(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, tc := range []struct {
		model, upstream string
		body            map[string]any
		price           float64
	}{
		{"am-minimax-h3-official", "lec-am-minimax-h3-official", map[string]any{"prompt": "boat"}, 1.6},
		{"am-minimax-h3-official", "lec-am-minimax-h3-official", map[string]any{"prompt": "boat", "duration": 15, "resolution": "1440p", "first_frame": "https://media.example/first.png", "last_frame": "https://media.example/last.png"}, 1.6},
		{"ap-minimax-h3", "lec-ap-minimax-h3", map[string]any{"prompt": "boat"}, 0.9},
		{"ll-seedance-2-0-fast", "lec-ll-qn-2-0-fast", map[string]any{"prompt": "boat", "duration": 5, "resolution": "720p"}, 0.9},
		{"ll-seedance-2-0-fast", "lec-ll-qn-2-0-fast", map[string]any{"prompt": "boat", "duration": 5, "resolution": "720p", "videos": []any{"https://media.example/ref.mp4"}}, 0.9},
		{"ll-seedance-2-0", "lec-ll-qn-2-0", map[string]any{"prompt": "boat", "duration": 5, "resolution": "720p"}, 1.4},
		{"ll-seedance-2-0", "lec-ll-qn-2-0", map[string]any{"prompt": "boat", "duration": 5, "resolution": "720p", "videos": []any{"https://media.example/ref.mp4"}}, 1.4},
		{"mjs-seedance-2-0-full", "lec-mjs-qn-2-0-full", map[string]any{"prompt": "boat", "duration": 5, "resolution": "480p", "aspect_ratio": "4:3"}, 0.55},
		{"mjs-seedance-2-0-full", "lec-mjs-qn-2-0-full", map[string]any{"prompt": "boat", "duration": 5, "resolution": "1080p"}, 1.55},
		{"mf-seedance-2-5-flash-gz", "lec-mf-qn-2-5-flash-gz", map[string]any{"prompt": "boat", "duration": 5, "resolution": "480p"}, 1.15},
		{"ll-seedance-2-5-flash", "lec-ll-qn-2-5-flash", map[string]any{"prompt": "boat", "duration": 5, "resolution": "720p", "videos": []any{"https://media.example/ref.mp4"}}, 1.45},
		{"mf-seedance-2-5-gz", "lec-mf-qn-2-5-gz", map[string]any{"prompt": "boat", "duration": 5, "resolution": "480p"}, 1.45},

		{"mg-seedance-2-5-6", "lec-mg-qn-2-5-6", map[string]any{"prompt": "boat", "duration": 5, "resolution": "720p"}, 1.9},
		{"mf-seedance-2-5-gz", "lec-mf-qn-2-5-gz", map[string]any{"prompt": "boat", "duration": 5, "resolution": "1080p"}, 3.05},
		{"ac-magi-2", "lec-ac-magi-2", map[string]any{"prompt": "boat", "duration": 30, "videos": slices.Repeat([]any{"https://media.example/ref.mp4"}, 5)}, 3.6},
		{"ap-magi-2-12s", "lec-ap-magi-2-12s", map[string]any{"prompt": "boat", "duration": 12}, 1.4},
		{"ap-magi-2-12s", "lec-ap-magi-2-12s", map[string]any{"prompt": "boat", "duration": 4, "videos": []any{"https://media.example/ref.mp4"}}, 1.4},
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
			case "ac-magi-2":
				assert.NotContains(t, body, "resolution")
				assert.Equal(t, "1080p", facts["resolution"])
				assert.Equal(t, tc.body["videos"], body["videos"])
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

			}
			cost, _, err := billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
			require.NoError(t, err)
			assert.InDelta(t, tc.price, cost, 1e-12)
		})
	}
}

func TestLecAPIUsesRenamedMGSeedanceRoute(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	assert.Contains(t, plugin.Meta.Models, "mg-seedance-2-5")
	assert.NotContains(t, plugin.Meta.Models, "mg-qn-2-5")
	assert.NotContains(t, plugin.Meta.Models, "sd25-720p-per-video-5.5")
	defaults, found := plugin.Meta.DefaultsForModel("mg-seedance-2-5")
	require.True(t, found)
	assert.Equal(t, "Seedance 2.5（MG）", defaults.DisplayName)
	assert.Equal(t, "Doubao.Color", defaults.Icon)

	var routes map[string][]string
	require.NoError(t, plugin.Engine.CallInto(t.Context(), &routes, "listConfiguredModelRoutes"))
	assert.Equal(t, []string{"lec-mg-qn-2-5"}, routes["mg-seedance-2-5"])

	ctx := lecAPIContext("mg-seedance-2-5", map[string]any{"prompt": "boat", "duration": 5, "resolution": "720p"})
	request := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)
	assert.Equal(t, "lec-mg-qn-2-5", request["body"].(map[string]any)["model"])
	assert.Empty(t, request["lecapiRouteAlternatives"])
}

func TestLecAPIRoutableUpstreamCatalogModelsAreExposed(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	var routes map[string][]string
	require.NoError(t, plugin.Engine.CallInto(t.Context(), &routes, "listConfiguredModelRoutes"))
	for _, upstream := range []string{
		"lec-ad-indextts-2", "lec-tt-suno-music", "lec-mw-seed-audio-1-5", "lec-gt-seed-audio-1-5", "lec-mf-seed-audio-1-5",
		"lec-ac-image-2", "lec-ac-image-2-5-flare", "lec-ac-image-2-5-sunburst",
		"lec-aj-happywan-preview", "lec-am-gemini-omni-1-2-flash", "lec-am-happywan-hh", "lec-ap-qn-2-5-yz",
		"lec-gt-happywan", "lec-gt-happywan-prime", "lec-gt-qn-2-0-fast-sdj", "lec-gt-qn-2-0-full-sdj", "lec-gt-qn-2-0-mini-sdj",
		"lec-gt-qn-2-5-flash-sdj", "lec-gt-qn-2-5-full-sdj", "lec-gt-wan-3-0", "lec-gt-wan-3-0-prime",
		"lec-hc-qn-2-5-t", "lec-jl-kling-4", "lec-jw-qn-2-5-full", "lec-jw-qn-2-5-flash",
		"lec-kr-image-2-5-flare", "lec-kr-image-2-5-sunburst", "lec-kr-image-2-6-flare", "lec-kr-image-2-6-sunburst",
		"lec-mf-gemini-omni-1-2-flash", "lec-mm-qn-2-5-full", "lec-ms-minimax-h3-image", "lec-mw-happywan-deal",
		"lec-mw-midjourney-8-2", "lec-mw-vidu-q4", "lec-nw-grok-video-1-5", "lec-qora-happywan", "lec-s5-qn-2-0",
		"lec-s5-qn-2-5", "lec-s5-qn-2-5-flash", "lec-tk-qn-2-5", "lec-tk-happywan", "lec-tk-magi-2-official",
		"lec-tk-qn-2-0-fast-official", "lec-tk-qn-2-0-full-official", "lec-tk-qn-2-0-mini-official",
		"lec-tk-qn-2-5-flash-official", "lec-tk-qn-2-5-full-official", "lec-tinysnow-image-2",
		"lec-tinysnow-image-2-5-flare", "lec-tinysnow-image-2-5-sunburst", "lec-tinysnow-image-2-6", "lec-tinysnow-nano-banana-3",
		"lec-ty-happywan", "lec-ty-nano-banana-3", "lec-vg-magi-2", "lec-vp-qn-2-5-301010-49",
		"lec-vp-qn-2-5-flash-lz", "lec-vp-qn-2-5-promo", "lec-vr-qn-2-5", "lec-zy-muse", "lec-zy-qn-2-5-line1",
		"lec-hn-qn-2-0-full-933-720p", "lec-vg-qn-2-5-wd", "lec-mj-qn-2-5-bd-720p",
	} {
		publicModel := strings.ReplaceAll(strings.TrimPrefix(upstream, "lec-"), "-qn-", "-seedance-")
		assert.Contains(t, plugin.Meta.Models, publicModel, "upstream model %s must be listed", upstream)
		assert.Equal(t, []string{upstream}, routes[publicModel], "upstream model %s must route directly", upstream)
		defaults, found := plugin.Meta.DefaultsForModel(publicModel)
		require.True(t, found, "upstream model %s must have display defaults", upstream)
		assert.NotEmpty(t, defaults.BillingExpr, "upstream model %s must be billable", upstream)
	}
}

func TestLecAPINewCatalogModelsSubmitUsingTheirCurrentWireIDs(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, tc := range []struct {
		model, upstream string
		body            map[string]any
	}{
		{"gt-seedance-2-5-full-sdj", "lec-gt-qn-2-5-full-sdj", map[string]any{"prompt": "boat", "duration": 5, "resolution": "720p"}},
		{"gt-wan-3-0", "lec-gt-wan-3-0", map[string]any{"prompt": "boat", "duration": 5, "resolution": "720p"}},
		{"mf-gemini-omni-1-2-flash", "lec-mf-gemini-omni-1-2-flash", map[string]any{"prompt": "boat", "resolution": "720p", "images": []any{"https://media.example/ref.png"}}},
		{"ac-image-2", "lec-ac-image-2", map[string]any{"prompt": "boat", "resolution": "2K", "aspect_ratio": "1:1"}},
		{"mf-gemini-omni-1-2-flash", "lec-mf-gemini-omni-1-2-flash", map[string]any{"prompt": "boat", "images": []any{"https://media.example/ref.png"}}},
	} {
		t.Run(tc.model, func(t *testing.T) {
			ctx := lecAPIContext(tc.model, tc.body)
			request := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)
			assert.Equal(t, tc.upstream, request["body"].(map[string]any)["model"])
			assert.NotEmpty(t, plugin.Meta.ModelDefaults[tc.model].BillingExpr)
		})
	}
	ctx := lecAPIContext("mw-midjourney-8-2", map[string]any{"prompt": "boat"})
	ctx["upstream"] = map[string]any{"kind": "new_api"}
	request := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)
	assert.Equal(t, "https://lec.example/v1/images/tasks", request["url"])
	assert.Equal(t, "mw-midjourney-8-2", request["body"].(map[string]any)["model"])
}

func TestLecAPIMagiEntries(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, id := range []string{"ac-magi-2", "ap-magi-2-12s", "jw-magi-2"} {
		req := lecAPIHook(t, plugin, "buildSubmitRequest", lecAPIContext(id, map[string]any{"prompt": "boat", "duration": 5}))
		assert.Equal(t, "lec-"+id, req["body"].(map[string]any)["model"])
		assert.NotContains(t, req, "lecapiRouteAlternatives")
	}
	_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", lecAPIContext("ap-magi-2-12s", map[string]any{"prompt": "boat", "duration": 13}))
	require.Error(t, err)
}

func TestLecAPIMLWan3FrameInputsAndReferenceVideoLimit(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	const firstFrame = "https://media.example/start.png"
	const lastFrame = "https://media.example/end.png"
	ctx := lecAPIContext("ml-wan-3", map[string]any{"prompt": "boat", "start_image": firstFrame, "end_image": lastFrame})
	request := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)
	assert.Equal(t, firstFrame, request["start_image"])
	assert.Equal(t, lastFrame, request["end_image"])

	_, found := plugin.Meta.DefaultsForModel("ml-wan-3")
	require.True(t, found)

	ctx = lecAPIContext("ml-wan-3", map[string]any{
		"prompt": "boat",
		"videos": []any{"https://media.example/first.mp4", "https://media.example/second.mp4"},
	})
	for _, duration := range []string{"7.4", "8"} {
		probe := jsplugin.WithMediaProber(t.Context(), func(_ context.Context, _ jsplugin.FetchRequest) (jsplugin.FetchResponse, error) {
			return jsplugin.FetchResponse{Status: http.StatusOK, Body: []byte(duration)}, nil
		})
		value, err := plugin.Engine.Call(probe, "buildSubmitRequest", ctx)
		if duration == "8" {
			require.Error(t, err, "over-limit input cannot be sent to an alternative model")
			continue
		}
		require.NoError(t, err)
		submit := value.(map[string]any)
		assert.Equal(t, "lec-ml-wan-3", submit["body"].(map[string]any)["model"])
		assert.NotContains(t, submit, "lecapiRouteAlternatives")
	}
}

func TestLecAPIOpenAIVideoFrameRoles(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	const first, last = "https://media.example/a.png", "https://media.example/b.png"
	for _, name := range []string{"ap-muse-video-720-10s", "am-minimax-h3-official", "ml-wan-3", "ms-minimax-h3"} {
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
				if name == "ms-minimax-h3" {
					want := []any{pair[0]}
					if pair[1] != "" {
						want = append(want, pair[1])
					}
					assert.Equal(t, want, body["images"])
					assert.NotContains(t, body, "mode")
					assert.NotContains(t, body, "first_frame")
					continue
				}
				startKey, endKey := "first_frame", "last_frame"
				if name == "ml-wan-3" {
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
}

func TestLecAPICostPlusPricingUsesFixedFees(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	assert.Equal(t, "1.35.5", plugin.Meta.Version)
	for _, tc := range []struct {
		model string
		body  map[string]any
		want  float64
	}{
		{"mg-seedance-2-5", map[string]any{"prompt": "boat", "duration": 5, "resolution": "720p"}, 4.6},
		{"tt-suno-music", map[string]any{"prompt": "piano"}, 0.55},
		{"ad-indextts-2", map[string]any{"text": "hello", "reference_audio": "https://media.example/voice.mp3"}, 0.065},
		{"mw-seed-audio-1-5", map[string]any{"prompt": "dialogue"}, 1.90},
		{"gt-seed-audio-1-5", map[string]any{"prompt": "12345678", "videos": []string{"https://media.example/v.mp4"}}, 0.35},
		{"gt-seed-audio-1-5", map[string]any{"prompt": "12345678", "scenario": "text-reading", "voice_id": "6954271730848240136"}, 0.10},
		{"mf-seed-audio-1-5", map[string]any{"prompt": "piano", "duration": 0}, 0.7},
		{"mf-seed-audio-1-5", map[string]any{"prompt": "hello", "mode": "voice_text", "audios": []string{"https://media.example/voice.mp3"}}, 0.6},
		{"ap-seedance-2-5-yz", map[string]any{"prompt": "boat", "duration": 5, "resolution": "480p"}, 1.65},
	} {
		t.Run(tc.model, func(t *testing.T) {
			ctx := lecAPIContext(tc.model, tc.body)
			facts := lecAPIHook(t, plugin, "extractUsage", ctx)
			defaults, found := plugin.Meta.DefaultsForModel(tc.model)
			require.True(t, found)
			cost, _, err := billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
			require.NoError(t, err)
			assert.InDelta(t, tc.want, cost, 1e-12)
		})
	}
}

func TestLecAPIMillionTokenFeeAddsOnePerMillionTokens(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	defaults, found := plugin.Meta.DefaultsForModel("ap-seedance-2-5-ot")
	require.True(t, found)
	cost, _, err := billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: map[string]any{
		"tokens": 1000000, "resolution": "720p", "video_input": "none", "requests": 1, "seconds": 0,
	}})
	require.NoError(t, err)
	assert.InDelta(t, 37.96, cost, 1e-12)
}

func TestLecAPIImageResolutionPricingDoesNotChangeProvider(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, tc := range []struct {
		size  string
		price float64
	}{{"1K", 0.03}, {"2K", 0.04}, {"4K", 0.06}} {
		ctx := lecAPIContext("nw-image-2", map[string]any{"prompt": "boat", "resolution": tc.size})
		request := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)
		assert.Equal(t, "lec-nw-image-2", request["body"].(map[string]any)["model"])
		assert.NotContains(t, request, "lecapiImageAlternatives")
		facts := lecAPIHook(t, plugin, "extractUsage", ctx)
		cost, _, err := billingexpr.RunExprWithRequest(plugin.Meta.ModelDefaults["nw-image-2"].BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
		require.NoError(t, err)
		assert.InDelta(t, tc.price, cost, 1e-12)
	}

	ctx := lecAPIContext("s9-image-2", map[string]any{"prompt": "boat", "n": 3})
	facts := lecAPIHook(t, plugin, "extractUsage", ctx)
	assert.Equal(t, float64(3), facts["image_count"])
	defaults := plugin.Meta.ModelDefaults["s9-image-2"]
	cost, _, err := billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
	require.NoError(t, err)
	assert.InDelta(t, 0.04, cost, 1e-12, "the image unit fee is charged once for the generation request")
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
	first := artifacts.([]any)[0].(map[string]any)
	assert.Equal(t, "image-b64-1", first["key"])
	for index, expected := range []string{"data:image/png;base64,aW1hZ2U=", "https://cdn.example/second.png"} {
		ctx["artifactKey"] = []string{"image-b64-1", "image-1"}[index]
		descriptor := lecAPIHook(t, plugin, "buildContentRequest", ctx)
		assert.Equal(t, expected, descriptor["url"])
		assert.Equal(t, true, descriptor["credentialless"])
		assert.NotContains(t, descriptor, "headers")
	}
}

func TestLecAPIImageBatchUsesEachResultsOwnExpiry(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	ctx := lecAPIContext("ty-seedream-5-pro", nil)
	ctx["upstreamTaskId"], ctx["artifactKey"] = "upstream-id", "image-2"
	ctx["state"] = gin.H{"kind": "image", "queryable": true}
	second := fmt.Sprintf("https://cdn.example/b.png?exp=%d&sig=test", time.Now().Unix()+900)
	ctx["data"] = gin.H{"id": "upstream-id", "status": "completed", "data": []any{
		gin.H{"url": "https://cdn.example/expired.png?expires=1700000000"},
		gin.H{"url": second},
	}}
	request := lecAPIHook(t, plugin, "buildContentRequest", ctx)
	assert.Equal(t, second, request["url"])
	assert.True(t, request["credentialless"].(bool))
}

func TestLecAPIGroupedImageResults(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	ctx := lecAPIContext("s9-image-2", nil)
	const first, second, last = "https://cdn.example/first.png", "https://cdn.example/second.png", "https://cdn.example/last.png"
	for _, tc := range []struct {
		name string
		body gin.H
	}{
		{"grouped with individual results", gin.H{"data": []any{
			gin.H{"image_url": []any{first, "caption", gin.H{"url": second}}},
			gin.H{"url": last},
		}}},
		{"grouped URL field", gin.H{"data": gin.H{"url": []any{first, second, last}}}},
		{"nested image objects", gin.H{"data": gin.H{"images": []any{
			gin.H{"image_url": gin.H{"url": first}}, gin.H{"image_url": second},
			gin.H{"revised_prompt": "caption"}, gin.H{"url": last},
		}}}},
		{"image URL list", gin.H{"image_urls": []any{first, second, last}, "input": gin.H{"images": []any{"https://cdn.example/ref.png"}}}},
		{"standard data takes priority", gin.H{"data": []any{first, second, last}, "images": []any{last}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			result := lecAPIHook(t, plugin, "parseSubmitResponse", ctx, gin.H{"body": tc.body})
			require.Equal(t, "SUCCESS", result["immediate"].(map[string]any)["status"])
			task := gin.H{"action": "imagine", "status": "SUCCESS", "data": result["taskData"], "state": result["state"]}
			var artifacts []struct{ Key string }
			require.NoError(t, plugin.Engine.CallInto(t.Context(), &artifacts, "listArtifacts", task))
			require.Len(t, artifacts, 3)
			rendered, err := plugin.Engine.CallPath(t.Context(), "protocols", []string{"openai_image", "render"}, gin.H{}, task)
			require.NoError(t, err)
			require.Equal(t, []any{map[string]any{"url": first}, map[string]any{"url": second}, map[string]any{"url": last}}, rendered.(map[string]any)["data"])
			for i, want := range []string{first, second, last} {
				request := lecAPIContext("s9-image-2", nil)
				request["artifactKey"], request["data"], request["state"] = artifacts[i].Key, task["data"], task["state"]
				assert.Equal(t, want, lecAPIHook(t, plugin, "buildContentRequest", request)["url"])
			}
			facts := lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, gin.H{"status": "SUCCESS"}, tc.body)
			assert.Equal(t, float64(3), facts["image_count"])
		})
	}
	t.Run("inline group keeps the original order and ignores empty entries", func(t *testing.T) {
		body := gin.H{"data": gin.H{"b64_json": []any{"YQ==", nil, "", "Yg=="}}}
		result := lecAPIHook(t, plugin, "parseSubmitResponse", ctx, gin.H{"body": body})
		task := gin.H{"action": "imagine", "status": "SUCCESS", "data": result["taskData"], "state": result["state"]}
		var artifacts []struct{ Key string }
		require.NoError(t, plugin.Engine.CallInto(t.Context(), &artifacts, "listArtifacts", task))
		require.Len(t, artifacts, 2)
		for i, encoded := range []string{"YQ==", "Yg=="} {
			request := lecAPIContext("s9-image-2", nil)
			request["artifactKey"], request["data"], request["state"] = artifacts[i].Key, task["data"], task["state"]
			assert.Equal(t, "data:image/png;base64,"+encoded, lecAPIHook(t, plugin, "buildContentRequest", request)["url"])
		}
		facts := lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, gin.H{"status": "SUCCESS"}, body)
		assert.Equal(t, float64(2), facts["image_count"])
	})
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
		assert.NotContains(t, defaults.DisplayName, "元渠道", modelName)
		// Retail offers with the same model and resolution share a title.
		if !strings.HasPrefix(modelName, "sd2") || !strings.Contains(modelName, "-per-video-") {
			assert.NotContains(t, displayNames, defaults.DisplayName, "duplicate public title for %s", modelName)
			displayNames[defaults.DisplayName] = struct{}{}
		}
		if defaults.BillingExpr != "" {
			priced++
		}
		for _, description := range defaults.Description {
			assert.NotContains(t, description, "lec-")
		}
	}
	assert.Equal(t, len(plugin.Meta.Models), priced)
	usage, _ := plugin.Meta.UsageForModel("ap-seedance-2-5-yz")
	assert.Equal(t, "Reference video input unit price", usage["reference_seconds"].Description["en"])
	assert.Equal(t, "参考视频输入单价", usage["reference_seconds"].Description["zh"])
	assert.Equal(t, "Wan 3.0 · ML", plugin.Meta.ModelDefaults["ml-wan-3"].DisplayName)
	for _, name := range []string{"59-seedance-2-0-fast", "mj-seedance-2-5-fd-720p", "gt-seedance-2-0-full", "ap-seedance-2-0-ot", "wan-3-0-per-request", "sd25-720p-per-video-4"} {
		assert.NotContains(t, plugin.Meta.Models, name)
		assert.NotContains(t, plugin.Meta.ModelDefaults, name)
		_, bound := registry.Generation().LookupEndpoint("POST", "/v1/videos", name)
		assert.False(t, bound, name)
		for _, hook := range []string{"buildSubmitRequest", "extractUsage"} {
			_, err := plugin.Engine.Call(t.Context(), hook, lecAPIContext(name, map[string]any{"prompt": "boat"}))
			require.Error(t, err, name)
		}
		_, err := plugin.Engine.CallPath(t.Context(), "protocols", []string{"openai_video", "decodeRequest"}, map[string]any{
			"body": map[string]any{"kind": "json", "value": map[string]any{"model": name, "prompt": "boat"}},
		})
		require.Error(t, err, name)
		query := lecAPIContext(name, nil)
		query["taskId"] = "historical/id"
		assert.Equal(t, "https://lec.example/v1/videos/historical%2Fid", lecAPIHook(t, plugin, "buildQueryRequest", query)["url"])
	}
	for _, tc := range []struct{ name, vendor string }{
		{"ml-wan-3", "Wan"}, {"ms-minimax-h3", "Minimax"}, {"s9-image-2", "OpenAI"},
		{"ac-seedream-5-0-lite", "ByteDance"}, {"ll-seedance-2-0", "ByteDance"},
		{"nw-nano-banana-2-1", "Google"}, {"sl-midjourney", "Midjourney"},
	} {
		assert.Equal(t, tc.vendor, plugin.Meta.ModelDefaults[tc.name].Vendor, tc.name)
	}
	schema, _ := plugin.Meta.UsageForModel("ml-wan-3")
	assert.ElementsMatch(t, []string{"480p", "720p", "1080p"}, schema["resolution"].Enum)
	for _, name := range []string{"nw-nano-banana-2-1", "tinysnow-banana-3"} {
		facts := lecAPIHook(t, plugin, "extractUsage", lecAPIContext(name, map[string]any{"prompt": "boat"}))
		schema, _ := plugin.Meta.UsageForModel(name)
		assert.Contains(t, schema["resolution"].Enum, facts["resolution"], "omitting an optional resolution must remain valid for %s", name)
	}
	for _, name := range []string{
		"mg-seedance-2-5", "ll-seedance-2-0-fast", "mw-vidu-q4-nopeak", "ml-wan-3", "gt-wan-3-0-prime",
	} {
		assert.Contains(t, plugin.Meta.Models, name)
		binding, found := registry.Generation().LookupEndpoint("POST", "/v1/videos", name)
		require.True(t, found, name)
		assert.Equal(t, "lecapi", binding.Plugin.Meta.Key)
		_, bound := registry.Generation().LookupEndpoint("POST", "/v1/images/generations", name)
		assert.False(t, bound, name)
	}

	for _, spelling := range []string{"ML-WAN-3", "ml-wan-3"} {
		canonical, found := registry.Generation().CanonicalModel(spelling)
		require.True(t, found)
		assert.Equal(t, "ml-wan-3", canonical)
		binding, found := registry.Generation().LookupEndpoint("POST", "/v1/videos", canonical)
		require.True(t, found)
		assert.Equal(t, "lecapi", binding.Plugin.Meta.Key)
	}
	audio, found := registry.Generation().LookupDeclaredRoute("POST", "/v1/audios")
	require.True(t, found)
	for _, id := range plugin.Meta.Models {
		if slices.Contains(plugin.Meta.ModelDefaults[id].Tags, "audio-generation") {
			assert.Contains(t, audio.Route.Models, id)
			for _, path := range []string{"/v1/videos", "/v1/images/generations"} {
				_, bound := registry.Generation().LookupEndpoint("POST", path, id)
				assert.False(t, bound, id)
			}
			continue
		}
		assert.NotContains(t, audio.Route.Models, id)
		path, protocol := "/v1/videos", "openai_video"
		if len(plugin.Meta.ModelDefaults[id].ImageSpecs) > 0 {
			path, protocol = "/v1/images/generations", "openai_image"
		}
		binding, found := registry.Generation().LookupEndpoint("POST", path, id)
		require.True(t, found, id)
		assert.Equal(t, protocol, binding.Protocol, id)
	}
	for _, tc := range []struct{ model, path, protocol string }{
		{"s9-image-2", "/v1/images/generations", "openai_image"},
		{"s9-image-2-5", "/v1/images/generations", "openai_image"},
		{"ty-seedream-5-pro", "/v1/images/generations", "openai_image"},
		{"ty-seedream-5-5", "/v1/images/generations", "openai_image"},
		{"ll-seedance-2-0", "/v1/videos", "openai_video"},
		{"c1-seedance-2-5-3010", "/v1/videos", "openai_video"},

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
		{"am-minimax-h3-official", "lec-am-minimax-h3-official"},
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
	value, err := plugin.Engine.CallPath(t.Context(), "protocols", []string{"openai_video", "render"}, map[string]any{}, map[string]any{"task_id": "task_public", "status": "SUCCESS", "data": data})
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
	ctx := lecAPIContext("ml-wan-3", map[string]any{"prompt": "A red boat", "metadata": map[string]any{"duration": 7, "resolution": "1080p"}})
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
	assert.Equal(t, "https://lec.example/v1/videos", lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["url"])
	// The host can return a completed receipt with the download URL available
	// only on the following query.
	receipt := lecAPIHook(t, plugin, "parseSubmitResponse", ctx, gin.H{"body": gin.H{"id": "task_video", "object": "video", "status": "completed"}})
	assert.Equal(t, "task_video", receipt["taskId"])
	assert.NotContains(t, receipt, "immediate")
	for _, invalid := range []map[string]any{
		{"duration": -1}, {"duration": 31}, {"duration": 5.5}, {"n": 2}, {"parameters": map[string]any{"duration": 9000000000000000000}},
		{"extra": map[string]any{"parameters": map[string]any{"n": 128}}}, {"videos": []any{"http://media.example/ref.mp4"}},
	} {
		request := maps.Clone(invalid)
		request["prompt"] = "A red boat"
		for _, hook := range []string{"buildSubmitRequest", "extractUsage"} {
			_, err := plugin.Engine.Call(t.Context(), hook, lecAPIContext("ml-wan-3", request))
			require.Error(t, err, "%s must validate all parameter containers: %v", hook, invalid)
		}
	}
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
			ctx := lecAPIContext("s9-image-2-5", map[string]any{"prompt": "boat", "size": tc.size, "resolution": "4k", "quality": "high", "n": 2})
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
	for _, name := range []string{"s9-image-2", "s9-image-2-5"} {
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
		{"s9-image-2", "4k", "4K"}, {"s9-image-2", "1536x1024", "1K"},
		{"s9-image-2-5", "3840x2160", "4K"}, {"ac-seedream-5-0-pro", "1920x1080", "2K"},
		{"ml-wan-3", "1080p", "1080p"},
	} {
		request := map[string]any{"prompt": "boat", "size": tc.size}
		if tc.model == "s9-image-2-5" || tc.model == "ac-seedream-5-0-pro" {
			request["resolution"] = strings.ToLower(tc.resolution)
		}
		ctx := lecAPIContext(tc.model, request)
		body := lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["body"].(map[string]any)
		assert.Equal(t, tc.resolution, body["resolution"], "%s must retain its resolution rules", tc.model)
		assert.Equal(t, tc.resolution, lecAPIHook(t, plugin, "extractUsage", ctx)["resolution"])
		if tc.model == "s9-image-2-5" || tc.model == "ac-seedream-5-0-pro" {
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
			_, err := plugin.Engine.Call(t.Context(), hook, lecAPIContext("s9-image-2", request))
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
		{"s9-image-2", map[string]any{"prompt": "boat", "n": 11}},
		{"s9-image-2-5", map[string]any{"prompt": "boat", "metadata": map[string]any{"n": 11}}},
		{"ap-muse-video-720-10s", map[string]any{"prompt": "boat", "duration": 5}},
		{"seedance-2-0-01", map[string]any{"prompt": "boat", "images": []any{"https://media.example/source.png"}, "duration": 16}},
		{"mw-vidu-q4-nopeak", map[string]any{"prompt": "boat"}},
		{"mw-vidu-q4-nopeak", map[string]any{"prompt": "boat", "images": []any{"https://media.example/ref.png"}, "metadata": map[string]any{"duration": 17}}},
		{"seedance-2-0-01", map[string]any{"prompt": "boat", "videos": []any{"https://media.example/ref.mp4"}}},
		{"wan-3-0-per-request", map[string]any{"prompt": "boat", "resolution": "480p", "duration": 31}},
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
	const noVideo = "gt-seedance-2-5-full-sdj"
	specs := plugin.Meta.ModelDefaults[noVideo].VideoSpecs
	require.NotEmpty(t, specs)
	for _, spec := range specs {
		for _, combination := range spec.Combinations {
			assert.Zero(t, combination.Maxima[1], spec.Resolution)
		}
	}
	_, err := plugin.Engine.Call(t.Context(), "buildSubmitRequest", lecAPIContext(noVideo, map[string]any{"prompt": "boat", "video_url": "https://media.example/ref.mp4"}))
	require.ErrorContains(t, err, "not supported")
	for _, tc := range []struct {
		model                  string
		images, videos, audios int
		image                  string
	}{
		{"hn-seedance-2-0-mini-b1-480p", 9, 0, 3, "https://media.example/source.png"},
		{"mg-seedance-2-5", 30, 10, 10, "https://media.example/source.png"},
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
			{"prompt only", map[string]any{}, "imagine", 0, 0.46},
			{"empty references", map[string]any{"images": []any{}}, "imagine", 0, 0.46},
			{"single reference", map[string]any{"images": []any{"https://media.example/a.png"}}, "edits", 1, 0.49},
			{"single image alias", map[string]any{"image": map[string]any{"url": "https://media.example/a.png"}}, "edits", 1, 0.49},
			{"multiple references", map[string]any{"images": []any{"https://media.example/a.png", "https://media.example/b.png"}}, "blend", 2, 0.49},
			{"nested references", map[string]any{"image_url": "https://media.example/a.png", "metadata": map[string]any{"extra": map[string]any{"image_urls": []any{"https://media.example/b.png"}}}}, "blend", 2, 0.49},
			{"explicit imagine", map[string]any{"action": "imagine", "images": []any{"https://media.example/a.png"}}, "imagine", 1, 0.46},
			{"explicit nested edits", map[string]any{"images": []any{"https://media.example/a.png", "https://media.example/b.png"}, "parameters": map[string]any{"action": "edits"}}, "edits", 2, 0.49},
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
				assert.Equal(t, "https://lec.example/v1/images/tasks", chained["url"])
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

func TestLecAPIAudioRequestValidation(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	tts := lecAPIContext("voice-alias", gin.H{
		"text": "欢迎", "reference_audio": "https://example.org/voice.wav",
		"metadata": gin.H{"emo_happy": 0, "emo_random": false},
	})
	tts["upstreamModel"] = "ad-indextts-2"
	assert.Equal(t, map[string]any{"seconds": float64(5)}, lecAPIHook(t, plugin, "extractUsage", tts))
	request := lecAPIHook(t, plugin, "buildSubmitRequest", tts)
	assert.Equal(t, "https://lec.example/v1/audios", request["url"])
	assert.Equal(t, "audio_generation", request["action"])
	body := request["body"].(map[string]any)
	assert.Equal(t, "lec-ad-indextts-2", body["model"])
	assert.Equal(t, float64(0), body["emo_happy"])
	assert.Equal(t, false, body["emo_random"])
	suno := lecAPIContext("tt-suno-music", gin.H{
		"prompt": "rain", "task": "sound", "make_instrumental": false,
		"sound_configs": gin.H{"user_tempo": 100, "user_loop": false},
	})
	suno["upstream"] = gin.H{"kind": "new_api"}
	request = lecAPIHook(t, plugin, "buildSubmitRequest", suno)
	assert.Equal(t, "https://lec.example/v1/audios", request["url"])
	body = request["body"].(map[string]any)
	assert.Equal(t, "tt-suno-music", body["model"])
	assert.Equal(t, false, body["make_instrumental"])
	assert.Equal(t, map[string]any{"user_tempo": float64(100), "user_loop": false}, body["sound_configs"])
	suno["taskId"] = "task_1"
	assert.Equal(t, "https://lec.example/v1/audios/task_1", lecAPIHook(t, plugin, "buildQueryRequest", suno)["url"])

	music := lecAPIContext("mf-seed-audio-1-5", gin.H{"prompt": "piano", "metadata": gin.H{"duration": 0}})
	body = lecAPIHook(t, plugin, "buildSubmitRequest", music)["body"].(map[string]any)
	assert.Equal(t, "music", body["mode"])
	assert.Equal(t, float64(0), body["duration"])
	for _, tc := range []struct {
		model string
		body  gin.H
	}{
		{"ad-indextts-2", gin.H{"text": "x", "reference_audio": "http://example.org/voice.wav"}},
		{"ad-indextts-2", gin.H{"text": "x", "reference_audio": "https://example.org/a.wav", "emo_calm": 1.1}},
		{"ad-indextts-2", gin.H{"text": "x", "reference_audio": "https://example.org/a.wav", "seconds": 1}},
		{"gt-seed-audio-1-5", gin.H{"prompt": "x", "metadata": gin.H{"parameters": gin.H{"duration": 1}}}},
		{"tt-suno-music", gin.H{"prompt": "rain", "task": "sound", "sound_configs": gin.H{"user_tempo": 401}}},
		{"tt-suno-music", gin.H{"prompt": "rain", "extra": gin.H{"batch_size": 2}}},
		{"gt-seed-audio-1-5", gin.H{"prompt": "x", "scenario": "text-reading"}},
		{"gt-seed-audio-1-5", gin.H{"prompt": "x", "images": []string{"https://example.org/i"}, "audios": []string{"https://example.org/a"}}},
		{"mf-seed-audio-1-5", gin.H{"prompt": "x", "mode": "voice_translation"}},
		{"mf-seed-audio-1-5", gin.H{"prompt": "x", "mode": "voice_text", "audios": []string{"https://example.org/a"}, "duration": 121}},
		{"mw-seed-audio-1-5", gin.H{"prompt": "x", "metadata": gin.H{"parameters": gin.H{"seconds": 361}}}},
		{"mw-seed-audio-1-5", gin.H{"prompt": "x", "reference_video_seconds": 1}},
	} {
		for _, hook := range []string{"extractUsage", "buildSubmitRequest"} {
			_, err := plugin.Engine.Call(t.Context(), hook, lecAPIContext(tc.model, tc.body))
			require.Error(t, err, "%s %s %v", tc.model, hook, tc.body)
		}
	}
}

func TestLecAPIAudioTaskLifecycle(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	ctx := lecAPIContext("tt-suno-music", gin.H{"prompt": "rain"})
	submit := lecAPIHook(t, plugin, "parseSubmitResponse", ctx, gin.H{"body": gin.H{"object": "audio", "id": "private-id", "status": "queued"}})
	assert.NotContains(t, submit, "immediate")
	ctx["taskId"], ctx["state"] = submit["taskId"], submit["state"]
	assert.Equal(t, "https://lec.example/v1/audios/private-id", lecAPIHook(t, plugin, "buildQueryRequest", ctx)["url"])
	for _, tc := range []struct {
		input gin.H
		want  string
	}{
		{gin.H{"status": "in_progress"}, "IN_PROGRESS"},
		{gin.H{"status": "completed", "id": "wrong", "url": "https://example.org/a"}, "UNKNOWN"},
		{gin.H{"status": "completed", "data": []gin.H{{"b64_json": "image"}}}, "FAILURE"},
		{gin.H{"status": "completed", "video_url": "https://example.org/video.mp4"}, "FAILURE"},
		{gin.H{"status": "failed"}, "FAILURE"},
	} {
		assert.Equal(t, tc.want, lecAPIHook(t, plugin, "parseTaskResult", ctx, tc.input)["status"])
	}
	data := gin.H{
		"object": "audio", "model": "lec-tt-suno-music", "id": "private-id", "status": "completed",
		"metadata": gin.H{"clips": []gin.H{
			{"title": "First", "url": "https://example.org/private-id/1"},
			{"title": "Second", "url": "https://example.org/private-id/2"},
		}},
	}
	assert.Equal(t, "SUCCESS", lecAPIHook(t, plugin, "parseTaskResult", ctx, data)["status"])
	taskData, err := common.Marshal(data)
	require.NoError(t, err)
	state, err := common.Marshal(submit["state"])
	require.NoError(t, err)
	task := &model.Task{
		TaskID: "task_public", Status: model.TaskStatusSuccess, Action: "audio_generation", Data: taskData,
		Properties:  model.Properties{OriginModelName: "music-alias", UpstreamModelName: "tt-suno-music"},
		PrivateData: model.TaskPrivateData{UpstreamTaskID: "private-id", PluginState: state},
	}
	adaptor := taskplugin.New(plugin)
	adaptor.Init(&relaycommon.RelayInfo{ChannelMeta: &relaycommon.ChannelMeta{ChannelType: constant.ChannelTypeTaskPlugin, ChannelBaseUrl: "https://lec.example", ApiKey: "test-key"}})
	artifacts, err := adaptor.ListArtifacts(task)
	require.NoError(t, err)
	require.Len(t, artifacts, 2)
	links := gin.H{}
	for i, artifact := range artifacts {
		assert.Equal(t, "audio", artifact.Type)
		assert.Equal(t, "audio/mp4", artifact.MimeType)
		descriptor, err := adaptor.BuildContentRequest(t.Context(), task, artifact.Key, relaychannel.TaskArtifactClientRequest{Method: http.MethodGet})
		require.NoError(t, err)
		assert.Equal(t, fmt.Sprintf("https://lec.example/v1/audios/private-id/content?clip=%d", i+1), descriptor.URL)
		assert.Equal(t, "Bearer test-key", descriptor.Headers["Authorization"])
		links[artifact.Key] = gin.H{"type": "audio", "url": "https://gateway.example/" + artifact.Key}
	}
	view := gin.H{"status": "SUCCESS", "task_id": task.TaskID, "data": data}
	value, err := plugin.Engine.CallPath(t.Context(), "native", []string{"audioTask"}, gin.H{"artifacts": links}, view)
	require.NoError(t, err)
	response, err := common.Marshal(value)
	require.NoError(t, err)
	assert.NotContains(t, string(response), "private-id")
	assert.Contains(t, string(response), "https://gateway.example/audio-2")
	assert.Equal(t, "task_public", value.(map[string]any)["id"])
	assert.Equal(t, "tt-suno-music", value.(map[string]any)["model"])
	receipt, err := plugin.Engine.CallPath(t.Context(), "native", []string{"audioTask"}, gin.H{}, view)
	require.NoError(t, err)
	chained := lecAPIContext("tt-suno-music", nil)
	chained["upstream"] = gin.H{"kind": "new_api"}
	chained["taskId"] = task.TaskID
	parsed := lecAPIHook(t, plugin, "parseSubmitResponse", chained, gin.H{"body": receipt})
	assert.Equal(t, "SUCCESS", parsed["immediate"].(map[string]any)["status"])
	assert.Equal(t, "SUCCESS", lecAPIHook(t, plugin, "parseTaskResult", chained, receipt)["status"])
	for _, tc := range []struct {
		clip      string
		artifacts gin.H
		status    int
		location  string
	}{
		{"2", links, 302, "https://gateway.example/audio-2"},
		{"1", nil, 302, "/v1/tasks/task_public/artifacts/audio-1/content"},
		{"3", links, 400, ""},
	} {
		reply, err := plugin.Engine.CallPath(t.Context(), "native", []string{"audioContent"}, gin.H{"artifacts": tc.artifacts, "query": gin.H{"clip": []string{tc.clip}}}, view)
		require.NoError(t, err)
		assert.EqualValues(t, tc.status, reply.(map[string]any)["__status"])
		if tc.location != "" {
			assert.Equal(t, tc.location, reply.(map[string]any)["__headers"].(map[string]any)["Location"])
		}
	}
}

func TestLecAPIAudioBatchProjectsOnlyReturnedTracks(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	ctx := lecAPIContext("tt-suno-music", nil)
	ctx["taskId"], ctx["upstreamTaskId"] = "vendor-id", "vendor-id"
	ctx["state"] = gin.H{"kind": "audio", "audioModel": "lec-tt-suno-music"}
	ctx["action"], ctx["status"] = "audio_generation", "SUCCESS"
	clips := []any{gin.H{"title": "Intro", "audio_url": "https://cdn.example/one.mp3"}, gin.H{"title": "Second", "audio_url": "https://cdn.example/two.mp3"}, gin.H{"title": "Outro", "url": "https://cdn.example/three.mp3"}}
	for _, count := range []int{1, 3} {
		data := gin.H{"id": "vendor-id", "object": "audio", "model": "lec-tt-suno-music", "status": "completed", "metadata": gin.H{"clips": clips[:count]}}
		ctx["data"] = data
		require.Equal(t, "SUCCESS", lecAPIHook(t, plugin, "parseTaskResult", ctx, data)["status"])
		artifacts, err := plugin.Engine.Call(t.Context(), "listArtifacts", ctx)
		require.NoError(t, err)
		require.Len(t, artifacts, count)
		links := gin.H{}
		for i, item := range artifacts.([]any) {
			key := fmt.Sprintf("audio-%d", i+1)
			require.Equal(t, key, item.(map[string]any)["key"])
			ctx["artifactKey"] = key
			req := lecAPIHook(t, plugin, "buildContentRequest", ctx)
			assert.Equal(t, fmt.Sprintf("https://lec.example/v1/audios/vendor-id/content?clip=%d", i+1), req["url"])
			links[key] = gin.H{"type": "audio", "url": "https://media.example/" + key}
		}
		view := gin.H{"status": "SUCCESS", "task_id": "task_public", "data": data}
		reply, err := plugin.Engine.CallPath(t.Context(), "native", []string{"audioTask"}, gin.H{"artifacts": links}, view)
		require.NoError(t, err)
		encoded, err := common.Marshal(reply)
		require.NoError(t, err)
		assert.NotContains(t, string(encoded), "cdn.example")
		if count == 1 {
			assert.NotContains(t, string(encoded), "audio-2")
		} else {
			assert.Contains(t, string(encoded), "https://media.example/audio-3")
			assert.Contains(t, string(encoded), "Outro")
		}
	}
}

func TestLecAPISeedAudioVideoEnvelope(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	ctx := lecAPIContext("gt-seed-audio-1-5", nil)
	data := gin.H{"object": "video", "id": "task_private", "model": "lec-gt-seed-audio-1-5", "status": "queued"}
	submit := lecAPIHook(t, plugin, "parseSubmitResponse", ctx, gin.H{"body": data})
	require.NotContains(t, submit, "immediate")
	ctx["taskId"], ctx["state"] = submit["taskId"], submit["state"]
	assert.Equal(t, "https://lec.example/v1/audios/task_private", lecAPIHook(t, plugin, "buildQueryRequest", ctx)["url"])

	view := gin.H{"task_id": "task_public", "status": "SUBMITTED", "data": data}
	receipt, err := plugin.Engine.CallPath(t.Context(), "native", []string{"audioTask"}, gin.H{"body": gin.H{"value": gin.H{"model": ctx["model"]}}}, view)
	require.NoError(t, err)
	assert.Subset(t, receipt, map[string]any{"object": "audio", "id": "task_public", "status": "queued"})

	data["action"], data["status"], data["seconds"] = "audio_generation", "processing", "5"
	progress := lecAPIHook(t, plugin, "parseTaskResult", ctx, data)
	require.Equal(t, "IN_PROGRESS", progress["status"])
	view["status"] = progress["status"]
	pending, err := plugin.Engine.CallPath(t.Context(), "native", []string{"audioTask"}, gin.H{}, view)
	require.NoError(t, err)
	assert.Subset(t, pending, map[string]any{"object": "audio", "id": "task_public", "status": "in_progress"})
	assert.NotContains(t, pending, "url")

	data["status"] = "completed"
	assert.Equal(t, "FAILURE", lecAPIHook(t, plugin, "parseTaskResult", ctx, data)["status"])
	data["url"] = "https://lec.example/v1/audios/task_private/content?signature=private"
	result := lecAPIHook(t, plugin, "parseTaskResult", ctx, data)
	require.Equal(t, "SUCCESS", result["status"])
	assert.Empty(t, lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, result, data), "ignore placeholder video seconds")
	data["billing"] = gin.H{"status": "reserved", "billed_seconds": 5}
	assert.Empty(t, lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, result, data))
	data["billing"] = gin.H{"status": "settled", "billed_seconds": 3601}
	assert.Empty(t, lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, result, data))
	data["billing"] = gin.H{"status": "settled", "billed_seconds": 8}
	assert.Equal(t, map[string]any{"seconds": float64(8)}, lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, result, data))
	data["billing"] = gin.H{"status": "settled", "billed_seconds": 8, "output_seconds": 2.586}
	assert.Equal(t, map[string]any{"seconds": float64(3)}, lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, result, data))
	data["metadata"] = gin.H{"result_available": true, "usage": gin.H{"output_audio_duration": 2.586094, "seconds": 3}}
	assert.Equal(t, map[string]any{"seconds": float64(3)}, lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, result, data))
	view["status"] = "SUCCESS"
	artifacts, err := plugin.Engine.Call(t.Context(), "listArtifacts", gin.H{"action": "audio_generation", "status": "SUCCESS", "data": data, "state": ctx["state"]})
	require.NoError(t, err)
	require.Len(t, artifacts, 1)
	assert.Equal(t, "audio", artifacts.([]any)[0].(map[string]any)["type"])
	query, err := plugin.Engine.CallPath(t.Context(), "native", []string{"audioTask"}, gin.H{}, view)
	require.NoError(t, err)
	const content = "/v1/tasks/task_public/artifacts/audio-1/content"
	assert.Subset(t, query, map[string]any{"object": "audio", "model": ctx["model"], "status": "completed", "duration": 2.586094, "url": content})
	assert.NotContains(t, fmt.Sprint(query), "private")
	redirect, err := plugin.Engine.CallPath(t.Context(), "native", []string{"audioContent"}, gin.H{}, view)
	require.NoError(t, err)
	assert.Equal(t, content, redirect.(map[string]any)["__headers"].(map[string]any)["Location"])

	for _, other := range []gin.H{
		{"object": "video", "model": "lec-mg-qn-2-5", "action": "video_generation"},
		{"object": "video", "model": "lec-gt-seed-audio-1-5", "action": "video_generation"},
		{"object": "video", "model": "lec-mg-qn-2-5", "action": "audio_generation"},
		{"object": "video"},
		{"object": "image", "action": "audio_generation"},
	} {
		other["status"], other["url"] = "completed", "https://lec.example/movie.mp4"
		assert.Equal(t, "FAILURE", lecAPIHook(t, plugin, "parseTaskResult", ctx, other)["status"])
		view["data"] = other
		for _, render := range []string{"audioTask", "audioContent"} {
			reply, err := plugin.Engine.CallPath(t.Context(), "native", []string{render}, gin.H{}, view)
			require.NoError(t, err)
			assert.EqualValues(t, 404, reply.(map[string]any)["__status"])
		}
	}
}

func TestLecAPIAudioSettlementPreservesReservedTiers(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	result := gin.H{"status": "SUCCESS"}
	for _, tc := range []struct {
		model    string
		duration any
		want     map[string]any
	}{
		{"ad-indextts-2", 1.25, map[string]any{"seconds": float64(4)}},
		{"gt-seed-audio-1-5", "5.2", map[string]any{"seconds": float64(6)}},
		{"gt-seed-audio-1-5", 0, map[string]any{}},
		{"gt-seed-audio-1-5", 3600.1, map[string]any{}},
		{"gt-seed-audio-1-5", true, map[string]any{}},
		{"tt-suno-music", 65, map[string]any{}},
		{"mw-seed-audio-1-5", 6, map[string]any{}},
	} {
		response := gin.H{"metadata": gin.H{"duration": tc.duration}, "video_input": "none", "reference_seconds": 0}
		assert.Equal(t, tc.want, lecAPIHook(t, plugin, "extractUsageOnComplete", lecAPIContext(tc.model, nil), result, response))
	}
}

func TestLecAPIImageSettlementCountsPayloads(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	ctx := lecAPIContext("s9-image-2", map[string]any{"prompt": "boat", "n": 3})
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
	for _, name := range []string{"ty-seedream-5-pro", "ty-seedream-5-5"} {
		ctx := lecAPIContext(name, map[string]any{"prompt": "boat"})
		parsed := lecAPIHook(t, plugin, "parseSubmitResponse", ctx, map[string]any{"body": map[string]any{"id": "seedream-job", "status": "queued"}})
		assert.Equal(t, "seedream-job", parsed["taskId"])
		assert.Equal(t, true, parsed["state"].(map[string]any)["queryable"])
		assert.NotContains(t, parsed, "immediate")
		ctx["upstream"] = map[string]any{"kind": "new_api"}
		assert.Equal(t, "https://lec.example/v1/images/tasks", lecAPIHook(t, plugin, "buildSubmitRequest", ctx)["url"])
		ctx["taskId"] = parsed["taskId"]
		assert.Equal(t, "https://lec.example/v1/images/tasks/seedream-job", lecAPIHook(t, plugin, "buildQueryRequest", ctx)["url"])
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
		assert.Equal(t, "https://lec.example/v1/images/tasks/seedream-job", request.URL)
		return jsplugin.FetchResponse{Status: 200, Body: []byte(`{"object":"image.task","id":"seedream-job","status":"completed","data":[{"url":"https://media.example/refreshed-seedream.png"}]}`)}, nil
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
		{"ml-wan-3", 31}, {"ml-wan-3", 5.5}, {"ms-minimax-h3", 31}, {"mf-video-upscale", 2},
		{"59-seedance-2-0-fast", 12}, {"mj-seedance-2-5-fd-720p", 6}, {"gt-seedance-2-0-full", -1},
	} {
		facts := lecAPIHook(t, plugin, "extractUsageOnComplete", lecAPIContext(tc.model, nil), map[string]any{"status": "SUCCESS"}, map[string]any{"seconds": tc.seconds})
		assert.Empty(t, facts, "invalid or output-dependent source usage must retain the reserved facts: %s", tc.model)
	}
	ctx := lecAPIContext("mg-seedance-2-5", nil)

	result := map[string]any{"status": "SUCCESS"}
	assert.Empty(t, lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, result, map[string]any{"seconds": 4}))
	assert.Equal(t, float64(5), lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, result, map[string]any{"seconds": 5})["seconds"])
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
	assert.Equal(t, "https://lec.example/v1/videos/upstream%2Fid", lecAPIHook(t, plugin, "buildQueryRequest", ctx)["url"])
	for _, name := range []string{"hc-seedance-2-5-3010", "vg-seedance-2-0-full-933", "vg-seedance-2-0-mini-cc", "vg-seedance-2-5-pa"} {
		ctx["model"], ctx["upstreamModel"] = "historical-video-alias", "lec-"+name
		assert.Equal(t, "https://lec.example/v1/videos/upstream%2Fid", lecAPIHook(t, plugin, "buildQueryRequest", ctx)["url"])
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

		{"mw-vidu-q4-nopeak", map[string]any{"prompt": "boat", "resolution": "480p", "images": []any{"https://media.example/ref.png"}}, 0.8},
		{"mw-vidu-q4-nopeak", map[string]any{"prompt": "boat", "images": []any{"https://media.example/ref.png"}}, 1},
		{"mw-vidu-q4-nopeak", map[string]any{"prompt": "boat", "resolution": "1080p", "images": []any{"https://media.example/ref.png"}}, 1.2},

		{"s9-image-2", map[string]any{"prompt": "boat", "n": 3}, 0.04},
		{"s9-image-2", map[string]any{"prompt": "boat", "n": 3, "resolution": "4K", "quality": "high"}, 0.04},
		{"s9-image-2-5", map[string]any{"prompt": "boat", "size": "3840x2160", "resolution": "4k"}, 0.04},
		{"s9-image-2-5", map[string]any{"prompt": "boat", "size": "3840x2160"}, 0.04},
		{"s9-image-2", map[string]any{"prompt": "boat", "size": "1920x1080", "resolution": "2k", "quality": "high"}, 0.04},
		{"ms-minimax-h3", map[string]any{"prompt": "boat", "duration": 16, "resolution": "480p"}, 2.4},
		{"ms-minimax-h3", map[string]any{"prompt": "boat", "duration": 16, "resolution": "768P"}, 3.36},
		{"ap-muse-video-720-10s", map[string]any{"prompt": "boat"}, 0.6},
		{"image-2", map[string]any{"prompt": "boat"}, 0.11},

		{"minimax-h3-768p", map[string]any{"prompt": "boat", "duration": 15}, 1.05},

		{"ty-seedream-5-5", map[string]any{"prompt": "boat", "resolution": "2K"}, 0.14},

		{"ac-seedream-5-0-pro", map[string]any{"prompt": "boat", "resolution": "2K"}, 0.16},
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

func TestLecAPIRetiredTokenVideoSettlesHistoricalUsage(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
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

func TestLecAPIGatewayRepliesRoundTripAsyncImages(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	const modelName = "ty-seedream-5-pro"
	ctx := lecAPIContext(modelName, map[string]any{"prompt": "boat"})
	upstream := map[string]any{"id": "task_public", "object": "image.task", "status": "completed", "data": []any{map[string]any{"url": "https://media.example/a.png"}}}
	ctx["taskId"] = "task_public"
	result := lecAPIHook(t, plugin, "parseTaskResult", ctx, upstream)
	assert.Equal(t, "SUCCESS", result["status"])
	parsed := lecAPIHook(t, plugin, "parseSubmitResponse", ctx, map[string]any{"body": upstream})
	assert.Equal(t, "task_public", parsed["taskId"])
	assert.Equal(t, "SUCCESS", parsed["immediate"].(map[string]any)["status"])
	assert.Equal(t, float64(1), lecAPIHook(t, plugin, "extractUsageOnComplete", ctx, result, upstream)["image_count"])
	images, err := plugin.Engine.CallPath(t.Context(), "protocols", []string{"openai_image", "render"}, map[string]any{}, map[string]any{"data": upstream})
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
		{"gateway image", "ty-seedream-5-pro", "image-1", "/v1/images/tasks/upstream-id", `{"id":"upstream-id","object":"image.task","status":"completed","data":[{"url":"https://cdn.example/fresh.png"}]}`, constant.ChannelTypeNewAPI},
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
	t.Run("audio with video reference", func(t *testing.T) {
		const name = "mw-seed-audio-1-5"
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		c.Request = httptest.NewRequest(http.MethodPost, "/v1/audios", nil)
		c.Set("task_request", gin.H{"prompt": "narration", "metadata": gin.H{"videos": []string{server.URL + "/first.mp4"}}})
		info := &relaycommon.RelayInfo{TaskRelayInfo: &relaycommon.TaskRelayInfo{}, OriginModelName: name, ChannelMeta: &relaycommon.ChannelMeta{UpstreamModelName: name, ApiKey: "test-key", ChannelBaseUrl: "https://lec.example"}}
		adaptor := taskplugin.New(plugin)
		adaptor.Init(info)
		facts, err := adaptor.ExtractUsageFactsValidated(c, info)
		require.NoError(t, err)
		assert.EqualValues(t, 1, facts["requests"])
		assert.Equal(t, 3.5, facts["reference_seconds"])
		assert.NotContains(t, facts, "seconds")
		cost, _, err := billingexpr.RunExprWithRequest(plugin.Meta.ModelDefaults[name].BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
		require.NoError(t, err)
		assert.InDelta(t, 1.90+0.07*3.5, cost, 1e-12)
	})
	for _, tc := range []struct {
		model string
		price float64
	}{
		{"aj-wan-3-0", 0.33}, {"aj-wan-3-0-prime", 0.51},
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

	t.Run("Video upscaling", func(t *testing.T) {
		const name = "mf-video-upscale"
		defaults, ok := plugin.Meta.DefaultsForModel(name)
		require.True(t, ok)
		for _, tc := range []struct {
			params                map[string]any
			tier, resolution, fps string
			price                 float64
		}{
			{nil, "fast", "720p", "30", 0.0152},
			{map[string]any{"tier": "standard", "resolution": "6K", "fps": 60}, "standard", "6k", "60", 0.5878},
			{map[string]any{"tier": "generative", "resolution": "4k", "fps": 120}, "generative", "4k", "120", 1.7878},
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

func TestLecAPIDirectSubmissionDoesNotFailOver(t *testing.T) {
	plugin := loadLecAPIPlugin(t)
	for _, id := range []string{"mg-seedance-2-5", "ac-image-2", "gt-wan-3-0"} {
		request := lecAPIHook(t, plugin, "buildSubmitRequest", lecAPIContext(id, map[string]any{"prompt": "boat"}))
		for _, field := range []string{"lecapiRouteAlternatives", "lecapiImageAlternatives", "lecapiDispatch", "lecapiRouteCosts"} {
			assert.NotContains(t, request, field)
		}
		result := lecAPIHook(t, plugin, "parseSubmitResponse", lecAPIContext(id, nil), map[string]any{"body": map[string]any{"id": "failed", "status": "failed", "error": "unavailable"}})
		assert.Equal(t, "FAILURE", result["immediate"].(map[string]any)["status"])
		assert.Empty(t, result["state"])
	}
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
		label, model string
		input        map[string]any
		status       string
		duration     float64
		rate         float64
		billed       int
	}{
		{"short audio refunds the difference", "gt-seed-audio-1-5", gin.H{"prompt": "x"}, "completed", 2.951813, 0.02, 3},
		{"exact audio duration", "gt-seed-audio-1-5", gin.H{"prompt": "read"}, "completed", 5, 0.02, 5},
		{"long audio keeps the reference video rate", "gt-seed-audio-1-5", gin.H{"prompt": strings.Repeat("a", 200), "videos": []string{"https://media.example/ref.mp4"}}, "completed", 7.2, 0.07, 8},
		{"speech respects the minimum charge", "ad-indextts-2", gin.H{"text": strings.Repeat("a", 200), "reference_audio": "https://media.example/voice.wav"}, "completed", 1.25, 0.013, 4},
		{"failed audio releases the reservation", "gt-seed-audio-1-5", gin.H{"prompt": "read"}, "failed", 9, 0.02, 0},
	} {
		t.Run(tc.label, func(t *testing.T) {
			reservation := &xogpuReservation{}
			client.Transport = lecAPIFixtureTransport(func(request *http.Request) (*http.Response, error) {
				assert.Equal(t, "https://lecapi-fixture.invalid/v1/audios", request.URL.String())
				assert.Equal(t, common.QuotaRound(5*tc.rate*common.QuotaPerUnit), reservation.held)
				var body map[string]any
				require.NoError(t, common.DecodeJson(request.Body, &body))
				assert.Equal(t, "lec-"+tc.model, body["model"])
				assert.NotContains(t, body, "duration")
				assert.NotContains(t, body, "seconds")
				response, err := common.Marshal(gin.H{
					"id": "vendor-audio", "object": "audio", "status": tc.status, "url": "https://media.example/audio.mp3",
					"metadata": gin.H{"duration": tc.duration},
				})
				require.NoError(t, err)
				return &http.Response{
					StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}},
					Body:    io.NopCloser(bytes.NewReader(response)),
					Request: request,
				}, nil
			})
			c, _ := gin.CreateTestContext(httptest.NewRecorder())
			c.Request = httptest.NewRequest(http.MethodPost, "/v1/audios", nil)
			tc.input["model"] = tc.model
			c.Set("task_request", tc.input)
			c.Set(jsplugin.ContextKeyPinnedPlugin, jsplugin.PinnedPlugin{Plugin: plugin, Generation: jsplugin.DefaultRegistry.Generation()})
			common.SetContextKey(c, constant.ContextKeyChannelType, constant.ChannelTypeTaskPlugin)
			common.SetContextKey(c, constant.ContextKeyChannelBaseUrl, "https://lecapi-fixture.invalid")
			common.SetContextKey(c, constant.ContextKeyChannelKey, "test-key")
			info := &relaycommon.RelayInfo{OriginModelName: tc.model, UserGroup: "default", UsingGroup: "default", Billing: reservation, TaskRelayInfo: &relaycommon.TaskRelayInfo{}}
			result, taskErr := relay.RelayTaskSubmit(c, info)
			require.Nil(t, taskErr, "%+v", taskErr)
			require.NotNil(t, result)
			assert.Equal(t, common.QuotaRound(float64(tc.billed)*tc.rate*common.QuotaPerUnit), result.Quota)
			if tc.input["videos"] != nil {
				assert.Equal(t, "video", info.TieredBillingSnapshot.UsageFacts["video_input"])
			}
		})
	}
	for _, tc := range []struct {
		name      string
		update    bool
		current   bool
		disable   bool
		free      bool
		unitPrice float64
	}{
		{name: "active version", unitPrice: 0.04},
		{name: "updated after pinning", update: true, unitPrice: 0.04},
		{name: "new request after update", update: true, current: true, unitPrice: 0.05},
		{name: "disabled after pinning", disable: true, unitPrice: 0.04},
		{name: "explicit free override after update", update: true, free: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pinned := jsplugin.PinnedPlugin{Plugin: plugin, Generation: jsplugin.DefaultRegistry.Generation()}
			if tc.update {
				updated := strings.Replace(source, `price_per_image: 0.03`, `price_per_image: 0.04`, 1)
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
			c.Set("model_mapping", `{"local-lecapi-alias":"s9-image-2"}`)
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
			assert.Equal(t, common.QuotaRound(tc.unitPrice*common.QuotaPerUnit), reservation.held)
			assert.Equal(t, common.QuotaRound(tc.unitPrice*common.QuotaPerUnit), result.Quota)
			assert.Equal(t, float64(2), info.TieredBillingSnapshot.UsageFacts["image_count"])
			assert.Equal(t, float64(1), info.TieredBillingSnapshot.UsageFacts["requests"])
			assert.Equal(t, "local-lecapi-alias", info.OriginModelName)
		})
	}
	for _, tc := range []struct {
		name, entry, resolution, route string
		price, finalPrice              float64
	}{
		{"720p request", "mg-seedance-2-5", "720p", "lec-mg-qn-2-5", 4.6, 4.6},
		{"480p request", "hn-seedance-2-0-mini-b1-480p", "480p", "lec-hn-qn-2-0-mini-b1-480p", 1.6, 1.6},
		{"1080p with reference video", "aj-wan-3-0", "1080p", "lec-aj-wan-3-0", 6.2, 5.58},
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
				params["images"] = []string{"https://media.example/ref.png"}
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
				if tc.resolution == "1080p" {
					assert.Equal(t, tc.resolution, body["resolution"])
				} else {
					assert.NotContains(t, body, "resolution")
				}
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
			if tc.resolution != "1080p" {
				assert.EqualValues(t, 1, info.TieredBillingSnapshot.UsageFacts["requests"])
			} else {
				assert.Equal(t, tc.resolution, info.TieredBillingSnapshot.UsageFacts["resolution"])
				assert.Equal(t, 4.0, info.TieredBillingSnapshot.UsageFacts["reference_seconds"])
			}
		})
	}

	t.Run("retired token alias cannot reserve or submit", func(t *testing.T) {
		reservation := &xogpuReservation{}
		calls := 0
		client.Transport = lecAPIFixtureTransport(func(*http.Request) (*http.Response, error) {
			calls++
			return nil, fmt.Errorf("retired model reached upstream")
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
		require.NotNil(t, taskErr)
		assert.Equal(t, http.StatusBadRequest, taskErr.StatusCode)
		assert.Nil(t, result)
		assert.Zero(t, calls)
		assert.Zero(t, reservation.held)
	})
}
