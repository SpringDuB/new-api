package plugins_test

import (
	"strconv"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/pkg/lecapirouting"
	"github.com/alicebob/miniredis/v2"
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
