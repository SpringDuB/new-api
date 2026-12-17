package controller

import (
	"context"
	"maps"
	"math"
	"slices"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	perfmetrics "github.com/QuantumNous/new-api/pkg/perf_metrics"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

// Keyed by the published ID, retaining the exact upstream ID and observation
// hour for each row. A partial response must not move old data into a new hour.
type lecAPIMetricsSnapshot map[string]lecAPIMetric

type lecAPIMetric struct {
	Wire      string     `json:"model_name"`
	Hour      int64      `json:"hour"`
	Rate      *float64   `json:"success_rate,omitempty"`
	Available *bool      `json:"success_rate_available,omitempty"`
	Latency   int64      `json:"avg_latency_ms,omitempty"`
	Rates     []*float64 `json:"recent_rates,omitempty"`
	Latencies []int64    `json:"recent_latencies_ms,omitempty"`
	Statuses  []string   `json:"recent_statuses,omitempty"`
}

func (m *lecAPIMetric) normalize(hour int64) bool {
	m.Hour = hour
	// Slot positions are chronological and include the current partial hour.
	// A truncated vector cannot be dated reliably.
	for _, n := range []int{len(m.Rates), len(m.Latencies), len(m.Statuses)} {
		if n != 0 && n != 24 {
			return false
		}
	}
	if m.Available != nil && !*m.Available {
		m.Rate = nil
	}
	if m.Rate != nil && (*m.Rate < 0 || *m.Rate > 100) {
		return false
	}
	const maxLatency = int64(7 * 24 * time.Hour / time.Millisecond)
	if m.Latency < 0 || m.Latency > maxLatency {
		return false
	}
	for _, rate := range m.Rates {
		if rate != nil && (*rate < 0 || *rate > 100) {
			return false
		}
	}
	for _, latency := range m.Latencies {
		if latency < 0 || latency > maxLatency {
			return false
		}
	}
	for i, status := range m.Statuses {
		switch status {
		case "healthy", "degraded", "unhealthy":
		case "warning":
			m.Statuses[i] = "degraded"
		case "unknown":
			// Some upstream versions use 0 rather than null for an empty hour.
			if len(m.Rates) > 0 {
				m.Rates[i] = nil
			}
			if len(m.Latencies) > 0 {
				m.Latencies[i] = 0
			}
			m.Statuses[i] = ""
		default:
			m.Statuses[i] = ""
		}
	}
	// A row of empty slots is not a fresh observation and cannot replace a
	// recent good snapshot. Zero success with an available rate is real data.
	return m.Rate != nil || m.Latency > 0 ||
		slices.ContainsFunc(m.Rates, func(r *float64) bool { return r != nil }) ||
		slices.ContainsFunc(m.Latencies, func(ms int64) bool { return ms > 0 }) ||
		slices.ContainsFunc(m.Statuses, func(status string) bool { return status != "" })
}

func (state *lecAPIMonitor) syncMetrics(ctx context.Context, api *lecAPIClient) {
	state.MetricsFailed = true
	plugin, ok := jsplugin.DefaultRegistry.Get("lecapi")
	if !ok {
		return
	}
	routes, err := publicTaskModelRoutes(ctx, plugin)
	if err != nil {
		return
	}
	// Even on a failed fetch, discard retired models and changed bindings.
	now := time.Now().Unix()
	hour := now - now%3600
	for id, old := range state.metrics {
		if members := routes[id]; len(members) != 1 || members[0] != old.Wire || old.Hour < hour-23*3600 {
			delete(state.metrics, id)
		}
	}
	var doc struct {
		Success bool `json:"success"`
		Preview bool `json:"preview"`
		Data    struct {
			Models []common.RawMessage `json:"models"`
		} `json:"data"`
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if api.get(ctx, "api/perf-metrics/public", &doc) != nil || !doc.Success || doc.Preview {
		return
	}
	byWire := make(map[string]lecAPIMetric, len(doc.Data.Models))
	for _, raw := range doc.Data.Models {
		var row lecAPIMetric
		if common.Unmarshal(raw, &row) != nil || !lecAPIWire.MatchString(row.Wire) || !row.normalize(hour) {
			continue
		}
		if _, duplicate := byWire[row.Wire]; duplicate {
			// Ambiguous rows do not invalidate independent models.
			byWire[row.Wire] = lecAPIMetric{}
			continue
		}
		byWire[row.Wire] = row
	}
	if state.metrics == nil {
		state.metrics = make(lecAPIMetricsSnapshot)
	}
	matched := 0
	for id, members := range routes {
		if len(members) != 1 {
			continue
		}
		if row := byWire[members[0]]; row.Wire != "" {
			state.metrics[id] = row
			matched++
		}
	}
	if matched == 0 {
		return
	}
	state.MetricsAt, state.MetricsModels, state.MetricsFailed = now, matched, false
}

// Only expose metrics for models still served by the synchronized channel and
// visible to the viewer. Never run plugin code or contact LecAPI on a card read.
func visibleLecAPIMetrics(c *gin.Context, start int64) lecAPIMetricsSnapshot {
	plugin, ok := jsplugin.DefaultRegistry.Get("lecapi")
	if !ok {
		return nil
	}
	state, err := readLecAPIMonitor()
	if err != nil || state.MetricsAt < start || len(state.metrics) == 0 {
		return nil
	}
	var group string
	if id := c.GetInt("id"); id > 0 {
		user, err := model.GetUserCache(id)
		if err != nil {
			return nil
		}
		group = user.Group
	}
	groups := append(slices.Collect(maps.Keys(service.GetUserUsableGroups(group))), "all")
	channels, err := model.GetEnabledModelChannels(groups, plugin.Meta.Models)
	if err != nil {
		return nil
	}
	visible := make(lecAPIMetricsSnapshot)
	var mappings map[string]string
	checkedSource := false
	for id, row := range state.metrics {
		if row.Hour < start || row.Hour > start+23*3600 {
			continue
		}
		for _, channel := range channels[id] {
			if channel.Id != state.ChannelID {
				continue
			}
			// The same channel metadata is repeated on every enabled ability.
			if !checkedSource {
				if channel.Type != constant.ChannelTypeTaskPlugin || !slices.Equal(channel.GetSetting().TaskPluginBindings(), []string{"lecapi"}) {
					return nil
				}
				if raw := channel.GetModelMapping(); raw != "" && common.UnmarshalJsonStr(raw, &mappings) != nil {
					return nil
				}
				checkedSource = true
			}
			if target, cycle := model.FollowChannelModelMapping(mappings, id); !cycle && (target == id || target == row.Wire) {
				visible[id] = row
			}
			break
		}
	}
	return visible
}

// The catalog intentionally has no request counters, overall operational
// totals, or separate provider series. The normal summary API remains local.
type catalogMetric struct {
	ModelName    string              `json:"model_name"`
	Rate         *float64            `json:"success_rate"`
	Latency      int64               `json:"avg_latency_ms"`
	Series       []catalogMetricHour `json:"recent_success_series,omitempty"`
	Supplemented bool                `json:"supplemented,omitempty"`
}

type catalogMetricHour struct {
	Ts      int64    `json:"ts"`
	Rate    *float64 `json:"success_rate"`
	Latency int64    `json:"avg_latency_ms,omitempty"`
	Status  string   `json:"status,omitempty"`
}

func catalogMetrics(local perfmetrics.SummaryAllResult, upstream lecAPIMetricsSnapshot) []catalogMetric {
	byID := make(map[string]perfmetrics.ModelSummary, len(local.Models))
	for _, m := range local.Models {
		byID[m.ModelName] = m
	}
	for id := range upstream {
		if _, ok := byID[id]; !ok {
			byID[id] = perfmetrics.ModelSummary{ModelName: id}
		}
	}
	models := make([]catalogMetric, 0, len(byID))
	for _, id := range slices.Sorted(maps.Keys(byID)) {
		m := mergeCatalogMetric(local.WindowStart, byID[id], upstream[id])
		if m.Rate != nil || m.Latency > 0 || len(m.Series) > 0 {
			models = append(models, m)
		}
	}
	return models
}

// Upstream publishes hourly observations, not sample counts, and may already
// include our calls. Use each hour once, preferring local measurements. Retain
// the actual source summary for an unmixed window; otherwise weight hours equally.
func mergeCatalogMetric(start int64, local perfmetrics.ModelSummary, upstream lecAPIMetric) catalogMetric {
	result := catalogMetric{ModelName: local.ModelName}
	var hours [24]catalogMetricHour
	for _, p := range local.RecentSuccessSeries {
		if p.Ts >= start && p.Ts < start+24*3600 {
			hours[(p.Ts-start)/3600] = catalogMetricHour{Ts: p.Ts, Rate: &p.SuccessRate, Latency: p.AvgLatencyMs}
		}
	}
	var rateSum float64
	var latencySum int64
	var rates, latencies int
	var addedRate, addedLatency bool
	for i, slot := range hours {
		slot.Ts = start + int64(i)*3600
		idx := 23 + (slot.Ts-upstream.Hour)/3600
		if idx >= 0 && idx < 24 {
			if slot.Rate == nil {
				if idx < int64(len(upstream.Rates)) {
					slot.Rate = upstream.Rates[idx]
				}
				if idx < int64(len(upstream.Statuses)) {
					slot.Status = upstream.Statuses[idx]
				}
				addedRate = addedRate || slot.Rate != nil
				result.Supplemented = result.Supplemented || slot.Status != ""
			}
			if slot.Latency == 0 && idx < int64(len(upstream.Latencies)) && upstream.Latencies[idx] > 0 {
				slot.Latency = upstream.Latencies[idx]
				addedLatency = true
			}
		}
		if slot.Rate != nil {
			rateSum += *slot.Rate
			rates++
		}
		if slot.Latency > 0 {
			latencySum += slot.Latency
			latencies++
		}
		if slot.Rate != nil || slot.Latency > 0 || slot.Status != "" {
			result.Series = append(result.Series, slot)
		}
	}
	sameWindow := upstream.Hour == start+23*3600
	switch {
	case local.RequestCount > 0 && !addedRate:
		result.Rate = &local.SuccessRate
	case local.RequestCount == 0 && sameWindow && upstream.Rate != nil:
		result.Rate = upstream.Rate
		addedRate = true
	case rates > 0:
		rate := math.Round(rateSum*100/float64(rates)) / 100
		result.Rate = &rate
	}
	switch {
	case local.AvgLatencyMs > 0 && !addedLatency:
		result.Latency = local.AvgLatencyMs
	case local.AvgLatencyMs == 0 && sameWindow && upstream.Latency > 0:
		result.Latency = upstream.Latency
		addedLatency = true
	case latencies > 0:
		result.Latency = latencySum / int64(latencies)
	}
	result.Supplemented = result.Supplemented || addedRate || addedLatency
	return result
}
