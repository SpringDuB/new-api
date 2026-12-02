package controller

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"reflect"
	"regexp"
	"slices"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	"github.com/QuantumNous/new-api/plugins"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/billing_setting"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const offerStart = "/*@offer-book*/"
const offerEnd = "/*@end-offer-book*/"

var offerWireName = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,126}$`)

type taskOfferBook struct {
	Version string                `json:"version"`
	Changes []model.TaskOfferEdit `json:"changes"`
}
type taskOfferState struct {
	Source     string                 `json:"-"`
	ActiveHash string                 `json:"-"`
	Version    string                 `json:"-"`
	Revision   string                 `json:"revision"`
	Offers     []model.TaskPriceOffer `json:"offers"`
}

func activeTaskOffers(ctx context.Context, key string) (taskOfferState, error) {
	var state taskOfferState
	row, err := model.GetTaskPluginVersion(key, "")
	switch {
	case err == nil:
		if !row.Enabled {
			return state, errors.New("Enable the plugin before editing its offers")
		}
		state.Source, state.ActiveHash = string(row.Source), row.SourceHash
	case errors.Is(err, gorm.ErrRecordNotFound):
		if !jsplugin.ValidPluginKey(key) {
			return state, errors.New("Invalid task plugin key")
		}
		if setting.IsTaskPluginFactoryDisabled(key) {
			return state, errors.New("Enable the plugin before editing its offers")
		}
		state.Source, err = plugins.Source(key)
		if err != nil {
			return state, err
		}
	default:
		return state, err
	}
	if strings.Count(state.Source, offerStart) != 1 || strings.Count(state.Source, offerEnd) != 1 {
		return state, errors.New("This plugin version does not support editable offers")
	}
	current, err := jsplugin.CompilePlugin(state.Source, jsplugin.Options{Key: key})
	if err != nil {
		return state, err
	}
	if err = current.Engine.CallInto(ctx, &state.Offers, "listPricingOffers"); err != nil {
		return state, err
	}
	state.Version = current.Meta.Version
	state.Revision = fmt.Sprintf("%x", sha256.Sum256([]byte(state.Source)))
	return state, nil
}

func GetTaskOffers(c *gin.Context) {
	state, err := activeTaskOffers(c.Request.Context(), c.Param("key"))
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, state)
}

type taskOfferPreview struct {
	Version      string                     `json:"version"`
	Previous     *model.TaskPriceOffer      `json:"previous"`
	Next         model.TaskPriceOffer       `json:"next"`
	Channels     []model.OfferChannelChange `json:"channels"`
	Confirmation string                     `json:"confirmation"`
}

// Only the JSON between the two literal markers may change. JS evaluation and
// price-band selection stay in the plugin. The UI never provides program source.
func prepareTaskOffer(ctx context.Context, key string, state taskOfferState, edit model.TaskOfferEdit) (taskOfferPreview, model.TaskPlugin, []model.TaskPriceOffer, error) {
	var preview taskOfferPreview
	var release model.TaskPlugin
	for _, value := range []*int{edit.CostFen, edit.SaleFen} {
		if value != nil && (*value < 1 || *value > 1000000) {
			return preview, release, nil, errors.New("Enter a positive price of at most CNY 10,000")
		}
	}
	if edit.CostFen == nil && edit.SaleFen == nil {
		return preview, release, nil, errors.New("Enter an upstream cost or a fixed sale price")
	}
	if edit.CostFen != nil && edit.SaleFen != nil && *edit.SaleFen < *edit.CostFen {
		return preview, release, nil, errors.New("Sale price is below the upstream cost")
	}
	validTemplate := false
	for i := range state.Offers {
		offer := &state.Offers[i]
		if offer.Resolution != edit.Resolution {
			continue
		}
		if offer.Wire == edit.Wire {
			preview.Previous = offer
		}
		if offer.Wire == edit.Template && offer.Template == "" && offer.CanClone {
			validTemplate = true
		}
	}
	if previous := preview.Previous; previous != nil {
		if edit.Template != previous.Template || (previous.CostFen != nil && edit.CostFen == nil) {
			return preview, release, nil, errors.New("Preserve the existing cost and capability profile")
		}
		if reflect.DeepEqual(previous.TaskOfferEdit, edit) {
			return preview, release, nil, errors.New("No changes to preview")
		}
	} else if !validTemplate || !offerWireName.MatchString(edit.Wire) || strings.TrimSpace(edit.Wire) != edit.Wire || edit.CostFen == nil || !edit.Enabled {
		return preview, release, nil, errors.New("Choose a supported capability profile and a new upstream model ID")
	}
	prefix, rest, _ := strings.Cut(state.Source, offerStart)
	literal, suffix, ok := strings.Cut(rest, offerEnd)
	var book taskOfferBook
	if !ok {
		return preview, release, nil, errors.New("Invalid offer book")
	}
	if err := common.UnmarshalJsonStr(literal, &book); err != nil {
		return preview, release, nil, err
	}
	index := slices.IndexFunc(book.Changes, func(change model.TaskOfferEdit) bool {
		return change.Wire == edit.Wire && change.Resolution == edit.Resolution
	})
	if index < 0 {
		book.Changes = append(book.Changes, edit)
	} else {
		book.Changes[index] = edit
	}
	data, err := common.Marshal(book)
	if err != nil {
		return preview, release, nil, err
	}
	base, _, _ := strings.Cut(book.Version, "+")
	digest := sha256.Sum256(append([]byte(state.Revision), data...))
	book.Version = fmt.Sprintf("%s+offers.%x", base, digest[:8])
	data, err = common.Marshal(book)
	if err != nil {
		return preview, release, nil, err
	}
	source := prefix + offerStart + string(data) + offerEnd + suffix
	loaded, err := jsplugin.CompilePlugin(source, jsplugin.Options{Key: key, Version: book.Version})
	if err != nil {
		if !edit.Enabled && strings.Contains(err.Error(), "models must contain at least one model") {
			return preview, release, nil, errors.New("Disable the plugin to take its last offer offline")
		}
		return preview, release, nil, err
	}
	if err = jsplugin.ValidateV1Meta(loaded.Meta); err != nil {
		return preview, release, nil, err
	}
	if err = jsplugin.PreflightRoutingConflict(jsplugin.DefaultRegistry.Generation(), loaded); err != nil {
		return preview, release, nil, err
	}
	var after []model.TaskPriceOffer
	if err = loaded.Engine.CallInto(ctx, &after, "listPricingOffers"); err != nil {
		return preview, release, nil, err
	}
	i := slices.IndexFunc(after, func(o model.TaskPriceOffer) bool { return o.Wire == edit.Wire && o.Resolution == edit.Resolution })
	if i < 0 {
		return preview, release, nil, errors.New("The updated plugin has no matching offer")
	}
	preview.Next, preview.Version = after[i], loaded.Meta.Version
	if preview.Next.Enabled {
		id := preview.Next.Model
		defaults, ok := loaded.Meta.DefaultsForModel(id)
		expr, priced := billing_setting.ResolveTaskBillingExprForPlugin(loaded.Meta, id, id)
		if !ok || !priced || expr != defaults.BillingExpr {
			return preview, release, nil, fmt.Errorf("%s has an explicit price that differs from this offer", id)
		}
	}
	preview.Channels, err = model.PreviewTaskOfferChannels(key, state.Offers, after, preview.Next)
	if err != nil {
		return preview, release, nil, err
	}
	hash := fmt.Sprintf("%x", sha256.Sum256([]byte(source)))
	diff, err := common.Marshal(preview.Channels)
	if err != nil {
		return preview, release, nil, err
	}
	preview.Confirmation = fmt.Sprintf("%x", sha256.Sum256(append([]byte(hash), diff...)))
	release = model.TaskPlugin{Key: key, APIVersion: loaded.Meta.APIVersion, Version: loaded.Meta.Version, Source: model.LongText(source), SourceHash: hash, Remark: "Seedance offer · " + edit.Wire + " · " + edit.Resolution}
	return preview, release, after, nil
}

func UpdateTaskOffer(c *gin.Context) {
	var request struct {
		Revision     string              `json:"revision" binding:"required"`
		Offer        model.TaskOfferEdit `json:"offer" binding:"required"`
		Confirmation string              `json:"confirmation"`
	}
	if err := c.ShouldBindJSON(&request); err != nil {
		common.ApiError(c, err)
		return
	}
	key := c.Param("key")
	state, err := activeTaskOffers(c.Request.Context(), key)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if state.Revision != request.Revision {
		common.ApiErrorT(c, "Offers changed since this page was opened. Reload and preview again.")
		return
	}
	preview, release, after, err := prepareTaskOffer(c.Request.Context(), key, state, request.Offer)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if request.Confirmation != "" {
		if request.Confirmation != preview.Confirmation {
			common.ApiErrorT(c, "The channel changes no longer match the preview. Preview again.")
			return
		}
		var factory *model.TaskPlugin
		if state.ActiveHash == "" {
			factory = &model.TaskPlugin{Key: key, APIVersion: 1, Version: state.Version, Source: model.LongText(state.Source), SourceHash: state.Revision, Active: true, Enabled: true}
		}
		if err = model.PublishTaskOffer(release, state.ActiveHash, factory, state.Offers, after, preview.Next, preview.Channels); err != nil {
			common.ApiError(c, err)
			return
		}
		if err = syncTaskPluginsOnceContext(c.Request.Context()); err != nil {
			common.ApiError(c, err)
			return
		}
		model.InitChannelCache()
		recordManageAudit(c, "task_plugin.offer.publish", map[string]any{"plugin": key, "version": release.Version, "wire": preview.Next.Wire, "model": preview.Next.Model, "enabled": preview.Next.Enabled})
	}
	common.ApiSuccess(c, preview)
}
