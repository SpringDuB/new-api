package controller

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"net/url"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	"github.com/QuantumNous/new-api/plugins"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/billing_setting"
	"github.com/gin-gonic/gin"
)

const (
	lecAPIMonitorOption   = "LecAPIMonitor"
	lecAPIDefaultInterval = 5 * 60 // seconds
	lecAPIMinInterval     = 30
	lecAPIMaxInterval     = 7 * 24 * 60 * 60
)

var lecAPISyncLock sync.Mutex
var lecAPIWire = regexp.MustCompile(`(?i)^[a-z0-9][a-z0-9_.-]{0,126}$`)
var lecAPILegacyID = regexp.MustCompile(`(?i)^(?:st-gpt-image-2(?:\.6)?|st-image-2\.5|mg-magi-2|lec-.*(?:seedance|sd)-2-[05](?:-.*)?|sd(?:25?|25-flash|2-fast|2-mini)-[0-9]+p-per-video-[0-9.]+|(?:seedance|wan|magi)-[a-z0-9.-]+-per-(?:request|second|token))$`)

type lecAPIMonitor struct {
	saved         string                // Original option value, used to discard stale checks from another node.
	metrics       lecAPIMetricsSnapshot // Stored atomically with the monitor, never returned in monitor responses.
	MetricsAt     int64                 `json:"metrics_at"`
	MetricsModels int                   `json:"metrics_models"`
	MetricsFailed bool                  `json:"metrics_failed"`
	ChannelID     int                   `json:"channel_id"`
	Enabled       bool                  `json:"enabled"`
	Interval      int64                 `json:"interval"`
	NextCheck     int64                 `json:"next_check_at"`
	Checked       int64                 `json:"checked_at"`
	Succeeded     int64                 `json:"succeeded_at"`
	Changed       int64                 `json:"changed_at"`
	Added         []string              `json:"added"`
	Updated       []string              `json:"updated"`
	Removed       []string              `json:"removed"`
	Skipped       []string              `json:"skipped"`
	Problem       string                `json:"problem,omitempty"`
}

// Keep the original top-level option fields for installations with an existing
// schedule. The snapshot participates in its compare-and-swap, not plugin versions.
type savedLecAPIMonitor struct {
	lecAPIMonitor
	Snapshot lecAPIMetricsSnapshot `json:"metrics_snapshot,omitempty"`
}

type lecAPICatalogRow struct {
	ID       string `json:"id"`
	Upstream string `json:"upstream"`
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	Rates    []struct {
		Label string  `json:"label"`
		Unit  string  `json:"unit"`
		Cost  float64 `json:"cost"`
		Sale  float64 `json:"sale"`
	} `json:"rates"`
	Override bool `json:"override,omitempty"`
}

func readLecAPIMonitor() (lecAPIMonitor, error) {
	var state lecAPIMonitor
	var option model.Option
	if err := model.DB.Where(&model.Option{Key: lecAPIMonitorOption}).Limit(1).Find(&option).Error; err != nil {
		return state, err
	}
	if option.Value != "" {
		var record savedLecAPIMonitor
		if err := common.UnmarshalJsonStr(option.Value, &record); err != nil {
			return state, err
		}
		state = record.lecAPIMonitor
		state.saved, state.metrics = option.Value, record.Snapshot
	}
	// Legacy options only store the last check. A deadline relative to the
	// current read would be postponed indefinitely on each scheduler wakeup.
	if state.Interval < lecAPIMinInterval || state.Interval > lecAPIMaxInterval {
		state.Interval = lecAPIDefaultInterval
	}
	if state.Enabled && state.NextCheck == 0 {
		state.NextCheck = state.Checked + state.Interval
	}
	return state, nil
}

func GetLecAPIMonitor(c *gin.Context) {
	state, err := readLecAPIMonitor()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	plugin, ok := jsplugin.DefaultRegistry.Get("lecapi")
	// Always expose the switch so a disabled plugin can still be taken off the schedule.
	version := ""
	if ok {
		version = plugin.Meta.Version
	}
	rows := []lecAPICatalogRow{}
	if ok && plugin.Engine.HasExport("listLecAPICatalog") {
		if err := plugin.Engine.CallInto(c.Request.Context(), &rows, "listLecAPICatalog"); err != nil {
			common.ApiError(c, err)
			return
		}
		for i, row := range rows {
			effective, _ := billing_setting.ResolveTaskBillingExprForPlugin(plugin.Meta, row.ID, row.ID)
			rows[i].Override = effective != plugin.Meta.ModelDefaults[row.ID].BillingExpr
		}
		slices.SortFunc(rows, func(a, b lecAPICatalogRow) int { return strings.Compare(a.ID, b.ID) })
	}
	common.ApiSuccess(c, gin.H{"monitor": state, "models": rows, "version": version, "interval": state.Interval, "server_time": time.Now().Unix()})
}

func UpdateLecAPIMonitor(c *gin.Context) {
	var request struct {
		ChannelID int    `json:"channel_id"`
		Action    string `json:"action"`
		Interval  int64  `json:"interval"`
	}
	if c.ShouldBindJSON(&request) != nil || !slices.Contains([]string{"enable", "disable", "sync", "interval"}, request.Action) {
		common.ApiErrorT(c, "Invalid request")
		return
	}
	if request.Action == "interval" && (request.Interval < lecAPIMinInterval || request.Interval > lecAPIMaxInterval) {
		common.ApiErrorT(c, "The sync interval must be between 30 seconds and 7 days.")
		return
	}
	if !lecAPISyncLock.TryLock() {
		common.ApiErrorT(c, "Sync already in progress")
		return
	}
	defer lecAPISyncLock.Unlock()
	state, err := readLecAPIMonitor()
	if err != nil {
		common.ApiError(c, err)
		return
	}
	switch request.Action {
	case "interval":
		if request.Interval != state.Interval {
			state.Interval = request.Interval
			state.scheduleNext()
		}
	case "disable":
		state.Enabled = false
		state.NextCheck = 0
	case "enable", "sync":
		id := request.ChannelID
		if _, err := lecAPISource(id); err != nil || state.Enabled && id != state.ChannelID {
			common.ApiErrorT(c, "This channel is unavailable for the selected plugin")
			return
		}
		if state.ChannelID != id {
			state = lecAPIMonitor{ChannelID: id, Interval: state.Interval, saved: state.saved}
		}
		if request.Action == "enable" {
			state.Enabled = true
		}
		state.check(c.Request.Context())
	}
	if err := state.save(); err != nil {
		common.ApiError(c, err)
		return
	}
	recordManageAudit(c, "task_plugin.lecapi."+request.Action, map[string]any{"channel_id": state.ChannelID, "interval": state.Interval, "problem": state.Problem, "changed_at": state.Changed})
	common.ApiSuccess(c, state)
}

func (state lecAPIMonitor) save() error {
	data, err := common.Marshal(savedLecAPIMonitor{lecAPIMonitor: state, Snapshot: state.metrics})
	if err != nil {
		return err
	}
	if state.saved == "" {
		return model.DB.Create(&model.Option{Key: lecAPIMonitorOption, Value: string(data)}).Error
	}
	if string(data) == state.saved {
		return nil
	}
	// Never let a slow poll re-enable the monitor or revert a newer channel selection.
	result := model.DB.Model(&model.Option{}).Where(&model.Option{Key: lecAPIMonitorOption, Value: state.saved}).Update("value", string(data))
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return common.NewMessage("Sync already in progress")
	}
	return nil
}

func (state *lecAPIMonitor) scheduleNext() {
	if state.Enabled {
		state.NextCheck = time.Now().Unix() + state.Interval
	}
}

func MonitorLecAPI() {
	for {
		time.Sleep(pollLecAPIMonitor())
	}
}

func pollLecAPIMonitor() time.Duration {
	// A schedule saved on any node starts a fresh interval. Re-read the option
	// by the earliest possible new deadline, but only contact LecAPI when due.
	const refresh = lecAPIMinInterval * time.Second
	if !constant.TaskPluginEnabled {
		return refresh
	}
	lecAPISyncLock.Lock()
	defer lecAPISyncLock.Unlock()
	state, err := readLecAPIMonitor()
	if err != nil {
		common.SysError("Could not read LecAPI monitor status")
		return refresh
	}
	if !state.Enabled {
		return refresh
	}
	if state.NextCheck <= time.Now().Unix() {
		state.check(context.Background())
		if err := state.save(); err != nil {
			common.SysError("Could not persist LecAPI monitor status")
			return refresh
		}
	}
	return min(refresh, time.Until(time.Unix(state.NextCheck, 0)))
}

func lecAPISource(id int) (*model.Channel, error) {
	plugin, ok := jsplugin.DefaultRegistry.Get("lecapi")
	if id <= 0 || !ok {
		return nil, errors.New("channel")
	}
	channel, err := model.GetChannelById(id, true)
	if err != nil || channel.Type != constant.ChannelTypeTaskPlugin || !taskModelCatalogChannelMatches(channel, plugin.Meta) || len(channel.GetSetting().TaskPluginBindings()) != 1 {
		return nil, errors.New("channel")
	}
	return channel, nil
}

// All four reads share the selected channel, key, proxy and redirect policy.
// Anonymous public requests can return just one preview model.
type lecAPIClient struct {
	base    *url.URL
	client  http.Client
	headers http.Header
	key     string
}

func newLecAPIClient(channel *model.Channel) (*lecAPIClient, error) {
	base := strings.TrimSpace(channel.GetBaseURL())
	if base == "" {
		base = "https://api.lecapi.net"
	}
	u, err := url.Parse(base)
	if err != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || u.Fragment != "" || u.RawQuery != "" || u.ForceQuery {
		return nil, errors.New("channel")
	}
	loopback := strings.EqualFold(u.Hostname(), "localhost")
	if ip := net.ParseIP(u.Hostname()); ip != nil && ip.IsLoopback() {
		loopback = true
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && loopback) {
		return nil, errors.New("channel")
	}
	u.Path = strings.TrimSuffix(strings.TrimSuffix(strings.TrimRight(u.Path, "/"), "/v1/models"), "/v1")
	u.RawPath = ""
	key, _, apiErr := channel.GetNextEnabledKey()
	key = strings.TrimSpace(key)
	if apiErr != nil || key == "" {
		return nil, errors.New("channel")
	}
	headers, err := buildFetchModelsHeaders(channel, key)
	if err != nil {
		return nil, errors.New("channel")
	}
	settings := channel.GetSetting()
	shared, err := service.GetHttpClientWithProxySettings(settings.Proxy, settings)
	if err != nil {
		return nil, errors.New("channel")
	}
	client := http.Client{Transport: shared.Transport, Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return &lecAPIClient{base: u, client: client, headers: headers, key: key}, nil
}

func (api *lecAPIClient) get(ctx context.Context, path string, doc any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, api.base.JoinPath(path).String(), nil)
	if err != nil {
		return errors.New("channel")
	}
	req.Header = api.headers.Clone()
	req.Host = api.headers.Get("Host")
	req.Header.Set("Accept", "application/json")
	resp, err := api.client.Do(req)
	if err != nil {
		return errors.New("connection")
	}
	const limit = 4 << 20
	body, readErr := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	resp.Body.Close()
	if resp.StatusCode == 401 || resp.StatusCode == 403 {
		return errors.New("credentials")
	}
	if resp.StatusCode != http.StatusOK || readErr != nil {
		return errors.New("connection")
	}
	if len(body) > limit || (len(api.key) >= 8 && bytes.Contains(body, []byte(api.key))) || common.Unmarshal(body, doc) != nil {
		return errors.New("incomplete")
	}
	return nil
}

func (api *lecAPIClient) catalog(ctx context.Context) ([][]map[string]any, error) {
	var catalogs [][]map[string]any
	for _, path := range []string{"v1/models", "api/media-models/catalog", "api/pricing"} {
		var doc struct {
			Success *bool            `json:"success"`
			Preview bool             `json:"preview"`
			HasMore bool             `json:"has_more"`
			Total   int              `json:"total"`
			Data    []map[string]any `json:"data"`
		}
		if err := api.get(ctx, path, &doc); err != nil {
			return nil, err
		}
		if doc.Preview || doc.HasMore || doc.Total > len(doc.Data) || (doc.Success == nil && path != "v1/models") || doc.Success != nil && !*doc.Success || len(doc.Data) == 0 {
			return nil, errors.New("incomplete")
		}
		seen := map[string]bool{}
		for _, row := range doc.Data {
			field := "id"
			if path == "api/pricing" {
				field = "model_name"
			}
			wire, _ := row[field].(string)
			if wire == "" || wire == api.key || seen[wire] || !validModelConfigValue(row, 0) {
				return nil, errors.New("incomplete")
			}
			if path == "api/media-models/catalog" && (row["kind"] == "image" || row["kind"] == "video" || row["kind"] == "audio") {
				availability, _ := row["availability"].(map[string]any)
				status, _ := row["status"].(string)
				if _, ok := availability["routable"].(bool); !ok || strings.TrimSpace(status) == "" || !lecAPIWire.MatchString(wire) || strings.EqualFold(wire, "lec-") {
					return nil, errors.New("incomplete")
				}
			}
			seen[wire] = true
		}
		catalogs = append(catalogs, doc.Data)
	}
	return catalogs, nil
}

func (state *lecAPIMonitor) check(parent context.Context) {
	ctx, cancel := context.WithTimeout(parent, 45*time.Second)
	defer cancel()
	// Start the interval on completion, including failures and slow responses.
	defer state.scheduleNext()
	state.Checked = time.Now().Unix()
	channel, err := lecAPISource(state.ChannelID)
	if err != nil {
		state.Problem = "channel"
		return
	}
	api, err := newLecAPIClient(channel)
	if err != nil {
		state.Problem = "channel"
		return
	}
	catalogs, err := api.catalog(ctx)
	if err != nil {
		state.Problem = err.Error()
		return
	}
	state.Problem = "publish"
	if err = state.apply(ctx, channel, catalogs); err != nil {
		common.SysError(fmt.Sprintf("LecAPI catalog sync failed (channel=%d, reason=%s)", channel.Id, state.Problem))
		return
	}
	state.Problem = ""
	state.Succeeded = state.Checked
	// An unchanged catalog still gets fresh metrics. A metrics outage must not
	// roll back a successful publication or make the model sync look failed.
	state.syncMetrics(ctx, api)
}

// Upgrade only known factory releases. A custom driver must never be silently
// replaced by a background check, even if it uses the same key and version.
func lecAPIDriver(source string) string {
	source = strings.ReplaceAll(source, "\r\n", "\n")
	for _, pair := range [][2]string{{modelConfigStart, modelConfigEnd}, {offerStart, offerEnd}} {
		prefix, rest, ok := strings.Cut(source, pair[0])
		if !ok {
			continue
		}
		_, suffix, ok := strings.Cut(rest, pair[1])
		if !ok {
			return ""
		}
		source = prefix + pair[0] + pair[1] + suffix
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(source)))
}

func (state *lecAPIMonitor) apply(ctx context.Context, channel *model.Channel, catalogs [][]map[string]any) error {
	current, err := activeTaskModelConfig(ctx, "lecapi")
	if err != nil {
		return err
	}
	factory, err := plugins.Source("lecapi")
	if err != nil {
		return err
	}
	driver := lecAPIDriver(current.Source)
	if driver != lecAPIDriver(factory) {
		switch driver {
		case "88e8065e7e79729a9c1a64a34ee8608d9975cfa88b2c34eec1462b4bad90411c", // 1.34.2
			"7d101ce556919adff26dfc96a2ff45ff255cb70fc0537c22f7df111e592fc27a", // 1.35.0
			"e276900c0f6e0e90fac89b5c6b4022df532936f22b5724fc4e245f32ec30dad1", // 1.35.1
			"5c5bc27a29b2cbbe0bcfbd889cc9147fbfda0005391f136941c1dc76cbe5743c": // 1.35.4
			// Carry the saved model book forward so a skipped quote or a
			// historical task keeps its last verified profile on upgrade.
			_, rest, _ := strings.Cut(current.Source, modelConfigStart)
			literal, _, _ := strings.Cut(rest, modelConfigEnd)
			var book taskModelConfigBook
			if err := common.UnmarshalJsonStr(literal, &book); err != nil {
				return err
			}
			book.Version = ""
			data, err := common.Marshal(book)
			if err != nil {
				return err
			}
			prefix, tail, _ := strings.Cut(factory, modelConfigStart)
			_, suffix, _ := strings.Cut(tail, modelConfigEnd)
			factory = prefix + modelConfigStart + strings.ReplaceAll(string(data), "/*@", `/\u002a@`) + modelConfigEnd + suffix
		// The original 1.33.0 catalog shipped before structured failure reporting.
		case "66796bf5d1cd12771e08ba38af9bc3aa5dd58f643fac39054c65b66f005565b3",
			"bd52264760af05461297c3c966bffbb8fc32dfd459cfb101ce2e6184fcc533b0", "c686e0e1eea352b8a86203f16111cab293c5a5941eb5bccaab65de91d2478ac6",
			"c3e1b723060b34c9971359869f1c29aa0da6413cb20ec44a05a0b2df35b77b53", "65158f4ceb1b988e154606d6e21046a9e1d22d213a007f08f629659cd24d2e98",
			"d9952687eb6a9f96cc3eb4a9fcf8bc32cb463427dbf91c3c030efba053c8318b":
		default:
			state.Problem = "custom"
			return errors.New("custom driver")
		}
		baseline, err := compiledModelConfig(ctx, "lecapi", factory)
		if err != nil {
			return err
		}
		baseline.Active, baseline.Meta, baseline.Routes = current.Active, current.Meta, current.Routes
		current = baseline
	}
	ids := make([]string, 0, len(catalogs[0]))
	for _, row := range catalogs[0] {
		ids = append(ids, row["id"].(string))
	}
	var plan struct {
		Rows    map[string]common.RawMessage `json:"rows"`
		Skipped []string                     `json:"skipped"`
		Count   int                          `json:"count"`
	}
	publishedModels := current.Meta.Models
	if current.Active == nil {
		publishedModels = channel.GetModels()
	}
	if err := current.Loaded.Engine.CallInto(ctx, &plan, "planLecAPISync", catalogs[1], catalogs[2], ids, publishedModels); err != nil {
		return err
	}
	if plan.Count == 0 || len(current.Tables) != 1 {
		state.Problem = "incomplete"
		return errors.New("no verified media models")
	}
	current.SourceChannel = channel.Id
	var edits []taskModelConfigEdit
	for _, wire := range slices.Sorted(maps.Keys(plan.Rows)) {
		var prior, next any
		if old := current.Tables[0].Rows[wire]; len(old) > 0 {
			if err := common.Unmarshal(old, &prior); err != nil {
				return err
			}
		}
		if err := common.Unmarshal(plan.Rows[wire], &next); err != nil {
			return err
		}
		if !reflect.DeepEqual(prior, next) {
			edits = append(edits, taskModelConfigEdit{Table: "models", ID: wire, Value: plan.Rows[wire]})
		}
	}
	// A channel may still contain model IDs from a factory version with merged pools.
	published := maps.Clone(current.Routes)
	for _, id := range channel.GetModels() {
		if _, exists := published[id]; exists {
			continue
		}
		if lecAPILegacyID.MatchString(id) || strings.HasPrefix(id, "lec-") && (plan.Rows[id] != nil || current.Tables[0].Rows[id] != nil) {
			current.Routes[id] = []string{id}
		}
	}
	if len(edits) == 0 && current.Active != nil && current.Source == string(current.Active.Source) {
		changes, err := model.PreviewTaskModelCatalog("lecapi", nil, current.Routes, published, channel.Id)
		if err != nil {
			return err
		}
		if len(changes) == 0 {
			if serving, ok := jsplugin.DefaultRegistry.Get("lecapi"); !ok || serving.Meta.Version != current.Meta.Version {
				return errors.New("LecAPI plugin has not been activated")
			}
			state.Skipped = plan.Skipped
			return nil
		}
	}
	preview, release, err := prepareTaskModelConfig(ctx, current, edits)
	if err != nil {
		return err
	}
	// Do not mass-retire a live catalog on a truncated or differently scoped reply.
	retired := 0
	for _, id := range preview.Removed {
		if _, existed := published[id]; existed && !lecAPILegacyID.MatchString(id) {
			retired++
		}
	}
	if retired > max(5, len(current.Meta.Models)/2) {
		state.Problem = "incomplete"
		return errors.New("incomplete catalog")
	}
	for _, id := range preview.State.Meta.Models {
		d := preview.State.Meta.ModelDefaults[id]
		if d.BillingExpr == "" {
			return errors.New("missing billing expression")
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	// The upstream reads can outlive an operator's stop or channel change on another node.
	latest, err := readLecAPIMonitor()
	if err != nil {
		return err
	}
	if latest.saved != state.saved {
		return common.NewMessage("Sync already in progress")
	}
	if err := publishModelConfig(context.WithoutCancel(ctx), current, preview, release); err != nil {
		return err
	}
	serving, ok := jsplugin.DefaultRegistry.Get("lecapi")
	if !ok || serving.Meta.Version != release.Version {
		return errors.New("LecAPI plugin was not activated")
	}
	state.Changed = state.Checked
	state.Added, state.Updated, state.Removed, state.Skipped = preview.Added, preview.Updated, preview.Removed, plan.Skipped
	return nil
}
