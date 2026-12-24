package service

import (
	"fmt"
	"iter"
	"net/url"
	"strings"

	"github.com/MoeForge/moego/ojson"
	"github.com/QuantumNous/new-api/model"
	"github.com/tidwall/gjson"
)

// OpenAIImagePayload retains the original JSON strings for zero-copy SSE forwarding.
type OpenAIImagePayload struct {
	URL, Base64, RevisedPrompt ojson.Result
}

// OpenAIImageOutput selects one output list for storage, JSON-to-SSE
// forwarding and settlement. Never combine a standard result with its aliases.
func OpenAIImageOutput(body []byte) ojson.Result {
	data := ojson.GetBytesNoCopy(body, "data")
	if data.Exists() {
		return data
	}
	// Keep the enclosing prompt when expanding a grouped result.
	if ojson.GetBytesNoCopy(body, "b64_json").IsArray() || ojson.GetBytesNoCopy(body, "url").IsArray() {
		return ojson.GetBytesNoCopy(body, "@this")
	}
	for _, field := range []string{"images", "image_urls", "image_url"} {
		items := ojson.GetBytesNoCopy(body, field)
		if items.IsArray() || field == "image_url" && items.Get("url").IsArray() {
			return items
		}
	}
	return data
}

// OpenAIImagePayloads accepts the output data member or one completed event.
// Some compatible providers group URL strings and {url: ...} entries in one
// result. Only expand explicit output fields, never arbitrary nested inputs.
func OpenAIImagePayloads(data ojson.Result) iter.Seq[OpenAIImagePayload] {
	return func(yield func(OpenAIImagePayload) bool) {
		if data.IsArray() || data.IsObject() {
			visitOpenAIImageOutput(data, ojson.Result{}, 0, yield)
		}
	}
}

func visitOpenAIImageOutput(item, prompt ojson.Result, depth int, yield func(OpenAIImagePayload) bool) bool {
	if depth > 32 {
		return true
	}
	if item.IsArray() {
		more := true
		item.ForEach(func(_, part ojson.Result) bool {
			if !part.IsArray() {
				more = visitOpenAIImageOutput(part, prompt, depth, yield)
			}
			return more
		})
		return more
	}
	if item.Type == ojson.String {
		return !IsImageResponseURL(item.Str) || yield(OpenAIImagePayload{URL: item, RevisedPrompt: prompt})
	}
	if !item.IsObject() {
		return true
	}
	if revised := item.Get("revised_prompt"); revised.Str != "" {
		prompt = revised
	}
	url, encoded := item.Get("url"), item.Get("b64_json")
	if encoded.IsArray() {
		// Keep the original quoted strings for JSON-to-SSE forwarding.
		// A grouped inline response can also carry URL aliases.
		emitted, more := false, true
		encoded.ForEach(func(_, part ojson.Result) bool {
			if part.Type != ojson.String || part.Str == "" {
				return true
			}
			emitted = true
			more = yield(OpenAIImagePayload{Base64: part, RevisedPrompt: prompt})
			return more
		})
		if emitted {
			return more
		}
	}
	// Grouped URL lists may contain captions, including in {url: ...} entries.
	// Keep the standard data[].url counting rule for ungrouped results.
	if depth > 0 && url.Str != "" && !IsImageResponseURL(url.Str) {
		url = ojson.Result{}
	}
	if url.Str != "" || encoded.Str != "" {
		return yield(OpenAIImagePayload{URL: url, Base64: encoded, RevisedPrompt: prompt})
	}
	if url.IsArray() {
		return visitOpenAIImageOutput(url, prompt, depth+1, yield)
	}
	for _, field := range []string{"image_url", "image_urls", "images"} {
		group := item.Get(field)
		if group.IsArray() || group.IsObject() || group.Str != "" {
			return visitOpenAIImageOutput(group, prompt, depth+1, yield)
		}
	}
	return true
}

type imageResponseProjection struct {
	artifacts    []model.TaskImageArtifact
	allowBareURL bool
}

// ExtractImageResponseArtifacts reads image payloads in the output formats
// served by Images, Gemini, Responses and Chat. It never inspects request/input
// members. Inline sources are transient: callers must remove them before SQL.
// These artifacts are for storage/preview only, never billing quantities.
func ExtractImageResponseArtifacts(body []byte, allowBareURL bool) []model.TaskImageArtifact {
	projection := imageResponseProjection{allowBareURL: allowBareURL}
	if gjson.ValidBytes(body) {
		projection.visit(gjson.ParseBytes(body), "", 0)
	}
	return projection.artifacts
}

// IsImageResponseURL distinguishes bare image links in output arrays from
// text. Fetches still go through the gateway's media request policy.
func IsImageResponseURL(source string) bool {
	if strings.HasPrefix(source, "data:image/") {
		header, payload, ok := strings.Cut(source, ",")
		return ok && strings.HasSuffix(header, ";base64") && payload != ""
	}
	if len(source) > 16384 {
		return false
	}
	u, err := url.Parse(source)
	return err == nil && u.Hostname() != "" && u.User == nil && u.Fragment == "" && (u.Scheme == "https" || u.Scheme == "http")
}

func (p *imageResponseProjection) add(source, mimeType string) {
	source = strings.TrimSpace(source)
	if source == "" || len(p.artifacts) >= 64 || !IsImageResponseURL(source) {
		return
	}
	// A batch can mix formats without any separate mime_type fields.
	if inline, ok := strings.CutPrefix(source, "data:"); ok {
		mimeType, _, _ = strings.Cut(inline, ";")
	}
	if mimeType != "image/jpeg" && mimeType != "image/webp" && mimeType != "image/gif" && mimeType != "image/avif" {
		mimeType = "image/png"
	}
	p.artifacts = append(p.artifacts, model.TaskImageArtifact{Key: fmt.Sprintf("image-%d", len(p.artifacts)+1), MimeType: mimeType, SourceURL: source})
}

func (p *imageResponseProjection) visit(value gjson.Result, parent string, depth int) {
	if depth > 32 || len(p.artifacts) >= 64 {
		return
	}
	if value.IsArray() {
		if parent == "events" {
			p.visitEvents(value, depth)
			return
		}
		// Some providers mix URL strings and objects in the same output array.
		// Keep text, prompts and request images outside the projection.
		bareImages := parent == "image_url" || p.allowBareURL && (parent == "images" || parent == "image_urls" || parent == "data" || parent == "results")
		value.ForEach(func(_, item gjson.Result) bool {
			if bareImages && item.Type == gjson.String {
				p.add(item.String(), "")
			} else {
				p.visit(item, parent, depth+1)
			}
			return len(p.artifacts) < 64
		})
		return
	}
	if !value.IsObject() {
		return
	}
	typ := value.Get("type").String()
	if strings.Contains(typ, "partial_image") || strings.Contains(typ, "delta") {
		return
	}
	// A standard Images response may repeat its output in top-level URL
	// fields. Keep the positions in data, including identical siblings.
	if depth == 0 && p.allowBareURL {
		if data := value.Get("data"); data.IsArray() || data.IsObject() {
			p.visit(data, "data", depth+1)
			if len(p.artifacts) > 0 {
				return
			}
		}
	}
	mimeType := value.Get("mimeType").String()
	if mimeType == "" {
		mimeType = value.Get("mime_type").String()
	}
	if mimeType == "" {
		switch value.Get("output_format").String() {
		case "jpeg", "jpg":
			mimeType = "image/jpeg"
		case "webp":
			mimeType = "image/webp"
		}
	}
	if encoded := value.Get("b64_json"); encoded.IsArray() || encoded.Str != "" {
		if mimeType == "" {
			mimeType = "image/png"
		}
		encoded.ForEach(func(_, part gjson.Result) bool {
			if part.Type == gjson.String && part.Str != "" {
				p.add("data:"+mimeType+";base64,"+part.Str, mimeType)
			}
			return len(p.artifacts) < 64
		})
	} else if encoded := value.Get("bytesBase64Encoded").String(); encoded != "" {
		p.add("data:image/png;base64,"+encoded, "image/png")
	} else if typ == "image_generation_call" && value.Get("result").Type == gjson.String {
		p.add("data:image/png;base64,"+value.Get("result").String(), "image/png")
	} else if source := value.Get("url"); source.Exists() {
		completed := typ == "image_generation.partial_succeeded" || typ == "image_generation.completed" || typ == "image_edit.completed"
		output := parent == "data" || parent == "images" || parent == "image_urls" || parent == "results" || parent == "predictions" || parent == "artifacts"
		canReadURL := parent == "image_url" || completed || p.allowBareURL && output
		if source.IsArray() && (canReadURL || depth == 0 && p.allowBareURL) {
			p.visit(source, "image_url", depth+1)
		} else if canReadURL {
			p.add(source.Str, mimeType)
		}
	}
	if source := value.Get("image"); p.allowBareURL && source.Type == gjson.String {
		p.add(source.String(), mimeType)
	}
	for _, key := range []string{"inlineData", "inline_data"} {
		inline := value.Get(key)
		mime := inline.Get("mimeType").String()
		if mime == "" {
			mime = inline.Get("mime_type").String()
		}
		if strings.HasPrefix(mime, "image/") && inline.Get("data").String() != "" {
			p.add("data:"+mime+";base64,"+inline.Get("data").String(), mime)
		}
	}
	if imageURL := value.Get("image_url"); imageURL.Exists() {
		if imageURL.IsObject() {
			imageURL = imageURL.Get("url")
		}
		if imageURL.IsArray() {
			p.visit(imageURL, "image_url", depth+1)
		} else {
			p.add(imageURL.Str, mimeType)
		}
	}
	for _, key := range []string{"data", "images", "image_urls", "candidates", "content", "parts", "predictions", "choices", "message", "delta", "output", "response", "results", "result", "events", "item", "artifacts"} {
		if key == "data" && depth == 0 && p.allowBareURL {
			continue
		}
		if child := value.Get(key); child.IsObject() || child.IsArray() {
			p.visit(child, key, depth+1)
		}
	}
}

func (p *imageResponseProjection) visitEvents(events gjson.Result, depth int) {
	// Responses may send each output_item.done and then repeat the whole
	// output in response.completed. Prefer the final list in provider order,
	// retaining separate positions even when two images have the same bytes.
	start := len(p.artifacts)
	events.ForEach(func(_, event gjson.Result) bool {
		switch event.Get("type").String() {
		case "response.completed", "response.incomplete":
			final := imageResponseProjection{allowBareURL: p.allowBareURL}
			final.visit(event, "events", depth+1)
			if len(final.artifacts) >= len(p.artifacts)-start {
				p.artifacts = p.artifacts[:start]
				for _, item := range final.artifacts {
					p.add(item.SourceURL, item.MimeType)
				}
			}
		default:
			p.visit(event, "events", depth+1)
		}
		return len(p.artifacts) < 64
	})
}
