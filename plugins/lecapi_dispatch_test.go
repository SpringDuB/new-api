package plugins_test

import (
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/lecapirouting"
	perfmetrics "github.com/QuantumNous/new-api/pkg/perf_metrics"
	taskplugin "github.com/QuantumNous/new-api/relay/channel/task/jsplugin"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/service"
	"github.com/alicebob/miniredis/v2"
	"github.com/gin-gonic/gin"
	"github.com/go-redis/redis/v8"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The fixture owns its key space, including when a disposable real Redis
// instance is supplied for the HTTP integration run.
func dispatchRedis(t *testing.T, addr string) *miniredis.Miniredis {
	t.Helper()
	var server *miniredis.Miniredis
	if addr == "" {
		server = miniredis.RunT(t)
		addr = server.Addr()
	}
	old, enabled := common.RDB, common.RedisEnabled
	client := redis.NewClient(&redis.Options{Addr: addr})
	require.NoError(t, client.Ping(t.Context()).Err())
	common.RDB, common.RedisEnabled = client, true
	t.Setenv("LECAPI_ADAPTIVE_ROUTING", "true")
	t.Cleanup(func() {
		common.RDB, common.RedisEnabled = old, enabled
		require.NoError(t, client.Close())
	})
	return server
}

func TestLecAPIAdaptiveHTTP(t *testing.T) {
	dispatchRedis(t, os.Getenv("LECAPI_TEST_REDIS_ADDR"))
	plugin := loadLecAPIPlugin(t)
	const public = "sd25-720p-per-video-4"
	const count = 12
	// Reserve one channel for the burst and three for the fault cases. Repeated
	// runs on the same Redis server must start with independent health samples.
	lastChannel, err := common.RDB.IncrBy(t.Context(), "test:lecapi:http:channel-sequence", 4).Result()
	require.NoError(t, err)
	channelID := int(lastChannel) - 3
	var mu sync.Mutex
	byTask := map[string]string{}
	var faultAttempts []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodGet {
			fmt.Fprintf(w, `{"id":%q,"status":"completed","url":"https://media.example/video.mp4"}`, r.URL.Path[len("/v1/videos/"):])
			return
		}
		var body struct{ Model, Prompt string }
		if err := common.DecodeJson(r.Body, &body); err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		mu.Lock()
		if strings.HasPrefix(body.Prompt, "fault-") {
			faultAttempts = append(faultAttempts, body.Model)
			mu.Unlock()
			if body.Prompt == "fault-429" && len(faultAttempts) == 1 {
				w.WriteHeader(http.StatusTooManyRequests)
				fmt.Fprint(w, `{"error":{"code":"rate_limit_exceeded"}}`)
				return
			}
			if body.Prompt == "fault-504" {
				w.WriteHeader(http.StatusGatewayTimeout)
				fmt.Fprint(w, `{"error":{"message":"gateway timeout"}}`)
				return
			}
			w.WriteHeader(http.StatusAccepted)
			fmt.Fprint(w, `{"id":"up-fault","status":"queued"}`)
			return
		}
		if _, exists := byTask[body.Prompt]; exists {
			t.Errorf("duplicate submit for %s", body.Prompt)
		}
		byTask[body.Prompt] = body.Model
		mu.Unlock()
		w.WriteHeader(http.StatusAccepted)
		fmt.Fprintf(w, `{"id":%q,"status":"queued"}`, "up-"+body.Prompt)
	}))
	defer server.Close()
	service.InitHttpClient()
	tasks := make([]*model.Task, count)
	var workers sync.WaitGroup
	for i := range tasks {
		workers.Go(func() {
			id := fmt.Sprintf("sim-%d", i)
			info := &relaycommon.RelayInfo{IsChannelTest: true, OriginModelName: public, TaskRelayInfo: &relaycommon.TaskRelayInfo{PublicTaskID: id}, ChannelMeta: &relaycommon.ChannelMeta{ChannelId: channelID, ChannelBaseUrl: server.URL, ApiKey: "fixture", UpstreamModelName: public}}
			c, _ := gin.CreateTestContext(httptest.NewRecorder())
			c.Request = httptest.NewRequest(http.MethodPost, "/v1/videos", nil)
			c.Set("task_request", map[string]any{"prompt": id, "duration": 5, "resolution": "720p"})
			a := taskplugin.New(plugin)
			a.Init(info)
			body, err := a.BuildRequestBody(c, info)
			if !assert.NoError(t, err) {
				return
			}
			resp, err := a.DoRequest(c, info, body)
			if !assert.NoError(t, err) {
				return
			}
			defer resp.Body.Close()
			parsed, taskErr := a.ParseResponse(c, resp, info)
			if !assert.Nil(t, taskErr) {
				return
			}
			tasks[i] = &model.Task{TaskID: id, ChannelId: channelID, Status: model.TaskStatusSuccess, Properties: model.Properties{OriginModelName: public}, PrivateData: model.TaskPrivateData{UpstreamTaskID: parsed.UpstreamTaskID, PluginState: parsed.PluginState, Execution: &model.TaskExecutionSnapshot{TaskPlugin: &model.TaskPluginSnapshot{Key: "lecapi"}}}}
		})
	}
	workers.Wait()
	counts := map[string]int{}
	for _, route := range byTask {
		counts[route]++
	}
	require.Equal(t, map[string]int{
		"lec-hc-seedance-2-5-720p": 2, "lec-jw-seedance-2-5-full": 2,
		"lec-ap-seedance-2-5-wj": 2, "lec-io-seedance-2-5": 2,
		"lec-mg-seedance-2-5": 2, "lec-mm-seedance-2-5-full": 2,
	}, counts)
	for _, task := range tasks {
		require.NotNil(t, task)
		a := taskplugin.New(plugin)
		a.Init(&relaycommon.RelayInfo{ChannelMeta: &relaycommon.ChannelMeta{ChannelId: channelID, ChannelBaseUrl: server.URL, ApiKey: "fixture"}})
		resp, err := a.FetchTask(server.URL, "fixture", task, "")
		require.NoError(t, err)
		body, err := io.ReadAll(resp.Body)
		require.NoError(t, err)
		require.NoError(t, resp.Body.Close())
		result, err := a.ParseTaskResult(task, resp, body)
		require.NoError(t, err)
		require.Equal(t, "SUCCESS", result.Status)
		task.Data = body
		perfmetrics.RecordTaskResult(task, result)
	}
	for route := range counts {
		assert.Zero(t, common.RDB.ZCard(t.Context(), fmt.Sprintf("lecapi:dispatch:{%d}:active:%s", channelID, route)).Val())
	}
	t.Logf("HTTP POST=%d GET=%d completed=%d routes=%v", count, count, len(tasks), counts)
	for i, tc := range []struct {
		id   string
		wire []string
	}{
		{"fault-429", []string{"lec-hc-seedance-2-5-720p", "lec-jw-seedance-2-5-full"}},
		{"fault-504", []string{"lec-hc-seedance-2-5-720p"}},
		{"fault-redis", []string{"lec-mm-seedance-2-5-full"}},
	} {
		t.Run(tc.id, func(t *testing.T) {
			if tc.id == "fault-redis" {
				rdb := common.RDB
				closed := redis.NewClient(&redis.Options{Addr: "127.0.0.1:1"})
				require.NoError(t, closed.Close())
				common.RDB = closed
				t.Cleanup(func() { common.RDB = rdb })
			}
			faultAttempts = nil
			info := &relaycommon.RelayInfo{IsChannelTest: true, OriginModelName: public,
				TaskRelayInfo: &relaycommon.TaskRelayInfo{PublicTaskID: tc.id},
				ChannelMeta:   &relaycommon.ChannelMeta{ChannelId: channelID + 1 + i, ChannelBaseUrl: server.URL, ApiKey: "fixture", UpstreamModelName: public}}
			a := taskplugin.New(plugin)
			a.Init(info)
			c, _ := gin.CreateTestContext(httptest.NewRecorder())
			c.Request = httptest.NewRequest(http.MethodPost, "/v1/videos", nil)
			c.Set("task_request", map[string]any{"prompt": tc.id, "duration": 5, "resolution": "720p"})
			payload, err := a.BuildRequestBody(c, info)
			require.NoError(t, err)
			resp, err := a.DoRequest(c, info, payload)
			require.NoError(t, err)
			defer resp.Body.Close()
			parsed, taskErr := a.ParseResponse(c, resp, info)
			require.Nil(t, taskErr)
			require.NotNil(t, parsed)
			assert.Equal(t, tc.wire, faultAttempts)
			assert.Equal(t, tc.id == "fault-504", parsed.LecAPIPoll.CreateGatewayError)
		})
	}
}

func TestLecAPIAdaptiveRetryBudget(t *testing.T) {
	dispatchRedis(t, "")
	plugin := loadLecAPIPlugin(t)
	t.Setenv("SQL_DSN", os.Getenv("LECAPI_TEST_SQL_DSN"))
	oldDB, oldPath, oldMaster := model.DB, common.SQLitePath, common.IsMasterNode
	oldMain, oldLog := common.MainDatabaseType(), common.LogDatabaseType()
	common.SQLitePath, common.IsMasterNode = filepath.Join(t.TempDir(), "retry.db"), false
	require.NoError(t, model.InitDB())
	db, err := model.DB.DB()
	require.NoError(t, err)
	t.Cleanup(func() {
		model.DB, common.SQLitePath, common.IsMasterNode = oldDB, oldPath, oldMaster
		common.SetDatabaseTypes(oldMain, oldLog)
		require.NoError(t, db.Close())
	})
	require.NoError(t, model.DB.AutoMigrate(&model.Task{}, &model.PerfMetric{}))
	service.InitHttpClient()

	const public = "sd25-720p-per-video-5.5"
	const mm = "lec-mm-seedance-2-5"
	const mf = "lec-mf-seedance-2-5-30ref"
	const firstAvailable = "lec-zv-seedance-2-5"
	const secondAvailable = "lec-vp-seedance-2-5-n"
	var attempts []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var wire struct{ Model, Prompt string }
		if err := common.DecodeJson(r.Body, &wire); err != nil {
			t.Error(err)
			return
		}
		attempts = append(attempts, wire.Model)
		w.Header().Set("Content-Type", "application/json")
		switch wire.Prompt {
		case "business":
			fmt.Fprint(w, `{"success":false,"error":{"code":"content_policy_violation"}}`)
		case "technical":
			fmt.Fprint(w, `{"success":false,"error":{"code":"upstream_error"}}`)
		case "skip cooling", "refused":
			if wire.Prompt == "skip cooling" && wire.Model == secondAvailable {
				w.WriteHeader(202)
				fmt.Fprint(w, `{"id":"healthy","status":"queued"}`)
				return
			}
			w.WriteHeader(429)
			fmt.Fprint(w, `{"error":{"code":"rate_limit_exceeded"}}`)
		default:
			w.WriteHeader(202)
			fmt.Fprint(w, `{"id":"accepted","status":"queued"}`)
		}
	}))
	defer server.Close()
	send := func(t *testing.T, public string, ch int, id, prompt string) (*model.Task, int) {
		t.Helper()
		info := &relaycommon.RelayInfo{IsChannelTest: true, OriginModelName: public,
			TaskRelayInfo: &relaycommon.TaskRelayInfo{PublicTaskID: id},
			ChannelMeta:   &relaycommon.ChannelMeta{ChannelId: ch, ChannelBaseUrl: server.URL, ApiKey: "fixture", UpstreamModelName: public}}
		a := taskplugin.New(plugin)
		a.Init(info)
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		c.Request = httptest.NewRequest(http.MethodPost, "/v1/videos", nil)
		c.Set("task_request", map[string]any{"prompt": prompt, "duration": 5, "resolution": "720p"})
		body, err := a.BuildRequestBody(c, info)
		require.NoError(t, err)
		resp, err := a.DoRequest(c, info, body)
		require.NoError(t, err)
		defer resp.Body.Close()
		if resp.StatusCode/100 != 2 {
			return nil, resp.StatusCode
		}
		parsed, taskErr := a.ParseResponse(c, resp, info)
		require.Nil(t, taskErr)
		return &model.Task{TaskID: id, Status: model.TaskStatusSubmitted, Platform: "lecapi", ChannelId: ch,
			Properties: model.Properties{OriginModelName: public, UpstreamModelName: public},
			PrivateData: model.TaskPrivateData{UpstreamTaskID: parsed.UpstreamTaskID, PluginState: parsed.PluginState, LecAPIRetryPayload: parsed.LecAPIRetryPayload,
				Execution: &model.TaskExecutionSnapshot{TaskPlugin: &model.TaskPluginSnapshot{Key: "lecapi"}}}}, resp.StatusCode
	}
	t.Run("technical failures cool the route while business rejections do not", func(t *testing.T) {
		attempts = nil
		for i, prompt := range []string{"business", "business", "technical", "technical", "queued"} {
			_, status := send(t, "sd25-720p-per-video-4", 51, strconv.Itoa(i), prompt)
			require.Contains(t, []int{200, 202}, status)
		}
		const hc, jw = "lec-hc-seedance-2-5-720p", "lec-jw-seedance-2-5-full"
		require.Equal(t, []string{hc, hc, hc, hc, jw}, attempts)
	})
	for offset, scenario := range []string{"skip cooling", "refused", "delayed"} {
		t.Run(scenario, func(t *testing.T) {
			attempts = nil
			ch := 52 + offset
			plan := &lecapirouting.Plan{Spec: public + "/720p/5/text", Costs: map[string]float64{mm: 5, mf: 5}}
			for route := range plan.Costs {
				_, err := lecapirouting.Reserve(t.Context(), ch, "seed-"+route, plan, []string{route})
				require.NoError(t, err)
				lecapirouting.Observe(ch, "seed-"+route, route, "refused", 0)
			}
			if scenario == "skip cooling" {
				_, status := send(t, public, ch, "sync-recovered", scenario)
				require.Equal(t, 202, status)
				require.Equal(t, []string{firstAvailable, secondAvailable}, attempts)
				return
			}
			if scenario == "refused" {
				_, status := send(t, public, ch, "sync-failed", scenario)
				require.Equal(t, 429, status)
				require.Len(t, attempts, 3)
				assert.Equal(t, firstAvailable, attempts[0])
				assert.Equal(t, secondAvailable, attempts[1])
				assert.NotContains(t, attempts, mm)
				assert.NotContains(t, attempts, mf)
				return
			}
			task, status := send(t, public, ch, model.GenerateTaskID(), "queued")
			require.Equal(t, 202, status)
			require.NoError(t, model.DB.Create(task).Error)
			// Finish two replacements on separate pollers, reloading the budget from SQL each time.
			for round := range 3 {
				var persisted model.Task
				require.NoError(t, model.DB.First(&persisted, task.ID).Error)
				a := taskplugin.New(plugin)
				a.Init(&relaycommon.RelayInfo{ChannelMeta: &relaycommon.ChannelMeta{ChannelId: ch, ChannelBaseUrl: server.URL, ApiKey: "fixture"}})
				ready, _ := a.PrepareTaskFailureRetry(&persisted, false)
				if round == 2 {
					require.False(t, ready)
					break
				}
				require.True(t, ready)
				persisted.PrivateData.LecAPIPoll.RetryInFlight = true
				won, err := persisted.UpdateWithStatus(model.TaskStatusSubmitted)
				require.NoError(t, err)
				require.True(t, won)
				retried, err := a.RetryTaskAfterFailure(t.Context(), &persisted, relaycommon.FailTaskInfo("upstream failure"))
				require.NoError(t, err)
				require.True(t, retried)
				won, err = persisted.UpdateWithStatus(model.TaskStatusSubmitted)
				require.NoError(t, err)
				require.True(t, won)
			}
			require.Len(t, attempts, 3)
			assert.Equal(t, firstAvailable, attempts[0])
			assert.Equal(t, secondAvailable, attempts[1])
			assert.NotContains(t, attempts, mm)
			assert.NotContains(t, attempts, mf)
			assert.NotEqual(t, attempts[1], attempts[2])
		})
	}
}

func TestLecAPIAdaptiveFeedback(t *testing.T) {
	clock := dispatchRedis(t, "")
	ctx := t.Context()
	const ch = 12
	start := time.Unix(1800000000, 0)
	clock.SetTime(start)
	plan := &lecapirouting.Plan{Spec: "sd25/480p/5/text", Costs: map[string]float64{"cheap": 1, "spare": 2}}
	routes := []string{"cheap", "spare"}
	pick := func(id string, allowed []string) string {
		t.Helper()
		index, err := lecapirouting.Reserve(ctx, ch, id, plan, allowed)
		require.NoError(t, err)
		require.GreaterOrEqual(t, index, 0)
		return allowed[index]
	}
	require.Equal(t, "cheap", pick("first", routes))
	require.Equal(t, "cheap", pick("first", routes))
	lecapirouting.Observe(ch, "first", "cheap", "refused", 0)
	require.Equal(t, "spare", pick("second", routes))
	i, err := lecapirouting.Reserve(ctx, ch, "first", nil, []string{"undeclared"})
	require.NoError(t, err)
	require.Equal(t, -1, i)
	i, err = lecapirouting.Reserve(ctx, ch, "first", nil, []string{"spare"})
	require.NoError(t, err)
	require.Zero(t, i)
	lecapirouting.Observe(ch, "first", "spare", "accepted", 0)
	clock.SetTime(start.Add(40 * time.Second))
	lecapirouting.Observe(ch, "first", "spare", "success", start.Unix()+12)
	lecapirouting.Observe(ch, "first", "spare", "success", start.Unix()+12)
	lecapirouting.Observe(ch, "second", "spare", "success", 0)
	stats, err := common.RDB.HGetAll(ctx, "lecapi:dispatch:{12}:"+plan.Spec+":spare").Result()
	require.NoError(t, err)
	assert.Equal(t, "2", stats["success"])
	assert.Equal(t, "1", stats["timed"])
	assert.Equal(t, "12000", stats["latency_ms"])
	assert.Equal(t, "28000", stats["observation_lag_ms"])
	require.Equal(t, "cheap", pick("recovered", routes))
	// Polls keep live tasks counted while ambiguous sends expire.
	require.Equal(t, "spare", pick("accepted", []string{"spare"}))
	lecapirouting.Observe(ch, "accepted", "spare", "accepted", 0)
	clock.SetTime(start.Add(10 * time.Minute))
	lecapirouting.Observe(ch, "accepted", "spare", "accepted", 0)
	clock.SetTime(start.Add(20 * time.Minute))
	require.Equal(t, "cheap", pick("new", routes))
	assert.EqualValues(t, 1, common.RDB.ZCard(ctx, "lecapi:dispatch:{12}:active:cheap").Val())
	assert.EqualValues(t, 1, common.RDB.ZCard(ctx, "lecapi:dispatch:{12}:active:spare").Val())
	t.Setenv("LECAPI_ADAPTIVE_ROUTING", "false")
	i, err = lecapirouting.Reserve(ctx, ch, "off", plan, routes)
	require.NoError(t, err)
	assert.Equal(t, -1, i)
}

func TestLecAPIAdaptiveTerminalFeedbackOutage(t *testing.T) {
	clock := dispatchRedis(t, "")
	clock.SetTime(time.Unix(1800000000, 0))
	const channel = 53
	plan := &lecapirouting.Plan{Spec: "sd25/480p/5/text", Costs: map[string]float64{"cheap": 1, "other": 3}}
	routes := []string{"cheap", "other"}
	for _, id := range []string{"finished", "running"} {
		index, err := lecapirouting.Reserve(t.Context(), channel, id, plan, routes)
		require.NoError(t, err)
		require.Zero(t, index)
		lecapirouting.Observe(channel, id, "cheap", "accepted", 0)
	}
	healthy := common.RDB
	closed := redis.NewClient(&redis.Options{Addr: "127.0.0.1:1"})
	require.NoError(t, closed.Close())
	common.RDB = closed
	lecapirouting.Observe(channel, "finished", "cheap", "success", 1800000012)
	common.RDB = healthy
	clock.SetTime(time.Unix(1800000000, 0).Add(16 * time.Minute))
	clock.FastForward(16 * time.Minute)
	index, err := lecapirouting.Reserve(t.Context(), channel, "next", plan, routes)
	require.NoError(t, err)
	require.Zero(t, index)
	// The poller can restore a still-running job even after selection pruned
	// its expired score. A stale poll can never resurrect a finished attempt.
	const active = "lecapi:dispatch:{53}:active:cheap"
	lecapirouting.Observe(channel, "running", "cheap", "accepted", 0)
	assert.ElementsMatch(t, []string{"running", "next"}, healthy.ZRange(t.Context(), active, 0, -1).Val())
	lecapirouting.Observe(channel, "running", "cheap", "success", 1800000900)
	lecapirouting.Observe(channel, "running", "cheap", "accepted", 0)
	assert.Equal(t, []string{"next"}, healthy.ZRange(t.Context(), active, 0, -1).Val())
}

func TestLecAPIAdaptiveTargetFollowsGenerationTime(t *testing.T) {
	clock := dispatchRedis(t, "")
	const ch = 77
	plan := &lecapirouting.Plan{Spec: "sd25/480p/5/text", Costs: map[string]float64{"only": 1}}
	start := time.Unix(1800000000, 0)
	for wave, seconds := range []int{12, 36} {
		clock.SetTime(start)
		for i := range 7 {
			index, err := lecapirouting.Reserve(t.Context(), ch, strconv.Itoa(i), plan, []string{"only"})
			require.NoError(t, err)
			require.Zero(t, index)
		}
		completed := start.Add(time.Duration(seconds) * time.Second)
		// Observe late in both windows. Learning uses provider completion time.
		clock.SetTime(completed.Add(time.Minute))
		for i := range 7 {
			lecapirouting.Observe(ch, strconv.Itoa(i), "only", "success", completed.Unix())
		}
		target, err := common.RDB.HGet(t.Context(), "lecapi:dispatch:{77}:"+plan.Spec+":only", "target").Int()
		require.NoError(t, err)
		if wave == 0 {
			assert.Equal(t, 3, target)
		} else {
			assert.Equal(t, 1, target)
		}
		start = completed.Add(61 * time.Second)
	}
}

// Advance the Redis server clock with the simulated upstream queues. All
// choices and feedback use the production Lua scripts and actual catalog.
func TestLecAPIAdaptiveSimulation(t *testing.T) {
	clock := dispatchRedis(t, "")
	plugin := loadLecAPIPlugin(t)
	const modelName = "sd25-720p-per-video-4"
	var desc struct {
		Plan lecapirouting.Plan `json:"lecapiDispatch"`
	}
	require.NoError(t, plugin.Engine.CallInto(t.Context(), &desc, "buildSubmitRequest", lecAPIContext(modelName, map[string]any{"prompt": "demo", "duration": 5, "resolution": "720p"})))
	// Use the two cheapest eligible routes to model two upstream queues.
	routes := []string{"lec-hc-seedance-2-5-720p", "lec-jw-seedance-2-5-full"}
	require.Subset(t, desc.Plan.Costs, map[string]float64{routes[0]: 2.8, routes[1]: 3})
	desc.Plan.Costs = map[string]float64{routes[0]: desc.Plan.Costs[routes[0]], routes[1]: desc.Plan.Costs[routes[1]]}
	for _, scenario := range []struct {
		name           string
		count, spacing int
		shared         bool
	}{
		{"low", 40, 20, false}, {"burst", 90, 0, false}, {"shared", 90, 0, true}, {"sustained", 180, 2, false},
	} {
		for _, adaptive := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/adaptive=%t", scenario.name, adaptive), func(t *testing.T) {
				clock.FlushAll()
				start := time.Unix(1800000000, 0)
				type job struct {
					id, route string
					done      int
				}
				var pending []job
				slots := map[string][2]int{}
				counts := map[string]int{}
				var latencies []int
				finish, spend := 0, 0.0
				drain := func(until int) {
					slices.SortStableFunc(pending, func(a, b job) int { return a.done - b.done })
					for len(pending) > 0 && pending[0].done+3 <= until {
						j := pending[0]
						pending = pending[1:]
						clock.SetTime(start.Add(time.Duration(j.done+3) * time.Second))
						if adaptive {
							lecapirouting.Observe(7, j.id, j.route, "success", start.Unix()+int64(j.done))
						}
					}
				}
				for i := range scenario.count {
					now := i * scenario.spacing
					drain(now)
					clock.SetTime(start.Add(time.Duration(now) * time.Second))
					id := strconv.Itoa(i)
					index := 0
					if adaptive {
						var err error
						index, err = lecapirouting.Reserve(t.Context(), 7, id, &desc.Plan, routes)
						require.NoError(t, err)
						require.NotEqual(t, -1, index)
					}
					route := routes[index]
					pool := route
					if scenario.shared {
						pool = "one queue"
					}
					free := slots[pool]
					slot := 0
					if free[1] < free[0] {
						slot = 1
					}
					done := max(now, free[slot]) + 12
					free[slot] = done
					slots[pool] = free
					counts[route]++
					spend += desc.Plan.Costs[route]
					finish = max(finish, done)
					latencies = append(latencies, done-now)
					pending = append(pending, job{id, route, done})
				}
				drain(finish + 3)
				require.Empty(t, pending)
				slices.Sort(latencies)
				p95 := latencies[int(math.Ceil(.95*float64(len(latencies))))-1]
				if scenario.name == "burst" && adaptive {
					assert.Equal(t, 276, finish)
					for _, route := range routes {
						assert.Equal(t, 45, counts[route])
					}
				}
				if scenario.name == "shared" || scenario.name == "burst" && !adaptive {
					assert.Equal(t, 540, finish)
				}
				if scenario.name == "low" && adaptive {
					assert.Equal(t, 39, counts["lec-hc-seedance-2-5-720p"])
				}
				t.Logf("jobs=%d p95=%ds last=%ds completions/min=%.2f total_cost=%.2f cost/success=%.3f routes=%v", len(latencies), p95, finish, float64(len(latencies))*60/float64(finish), spend, spend/float64(len(latencies)), counts)
			})
		}
	}
}
