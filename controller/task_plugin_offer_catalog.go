package controller

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	"github.com/QuantumNous/new-api/service"
)

// Catalogs are public. Discovery never forwards a channel credential or accepts a URL from the browser.
var offerCatalogOrigins = map[string]string{"miliapi": "https://miliapi.com", "ling-light": "https://ling-light.com", "zenveo": "https://zenveo.vip"}

type taskOfferImport struct {
	model.TaskOfferEdit
	Quote string `json:"quote"`
}

type catalogOffer struct {
	Wire      string   `json:"wire"`
	Details   string   `json:"details,omitempty"`
	Templates []string `json:"templates"`
	CostFen   *int     `json:"costFen"`
	Quote     string   `json:"quote"`
}

type taskOfferCatalog struct {
	Candidates []catalogOffer `json:"candidates"`
	Unmatched  []string       `json:"unmatched"`
}

type upstreamVideoPricing struct {
	Mode     string `json:"pricing_mode"`
	Min      int    `json:"min_duration_seconds"`
	Max      int    `json:"max_duration_seconds"`
	Default  int    `json:"default_duration_seconds"`
	Discount string `json:"discount"`
	Rules    []struct {
		Resolution string `json:"resolution"`
		Price      string `json:"price"`
	} `json:"rules"`
}

type upstreamOfferRow struct {
	Name         string                               `json:"model_name"`
	Disabled     bool                                 `json:"call_disabled"`
	Groups       []string                             `json:"enable_groups"`
	Endpoints    []string                             `json:"supported_endpoint_types"`
	Capabilities map[string]any                       `json:"display_capabilities"`
	Video        *upstreamVideoPricing                `json:"video_pricing"`
	Description  string                               `json:"description"`
	Tags         string                               `json:"tags"`
	Expr         string                               `json:"billing_expr"`
	Schema       map[string]jsplugin.UsageFieldSchema `json:"billing_usage_schema"`
}

type upstreamPriceCatalog struct {
	Success     bool               `json:"success"`
	Data        []upstreamOfferRow `json:"data"`
	GroupRatios map[string]float64 `json:"group_ratio"`
}

var (
	sd25CatalogName  = regexp.MustCompile(`(?i)(?:s[ea][ea]danc[eo]|sd)[ ._-]*2[._-]?5(?:[^0-9]|$)`)
	otherSD25Variant = regexp.MustCompile(`(?i)flash|fast|mini|turbo|lite|极速|快速`)
	// Read only a single per-video coefficient. Conditional, per-second, and multi-component quotes need a separate profile.
	catalogCountPrice = regexp.MustCompile(`^\s*tier\(\s*"[^"\n]+"\s*,\s*u\(\s*"(videos|video_count|requests)"\s*\)\s*\*\s*(?:([0-9]+(?:\.[0-9]+)?)|\(\s*([0-9]+(?:\.[0-9]+)?)\s*/\s*([0-9]+(?:\.[0-9]+)?)\s*\))\s*\)\s*$`)
	zenVideoTags      = regexp.MustCompile(`(?i)^([0-9]+图[0-9]+音[0-9]+视)/720p/([0-9]+)[-~～]([0-9]+)秒/(?:(?:官方版)?全天(?:打|稳定(?:[0-9]+分钟出片|成功率[0-9]+起步)?)|[0-9]+分钟出片(?:稳定款)?)?$`)
)

func readPublicOfferCatalog(ctx context.Context, url string, target any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Stolas-Catalog/1.0")
	client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if shared := service.GetHttpClient(); shared != nil {
		client.Transport = shared.Transport
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("upstream catalog HTTP %d", resp.StatusCode)
	}
	const maxCatalogSize = 4 << 20
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxCatalogSize+1))
	if err != nil {
		return err
	}
	if len(data) > maxCatalogSize {
		return errors.New("upstream catalog is too large")
	}
	return common.Unmarshal(data, target)
}

// The rate is a suggestion for the public default group. Never round a fractional fen into a cheaper price.
func catalogCostFen(yuan float64) *int {
	f := yuan * 100
	n := math.Round(f)
	if !(n >= 1 && n <= 1000000 && math.Abs(f-n) < 0.00001) {
		return nil
	}
	return common.GetPointer(int(n))
}

type catalogProfile struct {
	Capabilities string
	Min, Max     int
}

// Only suggest templates with matching capability evidence from the same provider. Price is deliberately excluded from the profile.
func (r upstreamOfferRow) offerProfile(key string, exchange, group float64) (catalogProfile, *int) {
	if r.Disabled || !slices.Contains(r.Endpoints, "openai-video") || !slices.Contains(r.Groups, "default") || otherSD25Variant.MatchString(r.Name) {
		return catalogProfile{}, nil
	}
	if key == "ling-light" {
		v := r.Video
		if v == nil || (v.Mode != "per_resolution" && v.Mode != "per_request") || len(v.Rules) != 1 || !strings.EqualFold(v.Rules[0].Resolution, "720p") || v.Min < 1 || v.Max < v.Min || v.Default < v.Min || v.Default > v.Max {
			return catalogProfile{}, nil
		}
		price, _ := strconv.ParseFloat(v.Rules[0].Price, 64)
		discount, _ := strconv.ParseFloat(v.Discount, 64)
		caps, err := common.Marshal(r.Capabilities)
		if err != nil {
			return catalogProfile{}, nil
		}
		return catalogProfile{Capabilities: fmt.Sprintf("720p/%d/%s", v.Default, caps), Min: v.Min, Max: v.Max}, catalogCostFen(price * discount * group)
	}
	m := catalogCountPrice.FindStringSubmatch(r.Expr)
	if m == nil || r.Schema[m[1]].Unit != "count" {
		return catalogProfile{}, nil
	}
	var profile catalogProfile
	switch key {
	case "miliapi":
		caps := r.Capabilities
		resolutions, ok := caps["resolutions"].([]any)
		minSec, _ := caps["min_seconds"].(float64)
		maxSec, _ := caps["max_seconds"].(float64)
		if !ok || len(resolutions) != 1 || resolutions[0] != "720p" || caps["kind"] != "video" || minSec < 1 || maxSec < minSec || minSec != math.Trunc(minSec) || maxSec != math.Trunc(maxSec) {
			return catalogProfile{}, nil
		}
		data, err := common.Marshal(caps)
		if err != nil {
			return catalogProfile{}, nil
		}
		profile = catalogProfile{Capabilities: string(data), Min: int(minSec), Max: int(maxSec)}
	case "zenveo":
		parts := zenVideoTags.FindStringSubmatch(strings.TrimSpace(r.Tags))
		if parts == nil {
			return catalogProfile{}, nil
		}
		minSec, minErr := strconv.Atoi(parts[2])
		maxSec, maxErr := strconv.Atoi(parts[3])
		if minErr != nil || maxErr != nil || minSec < 1 || maxSec < minSec {
			return catalogProfile{}, nil
		}
		profile = catalogProfile{Capabilities: parts[1] + "/720p", Min: minSec, Max: maxSec}
	default:
		return catalogProfile{}, nil
	}
	usd, _ := strconv.ParseFloat(m[2], 64)
	if m[3] != "" {
		num, _ := strconv.ParseFloat(m[3], 64)
		den, _ := strconv.ParseFloat(m[4], 64)
		if den > 0 {
			usd = num / den
		}
	}
	return profile, catalogCostFen(usd * exchange * group)
}

func discoverTaskOffers(ctx context.Context, key string, state taskOfferState) (taskOfferCatalog, error) {
	catalog := taskOfferCatalog{Candidates: []catalogOffer{}, Unmatched: []string{}}
	origin, ok := offerCatalogOrigins[key]
	if !ok {
		return catalog, errors.New("This plugin has no upstream import catalog")
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var listing upstreamPriceCatalog
	if err := readPublicOfferCatalog(ctx, origin+"/api/pricing", &listing); err != nil || !listing.Success || listing.Data == nil {
		return catalog, errors.New("Could not read the upstream price catalog")
	}
	var status struct {
		Success bool `json:"success"`
		Data    struct {
			Rate float64 `json:"usd_exchange_rate"`
		} `json:"data"`
	}
	if key != "ling-light" {
		_ = readPublicOfferCatalog(ctx, origin+"/api/status", &status)
	}
	exchange := 0.0
	if status.Success {
		exchange = status.Data.Rate
	}
	existing := map[string]bool{}
	byName := map[string]upstreamOfferRow{}
	profiles := map[catalogProfile][]string{}
	for _, row := range listing.Data {
		if !sd25CatalogName.MatchString(row.Name) {
			continue
		}
		name := strings.ToLower(row.Name)
		if _, exists := byName[name]; exists {
			return catalog, errors.New("The upstream catalog contains duplicate model IDs")
		}
		byName[name] = row
	}
	for _, offer := range state.Offers {
		names := append(slices.Clone(offer.Aliases), offer.Wire)
		for _, alias := range names {
			existing[strings.ToLower(alias)] = true
		}
		if !offer.Enabled || !offer.CanClone || offer.Template != "" || offer.Resolution != "720p" {
			continue
		}
		specs := state.defaults[offer.Model].VideoSpecs
		index := slices.IndexFunc(specs, func(v jsplugin.VideoSpec) bool { return v.Resolution == offer.Resolution && v.Controls != nil })
		if index < 0 {
			continue
		}
		controls := specs[index].Controls
		for _, alias := range names {
			row, ok := byName[strings.ToLower(alias)]
			if !ok {
				continue
			}
			profile, _ := row.offerProfile(key, exchange, listing.GroupRatios["default"])
			// A provider can narrow even an existing SKU. A clone must still cover the public template.
			if profile.Capabilities != "" && profile.Min <= controls.MinSeconds && profile.Max >= controls.MaxSeconds && !slices.Contains(profiles[profile], offer.Wire) {
				profiles[profile] = append(profiles[profile], offer.Wire)
			}
		}
	}
	for _, row := range listing.Data {
		if existing[strings.ToLower(row.Name)] || row.Disabled || !sd25CatalogName.MatchString(row.Name) || !slices.Contains(row.Endpoints, "openai-video") {
			continue
		}
		profile, cost := row.offerProfile(key, exchange, listing.GroupRatios["default"])
		templates := profiles[profile]
		if len(templates) == 0 || !offerWireName.MatchString(row.Name) || strings.TrimSpace(row.Name) != row.Name {
			catalog.Unmatched = append(catalog.Unmatched, row.Name)
			continue
		}
		slices.Sort(templates)
		details := strings.TrimSpace(row.Description)
		if details == "" {
			details = strings.TrimSpace(row.Tags)
		}
		if v := row.Video; v != nil {
			details = strings.TrimSpace(fmt.Sprintf("720p · %d–%d s  %s", v.Min, v.Max, details))
		}
		item := catalogOffer{Wire: row.Name, Details: details, Templates: templates, CostFen: cost}
		data, err := common.Marshal([]any{item, profile, row.Expr, row.Video, exchange, listing.GroupRatios["default"]})
		if err != nil {
			return catalog, err
		}
		item.Quote = fmt.Sprintf("%x", sha256.Sum256(data))
		catalog.Candidates = append(catalog.Candidates, item)
	}
	slices.SortFunc(catalog.Candidates, func(a, b catalogOffer) int { return strings.Compare(a.Wire, b.Wire) })
	slices.Sort(catalog.Unmatched)
	return catalog, nil
}

func validateCatalogImports(ctx context.Context, key string, state taskOfferState, imports []taskOfferImport) ([]model.TaskOfferEdit, error) {
	catalog, err := discoverTaskOffers(ctx, key, state)
	if err != nil {
		return nil, err
	}
	current := map[string]catalogOffer{}
	for _, row := range catalog.Candidates {
		current[row.Wire] = row
	}
	edits := make([]model.TaskOfferEdit, 0, len(imports))
	for _, entry := range imports {
		row, ok := current[entry.Wire]
		if !ok || entry.Quote != row.Quote || !slices.Contains(row.Templates, entry.Template) || entry.Resolution != "720p" {
			return nil, errors.New("The selected upstream models or prices changed. Refresh the catalog.")
		}
		if _, err := validateTaskOffer(state, entry.TaskOfferEdit, true); err != nil {
			return nil, err
		}
		delete(current, entry.Wire)
		edits = append(edits, entry.TaskOfferEdit)
	}
	return edits, nil
}
