// Third-party media catalog: https://mjapi.top/api/pricing
const ratios = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];
// @include price-book.js
const seedanceTemplate = "Seedance2.5-飞机";
const seedanceFlash = "Seedance-2.5-flash-720p-满参按次";
const retiredSeedance = "sd25-all-resolutions-per-second";
const otherVideos = configureModelTable("videos", {
  "Magi-2-30s": { title: "Magi 2 · 1080p · 按次", min: 5, max: 30, media: [10, 5, 5], resolution: "1080p", perVideo: 3 },
}, { kind: "videoModels", retire: true, optional: ["wire", "secondPrices", "total"] }, (spec, key, previous) => {
  validateConfigVideoSpec(spec, key, previous);
  if (spec.secondPrices ? spec.perVideo !== undefined || spec.resolution || !Object.hasOwn(spec.secondPrices, "720p") : !Number.isFinite(spec.perVideo) || !spec.resolution) throw new Error("Invalid video price schedule: " + key);
});
// The gateway already prices the public gpt-image-2 by tokens. Keep the per-image offer on its own route.
const imageCatalog = configureModelTable("images", {
  "gpt-image-2-per-image-0.02": { wire: "gpt-image-2", price: 0.02 },
  "gpt-image-2.5": { wire: "gpt-image-2.5", price: 0.02 },
  "gpt-image-2.6": { wire: "gpt-image-2.6", price: 0.02 },
}, { kind: "imageModels", retire: true }, (spec, key) => {
  if (typeof spec.wire !== "string" || !spec.wire.trim()) throw new Error("Missing image wire model: " + key);
  validateConfigRates(spec.price, key);
});
const imageModels = Object.fromEntries(Object.entries(imageCatalog).filter(([, spec]) => !spec.retired).map(([model, spec]) => [model, spec.wire]));
const seedanceOffers = [
  seedanceOffer(seedanceTemplate, "720p", "sd25", 430, null, true),
  seedanceOffer(seedanceFlash, "720p", "sd25-flash", 350),
];
const knownWires = new Set([seedanceTemplate, seedanceFlash, ...Object.keys(imageModels), ...Object.values(imageModels),
  ...Object.keys(otherVideos), ...Object.values(otherVideos).map(spec => spec.wire).filter(Boolean)].map(name => name.toLowerCase()));
for (const { wire, resolution, template } of offerBook.changes) {
  if (!template) continue;
  if (![seedanceTemplate, "Seedance2.5-满血满参-无极"].includes(template) || resolution !== "720p" || knownWires.has(wire.toLowerCase()))
    throw new Error("Invalid upstream offer template");
  knownWires.add(wire.toLowerCase());
  seedanceOffers.push(seedanceOffer(wire, resolution, "sd25", null));
}
const videos = {};
for (const offer of seedanceOffers) {
  if (!offer.enabled) continue;
  const flash = offer.wire === seedanceFlash;
  const label = offer.model === "sd25-flash-720p-per-video-4" ? "标准版" : offer.label;
  const spec = videos[offer.model] ??= { title: seedanceTierName(flash ? "Seedance 2.5 Flash" : "Seedance 2.5", "720p", label), wires: [],
    min: 4, max: 30, media: flash ? [10, 5, 5] : [30, 0, 10], resolution: "720p", perVideo: offer.price };
  spec.wires.push(offer.wire);
}
Object.assign(videos, Object.fromEntries(Object.entries(otherVideos).filter(([, spec]) => !spec.retired)));
const images = Object.keys(imageModels);
const imageResolutions = ["1K", "2K", "4K"];
const imageSizesByRatio = {
  "1:1": ["1024x1024", "2048x2048", "3072x3072"],
  "4:3": ["1280x960", "1600x1200", "2560x1920"],
  "3:4": ["960x1280", "1200x1600", "1920x2560"],
  "16:9": ["1536x864", "2560x1440", "3840x2160"],
  "9:16": ["864x1536", "1440x2560", "2160x3840"],
  "3:1": ["1536x512", "3072x1024", "4608x1536"],
  "1:3": ["512x1536", "1024x3072", "1536x4608"],
};
const imageRatioBySize = { "1792x1024": "16:9", "1024x1792": "9:16" };
for (const [ratio, sizes] of Object.entries(imageSizesByRatio)) {
  for (const size of sizes) imageRatioBySize[size] = ratio;
}
const imageRatioOptions = Object.keys(imageSizesByRatio).join(" / ");
const maxImageOutputs = 2;
const maxImageReferences = 10;
const videoUnitPrice = { en: "Video generation unit price", zh: "视频生成单价" };
const resolutionLabel = { en: "Output video resolution", zh: "输出视频分辨率" };
const modelDefaults = {};
const usageProfiles = [];
for (const [model, spec] of Object.entries(videos)) {
  const resolutions = spec.resolution ? [spec.resolution] : Object.keys(spec.secondPrices);
  const preferred = spec.resolution || "720p";
  spec.total = spec.total || spec.media.reduce((sum, n) => sum + n, 0);
  const controls = { minSeconds: spec.min, maxSeconds: spec.max, defaultSeconds: spec.min, aspectRatios: ratios, defaultAspectRatio: "16:9" };
  const combinations = [{ minima: [0, 0, 0], maxima: spec.media, total: spec.total }];
  const defaults = {
    displayName: spec.title,
    ...(model === "Magi-2-30s" ? {} : { vendor: "ByteDance", icon: "Doubao.Color" }),
    tags: ["video", spec.secondPrices ? "per_second" : "per_request", ...resolutions],
    description: { en: "Video generation from a prompt with optional references", zh: "支持文生视频和参考素材" },
    videoSpecs: resolutions.map(resolution => ({ resolution, preferred: resolution === preferred, controls, combinations })),
  };
  let schema;
  if (spec.secondPrices) {
    schema = { seconds: { type: "number", unit: "second", description: videoUnitPrice }, resolution: { enum: resolutions, description: resolutionLabel } };
    defaults.billingExpr = resolutions.map((r, i) => (i === resolutions.length - 1 ? "" : `u("resolution") == "${r}" ? `) + `tier("${r}", u("seconds") * ${spec.secondPrices[r]})`).join(" : ");
  } else {
    schema = { requests: { type: "number", unit: "count", unitLabel: { en: "video", zh: "条" }, description: videoUnitPrice } };
    defaults.billingExpr = `tier("${preferred}", u("requests") * ${spec.perVideo})`;
  }
  usageProfiles.push({ models: [model], schema });
  modelDefaults[model] = defaults;
}
for (const model of images) {
  modelDefaults[model] = { displayName: imageModels[model], vendor: "OpenAI", icon: "OpenAI", tags: ["image", "per_image"],
    description: {
      en: `Generate images from a prompt or edit reference images; aspect_ratio: options: ${imageRatioOptions}, default 1:1; resolution: options: ${imageResolutions.join(" / ")}, default 1K; quality: options: auto / low / medium / high, default auto; n: 1–${maxImageOutputs} images, default 1; images: up to ${maxImageReferences} reference images`,
      zh: `支持文生图和参考图编辑，可选择画面比例、分辨率和画质；aspect_ratio：可选 ${imageRatioOptions}，默认 1:1；resolution：可选 ${imageResolutions.join(" / ")}，默认 1K；quality：可选 auto / low / medium / high，默认 auto；n：每次生成 1–${maxImageOutputs} 张图片，默认 1；images：最多 ${maxImageReferences} 张参考图`,
    }, billingExpr: `u("image_count") * ${imageCatalog[model].price}`,
    imageSpecs: imageResolutions.map(resolution => ({ resolution, minImages: 0, maxImages: maxImageReferences, maxOutputs: maxImageOutputs })) };
}
usageProfiles.push({ models: images, schema: { image_count: { type: "number", unit: "count", unitLabel: { en: "image", zh: "张" }, description: { en: "Image generation unit price", zh: "图片生成单价" } } } });
export function listConfiguredModelRoutes() {
  return { ...Object.fromEntries(Object.entries(videos).map(([name, spec]) => [name, spec.wires ?? [spec.wire ?? name]])),
    ...Object.fromEntries(Object.entries(imageModels).map(([name, wire]) => [name, [wire]])) };
}

export const meta = {
  apiVersion: 1, key: "mjapi", name: "MJAPI", baseUrl: "https://mjapi.top", website: "https://mjapi.top", version: offerBook.version, author: { name: "QuantumNous" },
  description: { en: "Video and image generation", zh: "视频与图像生成" }, fetchMode: "per_task", upstreams: ["vendor"],
  requiredCapabilities: ["submit-no-retry@1", "multipart-image-url@1"],
  protocols: [{ name: "openai_video", models: Object.keys(videos) }, { name: "openai_image", models: images }], models: Object.keys(modelDefaults), modelDefaults, usageProfiles,
};

// @include video-references.js

const videoFields = ["model", "prompt", "seconds", "duration", "resolution", "ratio", "aspect_ratio", "size", "n", "images", "videos", "audios", "input_reference", "references", "files"];
const imageFields = ["model", "prompt", "n", "size", "resolution", "aspect_ratio", "quality", "response_format", "image", "images"];

function selectedModel(ctx) {
  const model = Object.hasOwn(modelDefaults, ctx.model) ? ctx.model : ctx.upstreamModel;
  if (!Object.hasOwn(modelDefaults, model)) throw new Error("Unknown MJAPI model");
  if (ctx.upstreamModel && ctx.upstreamModel !== model && ctx.upstreamModel !== imageModels[model] && ctx.upstreamModel !== videos[model]?.wire &&
      !videos[model]?.wires?.includes(ctx.upstreamModel)) throw new Error("Model mapping is outside this price tier");
  return model;
}

function validateOrder(req, fields) {
  if (!req || typeof req !== "object" || Array.isArray(req)) throw new Error("Expected a request object");
  for (const field of Object.keys(req)) if (!fields.includes(field)) throw new Error("Unsupported request field: " + field);
  if (typeof req.prompt !== "string" || !req.prompt.trim()) throw new Error("A prompt is required");
}

function videoOrder(ctx, model) {
  const req = ctx.requestBody;
  const spec = videos[model];
  if (!spec) throw new Error("Expected a video model");
  validateOrder(req, videoFields);
  if (req.n !== undefined && req.n !== 1 && req.n !== "1") throw new Error("Each request generates one output");
  if (ctx.action === "remix" || ctx.originTaskId || ctx.originTasks?.length) throw new Error("Video remix is unsupported");
  if (ctx.files?.length) throw new Error("Supply video reference media as public URLs");
  let resolution = req.resolution?.toLowerCase();
  let ratio = oneField(req, ["ratio", "aspect_ratio"]);
  if (req.size !== undefined) {
    if (ratio !== undefined) throw new Error("Use either size or aspect_ratio");
    const dimensions = typeof req.size === "string" && /^(\d{1,4})x(\d{1,4})$/.exec(req.size);
    if (dimensions) {
      const width = Number(dimensions[1]), height = Number(dimensions[2]);
      const short = Math.min(width, height);
      const sizeResolution = short === 2160 ? "4k" : short + "p";
      if (resolution !== undefined && resolution !== sizeResolution) throw new Error("Size conflicts with resolution");
      resolution = sizeResolution;
      ratio = ratios.find(r => { const [w, h] = r.split(":").map(Number); return width * h === height * w; });
      if (!ratio) throw new Error("Unsupported video dimensions");
    } else ratio = req.size;
  }
  resolution = resolution === undefined ? spec.resolution || "720p" : resolution;
  if (!modelDefaults[model].videoSpecs.some(row => row.resolution === resolution)) throw new Error("Unsupported video resolution");
  if (ratio === undefined) ratio = "16:9";
  if (!ratios.includes(ratio)) throw new Error("Unsupported video aspect ratio");
  let duration = oneField(req, ["duration", "seconds"]);
  if (duration === undefined) duration = spec.min;
  if (typeof duration === "string" && /^\d+$/.test(duration)) duration = Number(duration);
  if (!Number.isSafeInteger(duration) || duration < spec.min || duration > spec.max) throw new Error("Unsupported video duration");
  const refs = videoReferences(req, spec);
  const taskID = ctx.publicTaskId;
  const wire = spec.wires?.includes(ctx.upstreamModel) ? ctx.upstreamModel :
    spec.wires?.[taskID ? taskID.charCodeAt(taskID.length - 1) % spec.wires.length : 0];
  const body = { model: wire || spec.wire || model, resolution, ratio, duration };
  body.prompt = req.prompt;
  for (const { type, item } of refs) (body["reference_" + type + "s"] ||= []).push(item.url);
  return { body, action: refs.length ? "reference_to_video" : "text_to_video" };
}

function imageOrder(ctx, model) {
  if (!images.includes(model)) throw new Error("Expected an image model");
  const req = ctx.requestBody;
  validateOrder(req, imageFields);
  const value = oneField(req, ["size", "resolution"]);
  const requested = value === undefined ? "1K" : value;
  if (typeof requested !== "string") throw new Error("Unsupported image size");
  const ratio = req.aspect_ratio;
  if (ratio !== undefined && (typeof ratio !== "string" || !Object.hasOwn(imageSizesByRatio, ratio))) throw new Error("Unsupported image aspect ratio");
  const tier = imageResolutions.indexOf(requested.toUpperCase());
  const size = tier < 0 ? requested : imageSizesByRatio[ratio ?? "1:1"][tier];
  if (!Object.hasOwn(imageRatioBySize, size)) throw new Error("Unsupported image size");
  if (ratio !== undefined && imageRatioBySize[size] !== ratio) throw new Error("Image size does not match aspect_ratio");
  const n = req.n === undefined ? 1 : (typeof req.n === "string" && /^[1-9]\d*$/.test(req.n) ? Number(req.n) : req.n);
  if (!Number.isSafeInteger(n) || n < 1 || n > maxImageOutputs) throw new Error(`n must be an integer from 1 to ${maxImageOutputs}`);
  const quality = req.quality === undefined ? "auto" : req.quality;
  if (!["auto", "low", "medium", "high"].includes(quality)) throw new Error("Unsupported image quality");
  if (req.response_format !== undefined && !["url", "b64_json"].includes(req.response_format)) throw new Error("Unsupported image response format");
  const references = oneField(req, ["image", "images"]);
  const urls = references === undefined ? [] : (Array.isArray(references) ? references : [references]);
  const files = ctx.files || [];
  if (urls.length + files.length > maxImageReferences) throw new Error(`At most ${maxImageReferences} reference images are supported`);
  if (urls.length && files.length) throw new Error("Use reference URLs or image files separately");
  const inputs = urls.map(item => ({ imageURL: mediaURL(item?.image_url ?? item) }));
  for (const file of files) {
    if (!["image", "images"].includes(file.field.replace(/\[\]$/, "")) || !file.ref || !["image/png", "image/jpeg", "image/webp"].includes(file.mimeType)) throw new Error("Unsupported image upload");
    inputs.push({ fileRef: file.ref });
  }
  if ((ctx.action === "edit" || ctx.operation === "edit") && !inputs.length) throw new Error("Image editing requires a reference image");
  const body = { model: imageModels[model], prompt: req.prompt, size, quality, n, response_format: "url" };
  return { body, inputs, action: inputs.length ? "edit" : "generate" };
}

function decodeOrder(ctx, image) {
  let request = ctx.body?.value;
  if (ctx.body?.kind === "multipart") {
    request = {};
    const fields = image ? imageFields : videoFields;
    for (const [key, values] of Object.entries(ctx.body.fields || {})) {
      if (!fields.includes(key) || values.length !== 1) throw new Error("Unsupported or repeated form field");
      request[key] = values[0];
    }
  } else if (ctx.body?.kind !== "json") throw new Error("Expected a JSON or multipart request");
  const model = selectedModel(ctx);
  const driver = { requestBody: request, files: ctx.body.files, operation: ctx.operation };
  const order = image ? imageOrder(driver, model) : videoOrder(driver, model);
  return { kind: "submit", model: ctx.model, action: order.action, requestBody: request };
}

// Preserve paired entries. Some providers return URL and base64 representations
// in separate entries; pair those by position so each image is delivered and billed once.
function imageOutput(body) {
  const entries = Array.isArray(body?.data) ? body.data : [body?.data];
  const outputs = [], urlOnly = [], base64Only = [];
  for (const entry of entries) {
    const output = {};
    const url = entry?.url;
    if (typeof url === "string") {
      if (/^https?:\/\/[^\s]+$/i.test(url)) {
        output.url = url;
      } else {
        // MJAPI can put the complete image in url even when response_format is url.
        const prefix = /^data:image\/(?:png|jpeg|webp|gif|avif);base64,/i.exec(url);
        if (prefix) {
          const encoded = url.slice(prefix[0].length);
          if (encoded.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) output.b64_json = encoded;
        }
      }
    }
    if (!output.b64_json && typeof entry?.b64_json === "string" && entry.b64_json.trim()) output.b64_json = entry.b64_json;
    if (!output.url && !output.b64_json) continue;
    if (typeof entry.revised_prompt === "string") output.revised_prompt = entry.revised_prompt;
    if (!output.url || !output.b64_json) {
      const counterpart = (output.url ? base64Only : urlOnly).shift();
      if (counterpart) {
        if (output.url) counterpart.url = output.url;
        else counterpart.b64_json = output.b64_json;
        if (!counterpart.revised_prompt && output.revised_prompt) counterpart.revised_prompt = output.revised_prompt;
        continue;
      }
      (output.url ? urlOnly : base64Only).push(output);
    }
    outputs.push(output);
  }
  return outputs;
}

export const protocols = {
  openai_video: {
    decodeRequest(ctx) { return decodeOrder(ctx, false); },
    render(_ctx, task) {
      if (task.status === "SUCCESS") return { content_url: "/v1/videos/" + encodeURIComponent(task.task_id) + "/content" };
      if (task.status === "FAILURE") return { error: { code: "video_generation_failed", message: "Video generation failed" } };
      return {};
    },
  },
  openai_image: {
    decodeRequest(ctx) { return decodeOrder(ctx, true); },
    render(_ctx, task) { return { data: imageOutput(task.data) }; },
  },
};

function endpoint(ctx, model, action) {
  const base = ctx.baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
  if (images.includes(model)) return base + (action === "edit" ? "/v1/images/edits" : "/v1/images/generations");
  return base + "/v1/videos";
}

export function buildSubmitRequest(ctx) {
  const model = selectedModel(ctx);
  if (!ctx.publicTaskId) throw new Error("Missing public task ID");
  const order = images.includes(model) ? imageOrder(ctx, model) : videoOrder(ctx, model);
  const url = endpoint(ctx, model, order.action);
  const headers = { Authorization: "Bearer " + ctx.apiKey, "Idempotency-Key": ctx.publicTaskId };
  if (order.action === "edit") {
    // MJAPI's generations endpoint can return an unrelated image even when it receives references.
    const parts = Object.entries(order.body).map(([name, value]) => ({ name, value }));
    const field = order.inputs.length === 1 ? "image" : "image[]";
    for (const input of order.inputs) parts.push({ name: field, ...input });
    return { method: "POST", url, headers, bodyType: "multipart", parts };
  }
  headers["Content-Type"] = "application/json";
  return { method: "POST", url, body: order.body, headers };
}

export function extractUsage(ctx) {
  const model = selectedModel(ctx);
  if (images.includes(model)) {
    return { image_count: imageOrder(ctx, model).body.n };
  }
  const { body } = videoOrder(ctx, model);
  return videos[model].perVideo ? { requests: 1 } : { seconds: body.duration, resolution: body.resolution };
}

function taskPath(id) {
  if (typeof id !== "string" || !id || id.trim() !== id || id === "." || id === ".." || /[\s/\\?#\x00-\x1f]/.test(id)) throw new Error("Invalid upstream task ID");
  return "/" + encodeURIComponent(id);
}

export function buildQueryRequest(ctx) {
  const model = [retiredSeedance, "sd25-720p-per-video-4"].includes(ctx.model) ? ctx.model : selectedModel(ctx);
  if (images.includes(model)) throw new Error("Image requests complete at submission");
  return { method: "GET", url: endpoint(ctx, model) + taskPath(ctx.taskId), headers: { Authorization: "Bearer " + ctx.apiKey } };
}

export function parseTaskResult(ctx, data) {
  if (!data?.id || data.id !== ctx.taskId) return { status: "UNKNOWN" };
  switch (data.status) {
    case "queued": case "pending": case "submitted": return { status: "QUEUED" };
    case "processing": case "running": case "in_progress": return { status: "IN_PROGRESS" };
    case "succeeded": case "completed": return { status: "SUCCESS", progress: "100%" };
    case "failed": case "cancelled": case "canceled": case "expired": {
      const result = { status: "FAILURE", reason: "Video generation failed" };
      const code = data.error?.code || data.error_code;
      if (typeof code === "string") result.errorCode = code;
      if (typeof data.error?.type === "string") result.errorType = data.error.type;
      return result;
    }
    default: return { status: "UNKNOWN" };
  }
}

export function parseSubmitResponse(ctx, response) {
  const data = response.body;
  if (images.includes(selectedModel(ctx))) {
    const output = imageOutput(data);
    return { taskId: ctx.publicTaskId, taskData: { data: output }, immediate: output.length ? { status: "SUCCESS", progress: "100%" } : { status: "FAILURE", reason: "No image was returned" } };
  }
  taskPath(data?.id);
  const parsed = parseTaskResult({ taskId: data.id }, data);
  const result = { taskId: data.id, taskData: data };
  if (parsed.status === "SUCCESS" || parsed.status === "FAILURE") result.immediate = parsed;
  return result;
}

function imageUsage(body) {
  const count = imageOutput(body).length;
  return count > 0 && count <= maxImageOutputs ? { image_count: count } : {};
}

export function extractUsageOnSubmit(ctx, body) {
  return images.includes(selectedModel(ctx)) ? imageUsage(body) : {};
}

export function extractUsageOnComplete(ctx, result, body) {
  if (result.status !== "SUCCESS") return {};
  if (ctx.model === "sd25-720p-per-video-4") return {};
  if (ctx.model === retiredSeedance) {
    if (ctx.taskId !== body?.id || parseTaskResult(ctx, body).status !== "SUCCESS" ||
        !Number.isSafeInteger(body.duration) || body.duration < 4 || body.duration > 30) return {};
    const resolution = typeof body.resolution === "string" ? body.resolution.toLowerCase() : "";
    return { seconds: body.duration, ...(["480p", "720p", "1080p", "4k"].includes(resolution) ? { resolution } : {}) };
  }
  const model = selectedModel(ctx);
  if (images.includes(model)) return imageUsage(body);
  if (ctx.taskId !== body?.id || parseTaskResult(ctx, body).status !== "SUCCESS") return {};
  const spec = videos[model];
  if (spec.secondPrices && Number.isSafeInteger(body.duration) && body.duration >= spec.min && body.duration <= spec.max) {
    const facts = { seconds: body.duration };
    if (typeof body.resolution === "string" && Object.hasOwn(spec.secondPrices, body.resolution.toLowerCase())) facts.resolution = body.resolution.toLowerCase();
    return facts;
  }
  return {};
}

export function listArtifacts(task) {
  return task.status === "SUCCESS" && (task.data?.content?.video_url || task.data?.video_url) ? [{ key: "video", type: "video", mimeType: "video/mp4" }] : [];
}

export function buildContentRequest(ctx) {
  if (ctx.artifactKey !== "video") throw new Error("artifact_not_found");
  const url = ctx.data?.content?.video_url || ctx.data?.video_url;
  if (typeof url !== "string" || !/^https?:\/\/[^\s]+$/i.test(url)) throw new Error("artifact_not_found");
  return { method: ctx.clientRequest.method, url, credentialless: true };
}
