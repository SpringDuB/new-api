package controller

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"math"
	"reflect"
	"regexp"
	"slices"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/billingexpr"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	"github.com/QuantumNous/new-api/plugins"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/billing_setting"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const offerStart = "/*@offer-book*/"
const offerEnd = "/*@end-offer-book*/"

var (
	offerWireName       = regexp.MustCompile(`^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,126}$`)
	lecapiPublicModelID = regexp.MustCompile(`^lecapi-[a-z0-9][a-z0-9_.-]{0,88}$`)
)

// Hashes of previously shipped factory drivers, excluding the editable book.
// An uploaded driver with custom code keeps its own offer editor and runtime.
var cloneOfferPredecessors = map[string][]string{
	"lecapi": {
		"c3e1b723060b34c9971359869f1c29aa0da6413cb20ec44a05a0b2df35b77b53",
		"65158f4ceb1b988e154606d6e21046a9e1d22d213a007f08f629659cd24d2e98",
		"d9952687eb6a9f96cc3eb4a9fcf8bc32cb463427dbf91c3c030efba053c8318b",
	},
	"g7zy": {
		"90989f9a59415eb0c1b00d88dda07759426124b095d17f1b1971de46dfa69a17",
		"12632859ec7be315221ef6957a1381600ba59dbbfa498587fd064ad0dd21877e",
		"7ef7654f2e564c44b83f94f8730da4bcf60b5742c32b3eb2349b41a0ec165ac0",
	},
	"miliapi":    {"218234f476801bbdcfca65742fbb703d290731527c79f1458208891a33ad5c3b", "46e52516001169717ce40e42d71d90ac492955868285a94d528a16f003951164"},
	"ling-light": {"4c1bca4de0a689ee9d317cf9daad4642dba7c6cb168eb18e49352bb7dfb36360", "2110273c1e6ed99d7256216171f80aaf60a87e7d3ec93a63f1f04421445c2108"},
	"zenveo":     {"c0378581e883c8a3bb8813242721aa81b4e8f8a9ee86b5c30c753ca2775bc6d6", "1f16b91ec5112098e64793a537cfb531ea4e0c9726c14825cb780e78e978deca"},
	"mjapi":      {"f75493784821bda0279ce5580319b933b0dbc5fa80e18e8649244ed0d024c124", "b338cddde3d6474cecbd92951d9b2fe011cf070710bd14d7991a6692fd6519d9"},
}

type taskOfferBook struct {
	Version string                `json:"version"`
	Changes []model.TaskOfferEdit `json:"changes"`
}
type taskOfferState struct {
	defaults        map[string]jsplugin.ModelDefaults
	CanImport       bool                   `json:"canImport,omitempty"`
	CanManageModels bool                   `json:"canManageModels,omitempty"`
	Source          string                 `json:"-"`
	ActiveHash      string                 `json:"-"`
	Version         string                 `json:"-"`
	Revision        string                 `json:"revision"`
	Offers          []model.TaskPriceOffer `json:"offers"`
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
	if state.ActiveHash != "" {
		state.Source, err = upgradeFactoryTaskOfferBook(key, state.Source)
		if err != nil {
			return state, err
		}
	}
	current, err := jsplugin.CompilePlugin(state.Source, jsplugin.Options{Key: key})
	if err != nil {
		return state, err
	}
	if err = current.Engine.CallInto(ctx, &state.Offers, "listPricingOffers"); err != nil {
		return state, err
	}
	state.CanManageModels = key == "lecapi" && slices.ContainsFunc(state.Offers, func(offer model.TaskPriceOffer) bool { return offer.Limits != nil })
	_, catalogSupported := offerCatalogOrigins[key]
	state.CanImport = catalogSupported && slices.ContainsFunc(state.Offers, func(o model.TaskPriceOffer) bool {
		return o.Enabled && o.CanClone && o.Template == "" && o.Resolution == "720p"
	})
	state.defaults = current.Meta.ModelDefaults
	state.Version = current.Meta.Version
	state.Revision = fmt.Sprintf("%x", sha256.Sum256([]byte(state.Source)))
	return state, nil
}

// A prior factory offer release can preview edits with the current driver. The
// persisted override and channel membership are written only on confirmation.
func upgradeFactoryTaskOfferBook(key, source string) (string, error) {
	predecessors := cloneOfferPredecessors[key]
	if len(predecessors) == 0 {
		return source, nil
	}
	prefix, rest, _ := strings.Cut(source, offerStart)
	literal, suffix, _ := strings.Cut(rest, offerEnd)
	driver := strings.ReplaceAll(prefix+offerStart+offerEnd+suffix, "\r\n", "\n")
	if !slices.Contains(predecessors, fmt.Sprintf("%x", sha256.Sum256([]byte(driver)))) {
		return source, nil
	}
	var previous, book taskOfferBook
	if err := common.UnmarshalJsonStr(literal, &previous); err != nil {
		return "", err
	}
	factory, err := plugins.Source(key)
	if err != nil {
		return "", err
	}
	prefix, rest, _ = strings.Cut(factory, offerStart)
	literal, suffix, ok := strings.Cut(rest, offerEnd)
	if !ok {
		return "", errors.New("Invalid offer book")
	}
	if err := common.UnmarshalJsonStr(literal, &book); err != nil {
		return "", err
	}
	book.Changes = previous.Changes
	data, err := common.Marshal(book)
	if err != nil {
		return "", err
	}
	return prefix + offerStart + string(data) + offerEnd + suffix, nil
}

func GetTaskOffers(c *gin.Context) {
	state, err := activeTaskOffers(c.Request.Context(), c.Param("key"))
	if err != nil {
		common.ApiError(c, err)
		return
	}
	if c.Query("discover") == "true" {
		catalog, err := discoverTaskOffers(c.Request.Context(), c.Param("key"), state)
		if err != nil {
			common.ApiError(c, err)
			return
		}
		common.ApiSuccess(c, catalog)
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

type taskOfferBatch struct {
	Version      string                     `json:"version"`
	Offers       []model.TaskPriceOffer     `json:"offers"`
	Channels     []model.OfferChannelChange `json:"channels"`
	Confirmation string                     `json:"confirmation"`
}

func validateTaskOffer(state taskOfferState, edit model.TaskOfferEdit, additionsOnly bool) (*model.TaskPriceOffer, error) {
	if edit.PublicModel != "" || edit.MaxSeconds != nil || edit.AspectRatios != nil {
		if !state.CanManageModels || additionsOnly {
			return nil, common.NewMessage("This plugin does not support custom model or route settings")
		}
		if edit.PublicModel != "" && (!lecapiPublicModelID.MatchString(edit.PublicModel) || edit.Template == "" || edit.SaleFen == nil) {
			return nil, common.NewMessage("A custom model needs an ID starting with lecapi- and a fixed sale price")
		}
	}
	for _, value := range []*int{edit.CostFen, edit.SaleFen} {
		if value != nil && (*value < 1 || *value > 1000000) {
			return nil, errors.New("Enter a positive price of at most CNY 10,000")
		}
	}
	if edit.CostFen == nil && edit.SaleFen == nil {
		return nil, errors.New("Enter an upstream cost or a fixed sale price")
	}
	if edit.CostFen != nil && edit.SaleFen != nil && *edit.SaleFen < *edit.CostFen {
		return nil, errors.New("Sale price is below the upstream cost")
	}
	var prior, template *model.TaskPriceOffer
	for i := range state.Offers {
		offer := &state.Offers[i]
		if offer.Resolution != edit.Resolution {
			continue
		}
		if additionsOnly && (strings.EqualFold(offer.Wire, edit.Wire) || slices.ContainsFunc(offer.Aliases, func(alias string) bool { return strings.EqualFold(alias, edit.Wire) })) {
			return nil, errors.New("This upstream model is already configured")
		}
		if offer.Wire == edit.Wire {
			prior = offer
		}
		if offer.Wire == edit.Template && offer.Template == "" && offer.CanClone {
			template = offer
		}
	}
	if prior != nil {
		if edit.Template != prior.Template || edit.PublicModel != prior.PublicModel || (prior.CostFen != nil && edit.CostFen == nil) {
			return nil, errors.New("Preserve the existing cost and capability profile")
		}
		if reflect.DeepEqual(prior.TaskOfferEdit, edit) {
			return nil, errors.New("No changes to preview")
		}
	} else if template == nil || !offerWireName.MatchString(edit.Wire) || strings.TrimSpace(edit.Wire) != edit.Wire || edit.CostFen == nil || !edit.Enabled {
		return nil, errors.New("Choose a supported capability profile and a new upstream model ID")
	}
	if edit.MaxSeconds != nil || edit.AspectRatios != nil {
		profile := prior
		if profile == nil {
			profile = template
		}
		limits := profile.Limits
		if limits == nil || (edit.MaxSeconds != nil && (*edit.MaxSeconds < limits.MinSeconds || *edit.MaxSeconds > limits.MaxSeconds)) {
			return nil, common.NewMessage("Duration must be within the capability profile's range")
		}
		if edit.AspectRatios != nil {
			if len(edit.AspectRatios) == 0 || len(edit.AspectRatios) > len(limits.AspectRatios) {
				return nil, common.NewMessage("Select supported aspect ratios from the capability profile")
			}
			for i, ratio := range edit.AspectRatios {
				if !slices.Contains(limits.AspectRatios, ratio) || slices.Contains(edit.AspectRatios[:i], ratio) {
					return nil, common.NewMessage("Select supported aspect ratios from the capability profile")
				}
			}
		}
	}
	return prior, nil
}

// A reviewed batch produces one immutable plugin version and one channel diff.
func prepareTaskOffers(ctx context.Context, key string, state taskOfferState, edits []model.TaskOfferEdit) (taskOfferBatch, model.TaskPlugin, []model.TaskPriceOffer, error) {
	var preview taskOfferBatch
	var release model.TaskPlugin
	prefix, rest, _ := strings.Cut(state.Source, offerStart)
	literal, suffix, ok := strings.Cut(rest, offerEnd)
	var book taskOfferBook
	if !ok {
		return preview, release, nil, errors.New("Invalid offer book")
	}
	if err := common.UnmarshalJsonStr(literal, &book); err != nil {
		return preview, release, nil, err
	}
	for _, edit := range edits {
		index := slices.IndexFunc(book.Changes, func(change model.TaskOfferEdit) bool {
			return change.Wire == edit.Wire && change.Resolution == edit.Resolution
		})
		if index < 0 {
			book.Changes = append(book.Changes, edit)
		} else {
			book.Changes[index] = edit
		}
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
		if !edits[0].Enabled && strings.Contains(err.Error(), "models must contain at least one model") {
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
	var routes model.TaskModelRoutes
	if loaded.Engine.HasExport("listConfiguredModelRoutes") {
		routes, err = publicTaskModelRoutes(ctx, loaded)
		if err != nil {
			return preview, release, nil, err
		}
	}
	controlledByConfig := common.NewMessage("This offer is controlled by model configuration. Edit it in Model configuration.")
	preview.Version = loaded.Meta.Version
	for _, edit := range edits {
		i := slices.IndexFunc(after, func(o model.TaskPriceOffer) bool { return o.Wire == edit.Wire && o.Resolution == edit.Resolution })
		if i < 0 {
			return preview, release, nil, errors.New("The updated plugin has no matching offer")
		}
		next := after[i]
		if state.CanManageModels && (next.Enabled != edit.Enabled || next.PublicModel != edit.PublicModel || !reflect.DeepEqual(next.MaxSeconds, edit.MaxSeconds) || !slices.Equal(next.AspectRatios, edit.AspectRatios)) {
			return preview, release, nil, common.NewMessage("The plugin could not apply the requested route settings")
		}
		if routes != nil {
			prior := slices.IndexFunc(state.Offers, func(o model.TaskPriceOffer) bool { return o.Wire == edit.Wire && o.Resolution == edit.Resolution })
			if prior >= 0 && state.Offers[prior].Enabled && (!next.Enabled || next.Model != state.Offers[prior].Model) &&
				slices.Contains(routes[state.Offers[prior].Model], edit.Wire) {
				return preview, release, nil, controlledByConfig
			}
			if next.Enabled && !slices.Contains(routes[next.Model], edit.Wire) {
				return preview, release, nil, controlledByConfig
			}
		}
		if next.Enabled {
			id := next.Model
			defaults, ok := loaded.Meta.DefaultsForModel(id)
			expr, priced := billing_setting.ResolveTaskBillingExprForPlugin(loaded.Meta, id, id)
			if !ok || !priced || expr != defaults.BillingExpr {
				return preview, release, nil, fmt.Errorf("%s has an explicit price that differs from this offer", id)
			}
			if routes != nil {
				// An offer is a flat price for one video at this resolution. The
				// compiled expression may instead use a model configuration override.
				price, _, err := billingexpr.RunExprWithRequest(expr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: map[string]any{
					"requests": 1.0, "resolution": next.Resolution,
				}})
				if err != nil || math.IsNaN(price) || math.Abs(price-next.Price) > 1e-9 {
					return preview, release, nil, controlledByConfig
				}
			}
		}
		preview.Offers = append(preview.Offers, next)
	}
	preview.Channels, err = model.PreviewTaskOfferChannels(key, state.Offers, after, preview.Offers)
	if err != nil {
		return preview, release, nil, err
	}
	hash := fmt.Sprintf("%x", sha256.Sum256([]byte(source)))
	diff, err := common.Marshal(preview.Channels)
	if err != nil {
		return preview, release, nil, err
	}
	preview.Confirmation = fmt.Sprintf("%x", sha256.Sum256(append([]byte(hash), diff...)))
	release = model.TaskPlugin{Key: key, APIVersion: loaded.Meta.APIVersion, Version: loaded.Meta.Version, Source: model.LongText(source), SourceHash: hash, Remark: "Seedance offer · " + edits[0].Wire + " · " + edits[0].Resolution}
	if state.CanManageModels {
		release.Remark = "Model and route settings · " + preview.Offers[0].Model
	} else if len(edits) > 1 {
		release.Remark = fmt.Sprintf("Import %d Seedance offers", len(edits))
	}
	return preview, release, after, nil
}

func UpdateTaskOffer(c *gin.Context) {
	var request struct {
		Revision     string               `json:"revision" binding:"required"`
		Offer        *model.TaskOfferEdit `json:"offer"`
		Imports      []taskOfferImport    `json:"imports"`
		DisableModel string               `json:"disableModel"`
		Confirmation string               `json:"confirmation"`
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
	var edits []model.TaskOfferEdit
	var previous *model.TaskPriceOffer
	switch {
	case request.Offer != nil && len(request.Imports) == 0 && request.DisableModel == "":
		edit := *request.Offer
		previous, err = validateTaskOffer(state, edit, false)
		edits = []model.TaskOfferEdit{edit}
		if err == nil && previous != nil && edit.PublicModel != "" && !reflect.DeepEqual(previous.SaleFen, edit.SaleFen) {
			// A custom model has one sale price. Reprice its routes in the same release.
			for _, offer := range state.Offers {
				if offer.PublicModel != edit.PublicModel || offer.Wire == edit.Wire {
					continue
				}
				sibling := offer.TaskOfferEdit
				sibling.SaleFen = edit.SaleFen
				if _, err = validateTaskOffer(state, sibling, false); err != nil {
					break
				}
				edits = append(edits, sibling)
			}
		}
	case state.CanManageModels && request.DisableModel != "" && request.Offer == nil && len(request.Imports) == 0:
		for _, offer := range state.Offers {
			if offer.Model == request.DisableModel && offer.Enabled {
				edit := offer.TaskOfferEdit
				edit.Enabled = false
				edits = append(edits, edit)
			}
		}
		if len(edits) == 0 {
			err = common.NewMessage("This model has no active routes")
		}
	case request.DisableModel == "" && request.Offer == nil && len(request.Imports) >= 1 && len(request.Imports) <= 50:
		edits, err = validateCatalogImports(c.Request.Context(), key, state, request.Imports)
	default:
		common.ApiErrorT(c, "Select between one and 50 upstream offers")
		return
	}
	if err != nil {
		common.ApiError(c, err)
		return
	}
	preview, release, after, err := prepareTaskOffers(c.Request.Context(), key, state, edits)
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
		if err = model.PublishTaskOffer(release, state.ActiveHash, factory, state.Offers, after, preview.Offers, preview.Channels); err != nil {
			common.ApiError(c, err)
			return
		}
		if err = syncTaskPluginsOnceContext(c.Request.Context()); err != nil {
			common.ApiError(c, err)
			return
		}
		model.InitChannelCache()
		if request.Offer != nil {
			next := preview.Offers[0]
			recordManageAudit(c, "task_plugin.offer.publish", map[string]any{"plugin": key, "version": release.Version, "wire": next.Wire, "model": next.Model, "enabled": next.Enabled})
		} else {
			wires := make([]string, 0, len(edits))
			for _, e := range edits {
				wires = append(wires, e.Wire)
			}
			recordManageAudit(c, "task_plugin.offer.publish", map[string]any{"plugin": key, "version": release.Version, "models": wires})
		}
	}
	if request.Offer != nil {
		common.ApiSuccess(c, taskOfferPreview{Version: preview.Version, Previous: previous, Next: preview.Offers[0], Channels: preview.Channels, Confirmation: preview.Confirmation})
		return
	}
	common.ApiSuccess(c, preview)
}
