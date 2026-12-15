package controller

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
	"unicode"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	"github.com/QuantumNous/new-api/plugins"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/billing_setting"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const modelConfigStart = "/*@model-config*/"
const modelConfigEnd = "/*@end-model-config*/"

type taskModelConfigBook struct {
	Version string                                  `json:"version"`
	Tables  map[string]map[string]common.RawMessage `json:"tables"`
}

type taskModelConfigTable struct {
	ID       string                       `json:"id"`
	Kind     string                       `json:"kind"`
	Retire   bool                         `json:"retire"`
	Rows     map[string]common.RawMessage `json:"rows"`
	Optional []string                     `json:"optional,omitempty"`
	Changed  []string                     `json:"changed"`
}

type taskModelConfigState struct {
	SourceChannel int                    `json:"-"`
	Loaded        *jsplugin.LoadedPlugin `json:"-"`
	Revision      string                 `json:"revision"`
	Meta          jsplugin.Meta          `json:"meta"`
	Tables        []taskModelConfigTable `json:"tables"`
	Routes        model.TaskModelRoutes  `json:"routes"`
	Offers        bool                   `json:"offers"`
	Prices        map[string]string      `json:"prices"`
	DriverVersion string                 `json:"-"`
	Source        string                 `json:"-"`
	Active        *model.TaskPlugin      `json:"-"`
}

type taskModelConfigEdit struct {
	Table string            `json:"table"`
	ID    string            `json:"id"`
	Value common.RawMessage `json:"value"`
}

type taskModelConfigPreview struct {
	Version      string                     `json:"version"`
	Added        []string                   `json:"added"`
	Removed      []string                   `json:"removed"`
	Updated      []string                   `json:"updated"`
	Overrides    []string                   `json:"overrides"`
	Channels     []model.OfferChannelChange `json:"channels"`
	Confirmation string                     `json:"confirmation"`
	State        taskModelConfigState       `json:"state"`
}

func compiledModelConfig(ctx context.Context, key, source string) (taskModelConfigState, error) {
	state := taskModelConfigState{Source: source, Revision: fmt.Sprintf("%x", sha256.Sum256([]byte(source))), Tables: []taskModelConfigTable{}, Prices: make(map[string]string)}
	loaded, err := jsplugin.CompilePlugin(source, jsplugin.Options{Key: key})
	if err != nil {
		return state, err
	}
	state.Loaded = loaded
	state.Meta = loaded.Meta
	state.DriverVersion = loaded.Meta.Version
	state.Offers = strings.Count(source, offerStart) == 1 && strings.Count(source, offerEnd) == 1 && loaded.Engine.HasExport("listPricingOffers")
	if strings.Count(source, modelConfigStart) == 1 && strings.Count(source, modelConfigEnd) == 1 && loaded.Engine.HasExport("listModelConfiguration") {
		if err := loaded.Engine.CallInto(ctx, &state.Tables, "listModelConfiguration"); err != nil {
			return state, err
		}
	}
	state.Routes, err = publicTaskModelRoutes(ctx, loaded)
	if err != nil {
		return state, err
	}
	for _, id := range state.Meta.Models {
		if expression, ok := billing_setting.ResolveTaskBillingExprForPlugin(state.Meta, id, id); ok {
			state.Prices[id] = expression
		}
	}
	if err := jsplugin.PreflightRoutingConflict(jsplugin.DefaultRegistry.Generation(), loaded); err != nil {
		return state, err
	}
	return state, nil
}

// Only advertised models participate in the published catalog and its channel diff.
// Drivers can retain routes for polling existing tasks after retiring a model.
func publicTaskModelRoutes(ctx context.Context, loaded *jsplugin.LoadedPlugin) (model.TaskModelRoutes, error) {
	var exported model.TaskModelRoutes
	if loaded.Engine.HasExport("listConfiguredModelRoutes") {
		if err := loaded.Engine.CallInto(ctx, &exported, "listConfiguredModelRoutes"); err != nil {
			return nil, err
		}
	}
	routes := make(model.TaskModelRoutes, len(loaded.Meta.Models))
	for _, id := range loaded.Meta.Models {
		members := exported[id]
		if len(members) == 0 {
			members = []string{id}
		}
		routes[id] = members
	}
	return routes, nil
}

func activeTaskModelConfig(ctx context.Context, key string) (taskModelConfigState, error) {
	var source string
	var active *model.TaskPlugin
	if row, err := model.GetTaskPluginVersion(key, ""); err == nil && row.Enabled {
		active = row
		source = string(row.Source)
		// Doubao has no editable offer book. Only migrate byte-for-byte known
		// factory drivers (1.6.0 and 1.7.0), never a customized installation.
		if key == "doubao" && !strings.Contains(source, modelConfigStart) {
			digest := fmt.Sprintf("%x", sha256.Sum256([]byte(strings.ReplaceAll(source, "\r\n", "\n"))))
			switch digest {
			case "c8144bbc3e38571b7c012cb8926dfc11383e50f1c843ea1cdd2c52f02d3e0c38", "6d41f42b8b68886bc3b0a6cee3dbf0775cbc408e75e2a01dab21acc9cca30eec":
				source, err = plugins.Source(key)
				if err != nil {
					return taskModelConfigState{}, err
				}
			}
		} else if strings.Contains(source, offerStart) && strings.Contains(source, offerEnd) {
			source, err = upgradeFactoryTaskOfferBook(key, source)
			if err != nil {
				return taskModelConfigState{}, err
			}
		}
	} else {
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return taskModelConfigState{}, err
		}
		if !jsplugin.ValidPluginKey(key) || setting.IsTaskPluginFactoryDisabled(key) {
			return taskModelConfigState{}, common.NewMessage("Enable the plugin before editing its models")
		}
		source, err = plugins.Source(key)
		if err != nil {
			return taskModelConfigState{}, err
		}
		// An explicitly disabled override still owns the active DB row. It must
		// be enabled or removed using the existing version workflow before edits.
		if row != nil && !row.Enabled {
			return taskModelConfigState{}, common.NewMessage("Enable the plugin before editing its models")
		}
	}
	state, err := compiledModelConfig(ctx, key, source)
	state.Active = active
	if err == nil && active != nil && source != string(active.Source) {
		// Compare the whole pending upgrade against what is actually published,
		// including models introduced or removed since the installed version.
		published, err := compiledModelConfig(ctx, key, string(active.Source))
		if err != nil {
			return state, err
		}
		state.Routes, state.Meta, state.Prices = published.Routes, published.Meta, published.Prices
	}
	return state, err
}

func GetTaskModelConfig(c *gin.Context) {
	state, err := activeTaskModelConfig(c.Request.Context(), c.Param("key"))
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, state)
}

func validModelConfigValue(value any, depth int) bool {
	if depth > 24 {
		return false
	}
	switch value := value.(type) {
	case map[string]any:
		for key, item := range value {
			if key == "__proto__" || key == "constructor" || key == "prototype" || key == "" || !validModelConfigValue(item, depth+1) {
				return false
			}
		}
	case []any:
		for _, item := range value {
			if !validModelConfigValue(item, depth+1) {
				return false
			}
		}
	}
	return true
}

func prepareTaskModelConfig(ctx context.Context, state taskModelConfigState, edits []taskModelConfigEdit) (taskModelConfigPreview, model.TaskPlugin, error) {
	var preview taskModelConfigPreview
	var release model.TaskPlugin
	prefix, rest, ok := strings.Cut(state.Source, modelConfigStart)
	literal, suffix, end := strings.Cut(rest, modelConfigEnd)
	if !ok || !end || len(state.Tables) == 0 {
		return preview, release, common.NewMessage("This plugin has no editable model configuration")
	}
	var book taskModelConfigBook
	if err := common.UnmarshalJsonStr(literal, &book); err != nil {
		return preview, release, err
	}
	if book.Tables == nil {
		book.Tables = make(map[string]map[string]common.RawMessage)
	}
	seen := make(map[[2]string]bool)
	for _, edit := range edits {
		index := slices.IndexFunc(state.Tables, func(table taskModelConfigTable) bool { return table.ID == edit.Table })
		if index < 0 || edit.ID == "" || strings.TrimSpace(edit.ID) != edit.ID || len(edit.ID) > 160 || strings.ContainsAny(edit.ID, ",\\") || strings.IndexFunc(edit.ID, unicode.IsControl) >= 0 || slices.Contains([]string{"__proto__", "constructor", "prototype"}, edit.ID) {
			return preview, release, common.NewMessage("Invalid model configuration entry")
		}
		identity := [2]string{edit.Table, edit.ID}
		if seen[identity] {
			return preview, release, common.NewMessage("Duplicate model configuration entry")
		}
		seen[identity] = true
		var value any
		if len(edit.Value) == 0 || common.Unmarshal(edit.Value, &value) != nil || !validModelConfigValue(value, 0) || (value != nil && common.GetJsonType(edit.Value) != "object") {
			return preview, release, common.NewMessage("Invalid model configuration value")
		}
		table := state.Tables[index]
		if value == nil && (table.Retire || table.Kind == "pricing") {
			return preview, release, common.NewMessage("Retire the entry to preserve its historical configuration")
		}
		if book.Tables[edit.Table] == nil {
			book.Tables[edit.Table] = make(map[string]common.RawMessage)
		}
		book.Tables[edit.Table][edit.ID] = edit.Value
	}
	data, err := common.Marshal(book)
	if err != nil {
		return preview, release, err
	}
	base, _, _ := strings.Cut(state.DriverVersion, "+")
	digest := sha256.Sum256(append([]byte(state.Revision), data...))
	version := fmt.Sprintf("%s+config.%x", base, digest[:8])
	if !state.Offers {
		book.Version = version
	}
	data, err = common.Marshal(book)
	if err != nil {
		return preview, release, err
	}
	// Keep marker strings inside form values from being read as book boundaries.
	source := prefix + modelConfigStart + strings.ReplaceAll(string(data), "/*@", `/\u002a@`) + modelConfigEnd + suffix
	if state.Offers {
		before, rest, ok := strings.Cut(source, offerStart)
		literal, after, end := strings.Cut(rest, offerEnd)
		if !ok || !end {
			return preview, release, common.NewMessage("Invalid offer book")
		}
		var offerBook taskOfferBook
		if err = common.UnmarshalJsonStr(literal, &offerBook); err != nil {
			return preview, release, err
		}
		offerBook.Version = version
		data, err = common.Marshal(offerBook)
		if err != nil {
			return preview, release, err
		}
		source = before + offerStart + string(data) + offerEnd + after
	}
	if len(source) > maxTaskPluginSourceBytes {
		return preview, release, common.NewMessage("Plugin source exceeds 8 MiB")
	}
	next, err := compiledModelConfig(ctx, state.Meta.Key, source)
	if err != nil {
		return preview, release, err
	}
	if next.Meta.Key != state.Meta.Key || !slices.Equal(next.Meta.ChannelTypes, state.Meta.ChannelTypes) {
		return preview, release, common.NewMessage("Model configuration must preserve the plugin key and channel types")
	}
	if next.Meta.Version != version {
		return preview, release, common.NewMessage("The plugin did not apply the configuration version")
	}
	for _, edit := range edits {
		i := slices.IndexFunc(next.Tables, func(table taskModelConfigTable) bool { return table.ID == edit.Table })
		if i < 0 {
			return preview, release, common.NewMessage("The plugin did not apply the configuration entry")
		}
		var expected, actual any
		_ = common.Unmarshal(edit.Value, &expected)
		_ = common.Unmarshal(next.Tables[i].Rows[edit.ID], &actual)
		if !reflect.DeepEqual(expected, actual) {
			return preview, release, common.NewMessage("The plugin did not apply the configuration entry")
		}
	}
	preview = taskModelConfigPreview{Version: version, Added: []string{}, Removed: []string{}, Updated: []string{}, Overrides: []string{}, State: next}
	for _, name := range slices.Sorted(maps.Keys(next.Routes)) {
		if oldRoutes, ok := state.Routes[name]; !ok {
			preview.Added = append(preview.Added, name)
		} else if !slices.Equal(oldRoutes, next.Routes[name]) || !reflect.DeepEqual(state.Meta.ModelDefaults[name], next.Meta.ModelDefaults[name]) {
			preview.Updated = append(preview.Updated, name)
		}
		if defaults, ok := next.Meta.DefaultsForModel(name); ok && defaults.BillingExpr != "" && next.Prices[name] != defaults.BillingExpr {
			if slices.Contains(preview.Added, name) || slices.Contains(preview.Updated, name) {
				preview.Overrides = append(preview.Overrides, name)
			}
		}
	}
	for _, name := range slices.Sorted(maps.Keys(state.Routes)) {
		if _, ok := next.Routes[name]; !ok {
			preview.Removed = append(preview.Removed, name)
		}
	}
	preview.Channels, err = model.PreviewTaskModelCatalog(state.Meta.Key, state.Meta.ChannelTypes, state.Routes, next.Routes, state.SourceChannel)
	if err != nil {
		return preview, release, err
	}
	diff, err := common.Marshal(struct {
		Channels  []model.OfferChannelChange
		Overrides []string
		Prices    map[string]string
	}{preview.Channels, preview.Overrides, next.Prices})
	if err != nil {
		return preview, release, err
	}
	preview.Confirmation = fmt.Sprintf("%x", sha256.Sum256(append([]byte(next.Revision), diff...)))
	release = model.TaskPlugin{Key: state.Meta.Key, APIVersion: next.Meta.APIVersion, Version: version, Source: model.LongText(source), SourceHash: next.Revision, Remark: fmt.Sprintf("Model configuration · %d entries", len(edits))}
	return preview, release, nil
}

func UpdateTaskModelConfig(c *gin.Context) {
	var request struct {
		Revision     string                `json:"revision" binding:"required"`
		Edits        []taskModelConfigEdit `json:"edits"`
		Confirmation string                `json:"confirmation"`
	}
	if err := c.ShouldBindJSON(&request); err != nil {
		common.ApiError(c, err)
		return
	}
	if len(request.Edits) < 1 || len(request.Edits) > 500 {
		common.ApiErrorT(c, "Select between one and 500 model configuration entries")
		return
	}
	state, err := activeTaskModelConfig(c.Request.Context(), c.Param("key"))
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if state.Revision != request.Revision {
		common.ApiErrorT(c, "Model configuration changed. Reload and preview again.")
		return
	}
	preview, release, err := prepareTaskModelConfig(c.Request.Context(), state, request.Edits)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if request.Confirmation != "" {
		if request.Confirmation != preview.Confirmation {
			common.ApiErrorT(c, "The channel changes no longer match the preview. Preview again.")
			return
		}
		if err = publishModelConfig(c.Request.Context(), state, preview, release); err != nil {
			common.ApiError(c, err)
			return
		}
		recordManageAudit(c, "task_plugin.model_configuration.publish", map[string]any{"plugin": release.Key, "version": release.Version, "entries": len(request.Edits), "added": preview.Added, "removed": preview.Removed})
	}
	common.ApiSuccess(c, preview)
}

func publishModelConfig(ctx context.Context, state taskModelConfigState, preview taskModelConfigPreview, release model.TaskPlugin) error {
	var factory *model.TaskPlugin
	var activeHash string
	if state.Active == nil {
		factory = &model.TaskPlugin{Key: release.Key, APIVersion: state.Meta.APIVersion, Version: state.Meta.Version, Source: model.LongText(state.Source), SourceHash: state.Revision, Active: true, Enabled: true}
	} else {
		activeHash = state.Active.SourceHash
	}
	if err := model.PublishTaskModelCatalog(release, activeHash, factory, state.Meta.ChannelTypes, state.Routes, preview.State.Routes, state.SourceChannel, preview.Channels); err != nil {
		return err
	}
	if err := syncTaskPluginsOnceContext(ctx); err != nil {
		return err
	}
	model.InitChannelCache()
	return nil
}
