package controller

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	pluginruntime "github.com/QuantumNous/new-api/pkg/jsplugin"
	"github.com/QuantumNous/new-api/relay"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

type nativeRouteBilling struct {
	events      []string
	preConsumed int
	userID      int
	settled     bool
	reserveErr  error
}

// Settle charges what the reservation did not cover.
func (b *nativeRouteBilling) Settle(quota int) error {
	b.events = append(b.events, "settle")
	if quota > b.preConsumed {
		if err := model.DecreaseUserQuota(b.userID, quota-b.preConsumed, true); err != nil {
			return err
		}
	}
	b.settled = true
	return nil
}

func (b *nativeRouteBilling) Refund(*gin.Context) {
	b.events = append(b.events, "refund")
	if !b.settled && b.preConsumed > 0 {
		_ = model.IncreaseUserQuota(b.userID, b.preConsumed, true)
		b.preConsumed = 0
	}
}

func (b *nativeRouteBilling) NeedsRefund() bool {
	return !b.settled && b.preConsumed > 0
}

func (b *nativeRouteBilling) GetPreConsumedQuota() int {
	return b.preConsumed
}

func (b *nativeRouteBilling) Reserve(quota int) error {
	b.events = append(b.events, "reserve")
	if b.reserveErr != nil {
		return b.reserveErr
	}
	if err := model.DecreaseUserQuota(b.userID, quota, true); err != nil {
		return err
	}
	b.preConsumed = quota
	return nil
}

// ReserveBeforeSubmit holds nothing: this fixture charges in Reserve once the
// upstream has accepted.
func (*nativeRouteBilling) ReserveBeforeSubmit(int) error { return nil }

func TestKlingNativeRouteSubmitPollSettleAndQuery(t *testing.T) {
	ossURL := configureMediaDeliveryTestOSS(t, "video/mp4")
	allowPrivateTaskMediaTest(t)
	gin.SetMode(gin.TestMode)
	service.InitHttpClient()

	previousDB := model.DB
	previousLogDB := model.LOG_DB
	previousMemoryCache := common.MemoryCacheEnabled
	previousBatchUpdate := common.BatchUpdateEnabled
	previousLogConsume := common.LogConsumeEnabled
	previousRedisEnabled := common.RedisEnabled
	database, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	sqlDB, err := database.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	require.NoError(t, database.AutoMigrate(&model.User{}, &model.Channel{}, &model.Task{}, &model.Log{}))
	model.DB = database
	model.LOG_DB = database
	common.MemoryCacheEnabled = false
	common.BatchUpdateEnabled = false
	common.LogConsumeEnabled = false
	common.RedisEnabled = false
	previousModelRatios := ratio_setting.ModelRatio2JSONString()
	require.NoError(t, ratio_setting.UpdateModelRatioByJSONString(`{"kling-v3":1}`))
	t.Cleanup(func() {
		model.DB = previousDB
		model.LOG_DB = previousLogDB
		common.MemoryCacheEnabled = previousMemoryCache
		common.BatchUpdateEnabled = previousBatchUpdate
		common.LogConsumeEnabled = previousLogConsume
		common.RedisEnabled = previousRedisEnabled
		require.NoError(t, ratio_setting.UpdateModelRatioByJSONString(previousModelRatios))
	})
	require.NoError(t, database.Create(&model.User{
		Id:       7,
		Username: "native-route-user",
		Group:    "default",
		Quota:    1_000_000,
	}).Error)

	workerCtx, stopWorker := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() {
		defer close(done)
		service.RunVideoArchiveWorker(workerCtx)
	}()
	defer func() { stopWorker(); <-done }()

	var submitCalls atomic.Int32
	var queryCalls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/kling/v1/videos/text2video":
			submitCalls.Add(1)
			body, readErr := io.ReadAll(r.Body)
			if !assert.NoError(t, readErr) {
				http.Error(w, "read request", http.StatusInternalServerError)
				return
			}
			assert.Contains(t, string(body), `"model_name":"kling-v3"`)
			_, _ = io.WriteString(w, `{"code":0,"message":"","data":{"task_id":"kling-private-1","task_status":"submitted"}}`)
		case r.Method == http.MethodGet && r.URL.Path == "/kling/v1/videos/text2video/kling-private-1":
			queryCalls.Add(1)
			_, _ = io.WriteString(w, `{"code":0,"message":"","data":{"task_id":"kling-private-1","task_status":"succeed","task_status_msg":"","task_result":{"videos":[{"id":"video-private","url":"http://`+r.Host+`/video.mp4","duration":"5"}]},"final_unit_deduction":"1"}}`)
		case r.URL.Path == "/video.mp4":
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = io.WriteString(w, "video")
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()

	channel := model.Channel{
		Type:    constant.ChannelTypeKling,
		Name:    "kling-native-e2e",
		Key:     "sk-test",
		BaseURL: &upstream.URL,
		Status:  common.ChannelStatusEnabled,
		Models:  "kling-v3",
		Group:   "default",
	}
	require.NoError(t, database.Create(&channel).Error)

	generation := pluginruntime.DefaultRegistry.Generation()
	require.NotNil(t, generation)
	submitBinding, found := generation.LookupDeclaredRoute(http.MethodPost, "/kling/v1/videos/text2video")
	require.True(t, found)
	require.Equal(t, "kling", submitBinding.Plugin.Meta.Key)

	submitRecorder := httptest.NewRecorder()
	submitContext, _ := gin.CreateTestContext(submitRecorder)
	submitContext.Request = httptest.NewRequest(
		http.MethodPost,
		"/kling/v1/videos/text2video",
		bytes.NewBufferString(`{"model_name":"kling-v3","prompt":"a lighthouse"}`),
	)
	submitContext.Request.Header.Set("Content-Type", "application/json")
	submitContext.Set(pluginruntime.ContextKeyPinnedRoute, pluginruntime.PinnedRoute{
		Generation: generation,
		Plugin:     submitBinding.Plugin,
		Route:      submitBinding.Route,
	})
	common.SetContextKey(submitContext, constant.ContextKeyUserId, 7)
	common.SetContextKey(submitContext, constant.ContextKeyUserGroup, "default")
	common.SetContextKey(submitContext, constant.ContextKeyUsingGroup, "default")
	common.SetContextKey(submitContext, constant.ContextKeyTokenGroup, "default")
	common.SetContextKey(submitContext, constant.ContextKeyUserQuota, 1_000_000)

	middleware.PrepareTaskPluginRoute()(submitContext)
	require.False(t, submitContext.IsAborted(), submitRecorder.Body.String())
	require.Equal(t, "kling-v3", submitContext.GetString("resolved_task_model"))
	require.Equal(t, "text_to_video", submitContext.GetString("task_action"))
	require.Nil(t, middleware.SetupContextForSelectedChannel(submitContext, &channel, "kling-v3"))

	billing := &nativeRouteBilling{userID: 7}
	relayInfo := &relaycommon.RelayInfo{
		UserId:          7,
		UserGroup:       "default",
		UsingGroup:      "default",
		UserQuota:       1_000_000,
		TokenGroup:      "default",
		OriginModelName: "kling-v3",
		Billing:         billing,
		TaskRelayInfo: &relaycommon.TaskRelayInfo{
			Action:        submitContext.GetString("task_action"),
			PublicTaskID:  "task_kling_public",
			LockedChannel: &channel,
		},
	}

	outcome, taskErr := executeTaskSubmissionWith(submitContext, relayInfo, relay.RelayTaskSubmit)
	require.Nil(t, taskErr)
	require.NotNil(t, outcome)
	require.Equal(t, []string{"reserve", "settle"}, billing.events)
	require.False(t, submitContext.Writer.Written())

	presentTaskSubmission(submitContext, outcome)
	require.Equal(t, http.StatusOK, submitRecorder.Code)
	assert.Contains(t, submitRecorder.Body.String(), `"task_id":"task_kling_public"`)
	assert.NotContains(t, submitRecorder.Body.String(), "kling-private-1")
	assert.Equal(t, int32(1), submitCalls.Load())

	var persisted model.Task
	require.NoError(t, database.Where("task_id = ?", "task_kling_public").First(&persisted).Error)
	assert.Equal(t, constant.TaskPlatform("kling"), persisted.Platform)
	assert.Equal(t, "kling-private-1", persisted.PrivateData.UpstreamTaskID)
	assert.Equal(t, model.TaskStatus(model.TaskStatusNotStart), persisted.Status)

	previousAdaptorFactory := service.GetTaskAdaptorFunc
	service.GetTaskAdaptorFunc = func(platform constant.TaskPlatform) service.TaskPollingAdaptor {
		return relay.GetTaskAdaptor(platform)
	}
	t.Cleanup(func() { service.GetTaskAdaptorFunc = previousAdaptorFactory })
	service.DispatchPlatformUpdate(
		context.Background(),
		persisted.Platform,
		map[int][]string{channel.Id: {"kling-private-1"}},
		map[string]*model.Task{"kling-private-1": &persisted},
	)

	require.NoError(t, database.Where("task_id = ?", "task_kling_public").First(&persisted).Error)
	assert.Equal(t, model.TaskStatus(model.TaskStatusSuccess), persisted.Status)
	assert.Equal(t, "100%", persisted.Progress)
	assert.Equal(t, 1, persisted.Quota)
	assert.Equal(t, int32(1), queryCalls.Load())
	var settledUser model.User
	require.NoError(t, database.First(&settledUser, 7).Error)
	assert.Equal(t, 999_999, settledUser.Quota)
	awaitTaskArtifactArchive(t, persisted.ID, model.TaskArchiveCompleted)

	queryBinding, found := generation.LookupDeclaredRoute(http.MethodGet, "/kling/v1/videos/text2video/:task_id")
	require.True(t, found)
	queryRecorder := httptest.NewRecorder()
	queryContext, _ := gin.CreateTestContext(queryRecorder)
	queryContext.Request = httptest.NewRequest(http.MethodGet, "/kling/v1/videos/text2video/task_kling_public", nil)
	// The inner plugin router names wildcards by position.
	queryContext.Params = gin.Params{{Key: "s4", Value: "task_kling_public"}}
	queryContext.Set(pluginruntime.ContextKeyPinnedRoute, pluginruntime.PinnedRoute{
		Generation: generation,
		Plugin:     queryBinding.Plugin,
		Route:      queryBinding.Route,
	})
	common.SetContextKey(queryContext, constant.ContextKeyUserId, 7)

	middleware.PrepareTaskPluginRoute()(queryContext)

	require.True(t, queryContext.IsAborted())
	require.Equal(t, http.StatusOK, queryRecorder.Code)
	assert.Contains(t, queryRecorder.Body.String(), `"id":"task_kling_public"`)
	assert.Contains(t, queryRecorder.Body.String(), `"status":"completed"`)
	assert.Contains(t, queryRecorder.Body.String(), ossURL)
	assert.Contains(t, queryRecorder.Body.String(), "x-oss-signature=")
	assert.NotContains(t, queryRecorder.Body.String(), "kling-private-1")
	assert.NotContains(t, queryRecorder.Body.String(), upstream.URL)
}

// Image events are consumed privately; incomplete or non-durable submissions
// cannot publish the vendor's data before the normal submission barrier.
func TestDoubaoPrivateImageStreamSettlement(t *testing.T) {
	gin.SetMode(gin.TestMode)
	service.InitHttpClient()
	ossURL := configureImageDeliveryTestOSS(t)
	allowPrivateTaskMediaTest(t)

	previousDB := model.DB
	previousLogDB := model.LOG_DB
	previousMemoryCache := common.MemoryCacheEnabled
	previousBatchUpdate := common.BatchUpdateEnabled
	previousLogConsume := common.LogConsumeEnabled
	previousRedisEnabled := common.RedisEnabled
	previousDeadline := constant.TaskPluginProtocolTimeoutSeconds
	database, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, database.AutoMigrate(&model.User{}, &model.Channel{}, &model.Task{}, &model.Log{}))
	model.DB = database
	model.LOG_DB = database
	common.MemoryCacheEnabled = false
	common.BatchUpdateEnabled = false
	common.LogConsumeEnabled = true
	common.RedisEnabled = false
	constant.TaskPluginProtocolTimeoutSeconds = 1
	var failTaskInsert atomic.Bool
	require.NoError(t, database.Callback().Create().Before("gorm:create").Register("test:fail_task_insert", func(tx *gorm.DB) {
		if failTaskInsert.Load() && tx.Statement.Schema != nil && tx.Statement.Schema.Name == "Task" {
			_ = tx.AddError(errors.New("injected task insert failure"))
		}
	}))
	const seedream = "doubao-seedream-5-0-lite-260128"
	previousPrices := ratio_setting.ModelPrice2JSONString()
	// 10,000 quota per image.
	require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(`{"`+seedream+`":0.02}`))
	t.Cleanup(func() {
		model.DB = previousDB
		model.LOG_DB = previousLogDB
		common.MemoryCacheEnabled = previousMemoryCache
		common.BatchUpdateEnabled = previousBatchUpdate
		common.LogConsumeEnabled = previousLogConsume
		common.RedisEnabled = previousRedisEnabled
		constant.TaskPluginProtocolTimeoutSeconds = previousDeadline
		require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(previousPrices))
	})
	require.NoError(t, database.Create(&model.User{Id: 7, Username: "relayed-stream-user", Group: "default", Quota: 1_000_000}).Error)

	const completed = `data: {"type":"image_generation.completed","model":"` + seedream + `","created":1,"usage":{"generated_images":1,"output_tokens":16384,"total_tokens":16384}}` + "\n\n"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/0.png" {
			_, _ = io.WriteString(w, "\x89PNG\r\n\x1a\nimage")
			return
		}
		image := `data: {"type":"image_generation.partial_succeeded","model":"` + seedream + `","created":1,"image_index":0,"url":"http://` + r.Host + `/0.png","size":"2048x2048"}` + "\n\n"
		var request struct {
			Prompt string `json:"prompt"`
		}
		_ = common.DecodeJson(r.Body, &request)
		w.Header().Set("Content-Type", "text/event-stream")
		write := func(frame string) {
			_, _ = io.WriteString(w, frame)
			w.(http.Flusher).Flush()
		}
		switch request.Prompt {
		case "finished", "reserve_fails", "insert_fails":
			write(image + completed + "data: [DONE]\n\n")
		case "broken":
			write(image)
			panic(http.ErrAbortHandler)
		case "unreadable":
			write("data: {\"type\":\n\n")
			write(image)
		case "stalled":
			// Keep-alives for longer than the one-second deadline, then a
			// clean end that would bill the one image delivered.
			write(image)
			for range 50 {
				select {
				case <-r.Context().Done():
					return
				case <-time.After(100 * time.Millisecond):
					write(": keep-alive\n\n")
				}
			}
		}
	}))
	defer upstream.Close()
	channel := model.Channel{Type: constant.ChannelTypeDoubaoVideo, Name: "ark-relayed-stream", Key: "ark-key", BaseURL: &upstream.URL,
		Status: common.ChannelStatusEnabled, Models: seedream, Group: "default"}
	require.NoError(t, database.Create(&channel).Error)
	generation := pluginruntime.DefaultRegistry.Generation()
	require.NotNil(t, generation)
	binding, found := generation.LookupDeclaredRoute(http.MethodPost, "/api/v3/images/generations")
	require.True(t, found)
	require.Equal(t, "doubao", binding.Plugin.Meta.Key)

	for _, tc := range []struct {
		prompt    string
		wantQuota int
	}{
		{"finished", 10_000},
		{"broken", 0},
		{"unreadable", 0},
		{"stalled", 0},
		{"reserve_fails", 0},
		{"insert_fails", 0},
	} {
		t.Run(tc.prompt, func(t *testing.T) {
			require.NoError(t, database.Model(&model.User{}).Where("id = ?", 7).Update("quota", 1_000_000).Error)
			require.NoError(t, database.Where("type = ?", model.LogTypeConsume).Delete(&model.Log{}).Error)
			failTaskInsert.Store(tc.prompt == "insert_fails")
			recorder := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(recorder)
			c.Request = httptest.NewRequest(http.MethodPost, "/api/v3/images/generations", strings.NewReader(`{"model":"`+seedream+`","prompt":"`+tc.prompt+`","stream":true,`+
				`"sequential_image_generation":"auto","sequential_image_generation_options":{"max_images":3}}`))
			c.Request.Header.Set("Content-Type", "application/json")
			c.Set(pluginruntime.ContextKeyPinnedRoute, pluginruntime.PinnedRoute{Generation: generation, Plugin: binding.Plugin, Route: binding.Route})
			common.SetContextKey(c, constant.ContextKeyUserId, 7)
			common.SetContextKey(c, constant.ContextKeyUserGroup, "default")
			common.SetContextKey(c, constant.ContextKeyUsingGroup, "default")
			common.SetContextKey(c, constant.ContextKeyTokenGroup, "default")
			common.SetContextKey(c, constant.ContextKeyUserQuota, 1_000_000)
			middleware.PrepareTaskPluginRoute()(c)
			require.False(t, c.IsAborted(), recorder.Body.String())
			require.Nil(t, middleware.SetupContextForSelectedChannel(c, &channel, seedream))
			billing := &nativeRouteBilling{userID: 7}
			if tc.prompt == "reserve_fails" {
				billing.reserveErr = errors.New("token quota is not enough")
			}
			relayInfo := &relaycommon.RelayInfo{UserId: 7, UserGroup: "default", UsingGroup: "default", UserQuota: 1_000_000, TokenGroup: "default",
				OriginModelName: seedream, Billing: billing,
				TaskRelayInfo: &relaycommon.TaskRelayInfo{Action: c.GetString("task_action"), PublicTaskID: "task_" + tc.prompt, LockedChannel: &channel}}

			started := time.Now()
			outcome, taskErr := executeTaskSubmissionWith(c, relayInfo, relay.RelayTaskSubmit)
			assert.Less(t, time.Since(started), 10*time.Second, "the submission deadline bounds a relayed stream")
			assert.False(t, c.Writer.Written(), "no upstream event is forwarded")
			if tc.wantQuota == 0 {
				require.NotNil(t, taskErr)
				respondTaskSubmissionError(c, taskErr)
				assert.Contains(t, billing.events, "refund")
				assert.NotContains(t, recorder.Body.String(), "x-oss-signature=")
			} else {
				require.Nil(t, taskErr)
				assert.Equal(t, []string{"reserve", "settle"}, billing.events)
				assert.Equal(t, tc.wantQuota, outcome.Task.Quota)
				assert.Equal(t, model.TaskStatus(model.TaskStatusSuccess), outcome.Task.Status)
				presentTaskSubmission(c, outcome)
				assert.Contains(t, recorder.Body.String(), ossURL)
				assert.Contains(t, recorder.Body.String(), "x-oss-signature=")
			}
			assert.NotContains(t, recorder.Body.String(), upstream.URL)
			assert.NotContains(t, recorder.Body.String(), "partial_succeeded")
			var user model.User
			require.NoError(t, database.First(&user, 7).Error)
			assert.Equal(t, 1_000_000-tc.wantQuota, user.Quota, "the delivered images are charged")
			var consumeLogs []model.Log
			require.NoError(t, database.Where("type = ?", model.LogTypeConsume).Find(&consumeLogs).Error)
			if tc.wantQuota > 0 {
				require.Len(t, consumeLogs, 1)
				assert.Equal(t, tc.wantQuota, consumeLogs[0].Quota)
			} else {
				assert.Empty(t, consumeLogs)
			}
		})
	}
}

func TestDoubaoNativeVideoUpstreamResponse(t *testing.T) {
	const (
		path          = "/api/v3/contents/generations/tasks"
		arkID         = "task_vendor_opaque_id"
		modelName     = "doubao-seedance-1-0-pro-250528"
		submitBody    = "{\n  \"id\": \"" + arkID + "\", \"extra\": 9007199254740993\n}\n"
		queryBody     = "{\n  \"id\": \"" + arkID + "\", \"doubao-id\": \"cgt-ark-123\", \"group_ratio\": 0.41, \"status\": \"succeeded\", \"content\": {\"video_url\": \"https://cdn.example/result.mp4?signature=ark\"}, \"extra\": 9007199254740993\n}\n"
		requestBody   = "{\n  \"model\": \"" + modelName + "\", \"content\": [{\"type\":\"text\",\"text\":\"中文提示词\"}], \"generate_audio\": false, \"callback_url\": \"https://client.example/hook\", \"extra\": 9007199254740993\n}\n"
		upstreamError = "{\n  \"error\": {\"code\": \"InvalidParameter\", \"message\": \"provider detail\"}, \"request_id\": \"upstream-req\"\n}\n"
	)
	gin.SetMode(gin.TestMode)
	configureMediaDeliveryTestOSS(t, "video/mp4")
	allowPrivateTaskMediaTest(t)
	service.InitHttpClient()
	var queryCalls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		assert.Equal(t, "Bearer ark-key", r.Header.Get("Authorization"))
		switch {
		case r.Method == http.MethodPost && r.URL.Path == path:
			raw, err := io.ReadAll(r.Body)
			if !assert.NoError(t, err) {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			switch r.URL.RawQuery {
			case "reject=1":
				assert.Equal(t, requestBody, string(raw))
				w.WriteHeader(http.StatusUnprocessableEntity)
				_, _ = io.WriteString(w, upstreamError)
				return
			case "opaque=%2b%20":
				assert.Equal(t, requestBody, string(raw))
			}
			var request struct {
				Content []struct {
					Type  string `json:"type"`
					Draft struct {
						ID string `json:"id"`
					} `json:"draft_task"`
				} `json:"content"`
			}
			if !assert.NoError(t, common.Unmarshal(raw, &request)) {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			w.WriteHeader(http.StatusCreated)
			for _, item := range request.Content {
				if item.Type == "draft_task" {
					assert.Equal(t, arkID, item.Draft.ID)
					_, _ = io.WriteString(w, `{"id":"cgt-final-456"}`)
					return
				}
			}
			_, _ = io.WriteString(w, submitBody)
		case r.Method == http.MethodGet && r.URL.Path == path+"/"+arkID:
			switch r.URL.RawQuery {
			case "reject=1":
				w.WriteHeader(http.StatusTooManyRequests)
				_, _ = io.WriteString(w, upstreamError)
			default:
				assert.Equal(t, "opaque=%2b%20", r.URL.RawQuery)
				queryCalls.Add(1)
				_, _ = io.WriteString(w, queryBody)
			}
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(upstream.Close)

	previousDB, previousLogDB := model.DB, model.LOG_DB
	previousRedis, previousMemory := common.RedisEnabled, common.MemoryCacheEnabled
	previousPrices := ratio_setting.ModelPrice2JSONString()
	t.Cleanup(func() {
		model.DB, model.LOG_DB = previousDB, previousLogDB
		common.RedisEnabled, common.MemoryCacheEnabled = previousRedis, previousMemory
		require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(previousPrices))
	})
	common.RedisEnabled, common.MemoryCacheEnabled = false, false
	require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(`{"`+modelName+`":0.02}`))

	for _, dialect := range []common.DatabaseType{common.DatabaseTypeSQLite, common.DatabaseTypeMySQL, common.DatabaseTypePostgreSQL} {
		t.Run(string(dialect), func(t *testing.T) {
			var driver gorm.Dialector
			switch dialect {
			case common.DatabaseTypeSQLite:
				driver = sqlite.Open(":memory:")
			case common.DatabaseTypeMySQL:
				dsn := os.Getenv("TEST_MYSQL_DSN")
				if dsn == "" {
					t.Skip("TEST_MYSQL_DSN is not configured")
				}
				driver = mysql.Open(dsn)
			case common.DatabaseTypePostgreSQL:
				dsn := os.Getenv("TEST_POSTGRES_DSN")
				if dsn == "" {
					t.Skip("TEST_POSTGRES_DSN is not configured")
				}
				driver = postgres.Open(dsn)
			}
			database, err := gorm.Open(driver, &gorm.Config{})
			require.NoError(t, err)
			sqlDB, err := database.DB()
			require.NoError(t, err)
			t.Cleanup(func() { assert.NoError(t, sqlDB.Close()) })
			sqlDB.SetMaxOpenConns(1)
			versionQuery := "SELECT VERSION()"
			if dialect == common.DatabaseTypeSQLite {
				versionQuery = "SELECT sqlite_version()"
			}
			var version string
			require.NoError(t, database.Raw(versionQuery).Scan(&version).Error)
			t.Log(version)
			require.NoError(t, database.AutoMigrate(&model.User{}, &model.Channel{}, &model.Task{}, &model.Log{}))
			model.DB, model.LOG_DB = database, database
			previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
			common.SetDatabaseTypes(dialect, dialect)
			t.Cleanup(func() { common.SetDatabaseTypes(previousMain, previousLog) })
			user := model.User{Username: "ark-native-" + common.GetRandomString(8), AffCode: common.GetRandomString(8), Group: "default", Quota: 1_000_000}
			require.NoError(t, database.Create(&user).Error)
			t.Cleanup(func() {
				assert.NoError(t, database.Where("user_id = ?", user.Id).Delete(&model.Task{}).Error)
				assert.NoError(t, database.Where("user_id = ?", user.Id).Delete(&model.Log{}).Error)
				assert.NoError(t, database.Unscoped().Delete(&user).Error)
			})
			channel := model.Channel{Type: constant.ChannelTypeDoubaoVideo, Name: "ark-native", Key: "ark-key", BaseURL: &upstream.URL,
				Status: common.ChannelStatusEnabled, Models: modelName, Group: "default"}
			require.NoError(t, database.Create(&channel).Error)
			t.Cleanup(func() { assert.NoError(t, database.Delete(&channel).Error) })
			generation := pluginruntime.DefaultRegistry.Generation()
			require.NotNil(t, generation)

			newRequest := func(method, route, requestPath, body string, userID int) (*gin.Context, *httptest.ResponseRecorder) {
				binding, found := generation.LookupDeclaredRoute(method, route)
				require.True(t, found)
				recorder := httptest.NewRecorder()
				c, _ := gin.CreateTestContext(recorder)
				c.Request = httptest.NewRequest(method, requestPath, strings.NewReader(body))
				c.Request.Header.Set("Content-Type", "application/json")
				c.Set(pluginruntime.ContextKeyPinnedRoute, pluginruntime.PinnedRoute{Generation: generation, Plugin: binding.Plugin, Route: binding.Route})
				common.SetContextKey(c, constant.ContextKeyUserId, userID)
				common.SetContextKey(c, constant.ContextKeyUserGroup, "default")
				common.SetContextKey(c, constant.ContextKeyUsingGroup, "default")
				common.SetContextKey(c, constant.ContextKeyTokenGroup, "default")
				common.SetContextKey(c, constant.ContextKeyUserQuota, user.Quota)
				return c, recorder
			}
			c, recorder := newRequest(http.MethodPost, path, path+"?opaque=%2b%20", requestBody, user.Id)
			billing := &nativeRouteBilling{userID: user.Id}
			var publicID string
			submit := func(c *gin.Context, id string, billing *nativeRouteBilling) *taskSubmissionOutcome {
				require.Nil(t, middleware.SetupContextForSelectedChannel(c, &channel, modelName))
				info := &relaycommon.RelayInfo{UserId: user.Id, UserGroup: "default", UsingGroup: "default", UserQuota: user.Quota, TokenGroup: "default",
					OriginModelName: modelName, Billing: billing,
					TaskRelayInfo: &relaycommon.TaskRelayInfo{Action: c.GetString("task_action"), PublicTaskID: id, LockedChannel: &channel}}
				require.Nil(t, relay.ApplyChannelPin(c, info))
				outcome, taskErr := executeTaskSubmissionWith(c, info, relay.RelayTaskSubmit)
				require.Nil(t, taskErr)
				require.False(t, c.Writer.Written())
				return outcome
			}
			withTaskSubmissionLog(c, func(c *gin.Context) {
				pending := model.TaskGetAllUserTask(user.Id, 0, 10, model.SyncTaskQueryParams{Status: string(model.TaskStatusSubmitting)})
				require.Len(t, pending, 1)
				publicID = pending[0].TaskID
				middleware.PrepareTaskPluginRoute()(c)
				require.False(t, c.IsAborted(), recorder.Body.String())
				outcome := submit(c, "", billing)
				require.Equal(t, []string{"reserve", "settle"}, billing.events)
				presentTaskSubmission(c, outcome)
			})
			assert.Equal(t, int64(1), model.TaskCountAllUserTask(user.Id, model.SyncTaskQueryParams{}))
			assert.Equal(t, http.StatusCreated, recorder.Code)
			assert.Equal(t, "application/json; charset=utf-8", recorder.Header().Get("Content-Type"))
			assert.Equal(t, submitBody, recorder.Body.String())

			var persisted model.Task
			require.NoError(t, database.Where("task_id = ?", publicID).First(&persisted).Error)
			assert.Equal(t, arkID, persisted.GetUpstreamTaskID())
			before := queryCalls.Load()
			for _, candidate := range []struct {
				prefix         string
				userID, status int
			}{
				{"", user.Id, http.StatusOK}, {"/doubao", user.Id, http.StatusOK}, {"", user.Id + 1, http.StatusNotFound},
			} {
				query, reply := newRequest(http.MethodGet, candidate.prefix+path+"/:task_id", candidate.prefix+path+"/"+arkID+"?opaque=%2b%20", "", candidate.userID)
				query.Params = gin.Params{{Key: fmt.Sprintf("s%d", 5+strings.Count(candidate.prefix, "/")), Value: arkID}}
				middleware.PrepareTaskPluginRoute()(query)
				require.True(t, query.IsAborted())
				assert.Equal(t, candidate.status, reply.Code, reply.Body.String())
				if candidate.status == http.StatusOK {
					assert.Equal(t, queryBody, reply.Body.String())
				}
			}
			assert.Equal(t, before+2, queryCalls.Load())

			failedQuery, failedQueryReply := newRequest(http.MethodGet, path+"/:task_id", path+"/"+arkID+"?reject=1", "", user.Id)
			failedQuery.Params = gin.Params{{Key: "s5", Value: arkID}}
			middleware.PrepareTaskPluginRoute()(failedQuery)
			assert.Equal(t, http.StatusTooManyRequests, failedQueryReply.Code)
			assert.Equal(t, upstreamError, failedQueryReply.Body.String())

			failedSubmit, failedSubmitReply := newRequest(http.MethodPost, path, path+"?reject=1", requestBody, user.Id)
			middleware.PrepareTaskPluginRoute()(failedSubmit)
			require.False(t, failedSubmit.IsAborted())
			require.Nil(t, middleware.SetupContextForSelectedChannel(failedSubmit, &channel, modelName))
			failedInfo := &relaycommon.RelayInfo{UserId: user.Id, UserGroup: "default", UsingGroup: "default", UserQuota: user.Quota,
				TokenGroup: "default", OriginModelName: modelName, Billing: &nativeRouteBilling{userID: user.Id},
				TaskRelayInfo: &relaycommon.TaskRelayInfo{Action: failedSubmit.GetString("task_action"), LockedChannel: &channel}}
			_, taskErr := executeTaskSubmissionWith(failedSubmit, failedInfo, relay.RelayTaskSubmit)
			require.NotNil(t, taskErr)
			respondTaskSubmissionError(failedSubmit, taskErr)
			assert.Equal(t, http.StatusUnprocessableEntity, failedSubmitReply.Code)
			assert.JSONEq(t, `{"error":{"action":"change_request","type":"invalid_request_error","message":"Check the request format and the parameters supported by this model.","code":"invalid_request"}}`, failedSubmitReply.Body.String())
			assert.NotContains(t, failedSubmitReply.Body.String(), "provider detail")

			// A draft reference uses the upstream ID returned to the client,
			// while origin affinity still pins the owner task's channel.
			draft, draftReply := newRequest(http.MethodPost, "/doubao"+path, "/doubao"+path,
				`{"model":"`+modelName+`","content":[{"type":"draft_task","draft_task":{"id":"`+arkID+`"}}]}`, user.Id)
			middleware.PrepareTaskPluginRoute()(draft)
			require.False(t, draft.IsAborted(), draftReply.Body.String())
			pin, found, _ := service.GetChannelConstraints(draft).ResolvedPin()
			require.True(t, found)
			assert.Equal(t, channel.Id, pin.ChannelId)
			presentTaskSubmission(draft, submit(draft, model.GenerateTaskID(), &nativeRouteBilling{userID: user.Id}))
			assert.Equal(t, http.StatusCreated, draftReply.Code)
			assert.Equal(t, `{"id":"cgt-final-456"}`, draftReply.Body.String())

			// The same upstream receipt remains wrapped on the OpenAI route.
			videoReply := httptest.NewRecorder()
			video, _ := gin.CreateTestContext(videoReply)
			video.Request = httptest.NewRequest(http.MethodPost, "/v1/videos", strings.NewReader(`{"model":"`+modelName+`","prompt":"A lighthouse"}`))
			video.Request.Header.Set("Content-Type", "application/json")
			common.SetContextKey(video, constant.ContextKeyUserId, user.Id)
			middleware.PinTaskPluginEndpoint()(video)
			middleware.PrepareTaskPluginEndpoint()(video)
			require.False(t, video.IsAborted(), videoReply.Body.String())
			var videoID string
			withTaskSubmissionLog(video, func(c *gin.Context) {
				outcome := submit(c, "", &nativeRouteBilling{userID: user.Id})
				videoID = outcome.Task.TaskID
				presentTaskSubmission(c, outcome)
			})
			assert.Equal(t, http.StatusOK, videoReply.Code)
			assert.Contains(t, videoReply.Body.String(), `"id":"`+videoID+`"`)
			assert.NotContains(t, videoReply.Body.String(), arkID)

			// The OpenAI task sharing the vendor ID does not make the native
			// receipt ambiguous. A second exposed receipt for the owner does.
			native, err := model.GetTaskByArkVideoID(user.Id, arkID)
			require.NoError(t, err)
			require.NotNil(t, native)
			assert.Equal(t, publicID, native.TaskID)
			duplicate := model.Task{UserId: user.Id, TaskID: model.GenerateTaskID(), ChannelId: channel.Id, Platform: persisted.Platform, PrivateData: persisted.PrivateData}
			require.NoError(t, duplicate.Insert())
			query, reply := newRequest(http.MethodGet, path+"/:task_id", path+"/"+arkID, "", user.Id)
			query.Params = gin.Params{{Key: "s5", Value: arkID}}
			middleware.PrepareTaskPluginRoute()(query)
			assert.Equal(t, http.StatusNotFound, reply.Code)
			assert.Equal(t, before+2, queryCalls.Load())
		})
	}
}
