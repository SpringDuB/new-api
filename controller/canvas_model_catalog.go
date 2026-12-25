package controller

import (
	"cmp"
	"net/http"
	"reflect"
	"regexp"
	"slices"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	"github.com/QuantumNous/new-api/relay/helper"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/model_setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/gin-gonic/gin"
)

type canvasCatalogModel struct {
	// Only full generation controls supersede presets on older Canvas clients.
	ParametersAuthoritative bool                            `json:"parameters_authoritative,omitempty"`
	ID                      string                          `json:"id"`
	DisplayName             string                          `json:"display_name,omitempty"`
	Description             string                          `json:"description,omitempty"`
	Tags                    []canvasCatalogTag              `json:"tags,omitempty"`
	Family                  string                          `json:"family,omitempty"`
	Icon                    string                          `json:"icon,omitempty"`
	Capabilities            []string                        `json:"capabilities"`
	ImageProtocols          []string                        `json:"image_protocols,omitempty"`
	Featured                bool                            `json:"featured,omitempty"`
	Parameters              map[string]canvasMediaParameter `json:"parameters,omitempty"`
	AudioOptions            map[string]canvasAudioOption    `json:"audio_options,omitempty"`
	Price                   *canvasCatalogPrice             `json:"price,omitempty"`
}

type canvasCatalogTag struct {
	Text  string `json:"text"`
	Color string `json:"color"`
}

// CanvasModelCatalog exposes presentation metadata, not channel configuration.
// Both the bridge and the user's current default model key are required.
func CanvasModelCatalog(c *gin.Context) {
	if !common.GetContextKeyBool(c, constant.ContextKeyCanvasCredential) {
		writeCanvasError(c, service.ErrAuthTokenInvalid)
		return
	}
	if _, err := service.CanvasIdentity(c.GetInt("id"), c.GetInt("token_id")); err != nil {
		writeCanvasError(c, err)
		return
	}
	groups, err := getModelListGroups(c)
	if err != nil {
		writeCanvasError(c, err)
		return
	}
	groupSet := make(map[string]string, len(groups.ownerGroups))
	for _, group := range groups.ownerGroups {
		groupSet[group] = group
	}
	pricing := model.GetPricing()
	if pricing == nil {
		writeCanvasError(c, service.ErrCanvasDisabled)
		return
	}
	limits, _ := common.GetContextKeyType[map[string]bool](c, constant.ContextKeyTokenModelLimit)
	limited := common.GetContextKeyBool(c, constant.ContextKeyTokenModelLimitEnabled)
	candidates := make([]model.Pricing, 0)
	ids := make([]string, 0)
	for _, item := range filterPricingByUsableGroups(pricing, groupSet) {
		name := item.ModelName
		if limited && !limits[name] && !limits[ratio_setting.RoutingMatchModelName(name)] {
			continue
		}
		if !common.IsImageGenerationModel(name) &&
			!canvasGeminiImageModel(name) &&
			!slices.Contains(item.SupportedEndpointTypes, constant.EndpointTypeGemini) &&
			!slices.Contains(item.SupportedEndpointTypes, constant.EndpointTypeImageGeneration) &&
			!slices.Contains(item.SupportedEndpointTypes, constant.EndpointTypeOpenAIVideo) &&
			!slices.Contains(item.SupportedEndpointTypes, constant.EndpointTypeAudioGeneration) {
			continue
		}
		ids = append(ids, name)
		candidates = append(candidates, item)
	}
	channels, err := model.GetEnabledModelChannels(groups.ownerGroups, ids)
	if err != nil {
		writeCanvasError(c, err)
		return
	}
	display := model.GetModelSquareDisplay()
	positions := make(map[string]int, len(display.Order))
	for index, name := range display.Order {
		positions[name] = index + 1
	}
	result := make([]canvasCatalogModel, 0, len(candidates))
	generation := jsplugin.DefaultRegistry.Generation()
	// Keep callable aliases in the allowlist for existing Canvas mappings. An
	// alias is not made a recommendation simply because its target is featured.
	for _, item := range candidates {
		if p := catalogOfferProvider(generation, item.ModelName); p != nil {
			item = catalogMappedOffer(item, channels[item.ModelName], p)
		}
		capabilities, parameters, plugins, tokenEstimate := canvasMediaCapabilities(generation, item.ModelName, item.Description, channels[item.ModelName])
		var imageProtocols []string
		if canvasGeminiImageAvailable(item.ModelName, channels[item.ModelName]) {
			if slices.Contains(capabilities, "image") {
				imageProtocols = []string{"canvas", "gemini"}
			} else if len(capabilities) == 0 {
				capabilities = []string{"image"}
				imageProtocols = []string{"gemini"}
			}
		}
		if len(capabilities) == 0 {
			continue
		}
		family := canvasModelFamily(item.ModelName, item.DisplayName, display.Models[item.ModelName].Family)
		decoration := display.Models[item.ModelName]
		entry := canvasCatalogModel{
			ID: item.ModelName, DisplayName: item.DisplayName, Description: canvasCatalogDescription(item.Description), Tags: canvasCatalogTags(decoration), Icon: canvasModelIcon(family, item.Icon),
			Family:       family,
			Capabilities: capabilities, ImageProtocols: imageProtocols, Parameters: parameters, Featured: decoration.Highlight,
		}
		if slices.Contains(capabilities, "audio") {
			entry.AudioOptions = canvasDocumentedAudioOptions(item.Description)
		}
		_, entry.ParametersAuthoritative = parameters["reference_media"]
		entry.Price = canvasPriceSummary(item, groups, plugins, entry.Parameters["resolution"].Values, slices.Contains(capabilities, "video"), tokenEstimate)
		result = append(result, entry)
	}
	slices.SortFunc(result, func(a, b canvasCatalogModel) int {
		if a.Featured != b.Featured {
			if a.Featured {
				return -1
			}
			return 1
		}
		aPos, bPos := positions[a.ID], positions[b.ID]
		if aPos == 0 {
			aPos = len(positions) + 1
		}
		if bPos == 0 {
			bPos = len(positions) + 1
		}
		return cmp.Or(cmp.Compare(aPos, bPos), cmp.Compare(a.ID, b.ID))
	})
	c.JSON(http.StatusOK, gin.H{"success": true, "data": result})
}

func canvasGeminiImageModel(name string) bool {
	return model_setting.IsGeminiModelSupportImagine(name) || strings.HasPrefix(strings.TrimPrefix(name, "gemini-"), "nano-banana-")
}

func canvasGeminiImageAvailable(name string, routes []*model.Channel) bool {
	for _, route := range routes {
		if route.Type != constant.ChannelTypeGemini {
			continue
		}
		upstream, ok := canvasUpstreamModel(name, route)
		if ok && canvasGeminiImageModel(upstream) {
			return helper.HasModelBillingConfig(name)
		}
	}
	return false
}

func canvasCatalogDescription(description string) string {
	if heading := canvasParamHeading.FindStringIndex(description); heading != nil {
		description = description[:heading[0]]
	}
	return strings.Join(strings.Fields(description), " ")
}

func canvasCatalogTags(decoration model.ModelSquareDecoration) []canvasCatalogTag {
	badge := strings.TrimSpace(decoration.Badge)
	if badge == "" {
		return nil
	}
	color := map[string]string{"red": "pink", "amber": "orange", "blue": "blue", "emerald": "green", "violet": "purple"}[decoration.Color]
	if color == "" {
		color = "blue"
	}
	return []canvasCatalogTag{{Text: badge, Color: color}}
}

var canvasFamilySeparators = regexp.MustCompile(`[^a-z0-9]+`)
var canvasVersionedBrands = map[string]string{
	"kling": "Kling", "vidu": "Vidu", "veo": "Veo", "sora": "Sora", "grok": "Grok", "pixverse": "PixVerse",
}

// Public display names help classify gateway aliases (e.g. ac-image-2).
// Match a specific variant before falling back to the site's broader series.
func canvasModelFamily(id, name, series string) string {
	label := "-" + canvasFamilySeparators.ReplaceAllString(strings.ToLower(id+" "+name+" "+series), "-") + "-"
	for _, family := range []string{"seedance-2-5-flash", "seedance-2-0-fast", "seedance-2-0-mini", "seedance-2-5", "seedance-2-0"} {
		if strings.Contains(label, "-"+family+"-") {
			return "seedance-" + strings.Replace(strings.TrimPrefix(family, "seedance-"), "-", ".", 1)
		}
	}
	for _, family := range []struct{ key, label string }{
		{"wan-3", "wan3"}, {"wan3", "wan3"}, {"minimax-h3", "MiniMax H3"},
		{"gemini-omni", "Gemini Omni"}, {"gemini-omini", "Gemini Omni"}, {"muse", "Muse"},
		{"seedream", "seedream"}, {"banana", "banana"}, {"image-2", "gpt-image-2"},
	} {
		if strings.Contains(label, "-"+family.key+"-") {
			return family.label
		}
	}
	// A square editor's explicit series wins over automatic grouping for
	// new providers. Match the product, not a list of known channel prefixes.
	if series != "" {
		return series
	}
	for _, family := range []struct{ key, label string }{
		{"magi-2", "Magi-2"}, {"magi2", "Magi-2"},
		{"happywan", "HappyWan"}, {"happy-wan", "HappyWan"},
		{"happyhorse", "HappyHorse"}, {"happy-horse", "HappyHorse"},
		{"seed-audio", "Seed Audio"}, {"indextts", "IndexTTS"}, {"suno", "Suno"},
		{"midjourney", "Midjourney"}, {"video-upscale", "画质与人脸工具"}, {"face-processing", "画质与人脸工具"},
	} {
		if strings.Contains(label, "-"+family.key+"-") {
			return family.label
		}
	}
	for word := range strings.SplitSeq(label, "-") {
		if brand := canvasVersionedBrands[strings.TrimRight(word, "0123456789")]; brand != "" {
			return brand
		}
	}
	return ""
}

// The model library's endpoints aggregate across channels (including plugin
// channel types). Determine what the user's enabled routes actually serve.
func canvasMediaCapabilities(generation *jsplugin.RoutingGeneration, name, description string, routes []*model.Channel) ([]string, map[string]canvasMediaParameter, map[string]bool, *jsplugin.VideoTokenEstimate) {
	if len(routes) == 0 {
		return nil, nil, nil, nil
	}
	lookup := name
	if declared, ok := generation.CanonicalModel(name); ok {
		lookup = declared
	} else if alias, ok := model.ResolveTaskModelAlias(generation, name); ok && alias.Declared != "" {
		lookup = alias.Declared
	}
	priced := helper.HasModelBillingConfig(name)
	var capabilities []string
	var params map[string]canvasMediaParameter
	var tokenEstimate *jsplugin.VideoTokenEstimate
	plugins := make(map[string]bool)
	for _, media := range []struct{ kind, path string }{{"image", "/v1/images/generations"}, {"video", "/v1/videos"}, {"audio", "/v1/audios"}} {
		var candidates []*jsplugin.LoadedPlugin
		if media.kind == "audio" {
			if plugin := model.AudioGenerationPlugin(generation, lookup); plugin != nil {
				candidates = append(candidates, plugin)
			}
		} else {
			for _, binding := range generation.LookupEndpointCandidates(http.MethodPost, media.path, lookup) {
				candidates = append(candidates, binding.Plugin)
			}
		}
		supported, allDocumented := false, true
		for _, route := range routes {
			if constant.IsAdvancedCustomChannel(route.Type) {
				var settings dto.ChannelOtherSettings
				if route.OtherSettings != "" && common.UnmarshalJsonStr(route.OtherSettings, &settings) != nil {
					continue
				}
				config := settings.AdvancedCustom
				if preset := common.GetAdvancedCustomPreset(route.Type); preset != nil {
					config = preset
				}
				if priced && config != nil && config.SupportsPathForModel(media.path, name) {
					supported, allDocumented = true, false
				}
				continue
			}
			// Catalog queries return partial channel records. Read settings without
			// GetSetting's write-back on malformed JSON.
			var settings dto.ChannelSettings
			boundByKey := route.Type == constant.ChannelTypeTaskPlugin || route.Type == constant.ChannelTypeNewAPI
			if boundByKey && route.Setting != nil && *route.Setting != "" && common.UnmarshalJsonStr(*route.Setting, &settings) != nil {
				continue
			}
			pluginRoute := false
			for _, plugin := range candidates {
				meta := plugin.Meta
				if route.Type == constant.ChannelTypeNewAPI && !meta.SupportsUpstream(jsplugin.UpstreamKindNewAPI) {
					continue
				}
				eligible := slices.Contains(meta.ChannelTypes, route.Type)
				if boundByKey {
					eligible = settings.BindsTaskPlugin(meta.Key)
				}
				if !eligible || (!priced && !helper.HasTaskModelBillingConfig(name, []*model.Channel{route})) {
					continue
				}
				plugins[meta.Key] = true
				contract, estimate := canvasRouteContract(meta, name, lookup, description, media.kind, route)
				if !supported {
					params, tokenEstimate = contract, estimate
				} else {
					params = canvasCommonParameters(params, contract)
					if !reflect.DeepEqual(tokenEstimate, estimate) {
						tokenEstimate = nil
					}
				}
				pluginRoute, supported = true, true
				// Shared endpoint candidates are ordered just as in the square. The
				// first bound plugin handles a plain generation on this channel.
				break
			}
			if !pluginRoute && media.kind == "image" && priced && route.Type != constant.ChannelTypeTaskPlugin && common.IsImageGenerationModel(name) {
				supported, allDocumented = true, false
			}
		}
		if supported {
			capabilities = append(capabilities, media.kind)
		}
		if supported && !allDocumented {
			params, tokenEstimate = nil, nil
		}
	}
	if len(capabilities) != 1 {
		params, tokenEstimate = nil, nil
	}
	return capabilities, params, plugins, tokenEstimate
}

func canvasRouteContract(meta jsplugin.Meta, name, lookup, description, kind string, route *model.Channel) (map[string]canvasMediaParameter, *jsplugin.VideoTokenEstimate) {
	defaults, ok := meta.DefaultsForModel(lookup)
	if kind == "video" && (!ok || route.GetModelMapping() != "") {
		if mapped, _ := canvasPluginVideoContract(meta, name, route); len(mapped.VideoSpecs) > 0 && (!ok || mapped.VideoSpecs[0].Controls != nil) {
			defaults, ok = mapped, true
		}
	}
	if !ok {
		return nil, nil
	}
	if kind == "audio" {
		return canvasDocumentedParameters(defaults.Description["en"], kind, 0), nil
	}
	if kind == "video" {
		// Controls describe the public request before a channel maps it to a vendor SKU.
		if len(defaults.VideoSpecs) > 0 && defaults.VideoSpecs[0].Controls != nil {
			return canvasVideoSpecParameters(defaults.VideoSpecs), defaults.VideoTokenEstimate
		}
		defaults, frames := canvasPluginVideoContract(meta, name, route)
		if defaults.Description["en"] == "" {
			// Without declared wire controls, resolution is the only unconditional
			// parameter of a generation row. Never combine alternative input modes.
			var resolution canvasMediaParameter
			for _, row := range defaults.VideoSpecs {
				if row.RequiresSourceTask {
					return nil, nil
				}
				resolution.Values = append(resolution.Values, row.Resolution)
				if resolution.Default == "" || row.Preferred {
					resolution.Default = row.Resolution
				}
			}
			if len(resolution.Values) == 0 {
				return nil, nil
			}
			return map[string]canvasMediaParameter{"resolution": resolution}, nil
		}
		// Older manifests document controls as named notes. Do not infer them
		// from the vendor or the family name for a newly published model.
		params := canvasDocumentedParameters(description, kind, 0)
		notes := canvasDocumentedParameters(defaults.Description["en"], kind, 0)
		for _, field := range []string{"aspect_ratio", "resolution", "duration"} {
			if _, exists := params[field]; !exists {
				if v, ok := notes[field]; ok {
					params[field] = v
				}
			}
		}
		for i, field := range []string{"first_frame", "last_frame"} {
			if i >= frames {
				delete(params, field)
				continue
			}
			v := params[field]
			v.Max, v.Inline = 1, false
			params[field] = v
		}
		if audio := params["audios"]; audio.Max > 0 {
			for _, row := range defaults.VideoSpecs {
				if !row.RequiresSourceTask && !slices.ContainsFunc(row.Combinations, func(c jsplugin.VideoInputCombination) bool {
					return c.Maxima[2] > 0 && c.Minima[0] == 0 && c.Minima[1] == 0
				}) {
					audio.RequiresVisual = true
					params["audios"] = audio
					break
				}
			}
		}
		return params, defaults.VideoTokenEstimate
	}
	limit := 0
	if meta.Key == "lecapi" {
		switch canvasModelFamily(lookup, "", "") {
		case "gpt-image-2", "banana":
			limit = 9
		}
	}
	params := canvasDocumentedParameters(description, kind, limit)
	if kind == "image" && meta.Key == "lecapi" {
		// A display description can be edited independently of the request
		// contract. Both the public decoder and the mapped SKU must accept
		// these optional controls before Canvas can offer layer generation.
		controls := canvasDocumentedParameters(defaults.Description["en"], kind, limit)
		if raw := route.GetModelMapping(); raw != "" && raw != "{}" {
			mapped, _ := canvasPluginRouteDefaults(meta, name, route)
			controls = canvasCommonParameters(controls, canvasDocumentedParameters(mapped.Description["en"], kind, limit))
		}
		for _, field := range []string{"background", "thinking_level"} {
			if value, ok := controls[field]; ok {
				params[field] = value
			} else {
				delete(params, field)
			}
		}
	}
	if len(defaults.ImageSpecs) != 0 && len(params) == 0 {
		// A flat image form can represent ordinary generation, not a blend,
		// upscale or a source-task action. Keep row-dependent bounds common.
		var resolution canvasMediaParameter
		for i, row := range defaults.ImageSpecs {
			if row.RequiresSourceTask || row.Action != "" || row.ImageSize != "" {
				return nil, nil
			}
			next := map[string]canvasMediaParameter{}
			if row.MaxImages != nil && *row.MaxImages > 0 {
				next["images"] = canvasMediaParameter{Min: row.MinImages, Max: *row.MaxImages}
			}
			if row.MaxOutputs > 0 {
				next["n"] = canvasMediaParameter{Min: 1, Max: row.MaxOutputs, Default: "1"}
			}
			if i == 0 {
				params = next
			} else {
				params = canvasCommonParameters(params, next)
			}
			if row.Resolution != "" {
				resolution.Values = append(resolution.Values, row.Resolution)
			}
		}
		if len(resolution.Values) > 0 {
			resolution.Default = resolution.Values[0]
			params["resolution"] = resolution
		}
	}
	return params, nil
}

func canvasUpstreamModel(name string, route *model.Channel) (string, bool) {
	if raw := route.GetModelMapping(); raw != "" && raw != "{}" {
		var mapping map[string]string
		if common.UnmarshalJsonStr(raw, &mapping) != nil {
			return "", false
		}
		var cycle bool
		name, cycle = model.FollowChannelModelMapping(mapping, name)
		if cycle {
			return "", false
		}
	}
	return name, true
}

func canvasPluginRouteDefaults(meta jsplugin.Meta, name string, route *model.Channel) (jsplugin.ModelDefaults, bool) {
	name, ok := canvasUpstreamModel(name, route)
	if !ok {
		return jsplugin.ModelDefaults{}, false
	}
	return meta.DefaultsForModel(name, strings.TrimPrefix(name, "lec-"))
}

func canvasPluginVideoContract(meta jsplugin.Meta, name string, route *model.Channel) (jsplugin.ModelDefaults, int) {
	defaults, ok := canvasPluginRouteDefaults(meta, name, route)
	if !ok {
		return jsplugin.ModelDefaults{}, 0
	}
	description := defaults.Description["en"]
	params := canvasDocumentedParameters(description, "video", 0)
	if params["first_frame"].Max == 0 {
		return defaults, 0
	}
	if params["last_frame"].Max > 0 {
		return defaults, 2
	}
	return defaults, 1
}
