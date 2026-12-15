// @begin model-config.js
// JSON-only model data overrides. The driver still owns request building and settlement.
const modelConfigBook = /*@model-config*/{"version":"","tables":{}}/*@end-model-config*/;
const modelConfigTables = [];

function configureModelTable(id, factory, options, validate) {
  const rows = { ...factory };
  const changes = modelConfigBook.tables[id] ?? {};
  const fields = new Set(Object.values(factory).flatMap(row => Object.keys(row)));
  for (const field of options.optional || []) fields.add(field);
  if (options.retire) fields.add("retired");
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) {
      if (options.retire) throw new Error("Retire model configuration instead of deleting its historical profile: " + key);
      delete rows[key];
      continue;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a configuration row: " + key);
    if (options.kind !== "tokenPrices") {
      for (const field of Object.keys(value)) if (!fields.has(field)) throw new Error("Unknown configuration field: " + id + "." + field);
    }
    if (value.retired !== undefined && typeof value.retired !== "boolean") throw new Error("Invalid retirement status: " + key);
    if (validate) validate(value, key, factory[key]);
    rows[key] = value;
  }
  modelConfigTables.push({ id, kind: options.kind, retire: !!options.retire,
    optional: options.optional || [], rows: JSON.parse(JSON.stringify(rows)), changed: Object.keys(changes) });
  return rows;
}

export function listModelConfiguration() { return modelConfigTables; }

function validateConfigRates(value, path) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0 || value > 1000000000) throw new Error("Invalid rate: " + path);
    return;
  }
  if (!value || typeof value !== "object" || !Object.keys(value).length) throw new Error("Missing rate: " + path);
  for (const [key, rate] of Object.entries(value)) validateConfigRates(rate, path + "." + key);
}

function validateConfigBounds(min, max, label, limit = 3600) {
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 0 || min > max || max > limit)
    throw new Error("Invalid limits: " + label);
}

function validateConfigVideoSpec(spec, key, previous) {
  if (!spec || typeof spec !== "object") throw new Error("Missing video capability profile: " + key);
  validateConfigBounds(spec.min, spec.max, key);
  if (spec.min < 1) throw new Error("Video duration must be positive: " + key);
  if (spec.defaultSeconds !== undefined && (!Number.isSafeInteger(spec.defaultSeconds) || spec.defaultSeconds < spec.min || spec.defaultSeconds > spec.max))
    throw new Error("Default duration must be within limits: " + key);
  if (!Array.isArray(spec.media) || spec.media.length !== 3 || spec.media.some(n => !Number.isSafeInteger(n) || n < 0 || n > 128))
    throw new Error("Invalid reference media limits: " + key);
  if (spec.costs) {
    validateConfigRates(spec.costs, key);
    if (Object.keys(spec.costs).some(r => !/^\d+p$|^[1-9]\d*k$/.test(r))) throw new Error("Invalid resolution: " + key);
    if (spec.defaultResolution && !Object.hasOwn(spec.costs, spec.defaultResolution)) throw new Error("Invalid default resolution: " + key);
  }
  if (spec.salePrices) {
    validateConfigRates(spec.salePrices, key);
    if (!spec.costs || Object.keys(spec.salePrices).some(r => !Object.hasOwn(spec.costs, r))) throw new Error("Sale prices must match supported resolutions: " + key);
    for (const [res, sale] of Object.entries(spec.salePrices)) if (sale < spec.costs[res] / 100) throw new Error("Sale price below route cost: " + key + " " + res);
  }
  if (spec.ratios && (!Array.isArray(spec.ratios) || !spec.ratios.length)) throw new Error("Missing aspect ratios: " + key);
  if (spec.secondPrices) validateConfigRates(spec.secondPrices, key);
  if (spec.perVideo !== undefined) validateConfigRates(spec.perVideo, key);
  if (previous && (spec.family !== previous.family || !!spec.perSecond !== !!previous.perSecond || !!spec.secondPrices !== !!previous.secondPrices))
    throw new Error("Use a new model ID when changing its protocol or billing unit: " + key);
}
// @end model-config.js
// LecAPI public media catalog and pricing snapshot: 2026-12-02.
// Sources: https://api.lecapi.net/api/media-models/catalog, /api/pricing, and authenticated /v1/models.
// Catalog version: sha256:c67c74cc24f52e622e51e4f2d926627d7962bf7dc74fe418fb5f32e61c5898e2.
// Pricing version: a42d372ccf0b5dd13ecf71203521f9d2.
// New routes were cross-checked against public pricing and the authenticated /v1/models list.
// The catalog determines media kinds; this plugin serves only image and video generation.
// Standalone model pricing: published CNY price +20%, with a temporary ¥0.50 per-request markup cap.
// Seedance pools publish their own platform prices for the 1:1 CNY setup.
// Retired profiles remain readable for historical tasks but cannot accept new submissions.
// TinySnow Image 2 follows its Base64-only docs rather than the url capability.
// Missing or unverifiable prices remain unconfigured.
const MODELS = {
  "lec-ac-magi-2": {
    kind: "video", name: "MAGI-2（AC）", icon: "SandAI.Color",
    tags: ["image", "video", "audio", "per_request"],
    max_reference_total: 20,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 5000 },
      duration: { type: "integer", required: true, default: 5, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "1080p", values: ["1080p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "1080p": 3.5 } },
  },
  "lec-ap-magi-2-12s": {
    kind: "video", name: "MAGI-2 12s（AP）", icon: "SandAI.Color",
    tags: ["image", "video", "audio", "per_request"],
    face_policy: "supported",
    max_reference_total: 20,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", default: 5, min: 4, max: 12, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "1080p", values: ["1080p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "1080p": 1.3 } },
  },
  "lec-ap-seedance-2-5-wj": {
    kind: "video", name: "Seedance 2.5（AP）", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_request"],
    face_policy: "supported",
    max_reference_total: 50,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", default: 5, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 3.5 } },
  },
  "lec-hc-seedance-2-5-720p": {
    kind: "video", name: "Seedance 2.5 301010（HC）", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_request"],
    face_policy: "native",
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 2.8 } },
  },
  "lec-hn-wan-3-0-lm": {
    kind: "video", name: "Wan 3.0（HN）", icon: "Wan.Color",
    tags: ["image", "audio", "per_request"],
    face_policy: "supported",
    max_reference_total: 15,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", default: 5, min: 5, max: 20, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "480p": 1.5 } },
  },
  "lec-io-seedance-2-5": {
    kind: "video", name: "Seedance 2.5（IO）", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_request"],
    max_reference_total: 50,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", default: 5, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 3.5 } },
  },
  "lec-mf-seedance-2-5-mt": {
    kind: "video", name: "Seedance 2.5 MT（MF）", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_request"],
    face_policy: "native",
    max_reference_total: 30,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 4.5 } },
  },
  "lec-mw-wan-3-0-deal": {
    kind: "video", name: "Wan 3.0（MW）", icon: "Wan.Color",
    tags: ["image", "video", "audio", "per_request"],
    max_reference_total: 20,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 5000 },
      duration: { type: "integer", default: 5, min: 5, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "4:3", "3:4", "1:1"] },
      resolution: { type: "enum", default: "480p", values: ["480p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"] } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["http", "https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["http", "https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "480p": 1.3 } },
  },
  "lec-tt-gemini-omni-1-2-flash": {
    kind: "video", name: "Gemini Omni 1.2 Flash（TT）", icon: "Gemini.Color",
    tags: ["image", "per_request"],
    max_reference_total: 7,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", default: 5, min: 3, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 7, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 1.5 } },
  },
  "lec-vg-sd-2-0-mini-cc": {
    kind: "video", name: "Seedance 2.0 Mini CC（VG）", icon: "Doubao.Color",
    tags: ["image", "audio", "per_request"],
    max_reference_total: 12,
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["http", "https"], allow_data_url: true } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"], allow_data_url: true } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 0.8 } },
  },
  "lec-vg-sd-2-5-max": {
    kind: "video", name: "Seedance 2.5 Max（VG）", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_request"],
    max_reference_total: 50,
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 30, min: 30, max: 30, values: [30] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["http", "https"], allow_data_url: true } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"], allow_data_url: true } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 4.5 } },
  },
  "lec-vp-seedance-2-5-n": {
    kind: "video", name: "Seedance 2.5 N（VP）", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_request"],
    face_policy: "supported",
    max_reference_total: 50,
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 5, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p", "480p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"], mime_types: ["image/png", "image/jpeg", "image/webp"], max_bytes: 20971520 } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"], mime_types: ["video/mp4", "video/webm", "video/quicktime"], max_bytes: 20971520 } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"], mime_types: ["audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav"], max_bytes: 20971520 } },
    },
    billing: { billing_unit: "request", resolution_prices: { "480p": 3.5, "720p": 4.2 } },
  },
  "lec-zv-seedance-2-5": {
    kind: "video", name: "Seedance 2.5（ZV）", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_request"],
    max_reference_total: 50,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 20000 },
      duration: { type: "integer", default: 5, min: 5, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 4 } },
  },
  "lec-qora-seedance-2-5-flash": {
    kind: "video",
    name: "Seedance 2.5 Flash 官渠（QR）",
    icon: "Doubao.Color",
    tags: ["image", "audio", "per_second"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 5000 },
      duration: { type: "integer", default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "1080p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    max_reference_total: 15,
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.12, "1080p": 0.15 } },
  },
  "lec-vg-seedance-2-5-flash-eco": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 Flash 经济版（VG）",
    icon: "Doubao.Color",
    tags: ["image", "audio", "video", "per_second"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "21:9", values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
      resolution: { type: "enum", default: "720p", values: ["720p", "480p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"], allow_data_url: true } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["http", "https"], allow_data_url: true } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.13, "720p": 0.18 } },
  },
  "lec-mg-magi-2": {
    retired: true,
    kind: "video",
    name: "MAGI-2（MG）",
    icon: "Magi-2",
    tags: ["image", "video", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 20000 },
      duration: { type: "integer", required: true, default: 5, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "21:9", values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "1080p", values: ["1080p"] },
    },
    audiovisual_requires_image: true,
    billing: { billing_unit: "request", price_per_request: 3.5 },
  },
  "lec-seedance-2-0-full-933-720p": {
    kind: "video",
    name: "Seedance 2.0 满血 933（HN）",
    icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", price_per_request: 5.2 },
  },
  "lec-s9-image-2": {
    kind: "image",
    name: "Image 2（S9）",
    icon: "OpenAI",
    tags: ["image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      images: { type: "array", constraints: { url_schemes: ["https"], allow_data_url: true } },
      n: { type: "integer", default: 1, min: 1, max: 10 },
      aspect_ratio: { type: "enum", default: "1:1", values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] },
      resolution: { type: "enum", default: "1K", values: ["1K", "2K", "4K", "auto"] },
      quality: { type: "enum", default: "auto", values: ["auto", "low", "medium", "high"] },
    },
    billing: { billing_unit: "request", price_per_image: 0.03 },
  },
  "lec-s9-image-2-5": {
    kind: "image",
    name: "Image 2.5（S9）",
    icon: "OpenAI",
    tags: ["image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      images: { type: "array", constraints: { url_schemes: ["https"], allow_data_url: true } },
      n: { type: "integer", default: 1, min: 1, max: 10 },
      aspect_ratio: { type: "enum", default: "1:1", values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] },
      resolution: { type: "enum", default: "1K", values: ["1K", "2K", "4K", "auto"] },
      quality: { type: "enum", default: "auto", values: ["auto", "low", "medium", "high"] },
    },
    billing: { billing_unit: "request", price_per_image: 0.03 },
  },
  "lec-ap-seedance-2-0-ot": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 官转（AP）",
    icon: "Doubao.Color",
    tags: ["per_token"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "21:9", "4:3", "3:4"] },
      resolution: { type: "enum", required: true, default: "720p", values: ["720p", "1080p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      first_frame: { type: "string", constraints: { url_schemes: ["https"] } },
      last_frame: { type: "string", constraints: { url_schemes: ["https"] } },
    },
    billing: {
      billing_unit: "million_tokens",
      tokens_per_second: { "720p": 21600, "1080p": 48600 },
      token_prices_per_million: { "720p": { without_video: 24.288, with_video: 14.784 }, "1080p": { without_video: 26.928, with_video: 16.368 } },
    },
  },
  "lec-ap-seedance-2-0-ot-fast": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 Fast 官转（AP）",
    icon: "Doubao.Color",
    tags: ["per_token"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "21:9", "4:3", "3:4"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      first_frame: { type: "string", constraints: { url_schemes: ["https"] } },
      last_frame: { type: "string", constraints: { url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: {
      billing_unit: "million_tokens",
      tokens_per_second: { "720p": 21600 },
      token_prices_per_million: { "720p": { without_video: 19.536, with_video: 11.616 } },
    },
  },
  "lec-ap-seedance-2-0-ot-mini": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 Mini 官转（AP）",
    icon: "Doubao.Color",
    tags: ["per_token"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "21:9", "4:3", "3:4"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      first_frame: { type: "string", constraints: { url_schemes: ["https"] } },
      last_frame: { type: "string", constraints: { url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: {
      billing_unit: "million_tokens",
      tokens_per_second: { "720p": 21600 },
      token_prices_per_million: { "720p": { without_video: 12.144, with_video: 7.392 } },
    },
  },
  "lec-ap-seedance-2-5-ot": {
    kind: "video",
    name: "Seedance 2.5 官转（AP）",
    icon: "Doubao.Color",
    tags: ["per_token"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "21:9", "4:3", "3:4", "adaptive"] },
      resolution: { type: "enum", required: true, default: "720p", values: ["720p", "1080p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      first_frame: { type: "string", constraints: { url_schemes: ["https"] } },
      last_frame: { type: "string", constraints: { url_schemes: ["https"] } },
      omni_reference_task_type: { type: "enum", default: "auto", values: ["auto", "reference", "edit", "extend"] },
      draft: { type: "boolean" },
      draft_task_id: { type: "string" },
    },
    billing: {
      billing_unit: "million_tokens",
      tokens_per_second: { "720p": 21600, "1080p": 48600 },
      token_prices_per_million: { "720p": { without_video: 36.96, with_video: 22.176 }, "1080p": { without_video: 40.656, with_video: 24.288 } },
    },
  },
  "lec-vp-seedance-2-5-fp": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 FP（VP）",
    icon: "Doubao.Color",
    tags: ["full", "multi", "image", "video", "audio", "supported", "per_second"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "21:9", "3:4", "4:3"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p", "1080p"] },
      images: {
        type: "array",
        constraints: { max_items: 30, url_schemes: ["https"], mime_types: ["image/png", "image/jpeg", "image/webp"], max_bytes: 20971520 },
      },
      videos: {
        type: "array",
        constraints: { max_items: 10, url_schemes: ["https"], mime_types: ["video/mp4", "video/webm", "video/quicktime"], max_bytes: 20971520 },
      },
      audios: {
        type: "array",
        constraints: {
          max_items: 10,
          url_schemes: ["https"],
          mime_types: ["audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav"],
          max_bytes: 20971520,
        },
      },
    },
    billing: { billing_unit: "second", equivalent_second_price: 0.3, resolution_prices: { "480p": 0.3, "720p": 0.35, "1080p": 1.05 } },
  },
  "lec-md-seedance-2-0-fast-900-720p": {
    // Still catalogued, but absent from the pricing and authenticated model lists.
    retired: true,
    kind: "video",
    name: "Seedance 2.0 Fast 900（MD）",
    icon: "Doubao.Color",
    tags: ["fast", "900", "720p", "image", "supported", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 15, values: [5, 10, 15], min: 5, max: 15 },
      aspect_ratio: { type: "enum", required: true, default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"], allow_data_url: true } },
      process_face: { type: "boolean" },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", price_per_request: 2 },
  },
  "lec-vg-seedance-2-0-fast-cc": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 Fast（VG）",
    icon: "Doubao.Color",
    tags: ["fast", "720p", "image", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "21:9", "4:3", "1:1", "3:4"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["http", "https"], allow_data_url: true } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"], allow_data_url: true } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", price_per_request: 1.3 },
  },
  "lec-vg-seedance-2-5-op": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 OP（VG）",
    icon: "Doubao.Color",
    tags: ["full", "301010", "720p", "image", "video", "audio", "native", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 5, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "21:9"] },
      images: { type: "array", required: true, constraints: { min_items: 1, max_items: 30, url_schemes: ["http", "https"], allow_data_url: true } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"], allow_data_url: true } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"], allow_data_url: true, allow_data_url: true } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 4.2 } },
  },
  "lec-ny-seedance-2-5": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5（NY）",
    icon: "Doubao.Color",
    tags: ["720p", "image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 4.2 } },
  },
  "lec-md-seedance-2-5-900-720p": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 900（MD）",
    icon: "Video.Color",
    tags: ["full", "900", "720p", "image", "supported", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 30, values: [5, 10, 15, 30], min: 5, max: 30 },
      aspect_ratio: { type: "enum", required: true, default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"], allow_data_url: true } },
      process_face: { type: "boolean" },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", price_per_request: 5 },
  },
  "lec-rs-seedance-2-0-fast": {
    kind: "video", name: "Seedance 2.0 Fast（RS）", icon: "Doubao.Color",
    tags: ["image", "per_request"],
    face_policy: "supported",
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 10, values: [5, 10, 15], min: 5, max: 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["http", "https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 1 } },
  },
  "lec-mj-seedance-2-5-fd-720p": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5（MJ）",
    icon: "Doubao.Color",
    tags: ["full", "720p", "image", "audio", "native", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 15, values: [5, 8, 10, 12, 15, 18, 20, 25, 30], min: 5, max: 30 },
      aspect_ratio: { type: "enum", required: true, default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 0, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", price_per_request: 5.5, resolution_prices: { "720p": 5.5 } },
  },
  "lec-vg-seedance-2-5-vg-720p": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 VG（VG）",
    icon: "Doubao.Color",
    tags: ["full", "3010", "720p", "image", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["http", "https"], allow_data_url: true, allow_files: true } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"], allow_data_url: true, allow_files: true } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", price_per_request: 5, resolution_prices: { "720p": 5 } },
  },
  "lec-zy-seedance-2-5-discount2": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 二号（ZY）",
    icon: "Doubao.Color",
    tags: ["720p", "per_request", "image"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 30, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 0, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", price_per_request: 4.5, resolution_prices: { "720p": 4.5 } },
  },
  "lec-zy-seedance-2-5-discount": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 一号（ZY）",
    icon: "Doubao.Color",
    tags: ["720p", "per_request", "image"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 30, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 0, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", price_per_request: 5.5, resolution_prices: { "720p": 5.5 } },
  },
  "lec-mf-seedance-2-5-x": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 X（MF）",
    icon: "Doubao.Color",
    tags: ["x", "per_request", "480p", "720p", "native", "image", "video", "audio"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4"] },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 5, resolution_prices: { "480p": 5, "720p": 5 } },
  },
  "lec-haya-seedance-2-5-m": {
    kind: "video",
    name: "Seedance 2.5 M（HAYA）",
    icon: "Doubao.Color",
    tags: ["M", "multi", "image", "audio", "supported", "per_second"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 5000 },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: {
        type: "array",
        constraints: {
          max_items: 30,
          url_schemes: ["https"],
          allow_data_url: true,
          mime_types: ["image/png", "image/jpeg", "image/webp", "image/gif"],
          max_bytes: 20971520,
          allow_files: true,
        },
      },
      audios: {
        type: "array",
        constraints: {
          max_items: 10,
          url_schemes: ["https"],
          allow_data_url: true,
          mime_types: ["audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav"],
          max_bytes: 20971520,
          allow_files: true,
        },
      },
    },
    billing: { billing_unit: "second", equivalent_second_price: 0.35, resolution_prices: { "720p": 0.35 } },
  },
  "lec-haya-seedance-2-5-flash": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 Flash（HAYA）",
    icon: "Doubao.Color",
    tags: ["Flash", "multi", "image", "video", "audio", "supported", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: {
        type: "array",
        constraints: {
          max_items: 10,
          url_schemes: ["https"],
          allow_data_url: true,
          mime_types: ["image/png", "image/jpeg", "image/webp", "image/gif"],
          max_bytes: 20971520,
          allow_files: true,
        },
      },
      videos: {
        type: "array",
        constraints: {
          max_items: 5,
          url_schemes: ["https"],
          allow_data_url: true,
          mime_types: ["video/mp4", "video/webm", "video/quicktime"],
          max_bytes: 20971520,
          allow_files: true,
        },
      },
      audios: {
        type: "array",
        constraints: {
          max_items: 5,
          url_schemes: ["https"],
          allow_data_url: true,
          mime_types: ["audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav"],
          max_bytes: 20971520,
          allow_files: true,
        },
      },
    },
    billing: { billing_unit: "request", price_per_request: 3.5, resolution_prices: { "480p": 3.5, "720p": 4.5 } },
  },
  "lec-59-seedance-2-5-flash": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 Flash 1055（59）",
    icon: "Doubao.Color",
    tags: ["flash", "1055", "multi", "image", "video", "audio", "native", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 5000 },
      duration: { type: "integer", required: true, default: 5, min: 5, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", required: true, constraints: { min_items: 1, max_items: 10, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 3, resolution_prices: { "480p": 3, "720p": 4 } },
  },
  "lec-59-seedance-2-0-mini": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 Mini 933（59）",
    icon: "Doubao.Color",
    tags: ["mini", "933", "multi", "image", "video", "audio", "native", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 8000 },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 15, step: 1, values: [4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", required: true, constraints: { min_items: 1, max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 0.9, resolution_prices: { "480p": 0.9, "720p": 1.2 } },
  },
  "lec-59-seedance-2-0-full": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 满血 933（59）",
    icon: "Doubao.Color",
    tags: ["full", "933", "720p", "image", "video", "audio", "native", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 8000 },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 15, step: 1, values: [4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", required: true, constraints: { min_items: 1, max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", price_per_request: 3.3, resolution_prices: { "720p": 3.3 } },
  },
  "lec-59-seedance-2-0-fast": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 Fast 933（59）",
    icon: "Doubao.Color",
    tags: ["fast", "933", "multi", "image", "video", "audio", "native", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 8000 },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 15, step: 1, values: [4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", required: true, constraints: { min_items: 1, max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 1.3, resolution_prices: { "480p": 1.3, "720p": 1.8 } },
  },
  "lec-hc-seedance-2-5-3010": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 3010（HC）",
    icon: "Doubao.Color",
    tags: ["3010", "multi", "per_request", "native", "image", "audio"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 5000 },
      duration: { type: "integer", required: true, default: 5, min: 4, max: 30, step: 1 },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p"] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 6, resolution_prices: { "480p": 4, "720p": 6 } },
  },
  "lec-jl-seedance-2-0-fast-auto": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 Fast 933（JL）",
    icon: "Doubao.Color",
    tags: ["933", "per_request", "native", "image", "video", "audio"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 4, max: 15, step: 1 },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p"] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", required: true, constraints: { min_items: 1, max_items: 9 } },
      videos: { type: "array", constraints: { max_items: 3 } },
      audios: { type: "array", constraints: { max_items: 3 } },
    },
    billing: { billing_unit: "request", price_per_request: 2, resolution_prices: { "480p": 1.5, "720p": 2 } },
  },
  "lec-jl-seedance-2-0-full": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 满血 933（JL）",
    icon: "Doubao.Color",
    tags: ["933", "per_request", "native", "image", "video", "audio"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 8000 },
      duration: { type: "integer", required: true, default: 5, min: 4, max: 15, step: 1 },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p"] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", required: true, constraints: { min_items: 1, max_items: 9 } },
      videos: { type: "array", constraints: { max_items: 3 } },
      audios: { type: "array", constraints: { max_items: 3 } },
    },
    billing: { billing_unit: "request", price_per_request: 3, resolution_prices: { "480p": 2, "720p": 3 } },
  },
  "lec-mf-seedance-2-5-t1": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 T1（MF）",
    icon: "Doubao.Color",
    tags: ["t1", "per_request", "480p", "720p", "native", "image", "video", "audio"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 5000 },
      duration: { type: "integer", default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4"] },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 7.5, resolution_prices: { "480p": 4.5, "720p": 7.5 } },
  },
  "lec-mg-seedance-2-5": {
    kind: "video",
    name: "Seedance 2.5（MG）",
    face_policy: "native",
    icon: "Doubao.Color",
    tags: ["720p", "image", "video", "audio", "native", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 5, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", price_per_request: 3.5, resolution_prices: { "720p": 3.5 } },
  },
  "lec-ty-seedance-2-5-1050-flxd": {
    kind: "video",
    name: "Seedance 2.5 1050 FLXD（TY）",
    face_policy: "native",
    icon: "Doubao.Color",
    tags: ["full", "1050", "multi", "image", "audio", "native", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 5, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", required: true, constraints: { min_items: 1, max_items: 10, url_schemes: ["http", "https"] } },
      videos: { type: "array", constraints: { max_items: 0, url_schemes: ["http", "https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["http", "https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 4, resolution_prices: { "480p": 4, "720p": 6 } },
  },
  "lec-ty-seedream-5-5": {
    kind: "image",
    name: "Seedream 5.5（TY）",
    icon: "Doubao.Color",
    tags: ["image", "aspect_ratio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      resolution: { type: "enum", default: "1K", values: ["1K", "2K"] },
      aspect_ratio: { type: "enum", default: "1:1", values: ["16:9", "9:16", "1:1", "4:3", "3:4"] },
      images: { type: "array", constraints: { max_items: 8, url_schemes: ["http", "https"] } },
    },
    billing: { billing_unit: "request", price: 0.13 },
  },
  "lec-vw-seedance-2-0-fast": {
    kind: "video", name: "Seedance 2.0 Fast（VW）", icon: "Doubao.Color",
    tags: ["image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 15, min: 15, max: 15, values: [15] },
      aspect_ratio: { type: "enum", default: "auto", values: ["auto", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", required: true, constraints: { min_items: 1, max_items: 9, url_schemes: ["https"], max_bytes: 15728640 } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 0.9 } },
  },
  "lec-ac-image-2-5-flare": {
    kind: "image",
    name: "Image 2.5 Flare（AC）",
    icon: "OpenAI",
    tags: ["image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 32000 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] },
      resolution: { type: "enum", default: "1K", values: ["1K", "2K", "4K"] },
      output_format: { type: "enum", default: "jpeg", values: ["jpeg", "png"] },
      response_format: { type: "enum", default: "url", values: ["url", "b64_json"] },
      images: {
        type: "array",
        constraints: {
          max_items: 9,
          url_schemes: ["https"],
          allow_data_url: true,
          mime_types: ["image/png", "image/jpeg", "image/webp"],
          max_bytes: 52428799,
          allow_files: true,
        },
      },
    },
    billing: { billing_unit: "request", resolution_prices: { "1K": 0.05, "2K": 0.1, "4K": 0.1 }, price_per_request: 0.05 },
  },
  "lec-ac-image-2-5-sunburst": {
    kind: "image",
    name: "Image 2.5 Sunburst（AC）",
    icon: "OpenAI",
    tags: ["image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 32000 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] },
      resolution: { type: "enum", default: "1K", values: ["1K", "2K", "4K"] },
      output_format: { type: "enum", default: "jpeg", values: ["jpeg", "png"] },
      response_format: { type: "enum", default: "url", values: ["url", "b64_json"] },
      images: {
        type: "array",
        constraints: {
          max_items: 9,
          url_schemes: ["https"],
          allow_data_url: true,
          mime_types: ["image/png", "image/jpeg", "image/webp"],
          max_bytes: 52428799,
          allow_files: true,
        },
      },
    },
    billing: { billing_unit: "request", resolution_prices: { "1K": 0.05, "2K": 0.1, "4K": 0.1 }, price_per_request: 0.05 },
  },
  "lec-ac-seedance-2-0-fast-2-720p": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 Fast 933（AC）",
    icon: "Doubao.Color",
    tags: ["fast", "933", "720p", "image", "video", "audio", "supported", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      aspect_ratio: { type: "string", default: "16:9" },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      duration: { type: "integer", default: 15, values: [15], min: 1, max: 3600 },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request" },
  },
  "lec-h3video-2k": {
    retired: true,
    kind: "video",
    name: "MiniMax-H3-2K",
    icon: "Minimax.Color",
    tags: ["full", "1440p", "image", "supported", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"], allow_data_url: true, allow_files: true } },
      duration: { type: "integer", default: 15, values: [15], min: 1, max: 3600 },
      resolution: { type: "enum", default: "1440p", values: ["1440p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "1440p": 2.5 }, price_per_request: 2.5 },
  },
  "lec-ac-image-2": {
    kind: "image",
    name: "Image 2（AC）",
    icon: "OpenAI",
    tags: ["image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      aspect_ratio: { type: "enum", default: "16:9", values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] },
      resolution: { type: "enum", default: "1K", values: ["1K", "2K", "4K"] },
      output_format: { type: "enum", default: "jpeg", values: ["jpeg", "png"] },
      images: {
        type: "array",
        constraints: {
          max_items: 9,
          url_schemes: ["https"],
          allow_data_url: true,
          mime_types: ["image/png", "image/jpeg", "image/webp"],
          max_bytes: 52428799,
          allow_files: true,
        },
      },
    },
    billing: { billing_unit: "request", resolution_prices: { "1K": 0.08, "2K": 0.08, "4K": 0.08 }, price_per_request: 0.08 },
  },
  "lec-aj-wan-3-0": {
    kind: "video",
    bill_reference_videos: true,
    name: "Wan 3.0（AJ）",
    icon: "AlibabaCloud.Color",
    tags: ["fast", "multi", "image", "video", "audio", "per_second"],
    parameters: {
      prompt: { type: "string" },
      duration: { type: "integer", default: 5, min: 2, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "adaptive", values: ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16"] },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p", "1080p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "1080p": 0.61, "480p": 0.18, "720p": 0.32 }, equivalent_second_price: 0.32 },
  },
  "lec-aj-wan-3-0-prime": {
    kind: "video",
    bill_reference_videos: true,
    name: "Wan 3.0 Prime（AJ）",
    icon: "AlibabaCloud.Color",
    tags: ["full", "multi", "image", "video", "audio", "per_second"],
    parameters: {
      prompt: { type: "string" },
      duration: { type: "integer", default: 5, min: 2, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "adaptive", values: ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16"] },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p", "1080p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "1080p": 0.98, "480p": 0.25, "720p": 0.5 }, equivalent_second_price: 0.5 },
  },
  "lec-am-wan-3-0": {
    retired: true,
    kind: "video",
    name: "Wan 3.0（AM）",
    icon: "AlibabaCloud.Color",
    tags: ["1080p", "image", "video", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 30, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["adaptive", "16:9", "9:16", "1:1", "3:4", "4:3"] },
      audio: { type: "boolean", default: true },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
      documents: { type: "array", constraints: { max_items: 1, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "1080p", values: ["1080p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "1080p": 2 }, price_per_request: 2 },
    max_reference_total: 20,
  },
  "lec-ap-muse-video-720-10s": {
    kind: "video",
    name: "Muse Video（AP）",
    icon: "Video",
    tags: ["per_second", "720p", "image"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", required: true, default: 10, values: [10, 20, 30, 40, 50, 60], min: 10, max: 60 },
      aspect_ratio: { type: "enum", required: true, default: "16:9", values: ["1:1", "16:9", "9:16"] },
      images: { type: "array", constraints: { max_items: 4, url_schemes: ["https"] } },
      first_frame: { type: "string", constraints: { url_schemes: ["https"] } },
      last_frame: { type: "string", constraints: { url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 0, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 0, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "second", resolution_prices: { "720p": 0.05 }, equivalent_second_price: 0.05 },
  },
  "lec-ap-seedance-2-0": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0（AP）",
    icon: "Doubao.Color",
    tags: ["per_request", "480p", "image", "audio", "supported"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 5, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "480p", values: ["480p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "480p": 1.3 }, price_per_request: 1.3 },
  },
  "lec-ap-seedance-2-5-yz": {
    kind: "video",
    name: "Seedance 2.5（AP）",
    icon: "Doubao.Color",
    tags: ["per_second"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "4:5", "5:4", "21:9", "9:21"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p", "1080p"] },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "1080p": 1.75, "480p": 0.32, "720p": 0.45 }, equivalent_second_price: 0.32 },
  },
  "lec-haya-seedance-2-0-vc-720p": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 VC（HAYA）",
    icon: "Doubao.Color",
    tags: ["full", "720p", "image", "video", "audio", "native", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "4:3", "3:4", "1:1"] },
      images: {
        type: "array",
        constraints: {
          max_items: 9,
          url_schemes: ["https"],
          allow_data_url: true,
          mime_types: ["image/png", "image/jpeg", "image/webp", "image/gif"],
          max_bytes: 20971520,
          allow_files: true,
        },
      },
      videos: {
        type: "array",
        constraints: {
          max_items: 3,
          url_schemes: ["https"],
          allow_data_url: true,
          mime_types: ["video/mp4", "video/webm", "video/quicktime"],
          max_bytes: 20971520,
          allow_files: true,
        },
      },
      audios: {
        type: "array",
        constraints: {
          max_items: 3,
          url_schemes: ["https"],
          allow_data_url: true,
          mime_types: ["audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav"],
          max_bytes: 20971520,
          allow_files: true,
        },
      },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 2.5 }, price_per_request: 2.5 },
  },
  "lec-haya-seedance-2-0-xg-720": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 满血 XG（HAYA）",
    icon: "Doubao.Color",
    tags: ["full", "XG", "720p", "image", "audio", "supported", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 5, max: 15, step: 1 },
      aspect_ratio: { type: "string", default: "16:9" },
      images: {
        type: "array",
        constraints: {
          max_items: 9,
          url_schemes: ["https"],
          allow_data_url: true,
          mime_types: ["image/png", "image/jpeg", "image/webp", "image/gif"],
          max_bytes: 20971520,
          allow_files: true,
        },
      },
      audios: {
        type: "array",
        constraints: {
          max_items: 3,
          url_schemes: ["https"],
          allow_data_url: true,
          mime_types: ["audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav"],
          max_bytes: 20971520,
          allow_files: true,
        },
      },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 3.5 }, price_per_request: 3.5 },
  },
  "lec-jl-wan-3-0-1055-720p": {
    retired: true,
    kind: "video",
    name: "Wan 3.0 1055（JL）",
    icon: "AlibabaCloud.Color",
    tags: ["full", "1055", "720p", "image", "video", "audio", "native", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 5, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"] } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["http", "https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["http", "https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 4 }, price_per_request: 4 },
  },
  "lec-jm-seedance-2-5": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5（JM）",
    icon: "Doubao.Color",
    tags: ["per_second", "supported", "image", "audio"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 4, max: 30, step: 1 },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p"] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.22, "720p": 0.3 }, equivalent_second_price: 0.3 },
  },
  "lec-jm-seedance-2-5-flash": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 Flash（JM）",
    icon: "Doubao.Color",
    tags: ["flash", "per_second", "supported", "image", "audio"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 4, max: 30, step: 1 },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p"] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.15, "720p": 0.2 }, equivalent_second_price: 0.2 },
  },
  "lec-mf-gemini-omni-1-2-flash": {
    kind: "video",
    name: "Gemini Omni 1.2 Flash（MF）",
    icon: "Gemini.Color",
    tags: ["flash", "per_request", "multi", "image", "video"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 3, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4"] },
      resolution: { type: "enum", default: "720p", values: ["360p", "720p", "1080p", "4k"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "1080p": 1.5, "360p": 1.5, "4k": 1.5, "720p": 1.5 }, price_per_request: 1.5 },
  },
  "lec-mf-seedance-2-5-30ref": {
    kind: "video",
    name: "Seedance 2.5 30参（MF）",
    face_policy: "native",
    icon: "Doubao.Color",
    tags: ["30-ref", "per_request", "720p", "image", "video", "audio", "native"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 5 }, price_per_request: 5 },
    max_reference_total: 30,
    max_reference_video_seconds: 15,
  },
  "lec-mf-video-upscale": {
    kind: "video",
    name: "火山-视频超分（MF）",
    icon: "Doubao.Color",
    tags: ["per_second", "multi", "video"],
    parameters: {
      tier: { type: "enum", default: "fast", values: ["fast", "standard", "professional", "generative"] },
      resolution: { type: "enum", default: "720p", values: ["720p", "1080p", "2k", "4k", "6k", "8k"] },
      fps: { type: "enum", default: 30, values: [30, 60, 120] },
      videos: { type: "array", required: true, constraints: { min_items: 1, max_items: 1, url_schemes: ["http", "https"] } },
    },
    billing: {
      billing_unit: "second",
      upscale_prices: {
        fast: {
          "720p": { 30: 0.0052, 60: 0.0104, 120: 0.0208 },
          "1080p": { 30: 0.0104, 60: 0.0208, 120: 0.0415 },
          "2k": { 30: 0.0208, 60: 0.0415, 120: 0.083 },
          "4k": { 30: 0.0415, 60: 0.083, 120: 0.166 },
        },
        standard: {
          "720p": { 30: 0.0181, 60: 0.0362, 120: 0.0723 },
          "1080p": { 30: 0.0362, 60: 0.0723, 120: 0.1445 },
          "2k": { 30: 0.0723, 60: 0.1445, 120: 0.2889 },
          "4k": { 30: 0.1445, 60: 0.2889, 120: 0.5778 },
          "6k": { 30: 0.2889, 60: 0.5778, 120: 1.1556 },
          "8k": { 30: 0.5778, 60: 1.1556, 120: 2.3112 },
        },
        professional: {
          "720p": { 30: 0.1598, 60: 0.3195, 120: 0.6389 },
          "1080p": { 30: 0.3195, 60: 0.6389, 120: 1.2778 },
          "2k": { 30: 0.6389, 60: 1.2778, 120: 2.5556 },
          "4k": { 30: 1.2778, 60: 2.5556, 120: 5.1112 },
          "6k": { 30: 2.5556, 60: 5.1112, 120: 10.2223 },
          "8k": { 30: 5.1112, 60: 10.2223, 120: 20.4445 },
        },
        generative: {
          "720p": { 30: 0.0556, 60: 0.1112, 120: 0.2223 },
          "1080p": { 30: 0.1112, 60: 0.2223, 120: 0.4445 },
          "2k": { 30: 0.2223, 60: 0.4445, 120: 0.8889 },
          "4k": { 30: 0.4445, 60: 0.8889, 120: 1.7778 },
        },
      },
    },
    source_duration: true,
  },
  "lec-mg-seedance-2-5-6": {
    kind: "video",
    name: "Seedance 2.5 六号（MG）",
    icon: "Doubao.Color",
    tags: ["multi", "image", "video", "audio", "per_second"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 20000 },
      duration: { type: "integer", required: true, default: 5, min: 5, max: 30, step: 1 },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p"] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.3, "720p": 0.37 }, equivalent_second_price: 0.37 },
  },
  "lec-mm-seedance-2-5": {
    kind: "video",
    name: "Seedance 2.5（MM）",
    icon: "Doubao.Color",
    tags: ["30-ref", "per_request", "720p", "image", "video", "audio"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["auto", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 5 }, price_per_request: 5 },
    max_reference_total: 50,
  },
  "lec-mm-seedance-2-5-full": {
    kind: "video",
    name: "Seedance 2.5 满血（MM）",
    icon: "Doubao.Color",
    tags: ["30-ref", "full", "per_request", "720p", "image", "video", "audio"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 5, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["auto", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 3.5 }, price_per_request: 3.5 },
    max_reference_total: 50,
  },
  "lec-nw-image-2": {
    kind: "image",
    name: "Image 2（NW）",
    icon: "OpenAI",
    tags: ["image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      aspect_ratio: { type: "enum", default: "1:1", values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] },
      resolution: { type: "enum", default: "1K", values: ["1K", "2K", "4K"] },
      quality: { type: "enum", default: "auto", values: ["auto", "low", "medium", "high"] },
      images: { type: "array", constraints: { url_schemes: ["http", "https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "1K": 0.02, "2K": 0.03, "4K": 0.05 }, price_per_request: 0.02 },
  },
  "lec-nw-image-2-5": {
    kind: "image",
    name: "Image 2.5（NW）",
    icon: "OpenAI",
    tags: ["image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      aspect_ratio: { type: "enum", default: "1:1", values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] },
      resolution: { type: "enum", default: "1K", values: ["1K", "2K", "4K"] },
      quality: { type: "enum", default: "auto", values: ["auto", "low", "medium", "high"] },
      images: { type: "array", constraints: { url_schemes: ["http", "https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "1K": 0.02, "2K": 0.03, "4K": 0.05 }, price_per_request: 0.02 },
  },
  "lec-nw-image-2-6": {
    kind: "image",
    name: "Image 2.6（NW）",
    icon: "OpenAI",
    tags: ["image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      aspect_ratio: { type: "enum", default: "1:1", values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] },
      resolution: { type: "enum", default: "1K", values: ["1K", "2K", "4K"] },
      quality: { type: "enum", default: "auto", values: ["auto", "low", "medium", "high"] },
      images: { type: "array", constraints: { url_schemes: ["http", "https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "1K": 0.04, "2K": 0.05, "4K": 0.07 }, price_per_request: 0.04 },
  },
  "lec-nw-nano-banana-2-1": {
    kind: "image",
    name: "Nano Banana 2.1（NW）",
    icon: "Gemini.Color",
    tags: ["image", "per_request"],
    parameters: {
      aspect_ratio: { type: "enum", values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] },
      images: {
        type: "array",
        constraints: {
          max_items: 14,
          url_schemes: ["https"],
          allow_data_url: true,
          mime_types: ["image/png", "image/jpeg", "image/webp"],
          max_bytes: 20971520,
          allow_files: true,
        },
      },
      prompt: { type: "string", required: true },
    },
    billing: { billing_unit: "request", price_per_request: 0.132, price_per_image: 0.132 },
  },
  "lec-nzt-wan-3-0-prime": {
    retired: true,
    kind: "video",
    name: "Wan 3.0 Prime（NZT）",
    icon: "AlibabaCloud.Color",
    tags: ["multi", "per_request", "image"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 2, max: 30, step: 1 },
      resolution: { type: "enum", default: "1080p", values: ["480p", "720p", "1080p"] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "1080p": 2.5, "480p": 2.5, "720p": 2.5 }, price_per_request: 2.5 },
  },
  "lec-sl-midjourney": {
    kind: "image",
    name: "Midjourney（SL）",
    icon: "Midjourney",
    tags: ["image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      action: { type: "enum", default: "imagine", values: ["imagine", "edits", "blend"] },
      aspect_ratio: { type: "enum", default: "1:1", values: ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"] } },
      version: { type: "enum", default: "8.1", values: ["8.1", "8.2"] },
      image_size: { type: "enum", default: "1", values: ["0.25", "0.5", "1", "2"] },
      style: { type: "boolean" },
      hd: { type: "boolean" },
      draft: { type: "boolean" },
      tile: { type: "boolean" },
      seed: { type: "number" },
      stylize: { type: "number" },
      chaos: { type: "number" },
      weird: { type: "number" },
      original_task_id: { type: "string" },
    },
    billing: { billing_unit: "request", action_prices: { blend: 0.48, edits: 0.48, imagine: 0.45 }, price_per_request: 0.45 },
  },
  "lec-sl-midjourney-niji": {
    kind: "image",
    name: "Midjourney Niji（SL）",
    icon: "Midjourney",
    tags: ["image", "per_request"],
    parameters: {
      prompt: { type: "string" },
      action: { type: "enum", default: "imagine", values: ["imagine", "edits", "blend", "hd_upscale"] },
      aspect_ratio: { type: "enum", default: "1:1", values: ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"] } },
      image_size: { type: "enum", default: "1", values: ["0.25", "0.5", "1", "2"] },
      style: { type: "boolean" },
      seed: { type: "number" },
      stylize: { type: "number" },
      chaos: { type: "number" },
      weird: { type: "number" },
      original_task_id: { type: "string" },
      index: { type: "integer", min: 0, max: 3, step: 1 },
    },
    billing: { billing_unit: "request", action_prices: { blend: 0.48, edits: 0.48, hd_upscale: 0.48, imagine: 0.45 }, price_per_request: 0.45 },
  },
  "lec-vp-seedance-2-0-903": {
    kind: "video",
    name: "Seedance 2.0 满血 903（VP）",
    icon: "Doubao.Color",
    tags: ["full", "903", "720p", "image", "audio", "supported", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "3:4", "4:3", "1:1"] },
      images: {
        type: "array",
        constraints: { max_items: 9, url_schemes: ["https"], mime_types: ["image/png", "image/jpeg", "image/webp"], max_bytes: 20971520 },
      },
      audios: {
        type: "array",
        constraints: {
          max_items: 3,
          url_schemes: ["https"],
          mime_types: ["audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav"],
          max_bytes: 20971520,
        },
      },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 3.5 }, price_per_request: 3.5 },
  },
  "lec-vp-seedance-2-0-933-s2": {
    kind: "video",
    name: "Seedance 2.0 满血 933（VP）",
    icon: "Doubao.Color",
    tags: ["full", "933", "720p", "image", "video", "audio", "supported", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      images: {
        type: "array",
        constraints: { max_items: 9, url_schemes: ["https"], mime_types: ["image/png", "image/jpeg", "image/webp"], max_bytes: 20971520 },
      },
      videos: {
        type: "array",
        constraints: { max_items: 3, url_schemes: ["https"], mime_types: ["video/mp4", "video/webm", "video/quicktime"], max_bytes: 20971520 },
      },
      audios: {
        type: "array",
        constraints: {
          max_items: 3,
          url_schemes: ["https"],
          mime_types: ["audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav"],
          max_bytes: 20971520,
        },
      },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 4.5 }, price_per_request: 4.5 },
  },
  "lec-vp-seedance-2-5-301010-49": {
    kind: "video",
    name: "Seedance 2.5 301010（VP）",
    face_policy: "native",
    icon: "Doubao.Color",
    tags: ["full", "301010", "720p", "image", "video", "audio", "native", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 5, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1"] },
      images: {
        type: "array",
        constraints: { max_items: 30, url_schemes: ["https"], mime_types: ["image/png", "image/jpeg", "image/webp"], max_bytes: 20971520 },
      },
      videos: {
        type: "array",
        constraints: { max_items: 10, url_schemes: ["https"], mime_types: ["video/mp4", "video/webm", "video/quicktime"], max_bytes: 20971520 },
      },
      audios: {
        type: "array",
        constraints: {
          max_items: 10,
          url_schemes: ["https"],
          mime_types: ["audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav"],
          max_bytes: 20971520,
        },
      },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 5 }, price_per_request: 5 },
  },
  "lec-am-minimax-h3-official": {
    kind: "video",
    name: "MiniMax H3 官方版（AM）",
    icon: "Minimax.Color",
    tags: ["multi", "image", "video", "audio", "first_frame", "last_frame", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 5000 },
      duration: { type: "integer", default: 5, min: 5, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
      resolution: { type: "enum", default: "768p", values: ["768p", "1440p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      first_frame: { type: "string", constraints: { url_schemes: ["https"] } },
      last_frame: { type: "string", constraints: { url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 1.5, resolution_prices: { "768p": 1.5, "1440p": 1.5 } },
    max_reference_total: 15,
  },
  "lec-ms-minimax-h3": {
    kind: "video",
    ordered_frame_images: true,
    name: "MiniMax-H3 生成（MS）",
    icon: "Minimax.Color",
    tags: ["full", "per_second"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      resolution: { type: "enum", default: "768P", values: ["480p", "768P", "2K"] },
      duration: { type: "integer", default: 5, min: 4, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"] } },
      reference_video_seconds: { type: "integer", default: 1, min: 1, max: 15 },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"] } },
    },
    billing: {
      billing_unit: "second",
      resolution_prices: { "2K": 0.17, "480p": 0.08, "768P": 0.11 },
      equivalent_second_price: 0.11,
      duration_prices: { "480p": { short: 0.08, long: 0.14 }, "768P": { short: 0.11, long: 0.2 }, "2K": { short: 0.17 } },
      reference_prices: { "768P": 0.5, "2K": 0.8 },
      extra_image_price: 0.2,
    },
  },
  "lec-ms-minimax-h3-upscale": {
    kind: "video",
    name: "MiniMax-H3 再生成（MS）",
    icon: "Minimax.Color",
    tags: ["per_second"],
    parameters: { source_task_id: { type: "string", required: true }, resolution: { type: "enum", default: "2K", values: ["2K"] } },
    billing: { billing_unit: "second", resolution_prices: { "2K": 0.08 }, equivalent_second_price: 0.08 },
  },
  "lec-minimax-h3": {
    retired: true,
    kind: "video",
    name: "MiniMax-H3",
    icon: "Minimax.Color",
    tags: ["full", "720p", "image", "video", "audio", "supported", "per_second"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 10, min: 6, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      images: { type: "array", required: true, constraints: { min_items: 1, max_items: 9, url_schemes: ["https"], allow_data_url: true, allow_files: true } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "second", resolution_prices: { "720p": 0.15 }, equivalent_second_price: 0.15 },
  },
  "lec-minimax-h3-768p": {
    kind: "video",
    name: "MiniMax-H3",
    icon: "Minimax.Color",
    tags: ["full", "768p", "image", "audio", "discount", "per_second"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 1, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "9:16", values: ["16:9", "9:16"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "768p", values: ["768p"] },
    },
    billing: { billing_unit: "second", resolution_prices: { "768p": 0.06 }, equivalent_second_price: 0.06 },
  },
  "lec-ad-minimax-h3-replace": {
    kind: "video",
    name: "MiniMax-H3 单角色替换（AD）",
    icon: "Minimax.Color",
    tags: ["full", "768p", "image", "video", "per_second"],
    parameters: {
      prompt: { type: "string" },
      subjects: { type: "array", constraints: { min_items: 1, max_items: 1 } },
      duration: { type: "integer", default: 5, min: 5, max: 25, step: 1 },
      aspect_ratio: { type: "enum", default: "9:16", values: ["16:9", "9:16"] },
      images: { type: "array", required: true, constraints: { min_items: 1, max_items: 1, url_schemes: ["https"] } },
      videos: { type: "array", required: true, constraints: { min_items: 1, max_items: 1, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "768p", values: ["768p"] },
    },
    billing: { billing_unit: "second", resolution_prices: { "768p": 0.15 }, equivalent_second_price: 0.15 },
  },
  "lec-ad-minimax-h3-replace-multi": {
    kind: "video",
    name: "MiniMax-H3 多角色替换（AD）",
    icon: "Minimax.Color",
    tags: ["full", "768p", "image", "video", "per_second"],
    parameters: {
      prompt: { type: "string" },
      subjects: { type: "array", constraints: { min_items: 1, max_items: 9 } },
      duration: { type: "integer", default: 5, min: 5, max: 25, step: 1 },
      aspect_ratio: { type: "enum", default: "9:16", values: ["16:9", "9:16"] },
      images: { type: "array", required: true, constraints: { min_items: 1, max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", required: true, constraints: { min_items: 1, max_items: 1, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "768p", values: ["768p"] },
    },
    billing: { billing_unit: "second", resolution_prices: { "768p": 0.15 }, equivalent_second_price: 0.15 },
  },
  "lec-muse-zr-700": {
    kind: "video",
    name: "Muse 真人（YJ）",
    icon: "Video",
    tags: ["full", "720p", "image", "supported", "per_second"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 15, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "2:3", "3:2"] },
      images: { type: "array", constraints: { max_items: 7, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 0, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "second", resolution_prices: { "720p": 0.05 }, equivalent_second_price: 0.05 },
  },
  "lec-seedance-2-0-full-933-720p": {
    kind: "video",
    name: "Seedance 2.0 满血 933（HN）",
    icon: "Doubao.Color",
    tags: ["full", "720p", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 5.2 }, price_per_request: 5.2 },
  },
  "lec-seedance-2-0-fast-933-720p": {
    kind: "video",
    name: "Seedance 2.0 Fast 933（HN）",
    icon: "Doubao.Color",
    tags: ["fast", "720p", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 4 }, price_per_request: 4 },
  },
  "lec-vg-seedance-2-0-full-933": {
    kind: "video", name: "Seedance 2.0 满血 933（VG）", icon: "Doubao.Color",
    tags: ["image", "audio", "per_request"],
    face_policy: "supported",
    max_reference_total: 12,
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["http", "https"], allow_data_url: true } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"], allow_data_url: true } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 1.2 } },
  },
  "lec-seedance-2-0-mini-b1-480p": {
    kind: "video",
    name: "Seedance 2.0 Mini（HN）",
    icon: "Doubao.Color",
    tags: ["mini", "480p", "image", "audio", "supported", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "480p", values: ["480p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "480p": 1.5 }, price_per_request: 1.5 },
  },
  "lec-seedance-2-0-mini-c9-933-720p": {
    kind: "video",
    name: "Seedance 2.0 Mini 933（HN）",
    icon: "Doubao.Color",
    tags: ["mini", "933", "720p", "image", "video", "audio", "supported", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 2.5 }, price_per_request: 2.5 },
  },
  "lec-vg-seedance-2-0-mini-cc": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 Mini（VG）",
    icon: "Doubao.Color",
    tags: ["mini", "720p", "image", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["http", "https"], allow_data_url: true, allow_files: true } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"], allow_data_url: true, allow_files: true } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 1 }, price_per_request: 1 },
  },
  "lec-ty-seedance-2-0-full-933-w-720p": {
    kind: "video",
    name: "Seedance 2.0 满血 933 W（TY）",
    icon: "Doubao.Color",
    tags: ["full", "933", "720p", "image", "video", "audio", "supported", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 5, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "4:3", "3:4", "1:1"] },
      images: { type: "array", required: true, constraints: { min_items: 1, max_items: 9, url_schemes: ["http", "https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 3 }, price_per_request: 3 },
  },
  "lec-vg-seedance-2-5-pa": {
    kind: "video",
    name: "Seedance 2.5 PA（VG）",
    icon: "Doubao.Color",
    tags: ["full", "multi", "image", "audio", "face", "supported", "per_second"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: {
        type: "integer",
        required: true,
        default: 15,
        min: 4,
        max: 30,
        step: 1,
        values: [4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30],
      },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["http", "https"], allow_data_url: true, allow_files: true } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"], allow_data_url: true, allow_files: true } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.24, "720p": 0.34 }, equivalent_second_price: 0.34 },
  },
  "lec-vg-seedance-2-5-wd": {
    kind: "video",
    name: "Seedance 2.5 WD（VG）",
    icon: "Doubao.Color",
    tags: ["full", "720p", "image", "video", "audio", "face", "supported", "per_second"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["http", "https"], allow_data_url: true, allow_files: true } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"], allow_data_url: true, allow_files: true } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"], allow_data_url: true, allow_files: true } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "second", resolution_prices: { "720p": 0.7 }, equivalent_second_price: 0.7 },
  },
  "lec-md-seedance-2-0-900-720p": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 Mini 900（MD）",
    icon: "Video.Color",
    tags: ["full", "900", "720p", "image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 15, values: [5, 10, 15], min: 1, max: 3600 },
      aspect_ratio: { type: "enum", required: true, default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"], allow_data_url: true, allow_files: true } },
      process_face: { type: "boolean" },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 1.2 }, price_per_request: 1.2 },
  },
  "lec-mj-seedance-2-0-full-933-jd": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 满血 933（MJ）",
    icon: "Doubao.Color",
    tags: ["full", "933", "720p", "image", "audio", "supported", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", required: true, default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 0, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 4 }, price_per_request: 4 },
  },
  "lec-mj-seedance-2-5-bd-720p": {
    kind: "video",
    name: "Seedance 2.5（MJ）",
    icon: "Doubao.Color",
    tags: ["full", "720p", "image", "video", "audio", "supported", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 5, max: 30, step: 1 },
      aspect_ratio: { type: "enum", required: true, default: "16:9", values: ["16:9", "9:16", "1:1"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 5 }, price_per_request: 5 },
  },
  "lec-mj-seedance-2-5-zd": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5（MJ）",
    icon: "Doubao.Color",
    tags: ["full", "multi", "image", "video", "audio", "supported", "per_second"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", required: true, default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.25, "720p": 0.35 }, equivalent_second_price: 0.35 },
  },
  "lec-gt-seedance-2-0-mini": {
    kind: "video",
    name: "Seedance 2.0 Mini 933（官渠）",
    icon: "Doubao.Color",
    tags: ["mini", "933", "multi", "image", "video", "audio", "face", "per_second"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.28, "720p": 0.43 }, equivalent_second_price: 0.28 },
  },
  "lec-gt-seedance-2-0-fast": {
    kind: "video",
    name: "Seedance 2.0 Fast 933（官渠）",
    icon: "Doubao.Color",
    tags: ["fast", "933", "multi", "image", "video", "audio", "face", "per_second"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.33, "720p": 0.55 }, equivalent_second_price: 0.33 },
  },
  "lec-gt-seedance-2-0-full": {
    kind: "video",
    name: "Seedance 2.0 满血 933（官渠）",
    icon: "Doubao.Color",
    tags: ["full", "933", "multi", "image", "video", "audio", "face", "per_second"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: -1, max: 15, step: 1, values: [-1, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["adaptive", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p", "1080p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      mode: { type: "enum", values: ["text2video", "singleImage2video", "image2video", "frames2video", "mixed2video"] },
    },
    billing: { billing_unit: "second", resolution_prices: { "1080p": 1.55, "480p": 0.45, "720p": 0.75 }, equivalent_second_price: 0.45 },
  },
  "lec-gt-seedance-2-5-720p": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 满血（官渠）",
    icon: "Doubao.Color",
    tags: ["full", "multi", "image", "video", "audio", "face", "per_second"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p", "1080p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: {
      billing_unit: "second",
      resolution_prices: { "1080p": 2.1, "480p": 0.67, "720p": 1.3 },
      video_reference_prices: { "1080p": 2.5, "480p": 0.9, "720p": 1.65 },
      equivalent_second_price: 1.3,
    },
  },
  "lec-ac-seedream-5-0-lite": {
    kind: "image",
    name: "Seedream 5.0 Lite（AC）",
    icon: "Doubao.Color",
    tags: ["lite", "image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      aspect_ratio: { type: "enum", default: "16:9", values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] },
      resolution: { type: "enum", default: "1K", values: ["1K", "2K", "4K"] },
      output_format: { type: "enum", default: "jpeg", values: ["jpeg", "png"] },
      images: {
        type: "array",
        constraints: {
          max_items: 9,
          url_schemes: ["https"],
          allow_data_url: true,
          mime_types: ["image/png", "image/jpeg", "image/webp"],
          max_bytes: 52428799,
          allow_files: true,
        },
      },
    },
    billing: { billing_unit: "request", resolution_prices: { "1K": 0.1, "2K": 0.1, "4K": 0.1 }, price_per_request: 0.1 },
  },
  "lec-ac-seedream-5-0-pro": {
    kind: "image",
    name: "Seedream 5.0 Pro（AC）",
    icon: "Doubao.Color",
    tags: ["pro", "image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      aspect_ratio: { type: "enum", default: "16:9", values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] },
      resolution: { type: "enum", default: "1K", values: ["1K", "2K"] },
      output_format: { type: "enum", default: "jpeg", values: ["jpeg", "png"] },
      images: {
        type: "array",
        constraints: {
          max_items: 9,
          url_schemes: ["https"],
          allow_data_url: true,
          mime_types: ["image/png", "image/jpeg", "image/webp"],
          max_bytes: 52428799,
          allow_files: true,
        },
      },
    },
    billing: { billing_unit: "request", resolution_prices: { "1K": 0.15, "2K": 0.15 }, price_per_request: 0.15 },
  },
  "lec-ty-seedream-5-pro": {
    kind: "image",
    name: "Seedream 5 Pro（TY）",
    icon: "Doubao.Color",
    tags: ["pro", "image", "aspect_ratio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      resolution: { type: "enum", default: "1K", values: ["1K", "2K"] },
      aspect_ratio: { type: "enum", default: "1:1", values: ["16:9", "9:16", "1:1", "4:3", "3:4"] },
      images: { type: "array", constraints: { max_items: 8, url_schemes: ["http", "https"], min_items: 0 } },
    },
    billing: { billing_unit: "request", price: 0.1 },
  },
  "lec-ty-face-processing-1-0": {
    kind: "video",
    name: "天悦人脸处理 1.0（TY）",
    icon: "Video",
    tags: ["image", "supported", "per_request"],
    parameters: {
      mode: { type: "enum", required: true, default: "黑白素描1", values: ["黑白素描1", "黑白素描2", "黑白素描3", "黑白白描", "3D建模网", "平铺网格"] },
      aspect_ratio: { type: "enum", required: true, default: "16:9", values: ["16:9", "9:16", "1:1"] },
      images: { type: "array", required: true, constraints: { min_items: 1, max_items: 1, url_schemes: ["http", "https"] } },
      duration: { type: "integer", default: 1, values: [1], min: 1, max: 3600 },
    },
    billing: { billing_unit: "request", price_per_request: 0.55 },
  },
  "lec-tinysnow-banana-3-1": {
    kind: "image",
    name: "Nano Banana 2（TS）",
    icon: "Gemini.Color",
    tags: ["image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      aspect_ratio: { type: "enum", default: "16:9", values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] },
      resolution: { type: "enum", default: "1K", values: ["1K", "2K", "4K"] },
      images: {
        type: "array",
        constraints: { url_schemes: ["https"], allow_data_url: true, mime_types: ["image/png", "image/jpeg", "image/webp"], allow_files: true },
      },
    },
    billing: { billing_unit: "request", price_per_request: 0.15 },
  },
  "lec-tinysnow-banana-3": {
    kind: "image",
    name: "Nano Banana Pro（TS）",
    icon: "Gemini.Color",
    tags: ["image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      aspect_ratio: { type: "enum", default: "16:9", values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] },
      resolution: { type: "enum", default: "1K", values: ["1K", "2K", "4K"] },
      images: {
        type: "array",
        constraints: { url_schemes: ["https"], allow_data_url: true, mime_types: ["image/png", "image/jpeg", "image/webp"], allow_files: true },
      },
    },
    billing: { billing_unit: "request", price_per_request: 0.2 },
  },
  "lec-tinysnow-image-2": {
    kind: "image",
    name: "Image 2（TS）",
    icon: "OpenAI",
    tags: ["image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      images: { type: "array", constraints: { url_schemes: ["https"], allow_data_url: true, allow_files: true } },
      n: { type: "integer", default: 1, min: 1, max: 10 },
      aspect_ratio: { type: "enum", default: "1:1", values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] },
      resolution: { type: "enum", default: "1K", values: ["1K", "2K", "4K", "auto"] },
      quality: { type: "enum", default: "auto", values: ["auto", "low", "medium", "high"] },
      response_format: { type: "enum", default: "b64_json", values: ["b64_json"] },
    },
    billing: { billing_unit: "request", price_per_image: 0.05, price_per_request: 0.05 },
  },
  "lec-tinysnow-image-2-5-flare": {
    kind: "image",
    name: "Image 2.5 Flare（TS）",
    icon: "OpenAI",
    tags: ["image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      images: { type: "array", constraints: { url_schemes: ["https"], allow_data_url: true, allow_files: true } },
      n: { type: "integer", default: 1, min: 1, max: 10 },
      aspect_ratio: { type: "enum", default: "1:1", values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] },
      resolution: { type: "enum", default: "1K", values: ["1K", "2K", "4K", "auto"] },
      quality: { type: "enum", default: "auto", values: ["auto", "low", "medium", "high"] },
    },
    billing: { billing_unit: "request", price_per_image: 0.05, price_per_request: 0.05 },
  },
  "lec-tinysnow-image-2-5-sunburst": {
    kind: "image",
    name: "Image 2.5 Sunburst（TS）",
    icon: "OpenAI",
    tags: ["image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      images: { type: "array", constraints: { url_schemes: ["https"], allow_data_url: true, allow_files: true } },
      n: { type: "integer", default: 1, min: 1, max: 10 },
      aspect_ratio: { type: "enum", default: "1:1", values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] },
      resolution: { type: "enum", default: "1K", values: ["1K", "2K", "4K", "auto"] },
      quality: { type: "enum", default: "auto", values: ["auto", "low", "medium", "high"] },
    },
    billing: { billing_unit: "request", price_per_image: 0.05, price_per_request: 0.05 },
  },
  "lec-vv-seedance-2-5-r2": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 R2（VV）",
    icon: "Doubao.Color",
    tags: ["full", "r2", "480p", "image", "audio", "supported", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 30, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      images: {
        type: "array",
        required: true,
        constraints: { min_items: 1, max_items: 30, url_schemes: ["https"], mime_types: ["image/png", "image/jpeg", "image/webp"] },
      },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "480p", values: ["480p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "480p": 5.3 }, price_per_request: 5.3 },
  },
  "lec-vv-seedance-2-5-r2-plus": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 R2 Plus（VV）",
    icon: "Doubao.Color",
    tags: ["full", "r2-plus", "720p", "image", "audio", "supported", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 30, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      images: {
        type: "array",
        required: true,
        constraints: { min_items: 1, max_items: 30, url_schemes: ["https"], mime_types: ["image/png", "image/jpeg", "image/webp"] },
      },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 6.3 }, price_per_request: 6.3 },
  },
  "lec-wan-3-0": {
    retired: true,
    kind: "video",
    name: "Wan 3.0（渠道1）",
    icon: "AlibabaCloud.Color",
    tags: ["full", "480p", "720p", "image", "video", "audio", "native", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4"] },
      images: {
        type: "array",
        constraints: { max_items: 10, url_schemes: ["https"], mime_types: ["image/png", "image/jpeg", "image/webp"], max_bytes: 15728640 },
      },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"], mime_types: ["video/mp4"], max_bytes: 62914560 } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"], mime_types: ["audio/mpeg", "audio/wav"], max_bytes: 52428800 } },
      duration: { type: "integer", default: 30, values: [30], min: 1, max: 3600 },
    },
    billing: { billing_unit: "request", resolution_prices: { "480p": 2.5, "720p": 3 }, price_per_request: 2.5 },
  },
  "lec-am-wan-3-0-480p": {
    kind: "video",
    name: "Wan 3.0 480p（AM）",
    icon: "AlibabaCloud.Color",
    tags: ["480p", "image", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 20000 },
      duration: { type: "integer", default: 4, min: 4, max: 20, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "4:3", "1:1", "3:4", "9:16"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "480p": 1.7 } },
  },
  "lec-wan-3-0-h2": {
    retired: true,
    kind: "video",
    name: "Wan 3.0（HN）",
    icon: "AlibabaCloud.Color",
    tags: ["full", "480p", "image", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 2, max: 20, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "480p": 2.5 }, price_per_request: 3 },
  },
  "lec-haya-seedance-2-5-xg-480p": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 XG 3（HAYA）",
    icon: "Doubao.Color",
    tags: ["XG", "480p", "image", "video", "audio", "supported", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 5000 },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4"] },
      images: {
        type: "array",
        constraints: {
          max_items: 30,
          url_schemes: ["https"],
          allow_data_url: true,
          allow_files: true,
          mime_types: ["image/png", "image/jpeg", "image/webp", "image/gif"],
          max_bytes: 20971520,
        },
      },
      videos: {
        type: "array",
        constraints: {
          max_items: 10,
          url_schemes: ["https"],
          allow_data_url: true,
          allow_files: true,
          mime_types: ["video/mp4", "video/webm", "video/quicktime"],
          max_bytes: 20971520,
        },
      },
      audios: {
        type: "array",
        constraints: {
          max_items: 10,
          url_schemes: ["https"],
          allow_data_url: true,
          allow_files: true,
          mime_types: ["audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav"],
          max_bytes: 20971520,
        },
      },
    },
    billing: { billing_unit: "request", price_per_request: 4.5 },
  },
  "lec-hc-seedance-2-0-903": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 满血 903（HC）",
    icon: "Doubao.Color",
    tags: ["full", "903", "720p", "per_request", "native", "image", "audio"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 5, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 3 },
  },
  "lec-mf-seedance-2-5-std": {
    retired: true,
    face_policy: "native",
    max_reference_total: 50,
    kind: "video",
    name: "Seedance 2.5（MF）",
    icon: "Doubao.Color",
    tags: ["multi", "image", "video", "audio", "native", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 15000 },
      duration: { type: "integer", default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p", "1080p", "4k"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "480p": 3.2, "720p": 4.5, "1080p": 6.5, "4k": 88 } },
  },
  "lec-mw-vidu-q4-nopeak": {
    kind: "video",
    name: "Vidu Q4（MW）",
    icon: "Vidu.Color",
    tags: ["multi", "image", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 2, max: 16, step: 1 },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p", "1080p"] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", required: true, constraints: { min_items: 1, max_items: 10, url_schemes: ["http", "https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "480p": 0.7, "720p": 0.9, "1080p": 1.1 } },
  },
  "lec-mw-wan-3-0-s": {
    kind: "video",
    name: "Wan 3.0 S（MW）",
    icon: "AlibabaCloud.Color",
    tags: ["multi", "image", "video", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 5, max: 30, step: 1 },
      resolution: { type: "enum", default: "720p", values: ["720p", "1080p"] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"] } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["http", "https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["http", "https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 3.5 },
  },
  "lec-seedance-2-5-301010": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 301010（渠道1）",
    icon: "Doubao.Color",
    tags: ["720p", "image", "video", "audio", "native", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 5000 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3"] },
      images: {
        type: "array",
        required: true,
        constraints: { min_items: 1, max_items: 30, url_schemes: ["https"], mime_types: ["image/png", "image/jpeg", "image/webp"], max_bytes: 15728640 },
      },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"], mime_types: ["video/mp4"], max_bytes: 62914560 } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"], mime_types: ["audio/mpeg", "audio/wav"], max_bytes: 52428800 } },
    },
    billing: { billing_unit: "request", price_per_request: 4.7 },
  },
  "lec-mj-seedance-2-5-qn": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 QN（MJ）",
    icon: "Doubao.Color",
    tags: ["full", "multi", "image", "video", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 15, min: 4, max: 30, step: 1 },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p"] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", constraints: { max_items: 20, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "480p": 3.5, "720p": 5.5 } },
  },
  "lec-vg-wan-3-0": {
    retired: true,
    kind: "video",
    name: "Wan 3.0 P（VG）",
    icon: "AlibabaCloud.Color",
    tags: ["multi", "image", "video", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 2, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["auto", "16:9", "4:3", "1:1", "3:4", "9:16"] },
      resolution: { type: "enum", default: "720p", values: ["720p", "1080p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"], allow_data_url: true, allow_files: true } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["http", "https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["http", "https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 1.5, "1080p": 1.8 } },
  },
  // Listed in public pricing and /v1/models, with a separate Image 2 API spec.
  "lec-image-2": {
    kind: "image",
    name: "Image 2",
    icon: "OpenAI.Color",
    tags: ["image"],
    parameters: {
      prompt: { type: "string", required: true },
      images: { type: "array", constraints: { url_schemes: ["https"] } },
      n: { type: "integer", default: 1, min: 1, max: 10 },
      aspect_ratio: { type: "enum", values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"], default: "1:1" },
      resolution: { type: "enum", values: ["1K", "2K", "4K"], default: "1K" },
      quality: { type: "enum", values: ["auto", "low", "medium", "high"], default: "auto" },
      response_format: { type: "enum", values: ["url"], default: "url" },
    },
    billing: { billing_unit: "request", price_per_request: 0.1 },
  },
  image2: {
    retired: true,
    kind: "image",
    name: "Image generation",
    icon: "OpenAI.Color",
    tags: ["image"],
    parameters: {
      prompt: { type: "string", required: true },
      images: { type: "array", constraints: { url_schemes: ["https"] } },
      aspect_ratio: { type: "enum", default: "1:1", values: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] },
      resolution: { type: "enum", values: ["1K", "2K", "4K"] },
      quality: { type: "enum", values: ["standard", "thinking"], default: "standard" },
      response_format: { type: "enum", values: ["url"], default: "url" },
    },
    billing: {},
  },
  "nano-banana-2": {
    retired: true,
    kind: "image",
    name: "Image generation Pro",
    icon: "Gemini.Color",
    tags: ["image"],
    parameters: {
      prompt: { type: "string", required: true },
      images: { type: "array", constraints: { url_schemes: ["https"] } },
      aspect_ratio: { type: "enum", values: ["16:9", "9:16", "1:1", "2:3", "3:2"] },
      resolution: { type: "enum", values: ["1K", "2K", "4K"] },
      response_format: { type: "enum", values: ["url"], default: "url" },
    },
    billing: {},
  },
  "lec-vp-seedance-2-9-301010": {
    retired: true,
    kind: "video",
    name: "Seedance 2.9 301010 (VP)",
    icon: "Doubao.Color",
    tags: ["video"],
    parameters: { prompt: { type: "string", required: true } },
    billing: {},
    unverified: true,
  },
  "lec-omni-video-redraw": {
    retired: true,
    kind: "video",
    name: "Omni Video Redraw",
    icon: "Gemini.Color",
    tags: ["video_redraw"],
    parameters: {
      prompt: { type: "string", required: true },
      size: { type: "enum", values: ["1280x720", "720x1280", "1024x1024"], default: "1280x720" },
      images: { type: "array", constraints: { url_schemes: ["https"], max_items: 3 } },
      videos: { type: "array", constraints: { url_schemes: ["https"], max_items: 1, max_bytes: 5242880 } },
    },
    billing: { billing_unit: "request", price_per_request: 1.5 },
  },
  "lec-ap-minimax-h3": {
    kind: "video",
    name: "MiniMax H3 933（AP）",
    icon: "Minimax.Color",
    tags: ["933", "720p", "image", "video", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 0.8 },
  },
  "lec-ap-seedance-2-0-image-audio": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 903（AP）",
    icon: "Doubao.Color",
    tags: ["903", "720p", "image", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 4, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "21:9", "4:3", "1:1", "3:4"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 1.3 },
  },
  "lec-mf-seedance-2-0-fast-gz": {
    kind: "video",
    name: "Seedance 2.0 Fast 官转（MF）",
    icon: "Doubao.Color",
    tags: ["official", "image", "video", "audio", "per_second"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 5, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: {
      billing_unit: "second",
      equivalent_second_price: 0.19,
      resolution_prices: { "480p": 0.19, "720p": 0.24 },
      video_reference_prices: { "480p": 0.38, "720p": 0.48 },
    },
    max_reference_total: 15,
  },
  "lec-mf-seedance-2-0-gz": {
    kind: "video",
    name: "Seedance 2.0 官转（MF）",
    icon: "Doubao.Color",
    tags: ["official", "image", "video", "audio", "per_second"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 5, max: 15, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p", "1080p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: {
      billing_unit: "second",
      equivalent_second_price: 0.25,
      resolution_prices: { "480p": 0.25, "720p": 0.34, "1080p": 0.47 },
      video_reference_prices: { "480p": 0.5, "720p": 0.68, "1080p": 0.94 },
    },
    max_reference_total: 15,
  },
  "lec-mf-seedance-2-5-flash-gz": {
    kind: "video",
    name: "Seedance 2.5 Flash 官转（MF）",
    icon: "Doubao.Color",
    tags: ["flash", "official", "image", "video", "audio", "per_second"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 5, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: {
      billing_unit: "second",
      equivalent_second_price: 0.22,
      resolution_prices: { "480p": 0.22, "720p": 0.3 },
      video_reference_prices: { "480p": 0.44, "720p": 0.6 },
    },
    max_reference_total: 20,
  },
  "lec-mf-seedance-2-5-gz": {
    kind: "video",
    name: "Seedance 2.5 官转（MF）",
    icon: "Doubao.Color",
    tags: ["official", "image", "video", "audio", "per_second"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 5, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p", "1080p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: {
      billing_unit: "second",
      equivalent_second_price: 0.28,
      resolution_prices: { "480p": 0.28, "720p": 0.44, "1080p": 0.6 },
      video_reference_prices: { "480p": 0.56, "720p": 0.88, "1080p": 1.2 },
    },
    max_reference_total: 50,
  },
  "lec-ml-wan-3": {
    kind: "video",
    name: "Wan 3.0（ML）",
    icon: "AlibabaCloud.Color",
    tags: ["multi", "image", "video", "audio", "first_frame", "last_frame", "per_second"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 200000 },
      duration: { type: "integer", default: 5, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p", "1080p"] },
      start_image: { type: "string", constraints: { max_items: 1, url_schemes: ["https"] } },
      end_image: { type: "string", constraints: { max_items: 1, url_schemes: ["https"] } },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: {
      billing_unit: "second",
      equivalent_second_price: 0.16,
      resolution_prices: { "480p": 0.16, "720p": 0.28, "1080p": 0.48 },
    },
    max_reference_total: 20,
    max_reference_video_total_seconds: 15,
  },
  "lec-vp-seedance-2-5-flash": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 Flash（VP）",
    icon: "Doubao.Color",
    tags: ["flash", "1050", "720p", "native", "image", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "3:4", "4:3", "21:9", "auto"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"], mime_types: ["image/png", "image/jpeg", "image/webp"], max_bytes: 20971520 } },
      audios: {
        type: "array",
        constraints: {
          max_items: 5,
          url_schemes: ["https"],
          mime_types: ["audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav"],
          max_bytes: 20971520,
        },
      },
    },
    billing: { billing_unit: "request", price_per_request: 4 },
  },
  "lec-vp-seedance-2-5-flash-m": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 Flash M（VP）",
    icon: "Doubao.Color",
    tags: ["flash", "1050", "multi", "native", "image", "audio", "per_second"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "3:4", "4:3", "21:9", "auto"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"], mime_types: ["image/png", "image/jpeg", "image/webp"], max_bytes: 20971520 } },
      audios: {
        type: "array",
        constraints: {
          max_items: 5,
          url_schemes: ["https"],
          mime_types: ["audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav"],
          max_bytes: 20971520,
        },
      },
    },
    billing: { billing_unit: "second", equivalent_second_price: 0.18, resolution_prices: { "480p": 0.18, "720p": 0.23 } },
  },
  "lec-vp-wan-3-0-native": {
    retired: true,
    kind: "video",
    name: "Wan 3.0 满参（VP）",
    icon: "AlibabaCloud.Color",
    tags: ["full", "multi", "native", "image", "video", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 5, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      resolution: { type: "enum", default: "720p", values: ["720p", "1080p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"], mime_types: ["image/png", "image/jpeg", "image/webp"], max_bytes: 20971520 } },
      videos: {
        type: "array",
        constraints: {
          max_items: 5,
          url_schemes: ["https"],
          mime_types: ["video/mp4", "video/webm", "video/quicktime"],
          max_bytes: 20971520,
        },
      },
      audios: {
        type: "array",
        constraints: {
          max_items: 5,
          url_schemes: ["https"],
          mime_types: ["audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav"],
          max_bytes: 20971520,
        },
      },
    },
    billing: { billing_unit: "request", price_per_request: 3.5, resolution_prices: { "720p": 3.5, "1080p": 5 } },
  },
  "lec-ap-kling-4-yz": {
    retired: true,
    kind: "video",
    name: "Kling 4.0 YZ (AP)",
    icon: "Kling.Color",
    tags: ["720p", "image", "per_second"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", default: 3, min: 3, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"], mime_types: ["image/jpeg", "image/png", "image/webp", "image/bmp", "image/tiff", "image/gif"] } },
    },
    billing: { billing_unit: "second", equivalent_second_price: 0.2 },
  },
  "lec-ap-wan-3-0-720p": {
    retired: true,
    kind: "video",
    name: "Wan 3.0 (AP)",
    icon: "AlibabaCloud.Color",
    tags: ["720p", "image", "video", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", default: 30, min: 2, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "4:3", "1:1", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"], mime_types: ["image/jpeg", "image/png", "image/webp", "image/bmp", "image/tiff", "image/gif"] } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 3.5 },
  },
  "lec-qs-wan-3-0-cc-720p": {
    retired: true,
    kind: "video",
    name: "Wan 3.0 CC (QS)",
    icon: "AlibabaCloud.Color",
    tags: ["720p", "image", "video", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 30, min: 2, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 2.5 },
    max_reference_video_total_seconds: 15,
  },
  "lec-haya-seedance-2-5-vc-480p": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 VC (HAYA)",
    icon: "Doubao.Color",
    tags: ["480p", "image", "video", "audio", "native", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", default: 5, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "4:3", "3:4", "1:1"] },
      resolution: { type: "enum", default: "480p", values: ["480p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"], allow_data_url: true, mime_types: ["image/png", "image/jpeg", "image/webp", "image/gif"], max_bytes: 20971520 } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"], allow_data_url: true, mime_types: ["video/mp4", "video/webm", "video/quicktime"], max_bytes: 20971520 } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"], allow_data_url: true, mime_types: ["audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav"], max_bytes: 20971520 } },
    },
    billing: { billing_unit: "request", price_per_request: 3 },
  },
  "lec-shuikule-seedance-2-5-bd": {
    kind: "video",
    name: "Seedance 2.5 BD (SKL)",
    icon: "Doubao.Color",
    tags: ["720p", "image", "video", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 45000 },
      duration: { type: "integer", default: 5, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["auto", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 5.5 },
  },
  "lec-shuikule-seedance-2-5-m": {
    kind: "video",
    name: "Seedance 2.5 M (SKL)",
    icon: "Doubao.Color",
    tags: ["multi", "image", "video", "audio", "per_second"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", default: 10, min: 5, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p", "1080p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.2, "720p": 0.32, "1080p": 0.6 } },
    max_reference_total: 50,
  },
  "lec-shuikule-seedance-2-5-u": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 U (SKL)",
    icon: "Doubao.Color",
    tags: ["image", "audio", "per_second"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", default: 5, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.2, "720p": 0.32 } },
  },
  "lec-vp-seedance-2-5-bd": {
    kind: "video",
    name: "Seedance 2.5 BD (VP)",
    face_policy: "native",
    icon: "Doubao.Color",
    tags: ["image", "video", "audio", "native", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 5, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "4:3", "3:4", "1:1"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 5 } },
  },
  "lec-mw-seedance-2-5-slow": {
    kind: "video",
    name: "Seedance 2.5 Slow（MW）",
    icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_second"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 5000 },
      duration: { type: "integer", default: 4, min: 4, max: 30, step: 1 },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p", "1080p", "4k"] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["http", "https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"] } },
    },
    billing: {
      billing_unit: "second",
      equivalent_second_price: 0.32,
      resolution_prices: { "480p": 0.26, "720p": 0.32, "1080p": 2.1, "4k": 2.5 },
      video_reference_input_prices: { "480p": 0.18, "720p": 0.252, "1080p": 1.8, "4k": 2.25 },
    },
    max_reference_total: 50,
    reference_video_duration_must_not_exceed_output: true,
  },
  "lec-vp-seedance-2-5-flash-t": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 Flash T (VP)",
    icon: "Doubao.Color",
    tags: ["fast", "480p", "image", "video", "audio", "native", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "3:4", "4:3", "21:9", "auto"] },
      resolution: { type: "enum", default: "480p", values: ["480p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 3 },
  },
  "lec-mf-seedance-2-5-special": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 (MF)",
    icon: "Doubao.Color",
    tags: ["special", "multi", "image", "video", "audio", "native", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 2.5, resolution_prices: { "480p": 2.5, "720p": 3 } },
    max_reference_total: 50,
  },
  "lec-mw-seedance-2-0-full": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 Full (MW)",
    icon: "Doubao.Color",
    tags: ["full", "multi", "image", "video", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 5000 },
      duration: { type: "integer", default: 5, min: 4, max: 15, step: 1 },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p", "1080p", "4k"] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["http", "https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 2, resolution_prices: { "480p": 1.5, "720p": 2, "1080p": 4.5, "4k": 10 } },
    max_reference_total: 15,
  },
  "lec-mw-seedance-2-0-mini": {
    retired: true,
    kind: "video",
    name: "Seedance 2.0 Mini (MW)",
    icon: "Doubao.Color",
    tags: ["mini", "multi", "image", "video", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 5000 },
      duration: { type: "integer", default: 5, min: 4, max: 15, step: 1 },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p"] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["http", "https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 0.9, resolution_prices: { "480p": 0.7, "720p": 0.9 } },
    max_reference_total: 15,
  },
  "lec-vp-seedance-2-5-vip-37": {
    retired: true,
    kind: "video",
    name: "Seedance 2.5 VIP (VP)",
    icon: "Doubao.Color",
    tags: ["vip", "multi", "image", "video", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 5, min: 5, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "4:3", "3:4", "1:1"] },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", price_per_request: 2.8, resolution_prices: { "480p": 2.5, "720p": 2.8 } },
    max_reference_total: 50,
  },
};

// LL variants share the normal-generation contract. Edit and extend use
// task_mode and are not part of the generation pool.
for (const [version, suffix, title, minimum, rates] of [
  ["2-5", "", "Seedance 2.5", 4, { "480p": 0.28, "720p": 0.50 }],
  ["2-5", "-flash", "Seedance 2.5 Flash", 4, { "480p": 0.17, "720p": 0.28 }],
  ["2-0", "", "Seedance 2.0", 5, { "480p": 0.17, "720p": 0.27 }],
  ["2-0", "-fast", "Seedance 2.0 Fast", 4, { "480p": 0.13, "720p": 0.17 }],
  ["2-0", "-mini", "Seedance 2.0 Mini", 4, { "480p": 0.07, "720p": 0.12 }],
]) {
  const full = version === "2-5";
  MODELS["lec-ll-seedance-" + version + suffix] = {
    kind: "video",
    name: title + "（LL）",
    icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_second"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 15000 },
      duration: { type: "integer", default: minimum, min: minimum, max: full ? 30 : 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "auto"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: full ? 30 : 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: full ? 10 : 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: full ? 10 : 3, url_schemes: ["https"] } },
    },
    max_reference_total: full ? 50 : 15,
    billing: { billing_unit: "second", resolution_prices: rates },
  };
}

for (const [suffix, rates] of [
  ["", { "480p": 0.31, "720p": 0.47 }],
  ["-flash", { "480p": 0.19, "720p": 0.31 }],
]) {
  MODELS["lec-ap-seedance-2-5" + suffix + "-pf"] = {
    retired: true,
    kind: "video",
    icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_second"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", default: 4, min: 4, max: 30, step: 1 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "auto"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      first_frame: { type: "string", constraints: { url_schemes: ["https"] } },
      last_frame: { type: "string", constraints: { url_schemes: ["https"] } },
    },
    max_reference_images: 30,
    billing: { billing_unit: "second", resolution_prices: rates },
  };
}

MODELS["lec-vg-minimax-h3-2k"] = {
  retired: true,
  kind: "video",
  icon: "Minimax.Color",
  tags: ["image", "video", "audio", "per_request"],
  parameters: {
    prompt: { type: "string", required: true },
    duration: { type: "integer", default: 5, min: 5, max: 15, step: 1 },
    aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "21:9", "4:3", "1:1", "3:4", "9:16"] },
    resolution: { type: "enum", default: "1440p", values: ["1440p"] },
    images: { type: "array", constraints: { max_items: 9, url_schemes: ["http", "https"], allow_data_url: true } },
    videos: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"], allow_data_url: true } },
    audios: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"], allow_data_url: true } },
  },
  max_reference_total: 15,
  billing: { billing_unit: "request", resolution_prices: { "1440p": 0.8 } },
};

// These fixed output settings are omitted from the upstream JSON contract.
for (const [suffix, minimum, rates] of [
  ["", 5, { "480p": 0.19, "720p": 0.31 }],
  ["-fast", 4, { "480p": 0.15, "720p": 0.19 }],
  ["-mini", 4, { "480p": 0.08, "720p": 0.14 }],
]) {
  const tokenProfile = MODELS["lec-ap-seedance-2-0-ot" + suffix];
  MODELS["lec-ap-seedance-2-0" + suffix + "-pf"] = {
    ...tokenProfile,
    retired: true,
    parameters: {
      ...tokenProfile.parameters,
      duration: { type: "integer", default: minimum, min: minimum, max: 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "auto"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
    },
    billing: { billing_unit: "second", resolution_prices: rates },
    tags: ["image", "video", "audio", "per_second"],
  };
}

MODELS["lec-mf-seedance-2-0-fast-yb903"] = {
  retired: true,
  kind: "video", icon: "Doubao.Color", tags: ["image", "audio", "per_request"],
  parameters: {
    prompt: { type: "string", required: true, maxLength: 8000 },
    duration: { type: "integer", default: 4, min: 4, max: 15 },
    aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
    images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
    audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
  },
  max_reference_total: 12,
  billing: { billing_unit: "request", price_per_request: 1.5 },
};
MODELS["lec-am-seedance-2-0-fast-dola"] = {
  retired: true,
  kind: "video", icon: "Doubao.Color", tags: ["image", "per_request"],
  parameters: {
    prompt: { type: "string", required: true, maxLength: 20000 },
    duration: { type: "integer", default: 15, values: [15] },
    aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
    images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
  },
  max_reference_total: 9,
  billing: { billing_unit: "request", price_per_request: 1.3 },
};

// Fixed-resolution request lanes omit resolution in the vendor payload.
for (const [suffix, hasVideo, min, max, price] of [
  ["1", false, 4, 9, 1.3],
  ["2", true, 5, 30, 2.5],
]) {
  MODELS["lec-hj-seedance-2-5-" + suffix] = {
    kind: "video", icon: "Doubao.Color", max_reference_total: 15,
    tags: hasVideo ? ["image", "video", "audio", "per_request"] : ["image", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 5000 },
      duration: { type: "integer", default: 5, min, max },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      ...(hasVideo ? { videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } } } : {}),
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", price_per_request: price },
  };
}
MODELS["lec-am-seedance-2-5-nn"] = {
  kind: "video", icon: "Doubao.Color", max_reference_total: 40, tags: ["image", "video", "audio", "per_request"],
  parameters: {
    ...MODELS["lec-mf-seedance-2-5-std"].parameters,
    aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "4:3", "1:1", "3:4", "9:16"] },
    resolution: { type: "enum", default: "720p", values: ["480p", "720p"] },
    images: { type: "array", constraints: { max_items: 20, url_schemes: ["https"] } },
  },
  billing: { billing_unit: "request", resolution_prices: { "480p": 3.5, "720p": 4.5 } },
};
for (const [suffix, full, price] of [["2-5-full", true, 3], ["2-0-fast", false, 1]]) {
  MODELS["lec-jw-seedance-" + suffix] = {
    kind: "video", icon: "Doubao.Color", max_reference_total: full ? 50 : 15,
    tags: ["image", "video", "audio", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 20000 },
      duration: { type: "integer", default: 5, min: full ? 5 : 4, max: full ? 30 : 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "auto"] },
      images: { type: "array", constraints: { max_items: full ? 30 : 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: full ? 10 : 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: full ? 10 : 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", price_per_request: price },
  };
}
MODELS["lec-mw-seedance-2-0-fast-stable"] = {
  kind: "video", icon: "Doubao.Color", face_policy: "native", tags: ["image", "audio", "per_request"],
  parameters: {
    prompt: { type: "string", required: true, maxLength: 5000 },
    duration: { type: "integer", default: 5, min: 4, max: 15 },
    aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
    images: { type: "array", constraints: { max_items: 9, url_schemes: ["http", "https"] } },
    audios: { type: "array", constraints: { max_items: 3, url_schemes: ["http", "https"] } },
  },
  billing: { billing_unit: "request", price_per_request: 1 },
};
for (const [suffix, price] of [["fast", 1.3], ["mini", 1]]) {
  MODELS["lec-vg-sd-2-0-900-720p-" + suffix] = {
    retired: true,
    kind: "video", icon: "Doubao.Color", tags: ["image", "per_request"],
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", required: true, default: 4, min: 4, max: 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "auto", "adaptive"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["http", "https"], allow_data_url: true } },
    },
    billing: { billing_unit: "request", price_per_request: price },
  };
}

// JW has separate 1080p request and second lanes with different duration bounds.
const jwMagi = {
  kind: "video", icon: "Magi-2", max_reference_total: 16,
  parameters: {
    ...MODELS["lec-mg-magi-2"].parameters,
    aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "auto"] },
  },
};
MODELS["lec-jw-magi-2"] = {
  ...jwMagi, tags: ["image", "video", "audio", "per_request"],
  parameters: { ...jwMagi.parameters, duration: { type: "integer", default: 5, min: 4, max: 12 } },
  billing: { billing_unit: "request", price_per_request: 1.5 },
};
MODELS["lec-jw-magi-2-sec"] = { ...jwMagi, retired: true, tags: ["image", "video", "audio", "per_second"], billing: { billing_unit: "second", resolution_prices: { "1080p": 0.18 } } };

MODELS["lec-mf-seedance-2-5-mo"] = {
  kind: "video", icon: "Doubao.Color", face_policy: "native", max_reference_total: 50,
  tags: ["image", "video", "audio", "native", "per_request"],
  parameters: {
    prompt: { type: "string", required: true, maxLength: 15000 },
    duration: { type: "integer", default: 4, min: 4, max: 30 },
    aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "21:9", "4:3", "1:1", "3:4", "9:16"] },
    images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
    videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
  },
  billing: { billing_unit: "request", price_per_request: 4.5 },
};
MODELS["lec-vp-seedance-2-0-fast"] = {
  kind: "video", icon: "Doubao.Color", face_policy: "supported", tags: ["image", "per_request"],
  parameters: {
    prompt: { type: "string", required: true },
    duration: { type: "integer", required: true, default: 5, min: 5, max: 15 },
    aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "auto"] },
    images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"], mime_types: ["image/png", "image/jpeg", "image/webp"], max_bytes: 20971520 } },
  },
  billing: { billing_unit: "request", price_per_request: 1.3 },
};
MODELS["lec-mf-magi-2"] = {
  kind: "video", icon: "Magi-2", max_reference_total: 20, tags: ["image", "video", "audio", "per_request"],
  parameters: {
    prompt: { type: "string", required: true, maxLength: 10000 },
    duration: { type: "integer", default: 4, min: 4, max: 30 },
    resolution: { type: "enum", default: "1080p", values: ["1080p"] },
    aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "21:9", "4:3", "1:1", "3:4", "9:16"] },
    images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
  },
  billing: { billing_unit: "request", price_per_request: 3.5 },
};

MODELS["lec-am-seedance-2-5-nn-vip"] = {
  kind: "video", icon: "Doubao.Color", tags: ["image", "video", "audio", "per_request"],
  parameters: {
    prompt: { type: "string", required: true },
    duration: { type: "integer", default: 5, min: 4, max: 30 },
    aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9"] },
    resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
    images: { type: "array", constraints: { max_items: 20, url_schemes: ["https"] } },
    videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
  },
  billing: { billing_unit: "request", resolution_prices: { "480p": 3.5, "720p": 4.5 } },
};
MODELS["lec-hj-magi-2"] = {
  kind: "video", icon: "SandAI.Color", tags: ["image", "video", "audio", "per_request"],
  parameters: {
    prompt: { type: "string", required: true },
    duration: { type: "integer", default: 5, min: 5, max: 30 },
    aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
    images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
  },
  billing: { billing_unit: "request", resolution_prices: { "1080p": 2.5 } },
};
MODELS["lec-hn-minimax-h3-max"] = {
  kind: "video", icon: "Minimax.Color", tags: ["768p", "image", "audio", "per_second"],
  parameters: {
    prompt: { type: "string", required: true },
    duration: { type: "integer", default: 6, min: 2, max: 30 },
    aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
    images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
    videos: { type: "array", constraints: { max_items: 0, url_schemes: ["https"] } },
    audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
  },
  billing: { billing_unit: "second", equivalent_second_price: 0.06, resolution_prices: { "768p": 0.06 } },
};
MODELS["lec-mg-seedance-2-5-3"] = {
  kind: "video", icon: "Doubao.Color", tags: ["image", "video", "audio", "per_request"],
  parameters: {
    prompt: { type: "string", required: true },
    duration: { type: "integer", required: true, default: 30, min: 5, max: 30 },
    aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1"] },
    images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
    videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
  },
  billing: { billing_unit: "request", resolution_prices: { "720p": 4.5 } },
};
MODELS["lec-qs-magi-2-1080p"] = {
  kind: "video", icon: "SandAI.Color", tags: ["image", "video", "audio", "per_request"],
  parameters: {
    prompt: { type: "string", required: true },
    duration: { type: "integer", default: 30, min: 4, max: 30 },
    aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1"] },
    images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
  },
  billing: { billing_unit: "request", resolution_prices: { "1080p": 3.5 } },
};
MODELS["lec-ty-wan-3-0-w-1055"] = {
  kind: "video", icon: "AlibabaCloud.Color", tags: ["image", "video", "audio", "per_request"],
  parameters: {
    prompt: { type: "string", required: true },
    duration: { type: "integer", required: true, default: 5, min: 5, max: 30 },
    aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
    resolution: { type: "enum", default: "720p", values: ["720p", "480p", "1080p"] },
    images: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"] } },
    videos: { type: "array", constraints: { max_items: 5, url_schemes: ["http", "https"] } },
    audios: { type: "array", constraints: { max_items: 5, url_schemes: ["http", "https"] } },
  },
  billing: { billing_unit: "request", resolution_prices: { "480p": 3, "720p": 3, "1080p": 4 } },
};
MODELS["lec-vp-magi-2"] = {
  kind: "video", icon: "SandAI.Color", tags: ["image", "video", "audio", "per_request"],
  parameters: {
    prompt: { type: "string", required: true },
    duration: { type: "integer", required: true, default: 5, min: 5, max: 12 },
    aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
    images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"], mime_types: ["image/png", "image/jpeg", "image/webp"], max_bytes: 20971520 } },
    videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"], mime_types: ["video/mp4", "video/webm", "video/quicktime"], max_bytes: 20971520 } },
    audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"], mime_types: ["audio/aac", "audio/flac", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav"], max_bytes: 20971520 } },
  },
  billing: { billing_unit: "request", resolution_prices: { "1080p": 1.5 } },
};
MODELS["lec-zv-magi-2"] = {
  kind: "video", icon: "SandAI.Color", tags: ["image", "video", "audio", "per_request"],
  parameters: {
    prompt: { type: "string", required: true },
    duration: { type: "integer", default: 5, min: 5, max: 30 },
    aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
    images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
  },
  billing: { billing_unit: "request", resolution_prices: { "1080p": 3 } },
};
MODELS["lec-zy-magi-2"] = {
  kind: "video", icon: "SandAI.Color", tags: ["image", "audio", "per_request"],
  parameters: {
    prompt: { type: "string", required: true },
    duration: { type: "integer", required: true, default: 5, min: 4, max: 30 },
    aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "21:9", "4:3", "1:1", "3:4", "9:16"] },
    images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    videos: { type: "array", constraints: { max_items: 0, url_schemes: ["https"] } },
    audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
  },
  billing: { billing_unit: "request", resolution_prices: { "1080p": 3 } },
};

// Keep delisted wire profiles available to historical task queries.
for (const route of [
  "lec-ap-seedance-2-5-ot", "lec-mf-gemini-omni-1-2-flash", "lec-mw-wan-3-0-s",
  "lec-mw-seedance-2-5-slow", "lec-hj-seedance-2-5-1", "lec-hj-seedance-2-5-2",
  "lec-mf-seedance-2-5-mo", "lec-mf-magi-2", "lec-hj-magi-2",
  "lec-mg-seedance-2-5-3", "lec-qs-magi-2-1080p", "lec-zv-magi-2",
]) MODELS[route].retired = true;

const FIXED_VIDEO_OUTPUTS = {
  "lec-ac-magi-2": { resolution: "1080p" },
  "lec-ap-magi-2-12s": { resolution: "1080p" },
  "lec-ap-seedance-2-5-wj": { resolution: "720p" },
  "lec-hc-seedance-2-5-720p": { resolution: "720p" },
  "lec-hn-wan-3-0-lm": { resolution: "480p" },
  "lec-io-seedance-2-5": { resolution: "720p" },
  "lec-mf-seedance-2-5-mt": { resolution: "720p" },
  "lec-mw-wan-3-0-deal": { resolution: "480p" },
  "lec-tt-gemini-omni-1-2-flash": { resolution: "720p" },
  "lec-vg-sd-2-0-mini-cc": { resolution: "720p" },
  "lec-vg-sd-2-5-max": { duration: 30, resolution: "720p" },
  "lec-zv-seedance-2-5": { resolution: "720p" },
  "lec-mf-seedance-2-5-mo": { resolution: "720p" },
  "lec-vp-seedance-2-0-fast": { resolution: "720p" },
  "lec-mf-magi-2": { resolution: "1080p" },
  "lec-hj-magi-2": { resolution: "1080p" },
  "lec-hn-minimax-h3-max": { resolution: "768p" },
  "lec-mg-seedance-2-5-3": { resolution: "720p" },
  "lec-qs-magi-2-1080p": { resolution: "1080p" },
  "lec-vp-magi-2": { resolution: "1080p" },
  "lec-zv-magi-2": { resolution: "1080p" },
  "lec-zy-magi-2": { resolution: "1080p" },
  "lec-hj-seedance-2-5-1": { resolution: "480p" },
  "lec-hj-seedance-2-5-2": { resolution: "720p" },
  "lec-jw-seedance-2-5-full": { resolution: "720p" },
  "lec-jw-seedance-2-0-fast": { resolution: "720p" },
  "lec-mw-seedance-2-0-fast-stable": { resolution: "720p" },
  "lec-vg-sd-2-0-900-720p-fast": { resolution: "720p" },
  "lec-vg-sd-2-0-900-720p-mini": { resolution: "720p" },
  "lec-jw-magi-2": { resolution: "1080p" },
  "lec-jw-magi-2-sec": { resolution: "1080p" },
  "lec-ap-minimax-h3": { resolution: "720p" },
  "lec-mg-magi-2": { resolution: "1080p" },
  "lec-seedance-2-0-full-933-720p": { resolution: "720p" },
  "lec-ny-seedance-2-5": { resolution: "720p", duration: 30 },
  "lec-vg-minimax-h3-2k": { resolution: "1440p" },
  "lec-am-seedance-2-0-fast-dola": { resolution: "720p", duration: 15 },
  "lec-mf-seedance-2-0-fast-yb903": { resolution: "720p" },
  "lec-vg-seedance-2-0-full-933": { resolution: "720p" },
  "lec-ap-kling-4-yz": { resolution: "720p" },
  "lec-am-wan-3-0-480p": { resolution: "480p" },
  "lec-wan-3-0-h2": { resolution: "480p" },
  "lec-ap-wan-3-0-720p": { resolution: "720p" },
  "lec-qs-wan-3-0-cc-720p": { resolution: "720p" },
  "lec-haya-seedance-2-5-vc-480p": { resolution: "480p" },
  "lec-haya-seedance-2-5-m": { resolution: "720p" },
  "lec-shuikule-seedance-2-5-bd": { resolution: "720p" },
  "lec-vp-seedance-2-5-flash-t": { resolution: "480p" },
  "lec-haya-seedance-2-5-xg-480p": { resolution: "480p" },
  "lec-hc-seedance-2-0-903": { resolution: "720p" },
  "lec-md-seedance-2-0-900-720p": { resolution: "720p" },
  "lec-md-seedance-2-5-900-720p": { resolution: "720p" },
  "lec-mj-seedance-2-5-fd-720p": { resolution: "720p" },
  "lec-vg-seedance-2-0-fast-cc": { resolution: "720p" },
  "lec-vg-seedance-2-5-op": { resolution: "720p" },
  "lec-md-seedance-2-0-fast-900-720p": { resolution: "720p" },
  "lec-mf-seedance-2-5-30ref": { resolution: "720p" },
  "lec-mg-seedance-2-5": { resolution: "720p" },
  "lec-rs-seedance-2-0-fast": { resolution: "720p" },
  "lec-seedance-2-0-fast-933-720p": { resolution: "720p" },
  "lec-seedance-2-0-full-933-720p": { resolution: "720p" },
  "lec-seedance-2-0-mini-b1-480p": { resolution: "480p" },
  "lec-seedance-2-0-mini-c9-933-720p": { resolution: "720p" },
  "lec-seedance-2-5-301010": { resolution: "720p", duration: 30 },
  "lec-ty-seedance-2-0-full-933-w-720p": { resolution: "720p" },
  "lec-vp-seedance-2-5-301010-49": { resolution: "720p" },
  "lec-vp-seedance-2-5-bd": { resolution: "720p" },
  "lec-vv-seedance-2-5-r2": { resolution: "480p" },
  "lec-vv-seedance-2-5-r2-plus": { resolution: "720p" },
  "lec-vw-seedance-2-0-fast": { resolution: "720p", duration: 15 },
};

// Seedance vendor IDs and costs verified against LecAPI's authenticated model
// list, media catalog and public pricing on 2026-12-06. These IDs are private
// pool routes. Keep the existing Seedance-facing names and retail prices.
// MJS charges for reference clip duration. Only its text, image and audio
// generation requests are included until that input fee is metered by the pool.
const QN_VIDEO_ROUTES = {
  "lec-ap-qn-2-5-yz": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_second"],
    face_policy: "supported",
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 4, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "4:5", "5:4", "21:9", "9:21"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p", "1080p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "1080p": 1.75, "480p": 0.32, "720p": 0.45 } },
  },
  "lec-c1-qn-2-5-3010": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "audio", "per_request"],
    face_policy: "native",
    fixedOutput: { resolution: "720p", duration: 15 },
    parameters: {
      prompt: { type: "string", required: true, maxLength: 5000 },
      duration: { type: "integer", default: 15, min: 15, max: 15, values: [15] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 1.8 } },
  },
  "lec-ld-qn-2-5": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_request"],
    max_reference_total: 20,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 15000 },
      duration: { type: "integer", default: 5, min: 4, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 3.5 } },
  },
  "lec-haya-qn-2-5-m": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "audio", "per_second"],
    face_policy: "supported",
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true, maxLength: 5000 },
      duration: { type: "integer", default: 4, min: 4, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "720p": 0.35 } },
  },
  "lec-hc-qn-2-5-s": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_request"],
    face_policy: "native",
    max_reference_total: 50,
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true, maxLength: 5000 },
      duration: { type: "integer", default: 5, min: 5, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 5.5 } },
  },
  "lec-hn-qn-2-0-full-933-720p": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_request"],
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 4, max: 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 5.2 } },
  },
  "lec-hn-qn-2-0-mini-b1-480p": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "audio", "per_request"],
    face_policy: "supported",
    fixedOutput: { resolution: "480p" },
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 4, max: 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1"] },
      resolution: { type: "enum", default: "480p", values: ["480p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "480p": 1.5 } },
  },
  "lec-hn-qn-2-0-mini-c9-933-720p": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_request"],
    face_policy: "supported",
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 4, max: 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 2.5 } },
  },
  "lec-jw-qn-2-0-fast": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "per_request"],
    max_reference_total: 9,
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true, maxLength: 20000 },
      duration: { type: "integer", default: 5, min: 4, max: 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "auto"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 1 } },
  },
  "lec-ll-qn-2-0": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_second"],
    max_reference_total: 15,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 15000 },
      duration: { type: "integer", default: 5, min: 5, max: 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "auto"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.17, "720p": 0.27 } },
  },
  "lec-ll-qn-2-0-fast": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_second"],
    max_reference_total: 15,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 15000 },
      duration: { type: "integer", default: 4, min: 4, max: 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "auto"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.13, "720p": 0.17 } },
  },
  "lec-ll-qn-2-0-mini": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_second"],
    max_reference_total: 15,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 15000 },
      duration: { type: "integer", default: 4, min: 4, max: 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "auto"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.07, "720p": 0.12 } },
  },
  "lec-ll-qn-2-5": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_second"],
    max_reference_total: 50,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 15000 },
      duration: { type: "integer", default: 4, min: 4, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "auto"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.28, "720p": 0.5 } },
  },
  "lec-ll-qn-2-5-flash": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_second"],
    max_reference_total: 20,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 15000 },
      duration: { type: "integer", default: 4, min: 4, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "auto"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.17, "720p": 0.28 } },
  },
  "lec-md-qn-2-0-900-720p": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "per_request"],
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 5, max: 15, values: [5, 10, 15] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 1.2 } },
  },
  "lec-mf-qn-2-5-flash-gz": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_second"],
    max_reference_total: 20,
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 5, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.22, "720p": 0.3 }, video_reference_prices: { "480p": 0.44, "720p": 0.6 } },
  },
  "lec-mf-qn-2-5-gz": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_second"],
    max_reference_total: 50,
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 5, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p", "1080p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "1080p": 0.6, "480p": 0.28, "720p": 0.44 }, video_reference_prices: { "1080p": 1.2, "480p": 0.56, "720p": 0.88 } },
  },
  "lec-mg-qn-2-5-6": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_second"],
    audiovisual_requires_image: true,
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 5, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.3, "720p": 0.37 } },
  },
  "lec-mj-qn-2-5-vd-480p": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_request"],
    face_policy: "supported",
    max_reference_total: 50,
    fixedOutput: { resolution: "480p" },
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 4, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "480p": 3 } },
  },
  "lec-mjs-qn-2-0-fast": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "audio", "per_second"],
    max_reference_total: 15,
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", default: 5, min: 5, max: 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "720p": 0.12 } },
  },
  "lec-mjs-qn-2-0-full": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "audio", "per_second"],
    max_reference_total: 15,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", default: 5, min: 5, max: 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p", "1080p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "1080p": 0.3, "480p": 0.1, "720p": 0.15 } },
  },
  "lec-mjs-qn-2-0-mini": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "audio", "per_second"],
    max_reference_total: 15,
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true, maxLength: 8000 },
      duration: { type: "integer", default: 5, min: 5, max: 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "720p": 0.08 } },
  },
  "lec-mjs-qn-2-5": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "audio", "per_second"],
    max_reference_total: 50,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 15000 },
      duration: { type: "integer", default: 4, min: 4, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p", "1080p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "1080p": 0.6, "480p": 0.13, "720p": 0.25 } },
  },
  "lec-mjs-qn-2-5-flash": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "audio", "per_second"],
    max_reference_total: 20,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 15000 },
      duration: { type: "integer", default: 4, min: 4, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.1, "720p": 0.16 } },
  },
  "lec-mm-qn-2-5": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_request"],
    max_reference_total: 50,
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 4, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["auto", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 5 } },
  },
  "lec-rs-qn-2-0-fast": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "per_request"],
    face_policy: "supported",
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 5, max: 15, values: [5, 10, 15] },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 1 } },
  },
  "lec-shuikule-qn-2-5-bd": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_request"],
    max_reference_total: 50,
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true, maxLength: 45000 },
      duration: { type: "integer", default: 5, min: 4, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["auto", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 5.5 } },
  },
  "lec-shuikule-qn-2-5-m": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_second"],
    max_reference_total: 50,
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", default: 10, min: 5, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p", "1080p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "1080p": 0.6, "480p": 0.2, "720p": 0.32 } },
  },
  "lec-ty-qn-2-0-full-933-w-720p": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_request"],
    face_policy: "supported",
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 5, max: 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "4:3", "3:4", "1:1"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"], min_items: 1 }, required: true },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 3 } },
  },
  "lec-ty-qn-2-5-1050-flxd": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "audio", "per_request"],
    face_policy: "native",
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 5, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      resolution: { type: "enum", default: "480p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 10, url_schemes: ["https"], min_items: 1 }, required: true },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "480p": 4, "720p": 6 } },
  },
  "lec-vg-qn-2-0-full-933": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "audio", "per_request"],
    face_policy: "supported",
    max_reference_total: 12,
    audiovisual_requires_image: true,
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 4, max: 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 1.2 } },
  },
  "lec-vg-qn-2-0-mini-cc": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "audio", "per_request"],
    max_reference_total: 12,
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 5, min: 4, max: 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 0.8 } },
  },
  "lec-vg-qn-2-5-pa": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "audio", "per_second"],
    face_policy: "supported",
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 15, min: 4, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      resolution: { type: "enum", default: "720p", values: ["480p", "720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "480p": 0.24, "720p": 0.34 } },
  },
  "lec-vg-qn-2-5-vg-720p": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "audio", "per_request"],
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 4, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 5 } },
  },
  "lec-vg-qn-2-5-wd": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_second"],
    face_policy: "supported",
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 4, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "second", resolution_prices: { "720p": 0.7 } },
  },
  "lec-vp-qn-2-0-903": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "audio", "per_request"],
    face_policy: "supported",
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 4, max: 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16", "3:4", "4:3", "1:1"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 3.5 } },
  },
  "lec-vp-qn-2-0-933-s2": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "video", "audio", "per_request"],
    face_policy: "supported",
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 4, min: 4, max: 15 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["16:9", "9:16"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 3, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 4.5 } },
  },
  "lec-vw-qn-2-0-fast": {
    kind: "video", icon: "Doubao.Color",
    tags: ["image", "per_request"],
    fixedOutput: { resolution: "720p", duration: 15 },
    parameters: {
      prompt: { type: "string", required: true },
      duration: { type: "integer", default: 15, min: 15, max: 15 },
      aspect_ratio: { type: "enum", default: "auto", values: ["auto", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 9, url_schemes: ["https"], min_items: 1 }, required: true },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 0.9 } },
  },
};

// The older profiles are retained for polling and historical usage settlement.
const LEGACY_SEEDANCE_WIRE = /^lec-.*(?:seedance|sd)-2-[05](?:-|$)/;
for (const [wire, profile] of Object.entries(MODELS)) {
  if (LEGACY_SEEDANCE_WIRE.test(wire)) profile.retired = true;
}
for (const [wire, profile] of Object.entries(QN_VIDEO_ROUTES)) {
  MODELS[wire] = profile;
  if (profile.fixedOutput) FIXED_VIDEO_OUTPUTS[wire] = profile.fixedOutput;
}

// Private vendor IDs are submitted only through their public pool.
const INTERNAL_VIDEO_MODELS = new Set([
  ...Object.keys(QN_VIDEO_ROUTES),
  "lec-qora-seedance-2-5-flash", "lec-vg-sd-2-0-mini-cc",
  "lec-rs-seedance-2-0-fast", "lec-vw-seedance-2-0-fast", "lec-vg-seedance-2-0-full-933",
  "lec-vp-seedance-2-0-fast", "lec-jw-seedance-2-0-fast", "lec-mw-seedance-2-0-fast-stable", "lec-vg-sd-2-0-900-720p-fast", "lec-vg-sd-2-0-900-720p-mini",
]);
// The operator edits the same upstream profile data the request builder uses.
const configuredRoutes = configureModelTable("routes", Object.fromEntries(Object.entries(MODELS).map(([wire, profile]) => [wire, {
  ...profile,
  ...(FIXED_VIDEO_OUTPUTS[wire] ? { fixedOutput: FIXED_VIDEO_OUTPUTS[wire] } : {}),
  ...(INTERNAL_VIDEO_MODELS.has(wire) ? { privateRoute: true } : {}),
  ...(["lec-sl-midjourney", "lec-sl-midjourney-niji", "lec-ty-seedream-5-pro", "lec-ty-seedream-5-5"].includes(wire) ? { asyncImage: true } : {}),
}])), { kind: "mediaRoutes", retire: true, optional: ["capabilityTemplate", "publicId"] }, (profile, wire, previous) => {
  if (!["image", "video"].includes(profile.kind) || !profile.parameters || !profile.billing || !Array.isArray(profile.tags))
    throw new Error("Missing model capability profile: " + wire);
  const { billing, parameters } = profile;
  if (profile.capabilityTemplate && !Object.hasOwn(MODELS, profile.capabilityTemplate)) throw new Error("Unknown request template: " + wire);
  if (profile.publicId !== undefined && (typeof profile.publicId !== "string" || !profile.publicId.trim() || /[,/\\\s]/.test(profile.publicId))) throw new Error("Invalid public model ID: " + wire);
  if (!["request", "second", "million_tokens", "image"].includes(billing.billing_unit)) throw new Error("Invalid billing unit: " + wire);
  if (previous && (profile.kind !== previous.kind || billing.billing_unit !== previous.billing.billing_unit))
    throw new Error("Use a new model ID when changing its protocol or billing unit: " + wire);
  for (const [name, parameter] of Object.entries(parameters)) {
    if (!["string", "integer", "number", "boolean", "enum", "array"].includes(parameter.type)) throw new Error("Invalid parameter type: " + wire + "." + name);
    if (name === "duration" || name === "n") {
      const limit = name === "n" ? 128 : 3600;
      if (parameter.min !== undefined || parameter.max !== undefined)
        validateConfigBounds(parameter.min ?? 1, parameter.max ?? limit, wire + "." + name, limit);
      if (parameter.values?.some(n => !Number.isSafeInteger(n) || n < 1 || n > limit)) throw new Error("Invalid quantity: " + wire + "." + name);
    }
    if (parameter.type === "enum" && (!Array.isArray(parameter.values) || !parameter.values.length)) throw new Error("No choices for " + name);
    if (parameter.values && parameter.default !== undefined && !parameter.values.includes(parameter.default)) throw new Error("Default value is not a supported choice: " + wire + "." + name);
    if (parameter.min !== undefined && parameter.max !== undefined && parameter.min > parameter.max) throw new Error("Invalid range: " + wire + "." + name);
    if (typeof parameter.default === "number" && !parameter.values && parameter.default !== -1 &&
        (parameter.default < (parameter.min ?? -Infinity) || parameter.default > (parameter.max ?? Infinity)))
      throw new Error("Default value is outside the supported range: " + wire + "." + name);
    if (parameter.constraints?.max_items !== undefined) validateConfigBounds(parameter.constraints.min_items ?? 0, parameter.constraints.max_items, wire + "." + name, 128);
  }
  for (const [key, rates] of Object.entries(billing)) if (key !== "billing_unit" && typeof rates !== "boolean") validateConfigRates(rates, wire + "." + key);
  if (billing.billing_unit === "million_tokens") {
    for (const resolution of parameters.resolution?.values ?? []) {
      const rate = billing.token_prices_per_million?.[resolution];
      if (!Number.isFinite(billing.tokens_per_second?.[resolution]) || billing.tokens_per_second[resolution] <= 0 || !Number.isFinite(rate?.with_video) || !Number.isFinite(rate?.without_video)) throw new Error("Missing token rate: " + wire + " " + resolution);
    }
  }
  if (billing.resolution_prices && parameters.resolution?.values?.some(r => !Object.hasOwn(billing.resolution_prices, r)))
    throw new Error("Missing resolution price: " + wire);
  const fixed = profile.fixedOutput;
  if (fixed?.resolution !== undefined && parameters.resolution && !parameters.resolution.values.includes(fixed.resolution)) throw new Error("Fixed output resolution is not supported: " + wire);
  if (fixed?.duration !== undefined) validateConfigBounds(1, fixed.duration, wire + ".fixedOutput.duration");
});
for (const [wire, profile] of Object.entries(configuredRoutes)) {
  MODELS[wire] = profile;
  if (profile.fixedOutput) FIXED_VIDEO_OUTPUTS[wire] = profile.fixedOutput;
  else delete FIXED_VIDEO_OUTPUTS[wire];
  if (profile.privateRoute) INTERNAL_VIDEO_MODELS.add(wire);
  else INTERNAL_VIDEO_MODELS.delete(wire);
}

// Published IDs and established route affinities survive catalog refreshes.
// Known siblings may replace a removed anchor without renaming the pool.
// Add new siblings only after verifying the full request contract and price schedule match.
const legacyVideoPools = {
  "seedance-2-5-01": ["seedance-2-5-request-660", "lec-mm-seedance-2-5", "lec-mm-seedance-2-5-full", "lec-mg-seedance-2-5", "lec-vp-seedance-2-5-301010-49", "lec-mj-seedance-2-5-bd-720p", "lec-mj-seedance-2-5-qn", "lec-zy-seedance-2-5-discount"],
  "seedance-2-5-02": ["seedance-2-5-request-720", "lec-mf-seedance-2-5-30ref", "lec-hc-seedance-2-5-3010"],
  "seedance-2-5-03": ["seedance-2-5-request-600-480p-480-1080p-960-4k-1080", "lec-seedance-2-5-301010", "lec-zy-seedance-2-5-discount2"],
  "seedance-2-5-04": ["seedance-2-5-request-600-480p-600", "lec-mf-seedance-2-5-x", "lec-haya-seedance-2-5-xg-480p"],
  "seedance-2-0-01": ["seedance-2-0-request-420", "lec-vp-seedance-2-0-903", "lec-ty-seedance-2-0-full-933-w-720p"],
  "seedance-2-0-02": ["seedance-2-0-request-540", "lec-vp-seedance-2-0-933-s2", "lec-seedance-2-0-fast-933-720p"],
};

const legacyPoolConfig = configureModelTable("legacyPools", Object.fromEntries(Object.entries(legacyVideoPools).map(([id, [anchor, ...routes]]) => [id, { anchor, routes }])), { kind: "legacyPools", retire: true }, (row, id, previous) => {
  if (!previous || row.anchor !== previous.anchor || !Array.isArray(row.routes) || row.routes.some(wire => !Object.hasOwn(MODELS, wire)))
    throw new Error("Invalid legacy pool membership: " + id);
});
const VIDEO_POOLS = Object.fromEntries(Object.entries(legacyPoolConfig).map(([id, row]) => [id, [row.anchor, ...(row.retired ? [] : row.routes)]]));

const SEEDANCE_REQUEST_SERIES = {
  "seedance-2-5-per-request": ["sd25", "Seedance 2.5"],
  "seedance-2-5-flash-per-request": ["sd25-flash", "Seedance 2.5 Flash"],
  "seedance-2-0-per-request": ["sd2", "Seedance 2.0"],
  "seedance-2-0-fast-per-request": ["sd2-fast", "Seedance 2.0 Fast"],
  "seedance-2-0-mini-per-request": ["sd2-mini", "Seedance 2.0 Mini"],
};
// @begin price-book.js
// A versioned, data-only override for flat Seedance video offers. The admin editor
// replaces only this JSON literal. Keep technical capability profiles in the driver.
const offerBook = /*@offer-book*/{"version":"1.33.0","changes":[]}/*@end-offer-book*/;
const offerRows = [];
const offerOverrides = new Map(offerBook.changes.map(change => [change.wire + "\n" + change.resolution, change]));
// Separate launch prices for each Seedance 2.0 variant, in CNY fen.
const seedance20Prices = {
  sd2: { "720p": [290, 380] },
  "sd2-fast": { "720p": [80, 150] },
  "sd2-mini": { "480p": [170], "720p": [100, 270] },
};
const seedance25Prices = [400, 550];

function seedanceOffer(wire, resolution, series, costFen, saleFen = null, canClone = false) {
  const change = offerOverrides.get(wire + "\n" + resolution);
  if (change) ({ costFen, saleFen } = change);
  for (const value of [costFen, saleFen]) {
    if (value !== null && (!Number.isSafeInteger(value) || value < 1 || value > 1000000)) throw new Error("Invalid per-video price in fen");
  }
  if (costFen === null && saleFen === null) throw new Error("Supply a cost or a fixed sale price");
  if (saleFen !== null && costFen !== null && saleFen < costFen) throw new Error("Sale price is below the upstream cost");
  const prices = seedance20Prices[series]?.[resolution];
  let retailFen = saleFen;
  if (retailFen === null && prices) {
    retailFen = prices.find(price => costFen < price) ?? null;
  } else if (retailFen === null && !Object.hasOwn(seedance20Prices, series)) {
    const [value, premium] = seedance25Prices;
    if (costFen < value) retailFen = value;
    else if (costFen <= premium) retailFen = premium;
  }
  const price = retailFen === null ? 0 : retailFen / 100;
  const tierIndex = (prices ?? seedance25Prices).indexOf(retailFen);
  const label = ["特惠低价", "高级稳定版"][tierIndex] ?? "";
  const row = { wire, resolution, costFen, saleFen, price, label,
    enabled: retailFen !== null && (change?.enabled ?? true),
    model: retailFen === null ? "" : `${series}-${resolution}-per-video-${price}`,
    canClone, aliases: [wire], template: change?.template || "" };
  offerRows.push(row);
  return row;
}

function seedanceTierName(title, resolution, label) {
  return label ? `${title} · ${resolution} · ${label}` : `${title} · ${resolution}`;
}

export function listPricingOffers() { return offerRows; }
// @end price-book.js
const SEEDANCE_REQUEST_TIERS = {};
const CUSTOM_VIDEO_MODEL_ID = /^lecapi-[a-z0-9][a-z0-9_.-]{0,88}$/;
const SEEDANCE_POOLS = {
  "seedance-2-0-per-request": [
    "lec-vp-qn-2-0-903", "lec-vp-qn-2-0-933-s2", "lec-vg-qn-2-0-full-933",
    "lec-ty-qn-2-0-full-933-w-720p", "lec-hn-qn-2-0-full-933-720p",
  ],
  "seedance-2-0-fast-per-request": [
    "lec-rs-qn-2-0-fast", "lec-vw-qn-2-0-fast", "lec-jw-qn-2-0-fast",
  ],
  "seedance-2-0-mini-per-request": [
    "lec-hn-qn-2-0-mini-b1-480p", "lec-hn-qn-2-0-mini-c9-933-720p", "lec-vg-qn-2-0-mini-cc",
    "lec-md-qn-2-0-900-720p",
  ],
  "seedance-2-0-per-second": ["lec-ll-qn-2-0", "lec-mjs-qn-2-0-full"],
  "seedance-2-0-fast-per-second": ["lec-ll-qn-2-0-fast", "lec-mjs-qn-2-0-fast"],
  "seedance-2-0-mini-per-second": ["lec-ll-qn-2-0-mini", "lec-mjs-qn-2-0-mini"],
  "seedance-2-0-per-token": ["lec-ap-seedance-2-0-ot"],
  "seedance-2-0-fast-per-token": ["lec-ap-seedance-2-0-ot-fast"],
  "seedance-2-0-mini-per-token": ["lec-ap-seedance-2-0-ot-mini"],
  "seedance-2-5-per-request": [
    "lec-c1-qn-2-5-3010", "lec-mj-qn-2-5-vd-480p",
    "lec-hc-qn-2-5-s", "lec-mm-qn-2-5", "lec-shuikule-qn-2-5-bd",
    "lec-vg-qn-2-5-vg-720p", "lec-ty-qn-2-5-1050-flxd",
  ],
  "seedance-2-5-flash-per-request": ["lec-ld-qn-2-5"],
  "seedance-2-5-per-second": [
    "lec-ll-qn-2-5", "lec-haya-qn-2-5-m", "lec-ap-qn-2-5-yz",
    "lec-mg-qn-2-5-6", "lec-vg-qn-2-5-pa", "lec-vg-qn-2-5-wd",
    "lec-mf-qn-2-5-gz", "lec-shuikule-qn-2-5-m", "lec-mjs-qn-2-5",
  ],
  "seedance-2-5-per-token": ["lec-ap-seedance-2-5-ot"],
  "seedance-2-5-flash-per-second": [
    "lec-ll-qn-2-5-flash", "lec-mf-qn-2-5-flash-gz", "lec-mjs-qn-2-5-flash",
  ],
};

// Customer prices are in CNY for the site's 1:1 billing setup. Route costs do
// not participate in the pooled customer's bill.
const SEEDANCE_PRICES = {
  "seedance-2-0-per-request": {
    billing_unit: "request", resolution_prices: { "720p": 2.9 }, video_reference_prices: { "720p": 3.3 },
  },
  "seedance-2-0-fast-per-request": {
    billing_unit: "request", resolution_prices: { "720p": 1.9 }, video_reference_prices: { "720p": 4.8 },
  },
  "seedance-2-0-mini-per-request": {
    billing_unit: "request", resolution_prices: { "480p": 1.8, "720p": 3 },
  },
  "seedance-2-0-per-second": {
    billing_unit: "second", resolution_prices: { "480p": 0.26, "720p": 0.35, "1080p": 0.57 },
    video_reference_prices: { "480p": 0.26, "720p": 0.35, "1080p": 1.13 },
  },
  "seedance-2-0-fast-per-second": {
    billing_unit: "second", resolution_prices: { "480p": 0.20, "720p": 0.25 },
  },
  "seedance-2-0-mini-per-second": {
    billing_unit: "second", resolution_prices: { "480p": 0.10, "720p": 0.15 },
  },
  "seedance-2-0-per-token": {
    billing_unit: "million_tokens", token_prices_per_million: {
      "720p": { without_video: 29.1456, with_video: 17.7408 }, "1080p": { without_video: 32.3136, with_video: 19.6416 },
    },
  },
  "seedance-2-0-fast-per-token": {
    billing_unit: "million_tokens", token_prices_per_million: { "720p": { without_video: 23.4432, with_video: 13.9392 } },
  },
  "seedance-2-0-mini-per-token": {
    billing_unit: "million_tokens", token_prices_per_million: { "720p": { without_video: 14.5728, with_video: 8.8704 } },
  },
  "seedance-2-5-per-request": {
    billing_unit: "request",
    resolution_prices: { "480p": 4.2, "720p": 5.5 },
  },
  "seedance-2-5-flash-per-request": {
    billing_unit: "request", resolution_prices: { "720p": 4 },
  },
  "seedance-2-5-per-second": {
    billing_unit: "second",
    resolution_prices: { "480p": 0.29, "720p": 0.39, "1080p": 0.65, "4k": 2.60 },
    video_reference_prices: { "480p": 0.29, "720p": 0.39, "1080p": 0.65, "4k": 2.60 },
    // Keep measuring 1080p input for administrator expressions. Its eligible route has no input fee.
    video_reference_input_prices: { "480p": 0.22, "720p": 0.31, "1080p": 0, "4k": 2.7 },
  },
  "seedance-2-5-per-token": {
    billing_unit: "million_tokens",
    token_prices_per_million: {
      "720p": { without_video: 44.352, with_video: 26.6112 },
      "1080p": { without_video: 48.7872, with_video: 29.1456 },
    },
  },
  "seedance-2-5-flash-per-second": {
    billing_unit: "second",
    resolution_prices: { "480p": 0.25, "720p": 0.35 },
  },
};

// Each capped tier uses the published sale price as its routing ceiling.
const SEEDANCE_COST_LIMITS = {
  "seedance-2-5-per-request": { "480p": "inclusive", "720p": "inclusive" },
  "seedance-2-5-per-second": { "480p": "inclusive", "720p": "inclusive", "1080p": "strict", "4k": "inclusive" },
  "seedance-2-5-flash-per-second": { "480p": "strict", "720p": "strict" },
  "seedance-2-0-per-second": { "480p": "strict", "720p": "strict" },
  "seedance-2-0-fast-per-second": { "480p": "strict", "720p": "strict" },
  "seedance-2-0-mini-per-second": { "480p": "strict", "720p": "strict" },
};

const WAN_POOLS = {
  "wan-3-0-per-request": ["lec-hn-wan-3-0-lm", "lec-mw-wan-3-0-deal", "lec-am-wan-3-0-480p", "lec-wan-3-0-h2", "lec-mw-wan-3-0-s", "lec-vp-wan-3-0-native"],
  "wan-3-0-per-second": ["lec-ml-wan-3", "lec-aj-wan-3-0"],
  "wan-3-0-prime-per-second": ["lec-aj-wan-3-0-prime"],
};
const WAN_PRICES = {
  "wan-3-0-per-request": {
    billing_unit: "request", resolution_prices: { "480p": 3, "720p": 4, "1080p": 4.2 },
  },
  "wan-3-0-per-second": {
    billing_unit: "second", resolution_prices: { "480p": 0.22, "720p": 0.39, "1080p": 0.74 },
    video_reference_input_prices: { "480p": 0.22, "720p": 0.39, "1080p": 0.74 },
  },
  "wan-3-0-prime-per-second": {
    billing_unit: "second", resolution_prices: { "480p": 0.3, "720p": 0.6, "1080p": 1.18 },
    video_reference_input_prices: { "480p": 0.3, "720p": 0.6, "1080p": 1.18 },
  },
};

function configureVideoPools(id, pools, prices, kind) {
  const records = Object.fromEntries(Object.entries(pools).map(([name, routes]) => [name, {
    routes, billing: prices[name],
    ...(SEEDANCE_COST_LIMITS[name] ? { costLimits: SEEDANCE_COST_LIMITS[name] } : {}),
    ...(SEEDANCE_REQUEST_SERIES[name] ? { retailSeries: SEEDANCE_REQUEST_SERIES[name] } : {}),
  }]));
  const configured = configureModelTable(id, records, { kind, retire: true }, (row, name, previous) => {
    if (!previous && Object.hasOwn(MODELS, name)) throw new Error("Pool ID conflicts with an upstream model: " + name);
    if (!row.billing || !["request", "second", "million_tokens"].includes(row.billing.billing_unit)) throw new Error("Invalid pool billing unit: " + name);
    if (previous && row.billing.billing_unit !== previous.billing.billing_unit) throw new Error("Use a new pool ID to change billing units: " + name);
    if (!Array.isArray(row.routes) || (!row.retired && !row.routes.length) || new Set(row.routes).size !== row.routes.length ||
        row.routes.some(wire => !Object.hasOwn(MODELS, wire) || MODELS[wire].kind !== "video" || MODELS[wire].billing.billing_unit !== row.billing.billing_unit))
      throw new Error("Select distinct video routes with matching billing units: " + name);
    for (const [field, rates] of Object.entries(row.billing)) if (field !== "billing_unit") validateConfigRates(rates, name + "." + field);
    if (row.billing.billing_unit === "million_tokens") {
      const rates = Object.values(row.billing.token_prices_per_million ?? {});
      if (!rates.length || rates.some(rate => !Number.isFinite(rate.with_video) || !Number.isFinite(rate.without_video))) throw new Error("Missing token rate: " + name);
    } else if (!row.billing.resolution_prices || Object.values(row.billing.resolution_prices).some(rate => typeof rate !== "number")) throw new Error("Missing pool prices: " + name);
    if (row.costLimits && Object.values(row.costLimits).some(mode => !["strict", "inclusive"].includes(mode))) throw new Error("Invalid route cost limit: " + name);
    if (JSON.stringify(row.retailSeries ?? null) !== JSON.stringify(previous?.retailSeries ?? null) && row.retailSeries)
      throw new Error("Copy a non-retail pool for a new stable model ID: " + name);
  });
  for (const [name, row] of Object.entries(configured)) {
    pools[name] = row.retired ? [] : row.routes;
    prices[name] = row.billing;
    if (row.costLimits) SEEDANCE_COST_LIMITS[name] = row.costLimits;
    else delete SEEDANCE_COST_LIMITS[name];
    if (row.retailSeries) SEEDANCE_REQUEST_SERIES[name] = row.retailSeries;
    else delete SEEDANCE_REQUEST_SERIES[name];
  }
}
configureVideoPools("seedancePools", SEEDANCE_POOLS, SEEDANCE_PRICES, "videoPools");
configureVideoPools("wanPools", WAN_POOLS, WAN_PRICES, "videoPools");

const pricePolicy = configureModelTable("pricePolicy", { default: { markup: 1.2, requestMarkupCap: 0.5 } }, { kind: "pricing" }, (row, key) => {
  if (key !== "default" || !Number.isFinite(row.markup) || row.markup < 1 || row.markup > 100 || !Number.isFinite(row.requestMarkupCap) || row.requestMarkupCap < 0)
    throw new Error("Invalid markup policy");
}).default;
const PRICE_MARKUP = pricePolicy.markup;
const TEMP_REQUEST_MARKUP_CAP = pricePolicy.requestMarkupCap;

function roundedSalePrice(markedUpPrice, unit) {
  const scale = unit === "second" ? 100 : 10;
  return Math.ceil(Number((markedUpPrice * scale).toFixed(10))) / scale;
}

function compatibleVideoRates(pool, candidate) {
  if (pool.unit !== candidate.unit || pool.durationKey !== candidate.durationKey) return false;
  const shared = candidate.rates.filter(([res]) => pool.anchors[res] !== undefined);
  return shared.length > 0 && shared.every(([res, rate]) => {
    const anchor = pool.anchors[res];
    if (pool.unit === "second") return rate === anchor;
    // Round once after averaging. Compare the marked-up, unrounded rates.
    const delta = Number(((rate - anchor) * PRICE_MARKUP).toFixed(10));
    return delta >= -0.5 && delta <= 0.2;
  });
}

function addVideoRoute(pool, candidate) {
  for (const [resolution, price] of candidate.rates) {
    pool.anchors[resolution] ??= price;
    (pool.prices[resolution] ??= []).push(price);
  }
  pool.routes.push(candidate.vendorModel);
}

function compareVideoCapabilities(left, right) {
  const a = Object.values(MODELS[left].parameters).filter((parameter) => parameter.constraints?.max_items !== 0);
  const b = Object.values(MODELS[right].parameters).filter((parameter) => parameter.constraints?.max_items !== 0);
  const breadth = (parameters) => parameters.reduce((sum, parameter) => sum + (parameter.type === "enum" ? parameter.values.length : parameter.constraints?.max_items ?? 0), 0);
  const leftDurations = MODELS[left].parameters.duration?.values;
  const rightDurations = MODELS[right].parameters.duration?.values;
  return b.length - a.length || (leftDurations && rightDurations ? rightDurations.length - leftDurations.length : 0) || breadth(b) - breadth(a);
}

function videoRouteResolutions(vendorModel) {
  const fixed = FIXED_VIDEO_OUTPUTS[vendorModel]?.resolution;
  const profile = MODELS[vendorModel];
  return fixed ? [fixed] : profile.parameters.resolution?.values ?? Object.keys(profile.billing.resolution_prices ?? {});
}

function videoOutputRate(billing, resolution, withVideo = false) {
  if (withVideo && billing.video_reference_prices?.[resolution] !== undefined) return billing.video_reference_prices[resolution];
  if (billing.resolution_prices) return billing.resolution_prices[resolution];
  return billing.price_per_request ?? billing.equivalent_second_price;
}

function withinVideoCostLimit(mode, cost, price) {
  return Number.isFinite(cost) && cost > 0 && Number.isFinite(price) &&
    (mode === "inclusive" ? cost <= price : cost < price);
}

// The catalog and submission must agree on which routes accept video input at this resolution.
function videoPoolAcceptsRate(profile, candidate, resolution, withVideo) {
  const billing = profile.billing;
  const cost = videoOutputRate(candidate.billing, resolution, withVideo);
  const limit = profile.costLimits?.[resolution];
  if (limit && !withinVideoCostLimit(limit, cost, billing.resolution_prices[resolution])) return false;
  if (!profile.limitRouteCost || !billing.resolution_prices) return true;
  return withinVideoCostLimit("strict", cost, videoOutputRate(billing, resolution, withVideo)) &&
    (!withVideo || !candidate.bill_reference_videos || billing.video_reference_input_prices?.[resolution] >= cost);
}

function poolRouteResolutions(profile, route) {
  return profile.routeResolutions?.[route] ?? videoRouteResolutions(route);
}

function videoPoolProfile(routes, resolutions, billing) {
  routes.sort(compareVideoCapabilities);
  const preferred = MODELS[routes[0]];
  const resolution = resolutions.includes("720p") ? "720p" : resolutions[0];
  const parameters = { ...preferred.parameters, resolution: { type: "enum", default: resolution, values: resolutions } };
  for (const field of ["images", "videos", "audios"]) {
    const supported = routes.map((route) => MODELS[route].parameters[field]).filter((parameter) => parameter && parameter.constraints?.max_items !== 0);
    if (!supported.length) continue;
    const best = supported.reduce((a, b) => (b.constraints?.max_items ?? 0) > (a.constraints?.max_items ?? 0) ? b : a);
    const required = routes.every((route) => MODELS[route].parameters[field]?.required);
    parameters[field] = { ...best, required, constraints: { ...best.constraints, min_items: required ? best.constraints?.min_items : undefined } };
  }
  const { privateRoute, publicId, asyncImage, ...base } = preferred;
  return {
    ...base,
    parameters,
    billing,
    tags: routes.flatMap((route) => MODELS[route].tags).filter((tag) => ["image", "video", "audio", "per_request", "per_second", "per_token"].includes(tag)),
    routes,
  };
}

// Preserve legacy price compatibility only among explicitly listed siblings.
// A catalog refresh must not attach an unreviewed route based on price alone.
for (const [model, [legacy, ...siblings]] of Object.entries(VIDEO_POOLS)) {
  const pool = { unit: "request", durationKey: undefined, anchors: {}, prices: {}, routes: [] };
  for (const vendorModel of siblings) {
    const profile = MODELS[vendorModel];
    if (!profile || profile.retired || profile.kind !== "video") continue;
    const billing = profile.billing;
    const unit = billing.billing_unit;
    if (!["request", "second"].includes(unit)) continue;
    if (profile.source_duration || profile.bill_reference_videos || billing.duration_prices || billing.video_reference_prices) continue;
    const resolutions = videoRouteResolutions(vendorModel);
    const baseRate = unit === "request" ? billing.price_per_request : billing.equivalent_second_price;
    const rates = resolutions.map((resolution) => [resolution, billing.resolution_prices ? billing.resolution_prices[resolution] : baseRate]);
    if (!rates.length || rates.some(([, rate]) => !Number.isFinite(rate) || rate <= 0)) continue;
    const duration = profile.parameters.duration;
    // Pooled per-second settlement validates reported duration using the
    // representative's contract. Exclude extra charges and mismatched limits.
    if (unit === "second" && !duration) continue;
    const durationKey = unit === "second" ? JSON.stringify([duration.min, duration.max, duration.values]) : "";
    const candidate = { vendorModel, unit, durationKey, rates };
    if (!pool.routes.length) {
      pool.unit = unit;
      pool.durationKey = durationKey;
    } else if (!compatibleVideoRates(pool, candidate)) {
      // A repriced sibling that falls outside the legacy tolerance stays standalone.
      continue;
    }
    addVideoRoute(pool, candidate);
  }
  const { unit, prices, routes } = pool;
  if (!routes.length) {
    MODELS[model] = { kind: "video", poolUnavailable: true, historicalPool: true, parameters: { duration: { min: 4, max: 30 } }, billing: { billing_unit: unit }, tags: [] };
    MODELS[legacy] = { ...MODELS[model], legacyPool: true };
    continue;
  }
  const resolutions = Object.keys(prices).sort((a, b) => parseInt(a, 10) * (a.endsWith("k") ? 1000 : 1) - parseInt(b, 10) * (b.endsWith("k") ? 1000 : 1));
  const resolutionPrices = Object.fromEntries(resolutions.map((res) => {
    const rates = prices[res];
    return [res, rates.reduce((sum, rate) => sum + rate, 0) / rates.length];
  }));
  MODELS[model] = videoPoolProfile(routes, resolutions, { billing_unit: unit, resolution_prices: resolutionPrices });
  // Legacy names are only advertised as channel mappings, not plugin models.
  MODELS[legacy] = { ...MODELS[model], legacyPool: true };
  for (const route of routes) INTERNAL_VIDEO_MODELS.add(route);
}

// Route edits can restrict a reviewed profile at one resolution. The same
// parameters drive advertised limits, normalization and fallback eligibility.
function seedanceOfferParameters(wire, resolution, offer) {
  const parameters = MODELS[wire].parameters;
  const duration = parameters.duration;
  const aspectRatio = parameters.aspect_ratio;
  const minSeconds = FIXED_VIDEO_OUTPUTS[wire]?.duration ?? duration.min;
  const maxSeconds = FIXED_VIDEO_OUTPUTS[wire]?.duration ?? duration.max;
  const change = offerOverrides.get(wire + "\n" + resolution);
  offer.limits = { minSeconds, maxSeconds, aspectRatios: aspectRatio.values };
  if (!change) return parameters;
  const { maxSeconds: cap, aspectRatios: ratios } = change;
  if (cap !== undefined && (!Number.isSafeInteger(cap) || cap < minSeconds || cap > maxSeconds))
    throw new Error("Duration must be within the capability profile's range");
  if (ratios !== undefined && (!Array.isArray(ratios) || !ratios.length || new Set(ratios).size !== ratios.length ||
      ratios.some(ratio => !aspectRatio.values.includes(ratio))))
    throw new Error("Select supported aspect ratios from the capability profile");
  if (cap !== undefined) offer.maxSeconds = cap;
  if (ratios !== undefined) offer.aspectRatios = ratios;
  if (cap === undefined && ratios === undefined) return parameters;
  const values = duration.values?.filter(seconds => seconds <= (cap ?? maxSeconds));
  return {
    ...parameters,
    duration: { ...duration, max: cap ?? maxSeconds, ...(values ? { values } : {}),
      default: duration.default <= (cap ?? maxSeconds) ? duration.default : values?.[0] ?? minSeconds },
    aspect_ratio: { ...aspectRatio, values: ratios ?? aspectRatio.values },
  };
}

// Clone the original route contract into a single resolved quote. Keep the
// original pool membership for historical tasks and the vendor wire on new orders.
const seedanceOfferRoutes = Object.fromEntries(Object.keys(SEEDANCE_REQUEST_SERIES).map(model => [model, [...SEEDANCE_POOLS[model]]]));
const clonedSeedanceRoutes = new Map();
for (const { wire, resolution, template } of offerBook.changes) {
  if (!template) continue;
  const model = Object.keys(seedanceOfferRoutes).find(name => SEEDANCE_POOLS[name].includes(template));
  if (!model || MODELS[template].retired || !videoRouteResolutions(template).includes(resolution) ||
      Object.keys(MODELS).some(name => name.toLowerCase() === wire.toLowerCase()) ||
      Object.hasOwn(SEEDANCE_POOLS, wire) || Object.hasOwn(WAN_POOLS, wire) || Object.hasOwn(VIDEO_POOLS, wire))
    throw new Error("Invalid upstream offer template");
  const source = MODELS[template];
  MODELS[wire] = { ...source, capabilityTemplate: template,
    parameters: { ...source.parameters, resolution: { ...source.parameters.resolution, type: "enum", default: resolution, values: [resolution] } },
    billing: { ...source.billing, resolution_prices: { [resolution]: videoOutputRate(source.billing, resolution) } },
  };
  if (Object.hasOwn(FIXED_VIDEO_OUTPUTS, template)) FIXED_VIDEO_OUTPUTS[wire] = FIXED_VIDEO_OUTPUTS[template];
  seedanceOfferRoutes[model].push(wire);
  clonedSeedanceRoutes.set(wire, MODELS[wire]);
}

const customModels = new Map();
for (const [model, candidates] of Object.entries({ ...SEEDANCE_POOLS, ...WAN_POOLS })) {
  const availableRoutes = candidates.filter((name) => !MODELS[name].retired);
  const wan = Object.hasOwn(WAN_POOLS, model);
  const billing = SEEDANCE_PRICES[model] ?? WAN_PRICES[model];
  const unit = billing.billing_unit;
  const retailSeries = SEEDANCE_REQUEST_SERIES[model];
  if (retailSeries) {
    const [series, title] = retailSeries;
    for (const wire of seedanceOfferRoutes[model]) INTERNAL_VIDEO_MODELS.add(wire);
    for (const wire of seedanceOfferRoutes[model].filter(name => !MODELS[name].retired)) {
      const route = MODELS[wire];
      if (route.billing.billing_unit !== "request" || route.bill_reference_videos || route.billing.video_reference_prices || route.billing.duration_prices)
        throw new Error("Seedance video tier requires a flat per-request cost: " + wire);
      for (const resolution of videoRouteResolutions(wire)) {
        const fen = Math.round(videoOutputRate(route.billing, resolution) * 100);
        if (!Number.isSafeInteger(fen) || fen <= 0) throw new Error("Missing Seedance request cost: " + wire + " " + resolution);
        const offer = seedanceOffer(wire, resolution, series, fen, null, !clonedSeedanceRoutes.has(wire));
        const parameters = seedanceOfferParameters(wire, resolution, offer);
        const customID = offerOverrides.get(wire + "\n" + resolution)?.publicModel;
        if (customID) {
          if (!offer.template || !CUSTOM_VIDEO_MODEL_ID.test(customID) || offer.saleFen === null)
            throw new Error("A custom model needs an ID starting with lecapi- and a fixed sale price");
          const existing = customModels.get(customID);
          if (existing && (existing.series !== series || existing.resolution !== resolution || existing.saleFen !== offer.saleFen))
            throw new Error("Routes in a custom model must share the same family, resolution and sale price");
          customModels.set(customID, { series, resolution, saleFen: offer.saleFen });
          offer.publicModel = customID;
          offer.model = customID;
        }
        if (!offer.enabled) continue;
        const { price, model: id } = offer;
        if (offer.costFen !== fen) {
          route.billing = { ...route.billing, resolution_prices: Object.fromEntries(videoRouteResolutions(wire).map(res =>
            [res, res === resolution ? offer.costFen / 100 : videoOutputRate(route.billing, res)])) };
        }
        const label = id === "sd25-flash-720p-per-video-4" ? "标准版" : offer.label;
        const tier = SEEDANCE_REQUEST_TIERS[id] ??= { title, resolution, price, label, routes: [], parametersByRoute: Object.create(null) };
        tier.routes.push(wire);
        if (parameters !== route.parameters) tier.parametersByRoute[wire] = parameters;
      }
    }
    // Existing tasks retain their original identity and settlement contract.
    MODELS[model] = { kind: "video", poolUnavailable: true, historicalPool: true, uniformVideoPool: true,
      routes: candidates, parameters: { duration: { min: 4, max: 30 } }, billing, tags: [] };
    continue;
  }
  const prices = billing.resolution_prices ?? billing.token_prices_per_million;
  const supported = new Set();
  const costLimits = SEEDANCE_COST_LIMITS[model];
  const routeResolutions = {};
  for (const route of availableRoutes) {
    const candidate = MODELS[route];
    if (candidate.billing.billing_unit !== unit || candidate.source_duration || candidate.billing.duration_prices ||
        (candidate.bill_reference_videos && (!wan || !billing.video_reference_input_prices)))
      throw new Error("Incompatible LecAPI billing route: " + route);
    for (const resolution of videoRouteResolutions(route)) {
      // Qora's 1080p is upscaled and has no published Flash pool tier.
      if ((model === "seedance-2-5-per-request" || model === "seedance-2-5-flash-per-second") && !Object.hasOwn(prices, resolution)) continue;
      if (!Object.prototype.hasOwnProperty.call(prices, resolution)) throw new Error("Missing LecAPI platform price: " + model + " " + resolution);
      const limit = costLimits?.[resolution];
      if (limit && !withinVideoCostLimit(limit, videoOutputRate(candidate.billing, resolution), prices[resolution])) continue;
      (routeResolutions[route] ??= []).push(resolution);
      supported.add(resolution);
    }
  }
  const routes = availableRoutes.filter((route) => routeResolutions[route]?.length);
  if (!routes.length) {
    MODELS[model] = { kind: "video", poolUnavailable: true, historicalPool: true, parameters: { duration: { min: 4, max: 30 } }, billing, tags: [] };
    continue;
  }
  const resolutions = Object.keys(prices).filter((resolution) => supported.has(resolution));
  const pooled = videoPoolProfile([...routes], resolutions, {
    ...billing,
    ...(unit === "million_tokens" ? { tokens_per_second: MODELS[routes[0]].billing.tokens_per_second } : {}),
  });
  pooled.uniformVideoPool = true;
  if (costLimits) {
    pooled.costLimits = costLimits;
    pooled.routeResolutions = routeResolutions;
  }
  const seedance25PerRequest = model === "seedance-2-5-per-request";
  pooled.enforceSecondRouteCost = !wan && unit === "second";
  pooled.limitRouteCost = wan || (model.startsWith("seedance-2-0-") && unit === "request");
  if (wan || seedance25PerRequest) {
    for (const route of candidates) INTERNAL_VIDEO_MODELS.add(route);
  }
  if (wan) {
    pooled.routes = routes;
    pooled.roundReferenceClips = unit === "second";
    pooled.parameters.duration = {
      ...pooled.parameters.duration,
      min: Math.min(...routes.map((route) => MODELS[route].parameters.duration.min)),
      max: Math.max(...routes.map((route) => MODELS[route].parameters.duration.max)),
    };
  }
  MODELS[model] = pooled;
}

// Each wire may belong to a different retail pool at each output resolution.
for (const [id, tier] of Object.entries(SEEDANCE_REQUEST_TIERS)) {
  const { title, resolution, price, label, routes, parametersByRoute } = tier;
  if (Object.hasOwn(MODELS, id)) throw new Error("LecAPI public model id collision: " + id);
  const profile = videoPoolProfile([...routes], [resolution], { billing_unit: "request", resolution_prices: { [resolution]: price } });
  profile.retailTier = tier;
  profile.uniformVideoPool = true;
  profile.routeResolutions = Object.fromEntries(routes.map(wire => [wire, [resolution]]));
  profile.displayName = customModels.has(id) ? id : seedanceTierName(title, resolution, label);
  const ratios = new Set(), seconds = new Set();
  for (const wire of routes) {
    const { aspect_ratio, duration } = parametersByRoute[wire] ?? MODELS[wire].parameters;
    for (const ratio of aspect_ratio.values) ratios.add(ratio);
    const fixed = FIXED_VIDEO_OUTPUTS[wire]?.duration;
    const allowed = fixed ? [fixed] : duration.values ?? Array.from({ length: duration.max - duration.min + 1 }, (_, i) => i + duration.min);
    for (const n of allowed) seconds.add(n);
  }
  const sharedValueTier = id === "sd25-720p-per-video-4";
  const durations = Array.from(seconds).filter(n => !sharedValueTier || n >= 5).sort((a, b) => a - b);
  const min = durations[0], max = durations[durations.length - 1];
  profile.parameters.duration = { type: "integer", min, max, default: durations.includes(5) ? 5 : min,
    ...(max - min + 1 === durations.length ? {} : { values: durations }) };
  if (sharedValueTier) ratios.delete("auto");
  if (!durations.length || !ratios.size) throw new Error("The selected limits leave the model without usable video settings");
  profile.parameters.aspect_ratio = { type: "enum", default: ratios.has("16:9") ? "16:9" : Array.from(ratios)[0], values: Array.from(ratios) };
  if (sharedValueTier) profile.max_reference_total = 30;
  else delete profile.max_reference_total; // Other tiers use each route's own material limits.
  if (sharedValueTier) profile.maxAudioVideo = 10;
  MODELS[id] = profile;
}

// Keep the existing callable ID, but never cross from one billing unit to the other.
const MAGI_POOLS = configureModelTable("magiPools", {
  "mg-magi-2": { routes: ["lec-jw-magi-2", "lec-ap-magi-2-12s", "lec-mg-magi-2"], unit: "request", price: 2 },
  "magi-2-per-second": { routes: ["lec-jw-magi-2-sec"], unit: "second", price: 0.2 },
}, { kind: "videoPools", retire: true }, (row, id, previous) => {
  if (!["request", "second"].includes(row.unit) || !Array.isArray(row.routes) || !row.routes.length ||
      row.routes.some(wire => !Object.hasOwn(MODELS, wire) || MODELS[wire].kind !== "video" || MODELS[wire].billing.billing_unit !== row.unit))
    throw new Error("Invalid Magi route membership: " + id);
  if (previous && previous.unit !== row.unit) throw new Error("Use a new model ID when changing billing units: " + id);
  validateConfigRates(row.price, id);
});
for (const [name, { routes: candidates, unit, price, retired }] of Object.entries(MAGI_POOLS)) {
  const routes = retired ? [] : candidates.filter((route) => !MODELS[route].retired);
  const billing = { billing_unit: unit, resolution_prices: { "1080p": price } };
  if (!routes.length) {
    MODELS[name] = { ...MODELS[candidates[0]], historicalPool: true, poolUnavailable: true, billing };
    continue;
  }
  const profile = videoPoolProfile(routes, ["1080p"], billing);
  profile.uniformVideoPool = true;
  profile.costLimits = { "1080p": "inclusive" };
  profile.routes.sort((a, b) => videoOutputRate(MODELS[a].billing, "1080p") - videoOutputRate(MODELS[b].billing, "1080p"));
  if (unit === "request") {
    profile.keepRouteOrder = true;
    // Preserve the public default for callers that omit the aspect ratio.
    profile.parameters.aspect_ratio = { ...profile.parameters.aspect_ratio, default: "21:9" };
  }
  MODELS[name] = profile;
  for (const route of routes) INTERNAL_VIDEO_MODELS.add(route);
}

// Previous pooled names remain resolvable for polling, not new work.
for (const model of [
  "seedance-2-5", "seedance-2-5-request-420", "seedance-2-5-request-480", "seedance-2-5-request-540",
  "seedance-2-5-request-600", "seedance-2-5-request-756", "seedance-2-5-request-960", "seedance-2-5-request-1080",
  "seedance-2-0-request-156", "seedance-2-0-request-180", "seedance-2-0-request-240", "seedance-2-0-request-360",
]) {
  if (!MODELS[model]) MODELS[model] = { kind: "video", retired: true, historicalPool: true, parameters: { duration: { min: 4, max: 30 } }, billing: { billing_unit: "request" } };
}

// Per-image sale prices in the same 1:1 CNY setup as the video pools. NW
// supplies inexpensive single images; S9 supports batches at a flat 0.03.
// Only reviewed routes are candidates. Unknown-price and premium siblings
// remain readable for old tasks but can never be used as fallbacks.
const IMAGE_2_PRICES = { "1K": 0.032, "2K": 0.036, "4K": 0.060 };
const IMAGE_POOLS = configureModelTable("imagePools", {
  "st-gpt-image-2": { prices: IMAGE_2_PRICES, routes: ["lec-nw-image-2", "lec-s9-image-2"] },
  "st-image-2.5": { prices: IMAGE_2_PRICES, routes: ["lec-nw-image-2-5", "lec-s9-image-2-5"] },
  "st-gpt-image-2.6": { prices: { "1K": 0.048, "2K": 0.060, "4K": 0.084 }, routes: ["lec-nw-image-2-6"] },
}, { kind: "imagePools", retire: true }, (row, model) => {
  if (!Array.isArray(row.routes) || !row.routes.length || row.routes.some(wire => !Object.hasOwn(MODELS, wire) || MODELS[wire].kind !== "image" || MODELS[wire].billing.billing_unit !== "image"))
    throw new Error("Select per-image routes: " + model);
  validateConfigRates(row.prices, model);
});
const INTERNAL_IMAGE_MODELS = new Set(Object.keys(MODELS).filter((name) => MODELS[name].kind === "image" && (/^lec-(?:.*-)?image-2(?:-|$)/.test(name) || name === "image2")));
for (const [model, { prices, routes: candidates, retired }] of Object.entries(IMAGE_POOLS)) {
  const routes = retired ? [] : candidates.filter(wire => !MODELS[wire].retired);
  if (!routes.length) {
    MODELS[model] = { ...MODELS[candidates[0]], poolUnavailable: true, historicalPool: true };
    continue;
  }
  const single = MODELS[routes[0]];
  const batch = MODELS[routes[1]];
  const parameters = { ...single.parameters };
  if (batch) {
    parameters.n = batch.parameters.n;
    parameters.images = { ...parameters.images, constraints: { ...parameters.images.constraints, allow_data_url: true, allow_files: true } };
  }
  const { privateRoute, publicId, asyncImage, ...base } = single;
  MODELS[model] = { ...base, parameters, imageRoutes: routes, billing: { billing_unit: "image", resolution_prices: prices } };
}

// Public identities stay independent from LecAPI's exact wire model names.
for (const [wire, route] of clonedSeedanceRoutes) {
  if (MODELS[wire] !== route) throw new Error("Upstream offer conflicts with a public model ID");
}

const MODEL_MAPPING = {};
const PUBLIC_MODEL_NAMES = {};
const MODEL_LOOKUP = {};
const SEEDANCE_RETAIL_ID = /^sd(?:25(?:-flash)?|2(?:-fast|-mini)?)-\d+p-per-video-[0-9]+(?:\.[0-9]+)?$/;
for (const vendorModel of Object.keys(MODELS)) {
  // The public Magi ID survives the original MG route. Keep its retired wire ID queryable.
  if (vendorModel === "lec-mg-magi-2") {
    MODEL_LOOKUP[vendorModel] = vendorModel;
    PUBLIC_MODEL_NAMES[vendorModel] = "mg-magi-2";
    continue;
  }
  // Reuse the exact spelling already shared by Hailuo's host binding.
  const publicModel = MODELS[vendorModel].publicId ?? (vendorModel === "lec-minimax-h3" ? "MiniMax-H3" : vendorModel.startsWith("lec-") ? vendorModel.slice(4) : vendorModel);
  if (Object.prototype.hasOwnProperty.call(MODEL_MAPPING, publicModel)) throw new Error("LecAPI public model id collision: " + publicModel);
  const profile = MODELS[vendorModel];
  const legacySeedance = /^lec-.*seedance-2-[05](?:-|$)|^seedance-2-[05]-0[1-4]$/.test(vendorModel);
  // An explicit public ID lets administrators publish a newly configured Seedance wire route.
  if ((!legacySeedance || profile.publicId) && !profile.retired && !profile.poolUnavailable && !profile.legacyPool && !profile.privateRoute && !INTERNAL_VIDEO_MODELS.has(vendorModel) && !INTERNAL_IMAGE_MODELS.has(vendorModel))
    MODEL_MAPPING[publicModel] = vendorModel;
  PUBLIC_MODEL_NAMES[vendorModel] = publicModel;
  for (const name of [publicModel, vendorModel]) {
    const lookup = name.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(MODEL_LOOKUP, lookup) && MODEL_LOOKUP[lookup] !== vendorModel)
      throw new Error("LecAPI public model id collision: " + publicModel);
    MODEL_LOOKUP[lookup] = vendorModel;
  }
}
const IMAGE_NAMES = Object.keys(MODEL_MAPPING).filter((name) => MODELS[MODEL_MAPPING[name]].kind === "image");
const VIDEO_NAMES = Object.keys(MODEL_MAPPING).filter((name) => MODELS[MODEL_MAPPING[name]].kind === "video");
const ASYNC_IMAGE_MODELS = Object.keys(MODELS).filter(wire => MODELS[wire].kind === "image" && MODELS[wire].asyncImage);
const ASYNC_IMAGE_NAMES = ASYNC_IMAGE_MODELS.map((name) => PUBLIC_MODEL_NAMES[name]).filter(name => IMAGE_NAMES.includes(name));
const SYNC_IMAGE_NAMES = IMAGE_NAMES.filter((name) => !ASYNC_IMAGE_NAMES.includes(name));
const CONTAINERS = ["metadata", "extra", "parameters", "values"];
const MEDIA_FIELDS = ["images", "videos", "audios", "documents", "first_frame", "last_frame", "start_image", "end_image"];
const QUANTITIES = ["n", "count", "batch_size", "batch_count", "num_images", "num_videos"];
const RESOLUTIONS = ["unspecified", ...new Set(Object.values(MODELS).flatMap((model) => model.parameters.resolution?.values || []))];
const VIDEO_USAGE_SCHEMA = {
  requests: { type: "number", unit: "count", description: { en: "Video generation request unit price", zh: "视频生成按次单价" } },
  seconds: { type: "number", unit: "second", description: { en: "Video generation unit price", zh: "视频生成单价" } },
  reference_seconds: { type: "number", unit: "second", optional: true, description: { en: "Reference video input unit price", zh: "参考视频输入单价" } },
  extra_images: {
    type: "number",
    unit: "count",
    optional: true,
    unitLabel: { en: "image", zh: "张" },
    description: { en: "Additional reference image unit price", zh: "额外参考图单价" },
  },
  resolution: { enum: RESOLUTIONS, description: { en: "Output video resolution", zh: "输出视频分辨率" } },
  duration_tier: {
    enum: ["short", "long"],
    description: { en: "Output duration tier", zh: "输出时长档位" },
    enumLabels: { short: { en: "Up to 15 seconds", zh: "不超过15秒" }, long: { en: "Over 15 seconds", zh: "超过15秒" } },
  },
  video_input: {
    enum: ["none", "video"],
    description: { en: "Reference video input", zh: "参考视频输入" },
    enumLabels: { none: { en: "No reference video", zh: "无参考视频" }, video: { en: "With reference video", zh: "有参考视频" } },
  },
};
const IMAGE_USAGE_SCHEMA = {
  requests: { type: "number", unit: "count", description: { en: "Image generation request unit price", zh: "图片生成按次单价" } },
  image_count: { type: "number", unit: "count", unitLabel: { en: "image", zh: "张" }, description: { en: "Image generation unit price", zh: "图片生成单价" } },
  resolution: { enum: RESOLUTIONS, description: { en: "Output image resolution", zh: "输出图片分辨率" } },
  action: {
    enum: ["imagine", "edits", "blend", "hd_upscale"],
    description: { en: "Generate, edit, blend or upscale images", zh: "生成、编辑、融合或放大图片" },
  },
};
const TOKEN_VIDEO_USAGE_SCHEMA = {
  ...VIDEO_USAGE_SCHEMA,
  tokens: { type: "number", unit: "token", description: { en: "Video generation token unit price", zh: "视频生成 Token 单价" } },
};

function defaultExpression(profile) {
  const billing = profile.billing;
  if (profile.retailTier) return `tier("${profile.retailTier.resolution}", u("requests") * ${profile.retailTier.price})`;
  const quantity =
    billing.billing_unit === "image" || billing.price_per_image !== undefined
      ? "image_count"
      : billing.billing_unit === "million_tokens"
        ? "tokens"
        : billing.billing_unit === "second"
          ? "seconds"
          : "requests";
  const priceWithFee = (price) => {
    // Keep integer rates as decimal literals so tier() receives a float.
    if (profile.uniformVideoPool || profile.imageRoutes) return Number.isInteger(price) ? price.toFixed(1) : String(price);
    const markedUp = price * PRICE_MARKUP;
    const salePrice =
      profile.kind === "video" && ["request", "second"].includes(billing.billing_unit)
        ? roundedSalePrice(markedUp, billing.billing_unit)
        : Number(markedUp.toFixed(12));
    return billing.billing_unit === "request" && billing.price_per_image === undefined
      ? Math.min(salePrice, Number((price + TEMP_REQUEST_MARKUP_CAP).toFixed(12)))
      : salePrice;
  };
  const leaf = (name, price, referencePrice) => {
    const referenceCharge =
      referencePrice !== undefined
        ? ' + u("reference_seconds") * ' + priceWithFee(referencePrice)
        : profile.bill_reference_videos
          ? ' + u("reference_seconds") * ' + priceWithFee(price)
          : "";
    return (
      "tier(" +
      JSON.stringify(name) +
      ", u(" +
      JSON.stringify(quantity) +
      ") * " +
      priceWithFee(price) +
      (billing.billing_unit === "million_tokens" ? " / 1000000" : "") +
      referenceCharge +
      ")"
    );
  };
  if (billing.upscale_prices) {
    const branches = [];
    for (const [algorithm, resolutions] of Object.entries(billing.upscale_prices)) {
      for (const [resolution, rates] of Object.entries(resolutions)) {
        for (const [fps, rate] of Object.entries(rates)) {
          const condition = 'u("upscale_tier") == ' + JSON.stringify(algorithm) +
            ' && u("resolution") == ' + JSON.stringify(resolution) + ' && u("fps") == ' + JSON.stringify(fps);
          branches.push(condition + " ? " + leaf(algorithm + "-" + resolution + "-" + fps, rate));
        }
      }
    }
    // Submission rejects every combination missing from the rate schedule.
    const final = branches.pop();
    branches.push(final.slice(final.indexOf(" ? ") + 3));
    return branches.join(" : ");
  }
  if (billing.token_prices_per_million) {
    const resolutions = Object.keys(billing.token_prices_per_million).filter((value) => profile.parameters.resolution.values.includes(value)),
      branches = [];
    for (let index = 0; index < resolutions.length; index++) {
      const resolution = resolutions[index],
        last = index === resolutions.length - 1,
        rates = billing.token_prices_per_million[resolution],
        condition = 'u("resolution") == ' + JSON.stringify(resolution);
      branches.push((last ? "" : condition + " && ") + 'u("video_input") == "video" ? ' + leaf(resolution + "-reference", rates.with_video));
      branches.push((last ? "" : condition + " ? ") + leaf(resolution, rates.without_video));
    }
    return branches.join(" : ");
  }
  if (billing.duration_prices) {
    const branches = [];
    for (const resolution of Object.keys(billing.duration_prices)) {
      for (const band of Object.keys(billing.duration_prices[resolution])) {
        const reference = billing.reference_prices[resolution] || 0;
        branches.push(
          'u("resolution") == ' +
            JSON.stringify(resolution) +
            ' && u("duration_tier") == ' +
            JSON.stringify(band) +
            " ? tier(" +
            JSON.stringify(resolution + "-" + band) +
            ', u("seconds") * ' +
            priceWithFee(billing.duration_prices[resolution][band]) +
            ' + u("reference_seconds") * ' +
            priceWithFee(reference) +
            ' + u("extra_images") * ' +
            Number((billing.extra_image_price * PRICE_MARKUP).toFixed(12)) +
            ")"
        );
      }
    }
    // 2K's final supported row is the fallback; request validation rejects its
    // unsupported long-duration combination before any reservation or submit.
    const final = branches.pop();
    branches.push(final.slice(final.indexOf(" ? ") + 3));
    return branches.join(" : ");
  }
  if (billing.action_prices) {
    const actions = Object.keys(billing.action_prices);
    return actions
      .map(
        (action, index) =>
          (index === actions.length - 1 ? "" : 'u("action") == ' + JSON.stringify(action) + " ? ") + leaf(action, billing.action_prices[action])
      )
      .join(" : ");
  }
  if (billing.resolution_prices) {
    const resolutions = Object.keys(billing.resolution_prices).filter(
      (value) => !profile.parameters.resolution?.values || profile.parameters.resolution.values.includes(value)
    );
    if (billing.video_reference_input_prices && !billing.video_reference_prices) {
      return resolutions
        .map((resolution, index) => {
          const expression = leaf(resolution, billing.resolution_prices[resolution], billing.video_reference_input_prices[resolution]);
          return (index === resolutions.length - 1 ? "" : 'u("resolution") == ' + JSON.stringify(resolution) + " ? ") + "(" + expression + ")";
        })
        .join(" : ");
    }
    if (billing.video_reference_prices) {
      const branches = [];
      for (let index = 0; index < resolutions.length; index++) {
        const resolution = resolutions[index],
          last = index === resolutions.length - 1;
        const condition = 'u("resolution") == ' + JSON.stringify(resolution);
        const referenceInputPrice = billing.video_reference_input_prices?.[resolution];
        branches.push(
          (last ? "" : condition + " && ") + 'u("video_input") == "video" ? ' +
            leaf(resolution + "-reference", billing.video_reference_prices[resolution], referenceInputPrice || undefined)
        );
        branches.push((last ? "" : condition + " ? ") + leaf(resolution, billing.resolution_prices[resolution]));
      }
      return branches.join(" : ");
    }
    return resolutions
      .map((resolution, index) => {
        const expression = leaf(resolution, billing.resolution_prices[resolution]);
        return (index === resolutions.length - 1 ? "" : 'u("resolution") == ' + JSON.stringify(resolution) + " ? ") + "(" + expression + ")";
      })
      .join(" : ");
  }
  const price = billing.price_per_image ?? billing.price_per_request ?? billing.equivalent_second_price ?? billing.price;
  return price === undefined ? "" : leaf(quantity, price);
}

const PARAMETER_LABELS = {
  prompt: ["Prompt", "提示词"],
  subjects: ["Subject names", "主体列表"],
  duration: ["Output duration", "生成时长"],
  aspect_ratio: ["Aspect ratio", "画面比例"],
  resolution: ["Output resolution", "输出分辨率"],
  images: ["Reference images", "参考图片"],
  videos: ["Reference videos", "参考视频"],
  audios: ["Reference audio", "参考音频"],
  documents: ["Reference documents", "参考文档"],
  first_frame: ["First frame image", "首帧图片"],
  last_frame: ["Last frame image", "尾帧图片"],
  start_image: ["Start frame image", "首帧图片"],
  end_image: ["End frame image", "尾帧图片"],
  output_format: ["Output image format", "输出图片格式"],
  response_format: ["Result format", "结果返回格式"],
  n: ["Output image count", "生成图片数量"],
  size: ["Output dimensions", "输出尺寸"],
  quality: ["Image quality", "图片质量"],
  audio: ["Generate audio", "是否生成音频"],
  tier: ["Upscaling algorithm", "超分算法"],
  fps: ["Frame rate", "输出帧率"],
  action: ["Image operation", "图片操作"],
  version: ["Model version", "模型版本"],
  image_size: ["Image size tier", "图片尺寸档位"],
  style: ["Enable raw style", "是否启用原始风格"],
  hd: ["Enable HD generation", "是否启用高清生成"],
  draft: ["Enable draft mode", "是否启用草稿模式"],
  tile: ["Generate a tileable pattern", "是否生成可平铺图案"],
  seed: ["Random seed", "随机种子"],
  stylize: ["Stylization strength", "风格化强度"],
  chaos: ["Composition variation", "构图变化程度"],
  weird: ["Creative variation", "创意偏离程度"],
  original_task_id: ["Original task ID", "原始任务编号"],
  source_task_id: ["Source task ID", "来源任务编号"],
  index: ["Original image index", "原图序号"],
  reference_video_seconds: ["Reference video duration", "参考视频合计时长"],
  process_face: ["Enable face processing", "是否启用人脸处理"],
  mode: ["Processing mode", "处理模式"],
  omni_reference_task_type: ["Reference video task type", "参考视频用途"],
  draft_task_id: ["Draft task ID", "草稿任务编号"],
};
const PARAMETER_VALUE_LABELS = {
  auto: "自动",
  adaptive: "自适应",
  "-1": "智能时长",
  text2video: "文生视频",
  singleImage2video: "单图生视频",
  image2video: "多图生视频",
  frames2video: "首尾帧生视频",
  mixed2video: "混合素材生视频",
  true: "开启",
  false: "关闭",
  url: "图片链接",
  b64_json: "Base64 图片",
  imagine: "生成图片",
  edits: "编辑图片",
  blend: "融合图片",
  hd_upscale: "高清放大",
  low: "低",
  medium: "中",
  high: "高",
  reference: "素材参考",
  edit: "编辑视频",
  extend: "延长视频",
};

// Public, resolution-specific combinations. Never combine maxima from different routes.
function videoSpecs(name, profile) {
  const options = profile.parameters.resolution;
  const resolutions = options?.values ?? videoRouteResolutions(name);
  const specs = [];
  for (const resolution of resolutions) {
    const shapes = new Map();
    for (const route of profile.routes ?? [name]) {
      if (!poolRouteResolutions(profile, route).includes(resolution)) continue;
      const candidate = MODELS[route];
      const params = candidate.parameters;
      const plain = videoPoolAcceptsRate(profile, candidate, resolution, false);
      // Discounts or custom prices are checked again by the host at submission. At catalog rates,
      // do not promise input with a surcharge that is not covered by the advertised input rate.
      const referenceCost = candidate.billing.video_reference_input_prices?.[resolution] ?? 0;
      const referencePrice = profile.billing.video_reference_input_prices?.[resolution] ?? 0;
      const video = videoPoolAcceptsRate(profile, candidate, resolution, true) &&
        (!profile.enforceSecondRouteCost || referenceCost <= referencePrice) && !(route === "lec-ms-minimax-h3" && resolution === "480p");
      if (!plain && !video) continue;
      const fields = [params.images, params.videos, params.audios];
      // Do not mistake an unspecified array limit, an origin task, or a frame-only input for zero references.
      if (params.documents || (params.source_task_id && route !== "lec-ms-minimax-h3-upscale") || fields.some((p) => p?.type === "array" && !Number.isInteger(p.constraints?.max_items))) return [];
      const maxima = fields.map((p) => !p ? 0 : p.type === "array" ? p.constraints.max_items : 1);
      if (!maxima[0] && (params.first_frame || params.start_image)) return [];
      if (candidate.max_reference_images) maxima[0] = Math.min(maxima[0], candidate.max_reference_images);
      if (!video) maxima[1] = 0;
      const minima = fields.map((p) => Math.max(p?.constraints?.min_items ?? 0, p?.required ? 1 : 0));
      if (!plain) minima[1] = Math.max(minima[1], 1);
      const bounds = [[minima, maxima]];
      // Split conditional requirements into actual alternatives, rather than allowing audio on its own.
      const capabilityModel = candidate.capabilityTemplate || route;
      const videoNeedsImage = candidate.audiovisual_requires_image || capabilityModel === "lec-gt-seedance-2-0-full";
      if (!minima[0] && (capabilityModel === "lec-mg-seedance-2-5-6" || videoNeedsImage)) {
        bounds[0] = [[1, minima[1], minima[2]], maxima];
        bounds.push([minima, [maxima[0], videoNeedsImage ? 0 : maxima[1], 0]]);
      }
      for (const [min, max] of bounds) {
        const total = Math.min(profile.retailTier ? profile.max_reference_total ?? Infinity : Infinity, candidate.max_reference_total ?? Infinity, max.reduce((a, b) => a + b, 0));
        const minimum = min.reduce((a, b) => a + b, 0);
        if (max.some((n, i) => n < min[i]) || minimum > total) continue;
        const shape = { maxima: max.map((n, i) => Math.min(n, total - minimum + min[i])), minima: min, total,
          videoSeconds: max[1] ? candidate.max_reference_video_seconds ?? 0 : 0,
          videoTotalSeconds: max[1] ? candidate.max_reference_video_total_seconds ?? (route === "lec-ms-minimax-h3" ? params.reference_video_seconds.max : 0) : 0,
          videoWithinOutput: !!(max[1] && candidate.reference_video_duration_must_not_exceed_output),
          nativeFace: candidate.face_policy === "native" };
        shapes.set(JSON.stringify(shape), shape);
      }
    }
    const all = [...shapes.values()];
    const combinations = all.filter((a) => !all.some((b) => a !== b && (!a.nativeFace || b.nativeFace) && b.total >= a.total &&
      (!a.maxima[1] || ((!b.videoSeconds || (a.videoSeconds && b.videoSeconds >= a.videoSeconds)) &&
        (!b.videoTotalSeconds || (a.videoTotalSeconds && b.videoTotalSeconds >= a.videoTotalSeconds)) && (!b.videoWithinOutput || a.videoWithinOutput))) &&
      b.maxima.every((max, i) => max >= a.maxima[i] && b.minima[i] <= a.minima[i])));
    if (!combinations.length) return [];
    const combination = combinations[0];
    const plainControls = profile.retailTier && combinations.length === 1 && combination.minima.every(n => n === 0) && !combination.videoSeconds && !combination.videoWithinOutput && !profile.parameters.duration.values;
    const controls = plainControls && {
      aspectRatios: profile.parameters.aspect_ratio.values, defaultAspectRatio: profile.parameters.aspect_ratio.default,
      minSeconds: profile.parameters.duration.min, maxSeconds: profile.parameters.duration.max, defaultSeconds: profile.parameters.duration.default,
      ...(profile.maxAudioVideo ? { maxAudioVideo: profile.maxAudioVideo } : {}),
    };
    specs.push({ resolution, ...(controls ? { controls } : {}), preferred: resolution === (options?.default ?? resolutions[0]), combinations,
      ...(profile.billing.duration_prices ? { durationTiers: Object.keys(profile.billing.duration_prices[resolution]), includedImages: 5 } : {}),
      ...(name === "lec-ms-minimax-h3-upscale" ? { requiresSourceTask: true } : {}) });
  }
  return specs;
}

function describeVideoPoolMaterials(specs) {
  const fields = ["images", "videos", "audios"];
  const labels = { en: ["images", "videos", "audio clips"], zh: [" 张图", " 段视频", " 段音频"] };
  const english = [], chinese = [];
  for (const { resolution, combinations: options } of specs) {
    const en = [], zh = [];
    for (const { maxima, minima, total, videoSeconds, videoTotalSeconds, videoWithinOutput } of options) {
      const sum = maxima.reduce((a, b) => a + b, 0);
      const enCounts = [], zhCounts = [];
      for (let i = 0; i < fields.length; i++) {
        if (!maxima[i]) continue;
        const range = minima[i] ? minima[i] + "–" + maxima[i] : maxima[i];
        enCounts.push((minima[i] ? "" : "up to ") + range + " " + labels.en[i]);
        zhCounts.push((minima[i] ? "" : "最多 ") + range + labels.zh[i]);
      }
      const enLimits = [], zhLimits = [];
      if (total < sum) {
        enLimits.push("up to " + total + " materials combined");
        zhLimits.push("合计最多 " + total + " 项");
      }
      if (videoSeconds) {
        enLimits.push("up to " + videoSeconds + " seconds per video");
        zhLimits.push("单段视频最长 " + videoSeconds + " 秒");
      }
      if (videoTotalSeconds) {
        enLimits.push("up to " + videoTotalSeconds + " seconds of reference video in total");
        zhLimits.push("参考视频合计最长 " + videoTotalSeconds + " 秒");
      }
      if (videoWithinOutput) {
        enLimits.push("combined reference video duration cannot exceed output duration");
        zhLimits.push("参考视频总时长不能超过生成时长");
      }
      en.push((enCounts.join(" + ") || "text only") + (enLimits.length ? " (" + enLimits.join(", ") + ")" : ""));
      zh.push((zhCounts.join(" + ") || "纯文生") + (zhLimits.length ? "（" + zhLimits.join("，") + "）" : ""));
    }
    english.push(resolution + ": " + [...new Set(en)].join(" or "));
    chinese.push(resolution + "：" + [...new Set(zh)].join("，或 "));
  }
  return ["Reference combinations by resolution: " + english.join(" | "), "各分辨率的参考素材组合：" + chinese.join(" | ")];
}

function describeVideoPoolRatios(profile) {
  if (profile.retailTier) return profile.retailTier.resolution + " (" + profile.parameters.aspect_ratio.values.join(" / ") + ")";
  return profile.parameters.resolution.values.map((resolution) => {
    const ratios = new Set();
    for (const route of profile.routes) {
      const candidate = MODELS[route];
      if (!poolRouteResolutions(profile, route).includes(resolution)) continue;
      for (const ratio of candidate.parameters.aspect_ratio?.values ?? []) ratios.add(ratio);
    }
    return ratios.size ? resolution + " (" + [...ratios].join(" / ") + ")" : "";
  }).filter(Boolean).join(" | ");
}

function modelDescription(profile, specs) {
  const english = [],
    chinese = [];
  const types = { string: "字符串类型", integer: "整数类型", number: "数字类型", boolean: "布尔类型", array: "数组类型" };
  for (const [field, parameter] of Object.entries(profile.parameters)) {
    const labels = PARAMETER_LABELS[field] || [field, field];
    const en = [labels[0]],
      zh = [labels[1]];
    if (parameter.type !== "enum") {
      en.push(parameter.type);
      zh.push(types[parameter.type] || parameter.type);
    }
    if (parameter.required) {
      en.push("required");
      zh.push("必填");
    }
    if (field === "prompt") {
      en.push("describe the content to generate");
      zh.push("用来描述生成内容");
    }
    const seconds = ["duration", "reference_video_seconds"].includes(field);
    if (parameter.values) {
      en.push("options: " + parameter.values.join(" / ") + (seconds ? " seconds" : ""));
      zh.push(
        "可选 " +
          parameter.values.map((value) => String(value) + (PARAMETER_VALUE_LABELS[value] ? "（" + PARAMETER_VALUE_LABELS[value] + "）" : "")).join(" / ") +
          (seconds ? " 秒" : "")
      );
    } else if (parameter.min !== undefined || parameter.max !== undefined) {
      const range =
        parameter.min !== undefined && parameter.max !== undefined
          ? parameter.min + "–" + parameter.max
          : parameter.min !== undefined
            ? "≥" + parameter.min
            : "≤" + parameter.max;
      en.push(range + (seconds ? " seconds" : ""));
      zh.push("支持 " + range + (seconds ? " 秒" : ""));
    } else if (parameter.type === "boolean") {
      en.push("true to enable, false to disable");
      zh.push("true 为开启，false 为关闭");
    }
    if (parameter.default !== undefined) {
      en.push("default " + parameter.default + (seconds ? " seconds" : ""));
      zh.push(
        "默认 " +
          parameter.default +
          (PARAMETER_VALUE_LABELS[parameter.default] ? "（" + PARAMETER_VALUE_LABELS[parameter.default] + "）" : "") +
          (seconds ? " 秒" : "")
      );
    }
    const constraints = parameter.constraints || {};
    if (parameter.type === "array" && constraints.max_items !== undefined) {
      const units = { images: "张", videos: "段", audios: "段", documents: "份", subjects: "个主体" };
      const unit = units[field] || "项";
      const minimum = constraints.min_items || (parameter.required ? 1 : 0);
      const maximum = constraints.max_items;
      if (maximum === 0) {
        en.push("not supported by this model");
        zh.push("当前模型不支持此素材");
      } else if (minimum === maximum) {
        en.push("exactly " + maximum + " item(s)");
        zh.push("需传入 " + maximum + " " + unit);
      } else if (minimum > 0) {
        en.push(minimum + "–" + maximum + " items");
        zh.push("支持 " + minimum + "–" + maximum + " " + unit);
      } else {
        en.push("up to " + maximum + " items");
        zh.push("最多 " + maximum + " " + unit);
      }
    }
    if (MEDIA_FIELDS.includes(field) && constraints.max_items !== 0) {
      const schemes = (constraints.url_schemes || ["https"]).join("/").toUpperCase();
      en.push("public " + schemes + " URLs");
      zh.push("链接须使用公网 " + schemes + " 地址");
      if (constraints.allow_data_url) {
        en.push("also accepts Base64 data URLs");
        zh.push("也支持 Base64 data URL");
      }
      if (constraints.allow_files) {
        en.push("also accepts multipart file uploads");
        zh.push("也支持 multipart 文件上传");
      }
      if (constraints.mime_types) {
        en.push("formats: " + constraints.mime_types.join(" / "));
        zh.push("文件格式支持 " + constraints.mime_types.join(" / "));
      }
      if (constraints.max_bytes) {
        const bytes = constraints.max_bytes;
        if ((bytes + 1) % 1048576 === 0) {
          const size = (bytes + 1) / 1048576 + " MiB";
          en.push("each file < " + size);
          zh.push("每个文件小于 " + size);
        } else {
          const size = bytes % 1048576 === 0 ? bytes / 1048576 + " MiB" : bytes + " bytes";
          en.push("each file ≤ " + size);
          zh.push("每个文件不超过 " + size.replace("bytes", "字节"));
        }
      }
    }
    if (parameter.maxLength) {
      en.push("up to " + parameter.maxLength + " characters");
      zh.push("最多 " + parameter.maxLength + " 个字符");
    }
    if (field === "subjects") {
      en.push("one English name per reference image, in the same order");
      zh.push("每张参考图对应一个英文主体名，顺序须一致");
    }
    if (field === "resolution" && profile.routes && specs.length) {
      const [enMaterials, zhMaterials] = describeVideoPoolMaterials(specs);
      en.push(enMaterials);
      zh.push(zhMaterials);
    }
    if (field === "aspect_ratio" && profile.routes) {
      const ratios = describeVideoPoolRatios(profile);
      english.push("aspect_ratio: Aspect ratios by resolution: " + ratios);
      chinese.push("aspect_ratio: 各分辨率的可用画幅：" + ratios);
      continue;
    }
    english.push(field + ": " + en.join(", "));
    chinese.push(field + "：" + zh.join("，"));
  }
  if (!profile.routes && profile.max_reference_total) {
    english.push("Up to " + profile.max_reference_total + " reference materials in total");
    chinese.push("参考素材合计最多 " + profile.max_reference_total + " 项");
  }
  if (!profile.routes && profile.max_reference_video_seconds) {
    english.push("Each reference video may be up to " + profile.max_reference_video_seconds + " seconds");
    chinese.push("每段参考视频最长 " + profile.max_reference_video_seconds + " 秒");
  }
  if (!profile.routes && profile.max_reference_video_total_seconds) {
    english.push("Reference videos may total up to " + profile.max_reference_video_total_seconds + " seconds");
    chinese.push("参考视频累计最长 " + profile.max_reference_video_total_seconds + " 秒");
  }
  if (profile.routes) {
    english.push("Resolution, duration, aspect ratio and references must be supported together");
    chinese.push("分辨率、时长、画幅和参考素材须有可用的组合");
  }
  if (profile.roundReferenceClips) {
    english.push("Reference video input is billed by the second at the output resolution's rate, rounded up per clip");
    chinese.push("参考视频输入按秒计费，沿用输出分辨率的秒价，每段向上取整");
  }
  if (profile.parameters.start_image || profile.ordered_frame_images || profile.parameters.mode?.values.includes("frames2video")) {
    // Publish the gateway fields alongside the native model parameters.
    for (const field of ["first_frame", "last_frame"]) {
      english.push(field + ": " + PARAMETER_LABELS[field][0] + ", public HTTPS URL");
      chinese.push(field + "：" + PARAMETER_LABELS[field][1] + "，公网 HTTPS 地址");
    }
  }
  if (profile.billing.billing_unit === "million_tokens") {
    english.push("First and last frames allow at most two images including reference images, and cannot be combined with reference videos");
    chinese.push("启用首尾帧时，首尾帧与参考图合计最多两张，且不能同时使用参考视频");
    if (profile.parameters.omni_reference_task_type) {
      english.push("edit and extend require reference videos; draft_task_id must be a completed gateway task owned by this account");
      chinese.push("edit 编辑与 extend 延长均须传入参考视频；draft_task_id 须为当前账户已完成的网关任务编号");
    }
  }
  english.push("Reference materials are used in the order supplied");
  chinese.push("参考素材按传入顺序使用，请保持顺序");
  return { en: english.join("; "), zh: chinese.join("；") };
}

// Catalog titles belong to public API IDs, not the vendor's route labels.
const PUBLIC_DISPLAY_NAMES = {
  "st-gpt-image-2": "gpt-image-2",
  "st-image-2.5": "gpt-image-2.5",
  "st-gpt-image-2.6": "gpt-image-2.6",
  "seedance-2-0-per-request": "Seedance 2.0 · 按次",
  "seedance-2-0-per-second": "Seedance 2.0 · 按秒",
  "seedance-2-0-per-token": "Seedance 2.0 · Token",
  "seedance-2-0-fast-per-request": "Seedance 2.0 Fast · 按次",
  "seedance-2-0-fast-per-second": "Seedance 2.0 Fast · 按秒",
  "seedance-2-0-fast-per-token": "Seedance 2.0 Fast · Token",
  "seedance-2-0-mini-per-request": "Seedance 2.0 Mini · 按次",
  "seedance-2-0-mini-per-second": "Seedance 2.0 Mini · 按秒",
  "seedance-2-0-mini-per-token": "Seedance 2.0 Mini · Token",
  "seedance-2-5-per-request": "Seedance 2.5 · 按次",
  "seedance-2-5-per-second": "Seedance 2.5 · 按秒",
  "seedance-2-5-per-token": "Seedance 2.5 · Token",
  "seedance-2-5-flash-per-second": "Seedance 2.5 Flash · 按秒",
  "ap-kling-4-yz": "Kling 4.0 YZ · AP",
  "ap-wan-3-0-720p": "Wan 3.0 · AP 720p",
  "qs-wan-3-0-cc-720p": "Wan 3.0 CC · QS",
  "haya-seedance-2-5-vc-480p": "Seedance 2.5 VC · HAYA 480p",
  "shuikule-seedance-2-5-bd": "Seedance 2.5 BD · SKL",
  "shuikule-seedance-2-5-m": "Seedance 2.5 M · SKL",
  "shuikule-seedance-2-5-u": "Seedance 2.5 U · SKL",
  "vp-seedance-2-5-bd": "Seedance 2.5 BD · VP",
  "vp-seedance-2-5-flash-t": "Seedance 2.5 Flash T · VP",
  "vg-seedance-2-0-fast-cc": "Seedance 2.0 Fast · VG",
  "vg-seedance-2-5-op": "Seedance 2.5 OP · VG",
  "md-seedance-2-5-900-720p": "Seedance 2.5 900 · MD",
  "md-seedance-2-0-900-720p": "Seedance 2.0 Mini 900 · MD",
  "vw-seedance-2-0-fast": "Seedance 2.0 Fast · VW",
  "am-minimax-h3-official": "MiniMax H3 · 官方版",
  "ap-minimax-h3": "MiniMax H3 933 · 30秒",
  "ap-seedance-2-0-image-audio": "Seedance 2.0 903 · 图音",
  "mf-seedance-2-0-fast-gz": "Seedance 2.0 Fast · 官转",
  "mf-seedance-2-0-gz": "Seedance 2.0 · 官转",
  "mf-seedance-2-5-flash-gz": "Seedance 2.5 Flash · 官转",
  "mf-seedance-2-5-gz": "Seedance 2.5 · 官转",
  "ml-wan-3": "Wan 3.0 · ML",
  "omni-video-redraw": "Omni Video Redraw",
  "vp-seedance-2-5-flash": "Seedance 2.5 Flash · 720p",
  "vp-seedance-2-5-flash-m": "Seedance 2.5 Flash M",
  "vp-wan-3-0-native": "Wan 3.0 满参 · VP",
  "mf-seedance-2-5-special": "Seedance 2.5 · MF 特价",
  "mw-seedance-2-0-full": "Seedance 2.0 满血 · MW",
  "mw-seedance-2-0-mini": "Seedance 2.0 Mini · MW",
  "vp-seedance-2-5-vip-37": "Seedance 2.5 VIP · VP",
  "seedance-2-5-01": "Seedance 2.5 · 多参考",
  "seedance-2-5-02": "Seedance 2.5 · 人像参考",
  "seedance-2-5-03": "Seedance 2.5 · 4K",
  "seedance-2-5-04": "Seedance 2.5 · X 版",
  "seedance-2-0-01": "Seedance 2.0 满血 · 720p",
  "seedance-2-0-02": "Seedance 2.0 · 720p 多参考",
  "ty-seedance-2-0-full-933-w-720p": "Seedance 2.0 满血 · 933 W",
  "seedance-2-0-fast-933-720p": "Seedance 2.0 Fast · 933",
  "zy-seedance-2-5-discount2": "Seedance 2.5 · 720p 图生",
  "haya-seedance-2-5-xg-480p": "Seedance 2.5 XG · 480p",
  "ap-seedance-2-0-ot": "Seedance 2.0 · Token",
  "ap-seedance-2-0-ot-fast": "Seedance 2.0 Fast · Token",
  "ap-seedance-2-0-ot-mini": "Seedance 2.0 Mini · Token",
  "ap-seedance-2-5-ot": "Seedance 2.5 · Token",
  "ap-seedance-2-5-yz": "Seedance 2.5 · 1080p 按秒",
  "vp-seedance-2-5-fp": "Seedance 2.5 满血 · 1080p",
  "haya-seedance-2-5-m": "Seedance 2.5 · 全参考",
  "mg-seedance-2-5-6": "Seedance 2.5 · 图音联动",
  "vg-seedance-2-5-pa": "Seedance 2.5 满血 · 图音参考",
  "vg-seedance-2-5-wd": "Seedance 2.5 满血 · 720p",
  "vv-seedance-2-5-r2": "Seedance 2.5 · 480p",
  "vv-seedance-2-5-r2-plus": "Seedance 2.5 · 720p",
  "rs-seedance-2-0-fast": "Seedance 2.0 Fast · 720p",
  "seedance-2-0-full-933-720p": "Seedance 2.0 满血 933 · 720p",
  "seedance-2-0-mini-b1-480p": "Seedance 2.0 Mini · 480p",
  "seedance-2-0-mini-c9-933-720p": "Seedance 2.0 Mini · 720p",
  "gt-seedance-2-0-mini": "Seedance 2.0 Mini · 按秒",
  "gt-seedance-2-0-fast": "Seedance 2.0 Fast · 按秒",
  "gt-seedance-2-0-full": "Seedance 2.0 满血 · 智能时长",
  "ty-seedream-5-5": "Seedream 5.5",
  "ac-seedream-5-0-lite": "Seedream 5.0 Lite",
  "ac-seedream-5-0-pro": "Seedream 5.0 Pro · AC",
  "ty-seedream-5-pro": "Seedream 5.0 Pro · 2K",
  "ac-image-2-5-flare": "Image 2.5 Flare · 格式可选",
  "ac-image-2-5-sunburst": "Image 2.5 Sunburst · 格式可选",
  "ac-image-2": "Image 2 · 格式可选",
  "nw-image-2": "Image 2 · 画质可调",
  "nw-image-2-5": "Image 2.5",
  "nw-image-2-6": "Image 2.6",
  "tinysnow-image-2": "Image 2 · 批量出图",
  "tinysnow-image-2-5-flare": "Image 2.5 Flare · 批量出图",
  "tinysnow-image-2-5-sunburst": "Image 2.5 Sunburst · 批量出图",
  "wan-3-0-per-request": "Wan 3.0 · 特惠低价",
  "wan-3-0-per-second": "Wan 3.0 · 按秒",
  "wan-3-0-prime-per-second": "Wan 3.0 Prime · 按秒",
  "mw-seedance-2-5-slow": "Seedance 2.5 Slow · MW",
  image2: "Image 2 · OpenAI",
  "nano-banana-2": "Nano Banana 2 · Google",
  "vp-seedance-2-9-301010": "Seedance 2.9 301010 · VP",
  "am-seedance-2-5-nn-vip": "Seedance 2.5 NN VIP（AM）",
  "hj-magi-2": "MAGI-2（HJ）",
  "hn-minimax-h3-max": "MiniMax H3 Max（HN）",
  "mg-seedance-2-5-3": "Seedance 2.5 三号（MG）",
  "qs-magi-2-1080p": "MAGI-2（QS）",
  "ty-wan-3-0-w-1055": "Wan 3.0 · 高级稳定版",
  "vp-magi-2": "MAGI-2（VP）",
  "zv-magi-2": "MAGI-2（ZV）",
  "zy-magi-2": "MAGI-2（ZY）",
  "mg-magi-2": "Magi-2",
  "mf-magi-2": "Magi-2 · MF",
  "magi-2-per-second": "Magi-2 · 按秒",
  "ap-muse-video-720-10s": "Muse Video · 720p",
  "muse-zr-700": "Muse Video · Character",
  "mf-gemini-omni-1-2-flash": "Gemini Omni 1.2 Flash",
  "tt-gemini-omni-1-2-flash": "Gemini Omni 1.2 Flash",
  "ac-magi-2": "Magi-2 · 1080p",
  "mf-video-upscale": "Video Upscaler",
  "nw-nano-banana-2-1": "Nano Banana 2.1",
  "tinysnow-banana-3-1": "Nano Banana 2",
  "tinysnow-banana-3": "Nano Banana Pro",
  "sl-midjourney": "Midjourney Studio",
  "sl-midjourney-niji": "Midjourney Niji Studio",
  "ms-minimax-h3": "MiniMax H3 · Generate",
  "vg-minimax-h3-2k": "MiniMax H3 · 2K 按次",
  "ms-minimax-h3-upscale": "MiniMax H3 · Regenerate",
  "minimax-h3-768p": "MiniMax H3 · 768p",
  "ad-minimax-h3-replace": "MiniMax H3 · Character Replace",
  "ad-minimax-h3-replace-multi": "MiniMax H3 · Multi-Character Replace",
  "ty-face-processing-1-0": "Face Processing 1.0",
  "mw-vidu-q4-nopeak": "Vidu Q4",
};

const TOKEN_REFERENCE_EXTRA_SECONDS = 4;
const TOKEN_REFERENCE_PERCENT = 180;

const MODEL_DEFAULTS = Object.fromEntries(
  Object.entries(MODEL_MAPPING).map(([publicModel, name]) => {
      const profile = MODELS[name];
      const displayName = profile.displayName ?? PUBLIC_DISPLAY_NAMES[publicModel] ?? publicModel;
      const specs = profile.kind === "video" ? videoSpecs(name, profile) : [];
      const defaults = { displayName, ...(specs.length ? { videoSpecs: specs } : {}), description: modelDescription(profile, specs), icon: profile.icon, tags: [...new Set(profile.tags)] };
      if (profile.kind === "image") {
        const { resolution, image_size, images, action, n } = profile.parameters;
        const sizes = resolution?.values ?? image_size?.values ?? [null];
        defaults.imageSpecs = sizes.flatMap((size) => (action?.values ?? [null]).map((op) => ({
          ...(size ? (resolution ? { resolution: size } : { imageSize: size }) : {}),
          ...(op ? { action: op } : {}),
          minImages: Math.max(images?.constraints?.min_items ?? (images?.required ? 1 : 0), op === "edits" || op === "blend" ? 1 : 0),
          ...(images ? (images.constraints?.max_items !== undefined ? { maxImages: images.constraints.max_items } : {}) : { maxImages: 0 }),
          ...(n?.max ? { maxOutputs: n.max } : {}),
          ...(op === "hd_upscale" ? { requiresSourceTask: true } : {}),
        })));
      }
      if (profile.retailTier || /seedance|seedream|face-processing/.test(name)) defaults.vendor = "ByteDance";
      else if (/minimax|h3video/.test(name)) defaults.vendor = "Minimax";
      else if (/wan-/.test(name)) defaults.vendor = "Wan";
      else if (/kling-/.test(name)) defaults.vendor = "Kling";
      else if (/vidu/.test(name)) defaults.vendor = "Vidu";
      else if (/banana|gemini|omni/.test(name)) defaults.vendor = "Google";
      else if (/midjourney/.test(name)) defaults.vendor = "Midjourney";
      else if (/image-2|^image2$/.test(name)) defaults.vendor = "OpenAI";
      const expression = defaultExpression(profile);
      if (expression) defaults.billingExpr = expression;
      if (profile.billing.billing_unit === "million_tokens" && !profile.poolUnavailable) {
        const rates = profile.billing.tokens_per_second;
        defaults.videoTokenEstimate = {
          tokensPerSecond: Object.fromEntries(profile.parameters.resolution.values.filter((resolution) => rates[resolution]).map((resolution) => [resolution, rates[resolution]])),
          referenceExtraSeconds: TOKEN_REFERENCE_EXTRA_SECONDS,
          referencePercent: TOKEN_REFERENCE_PERCENT,
        };
      }
      return [publicModel, defaults];
  })
);

export function listConfiguredModelRoutes() {
  return Object.fromEntries(Object.entries(MODEL_MAPPING).map(([model, wire]) => [model, MODELS[wire].routes ?? MODELS[wire].imageRoutes ?? [wire]]));
}

export const meta = {
  apiVersion: 1,
  key: "lecapi",
  name: "LecAPI",
  icon: "text:LE",
  version: offerBook.version,
  author: { name: "QuantumNous" },
  website: "https://api.lecapi.net/docs",
  baseUrl: "https://api.lecapi.net",
  description: {
    en: "LecAPI image and video generation with model parameters, reference materials and published default pricing",
    zh: "LecAPI 图片与视频生成，包含模型参数、参考素材要求及公开默认定价",
  },
  requiredCapabilities: ["submit-no-retry@1", "media-duration@1", "lecapi-video-pool@1", "lecapi-route-cost@1", "lecapi-video-order@1", "lecapi-image-pool@1"],
  upstreams: ["vendor", "new_api"],
  fetchMode: "per_task",
  models: Object.keys(MODEL_MAPPING),
  modelDefaults: MODEL_DEFAULTS,
  usageSchema: VIDEO_USAGE_SCHEMA,
  usageProfiles: Object.entries(MODEL_MAPPING).map(([publicModel, name]) => {
      const profile = MODELS[name];
      if (profile.retailTier) return { models: [publicModel], schema: { requests: { type: "number", unit: "count",
        unitLabel: { en: "video", zh: "条" }, description: { en: "Video generation unit price", zh: "视频生成单价" } } } };
      const tokenPriced = profile.billing.billing_unit === "million_tokens";
      const schema = { ...(profile.kind === "image" ? IMAGE_USAGE_SCHEMA : tokenPriced ? TOKEN_VIDEO_USAGE_SCHEMA : VIDEO_USAGE_SCHEMA) };
      const resolution = profile.parameters.resolution;
      const resolutions = resolution?.values || [];
      schema.resolution = { ...schema.resolution, enum: resolution?.default ? resolutions : ["unspecified", ...resolutions] };
      if (profile.billing.upscale_prices) {
        schema.seconds = { ...schema.seconds, description: { en: "Video upscaling unit price", zh: "视频超分单价" } };
        schema.upscale_tier = { enum: profile.parameters.tier.values, description: { en: "Upscaling algorithm", zh: "超分算法" } };
        schema.fps = { enum: profile.parameters.fps.values.map(String), description: { en: "Output frame rate", zh: "输出帧率" } };
      }
      const usageProfile = { models: [publicModel], schema };
      if (profile.imageRoutes) usageProfile.examples = resolutions.map((resolution) => ({ label: resolution, facts: { requests: 1, image_count: 1, resolution, action: "imagine" } }));
      if (tokenPriced) {
        usageProfile.examples = [
          {
            label: resolution.default + " · 4s",
            facts: {
              requests: 1,
              seconds: 4,
              reference_seconds: 0,
              extra_images: 0,
              resolution: resolution.default,
              duration_tier: "short",
              video_input: "none",
              tokens: profile.billing.tokens_per_second[resolution.default] * 4,
            },
          },
        ];
      }
      return usageProfile;
  }),
  protocols: [
    { name: "openai_video", models: VIDEO_NAMES },
    { name: "openai_image", models: IMAGE_NAMES },
  ],
  routes: [
    { method: "POST", path: "/lecapi/v1/videos", type: "submit", decode: "createVideo", render: "task" },
    { method: "GET", path: "/lecapi/v1/videos/:task_id", type: "query", render: "task" },
    {
      method: "POST",
      path: "/lecapi/v1/images/generations",
      type: "submit",
      decode: "createImage",
      render: "task",
      models: SYNC_IMAGE_NAMES,
      retainResult: false,
    },
    { method: "POST", path: "/lecapi/v1/images/tasks", type: "submit", decode: "createImage", render: "task", models: ASYNC_IMAGE_NAMES },
    { method: "GET", path: "/lecapi/v1/images/:task_id", type: "query", render: "task" },
  ],
};

function modelProfile(ctx) {
  const name = ctx.upstreamModel || ctx.model;
  const vendorModel = vendorModelName(name);
  // Removed public prices can still have tasks polling with a frozen reservation.
  if (!vendorModel && typeof name === "string" && (SEEDANCE_RETAIL_ID.test(name.toLowerCase()) || CUSTOM_VIDEO_MODEL_ID.test(name.toLowerCase())))
    return { kind: "video", vendorModel: name, poolUnavailable: true, retailTier: true, billing: { billing_unit: "request" } };
  if (!vendorModel) throw new Error("unsupported LecAPI model");
  return { ...MODELS[vendorModel], vendorModel: vendorModel, publicModel: PUBLIC_MODEL_NAMES[vendorModel] };
}

function vendorModelName(name) {
  if (typeof name !== "string") return "";
  const lookup = name.toLowerCase();
  return Object.prototype.hasOwnProperty.call(MODEL_LOOKUP, lookup) ? MODEL_LOOKUP[lookup] : "";
}

function apiRoot(ctx) {
  return ctx.baseUrl.replace(/\/+$/, "") + (ctx.upstream?.kind === "new_api" ? "/lecapi" : "");
}

function parameterScopes(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("request body must be an object");
  const scopes = [input];
  for (let index = 0; index < scopes.length; index++) {
    for (const container of CONTAINERS) {
      if (scopes[index][container] === undefined) continue;
      const nested = scopes[index][container];
      if (!nested || typeof nested !== "object" || Array.isArray(nested)) throw new Error(container + " must be an object");
      scopes.push(nested);
      if (scopes.length > 64) throw new Error("too many parameter containers");
    }
  }
  return scopes;
}

function parameterValue(value, parameter, field) {
  if (
    parameter.type === "enum" &&
    parameter.values?.every((candidate) => typeof candidate === "number") &&
    typeof value === "string" &&
    /^\d+$/.test(value.trim())
  )
    value = Number(value);
  if (parameter.type === "integer" || parameter.type === "number") {
    if (typeof value !== "number" && (typeof value !== "string" || !/^-?\d+(?:\.\d+)?$/.test(value.trim()))) throw new Error(field + " must be a number");
    value = Number(value);
    if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER || (parameter.type === "integer" && !Number.isSafeInteger(value)))
      throw new Error(field + " must be a finite " + parameter.type);
    if ((parameter.min !== undefined && value < parameter.min) || (parameter.max !== undefined && value > parameter.max))
      throw new Error(field + " is outside the supported range");
  } else if (parameter.type === "boolean") {
    if (value === "true") value = true;
    if (value === "false") value = false;
    if (typeof value !== "boolean") throw new Error(field + " must be a boolean");
  } else if (parameter.type === "array") {
    if (!Array.isArray(value)) value = [value];
    value = value.slice();
    const constraints = parameter.constraints || {};
    if (value.length < (constraints.min_items || 0) || value.length > (constraints.max_items ?? 128))
      throw new Error(field + " has an unsupported number of items");
    return value;
  } else {
    if (typeof value !== "string") {
      if (parameter.type === "enum" && parameter.values?.some((candidate) => typeof candidate === "number")) value = Number(value);
      else throw new Error(field + " must be a string");
    } else value = value.trim();
    if (
      value === "" ||
      (typeof value === "string" &&
        Array.from(value).some((character) => {
          const code = character.charCodeAt(0);
          return code < 9 || code === 11 || code === 12 || (code >= 14 && code < 32) || code === 127;
        }))
    )
      throw new Error(field + " must not be empty or contain control characters");
    if (parameter.maxLength && Array.from(value).length > parameter.maxLength) throw new Error(field + " is too long");
  }
  if (parameter.values && !parameter.values.includes(value)) {
    const equivalent =
      typeof value === "string"
        ? parameter.values.find((candidate) => typeof candidate === "string" && candidate.toLowerCase() === value.toLowerCase())
        : undefined;
    if (equivalent === undefined) throw new Error(field + " must be one of " + parameter.values.join(", "));
    value = equivalent;
  }
  return value;
}

function closestImageAspectRatio(width, height, profile) {
  const ratios = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9"];
  if (["lec-sl-midjourney", "lec-sl-midjourney-niji"].includes(profile.vendorModel)) ratios.push("4:5", "5:4");
  let closest,
    closestDistance = Infinity;
  for (const ratio of ratios) {
    if (!profile.parameters.aspect_ratio.values.includes(ratio)) continue;
    const [numerator, denominator] = ratio.split(":").map(Number);
    // Relative distance treats landscape and portrait canvases symmetrically.
    const distance = Math.abs(Math.log(width / height / (numerator / denominator)));
    if (distance < closestDistance) {
      closest = ratio;
      closestDistance = distance;
    }
  }
  if (!closest) throw new Error("model does not support a canvas aspect ratio");
  return closest;
}

function materialValue(value, parameter, field) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    value = value.url || value.image_url || value.video_url || value.audio_url;
    if (value && typeof value === "object") value = value.url;
  }
  if (typeof value !== "string" || !value.trim()) throw new Error(field + " must contain media URLs");
  value = value.trim();
  const constraints = parameter.constraints || {};
  if (value.startsWith("data:")) {
    if (!constraints.allow_data_url) throw new Error(field + " does not support data URLs");
    const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(value);
    if (!match || !match[2] || (constraints.mime_types && !constraints.mime_types.includes(match[1]))) throw new Error(field + " has an unsupported data URL");
    const bytes = Math.floor((match[2].length * 3) / 4) - (match[2].endsWith("==") ? 2 : match[2].endsWith("=") ? 1 : 0);
    if (bytes > (constraints.max_bytes ?? 67108864)) throw new Error(field + " exceeds the media size limit");
    return value;
  }
  const url = /^(https?):\/\/([^/?#\s]+)(?:[^\s]*)$/i.exec(value);
  if (!url || !(constraints.url_schemes || ["https"]).includes(url[1].toLowerCase()) || url[2].includes("@"))
    throw new Error(field + " requires public " + (constraints.url_schemes || ["https"]).join("/").toUpperCase() + " URLs");
  return value;
}

// Building and reservation use this same final body. Nested quantities cannot
// bypass validation, and channel mappings select the actual upstream rules.
function submission(ctx, profile = modelProfile(ctx)) {
  const capabilityModel = profile.capabilityTemplate || profile.vendorModel;
  const body = { model: ctx.upstream?.kind === "new_api" ? profile.publicModel : profile.vendorModel };
  if (profile.retired) throw new Error(profile.publicModel + " is no longer available on LecAPI");
  const media = {},
    files = [];
  const orderedFrames = {};
  let requestedCount;
  const aliases = {
    seconds: "duration",
    resolution_name: "resolution",
    ratio: "aspect_ratio",
    image: "images",
    image_url: "images",
    image_urls: "images",
    input_reference: "images",
    video: "videos",
    video_url: "videos",
    video_urls: "videos",
    audio_url: "audios",
    audio_urls: "audios",
    first_frame_url: "first_frame",
    last_frame_url: "last_frame",
  };
  for (const scope of parameterScopes(ctx.requestBody)) {
    for (const field of Object.keys(scope)) {
      let value = scope[field];
      if (CONTAINERS.includes(field)) continue;
      if (field === "model") {
        const names = [ctx.model, ctx.upstreamModel, profile.publicModel];
        if (!profile.poolRoute) names.push(profile.vendorModel);
        if (
          typeof value !== "string" ||
          !names.some((name) => typeof name === "string" && name.toLowerCase() === value.toLowerCase())
        )
          throw new Error("model must match the selected channel model");
        continue;
      }
      if (QUANTITIES.includes(field)) {
        const quantity = parameterValue(value, { type: "integer", min: 1, max: profile.kind === "image" ? profile.parameters.n?.max || 1 : 1 }, field);
        if (profile.kind === "video") continue;
        if (requestedCount !== undefined && requestedCount !== quantity) throw new Error("conflicting image count parameters");
        requestedCount = quantity;
        if (profile.parameters.n) body.n = quantity;
        continue;
      }
      let target = field === "audio" && !profile.parameters.audio ? "audios" : aliases[field] || field;
      if (capabilityModel === "lec-vw-seedance-2-0-fast" && target === "last_frame") throw new Error("last_frame is not supported by this model");
      if (target === "first_frame" || target === "last_frame") {
        const nativeField = target === "first_frame" ? "start_image" : "end_image";
        if (profile.parameters[nativeField]) target = nativeField;
        else if (profile.ordered_frame_images || profile.parameters.mode?.values.includes("frames2video")) {
          if (orderedFrames[target] !== undefined) throw new Error("duplicate " + target);
          orderedFrames[target] = materialValue(value, profile.parameters.images, target);
          continue;
        }
      }
      if (!profile.poolRoute && ["first_frame", "last_frame"].includes(target) && !profile.parameters[target]) target = "images";
      if (target === "size" && !profile.parameters.size && typeof value === "string") {
        value = value.trim();
        if (/^\d+:\d+$/.test(value)) target = "aspect_ratio";
        else if (/^(?:\d+p|[124]k)$/i.test(value)) target = "resolution";
        else if (profile.kind === "image" && profile.parameters.aspect_ratio) {
          const dimensions = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(value);
          if (!dimensions) throw new Error("size must contain pixel dimensions, a supported aspect ratio or a resolution");
          const width = Number(dimensions[1]),
            height = Number(dimensions[2]);
          if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0)
            throw new Error("size must contain positive safe integer pixel dimensions");
          // Snap the canvas shape without changing resolution or its billing tier.
          value = closestImageAspectRatio(width, height, profile);
          target = "aspect_ratio";
        }
      }
      const parameter = profile.parameters[target];
      if (!parameter) throw new Error(field + " is not supported by " + profile.publicModel);
      if (MEDIA_FIELDS.includes(target)) {
        const items = parameter.type === "array" ? (Array.isArray(value) ? value : [value]) : [value];
        for (const item of items) (media[target] || (media[target] = [])).push(materialValue(item, parameter, target));
      } else {
        const normalized = parameterValue(value, parameter, target);
        if (body[target] !== undefined && JSON.stringify(body[target]) !== JSON.stringify(normalized)) throw new Error("conflicting " + target + " parameters");
        body[target] = normalized;
      }
    }
  }
  for (const file of ctx.files || []) {
    const original = file.field.replace(/\[\]$/, "");
    const target = aliases[original] || original;
    const parameter = profile.parameters[target],
      constraints = parameter?.constraints || {};
    if (!MEDIA_FIELDS.includes(target) || !parameter || !constraints.allow_files)
      throw new Error("multipart files are not supported for " + file.field + " on " + profile.publicModel);
    if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > (constraints.max_bytes ?? 67108864))
      throw new Error(file.field + " exceeds the media size limit");
    if (constraints.mime_types && !constraints.mime_types.includes(file.mimeType)) throw new Error(file.field + " has an unsupported media type");
    const reference = { __fileRef: file.ref, encoding: "dataUrl", maxBytes: constraints.max_bytes || 67108864 };
    (media[target] || (media[target] = [])).push(reference);
    files.push({ field: target, ref: file.ref });
  }
  if (["lec-sl-midjourney", "lec-sl-midjourney-niji"].includes(profile.vendorModel) && body.action === undefined) {
    // Infer the canvas action from every reference alias and nested parameter scope.
    const referenceCount = media.images?.length || 0;
    body.action = referenceCount === 0 ? "imagine" : referenceCount === 1 ? "edits" : "blend";
  }
  if (orderedFrames.first_frame || orderedFrames.last_frame) {
    if (!orderedFrames.first_frame) throw new Error("last_frame requires first_frame");
    if (media.images?.length || media.videos?.length || media.audios?.length) throw new Error("frame inputs cannot be combined with other reference materials");
    if (profile.parameters.mode) {
      const mode = orderedFrames.last_frame ? "frames2video" : "singleImage2video";
      if (body.mode !== undefined && body.mode !== mode) throw new Error("mode conflicts with frame inputs");
      body.mode = parameterValue(mode, profile.parameters.mode, "mode");
    }
    media.images = orderedFrames.last_frame ? [orderedFrames.first_frame, orderedFrames.last_frame] : [orderedFrames.first_frame];
  }
  for (const [field, parameter] of Object.entries(profile.parameters)) {
    if (MEDIA_FIELDS.includes(field)) {
      if (media[field]?.length)
        body[field] =
          parameter.type === "array"
            ? parameterValue(media[field], parameter, field)
            : media[field].length === 1
              ? media[field][0]
              : parameterValue(media[field], { type: "array", constraints: { max_items: 1 } }, field)[0];
      else if (parameter.required || parameter.constraints?.min_items) throw new Error(field + " is required");
    } else if (body[field] === undefined) {
      if (parameter.default !== undefined) body[field] = parameterValue(parameter.default, parameter, field);
      else if (parameter.required) throw new Error(field + " is required");
    }
  }
  const imageCount = media.images?.length || 0,
    videoCount = media.videos?.length || 0,
    audioCount = media.audios?.length || 0;
  if (profile.max_reference_images && imageCount + (media.first_frame?.length || 0) + (media.last_frame?.length || 0) > profile.max_reference_images)
    throw new Error("too many combined reference images and frames");
  if (capabilityModel === "lec-ap-muse-video-720-10s" && imageCount + (media.first_frame?.length || 0) + (media.last_frame?.length || 0) > 4)
    throw new Error("reference images and frames support at most four combined images");
  if (profile.billing.billing_unit === "million_tokens") {
    const frameCount = (body.first_frame ? 1 : 0) + (body.last_frame ? 1 : 0);
    if (frameCount && (videoCount || imageCount + frameCount > 2))
      throw new Error("first and last frames support at most two combined images and cannot be combined with reference videos");
    if (["edit", "extend"].includes(body.omni_reference_task_type) && !videoCount)
      throw new Error(body.omni_reference_task_type + " requires reference videos");
  }
  const referenceImageCount = imageCount + (media.start_image?.length || 0) + (media.end_image?.length || 0);
  if (profile.audiovisual_requires_image && (audioCount || videoCount) && !referenceImageCount) throw new Error("Reference audio or video requires a reference image");
  if (profile.max_reference_total && referenceImageCount + videoCount + audioCount + (media.documents?.length || 0) > profile.max_reference_total)
    throw new Error("too many combined reference materials");
  if (capabilityModel === "lec-mg-seedance-2-5-6" && audioCount && !imageCount) throw new Error("audio references require at least one image");
  if (capabilityModel === "lec-gt-seedance-2-0-full") {
    if ((videoCount || audioCount) && !imageCount) throw new Error("video or audio references require at least one image");
    if (body.mode === "frames2video" && (imageCount !== 2 || videoCount || audioCount))
      throw new Error("frames2video requires exactly two images and no video or audio references");
  }
  if (body.size && !profile.parameters.size.values && !/^[1-9]\d{1,4}x[1-9]\d{1,4}$/i.test(body.size))
    throw new Error("size must contain positive pixel dimensions");
  if (
    body.subjects &&
    (body.subjects.length !== imageCount || body.subjects.some((name) => typeof name !== "string" || !/^[A-Za-z][A-Za-z ,.'-]*$/.test(name)))
  )
    throw new Error("subjects must contain one English name per reference image");
  if (["lec-sl-midjourney", "lec-sl-midjourney-niji"].includes(profile.vendorModel)) {
    if (body.action !== "hd_upscale" && !body.prompt) throw new Error("prompt is required");
    if (["edits", "blend"].includes(body.action) && !imageCount) throw new Error("images are required for " + body.action);
    if (body.draft && body.version !== "8.1") throw new Error("draft requires Midjourney version 8.1");
    if (body.action === "hd_upscale" && (body.original_task_id === undefined || body.index === undefined))
      throw new Error("hd_upscale requires original_task_id and index");
  }
  if (capabilityModel === "lec-am-minimax-h3-official") {
    if (body.last_frame && !body.first_frame) throw new Error("last_frame requires first_frame");
    if (body.first_frame && (imageCount || videoCount || audioCount))
      throw new Error("frame inputs cannot be combined with other reference materials");
  }
  if ((profile.capabilityTemplate || profile.vendorModel) === "lec-ms-minimax-h3") {
    if (body.resolution === "2K" && body.duration > 15) throw new Error("2K supports at most 15 seconds");
    if (body.resolution === "480p" && videoCount) throw new Error("480p does not support reference videos");
  }
  if (profile.billing.upscale_prices && profile.billing.upscale_prices[body.tier]?.[body.resolution]?.[body.fps] === undefined)
    throw new Error("unsupported upscaling algorithm, resolution and frame rate combination");
  // Smart duration reserves the longest supported output while preserving -1 upstream.
  let seconds = body.duration === -1 ? profile.parameters.duration.max : body.duration || 0,
    referenceSeconds = 0,
    measuredReferenceDuration = 0;
  if (!ctx.validateRouteOnly && (
    profile.source_duration ||
    profile.bill_reference_videos ||
    (profile.billing.video_reference_input_prices?.[body.resolution] > 0) ||
    (profile.poolReferenceInputPrices?.[body.resolution] !== undefined) ||
    ((profile.capabilityTemplate || profile.vendorModel) === "lec-ms-minimax-h3" && videoCount) ||
    profile.max_reference_video_seconds ||
    profile.max_reference_video_total_seconds
  )) {
    for (const reference of media.videos || []) {
      const duration = typeof reference === "object" ? utils.mediaDuration({ fileRef: reference.__fileRef }) : utils.mediaDuration({ url: reference });
      if (
        !Number.isFinite(duration) ||
        duration <= 0 ||
        duration > 3600 ||
        (profile.max_reference_video_seconds && duration > profile.max_reference_video_seconds)
      )
        throw new Error("reference video duration is outside the supported range");
      // Wan's pooled input seconds follow AJ's per-clip rounding on all routes.
      measuredReferenceDuration += duration;
      referenceSeconds += profile.bill_reference_videos || profile.roundReferenceClips ? Math.ceil(duration) : duration;
    }
    if (!profile.billing.video_reference_input_prices && !profile.poolReferenceInputPrices) referenceSeconds = Math.ceil(referenceSeconds);
    if (profile.reference_video_duration_must_not_exceed_output && measuredReferenceDuration > seconds)
      throw new Error("combined reference video duration cannot exceed output duration");
    if (referenceSeconds > 3600) throw new Error("combined reference video duration exceeds 3600 seconds");
    if (profile.max_reference_video_total_seconds && measuredReferenceDuration > profile.max_reference_video_total_seconds)
      throw new Error("combined reference video duration exceeds the supported range");
    if (profile.source_duration) seconds = referenceSeconds;
    if ((profile.capabilityTemplate || profile.vendorModel) === "lec-ms-minimax-h3" && videoCount) {
      if (referenceSeconds < 1 || referenceSeconds > 15) throw new Error("reference videos must total at most 15 seconds");
      if (ctx.requestBody.reference_video_seconds !== undefined && body.reference_video_seconds !== referenceSeconds)
        throw new Error("reference_video_seconds must match the measured videos");
      body.reference_video_seconds = referenceSeconds;
    }
  }
  if ((profile.capabilityTemplate || profile.vendorModel) === "lec-ms-minimax-h3" && !videoCount) delete body.reference_video_seconds;
  for (const field of ["source_task_id", "original_task_id", "draft_task_id"]) {
    if (body[field] === undefined) continue;
    const origin = (ctx.originTasks || []).find((task) => task.taskId === body[field]);
    if (!origin || origin.status !== "SUCCESS") throw new Error(field + " must reference a completed task owned by this account");
    const source = responseObject(origin.data);
    if (field === "source_task_id") {
      if (vendorModelName(source.model) !== "lec-ms-minimax-h3" || String(source.resolution || source.size).toUpperCase() !== "768P")
        throw new Error("source_task_id must reference a completed 768P MiniMax-H3 MS generation");
      seconds = Number(source.seconds ?? source.duration);
      if (!Number.isInteger(seconds) || seconds < 4 || seconds > 15) throw new Error("source_task_id must have a duration between 4 and 15 seconds");
    } else if (vendorModelName(source.model) !== profile.vendorModel) throw new Error(field + " must reference the same upstream model");
    body[field] = origin.upstreamTaskId;
  }
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600) throw new Error("video duration must be between 0 and 3600 seconds");
  let tokens = 0;
  if (profile.billing.billing_unit === "million_tokens") {
    const rate = profile.billing.tokens_per_second[body.resolution];
    // LecAPI freezes this estimate and later settles from total_tokens. Reference
    // video requests add four seconds or 80%, whichever reserves more tokens.
    tokens = videoCount ? Math.max((seconds + TOKEN_REFERENCE_EXTRA_SECONDS) * rate, (seconds * rate * TOKEN_REFERENCE_PERCENT) / 100) : seconds * rate;
    if (!Number.isSafeInteger(tokens) || tokens <= 0 || tokens > 2147483647)
      throw new Error("estimated video tokens exceed the supported range");
  }
  return {
    profile: profile,
    body: body,
    seconds: seconds,
    referenceSeconds: referenceSeconds,
    imageCount: imageCount,
    videoCount: videoCount,
    outputCount: requestedCount || body.n || 1,
    files: files,
    tokens: tokens,
  };
}

function videoPoolSubmission(ctx, profile, includeAlternatives) {
  const resolutionParameter = profile.parameters.resolution;
  let selected;
  const routeAlternatives = [];
  const dispatchCosts = includeAlternatives && ctx.upstream?.kind !== "new_api" &&
    profile.uniformVideoPool && profile.billing.billing_unit === "request" && !profile.keepRouteOrder ? {} : undefined;
  const routeCosts = includeAlternatives && ctx.upstream?.kind !== "new_api" && profile.enforceSecondRouteCost ? {} : undefined;
  for (const vendorModel of profile.routes) {
    const candidate = MODELS[vendorModel];
    const fixed = FIXED_VIDEO_OUTPUTS[vendorModel] || {};
    const parameters = profile.retailTier?.parametersByRoute?.[vendorModel] ?? candidate.parameters;
    const duration = parameters.duration || (fixed.duration ? { type: "integer", values: [fixed.duration] } : null);
    let defaultDuration = duration?.default ?? fixed.duration;
    if (duration) {
      try {
        defaultDuration = parameterValue(profile.parameters.duration.default, duration, "duration");
      } catch {
        // This candidate can still use its own default if duration is omitted.
      }
    }
    try {
      const request = submission(ctx, {
        ...candidate,
        vendorModel,
        publicModel: profile.publicModel,
        poolRoute: true,
        roundReferenceClips: profile.roundReferenceClips,
        poolReferenceInputPrices: profile.uniformVideoPool ? profile.billing.video_reference_input_prices : undefined,
        parameters: {
          ...parameters,
          aspect_ratio: { ...parameters.aspect_ratio, default: profile.parameters.aspect_ratio.default },
          resolution: { ...resolutionParameter, values: poolRouteResolutions(profile, vendorModel) },
          ...(duration ? { duration: { ...duration, default: defaultDuration } } : {}),
        },
      });
      const resolution = request.body.resolution;
      if (profile.retailTier) {
        const params = profile.parameters;
        const audioCount = request.body.audios?.length ?? 0;
        if (!params.aspect_ratio.values.includes(request.body.aspect_ratio) || request.seconds < params.duration.min || request.seconds > params.duration.max ||
            request.imageCount + request.videoCount + audioCount > (profile.max_reference_total ?? Infinity) ||
            request.videoCount + audioCount > (profile.maxAudioVideo ?? Infinity)) continue;
      }
      if (!videoPoolAcceptsRate(profile, candidate, resolution, request.videoCount > 0)) continue;
      if (ctx.upstream?.kind !== "new_api") {
        if (fixed.resolution) delete request.body.resolution;
        if (fixed.duration) delete request.body.duration;
      }
      if (selected) {
        // Alternatives must share the reservation facts and effective output settings.
        if (request.seconds !== selected.seconds || request.videoCount !== selected.videoCount || resolution !== selected.resolution ||
            request.referenceSeconds !== selected.referenceSeconds || request.tokens !== selected.tokens) continue;
        routeAlternatives.push(request.body);
      } else {
        selected = { ...request, profile, resolution };
        if (!includeAlternatives || ctx.upstream?.kind === "new_api") return selected;
      }
      if (routeCosts) {
        const upstream = candidate.billing;
        routeCosts[vendorModel] = {
          outputSecond: videoOutputRate(upstream, resolution, request.videoCount > 0),
          referenceSecond: request.videoCount ? upstream.video_reference_input_prices?.[resolution] ?? 0 : 0,
          // Match the durations this route can return for usage settlement.
          durations: duration.values || Array.from({ length: duration.max - duration.min + 1 }, (_, index) => duration.min + index),
        };
      }
      if (dispatchCosts) dispatchCosts[vendorModel] = videoOutputRate(candidate.billing, resolution, request.videoCount > 0);
    } catch {
      // A candidate can be excluded before submit, never by downgrading its input.
    }
  }
  if (selected) {
    const references = [];
    if (selected.videoCount) references.push("video");
    if (selected.imageCount || selected.body.start_image || selected.body.first_frame) references.push("image");
    if (selected.body.audios?.length) references.push("audio");
    const media = references.join("+") || "text";
    const spec = [profile.vendorModel, selected.resolution, selected.seconds, media].join("/");
    return { ...selected, routeAlternatives, routeCosts, dispatch: dispatchCosts && { spec, costs: dispatchCosts } };
  }
  throw new Error("No LecAPI route supports this combination of resolution, duration and reference materials. Available resolutions: " + resolutionParameter.values.join(", "));
}

// Delayed retries can outlive the factory catalog that froze their candidates.
export function filterLecAPIRetryRoutes(routes, model) {
  const name = typeof model === "string" ? model.toLowerCase() : "";
  const tier = SEEDANCE_REQUEST_TIERS[name];
  // A frozen retry must still be eligible for the task's original retail tier after a catalog update.
  if (SEEDANCE_REQUEST_SERIES[name] || (!tier && (SEEDANCE_RETAIL_ID.test(name) || CUSTOM_VIDEO_MODEL_ID.test(name)))) return [];
  const current = MODELS[vendorModelName(name)];
  if (current?.retired || current?.poolUnavailable) return [];
  return routes.filter(route => Object.hasOwn(MODELS, route) && MODELS[route].kind === "video" &&
    !MODELS[route].retired && (!tier || tier.routes.includes(route)) && (!current?.routes || current.routes.includes(route)));
}

export function listLecAPIVideoRoutes() {
  return Object.keys({ ...SEEDANCE_REQUEST_TIERS, ...SEEDANCE_POOLS, ...WAN_POOLS, ...MAGI_POOLS }).filter(name => !MODELS[name]?.poolUnavailable).flatMap((model) => (MODELS[model]?.routes ?? []).map((route) => ({
    model,
    route,
    resolutions: poolRouteResolutions(MODELS[model], route).filter((resolution) => {
      if (!Object.hasOwn(WAN_POOLS, model)) return true;
      const upstream = MODELS[route].billing;
      return (upstream.resolution_prices?.[resolution] ?? upstream.price_per_request) < MODELS[model].billing.resolution_prices[resolution];
    }),
  })).filter(({ resolutions }) => resolutions.length));
}

function imagePoolSubmission(ctx, profile, includeAlternatives) {
  // Normalize once against the public contract, including nested resolution,
  // quantities and file references. Never downgrade a request to fit a route.
  const request = submission(ctx, profile);
  const resolution = request.body.resolution;
  const candidates = [];
  for (const vendorModel of profile.imageRoutes) {
    const candidate = MODELS[vendorModel];
    if (candidate.retired) continue;
    const { billing, parameters } = candidate;
    const cost = billing.price_per_image ?? billing.resolution_prices?.[resolution];
    if (!Number.isFinite(cost) || cost <= 0 || !(cost < profile.billing.resolution_prices[resolution])) continue;
    if (request.outputCount > (parameters.n?.max ?? 1)) continue;
    const constraints = parameters.images.constraints;
    if ((request.body.images || []).some((image) => {
      // Multipart uploads are inlined as data URLs by the host.
      if (typeof image !== "string" || image.startsWith("data:")) return !constraints.allow_data_url;
      return !constraints.url_schemes.includes(image.slice(0, image.indexOf(":")).toLowerCase());
    })) continue;
    const body = { ...request.body, model: vendorModel };
    if (!parameters.n) delete body.n;
    candidates.push({ cost, body });
  }
  if (!candidates.length) throw new Error("No affordable LecAPI image route supports this resolution, image count and reference material combination");
  if (ctx.upstream?.kind === "new_api") return request;
  candidates.sort((a, b) => a.cost - b.cost);
  return { ...request, body: candidates[0].body,
    ...(includeAlternatives ? { imageAlternatives: candidates.slice(1).map(({ body }) => body) } : {}) };
}

function resolveSubmission(ctx, includeAlternatives = false) {
  const profile = modelProfile(ctx);
  const requested = typeof ctx.model === "string" ? ctx.model.toLowerCase() : "";
  if ((SEEDANCE_RETAIL_ID.test(requested) || CUSTOM_VIDEO_MODEL_ID.test(requested)) && requested !== profile.vendorModel)
    throw new Error("Model mapping is outside this Seedance price tier");
  if (INTERNAL_IMAGE_MODELS.has(profile.vendorModel) || INTERNAL_IMAGE_MODELS.has(vendorModelName(ctx.model)))
    throw new Error("Use a public LecAPI image model instead of a private route");
  if (profile.imageRoutes) return imagePoolSubmission(ctx, profile, includeAlternatives);
  if (profile.poolUnavailable) throw new Error("No LecAPI route is currently available for this model");
  if (!profile.retired && (INTERNAL_VIDEO_MODELS.has(profile.vendorModel) || INTERNAL_VIDEO_MODELS.has(vendorModelName(ctx.model))))
    throw new Error("Use a public LecAPI video entry instead of a retired route model name");
  return profile.routes ? videoPoolSubmission(ctx, profile, includeAlternatives) : submission(ctx, profile);
}

export function buildSubmitRequest(ctx) {
  const request = resolveSubmission(ctx, true);
  if (ctx.upstream?.kind !== "new_api") {
    const fixed = FIXED_VIDEO_OUTPUTS[request.profile.vendorModel];
    if (fixed?.resolution) delete request.body.resolution;
    if (fixed?.duration) delete request.body.duration;
  }
  const path =
    request.profile.kind === "image"
      ? ctx.upstream?.kind === "new_api" && ASYNC_IMAGE_MODELS.includes(request.profile.vendorModel)
        ? "/v1/images/tasks"
        : "/v1/images/generations"
      : "/v1/videos";
  return {
    url: apiRoot(ctx) + path,
    method: "POST",
    headers: { Authorization: "Bearer " + ctx.apiKey, "Content-Type": "application/json" },
    body: request.body,
    action: request.profile.kind === "image" ? request.body.action || "imagine" : "generate",
    ...(request.routeAlternatives ? { lecapiRouteAlternatives: request.routeAlternatives } : {}),
    ...(request.routeAlternatives?.length && request.profile.keepRouteOrder ? { lecapiKeepRouteOrder: true } : {}),
    ...(request.routeCosts ? { lecapiRouteCosts: request.routeCosts } : {}),
    ...(request.dispatch ? { lecapiDispatch: request.dispatch } : {}),
    ...(request.imageAlternatives?.length ? { lecapiImageAlternatives: request.imageAlternatives } : {}),
  };
}

export function extractUsage(ctx) {
  const request = resolveSubmission(ctx);
  if (request.profile.retailTier) return { requests: 1 };
  if (ctx.usagePurpose === "billing_ratios")
    return request.profile.kind === "image" && (request.profile.imageRoutes || request.profile.billing.price_per_image !== undefined) ? { image_count: request.outputCount } : { requests: 1 };
  if (request.profile.kind === "image")
    return { requests: 1, image_count: request.outputCount, resolution: request.body.resolution || "unspecified", action: request.body.action || "imagine" };
  const facts = {
    requests: 1,
    seconds: request.seconds,
    reference_seconds:
      (request.profile.capabilityTemplate || request.profile.vendorModel) === "lec-ms-minimax-h3" ||
      request.profile.bill_reference_videos ||
      request.profile.billing.video_reference_input_prices
        ? request.referenceSeconds
        : 0,
    extra_images: (request.profile.capabilityTemplate || request.profile.vendorModel) === "lec-ms-minimax-h3" ? Math.max(request.imageCount - 5, 0) : 0,
    resolution: request.resolution || request.body.resolution || "unspecified",
    duration_tier: request.seconds > 15 ? "long" : "short",
    video_input: request.videoCount > 0 ? "video" : "none",
  };
  if (request.profile.billing.upscale_prices) {
    facts.upscale_tier = request.body.tier;
    facts.fps = String(request.body.fps);
  }
  if (request.profile.billing.billing_unit === "million_tokens") facts.tokens = request.tokens;
  return facts;
}

function responseObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid LecAPI response");
  if (value.object === "lecapi.task") return responseObject(value.output || {});
  if (
    !value.status &&
    !value.id &&
    !value.task_id &&
    value.data &&
    typeof value.data === "object" &&
    !Array.isArray(value.data) &&
    !value.data.url &&
    !value.data.b64_json &&
    (value.data.status || value.data.id || value.data.task_id)
  )
    return value.data;
  return value;
}

function imageEntries(value, allowRoot) {
  const body = responseObject(value),
    entries = [];
  const data = body.data === undefined ? (body.images === undefined ? body.result?.data || body.result?.images : body.images) : body.data;
  for (const entry of Array.isArray(data) ? data : data && typeof data === "object" ? [data] : []) {
    if (typeof entry === "string" && /^https?:\/\/\S+$/.test(entry)) entries.push({ url: entry });
    else if (entry && typeof entry === "object") {
      const image = {};
      if (typeof entry.url === "string" && entry.url.trim()) image.url = entry.url;
      if (typeof entry.b64_json === "string" && entry.b64_json.trim()) image.b64_json = entry.b64_json;
      if (typeof entry.revised_prompt === "string") image.revised_prompt = entry.revised_prompt;
      if (image.url || image.b64_json) entries.push(image);
    }
  }
  if (!entries.length && (allowRoot || body.object === "image")) {
    const url = resultURL(value);
    if (url) entries.push({ url: url });
    else if (typeof body.b64_json === "string" && body.b64_json.trim()) entries.push({ b64_json: body.b64_json });
  }
  return entries;
}

function resultURL(value) {
  const body = responseObject(value);
  for (const candidate of [
    body.url,
    body.result_url,
    body.video_url,
    body.download_url,
    body.metadata?.url,
    body.result?.url,
    body.output?.url,
    body.video?.url,
  ]) {
    if (typeof candidate === "string" && /^https?:\/\/[^\s]+$/.test(candidate)) return candidate;
  }
  return "";
}

function signedURLTimestamp(value) {
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric >= 1000000000 ? Math.floor(numeric > 1000000000000 ? numeric / 1000 : numeric) : 0;
  const compact = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(String(value));
  if (compact) return Math.floor(Date.UTC(Number(compact[1]), Number(compact[2]) - 1, Number(compact[3]), Number(compact[4]), Number(compact[5]), Number(compact[6])) / 1000);
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0;
}

function signedURLExpiration(value) {
  if (typeof value !== "string") return 0;
  const queryStart = value.indexOf("?");
  if (queryStart < 0) return 0;
  const query = value.slice(queryStart + 1).split("#", 1)[0];
  const parameters = {};
  for (const pair of query.split("&")) {
    const separator = pair.indexOf("=");
    if (separator < 0) continue;
    try {
      const key = decodeURIComponent(pair.slice(0, separator).replace(/\+/g, " ")).toLowerCase();
      if (parameters[key] === undefined) parameters[key] = decodeURIComponent(pair.slice(separator + 1).replace(/\+/g, " "));
    } catch {
      continue;
    }
  }

  for (const key of ["expires", "expire", "expiration", "expires_at", "expiresat", "expiry", "valid_until"]) {
    if (parameters[key] !== undefined) {
      const expiration = signedURLTimestamp(parameters[key]);
      if (expiration > 0) return expiration;
    }
  }

  for (const prefix of ["x-amz", "x-goog", "x-oss"]) {
    const signedAt = signedURLTimestamp(parameters[prefix + "-date"] || "");
    const duration = Number(parameters[prefix + "-expires"]);
    if (signedAt > 0 && Number.isFinite(duration) && duration > 0) return signedAt + duration;
  }

  for (const key of ["q-sign-time", "q-key-time"]) {
    const interval = parameters[key]?.split(";");
    if (interval?.length === 2) {
      const expiration = signedURLTimestamp(interval[1]);
      if (expiration > 0) return expiration;
    }
  }
  return 0;
}

// Carry structured rejection details through both immediate and polled failures.
function lecapiTaskFailure(response, body) {
  const code = response.error?.code ?? body.error?.code ?? body.error_code ?? response.error_code ?? body.code ?? response.code;
  const type = response.error?.type ?? body.error?.type ?? body.error_type ?? response.error_type;
  return {
    status: "FAILURE",
    reason:
      response.error?.message || body.error?.message || body.fail_reason || response.fail_reason ||
      body.error_message || response.error_message || body.message || response.message ||
      (typeof body.error === "string" && body.error) || (typeof response.error === "string" && response.error) ||
      "LecAPI generation failed",
    errorCode: typeof code === "string" ? code : undefined,
    errorType: typeof type === "string" ? type : undefined,
  };
}

export function parseTaskResult(ctx, response) {
  const body = responseObject(response),
    id = response.object === "lecapi.task" ? response.id : body.id || body.task_id || body.metadata?.task_id;
  if (id !== undefined && id !== ctx.taskId) return { status: "UNKNOWN", reason: "LecAPI returned a different task id" };
  const rawStatus = response.object === "lecapi.task" ? response.status : body.status;
  const status = {
    queued: "QUEUED",
    submitted: "SUBMITTED",
    pending: "QUEUED",
    in_progress: "IN_PROGRESS",
    processing: "IN_PROGRESS",
    running: "IN_PROGRESS",
    completed: "SUCCESS",
    succeeded: "SUCCESS",
    success: "SUCCESS",
    failed: "FAILURE",
    failure: "FAILURE",
    cancelled: "FAILURE",
    canceled: "FAILURE",
  }[String(rawStatus || "").toLowerCase()];
  if (!status) return { status: "UNKNOWN", reason: "Unrecognized LecAPI task status" };
  if (status === "FAILURE" || body.success === false) return lecapiTaskFailure(response, body);
  if (status === "SUCCESS") {
    const images = imageEntries(response, modelProfile(ctx).kind === "image");
    if (!images.length && !resultURL(response)) return { status: "FAILURE", reason: "LecAPI completed without a deliverable" };
    return { status: "SUCCESS", progress: "100%" };
  }
  const progress = Number(String(body.progress ?? "").replace(/%$/, ""));
  return Number.isFinite(progress) && progress >= 0 ? { status: status, progress: Math.min(progress, 99) + "%" } : { status: status };
}

export function parseSubmitResponse(ctx, response) {
  const body = responseObject(response.body);
  if (body.success === false || body.error)
    return {
      taskId: ctx.publicTaskId || utils.uuid(),
      taskData: response.body,
      immediate: lecapiTaskFailure(response.body, body),
    };
  const id = response.body.object === "lecapi.task" ? response.body.id : body.id || body.task_id || body.metadata?.task_id;
  const profile = modelProfile(ctx);
  const images = imageEntries(response.body, profile.kind === "image");
  const hasUpstreamTaskId = typeof id === "string" && !!id.trim();
  const state = {
    kind: profile.kind,
    queryable: hasUpstreamTaskId && (profile.kind === "video" || ASYNC_IMAGE_MODELS.includes(profile.vendorModel)),
  };
  if (profile.billing.upscale_prices) state.settleOutputDuration = true;
  if (profile.routes?.includes(ctx.lecapiSubmitRoute)) {
    state.lecapiSubmitRoute = ctx.lecapiSubmitRoute;
    if (typeof ctx.lecapiRetryURL === "string" && Array.isArray(ctx.lecapiRetryCandidates)) {
      state.lecapiRetryURL = ctx.lecapiRetryURL;
      state.lecapiRetryCandidates = ctx.lecapiRetryCandidates;
      if (Number.isInteger(ctx.lecapiRetryAttemptsLeft)) state.lecapiRetryAttemptsLeft = ctx.lecapiRetryAttemptsLeft;
      if (ctx.lecapiRetryInFlight) state.lecapiRetryInFlight = ctx.lecapiRetryInFlight;
    }
  }
  const rawStatus = response.body.object === "lecapi.task" ? response.body.status : body.status;
  if (["failed", "failure", "cancelled", "canceled"].includes(String(rawStatus || "").toLowerCase())) {
    const taskId = typeof id === "string" && id.trim() ? id : ctx.publicTaskId || utils.uuid();
    return { taskId: taskId, taskData: response.body, immediate: lecapiTaskFailure(response.body, body), state: state };
  }
  const terminalSuccess = ["completed", "succeeded", "success"].includes(String(rawStatus || "").toLowerCase());
  if (terminalSuccess || (images.length && !rawStatus)) {
    const taskId = typeof id === "string" && id.trim() ? id : ctx.publicTaskId || utils.uuid();
    const immediate = images.length ? { status: "SUCCESS", progress: "100%" } : parseTaskResult({ ...ctx, taskId: taskId }, response.body);
    return { taskId: taskId, taskData: response.body, immediate: immediate, state: state };
  }
  if (typeof id !== "string" || !id.trim()) throw new Error("LecAPI did not return a task id or image payload");
  return { taskId: id, taskData: response.body, state: state };
}

export function buildQueryRequest(ctx) {
  // LecAPI exposes its asynchronous media task IDs through the video task API.
  // A chained gateway uses this plugin's image/video native query wrapper.
  const image = ctx.upstream?.kind === "new_api" && modelProfile(ctx).kind === "image";
  return {
    url: apiRoot(ctx) + (image ? "/v1/images/" : "/v1/videos/") + encodeURIComponent(ctx.taskId),
    method: "GET",
    headers: { Authorization: "Bearer " + ctx.apiKey },
  };
}

export function extractUsageOnComplete(ctx, result, response) {
  if (result.status !== "SUCCESS") return {};
  const body = responseObject(response),
    profile = modelProfile(ctx);
  if (profile.kind === "image") {
    const entries = imageEntries(response, true);
    const count = Math.max(entries.filter((entry) => entry.url).length, entries.filter((entry) => entry.b64_json).length);
    return count > 0 && count <= 128 ? { image_count: count } : {};
  }
  if (profile.billing.billing_unit === "million_tokens") {
    const value = body.usage?.total_tokens ?? body.total_tokens;
    if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) return {};
    const tokens = Number(value);
    // Missing or malformed usage keeps the frozen estimate. Explicit zero is
    // real usage, and completion cannot change the frozen input or resolution.
    return Number.isSafeInteger(tokens) && tokens >= 0 && tokens <= 2147483647 ? { tokens: tokens } : {};
  }
  const duration = body.seconds ?? body.duration;
  const seconds = Number(duration);
  if (profile.billing.upscale_prices && ctx.state?.settleOutputDuration) {
    if (typeof duration !== "number" && (typeof duration !== "string" || !/^\d+(?:\.\d+)?$/.test(duration))) return {};
    return Number.isFinite(seconds) && seconds > 0 && seconds <= 3600 ? { seconds } : {};
  }
  // Output seconds may replace the reservation, while reference measurements
  // and extra-image charges stay frozen from the submitted body.
  if (profile.retailTier || profile.source_duration || (profile.capabilityTemplate || profile.vendorModel) === "lec-ms-minimax-h3-upscale") return {};
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > 3600) return {};
  const selectedRoute = ctx.state?.lecapiSubmitRoute;
  let durationProfiles = [profile];
  if (profile.uniformVideoPool) {
    const historicalSeedance = profile.enforceSecondRouteCost &&
      typeof selectedRoute === "string" && LEGACY_SEEDANCE_WIRE.test(selectedRoute) &&
      MODELS[selectedRoute]?.billing.billing_unit === "second";
    durationProfiles = profile.routes.includes(selectedRoute) || historicalSeedance
      ? [MODELS[selectedRoute]]
      : profile.routes.map((route) => MODELS[route]);
  }
  if (!durationProfiles.some(({ parameters }) => {
    const parameter = parameters.duration;
    return parameter && seconds >= (parameter.min ?? 1) && seconds <= (parameter.max ?? 3600) &&
      (!parameter.values || parameter.values.includes(seconds));
  }) || ((profile.capabilityTemplate || profile.vendorModel) === "lec-ms-minimax-h3" && body.resolution === "2K" && seconds > 15))
    return {};
  return { seconds: seconds, duration_tier: seconds > 15 ? "long" : "short" };
}

export function extractUsageOnSubmit(ctx, response) {
  return extractUsageOnComplete(ctx, { status: "SUCCESS" }, response);
}

export function listArtifacts(task) {
  if (task.status !== "SUCCESS") return [];
  const body = responseObject(task.data);
  const imageTask = ["imagine", "edits", "blend", "hd_upscale"].includes(task.action) || MODELS[vendorModelName(body.model)]?.kind === "image";
  const entries = imageEntries(task.data, imageTask);
  if (entries.length)
    return entries
      .filter((entry) => entry.url)
      .map((entry, index) => ({ key: "image-" + (index + 1), type: "image", mimeType: "image/png" }))
      .concat(
        entries
          .filter((entry) => !entry.url && entry.b64_json)
          .map((entry, index) => ({ key: "image-b64-" + (index + 1), type: "image", mimeType: "image/png" }))
      );
  return resultURL(task.data) ? [{ key: "video", type: "video", mimeType: "video/mp4" }] : [];
}

export function buildContentRequest(ctx) {
  const image = /^image-(b64-)?([1-9]\d*)$/.exec(ctx.artifactKey);
  if (!image && ctx.artifactKey !== "video") throw new Error("artifact_not_found");
  let data = ctx.data;
  // Before state was persisted, synchronous images could inherit the gateway ID.
  // Legacy rows need a distinct provider ID or a matching stored task ID to refresh.
  const profile = modelProfile(ctx);
  const storedResponse = data && typeof data === "object" && !Array.isArray(data) ? data : {};
  const storedTaskId =
    storedResponse.object === "lecapi.task"
      ? storedResponse.id
      : storedResponse.id || storedResponse.task_id || storedResponse.metadata?.task_id;
  const hasRealImageTaskId =
    typeof ctx.upstreamTaskId === "string" &&
    !!ctx.upstreamTaskId &&
    (ctx.upstreamTaskId !== ctx.publicTaskId || storedTaskId === ctx.upstreamTaskId);
  const queryable =
    ctx.state?.queryable ??
    (profile.kind === "video" || (ASYNC_IMAGE_MODELS.includes(profile.vendorModel) && hasRealImageTaskId));
  // Prefer the signed URL's actual expiration; completion age alone can cause
  // unnecessary queries and rate limits while OSS archives a still-valid URL.
  const completedAt = Number(responseObject(data).completed_at);
  const now = utils.unixNow();
  const completedAge = now - completedAt;
  const sourceURL = resultURL(data);
  const sourceExpiresAt = signedURLExpiration(sourceURL);
  const freshSignedURL = sourceExpiresAt > 0 && sourceExpiresAt - now > 30;
  const recentUnsignedResult = sourceExpiresAt === 0 && completedAt > 0 && completedAge >= 0 && completedAge < 60;
  const freshResult = !!sourceURL && (freshSignedURL || recentUnsignedResult);
  if (ctx.upstreamTaskId && queryable && !freshResult) {
    const query = buildQueryRequest({ ...ctx, taskId: ctx.upstreamTaskId });
    const refreshed = utils.fetch(query);
    if (refreshed.status < 200 || refreshed.status >= 300) throw new Error("LecAPI result refresh failed (HTTP " + refreshed.status + ")");
    const body = responseObject(refreshed.body);
    const id = refreshed.body.object === "lecapi.task" ? refreshed.body.id : body.id || body.task_id || body.metadata?.task_id;
    if (id !== ctx.upstreamTaskId) throw new Error("LecAPI result refresh returned a different task id");
    const result = parseTaskResult({ ...ctx, taskId: ctx.upstreamTaskId }, refreshed.body);
    if (result.status !== "SUCCESS") throw new Error("LecAPI result is not available");
    data = refreshed.body;
  }
  const entry = image ? imageEntries(data, true).filter((item) => (image[1] ? !item.url && item.b64_json : item.url))[Number(image[2]) - 1] : undefined;
  const url = image ? entry?.url || (entry?.b64_json ? "data:image/png;base64," + entry.b64_json : "") : resultURL(data);
  if (!url) throw new Error("artifact_not_found");
  return { url: url, method: "GET", credentialless: true };
}

function decodeRequest(ctx, kind, nativeRoute) {
  if (!ctx.body || !["json", "multipart"].includes(ctx.body.kind)) throw new Error("JSON or multipart body required");
  let body;
  if (ctx.body.kind === "json") {
    if (!ctx.body.value || typeof ctx.body.value !== "object" || Array.isArray(ctx.body.value)) throw new Error("JSON object required");
    body = utils.json.clone(ctx.body.value);
  } else {
    body = {};
    for (const [field, values] of Object.entries(ctx.body.fields || {})) {
      let value = values.length === 1 ? values[0] : values.slice();
      if (typeof value === "string" && /^[[{]/.test(value.trim())) {
        try {
          value = JSON.parse(value);
        } catch {
          throw new Error(field + " must contain valid JSON");
        }
      }
      body[field.replace(/\[\]$/, "")] = value;
    }
  }
  const requestedModel = ctx.model || body.model;
  const vendorModel = vendorModelName(requestedModel);
  const model = ctx.model || (vendorModel ? PUBLIC_MODEL_NAMES[vendorModel] : requestedModel);
  if (typeof model !== "string" || !model.trim()) throw new Error("model is required");
  if (INTERNAL_IMAGE_MODELS.has(vendorModel) || INTERNAL_IMAGE_MODELS.has(vendorModelName(body.model)))
    throw new Error("Use a public LecAPI image model instead of a private route");
  if (vendorModel && MODELS[vendorModel].retired) throw new Error(PUBLIC_MODEL_NAMES[vendorModel] + " is no longer available on LecAPI");
  if (vendorModel && MODELS[vendorModel].poolUnavailable) throw new Error("No LecAPI route is currently available for this model");
  if (INTERNAL_VIDEO_MODELS.has(vendorModel) || INTERNAL_VIDEO_MODELS.has(vendorModelName(body.model)))
    throw new Error("Use a public LecAPI video entry instead of a retired route model name");
  if (vendorModel && MODELS[vendorModel].kind !== kind) throw new Error("model does not support this media endpoint");
  const seedancePerSecond = SEEDANCE_POOLS[vendorModel] && MODELS[vendorModel].billing.billing_unit === "second";
  if (seedancePerSecond || (!nativeRoute && SEEDANCE_REQUEST_TIERS[vendorModel])) {
    resolveSubmission({ model, upstreamModel: vendorModel, requestBody: body, files: ctx.body.files, validateRouteOnly: true });
  }
  // Image response_format belongs to the host presenter. The vendor still
  // receives its documented default; the host converts URLs when requested.
  if (!nativeRoute && kind === "image") delete body.response_format;
  const origins = [];
  for (const scope of parameterScopes(body))
    for (const field of ["original_task_id", "source_task_id", "draft_task_id"]) {
      if (scope[field] !== undefined) {
        if (typeof scope[field] !== "string" || !/^task_[A-Za-z0-9_-]+$/.test(scope[field])) throw new Error(field + " must be a gateway task id");
        if (!origins.includes(scope[field])) origins.push(scope[field]);
      }
    }
  return { kind: "submit", model: model, requestBody: body, ...(origins.length ? { originTaskIds: origins } : {}) };
}

function nativeTask(ctx, task) {
  const status =
    { NOT_START: "queued", SUBMITTED: "queued", QUEUED: "queued", IN_PROGRESS: "in_progress", SUCCESS: "completed", FAILURE: "failed" }[task.status] ||
    "unknown";
  const model = ctx.model || task.properties?.origin_model_name;
  const mapped = vendorModelName(task.properties?.upstream_model_name || model);
  const profile = MODELS[mapped];
  const output = publicResponse(task.data || {}, profile?.routes || profile?.imageRoutes || profile?.historicalPool ? model : "");
  if (typeof model === "string") output.model = PUBLIC_MODEL_NAMES[vendorModelName(model)] || model;
  return {
    object: "lecapi.task",
    id: task.task_id,
    status: status,
    progress: task.progress,
    output: output,
    ...(task.fail_reason ? { error: { message: task.fail_reason } } : {}),
  };
}

// Presenters translate only model identity fields. IDs, signed media URLs and
// other provider data stay intact, and the persisted upstream snapshot is read-only.
function publicResponse(value, poolModel = "") {
  if (Array.isArray(value)) return value.map((item) => publicResponse(item, poolModel));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      ["model", "model_name", "origin_model_name", "upstream_model_name"].includes(key) && typeof item === "string"
        ? (poolModel && (MODELS[vendorModelName(item)]?.kind === "video" || INTERNAL_IMAGE_MODELS.has(vendorModelName(item))) ? poolModel : PUBLIC_MODEL_NAMES[vendorModelName(item)]) || item
        : publicResponse(item, poolModel),
    ])
  );
}

export const native = {
  createVideo: (ctx) => decodeRequest(ctx, "video", true),
  createImage: (ctx) => decodeRequest(ctx, "image", true),
  task: nativeTask,
};

export const protocols = {
  openai_video: {
    decodeRequest: (ctx) => decodeRequest(ctx, "video", false),
    render: (ctx, task) => {
      const mapped = vendorModelName(task.properties?.upstream_model_name || ctx.model);
      const profile = MODELS[mapped];
      const body = publicResponse(responseObject(task.data || {}), profile?.routes || profile?.historicalPool ? ctx.model : "");
      if (typeof ctx.model === "string") body.model = PUBLIC_MODEL_NAMES[vendorModelName(ctx.model)] || ctx.model;
      return body;
    },
  },
  openai_image: {
    decodeRequest: (ctx) => decodeRequest(ctx, "image", false),
    render: (ctx, task) => ({ data: imageEntries(task.data, true), ...(task.data?.created ? { created: task.data.created } : {}) }),
  },
};
