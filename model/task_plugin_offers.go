package model

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// The driver derives the public ID and sale price from the same quote it uses for billing.
type TaskOfferEdit struct {
	Wire         string   `json:"wire"`
	Resolution   string   `json:"resolution"`
	CostFen      *int     `json:"costFen"`
	SaleFen      *int     `json:"saleFen"`
	Enabled      bool     `json:"enabled"`
	Template     string   `json:"template,omitempty"`
	PublicModel  string   `json:"publicModel,omitempty"`
	MaxSeconds   *int     `json:"maxSeconds,omitempty"`
	AspectRatios []string `json:"aspectRatios,omitempty"`
}

type TaskOfferLimits struct {
	MinSeconds   int      `json:"minSeconds"`
	MaxSeconds   int      `json:"maxSeconds"`
	AspectRatios []string `json:"aspectRatios"`
}

type TaskPriceOffer struct {
	TaskOfferEdit
	Model    string           `json:"model"`
	Price    float64          `json:"price"`
	Aliases  []string         `json:"aliases,omitempty"`
	CanClone bool             `json:"canClone"`
	Limits   *TaskOfferLimits `json:"limits,omitempty"`
}
type OfferChannelChange struct {
	ID     int      `json:"id"`
	Name   string   `json:"name"`
	Add    []string `json:"add"`
	Remove []string `json:"remove"`
}

// A channel follows a moving SKU if it subscribed to its old pool. A sibling
// still in that pool keeps it routable. Newly cloned offers follow their template.
func taskOfferChannelChange(ch Channel, before, after []TaskPriceOffer, edited TaskPriceOffer) (OfferChannelChange, error) {
	change := OfferChannelChange{ID: ch.Id, Name: ch.Name}
	models := ch.GetModels()
	priorID := ""
	allSubscribed := true
	activeOffers := 0
	for _, offer := range before {
		if offer.Wire == edited.Wire && offer.Resolution == edited.Resolution {
			priorID = offer.Model
		}
		if offer.Enabled {
			activeOffers++
			allSubscribed = allSubscribed && slices.Contains(models, offer.Model)
		}
	}
	isNew := priorID == ""
	if isNew && edited.PublicModel != "" && slices.ContainsFunc(before, func(offer TaskPriceOffer) bool { return offer.PublicModel == edited.PublicModel }) {
		// Extending a pool does not subscribe additional channels to it.
		return change, nil
	}
	if isNew && edited.Template != "" {
		for _, offer := range before {
			if offer.Wire == edited.Template && offer.Resolution == edited.Resolution {
				priorID = offer.Model
				break
			}
		}
	}
	allSubscribed = allSubscribed && activeOffers > 0
	follow := (priorID != "" && slices.Contains(models, priorID)) || allSubscribed
	if edited.Enabled && follow && !slices.Contains(models, edited.Model) {
		change.Add = []string{edited.Model}
	}
	if !isNew && slices.Contains(models, priorID) && !slices.ContainsFunc(after, func(row TaskPriceOffer) bool { return row.Enabled && row.Model == priorID }) {
		change.Remove = []string{priorID}
	}
	// An alias explicitly pinned to a wire may go stale even when a sibling
	// keeps the public ID alive. Never silently redirect a pinned channel.
	var mappings map[string]string
	if text := strings.TrimSpace(ch.GetModelMapping()); text != "" {
		if err := common.UnmarshalJsonStr(text, &mappings); err != nil {
			return change, fmt.Errorf("channel %d has invalid model mapping", ch.Id)
		}
	}
	if !isNew && (!edited.Enabled || priorID != edited.Model) {
		for alias, target := range mappings {
			if slices.Contains(models, alias) && (target == edited.Wire || slices.Contains(edited.Aliases, target) || alias == priorID || target == priorID) {
				return change, fmt.Errorf("channel %d pins %q to %q; update that model mapping before publishing", ch.Id, alias, target)
			}
		}
	}
	return change, nil
}

// Preview and commit use exactly the same channel projection. The commit computes
// the diff under row locks and compares it to the preview before writing anything.
func taskOfferChannels(db *gorm.DB, key string, before, after, edited []TaskPriceOffer, lock bool) ([]OfferChannelChange, map[int]Channel, error) {
	return taskPluginChannelChanges(db, key, nil, lock, func(ch Channel) (OfferChannelChange, error) {
		change := OfferChannelChange{ID: ch.Id, Name: ch.Name}
		for _, offer := range edited {
			part, err := taskOfferChannelChange(ch, before, after, offer)
			if err != nil {
				return change, err
			}
			for _, id := range part.Add {
				if !slices.Contains(change.Add, id) {
					change.Add = append(change.Add, id)
				}
			}
			for _, id := range part.Remove {
				if !slices.Contains(change.Remove, id) {
					change.Remove = append(change.Remove, id)
				}
			}
		}
		return change, nil
	})
}

type taskPluginChannelProjection func(*gorm.DB, bool) ([]OfferChannelChange, map[int]Channel, error)

func taskPluginChannelChanges(db *gorm.DB, key string, nativeTypes []int, lock bool, project func(Channel) (OfferChannelChange, error)) ([]OfferChannelChange, map[int]Channel, error) {
	var channels []Channel
	channelTypes := append([]int{constant.ChannelTypeTaskPlugin, constant.ChannelTypeNewAPI}, nativeTypes...)
	query := db.Select("id", "type", "name", "setting", "models", "model_mapping", "status", "group", "priority", "weight", "tag").Where("type IN ?", channelTypes).Order("id")
	if lock {
		query = lockForUpdate(query)
	}
	if err := query.Find(&channels).Error; err != nil {
		return nil, nil, err
	}
	changes := []OfferChannelChange{}
	bound := make(map[int]Channel)
	for _, ch := range channels {
		shared := false
		if ch.Type == constant.ChannelTypeTaskPlugin || ch.Type == constant.ChannelTypeNewAPI {
			settings, err := ch.parseSetting()
			if err != nil {
				return nil, nil, common.NewMessage("Invalid channel settings format: {{error}}", map[string]any{"error": fmt.Sprintf("#%d", ch.Id)})
			}
			if !settings.BindsTaskPlugin(key) {
				continue
			}
			shared = ch.Type == constant.ChannelTypeNewAPI || len(settings.TaskPluginBindings()) != 1
		}
		change, err := project(ch)
		if err != nil {
			return nil, nil, err
		}
		if len(change.Add)+len(change.Remove) == 0 {
			continue
		}
		if shared {
			return nil, nil, fmt.Errorf("channel %d has shared plugin bindings; review its model membership before publishing", ch.Id)
		}
		changes = append(changes, change)
		bound[ch.Id] = ch
	}
	return changes, bound, nil
}

func PreviewTaskOfferChannels(key string, before, after, edited []TaskPriceOffer) ([]OfferChannelChange, error) {
	changes, _, err := taskOfferChannels(DB, key, before, after, edited, false)
	return changes, err
}

func PublishTaskOffer(plugin TaskPlugin, activeHash string, factory *TaskPlugin, before, after, edited []TaskPriceOffer, preview []OfferChannelChange) error {
	return publishTaskPluginCatalog(plugin, activeHash, factory, preview, func(db *gorm.DB, lock bool) ([]OfferChannelChange, map[int]Channel, error) {
		return taskOfferChannels(db, plugin.Key, before, after, edited, lock)
	})
}

func publishTaskPluginCatalog(plugin TaskPlugin, activeHash string, factory *TaskPlugin, preview []OfferChannelChange, project taskPluginChannelProjection) error {
	return DB.Transaction(func(tx *gorm.DB) error {
		// The first edit has no override row to lock. Persist the immutable factory
		// version under the existing unique (key,version) constraint as the baseline.
		if factory != nil {
			if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(factory).Error; err != nil {
				return err
			}
			activeHash = factory.SourceHash
		}
		var serving []TaskPlugin
		if err := lockForUpdate(tx).Select("id", "source_hash", "enabled", "icon").Where(&TaskPlugin{Key: plugin.Key, Active: true}).Limit(2).Find(&serving).Error; err != nil {
			return err
		}
		if len(serving) != 1 || serving[0].SourceHash != activeHash || !serving[0].Enabled {
			return errors.New("plugin changed after preview; reload its offers")
		}
		changes, channels, err := project(tx, true)
		if err != nil {
			return err
		}
		if !slices.EqualFunc(changes, preview, func(a, b OfferChannelChange) bool {
			return a.ID == b.ID && a.Name == b.Name && slices.Equal(a.Add, b.Add) && slices.Equal(a.Remove, b.Remove)
		}) {
			return errors.New("channel membership changed after preview; preview again")
		}
		active := serving[0]
		if err := tx.Model(&active).Update("active", false).Error; err != nil {
			return err
		}
		plugin.Icon = active.Icon
		plugin.Active, plugin.Enabled, plugin.CreatedAt = true, true, time.Now().Unix()
		var previous TaskPlugin
		lookup := tx.Select("id", "source_hash").Where(&TaskPlugin{Key: plugin.Key, Version: plugin.Version}).Take(&previous).Error
		switch {
		case errors.Is(lookup, gorm.ErrRecordNotFound):
			if err := tx.Create(&plugin).Error; err != nil {
				return err
			}
		case lookup != nil:
			return lookup
		case previous.SourceHash != plugin.SourceHash:
			return errors.New("plugin version already exists with different source")
		default:
			if err := tx.Model(&previous).Updates(map[string]any{"active": true, "enabled": true}).Error; err != nil {
				return err
			}
		}
		for _, change := range changes {
			ch := channels[change.ID]
			models := slices.DeleteFunc(ch.GetModels(), func(id string) bool { return slices.Contains(change.Remove, id) })
			ch.Models = strings.Join(append(models, change.Add...), ",")
			if err := tx.Model(&Channel{}).Where("id = ?", ch.Id).Update("models", ch.Models).Error; err != nil {
				return err
			}
			if err := ch.UpdateAbilities(tx); err != nil {
				return err
			}
		}
		return nil
	})
}
