package plugins_test

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/billingexpr"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	_ "github.com/QuantumNous/new-api/plugins"
	"github.com/QuantumNous/new-api/relay"
	"github.com/QuantumNous/new-api/relay/channel"
	taskplugin "github.com/QuantumNous/new-api/relay/channel/task/jsplugin"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Exercise the registry, each executing driver and its effective price, including channel model mapping.
func TestMediaVideoRetailRouting(t *testing.T) {
	gen := jsplugin.DefaultRegistry.Generation()
	for _, tc := range []struct {
		key, public, mapped, wire, resolution string
		seconds                               int
		amount                                float64
	}{
		{"miliapi", "sd25-720p-per-video-3", "ak-seedance2.5", "ak-seedance2.5", "720p", 5, 3},
		{"miliapi", "sd25-720p-per-video-3", "", "ak-seedance2.5", "720p", 30, 3},
		{"miliapi", "sd25-720p-per-video-5.5", "BD Seedance2.5", "bd-seedance2.5", "720p", 5, 5.5},
		{"miliapi", "nv-kling4.0", "", "nv-kling4.0", "720p", 5, 1.5},
		{"miliapi", "nv-kling4.0", "", "nv-kling4.0", "1080p", 5, 2},
		{"miliapi", "nv-kling4.0-flash", "", "nv-kling4.0-flash", "720p", 5, 1.02},
		{"ling-light", "sd25-720p-per-video-3", "seedance2.5-LL", "seedance2.5-LL", "720p", 30, 3},
		{"ling-light", "sd25-720p-per-video-3.5", "seedance2.5-LL-XS", "seedance2.5-LL-XS", "720p", 4, 3.5},
		{"ling-light", "sd25-720p-per-video-3.5", "", "seedance2.5-LL-XS", "720p", 5, 3.5},
		{"ling-light", "sd25-720p-per-video-4.5", "seedance2.5-LL-EC", "seedance2.5-LL-EC", "720p", 15, 4.5},
		{"g7zy", "sd25-720p-per-video-4.5", "", "seedance_v2.5", "720p", 15, 4.5},
		{"g7zy", "sd25-720p-per-video-4.5", "seedance-2-5-special", "seedance_v2.5", "720p", 5, 4.5},
		{"g7zy", "sd25-720p-per-video-4.5", "seedance_v2.5_full", "seedance_v2.5_full", "720p", 5, 4.5},
		{"zenveo", "sd25-720p-per-video-3", "", "活动seedanco2.5-720", "720p", 15, 3},
		{"zenveo", "sd25-720p-per-video-3", "活动seedanco2.5-720", "活动seedanco2.5-720", "720p", 5, 3},
		{"zenveo", "sd25-720p-per-video-3", "活动2seadanco2.5-720", "活动2seadanco2.5-720", "720p", 15, 3},
	} {
		t.Run(tc.key+"/"+tc.public+"/"+tc.resolution, func(t *testing.T) {
			p, ok := gen.Get(tc.key)
			require.True(t, ok, "plugin %s", tc.key)
			if rate, pooled := strings.CutPrefix(tc.public, "sd25-720p-per-video-"); pooled {
				assert.Equal(t, "Seedance 2.5 · 720p · "+rate+"元渠道", p.Meta.ModelDefaults[tc.public].DisplayName)
			}
			bindings := gen.LookupEndpointCandidates(http.MethodPost, "/v1/videos", tc.public)
			require.True(t, slices.ContainsFunc(bindings, func(b jsplugin.ProtocolBinding) bool { return b.Plugin == p }), "missing route %s", tc.public)
			input := map[string]any{"model": tc.public, "prompt": "coast at dawn", "seconds": tc.seconds, "resolution": tc.resolution}
			var decoded map[string]any
			require.NoError(t, p.Engine.CallPathInto(t.Context(), &decoded, "protocols", []string{"openai_video", "decodeRequest"}, map[string]any{"model": tc.public, "body": map[string]any{"kind": "json", "value": input}}))
			assert.Equal(t, tc.public, decoded["model"])
			driver := map[string]any{"model": tc.public, "upstreamModel": tc.mapped, "requestBody": decoded["requestBody"], "baseUrl": "https://channel.example/v1/", "apiKey": "fixture", "publicTaskId": "task_public_b"}
			var submit struct {
				URL     string
				Headers map[string]string
				Body    map[string]any
			}
			require.NoError(t, p.Engine.CallInto(t.Context(), &submit, "buildSubmitRequest", driver))
			assert.Equal(t, "https://channel.example/v1/videos", submit.URL)
			assert.Equal(t, "Bearer fixture", submit.Headers["Authorization"])
			assert.NotEmpty(t, submit.Headers["Idempotency-Key"])
			assert.Equal(t, tc.wire, submit.Body["model"])
			if tc.key == "zenveo" {
				// An unpinned channel uses both offers, but rebuilding a submission never changes offers.
				driver["publicTaskId"] = "task_public_a"
				want := tc.mapped
				if want == "" {
					want = "活动2seadanco2.5-720"
				}
				for range 2 {
					require.NoError(t, p.Engine.CallInto(t.Context(), &submit, "buildSubmitRequest", driver))
					assert.Equal(t, want, submit.Body["model"])
				}
			}
			assert.EqualValues(t, tc.seconds, submit.Body["seconds"])
			if tc.key == "zenveo" {
				assert.NotContains(t, submit.Body, "resolution", "this upstream uses the fixed-resolution model ID")
			}
			adaptor := taskplugin.New(p)
			assert.True(t, adaptor.DisableSubmitRetry())
			var facts map[string]any
			require.NoError(t, p.Engine.CallInto(t.Context(), &facts, "extractUsage", driver))
			expr, ok := adaptor.ResolveBillingExpression(tc.public, tc.mapped)
			require.True(t, ok)
			amount, _, err := billingexpr.RunExprWithRequest(expr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
			require.NoError(t, err)
			assert.InDelta(t, tc.amount, amount, 1e-8)
		})
	}
	// These are the IDs a new plugin channel offers in the model picker, not wire aliases.
	for key, public := range map[string][]string{
		"zenveo":     {"sd25-720p-per-video-3"},
		"miliapi":    {"sd25-720p-per-video-3", "sd25-720p-per-video-5.5", "nv-kling4.0", "nv-kling4.0-flash"},
		"ling-light": {"sd25-720p-per-video-3", "sd25-720p-per-video-3.5", "sd25-720p-per-video-4.5"},
		"g7zy":       {"fh-magi2", "vm-magi2", "seedance_v2.0_fast", "sd25-720p-per-video-4.5"},
	} {
		p, ok := gen.Get(key)
		require.True(t, ok)
		assert.ElementsMatch(t, public, p.Meta.Models, key)
	}
	for public, providers := range map[string][]string{
		"sd25-720p-per-video-3":   {"lecapi", "ling-light", "miliapi", "zenveo"},
		"sd25-720p-per-video-3.5": {"ling-light"},
		"sd25-720p-per-video-4":   {"lecapi", "mjapi"},
		"sd25-720p-per-video-4.5": {"g7zy", "lecapi", "ling-light"},
	} {
		var keys []string
		for _, candidate := range gen.LookupEndpointCandidates(http.MethodPost, "/v1/videos", public) {
			keys = append(keys, candidate.Plugin.Meta.Key)
		}
		assert.ElementsMatch(t, providers, keys, public)
	}
}

func TestMediaVideoReferencesAndPriceBoundaries(t *testing.T) {
	const image = "https://cdn.example/image.jpg?signature=retained"
	klingRefs := []map[string]any{{"type": "image", "source": image, "id": "coast"}}
	for _, tc := range []struct {
		key, model string
		fields     map[string]any
		goodField  string
		want       any
	}{
		{"miliapi", "sd25-720p-per-video-3", map[string]any{"images": []string{image}}, "files", []any{map[string]any{"url": image}}},
		{"ling-light", "sd25-720p-per-video-4.5", map[string]any{"images": []string{image}}, "references", []any{map[string]any{"type": "image", "role": "reference", "source": image}}},
		{"zenveo", "sd25-720p-per-video-3", map[string]any{"images": []string{image}}, "images", []any{image}},
		{"miliapi", "nv-kling4.0", map[string]any{"first_frame": image, "last_frame": image + "2"}, "end_image", image + "2"},
		{"miliapi", "nv-kling4.0", map[string]any{"input_reference": image, "end_image": image + "2"}, "start_image", image},
		{"miliapi", "nv-kling4.0", map[string]any{"references": klingRefs}, "images", []any{map[string]any{"url": image, "id": "coast"}}},
	} {
		p, ok := jsplugin.DefaultRegistry.Get(tc.key)
		require.True(t, ok)
		tc.fields["prompt"] = "coast"
		var submit struct{ Body map[string]any }
		require.NoError(t, p.Engine.CallInto(t.Context(), &submit, "buildSubmitRequest", map[string]any{"model": tc.model, "baseUrl": "https://up.example", "publicTaskId": "task_id", "requestBody": tc.fields}))
		assert.Equal(t, tc.want, submit.Body[tc.goodField])
	}
	for _, tc := range []struct {
		key, model, mapped string
		fields             map[string]any
	}{
		{"miliapi", "sd25-720p-per-video-3", "bd-seedance2.5", nil},
		{"miliapi", "sd25-720p-per-video-4", "ak-seedance2.5", nil},
		{"ling-light", "sd25-720p-per-video-3.5", "seedance2.5-LL", nil},
		{"zenveo", "sd25-720p-per-video-4", "活动2seadanco2.5-720", nil},
		{"ling-light", "sd25-720p-per-video-4.5", "seedance2.5-LL-XS", nil},
		{"ling-light", "sd25-720p-per-video-3", "seedance2.5-LL-XS", nil},
		{"ling-light", "sd25-720p-per-video-2.6", "", nil},
		{"ling-light", "sd25-720p-per-video-3.5", "seedance2.5-LL-XXS", nil},
		{"ling-light", "sd25-720p-per-video-4.5", "seedance2.5-LL", nil},
		{"ling-light", "sd25-720p-per-video-3.5", "", map[string]any{"seconds": 3}},
		{"ling-light", "sd25-720p-per-video-3.5", "", map[string]any{"seconds": 31}},
		{"zenveo", "sd25-720p-per-video-3", "新货seadanco2.5-720", nil},
		{"zenveo", "sd25-720p-per-video-3", "SD2.5-720", nil},
		{"zenveo", "sd25-720p-per-video-5", "", nil},
		{"zenveo", "活动seedanco2.5-720", "", nil}, // private mapping target, not a client model
		{"ling-light", "seedance2.5-LL-XS", "", nil},
		{"miliapi", "nv-kling4.0", "", map[string]any{"seconds": 31}},
		{"miliapi", "nv-kling4.0", "", map[string]any{"start_image": image, "references": klingRefs}},
		{"zenveo", "sd25-720p-per-video-3", "", map[string]any{"metadata": map[string]any{"duration": 1000}}},
		{"zenveo", "sd25-720p-per-video-3", "", map[string]any{"seconds": -1}},
		{"zenveo", "sd25-720p-per-video-3", "", map[string]any{"n": 2}},
		{"miliapi", "nv-kling4.0-flash", "", map[string]any{"resolution": "1080p"}},
		{"miliapi", "sd25-720p-per-video-3", "", map[string]any{"seconds": 4, "videos": []string{"https://cdn.example/clip.mp4"}}},
		{"ling-light", "sd25-720p-per-video-3.5", "", map[string]any{"ratio": "auto"}},
	} {
		p, ok := jsplugin.DefaultRegistry.Get(tc.key)
		require.True(t, ok)
		if tc.fields == nil {
			tc.fields = map[string]any{}
		}
		tc.fields["prompt"] = "coast"
		driver := map[string]any{"model": tc.model, "upstreamModel": tc.mapped, "requestBody": tc.fields, "publicTaskId": "task_id", "baseUrl": "https://channel.example"}
		for _, hook := range []string{"buildSubmitRequest", "extractUsage"} {
			_, err := p.Engine.Call(t.Context(), hook, driver)
			require.Error(t, err, "%s %s %s %v", tc.key, tc.model, hook, tc.fields)
		}
	}
}

func TestMediaVideoPollAndContent(t *testing.T) {
	for _, key := range []string{"miliapi", "ling-light", "zenveo"} {
		t.Run(key, func(t *testing.T) {
			p, ok := jsplugin.DefaultRegistry.Get(key)
			require.True(t, ok)
			driver := map[string]any{"baseUrl": "https://channel.example", "apiKey": "fixture", "taskId": "task_vendor"}
			var submit struct {
				TaskID    string
				Immediate map[string]any
			}
			require.NoError(t, p.Engine.CallInto(t.Context(), &submit, "parseSubmitResponse", driver, map[string]any{"statusCode": 200, "body": map[string]any{"id": "task_vendor", "status": "failed"}}))
			assert.Equal(t, "task_vendor", submit.TaskID)
			assert.Equal(t, "FAILURE", submit.Immediate["status"])
			for _, tc := range []struct{ id, status, want string }{{"task_vendor", "in_progress", "IN_PROGRESS"}, {"task_vendor", "completed", "SUCCESS"}, {"other", "completed", "UNKNOWN"}, {"task_vendor", "unrecognized", "UNKNOWN"}} {
				var state struct{ Status string }
				require.NoError(t, p.Engine.CallInto(t.Context(), &state, "parseTaskResult", driver, map[string]any{"id": tc.id, "status": tc.status}))
				assert.Equal(t, tc.want, state.Status)
			}
			var query struct {
				URL, Method string
				Headers     map[string]string
			}
			require.NoError(t, p.Engine.CallInto(t.Context(), &query, "buildQueryRequest", driver))
			assert.Equal(t, "https://channel.example/v1/videos/task_vendor", query.URL)
			driver["upstreamTaskId"] = "task_vendor"
			driver["artifactKey"] = "video"
			driver["clientRequest"] = map[string]any{"method": "HEAD"}
			driver["data"] = map[string]any{"url": "https://elsewhere.example/video"}
			require.NoError(t, p.Engine.CallInto(t.Context(), &query, "buildContentRequest", driver))
			assert.Equal(t, "https://channel.example/v1/videos/task_vendor/content", query.URL)
			assert.Equal(t, "HEAD", query.Method)
			assert.Equal(t, "Bearer fixture", query.Headers["Authorization"])
			_, err := p.Engine.Call(t.Context(), "parseSubmitResponse", driver, map[string]any{"statusCode": 200, "body": map[string]any{"id": ".."}})
			require.Error(t, err)
		})
	}
}

// A request outside the shared contract must be rejected before choosing the provider.
func TestMediaVideoPoolInputLimits(t *testing.T) {
	for _, tc := range []struct {
		pool   string
		keys   []string
		fields map[string]any
	}{
		{"sd25-720p-per-video-3", []string{"lecapi", "miliapi", "ling-light", "zenveo"}, map[string]any{"seconds": 4}},
		{"sd25-720p-per-video-4", []string{"lecapi", "mjapi"}, map[string]any{"seconds": 4}},
		{"sd25-720p-per-video-3", []string{"lecapi", "miliapi", "ling-light", "zenveo"}, map[string]any{"images": slices.Repeat([]string{"https://cdn.example/img.png"}, 30), "videos": []string{"https://cdn.example/v.mp4"}}},
		{"sd25-720p-per-video-4", []string{"lecapi", "mjapi"}, map[string]any{"images": slices.Repeat([]string{"https://cdn.example/img.png"}, 30), "videos": []string{"https://cdn.example/v.mp4"}}},
		{"sd25-720p-per-video-4.5", []string{"g7zy", "lecapi", "ling-light"}, map[string]any{"seconds": 4}},
		{"sd25-720p-per-video-4.5", []string{"g7zy", "lecapi", "ling-light"}, map[string]any{"size": "1920x1080"}},
		{"sd25-720p-per-video-4.5", []string{"g7zy", "lecapi", "ling-light"}, map[string]any{"ratio": "auto"}},
	} {
		tc.fields["prompt"] = "waves"
		for _, key := range tc.keys {
			p, ok := jsplugin.DefaultRegistry.Get(key)
			require.True(t, ok)
			_, err := p.Engine.CallPath(t.Context(), "protocols", []string{"openai_video", "decodeRequest"}, map[string]any{"model": tc.pool, "body": map[string]any{"kind": "json", "value": tc.fields}})
			assert.Error(t, err, "%s %s", tc.pool, key)
		}
	}
	const pool = "sd25-720p-per-video-4.5"
	references := func(count int, extension string) []string {
		urls := make([]string, count)
		for i := range urls {
			urls[i] = fmt.Sprintf("https://cdn.example/ref-%d.%s", i, extension)
		}
		return urls
	}
	images, videos, audios := references(30, "png"), references(6, "mp4"), references(5, "wav")
	for _, key := range []string{"lecapi", "g7zy", "ling-light"} {
		t.Run(pool+"/"+key, func(t *testing.T) {
			p, ok := jsplugin.DefaultRegistry.Get(key)
			require.True(t, ok)
			defaults, ok := p.Meta.DefaultsForModel(pool)
			require.True(t, ok)
			require.Len(t, defaults.VideoSpecs, 1)
			spec := defaults.VideoSpecs[0]
			require.NotNil(t, spec.Controls)
			assert.Equal(t, 10, spec.Controls.MaxAudioVideo)
			var maxMaterials int
			for _, combination := range spec.Combinations {
				maxMaterials = max(maxMaterials, combination.Total)
			}
			assert.Equal(t, 30, maxMaterials)
			for _, tc := range []struct {
				images, videos, audios int
				valid                  bool
			}{
				{29, 0, 1, true}, {30, 0, 1, false},
				{20, 5, 5, true}, {19, 6, 5, false},
			} {
				body := map[string]any{"prompt": "waves", "images": images[:tc.images], "audios": audios[:tc.audios]}
				if tc.videos > 0 {
					body["videos"] = videos[:tc.videos]
				}
				_, decodeErr := p.Engine.CallPath(t.Context(), "protocols", []string{"openai_video", "decodeRequest"}, map[string]any{"model": pool, "body": map[string]any{"kind": "json", "value": body}})
				_, submitErr := p.Engine.Call(t.Context(), "buildSubmitRequest", map[string]any{"model": pool, "requestBody": body, "publicTaskId": "fixture", "baseUrl": "https://channel.example"})
				if tc.valid {
					require.NoError(t, decodeErr)
					require.NoError(t, submitErr)
				} else {
					assert.Error(t, decodeErr)
					assert.Error(t, submitErr)
				}
			}
		})
	}
}

func TestMediaVideoMultipartReferences(t *testing.T) {
	const pool = "sd25-720p-per-video-3"
	const ref = "request_file:input_reference"
	const link = "https://cdn.vendor.example/asset.png"
	files := []map[string]any{{"field": "input_reference", "ref": ref, "filename": "wave.png", "mimeType": "image/png", "size": 20}}
	for _, key := range []string{"miliapi", "zenveo"} {
		t.Run(key, func(t *testing.T) {
			p, ok := jsplugin.DefaultRegistry.Get(key)
			require.True(t, ok)
			var intent struct {
				Action      string
				RequestBody map[string]any
			}
			require.NoError(t, p.Engine.CallPathInto(t.Context(), &intent, "protocols", []string{"openai_video", "decodeRequest"}, map[string]any{"model": pool, "body": map[string]any{"kind": "multipart", "fields": map[string][]string{"prompt": {"sea"}}, "files": files}}))
			assert.NotEqual(t, "text_to_video", intent.Action)
			driver := map[string]any{"model": pool, "requestBody": intent.RequestBody, "files": files, "baseUrl": "https://channel.example/v1/", "apiKey": "fixture", "publicTaskId": "task_id"}
			var facts map[string]any
			require.NoError(t, p.Engine.CallInto(t.Context(), &facts, "extractUsage", driver))
			assert.Equal(t, map[string]any{"requests": float64(1)}, facts)
			var submit struct{ Body map[string]any }
			var uploads int
			ctx := jsplugin.WithFileUploader(t.Context(), func(_ context.Context, r jsplugin.FetchRequest) (jsplugin.FetchResponse, error) {
				uploads++
				assert.Equal(t, "https://channel.example/v1/media", r.URL)
				assert.Equal(t, ref, r.FileRef)
				assert.Equal(t, "Bearer fixture", r.Headers["Authorization"])
				return jsplugin.FetchResponse{Status: 200, Body: []byte(`{"url":"https://cdn.vendor.example/asset.png"}`)}, nil
			})
			require.NoError(t, p.Engine.CallInto(ctx, &submit, "buildSubmitRequest", driver))
			if key == "zenveo" {
				assert.Equal(t, 1, uploads)
				assert.Equal(t, []any{link}, submit.Body["images"])
			} else {
				assert.Zero(t, uploads)
				assert.Equal(t, []any{map[string]any{"name": "wave.png", "data": map[string]any{"__fileRef": ref, "encoding": "base64"}}}, submit.Body["files"])
			}
			driver["requestBody"] = map[string]any{"prompt": "sea", "n": 2}
			_, err := p.Engine.Call(ctx, "buildSubmitRequest", driver)
			require.Error(t, err)
			if key == "zenveo" {
				assert.Equal(t, 1, uploads, "invalid requests must not upload media")
			}
		})
	}
}

// Both upstreams serve the same user and the same request. Swapping their channel
// priorities must change the submitting driver and vendor model, but not the price or defaults.
func TestMediaVideoChannelRouting(t *testing.T) {
	t.Setenv("SQL_DSN", "local")
	t.Setenv("LOG_SQL_DSN", "")
	oldDB, oldPath, oldMaster, oldCache := model.DB, common.SQLitePath, common.IsMasterNode, common.MemoryCacheEnabled
	oldMain, oldLog := common.MainDatabaseType(), common.LogDatabaseType()
	common.SQLitePath, common.IsMasterNode, common.MemoryCacheEnabled = filepath.Join(t.TempDir(), "channels.db"), false, false
	t.Cleanup(func() {
		model.DB, common.SQLitePath, common.IsMasterNode, common.MemoryCacheEnabled = oldDB, oldPath, oldMaster, oldCache
		common.SetDatabaseTypes(oldMain, oldLog)
	})
	require.NoError(t, model.InitDB())
	db, err := model.DB.DB()
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	require.NoError(t, model.DB.AutoMigrate(&model.Channel{}, &model.Ability{}))

	const three = "sd25-720p-per-video-3"
	const four = "sd25-720p-per-video-4"
	const group = "default"
	channels := []struct {
		key, wire, public string
		id                int
	}{{"miliapi", "ak-seedance2.5", three, 101}, {"zenveo", "活动2seadanco2.5-720", three, 102}, {"ling-light", "seedance2.5-LL", three, 104}, {"mjapi", "Seedance2.5-满血满参-无极", four, 103}}
	service.InitHttpClient()
	for i, tc := range channels {
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if tc.key == "mjapi" && r.URL.Path == "/asset.mp4" {
				assert.Empty(t, r.Header.Get("Authorization"))
				w.Header().Set("Content-Type", "video/mp4")
				_, _ = io.WriteString(w, "video-mjapi")
				return
			}
			assert.Equal(t, "Bearer fixture-"+tc.key, r.Header.Get("Authorization"))
			switch r.Method + " " + r.URL.Path {
			case "POST /v1/videos":
				var order map[string]any
				if !assert.NoError(t, common.DecodeJson(r.Body, &order)) {
					http.Error(w, "invalid order", 400)
					return
				}
				assert.Equal(t, tc.wire, order["model"])
				durationField := "seconds"
				if tc.key == "mjapi" {
					durationField = "duration"
				}
				assert.EqualValues(t, 5, order[durationField])
				ratioField := "ratio"
				if tc.key == "ling-light" {
					ratioField = "aspect_ratio"
				}
				assert.Equal(t, "16:9", order[ratioField])
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusAccepted)
				_, _ = io.WriteString(w, `{"id":"up_`+tc.key+`","status":"queued"}`)
			case "GET /v1/videos/up_" + tc.key:
				w.Header().Set("Content-Type", "application/json")
				if tc.key == "mjapi" {
					_, _ = io.WriteString(w, `{"id":"up_mjapi","status":"succeeded","content":{"video_url":"http://`+r.Host+`/asset.mp4"}}`)
				} else {
					_, _ = io.WriteString(w, `{"id":"up_`+tc.key+`","status":"completed"}`)
				}
			case "GET /v1/videos/up_" + tc.key + "/content":
				w.Header().Set("Content-Type", "video/mp4")
				_, _ = io.WriteString(w, "video-"+tc.key)
			default:
				http.NotFound(w, r)
			}
		}))
		t.Cleanup(upstream.Close)
		mapping, err := common.Marshal(map[string]string{tc.public: tc.wire})
		require.NoError(t, err)
		ch := model.Channel{Id: tc.id, Name: tc.key, Type: constant.ChannelTypeTaskPlugin, Key: "fixture-" + tc.key, Models: tc.public, Group: group, Status: common.ChannelStatusEnabled,
			Priority: common.GetPointer(int64(2 - i)), BaseURL: common.GetPointer(upstream.URL), ModelMapping: common.GetPointer(string(mapping))}
		ch.SetSetting(dto.ChannelSettings{TaskPluginKey: tc.key})
		require.NoError(t, ch.Insert())
	}
	router := gin.New()
	router.POST("/v1/videos", func(c *gin.Context) { common.SetContextKey(c, constant.ContextKeyUsingGroup, group) }, middleware.RouteTaskPluginEndpoint(), middleware.PrepareTaskPluginEndpoint(), middleware.Distribute(), func(c *gin.Context) {
		p := c.MustGet(jsplugin.ContextKeyPinnedPlugin).(jsplugin.PinnedPlugin).Plugin
		public := common.GetContextKeyString(c, constant.ContextKeyOriginalModel)
		reservation := &xogpuReservation{}
		info := &relaycommon.RelayInfo{OriginModelName: public, UserGroup: group, UsingGroup: group, Billing: reservation, TaskRelayInfo: &relaycommon.TaskRelayInfo{}}
		submitted, taskErr := relay.RelayTaskSubmit(c, info)
		require.Nil(t, taskErr, "%+v", taskErr)
		require.NotNil(t, submitted)
		price := map[string]float64{three: 3, four: 4}[public]
		require.NotZero(t, price)
		wantQuota := common.QuotaRound(price * common.QuotaPerUnit)
		assert.Equal(t, wantQuota, reservation.GetPreConsumedQuota())
		assert.Equal(t, wantQuota, submitted.Quota)
		adaptor := taskplugin.New(p)
		adaptor.Init(info)
		task := &model.Task{TaskID: info.PublicTaskID, ChannelId: info.ChannelId, Platform: submitted.Platform, Action: info.Action,
			Data: submitted.TaskData, Properties: model.Properties{OriginModelName: public, UpstreamModelName: info.UpstreamModelName},
			PrivateData: model.TaskPrivateData{UpstreamTaskID: submitted.UpstreamTaskID, PluginState: submitted.PluginState}}
		poll, err := adaptor.FetchTask(info.ChannelBaseUrl, info.ApiKey, task, "")
		require.NoError(t, err)
		defer poll.Body.Close()
		payload, err := io.ReadAll(poll.Body)
		require.NoError(t, err)
		result, err := adaptor.ParseTaskResult(task, poll, payload)
		require.NoError(t, err)
		require.Equal(t, "SUCCESS", result.Status)
		task.Status, task.Data = model.TaskStatusSuccess, payload
		download, err := adaptor.BuildContentRequest(t.Context(), task, "video", channel.TaskArtifactClientRequest{Method: http.MethodGet})
		require.NoError(t, err)
		req, err := http.NewRequestWithContext(t.Context(), download.Method, download.URL, nil)
		require.NoError(t, err)
		for k, v := range download.Headers {
			req.Header.Set(k, v)
		}
		content, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		defer content.Body.Close()
		require.Equal(t, http.StatusOK, content.StatusCode)
		delivered, err := io.ReadAll(content.Body)
		require.NoError(t, err)
		c.JSON(http.StatusOK, gin.H{"plugin": p.Meta.Key, "content": string(delivered)})
	})
	for i, tc := range channels {
		if i > 0 { // Simulate the operator preferring this channel for subsequent requests.
			require.NoError(t, model.DB.Model(&model.Ability{}).Where("channel_id = ?", tc.id).Update("priority", 3+i).Error)
		}
		rec := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, "/v1/videos", strings.NewReader(`{"model":"`+tc.public+`","prompt":"coast at dawn"}`))
		request.Header.Set("Content-Type", "application/json")
		router.ServeHTTP(rec, request)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var got map[string]any
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &got))
		assert.Equal(t, map[string]any{"plugin": tc.key, "content": "video-" + tc.key}, got)
	}
}

// The same request must get the same default duration and aspect ratio regardless of the chosen channel.
func TestMediaVideoPoolDefaults(t *testing.T) {
	for _, tc := range []struct{ public, key string }{
		{"sd25-720p-per-video-4.5", "g7zy"}, {"sd25-720p-per-video-4.5", "ling-light"},
		{"sd25-720p-per-video-3", "ling-light"}, {"sd25-720p-per-video-3.5", "ling-light"},
	} {
		p, ok := jsplugin.DefaultRegistry.Get(tc.key)
		require.True(t, ok)
		var submit struct{ Body map[string]any }
		driver := map[string]any{"model": tc.public, "baseUrl": "https://up.example", "publicTaskId": "task_a", "requestBody": map[string]any{"prompt": "wave"}}
		require.NoError(t, p.Engine.CallInto(t.Context(), &submit, "buildSubmitRequest", driver))
		assert.EqualValues(t, 5, submit.Body["seconds"], tc.key)
		field := "ratio"
		if tc.key == "ling-light" {
			field = "aspect_ratio"
		}
		assert.Equal(t, "16:9", submit.Body[field], tc.key)
		if tc.public == "sd25-720p-per-video-3" {
			assert.Equal(t, "seedance2.5-LL", submit.Body["model"])
			assert.Equal(t, "720p", submit.Body["resolution"])
		}
	}
}
