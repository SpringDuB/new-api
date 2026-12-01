package jsplugin

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"math"
	"net"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/pkg/billingexpr"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/expr-lang/expr/ast"
	"github.com/expr-lang/expr/parser"
)

const APIVersion1 = 1

const (
	maxLocalizedTextLocales       = 16
	maxMetaDescriptionRunes       = 512
	maxModelDescriptionRunes      = 4096
	maxUsageFieldDescriptionRunes = 256
	maxTaskExprSmokeTests         = 64
)

var websiteHostLabelPattern = regexp.MustCompile(`^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$`)

var pluginKeyPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]*$`)
var pluginVersionPattern = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$`)
var localeTagPattern = regexp.MustCompile(`^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$`)

// ValidPluginKey checks the canonical identifier accepted by plugin manifests.
func ValidPluginKey(key string) bool {
	return len(key) <= 30 && pluginKeyPattern.MatchString(key)
}

// LocalizedText is locale-keyed display copy. Plugin source may use a bare
// string (normalized to {"en": s}) or a map that must include "en". API
// responses always emit an object.
type LocalizedText map[string]string

func (t LocalizedText) MarshalJSON() ([]byte, error) {
	if t == nil {
		return common.Marshal(map[string]string{})
	}
	return common.Marshal(map[string]string(t))
}

func (t *LocalizedText) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" || trimmed == "null" {
		*t = nil
		return nil
	}
	switch trimmed[0] {
	case '"':
		var text string
		if err := common.Unmarshal(data, &text); err != nil {
			return err
		}
		*t = LocalizedText{"en": text}
		return nil
	case '{':
		var object map[string]string
		if err := common.Unmarshal(data, &object); err != nil {
			return err
		}
		*t = LocalizedText(object)
		return nil
	default:
		return fmt.Errorf("localized text must be a string or object")
	}
}

type Meta struct {
	RequiredCapabilities []string                    `json:"requiredCapabilities,omitempty"`
	SubmitResponseTypes  []string                    `json:"submitResponseTypes,omitempty"`
	SortPriority         int                         `json:"sortPriority,omitempty"`
	Website              string                      `json:"website,omitempty"`
	APIVersion           int                         `json:"apiVersion"`
	Key                  string                      `json:"key"`
	Name                 string                      `json:"name"`
	Icon                 string                      `json:"icon,omitempty"`
	Description          LocalizedText               `json:"description,omitempty"`
	Version              string                      `json:"version"`
	Author               AuthorMeta                  `json:"author"`
	BaseURL              string                      `json:"baseUrl,omitempty"`
	ChannelTypes         []int                       `json:"channelTypes,omitempty"`
	Models               []string                    `json:"models"`
	ModelDefaults        map[string]ModelDefaults    `json:"modelDefaults,omitempty"`
	FetchMode            string                      `json:"fetchMode"`
	AllowedHosts         []string                    `json:"allowedHosts"`
	Upstreams            []string                    `json:"upstreams,omitempty"`
	Routes               []Route                     `json:"routes"`
	Protocols            []ProtocolClaim             `json:"protocols"`
	UsageSchema          map[string]UsageFieldSchema `json:"usageSchema,omitempty"`
	UsageExamples        []UsageExample              `json:"usageExamples,omitempty"`
	UsageProfiles        []UsageProfile              `json:"usageProfiles,omitempty"`
	Auth                 AuthMeta                    `json:"auth"`
}

// ModelDefaults supplies portable display metadata and USD task pricing for
// one declared model. Administrator configuration takes precedence.
type ModelDefaults struct {
	DisplayName        string              `json:"displayName,omitempty"`
	Vendor             string              `json:"vendor,omitempty"`
	Description        LocalizedText       `json:"description,omitempty"`
	Icon               string              `json:"icon,omitempty"`
	Tags               []string            `json:"tags,omitempty"`
	BillingExpr        string              `json:"billingExpr,omitempty"`
	VideoTokenEstimate *VideoTokenEstimate `json:"videoTokenEstimate,omitempty"`
	ImageSpecs         []ImageSpec         `json:"imageSpecs,omitempty"`
	VideoSpecs         []VideoSpec         `json:"videoSpecs,omitempty"`
}

// ImageSpec describes one supported image-generation configuration, without prices.
// A nil MaxImages means references are accepted but no model-specific cap is published.
type ImageSpec struct {
	Resolution         string `json:"resolution,omitempty"`
	ImageSize          string `json:"imageSize,omitempty"`
	Action             string `json:"action,omitempty"`
	MinImages          int    `json:"minImages,omitempty"`
	MaxImages          *int   `json:"maxImages,omitempty"`
	MaxOutputs         int    `json:"maxOutputs,omitempty"`
	RequiresSourceTask bool   `json:"requiresSourceTask,omitempty"`
}

func cloneImageSpecs(specs []ImageSpec) []ImageSpec {
	result := slices.Clone(specs)
	for i, row := range result {
		if row.MaxImages != nil {
			n := *row.MaxImages
			result[i].MaxImages = &n
		}
	}
	return result
}

// VideoSpec describes public input combinations, never the underlying route IDs.
type VideoSpec struct {
	Controls           *VideoControls          `json:"controls,omitempty"`
	RequiresSourceTask bool                    `json:"requiresSourceTask,omitempty"`
	DurationTiers      []string                `json:"durationTiers,omitempty"`
	IncludedImages     int                     `json:"includedImages,omitempty"`
	Resolution         string                  `json:"resolution"`
	Preferred          bool                    `json:"preferred,omitempty"`
	Combinations       []VideoInputCombination `json:"combinations"`
}

// VideoControls is the public JSON request shape for a plain generation row.
// The Plugin validates the same limits when constructing its upstream request.
type VideoControls struct {
	AspectRatios            []string `json:"aspectRatios"`
	DefaultAspectRatio      string   `json:"defaultAspectRatio"`
	MinSeconds              int      `json:"minSeconds"`
	MaxSeconds              int      `json:"maxSeconds"`
	DefaultSeconds          int      `json:"defaultSeconds"`
	FrameInputs             int      `json:"frameInputs,omitempty"`
	MaxAudioVideo           int      `json:"maxAudioVideo,omitempty"`
	MinClipSeconds          int      `json:"minClipSeconds,omitempty"`
	MaxClipTotalSeconds     int      `json:"maxClipTotalSeconds,omitempty"`
	FullReferenceMinSeconds int      `json:"fullReferenceMinSeconds,omitempty"`
	ShortMaxImages          int      `json:"shortMaxImages,omitempty"`
}

type VideoInputCombination struct {
	Maxima            [3]int `json:"maxima"`
	Minima            [3]int `json:"minima"`
	Total             int    `json:"total"`
	VideoSeconds      int    `json:"videoSeconds,omitempty"`
	VideoTotalSeconds int    `json:"videoTotalSeconds,omitempty"`
	VideoWithinOutput bool   `json:"videoWithinOutput,omitempty"`
	NativeFace        bool   `json:"nativeFace,omitempty"`
}

func cloneVideoSpecs(specs []VideoSpec) []VideoSpec {
	result := slices.Clone(specs)
	for i := range result {
		if v := result[i].Controls; v != nil {
			controls := *v
			controls.AspectRatios = slices.Clone(v.AspectRatios)
			result[i].Controls = &controls
		}
		result[i].DurationTiers = slices.Clone(result[i].DurationTiers)
		result[i].Combinations = slices.Clone(result[i].Combinations)
	}
	return result
}

// VideoTokenEstimate describes request-derived video tokens for display only.
// A reference request uses the larger of the two reference adjustments.
type VideoTokenEstimate struct {
	TokensPerSecond       map[string]int `json:"tokensPerSecond"`
	ReferenceExtraSeconds int            `json:"referenceExtraSeconds"`
	ReferencePercent      int            `json:"referencePercent"`
}

func (e *VideoTokenEstimate) clone() *VideoTokenEstimate {
	if e == nil {
		return nil
	}
	copy := *e
	copy.TokensPerSecond = maps.Clone(e.TokensPerSecond)
	return &copy
}

// DefaultsForModel selects the first candidate's declared model entry, treating
// ASCII case variants alike. Callers resolve aliases first and may pass the
// upstream model before the client model.
func (m Meta) DefaultsForModel(names ...string) (ModelDefaults, bool) {
	for _, name := range names {
		folded := asciiFold(name)
		for declared, defaults := range m.ModelDefaults {
			if asciiFold(declared) != folded {
				continue
			}
			defaults.Description = maps.Clone(defaults.Description)
			defaults.Tags = slices.Clone(defaults.Tags)
			defaults.VideoTokenEstimate = defaults.VideoTokenEstimate.clone()
			defaults.ImageSpecs = cloneImageSpecs(defaults.ImageSpecs)
			defaults.VideoSpecs = cloneVideoSpecs(defaults.VideoSpecs)
			return defaults, true
		}
	}
	return ModelDefaults{}, false
}

// Upstream kinds a plugin driver can address. Every driver speaks to its
// vendor; a driver that also builds its own native-route URLs when the channel
// points at another New API gateway declares UpstreamKindNewAPI in
// meta.upstreams, which is what makes it bindable to a type-60 channel.
const (
	UpstreamKindVendor = "vendor"
	UpstreamKindNewAPI = "new_api"
)

// SupportsUpstream reports whether the driver handles channels of the given
// upstream kind. The vendor kind is implied for every plugin.
func (m Meta) SupportsUpstream(kind string) bool {
	return kind == UpstreamKindVendor || slices.Contains(m.Upstreams, kind)
}

// PreservesJSONOrder reports whether the plugin declared json-order@1: its
// hooks receive JSON request bodies with members in the order the client sent
// them, and its JSON request bodies go upstream as JSON.stringify writes them.
// Other plugins keep the cheaper Go-map path, whose members enumerate sorted.
func (m Meta) PreservesJSONOrder() bool {
	return slices.Contains(m.RequiredCapabilities, CapabilityJSONOrder)
}

// JSONTextMember names the member of a hook result (a decoded requestBody, a
// request descriptor's body) that the host also takes as JSON text, for a
// plugin that preserves JSON order; it is empty for other plugins.
func (m Meta) JSONTextMember(member string) string {
	if !m.PreservesJSONOrder() {
		return ""
	}
	return member
}

// UsageProfile replaces the plugin's default usage metadata for its models.
type UsageProfile struct {
	Models   []string                    `json:"models"`
	Schema   map[string]UsageFieldSchema `json:"schema"`
	Examples []UsageExample              `json:"examples,omitempty"`
}

// UsageForModel returns read-only usage metadata for a declared model. Aliases
// must be resolved by the host first; an unknown or ambiguous model uses the
// plugin defaults. Profile examples never inherit the default examples.
func (m Meta) UsageForModel(model string) (map[string]UsageFieldSchema, []UsageExample) {
	return m.UsageForModels(model)
}

// UsageForModels returns the usage metadata of the first candidate that a
// profile declares. Runtime callers pass the final upstream model before the
// client-facing model, so a channel mapping that sends a declared model to a
// vendor endpoint ID keeps the declared model's profile. When no candidate is
// profiled, the plugin defaults apply.
func (m Meta) UsageForModels(models ...string) (map[string]UsageFieldSchema, []UsageExample) {
	for _, model := range models {
		folded := asciiFold(model)
		for _, profile := range m.UsageProfiles {
			for _, declared := range profile.Models {
				if asciiFold(declared) == folded {
					return profile.Schema, profile.Examples
				}
			}
		}
	}
	return m.UsageSchema, m.UsageExamples
}

// ProtocolSupports reports whether the named protocol claim includes mode.
func (m Meta) ProtocolSupports(protocol, mode string) bool {
	for _, claim := range m.Protocols {
		if claim.Name == protocol {
			return slices.Contains(claim.Supports, mode)
		}
	}
	return false
}

// UsageExample is a display-only pricing sample: a labeled complete vector
// over usageSchema. It never participates in billing.
type UsageExample struct {
	Label string         `json:"label"`
	Facts map[string]any `json:"facts"`
}

type AuthorMeta struct {
	Name string `json:"name"`
	URL  string `json:"url,omitempty"`
}

type AuthMeta struct {
	Type string `json:"type"`
}

// UsageFieldSchema declares how one usage fact is validated before it can
// influence billing. Numeric facts use one of the host-owned canonical units;
// boolean facts are flags; enum facts constrain non-numeric pricing selectors.
type UsageFieldSchema struct {
	Type        string                   `json:"type,omitempty"`
	Unit        string                   `json:"unit,omitempty"`
	UnitLabel   LocalizedText            `json:"unitLabel,omitempty"`
	Enum        []string                 `json:"enum,omitempty"`
	AllowCustom bool                     `json:"allowCustom,omitempty"`
	Optional    bool                     `json:"optional,omitempty"`
	Description LocalizedText            `json:"description,omitempty"`
	EnumLabels  map[string]LocalizedText `json:"enumLabels,omitempty"`
}

// ValidCustomUsageValue bounds plugin-defined categorical billing facts.
func ValidCustomUsageValue(value string) bool {
	return value != "" && len(value) <= 64 && strings.TrimSpace(value) == value && !strings.ContainsFunc(value, unicode.IsControl)
}

type LoadedPlugin struct {
	Meta    Meta
	Engine  *Engine
	factory bool
}

// IsFactory reports whether this exact plugin was registered as built in.
func (p *LoadedPlugin) IsFactory() bool { return p.factory }

// UsesSubmitEventDelta reports whether SSE submissions go through
// parseSubmitEventDelta: the plugin declares submit-sse-delta@1, or exports
// parseSubmitEventDelta without parseSubmitEvent. A plugin that exports both
// and declares nothing keeps the snapshot hook, as before.
func UsesSubmitEventDelta(meta Meta, engine *Engine) bool {
	return slices.Contains(meta.RequiredCapabilities, CapabilitySubmitSSEDelta) ||
		engine.HasExport("parseSubmitEventDelta") && !engine.HasExport("parseSubmitEvent")
}

// RegistrySnapshot is a read-only copy of the metadata currently stored in
// each registry layer.
type RegistrySnapshot struct {
	Factory         []Meta
	Override        []Meta
	DisabledFactory []string
}

type PreparedRoutingGeneration struct {
	Generation *RoutingGeneration
	Errors     map[string]string
}

type RoutingRebuildOutcome struct {
	Status      string    `json:"status"`
	AttemptedAt time.Time `json:"attempted_at"`
	Generation  uint64    `json:"generation"`
	Error       string    `json:"error,omitempty"`
}

type RoutingStatus struct {
	Generation  *RoutingGeneration
	LastRebuild RoutingRebuildOutcome
	Errors      map[string]string
}

type RoutingGenerationPreparer func(candidate, current *RoutingGeneration) (PreparedRoutingGeneration, error)

type Registry struct {
	mu              sync.RWMutex
	factory         map[string]*LoadedPlugin
	override        map[string]*LoadedPlugin
	activeOverride  map[string]*LoadedPlugin
	disabledFactory map[string]struct{}
	masterEnabled   atomic.Bool
	generation      atomic.Pointer[RoutingGeneration]
	preparer        RoutingGenerationPreparer
	routingErrors   map[string]string
	lastRebuildErr  string
	lastRebuild     RoutingRebuildOutcome
}

func NewRegistry() *Registry {
	registry := &Registry{
		factory:        make(map[string]*LoadedPlugin),
		override:       make(map[string]*LoadedPlugin),
		activeOverride: make(map[string]*LoadedPlugin),
		routingErrors:  make(map[string]string),
	}
	registry.masterEnabled.Store(true)
	generation, _ := buildRoutingGeneration(registry.factory, registry.override, 0)
	registry.generation.Store(generation)
	registry.lastRebuild = RoutingRebuildOutcome{
		Status:      "success",
		AttemptedAt: generation.PublishedAt,
		Generation:  generation.Number,
	}
	return registry
}

var DefaultRegistry = NewRegistry()

func (r *Registry) Register(source string, options Options) (*LoadedPlugin, error) {
	return r.register(source, options, false)
}

func (r *Registry) RegisterFactory(source string, options Options) (*LoadedPlugin, error) {
	return r.register(source, options, true)
}

func (r *Registry) register(source string, options Options, factory bool) (*LoadedPlugin, error) {
	plugin, err := CompilePlugin(source, options)
	if err != nil {
		return nil, err
	}
	r.mu.Lock()
	defer r.mu.Unlock()

	factoryPlugins := clonePluginMap(r.factory)
	overridePlugins := clonePluginMap(r.override)
	if factory {
		plugin.factory = true
		factoryPlugins[plugin.Meta.Key] = plugin
	} else {
		overridePlugins[plugin.Meta.Key] = plugin
	}
	generation, routingErrors, err := r.prepareGeneration(filterDisabledFactory(factoryPlugins, r.disabledFactory), overridePlugins, false, nil)
	if err != nil {
		r.recordRebuildFailure(err)
		return nil, err
	}
	if rejection := routingErrors[plugin.Meta.Key]; rejection != "" {
		r.recordRebuildFailure(errors.New(rejection))
		return nil, fmt.Errorf("%s", rejection)
	}
	r.factory = factoryPlugins
	r.override = overridePlugins
	r.publishGeneration(generation, routingErrors, r.resolveActiveOverrides(generation, overridePlugins))
	return plugin, nil
}

// CompilePlugin validates a plugin without publishing it. Callers that refresh
// multiple plugins use this together with ReplaceOverrides so readers observe a
// single generation transition.
func CompilePlugin(source string, options Options) (*LoadedPlugin, error) {
	engine, err := Compile(source, options)
	if err != nil {
		return nil, err
	}
	value, err := engine.Export(context.Background(), "meta")
	if err != nil {
		return nil, err
	}
	meta, err := decodeMeta(value)
	if err != nil {
		return nil, err
	}
	if err = normalizeV1Meta(&meta); err != nil {
		return nil, err
	}
	engine.key = meta.Key
	engine.version = meta.Version
	requiredHooks := []string{"buildSubmitRequest", "parseSubmitResponse", "parseTaskResult"}
	if slices.Contains(meta.SubmitResponseTypes, "sse") {
		if UsesSubmitEventDelta(meta, engine) {
			requiredHooks = append(requiredHooks, "parseSubmitEventDelta")
		} else {
			requiredHooks = append(requiredHooks, "parseSubmitEvent")
		}
	}
	if meta.FetchMode == "batch" {
		requiredHooks = append(requiredHooks, "buildBatchQueryRequest", "parseBatchResult")
	} else {
		requiredHooks = append(requiredHooks, "buildQueryRequest")
	}
	for _, hook := range requiredHooks {
		has, hasErr := engine.HasCallablePath(context.Background(), hook)
		if hasErr != nil {
			return nil, hasErr
		}
		if !has {
			return nil, fmt.Errorf("plugin %s is missing required export %q", meta.Key, hook)
		}
	}
	artifactHooks := make(map[string]bool, 2)
	for _, hook := range []string{"listArtifacts", "buildContentRequest"} {
		if !engine.HasExport(hook) {
			continue
		}
		callable, callableErr := engine.HasCallablePath(context.Background(), hook)
		if callableErr != nil {
			return nil, callableErr
		}
		if !callable {
			return nil, fmt.Errorf("plugin %s export %q is not a function", meta.Key, hook)
		}
		artifactHooks[hook] = true
	}
	if artifactHooks["listArtifacts"] != artifactHooks["buildContentRequest"] {
		return nil, fmt.Errorf("plugin %s must export listArtifacts and buildContentRequest together", meta.Key)
	}
	for _, route := range meta.Routes {
		for kind, member := range map[string]string{"decode": route.Decode, "render": route.Render} {
			if member == "" {
				continue
			}
			has, hasErr := engine.HasCallablePath(context.Background(), "native", member)
			if hasErr != nil {
				return nil, hasErr
			}
			if !has {
				return nil, fmt.Errorf("plugin %s route %s %s references missing native %s %q", meta.Key, route.Method, route.Path, kind, member)
			}
		}
	}
	for _, claim := range meta.Protocols {
		protocol := claim.Name
		definition, _ := HostProtocol(protocol)
		required := make(map[string]struct{})
		allowed := make(map[string]struct{})
		modeHookUsers := make(map[string][]string)
		for _, operation := range definition.Operations {
			for _, hook := range operation.RequiredProtocolMembers {
				required[hook] = struct{}{}
				allowed[hook] = struct{}{}
			}
			for _, mode := range operation.Modes {
				allowed[mode.Hook] = struct{}{}
				if !slices.Contains(modeHookUsers[mode.Hook], mode.Name) {
					modeHookUsers[mode.Hook] = append(modeHookUsers[mode.Hook], mode.Name)
				}
				if slices.Contains(claim.Supports, mode.Name) {
					required[mode.Hook] = struct{}{}
				}
			}
			for _, hook := range operation.RequiredDriverHooks {
				has, hasErr := engine.HasCallablePath(context.Background(), hook)
				if hasErr != nil {
					return nil, hasErr
				}
				if !has {
					return nil, fmt.Errorf("plugin %s protocol %q is missing driver hook %q", meta.Key, protocol, hook)
				}
			}
		}
		requiredHooks := make([]string, 0, len(required))
		for hook := range required {
			requiredHooks = append(requiredHooks, hook)
		}
		sort.Strings(requiredHooks)
		for _, hook := range requiredHooks {
			has, hasErr := engine.HasCallablePath(context.Background(), "protocols", protocol, hook)
			if hasErr != nil {
				return nil, hasErr
			}
			if !has {
				if users := modeHookUsers[hook]; len(users) > 0 {
					mentioned := ""
					for _, name := range claim.Supports {
						if slices.Contains(users, name) {
							mentioned = name
							break
						}
					}
					suggested := make([]string, 0)
					for _, mode := range definition.DefinedModes() {
						exported, exportedErr := engine.HasCallablePath(context.Background(), "protocols", protocol, mode.Hook)
						if exportedErr != nil {
							return nil, exportedErr
						}
						if exported && !slices.Contains(suggested, mode.Name) {
							suggested = append(suggested, mode.Name)
						}
					}
					message := fmt.Sprintf("plugin %s protocol %q supports %q but does not export protocols.%s.%s; implement it", meta.Key, protocol, mentioned, protocol, hook)
					if len(suggested) > 0 {
						message += fmt.Sprintf(" or declare supports: [%s]", quotedJoin(suggested, ", "))
					}
					return nil, errors.New(message)
				}
				return nil, fmt.Errorf("plugin %s protocol %q is missing hook %q", meta.Key, protocol, hook)
			}
		}
		seenModeHook := make(map[string]struct{})
		for _, operation := range definition.Operations {
			for _, mode := range operation.Modes {
				if _, seen := seenModeHook[mode.Hook]; seen {
					continue
				}
				seenModeHook[mode.Hook] = struct{}{}
				if _, need := required[mode.Hook]; need {
					continue
				}
				has, hasErr := engine.HasCallablePath(context.Background(), "protocols", protocol, mode.Hook)
				if hasErr != nil {
					return nil, hasErr
				}
				if has {
					return nil, fmt.Errorf("plugin %s protocol %q exports protocols.%s.%s but no supported mode uses it; add %s to supports or remove the hook", meta.Key, protocol, protocol, mode.Hook, quotedJoin(modeHookUsers[mode.Hook], " or "))
				}
			}
		}
		protocolValue, exportErr := engine.Export(context.Background(), "protocols")
		if exportErr != nil {
			return nil, exportErr
		}
		protocolObject, ok := protocolValue.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("plugin %s export protocols must be an object", meta.Key)
		}
		implementation, ok := protocolObject[protocol].(map[string]any)
		if !ok {
			return nil, fmt.Errorf("plugin %s protocol %q must be an object", meta.Key, protocol)
		}
		for member := range implementation {
			if _, accepted := allowed[member]; !accepted {
				return nil, fmt.Errorf("plugin %s protocol %q has unsupported member %q", meta.Key, protocol, member)
			}
		}
	}
	if protocolsValue, exportErr := engine.Export(context.Background(), "protocols"); exportErr == nil {
		if protocolsObject, ok := protocolsValue.(map[string]any); ok {
			claimed := make(map[string]struct{}, len(meta.Protocols))
			for _, claim := range meta.Protocols {
				claimed[claim.Name] = struct{}{}
			}
			for name := range protocolsObject {
				if _, ok := claimed[name]; !ok {
					return nil, fmt.Errorf("plugin %s implements unclaimed protocol %q", meta.Key, name)
				}
			}
		}
	}
	for _, removed := range []string{"resolveRequest", "renderError", "renderers"} {
		if engine.HasExport(removed) {
			return nil, fmt.Errorf("plugin %s export %q is no longer supported", meta.Key, removed)
		}
	}
	return &LoadedPlugin{Meta: meta, Engine: engine}, nil
}

func (r *Registry) Get(platform string) (*LoadedPlugin, bool) {
	return r.Generation().Get(platform)
}

func (r *Registry) GetByChannelType(channelType int) (*LoadedPlugin, bool) {
	return r.Generation().GetByChannelType(channelType)
}

// Enabled reports the master switch position. When false the published
// routing generation contains no plugins regardless of the other layers.
func (r *Registry) Enabled() bool {
	return r.masterEnabled.Load()
}

func (r *Registry) SetEnabled(enabled bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.masterEnabled.Load() == enabled {
		return
	}
	previous := r.masterEnabled.Load()
	r.masterEnabled.Store(enabled)
	var retainCurrent map[string]struct{}
	if enabled {
		retainCurrent = pluginMapKeys(r.override)
	}
	generation, routingErrors, err := r.prepareGeneration(filterDisabledFactory(r.factory, r.disabledFactory), r.override, true, retainCurrent)
	if err != nil {
		r.masterEnabled.Store(previous)
		r.recordRebuildFailure(err)
		return
	}
	r.publishGeneration(generation, routingErrors, r.resolveActiveOverrides(generation, r.override))
}

func (r *Registry) SetDisabledFactoryKeys(keys []string) {
	r.mu.Lock()
	defer r.mu.Unlock()

	next := make(map[string]struct{}, len(keys))
	for _, key := range keys {
		key = strings.TrimSpace(key)
		if key == "" {
			continue
		}
		next[key] = struct{}{}
	}
	if len(next) == len(r.disabledFactory) {
		same := true
		for key := range next {
			if _, ok := r.disabledFactory[key]; !ok {
				same = false
				break
			}
		}
		if same {
			return
		}
	}

	retainCurrent := pluginMapKeys(r.override)
	generation, routingErrors, err := r.prepareGeneration(filterDisabledFactory(r.factory, next), r.override, true, retainCurrent)
	if err != nil {
		r.recordRebuildFailure(err)
		return
	}
	r.disabledFactory = next
	r.publishGeneration(generation, routingErrors, r.resolveActiveOverrides(generation, r.override))
}

func (r *Registry) Unregister(key string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, exists := r.override[key]; !exists {
		return nil
	}
	overridePlugins := clonePluginMap(r.override)
	delete(overridePlugins, key)
	retainCurrent := pluginMapKeys(overridePlugins)
	generation, routingErrors, err := r.prepareGeneration(filterDisabledFactory(r.factory, r.disabledFactory), overridePlugins, true, retainCurrent)
	if err != nil {
		r.recordRebuildFailure(err)
		return err
	}
	r.override = overridePlugins
	r.publishGeneration(generation, routingErrors, r.resolveActiveOverrides(generation, overridePlugins))
	return nil
}

// ReplaceOverrides atomically publishes a complete override layer.
func (r *Registry) ReplaceOverrides(plugins []*LoadedPlugin) error {
	overridePlugins := make(map[string]*LoadedPlugin, len(plugins))
	for _, plugin := range plugins {
		if plugin == nil {
			return fmt.Errorf("cannot publish a nil plugin")
		}
		if _, exists := overridePlugins[plugin.Meta.Key]; exists {
			return fmt.Errorf("duplicate override plugin key %q", plugin.Meta.Key)
		}
		overridePlugins[plugin.Meta.Key] = plugin
	}

	r.mu.Lock()
	defer r.mu.Unlock()
	if samePluginMap(r.override, overridePlugins) {
		return nil
	}
	retainCurrent := pluginMapKeys(overridePlugins)
	generation, routingErrors, err := r.prepareGeneration(filterDisabledFactory(r.factory, r.disabledFactory), overridePlugins, true, retainCurrent)
	if err != nil {
		r.recordRebuildFailure(err)
		return err
	}
	r.override = overridePlugins
	r.publishGeneration(generation, routingErrors, r.resolveActiveOverrides(generation, overridePlugins))
	return nil
}

func (r *Registry) Generation() *RoutingGeneration {
	return r.generation.Load()
}

func (r *Registry) OverridePlugins() map[string]*LoadedPlugin {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return clonePluginMap(r.override)
}

func (r *Registry) ActiveOverridePlugins() map[string]*LoadedPlugin {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return clonePluginMap(r.activeOverride)
}

func (r *Registry) SetGenerationPreparer(preparer RoutingGenerationPreparer) error {
	r.mu.Lock()
	defer r.mu.Unlock()

	previous := r.preparer
	r.preparer = preparer
	retainCurrent := pluginMapKeys(r.override)
	generation, routingErrors, err := r.prepareGeneration(filterDisabledFactory(r.factory, r.disabledFactory), r.override, true, retainCurrent)
	if err != nil {
		r.preparer = previous
		r.recordRebuildFailure(err)
		return err
	}
	r.publishGeneration(generation, routingErrors, r.resolveActiveOverrides(generation, r.override))
	return nil
}

func (r *Registry) RoutingErrors() map[string]string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	errorsCopy := make(map[string]string, len(r.routingErrors))
	maps.Copy(errorsCopy, r.routingErrors)
	return errorsCopy
}

func (r *Registry) LastRebuildError() string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.lastRebuildErr
}

func (r *Registry) LastRebuildOutcome() RoutingRebuildOutcome {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.lastRebuild
}

func (r *Registry) RoutingStatus() RoutingStatus {
	r.mu.RLock()
	defer r.mu.RUnlock()
	errorsCopy := make(map[string]string, len(r.routingErrors))
	maps.Copy(errorsCopy, r.routingErrors)
	return RoutingStatus{
		Generation:  r.generation.Load(),
		LastRebuild: r.lastRebuild,
		Errors:      errorsCopy,
	}
}

func (r *Registry) prepareGeneration(
	factory, override map[string]*LoadedPlugin,
	tolerateConflicts bool,
	retainCurrent map[string]struct{},
) (*RoutingGeneration, map[string]string, error) {
	if !r.masterEnabled.Load() {
		factory = map[string]*LoadedPlugin{}
		override = map[string]*LoadedPlugin{}
	}
	current := r.generation.Load()
	number := uint64(1)
	if current != nil {
		number = current.Number + 1
	}
	var (
		generation    *RoutingGeneration
		routingErrors map[string]string
		err           error
	)
	if tolerateConflicts {
		generation, routingErrors, err = buildRoutingGenerationAdmitting(factory, override, number, current, retainCurrent)
	} else {
		generation, err = buildRoutingGeneration(factory, override, number)
		routingErrors = make(map[string]string)
	}
	if err != nil {
		return nil, nil, err
	}
	// The preparer decides admission by whether a key is built in, which the
	// filtered factory passed here no longer tells for a switched-off key.
	generation.factoryKeys = pluginMapKeys(r.factory)
	for key := range factory {
		generation.factoryKeys[key] = struct{}{}
	}
	if r.preparer != nil {
		prepared, prepareErr := r.preparer(generation, current)
		if prepareErr != nil {
			return nil, nil, prepareErr
		}
		if prepared.Generation == nil {
			return nil, nil, fmt.Errorf("routing generation preparer returned a nil generation")
		}
		if prepared.Generation.Number != generation.Number {
			return nil, nil, fmt.Errorf("routing generation preparer changed generation number from %d to %d", generation.Number, prepared.Generation.Number)
		}
		generation = prepared.Generation
		maps.Copy(routingErrors, prepared.Errors)
	}
	return generation, routingErrors, nil
}

func (r *Registry) publishGeneration(
	generation *RoutingGeneration,
	routingErrors map[string]string,
	activeOverride map[string]*LoadedPlugin,
) {
	previous := r.generation.Load()
	var previousNumber uint64
	if previous != nil {
		previousNumber = previous.Number
	}
	r.routingErrors = routingErrors
	r.activeOverride = activeOverride
	r.lastRebuildErr = ""
	status := "success"
	if len(routingErrors) > 0 {
		status = "partial"
	}
	r.lastRebuild = RoutingRebuildOutcome{
		Status:      status,
		AttemptedAt: time.Now(),
		Generation:  generation.Number,
	}
	r.generation.Store(generation)
	logger.LogDebug(
		context.Background(),
		"task_plugin subsystem=registry event=publish previous_generation=%d generation=%d status=%q plugins=%d routes=%d endpoint_bindings=%d channel_types=%d active_overrides=%d rejected=%d",
		previousNumber,
		generation.Number,
		status,
		len(generation.plugins),
		len(generation.routes),
		len(generation.protocolIndex),
		len(generation.byChannelType),
		len(activeOverride),
		len(routingErrors),
	)
	if len(routingErrors) > 0 {
		keys := make([]string, 0, len(routingErrors))
		for key := range routingErrors {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		for _, key := range keys {
			logger.LogDebug(
				context.Background(),
				"task_plugin subsystem=registry event=plugin_rejected generation=%d plugin=%q reason=generation_admission_failed admission_reason=%q",
				generation.Number,
				key,
				taskPluginRoutingDebugReason(routingErrors[key]),
			)
		}
	}
}

func (r *Registry) recordRebuildFailure(err error) {
	r.lastRebuildErr = err.Error()
	generation := r.generation.Load()
	var generationNumber uint64
	if generation != nil {
		generationNumber = generation.Number
	}
	r.lastRebuild = RoutingRebuildOutcome{
		Status:      "failed",
		AttemptedAt: time.Now(),
		Generation:  generationNumber,
		Error:       err.Error(),
	}
	logger.LogDebug(
		context.Background(),
		"task_plugin subsystem=registry event=publish_failed retained_generation=%d retained_generation_active=true reason=%q",
		generationNumber,
		taskPluginRoutingDebugReason(err.Error()),
	)
}

func taskPluginRoutingDebugReason(message string) string {
	lower := strings.ToLower(message)
	switch {
	case strings.Contains(lower, "channeltype"), strings.Contains(lower, "channel type"):
		return "channel_type_conflict"
	case strings.Contains(lower, "endpoint"):
		return "endpoint_conflict"
	case strings.Contains(lower, "inner gin"), strings.Contains(lower, "rebuilding public routes"):
		return "inner_router_build_failed"
	case strings.Contains(lower, "trusted prox"):
		return "trusted_proxy_configuration_failed"
	case strings.Contains(lower, "route"):
		return "route_conflict"
	case strings.Contains(lower, "nil generation"), strings.Contains(lower, "generation number"):
		return "invalid_prepared_generation"
	default:
		return "generation_rebuild_failed"
	}
}

func (r *Registry) Snapshot() RegistrySnapshot {
	r.mu.RLock()
	defer r.mu.RUnlock()

	snapshot := RegistrySnapshot{
		Factory:         make([]Meta, 0, len(r.factory)),
		Override:        make([]Meta, 0, len(r.override)),
		DisabledFactory: make([]string, 0, len(r.disabledFactory)),
	}
	for _, plugin := range r.factory {
		snapshot.Factory = append(snapshot.Factory, cloneMeta(plugin.Meta))
	}
	for _, plugin := range r.override {
		snapshot.Override = append(snapshot.Override, cloneMeta(plugin.Meta))
	}
	for key := range r.disabledFactory {
		snapshot.DisabledFactory = append(snapshot.DisabledFactory, key)
	}
	sort.Slice(snapshot.Factory, func(i, j int) bool { return snapshot.Factory[i].Key < snapshot.Factory[j].Key })
	sort.Slice(snapshot.Override, func(i, j int) bool { return snapshot.Override[i].Key < snapshot.Override[j].Key })
	sort.Strings(snapshot.DisabledFactory)
	return snapshot
}

func cloneMeta(meta Meta) Meta {
	meta.SubmitResponseTypes = slices.Clone(meta.SubmitResponseTypes)
	meta.RequiredCapabilities = slices.Clone(meta.RequiredCapabilities)
	meta.ChannelTypes = append([]int(nil), meta.ChannelTypes...)
	meta.Models = append([]string(nil), meta.Models...)
	meta.AllowedHosts = append([]string(nil), meta.AllowedHosts...)
	meta.Upstreams = slices.Clone(meta.Upstreams)
	meta.Routes = append([]Route(nil), meta.Routes...)
	for index := range meta.Routes {
		meta.Routes[index].Models = append([]string(nil), meta.Routes[index].Models...)
	}
	meta.Protocols = append([]ProtocolClaim(nil), meta.Protocols...)
	for index := range meta.Protocols {
		meta.Protocols[index].Models = append([]string(nil), meta.Protocols[index].Models...)
		meta.Protocols[index].Supports = append([]string(nil), meta.Protocols[index].Supports...)
	}
	if meta.Description != nil {
		meta.Description = maps.Clone(meta.Description)
	}
	if meta.ModelDefaults != nil {
		defaults := make(map[string]ModelDefaults, len(meta.ModelDefaults))
		for model, entry := range meta.ModelDefaults {
			entry.Description = maps.Clone(entry.Description)
			entry.Tags = slices.Clone(entry.Tags)
			entry.VideoTokenEstimate = entry.VideoTokenEstimate.clone()
			entry.ImageSpecs = cloneImageSpecs(entry.ImageSpecs)
			entry.VideoSpecs = cloneVideoSpecs(entry.VideoSpecs)
			defaults[model] = entry
		}
		meta.ModelDefaults = defaults
	}
	meta.UsageSchema = CloneUsageSchema(meta.UsageSchema)
	meta.UsageExamples = CloneUsageExamples(meta.UsageExamples)
	meta.UsageProfiles = append([]UsageProfile(nil), meta.UsageProfiles...)
	for index := range meta.UsageProfiles {
		profile := &meta.UsageProfiles[index]
		profile.Models = append([]string(nil), profile.Models...)
		profile.Schema = CloneUsageSchema(profile.Schema)
		profile.Examples = CloneUsageExamples(profile.Examples)
	}
	return meta
}

// CloneUsageSchema copies schema fields and localized metadata for independent readers.
func CloneUsageSchema(schema map[string]UsageFieldSchema) map[string]UsageFieldSchema {
	if schema == nil {
		return nil
	}
	cloned := make(map[string]UsageFieldSchema, len(schema))
	for key, field := range schema {
		if field.Enum != nil {
			field.Enum = append([]string{}, field.Enum...)
		}
		if field.Description != nil {
			field.Description = maps.Clone(field.Description)
		}
		field.UnitLabel = maps.Clone(field.UnitLabel)
		if field.EnumLabels != nil {
			labels := make(map[string]LocalizedText, len(field.EnumLabels))
			for value, label := range field.EnumLabels {
				labels[value] = maps.Clone(label)
			}
			field.EnumLabels = labels
		}
		cloned[key] = field
	}
	return cloned
}

// CloneUsageExamples copies example facts for independent readers.
func CloneUsageExamples(examples []UsageExample) []UsageExample {
	if examples == nil {
		return nil
	}
	cloned := make([]UsageExample, len(examples))
	for index, example := range examples {
		cloned[index] = UsageExample{Label: example.Label}
		if example.Facts == nil {
			continue
		}
		facts := make(map[string]any, len(example.Facts))
		maps.Copy(facts, example.Facts)
		cloned[index].Facts = facts
	}
	return cloned
}

func filterDisabledFactory(factory map[string]*LoadedPlugin, disabled map[string]struct{}) map[string]*LoadedPlugin {
	if len(disabled) == 0 {
		return factory
	}
	filtered := make(map[string]*LoadedPlugin, len(factory))
	for key, plugin := range factory {
		if _, skip := disabled[key]; skip {
			continue
		}
		filtered[key] = plugin
	}
	return filtered
}

func clonePluginMap(source map[string]*LoadedPlugin) map[string]*LoadedPlugin {
	clone := make(map[string]*LoadedPlugin, len(source))
	maps.Copy(clone, source)
	return clone
}

func samePluginMap(left, right map[string]*LoadedPlugin) bool {
	if len(left) != len(right) {
		return false
	}
	for key, plugin := range left {
		if right[key] != plugin {
			return false
		}
	}
	return true
}

func pluginMapKeys(plugins map[string]*LoadedPlugin) map[string]struct{} {
	keys := make(map[string]struct{}, len(plugins))
	for key := range plugins {
		keys[key] = struct{}{}
	}
	return keys
}

func (r *Registry) resolveActiveOverrides(
	generation *RoutingGeneration,
	override map[string]*LoadedPlugin,
) map[string]*LoadedPlugin {
	active := make(map[string]*LoadedPlugin)
	for _, plugin := range generation.plugins {
		desired, hasOverride := override[plugin.Meta.Key]
		if !hasOverride {
			continue
		}
		if plugin == desired || plugin == r.activeOverride[plugin.Meta.Key] {
			active[plugin.Meta.Key] = plugin
		}
	}
	return active
}

// UnknownMetaFieldError identifies a manifest field unsupported by this host.
type UnknownMetaFieldError struct {
	Field string
}

func (e *UnknownMetaFieldError) Error() string {
	return fmt.Sprintf("plugin meta has unknown field %q", e.Field)
}

func decodeMeta(value any) (Meta, error) {
	object, ok := value.(map[string]any)
	if !ok {
		return Meta{}, fmt.Errorf("plugin meta must be an object")
	}
	for field := range object {
		switch field {
		case "requiredCapabilities", "submitResponseTypes", "sortPriority", "website", "apiVersion", "key", "name", "icon", "description", "version", "author", "baseUrl", "channelTypes", "channelType", "compatibleChannelTypes", "models", "modelDefaults", "fetchMode", "allowedHosts", "upstreams", "routes", "protocols", "usageSchema", "usageExamples", "usageProfiles", "auth", "endpoints", "submitPaths", "actions":
		default:
			return Meta{}, &UnknownMetaFieldError{Field: field}
		}
	}
	meta := Meta{}
	var err error
	meta.APIVersion, err = integerMetaField(object, "apiVersion")
	if err != nil {
		return Meta{}, err
	}
	if meta.Key, err = stringMetaField(object, "key"); err != nil {
		return Meta{}, err
	}
	if meta.Name, err = stringMetaField(object, "name"); err != nil {
		return Meta{}, err
	}
	if meta.Icon, err = stringMetaField(object, "icon"); err != nil {
		return Meta{}, err
	}
	if meta.SortPriority, err = integerMetaField(object, "sortPriority"); err != nil {
		return Meta{}, err
	}
	if meta.Website, err = stringMetaField(object, "website"); err != nil {
		return Meta{}, err
	}
	meta.Icon = strings.TrimSpace(meta.Icon)
	if meta.Description, err = localizedTextMetaField(object, "description", maxMetaDescriptionRunes); err != nil {
		return Meta{}, err
	}
	if meta.Version, err = stringMetaField(object, "version"); err != nil {
		return Meta{}, err
	}
	author, ok := object["author"].(map[string]any)
	if !ok {
		return Meta{}, fmt.Errorf("plugin meta author must be an object")
	}
	for field := range author {
		if field != "name" && field != "url" {
			return Meta{}, fmt.Errorf("plugin meta author has unknown field %q", field)
		}
	}
	if meta.Author.Name, err = stringMetaField(author, "name"); err != nil {
		return Meta{}, err
	}
	if rawURL, exists := author["url"]; exists {
		meta.Author.URL, ok = rawURL.(string)
		if !ok {
			return Meta{}, fmt.Errorf("plugin meta author field %q must be a string", "url")
		}
	}
	if meta.BaseURL, err = stringMetaField(object, "baseUrl"); err != nil {
		return Meta{}, err
	}
	if _, exists := object["channelType"]; exists {
		return Meta{}, fmt.Errorf("plugin meta channelType is no longer supported; declare channelTypes instead")
	}
	if _, exists := object["compatibleChannelTypes"]; exists {
		return Meta{}, fmt.Errorf("plugin meta compatibleChannelTypes is no longer supported; declare channelTypes instead")
	}
	meta.ChannelTypes, err = integerSliceMetaField(object, "channelTypes")
	if err != nil {
		return Meta{}, err
	}
	if meta.FetchMode, err = stringMetaField(object, "fetchMode"); err != nil {
		return Meta{}, err
	}
	meta.SubmitResponseTypes = []string{"json"}
	if _, present := object["submitResponseTypes"]; present {
		meta.SubmitResponseTypes, err = strictStringSlice(object, "submitResponseTypes")
		if err != nil {
			return Meta{}, err
		}
		if len(meta.SubmitResponseTypes) == 0 {
			return Meta{}, fmt.Errorf("submitResponseTypes must not be empty")
		}
		seen := make(map[string]bool)
		for _, kind := range meta.SubmitResponseTypes {
			if (kind != "json" && kind != "sse") || seen[kind] {
				return Meta{}, fmt.Errorf("invalid or duplicate submitResponseTypes value %q", kind)
			}
			seen[kind] = true
		}
	}
	meta.RequiredCapabilities, err = strictStringSlice(object, "requiredCapabilities")
	if err != nil {
		return Meta{}, err
	}
	meta.Models, err = strictStringSlice(object, "models")
	if err != nil {
		return Meta{}, err
	}
	meta.AllowedHosts, err = strictStringSlice(object, "allowedHosts")
	if err != nil {
		return Meta{}, err
	}
	meta.Upstreams, err = strictStringSlice(object, "upstreams")
	if err != nil {
		return Meta{}, err
	}
	meta.Routes, err = decodeRoutes(object["routes"])
	if err != nil {
		return Meta{}, err
	}
	if _, exists := object["endpoints"]; exists {
		return Meta{}, fmt.Errorf("plugin meta endpoints is no longer supported; declare protocols by name")
	}
	meta.Protocols, err = decodeProtocolClaims(object, "protocols")
	if err != nil {
		return Meta{}, err
	}
	if usageSchema, exists := object["usageSchema"]; exists {
		meta.UsageSchema, err = decodeUsageSchema(usageSchema)
		if err != nil {
			return Meta{}, err
		}
	}
	if usageExamples, exists := object["usageExamples"]; exists {
		meta.UsageExamples, err = decodeUsageExamples(usageExamples)
		if err != nil {
			return Meta{}, err
		}
	}
	if usageProfiles, exists := object["usageProfiles"]; exists {
		meta.UsageProfiles, err = decodeUsageProfiles(usageProfiles)
		if err != nil {
			return Meta{}, err
		}
	}
	if defaults, exists := object["modelDefaults"]; exists {
		meta.ModelDefaults, err = decodeModelDefaults(defaults)
		if err != nil {
			return Meta{}, err
		}
	}
	for _, removedField := range []string{"submitPaths", "actions"} {
		if _, exists := object[removedField]; exists {
			return Meta{}, fmt.Errorf("plugin meta %s is no longer supported; declare routes instead", removedField)
		}
	}
	switch auth := object["auth"].(type) {
	case nil:
	case string:
		meta.Auth.Type = auth
	case map[string]any:
		for key := range auth {
			if key != "type" {
				return Meta{}, fmt.Errorf("plugin meta auth has unknown field %q", key)
			}
		}
		meta.Auth.Type, err = stringMetaField(auth, "type")
		if err != nil {
			return Meta{}, err
		}
	default:
		return Meta{}, fmt.Errorf("plugin meta auth must be a string or object")
	}
	meta.Auth.Type = strings.TrimSpace(meta.Auth.Type)
	if meta.Auth.Type == "vertex_oauth" {
		meta.Auth.Type = "oauth2_jwt"
	}
	if meta.Auth.Type != "" && meta.Auth.Type != "none" && meta.Auth.Type != "api_key" && meta.Auth.Type != "oauth2_jwt" {
		return Meta{}, fmt.Errorf("unsupported plugin auth type %q", meta.Auth.Type)
	}
	if meta.APIVersion != APIVersion1 {
		return Meta{}, fmt.Errorf("unsupported plugin apiVersion %d", meta.APIVersion)
	}
	if strings.TrimSpace(meta.Key) == "" || strings.TrimSpace(meta.Name) == "" || strings.TrimSpace(meta.Version) == "" {
		return Meta{}, fmt.Errorf("plugin meta key, name, and version are required")
	}
	if len(meta.Key) > 30 {
		return Meta{}, fmt.Errorf("plugin meta key must not exceed 30 characters")
	}
	return meta, nil
}

// ValidateV1Meta applies the metadata constraints published in
// docs/plugin-api/v1.schema.json to administrator uploads.
func ValidateV1Meta(meta Meta) error {
	meta = cloneMeta(meta)
	return normalizeV1Meta(&meta)
}

func normalizeV1Meta(meta *Meta) error {
	seenCapabilities := make(map[string]bool, len(meta.RequiredCapabilities))
	for _, name := range meta.RequiredCapabilities {
		if !HasCapability(name) || seenCapabilities[name] {
			return fmt.Errorf("unsupported or duplicate required capability %q", name)
		}
		if name == CapabilitySubmitSSEDelta && !slices.Contains(meta.SubmitResponseTypes, "sse") {
			return fmt.Errorf("%s requires submitResponseTypes to include sse", name)
		}
		if (name == CapabilityLecAPIVideoPool || name == CapabilityLecAPIImagePool) && (meta.Key != "lecapi" || !slices.Contains(meta.RequiredCapabilities, CapabilitySubmitNoRetry) || meta.PreservesJSONOrder()) {
			return fmt.Errorf("%s requires the LecAPI JSON driver with %s", name, CapabilitySubmitNoRetry)
		}
		if (name == CapabilityLecAPIRouteCost || name == CapabilityLecAPIVideoOrder) && !slices.Contains(meta.RequiredCapabilities, CapabilityLecAPIVideoPool) {
			return fmt.Errorf("%s requires %s", name, CapabilityLecAPIVideoPool)
		}
		seenCapabilities[name] = true
	}
	seenUpstreams := make(map[string]bool, len(meta.Upstreams))
	for _, kind := range meta.Upstreams {
		if (kind != UpstreamKindVendor && kind != UpstreamKindNewAPI) || seenUpstreams[kind] {
			return fmt.Errorf("unsupported or duplicate upstream kind %q", kind)
		}
		seenUpstreams[kind] = true
	}
	if meta.SortPriority < math.MinInt32 || meta.SortPriority > math.MaxInt32 {
		return fmt.Errorf("plugin meta sortPriority must be a signed 32-bit integer")
	}
	meta.Website = strings.TrimSpace(meta.Website)
	if meta.Website != "" {
		parsed, err := url.Parse(meta.Website)
		if err != nil || parsed.Scheme != "https" || parsed.Hostname() == "" || parsed.User != nil || parsed.Opaque != "" {
			return fmt.Errorf("plugin meta website must be an absolute HTTPS URL without credentials")
		}
		for _, character := range meta.Website {
			if unicode.IsSpace(character) || unicode.IsControl(character) || character == '\\' {
				return fmt.Errorf("plugin meta website must not contain whitespace, control characters, or backslashes")
			}
		}
		host := strings.TrimSuffix(parsed.Hostname(), ".")
		if net.ParseIP(host) == nil {
			if len(host) > 253 || host == "" {
				return fmt.Errorf("plugin meta website must have a valid hostname")
			}
			for label := range strings.SplitSeq(host, ".") {
				if !websiteHostLabelPattern.MatchString(label) {
					return fmt.Errorf("plugin meta website must have a valid ASCII hostname; use punycode for internationalized domains")
				}
			}
		}
		if port := parsed.Port(); port != "" {
			number, err := strconv.Atoi(port)
			if err != nil || number < 0 || number > 65535 {
				return fmt.Errorf("plugin meta website has an invalid port")
			}
		}
	}
	if meta.APIVersion != APIVersion1 {
		return fmt.Errorf("unsupported plugin apiVersion %d", meta.APIVersion)
	}
	if strings.TrimSpace(meta.Name) == "" {
		return fmt.Errorf("plugin meta name is required")
	}
	meta.Icon = strings.TrimSpace(meta.Icon)
	if strings.HasPrefix(meta.Icon, "data:") || strings.Contains(meta.Icon, "://") {
		return fmt.Errorf("plugin meta icon must be a LobeHub icon name or text; ship an image logo as an icon.svg or icon.png file next to plugin.js instead")
	}
	if meta.Icon != "" {
		if utf8.RuneCountInString(meta.Icon) > 128 {
			return fmt.Errorf("plugin meta icon must not exceed 128 characters")
		}
		for _, character := range meta.Icon {
			if unicode.IsControl(character) {
				return fmt.Errorf("plugin meta icon must not contain control characters")
			}
		}
	}
	if err := validateLocalizedText(meta.Description, "description", maxMetaDescriptionRunes); err != nil {
		return err
	}
	meta.Author.Name = strings.TrimSpace(meta.Author.Name)
	if meta.Author.Name == "" {
		return fmt.Errorf("plugin meta author name is required")
	}
	meta.Author.URL = strings.TrimSpace(meta.Author.URL)
	if meta.Author.URL != "" {
		parsedURL, err := url.Parse(meta.Author.URL)
		if err != nil || parsedURL.Host == "" || (parsedURL.Scheme != "http" && parsedURL.Scheme != "https") {
			return fmt.Errorf("plugin meta author url must be an absolute HTTP(S) URL")
		}
	}
	meta.BaseURL = strings.TrimSpace(meta.BaseURL)
	if meta.BaseURL != "" {
		normalized, err := normalizeMetaBaseURL(meta.BaseURL)
		if err != nil {
			return err
		}
		meta.BaseURL = normalized
	}
	if len(meta.Key) > 30 {
		return fmt.Errorf("plugin meta key must not exceed 30 characters")
	}
	if !ValidPluginKey(meta.Key) {
		return fmt.Errorf("plugin meta key must match %s", pluginKeyPattern)
	}
	// The host serves the plugin's routes under /{key}, so the key must not
	// name a host namespace.
	if meta.Key == "api" || slices.ContainsFunc(reservedRouteNamespaces, func(namespace string) bool {
		first, _, _ := strings.Cut(strings.TrimPrefix(namespace, "/"), "/")
		return first == meta.Key
	}) {
		return fmt.Errorf("plugin meta key %q is a reserved path segment", meta.Key)
	}
	if !pluginVersionPattern.MatchString(meta.Version) {
		return fmt.Errorf("plugin meta version must be semver")
	}
	if meta.FetchMode != "per_task" && meta.FetchMode != "batch" {
		return fmt.Errorf("plugin meta fetchMode must be per_task or batch")
	}
	if len(meta.Models) == 0 {
		return fmt.Errorf("plugin meta models must contain at least one model")
	}
	seenChannelTypes := make(map[int]struct{}, len(meta.ChannelTypes))
	for _, channelType := range meta.ChannelTypes {
		if channelType <= 0 {
			return fmt.Errorf("plugin meta channelTypes must contain positive channel types")
		}
		if channelType == constant.ChannelTypeTaskPlugin {
			return fmt.Errorf("plugin meta channelTypes must not contain the task plugin channel type")
		}
		if channelType == constant.ChannelTypeNewAPI {
			return fmt.Errorf("plugin meta channelTypes must not contain the New API channel type; bind the plugin through task_extend_plugin_keys instead")
		}
		if _, duplicate := seenChannelTypes[channelType]; duplicate {
			return fmt.Errorf("plugin meta channelTypes must be unique")
		}
		seenChannelTypes[channelType] = struct{}{}
	}
	models := make(map[string]struct{}, len(meta.Models))
	seenFold := make(map[string]struct{}, len(meta.Models))
	for _, model := range meta.Models {
		if strings.TrimSpace(model) == "" || strings.TrimSpace(model) != model {
			return fmt.Errorf("plugin meta models must contain non-empty canonical names")
		}
		folded := asciiFold(model)
		if _, exists := seenFold[folded]; exists {
			return fmt.Errorf("plugin meta models must be unique case-insensitively")
		}
		seenFold[folded] = struct{}{}
		models[model] = struct{}{}
	}
	hosts := make(map[string]struct{}, len(meta.AllowedHosts))
	for index, host := range meta.AllowedHosts {
		normalized, err := normalizeAllowedHost(host)
		if err != nil {
			return err
		}
		if _, exists := hosts[normalized]; exists {
			return fmt.Errorf("plugin meta allowedHosts must be unique")
		}
		hosts[normalized] = struct{}{}
		meta.AllowedHosts[index] = normalized
	}
	routeKeys := make(map[string]struct{}, len(meta.Routes))
	for index := range meta.Routes {
		if err := validateRoute(&meta.Routes[index]); err != nil {
			return err
		}
		for _, model := range meta.Routes[index].Models {
			if _, exists := models[model]; !exists {
				return fmt.Errorf("plugin route %s %s model %q is not declared in plugin meta models", meta.Routes[index].Method, meta.Routes[index].Path, model)
			}
		}
		shape, err := routePathShape(meta.Routes[index].Path)
		if err != nil {
			return err
		}
		key := meta.Routes[index].Method + " " + shape
		if _, exists := routeKeys[key]; exists {
			return fmt.Errorf("plugin meta routes contain duplicate route %s %s", meta.Routes[index].Method, meta.Routes[index].Path)
		}
		routeKeys[key] = struct{}{}
	}
	protocols := make(map[string]struct{}, len(meta.Protocols))
	for index := range meta.Protocols {
		claim := &meta.Protocols[index]
		definition, known := HostProtocol(claim.Name)
		modes := definition.DefinedModes()
		if len(modes) > 0 {
			modeNames := make([]string, len(modes))
			for modeIndex, mode := range modes {
				modeNames[modeIndex] = mode.Name
			}
			choosingFrom := quotedJoin(modeNames, ", ")
			if claim.Supports == nil {
				if claim.objectForm {
					return fmt.Errorf("plugin %s protocol %q must declare supports; add supports: [...] choosing from %s", meta.Key, claim.Name, choosingFrom)
				}
				return fmt.Errorf("plugin %s protocol %q must declare supports; replace the bare string with {name: %q, supports: [...]} choosing from %s", meta.Key, claim.Name, claim.Name, choosingFrom)
			}
			if len(claim.Supports) == 0 {
				return fmt.Errorf("plugin %s protocol %q supports must contain at least one of %s", meta.Key, claim.Name, choosingFrom)
			}
			seenSupports := make(map[string]struct{}, len(claim.Supports))
			for _, support := range claim.Supports {
				if _, duplicate := seenSupports[support]; duplicate {
					return fmt.Errorf("plugin %s protocol %q supports must be unique", meta.Key, claim.Name)
				}
				seenSupports[support] = struct{}{}
				if !slices.Contains(modeNames, support) {
					if support == "retrieve" {
						return fmt.Errorf("plugin %s protocol %q has no mode %q; retrieval of a created response is always available and is never declared", meta.Key, claim.Name, support)
					}
					return fmt.Errorf("plugin %s protocol %q has no mode %q", meta.Key, claim.Name, support)
				}
			}
			claim.Supports = orderProtocolSupports(claim.Name, claim.Supports)
		} else if claim.Supports != nil {
			return fmt.Errorf("plugin %s protocol %q does not define modes; supports is not allowed", meta.Key, claim.Name)
		}
		if !known {
			return fmt.Errorf("plugin meta protocol %q is unknown", claim.Name)
		}
		if _, duplicate := protocols[claim.Name]; duplicate {
			return fmt.Errorf("plugin meta protocols must be unique")
		}
		protocols[claim.Name] = struct{}{}
		if err := validateModelScope(claim.Models, fmt.Sprintf("protocol %q", claim.Name)); err != nil {
			return err
		}
		for _, model := range claim.Models {
			if _, exists := models[model]; !exists {
				return fmt.Errorf("plugin protocol %q model %q is not declared in plugin meta models", claim.Name, model)
			}
		}
	}
	if err := validateUsageSchema(meta.UsageSchema); err != nil {
		return err
	}
	if err := validateUsageExamples(meta.UsageSchema, meta.UsageExamples); err != nil {
		return err
	}
	profileModels := make(map[string]struct{})
	for index, profile := range meta.UsageProfiles {
		if len(profile.Models) == 0 {
			return fmt.Errorf("plugin meta usageProfiles[%d] models must contain at least one model", index)
		}
		if err := validateModelScope(profile.Models, fmt.Sprintf("usageProfiles[%d]", index)); err != nil {
			return err
		}
		for _, model := range profile.Models {
			if _, exists := models[model]; !exists {
				return fmt.Errorf("plugin meta usageProfiles[%d] model %q is not declared in plugin meta models", index, model)
			}
			if _, duplicate := profileModels[model]; duplicate {
				return fmt.Errorf("plugin meta usageProfiles model %q belongs to multiple profiles", model)
			}
			profileModels[model] = struct{}{}
		}
		if profile.Schema == nil {
			return fmt.Errorf("plugin meta usageProfiles[%d] schema must be an object", index)
		}
		if err := validateUsageSchema(profile.Schema); err != nil {
			return fmt.Errorf("plugin meta usageProfiles[%d]: %w", index, err)
		}
		if err := validateUsageExamples(profile.Schema, profile.Examples); err != nil {
			return fmt.Errorf("plugin meta usageProfiles[%d]: %w", index, err)
		}
	}
	for model, defaults := range meta.ModelDefaults {
		if _, exists := models[model]; !exists {
			return fmt.Errorf("plugin meta modelDefaults model %q is not declared in plugin meta models", model)
		}
		defaults.DisplayName = strings.TrimSpace(defaults.DisplayName)
		defaults.Vendor = strings.TrimSpace(defaults.Vendor)
		if utf8.RuneCountInString(defaults.Vendor) > 128 || strings.ContainsFunc(defaults.Vendor, unicode.IsControl) {
			return fmt.Errorf("plugin meta modelDefaults model %q vendor must be at most 128 characters without control characters", model)
		}
		if utf8.RuneCountInString(defaults.DisplayName) > 128 || strings.ContainsFunc(defaults.DisplayName, unicode.IsControl) {
			return fmt.Errorf("plugin meta modelDefaults model %q displayName must be at most 128 characters without control characters", model)
		}
		if err := validateLocalizedText(defaults.Description, fmt.Sprintf("modelDefaults model %q description", model), maxModelDescriptionRunes); err != nil {
			return err
		}
		defaults.Icon = strings.TrimSpace(defaults.Icon)
		if utf8.RuneCountInString(defaults.Icon) > 128 || strings.ContainsFunc(defaults.Icon, unicode.IsControl) || strings.HasPrefix(defaults.Icon, "data:") || strings.Contains(defaults.Icon, "://") {
			return fmt.Errorf("plugin meta modelDefaults model %q icon must be a LobeHub icon name or text, at most 128 characters without control characters", model)
		}
		seenTags := make(map[string]bool, len(defaults.Tags))
		for index, tag := range defaults.Tags {
			tag = strings.TrimSpace(tag)
			if tag == "" || utf8.RuneCountInString(tag) > 64 || strings.ContainsFunc(tag, unicode.IsControl) {
				return fmt.Errorf("plugin meta modelDefaults model %q tags must be non-empty strings of at most 64 characters without control characters", model)
			}
			if seenTags[tag] {
				return fmt.Errorf("plugin meta modelDefaults model %q tags must be unique", model)
			}
			seenTags[tag] = true
			defaults.Tags[index] = tag
		}
		if len(strings.Join(defaults.Tags, ",")) > 255 {
			return fmt.Errorf("plugin meta modelDefaults model %q tags must not exceed 255 UTF-8 bytes joined by commas", model)
		}
		if len(defaults.BillingExpr) > 64*1024 {
			return fmt.Errorf("plugin meta modelDefaults model %q billingExpr must not exceed 65536 bytes", model)
		}
		defaults.BillingExpr = strings.TrimSpace(defaults.BillingExpr)
		if defaults.BillingExpr != "" {
			schema, _ := meta.UsageForModel(model)
			if err := ValidateTaskBillingExpr(defaults.BillingExpr, schema); err != nil {
				return fmt.Errorf("plugin meta modelDefaults model %q billingExpr: %w", model, err)
			}
		}
		if defaults.ImageSpecs != nil {
			seen := map[[3]string]bool{}
			if len(defaults.ImageSpecs) == 0 || len(defaults.ImageSpecs) > 64 || len(defaults.VideoSpecs) > 0 {
				return fmt.Errorf("plugin model %q has invalid imageSpecs", model)
			}
			for _, row := range defaults.ImageSpecs {
				key := [3]string{row.Resolution, row.ImageSize, row.Action}
				if seen[key] || (row.Resolution != "" && row.ImageSize != "") || row.MinImages < 0 || row.MinImages > 128 || row.MaxImages != nil && (*row.MaxImages < row.MinImages || *row.MaxImages > 128) || row.MaxOutputs < 0 || row.MaxOutputs > 128 {
					return fmt.Errorf("plugin model %q has invalid image spec limits or options", model)
				}
				for _, v := range key {
					if strings.TrimSpace(v) != v || utf8.RuneCountInString(v) > 32 || strings.ContainsFunc(v, unicode.IsControl) {
						return fmt.Errorf("plugin model %q has invalid image spec label", model)
					}
				}
				seen[key] = true
			}
		}
		if defaults.VideoSpecs != nil {
			if err := validateVideoSpecs(defaults.VideoSpecs, meta, model); err != nil {
				return fmt.Errorf("plugin model %q videoSpecs: %w", model, err)
			}
		}
		if estimate := defaults.VideoTokenEstimate; estimate != nil {
			schema, _ := meta.UsageForModel(model)
			if schema["tokens"].Unit != "token" || len(estimate.TokensPerSecond) == 0 || len(estimate.TokensPerSecond) > 32 ||
				estimate.ReferenceExtraSeconds < 0 || estimate.ReferenceExtraSeconds > relaycommon.MaxTaskDurationSeconds ||
				estimate.ReferencePercent < 100 || estimate.ReferencePercent > 1000 {
				return fmt.Errorf("plugin meta modelDefaults model %q has an invalid videoTokenEstimate", model)
			}
			for resolution, rate := range estimate.TokensPerSecond {
				if !slices.Contains(schema["resolution"].Enum, resolution) || rate < 1 || rate > math.MaxInt32 {
					return fmt.Errorf("plugin meta modelDefaults model %q has an invalid videoTokenEstimate rate for %q", model, resolution)
				}
			}
		}
		meta.ModelDefaults[model] = defaults
	}
	return nil
}

// Fixed-size Go arrays silently pad or discard elements during JSON decoding.
// Verify the closed wire shape before decoding, including required zero limits.
func decodeVideoSpecs(value any) ([]VideoSpec, error) {
	rows, _ := value.([]any)
	if len(rows) == 0 || len(rows) > 32 {
		return nil, fmt.Errorf("expected 1 to 32 resolutions")
	}
	for _, row := range rows {
		spec, _ := row.(map[string]any)
		for key, value := range spec {
			if value == nil || !slices.Contains([]string{"resolution", "preferred", "combinations", "durationTiers", "includedImages", "requiresSourceTask", "controls"}, key) {
				return nil, fmt.Errorf("invalid resolution field %q", key)
			}
		}
		if value, exists := spec["controls"]; exists {
			controls, ok := value.(map[string]any)
			if !ok {
				return nil, fmt.Errorf("expected a controls object")
			}
			for key, value := range controls {
				if value == nil || !slices.Contains([]string{"aspectRatios", "defaultAspectRatio", "minSeconds", "maxSeconds", "defaultSeconds", "frameInputs", "maxAudioVideo", "minClipSeconds", "maxClipTotalSeconds", "fullReferenceMinSeconds", "shortMaxImages"}, key) {
					return nil, fmt.Errorf("invalid video control %q", key)
				}
			}
		}
		combinations, _ := spec["combinations"].([]any)
		if len(combinations) == 0 || len(combinations) > 32 {
			return nil, fmt.Errorf("expected 1 to 32 input combinations")
		}
		for _, combo := range combinations {
			fields, _ := combo.(map[string]any)
			if fields["total"] == nil {
				return nil, fmt.Errorf("missing total limit")
			}
			for key, value := range fields {
				if value == nil || !slices.Contains([]string{"minima", "maxima", "total", "videoSeconds", "videoTotalSeconds", "videoWithinOutput", "nativeFace"}, key) {
					return nil, fmt.Errorf("invalid combination field %q", key)
				}
			}
			for _, field := range []string{"minima", "maxima"} {
				counts, _ := fields[field].([]any)
				if len(counts) != 3 || slices.Contains(counts, nil) {
					return nil, fmt.Errorf("expected three %s counts", field)
				}
			}
		}
	}
	data, err := common.Marshal(value)
	if err != nil {
		return nil, err
	}
	var specs []VideoSpec
	if err := common.Unmarshal(data, &specs); err != nil {
		return nil, err
	}
	return specs, nil
}

func validateVideoSpecs(specs []VideoSpec, meta *Meta, model string) error {
	schema, _ := meta.UsageForModel(model)
	if len(specs) == 0 || len(specs) > 32 {
		return fmt.Errorf("expected 1 to 32 resolutions")
	}
	seen := make(map[string]bool, len(specs))
	preferred := false
	for _, spec := range specs {
		res := spec.Resolution
		if res == "" || strings.TrimSpace(res) != res || utf8.RuneCountInString(res) > 32 || strings.ContainsFunc(res, unicode.IsControl) || seen[res] || (spec.Preferred && preferred) {
			return fmt.Errorf("invalid or duplicate resolution %q", res)
		}
		if spec.IncludedImages < 0 || spec.IncludedImages > 128 || len(spec.DurationTiers) > 16 {
			return fmt.Errorf("invalid video spec tier limits")
		}
		for i, tier := range spec.DurationTiers {
			if !slices.Contains(schema["duration_tier"].Enum, tier) || slices.Contains(spec.DurationTiers[:i], tier) {
				return fmt.Errorf("invalid duration tier %q", tier)
			}
		}
		seen[res] = true
		preferred = preferred || spec.Preferred
		if len(spec.Combinations) == 0 || len(spec.Combinations) > 32 {
			return fmt.Errorf("expected 1 to 32 input combinations")
		}
		if v := spec.Controls; v != nil {
			if spec.RequiresSourceTask || len(spec.Combinations) != 1 || spec.Combinations[0].Minima != [3]int{} {
				return fmt.Errorf("video controls require a single plain generation combination")
			}
			c := spec.Combinations[0]
			if c.VideoSeconds > 0 || c.VideoWithinOutput {
				return fmt.Errorf("video controls do not represent per-video or output-relative duration limits")
			}
			if v.MinSeconds < 1 || v.MaxSeconds > relaycommon.MaxTaskDurationSeconds || v.DefaultSeconds < v.MinSeconds || v.DefaultSeconds > v.MaxSeconds ||
				len(v.AspectRatios) == 0 || len(v.AspectRatios) > 32 || !slices.Contains(v.AspectRatios, v.DefaultAspectRatio) ||
				v.FrameInputs < 0 || v.FrameInputs > 2 || v.MaxAudioVideo < 0 || v.MaxAudioVideo > 256 || v.MinClipSeconds < 0 ||
				v.MaxClipTotalSeconds < v.MinClipSeconds || v.MaxClipTotalSeconds > relaycommon.MaxTaskDurationSeconds ||
				v.FullReferenceMinSeconds < 0 || v.FullReferenceMinSeconds > v.MaxSeconds || v.ShortMaxImages < 0 || v.ShortMaxImages > spec.Combinations[0].Maxima[0] {
				return fmt.Errorf("invalid video controls")
			}
			for i, ratio := range v.AspectRatios {
				if ratio == "" || len(ratio) > 32 || strings.ContainsFunc(ratio, func(r rune) bool { return !((r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == ':') }) || slices.Contains(v.AspectRatios[:i], ratio) {
					return fmt.Errorf("invalid video aspect ratio")
				}
			}
		}
		for _, c := range spec.Combinations {
			if c.Total < 0 || c.Total > 384 || c.VideoSeconds < 0 || c.VideoSeconds > relaycommon.MaxTaskDurationSeconds || c.VideoTotalSeconds < 0 || c.VideoTotalSeconds > relaycommon.MaxTaskDurationSeconds {
				return fmt.Errorf("invalid material limits")
			}
			minimum := 0
			for i, n := range c.Minima {
				if n < 0 || c.Maxima[i] < n || c.Maxima[i] > 128 {
					return fmt.Errorf("invalid material counts")
				}
				minimum += n
			}
			for i, max := range c.Maxima {
				if max+minimum-c.Minima[i] > c.Total {
					return fmt.Errorf("counts exceed combined limit")
				}
			}
			if c.Maxima[1] == 0 && (c.VideoSeconds > 0 || c.VideoTotalSeconds > 0 || c.VideoWithinOutput) {
				return fmt.Errorf("duration limit without reference video")
			}
		}
	}
	return nil
}

func decodeModelDefaults(value any) (map[string]ModelDefaults, error) {
	object, ok := value.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("plugin meta modelDefaults must be an object")
	}
	defaults := make(map[string]ModelDefaults, len(object))
	for model, value := range object {
		entry, ok := value.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("plugin meta modelDefaults model %q must be an object", model)
		}
		for name := range entry {
			switch name {
			case "displayName", "vendor", "description", "icon", "tags", "billingExpr", "videoTokenEstimate", "videoSpecs", "imageSpecs":
			default:
				return nil, fmt.Errorf("plugin meta modelDefaults model %q has unknown field %q", model, name)
			}
		}
		var item ModelDefaults
		var err error
		if item.Vendor, err = stringMetaField(entry, "vendor"); err != nil {
			return nil, fmt.Errorf("plugin meta modelDefaults model %q: %w", model, err)
		}
		if item.DisplayName, err = stringMetaField(entry, "displayName"); err != nil {
			return nil, fmt.Errorf("plugin meta modelDefaults model %q: %w", model, err)
		}
		if item.Description, err = localizedTextMetaField(entry, "description", maxModelDescriptionRunes); err != nil {
			return nil, fmt.Errorf("plugin meta modelDefaults model %q: %w", model, err)
		}
		if item.Icon, err = stringMetaField(entry, "icon"); err != nil {
			return nil, fmt.Errorf("plugin meta modelDefaults model %q: %w", model, err)
		}
		if item.Tags, err = strictStringSlice(entry, "tags"); err != nil {
			return nil, fmt.Errorf("plugin meta modelDefaults model %q: %w", model, err)
		}
		if item.BillingExpr, err = stringMetaField(entry, "billingExpr"); err != nil {
			return nil, fmt.Errorf("plugin meta modelDefaults model %q: %w", model, err)
		}
		if value, exists := entry["imageSpecs"]; exists {
			rows, _ := value.([]any)
			if len(rows) == 0 || len(rows) > 64 {
				return nil, fmt.Errorf("plugin model %q imageSpecs: expected 1 to 64 options", model)
			}
			for _, row := range rows {
				obj, ok := row.(map[string]any)
				if !ok {
					return nil, fmt.Errorf("plugin model %q imageSpecs: expected an object", model)
				}
				for key, v := range obj {
					if v == nil || !slices.Contains([]string{"resolution", "imageSize", "action", "minImages", "maxImages", "maxOutputs", "requiresSourceTask"}, key) {
						return nil, fmt.Errorf("plugin model %q imageSpecs: invalid field %q", model, key)
					}
				}
			}
			data, err := common.Marshal(value)
			if err != nil {
				return nil, err
			}
			if err := common.Unmarshal(data, &item.ImageSpecs); err != nil {
				return nil, fmt.Errorf("plugin model %q imageSpecs: %w", model, err)
			}
		}
		if value, exists := entry["videoSpecs"]; exists {
			item.VideoSpecs, err = decodeVideoSpecs(value)
			if err != nil {
				return nil, fmt.Errorf("plugin model %q videoSpecs: %w", model, err)
			}
		}
		if value, exists := entry["videoTokenEstimate"]; exists {
			estimate, ok := value.(map[string]any)
			if !ok || len(estimate) != 3 || estimate["tokensPerSecond"] == nil || estimate["referenceExtraSeconds"] == nil || estimate["referencePercent"] == nil {
				return nil, fmt.Errorf("plugin meta modelDefaults model %q videoTokenEstimate must declare tokensPerSecond, referenceExtraSeconds and referencePercent", model)
			}
			encoded, err := common.Marshal(estimate)
			if err != nil {
				return nil, err
			}
			if err := common.Unmarshal(encoded, &item.VideoTokenEstimate); err != nil {
				return nil, fmt.Errorf("plugin meta modelDefaults model %q videoTokenEstimate: %w", model, err)
			}
		}
		defaults[model] = item
	}
	return defaults, nil
}

// ValidateTaskBillingExpr validates a task usage expression against the usage facts
// declared by its plugin. Literal u() keys must be declared; dynamic calls are
// still exercised by the generated runtime vectors when possible.
func ValidateTaskBillingExpr(exprStr string, schema map[string]UsageFieldSchema) error {
	if _, err := billingexpr.CompileFromCache(exprStr); err != nil {
		return err
	}
	if billingexpr.UsesFixedPricing(exprStr) {
		return fmt.Errorf("fixed pricing is not supported for task usage expressions")
	}
	// Open enums include authored values and a fallback probe. Keep custom
	// dimensions separate from numeric-vector truncation so no authored
	// resolution combination can hide a negative-price branch.
	_, body := billingexpr.ParseExprVersion(exprStr)
	tree, err := parser.Parse(body)
	if err != nil {
		return err
	}
	// Inspect the original tree: compiler optimization can remove an invalid
	// usage reference from a branch that is currently unreachable.
	undeclared := ""
	if ast.Find(tree.Node, func(node ast.Node) bool {
		call, ok := node.(*ast.CallNode)
		if !ok || len(call.Arguments) != 1 {
			return false
		}
		callee, ok := call.Callee.(*ast.IdentifierNode)
		if !ok || callee.Value != "u" {
			return false
		}
		key, ok := call.Arguments[0].(*ast.StringNode)
		if !ok {
			return false
		}
		undeclared = strings.TrimSpace(key.Value)
		_, declared := schema[undeclared]
		return !declared
	}) != nil {
		return fmt.Errorf("usage key %q is not declared by the task plugin", undeclared)
	}

	schemas := []map[string]UsageFieldSchema{schema}
	customValues := make(map[string]map[string]bool)
	for key, field := range schema {
		if !field.AllowCustom {
			continue
		}
		values := map[string]bool{}
		for _, value := range field.Enum {
			values[value] = true
		}
		customValues[key] = values
	}
	ast.Find(tree.Node, func(node ast.Node) bool {
		comparison, ok := node.(*ast.BinaryNode)
		if !ok {
			return false
		}
		for _, pair := range [][2]ast.Node{{comparison.Left, comparison.Right}, {comparison.Right, comparison.Left}} {
			call, ok := pair[0].(*ast.CallNode)
			if !ok || len(call.Arguments) != 1 {
				continue
			}
			callee, ok := call.Callee.(*ast.IdentifierNode)
			if !ok || callee.Value != "u" {
				continue
			}
			key, ok := call.Arguments[0].(*ast.StringNode)
			if !ok {
				continue
			}
			name := strings.TrimSpace(key.Value)
			if !schema[name].AllowCustom {
				continue
			}
			value, ok := pair[1].(*ast.StringNode)
			if !ok {
				continue
			}
			customValues[name][value.Value] = true
		}
		return false
	})
	for key, values := range customValues {
		fallback := "__other__"
		for index := 0; values[fallback]; index++ {
			fallback = fmt.Sprintf("__other_%d", index)
		}
		values[fallback] = true
		if len(values)*len(schemas) > maxTaskExprSmokeTests {
			return fmt.Errorf("custom pricing conditions exceed the %d-combination limit", maxTaskExprSmokeTests)
		}
		nextSchemas := make([]map[string]UsageFieldSchema, 0, len(values)*len(schemas))
		for value := range values {
			if !ValidCustomUsageValue(value) {
				return fmt.Errorf("custom pricing condition must be a trimmed string of at most 64 bytes")
			}
			for _, previous := range schemas {
				candidate := maps.Clone(previous)
				field := candidate[key]
				field.Enum = []string{value}
				candidate[key] = field
				nextSchemas = append(nextSchemas, candidate)
			}
		}
		schemas = nextSchemas
	}

	for _, candidate := range schemas {
		for _, usage := range taskUsageSmokeVectors(candidate) {
			for _, request := range taskBillingValidationRequests() {
				request.Usage = usage
				result, _, err := billingexpr.RunExprWithRequest(exprStr, billingexpr.TokenParams{}, request)
				if err != nil {
					return fmt.Errorf("usage vector %v: run failed: %w", usage, err)
				}
				if math.IsNaN(result) || math.IsInf(result, 0) || result < 0 {
					return fmt.Errorf("usage vector %v: result must be finite and non-negative, got %f", usage, result)
				}
			}
		}
	}
	return nil
}

type usageSmokeDimension struct {
	name   string
	values []any
}

func taskUsageSmokeVectors(schema map[string]UsageFieldSchema) []map[string]any {
	names := make([]string, 0, len(schema))
	for name := range schema {
		names = append(names, name)
	}
	slices.Sort(names)

	dimensions := make([]usageSmokeDimension, 0, len(names))
	for _, name := range names {
		field := schema[name]
		if len(field.Enum) > 0 {
			values := make([]any, len(field.Enum))
			for index, value := range field.Enum {
				values[index] = value
			}
			dimensions = append(dimensions, usageSmokeDimension{name: name, values: values})
			continue
		}
		if field.Type == "boolean" {
			dimensions = append(dimensions, usageSmokeDimension{name: name, values: []any{false, true}})
			continue
		}
		limit := relaycommon.MaxTaskDurationSeconds
		if field.Unit == "count" {
			limit = dto.MaxImageN
		}
		if field.Unit == "token" || field.Unit == "credit" {
			limit = common.MaxQuota
		}
		dimensions = append(dimensions, usageSmokeDimension{
			name:   name,
			values: []any{float64(0), float64(1), float64(limit)},
		})
	}

	if usageSmokeCombinationCount(dimensions, maxTaskExprSmokeTests) > maxTaskExprSmokeTests {
		for index := range dimensions {
			field := schema[dimensions[index].name]
			if len(field.Enum) <= 2 {
				continue
			}
			dimensions[index].values = []any{field.Enum[0], field.Enum[len(field.Enum)-1]}
		}
	}

	vectors := make([]map[string]any, 0, maxTaskExprSmokeTests)
	var appendVectors func(int, map[string]any)
	appendVectors = func(index int, current map[string]any) {
		if len(vectors) >= maxTaskExprSmokeTests {
			return
		}
		if index == len(dimensions) {
			vector := make(map[string]any, len(current))
			maps.Copy(vector, current)
			vectors = append(vectors, vector)
			return
		}
		for _, value := range dimensions[index].values {
			current[dimensions[index].name] = value
			appendVectors(index+1, current)
		}
		delete(current, dimensions[index].name)
	}
	appendVectors(0, make(map[string]any, len(dimensions)))

	combinationCount := usageSmokeCombinationCount(dimensions, maxTaskExprSmokeTests)
	if combinationCount > maxTaskExprSmokeTests && len(vectors) > 0 {
		last := make(map[string]any, len(dimensions))
		for _, dimension := range dimensions {
			last[dimension.name] = dimension.values[len(dimension.values)-1]
		}
		vectors[len(vectors)-1] = last
	}
	return vectors
}

func usageSmokeCombinationCount(dimensions []usageSmokeDimension, stopAfter int) int {
	count := 1
	for _, dimension := range dimensions {
		if len(dimension.values) == 0 {
			return 0
		}
		if count > stopAfter/len(dimension.values) {
			return stopAfter + 1
		}
		count *= len(dimension.values)
	}
	return count
}

func taskBillingValidationRequests() []billingexpr.RequestInput {
	return []billingexpr.RequestInput{
		{},
		{
			Headers: map[string]string{
				"anthropic-beta": "fast-mode-2026-02-01",
			},
			Body: []byte(`{"service_tier":"fast","stream_options":{"include_usage":true},"messages":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21]}`),
		},
	}
}

func validateUsageSchema(schema map[string]UsageFieldSchema) error {
	for name, field := range schema {
		if strings.TrimSpace(name) == "" || strings.TrimSpace(name) != name {
			return fmt.Errorf("plugin meta usageSchema keys must be non-empty canonical names")
		}
		if err := validateUsageFieldSchema(name, field); err != nil {
			return err
		}
	}
	return nil
}

func decodeUsageProfiles(value any) ([]UsageProfile, error) {
	items, ok := value.([]any)
	if !ok {
		return nil, fmt.Errorf("plugin meta usageProfiles must be an array")
	}
	profiles := make([]UsageProfile, 0, len(items))
	for index, item := range items {
		object, ok := item.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("plugin meta usageProfiles[%d] must be an object", index)
		}
		for key := range object {
			if key != "models" && key != "schema" && key != "examples" {
				return nil, fmt.Errorf("plugin meta usageProfiles[%d] has unknown field %q", index, key)
			}
		}
		models, err := strictStringSlice(object, "models")
		if err != nil {
			return nil, fmt.Errorf("plugin meta usageProfiles[%d]: %w", index, err)
		}
		schema, err := decodeUsageSchema(object["schema"])
		if err != nil {
			return nil, fmt.Errorf("plugin meta usageProfiles[%d]: %w", index, err)
		}
		profile := UsageProfile{Models: models, Schema: schema}
		if examples, exists := object["examples"]; exists {
			profile.Examples, err = decodeUsageExamples(examples)
			if err != nil {
				return nil, fmt.Errorf("plugin meta usageProfiles[%d]: %w", index, err)
			}
		}
		profiles = append(profiles, profile)
	}
	return profiles, nil
}

func decodeUsageSchema(value any) (map[string]UsageFieldSchema, error) {
	if value == nil {
		return nil, fmt.Errorf("plugin meta usageSchema must be an object")
	}
	object, ok := value.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("plugin meta usageSchema must be an object")
	}
	schema := make(map[string]UsageFieldSchema, len(object))
	for name, rawField := range object {
		fieldObject, ok := rawField.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("plugin meta usageSchema field %q must be an object", name)
		}
		for key := range fieldObject {
			switch key {
			case "type", "unit", "unitLabel", "enum", "description", "enumLabels", "allowCustom", "optional":
			default:
				return nil, fmt.Errorf("plugin meta usageSchema field %q has unknown property %q", name, key)
			}
		}
		field := UsageFieldSchema{}
		if value, exists := fieldObject["optional"]; exists {
			var ok bool
			field.Optional, ok = value.(bool)
			if !ok || fieldObject["type"] != "number" {
				return nil, fmt.Errorf("plugin meta usageSchema field %q optional requires a number field and boolean value", name)
			}
		}
		if value, exists := fieldObject["allowCustom"]; exists {
			if _, enum := fieldObject["enum"]; !enum {
				return nil, fmt.Errorf("plugin meta usageSchema field %q allowCustom requires enum", name)
			}
			var ok bool
			field.AllowCustom, ok = value.(bool)
			if !ok {
				return nil, fmt.Errorf("plugin meta usageSchema field %q allowCustom must be a boolean", name)
			}
		}
		var err error
		if field.Type, err = stringMetaField(fieldObject, "type"); err != nil {
			return nil, err
		}
		if field.Unit, err = stringMetaField(fieldObject, "unit"); err != nil {
			return nil, err
		}
		if field.UnitLabel, err = localizedTextMetaField(fieldObject, "unitLabel", maxUsageFieldDescriptionRunes); err != nil {
			return nil, err
		}
		if field.Description, err = localizedTextMetaField(fieldObject, "description", maxUsageFieldDescriptionRunes); err != nil {
			return nil, err
		}
		if _, exists := fieldObject["enum"]; exists {
			if field.Enum, err = strictStringSlice(fieldObject, "enum"); err != nil {
				return nil, err
			}
		}
		if rawLabels, exists := fieldObject["enumLabels"]; exists {
			labels, ok := rawLabels.(map[string]any)
			if !ok {
				return nil, fmt.Errorf("plugin meta usageSchema field %q enumLabels must be an object", name)
			}
			field.EnumLabels = make(map[string]LocalizedText, len(labels))
			for value := range labels {
				label, err := localizedTextMetaField(labels, value, maxUsageFieldDescriptionRunes)
				if err != nil {
					return nil, fmt.Errorf("plugin meta usageSchema field %q enumLabels: %w", name, err)
				}
				field.EnumLabels[value] = label
			}
		}
		if err = validateUsageFieldSchema(name, field); err != nil {
			return nil, err
		}
		schema[name] = field
	}
	return schema, nil
}

func validateUsageFieldSchema(name string, field UsageFieldSchema) error {
	if field.Optional && field.Type != "number" {
		return fmt.Errorf("plugin meta usageSchema field %q optional requires number", name)
	}
	if field.AllowCustom && len(field.Enum) == 0 {
		return fmt.Errorf("plugin meta usageSchema field %q allowCustom requires enum", name)
	}
	if field.UnitLabel != nil {
		if field.Type != "number" || field.Unit != "count" || field.Enum != nil {
			return fmt.Errorf("plugin meta usageSchema field %q unitLabel requires a number field with count unit", name)
		}
		if err := validateLocalizedText(field.UnitLabel, fmt.Sprintf("usageSchema field %q unitLabel", name), maxUsageFieldDescriptionRunes); err != nil {
			return err
		}
	}
	if err := validateLocalizedText(field.Description, fmt.Sprintf("usageSchema field %q description", name), maxUsageFieldDescriptionRunes); err != nil {
		return err
	}
	if field.EnumLabels != nil && field.Enum == nil {
		return fmt.Errorf("plugin meta usageSchema field %q enumLabels requires enum", name)
	}
	if field.Enum != nil {
		if field.Type != "" || field.Unit != "" {
			return fmt.Errorf("plugin meta usageSchema field %q cannot combine enum with type or unit", name)
		}
		if len(field.Enum) == 0 {
			return fmt.Errorf("plugin meta usageSchema field %q enum must contain at least one value", name)
		}
		values := make(map[string]struct{}, len(field.Enum))
		for _, value := range field.Enum {
			if _, exists := values[value]; exists {
				return fmt.Errorf("plugin meta usageSchema field %q enum values must be unique", name)
			}
			values[value] = struct{}{}
		}
		for value, label := range field.EnumLabels {
			if _, exists := values[value]; !exists {
				return fmt.Errorf("plugin meta usageSchema field %q enumLabels has undeclared enum value %q", name, value)
			}
			if label == nil {
				return fmt.Errorf("plugin meta usageSchema field %q enumLabels value %q must include a non-empty label", name, value)
			}
			if err := validateLocalizedText(label, fmt.Sprintf("usageSchema field %q enumLabels value %q", name, value), maxUsageFieldDescriptionRunes); err != nil {
				return err
			}
		}
		return nil
	}
	if field.Type == "boolean" {
		if field.Unit != "" {
			return fmt.Errorf("plugin meta usageSchema field %q cannot combine boolean with unit", name)
		}
		return nil
	}
	if field.Type != "number" {
		return fmt.Errorf("plugin meta usageSchema field %q type must be number or boolean", name)
	}
	if field.Unit != "second" && field.Unit != "count" && field.Unit != "token" && field.Unit != "credit" {
		return fmt.Errorf("plugin meta usageSchema field %q unit must be second, count, token, or credit", name)
	}
	return nil
}

const maxUsageExamples = 16
const maxUsageExampleLabelRunes = 48

func decodeUsageExamples(value any) ([]UsageExample, error) {
	if value == nil {
		return nil, fmt.Errorf("plugin meta usageExamples must be an array")
	}
	items, ok := value.([]any)
	if !ok {
		return nil, fmt.Errorf("plugin meta usageExamples must be an array")
	}
	if len(items) > maxUsageExamples {
		return nil, fmt.Errorf("plugin meta usageExamples must not exceed %d entries", maxUsageExamples)
	}
	examples := make([]UsageExample, 0, len(items))
	for index, item := range items {
		object, ok := item.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("plugin meta usageExamples[%d] must be an object", index)
		}
		for key := range object {
			if key != "label" && key != "facts" {
				return nil, fmt.Errorf("plugin meta usageExamples[%d] has unknown field %q", index, key)
			}
		}
		label, err := stringMetaField(object, "label")
		if err != nil {
			return nil, fmt.Errorf("plugin meta usageExamples[%d] %w", index, err)
		}
		rawFacts, exists := object["facts"]
		if !exists || rawFacts == nil {
			return nil, fmt.Errorf("plugin meta usageExamples[%d] facts must be an object", index)
		}
		facts, ok := rawFacts.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("plugin meta usageExamples[%d] facts must be an object", index)
		}
		examples = append(examples, UsageExample{Label: label, Facts: facts})
	}
	return examples, nil
}

func usageSchemaHasTokenUnit(schema map[string]UsageFieldSchema) bool {
	for _, field := range schema {
		if field.Type == "number" && field.Unit == "token" {
			return true
		}
	}
	return false
}

func validateUsageExamples(schema map[string]UsageFieldSchema, examples []UsageExample) error {
	if len(examples) == 0 {
		if usageSchemaHasTokenUnit(schema) {
			return fmt.Errorf("plugin meta usageExamples is required when usageSchema declares a token unit")
		}
		return nil
	}
	if len(schema) == 0 {
		return fmt.Errorf("plugin meta usageExamples requires usageSchema")
	}
	if len(examples) > maxUsageExamples {
		return fmt.Errorf("plugin meta usageExamples must not exceed %d entries", maxUsageExamples)
	}
	for index := range examples {
		label := strings.TrimSpace(examples[index].Label)
		if label == "" {
			return fmt.Errorf("plugin meta usageExamples[%d] label is required", index)
		}
		if utf8.RuneCountInString(label) > maxUsageExampleLabelRunes {
			return fmt.Errorf("plugin meta usageExamples[%d] label must not exceed %d characters", index, maxUsageExampleLabelRunes)
		}
		examples[index].Label = label
		if examples[index].Facts == nil {
			return fmt.Errorf("plugin meta usageExamples[%d] facts must be an object", index)
		}
		for key := range schema {
			if _, exists := examples[index].Facts[key]; !exists {
				return fmt.Errorf("plugin meta usageExamples[%d] facts missing key %q", index, key)
			}
		}
		for key, value := range examples[index].Facts {
			field, declared := schema[key]
			if !declared {
				return fmt.Errorf("plugin meta usageExamples[%d] facts has undeclared key %q", index, key)
			}
			if err := validateUsageExampleValue(value, field); err != nil {
				return fmt.Errorf("plugin meta usageExamples[%d] facts field %q %s", index, key, err.Error())
			}
		}
	}
	return nil
}

func validateUsageExampleValue(value any, field UsageFieldSchema) error {
	if len(field.Enum) > 0 {
		text, ok := value.(string)
		if !ok {
			return fmt.Errorf("enum is not an allowed value")
		}
		if slices.Contains(field.Enum, text) || field.AllowCustom && ValidCustomUsageValue(text) {
			return nil
		}
		return fmt.Errorf("enum is not an allowed value")
	}
	if field.Type == "boolean" {
		if _, ok := value.(bool); !ok {
			return fmt.Errorf("must be a boolean")
		}
		return nil
	}
	number, ok := usageExampleNumber(value)
	if !ok {
		return fmt.Errorf("must be a finite non-negative number")
	}
	if math.IsNaN(number) || math.IsInf(number, 0) || number < 0 {
		return fmt.Errorf("must be a finite non-negative number")
	}
	limit := float64(relaycommon.MaxTaskDurationSeconds)
	if field.Unit == "count" {
		limit = float64(dto.MaxImageN)
	} else if field.Unit == "token" || field.Unit == "credit" {
		limit = float64(common.MaxQuota)
	}
	if number > limit {
		return fmt.Errorf("exceeds the host limit")
	}
	return nil
}

func usageExampleNumber(value any) (float64, bool) {
	switch number := value.(type) {
	case float64:
		return number, true
	case int64:
		return float64(number), true
	case int:
		return float64(number), true
	default:
		return 0, false
	}
}

func decodeRoutes(value any) ([]Route, error) {
	if value == nil {
		return []Route{}, nil
	}
	items, ok := value.([]any)
	if !ok {
		return nil, fmt.Errorf("plugin meta routes must be an array")
	}
	routes := make([]Route, 0, len(items))
	for index, item := range items {
		object, ok := item.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("plugin meta route %d must be an object", index)
		}
		if _, exists := object["renderer"]; exists {
			return nil, fmt.Errorf("plugin meta route %d field renderer is no longer supported", index)
		}
		for key := range object {
			switch key {
			case "method", "path", "type", "action", "decode", "render", "taskIdParam", "models", "retainResult":
			default:
				return nil, fmt.Errorf("plugin meta route %d has unknown field %q", index, key)
			}
		}
		route := Route{}
		var err error
		if route.Method, err = stringMetaField(object, "method"); err != nil {
			return nil, err
		}
		if route.Path, err = stringMetaField(object, "path"); err != nil {
			return nil, err
		}
		routeType, err := stringMetaField(object, "type")
		if err != nil {
			return nil, err
		}
		route.Type = RouteType(routeType)
		if route.Action, err = stringMetaField(object, "action"); err != nil {
			return nil, err
		}
		if route.Decode, err = stringMetaField(object, "decode"); err != nil {
			return nil, err
		}
		if route.Render, err = stringMetaField(object, "render"); err != nil {
			return nil, err
		}
		if route.TaskIDParam, err = stringMetaField(object, "taskIdParam"); err != nil {
			return nil, err
		}
		if _, exists := object["models"]; exists {
			if route.Models, err = strictStringSlice(object, "models"); err != nil {
				return nil, err
			}
			if len(route.Models) == 0 {
				return nil, fmt.Errorf("plugin meta route %d models must contain at least one model", index)
			}
		}
		if value, exists := object["retainResult"]; exists {
			retain, ok := value.(bool)
			if !ok {
				return nil, fmt.Errorf("plugin meta route %d retainResult must be a boolean", index)
			}
			route.RetainResult = &retain
		}
		routes = append(routes, route)
	}
	return routes, nil
}

// decodeProtocolClaims accepts both protocol entry shapes: a bare protocol
// name string (binds every meta.models entry) and an object {name, models,
// supports}. An absent key is empty; a present null or non-array is rejected.
// The supports key is decoded only when present so an absent key stays nil.
func decodeProtocolClaims(object map[string]any, name string) ([]ProtocolClaim, error) {
	value, exists := object[name]
	if !exists {
		return []ProtocolClaim{}, nil
	}
	items, ok := value.([]any)
	if !ok {
		return nil, fmt.Errorf("plugin meta %s must be an array", name)
	}
	claims := make([]ProtocolClaim, 0, len(items))
	for index, item := range items {
		switch entry := item.(type) {
		case string:
			claims = append(claims, ProtocolClaim{Name: entry})
		case map[string]any:
			for key := range entry {
				switch key {
				case "name", "models", "supports":
				default:
					return nil, fmt.Errorf("plugin meta protocol %d has unknown field %q", index, key)
				}
			}
			claim := ProtocolClaim{objectForm: true}
			var err error
			if claim.Name, err = stringMetaField(entry, "name"); err != nil {
				return nil, err
			}
			if _, exists := entry["models"]; exists {
				if claim.Models, err = strictStringSlice(entry, "models"); err != nil {
					return nil, err
				}
				if len(claim.Models) == 0 {
					return nil, fmt.Errorf("plugin meta protocol %d models must contain at least one model", index)
				}
			}
			if _, exists := entry["supports"]; exists {
				if claim.Supports, err = strictStringSlice(entry, "supports"); err != nil {
					return nil, err
				}
				claim.Supports = orderProtocolSupports(claim.Name, claim.Supports)
			}
			claims = append(claims, claim)
		default:
			return nil, fmt.Errorf("plugin meta protocol %d must be a string or an object", index)
		}
	}
	return claims, nil
}

func integerMetaField(object map[string]any, name string) (int, error) {
	value, exists := object[name]
	if !exists {
		return 0, nil
	}
	switch number := value.(type) {
	case int64:
		converted := int(number)
		if int64(converted) != number {
			return 0, fmt.Errorf("plugin meta %s is outside the supported integer range", name)
		}
		return converted, nil
	case float64:
		if math.IsNaN(number) || math.IsInf(number, 0) || math.Trunc(number) != number {
			return 0, fmt.Errorf("plugin meta %s must be an integer", name)
		}
		converted := int(number)
		if float64(converted) != number {
			return 0, fmt.Errorf("plugin meta %s is outside the supported integer range", name)
		}
		return converted, nil
	default:
		return 0, fmt.Errorf("plugin meta %s must be an integer", name)
	}
}

func integerSliceMetaField(object map[string]any, name string) ([]int, error) {
	value, exists := object[name]
	if !exists {
		return nil, nil
	}
	items, ok := value.([]any)
	if !ok {
		return nil, fmt.Errorf("plugin meta %s must be an array of integers", name)
	}
	numbers := make([]int, 0, len(items))
	for index, item := range items {
		element := map[string]any{name: item}
		number, err := integerMetaField(element, name)
		if err != nil {
			return nil, fmt.Errorf("plugin meta %s element %d must be an integer", name, index+1)
		}
		numbers = append(numbers, number)
	}
	return numbers, nil
}

// MaxMetaBaseURLLength bounds a normalized plugin default base URL. The value
// is persisted into channel.base_url, which the pinned MySQL driver creates as
// varchar(191); a longer default would store on SQLite and PostgreSQL but fail
// on MySQL.
const MaxMetaBaseURLLength = 191

// normalizeMetaBaseURL admits an absolute http(s) URL that a channel can adopt
// verbatim as its base URL: no credentials, query, or fragment, an ASCII
// lowercase host, and no trailing slash so plugins can concatenate paths.
func normalizeMetaBaseURL(raw string) (string, error) {
	for _, character := range raw {
		if unicode.IsSpace(character) || unicode.IsControl(character) {
			return "", fmt.Errorf("plugin meta baseUrl must not contain whitespace or control characters")
		}
	}
	if strings.ContainsAny(raw, "?#") {
		return "", fmt.Errorf("plugin meta baseUrl must not contain a query or fragment")
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Opaque != "" || parsed.Host == "" || parsed.Hostname() == "" {
		return "", fmt.Errorf("plugin meta baseUrl must be an absolute HTTP(S) URL")
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", fmt.Errorf("plugin meta baseUrl must use the http or https scheme")
	}
	if parsed.User != nil {
		return "", fmt.Errorf("plugin meta baseUrl must not contain credentials")
	}
	hostname := parsed.Hostname()
	for _, character := range hostname {
		if character > unicode.MaxASCII {
			return "", fmt.Errorf("plugin meta baseUrl host must be ASCII; use punycode for internationalized domains")
		}
	}
	host := strings.ToLower(hostname)
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	if port := parsed.Port(); port != "" {
		host += ":" + port
	}
	normalized := scheme + "://" + host + strings.TrimRight(parsed.EscapedPath(), "/")
	if len(normalized) > MaxMetaBaseURLLength {
		return "", fmt.Errorf("plugin meta baseUrl must not exceed %d characters", MaxMetaBaseURLLength)
	}
	return normalized, nil
}

// normalizeAllowedHost accepts "host" or "host:port" (IPv6 literals bracketed)
// and rejects schemes, paths, credentials, and queries so the entry stays a
// pure host match for ValidateRequestURL.
func normalizeAllowedHost(raw string) (string, error) {
	entry := strings.TrimSpace(raw)
	if entry == "" || strings.ContainsAny(entry, "/?#@") {
		return "", fmt.Errorf("plugin meta allowedHosts must contain hostnames (optionally with a port) without schemes, paths, or credentials")
	}
	host, port := entry, ""
	if splitHost, splitPort, err := net.SplitHostPort(entry); err == nil {
		host, port = splitHost, splitPort
	} else if strings.HasPrefix(entry, "[") && strings.HasSuffix(entry, "]") {
		host = entry[1 : len(entry)-1]
	}
	if host == "" {
		return "", fmt.Errorf("plugin meta allowedHosts must contain hostnames (optionally with a port) without schemes, paths, or credentials")
	}
	for _, character := range host {
		if character > unicode.MaxASCII || unicode.IsSpace(character) || unicode.IsControl(character) {
			return "", fmt.Errorf("plugin meta allowedHosts must contain ASCII hostnames; use punycode for internationalized domains")
		}
	}
	host = strings.ToLower(host)
	if strings.Contains(host, ":") {
		if net.ParseIP(host) == nil {
			return "", fmt.Errorf("plugin meta allowedHosts entries must be host or host:port; IPv6 literals must be bracketed")
		}
		host = "[" + host + "]"
	}
	if port != "" {
		number, err := strconv.Atoi(port)
		if err != nil || number < 1 || number > 65535 {
			return "", fmt.Errorf("plugin meta allowedHosts port must be between 1 and 65535")
		}
		host += ":" + port
	}
	return host, nil
}

func stringMetaField(object map[string]any, name string) (string, error) {
	value, exists := object[name]
	if !exists {
		return "", nil
	}
	text, ok := value.(string)
	if !ok {
		return "", fmt.Errorf("plugin meta %s must be a string", name)
	}
	return text, nil
}

func localizedTextMetaField(object map[string]any, name string, maxRunes int) (LocalizedText, error) {
	value, exists := object[name]
	if !exists {
		return nil, nil
	}
	var text LocalizedText
	switch typed := value.(type) {
	case string:
		text = LocalizedText{"en": typed}
	case map[string]any:
		text = make(LocalizedText, len(typed))
		for locale, raw := range typed {
			item, ok := raw.(string)
			if !ok {
				return nil, fmt.Errorf("plugin meta %s locale %q must be a string", name, locale)
			}
			text[locale] = item
		}
	default:
		return nil, fmt.Errorf("plugin meta %s must be a string or object", name)
	}
	if err := validateLocalizedText(text, name, maxRunes); err != nil {
		return nil, err
	}
	return text, nil
}

func validateLocalizedText(text LocalizedText, name string, maxRunes int) error {
	if text == nil {
		return nil
	}
	if len(text) > maxLocalizedTextLocales {
		return fmt.Errorf("plugin meta %s must not exceed %d locales", name, maxLocalizedTextLocales)
	}
	canonical := make(map[string]string, len(text))
	for locale, value := range text {
		if !localeTagPattern.MatchString(locale) {
			return fmt.Errorf("plugin meta %s has invalid locale %q", name, locale)
		}
		canonicalLocale := canonicalLocaleTag(locale)
		if _, duplicate := canonical[canonicalLocale]; duplicate {
			return fmt.Errorf("plugin meta %s has duplicate locale %q", name, canonicalLocale)
		}
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			return fmt.Errorf("plugin meta %s value for %q must be a non-empty string", name, locale)
		}
		for _, character := range trimmed {
			if unicode.IsControl(character) {
				return fmt.Errorf("plugin meta %s value for %q must not contain control characters", name, locale)
			}
		}
		if utf8.RuneCountInString(trimmed) > maxRunes {
			return fmt.Errorf("plugin meta %s must not exceed %d characters", name, maxRunes)
		}
		canonical[canonicalLocale] = trimmed
	}
	if strings.TrimSpace(canonical["en"]) == "" {
		return fmt.Errorf("plugin meta %s must include a non-empty \"en\" value", name)
	}
	for locale := range text {
		delete(text, locale)
	}
	maps.Copy(text, canonical)
	return nil
}

// canonicalLocaleTag applies BCP-47 case conventions so lookups can use
// exact matching: language lowercase, 2-letter region uppercase, 4-letter
// script title case (zh-tw -> zh-TW, EN -> en, zh-hans -> zh-Hans).
func canonicalLocaleTag(tag string) string {
	parts := strings.Split(tag, "-")
	parts[0] = strings.ToLower(parts[0])
	for index := 1; index < len(parts); index++ {
		switch len(parts[index]) {
		case 2:
			parts[index] = strings.ToUpper(parts[index])
		case 4:
			lowered := strings.ToLower(parts[index])
			parts[index] = strings.ToUpper(lowered[:1]) + lowered[1:]
		default:
			parts[index] = strings.ToLower(parts[index])
		}
	}
	return strings.Join(parts, "-")
}

func quotedJoin(items []string, sep string) string {
	parts := make([]string, len(items))
	for index, item := range items {
		parts[index] = fmt.Sprintf("%q", item)
	}
	return strings.Join(parts, sep)
}

func strictStringSlice(object map[string]any, name string) ([]string, error) {
	value, exists := object[name]
	if !exists {
		return []string{}, nil
	}
	items, ok := value.([]any)
	if !ok {
		return nil, fmt.Errorf("plugin meta %s must be an array of strings", name)
	}
	result := make([]string, 0, len(items))
	for _, item := range items {
		text, ok := item.(string)
		if !ok {
			return nil, fmt.Errorf("plugin meta %s must be an array of strings", name)
		}
		result = append(result, text)
	}
	return result, nil
}
