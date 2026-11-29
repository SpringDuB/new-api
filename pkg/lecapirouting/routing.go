// Package lecapirouting shares advisory video route load across gateway nodes.
package lecapirouting

import (
	"context"
	_ "embed"
	"fmt"
	"math"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/go-redis/redis/v8"
)

// Plan contains catalog costs for the compatible bodies of one request.
type Plan struct {
	Spec  string             `json:"spec"`
	Costs map[string]float64 `json:"costs"`
}

//go:embed reserve.lua
var reserveSource string

//go:embed finish.lua
var finishSource string

var reserve = redis.NewScript(reserveSource)
var finish = redis.NewScript(finishSource)

// An accepted task must be observed by the poller to keep consuming routing capacity.
const routeLeaseSeconds = 15 * 60

func Enabled() bool {
	return common.RedisEnabled && common.RDB != nil && common.GetEnvOrDefaultBool("LECAPI_ADAPTIVE_ROUTING", true)
}

// Reserve chooses and counts one attempt atomically. A nil plan on a delayed
// retry allows only previously priced routes under the same public task ID.
func Reserve(ctx context.Context, channel int, task string, plan *Plan, routes []string) (int, error) {
	if !Enabled() || channel <= 0 || task == "" || len(routes) == 0 {
		return -1, nil
	}
	spec := ""
	if plan != nil {
		spec = plan.Spec
		if spec == "" || len(spec) > 160 {
			return -1, nil
		}
	}
	ttl := max(3600, constant.TaskTimeoutMinutes*60+300)
	args := []any{task, spec, ttl, routeLeaseSeconds}
	for _, route := range routes {
		var cost float64
		if plan != nil {
			cost = plan.Costs[route]
			if cost <= 0 || math.IsNaN(cost) || math.IsInf(cost, 0) {
				return -1, nil
			}
		}
		args = append(args, route, cost)
	}
	ctx, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
	defer cancel()
	n, err := reserve.Run(ctx, common.RDB, []string{fmt.Sprintf("lecapi:dispatch:{%d}:", channel)}, args...).Int()
	if err != nil || n < 1 || n > len(routes) {
		return -1, err
	}
	return n - 1, nil
}

// Observe extends an accepted lease or closes a completed attempt once.
// Missing upstream timestamps do not train the controller with polling delay.
func Observe(channel int, task, route, outcome string, completedAt int64) {
	if !Enabled() || channel <= 0 || task == "" || route == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
	defer cancel()
	err := finish.Run(ctx, common.RDB, []string{fmt.Sprintf("lecapi:dispatch:{%d}:", channel)}, task, route, outcome, completedAt, routeLeaseSeconds).Err()
	if err != nil {
		common.SysLog(common.LogText("LecAPI route feedback unavailable: %s", err.Error()))
	}
}
