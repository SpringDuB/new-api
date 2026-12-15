package model

import (
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"gorm.io/gorm"
)

// TaskModelRoutes is the runtime's public model to upstream route membership.
// A model with no pool has one member, its upstream model name.
type TaskModelRoutes map[string][]string

func taskModelCatalogChannels(db *gorm.DB, key string, nativeTypes []int, before, after TaskModelRoutes, sourceID int, lock bool) ([]OfferChannelChange, map[int]Channel, error) {
	found := sourceID == 0
	if sourceID > 0 {
		db = db.Where("id = ?", sourceID)
	}
	changes, channels, err := taskPluginChannelChanges(db, key, nativeTypes, lock, func(ch Channel) (OfferChannelChange, error) {
		change := OfferChannelChange{ID: ch.Id, Name: ch.Name}
		models := ch.GetModels()
		// Only the dedicated source channel opts into the entire catalog.
		mirror := sourceID > 0 && ch.Id == sourceID
		if mirror {
			found = ch.Status == common.ChannelStatusEnabled && ch.Type == constant.ChannelTypeTaskPlugin && len(ch.GetSetting().TaskPluginBindings()) == 1
		}

		allSubscribed := len(before) > 0
		for model := range before {
			allSubscribed = allSubscribed && slices.Contains(models, model)
			if _, remains := after[model]; !remains && slices.Contains(models, model) {
				change.Remove = append(change.Remove, model)
			}
		}
		for model, routes := range after {
			if _, existed := before[model]; (existed && !mirror) || slices.Contains(models, model) {
				continue
			}
			// A renamed or repriced public pool follows the channel subscription
			// to its original routes. Fully subscribed channels also get new IDs.
			follow := mirror || allSubscribed
			for old, oldRoutes := range before {
				if slices.Contains(models, old) && slices.ContainsFunc(routes, func(route string) bool { return slices.Contains(oldRoutes, route) }) {
					follow = true
					break
				}
			}
			if follow {
				change.Add = append(change.Add, model)
			}
		}
		slices.Sort(change.Add)
		slices.Sort(change.Remove)
		var mappings map[string]string
		if text := strings.TrimSpace(ch.GetModelMapping()); text != "" {
			if err := common.UnmarshalJsonStr(text, &mappings); err != nil {
				return change, fmt.Errorf("channel %d has invalid model mapping", ch.Id)
			}
		}
		for _, alias := range slices.Sorted(maps.Keys(mappings)) {
			target := mappings[alias]
			if routes, managed := after[alias]; mirror && managed && target != alias && !slices.Contains(routes, target) {
				return change, fmt.Errorf("channel %d maps %q to a different upstream model", ch.Id, alias)
			}
			if !slices.Contains(models, alias) {
				continue
			}
			if prior, ok := before[alias]; ok {
				if _, exists := after[alias]; !exists || (slices.Contains(prior, target) && !slices.Contains(after[alias], target)) {
					return change, fmt.Errorf("channel %d pins %q to %q; update that model mapping before publishing", ch.Id, alias, target)
				}
			}
			if _, wasModel := before[target]; wasModel {
				if _, stillModel := after[target]; !stillModel {
					return change, fmt.Errorf("channel %d pins %q to %q; update that model mapping before publishing", ch.Id, alias, target)
				}
				continue
			}
			wasRoute, stillRoute := false, false
			for _, routes := range before {
				wasRoute = wasRoute || slices.Contains(routes, target)
			}
			for _, routes := range after {
				stillRoute = stillRoute || slices.Contains(routes, target)
			}
			if wasRoute && !stillRoute {
				return change, fmt.Errorf("channel %d pins %q to %q; update that model mapping before publishing", ch.Id, alias, target)
			}
		}
		return change, nil
	})
	if err == nil && !found {
		return nil, nil, common.NewMessage("This channel is unavailable for the selected plugin")
	}
	return changes, channels, err
}

func PreviewTaskModelCatalog(key string, nativeTypes []int, before, after TaskModelRoutes, sourceID int) ([]OfferChannelChange, error) {
	changes, _, err := taskModelCatalogChannels(DB, key, nativeTypes, before, after, sourceID, false)
	return changes, err
}

func PublishTaskModelCatalog(plugin TaskPlugin, activeHash string, factory *TaskPlugin, nativeTypes []int, before, after TaskModelRoutes, sourceID int, preview []OfferChannelChange) error {
	return publishTaskPluginCatalog(plugin, activeHash, factory, preview, func(db *gorm.DB, lock bool) ([]OfferChannelChange, map[int]Channel, error) {
		return taskModelCatalogChannels(db, plugin.Key, nativeTypes, before, after, sourceID, lock)
	})
}
