package perfmetrics

import (
	"math"
	"strconv"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting/perf_metrics_setting"
)

func flushLoop() {
	for {
		interval := perf_metrics_setting.GetFlushIntervalMinutes()
		time.Sleep(time.Duration(interval) * time.Minute)
		setting := perf_metrics_setting.GetSetting()
		if !setting.Enabled {
			continue
		}
		flushCompletedBuckets()
		cleanupExpiredMetrics(setting.RetentionDays)
	}
}

var flushMu sync.Mutex

// FlushOnShutdown waits for any periodic flush and drains the last partial bucket.
// Repeated calls persist only samples that have not already been written.
func FlushOnShutdown() { flushBucketsBefore(math.MaxInt64) }

func flushCompletedBuckets() { flushBucketsBefore(bucketStart(time.Now().Unix())) }

func flushBucketsBefore(cutoff int64) {
	flushMu.Lock()
	defer flushMu.Unlock()
	hotBuckets.Range(func(key, value any) bool {
		k := key.(bucketKey)
		if k.bucketTs >= cutoff {
			return true
		}

		bucket := value.(*atomicBucket)
		drained := bucket.drain()
		if drained.requestCount == 0 {
			deleteOldEmptyBucket(k, key)
			return true
		}

		if !persistBucket(k, drained) {
			bucket.addCounters(drained)
			return true
		}

		deleteOldEmptyBucket(k, key)
		return true
	})
}

func persistBucket(key bucketKey, value counters) bool {
	err := model.UpsertPerfMetric(&model.PerfMetric{
		ModelName:      key.model,
		Group:          key.group,
		BucketTs:       key.bucketTs,
		RequestCount:   value.requestCount,
		SuccessCount:   value.successCount,
		TotalLatencyMs: value.totalLatencyMs,
		TtftSumMs:      value.ttftSumMs,
		TtftCount:      value.ttftCount,
		OutputTokens:   value.outputTokens,
		GenerationMs:   value.generationMs,
	})
	if err != nil {
		common.SysError(common.LogText("failed to persist perf metric bucket model=%s group=%s bucket=%d: %s", key.model, key.group, key.bucketTs, err.Error()))
	}
	return err == nil
}

func deleteOldEmptyBucket(k bucketKey, rawKey any) {
	if k.bucketTs < bucketStart(time.Now().Add(-24*time.Hour).Unix()) {
		hotBuckets.Delete(rawKey)
	}
}

func cleanupExpiredMetrics(retentionDays int) {
	if retentionDays <= 0 {
		return
	}
	cutoff := time.Now().Add(-time.Duration(retentionDays) * 24 * time.Hour).Unix()
	if err := model.DeletePerfMetricsBefore(cutoff); err != nil {
		common.SysError(common.LogText("failed to cleanup expired perf metrics: %s", err.Error()))
	}
}

func redisCounters(values map[string]string) counters {
	return counters{
		requestCount:   parseRedisInt(values["req"]),
		successCount:   parseRedisInt(values["ok"]),
		totalLatencyMs: parseRedisInt(values["lat"]),
		ttftSumMs:      parseRedisInt(values["ttft"]),
		ttftCount:      parseRedisInt(values["ttft_n"]),
		outputTokens:   parseRedisInt(values["out"]),
		generationMs:   parseRedisInt(values["gen_ms"]),
	}
}

func parseRedisInt(value string) int64 {
	if value == "" {
		return 0
	}
	parsed, _ := strconv.ParseInt(value, 10, 64)
	return parsed
}
