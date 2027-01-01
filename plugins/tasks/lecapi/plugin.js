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
// @end model-config.js
// LecAPI public media catalog and pricing snapshot: 2026-12-14.
// Sources: https://api.lecapi.net/api/media-models/catalog, /api/pricing, and authenticated /v1/models.
// Catalog version: sha256:157886883713980fc1ee7a4e8d0c68e502e1d43c95c2849a06d5e4e973978fea.
// Pricing version: a42d372ccf0b5dd13ecf71203521f9d2.
// New routes were cross-checked against public pricing and the authenticated /v1/models list.
// The catalog determines media kinds. Audio operations follow the separate docs snapshot below.
// Prices use the platform’s 1:1 CNY accounting unit. Apply the fixed fee once to each upstream rate.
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
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["http", "https"], allow_data_url: true } },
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

const QN_VIDEO_MODELS = {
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
  "lec-mg-qn-2-5": {
    kind: "video", icon: "QN.Color",
    tags: ["image", "video", "audio", "per_request"],
    face_policy: "native",
    fixedOutput: { resolution: "720p" },
    parameters: {
      prompt: { type: "string", required: true, maxLength: 20000 },
      duration: { type: "integer", required: true, default: 5, min: 5, max: 30 },
      aspect_ratio: { type: "enum", default: "16:9", values: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
      resolution: { type: "enum", default: "720p", values: ["720p"] },
      images: { type: "array", constraints: { max_items: 30, url_schemes: ["https"] } },
      videos: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
      audios: { type: "array", constraints: { max_items: 10, url_schemes: ["https"] } },
    },
    billing: { billing_unit: "request", resolution_prices: { "720p": 4.5 } },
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

// Seedance routes were renamed upstream from Seedance to QN. Keep the old
// profiles queryable for historical tasks, but never use them for new work.
const LEGACY_SEEDANCE_WIRE = /^lec-(?:.*-)?(?:seedance|sd)-2-[05](?:-|$)/i;
for (const [wire, profile] of Object.entries(MODELS)) {
  if (LEGACY_SEEDANCE_WIRE.test(wire)) profile.retired = true;
}
for (const [wire, profile] of Object.entries(QN_VIDEO_MODELS)) {
  MODELS[wire] = profile;
  if (profile.fixedOutput) FIXED_VIDEO_OUTPUTS[wire] = profile.fixedOutput;
}
// Upstream QN replaced the old Seedance spelling for the token-priced AP route.
// Keep the historical Seedance wire readable, but publish and submit through QN.
MODELS["lec-ap-qn-2-5-ot"] = {
  ...MODELS["lec-ap-seedance-2-5-ot"],
  name: "Seedance 2.5 官转（AP）",
  retired: false,
};

// Newly published routable image and video models from the authenticated catalog.
const UPSTREAM_CATALOG_MODELS = {
  "lec-ac-image-2": {"kind":"image","displayName":"Image 2（AC）","icon":"OpenAI","tags":["image","per_request"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["1:1","16:9","9:16","4:3","3:4","3:2","2:3"],"constraints":{}},"resolution":{"type":"enum","default":"1K","values":["1K","2K","4K"],"constraints":{}},"output_format":{"type":"enum","default":"jpeg","values":["jpeg","png"],"constraints":{}},"output_compression":{"type":"integer","min":0,"max":100,"constraints":{}},"background":{"type":"enum","default":"auto","values":["auto","transparent","opaque"],"constraints":{}},"response_format":{"type":"enum","default":"url","values":["url","b64_json"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":16,"url_schemes":["https"],"mime_types":["image/png","image/jpeg","image/webp"],"max_bytes":52428799}},"mask":{"type":"string","constraints":{"url_schemes":["https"],"mime_types":["image/png"]}},"input_fidelity":{"type":"enum","default":"low","values":["low","high"],"constraints":{}}},"billing":{"billing_unit":"request","price_per_request":0.08,"resolution_prices":{"1K":0.08,"2K":0.08,"4K":0.08}},"max_reference_images":16},
  "lec-ac-image-2-5-flare": {"kind":"image","displayName":"Image 2.5 Flare（AC）","icon":"OpenAI","tags":["image","per_request"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":32000},"aspect_ratio":{"type":"enum","default":"16:9","values":["1:1","16:9","9:16","4:3","3:4","3:2","2:3"],"constraints":{}},"resolution":{"type":"enum","default":"1K","values":["1K","2K","4K"],"constraints":{}},"output_format":{"type":"enum","default":"jpeg","values":["jpeg","png"],"constraints":{}},"output_compression":{"type":"integer","min":0,"max":100,"constraints":{}},"background":{"type":"enum","default":"auto","values":["auto","transparent","opaque"],"constraints":{}},"response_format":{"type":"enum","default":"url","values":["url","b64_json"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":16,"url_schemes":["https"],"mime_types":["image/png","image/jpeg","image/webp"],"max_bytes":52428799}},"mask":{"type":"string","constraints":{"url_schemes":["https"],"mime_types":["image/png"]}},"input_fidelity":{"type":"enum","default":"low","values":["low","high"],"constraints":{}}},"billing":{"billing_unit":"request","price_per_request":0.05,"resolution_prices":{"1K":0.05,"2K":0.1,"4K":0.1}},"max_reference_images":16},
  "lec-ac-image-2-5-sunburst": {"kind":"image","displayName":"Image 2.5 Sunburst（AC）","icon":"OpenAI","tags":["image","per_request"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":32000},"aspect_ratio":{"type":"enum","default":"16:9","values":["1:1","16:9","9:16","4:3","3:4","3:2","2:3"],"constraints":{}},"resolution":{"type":"enum","default":"1K","values":["1K","2K","4K"],"constraints":{}},"output_format":{"type":"enum","default":"jpeg","values":["jpeg","png"],"constraints":{}},"output_compression":{"type":"integer","min":0,"max":100,"constraints":{}},"background":{"type":"enum","default":"auto","values":["auto","transparent","opaque"],"constraints":{}},"response_format":{"type":"enum","default":"url","values":["url","b64_json"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":16,"url_schemes":["https"],"mime_types":["image/png","image/jpeg","image/webp"],"max_bytes":52428799}},"mask":{"type":"string","constraints":{"url_schemes":["https"],"mime_types":["image/png"]}},"input_fidelity":{"type":"enum","default":"low","values":["low","high"],"constraints":{}}},"billing":{"billing_unit":"request","price_per_request":0.05,"resolution_prices":{"1K":0.05,"2K":0.1,"4K":0.1}},"max_reference_images":16},
  "lec-aj-happywan-preview": {"kind":"video","displayName":"HappyWan Preview（AJ）","icon":"AlibabaCloud.Color","tags":["multi","image","video","audio"],"parameters":{"prompt":{"type":"string","constraints":{},"maxLength":20000},"duration":{"type":"integer","default":5,"min":2,"max":45,"step":1,"constraints":{"allow_auto":true}},"aspect_ratio":{"type":"enum","default":"adaptive","values":["adaptive","21:9","16:9","4:3","1:1","3:4","9:16"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["480p","720p","1080p"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":50,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"reference_task_type":{"type":"enum","default":"auto","values":["auto","reference","extend"],"constraints":{}},"return_last_frame":{"type":"boolean","constraints":{}},"output_format":{"type":"enum","default":"mp4","values":["mp4","mov"],"constraints":{}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"1080p":0.75,"480p":0.21,"720p":0.39},"equivalent_second_price":0.39},"max_reference_images":50},
  "lec-am-gemini-omni-1-2-flash": {"kind":"video","displayName":"Gemini Omni 1.2 Flash（AM）","icon":"Gemini.Color","tags":["multi","image"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":20000},"duration":{"type":"integer","default":5,"min":3,"max":15,"constraints":{}},"aspect_ratio":{"type":"enum","default":"9:16","values":["9:16","16:9"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["720p","1080p"],"constraints":{}},"images":{"type":"array","required":true,"constraints":{"min_items":1,"max_items":3,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":0,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":0,"url_schemes":["https"]}}},"billing":{"billing_unit":"request","price_per_request":1,"resolution_prices":{"1080p":1.3,"720p":1}},"max_reference_total":3,"max_reference_images":3},
  "lec-am-happywan-hh": {"kind":"video","displayName":"HappyWan HH（AM）","icon":"AlibabaCloud.Color","tags":["discount","multi","image","video","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":15000},"duration":{"type":"integer","default":5,"min":4,"max":45,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","3:4","4:3","1:1","21:9"],"constraints":{}},"resolution":{"type":"enum","default":"480p","values":["480p","720p"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":50,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}}},"billing":{"billing_unit":"request","price_per_request":3,"resolution_prices":{"480p":3,"720p":4.5},"video_reference_prices":{"480p":6,"720p":9}},"max_reference_total":70,"max_reference_images":50,"bill_reference_videos":true},
  "lec-ap-qn-2-5-yz": {"kind":"video","displayName":"QN 2.5（AP）","icon":"QN.Color","tags":["per_second"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"duration":{"type":"integer","default":5,"min":4,"max":30,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1","4:3","3:4","4:5","5:4","21:9","9:21"],"constraints":{}},"resolution":{"type":"enum","default":"480p","values":["480p","720p","1080p"],"constraints":{}},"videos":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"images":{"type":"array","constraints":{"max_items":30,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"1080p":1.75,"480p":0.32,"720p":0.45},"equivalent_second_price":0.32},"max_reference_images":30,"face_policy":"supported"},
  "lec-gt-happywan": {"kind":"video","displayName":"HappyWan（官渠）","icon":"AlibabaCloud.Color","tags":["multi","image","video","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":20000},"duration":{"type":"integer","default":5,"min":4,"max":45,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","4:3","3:4","1:1","21:9","adaptive"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["480p","720p","1080p"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":50,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"omni_reference_task_type":{"type":"enum","default":"auto","values":["auto","reference","edit","extend"],"constraints":{}}},"billing":{"billing_unit":"second","resolution_prices":{"1080p":0.5,"480p":0.14,"720p":0.26},"equivalent_second_price":0.26},"max_reference_images":50,"max_reference_video_seconds":45,"audio_requires_image_or_video":true},
  "lec-gt-happywan-prime": {"kind":"video","displayName":"HappyWan Prime（官渠）","icon":"AlibabaCloud.Color","tags":["multi","image","video","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":20000},"duration":{"type":"integer","default":5,"min":4,"max":45,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","4:3","3:4","1:1","21:9","adaptive"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["480p","720p","1080p"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":50,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"omni_reference_task_type":{"type":"enum","default":"auto","values":["auto","reference","edit","extend"],"constraints":{}}},"billing":{"billing_unit":"second","resolution_prices":{"1080p":0.77,"480p":0.22,"720p":0.4},"equivalent_second_price":0.4},"max_reference_images":50,"max_reference_video_seconds":45,"audio_requires_image_or_video":true},
  "lec-gt-qn-2-0-fast-sdj": {"kind":"video","displayName":"QN 2.0 Fast SDJ（官渠）","icon":"QN.Color","tags":["multi","image","video","audio"],"parameters":{"prompt":{"type":"string","constraints":{},"maxLength":20000},"duration":{"type":"integer","default":5,"min":4,"max":15,"step":1,"constraints":{"allow_auto":true}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","4:3","3:4","1:1","21:9","adaptive"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["480p","720p"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":9,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":3,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":3,"url_schemes":["https"]}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"480p":0.1589,"720p":0.2236},"equivalent_second_price":0.2236},"max_reference_images":9,"audio_requires_image_or_video":true},
  "lec-gt-qn-2-0-full-sdj": {"kind":"video","displayName":"QN 2.0 满血 SDJ（官渠）","icon":"QN.Color","tags":["multi","image","video","audio"],"parameters":{"prompt":{"type":"string","constraints":{},"maxLength":20000},"duration":{"type":"integer","default":5,"min":4,"max":15,"step":1,"constraints":{"allow_auto":true}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","4:3","3:4","1:1","21:9","adaptive"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["480p","720p","1080p","4k"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":9,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":3,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":3,"url_schemes":["https"]}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"1080p":0.6618,"480p":0.2236,"4k":1.8236,"720p":0.2706},"equivalent_second_price":0.2706,"video_reference_prices":{"1080p":1.0824,"4k":2.8236,"480p":0,"720p":0}},"max_reference_images":9,"audio_requires_image_or_video":true,"bill_reference_videos":true},
  "lec-gt-qn-2-0-mini-sdj": {"kind":"video","displayName":"QN 2.0 Mini SDJ（官渠）","icon":"QN.Color","tags":["multi","image","video","audio"],"parameters":{"prompt":{"type":"string","constraints":{},"maxLength":20000},"duration":{"type":"integer","default":5,"min":4,"max":15,"step":1,"constraints":{"allow_auto":true}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","4:3","3:4","1:1","21:9","adaptive"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["480p","720p"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":9,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":3,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":3,"url_schemes":["https"]}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"480p":0.1118,"720p":0.153},"equivalent_second_price":0.153},"max_reference_images":9,"audio_requires_image_or_video":true},
  "lec-gt-qn-2-5-flash-sdj": {"kind":"video","displayName":"QN 2.5 Flash SDJ（官渠）","icon":"QN.Color","tags":["multi","image","video","audio"],"parameters":{"prompt":{"type":"string","constraints":{},"maxLength":20000},"duration":{"type":"integer","default":5,"min":4,"max":30,"step":1,"constraints":{"allow_auto":true}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","4:3","3:4","1:1","21:9","adaptive"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["480p","720p"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":30,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":5,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"omni_reference_task_type":{"type":"enum","default":"auto","values":["auto","reference","edit"],"constraints":{}}},"billing":{"billing_unit":"second","resolution_prices":{"480p":0.2118,"720p":0.3412},"equivalent_second_price":0.3412},"max_reference_images":30,"audio_requires_image_or_video":true},
  "lec-gt-qn-2-5-full-sdj": {"kind":"video","displayName":"QN 2.5 满血 SDJ（官渠）","icon":"QN.Color","tags":["multi","image","audio"],"parameters":{"prompt":{"type":"string","constraints":{},"maxLength":20000},"duration":{"type":"integer","default":5,"min":4,"max":30,"step":1,"constraints":{"allow_auto":true}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","4:3","3:4","1:1","21:9","adaptive"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["480p","720p","1080p","4k"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":30,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"1080p":1.4118,"480p":0.2471,"4k":3.3765,"720p":0.3883},"equivalent_second_price":0.3883,"video_reference_prices":{"1080p":1.8589,"4k":4.5295,"720p":0.4,"480p":0}},"max_reference_images":30,"audio_requires_image_or_video":true,"bill_reference_videos":true},
  "lec-gt-wan-3-0": {"kind":"video","displayName":"Wan 3.0（官渠）","icon":"AlibabaCloud.Color","tags":["full","multi","image","video","audio","per_second"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"duration":{"type":"integer","default":5,"min":2,"max":30,"step":1,"constraints":{"allow_auto":true}},"resolution":{"type":"enum","default":"720p","values":["480p","720p","1080p"],"constraints":{}},"aspect_ratio":{"type":"enum","default":"adaptive","values":["adaptive","auto","16:9","9:16","1:1","4:3","3:4","21:9"],"constraints":{}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"images":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":5,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":5,"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"1080p":0.5,"480p":0.15,"720p":0.26},"equivalent_second_price":0.26},"max_reference_images":10},
  "lec-gt-wan-3-0-prime": {"kind":"video","displayName":"Wan 3.0 Prime（官渠）","icon":"AlibabaCloud.Color","tags":["full","multi","image","video","audio","per_second"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"duration":{"type":"integer","default":5,"min":2,"max":30,"step":1,"constraints":{"allow_auto":true}},"resolution":{"type":"enum","default":"720p","values":["480p","720p","1080p"],"constraints":{}},"aspect_ratio":{"type":"enum","default":"adaptive","values":["adaptive","auto","16:9","9:16","1:1","4:3","3:4","21:9"],"constraints":{}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"images":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":5,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":5,"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"1080p":0.97,"480p":0.25,"720p":0.5},"equivalent_second_price":0.5},"max_reference_images":10},
  "lec-hc-qn-2-5-t": {"kind":"video","displayName":"QN 2.5 T（HC）","icon":"QN.Color","tags":["720p","image","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":15000},"duration":{"type":"integer","required":true,"default":5,"min":5,"max":30,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":30,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":0,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}}},"billing":{"billing_unit":"request","price_per_request":5.5,"resolution_prices":{"720p":5.5}},"max_reference_total":40,"max_reference_images":30,"face_policy":"native"},
  "lec-jl-kling-4": {"kind":"video","displayName":"Kling 4.0（JL）","icon":"Kling.Color","tags":["multi","image","video"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":5000},"duration":{"type":"integer","default":5,"min":3,"max":30,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1","21:9","adaptive"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["720p","1080p"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":7,"url_schemes":["https"],"mime_types":["image/png","image/jpeg"],"max_bytes":31457280}},"videos":{"type":"array","constraints":{"max_items":1,"url_schemes":["https"],"mime_types":["video/mp4","video/quicktime"],"max_bytes":314572800}},"audios":{"type":"array","constraints":{"max_items":0,"url_schemes":["https"],"mime_types":["audio/mpeg","audio/wav","audio/x-wav"],"max_bytes":52428800}}},"billing":{"billing_unit":"second","resolution_prices":{"1080p":0.2,"720p":0.14},"equivalent_second_price":0.14},"max_reference_total":7,"max_reference_images":7},
  "lec-jw-qn-2-5-full": {"kind":"video","displayName":"QN 2.5 满血（JW）","icon":"QN.Color","tags":["image","video","audio","720p"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":20000},"duration":{"type":"integer","default":5,"min":5,"max":30,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1","4:3","3:4","21:9","auto"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":30,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}}},"billing":{"billing_unit":"request","price_per_request":4,"resolution_prices":{"720p":4}},"max_reference_total":50,"max_reference_images":30},
  "lec-jw-qn-2-5-flash": {"kind":"video","displayName":"QN 2.5 Flash（JW）","icon":"QN.Color","tags":["image","video","audio","720p"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":20000},"duration":{"type":"integer","default":5,"min":5,"max":30,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1","4:3","3:4","21:9","auto"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":5,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":5,"url_schemes":["https"]}}},"billing":{"billing_unit":"request","price_per_request":2.5,"resolution_prices":{"720p":2.5}},"max_reference_total":20,"max_reference_images":10,"max_reference_video_total_seconds":30,"max_reference_audio_total_seconds":30},
  "lec-kr-image-2-5-flare": {"kind":"image","displayName":"Image 2.5 Flare（KR）","icon":"OpenAI","tags":["per_request","multi","image"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"images":{"type":"array","constraints":{"max_items":16,"url_schemes":["https"],"mime_types":["image/png","image/jpeg","image/webp"]}},"n":{"type":"integer","default":1,"min":1,"max":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"1:1","values":["1:1","16:9","9:16","4:3","3:4","3:2","2:3"],"constraints":{}},"resolution":{"type":"enum","default":"2K","values":["2K","4K"],"constraints":{}},"response_format":{"type":"enum","default":"url","values":["url","b64_json"],"constraints":{}}},"billing":{"billing_unit":"request","price_per_request":0.01,"resolution_prices":{"2K":0.01,"4K":0.01}},"max_reference_images":16},
  "lec-kr-image-2-5-sunburst": {"kind":"image","displayName":"Image 2.5 Sunburst（KR）","icon":"OpenAI","tags":["per_request","multi","image"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"images":{"type":"array","constraints":{"max_items":16,"url_schemes":["https"],"mime_types":["image/png","image/jpeg","image/webp"]}},"n":{"type":"integer","default":1,"min":1,"max":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"1:1","values":["1:1","16:9","9:16","4:3","3:4","3:2","2:3"],"constraints":{}},"resolution":{"type":"enum","default":"2K","values":["2K","4K"],"constraints":{}},"response_format":{"type":"enum","default":"url","values":["url","b64_json"],"constraints":{}}},"billing":{"billing_unit":"request","price_per_request":0.01,"resolution_prices":{"2K":0.01,"4K":0.01}},"max_reference_images":16},
  "lec-kr-image-2-6-flare": {"kind":"image","displayName":"Image 2.6 Flare（KR）","icon":"OpenAI","tags":["per_request","multi","image"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"images":{"type":"array","constraints":{"max_items":16,"url_schemes":["https"],"mime_types":["image/png","image/jpeg","image/webp"]}},"n":{"type":"integer","default":1,"min":1,"max":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"1:1","values":["1:1","16:9","9:16","4:3","3:4","3:2","2:3"],"constraints":{}},"resolution":{"type":"enum","default":"2K","values":["2K","4K"],"constraints":{}},"response_format":{"type":"enum","default":"url","values":["url","b64_json"],"constraints":{}}},"billing":{"billing_unit":"request","price_per_request":0.02,"resolution_prices":{"2K":0.02,"4K":0.02}},"max_reference_images":16},
  "lec-kr-image-2-6-sunburst": {"kind":"image","displayName":"Image 2.6 Sunburst（KR）","icon":"OpenAI","tags":["per_request","multi","image"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"images":{"type":"array","constraints":{"max_items":16,"url_schemes":["https"],"mime_types":["image/png","image/jpeg","image/webp"]}},"n":{"type":"integer","default":1,"min":1,"max":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"1:1","values":["1:1","16:9","9:16","4:3","3:4","3:2","2:3"],"constraints":{}},"resolution":{"type":"enum","default":"2K","values":["2K","4K"],"constraints":{}},"response_format":{"type":"enum","default":"url","values":["url","b64_json"],"constraints":{}}},"billing":{"billing_unit":"request","price_per_request":0.02,"resolution_prices":{"2K":0.02,"4K":0.02}},"max_reference_images":16},
  "lec-mf-gemini-omni-1-2-flash": {"kind":"video","displayName":"Gemini Omni 1.2 Flash（MF）","icon":"Gemini.Color","tags":["flash","per_request","multi","image","video"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":5000},"duration":{"type":"integer","default":5,"min":3,"max":15,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","auto"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["720p","1080p","4k","360p"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":10}},"videos":{"type":"array","constraints":{"max_items":3}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}}},"billing":{"billing_unit":"request","price_per_request":1.5,"resolution_prices":{"1080p":1.5,"360p":1.5,"4k":1.5,"720p":1.5}},"max_reference_total":13,"max_reference_images":10},
  "lec-mm-qn-2-5-full": {"kind":"video","displayName":"QN 2.5 满血（MM）","icon":"QN.Color","tags":["30-ref","full","per_request","720p","image","video","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"duration":{"type":"integer","default":5,"min":5,"max":30,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["auto","16:9","9:16","1:1","4:3","3:4","21:9"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":30,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}}},"billing":{"billing_unit":"request","price_per_request":4.5,"resolution_prices":{"720p":4.5}},"max_reference_total":50,"max_reference_images":30},
  "lec-ms-minimax-h3-image": {"kind":"image","displayName":"MiniMax-H3 Image（MS）","icon":"Minimax.Color","tags":["per_request","image"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"aspect_ratio":{"type":"enum","default":"1:1","values":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","3:1","1:3"],"constraints":{}},"resolution":{"type":"enum","default":"1K","values":["1K","2K","4K"],"constraints":{}},"quality":{"type":"enum","default":"auto","values":["auto","low","medium","high"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":3,"url_schemes":["https"],"mime_types":["image/png","image/jpeg","image/webp"]}}},"billing":{"billing_unit":"request","price_per_request":0.05,"resolution_prices":{"1K":0.05,"2K":0.05,"4K":0.05}},"max_reference_images":3},
  "lec-mw-happywan-deal": {"kind":"video","displayName":"HappyWan（MW）","icon":"AlibabaCloud.Color","tags":["multi","image","video","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":20000},"duration":{"type":"integer","default":5,"min":4,"max":45,"step":1,"constraints":{}},"resolution":{"type":"enum","default":"480p","values":["480p","720p","1080p"],"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1","4:3","3:4","21:9"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":50,"url_schemes":["http","https"]}},"videos":{"type":"array","constraints":{"max_items":10,"url_schemes":["http","https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["http","https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"1080p":0.45,"480p":0.14,"720p":0.2},"equivalent_second_price":0.14},"max_reference_total":70,"max_reference_images":50},
  "lec-mw-midjourney-8-2": {"kind":"image","displayName":"Midjourney 8.2（MW）","icon":"Midjourney","tags":["1K","image","per_request"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":8000},"aspect_ratio":{"type":"enum","default":"1:1","values":["1:1","16:9","9:16","4:3","3:4"],"constraints":{}},"resolution":{"type":"enum","default":"1K","values":["1K"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":5,"url_schemes":["http","https"]}},"iw":{"type":"number","min":0,"max":3,"constraints":{}},"sref":{"type":"array","constraints":{"max_items":5,"url_schemes":["http","https"]}},"sw":{"type":"integer","min":0,"max":1000,"constraints":{}},"oref":{"type":"string","constraints":{}},"ow":{"type":"integer","min":0,"max":1000,"constraints":{}},"negative_prompt":{"type":"string","constraints":{}},"stylize":{"type":"integer","min":0,"max":1000,"constraints":{}},"chaos":{"type":"integer","min":0,"max":100,"constraints":{}},"weird":{"type":"integer","min":0,"max":3000,"constraints":{}},"seed":{"type":"integer","min":0,"max":4294967295,"constraints":{}},"exp":{"type":"integer","min":0,"max":100,"constraints":{}},"raw":{"type":"boolean","constraints":{}},"tile":{"type":"boolean","constraints":{}},"draft":{"type":"boolean","constraints":{}},"response_format":{"type":"enum","default":"url","values":["url","b64_json"],"constraints":{}}},"billing":{"billing_unit":"request","price_per_request":0.2},"max_reference_images":5,"asyncImage":true},
  "lec-mw-vidu-q4": {"kind":"video","displayName":"Vidu Q4 标准版（MW）","icon":"Vidu.Color","tags":["multi","image","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":5000},"duration":{"type":"integer","default":5,"min":4,"max":10,"step":1,"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["720p","1080p"],"constraints":{}},"aspect_ratio":{"type":"enum","default":"1:1","values":["1:1","16:9","9:16","4:3","3:4","21:9"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":15,"url_schemes":["http","https"]}},"videos":{"type":"array","constraints":{"max_items":0,"url_schemes":["http","https"]}},"audios":{"type":"array","constraints":{"max_items":3,"url_schemes":["http","https"]}}},"billing":{"billing_unit":"request","price_per_request":0.7,"resolution_prices":{"1080p":1,"720p":0.7}},"max_reference_total":18,"max_reference_images":15},
  "lec-nw-grok-video-1-5": {"kind":"video","displayName":"Grok Video 1.5（NW）","icon":"XAI","tags":["multi","image"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":10000},"duration":{"type":"integer","default":6,"min":4,"max":15,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1","4:3","3:4","3:2","2:3"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["720p","480p","1080p"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":7,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":0,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":0,"url_schemes":["https"]}}},"billing":{"billing_unit":"request","price_per_request":1.5,"resolution_prices":{"1080p":2,"480p":1.5,"720p":1.5}},"max_reference_total":7,"max_reference_images":7},
  "lec-qora-happywan": {"kind":"video","displayName":"HappyWan（QORA）","icon":"AlibabaCloud.Color","tags":["multi","image","video","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":16000},"duration":{"type":"integer","default":5,"min":5,"max":45,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1","4:3","3:4"],"constraints":{}},"resolution":{"type":"enum","default":"480p","values":["480p","720p","1080p","1080p-native"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":24,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"1080p":0.14,"1080p-native":0.4,"480p":0.12,"720p":0.2},"equivalent_second_price":0.12},"max_reference_total":24,"max_reference_images":24,"max_reference_video_total_seconds":45,"max_reference_audio_total_seconds":45},
  "lec-s5-qn-2-0": {"kind":"video","displayName":"QN 2.0（S5）","icon":"QN.Color","tags":["multi","image","video","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"duration":{"type":"integer","default":5,"min":4,"max":15,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","3:4","4:3","1:1"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["480p","720p","1080p","4k"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":9,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":3,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":3,"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"1080p":0.28,"480p":0.16,"4k":0.33,"720p":0.21},"equivalent_second_price":0.21},"max_reference_total":15,"max_reference_images":9},
  "lec-s5-qn-2-5": {"kind":"video","displayName":"QN 2.5（S5）","icon":"QN.Color","tags":["image","video","audio","multi"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"duration":{"type":"integer","default":5,"min":5,"max":30,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","3:4","4:3","1:1","21:9"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["480p","720p","1080p","4k"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":30,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"1080p":0.29,"480p":0.2,"4k":0.33,"720p":0.23},"equivalent_second_price":0.23},"max_reference_total":50,"max_reference_images":30,"max_reference_video_total_seconds":30,"max_reference_audio_total_seconds":30},
  "lec-s5-qn-2-5-flash": {"kind":"video","displayName":"QN 2.5 Flash（S5）","icon":"QN.Color","tags":["multi","image","video","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"duration":{"type":"integer","default":5,"min":5,"max":30,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","3:4","4:3","1:1","21:9"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["480p","720p"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":5,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":5,"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"480p":0.15,"720p":0.2},"equivalent_second_price":0.2},"max_reference_total":20,"max_reference_images":10},
  "lec-tk-qn-2-5": {"kind":"video","displayName":"QN 2.5（TK）","icon":"QN.Color","tags":["image","video","audio","multi"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":15000},"duration":{"type":"integer","default":5,"values":[4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,25,30],"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1","4:3","3:4","21:9","adaptive"],"constraints":{}},"resolution":{"type":"enum","default":"480p","values":["480p","720p","1080p"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":30,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}}},"billing":{"billing_unit":"request","price_per_request":3,"resolution_prices":{"1080p":7,"480p":3,"720p":4.2}},"max_reference_total":50,"max_reference_images":30},
  "lec-tk-happywan": {"kind":"video","displayName":"HappyWan（TK）","icon":"AlibabaCloud.Color","tags":["image","video","audio","multi"],"parameters":{"prompt":{"type":"string","constraints":{},"maxLength":20000},"duration":{"type":"integer","default":5,"min":4,"max":45,"constraints":{}},"aspect_ratio":{"type":"enum","default":"adaptive","values":["adaptive","16:9","9:16","1:1","4:3","3:4","21:9"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["720p","1080p"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":50,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"1080p":0.5,"720p":0.26},"equivalent_second_price":0.26},"max_reference_total":70,"max_reference_images":50},
  "lec-tk-magi-2-official": {"kind":"video","displayName":"MAGI-2（TK）","icon":"SandAI.Color","tags":["1080p","image","video","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":15000},"duration":{"type":"integer","default":5,"min":4,"max":30,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","3:4","4:3","1:1","21:9"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":5,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":5,"url_schemes":["https"]}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"1080p":0.38},"equivalent_second_price":0.38},"max_reference_total":20,"max_reference_images":10},
  "lec-tk-qn-2-0-fast-official": {"kind":"video","displayName":"QN 2.0 Fast 官渠（TK）","icon":"QN.Color","tags":["multi","image","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":15000},"duration":{"type":"integer","default":5,"min":4,"max":15,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1","4:3","3:4","21:9","adaptive"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["480p","720p"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":9,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":0,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":3,"url_schemes":["https"]}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"480p":0.0942,"720p":0.1765},"equivalent_second_price":0.1765},"max_reference_total":12,"max_reference_images":9},
  "lec-tk-qn-2-0-full-official": {"kind":"video","displayName":"QN 2.0 满血 官渠（TK）","icon":"QN.Color","tags":["multi","image","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":15000},"duration":{"type":"integer","default":5,"min":4,"max":15,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1","4:3","3:4","21:9"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["480p","720p","1080p","4k"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":9,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":0,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":3,"url_schemes":["https"]}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"1080p":0.8471,"480p":0.1765,"4k":1.5295,"720p":0.2589},"equivalent_second_price":0.2589},"max_reference_total":12,"max_reference_images":9},
  "lec-tk-qn-2-0-mini-official": {"kind":"video","displayName":"QN 2.0 Mini 官渠（TK）","icon":"QN.Color","tags":["multi","image","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":15000},"duration":{"type":"integer","default":5,"min":4,"max":15,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1","4:3","3:4","21:9"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["480p","720p"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":9,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":0,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":3,"url_schemes":["https"]}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"480p":0.0706,"720p":0.1765},"equivalent_second_price":0.1765},"max_reference_total":12,"max_reference_images":9},
  "lec-tk-qn-2-5-flash-official": {"kind":"video","displayName":"QN 2.5 Flash 官渠（TK）","icon":"QN.Color","tags":["multi","image","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":15000},"duration":{"type":"integer","default":5,"min":4,"max":30,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1","4:3","3:4","21:9"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["480p","720p"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":0,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":5,"url_schemes":["https"]}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"480p":0.1765,"720p":0.2118},"equivalent_second_price":0.2118},"max_reference_total":15,"max_reference_images":10},
  "lec-tk-qn-2-5-full-official": {"kind":"video","displayName":"QN 2.5 满血 官渠（TK）","icon":"QN.Color","tags":["multi","image","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":15000},"duration":{"type":"integer","default":5,"min":4,"max":30,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1","4:3","3:4","21:9","adaptive"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["480p","720p","1080p","4k"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":30,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":0,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"first_frame":{"type":"string","constraints":{"url_schemes":["https"]}},"last_frame":{"type":"string","constraints":{"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"1080p":0.8471,"480p":0.2118,"4k":1.6471,"720p":0.3883},"equivalent_second_price":0.3883},"max_reference_total":40,"max_reference_images":30},
  "lec-tinysnow-image-2": {"kind":"image","displayName":"Image 2（TS）","icon":"OpenAI","tags":["image","per_request"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"images":{"type":"array","constraints":{"max_items":16,"url_schemes":["https"],"mime_types":["image/png","image/jpeg","image/webp"]}},"mask":{"type":"string","constraints":{"url_schemes":["https"],"mime_types":["image/png"]}},"input_fidelity":{"type":"enum","default":"low","values":["low","high"],"constraints":{}},"n":{"type":"integer","default":1,"min":1,"max":4,"constraints":{}},"aspect_ratio":{"type":"enum","default":"1:1","values":["1:1","16:9","9:16","4:3","3:4","3:2","2:3"],"constraints":{}},"resolution":{"type":"enum","default":"1K","values":["1K","2K","4K","auto"],"constraints":{}},"quality":{"type":"enum","default":"auto","values":["auto","low","medium","high"],"constraints":{}},"output_format":{"type":"enum","default":"png","values":["png","jpeg","webp"],"constraints":{}},"output_compression":{"type":"integer","min":0,"max":100,"constraints":{}},"background":{"type":"enum","default":"auto","values":["auto","transparent","opaque"],"constraints":{}},"response_format":{"type":"enum","default":"url","values":["url","b64_json"],"constraints":{}}},"billing":{"billing_unit":"request","price_per_request":0.05,"resolution_prices":{"1K":0.05,"2K":0.05,"4K":0.05}},"max_reference_images":16},
  "lec-tinysnow-image-2-5-flare": {"kind":"image","displayName":"Image 2.5 Flare（TS）","icon":"OpenAI","tags":["image","per_request"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"images":{"type":"array","constraints":{"max_items":16,"url_schemes":["https"],"mime_types":["image/png","image/jpeg","image/webp"]}},"mask":{"type":"string","constraints":{"url_schemes":["https"],"mime_types":["image/png"]}},"input_fidelity":{"type":"enum","default":"low","values":["low","high"],"constraints":{}},"n":{"type":"integer","default":1,"min":1,"max":4,"constraints":{}},"aspect_ratio":{"type":"enum","default":"1:1","values":["1:1","16:9","9:16","4:3","3:4","3:2","2:3"],"constraints":{}},"resolution":{"type":"enum","default":"1K","values":["1K","2K","4K","auto"],"constraints":{}},"quality":{"type":"enum","default":"auto","values":["auto","low","medium","high"],"constraints":{}},"output_format":{"type":"enum","default":"png","values":["png","jpeg","webp"],"constraints":{}},"output_compression":{"type":"integer","min":0,"max":100,"constraints":{}},"background":{"type":"enum","default":"auto","values":["auto","transparent","opaque"],"constraints":{}},"response_format":{"type":"enum","default":"url","values":["url","b64_json"],"constraints":{}}},"billing":{"billing_unit":"request","price_per_request":0.05,"resolution_prices":{"1K":0.05,"2K":0.05,"4K":0.05}},"max_reference_images":16},
  "lec-tinysnow-image-2-5-sunburst": {"kind":"image","displayName":"Image 2.5 Sunburst（TS）","icon":"OpenAI","tags":["image","per_request"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"images":{"type":"array","constraints":{"max_items":16,"url_schemes":["https"],"mime_types":["image/png","image/jpeg","image/webp"]}},"mask":{"type":"string","constraints":{"url_schemes":["https"],"mime_types":["image/png"]}},"input_fidelity":{"type":"enum","default":"low","values":["low","high"],"constraints":{}},"n":{"type":"integer","default":1,"min":1,"max":4,"constraints":{}},"aspect_ratio":{"type":"enum","default":"1:1","values":["1:1","16:9","9:16","4:3","3:4","3:2","2:3"],"constraints":{}},"resolution":{"type":"enum","default":"1K","values":["1K","2K","4K","auto"],"constraints":{}},"quality":{"type":"enum","default":"auto","values":["auto","low","medium","high"],"constraints":{}},"output_format":{"type":"enum","default":"png","values":["png","jpeg","webp"],"constraints":{}},"output_compression":{"type":"integer","min":0,"max":100,"constraints":{}},"background":{"type":"enum","default":"auto","values":["auto","transparent","opaque"],"constraints":{}},"response_format":{"type":"enum","default":"url","values":["url","b64_json"],"constraints":{}}},"billing":{"billing_unit":"request","price_per_request":0.05,"resolution_prices":{"1K":0.05,"2K":0.05,"4K":0.05}},"max_reference_images":16},
  "lec-tinysnow-image-2-6": {"kind":"image","displayName":"Image 2.6（TS）","icon":"OpenAI","tags":["per_request","multi","image"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"images":{"type":"array","constraints":{"max_items":16,"url_schemes":["https"],"mime_types":["image/png","image/jpeg","image/webp"]}},"mask":{"type":"string","constraints":{"url_schemes":["https"],"mime_types":["image/png"]}},"input_fidelity":{"type":"enum","default":"low","values":["low","high"],"constraints":{}},"n":{"type":"integer","default":1,"min":1,"max":4,"constraints":{}},"aspect_ratio":{"type":"enum","default":"1:1","values":["1:1","16:9","9:16","4:3","3:4","3:2","2:3"],"constraints":{}},"resolution":{"type":"enum","default":"1K","values":["1K","2K","4K"],"constraints":{}},"quality":{"type":"enum","default":"auto","values":["auto","low","medium","high"],"constraints":{}},"output_format":{"type":"enum","default":"png","values":["png","jpeg","webp","gif","svg"],"constraints":{}},"output_compression":{"type":"integer","min":0,"max":100,"constraints":{}},"background":{"type":"enum","default":"auto","values":["auto","transparent","opaque"],"constraints":{}},"response_format":{"type":"enum","default":"url","values":["url","b64_json"],"constraints":{}}},"billing":{"billing_unit":"request","price_per_request":0.05,"resolution_prices":{"1K":0.05,"2K":0.05,"4K":0.05}},"max_reference_images":16},
  "lec-tinysnow-nano-banana-3": {"kind":"image","displayName":"Nano Banana 3（TS）","icon":"Gemini.Color","tags":["per_request","multi","image"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"aspect_ratio":{"type":"enum","default":"1:1","values":["1:1","16:9","9:16","4:3","3:4","3:2","2:3","21:9","4:5","5:4"],"constraints":{}},"resolution":{"type":"enum","default":"1K","values":["1K","2K","4K"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":14,"url_schemes":["https"],"mime_types":["image/png","image/jpeg","image/webp"],"max_bytes":14680064}},"mask":{"type":"string","constraints":{"url_schemes":["https"],"mime_types":["image/png"]}},"background":{"type":"enum","default":"auto","values":["auto","transparent","opaque"],"constraints":{}},"seed":{"type":"integer","min":0,"max":2147483647,"constraints":{}},"thought_signature":{"type":"string","constraints":{}},"response_format":{"type":"enum","default":"url","values":["url","b64_json"],"constraints":{}},"thinking_level":{"type":"enum","values":["minimal","low","medium","high"],"constraints":{}}},"billing":{"billing_unit":"request","price_per_request":0.2,"resolution_prices":{"1K":0.2,"2K":0.2,"4K":0.2}},"max_reference_images":14},
  "lec-ty-happywan": {"kind":"video","displayName":"HappyWan（TY）","icon":"AlibabaCloud.Color","tags":["multi","image","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":20000},"duration":{"type":"integer","required":true,"default":5,"min":2,"max":45,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1","4:3","3:4","21:9"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["480p","720p"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":50,"url_schemes":["http","https"]}},"videos":{"type":"array","constraints":{"max_items":0,"url_schemes":["http","https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["http","https"]}}},"billing":{"billing_unit":"request","price_per_request":6.5,"resolution_prices":{"480p":5,"720p":6.5}},"max_reference_total":60,"max_reference_images":50},
  "lec-ty-nano-banana-3": {"kind":"image","displayName":"Nano Banana 3（TY）","icon":"Gemini.Color","tags":["per_request","image"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"aspect_ratio":{"type":"enum","default":"1:1","values":["1:1","16:9","9:16","4:3","3:4","3:2","2:3"],"constraints":{}},"resolution":{"type":"enum","default":"1K","values":["1K","2K","4K","8K"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":14,"url_schemes":["http","https"],"mime_types":["image/png","image/jpeg","image/webp"],"max_bytes":20971520}},"response_format":{"type":"enum","default":"url","values":["url","b64_json"],"constraints":{}}},"billing":{"billing_unit":"request","price_per_request":0.1,"resolution_prices":{"1K":0.1,"2K":0.1,"4K":0.12,"8K":0.3}},"max_reference_images":14},
  "lec-vg-magi-2": {"kind":"video","displayName":"MAGI-2（VG）","icon":"SandAI.Color","tags":["1080p","image","video","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":20000},"duration":{"type":"integer","required":true,"default":5,"min":4,"max":30,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","4:3","3:4","1:1","21:9"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":10,"url_schemes":["http","https"],"allow_data_url":true}},"videos":{"type":"array","constraints":{"max_items":3,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":3,"url_schemes":["http","https"],"allow_data_url":true}}},"billing":{"billing_unit":"request","price_per_request":4,"resolution_prices":{"1080p":4}},"max_reference_total":16,"max_reference_images":10},
  "lec-vp-qn-2-5-301010-49": {"kind":"video","displayName":"QN 2.5 301010（VP）","icon":"QN.Color","tags":["full","301010","720p","image","video","audio","native","per_request"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"duration":{"type":"integer","required":true,"default":5,"min":5,"max":30,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":30,"url_schemes":["https"],"mime_types":["image/png","image/jpeg","image/webp"],"max_bytes":20971520}},"videos":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"],"mime_types":["video/mp4","video/webm","video/quicktime"],"max_bytes":20971520}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"],"mime_types":["audio/aac","audio/flac","audio/mp4","audio/mpeg","audio/ogg","audio/wav","audio/x-wav"],"max_bytes":20971520}}},"billing":{"billing_unit":"request","price_per_request":4.5,"resolution_prices":{"720p":4.5}},"max_reference_images":30,"face_policy":"native"},
  "lec-vp-qn-2-5-flash-lz": {"kind":"video","displayName":"QN 2.5 Flash（VP）","icon":"QN.Color","tags":["720p","image","video","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"duration":{"type":"integer","required":true,"default":18,"min":18,"max":30,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1","4:3","3:4","21:9"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"],"mime_types":["image/png","image/jpeg","image/webp"],"max_bytes":20971520}},"videos":{"type":"array","constraints":{"max_items":5,"url_schemes":["https"],"mime_types":["video/mp4","video/webm","video/quicktime"],"max_bytes":20971520}},"audios":{"type":"array","constraints":{"max_items":5,"url_schemes":["https"],"mime_types":["audio/aac","audio/flac","audio/mp4","audio/mpeg","audio/ogg","audio/wav","audio/x-wav"],"max_bytes":20971520}}},"billing":{"billing_unit":"request","price_per_request":3.5,"resolution_prices":{"720p":3.5}},"max_reference_total":20,"max_reference_images":10,"max_reference_video_total_seconds":29,"max_reference_audio_total_seconds":29,"face_policy":"supported"},
  "lec-vp-qn-2-5-promo": {"kind":"video","displayName":"QN 2.5（VP）","icon":"QN.Color","tags":["discount","image","video","audio","multi"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"duration":{"type":"integer","required":true,"default":5,"min":5,"max":30,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1","4:3","3:4","21:9"],"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["720p","1080p","4k"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":30,"url_schemes":["https"],"mime_types":["image/png","image/jpeg","image/webp"],"max_bytes":20971520}},"videos":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"],"mime_types":["video/mp4","video/webm","video/quicktime"],"max_bytes":20971520}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"],"mime_types":["audio/aac","audio/flac","audio/mp4","audio/mpeg","audio/ogg","audio/wav","audio/x-wav"],"max_bytes":20971520}}},"billing":{"billing_unit":"request","price_per_request":4.5,"resolution_prices":{"1080p":6.5,"4k":11,"720p":4.5}},"max_reference_total":30,"max_reference_images":30,"max_reference_video_total_seconds":29,"max_reference_audio_total_seconds":29,"face_policy":"supported"},
  "lec-vr-qn-2-5": {"kind":"video","displayName":"QN 2.5（VR）","icon":"QN.Color","tags":["720p","image","video","audio","per_request"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"duration":{"type":"integer","default":5,"min":4,"max":30,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1","4:3","3:4","21:9"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":30,"url_schemes":["https"],"max_bytes":15728640}},"videos":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"],"max_bytes":99614720}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"],"max_bytes":14680064}}},"billing":{"billing_unit":"request","price_per_request":3.7,"resolution_prices":{"720p":3.7}},"max_reference_total":50,"max_reference_images":30},
  "lec-zy-muse": {"kind":"video","displayName":"Muse（ZY）","icon":"Muse.Color","tags":["720p","image","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":10000},"duration":{"type":"integer","required":true,"default":5,"values":[5,10,15,20,30,40,50,60],"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":8,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":0,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":1,"url_schemes":["https"]}}},"billing":{"billing_unit":"second","resolution_prices":{"720p":0.08},"equivalent_second_price":0.08},"max_reference_total":9,"max_reference_images":8},
  "lec-zy-qn-2-5-line1": {"kind":"video","displayName":"QN 2.5（ZY）","icon":"QN.Color","tags":["multi","image","video","audio"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{},"maxLength":20000},"duration":{"type":"integer","required":true,"default":30,"min":5,"max":30,"step":1,"constraints":{}},"resolution":{"type":"enum","default":"720p","values":["720p","1080p","4k"],"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1","4:3","3:4","21:9"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":30,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}}},"billing":{"billing_unit":"request","price_per_request":5,"resolution_prices":{"1080p":7.5,"4k":11,"720p":5}},"max_reference_total":30,"max_reference_images":30,"max_reference_video_total_seconds":30,"max_reference_audio_total_seconds":30},
  "lec-hn-qn-2-0-full-933-720p": {"kind":"video","displayName":"QN 2.0 满血 933（HN）","icon":"QN.Color","tags":["full","720p","per_request"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"duration":{"type":"integer","default":4,"min":4,"max":15,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16","1:1"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":9,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":3,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":3,"url_schemes":["https"]}}},"billing":{"billing_unit":"request","price_per_request":5.2,"resolution_prices":{"720p":5.2}}},
  "lec-vg-qn-2-5-wd": {"kind":"video","displayName":"QN 2.5 WD（VG）","icon":"QN.Color","tags":["full","720p","image","video","audio","face","supported","per_second"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"duration":{"type":"integer","required":true,"default":4,"min":4,"max":30,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","default":"16:9","values":["16:9","9:16"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":30,"url_schemes":["http","https"],"allow_data_url":true}},"videos":{"type":"array","constraints":{"max_items":10,"url_schemes":["http","https"],"allow_data_url":true}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["http","https"],"allow_data_url":true}}},"billing":{"billing_unit":"second","resolution_prices":{"720p":0.7},"equivalent_second_price":0.7},"max_reference_images":30,"face_policy":"supported"},
  "lec-mj-qn-2-5-bd-720p": {"kind":"video","displayName":"QN 2.5（MJ）","icon":"QN.Color","tags":["full","720p","image","video","audio","supported","per_request"],"parameters":{"prompt":{"type":"string","required":true,"constraints":{}},"duration":{"type":"integer","required":true,"default":5,"min":5,"max":30,"step":1,"constraints":{}},"aspect_ratio":{"type":"enum","required":true,"default":"16:9","values":["16:9","9:16","1:1"],"constraints":{}},"images":{"type":"array","constraints":{"max_items":30,"url_schemes":["https"]}},"videos":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}},"audios":{"type":"array","constraints":{"max_items":10,"url_schemes":["https"]}}},"billing":{"billing_unit":"request","price_per_request":4.5,"resolution_prices":{"720p":4.5}},"max_reference_images":30,"face_policy":"supported"},
};
for (const [wire, profile] of Object.entries(UPSTREAM_CATALOG_MODELS)) {
  MODELS[wire] = profile;
}

// LecAPI /api/media-models/catalog and /api/pricing, 2026-12-22.
// Preserve the conditional rates and measured input surcharge on sync.
const AUDIO_REFERENCES = {
  audios: { type: "array", constraints: { max_items: 6, url_schemes: ["https"] } },
  videos: { type: "array", constraints: { max_items: 1, url_schemes: ["https"] } },
  images: { type: "array", constraints: { max_items: 1, url_schemes: ["https"] } },
};
const SEED_AUDIO_MODES = ["voice_text", "voice_translation", "music", "voice_video", "sound_fx"];
const SUNO_VERSIONS = ["chirp-v2-xxl-alpha", "chirp-v3-0", "chirp-v3-5", "chirp-v3-5-tau", "chirp-v4", "chirp-v4-tau", "chirp-auk-turbo", "chirp-auk", "chirp-bluejay", "chirp-crow", "chirp-fenix"];
const AUDIO_MODELS = {
  "lec-ad-indextts-2": {
    kind: "audio", displayName: "IndexTTS 2（AD）", icon: "BilibiliIndex", tags: ["full", "per_second"],
    parameters: {
      text: { type: "string", required: true, maxLength: 5000 },
      reference_audio: { type: "string", required: true, constraints: { url_schemes: ["https"] } },
      emotion_audio: { type: "string", constraints: { url_schemes: ["https"] } },
      emotion_control: { type: "string", default: "same_as_reference" },
      ...Object.fromEntries(["happy", "calm", "sad", "angry", "afraid", "disgusted", "surprised", "melancholic"]
        .map(emotion => ["emo_" + emotion, { type: "number", min: 0, max: 1, default: 0 }])),
      emo_random: { type: "boolean", default: false },
    },
    billing: { billing_unit: "second", equivalent_second_price: 0.003, minimum_billable_seconds: 4 },
  },
  "lec-tt-suno-music": {
    kind: "audio", displayName: "Suno 音乐生成（TT）", icon: "Suno", tags: ["full", "per_request"],
    parameters: {
      prompt: { type: "string", maxLength: 5000 },
      gpt_description_prompt: { type: "string", maxLength: 500 },
      mv: { type: "enum", values: SUNO_VERSIONS, default: "chirp-crow" },
      make_instrumental: { type: "boolean", default: false },
      tags: { type: "string", maxLength: 1000 },
      negative_tags: { type: "string", maxLength: 1000 },
      title: { type: "string", maxLength: 80 },
      task: { type: "enum", values: ["sound", "mashup_condition", "playlist_condition", "chop_sample_condition", "cover"] },
      cover_clip_id: { type: "string" },
      mashup_clip_ids: { type: "array", constraints: { max_items: 2 } },
      sound_configs: { type: "object" },
    },
    billing: { billing_unit: "request", price_per_request: 0.45 },
  },
  "lec-mw-seed-audio-1-5": {
    kind: "audio", displayName: "Seed Audio 1.5（MW）", icon: "Doubao.Color", tags: ["full", "per_request"],
    parameters: {
      prompt: { type: "string", required: true, maxLength: 10000 },
      duration: { type: "integer", min: 4, max: 360, step: 1 },
      ...AUDIO_REFERENCES,
    },
    billing: { billing_unit: "request", price_per_request: 1.8, reference_second_price: 0.06 },
  },
  "lec-gt-seed-audio-1-5": {
    kind: "audio", displayName: "Seed Audio 1.5（官渠）", icon: "Doubao.Color", tags: ["full", "per_second"],
    parameters: {
      scenario: { type: "enum", values: ["text-reading", "omni-dubbing"], default: "omni-dubbing" },
      prompt: { type: "string", required: true, maxLength: 10000 },
      voice_id: { type: "string" },
      ...AUDIO_REFERENCES,
    },
    billing: { billing_unit: "second", equivalent_second_price: 0.01, with_video_second_price: 0.06 },
  },
  "lec-mf-seed-audio-1-5": {
    kind: "audio", displayName: "Seed Audio 1.5（MF）", icon: "Doubao.Color", tags: ["full", "per_request", "audio", "video"],
    parameters: {
      mode: { type: "enum", values: SEED_AUDIO_MODES, default: "music" },
      prompt: { type: "string", required: true, maxLength: 9400 },
      duration: { type: "integer", min: 0, max: 180 },
      target_language: { type: "enum", values: ["ar", "zh", "cs", "da", "nl", "en", "fil", "fi", "fr", "de", "el", "hi", "hu", "id", "it", "ja", "ko", "ms", "no", "pl", "pt-BR", "pt-PT", "ro", "ru", "es-MX", "es-ES", "sv", "th", "tr", "vi"] },
      audios: { type: "array", constraints: { max_items: 5, url_schemes: ["https"] } },
      videos: AUDIO_REFERENCES.videos,
    },
    billing: { billing_unit: "request", mode_prices: { voice_text: 0.5, voice_translation: 0.5, music: 0.6, voice_video: 0.6, sound_fx: 0.6 } },
  },
};
Object.assign(MODELS, AUDIO_MODELS);

// One upstream media profile per public model. Retired rows remain available for polling.
function normalizeAndValidateLecAPIProfile(profile, wire, previous) {
  if (!["image", "video", "audio"].includes(profile.kind) || !profile.parameters || !profile.billing || !Array.isArray(profile.tags))
    throw new Error("Missing model capability profile: " + wire);
  if (profile.retired) return;
  const { billing, parameters } = profile;
  // LL lists extend as the default inside the optional editing mode. Old
  // saved profiles also need this correction when a catalog sync skips them.
  const mode = parameters.task_mode;
  if (wire.startsWith("lec-ll-qn-") && mode && !mode.required && ["extend", "edit"].includes(mode.default))
    delete mode.default;
  if (profile.capabilityTemplate && !Object.hasOwn(MODELS, profile.capabilityTemplate)) throw new Error("Unknown request template: " + wire);
  if (!["request", "second", "million_tokens", "image"].includes(billing.billing_unit)) throw new Error("Invalid billing unit: " + wire);
  if (previous && (profile.kind !== previous.kind || billing.billing_unit !== previous.billing.billing_unit))
    throw new Error("Use a new model ID when changing its protocol or billing unit: " + wire);
  if (profile.kind === "audio") {
    if (!["request", "second"].includes(billing.billing_unit)) throw new Error("Invalid audio billing unit");
    if (billing.minimum_billable_seconds !== undefined) validateConfigBounds(1, billing.minimum_billable_seconds, wire);
    if (billing.mode_prices && (!parameters.mode?.values?.includes(parameters.mode.default) ||
        parameters.mode.values.some(mode => !Object.hasOwn(billing.mode_prices, mode)))) throw new Error("Missing audio mode price");
    if (parameters.duration && (parameters.duration.type !== "integer" || !Number.isInteger(parameters.duration.max)))
      throw new Error("Missing audio duration limits");
  }
  for (const [name, parameter] of Object.entries(parameters)) {
    if (!["string", "integer", "number", "boolean", "enum", "array"].includes(parameter.type) &&
        !(wire === "lec-tt-suno-music" && name === "sound_configs" && parameter.type === "object")) throw new Error("Invalid parameter type: " + wire + "." + name);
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
}

const configuredModels = configureModelTable("models", Object.fromEntries(Object.entries(MODELS).map(([wire, profile]) => [wire, {
  ...profile,
  ...(FIXED_VIDEO_OUTPUTS[wire] ? { fixedOutput: FIXED_VIDEO_OUTPUTS[wire] } : {}),
  ...(profile.asyncImage || ["lec-sl-midjourney", "lec-sl-midjourney-niji", "lec-ty-seedream-5-pro", "lec-ty-seedream-5-5"].includes(wire) ? { asyncImage: true } : {}),
}])), { kind: "mediaModels", retire: true, optional: ["capabilityTemplate", "max_reference_audio_total_seconds"] }, normalizeAndValidateLecAPIProfile);
for (const [wire, profile] of Object.entries(configuredModels)) {
  MODELS[wire] = profile;
  if (profile.fixedOutput) FIXED_VIDEO_OUTPUTS[wire] = profile.fixedOutput;
  else delete FIXED_VIDEO_OUTPUTS[wire];
}

const FEES = { second: 0.01, request: 0.1, image: 0.1, million_tokens: 1 };
const IMAGE_MODEL_FEE = 0.01;

const MODEL_MAPPING = {};
const PUBLIC_MODEL_NAMES = {};
const MODEL_LOOKUP = {};
function normalizePublicModelId(name) {
  return name.replace(/^lec-/i, "").replace(/(^|[-_.])qn(?=[-_.]|$)/gi, "$1seedance");
}

function seedanceDisplayName(vendorModel) {
  const match = vendorModel.match(/^lec-([a-z0-9]+)-qn-(\d+)-(\d+)(?:-(.+))?$/i);
  if (!match) return "";
  const [, provider, major, minor, variant] = match;
  const suffix = variant ? " · " + variant.split("-").map((part) => part.toLowerCase() === "sdj" ? "SDJ" : part[0].toUpperCase() + part.slice(1)).join(" ") : "";
  return `Seedance ${major}.${minor}${suffix}（${provider.toUpperCase()}）`;
}

for (const vendorModel of Object.keys(MODELS)) {
  const profile = MODELS[vendorModel];
  const publicModel = normalizePublicModelId(vendorModel);
  if (!/^[a-z0-9][a-z0-9._-]{0,126}$/i.test(publicModel) || ["constructor", "prototype"].includes(publicModel))
    throw new Error("Invalid LecAPI model ID");
  const publishable = !LEGACY_SEEDANCE_WIRE.test(vendorModel) && !profile.retired && !profile.unverified;
  if (publishable) {
    if (Object.prototype.hasOwnProperty.call(MODEL_MAPPING, publicModel)) throw new Error("LecAPI public model id collision: " + publicModel);
    MODEL_MAPPING[publicModel] = vendorModel;
  }
  PUBLIC_MODEL_NAMES[vendorModel] = publicModel;
  MODEL_LOOKUP[vendorModel.toLowerCase()] = vendorModel;
  const lookup = publicModel.toLowerCase();
  if (!publishable && MODEL_LOOKUP[lookup]) continue;
  if (publishable && MODEL_LOOKUP[lookup] && !MODELS[MODEL_LOOKUP[lookup]].retired && MODEL_LOOKUP[lookup] !== vendorModel)
    throw new Error("LecAPI public model id collision: " + publicModel);
  MODEL_LOOKUP[lookup] = vendorModel;
  if (/(^|[-_.])qn(?=[-_.]|$)/i.test(vendorModel)) {
    const parsed = seedanceDisplayName(vendorModel);
    const name = (profile.displayName || profile.name || parsed || publicModel).replace(/\bqn\b/gi, "Seedance");
    const provider = parsed.match(/（([A-Z0-9]+)）$/)?.[1];
    profile.displayName = provider && !/[（(][^（）()]+[）)]$/.test(name) ? name + `（${provider}）` : name;
    if (profile.icon === "QN.Color") profile.icon = "Doubao.Color";
  }
}
const IMAGE_NAMES = Object.keys(MODEL_MAPPING).filter((name) => MODELS[MODEL_MAPPING[name]].kind === "image");
const VIDEO_NAMES = Object.keys(MODEL_MAPPING).filter((name) => MODELS[MODEL_MAPPING[name]].kind === "video");
const AUDIO_NAMES = Object.keys(MODEL_MAPPING).filter((name) => MODELS[MODEL_MAPPING[name]].kind === "audio");
const ASYNC_IMAGE_MODELS = Object.keys(MODELS).filter(wire => MODELS[wire].kind === "image" && MODELS[wire].asyncImage);
const CONTAINERS = ["metadata", "extra", "parameters", "values"];
const MEDIA_FIELDS = ["images", "videos", "audios", "documents", "first_frame", "last_frame", "start_image", "end_image", "reference_audio", "emotion_audio"];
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
const AUDIO_USAGE_SCHEMA = {
  requests: { type: "number", unit: "count", description: { en: "Audio generation request unit price", zh: "音频生成按次单价" } },
  seconds: { type: "number", unit: "second", description: { en: "Audio generation unit price", zh: "音频生成单价" } },
};

function defaultExpression(profile, catalogRates = []) {
  const billing = profile.billing;
  const quantity =
    profile.kind === "image"
      ? "requests"
      : billing.billing_unit === "image" || billing.price_per_image !== undefined
        ? "image_count"
        : billing.billing_unit === "million_tokens"
          ? "tokens"
          : billing.billing_unit === "second"
            ? "seconds"
            : "requests";
  const priceWithFee = (price, unit, label) => {
    if (!Number.isFinite(price) || price < 0 || price > 1e9 || !Object.hasOwn(FEES, unit)) throw new Error("Invalid LecAPI price");
    const fee = profile.kind === "image" ? IMAGE_MODEL_FEE : FEES[unit];
    const sale = Number((price + fee).toFixed(12));
    catalogRates.push({ label, unit, cost: price, sale });
    return sale;
  };
  const leaf = (name, price, referencePrice) => {
    const referenceCharge =
      referencePrice !== undefined
        ? ' + u("reference_seconds") * ' + priceWithFee(referencePrice, "second", name + "-reference")
        : profile.bill_reference_videos
          ? ' + u("reference_seconds") * ' + priceWithFee(price, "second", name + "-reference")
          : "";
    return (
      "tier(" +
      JSON.stringify(name) +
      ", u(" +
      JSON.stringify(quantity) +
      ") * " +
      priceWithFee(price, profile.kind === "image" ? "request" : quantity === "image_count" ? "image" : billing.billing_unit, name) +
      (billing.billing_unit === "million_tokens" ? " / 1000000" : "") +
      referenceCharge +
      ")"
    );
  };
  if (profile.kind === "audio") {
    if (billing.mode_prices) {
      const modes = profile.parameters.mode.values;
      return modes.map((mode, i) => (i === modes.length - 1 ? "" : 'u("mode") == ' + JSON.stringify(mode) + " ? ") +
        leaf(mode, billing.mode_prices[mode])).join(" : ");
    }
    if (billing.with_video_second_price !== undefined)
      return 'u("video_input") == "video" ? ' + leaf("with_video", billing.with_video_second_price) + " : " + leaf("without_video", billing.equivalent_second_price);
    if (billing.reference_second_price !== undefined) return leaf("requests", billing.price_per_request, billing.reference_second_price);
  }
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
        const reference = billing.reference_prices[resolution];
        const input = typeof reference === "object" ? reference[band] : reference;
        const extra = typeof billing.extra_image_price === "object" ? billing.extra_image_price[band] : billing.extra_image_price;
        const label = resolution + "-" + band;
        branches.push(
          'u("resolution") == ' +
            JSON.stringify(resolution) +
            ' && u("duration_tier") == ' +
            JSON.stringify(band) +
            " ? tier(" +
            JSON.stringify(resolution + "-" + band) +
            ', u("seconds") * ' +
            priceWithFee(billing.duration_prices[resolution][band], "second", resolution + "-" + band) +
            (input === undefined && resolution === "480p" ? "" : ' + u("reference_seconds") * ' + priceWithFee(input, "second", label + "-reference")) +
            ' + u("extra_images") * ' +
            priceWithFee(extra, "image", label + "-extra_images") +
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
  text: ["Speech text", "合成文本"],
  reference_audio: ["Voice reference", "音色参考音频"],
  emotion_audio: ["Emotion reference", "情绪参考音频"],
  emotion_control: ["Emotion control", "情绪控制方式"],
  emo_happy: ["Happiness", "喜悦强度"],
  emo_calm: ["Calmness", "平静强度"],
  emo_sad: ["Sadness", "悲伤强度"],
  emo_angry: ["Anger", "愤怒强度"],
  emo_afraid: ["Fear", "恐惧强度"],
  emo_disgusted: ["Disgust", "厌恶强度"],
  emo_surprised: ["Surprise", "惊讶强度"],
  emo_melancholic: ["Melancholy", "忧郁强度"],
  emo_random: ["Random emotion", "随机情绪"],
  scenario: ["Speech scenario", "语音场景"],
  voice_id: ["Voice ID", "音色 ID"],
  target_language: ["Translation language", "翻译目标语言"],
  mv: ["Suno version", "Suno 版本"],
  make_instrumental: ["Instrumental only", "仅生成纯音乐"],
  gpt_description_prompt: ["Music description", "音乐灵感描述"],
  title: ["Song title", "歌曲标题"],
  tags: ["Music styles", "音乐风格"],
  negative_tags: ["Excluded styles", "排除的风格"],
  task: ["Music task", "音乐任务"],
  cover_clip_id: ["Original clip ID", "原曲 ID"],
  mashup_clip_ids: ["Two clip IDs", "混音曲目 ID"],
  sound_configs: ["Sound effect settings", "音效配置"],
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
  "text-reading": "文本朗读",
  "omni-dubbing": "多模态配音",
  voice_text: "文本配音",
  voice_translation: "翻译配音",
  voice_video: "视频配音",
  music: "作曲",
  sound_fx: "音效",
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

function videoSpecs(name, profile) {
  const options = profile.parameters.resolution;
  const resolutions = options?.values ?? Object.keys(profile.billing.resolution_prices ?? {});
  const specs = [];
  for (const resolution of resolutions) {
    const shapes = new Map();
    const params = profile.parameters;
    const video = !(name === "lec-ms-minimax-h3" && resolution === "480p");
    const fields = [params.images, params.videos, params.audios];
    // Do not mistake an unspecified array limit, an origin task, or a frame-only input for zero references.
    if (params.documents || (params.source_task_id && name !== "lec-ms-minimax-h3-upscale") || fields.some((p) => p?.type === "array" && !Number.isInteger(p.constraints?.max_items))) return [];
    const maxima = fields.map((p) => !p ? 0 : p.type === "array" ? p.constraints.max_items : 1);
    if (!maxima[0] && (params.first_frame || params.start_image)) return [];
    if (profile.max_reference_images) maxima[0] = Math.min(maxima[0], profile.max_reference_images);
    if (!video) maxima[1] = 0;
    const minima = fields.map((p) => Math.max(p?.constraints?.min_items ?? 0, p?.required ? 1 : 0));
    const bounds = [[minima, maxima]];
    // Split conditional requirements into actual alternatives, rather than allowing audio on its own.
    const capabilityModel = profile.capabilityTemplate || name;
    const videoNeedsImage = profile.audiovisual_requires_image || capabilityModel === "lec-gt-seedance-2-0-full";
    if (!minima[0] && (capabilityModel === "lec-mg-seedance-2-5-6" || videoNeedsImage)) {
      bounds[0] = [[1, minima[1], minima[2]], maxima];
      bounds.push([minima, [maxima[0], videoNeedsImage ? 0 : maxima[1], 0]]);
    }
    for (const [min, max] of bounds) {
      const total = Math.min(profile.max_reference_total ?? Infinity, max.reduce((a, b) => a + b, 0));
      const minimum = min.reduce((a, b) => a + b, 0);
      if (max.some((n, i) => n < min[i]) || minimum > total) continue;
      const shape = { maxima: max.map((n, i) => Math.min(n, total - minimum + min[i])), minima: min, total,
        videoSeconds: max[1] ? profile.max_reference_video_seconds ?? 0 : 0,
        videoTotalSeconds: max[1] ? profile.max_reference_video_total_seconds ?? (name === "lec-ms-minimax-h3" ? params.reference_video_seconds.max : 0) : 0,
        videoWithinOutput: !!(max[1] && profile.reference_video_duration_must_not_exceed_output),
        nativeFace: profile.face_policy === "native" };
      shapes.set(JSON.stringify(shape), shape);
    }
    const all = [...shapes.values()];
    const combinations = all.filter((a) => !all.some((b) => a !== b && (!a.nativeFace || b.nativeFace) && b.total >= a.total &&
      (!a.maxima[1] || ((!b.videoSeconds || (a.videoSeconds && b.videoSeconds >= a.videoSeconds)) &&
        (!b.videoTotalSeconds || (a.videoTotalSeconds && b.videoTotalSeconds >= a.videoTotalSeconds)) && (!b.videoWithinOutput || a.videoWithinOutput))) &&
      b.maxima.every((max, i) => max >= a.maxima[i] && b.minima[i] <= a.minima[i])));
    if (!combinations.length) return [];
    const { duration, aspect_ratio } = profile.parameters;
    const controls = combinations.length === 1 && combinations[0].minima.every(n => n === 0) && !combinations[0].videoSeconds &&
      !combinations[0].videoWithinOutput && duration?.min > 0 && duration.max && duration.default > 0 && !duration.values &&
      aspect_ratio?.values && aspect_ratio.default && !params.source_task_id && {
      aspectRatios: aspect_ratio.values, defaultAspectRatio: aspect_ratio.default,
      minSeconds: duration.min, maxSeconds: duration.max, defaultSeconds: duration.default,
    };
    specs.push({ resolution, ...(controls ? { controls } : {}), preferred: resolution === (options?.default ?? resolutions[0]), combinations,
      ...(profile.billing.duration_prices ? { durationTiers: Object.keys(profile.billing.duration_prices[resolution]), includedImages: 5 } : {}),
      ...(name === "lec-ms-minimax-h3-upscale" ? { requiresSourceTask: true } : {}) });
  }
  return specs;
}

function modelDescription(profile) {
  const english = [],
    chinese = [];
  const types = { string: "字符串类型", integer: "整数类型", number: "数字类型", boolean: "布尔类型", array: "数组类型", object: "对象类型" };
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
    if (field === "scenario" && profile.kind === "audio" && profile.parameters.voice_id) {
      en.push("omit for automatic selection", "text-reading needs voice_id, up to 300 characters and no reference media");
      zh.push("省略时自动选择场景", "文本朗读需提供 voice_id，限 300 字且不能附带参考素材");
    } else if (parameter.default !== undefined) {
      en.push("default " + parameter.default + (seconds ? " seconds" : ""));
      zh.push(
        "默认 " +
          parameter.default +
          (PARAMETER_VALUE_LABELS[parameter.default] ? "（" + PARAMETER_VALUE_LABELS[parameter.default] + "）" : "") +
          (seconds ? " 秒" : "")
      );
    }
    if (field === "mode" && profile.billing.mode_prices) {
      en.push("use audio for voice_text, video for voice_translation, both for voice_video and sound_fx, and no references for music");
      zh.push("文本配音需参考音频，翻译配音需参考视频，视频配音和音效需同时提供音频和视频，作曲不使用参考素材");
    }
    if (field === "duration" && profile.billing.mode_prices) {
      en.push("this range applies to music, voice_text accepts 2–120 seconds, omit for other modes");
      zh.push("仅作曲使用此范围，文本配音支持 2–120 秒，其他模式请省略");
    }
    if (field === "prompt" && profile.kind === "audio" && profile.billing.reference_second_price) {
      en.push("include narration or spoken dialogue");
      zh.push("请提供旁白或角色台词");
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
    english.push(field + ": " + en.join(", "));
    chinese.push(field + "：" + zh.join("，"));
  }
  if (profile.max_reference_total) {
    english.push("Up to " + profile.max_reference_total + " reference materials in total");
    chinese.push("参考素材合计最多 " + profile.max_reference_total + " 项");
  }
  if (profile.max_reference_video_seconds) {
    english.push("Each reference video may be up to " + profile.max_reference_video_seconds + " seconds");
    chinese.push("每段参考视频最长 " + profile.max_reference_video_seconds + " 秒");
  }
  if (profile.max_reference_video_total_seconds) {
    english.push("Reference videos may total up to " + profile.max_reference_video_total_seconds + " seconds");
    chinese.push("参考视频累计最长 " + profile.max_reference_video_total_seconds + " 秒");
  }
  if (profile.roundReferenceClips) {
    english.push("Reference video input is billed by the second at the output resolution's rate, rounded up per clip");
    chinese.push("参考视频输入按秒计费，沿用输出分辨率的秒价，每段向上取整");
  }
  if (profile.parameters.start_image || profile.ordered_frame_images || profile.parameters.mode?.values?.includes("frames2video")) {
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
  if (profile.kind !== "audio" || Object.keys(profile.parameters).some(name => MEDIA_FIELDS.includes(name))) {
    english.push("Reference materials are used in the order supplied");
    chinese.push("参考素材按传入顺序使用，请保持顺序");
  }
  return { en: english.join("; "), zh: chinese.join("；") };
}

// Catalog titles belong to public API IDs, not the vendor's route labels.
const PUBLIC_DISPLAY_NAMES = {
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

function miniMaxH3Schedule(price, cap) {
  const description = String(price.description ?? "").replace(/\s+/g, "").replace(/[-—]/g, "–");
  const match = description.match(/480p4–15秒([\d.]+)元\/秒，16–30秒([\d.]+)元\/秒，768P分别([\d.]+)与([\d.]+)元\/秒，2K4–15秒([\d.]+)元\/秒，前5张图免费，超出部分4–15秒([\d.]+)元\/张、16–30秒([\d.]+)元\/张，音频免费，参考视频与同档输出同价按秒收费/);
  if (!match || cap.billing_unit !== "second" || price.price_tiers?.length !== 3) return;
  const [low, lowLong, medium, mediumLong, high, extra, extraLong] = match.slice(1).map(Number);
  const duration_prices = { "480p": { short: low, long: lowLong }, "768P": { short: medium, long: mediumLong }, "2K": { short: high } };
  for (const [resolution, rates] of Object.entries(duration_prices)) {
    const tier = price.price_tiers.find(t => t.resolution === resolution);
    if (tier?.model_price !== rates.short || cap.resolution_prices?.[resolution] !== rates.short) return;
  }
  return { duration_prices, resolution_prices: cap.resolution_prices,
    reference_prices: { "768P": duration_prices["768P"], "2K": duration_prices["2K"] },
    extra_image_price: { short: extra, long: extraLong } };
}

// LecAPI publishes the Seed Audio supplements in the operation notes when
// the price feed has only the base rate. Reject an incomplete changed schedule.
function upstreamAudioProfile(item, price, parameters) {
  const op = item.operations[0], cap = op.fixed_capabilities;
  const template = AUDIO_MODELS[item.id];
  const unit = cap.billing_unit;
  const tiers = price.price_tiers ?? [];
  if (!["request", "second"].includes(unit) || !Array.isArray(tiers) ||
      tiers.some(t => !Number.isFinite(t.model_price) || t.model_price <= 0 || (t.billing_unit && t.billing_unit !== unit))) return;
  if (template && Object.keys(template.parameters).some(name => parameters[name]?.type !== template.parameters[name].type)) return;
  if (template && template.billing.billing_unit !== unit) return;
  if (cap.output_count !== undefined && cap.output_count !== (item.id === "lec-tt-suno-music" ? 2 : 1)) return;
  for (const [name, param] of Object.entries(parameters)) {
    if (["constructor", "prototype", ...CONTAINERS, ...QUANTITIES, "max_tokens", "max_output_tokens", "max_completion_tokens"].includes(name)) return;
    if (param.type === "array" && !MEDIA_FIELDS.includes(name) && !(item.id === "lec-tt-suno-music" && name === "mashup_clip_ids")) return;
    if (MEDIA_FIELDS.includes(name)) {
      if (param.constraints?.allow_files || param.constraints?.allow_data_url || param.constraints?.url_schemes?.some(s => s !== "https")) return;
      if (param.type === "array" && !Number.isSafeInteger(param.constraints?.max_items)) return;
    }
    const known = template?.parameters[name];
    if (known?.required && !param.required) return;
    if (known?.maxLength && !param.maxLength) param.maxLength = known.maxLength;
  }
  if (!parameters.text && !parameters.prompt) return;
  if (parameters.duration) {
    parameters.duration.min ??= cap.min_seconds ?? 1;
    parameters.duration.max ??= cap.max_seconds;
    if (parameters.duration.default === -1 && !parameters.duration.max) return;
  }
  const billing = { billing_unit: unit };
  const base = price.model_price;
  const extra = price.extra_billing;
  const measuredVideo = item.id === "lec-mw-seed-audio-1-5";
  if (extra && !(unit === "second" && extra.kind === "minimum_charge") &&
      !(measuredVideo && extra.kind === "reference_video_surcharge" && extra.rounding === "measured")) return;
  if (unit === "second") {
    if (cap.price_windows?.some(window => window.price_per_second !== base)) return;
    billing.equivalent_second_price = base;
    const minimum = extra?.minimum_billable_seconds ?? cap.minimum_billable_seconds;
    if (minimum != null) billing.minimum_billable_seconds = minimum;
    const floor = extra?.minimum_price ?? cap.minimum_price;
    if (floor != null && !(Number.isFinite(floor) && floor > 0 && floor <= minimum * base)) return;
    if (item.id === "lec-ad-indextts-2" && !billing.minimum_billable_seconds) return;
  } else {
    billing.price_per_request = base;
  }
  // Both mode and reference-video tiers use machine-readable quality keys.
  // Reject partial schedules, including a new mode without a matching quote.
  if (item.id === "lec-mf-seed-audio-1-5" || item.id === "lec-gt-seed-audio-1-5") {
    const byMode = item.id === "lec-mf-seed-audio-1-5";
    const keys = byMode ? SEED_AUDIO_MODES : ["standard", "video_reference"];
    if (tiers.length !== keys.length) return;
    const rates = {};
    for (const tier of tiers) {
      if (tier.tier_type !== "quality" || !keys.includes(tier.quality) || Object.hasOwn(rates, tier.quality)) return;
      rates[tier.quality] = tier.model_price;
    }
    if (byMode) {
      const modes = parameters.mode.values;
      if (modes.length !== keys.length || !keys.every(key => modes.includes(key)) || !Object.values(rates).includes(base)) return;
      delete billing.price_per_request;
      billing.mode_prices = rates;
    } else {
      if (rates.standard !== base) return;
      billing.with_video_second_price = rates.video_reference;
    }
  } else {
    if (tiers.some(t => t.model_price !== base)) return;
    if (measuredVideo) {
      const rates = extra?.prices_by_resolution ?? cap.reference_video_input_prices;
      if (!Number.isFinite(rates?.default) || Object.keys(rates).length !== 1) return;
      billing.reference_second_price = rates.default;
    } else if (cap.reference_video_input_prices || cap.reference_second_price || cap.with_video_second_price || cap.mode_prices) return;
  }
  return {
    kind: "audio", displayName: item.display_name || template?.displayName || normalizePublicModelId(item.id),
    icon: item.provider?.icon || template?.icon || "text:A",
    tags: (item.presentation?.tags || []).map(tag => tag.code), parameters, billing,
  };
}

// Only documented media operations are eligible. Never import provider code, sample
// payloads or pricing expressions. The account's /v1/models determines access.
function upstreamMediaProfile(item, price, previous) {
  if (!Array.isArray(item.operations) || !Array.isArray(item.operations[0]?.parameters)) return;
  const [op] = item.operations;
  const video = item.kind === "video";
  const endpoints = { video: "/v1/videos", image: "/v1/images/generations", audio: "/v1/audios" };
  if (item.operations.length !== 1 || op.endpoint !== endpoints[item.kind] ||
      (op.execution_mode && op.execution_mode !== "async_task" && (item.kind !== "image" || op.execution_mode !== "sync"))) return;
  if (item.kind === "audio" && (op.create_request === false || (op.name && op.name !== "audio_generation"))) return;
  const cap = op.fixed_capabilities;
  if (!cap || !Object.hasOwn(FEES, cap.billing_unit) || (previous && previous.kind !== item.kind)) return;
  if (cap.billing_unit !== "million_tokens" && (!Number.isFinite(price.model_price) || price.model_price <= 0)) return;
  if ((previous && previous.billing.billing_unit !== cap.billing_unit) ||
      (item.kind === "image" ? !["image", "request"].includes(cap.billing_unit) : cap.billing_unit === "image")) return;
  const parameters = {};
  for (const field of op.parameters) {
    if (field.name === "model") continue;
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(field.name) || Object.hasOwn(parameters, field.name)) return;
    const parameter = {};
    for (const key of ["type", "required", "default", "min", "max", "step", "values", "constraints"])
      if (field[key] !== undefined) parameter[key] = field[key];
    if (field.name === "prompt" && (cap.max_prompt_chars || previous?.parameters.prompt?.maxLength))
      parameter.maxLength = cap.max_prompt_chars || previous.parameters.prompt.maxLength;
    if (field.name === "n" && (!Number.isInteger(field.max) || field.max < 1 || field.max > 128)) return;
    parameters[field.name] = parameter;
  }
  if (item.kind === "audio") return upstreamAudioProfile(item, price, parameters);
  const fixedOutput = {};
  if (!parameters.resolution && (cap.resolution || cap.allowed_resolutions?.length === 1)) {
    const value = cap.resolution || cap.allowed_resolutions[0];
    fixedOutput.resolution = value;
    parameters.resolution = { type: "enum", values: [value], default: value };
  }
  if (video && !parameters.duration && (cap.duration || cap.default_duration)) {
    const value = cap.duration || cap.default_duration;
    fixedOutput.duration = value;
    parameters.duration = { type: "integer", min: value, max: value, default: value };
  }
  if (parameters.resolution && parameters.resolution.default === undefined) {
    const choices = parameters.resolution.values;
    if (!choices?.length) return;
    const chosen = cap.default_resolution ?? (choices.length === 1 ? choices[0] : undefined);
    if (!choices.includes(chosen)) return;
    parameters.resolution.default = chosen;
  }
  if (cap.billing_unit === "second" && !parameters.duration && !previous?.source_duration && !parameters.source_task_id) return;
  if (parameters.duration && (!Number.isInteger(parameters.duration.max) && !parameters.duration.values?.length)) return;
  if (parameters.duration?.default === -1 && !parameters.duration.max) return;
  if (cap.billing_unit === "million_tokens" && (!parameters.resolution?.values || !parameters.duration)) return;
  if (parameters.duration?.max !== undefined && (parameters.duration.max < 1 || parameters.duration.max > 3600)) return;
  const billing = { billing_unit: video ? cap.billing_unit : "request" };
  const tiers = price.price_tiers ?? [];
  if (!Array.isArray(tiers) || tiers.some(t => t.billing_unit && t.billing_unit !== cap.billing_unit)) return;
  if (cap.billing_unit === "million_tokens") {
    if (!cap.tokens_per_second || !cap.token_prices_per_million || parameters.resolution.values.some(r =>
        !Number.isSafeInteger(cap.tokens_per_second[r]) || cap.tokens_per_second[r] <= 0 ||
        !Number.isFinite(cap.token_prices_per_million[r]?.with_video) || !Number.isFinite(cap.token_prices_per_million[r]?.without_video))) return;
    billing.tokens_per_second = cap.tokens_per_second;
    billing.token_prices_per_million = cap.token_prices_per_million;
  } else if (tiers.some(t => t.tier_type === "upscale")) {
    if (!previous?.source_duration || !parameters.tier || !parameters.fps) return;
    billing.upscale_prices = {};
    for (const t of tiers) {
      if (!parameters.tier.values.includes(t.quality) || !parameters.resolution.values.includes(t.resolution) || !parameters.fps.values.includes(t.fps)) return;
      const rates = billing.upscale_prices[t.quality] ??= {};
      const prices = rates[t.resolution] ??= {};
      if (t.tier_type !== "upscale" || Object.hasOwn(prices, t.fps)) return;
      prices[t.fps] = t.model_price;
    }
  } else if (cap.action_prices) {
    if (!parameters.action?.values || parameters.action.values.some(action => !Object.hasOwn(cap.action_prices, action))) return;
    billing.action_prices = cap.action_prices;
    if (previous?.billing.action_prices?.hd_upscale && !billing.action_prices.hd_upscale && parameters.action.values.includes("hd_upscale")) return;
  } else if (item.id === "lec-ms-minimax-h3") {
    // This model only publishes short rates as structured tiers. Require the complete
    // published schedule and agreement with all three base tiers before replacing it.
    const schedule = miniMaxH3Schedule(price, cap);
    if (!schedule || !parameters.reference_video_seconds || parameters.resolution?.values?.length !== 3 ||
        parameters.resolution.values.some(r => !Object.hasOwn(schedule.duration_prices, r))) return;
    Object.assign(billing, schedule);
  } else if (previous?.billing.duration_prices || cap.duration_prices || previous?.billing.upscale_prices || previous?.billing.action_prices) {
    return;
  } else {
    const rates = {};
    for (const tier of tiers) {
      const key = tier.resolution || tier.image_size;
      if (!key || !["resolution", "image_size", "request"].includes(tier.tier_type) || Object.hasOwn(rates, key)) return;
      rates[key] = tier.model_price;
    }
    if (tiers.length || cap.resolution_prices) {
      const source = tiers.length ? rates : cap.resolution_prices;
      const resolutions = parameters.resolution?.values;
      if (!resolutions?.length || resolutions.some(r => !Object.hasOwn(source, r))) return;
      billing.resolution_prices = Object.fromEntries(resolutions.map(r => [r, source[r]]));
      if (!video && (cap.price_per_image !== undefined || previous?.billing.price_per_image !== undefined || /按(?:张|输出图片)计费/.test(price.description)))
        billing.price_per_image = source[parameters.resolution.default];
    } else {
      const field = video && cap.billing_unit === "second" ? "equivalent_second_price" : "price_per_request";
      billing[field] = price.model_price;
    }
    if (cap.video_reference_prices) billing.video_reference_prices = cap.video_reference_prices;
    else if (previous?.billing.video_reference_prices || price.description?.includes("带参考视频时秒价翻倍")) {
      // MF publishes only the base tiers and states the multiplier separately.
      if (!billing.resolution_prices || !price.description?.includes("带参考视频时秒价翻倍")) return;
      billing.video_reference_prices = Object.fromEntries(Object.entries(billing.resolution_prices).map(([r, cost]) => [r, cost * 2]));
    }
    if (cap.video_reference_input_prices || cap.reference_video_input_prices)
      billing.video_reference_input_prices = cap.video_reference_input_prices || cap.reference_video_input_prices;
    if (previous?.billing.video_reference_input_prices && !billing.video_reference_input_prices) return;
    if (billing.video_reference_prices || billing.video_reference_input_prices) {
      if (!billing.resolution_prices || Object.keys(billing.resolution_prices).some(r =>
          (billing.video_reference_prices && !Number.isFinite(billing.video_reference_prices[r])) ||
          (billing.video_reference_input_prices && !Number.isFinite(billing.video_reference_input_prices[r])))) return;
    }
  }
  const profile = {
    kind: item.kind, displayName: item.display_name || seedanceDisplayName(item.id) || normalizePublicModelId(item.id),
    icon: item.provider?.icon || previous?.icon || (video ? "text:V" : "text:I"),
    tags: (item.presentation?.tags || []).map(tag => tag.code), parameters, billing,
  };
  if (Object.keys(fixedOutput).length) profile.fixedOutput = fixedOutput;
  if (!video && op.execution_mode === "async_task") profile.asyncImage = true;
  for (const key of ["face_policy", "max_reference_total", "max_reference_images", "max_reference_video_seconds", "max_reference_video_total_seconds", "max_reference_audio_total_seconds",
    "reference_video_duration_must_not_exceed_output", "audiovisual_requires_image", "audio_requires_image_or_video", "ordered_frame_images", "source_duration", "bill_reference_videos", "roundReferenceClips"]) {
    const value = cap[key] ?? previous?.[key];
    if (value !== undefined) profile[key] = value;
  }
  if (video && cap.billing_unit === "second" && parameters.videos &&
      /输出秒数与参考视频秒数(?:分别向上取整相加|之和)计费/.test(price.description)) profile.bill_reference_videos = true;
  if (item.id === "lec-tinysnow-image-2" && previous?.parameters.response_format) parameters.response_format = previous.parameters.response_format;
  return profile;
}

export function planLecAPISync(media, prices, ids, publishedModels = Object.keys(MODEL_MAPPING)) {
  const available = new Set(ids);
  const published = new Set(publishedModels);
  const quotes = new Map(prices.map(row => [row.model_name, row]));
  const rows = {}, skipped = [], seen = new Set();
  for (const item of media) {
    const wire = item.id;
    if (["__proto__", "constructor", "prototype"].includes(wire)) throw new Error("Invalid LecAPI ID");
    if (!["video", "image", "audio"].includes(item.kind) || LEGACY_SEEDANCE_WIRE.test(wire)) continue;
    if (seen.has(wire)) throw new Error("Duplicate LecAPI model");
    seen.add(wire);
    if (!available.has(wire) || item.status !== "supported" || !item.availability?.routable || item.availability.visible === false) continue;
    const quote = quotes.get(wire);
    if (quote?.call_disabled) continue;
    const previous = configuredModels[wire];
    try {
      const profile = quote && upstreamMediaProfile(item, quote, previous);
      if (!profile) throw new Error("Incomplete upstream model");
      normalizeAndValidateLecAPIProfile(profile, wire, previous);
      const rates = [];
      if (defaultExpression(profile, rates) && rates.length && rates.every(rate => rate.cost > 0)) {
        rows[wire] = profile;
        continue;
      }
    } catch {
      // A malformed rate or a new unsupported capability must not replace a working profile.
    }
    skipped.push(wire);
  }
  // Image 2 is documented separately and has no media catalog entry.
  const image = quotes.get("lec-image-2");
  if (!seen.has("lec-image-2") && available.has("lec-image-2") && !image?.call_disabled && Number.isFinite(image?.model_price) && image.model_price > 0 &&
      (image.price_tiers == null || (Array.isArray(image.price_tiers) && image.price_tiers.every(tier => tier?.model_price === image.model_price)))) {
    rows["lec-image-2"] = { ...configuredModels["lec-image-2"], retired: false, billing: { billing_unit: "request", price_per_request: image.model_price } };
  }
  const count = Object.keys(rows).length;
  for (const wire of Object.values(MODEL_MAPPING)) {
    if (rows[wire]) continue;
    if (available.has(wire) && !seen.has(wire)) skipped.push(wire);
    if (skipped.includes(wire)) {
      // Preserve a previously published quote, but don't activate a new audio
      // model from the bundled defaults when its account quote is incomplete.
      if (configuredModels[wire].kind !== "audio" || published.has(PUBLIC_MODEL_NAMES[wire]) || published.has(wire)) continue;
    }
    rows[wire] = { ...configuredModels[wire], retired: true };
  }
  return { rows, skipped, count };
}


export function listLecAPICatalog() {
  return Object.entries(MODEL_MAPPING).map(([id, upstream]) => {
    const profile = MODELS[upstream];
    return { id, upstream, name: MODEL_DEFAULTS[id].displayName, kind: profile.kind, rates: MODEL_RATES[id] };
  });
}

const MODEL_RATES = {};
const MODEL_DEFAULTS = Object.fromEntries(
  Object.entries(MODEL_MAPPING).map(([publicModel, name]) => {
      const profile = MODELS[name];
      const displayName = profile.displayName ?? PUBLIC_DISPLAY_NAMES[publicModel] ?? profile.name ?? publicModel;
      const specs = profile.kind === "video" ? videoSpecs(name, profile) : [];
      const defaults = { displayName, ...(specs.length ? { videoSpecs: specs } : {}), description: modelDescription(profile), icon: profile.icon, tags: [...new Set(profile.tags)] };
      if (profile.kind === "audio") {
        defaults.tags = [...new Set(["audio-generation", ...defaults.tags])];
        if (name.includes("seed-audio")) defaults.vendor = "ByteDance";
        else if (name.includes("suno")) defaults.vendor = "Suno";
        else if (name.includes("indextts")) defaults.vendor = "IndexTTS";
      }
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
      if (/-qn-|seedance|seedream|face-processing/.test(name)) defaults.vendor = "ByteDance";
      else if (/minimax|h3video/.test(name)) defaults.vendor = "Minimax";
      else if (/wan-/.test(name)) defaults.vendor = "Wan";
      else if (/kling-/.test(name)) defaults.vendor = "Kling";
      else if (/vidu/.test(name)) defaults.vendor = "Vidu";
      else if (/banana|gemini|omni/.test(name)) defaults.vendor = "Google";
      else if (/midjourney/.test(name)) defaults.vendor = "Midjourney";
      else if (/image-2|^image2$/.test(name)) defaults.vendor = "OpenAI";
      MODEL_RATES[publicModel] = [];
      const expression = defaultExpression(profile, MODEL_RATES[publicModel]);
      if (expression) defaults.billingExpr = expression;
      if (profile.billing.billing_unit === "million_tokens") {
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
  return Object.fromEntries(Object.entries(MODEL_MAPPING).map(([model, wire]) => [model, [wire]]));
}

export const meta = {
  apiVersion: 1,
  key: "lecapi",
  name: "LecAPI",
  icon: "text:LE",
  version: modelConfigBook.version || "1.35.5",
  author: { name: "QuantumNous" },
  website: "https://api.lecapi.net/docs",
  baseUrl: "https://api.lecapi.net",
  description: {
    en: "LecAPI image, video and audio generation with model parameters, reference materials and published default pricing",
    zh: "LecAPI 图片、视频与音频生成，包含模型参数、参考素材要求及公开默认定价",
  },
  requiredCapabilities: ["submit-no-retry@1", "media-duration@1"],
  upstreams: ["vendor", "new_api"],
  fetchMode: "per_task",
  models: Object.keys(MODEL_MAPPING),
  modelDefaults: MODEL_DEFAULTS,
  usageSchema: VIDEO_USAGE_SCHEMA,
  usageProfiles: Object.entries(MODEL_MAPPING).map(([publicModel, name]) => {
      const profile = MODELS[name];
      if (profile.kind === "audio") {
        const billing = profile.billing;
        const key = billing.billing_unit === "second" ? "seconds" : "requests";
        const schema = { [key]: AUDIO_USAGE_SCHEMA[key] };
        if (billing.reference_second_price) schema.reference_seconds = VIDEO_USAGE_SCHEMA.reference_seconds;
        if (billing.with_video_second_price) schema.video_input = VIDEO_USAGE_SCHEMA.video_input;
        if (billing.mode_prices) schema.mode = {
          enum: profile.parameters.mode.values, description: { en: "Audio generation mode", zh: "音频生成模式" },
          enumLabels: {
            voice_text: { en: "Text dubbing", zh: "文本配音" },
            voice_translation: { en: "Translated dubbing", zh: "翻译配音" },
            music: { en: "Music", zh: "作曲" },
            voice_video: { en: "Video dubbing", zh: "视频配音" },
            sound_fx: { en: "Sound effects", zh: "音效" },
          },
        };
        return { models: [publicModel], schema };
      }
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
  ].filter(claim => claim.models.length),
  routes: [
    { method: "POST", path: "/v1/audios", type: "submit", action: "audio_generation", decode: "createAudio", render: "audioTask", models: AUDIO_NAMES },
    { method: "GET", path: "/v1/audios/:task_id", type: "query", render: "audioTask" },
    { method: "GET", path: "/v1/audios/:task_id/content", type: "query", render: "audioContent" },
  ].filter(route => !route.models || route.models.length),
};

function modelProfile(ctx) {
  const name = ctx.upstreamModel || ctx.model;
  const vendorModel = vendorModelName(name);
  // In-flight tasks from older versions keep their original reservation and task ID.
  if (!vendorModel && /^(?:st-gpt-image-2(?:\.6)?|st-image-2\.5)$/.test(name))
    return { kind: "image", vendorModel: name, retired: true, parameters: {}, billing: { billing_unit: "image" } };
  if (!vendorModel && typeof name === "string" && /^(?:sd(?:2|25).*?-per-video-|lecapi-|(?:seedance|magi|wan)-.*-per-)/i.test(name))
    return { kind: "video", vendorModel: name, retired: true, parameters: {}, billing: { billing_unit: name.endsWith("-per-token") ? "million_tokens" : "request" } };
  if (!vendorModel) throw new Error("unsupported LecAPI model");
  return { ...MODELS[vendorModel], vendorModel: vendorModel, publicModel: PUBLIC_MODEL_NAMES[vendorModel] };
}

function vendorModelName(name) {
  if (typeof name !== "string") return "";
  const lookup = name.toLowerCase();
  return Object.prototype.hasOwnProperty.call(MODEL_LOOKUP, lookup) ? MODEL_LOOKUP[lookup] : "";
}

function apiRoot(ctx) {
  return ctx.baseUrl.replace(/\/+$/, "");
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
  } else if (parameter.type === "object" && field === "sound_configs") {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("sound_configs must be an object");
    const settings = {
      user_tempo: { type: "integer", min: 1, max: 400 },
      user_key: { type: "string" },
      user_loop: { type: "boolean" },
    };
    const config = {};
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(settings, key)) throw new Error("unsupported sound_configs field");
      config[key] = parameterValue(value[key], settings[key], key);
    }
    return config;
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

function audioUsage(profile, body) {
  const { vendorModel, billing } = profile;
  const audios = body.audios?.length || 0, videos = body.videos?.length || 0, images = body.images?.length || 0;
  if (vendorModel === "lec-tt-suno-music") {
    const custom = body.title || body.tags;
    if (body.gpt_description_prompt && custom) throw new Error("gpt_description_prompt cannot be combined with title or tags");
    if (!body.prompt && !body.gpt_description_prompt && !body.task && !(custom && body.make_instrumental))
      throw new Error("provide a prompt or a music description");
    if ((!custom || body.task === "sound") && Array.from(body.prompt || "").length > 500) throw new Error("music description is too long");
    if (body.sound_configs && body.task !== "sound") throw new Error("sound_configs requires task=sound");
    const clip = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
    if (body.task === "cover" && !clip.test(body.cover_clip_id)) throw new Error("cover requires a clip UUID");
    if (body.task === "mashup_condition" && (body.mashup_clip_ids?.length !== 2 || body.mashup_clip_ids.some(id => typeof id !== "string" || !clip.test(id))))
      throw new Error("mashup requires two clip UUIDs");
    if ((body.mashup_clip_ids && body.task !== "mashup_condition") || (body.cover_clip_id && body.task !== "cover"))
      throw new Error("clip IDs do not match the requested task");
  }
  if (vendorModel === "lec-ad-indextts-2" && body.emotion_control !== "same_as_reference")
    throw new Error("emotion_control must be same_as_reference");
  if (vendorModel === "lec-gt-seed-audio-1-5") {
    if (body.scenario === "text-reading" && (!body.voice_id || Array.from(body.prompt).length > 300 || audios || videos || images))
      throw new Error("text-reading requires voice_id and up to 300 characters without references");
    if (images && (audios || videos)) throw new Error("images cannot be combined with audio or video references");
  }
  if (vendorModel === "lec-mf-seed-audio-1-5") {
    const mode = body.mode;
    const needsAudio = ["voice_text", "voice_video", "sound_fx"].includes(mode);
    const needsVideo = ["voice_translation", "voice_video", "sound_fx"].includes(mode);
    if ((audios > 0) !== needsAudio || audios > 5 || videos !== Number(needsVideo)) throw new Error("reference materials do not match " + mode);
    if (body.target_language && mode !== "voice_translation") throw new Error("target_language requires voice_translation");
    if (body.duration !== undefined && (needsVideo || (mode === "voice_text" && (body.duration < 2 || body.duration > 120))))
      throw new Error("duration is not supported for this mode or is outside its range");
  }
  const facts = {};
  if (billing.billing_unit === "second") {
    // Reserve five seconds for speech with no duration input. Only completion
    // applies the minimum charge to the actual output for these models.
    if (body.duration === undefined) {
      facts.seconds = 5;
    } else {
      const duration = body.duration === -1 ? profile.parameters.duration.max : body.duration;
      if (!Number.isSafeInteger(duration) || duration <= 0 || duration > 3600) throw new Error("unsupported audio duration");
      facts.seconds = Math.max(duration, billing.minimum_billable_seconds ?? 1);
    }
  } else {
    facts.requests = 1;
  }
  if (billing.mode_prices) facts.mode = body.mode;
  if (billing.with_video_second_price) facts.video_input = videos ? "video" : "none";
  if (billing.reference_second_price) {
    if (videos > 1) throw new Error("only one video reference is supported");
    const duration = videos ? utils.mediaDuration({ url: body.videos[0] }) : 0;
    if (!Number.isFinite(duration) || (videos && duration <= 0) || duration > 3600) throw new Error("invalid reference video duration");
    facts.reference_seconds = duration;
  }
  return facts;
}

// Building and reservation use this same final body. Nested quantities cannot
// bypass validation, and channel mappings select the actual upstream rules.
function submission(ctx, profile = modelProfile(ctx)) {
  const capabilityModel = profile.capabilityTemplate || profile.vendorModel;
  const body = { model: ctx.upstream?.kind === "new_api" ? profile.publicModel : profile.vendorModel };
  if (profile.retired || !Object.hasOwn(MODEL_MAPPING, profile.publicModel)) throw new Error("Model is no longer available on LecAPI");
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
        names.push(profile.vendorModel);
        if (
          typeof value !== "string" ||
          !names.some((name) => typeof name === "string" && name.toLowerCase() === value.toLowerCase())
        )
          throw new Error("model must match the selected channel model");
        continue;
      }
      if (QUANTITIES.includes(field)) {
        const quantity = parameterValue(value, { type: "integer", min: 1, max: profile.kind === "image" ? profile.parameters.n?.max || 1 : 1 }, field);
        if (profile.kind !== "image") continue;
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
        else if (profile.ordered_frame_images || profile.parameters.mode?.values?.includes("frames2video")) {
          if (orderedFrames[target] !== undefined) throw new Error("duplicate " + target);
          orderedFrames[target] = materialValue(value, profile.parameters.images, target);
          continue;
        }
      }
      if (["first_frame", "last_frame"].includes(target) && !profile.parameters[target]) target = "images";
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
      if (!Object.hasOwn(profile.parameters, target)) throw new Error(field + " is not supported by " + profile.publicModel);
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
      // A missing scenario lets LecAPI select the appropriate voice mode.
      if (capabilityModel === "lec-gt-seed-audio-1-5" && field === "scenario") continue;
      if (parameter.default !== undefined) body[field] = parameterValue(parameter.default, parameter, field);
      else if (parameter.required) throw new Error(field + " is required");
    }
  }
  if (profile.kind === "audio") return { profile, body, facts: audioUsage(profile, body) };
  const imageCount = media.images?.length || 0,
    videoCount = media.videos?.length || 0,
    audioCount = media.audios?.length || 0;
  if (capabilityModel.startsWith("lec-ll-qn-") && ["extend", "edit"].includes(body.task_mode) &&
      (videoCount !== 1 || imageCount || audioCount || body.first_frame || body.last_frame || body.start_image || body.end_image))
    throw new Error("extend and edit modes require exactly 1 reference video and no image or audio inputs");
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
  if (profile.audio_requires_image_or_video && audioCount && !referenceImageCount && !videoCount)
    throw new Error("Reference audio requires an image or video");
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
  if ((
    profile.source_duration ||
    profile.bill_reference_videos ||
    (profile.billing.video_reference_input_prices?.[body.resolution] > 0) ||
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
      measuredReferenceDuration += duration;
      referenceSeconds += profile.bill_reference_videos || profile.roundReferenceClips ? Math.ceil(duration) : duration;
    }
    if (!profile.billing.video_reference_input_prices) referenceSeconds = Math.ceil(referenceSeconds);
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
  if (profile.max_reference_audio_total_seconds && audioCount) {
    let measuredAudioDuration = 0;
    for (const reference of media.audios) {
      const duration = typeof reference === "object" ? utils.mediaDuration({ fileRef: reference.__fileRef }) : utils.mediaDuration({ url: reference });
      if (!Number.isFinite(duration) || duration <= 0 || duration > 3600)
        throw new Error("reference audio duration is outside the supported range");
      measuredAudioDuration += duration;
    }
    if (measuredAudioDuration > profile.max_reference_audio_total_seconds)
      throw new Error("combined reference audio duration exceeds the supported range");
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

export function buildSubmitRequest(ctx) {
  const request = submission(ctx);
  if (ctx.upstream?.kind !== "new_api") {
    const fixed = FIXED_VIDEO_OUTPUTS[request.profile.vendorModel];
    if (fixed?.resolution) delete request.body.resolution;
    if (fixed?.duration) delete request.body.duration;
  }
  let path = "/v1/videos", action = "generate";
  if (request.profile.kind === "audio") {
    path = "/v1/audios";
    action = "audio_generation";
  } else if (request.profile.kind === "image") {
    path = ctx.upstream?.kind === "new_api" && ASYNC_IMAGE_MODELS.includes(request.profile.vendorModel) ? "/v1/images/tasks" : "/v1/images/generations";
    action = request.body.action || "imagine";
  }
  return {
    url: apiRoot(ctx) + path,
    method: "POST",
    headers: { Authorization: "Bearer " + ctx.apiKey, "Content-Type": "application/json" },
    body: request.body,
    action,
  };
}

export function extractUsage(ctx) {
  const request = submission(ctx);
  if (ctx.usagePurpose === "billing_ratios")
    return request.profile.kind === "image" ? { requests: 1, image_count: request.outputCount } : { requests: 1 };
  if (request.profile.kind === "audio") return request.facts;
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

// Only descend through image output fields. An image can carry both a URL
// and inline bytes, and a group can supply a prompt for all its children.
function collectImageEntries(data, entries, imageTask, prompt, depth) {
  if (depth > 32) return;
  for (const entry of Array.isArray(data) ? data : [data]) {
    if (!entry) continue;
    const image = {};
    const revised = typeof entry.revised_prompt === "string" ? entry.revised_prompt : prompt;
    if (revised !== undefined) image.revised_prompt = revised;
    if (imageTask && Array.isArray(entry.b64_json)) {
      const start = entries.length;
      for (const encoded of entry.b64_json) {
        if (typeof encoded !== "string" || !encoded.trim()) continue;
        entries.push({ ...image, b64_json: encoded });
      }
      if (entries.length !== start) continue;
    }
    const url = typeof entry === "string" ? entry : entry.url;
    if (typeof url === "string" && /^(?:https?:\/\/|data:image\/[\w.+-]+;base64,)\S+$/.test(url)) image.url = url;
    if (typeof entry.b64_json === "string" && entry.b64_json.trim()) image.b64_json = entry.b64_json;
    if (image.url || image.b64_json) {
      entries.push(image);
      continue;
    }
    if (!imageTask || typeof entry !== "object") continue;
    const group = Array.isArray(url) ? url : entry.image_url ?? entry.image_urls ?? entry.images;
    if (group != null) collectImageEntries(group, entries, true, revised, depth + 1);
  }
}

function imageEntries(value, allowRoot) {
  const body = responseObject(value);
  const entries = [];
  const imageTask = allowRoot || body.object === "image";
  let data = body.data ?? body.images ?? body.result?.data ?? body.result?.images;
  if (data == null && imageTask) {
    data = Array.isArray(body.b64_json) ? body : body.image_urls ?? body.result?.image_urls ?? body.image_url;
    if (Array.isArray(body.url)) data ??= body.url;
  }
  collectImageEntries(data, entries, imageTask, undefined, 0);
  if (!entries.length && imageTask) {
    const url = resultURL(value);
    if (url) entries.push({ url: url });
    else if (typeof body.b64_json === "string" && body.b64_json.trim()) entries.push({ b64_json: body.b64_json });
  }
  return entries;
}

function resultURL(value, audio = false) {
  const body = responseObject(value);
  for (const candidate of [
    body.url,
    body.result_url,
    audio ? body.audio_url : body.video_url,
    body.download_url,
    body.metadata?.url,
    audio ? body.metadata?.audio_url : body.video?.url,
    body.result?.url,
    body.output?.url,
  ]) {
    if (typeof candidate === "string" && /^https?:\/\/[^\s]+$/.test(candidate)) return candidate;
  }
  return "";
}

function audioDuration(body) {
  const usage = body.usage ?? {}, metadata = body.metadata ?? {};
  // Seed Audio's video envelope carries a placeholder in seconds, even on completion.
  const duration = metadata.usage?.output_audio_duration ?? usage.output_audio_duration ?? metadata.output_audio_duration ??
    body.output_audio_duration ?? body.billing?.output_seconds ?? usage.audio_duration ?? usage.audio_seconds ?? usage.duration_seconds ??
    metadata.audio_duration ?? metadata.duration_seconds ?? metadata.duration ?? body.audio_duration ?? body.duration_seconds ??
    body.duration ?? (body.object === "video" ? undefined : body.seconds);
  if (typeof duration !== "number" && (typeof duration !== "string" || !/^\d+(?:\.\d+)?$/.test(duration))) return;
  const seconds = Number(duration);
  if (Number.isFinite(seconds) && seconds > 0 && seconds <= 3600) return seconds;
}

function isAudioTask(body, wire = vendorModelName(body.model)) {
  if (wire && MODELS[wire].kind !== "audio") return false;
  if (!body.object || body.object === "audio") return true;
  // LecAPI also wraps audio jobs in video objects. Queued receipts can omit action.
  if (body.object !== "video") return false;
  return body.action ? body.action === "audio_generation" : !!wire;
}

function audioClips(body) {
  for (const clips of [body.metadata?.clips, body.clips, body.audios, body.data]) {
    if (Array.isArray(clips) && clips.length) return clips;
  }
  return [];
}

function audioTrackCount(body, wire) {
  const clips = audioClips(body);
  // Older Suno receipts only contain the first URL but expose both clip routes.
  return clips.length || (wire === "lec-tt-suno-music" ? 2 : 1);
}

function hasAudioResult(body) {
  if (!isAudioTask(body)) return false;
  if (resultURL(body, true)) return true;
  // A chained gateway can return an authenticated, relative artifact link.
  // Downloads still use the configured upstream and its audio content route.
  if (body.object === "audio" && typeof body.id === "string" && /^task_[A-Za-z0-9_-]+$/.test(body.id) &&
      body.url === "/v1/tasks/" + body.id + "/artifacts/audio-1/content") return true;
  return audioClips(body).some(clip => typeof clip === "string"
    ? /^https?:\/\/\S+$/.test(clip)
    : clip && typeof clip === "object" && !Array.isArray(clip) && resultURL(clip, true));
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

  for (const key of ["exp", "expires", "expire", "expiration", "expires_at", "expiresat", "expiry", "valid_until"]) {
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
    const kind = modelProfile(ctx).kind;
    const delivered = kind === "audio" ? hasAudioResult(body) : imageEntries(response, kind === "image").length || resultURL(response);
    if (!delivered) return { status: "FAILURE", reason: "LecAPI completed without a deliverable" };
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
  const images = profile.kind === "audio" ? [] : imageEntries(response.body, profile.kind === "image");
  const hasUpstreamTaskId = typeof id === "string" && !!id.trim();
  const state = {
    kind: profile.kind,
    queryable: hasUpstreamTaskId && (profile.kind !== "image" || ASYNC_IMAGE_MODELS.includes(profile.vendorModel)),
  };
  if (profile.kind === "audio") {
    state.audioModel = profile.vendorModel;
    state.minimumSeconds = profile.billing.minimum_billable_seconds ?? 1;
  }
  if (profile.billing.upscale_prices) state.settleOutputDuration = true;
  const rawStatus = response.body.object === "lecapi.task" ? response.body.status : body.status;
  if (["failed", "failure", "cancelled", "canceled"].includes(String(rawStatus || "").toLowerCase())) {
    const taskId = typeof id === "string" && id.trim() ? id : ctx.publicTaskId || utils.uuid();
    return { taskId: taskId, taskData: response.body, immediate: lecapiTaskFailure(response.body, body), state: state };
  }
  if (profile.kind === "audio" && !hasUpstreamTaskId) throw new Error("LecAPI did not return an audio task ID");
  const terminalSuccess = ["completed", "succeeded", "success"].includes(String(rawStatus || "").toLowerCase());
  // The host's video creation receipt can omit the result URL even when
  // complete. Query it once through the standard retrieval endpoint.
  if (terminalSuccess && hasUpstreamTaskId && ctx.upstream?.kind === "new_api" && profile.kind === "video" && !resultURL(body))
    return { taskId: id, taskData: response.body, state };
  if (terminalSuccess || (images.length && !rawStatus)) {
    const taskId = typeof id === "string" && id.trim() ? id : ctx.publicTaskId || utils.uuid();
    const immediate = images.length ? { status: "SUCCESS", progress: "100%" } : parseTaskResult({ ...ctx, taskId: taskId }, response.body);
    return { taskId: taskId, taskData: response.body, immediate: immediate, state: state };
  }
  if (typeof id !== "string" || !id.trim()) throw new Error("LecAPI did not return a task id or image payload");
  return { taskId: id, taskData: response.body, state: state };
}

export function buildQueryRequest(ctx) {
  // Asynchronous images use the video query API on LecAPI itself.
  const kind = ctx.state?.kind || modelProfile(ctx).kind;
  let path = "/v1/videos/";
  if (kind === "audio") path = "/v1/audios/";
  else if (kind === "image" && ctx.upstream?.kind === "new_api") path = "/v1/images/tasks/";
  return {
    url: apiRoot(ctx) + path + encodeURIComponent(ctx.taskId),
    method: "GET",
    headers: { Authorization: "Bearer " + ctx.apiKey },
  };
}

export function extractUsageOnComplete(ctx, result, response) {
  if (result.status !== "SUCCESS") return {};
  const body = responseObject(response),
    profile = modelProfile(ctx);
  if (profile.kind === "audio") {
    if (profile.billing.billing_unit !== "second") return {};
    let seconds = audioDuration(body);
    if (seconds === undefined) {
      // A settled receipt may report only billed seconds. Never use a reservation.
      const billed = body.billing?.status === "settled" ? body.billing.billed_seconds : undefined;
      if (!Number.isSafeInteger(billed) || billed <= 0 || billed > 3600) return {};
      seconds = billed;
    }
    return { seconds: Math.max(ctx.state?.minimumSeconds ?? profile.billing.minimum_billable_seconds ?? 1, Math.ceil(seconds)) };
  }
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
  if (profile.source_duration || (profile.capabilityTemplate || profile.vendorModel) === "lec-ms-minimax-h3-upscale") return {};
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > 3600) return {};
  const parameter = profile.parameters.duration;
  if (!parameter || seconds < (parameter.min ?? 1) || seconds > (parameter.max ?? 3600) ||
      (parameter.values && !parameter.values.includes(seconds)) || ((profile.capabilityTemplate || profile.vendorModel) === "lec-ms-minimax-h3" && body.resolution === "2K" && seconds > 15))
    return {};
  return { seconds: seconds, duration_tier: seconds > 15 ? "long" : "short" };
}

export function extractUsageOnSubmit(ctx, response) {
  return extractUsageOnComplete(ctx, { status: "SUCCESS" }, response);
}

export function listArtifacts(task) {
  if (task.status !== "SUCCESS") return [];
  const body = responseObject(task.data);
  const audioModel = task.state?.audioModel || vendorModelName(body.model);
  if (task.action === "audio_generation" || task.state?.kind === "audio" || MODELS[audioModel]?.kind === "audio") {
    if (!hasAudioResult(body)) return [];
    const suno = audioModel === "lec-tt-suno-music";
    const mimeType = suno ? "audio/mp4" : audioModel === "lec-ad-indextts-2" ? "audio/wav" : "audio/mpeg";
    return Array.from({length: audioTrackCount(body, audioModel)}, (_, i) => ({ key: "audio-" + (i + 1), type: "audio", mimeType }));
  }
  const imageTask = task.state?.kind === "image" || ["imagine", "edits", "blend", "hd_upscale"].includes(task.action) || MODELS[vendorModelName(body.model)]?.kind === "image";
  const entries = imageEntries(task.data, imageTask);
  if (entries.length) {
    // Keep existing object keys while projecting entries in provider order.
    let urls = 0, inline = 0;
    return entries.map(entry => ({
      key: entry.url ? "image-" + ++urls : "image-b64-" + ++inline,
      type: "image", mimeType: "image/png",
    }));
  }
  return resultURL(task.data) ? [{ key: "video", type: "video", mimeType: "video/mp4" }] : [];
}

function artifactSourceURL(data, image) {
  if (!image) return resultURL(data);
  const entry = imageEntries(data, true).filter(item => image[1] ? !item.url && item.b64_json : item.url)[Number(image[2]) - 1];
  return entry?.url || (entry?.b64_json ? "data:image/png;base64," + entry.b64_json : "");
}

export function buildContentRequest(ctx) {
  const profile = modelProfile(ctx);
  if (profile.kind === "audio") {
    const suno = profile.vendorModel === "lec-tt-suno-music";
    const clip = /^audio-([1-9]\d*)$/.exec(ctx.artifactKey);
    const count = audioTrackCount(responseObject(ctx.data || {}), profile.vendorModel);
    if (!ctx.upstreamTaskId || !clip || Number(clip[1]) > count) throw new Error("artifact_not_found");
    // The authenticated content endpoint stays usable after the signed URL
    // expires. Only the configured channel receives credentials.
    const query = buildQueryRequest({ ...ctx, taskId: ctx.upstreamTaskId });
    query.url += "/content" + (suno || count > 1 ? "?clip=" + clip[1] : "");
    return query;
  }
  const image = /^image-(b64-)?([1-9]\d*)$/.exec(ctx.artifactKey);
  if (!image && ctx.artifactKey !== "video") throw new Error("artifact_not_found");
  let data = ctx.data;
  // Before state was persisted, synchronous images could inherit the gateway ID.
  // Legacy rows need a distinct provider ID or a matching stored task ID to refresh.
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
  const sourceURL = artifactSourceURL(data, image);
  const sourceExpiresAt = signedURLExpiration(sourceURL);
  const freshSignedURL = sourceExpiresAt > 0 && sourceExpiresAt - now > 30;
  const recentUnsignedResult = sourceExpiresAt === 0 && completedAt > 0 && completedAge >= 0 && completedAge < 60;
  const freshResult = !!sourceURL && (freshSignedURL || recentUnsignedResult || sourceURL.startsWith("data:image/"));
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
  const url = data === ctx.data ? sourceURL : artifactSourceURL(data, image);
  if (!url) throw new Error("artifact_not_found");
  return { url: url, method: "GET", credentialless: true };
}

function decodeRequest(ctx, kind) {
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
  if (!vendorModel && /^(?:st-(?:gpt-)?image-2(?:\.[56])?$|sd(?:2|25).*?-per-video-|lecapi-|(?:seedance|magi|wan)-.*-per-)/i.test(model)) throw new Error("Model is no longer available on LecAPI");
  if (vendorModel && MODELS[vendorModel].retired) throw new Error(PUBLIC_MODEL_NAMES[vendorModel] + " is no longer available on LecAPI");
  if (vendorModel && MODELS[vendorModel].kind !== kind) throw new Error("model does not support this media endpoint");
  // Image response_format belongs to the host presenter. The vendor still
  // receives its documented default; the host converts URLs when requested.
  if (kind === "image") delete body.response_format;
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

const PUBLIC_STATUS = { NOT_START: "queued", SUBMITTED: "queued", QUEUED: "queued", IN_PROGRESS: "in_progress", SUCCESS: "completed", FAILURE: "failed" };

function nativeAudioTask(ctx, task) {
  const body = responseObject(task.data || {});
  const model = ctx.body?.value?.model || body.model;
  const wire = vendorModelName(body.model) || vendorModelName(model);
  if (!isAudioTask(body, wire)) return { __status: 404 };
  const reply = {
    object: "audio", id: task.task_id, task_id: task.task_id,
    model: PUBLIC_MODEL_NAMES[wire] || model,
    status: PUBLIC_STATUS[task.status] || "unknown", progress: Number.parseInt(task.progress, 10) || 0,
    created_at: task.created_at,
  };
  if (task.fail_reason) reply.error = { message: task.fail_reason };
  if (task.status !== "SUCCESS") return reply;
  reply.completed_at = task.finished_at || body.completed_at;
  const duration = audioDuration(body);
  if (duration !== undefined) reply.duration = duration;
  // Project only gateway URLs. The vendor's short-lived signed paths contain
  // private task IDs, including in nested Suno clip objects.
  const clips = audioClips(body);
  const count = clips.length || (ctx.artifacts?.["audio-2"] ? 2 : audioTrackCount(body, wire));
  const tracks = [];
  for (let index = 1; index <= count; index++) {
    const key = "audio-" + index;
    const url = ctx.artifacts?.[key]?.url || "/v1/tasks/" + encodeURIComponent(task.task_id) + "/artifacts/" + key + "/content";
    const clip = clips?.[index - 1] ?? {};
    tracks.push({ url, title: clip.title, duration: audioDuration(clip) });
  }
  reply.url = reply.result_url = tracks[0].url;
  reply.metadata = { url: reply.url, ...(count > 1 ? { clips: tracks } : {}) };
  return reply;
}

// Presenters translate only model identity fields. IDs, signed media URLs and
// other provider data stay intact, and the persisted upstream snapshot is read-only.
function publicResponse(value) {
  if (Array.isArray(value)) return value.map((item) => publicResponse(item));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      ["model", "model_name", "origin_model_name", "upstream_model_name"].includes(key) && typeof item === "string"
        ? PUBLIC_MODEL_NAMES[vendorModelName(item)] || item
        : publicResponse(item),
    ])
  );
}

export const native = {
  createAudio: (ctx) => decodeRequest(ctx, "audio"),
  audioTask: nativeAudioTask,
  audioContent(ctx, task) {
    const clips = ctx.query?.clip ?? ["1"];
    if (clips.length !== 1 || !/^[1-9]\d*$/.test(clips[0]) || Number(clips[0]) > 64) return { __status: 400 };
    if (task.status !== "SUCCESS") return { __status: 404 };
    const key = "audio-" + clips[0];
    const artifact = ctx.artifacts?.[key];
    if (artifact?.type === "audio" && artifact.url) return { __status: 302, __headers: { Location: artifact.url } };
    // With no public base URL, keep the redirect on the authenticated gateway.
    const body = responseObject(task.data || {});
    const wire = vendorModelName(body.model);
    if (Number(clips[0]) > Math.max(2, audioTrackCount(body, wire))) return { __status: 400 };
    if ((!body.object && !wire) || !hasAudioResult(body) || Number(clips[0]) > audioTrackCount(body, wire)) return { __status: 404 };
    return { __status: 302, __headers: { Location: "/v1/tasks/" + encodeURIComponent(task.task_id) + "/artifacts/" + key + "/content" } };
  },
};

const mediaProtocols = {
  openai_video: {
    decodeRequest: (ctx) => decodeRequest(ctx, "video"),
    render: (ctx, task) => {
      const body = publicResponse(responseObject(task.data || {}));
      if (typeof ctx.model === "string") body.model = PUBLIC_MODEL_NAMES[vendorModelName(ctx.model)] || ctx.model;
      return body;
    },
  },
  openai_image: {
    decodeRequest: (ctx) => decodeRequest(ctx, "image"),
    render: (ctx, task) => ({ data: imageEntries(task.data, true), ...(task.data?.created ? { created: task.data.created } : {}) }),
  },
};
export const protocols = Object.fromEntries(meta.protocols.map(({ name }) => [name, mediaProtocols[name]]));
