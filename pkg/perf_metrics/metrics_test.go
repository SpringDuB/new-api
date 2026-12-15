package perfmetrics

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/samber/lo"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestClassifyRelayOutcome(t *testing.T) {
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	for _, tc := range []struct {
		name string
		ctx  context.Context
		err  *types.NewAPIError
		want Outcome
	}{
		{"success", context.Background(), nil, OutcomeSuccess},
		{"upstream bad request", context.Background(), types.InitOpenAIError("unknown", 400), OutcomeIgnored},
		{"upstream credentials returned as 400", context.Background(), types.InitOpenAIError("invalid_api_key", 400), OutcomeFailure},
		{"wrapped credentials keep their cause", context.Background(), types.NewErrorWithStatusCode(types.InitOpenAIError("invalid_api_key", 400), types.ErrorCodeInvalidRequest, 400), OutcomeFailure},
		{"moderation as a gateway error", context.Background(), types.InitOpenAIError("content_moderation_failed", 502), OutcomeIgnored},
		{"moderation type only", context.Background(), types.WithOpenAIError(types.OpenAIError{Type: "moderation_blocked"}, 500), OutcomeIgnored},
		{"moderation message only", context.Background(), types.WithOpenAIError(types.OpenAIError{Message: "Your request was rejected as a result of our safety system."}, 500), OutcomeIgnored},
		{"specific policy code wins over broad error type", context.Background(), types.WithOpenAIError(types.OpenAIError{Code: "content_policy_violation", Type: "server_error"}, 500), OutcomeIgnored},
		{"copyright block", context.Background(), types.InitOpenAIError("copyright_violation", 403), OutcomeIgnored},
		{"invalid parameter with provider suffix", context.Background(), types.InitOpenAIError("InvalidParameter.Seed", 500), OutcomeIgnored},
		{"unsupported media type", context.Background(), types.WithOpenAIError(types.OpenAIError{Type: "unsupported_image_format"}, 502), OutcomeIgnored},
		{"invalid input in message", context.Background(), types.WithOpenAIError(types.OpenAIError{Message: "The parameter `seed` specified in the request is not valid."}, 500), OutcomeIgnored},
		{"copyright checker offline", context.Background(), types.WithOpenAIError(types.OpenAIError{Message: "Copyright verification service unavailable"}, 503), OutcomeFailure},
		{"missing generated image", context.Background(), types.WithOpenAIError(types.OpenAIError{Message: "Missing image in upstream response"}, 502), OutcomeFailure},
		{"malformed response", context.Background(), types.WithOpenAIError(types.OpenAIError{Message: "Invalid video response from upstream"}, 502), OutcomeFailure},
		{"content service outage", context.Background(), types.WithOpenAIError(types.OpenAIError{Message: "Safety: service unavailable"}, 503), OutcomeFailure},
		{"checker fault in Chinese", context.Background(), types.WithOpenAIError(types.OpenAIError{Message: "内容审核失败：审核服务调用超时"}, 504), OutcomeFailure},
		{"material fetch timed out", context.Background(), types.WithOpenAIError(types.OpenAIError{Message: "参考素材下载超时"}, 504), OutcomeFailure},
		{"input service fault", context.Background(), types.WithOpenAIError(types.OpenAIError{Code: "server_error", Message: "Invalid parameter"}, 500), OutcomeFailure},
		{"content inspection service timeout", context.Background(), types.WithOpenAIError(types.OpenAIError{Message: "Content moderation service timed out"}, 504), OutcomeFailure},
		{"explicit technical failure wins over message", context.Background(), types.WithOpenAIError(types.OpenAIError{Code: "server_error", Message: "Content was filtered"}, 500), OutcomeFailure},
		{"upstream context limit returned as 500", context.Background(), types.InitOpenAIError("context_length_exceeded", 500), OutcomeIgnored},
		{"local rate limit", context.Background(), types.NewErrorWithStatusCode(errors.New("limited"), types.ErrorCodeInvalidRequest, 429), OutcomeIgnored},
		{"upstream rate limit", context.Background(), types.InitOpenAIError("rate_limit_exceeded", 429), OutcomeFailure},
		{"local quota", context.Background(), types.NewError(errors.New("quota"), types.ErrorCodeInsufficientUserQuota), OutcomeIgnored},
		{"local violation fee", context.Background(), types.NewError(errors.New("csam"), types.ErrorCodeViolationFeeGrokCSAM), OutcomeIgnored},
		{"upstream quota", context.Background(), types.InitOpenAIError("insufficient_quota", 429), OutcomeFailure},
		{"upstream gateway quota", context.Background(), types.InitOpenAIError(types.ErrorCodeInsufficientUserQuota, 403), OutcomeFailure},
		{"unavailable channel", context.Background(), types.NewErrorWithStatusCode(errors.New("disabled"), types.ErrorCodeGetChannelFailed, 403), OutcomeFailure},
		{"empty upstream response", context.Background(), types.NewError(errors.New("empty"), types.ErrorCodeEmptyResponse), OutcomeFailure},
		{"network failure", context.Background(), types.NewOpenAIError(errors.New("connection refused"), types.ErrorCodeDoRequestFailed, 500), OutcomeFailure},
		{"connection closed after non-stream response", canceled, nil, OutcomeSuccess},
		{"client cancellation", canceled, types.NewOpenAIError(errors.New("context canceled"), types.ErrorCodeDoRequestFailed, 500), OutcomeIgnored},
		{"upstream deadline", context.Background(), types.NewOpenAIError(context.DeadlineExceeded, types.ErrorCodeDoRequestFailed, 504), OutcomeFailure},
	} {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, ClassifyRelayOutcome(tc.ctx, &relaycommon.RelayInfo{}, tc.err))
		})
	}
	assert.Equal(t, OutcomeIgnored, ClassifyRelayOutcome(context.Background(), &relaycommon.RelayInfo{PerformanceBusinessRejection: true}, nil))
}

// The same PROVIDER_REJECTED code is used for both input refusals and
// technical failures. Keep examples free of user input and request IDs.
func TestProviderFailureHealth(t *testing.T) {
	for _, tc := range []struct {
		code, reason string
		ignored      bool
	}{
		{"PROVIDER_REJECTED", "The request failed because the output video may be related to copyright restrictions.", true},
		{"PROVIDER_REJECTED", "参考素材数量超过所选模型限制，请减少参考图片、视频或音频的数量后重试", true},
		{"PROVIDER_REJECTED", "参考视频+输出时长超过30秒上限，请缩短参考视频或降低输出时长", true},
		{"PROVIDER_REJECTED", "参考素材的组合或文件信息不符合生成要求。请核对素材类型、数量和文件格式后重新提交。", true},
		{"PROVIDER_REJECTED", "审核未通过请调整", true},
		{"PROVIDER_REJECTED", "Upstream channel is temporarily unavailable. Please retry later or route to another channel.", false},
		{"PROVIDER_REJECTED", "等待生成超时，未出现新的生成结果", false},
		{"PROVIDER_REJECTED", "视频已经生成好了，但保存到你的作品库时出错，未能交付。", false},
		{"PROVIDER_REJECTED", "生成失败", false},
		{"failed", "当前没有可用的生成资源，请稍后重试或减少参考素材", false},
		{"model_unpublished", "Model is unpublished", false},
		{"", "Image generation failed", false},
		{"", "No image was returned", false},
		{"output_policy_rejected", "", true},
		{"upstream_policy_refusal_text", "", true},
		{"invalid_references", "", true},
		{"invalid_reference_videos", "", true},
		{"", "Your request was rejected by the safety system.", true},
		{"", "非常抱歉，生成的图片可能违反了我们的内容政策。", true},
		{"", "image placeholders must match the number of reference files", true},
		{"", "参考图最多 14 张", true},
		{"", "生成时长 1 秒超出范围，分辨率 720p 支持 4～30 秒", true},
		{"", "请求参数或格式不正确，请检查请求。", true},
		{"", "The request parameters or format are invalid.", true},
		{"", "No LecAPI route supports this combination of resolution, duration and reference materials.", true},
		{"", "Model does not support video reference assets", true},
		{"", "请求被拒绝", false},
		{"", `bad response status code 502, body: {"input":"内容审核拦截"}`, false},
		{"", `{"prompt":"Invalid parameter"}`, false},
	} {
		assert.Equal(t, tc.ignored, IsTaskBusinessRejection(tc.code, "", tc.reason), "%s %s", tc.code, tc.reason)
	}
}

func TestStreamOutcomeClassification(t *testing.T) {
	for _, tc := range []struct {
		name string
		mark func(*relaycommon.StreamStatus)
		end  relaycommon.StreamEndReason
		want Outcome
	}{
		{"completed", (*relaycommon.StreamStatus).MarkCompleted, relaycommon.StreamEndReasonEOF, OutcomeSuccess},
		{"business rejection", func(s *relaycommon.StreamStatus) { s.MarkFailed("context_length_exceeded", "", 0) }, relaycommon.StreamEndReasonEOF, OutcomeIgnored},
		{"service error", func(s *relaycommon.StreamStatus) { s.MarkFailed("server_error", "", 0) }, relaycommon.StreamEndReasonEOF, OutcomeFailure},
		{"error after completion", func(s *relaycommon.StreamStatus) { s.MarkCompleted(); s.MarkFailed("", "server_error", 0) }, relaycommon.StreamEndReasonEOF, OutcomeFailure},
		{"output limit", func(s *relaycommon.StreamStatus) { s.MarkIncomplete("max_output_tokens") }, relaycommon.StreamEndReasonEOF, OutcomeSuccess},
		{"moderation in terminal code", func(s *relaycommon.StreamStatus) { s.MarkFailed("OutputImageSensitiveContentDetected", "", 500) }, relaycommon.StreamEndReasonEOF, OutcomeIgnored},
		{"copyright refusal", func(s *relaycommon.StreamStatus) { s.MarkIncomplete("copyright_restricted") }, relaycommon.StreamEndReasonEOF, OutcomeIgnored},
		{"moderation in incomplete reason", func(s *relaycommon.StreamStatus) { s.MarkIncomplete("moderation_blocked") }, relaycommon.StreamEndReasonEOF, OutcomeIgnored},
		{"content filter", func(s *relaycommon.StreamStatus) { s.MarkIncomplete("content_filter") }, relaycommon.StreamEndReasonEOF, OutcomeIgnored},
		{"client cancel", (*relaycommon.StreamStatus).MarkCancelled, relaycommon.StreamEndReasonEOF, OutcomeIgnored},
		{"client gone", nil, relaycommon.StreamEndReasonClientGone, OutcomeIgnored},
		{"timeout", nil, relaycommon.StreamEndReasonTimeout, OutcomeFailure},
		{"missing terminal", nil, relaycommon.StreamEndReasonEOF, OutcomeFailure},
		{"done marker without terminal", nil, relaycommon.StreamEndReasonDone, OutcomeSuccess},
	} {
		t.Run(tc.name, func(t *testing.T) {
			stream := relaycommon.NewStreamStatus()
			stream.RequireTerminal()
			if tc.mark != nil {
				tc.mark(stream)
			}
			stream.SetEndReason(tc.end, nil)
			assert.Equal(t, tc.want, ClassifyRelayOutcome(context.Background(), &relaycommon.RelayInfo{StreamStatus: stream}, nil))
		})
	}
}

func TestClientCancellationDuringUpstreamRead(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	stream := relaycommon.NewStreamStatus()
	stream.RequireTerminal()
	stream.SetEndReason(relaycommon.StreamEndReasonScannerErr, errors.New("reader closed"))
	assert.Equal(t, OutcomeIgnored, ClassifyRelayOutcome(ctx, &relaycommon.RelayInfo{StreamStatus: stream}, nil))

	deadline := relaycommon.NewStreamStatus()
	deadline.SetEndReason(relaycommon.StreamEndReasonClientGone, context.DeadlineExceeded)
	assert.Equal(t, OutcomeFailure, ClassifyRelayOutcome(context.Background(), &relaycommon.RelayInfo{StreamStatus: deadline}, nil))
}

func TestPerformanceWindowIncludesCurrentHour(t *testing.T) {
	now := time.Date(2026, 9, 14, 12, 37, 0, 0, time.UTC)
	start, end := queryWindow(now, 24)
	assert.Equal(t, time.Date(2026, 9, 13, 13, 0, 0, 0, time.UTC).Unix(), start)
	assert.Equal(t, now.Unix(), end)
}

func TestHourlySuccessSeriesWeightsSmallerBuckets(t *testing.T) {
	points := recentSuccessSeries(map[int64]counters{
		3600: {requestCount: 100, successCount: 100},
		3900: {requestCount: 1},
		7200: {requestCount: 1, successCount: 1},
	})
	assert.Equal(t, []SuccessRatePoint{{Ts: 3600, SuccessRate: 99.01}, {Ts: 7200, SuccessRate: 100}}, points)
}

func TestRecentHistoryRejectsOversizedModelLists(t *testing.T) {
	_, err := QuerySummaryAll(24, nil, make([]string, 51)...)
	require.EqualError(t, err, "Invalid parameters")
}

// Terminal task sampling: success/failure counts, end-to-end latency, and
// token throughput only for successful tasks that report tokens.
func TestRecordTaskResultSamplesTerminalTasks(t *testing.T) {
	hotBuckets.Clear()
	t.Cleanup(func() { hotBuckets.Clear() })
	now := time.Now().Unix()
	RecordTaskResult(&model.Task{
		Status:     model.TaskStatusSuccess,
		Group:      "a",
		SubmitTime: now - 120,
		StartTime:  now - 100,
		FinishTime: now,
		Properties: model.Properties{OriginModelName: "video-model"},
	}, &relaycommon.TaskInfo{TotalTokens: 5000})
	RecordTaskResult(&model.Task{
		Status:     model.TaskStatusFailure,
		Group:      "a",
		SubmitTime: now - 60,
		FinishTime: now,
		Properties: model.Properties{OriginModelName: "video-model"},
	}, relaycommon.FailTaskInfo("boom"))
	RecordTaskResult(&model.Task{
		Status:     model.TaskStatusFailure,
		Group:      "a",
		SubmitTime: now - 60,
		FinishTime: now,
		Properties: model.Properties{OriginModelName: "video-model"},
	}, &relaycommon.TaskInfo{UpstreamErrorCode: "content_policy_violation"})
	RecordTaskResult(&model.Task{
		Status: model.TaskStatusFailure, Group: "a", Properties: model.Properties{OriginModelName: "video-model"},
		FailReason: common.MediaPolicyFailureMessage(common.MediaContentSimilarityBlocked),
	}, nil)
	RecordTaskResult(&model.Task{Status: model.TaskStatusSuccess, FinishTime: now}, nil)

	assert.Equal(t, map[bucketKey]counters{
		{model: "video-model", group: "a"}: {
			requestCount:   2,
			successCount:   1,
			totalLatencyMs: 180000,
			outputTokens:   5000,
			generationMs:   100000,
		},
	}, mergedHotBuckets())
}

// Immediate terminal results use relay latency; failures have no throughput.
func TestRecordImmediateTaskResultSamplesTerminalOnly(t *testing.T) {
	hotBuckets.Clear()
	t.Cleanup(func() { hotBuckets.Clear() })
	info := &relaycommon.RelayInfo{OriginModelName: "image-model", UsingGroup: "a", StartTime: time.Now().Add(-2 * time.Second)}
	RecordImmediateTaskResult(info, &relaycommon.TaskInfo{Status: model.TaskStatusSuccess, TotalTokens: 4096})
	RecordImmediateTaskResult(info, &relaycommon.TaskInfo{Status: model.TaskStatusFailure, TotalTokens: 100})
	RecordImmediateTaskResult(info, relaycommon.FailTaskInfo("DataInspectionFailed: Output data may contain inappropriate content."))
	RecordImmediateTaskResult(info, relaycommon.FailTaskInfo("内容审核未通过，请调整提示词后重试"))
	RecordImmediateTaskResult(info, relaycommon.FailTaskInfo("触发内容审核拦截，请更换提示词"))
	RecordImmediateTaskResult(info, relaycommon.FailTaskInfo("该素材受版权限制，无法处理"))
	RecordImmediateTaskResult(info, relaycommon.FailTaskInfo("参考图片尺寸不符合要求"))
	RecordImmediateTaskResult(info, relaycommon.FailTaskInfo("Invalid reference video format"))
	RecordImmediateTaskResult(info, &relaycommon.TaskInfo{Status: model.TaskStatusInProgress})
	RecordImmediateTaskResult(info, nil)

	merged := mergedHotBuckets()
	require.Len(t, merged, 1)
	got := merged[bucketKey{model: "image-model", group: "a"}]
	assert.GreaterOrEqual(t, got.generationMs, int64(2000))
	assert.GreaterOrEqual(t, got.totalLatencyMs-got.generationMs, int64(2000))
	assert.Equal(t, counters{
		requestCount:   2,
		successCount:   1,
		totalLatencyMs: got.totalLatencyMs,
		outputTokens:   4096,
		generationMs:   got.generationMs,
	}, got)
}

func mergedHotBuckets() map[bucketKey]counters {
	merged := map[bucketKey]counters{}
	hotBuckets.Range(func(key, value any) bool {
		k := key.(bucketKey)
		k.bucketTs = 0
		mergeCounters(merged, k, value.(*atomicBucket).snapshot())
		return true
	})
	return merged
}

// TEST_PERF_MYSQL_DSN / TEST_PERF_POSTGRES_DSN optionally run the aggregation
// against isolated real MySQL/PostgreSQL databases.
func TestPerformanceAggregationAndFlush(t *testing.T) {
	for _, dialect := range []struct{ name, env string }{
		{"sqlite", ""}, {"mysql", "TEST_PERF_MYSQL_DSN"}, {"postgres", "TEST_PERF_POSTGRES_DSN"},
	} {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := ""
			if dialect.env != "" {
				dsn = os.Getenv(dialect.env)
				if dsn == "" {
					t.Skip("isolated test database DSN is not configured")
				}
			}
			t.Setenv("SQL_DSN", dsn)
			oldDB, oldPath, oldMaster, oldRedis := model.DB, common.SQLitePath, common.IsMasterNode, common.RedisEnabled
			oldType, oldLogType := common.MainDatabaseType(), common.LogDatabaseType()
			common.SQLitePath, common.IsMasterNode, common.RedisEnabled = filepath.Join(t.TempDir(), "perf.db"), false, false
			hotBuckets.Clear()
			t.Cleanup(func() {
				model.DB, common.SQLitePath, common.IsMasterNode, common.RedisEnabled = oldDB, oldPath, oldMaster, oldRedis
				common.SetDatabaseTypes(oldType, oldLogType)
				hotBuckets.Clear()
			})
			require.NoError(t, model.InitDB())
			db := model.DB
			sqlDB, err := db.DB()
			require.NoError(t, err)
			t.Cleanup(func() { require.NoError(t, sqlDB.Close()) })
			require.NoError(t, db.Migrator().DropTable(&model.PerfMetric{}))
			require.NoError(t, db.AutoMigrate(&model.PerfMetric{}))
			versionQuery := "SELECT version()"
			if dialect.name == "sqlite" {
				versionQuery = "SELECT sqlite_version()"
			}
			var version string
			require.NoError(t, db.Raw(versionQuery).Scan(&version).Error)
			t.Logf("database version: %s", version)

			now := time.Now()
			start, _ := queryWindow(now, 24)
			hour := now.Unix() - now.Unix()%3600 - 3600
			// Historical counters remain usable without reclassification or migration.
			for _, row := range []model.PerfMetric{
				{ModelName: "test-model", Group: "a", BucketTs: hour, RequestCount: 100, SuccessCount: 100, TotalLatencyMs: 100000, TtftCount: 100, TtftSumMs: 10000, OutputTokens: 200, GenerationMs: 40000},
				{ModelName: "test-model", Group: "inactive", BucketTs: hour, RequestCount: 100},
				{ModelName: "test-model", Group: "a", BucketTs: start - 3600, RequestCount: 100},
			} {
				require.NoError(t, model.UpsertPerfMetric(&row))
			}
			groups := []string{"a", "b"}

			t.Run("LecAPI route outcomes are private and channel-scoped", func(t *testing.T) {
				const route = "lec-mf-seedance-2-5-30ref"
				require.NoError(t, model.RecordLecAPIRouteOutcome(3, route, false))
				task := &model.Task{
					ChannelId: 3, Status: model.TaskStatusSuccess, FinishTime: now.Unix(),
					PrivateData: model.TaskPrivateData{
						Execution:   &model.TaskExecutionSnapshot{TaskPlugin: &model.TaskPluginSnapshot{Key: "lecapi"}},
						PluginState: []byte(`{"lecapiSubmitRoute":"lec-mf-seedance-2-5-30ref"}`),
					},
				}
				RecordTaskResult(task, nil)
				rejectedTask := *task
				rejectedTask.Status = model.TaskStatusFailure
				RecordTaskResult(&rejectedTask, &relaycommon.TaskInfo{UpstreamErrorCode: "content_policy_violation"})
				RecordTaskResult(&rejectedTask, relaycommon.FailTaskInfo("审核被卡，请调整提示词、参考素材后重新提交。"))
				require.NoError(t, model.RecordLecAPIRouteOutcome(4, route, true))
				stats, err := model.LecAPIRouteStats(3, []string{route})
				require.NoError(t, err)
				assert.Equal(t, []model.LecAPIRouteStat{{Route: route, ChannelID: 3, RequestCount: 2, SuccessCount: 1, SuccessRate: 50}}, stats)
				privateName := model.LecAPIRouteMetricPrefix + route
				public, err := QuerySummaryAll(24, nil, privateName)
				require.NoError(t, err)
				assert.NotContains(t, public.RecentSuccessSeries, privateName)
				assert.NotContains(t, lo.Map(public.Models, func(m ModelSummary, _ int) string { return m.ModelName }), privateName)
				series, err := Query(QueryParams{Model: privateName, Hours: 24})
				require.NoError(t, err)
				assert.Nil(t, series.Summary)
			})

			RecordRelayResult(context.Background(), &relaycommon.RelayInfo{OriginModelName: "test-model", UsingGroup: "b", StartTime: now}, types.InitOpenAIError("unknown", 400))
			businessRejected, err := QuerySummaryAll(24, groups)
			require.NoError(t, err)
			require.NotNil(t, businessRejected.Summary)
			assert.Equal(t, 100.0, businessRejected.Summary.SuccessRate)

			failure := &atomicBucket{}
			failure.add(Sample{LatencyMs: 2000})
			hotBuckets.Store(bucketKey{model: "test-model", group: "b", bucketTs: hour}, failure)
			before, err := Query(QueryParams{Model: "test-model", Hours: 24, AllowedGroups: groups})
			require.NoError(t, err)
			require.NotNil(t, before.Summary)
			assert.Equal(t, Summary{SuccessRate: 99.01, AvgLatencyMs: 1009, AvgTps: 5}, *before.Summary)
			assert.Equal(t, start, before.WindowStart)
			require.Len(t, before.Series, 1)
			assert.Equal(t, hour, before.Series[0].Ts)
			assert.InDelta(t, 99.01, before.Series[0].SuccessRate, 0.01)
			require.Len(t, before.Groups, 2)

			summary, err := QuerySummaryAll(24, groups)
			require.NoError(t, err)
			assert.Equal(t, before.Summary, summary.Summary)
			require.Len(t, summary.Models, 1)
			assert.Equal(t, 99.01, summary.Models[0].SuccessRate)
			assert.Equal(t, 99.01, summary.Models[0].RecentSuccessSeries[0].SuccessRate)
			encoded, err := common.Marshal(summary)
			require.NoError(t, err)
			assert.Contains(t, string(encoded), `"request_count":101`)
			assert.NotContains(t, string(encoded), "success_count")

			flushCompletedBuckets()
			flushCompletedBuckets()
			after, err := Query(QueryParams{Model: "test-model", Hours: 24, AllowedGroups: groups})
			require.NoError(t, err)
			assert.Equal(t, before.Summary, after.Summary)
			assert.Equal(t, before.Series, after.Series)

			RecordRelayResult(context.Background(), &relaycommon.RelayInfo{OriginModelName: "test-model", UsingGroup: "a", StartTime: now}, types.InitOpenAIError("context_length_exceeded", 400))
			after, err = Query(QueryParams{Model: "test-model", Hours: 24, AllowedGroups: groups})
			require.NoError(t, err)
			assert.Equal(t, before.Summary, after.Summary)
			onlyA, err := Query(QueryParams{Model: "test-model", Group: "a", Hours: 24, AllowedGroups: groups})
			require.NoError(t, err)
			assert.Equal(t, 100.0, onlyA.Summary.SuccessRate)
			empty, err := Query(QueryParams{Model: "missing", Hours: 24, AllowedGroups: groups})
			require.NoError(t, err)
			assert.Nil(t, empty.Summary)
			assert.Empty(t, empty.Series)

			require.NoError(t, model.UpsertPerfMetric(&model.PerfMetric{ModelName: "second-model", Group: "a", BucketTs: hour, RequestCount: 1}))
			combined, err := QuerySummaryAll(24, groups)
			require.NoError(t, err)
			assert.Equal(t, 98.04, combined.Summary.SuccessRate)
			assert.Equal(t, 99.01, combined.Models[0].SuccessRate)

			t.Run("recent models are summarized over their status sample hours", func(t *testing.T) {
				for i := range 26 {
					require.NoError(t, model.UpsertPerfMetric(&model.PerfMetric{
						ModelName: "history-model", Group: "a", BucketTs: hour - int64(i+1)*6*3600,
						RequestCount: 1, SuccessCount: 1,
					}))
				}
				for _, row := range []model.PerfMetric{
					{ModelName: "history-model", Group: "a", BucketTs: hour + 60, RequestCount: 100, SuccessCount: 100},
					{ModelName: "history-model", Group: "inactive", BucketTs: hour + 120, RequestCount: 100},
					{ModelName: "history-model", Group: "a", BucketTs: hour + 2*3600, RequestCount: 1},
					{ModelName: "history-idle", Group: "a", BucketTs: hour - 3*24*3600, RequestCount: 1},
					{ModelName: "history-hidden", Group: "inactive", BucketTs: hour - 3*24*3600, RequestCount: 1},
				} {
					require.NoError(t, model.UpsertPerfMetric(&row))
				}
				require.NoError(t, db.Create(&model.PerfMetric{ModelName: "history-model", Group: "a", BucketTs: hour - 3600}).Error)
				hotFailure := &atomicBucket{}
				hotFailure.add(Sample{})
				hotBuckets.Store(bucketKey{model: "history-model", group: "b", bucketTs: hour + 120}, hotFailure)
				hotSuccess := &atomicBucket{}
				hotSuccess.add(Sample{Success: true})
				hotBuckets.Store(bucketKey{model: "history-hot", group: "a", bucketTs: hour}, hotSuccess)
				hiddenFailure := &atomicBucket{}
				hiddenFailure.add(Sample{})
				hotBuckets.Store(bucketKey{model: "history-hidden", group: "inactive", bucketTs: hour}, hiddenFailure)

				window, err := QuerySummaryAll(24, groups)
				require.NoError(t, err)
				history, err := QuerySummaryAll(24, groups, "history-model", "history-idle", "history-hidden", "history-hot", "missing")
				require.NoError(t, err)
				assert.Equal(t, window.WindowStart, history.WindowStart)
				summaries := lo.KeyBy(history.Models, func(m ModelSummary) string { return m.ModelName })
				assert.Equal(t, int64(124), summaries["history-model"].RequestCount)
				assert.Equal(t, 99.19, summaries["history-model"].SuccessRate)
				assert.Equal(t, int64(1), summaries["history-idle"].RequestCount)
				assert.Equal(t, 0.0, summaries["history-idle"].SuccessRate)
				assert.NotContains(t, summaries, "history-hidden")
				points := history.RecentSuccessSeries["history-model"]
				require.Len(t, points, 24)
				expected := make([]SuccessRatePoint, 0, 24)
				for i := 23; i > 0; i-- {
					expected = append(expected, SuccessRatePoint{Ts: hour - int64(i)*6*3600, SuccessRate: 100})
				}
				expected = append(expected, SuccessRatePoint{Ts: hour, SuccessRate: 99.01})
				assert.Equal(t, expected, points)
				assert.Equal(t, []SuccessRatePoint{{Ts: hour - 3*24*3600, SuccessRate: 0}}, history.RecentSuccessSeries["history-idle"])
				assert.Equal(t, []SuccessRatePoint{{Ts: hour, SuccessRate: 100}}, history.RecentSuccessSeries["history-hot"])
				assert.Empty(t, history.RecentSuccessSeries["history-hidden"])
				assert.Empty(t, history.RecentSuccessSeries["missing"])

				denied, err := QuerySummaryAll(24, []string{}, "history-model", "history-hidden")
				require.NoError(t, err)
				assert.Empty(t, denied.RecentSuccessSeries)
				flushCompletedBuckets()
				persisted, err := QuerySummaryAll(24, groups, "history-model", "history-hot")
				require.NoError(t, err)
				assert.Equal(t, points, persisted.RecentSuccessSeries["history-model"])
				assert.Equal(t, history.RecentSuccessSeries["history-hot"], persisted.RecentSuccessSeries["history-hot"])
			})

			t.Run("recent history stops at the 7 day boundary even with fewer than 24 samples", func(t *testing.T) {
				historyStart, _ := queryWindow(now, 7*24)
				for _, row := range []model.PerfMetric{
					{ModelName: "history-boundary", Group: "a", BucketTs: historyStart, RequestCount: 1, SuccessCount: 1},
					{ModelName: "history-boundary", Group: "a", BucketTs: historyStart - 3600, RequestCount: 1},
					{ModelName: "history-expired", Group: "a", BucketTs: historyStart - 3600, RequestCount: 1},
				} {
					require.NoError(t, model.UpsertPerfMetric(&row))
				}
				hotExpired := &atomicBucket{}
				hotExpired.add(Sample{Success: true})
				hotBuckets.Store(bucketKey{model: "history-hot-expired", group: "a", bucketTs: historyStart - 3600}, hotExpired)
				hotBoundary := &atomicBucket{}
				hotBoundary.add(Sample{Success: true})
				hotBuckets.Store(bucketKey{model: "history-hot-boundary", group: "a", bucketTs: historyStart}, hotBoundary)

				history, err := QuerySummaryAll(24, groups, "history-boundary", "history-expired", "history-hot-expired", "history-hot-boundary")
				require.NoError(t, err)
				assert.Equal(t, []SuccessRatePoint{{Ts: historyStart, SuccessRate: 100}}, history.RecentSuccessSeries["history-boundary"])
				assert.Equal(t, []SuccessRatePoint{{Ts: historyStart, SuccessRate: 100}}, history.RecentSuccessSeries["history-hot-boundary"])
				assert.Empty(t, history.RecentSuccessSeries["history-expired"])
				assert.Empty(t, history.RecentSuccessSeries["history-hot-expired"])
			})
			t.Run("shutdown persists active samples once", func(t *testing.T) {
				Record(Sample{Model: "before-restart", Group: "a", Success: true, LatencyMs: 110})
				Record(Sample{Model: "before-restart", Group: "a", LatencyMs: 50})
				flushCompletedBuckets()
				rows, err := model.GetPerfMetrics("before-restart", "a", start, time.Now().Unix())
				require.NoError(t, err)
				assert.Empty(t, rows)
				FlushOnShutdown()
				FlushOnShutdown()
				rows, err = model.GetPerfMetrics("before-restart", "a", start, time.Now().Unix())
				require.NoError(t, err)
				require.Len(t, rows, 1)
				assert.EqualValues(t, 2, rows[0].RequestCount)
				assert.EqualValues(t, 1, rows[0].SuccessCount)
				assert.EqualValues(t, 160, rows[0].TotalLatencyMs)
			})
			t.Run("a completed video is visible after losing the active bucket", func(t *testing.T) {
				const name = "sd25-720p-per-video-3"
				finishedAt := time.Now().Unix()
				RecordTaskResult(&model.Task{
					Platform: "g7zy", Status: model.TaskStatusSuccess, Group: "a",
					SubmitTime: finishedAt - 600, FinishTime: finishedAt,
					Properties: model.Properties{OriginModelName: name, UpstreamModelName: "seedance_v2.5"},
				}, nil)
				RecordTaskResult(&model.Task{
					Platform: "g7zy", Status: model.TaskStatusFailure, Group: "a",
					SubmitTime: finishedAt - 300, FinishTime: finishedAt,
					Properties: model.Properties{OriginModelName: name},
				}, &relaycommon.TaskInfo{UpstreamErrorCode: "content_policy_violation"})
				// The task poller and the marketplace can run in different processes.
				hotBuckets.Clear()
				summary, err := QuerySummaryAll(24, groups, name)
				require.NoError(t, err)
				points := summary.RecentSuccessSeries[name]
				require.Len(t, points, 1)
				assert.Equal(t, 100.0, points[0].SuccessRate)
				idx := slices.IndexFunc(summary.Models, func(m ModelSummary) bool { return m.ModelName == name })
				require.NotEqual(t, -1, idx)
				assert.EqualValues(t, 1, summary.Models[idx].RequestCount)
				assert.EqualValues(t, 600_000, summary.Models[idx].AvgLatencyMs)
			})
		})
	}
}
