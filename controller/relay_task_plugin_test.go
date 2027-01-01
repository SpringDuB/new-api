package controller

import (
	"context"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/dto"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	pluginruntime "github.com/QuantumNous/new-api/pkg/jsplugin"
	perfmetrics "github.com/QuantumNous/new-api/pkg/perf_metrics"
	builtinplugins "github.com/QuantumNous/new-api/plugins"
	"github.com/QuantumNous/new-api/relay"
	pluginadaptor "github.com/QuantumNous/new-api/relay/channel/task/jsplugin"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
	relaytypes "github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/QuantumNous/new-api/types"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/schema"
)

type taskSubmissionTestBilling struct {
	events     *[]string
	settleErr  error
	reserveErr error
	onSettle   func()
	refunds    int
}

func (b *taskSubmissionTestBilling) Settle(int) error {
	*b.events = append(*b.events, "settle")
	if b.onSettle != nil {
		b.onSettle()
	}
	return b.settleErr
}

func (b *taskSubmissionTestBilling) Refund(*gin.Context) {
	*b.events = append(*b.events, "refund")
	b.refunds++
}

func (b *taskSubmissionTestBilling) NeedsRefund() bool        { return b.refunds == 0 }
func (b *taskSubmissionTestBilling) GetPreConsumedQuota() int { return 0 }
func (b *taskSubmissionTestBilling) Reserve(int) error {
	*b.events = append(*b.events, "reserve")
	return b.reserveErr
}

func (b *taskSubmissionTestBilling) ReserveBeforeSubmit(quota int) error { return b.Reserve(quota) }

func TestPresentTaskSubmissionUsesNativePresenterAfterPersistence(t *testing.T) {
	plugin, err := pluginruntime.CompilePlugin(`
export const meta = {apiVersion:1,key:"presenter-test",name:"Presenter",version:"1.0.0",author:{name:"Test"},models:["model"],fetchMode:"per_task",routes:[{method:"POST",path:"/vendor/jobs",type:"submit",decode:"decode",render:"created"}]};
export const native = {decode:function(ctx){return {kind:"submit",model:"model",requestBody:ctx.body.value};},created:function(ctx,task){return {data:{task_id:task.task_id},upstream:task.data};}};
export function buildSubmitRequest(){return {}} export function parseSubmitResponse(){return {taskId:"upstream"}} export function buildQueryRequest(){return {}} export function parseTaskResult(){return {status:"SUCCESS"}}
`, pluginruntime.Options{})
	require.NoError(t, err)
	priceData := types.PriceData{}
	priceData.AddOtherRatio("seconds", 5)
	task := &model.Task{TaskID: "task_public", SubmitTime: 123}
	task.SetData(map[string]any{"task_id": "upstream_private"})
	outcome := &taskSubmissionOutcome{
		Result:    &relay.TaskSubmitResult{},
		Task:      task,
		RelayInfo: &relaycommon.RelayInfo{PriceData: priceData},
	}
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodPost, "/vendor/jobs", strings.NewReader(`{"model":"model"}`))
	c.Set(pluginruntime.ContextKeyPinnedRoute, pluginruntime.PinnedRoute{Plugin: plugin, Route: plugin.Meta.Routes[0]})
	c.Set(pluginruntime.ContextKeyRouteRequest, pluginruntime.RouteRequestContext{Path: "/vendor/jobs", Method: http.MethodPost, Body: map[string]any{"kind": "json", "value": map[string]any{"model": "model"}}})

	presentTaskSubmission(c, outcome)

	assert.JSONEq(t, `{
		"data":{"task_id":"task_public"},
		"upstream":{"task_id":"upstream_private"}
	}`, recorder.Body.String())
	assert.JSONEq(t, `{"seconds":5}`, recorder.Header().Get("X-New-Api-Other-Ratios"))
}

// The submit presenter may answer with the vendor's status; a native route that
// already relayed the vendor's event stream gets nothing more.
func TestPresentTaskSubmissionHonorsReplyWrapperAndRelayedStreams(t *testing.T) {
	plugin, err := pluginruntime.CompilePlugin(`
export const meta = {apiVersion:1,key:"accepted-test",name:"Accepted",version:"1.0.0",author:{name:"Test"},models:["model"],fetchMode:"per_task",routes:[{method:"POST",path:"/vendor/jobs",type:"submit",decode:"decode",render:"created"}]};
export const native = {decode:function(ctx){return {kind:"submit",model:"model",requestBody:ctx.body.value};},created:function(ctx,task){return {__status:202,__body:{id:task.task_id}};}};
export function buildSubmitRequest(){return {}} export function parseSubmitResponse(){return {taskId:"upstream"}} export function buildQueryRequest(){return {}} export function parseTaskResult(){return {status:"SUCCESS"}}
`, pluginruntime.Options{})
	require.NoError(t, err)
	present := func(recorder *httptest.ResponseRecorder, written bool) {
		c, _ := gin.CreateTestContext(recorder)
		c.Request = httptest.NewRequest(http.MethodPost, "/vendor/jobs", strings.NewReader(`{"model":"model"}`))
		c.Set(pluginruntime.ContextKeyPinnedRoute, pluginruntime.PinnedRoute{Plugin: plugin, Route: plugin.Meta.Routes[0]})
		c.Set(pluginruntime.ContextKeyRouteRequest, pluginruntime.RouteRequestContext{Path: "/vendor/jobs", Method: http.MethodPost, Body: map[string]any{"kind": "json", "value": map[string]any{"model": "model"}}})
		if written {
			_, _ = c.Writer.WriteString("data: {}\n\n")
		}
		presentTaskSubmission(c, &taskSubmissionOutcome{Result: &relay.TaskSubmitResult{}, Task: &model.Task{TaskID: "task_public"}, RelayInfo: &relaycommon.RelayInfo{}})
	}

	accepted := httptest.NewRecorder()
	present(accepted, false)
	assert.Equal(t, http.StatusAccepted, accepted.Code)
	assert.JSONEq(t, `{"id":"task_public"}`, accepted.Body.String())

	streamed := httptest.NewRecorder()
	present(streamed, true)
	assert.Equal(t, "data: {}\n\n", streamed.Body.String())
}

func TestPresentTaskSubmissionFallbackUsesPersistedPublicID(t *testing.T) {
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	outcome := &taskSubmissionOutcome{
		Result:    &relay.TaskSubmitResult{},
		Task:      &model.Task{TaskID: "task_persisted", SubmitTime: 456},
		RelayInfo: &relaycommon.RelayInfo{OriginModelName: "video-model"},
	}

	presentTaskSubmission(c, outcome)

	assert.JSONEq(t, `{
		"id":"task_persisted",
		"task_id":"task_persisted",
		"status":"queued",
		"model":"video-model",
		"created_at":456
	}`, recorder.Body.String())
}

func TestPresentTaskSubmissionUsesHostOpenAIVideoCreateReceipt(t *testing.T) {
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/videos", nil)
	c.Set(pluginruntime.ContextKeyPinnedEndpoint, pluginruntime.PinnedEndpoint{
		Protocol:  "openai_video",
		Operation: pluginruntime.HostProtocolOperation{Name: "create"},
	})
	task := &model.Task{
		TaskID:     "task_public",
		Status:     model.TaskStatusSubmitted,
		Progress:   "0%",
		CreatedAt:  456,
		Properties: model.Properties{OriginModelName: "video-model"},
	}
	outcome := &taskSubmissionOutcome{Result: &relay.TaskSubmitResult{}, Task: task, RelayInfo: &relaycommon.RelayInfo{}}

	presentTaskSubmission(c, outcome)

	assert.JSONEq(t, `{"id":"task_public","object":"video","model":"video-model","status":"queued","progress":0,"created_at":456}`, recorder.Body.String())
	assert.NotContains(t, recorder.Body.String(), "task_id")
}

func TestPresentTaskSubmissionKeepsCompletedVideoWhenOSSDeliveryFails(t *testing.T) {
	t.Setenv("TASK_ARTIFACT_STORE_MODE", "oss")
	t.Setenv("TASK_ARTIFACT_STORE_OSS_ENDPOINT", "")
	task := &model.Task{
		TaskID:     "task_public",
		Action:     constant.TaskActionTextToVideo,
		Status:     model.TaskStatusSuccess,
		Progress:   "100%",
		CreatedAt:  456,
		Properties: model.Properties{OriginModelName: "video-model"},
		PrivateData: model.TaskPrivateData{
			ResultURL: "https://cdn.example/video.mp4?signature=private",
		},
	}
	task.SetData(map[string]any{"status": "completed", "video_url": task.GetResultURL()})
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/videos", nil)
	c.Set(pluginruntime.ContextKeyPinnedEndpoint, pluginruntime.PinnedEndpoint{
		Protocol:  "openai_video",
		Operation: pluginruntime.HostProtocolOperation{Name: "create"},
	})

	presentTaskSubmission(c, &taskSubmissionOutcome{
		Result:    &relay.TaskSubmitResult{},
		Task:      task,
		RelayInfo: &relaycommon.RelayInfo{},
	})

	assert.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
	assert.Contains(t, recorder.Body.String(), `"status":"completed"`)
	assert.NotContains(t, recorder.Body.String(), "cdn.example")
	assert.NotContains(t, recorder.Body.String(), "video_delivery_failed")
}

// Model cards read both the per-model summary and the recent_model hourly series.
func TestTaskSubmissionMarketplaceSummary(t *testing.T) {
	oldDB, oldLog := model.DB, model.LOG_DB
	oldPath, oldMaster, oldRetry := common.SQLitePath, common.IsMasterNode, common.RetryTimes
	oldMain, oldLogType := common.MainDatabaseType(), common.LogDatabaseType()
	oldRedis, oldBatch, oldConsume, oldErrors := common.RedisEnabled, common.BatchUpdateEnabled, common.LogConsumeEnabled, constant.ErrorLogEnabled
	t.Setenv("SQL_DSN", os.Getenv("TEST_TASK_METRICS_DSN"))
	t.Setenv("LOG_SQL_DSN", "")
	common.SQLitePath, common.IsMasterNode, common.RetryTimes = filepath.Join(t.TempDir(), "summary.db"), false, 1
	common.RedisEnabled, common.BatchUpdateEnabled, common.LogConsumeEnabled, constant.ErrorLogEnabled = false, false, false, false
	t.Cleanup(func() {
		model.DB, model.LOG_DB = oldDB, oldLog
		common.SetDatabaseTypes(oldMain, oldLogType)
		common.SQLitePath, common.IsMasterNode, common.RetryTimes = oldPath, oldMaster, oldRetry
		common.RedisEnabled, common.BatchUpdateEnabled, common.LogConsumeEnabled, constant.ErrorLogEnabled = oldRedis, oldBatch, oldConsume, oldErrors
	})
	require.NoError(t, model.InitDB())
	db := model.DB
	model.LOG_DB = db
	conn, err := db.DB()
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, conn.Close()) })
	require.NoError(t, db.AutoMigrate(&model.Task{}, &model.PerfMetric{}, &model.Channel{}, &model.User{}))
	name := "summary-" + common.GetUUID()
	failed := name + "-failed"
	upstream := &dto.TaskError{UpstreamSubmit: true, Code: "fail_to_fetch_task", StatusCode: 502, Message: "bad gateway"}
	for _, tc := range []struct {
		model    string
		attempts []*dto.TaskError
		status   string
		cancel   bool
	}{
		{name, []*dto.TaskError{nil}, model.TaskStatusSuccess, false},
		{name, []*dto.TaskError{nil}, model.TaskStatusSuccess, false},
		{name, []*dto.TaskError{upstream, nil}, model.TaskStatusSuccess, false},
		{name, []*dto.TaskError{upstream, upstream}, "", false},
		{name, []*dto.TaskError{nil}, "", false}, // An async receipt is not yet a success.
		{name, []*dto.TaskError{{UpstreamSubmit: true, Code: "fail_to_fetch_task", StatusCode: 400}}, "", false},
		{name, []*dto.TaskError{{Code: "insufficient_user_quota", StatusCode: 403, NoRetry: true}}, "", false},
		{name, []*dto.TaskError{upstream}, "", true},
		{name, []*dto.TaskError{{UpstreamSubmit: true, Code: "fail_to_fetch_task", StatusCode: 500, NoRetry: true, Message: `{"error":{"type":"invalid_request_error","code":"content_filter","message":"filtered"}}`}}, "", false},
		{failed, []*dto.TaskError{upstream, upstream}, "", false},
		{failed, []*dto.TaskError{nil}, model.TaskStatusFailure, false},
	} {
		c := taskSubmissionTestContext()
		ctx, cancel := context.WithCancel(c.Request.Context())
		c.Request = c.Request.WithContext(ctx)
		info := taskSubmissionRelayInfo(nil)
		info.PublicTaskID = model.GenerateTaskID()
		info.OriginModelName = tc.model
		info.StartTime = time.Now()
		info.LockedChannel.(*model.Channel).Key = "fixture"
		calls := 0
		outcome, taskErr := executeTaskSubmissionWith(c, info, func(*gin.Context, *relaycommon.RelayInfo) (*relay.TaskSubmitResult, *dto.TaskError) {
			require.Less(t, calls, len(tc.attempts))
			e := tc.attempts[calls]
			calls++
			if tc.cancel {
				cancel()
			}
			if e != nil {
				return nil, e
			}
			res := &relay.TaskSubmitResult{Platform: "plugin", UpstreamTaskID: "upstream"}
			if tc.status != "" {
				res.Immediate = &relaycommon.TaskInfo{Status: tc.status}
			}
			return res, nil
		})
		cancel()
		require.Equal(t, len(tc.attempts), calls)
		if tc.attempts[calls-1] != nil {
			require.NotNil(t, taskErr)
		} else {
			require.Nil(t, taskErr)
			require.NotNil(t, outcome)
		}
	}
	// Exercise the real plugin parser, including a failure nested by a chained gateway.
	source, err := builtinplugins.Source("lecapi")
	require.NoError(t, err)
	plugin, err := pluginruntime.NewRegistry().RegisterFactory(source, pluginruntime.Options{Key: "lecapi"})
	require.NoError(t, err)
	const policy = `{"success":false,"error":{"code":"content_policy_violation","message":"Content was filtered"}}`
	perfmetrics.RecordTaskSubmissionFailure(context.Background(), &relaycommon.RelayInfo{OriginModelName: name, UsingGroup: "default"}, &dto.TaskError{UpstreamSubmit: true, Code: "fail_to_fetch_task", StatusCode: 422, Message: policy})
	perfmetrics.RecordTaskSubmissionFailure(t.Context(), &relaycommon.RelayInfo{OriginModelName: name, UsingGroup: "default"}, &dto.TaskError{
		UpstreamSubmit: true, Code: "fail_to_fetch_task", StatusCode: 502, Message: "Bad Gateway",
		UpstreamReply: &dto.TaskUpstreamReply{Body: []byte(`{"code":"InvalidParameter","message":"invalid seed"}`)},
	})
	for _, body := range []string{
		`{"error":{"code":"InputTextSensitiveContentDetected"}}`,
		`{"code":"content_policy_violation","message":"blocked"}`,
		`{"error":{"message":"内容审查未通过，请修改输入"}}`,
		`{"error_code":"copyright_restriction","error":{"message":"blocked"}}`,
		`{"error":{"code":"fail_to_fetch_task","message":"{\"error\":{\"code\":\"PROVIDER_REJECTED\",\"message\":\"Model does not support video reference assets\"}}"}}`,
	} {
		perfmetrics.RecordTaskSubmissionFailure(t.Context(), &relaycommon.RelayInfo{OriginModelName: name, UsingGroup: "default"}, &dto.TaskError{UpstreamSubmit: true, Code: "fail_to_fetch_task", StatusCode: 502, Message: body})
	}
	adaptor := pluginadaptor.New(plugin)
	adaptor.Init(taskSubmissionRelayInfo(nil))
	for _, body := range []string{
		`{"status":"failed","error":{"code":"content_policy_violation","message":"blocked"}}`,
		`{"object":"lecapi.task","status":"failed","output":{"error":{"type":"moderation_blocked"}}}`,
		`{"status":"failed","error_code":"OutputVideoSensitiveContentDetected","error_message":"blocked"}`,
		`{"status":"failed","fail_reason":"生成内容未通过审核，请调整提示词"}`,
		`{"status":"failed","error":{"code":"copyright_violation"}}`,
		`{"status":"failed","error":{"code":"PROVIDER_REJECTED","message":"参考素材数量超过所选模型限制，请减少参考图片、视频或音频的数量后重试"}}`,
		`{"status":"failed","error":{"type":"invalid_reference_image"}}`,
		`{"object":"lecapi.task","status":"failed","fail_reason":"参考素材不合规","output":{}}`,
		`{"status":"failed","error":"Content moderation failed"}`,
		`{"status":"failed","fail_reason":"参数不合规，请检查时长"}`,
		`{"status":"failed","fail_reason":"素材不符合要求，请重新上传"}`,
	} {
		task := &model.Task{Status: model.TaskStatusFailure, Group: "default", Properties: model.Properties{OriginModelName: name}}
		result, err := adaptor.ParseTaskResult(task, &http.Response{StatusCode: http.StatusOK}, []byte(body))
		require.NoError(t, err)
		require.Equal(t, model.TaskStatusFailure, result.Status)
		perfmetrics.RecordTaskResult(task, result)
	}
	// Video Specials keeps the diagnostic generic and supplies a separate reason code.
	videoSource, err := builtinplugins.Source("g7zy")
	require.NoError(t, err)
	videoPlugin, err := pluginruntime.NewRegistry().RegisterFactory(videoSource, pluginruntime.Options{Key: "g7zy"})
	require.NoError(t, err)
	videoTask := &model.Task{Status: model.TaskStatusFailure, Group: "default", Properties: model.Properties{OriginModelName: name}}
	videoTask.PrivateData.UpstreamTaskID = "test-video"
	videoResult, err := pluginadaptor.New(videoPlugin).ParseTaskResult(videoTask, &http.Response{StatusCode: http.StatusOK}, []byte(`{"id":"test-video","status":"failed","error_code":"VIDEO_CANVAS_MEDIA_COUNT_LIMIT","error_message":"画布参考音视频合计数量超限"}`))
	require.NoError(t, err)
	require.Equal(t, model.TaskStatusFailure, videoResult.Status)
	assert.Equal(t, "Video generation failed", videoResult.Reason)
	perfmetrics.RecordTaskResult(videoTask, videoResult)

	for _, tc := range []struct{ model, body, reason string }{
		{name, policy, "Content was rejected by the upstream safety check. Change the prompt or reference media and try again."},
		{name, `{"object":"lecapi.task","output":{"error":{"type":"invalid_request_error","message":"bad parameter"}}}`, "bad parameter"},
		{name, `{"status":"failed","error_code":"copyright_violation","error_message":"blocked"}`, "blocked"},
		{failed, `{"success":false,"error":{"code":"server_error","type":"invalid_request_error","message":"Content was filtered"}}`, "Content was filtered"},
	} {
		c := taskSubmissionTestContext()
		info := taskSubmissionRelayInfo(nil)
		info.PublicTaskID, info.OriginModelName, info.StartTime = model.GenerateTaskID(), tc.model, time.Now()
		info.UpstreamModelName = "ty-seedream-5-5"
		info.LockedChannel.(*model.Channel).Key = "fixture"
		outcome, taskErr := executeTaskSubmissionWith(c, info, func(c *gin.Context, info *relaycommon.RelayInfo) (*relay.TaskSubmitResult, *dto.TaskError) {
			adaptor := pluginadaptor.New(plugin)
			adaptor.Init(info)
			parsed, err := adaptor.ParseResponse(c, &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(tc.body))}, info)
			require.Nil(t, err)
			return &relay.TaskSubmitResult{Platform: "lecapi", UpstreamTaskID: parsed.UpstreamTaskID, Immediate: parsed.Immediate, TaskData: parsed.TaskData}, nil
		})
		require.Nil(t, taskErr)
		require.Equal(t, model.TaskStatusFailure, string(outcome.Task.Status))
		assert.Equal(t, tc.reason, outcome.Task.FailReason)
	}
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/perf-metrics/summary?hours=24&recent_model="+name+"&recent_model="+failed, nil)
	GetPerfMetricsSummary(c)
	require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
	var response struct {
		Success bool
		Data    perfmetrics.SummaryAllResult
	}
	require.NoError(t, common.DecodeJson(recorder.Body, &response))
	require.True(t, response.Success)
	for _, want := range []struct {
		name     string
		requests int64
		rate     float64
	}{{name, 4, 75}, {failed, 3, 0}} {
		idx := slices.IndexFunc(response.Data.Models, func(m perfmetrics.ModelSummary) bool { return m.ModelName == want.name })
		require.NotEqual(t, -1, idx, want.name)
		m := response.Data.Models[idx]
		assert.Equal(t, want.requests, m.RequestCount)
		assert.Equal(t, want.rate, m.SuccessRate)
		pts := response.Data.RecentSuccessSeries[want.name]
		require.Len(t, pts, 1)
		assert.Equal(t, want.rate, pts[0].SuccessRate)
		assert.Equal(t, pts, m.RecentSuccessSeries)
	}
}

func TestExecuteTaskSubmissionRefundsWhenInsertFails(t *testing.T) {
	events := make([]string, 0, 3)
	database := setupTaskSubmissionDatabase(t, false, &events)
	_ = database
	billing := &taskSubmissionTestBilling{events: &events}
	c := taskSubmissionTestContext()
	info := taskSubmissionRelayInfo(billing)

	outcome, taskErr := executeTaskSubmissionWith(c, info, func(*gin.Context, *relaycommon.RelayInfo) (*relay.TaskSubmitResult, *dto.TaskError) {
		return &relay.TaskSubmitResult{
			UpstreamTaskID: "upstream_private",
			Platform:       constant.TaskPlatform("plugin"),
		}, nil
	})

	assert.Nil(t, outcome)
	require.NotNil(t, taskErr)
	assert.Equal(t, "task_insert_failed", taskErr.Code)
	assert.Equal(t, []string{"reserve", "insert", "refund"}, events)
	assert.Equal(t, 1, billing.refunds)
	assert.False(t, c.Writer.Written())
}

func TestExecuteTaskSubmissionSettlementFailureStaysDurableAndWritesNothing(t *testing.T) {
	events := make([]string, 0, 3)
	database := setupTaskSubmissionDatabase(t, true, &events)
	billing := &taskSubmissionTestBilling{events: &events, settleErr: errors.New("settlement failed")}
	c := taskSubmissionTestContext()
	info := taskSubmissionRelayInfo(billing)

	outcome, taskErr := executeTaskSubmissionWith(c, info, func(*gin.Context, *relaycommon.RelayInfo) (*relay.TaskSubmitResult, *dto.TaskError) {
		return &relay.TaskSubmitResult{
			UpstreamTaskID: "upstream_private",
			Platform:       constant.TaskPlatform("plugin"),
		}, nil
	})

	assert.Nil(t, outcome)
	require.NotNil(t, taskErr)
	assert.Equal(t, "task_billing_settlement_failed", taskErr.Code)
	assert.Equal(t, []string{"reserve", "insert", "settle"}, events)
	assert.Zero(t, billing.refunds)
	var count int64
	require.NoError(t, database.Model(&model.Task{}).Where("task_id = ?", "task_public").Count(&count).Error)
	assert.Equal(t, int64(1), count)
	assert.False(t, c.Writer.Written())
}

func TestExecuteTaskSubmissionPersistsPinnedPluginProvenance(t *testing.T) {
	events := make([]string, 0, 3)
	database := setupTaskSubmissionDatabase(t, true, &events)
	previousLogConsumeEnabled := common.LogConsumeEnabled
	common.LogConsumeEnabled = false
	t.Cleanup(func() { common.LogConsumeEnabled = previousLogConsumeEnabled })

	c := taskSubmissionTestContext()
	c.Request = httptest.NewRequest(http.MethodPost, "/plugin/submit", strings.NewReader(`{"prompt":"original-client","seed":0,"enabled":false}`))
	c.Request.Header.Set("Content-Type", "application/json")
	c.Set(common.RequestIdKey, "request-public")
	c.Set(pluginruntime.ContextKeyPinnedPlugin, pluginruntime.PinnedPlugin{
		Generation: &pluginruntime.RoutingGeneration{Number: 42},
		Plugin: &pluginruntime.LoadedPlugin{Meta: pluginruntime.Meta{
			Key:        "document-parser",
			Name:       "Document Parser",
			Version:    "1.2.3",
			APIVersion: 1,
			Author: pluginruntime.AuthorMeta{
				Name: "Community Author",
				URL:  "https://plugins.example/author",
			},
		}},
	})
	billing := &taskSubmissionTestBilling{events: &events}
	info := taskSubmissionRelayInfo(billing)

	outcome, taskErr := executeTaskSubmissionWith(c, info, func(*gin.Context, *relaycommon.RelayInfo) (*relay.TaskSubmitResult, *dto.TaskError) {
		return &relay.TaskSubmitResult{
			UpstreamTaskID: "upstream-private",
			Platform:       constant.TaskPlatform("document-parser"),
		}, nil
	})

	require.Nil(t, taskErr)
	require.NotNil(t, outcome)
	require.NotNil(t, outcome.Task.PrivateData.Execution)
	require.NotNil(t, outcome.Task.PrivateData.Execution.TaskPlugin)
	assert.Equal(t, "request-public", outcome.Task.PrivateData.Execution.RequestID)
	assert.Equal(t, "/plugin/submit", outcome.Task.PrivateData.Execution.RequestPath)
	assert.Equal(t, "1.2.3", outcome.Task.PrivateData.Execution.TaskPlugin.Version)
	assert.Equal(t, uint64(42), outcome.Task.PrivateData.Execution.TaskPlugin.Generation)
	require.NotNil(t, outcome.Task.PrivateData.Execution.TaskPlugin.Author)
	assert.Equal(t, "Community Author", outcome.Task.PrivateData.Execution.TaskPlugin.Author.Name)
	assert.Equal(t, "https://plugins.example/author", outcome.Task.PrivateData.Execution.TaskPlugin.Author.URL)

	var stored model.Task
	require.NoError(t, database.Where("task_id = ?", "task_public").First(&stored).Error)
	require.NotNil(t, stored.PrivateData.Execution)
	require.NotNil(t, stored.PrivateData.Execution.TaskPlugin)
	assert.Equal(t, "document-parser", stored.PrivateData.Execution.TaskPlugin.Key)
	require.NotNil(t, stored.PrivateData.Execution.TaskPlugin.Author)
	assert.Equal(t, "Community Author", stored.PrivateData.Execution.TaskPlugin.Author.Name)
	assert.Equal(t, "upstream-private", stored.PrivateData.UpstreamTaskID)
	require.NotNil(t, stored.PrivateData.ClientRequest)
	assert.JSONEq(t, `{"prompt":"original-client","seed":0,"enabled":false}`, string(stored.PrivateData.ClientRequest.Body))
}

// A submit route declaring retainResult: false persists the task row for
// billing but never writes the upstream snapshot for an immediate terminal
// result, while the in-memory task still carries it for the presenter. An
// asynchronous result on the same route is retained because polling and
// retrieval depend on it.
func TestExecuteTaskSubmissionHonorsRouteRetainResult(t *testing.T) {
	retainFalse := false
	for _, tc := range []struct {
		name          string
		immediate     *relaycommon.TaskInfo
		wantDiscarded bool
	}{
		{"immediate success is discarded", &relaycommon.TaskInfo{Status: model.TaskStatusSuccess, Progress: "100%"}, true},
		{"immediate failure is discarded", &relaycommon.TaskInfo{Status: model.TaskStatusFailure, Reason: "rejected"}, true},
		{"asynchronous result is retained", nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			events := make([]string, 0, 3)
			database, _ := openTaskDialectDatabase(t, &model.Task{}, &model.User{}, &model.Channel{})
			previousDB := model.DB
			model.DB = database
			t.Cleanup(func() { model.DB = previousDB })
			previousLogConsumeEnabled := common.LogConsumeEnabled
			common.LogConsumeEnabled = false
			t.Cleanup(func() { common.LogConsumeEnabled = previousLogConsumeEnabled })

			c := taskSubmissionTestContext()
			c.Set(pluginruntime.ContextKeyPinnedRoute, pluginruntime.PinnedRoute{
				Plugin: &pluginruntime.LoadedPlugin{Meta: pluginruntime.Meta{Key: "sync-images"}},
				Route:  pluginruntime.Route{Method: http.MethodPost, Path: "/sync/images", Type: pluginruntime.RouteTypeSubmit, RetainResult: &retainFalse},
			})
			info := taskSubmissionRelayInfo(&taskSubmissionTestBilling{events: &events})
			upstream := []byte(`{"data":[{"url":"https://cdn.example/a.png"}]}`)

			outcome, taskErr := executeTaskSubmissionWith(c, info, func(*gin.Context, *relaycommon.RelayInfo) (*relay.TaskSubmitResult, *dto.TaskError) {
				return &relay.TaskSubmitResult{
					UpstreamTaskID: "task_public",
					Platform:       constant.TaskPlatform("sync-images"),
					TaskData:       upstream,
					Immediate:      tc.immediate,
				}, nil
			})
			require.Nil(t, taskErr)
			require.NotNil(t, outcome)
			assert.JSONEq(t, string(upstream), string(outcome.Task.Data), "presenter keeps the in-memory snapshot")
			assert.Equal(t, tc.wantDiscarded, outcome.Task.PrivateData.ResultDiscarded)
			assert.Equal(t, !tc.wantDiscarded, outcome.Task.ResultRetrievable())

			var stored model.Task
			require.NoError(t, database.Where("task_id = ?", "task_public").First(&stored).Error)
			assert.Equal(t, tc.wantDiscarded, stored.PrivateData.ResultDiscarded)
			var nullCount int64
			require.NoError(t, database.Model(&model.Task{}).Where("task_id = ? AND data IS NULL", "task_public").Count(&nullCount).Error)
			if tc.wantDiscarded {
				assert.Equal(t, int64(1), nullCount, "snapshot column must stay NULL")
				artifacts, err := projectTaskArtifacts(&stored)
				require.NoError(t, err)
				assert.Empty(t, artifacts)
			} else {
				assert.Equal(t, int64(0), nullCount)
				assert.JSONEq(t, string(upstream), string(stored.Data))
			}
			listed := model.TaskGetAllUserTask(1, 0, 10, model.SyncTaskQueryParams{})
			require.Len(t, listed, 1)
			assert.Empty(t, listed[0].Data, "task lists never select the snapshot column")
		})
	}
}

func TestExecuteTaskSubmissionRefundsCancellationBeforeDurableBarrier(t *testing.T) {
	events := make([]string, 0, 2)
	setupTaskSubmissionDatabase(t, true, &events)
	billing := &taskSubmissionTestBilling{events: &events}
	c := taskSubmissionTestContext()
	requestContext, cancel := context.WithCancel(c.Request.Context())
	c.Request = c.Request.WithContext(requestContext)
	info := taskSubmissionRelayInfo(billing)

	outcome, taskErr := executeTaskSubmissionWith(c, info, func(*gin.Context, *relaycommon.RelayInfo) (*relay.TaskSubmitResult, *dto.TaskError) {
		cancel()
		return &relay.TaskSubmitResult{
			UpstreamTaskID: "upstream_private",
			Platform:       constant.TaskPlatform("plugin"),
		}, nil
	})

	assert.Nil(t, outcome)
	require.NotNil(t, taskErr)
	assert.Equal(t, "request_cancelled", taskErr.Code)
	assert.Equal(t, []string{"refund"}, events)
	assert.Equal(t, 1, billing.refunds)
	assert.False(t, c.Writer.Written())
}

func TestExecuteTaskSubmissionDisconnectBeforeUpstreamAcceptanceSkipsSubmitAndRefunds(t *testing.T) {
	events := make([]string, 0, 1)
	setupTaskSubmissionDatabase(t, true, &events)
	billing := &taskSubmissionTestBilling{events: &events}
	c := taskSubmissionTestContext()
	requestContext, cancel := context.WithCancel(c.Request.Context())
	cancel()
	c.Request = c.Request.WithContext(requestContext)
	info := taskSubmissionRelayInfo(billing)
	submitted := false

	outcome, taskErr := executeTaskSubmissionWith(c, info, func(*gin.Context, *relaycommon.RelayInfo) (*relay.TaskSubmitResult, *dto.TaskError) {
		submitted = true
		return nil, nil
	})

	assert.Nil(t, outcome)
	require.NotNil(t, taskErr)
	assert.Equal(t, "request_cancelled", taskErr.Code)
	assert.False(t, submitted)
	assert.Equal(t, []string{"refund"}, events)
	assert.Equal(t, 1, billing.refunds)
	assert.False(t, c.Writer.Written())
}

func TestExecuteTaskSubmissionCallerCancellationDuringSubmitRefundsBeforeDurableBarrier(t *testing.T) {
	events := make([]string, 0, 1)
	setupTaskSubmissionDatabase(t, true, &events)
	billing := &taskSubmissionTestBilling{events: &events}
	c := taskSubmissionTestContext()
	requestContext, cancel := context.WithCancel(c.Request.Context())
	c.Request = c.Request.WithContext(requestContext)
	info := taskSubmissionRelayInfo(billing)
	submitStarted := make(chan struct{})
	done := make(chan struct{})
	var outcome *taskSubmissionOutcome
	var taskErr *dto.TaskError

	go func() {
		defer close(done)
		outcome, taskErr = executeTaskSubmissionWith(c, info, func(c *gin.Context, _ *relaycommon.RelayInfo) (*relay.TaskSubmitResult, *dto.TaskError) {
			close(submitStarted)
			<-c.Request.Context().Done()
			return nil, service.TaskErrorWrapperLocal(c.Request.Context().Err(), "do_request_failed", http.StatusInternalServerError)
		})
	}()
	select {
	case <-submitStarted:
	case <-time.After(2 * time.Second):
		require.FailNow(t, "submission did not start")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		require.FailNow(t, "submission did not stop after disconnect")
	}

	assert.Nil(t, outcome)
	require.NotNil(t, taskErr)
	assert.Equal(t, "request_cancelled", taskErr.Code)
	assert.Equal(t, []string{"refund"}, events)
	assert.Equal(t, 1, billing.refunds)
	assert.False(t, c.Writer.Written())
}

func TestExecuteTaskSubmissionDisconnectAfterDurableInsertDoesNotRefund(t *testing.T) {
	events := make([]string, 0, 3)
	database := setupTaskSubmissionDatabase(t, true, &events)
	previousLogConsumeEnabled := common.LogConsumeEnabled
	common.LogConsumeEnabled = false
	t.Cleanup(func() { common.LogConsumeEnabled = previousLogConsumeEnabled })
	c := taskSubmissionTestContext()
	requestContext, cancel := context.WithCancel(c.Request.Context())
	c.Request = c.Request.WithContext(requestContext)
	billing := &taskSubmissionTestBilling{
		events:   &events,
		onSettle: cancel,
	}
	info := taskSubmissionRelayInfo(billing)

	outcome, taskErr := executeTaskSubmissionWith(c, info, func(*gin.Context, *relaycommon.RelayInfo) (*relay.TaskSubmitResult, *dto.TaskError) {
		return &relay.TaskSubmitResult{
			UpstreamTaskID: "upstream_private",
			Platform:       constant.TaskPlatform("plugin"),
		}, nil
	})

	require.Nil(t, taskErr)
	require.NotNil(t, outcome)
	assert.Equal(t, "task_public", outcome.Task.TaskID)
	assert.Equal(t, []string{"reserve", "insert", "settle"}, events)
	assert.Zero(t, billing.refunds)
	var count int64
	require.NoError(t, database.Model(&model.Task{}).Where("task_id = ?", "task_public").Count(&count).Error)
	assert.Equal(t, int64(1), count)
	assert.False(t, c.Writer.Written())
}

// setupTaskSubmissionDatabase opens the dialect selected by
// TEST_TASK_DB_DIALECT (SQLite in memory by default) and records every task
// INSERT in events so tests can assert the reserve → insert → settle order.
// Without migrate the task table does not exist and inserts fail.
func setupTaskSubmissionDatabase(t *testing.T, migrate bool, events *[]string) *gorm.DB {
	t.Helper()
	previousDB := model.DB
	var models []any
	if migrate {
		models = append(models, &model.Task{})
	}
	database, _ := openTaskDialectDatabase(t, models...)
	require.NoError(t, database.Callback().Create().Before("gorm:create").Register("test:task-submit-order", func(*gorm.DB) {
		*events = append(*events, "insert")
	}))
	model.DB = database
	t.Cleanup(func() { model.DB = previousDB })
	return database
}

func taskSubmissionTestContext() *gin.Context {
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodPost, "/plugin/submit", strings.NewReader(`{}`))
	return c
}

func taskSubmissionRelayInfo(billing relaycommon.BillingSettler) *relaycommon.RelayInfo {
	return &relaycommon.RelayInfo{
		UserId:          1,
		UsingGroup:      "default",
		OriginModelName: "plugin-model",
		Billing:         billing,
		TaskRelayInfo: &relaycommon.TaskRelayInfo{
			PublicTaskID:  "task_public",
			LockedChannel: &model.Channel{Id: 1, Type: constant.ChannelTypeTaskPlugin, Name: "plugin"},
		},
		ChannelMeta: &relaycommon.ChannelMeta{ChannelId: 1, ChannelType: constant.ChannelTypeTaskPlugin},
	}
}

// Uses the real submit adaptor, expression evaluator, BillingSession, task row
// and consume log. Set TEST_TASK_DB_DIALECT plus TEST_MYSQL_DSN or
// TEST_POSTGRES_DSN to exercise the same contract on an external test database.
// Unique table prefixes keep the fixture isolated from all existing tables.
// openTaskDialectDatabase opens the engine selected by TEST_TASK_DB_DIALECT
// (default SQLite in memory; MySQL and PostgreSQL through TEST_MYSQL_DSN and
// TEST_POSTGRES_DSN) with a unique table prefix, migrates the given models and
// drops them on cleanup. It logs the engine version so database verification
// runs leave a record.
func openTaskDialectDatabase(t *testing.T, models ...any) (*gorm.DB, common.DatabaseType) {
	t.Helper()
	dialect := common.DatabaseType(os.Getenv("TEST_TASK_DB_DIALECT"))
	var driver gorm.Dialector
	switch dialect {
	case "", common.DatabaseTypeSQLite:
		dialect = common.DatabaseTypeSQLite
		driver = sqlite.Open(":memory:")
	case common.DatabaseTypeMySQL:
		require.NotEmpty(t, os.Getenv("TEST_MYSQL_DSN"))
		driver = mysql.Open(os.Getenv("TEST_MYSQL_DSN"))
	case common.DatabaseTypePostgreSQL:
		require.NotEmpty(t, os.Getenv("TEST_POSTGRES_DSN"))
		driver = postgres.New(postgres.Config{DSN: os.Getenv("TEST_POSTGRES_DSN"), PreferSimpleProtocol: true})
	default:
		t.Fatalf("unsupported test dialect %q", dialect)
	}
	db, err := gorm.Open(driver, &gorm.Config{NamingStrategy: schema.NamingStrategy{TablePrefix: fmt.Sprintf("tsubmit_%d_", time.Now().UnixNano())}})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	require.NoError(t, db.AutoMigrate(models...))
	t.Cleanup(func() { require.NoError(t, db.Migrator().DropTable(models...)) })
	var version string
	if dialect == common.DatabaseTypeSQLite {
		require.NoError(t, db.Raw("SELECT sqlite_version()").Scan(&version).Error)
	} else {
		require.NoError(t, db.Raw("SELECT version()").Scan(&version).Error)
	}
	t.Logf("database: %s %s", dialect, version)
	return db, dialect
}

func TestImmediateTaskSettlementDatabase(t *testing.T) {
	db, dialect := openTaskDialectDatabase(t, &model.User{}, &model.Channel{}, &model.Task{}, &model.Log{})
	oldDB, oldLogDB := model.DB, model.LOG_DB
	oldMain, oldLog := common.MainDatabaseType(), common.LogDatabaseType()
	oldRedis, oldMemory, oldBatch, oldConsume, oldExport := common.RedisEnabled, common.MemoryCacheEnabled, common.BatchUpdateEnabled, common.LogConsumeEnabled, common.DataExportEnabled
	model.DB, model.LOG_DB = db, db
	common.SetDatabaseTypes(dialect, dialect)
	common.RedisEnabled, common.MemoryCacheEnabled, common.BatchUpdateEnabled, common.LogConsumeEnabled, common.DataExportEnabled = false, false, false, true, false
	t.Cleanup(func() {
		model.DB, model.LOG_DB = oldDB, oldLogDB
		common.SetDatabaseTypes(oldMain, oldLog)
		common.RedisEnabled, common.MemoryCacheEnabled, common.BatchUpdateEnabled, common.LogConsumeEnabled, common.DataExportEnabled = oldRedis, oldMemory, oldBatch, oldConsume, oldExport
	})

	const expression = `u("units") == 7 ? tier("missing", u("missing") * 1.0) : u("units") == 8 ? tier("invalid", -1.0) : u("units") > 3 ? tier("bulk", u("units") * 0.01) : tier("small", u("units") * 0.01)`
	withTieredBillingConfig(t, map[string]string{"document-model": "tiered_expr"}, map[string]string{"document-model": expression})
	const source = `
export const meta={apiVersion:1,key:"generic-settlement",name:"Generic settlement",version:"1.0.0",author:{name:"Test"},models:["document-model"],fetchMode:"per_task",usageSchema:{units:{type:"number",unit:"count"}}};
export function buildSubmitRequest(ctx){return {url:ctx.baseUrl+"/compile",body:ctx.requestBody};}
export function parseSubmitResponse(ctx,resp){return {taskId:"vendor-job",taskData:resp.body,immediate:{status:resp.body.status,reason:"provider rejected job"}};}
export function extractUsage(){return {units:4};}
export function extractUsageOnComplete(ctx,result,body){return body.usage;}
export function parseTaskResult(){throw new Error("completed submissions must not poll");}
export function buildQueryRequest(){throw new Error("completed submissions must not poll");}
`
	plugin, err := pluginruntime.CompilePlugin(source, pluginruntime.Options{})
	require.NoError(t, err)
	for index, tc := range []struct {
		name, status string
		actual       any
		count        float64
	}{
		{"partial", "SUCCESS", 2, 2}, {"zero", "SUCCESS", 0, 0}, {"larger", "SUCCESS", 6, 6},
		{"invalid usage", "SUCCESS", -1, 4}, {"expression failure", "SUCCESS", 7, 4}, {"negative result", "SUCCESS", 8, 4}, {"missing usage", "SUCCESS", nil, 4}, {"failed", "FAILURE", 9, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				body := map[string]any{"status": tc.status}
				if tc.actual != nil {
					body["usage"] = map[string]any{"units": tc.actual}
				}
				encoded, err := common.Marshal(body)
				if err != nil {
					panic(err)
				}
				_, _ = w.Write(encoded)
			}))
			defer server.Close()
			initial := int(20 * common.QuotaPerUnit)
			user := model.User{Username: fmt.Sprintf("task_user_%d", index), AffCode: fmt.Sprintf("task_aff_%d", index), Quota: initial}
			require.NoError(t, db.Create(&user).Error)
			ch := model.Channel{Name: "test provider", Type: constant.ChannelTypeTaskPlugin}
			require.NoError(t, db.Create(&ch).Error)
			c := taskSubmissionTestContext()
			c.Set("group", "default")
			c.Set("username", user.Username)
			c.Set("task_request", map[string]any{"model": "document-model"})
			c.Set(pluginruntime.ContextKeyPinnedPlugin, pluginruntime.PinnedPlugin{Plugin: plugin})
			common.SetContextKey(c, constant.ContextKeyOriginalModel, "document-model")
			common.SetContextKey(c, constant.ContextKeyChannelBaseUrl, server.URL)
			common.SetContextKey(c, constant.ContextKeyChannelId, ch.Id)
			common.SetContextKey(c, constant.ContextKeyChannelType, ch.Type)
			info := taskSubmissionRelayInfo(nil)
			info.UserId = user.Id
			info.OriginModelName = "document-model"
			info.UserGroup = "default"
			info.UsingGroup = "default"
			info.IsPlayground = true
			info.UserSetting.BillingPreference = "wallet_only"
			info.PublicTaskID = model.GenerateTaskID()
			info.LockedChannel = &ch
			outcome, taskErr := executeTaskSubmission(c, info)
			require.Nil(t, taskErr)
			require.NotNil(t, outcome)
			want := common.QuotaRound(tc.count * 0.01 * common.QuotaPerUnit)
			assert.Equal(t, want, outcome.Result.Quota)
			assert.Equal(t, want, info.PriceData.Quota)
			var stored model.Task
			require.NoError(t, db.Where("task_id = ?", info.PublicTaskID).First(&stored).Error)
			assert.Equal(t, want, stored.Quota)
			assert.Equal(t, model.TaskStatus(tc.status), stored.Status)
			assert.Positive(t, stored.FinishTime)
			assert.Equal(t, float64(4), info.TieredBillingSnapshot.EstimatedQuotaBeforeGroup/(0.01*common.QuotaPerUnit))
			if tc.status == "SUCCESS" {
				assert.Equal(t, tc.count, stored.PrivateData.BillingContext.TieredSnapshot.UsageFacts["units"])
			}
			var updated model.User
			require.NoError(t, db.First(&updated, user.Id).Error)
			assert.Equal(t, initial-want, updated.Quota)
			assert.Equal(t, want, updated.UsedQuota)
			var logs []model.Log
			require.NoError(t, db.Where("user_id = ?", user.Id).Find(&logs).Error)
			require.Len(t, logs, 1)
			assert.Equal(t, want, logs[0].Quota)
			var other map[string]any
			require.NoError(t, common.UnmarshalJsonStr(logs[0].Other, &other))
			if tc.status == "SUCCESS" {
				assert.Equal(t, tc.count, other["usage_facts"].(map[string]any)["units"])
			}
			assert.False(t, c.Writer.Written(), "presentation must follow persistence and settlement")
			require.NoError(t, info.Billing.Settle(want))
			info.Billing.Refund(c)
			require.NoError(t, db.First(&updated, user.Id).Error)
			assert.Equal(t, initial-want, updated.Quota, "terminal settlement is idempotent")
		})
	}
}

func TestAcceptedSubmitStreamNeverRetries(t *testing.T) {
	c := taskSubmissionTestContext()
	assert.Equal(t, service.PolicyDecision{Action: "stop", Reason: "task_accepted", Source: "system"}, decideTaskRetry(c, &dto.TaskError{StatusCode: 502, LocalError: true, NoRetry: true}, 3))
}

// Local task rejections carry a message but no cause; the response and the
// decision record must still be produced.
func TestRespondTaskSubmissionErrorWithoutCause(t *testing.T) {
	previousErrorLog := constant.ErrorLogEnabled
	constant.ErrorLogEnabled = false
	t.Cleanup(func() { constant.ErrorLogEnabled = previousErrorLog })
	c := taskSubmissionTestContext()
	taskErr := &dto.TaskError{Code: "get_channel_failed", Message: "no channel", StatusCode: http.StatusServiceUnavailable, LocalError: true}
	require.NotPanics(t, func() { respondTaskSubmissionError(c, taskErr) })
	assert.Equal(t, http.StatusServiceUnavailable, c.Writer.Status())
	events := service.RequestPolicy(c).Events()
	require.Len(t, events, 1)
	assert.Equal(t, service.PolicyDecision{Action: "stop", Reason: "request_failed", Source: "system"}, events[0].Decision)
	assert.Equal(t, http.StatusServiceUnavailable, events[0].Status)
	assert.Equal(t, service.PolicyDecision{Action: "stop", Reason: "local_rejection", Source: "system"}, decideTaskRetry(c, &dto.TaskError{StatusCode: http.StatusForbidden, LocalError: true, Message: "billing"}, 2), "local errors stop once the status rules do not force a retry")
}

func TestExecuteTaskSubmissionRefundsWhenFinalReserveFails(t *testing.T) {
	events := []string{}
	setupTaskSubmissionDatabase(t, true, &events)
	billing := &taskSubmissionTestBilling{events: &events, reserveErr: errors.New("insufficient funds")}
	c := taskSubmissionTestContext()
	info := taskSubmissionRelayInfo(billing)
	outcome, taskErr := executeTaskSubmissionWith(c, info, func(*gin.Context, *relaycommon.RelayInfo) (*relay.TaskSubmitResult, *dto.TaskError) {
		return &relay.TaskSubmitResult{Platform: "plugin", Quota: 600, Immediate: &relaycommon.TaskInfo{Status: "SUCCESS"}}, nil
	})
	require.Nil(t, outcome)
	require.NotNil(t, taskErr)
	assert.Equal(t, http.StatusForbidden, taskErr.StatusCode)
	assert.Equal(t, []string{"reserve", "refund"}, events)
	assert.Equal(t, 1, billing.refunds)
	assert.False(t, c.Writer.Written())
}

func TestVideoSpecialsUpstreamErrorPrivacy(t *testing.T) {
	db, dialect := openTaskDialectDatabase(t, &model.User{}, &model.Log{}, &model.Task{})
	oldDB, oldLogDB, enabled, redis := model.DB, model.LOG_DB, constant.ErrorLogEnabled, common.RedisEnabled
	oldMain, oldLog := common.MainDatabaseType(), common.LogDatabaseType()
	defer func() {
		model.DB, model.LOG_DB, constant.ErrorLogEnabled, common.RedisEnabled = oldDB, oldLogDB, enabled, redis
		common.SetDatabaseTypes(oldMain, oldLog)
	}()
	model.DB, model.LOG_DB, constant.ErrorLogEnabled, common.RedisEnabled = db, db, true, false
	common.SetDatabaseTypes(dialect, dialect)
	configureMediaDeliveryTestOSS(t, "video/mp4")
	service.InitHttpClient()
	const publicModel = "sd2-fast-720p-per-video-0.8"
	const rejection = `{"error":"route=route-canary purchase_cost=19.27"}`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, "/v1/videos", r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = io.WriteString(w, rejection)
	}))
	defer server.Close()
	user := model.User{Username: "video-log-owner", Quota: 5_000_000}
	require.NoError(t, db.Create(&user).Error)
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/videos", strings.NewReader(`{"model":"sd2-fast-720p-per-video-0.8","prompt":"test"}`))
	c.Request.Header.Set("Content-Type", "application/json")
	pin := pluginruntime.DefaultRegistry.Generation()
	plugin, ok := pin.Get(constant.TaskPlatformVideoSpecials)
	require.True(t, ok)
	c.Set(pluginruntime.ContextKeyPinnedPlugin, pluginruntime.PinnedPlugin{Generation: pin, Plugin: plugin})
	c.Set("id", user.Id)
	c.Set("task_action", constant.TaskActionTextToVideo)
	c.Set("original_model", publicModel)
	c.Set("task_request", map[string]any{"model": publicModel, "prompt": "test"})
	c.Set(common.RequestIdKey, "gateway-test-request")
	common.SetContextKey(c, constant.ContextKeyChannelBaseUrl, server.URL)
	common.SetContextKey(c, constant.ContextKeyChannelId, 31)
	common.SetContextKey(c, constant.ContextKeyChannelType, constant.ChannelTypeTaskPlugin)
	info := taskSubmissionRelayInfo(&nativeRouteBilling{userID: user.Id})
	info.UserId, info.UserGroup, info.OriginModelName = user.Id, "default", publicModel
	info.LockedChannel = &model.Channel{Id: 31, Type: constant.ChannelTypeTaskPlugin, Name: "route-canary"}
	_, taskErr := executeTaskSubmission(c, info)
	require.NotNil(t, taskErr)
	require.Equal(t, http.StatusBadRequest, taskErr.StatusCode, taskErr.Message)
	respondTaskSubmissionError(c, taskErr)
	assert.Equal(t, http.StatusBadRequest, rec.Code)
	assert.Contains(t, rec.Body.String(), "Media generation failed")
	var stored model.Log
	require.NoError(t, db.Where("type = ?", model.LogTypeError).First(&stored).Error)
	assert.Equal(t, model.PublicVideoErrorLogMessage, stored.Content)
	assert.Contains(t, stored.Other, "19.27")
	assert.Contains(t, stored.Other, "route-canary")
	// Simulate a row from before upstream errors were separated by audience.
	legacy := stored
	legacy.Id, legacy.Content, legacy.UpstreamRequestId = 0, rejection, "upstream-id-canary"
	legacy.Other = common.MapToJsonStr(map[string]any{"admin_info": map[string]any{"task_plugin": map[string]any{"key": constant.TaskPlatformVideoSpecials}}, "response_model": "route-canary"})
	require.NoError(t, db.Create(&legacy).Error)
	for _, kind := range []int{model.LogTypeConsume, model.LogTypeRefund} {
		row := legacy
		row.Id, row.Type, row.Quota = 0, kind, 405
		row.Other = common.MapToJsonStr(map[string]any{
			"admin_info":          map[string]any{"task_plugin": map[string]any{"key": constant.TaskPlatformVideoSpecials}},
			"upstream_model_name": "route-canary", "reason": rejection, "task_id": "task_public_receipt",
			"usage_facts": map[string]any{"requests": 1}, "actual_quota": 405, "pre_consumed_quota": 450,
		})
		require.NoError(t, db.Create(&row).Error)
	}
	// Match the production table qualifier while retaining isolated fixture tables.
	model.LOG_DB = db.Table(db.NamingStrategy.TableName("logs") + " AS logs")
	self := httptest.NewRecorder()
	view, _ := gin.CreateTestContext(self)
	view.Request = httptest.NewRequest(http.MethodGet, "/api/log/self", nil)
	view.Set("id", user.Id)
	view.Set("role", common.RoleCommonUser)
	GetUserLogs(view)
	assert.Equal(t, http.StatusOK, self.Code)
	assert.Equal(t, 2, strings.Count(self.Body.String(), model.PublicVideoErrorLogMessage), self.Body.String())
	var exported strings.Builder
	require.NoError(t, model.StreamUserLogs(t.Context(), user.Id, model.LogFilter{}, func(row *model.Log) error {
		b, err := common.Marshal(row)
		exported.Write(b)
		return err
	}))
	for _, wire := range []string{rec.Body.String(), self.Body.String(), exported.String()} {
		for _, marker := range []string{"19.27", "purchase_cost", "route-canary", "upstream-id-canary", constant.TaskPlatformVideoSpecials, `"channel":31`} {
			assert.NotContains(t, wire, marker)
		}
	}
	for _, wire := range []string{self.Body.String(), exported.String()} {
		assert.Equal(t, 2, strings.Count(wire, "task_public_receipt"))
		assert.Equal(t, 2, strings.Count(wire, `"quota":405`))
		assert.Equal(t, 2, strings.Count(wire, "usage_facts"))
		assert.Equal(t, 2, strings.Count(wire, "pre_consumed_quota"))
		assert.Equal(t, 2, strings.Count(wire, "actual_quota"))
	}
}

func TestTaskSubmissionLogLifecycle(t *testing.T) {
	db, dialect := openTaskDialectDatabase(t, &model.Task{}, &model.User{}, &model.Channel{}, &model.Midjourney{})
	oldConsume, oldBatch := common.LogConsumeEnabled, common.BatchUpdateEnabled
	common.LogConsumeEnabled, common.BatchUpdateEnabled = false, false
	t.Cleanup(func() { common.LogConsumeEnabled, common.BatchUpdateEnabled = oldConsume, oldBatch })
	oldDB, oldMain, oldLog := model.DB, common.MainDatabaseType(), common.LogDatabaseType()
	model.DB = db
	common.SetDatabaseTypes(dialect, oldLog)
	t.Cleanup(func() {
		model.DB = oldDB
		common.SetDatabaseTypes(oldMain, oldLog)
	})
	oldRetries := common.RetryTimes
	common.RetryTimes = 1
	t.Cleanup(func() { common.RetryTimes = oldRetries })

	for _, tc := range []struct {
		name       string
		wantStatus string
		wantHTTP   int
	}{
		{"accepted after retry", "NOT_START", http.StatusOK},
		{"lecapi rejects", "SUBMIT_FAILED", http.StatusBadRequest},
		{"upstream rejects", "SUBMIT_FAILED", http.StatusBadRequest},
		{"validation rejects", "SUBMIT_FAILED", http.StatusBadRequest},
		{"disconnected", "SUBMIT_FAILED", http.StatusRequestTimeout},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := taskSubmissionTestContext()
			ctx, cancel := context.WithCancel(c.Request.Context())
			defer cancel()
			c.Request = c.Request.WithContext(ctx)
			c.Request.Header.Set("Content-Type", "application/json")
			c.Request.Header.Set("Authorization", "Bearer sk-fixture-secret")
			c.Set("id", 1)
			c.Set(common.RequestIdKey, tc.name)
			c.Set("task_action", "text_to_video")
			c.Set("resolved_task_model", "seedance-fixture")
			var pendingID string
			withTaskSubmissionLog(c, func(c *gin.Context) {
				rows := model.TaskGetAllUserTask(1, 0, 10, model.SyncTaskQueryParams{Status: "SUBMITTING"})
				require.Len(t, rows, 1, "task log must be visible while the request is in flight")
				pendingID = rows[0].TaskID
				assert.Empty(t, model.TaskGetAllUserTask(2, 0, 10, model.SyncTaskQueryParams{TaskID: pendingID}))
				assert.False(t, rows[0].ResultRetrievable())
				assert.False(t, slices.ContainsFunc(model.GetAllUnFinishSyncTasks(10), func(row *model.Task) bool { return row.TaskID == pendingID }))
				if tc.name == "validation rejects" {
					c.AbortWithStatusJSON(http.StatusBadRequest, gin.H{"error": gin.H{"message": "duration is required"}})
					return
				}
				info := taskSubmissionRelayInfo(nil)
				info.PublicTaskID = ""
				info.Action = "text_to_video"
				attempts := 0
				outcome, taskErr := executeTaskSubmissionWith(c, info, func(*gin.Context, *relaycommon.RelayInfo) (*relay.TaskSubmitResult, *dto.TaskError) {
					attempts++
					switch tc.name {
					case "lecapi rejects":
						c.Set("task_plugin_key", "lecapi")
						c.Set(pluginruntime.ContextKeyPinnedPlugin, pluginruntime.PinnedPlugin{Plugin: &pluginruntime.LoadedPlugin{Meta: pluginruntime.Meta{Key: "lecapi"}}})
						return nil, &dto.TaskError{Code: "fail_to_fetch_task", Message: `{"message":"请更换第 3 张图片","diagnostic":{"message":"private"}}`, StatusCode: http.StatusBadRequest, UpstreamSubmit: true}
					case "accepted after retry":
						if attempts == 1 {
							return nil, &dto.TaskError{Code: "rate_limit", StatusCode: http.StatusTooManyRequests, LocalError: true}
						}
					case "upstream rejects":
						return nil, &dto.TaskError{Code: "invalid_resolution", Message: "unsupported resolution; Bearer sk-fixture-secret", StatusCode: http.StatusBadRequest, LocalError: true}
					case "disconnected":
						cancel()
						return nil, &dto.TaskError{Code: "transport", StatusCode: http.StatusBadGateway}
					}
					return &relay.TaskSubmitResult{UpstreamTaskID: "provider-job", Platform: "doubao"}, nil
				})
				if taskErr != nil {
					respondTaskSubmissionError(c, taskErr)
					return
				}
				require.NotNil(t, outcome)
				assert.Equal(t, 2, attempts)
				presentTaskSubmission(c, outcome)
			})
			assert.Equal(t, tc.wantHTTP, c.Writer.Status())
			rows := model.TaskGetAllUserTask(1, 0, 10, model.SyncTaskQueryParams{TaskID: pendingID})
			require.Len(t, rows, 1)
			assert.Equal(t, tc.wantStatus, string(rows[0].Status))
			assert.Equal(t, tc.name, rows[0].PrivateData.Execution.RequestID)
			assert.Equal(t, int64(1), model.TaskCountAllUserTask(1, model.SyncTaskQueryParams{TaskID: pendingID}))
			if tc.wantStatus == "SUBMIT_FAILED" {
				consoleRecorder := httptest.NewRecorder()
				console, _ := gin.CreateTestContext(consoleRecorder)
				console.Request = httptest.NewRequest(http.MethodGet, "/api/task/"+pendingID+"/response", nil)
				console.Params = gin.Params{{Key: "task_id", Value: pendingID}}
				console.Set("id", 1)
				GetDashboardTaskResponse(console)
				require.Equal(t, http.StatusOK, consoleRecorder.Code)
				assert.Contains(t, consoleRecorder.Body.String(), `"status_code":`+fmt.Sprint(tc.wantHTTP))
				assert.NotContains(t, consoleRecorder.Body.String(), "sk-fixture-secret")
				publicRecorder := httptest.NewRecorder()
				public, _ := gin.CreateTestContext(publicRecorder)
				public.Request = httptest.NewRequest(http.MethodGet, "/v1/tasks/"+pendingID, nil)
				public.Params = gin.Params{{Key: "key", Value: pendingID}}
				public.Set("id", 1)
				GetTask(public)
				assert.Equal(t, http.StatusNotFound, publicRecorder.Code)

				assert.False(t, rows[0].ResultRetrievable())
				assert.Zero(t, rows[0].Quota)
				assert.NotEmpty(t, rows[0].FailReason)
				assert.NotContains(t, rows[0].FailReason, "sk-fixture-secret")
				require.NotNil(t, rows[0].PrivateData.SubmissionResponse)
				assert.Equal(t, tc.wantHTTP, rows[0].PrivateData.SubmissionResponse.StatusCode)
				assert.False(t, slices.ContainsFunc(model.GetAllUnFinishSyncTasks(10), func(row *model.Task) bool { return row.TaskID == pendingID }))
				view := tasksToDto(rows, false, common.RoleCommonUser)
				if tc.name == "upstream rejects" {
					assert.Equal(t, "Choose a resolution supported by this model and generation mode.", view[0].FailReason)
				} else if tc.name == "lecapi rejects" {
					assert.Equal(t, "请更换第 3 张图片", view[0].FailReason)
				} else {
					assert.Equal(t, "Task submission failed", view[0].FailReason)
				}
			} else {
				assert.Equal(t, "provider-job", rows[0].GetUpstreamTaskID())
				assert.True(t, rows[0].ResultRetrievable())
			}
		})
	}

	t.Run("native image validation rejection stays in drawing logs", func(t *testing.T) {
		const path = "/api/v3/images/generations"
		generation := pluginruntime.DefaultRegistry.Generation()
		binding, ok := generation.LookupDeclaredRoute(http.MethodPost, path)
		require.True(t, ok)
		router := gin.New()
		router.Use(func(c *gin.Context) {
			defer common.CleanupBodyStorage(c)
			c.Set("id", 2)
			c.Set(pluginruntime.ContextKeyPinnedRoute, pluginruntime.PinnedRoute{Generation: generation, Plugin: binding.Plugin, Route: binding.Route})
			c.Next()
		})
		router.POST(path, TrackTaskSubmission, middleware.PrepareTaskPluginRoute(), func(c *gin.Context) {
			t.Error("invalid request reached the upstream submission handler")
		})
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, path, strings.NewReader(`{}`))
		request.Header.Set("Content-Type", "application/json")
		router.ServeHTTP(recorder, request)
		require.Equal(t, http.StatusBadRequest, recorder.Code)
		assert.Empty(t, model.TaskGetAllUserTask(2, 0, 10, model.SyncTaskQueryParams{}))
		rows, count, err := model.GetImageLogs(0, 10, model.ImageLogQuery{UserID: 2})
		require.NoError(t, err)
		require.Len(t, rows, 1)
		assert.Equal(t, int64(1), count)
		assert.Equal(t, model.TaskStatusSubmitFailed, rows[0].Status)
	})

	t.Run("stale submission follows the polling timeout configuration", func(t *testing.T) {
		accepted := model.TaskGetAllUserTask(1, 0, 10, model.SyncTaskQueryParams{Status: string(model.TaskStatusNotStart)})
		require.Len(t, accepted, 1)
		accepted[0].Status, accepted[0].Progress = model.TaskStatusSuccess, "100%"
		_, err := accepted[0].UpdateWithStatus(model.TaskStatusNotStart)
		require.NoError(t, err)
		stale := &model.Task{TaskID: "abandoned-submission", UserId: 1, Status: model.TaskStatusSubmitting,
			Progress: "0%", SubmitTime: time.Now().Add(-2 * time.Minute).Unix()}
		require.NoError(t, stale.Insert())
		previousTimeout, previousFactory := constant.TaskTimeoutMinutes, service.GetTaskAdaptorFunc
		t.Cleanup(func() { constant.TaskTimeoutMinutes, service.GetTaskAdaptorFunc = previousTimeout, previousFactory })
		service.GetTaskAdaptorFunc = func(constant.TaskPlatform) service.TaskPollingAdaptor {
			t.Error("polling contacted a provider for a provisional submission")
			return nil
		}
		constant.TaskTimeoutMinutes = 0
		assert.False(t, model.HasUnfinishedSyncTasks())
		constant.TaskTimeoutMinutes = 1
		assert.True(t, model.HasUnfinishedSyncTasks())
		service.RunTaskPollingOnce(context.Background(), nil)
		rows := model.TaskGetAllUserTask(1, 0, 10, model.SyncTaskQueryParams{TaskID: stale.TaskID})
		require.Len(t, rows, 1)
		assert.Equal(t, model.TaskStatusSubmitFailed, rows[0].Status)
		assert.Zero(t, rows[0].Quota)
		assert.False(t, model.HasUnfinishedSyncTasks())
	})
}

func TestMediaImageUpstreamParametersRejected(t *testing.T) {
	const rejection = `{"error":{"code":"model_price_error","type":"new_api_error","message":"unsupported image resolution for user quality pricing: model=private-channel size=3456x4608 (request id: private-id)"}}`
	for _, tc := range []struct {
		name, size, extraField, extraValue, language, rejection, wantCode, want, param string
	}{
		{"edit", "3456x4608", "", "", "zh-CN", rejection, "unsupported_image_resolution", "当前模型不支持 3456x4608 分辨率，请更换图片尺寸后重试。", "size"},
		{"client size only", "1024x2048", "", "", "en", rejection, "unsupported_image_resolution", "This model does not support the requested resolution (1024x2048). Choose a different image size.", "size"},
		{"no client size", "", "", "", "zh-TW", rejection, "unsupported_image_resolution", "目前的模型不支援所要求的解析度，請更換圖片尺寸後重試。", "size"},
		{"untrusted field", "3456x4608 private", "", "", "en", rejection, "unsupported_image_resolution", "This model does not support the requested resolution. Choose a different image size.", "size"},
		{"upstream output format type", "1x1024", "output_format", "{}", "zh-CN", `{"detail":"output_format: Input should be a valid string"}`, "invalid_output_format", "请将 output_format 设为当前模型支持的输出格式。", "output_format"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var form strings.Builder
			writer := multipart.NewWriter(&form)
			require.NoError(t, writer.WriteField("size", tc.size))
			if tc.extraField != "" {
				require.NoError(t, writer.WriteField(tc.extraField, tc.extraValue))
			}
			require.NoError(t, writer.WriteField("prompt", "private-text"))
			require.NoError(t, writer.Close())
			rec := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(rec)
			c.Request = httptest.NewRequest(http.MethodPost, "/v1/images/edits", strings.NewReader(form.String()))
			c.Request.Header.Set("Content-Type", writer.FormDataContentType())
			c.Request.Header.Set("Accept-Language", tc.language)
			c.Set(common.RequestIdKey, "req_local")
			service.CaptureTaskClientRequest(c, nil, nil)
			status := http.StatusBadRequest
			if tc.extraField != "" {
				status = http.StatusUnprocessableEntity
			}
			apiErr := service.ImageRelayErrorHandler(c, &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(tc.rejection))})
			require.NotNil(t, apiErr)
			assert.True(t, relaytypes.IsSkipRetryError(apiErr))
			writeMediaError(c, apiErr.StatusCode, c.GetString(service.MediaFailureContextKey), nil)
			require.Equal(t, status, rec.Code)
			assert.Equal(t, "false", rec.Header().Get("X-Should-Retry"))
			assert.JSONEq(t, fmt.Sprintf(`{"error":{"code":%q,"type":"invalid_request_error","action":"change_request","param":%q,"message":%q},"request_id":"req_local"}`, tc.wantCode, tc.param, tc.want), rec.Body.String())
		})
	}
}

func TestMediaSubmissionErrors(t *testing.T) {
	previous := constant.ErrorLogEnabled
	constant.ErrorLogEnabled = false
	t.Cleanup(func() { constant.ErrorLogEnabled = previous })
	for _, tc := range []struct {
		name                     string
		status                   int
		code, body, want, action string
		upstream                 bool
	}{
		{"local quota", 403, "insufficient_user_quota", "private route", "insufficient_user_quota", "check_account", false},
		{"provider quota", 403, "fail_to_fetch_task", `{"error":{"code":"insufficient_user_quota","message":"private route"}}`, "service_unavailable", "retry_later", true},
		{"known limit", 400, "fail_to_fetch_task", `{"code":"InvalidParameter","message":"n must be 1","request_id":"private-id"}`, "invalid_image_count", "change_request", true},
		{"unavailable reference image", 400, "fail_to_fetch_task", `{"code":"fail_to_fetch_task","message":"{\"code\":\"PROVIDER_REJECTED\",\"message\":\"第 1 张参考图无法下载：连接图片服务器失败。请确认图片地址可以公开访问，或换一个更稳定的图片地址\",\"data\":null,\"diagnostic\":{\"code\":\"PROVIDER_REJECTED\",\"phase\":\"PROVIDER_CREATE\"}}","data":null}`, "reference_unavailable", "change_request", true},
		{"flat", 400, "fail_to_fetch_task", `{"error_code":"DataInspectionFailed","error_message":"private route"}`, "content_policy_violation", "change_request", true},
		{"chained", 400, "fail_to_fetch_task", `{"error":{"code":"fail_to_fetch_task","message":"{\"code\":\"fail_to_fetch_task\",\"message\":\"{\\\"error_code\\\":\\\"VIDEO_CANVAS_MEDIA_COUNT_LIMIT\\\"}\"}"}}`, "reference_media_limit_exceeded", "change_request", true},
		{"invalid field", 422, "fail_to_fetch_task", `{"error":{"code":"invalid_value","param":"seconds","metadata":{"cost":88}}}`, "invalid_duration", "change_request", true},
		{"rejected resolution", 400, "fail_to_fetch_task", `{"code":"invalid_request","message":"{\"code\":\"fail_to_fetch_task\",\"message\":\"{\\\"error\\\":{\\\"code\\\":\\\"invalid_resolution\\\",\\\"message\\\":\\\"private model\\\"}}\"}"}`, "invalid_resolution", "change_request", true},
		{"reference video", 400, "fail_to_fetch_task", `{"code":"invalid_request","message":"extend and edit modes require exactly 1 reference video and no image or audio inputs","diagnostic":{"route":"private"}}`, "reference_video_required", "change_request", true},
		{"missing reference", 400, "fail_to_fetch_task", `{"error":{"code":"upstream_missing_image_target","message":"private text"}}`, "reference_image_required", "change_request", true},
		{"refusal", 400, "fail_to_fetch_task", `{"error":{"code":"upstream_policy_refusal_text","message":"private text"}}`, "content_policy_violation", "change_request", true},
		{"provider pricing", 400, "fail_to_fetch_task", `{"error":{"code":"model_price_error","message":"missing private price configuration"}}`, "service_unavailable", "retry_later", true},
		{"typed parameter", 422, "fail_to_fetch_task", `{"error":{"type":"invalid_request_error","code":"unsupported_value","param":"output_format","message":"private"}}`, "invalid_output_format", "change_request", true},
		{"unsupported input mode", 400, "fail_to_fetch_task", `{"error":{"code":"native_compaction_disabled","message":"The request parameters are invalid. Please check the error code and parameter.","param":"input","type":"invalid_request_error"}}`, "unsupported_input", "change_request", true},
		{"untrusted field", 400, "fail_to_fetch_task", `{"error":{"type":"invalid_request_error","param":"private-key","message":"private"}}`, "invalid_request", "change_request", true},
		{"rate limit", 429, "fail_to_fetch_task", "private", "rate_limit_exceeded", "retry_later", true},
		{"timeout", 502, "do_request_failed", "private route", "submission_status_unknown", "contact_support", true},
		{"no acknowledgement", 502, "plugin_submit_response_invalid", "private route", "submission_status_unknown", "contact_support", true},
		{"internal failure", 500, "fail_to_fetch_task", `{"code":"content_filter"}`, "submission_status_unknown", "contact_support", true},
		{"untrusted text", 400, "fail_to_fetch_task", `{"code":"server_error","message":"private moderation failed","request":{"code":"content_filter"},"param":"private"}`, "media_generation_failed", "contact_support", true},
		{"oversize", 400, "fail_to_fetch_task", `{"code":"content_filter","message":"` + strings.Repeat("a", 65536) + `"}`, "media_generation_failed", "contact_support", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, path := range []string{"/v1/videos", "/v1/images/generations"} {
				rec := httptest.NewRecorder()
				c, _ := gin.CreateTestContext(rec)
				c.Request = httptest.NewRequest(http.MethodPost, path, nil)
				c.Request.Header.Set("Accept-Language", "zh-CN")
				c.Set(common.RequestIdKey, "req_local")
				c.Set("task_action", constant.TaskActionTextToVideo)
				taskErr := &dto.TaskError{Code: tc.code, Message: tc.body, StatusCode: tc.status, UpstreamSubmit: tc.upstream}
				want := tc.want
				if path == "/v1/videos" {
					respondTaskSubmissionError(c, taskErr)
				} else {
					respondTaskPluginImageError(c, taskErr)
					if want == "media_generation_failed" {
						want = "image_generation_failed"
					}
				}
				require.Equal(t, tc.status, rec.Code)
				var result struct {
					Error     struct{ Code, Message, Action, Param string }
					RequestID string `json:"request_id"`
				}
				require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &result))
				assert.Equal(t, want, result.Error.Code)
				assert.Equal(t, tc.action, result.Error.Action)
				assert.NotEmpty(t, result.Error.Message)
				assert.Equal(t, "req_local", result.RequestID)
				assert.NotContains(t, rec.Body.String(), "private")
				assert.NotContains(t, rec.Body.String(), "无法下载")
				assert.NotContains(t, rec.Body.String(), "PROVIDER_REJECTED")
				assert.NotContains(t, rec.Body.String(), "metadata")
				assert.NotContains(t, rec.Body.String(), "status_url")
				if tc.status >= 500 {
					assert.Equal(t, "false", rec.Header().Get("x-should-retry"))
				}
			}
		})
	}
}

func TestKnownMediaFailureUsesMediaResponseWithoutTaskAction(t *testing.T) {
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/videos", nil)
	c.Request.Header.Set("Accept-Language", "zh-CN")
	c.Set(common.RequestIdKey, "req_local")
	respondTaskSubmissionError(c, &dto.TaskError{
		Code: "fail_to_fetch_task", Message: `{"code":"PROVIDER_REJECTED","message":"provider detail"}`,
		MediaFailure: "reference_unavailable", StatusCode: http.StatusBadRequest, UpstreamSubmit: true,
	})

	require.Equal(t, http.StatusBadRequest, rec.Code)
	assert.JSONEq(t, `{"error":{"code":"reference_unavailable","type":"invalid_request_error","action":"change_request","message":"无法读取参考文件，请重新上传或提供可访问的链接。"},"request_id":"req_local"}`, rec.Body.String())
	assert.NotContains(t, rec.Body.String(), "provider detail")
}

func TestLecAPIMessagesSurviveSubmissionAndPolling(t *testing.T) {
	const detail = "参考图片未通过内容审核：请更换第 4 张图片。"
	const messages = detail + "\n请检查其他参考素材。"
	body := `{"code":"media_content_rejected","message":"` + detail + `","messages":[{"message":"` + detail + `"},"请检查其他参考素材。"],"diagnostic":{"message":"private diagnostic"}}`
	wrapped, err := common.Marshal(gin.H{"code": "fail_to_fetch_task", "message": body})
	require.NoError(t, err)
	for _, tc := range []struct{ plugin, raw, want string }{
		{"lecapi", body, messages},
		{"lecapi", string(wrapped), messages},
		{"lecapi", `{"error":{"code":"invalid_request","message":"图像尺寸需要调整。\n请先裁剪图片。"}}`, "图像尺寸需要调整。\n请先裁剪图片。"},
		{"lecapi", `{"message":"Bearer private-key","messages":["http://private.host/secret","API_KEY=private"]}`, ""},
		{"lecapi", `{"diagnostic":{"message":"private diagnostic"},"data":{"message":"private input"}}`, ""},
		{"lecapi", `{"code":"invalid_request","message":"请检查图片","data":{"status":"completed","message":"private content"}}`, "请检查图片"},
		{"other", body, ""},
	} {
		for _, path := range []string{"/v1/videos", "/v1/images/generations"} {
			rec := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(rec)
			c.Request = httptest.NewRequest(http.MethodPost, path, nil)
			c.Set("task_plugin_key", tc.plugin)
			c.Set(common.RequestIdKey, "req_local")
			taskErr := &dto.TaskError{Code: "fail_to_fetch_task", StatusCode: 400, UpstreamSubmit: true, Message: tc.raw, MediaFailure: service.MediaFailureFromResponse([]byte(tc.raw))}
			if path == "/v1/videos" {
				respondTaskSubmissionError(c, taskErr)
			} else {
				respondTaskPluginImageError(c, taskErr)
			}
			require.Equal(t, 400, rec.Code)
			var result struct {
				Error struct{ Code, Message, Action string }
			}
			require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &result))
			if tc.want != "" {
				assert.Equal(t, tc.want, result.Error.Message)
				assert.Equal(t, "change_request", result.Error.Action)
			} else {
				assert.NotContains(t, rec.Body.String(), detail)
			}
			assert.NotContains(t, rec.Body.String(), "private")
		}
	}
	task := &model.Task{Platform: "lecapi", Action: "generate", Status: model.TaskStatusFailure, FailReason: "private log"}
	task.Data = []byte(`{"object":"lecapi.task","status":"failed","output":` + body + `}`)
	failure, _ := service.MediaReceiptError(nil, task, "video_generation_failed")
	require.NotNil(t, failure)
	assert.Equal(t, messages, failure.Message)
	task.Data = []byte(`{"object":"video","status":"failed","error":{"code":"PROVIDER_REJECTED","message":"参考图片未通过官方内容审核"}}`)
	video := service.PublicUpstreamVideoTask(task, false)
	receipt, err := common.Marshal(video)
	require.NoError(t, err)
	var got struct{ Error struct{ Message string } }
	require.NoError(t, common.Unmarshal(receipt, &got))
	assert.Equal(t, "参考图片未通过官方内容审核", got.Error.Message)
	assert.NotContains(t, string(receipt), "private")
	task.Data = []byte(`{"message":"success","data":{"status":"failed","error":{"message":"task_mode 必须为 edit 或 extend"}}}`)
	failure, _ = service.MediaReceiptError(nil, task, "video_generation_failed")
	assert.Equal(t, "task_mode 必须为 edit 或 extend", failure.Message)
	task.Data = []byte(`{"status":"processing","message":"private stale progress"}`)
	failure, _ = service.MediaReceiptError(nil, task, "video_generation_failed")
	assert.NotContains(t, failure.Message, "private")
	task.Data = []byte(`{"object":"lecapi.task","status":"failed","output":"private content","error":{"message":"请重新选择素材"}}`)
	failure, _ = service.MediaReceiptError(nil, task, "video_generation_failed")
	assert.Equal(t, "请重新选择素材", failure.Message)
	task.Action = constant.TaskActionAudioGeneration
	task.Data = []byte(`{"object":"audio","status":"failed","error":{"messages":["请检查音频","请检查音色","prompt=private"]}}`)
	view, err := service.BuildTaskPluginView(task)
	require.NoError(t, err)
	assert.Equal(t, "请检查音频\n请检查音色", view.FailReason)
	list := tasksToDto([]*model.Task{task}, false, common.RoleCommonUser)
	require.Len(t, list, 1)
	assert.Equal(t, view.FailReason, list[0].FailReason)
	assert.Empty(t, list[0].Data)
}

func TestVideoQuotaRejectionStopsBeforeChannelRetry(t *testing.T) {
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/videos", nil)
	c.Set(pluginruntime.ContextKeyPinnedEndpoint, pluginruntime.PinnedEndpoint{Protocol: "openai_video"})
	apiErr := relaytypes.NewErrorWithStatusCode(errors.New("private balance"), relaytypes.ErrorCodeInsufficientUserQuota, http.StatusForbidden, relaytypes.ErrOptionWithSkipRetry())
	taskErr := service.TaskErrorFromAPIError(apiErr)
	assert.Equal(t, "stop", decideTaskRetry(c, taskErr, 3).Action)
	respondTaskSubmissionError(c, taskErr)
	require.Equal(t, http.StatusForbidden, rec.Code)
	assert.Contains(t, rec.Body.String(), "insufficient_user_quota")
	assert.Contains(t, rec.Body.String(), "check_account")
	assert.NotContains(t, rec.Body.String(), "private balance")
}

func TestTaskRetryStopsOnClassifiedMediaRequestFailure(t *testing.T) {
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/videos", nil)
	decision := decideTaskRetry(c, &dto.TaskError{
		Code: "fail_to_fetch_task", MediaFailure: "invalid_seconds", StatusCode: http.StatusUnprocessableEntity, UpstreamSubmit: true,
	}, 3)

	assert.Equal(t, service.PolicyDecision{Action: "stop", Reason: "media_request_rejected", Source: "system"}, decision)
}

func TestMediaFailureReceiptsDatabase(t *testing.T) {
	db, dialect := openTaskDialectDatabase(t, &model.Task{})
	originalDB, main, log := model.DB, common.MainDatabaseType(), common.LogDatabaseType()
	model.DB = db
	common.SetDatabaseTypes(dialect, log)
	t.Cleanup(func() { model.DB = originalDB; common.SetDatabaseTypes(main, log) })
	task := &model.Task{TaskID: "task_receipt", UserId: 21, Action: constant.TaskActionTextToVideo, Platform: constant.TaskPlatformVideoSpecials, Status: model.TaskStatusSubmitted}
	task.PrivateData.UpstreamTaskID = "private-id"
	task.Properties.OriginModelName = "public"
	require.NoError(t, db.Create(task).Error)
	stale := *task
	source, err := builtinplugins.Source("g7zy")
	require.NoError(t, err)
	plugin, err := pluginruntime.NewRegistry().RegisterFactory(source, pluginruntime.Options{Key: "g7zy"})
	require.NoError(t, err)
	body := []byte(`{"id":"private-id","status":"failed","error_code":"VIDEO_CANVAS_MEDIA_COUNT_LIMIT","error_message":"private-message","actual_cost":19,"metadata":{"route":"private-route"}}`)
	result, err := pluginadaptor.New(plugin).ParseTaskResult(task, &http.Response{StatusCode: http.StatusOK}, body)
	require.NoError(t, err)
	require.Equal(t, model.TaskStatusFailure, result.Status)
	task.Status = model.TaskStatusFailure
	task.FailReason = result.Reason
	service.RecordTaskMediaFailure(task, result)
	won, err := task.UpdateWithStatus(model.TaskStatusSubmitted)
	require.NoError(t, err)
	require.True(t, won)
	stale.Status = model.TaskStatusSuccess
	won, err = stale.UpdateWithStatus(model.TaskStatusSubmitted)
	require.NoError(t, err)
	require.False(t, won)
	var stored model.Task
	require.NoError(t, db.First(&stored, task.ID).Error)
	// There is deliberately no upstream snapshot to fall back to.
	require.Empty(t, stored.Data)
	for _, lang := range []string{"zh-CN", "zh-TW", "en"} {
		var message string
		for _, test := range []struct {
			path   string
			handle gin.HandlerFunc
			status int
		}{
			{"/v1/tasks/task_receipt", GetTask, 200},
			{"/v1/videos/task_receipt", func(c *gin.Context) { require.Nil(t, relay.RelayTaskFetch(c, relayconstant.RelayModeVideoFetchByID)) }, 200},
			{"/v1/videos/task_receipt/content", VideoProxy, 400},
			{"/v1/tasks/task_receipt/artifacts", GetTaskArtifacts, 200},
			{"/v1/tasks/task_receipt/artifacts/video/content", TaskArtifactContent, 409},
		} {
			rec := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(rec)
			c.Request = httptest.NewRequest(http.MethodGet, test.path, nil)
			c.Request.Header.Set("Accept-Language", lang)
			c.Set("id", task.UserId)
			c.Set(common.RequestIdKey, "request-current")
			c.Params = gin.Params{{Key: "task_id", Value: task.TaskID}, {Key: "key", Value: task.TaskID}, {Key: "artifact_key", Value: "video"}}
			test.handle(c)
			require.Equal(t, test.status, rec.Code, rec.Body.String())
			var receipt struct {
				Error     struct{ Code, Message, Action string }
				Reason    string `json:"fail_reason"`
				RequestID string `json:"request_id"`
			}
			require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &receipt))
			require.Equal(t, "reference_media_limit_exceeded", receipt.Error.Code, rec.Body.String())
			require.Equal(t, "change_request", receipt.Error.Action)
			assert.Equal(t, "request-current", receipt.RequestID)
			assert.NotContains(t, rec.Body.String(), "private")
			if message == "" {
				message = receipt.Reason
				require.NotEmpty(t, message)
				assert.Contains(t, message, map[string]string{"en": "reference videos", "zh-CN": "参考音视频", "zh-TW": "參考影音"}[lang])
			}
			assert.Equal(t, message, receipt.Error.Message)
		}
	}
	assert.Contains(t, tasksToDto([]*model.Task{&stored}, false, common.RoleCommonUser)[0].FailReason, "reference videos")
	// Legacy records may retain only the original snapshot. A failed
	// receipt must not clone arbitrary provider fields in upstream mode.
	stored.PrivateData.MediaFailure = ""
	stored.Data = body
	require.NoError(t, db.Save(&stored).Error)
	var legacy model.Task
	require.NoError(t, db.First(&legacy, stored.ID).Error)
	encoded, err := common.Marshal(service.PublicUpstreamVideoTask(&legacy, true))
	require.NoError(t, err)
	assert.Contains(t, string(encoded), "reference_media_limit_exceeded")
	assert.NotContains(t, string(encoded), "private")
	assert.NotContains(t, string(encoded), "actual_cost")
	legacy.Action = asyncImageAction
	legacy.Platform = constant.TaskPlatformAsyncImage
	legacy.PrivateData.MediaFailure = "private-invalid-key"
	image, err := service.BuildPublicImageTask(t.Context(), &legacy)
	require.NoError(t, err)
	require.NotNil(t, image.Error)
	assert.Equal(t, "image_generation_failed", image.Error.Code)
	assert.NotContains(t, image.Error.Message, "private")
	legacy.Status = model.TaskStatusInProgress
	image, err = service.BuildPublicImageTask(t.Context(), &legacy)
	require.NoError(t, err)
	assert.Nil(t, image.Error)

	// The worker stores only the index and the stable key. A subsequent read
	// must localize the reason without losing the already available image.
	previousAddress := system_setting.TaskPublicAddress
	system_setting.TaskPublicAddress = "https://gateway.example"
	t.Cleanup(func() { system_setting.TaskPublicAddress = previousAddress })
	partial := &model.Task{
		TaskID: "task_partial", UserId: task.UserId, Action: asyncImageAction, Platform: constant.TaskPlatformAsyncImage,
		Status: model.TaskStatusSuccess, Progress: "100%", FinishTime: time.Now().Unix(),
		PrivateData: model.TaskPrivateData{
			ImageItemFailures: []model.ImageItemFailure{{Index: 1, Reason: "invalid_image_size"}},
			ImageArtifacts:    []model.TaskImageArtifact{{Key: "image-1", Stored: true, MimeType: "image/png"}},
		},
	}
	require.NoError(t, db.Create(partial).Error)
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodGet, "/v1/images/tasks/"+partial.TaskID, nil)
	c.Request.Header.Set("Accept-Language", "zh-CN")
	c.Set("id", partial.UserId)
	c.Params = gin.Params{{Key: "task_id", Value: partial.TaskID}}
	GetAsyncImageTask(c)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var response asyncImageTaskResponse
	require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &response))
	require.Equal(t, "completed", response.Status)
	require.Len(t, response.Data, 1)
	require.Len(t, response.ImageErrors, 1)
	assert.Nil(t, response.Error)
	assert.Equal(t, 1, response.ImageErrors[0].Index)
	require.NotNil(t, response.ImageErrors[0].Error)
	assert.Equal(t, "invalid_image_size", response.ImageErrors[0].Error.Code)
	assert.Contains(t, response.ImageErrors[0].Error.Message, "尺寸")
}
