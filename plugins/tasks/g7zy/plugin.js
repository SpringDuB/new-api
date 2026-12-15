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
// Video capabilities from the authenticated /v1/models catalog on 2026-12-08.
// Use resolutions and prices for the integration key when the public catalog
// lists multiple tiers for the same wire model.
// Per-video default prices use the same 1:1 CNY setup as the LecAPI catalog.
// @begin price-book.js
// A versioned, data-only override for flat Seedance video offers. The admin editor
// replaces only this JSON literal. Keep technical capability profiles in the driver.
const offerBook = /*@offer-book*/{"version":"1.10.0","changes":[]}/*@end-offer-book*/;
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
const fullWire = "seedance_v2.5_full";
const fullModel = "sd25-full-per-video";
// G7 shares this wire ID with the 720p Flash group. The full-strength
// channel opts into a distinct public model with independent prices.
const fullPrices = { "720p": 3.5, "1080p": 5, "2k": 6, "4k": 7.5 };
const resolutionHeights = { "720p": 720, "1080p": 1080, "2k": 1440, "4k": 2160 };
const legacyFlashWire = "seedance_v2.5";
const seedanceTemplates = [fullWire, legacyFlashWire];
const flashWire = "jw-seedance2.5-flash";
const fastWire = "seedance_v2.0_fast";
const specialOffers = [
  seedanceOffer(fullWire, "720p", "sd25-flash", 190, 230, true),
  seedanceOffer(flashWire, "1080p", "sd25-flash", 270),
  seedanceOffer(fastWire, "720p", "sd2-fast", 50),
];
const knownWires = new Set([...seedanceTemplates, flashWire, fastWire, "seedance-2-5-special"]);
for (const { wire, resolution, template } of offerBook.changes) {
  if (!template) continue;
  if (!seedanceTemplates.includes(template) || resolution !== "720p" || knownWires.has(wire.toLowerCase()))
    throw new Error("Invalid upstream offer template");
  knownWires.add(wire.toLowerCase());
  specialOffers.push(seedanceOffer(wire, resolution, "sd25-flash", null));
}
const specialRoutes = new Map();
for (const offer of specialOffers) {
  if (!offer.enabled) continue;
  if (!specialRoutes.has(offer.model)) specialRoutes.set(offer.model, []);
  specialRoutes.get(offer.model).push(offer);
}
const MODELS = {
  [fullModel]: {
    name: "Seedance 2.5 Full", min: 5, max: 30, seconds: 30, resolution: "720p",
    media: [30, 10, 10], maxMedia: 30, videoSeconds: 30, audioOnly: true,
  },
};
for (const [id, [offer]] of specialRoutes) {
  if (offer.wire === fastWire) {
    MODELS[id] = { name: "Seedance 2.0 Fast", price: offer.price, min: 4, max: 15, seconds: 15, resolution: offer.resolution, media: [9, 0, 0], videoSeconds: 0 };
    continue;
  }
  const flash = offer.model.startsWith("sd25-flash-");
  MODELS[id] = {
    name: flash ? "Seedance 2.5 Flash" : "Seedance 2.5",
    price: offer.price, min: offer.wire === flashWire ? 4 : 5, max: 30, seconds: 5, resolution: offer.resolution,
    media: [10, 5, 5], maxAudioVideo: 10, maxMedia: 20, videoSeconds: 30,
  };
}

const SEEDANCE_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];
const videoConfig = configureModelTable("videos", Object.fromEntries(Object.entries(MODELS).map(([name, spec]) => [name, {
  ...Object.fromEntries(Object.entries(spec).filter(([key]) => key !== "price")), prices: name === fullModel ? fullPrices : { [spec.resolution]: spec.price },
  routes: name === fullModel ? [fullWire] : specialRoutes.get(name).map(offer => offer.wire), ratios: SEEDANCE_RATIOS,
}])), { kind: "videoModels", retire: true }, (spec, key) => {
  validateConfigVideoSpec(spec, key);
  validateConfigBounds(spec.min, spec.seconds, key + ".default", spec.max);
  validateConfigRates(spec.prices, key);
  if (!Object.hasOwn(spec.prices, spec.resolution) || Object.keys(spec.prices).some(r => !Object.hasOwn(resolutionHeights, r))) throw new Error("Invalid video resolutions: " + key);
  if (!Array.isArray(spec.routes) || !spec.routes.length || spec.routes.some(wire => typeof wire !== "string" || !wire.trim())) throw new Error("Missing upstream video routes: " + key);
  if (!Array.isArray(spec.ratios) || !spec.ratios.includes("16:9")) throw new Error("The default 16:9 aspect ratio is required: " + key);
});
for (const [name, spec] of Object.entries(videoConfig)) {
  if (spec.retired) delete MODELS[name];
  else MODELS[name] = spec;
}
export function listConfiguredModelRoutes() { return Object.fromEntries(Object.entries(MODELS).map(([name, spec]) => [name, spec.routes])); }
const requestsUsage = { type: "number", unit: "count", description: { en: "Video generation unit price", zh: "视频生成单价" }, unitLabel: { en: "video", zh: "条" } };
const modelDefaults = {};
for (const [id, spec] of Object.entries(MODELS)) {
  const [images, videos, audios] = spec.media;
  const limits = { maxima: spec.media, total: spec.maxMedia ?? (images + videos + audios), videoTotalSeconds: spec.videoSeconds };
  const combinations = audios && !spec.audioOnly ? [
    { ...limits, minima: [0, 0, 0], maxima: [images, videos, 0] },
    { ...limits, minima: [1, 0, 1] },
    { ...limits, minima: [0, 1, 1] },
  ] : [{ ...limits, minima: [0, 0, 0] }];
  const full = id === fullModel;
  const resolutions = Object.keys(spec.prices);
  const en = [spec.name.split(" · ")[0] + " video generation"];
  const zh = ["生成 " + spec.name.split(" · ")[0] + " 视频"];
  en.push("duration: " + spec.min + "–" + spec.max + " seconds, default " + spec.seconds);
  zh.push("duration：支持 " + spec.min + "–" + spec.max + " 秒，默认 " + spec.seconds + " 秒");
  en.push("resolution: options: " + resolutions.join(" / ") + ", default " + spec.resolution, "aspect_ratio: options: " + spec.ratios.join(" / ") + ", default 16:9");
  zh.push("resolution：可选 " + resolutions.join(" / ") + "，默认 " + spec.resolution, "aspect_ratio：可选 " + spec.ratios.join(" / ") + "，默认 16:9");
  en.push("images: up to " + images + " images");
  zh.push("images：最多 " + images + " 张参考图");
  if (videos) {
    en.push("videos: up to " + videos + " clips, " + spec.videoSeconds + " seconds combined");
    zh.push("videos：最多 " + videos + " 段参考视频，合计最长 " + spec.videoSeconds + " 秒");
    en.push("audios: up to " + audios + " clips, " + spec.videoSeconds + " seconds combined" + (spec.audioOnly ? "" : ", requires an image or video"));
    zh.push("audios：最多 " + audios + " 段参考音频，合计最长 " + spec.videoSeconds + " 秒" + (spec.audioOnly ? "" : "，须搭配图片或视频"));
  }
  if (spec.maxAudioVideo !== undefined) {
    en.push("reference video and audio clips: up to " + spec.maxAudioVideo + " combined");
    zh.push("参考音视频合计：最多 " + spec.maxAudioVideo + " 个");
  }
  if (spec.maxMedia !== undefined) {
    en.push("all reference media: up to " + spec.maxMedia + " files combined");
    zh.push("全部参考媒体合计：最多 " + spec.maxMedia + " 个");
  }
  en.push("documents: up to 4 TXT or MD files, 16 KiB each");
  zh.push("documents：最多 4 份 TXT 或 MD 文本，每份最多 16 KiB");
  const label = id === "sd25-flash-720p-per-video-2.3" ? "特惠低价" : specialRoutes.get(id)?.[0].label;
  modelDefaults[id] = {
    displayName: full ? "Seedance 2.5 满血版" : label ? seedanceTierName(spec.name, spec.resolution, label) : spec.name,
    vendor: "ByteDance", icon: "Doubao.Color",
    description: { en: en.join("; "), zh: zh.join("；") },
    tags: ["video", "image", ...(videos ? ["audio"] : []), "per_request", ...resolutions],
    billingExpr: resolutions.map((resolution, index) => {
      const tier = `tier("${resolution}", u("requests") * ${spec.prices[resolution]})`;
      return index === resolutions.length - 1 ? tier : `u("resolution") == "${resolution}" ? ${tier}`;
    }).join(" : "),
    videoSpecs: resolutions.map(resolution => ({ resolution, preferred: resolution === spec.resolution, combinations })),
  };
}

export const meta = {
  apiVersion: 1,
  key: "g7zy",
  name: "Video Specials",
  icon: "text:Video",
  version: offerBook.version,
  author: { name: "QuantumNous" },
  description: { en: "Seedance video generation", zh: "生成 Seedance 视频" },
  baseUrl: "https://transefr.api.g7zy.com",
  models: Object.keys(MODELS),
  modelDefaults,
  protocols: ["openai_video"],
  fetchMode: "per_task",
  requiredCapabilities: ["submit-no-retry@1"],
  usageSchema: { requests: requestsUsage },
  usageProfiles: Object.entries(MODELS).filter(([name, spec]) => name === fullModel || Object.keys(spec.prices).length > 1).map(([name, spec]) => ({
    models: [name], schema: { requests: requestsUsage, resolution: { enum: Object.keys(spec.prices), description: { en: "Output video resolution", zh: "输出视频分辨率" } } },
  })),
};

const FIELDS = new Set(["model", "prompt", "seconds", "duration", "size", "ratio", "aspect_ratio", "billing_mode", "face_privacy", "files", "images", "videos", "audios", "documents", "resolution", "resolution_name", "input_reference", "n"]);
const UPLOAD_FIELDS = ["files[]", "files", "input_reference"];

const MEDIA_EXTENSIONS = {
  image: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff", "avif", "heic"],
  video: ["mp4", "mov", "m4v", "webm", "mkv", "avi"],
  audio: ["mp3", "wav"],
  document: ["txt", "md"],
};

function referenceKind(name) {
  const extension = /\.([a-z0-9]+)$/i.exec((name || "").split(/[?#]/, 1)[0])?.[1]?.toLowerCase();
  for (const [kind, extensions] of Object.entries(MEDIA_EXTENSIONS)) {
    if (extensions.includes(extension)) return kind;
  }
  return "unknown";
}

function vendorReferences(req, spec, uploads) {
  const references = [];
  const counts = { image: 0, video: 0, audio: 0, document: 0, unknown: 0 };
  const fieldKinds = { videos: "video", audios: "audio", documents: "document" };
  for (const name of ["files", "images", "input_reference", ...Object.keys(fieldKinds)]) {
    const value = req[name];
    if (value === undefined) continue;
    const items = name === "input_reference" && !Array.isArray(value) ? [value] : value;
    if (!Array.isArray(items)) throw new Error(name + " must be an array");
    if (!items.length) continue;
    if (references.length && (req.files?.length || req.input_reference !== undefined && name === "input_reference")) throw new Error("use only one reference field with files or input_reference");
    if (items.length > 54) throw new Error("too many reference files");
    for (const item of items) {
      const ref = typeof item === "string" ? { url: item } : item;
      if (!ref || typeof ref !== "object" || Array.isArray(ref)) throw new Error("invalid reference file");
      if (ref.name !== undefined && (typeof ref.name !== "string" || !ref.name.trim() || /[/\\]/.test(ref.name))) throw new Error("invalid reference filename");
      const url = typeof ref.url === "string" ? ref.url : "";
      let kind = referenceKind(ref.name || url);
      if (kind === "unknown" && ref.name && url) kind = referenceKind(url);
      const expected = fieldKinds[name];
      if (expected && kind !== "unknown" && expected !== kind) throw new Error("unexpected reference type in " + name);
      // Legacy images[] accepts mixed vendor files. Do not guess the type of an
      // opaque upload id or extensionless URL; the vendor inspects those.
      counts[expected || kind]++;
      const filename = ref.name === undefined ? {} : { name: ref.name };
      if (ref.url !== undefined && typeof ref.url === "string" && /^https?:\/\/[^\s]+$/i.test(ref.url) && ref.data === undefined && ref.file_id === undefined) {
        references.push({ ...filename, url: ref.url });
      } else if (ref.name && typeof ref.data === "string" && ref.data.length && ref.url === undefined && ref.file_id === undefined) {
        references.push({ ...filename, data: ref.data });
      } else if (typeof ref.file_id === "string" && ref.file_id.trim() && ref.url === undefined && ref.data === undefined) {
        references.push({ file_id: ref.file_id });
      } else {
        throw new Error("each reference requires a URL, a filename with base64 data, or a file_id");
      }
    }
  }
  if (uploads.length && references.length) throw new Error("uploaded files cannot be combined with JSON references");
  for (const file of uploads) {
    if (!UPLOAD_FIELDS.includes(file.field)) throw new Error("unexpected upload field: " + file.field);
    let kind = referenceKind(file.filename);
    if (kind === "unknown") {
      const mimeType = (file.mimeType || "").trim().toLowerCase();
      if (mimeType.startsWith("video/")) kind = "video";
      else if (mimeType.startsWith("audio/")) kind = "audio";
    }
    counts[kind]++;
  }
  const audioVideoCount = counts.video + counts.audio;
  if (spec.maxAudioVideo !== undefined && audioVideoCount > spec.maxAudioVideo)
    throw new Error("Reference audio and video files are limited to " + spec.maxAudioVideo + " in total");
  // Opaque references still count toward the media limit; documents have their own cap.
  const mediaCount = references.length + uploads.length - counts.document;
  if (spec.maxMedia !== undefined && mediaCount > spec.maxMedia)
    throw new Error("Reference media files are limited to " + spec.maxMedia + " in total");
  const [images, videos, audios] = spec.media;
  if (counts.image > images || counts.video > videos || counts.audio > audios || counts.document > 4 ||
      references.length + uploads.length > images + videos + audios + 4)
    throw new Error("reference files exceed the model's supported types or counts");
  if (!spec.audioOnly && counts.audio && !counts.image && !counts.video && !counts.unknown)
    throw new Error("Audio references require an image or video");
  return references;
}

function vendorBody(ctx) {
  // Existing Flash channels may still map this model to the former wire ID.
  const mapped = ctx.upstreamModel || ctx.model;
  const selected = specialRoutes.has(ctx.model) && mapped === legacyFlashWire ? fullWire : mapped;
  const model = Object.hasOwn(MODELS, ctx.model) ? ctx.model : selected;
  const full = model === fullModel;
  if (/^sd2(?:5)?-.*-per-video-/.test(ctx.model || "") && model !== ctx.model) throw new Error("Model mapping is outside this video price tier");
  const members = MODELS[model]?.routes;
  const shared = Boolean(members);
  const offers = specialRoutes.get(model);
  const legacyAlias = selected === "seedance-2-5-special" && members?.some(wire => seedanceTemplates.includes(wire));
  if (shared && selected !== model && !legacyAlias && !members.includes(selected)) throw new Error("Model mapping is outside this video price tier");
  if (!Object.hasOwn(MODELS, model)) throw new Error("unsupported video model");
  const spec = MODELS[model];
  const req = ctx.requestBody;
  for (const field of Object.keys(req)) {
    if (!FIELDS.has(field)) throw new Error("unsupported video field: " + field);
  }
  if (typeof req.prompt !== "string" || !req.prompt.trim() || Array.from(req.prompt).length > 45000) throw new Error("prompt must contain 1 to 45000 characters");
  if (req.billing_mode !== undefined && req.billing_mode !== "per_video") throw new Error("this model requires per_video billing");
  if (req.n !== undefined && req.n !== 1 && req.n !== "1") throw new Error("a request generates one video");
  if (req.seconds !== undefined && req.duration !== undefined) throw new Error("use only one duration field");
  let seconds = req.seconds !== undefined ? req.seconds : req.duration;
  if (seconds === undefined) seconds = spec.seconds;
  // OpenAI video clients may send a string; the vendor JSON endpoint requires a number.
  if (typeof seconds === "string" && /^\d+$/.test(seconds)) seconds = Number(seconds);
  if (!Number.isInteger(seconds) || seconds < spec.min || seconds > spec.max) throw new Error("seconds must be an integer between " + spec.min + " and " + spec.max);
  const body = { model: members[0], prompt: req.prompt, seconds, billing_mode: "per_video" };
  let resolution;
  for (const field of ["resolution", "resolution_name"]) {
    if (req[field] === undefined) continue;
    const value = typeof req[field] === "string" ? req[field].toLowerCase() : "";
    if (!Object.hasOwn(spec.prices, value)) {
      throw new Error(full ? "Unsupported video resolution" : "this model outputs " + spec.resolution);
    }
    if (resolution !== undefined && value !== resolution) throw new Error("Conflicting video resolution fields");
    resolution = value;
  }
  const ratioFields = ["ratio", "aspect_ratio", "size"].filter((name) => req[name] !== undefined);
  if (!ratioFields.length) body.ratio = "16:9";
  if (ratioFields.length > 1) throw new Error("use only one aspect ratio or size field");
  if (ratioFields.length) {
    const field = ratioFields[0];
    const value = req[field];
    if (field === "size" && typeof value === "string" && /^[1-9]\d{0,4}x[1-9]\d{0,4}$/.test(value)) {
      const [width, height] = value.split("x").map(Number);
      const ratio = spec.ratios.find(item => {
        const [w, h] = item.split(":").map(Number);
        return width * h === height * w;
      });
      const shortSide = Math.min(width, height);
      const sizeResolution = Object.keys(spec.prices).find(item => resolutionHeights[item] === shortSide);
      if (!sizeResolution || !ratio || (resolution && resolution !== sizeResolution)) {
        throw new Error(full ? "Unsupported size or conflicting video resolution" : "Unsupported size for this " + spec.resolution + " video model");
      }
      resolution = sizeResolution;
      body.ratio = ratio;
    } else if (spec.ratios.includes(value)) body.ratio = value;
    else throw new Error("invalid aspect ratio or video size");
  }
  if (req.face_privacy !== undefined) {
    if (typeof req.face_privacy !== "boolean") throw new Error("face_privacy must be a boolean");
    body.face_privacy = req.face_privacy;
  }
  // Send the same resolution the billing hook reads, including the default.
  if (full || Object.keys(spec.prices).length > 1 || spec.resolution === "1080p") body.resolution = resolution ?? spec.resolution;
  const references = vendorReferences(req, spec, ctx.files || []);
  if (references.length) body.files = references;
  if (shared && members.includes(selected)) {
    body.model = selected;
  } else if (members.length > 1 && ctx.publicTaskId && (!offers || offers.some(offer => offer.template) || modelConfigBook.tables.videos?.[model])) {
    body.model = members[ctx.publicTaskId.charCodeAt(ctx.publicTaskId.length - 1) % members.length];
  }
  return body;
}

function videosURL(ctx) {
  const base = ctx.baseUrl.replace(/\/+$/, "");
  return base.endsWith("/v1") ? base + "/videos" : base + "/v1/videos";
}

export function buildSubmitRequest(ctx) {
  if (ctx.action === "remix" || ctx.originTaskId) throw new Error("This model does not support video remix");
  const body = vendorBody(ctx);
  if (!ctx.publicTaskId) throw new Error("missing public task id for idempotent submission");
  const headers = { Authorization: "Bearer " + ctx.apiKey, "Idempotency-Key": ctx.publicTaskId };
  const url = videosURL(ctx);
  if (!ctx.files?.length) return { url, method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body };
  const parts = Object.entries(body).map(([name, value]) => ({ name, value: String(value) }));
  for (const file of ctx.files) parts.push({ name: "files[]", fileRef: file.ref, filename: file.filename });
  return { url: url + "/with-references/" + encodeURIComponent(body.model), method: "POST", headers, bodyType: "multipart", parts };
}

// One accepted generation is billed per video regardless of its final duration.
export function extractUsage(ctx) {
  const model = MODELS[ctx.model] ? ctx.model : ctx.upstreamModel;
  if (model === fullModel || Object.keys(MODELS[model]?.prices ?? {}).length > 1) {
    return { requests: 1, resolution: vendorBody(ctx).resolution };
  }
  return { requests: 1 };
}

export function buildQueryRequest(ctx) {
  return { url: videosURL(ctx) + "/" + encodeURIComponent(ctx.taskId), method: "GET", headers: { Authorization: "Bearer " + ctx.apiKey } };
}

export function parseTaskResult(ctx, body) {
  if (!body || body.id !== ctx.taskId) return { status: "UNKNOWN", reason: "Video response does not identify the requested task" };
  switch (body.status) {
    case "queued": return { status: "QUEUED" };
    case "processing": return { status: "IN_PROGRESS" };
    case "completed": return { status: "SUCCESS", progress: "100%" };
    case "failed":
      if (body.error_code === "VIDEO_GENERATION_EXECUTION_FAILED" && typeof body.error_message === "string" &&
          body.error_message.trim().startsWith("审核被卡，请调整提示词、参考素材后重新提交")) {
        return {
          status: "FAILURE", errorCode: "content_policy_violation",
          reason: "Content was rejected by the upstream safety check. Change the prompt or reference media and try again.",
        };
      }
      if (body.error_code === "VIDEO_CANVAS_MEDIA_COUNT_LIMIT") {
        return { status: "FAILURE", errorCode: body.error_code, reason: "Video generation failed" };
      }
      return { status: "FAILURE", reason: "Video generation failed" };
    case "cancelled": return { status: "FAILURE", reason: "Video generation cancelled" };
    default: return { status: "UNKNOWN", reason: "Unrecognized video task status" };
  }
}

export function parseSubmitResponse(ctx, response) {
  const body = response.body;
  if (typeof body?.id !== "string" || !body.id.trim() || body.id === "." || body.id === "..") throw new Error("Invalid video task id");
  const result = { taskId: body.id, taskData: body };
  const parsed = parseTaskResult({ taskId: body.id }, body);
  if (parsed.status === "SUCCESS" || parsed.status === "FAILURE") result.immediate = parsed;
  return result;
}

export function listArtifacts(task) {
  return task.status === "SUCCESS" ? [{ key: "video", type: "video", mimeType: "video/mp4" }] : [];
}

export function buildContentRequest(ctx) {
  if (ctx.artifactKey !== "video") throw new Error("artifact_not_found");

  function downloadRequest(data) {
    if (!data || data.id !== ctx.upstreamTaskId || typeof data.download_url !== "string") return null;
    const url = data.download_url;
    const query = /^https:\/\/[^/?#@\s\\]+(?:\/[^?#\s\\]*)?\?([^#\s\\]+)(?:#[^\s\\]*)?$/i.exec(url)?.[1];
    if (!query) return null;
    const date = /(?:^|&)X-Amz-Date=(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z(?:&|$)/.exec(query);
    const lifetime = Number(/(?:^|&)X-Amz-Expires=(\d+)(?:&|$)/.exec(query)?.[1]);
    if (!date || !Number.isSafeInteger(lifetime) || lifetime <= 0) return null;
    const [, year, month, day, hour, minute, second] = date;
    const signedAt = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`) / 1000;
    const now = utils.unixNow();
    // Leave at least 30 seconds for the archive worker to start the signed GET.
    if (signedAt <= now && signedAt + lifetime > now + 30) return { url, method: "GET", credentialless: true };
    return null;
  }

  const data = ctx.data;
  const stored = downloadRequest(data);
  if (stored) return stored;

  const query = buildQueryRequest({ ...ctx, taskId: ctx.upstreamTaskId });
  let response;
  try {
    response = utils.fetch(query);
  } catch {
    // A failed refresh can still fall back to the stored content URL or /content.
  }
  if (response?.status >= 200 && response.status < 300 && response.body?.status === "completed") {
    const refreshed = downloadRequest(response.body);
    if (refreshed) return refreshed;
  }
  if (data?.id === ctx.upstreamTaskId && typeof data.content_url === "string" && /^https:\/\/[^\s]+$/i.test(data.content_url)) {
    return { url: data.content_url, method: ctx.clientRequest.method, credentialless: true };
  }
  return { ...query, url: query.url + "/content" };
}

export const protocols = {
  openai_video: {
    decodeRequest(ctx) {
      let req;
      const body = ctx.body;
      if (body?.kind === "json") {
        req = body.value;
        if (!req || typeof req !== "object" || Array.isArray(req)) throw new Error("JSON object required");
      } else if (body?.kind === "multipart") {
        req = {};
        for (const [name, values] of Object.entries(body.fields || {})) {
          if (!FIELDS.has(name)) throw new Error("unsupported video field: " + name);
          if (values.length !== 1) throw new Error(name + " must be provided once");
          let value = values[0];
          if (name === "face_privacy" && ["true", "false"].includes(value)) value = value === "true";
          req[name] = value;
        }
      } else throw new Error("JSON or multipart body required");
      const model = ctx.upstreamModel || ctx.model;
      if (Object.hasOwn(MODELS, ctx.model) || Object.hasOwn(MODELS, model)) vendorBody({ model: ctx.model, upstreamModel: model, requestBody: req, files: body.files });
      const inputReference = Array.isArray(req.input_reference) ? req.input_reference.length : req.input_reference;
      const hasReferences = body.files?.length || req.files?.length || req.images?.length || req.videos?.length || req.audios?.length || req.documents?.length || inputReference;
      return { kind: "submit", model: ctx.model, action: hasReferences ? "image_to_video" : "text_to_video", requestBody: req };
    },
    render(_ctx, task) {
      const data = task.data || {};
      const result = {};
      for (const key of ["seconds", "requested_seconds"]) {
        if (Number.isInteger(data[key])) result[key] = data[key];
      }
      if (task.status === "SUCCESS") result.content_url = "/v1/videos/" + encodeURIComponent(task.task_id) + "/content";
      if (task.status === "FAILURE") result.error = { code: "video_generation_failed", message: "Video generation failed" };
      return result;
    },
  },
};
