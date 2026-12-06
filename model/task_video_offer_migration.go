package model

import (
	"fmt"
	"slices"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"gorm.io/gorm"
)

// The same former public ID can move to different tiers on different providers.
// An empty replacement means that none of the former upstream routes are sold.
var taskVideoOfferReplacements = map[string]map[string]string{
	"lecapi": {
		"sd2-720p-per-video-1.44":      "sd2-720p-per-video-2.9",
		"sd2-720p-per-video-3.5":       "sd2-720p-per-video-3.8",
		"sd2-720p-per-video-4":         "sd2-720p-per-video-3.8",
		"sd2-720p-per-video-5":         "",
		"sd2-720p-per-video-5.5":       "",
		"sd2-fast-720p-per-video-1.08": "sd2-fast-720p-per-video-1.5",
		"sd2-fast-720p-per-video-1.2":  "sd2-fast-720p-per-video-1.5",
		"sd2-fast-720p-per-video-1.56": "sd2-fast-720p-per-video-1.5",
		"sd2-fast-720p-per-video-4.5":  "",
		"sd2-mini-480p-per-video-1.8":  "sd2-mini-480p-per-video-1.7",
		"sd2-mini-720p-per-video-0.96": "sd2-mini-720p-per-video-1",
		"sd2-mini-720p-per-video-3":    "sd2-mini-720p-per-video-2.7",
		"sd25-480p-per-video-4.5":      "sd25-480p-per-video-5.5",
		"sd25-720p-per-video-3":        "sd25-720p-per-video-4",
		"sd25-720p-per-video-4.5":      "sd25-720p-per-video-5.5",
		"sd25-720p-per-video-5":        "sd25-720p-per-video-5.5",
		"sd25-720p-per-video-6":        "sd25-720p-per-video-5.5",
		"sd25-720p-per-video-6.5":      "",
	},
	"g7zy": {
		"sd25-720p-per-video-4":          "sd25-flash-720p-per-video-2.3",
		"sd25-720p-per-video-4.5":        "sd25-flash-720p-per-video-2.3",
		"sd25-flash-1080p-per-video-4.5": "sd25-flash-1080p-per-video-4",
		"seedance_v2.0_fast":             "sd2-fast-720p-per-video-0.8",
		"fh-magi2":                       "",
		"vm-magi2":                       "",
	},
	"mjapi": {
		"sd25-720p-per-video-4":           "sd25-720p-per-video-5.5",
		"sd25-720p-per-video-4.5":         "sd25-720p-per-video-5.5",
		"sd25-all-resolutions-per-second": "",
	},
	"zenveo": {
		"sd25-720p-per-video-3":   "sd25-720p-per-video-5.5",
		"sd25-720p-per-video-4":   "sd25-720p-per-video-5.5",
		"sd25-720p-per-video-4.5": "sd25-720p-per-video-5.5",
	},
	"ling-light": {
		"sd25-720p-per-video-3":   "sd25-720p-per-video-5.5",
		"sd25-720p-per-video-3.5": "sd25-720p-per-video-5.5",
		"sd25-720p-per-video-4":   "sd25-720p-per-video-5.5",
		"sd25-720p-per-video-4.5": "sd25-720p-per-video-5.5",
	},
	"miliapi": {
		"sd25-720p-per-video-3": "sd25-720p-per-video-5.5",
		"sd25-720p-per-video-4": "sd25-720p-per-video-5.5",
	},
	"yueqi": {"seedance-2.5-超低价": "sd25-720p-per-video-5.5"},
}

func migrateTaskVideoOfferChannels(db *gorm.DB) error {
	return db.Transaction(func(tx *gorm.DB) error {
		var overrides []TaskPlugin
		if err := tx.Select("key").Where(&TaskPlugin{Active: true}).Find(&overrides).Error; err != nil {
			return err
		}
		overridden := make(map[string]bool, len(overrides))
		for _, plugin := range overrides {
			overridden[plugin.Key] = true
		}

		// A New API channel's model IDs come from the remote gateway. Local
		// factory changes cannot determine that gateway's available models.
		var channels []Channel
		if err := lockForUpdate(tx).Select("id", "setting", "models", "model_mapping", "test_model", "status", "group", "priority", "weight", "tag").
			Where("type = ?", constant.ChannelTypeTaskPlugin).Order("id").Find(&channels).Error; err != nil {
			return err
		}
		for _, ch := range channels {
			key := ch.GetSetting().TaskPluginKey
			replacements := taskVideoOfferReplacements[key]
			if len(replacements) == 0 || overridden[key] {
				continue
			}
			models, mapping, err := migrateTaskVideoOfferMembership(ch, replacements)
			if err != nil {
				common.SysError(fmt.Sprintf("channel %d task video offer migration requires a model mapping update: %v", ch.Id, err))
				continue
			}
			modelsChanged := models != ch.Models
			updates := map[string]any{}
			if modelsChanged {
				updates["models"] = models
			}
			if mapping != ch.GetModelMapping() {
				updates["model_mapping"] = mapping
			}
			if ch.TestModel != nil {
				if next, ok := replacements[strings.TrimSpace(*ch.TestModel)]; ok {
					updates["test_model"] = next
				}
			}
			if len(updates) == 0 {
				continue
			}
			if err := tx.Model(&ch).Updates(updates).Error; err != nil {
				return err
			}
			if modelsChanged {
				ch.Models = models
				if err := ch.UpdateAbilities(tx); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

// Move public subscriptions and references to them together. If two old IDs
// merge into one, their channel-specific pins must agree.
func migrateTaskVideoOfferMembership(ch Channel, replacements map[string]string) (string, string, error) {
	rename := func(id string) string {
		if next, ok := replacements[id]; ok {
			return next
		}
		return id
	}
	oldMapping := ch.GetModelMapping()
	before := ch.GetModels()
	mappingAffected := slices.ContainsFunc(before, func(id string) bool { return rename(id) != id })
	if !mappingAffected && oldMapping == "" {
		return ch.Models, oldMapping, nil
	}

	var mappings map[string]string
	if oldMapping != "" {
		if err := common.UnmarshalJsonStr(oldMapping, &mappings); err != nil {
			return "", "", err
		}
	}
	updated := make(map[string]string, len(mappings))
	mappingChanged := false
	for alias, target := range mappings {
		nextAlias, nextTarget := rename(alias), rename(target)
		if nextAlias == "" || (target != "" && nextTarget == "") {
			return "", "", fmt.Errorf("mapping uses retired model %q → %q", alias, target)
		}
		mappingChanged = mappingChanged || nextAlias != alias || nextTarget != target
		if nextTarget == "" || nextTarget == nextAlias {
			nextTarget = nextAlias
		}
		if prev, exists := updated[nextAlias]; exists && prev != nextTarget {
			return "", "", fmt.Errorf("conflicting mappings for %q", nextAlias)
		}
		updated[nextAlias] = nextTarget
	}
	if !mappingAffected && !mappingChanged {
		return ch.Models, oldMapping, nil
	}

	models := make([]string, 0, len(before))
	pins := make(map[string]string, len(before))
	for _, old := range before {
		next := rename(old)
		if next == "" {
			continue
		}
		tail, cyclic := FollowChannelModelMapping(mappings, old)
		if cyclic {
			return "", "", fmt.Errorf("cyclic mapping for %q", old)
		}
		pin := rename(tail)
		if existing, seen := pins[next]; seen {
			if existing != pin {
				return "", "", fmt.Errorf("conflicting upstream targets for %q", next)
			}
			continue
		}
		resolved, cyclic := FollowChannelModelMapping(updated, next)
		if cyclic || resolved != pin {
			return "", "", fmt.Errorf("migration changes the upstream target for %q", next)
		}
		pins[next] = pin
		models = append(models, next)
	}
	if mappingChanged {
		data, err := common.Marshal(updated)
		if err != nil {
			return "", "", err
		}
		oldMapping = string(data)
	}
	return strings.Join(models, ","), oldMapping, nil
}
