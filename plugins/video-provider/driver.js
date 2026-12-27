// @include price-book.js

// Catalog costs are in fen. Like G7ZY, these retail expressions use this site's 1:1 CNY credit unit.
function retailPrice(resolution, spec) {
  if (spec.salePrices && Object.hasOwn(spec.salePrices, resolution)) return spec.salePrices[resolution];
  if (spec.offer) return spec.offer.price;
  const fen = spec.costs[resolution];
  // Work in tenths of a fen to retain rates such as 0.204 per second.
  const markup = Math.min(fen * 2, spec.perSecond ? 50 : 500);
  return (fen * 10 + markup) / 1000;
}

const unitPrice = { en: "Video generation unit price", zh: "视频生成单价" };
const resolutionLabel = { en: "Output video resolution", zh: "输出视频分辨率" };
// Publish and validate the common limits of each shared public model.
const poolTerms = configureModelTable("poolTerms", {
  "sd25-720p-per-video-4": { min: 5, total: 30, maxAudioVideo: 10, ratios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] },
}, { kind: "modelTerms" }, (spec, name) => {
  if (!Number.isSafeInteger(spec.min) || spec.min < 1 || spec.min > 3600 || !Number.isSafeInteger(spec.total) || spec.total < 0 || spec.total > 128 ||
      !Number.isSafeInteger(spec.maxAudioVideo) || spec.maxAudioVideo < 0 || spec.maxAudioVideo > 128 || !Array.isArray(spec.ratios) || !spec.ratios.includes("16:9"))
    throw new Error("Invalid shared model limits: " + name);
});
const routes = new Map();
const wireAliases = new Map();
const modelDefaults = {};
const usageProfiles = [];
// A new offer inherits a reviewed 720p request profile from this provider.
for (const { wire, resolution, template } of offerBook.changes) {
  if (!template) continue;
  if (Object.hasOwn(catalog, wire) || !Object.hasOwn(catalog, template) || offerBook.changes.some(change => change.wire === template && change.template)) throw new Error("Invalid upstream offer template");
  const spec = catalog[template];
  if (spec.family !== "sd25" || spec.perSecond || resolution !== "720p" || Object.keys(spec.costs).length !== 1) throw new Error("Incompatible upstream offer template");
  catalog[wire] = { ...spec, legacy: undefined };
}
for (const [wire, spec] of Object.entries(catalog)) {
  if (spec.retired) continue;
  const resolutions = Object.keys(spec.costs);
  const preferred = spec.defaultResolution || resolutions[0];
  let offer;
  if ((spec.family === "sd25" || spec.family === "sd2") && !spec.perSecond && resolutions.length === 1) {
    offer = seedanceOffer(wire, preferred, spec.series || spec.family, spec.costs[preferred], null, spec.family === "sd25");
    if (spec.legacy) offer.aliases.push(spec.legacy);
    if (!offer.enabled) continue;
    catalog[wire] = { ...spec, offer };
  }
  const title = spec.title || "Seedance 2.5";
  const quantity = spec.perSecond ? "seconds" : "requests";
  let name = wire;
  let displayName = `${title} · ${spec.perSecond ? "按秒" : "按次"}`;
  if (spec.legacy) wireAliases.set(spec.legacy, wire);
  if (offer) {
    name = offer.model;
    displayName = seedanceTierName(title, preferred, offer.label);
  } else if ((spec.family === "sd25" || spec.family === "sd2") && resolutions.length === 1) {
    const rate = retailPrice(preferred, catalog[wire]);
    name = `${spec.series || spec.family}-${preferred}-per-second-${rate}`;
  }
  if (spec.publicModel) { name = spec.publicModel; displayName = spec.title || name; }
  // Only the public ID is advertised. Additional vendor spellings are channel mapping targets.
  const members = routes.get(name);
  if (members) {
    const first = catalog[members[0]];
    if (spec.publicModel && (first.family !== spec.family || !!first.perSecond !== !!spec.perSecond ||
        JSON.stringify(Object.keys(first.costs)) !== JSON.stringify(resolutions) ||
        resolutions.some(res => retailPrice(res, first) !== retailPrice(res, catalog[wire]))))
      throw new Error("A model pool must share a billing unit and sale prices: " + name);
    members.push(wire);
    continue;
  }
  routes.set(name, [wire]);
  const tiers = resolutions.map((resolution, index) => {
    const price = retailPrice(resolution, catalog[wire]);
    const tier = `tier("${resolution}", u("${quantity}") * ${price})`;
    return index === resolutions.length - 1 ? tier : `u("resolution") == "${resolution}" ? ${tier}`;
  });
  const usage = { [quantity]: { type: "number", unit: spec.perSecond ? "second" : "count", description: unitPrice } };
  if (!spec.perSecond) usage.requests.unitLabel = { en: "video", zh: "条" };
  if (resolutions.length > 1) usage.resolution = { enum: resolutions, description: resolutionLabel };
  usageProfiles.push({ models: [name], schema: usage });
  const allowed = { ...spec, ...poolTerms[name] };
  const controls = {
    aspectRatios: allowed.ratios, defaultAspectRatio: "16:9", minSeconds: allowed.min, maxSeconds: allowed.max,
    defaultSeconds: name !== wire ? 5 : spec.defaultSeconds || 5,
    ...(spec.frames ? { frameInputs: spec.frames } : {}),
    ...(allowed.maxAudioVideo ? { maxAudioVideo: allowed.maxAudioVideo } : {}),
    ...(spec.minClipSeconds ? { minClipSeconds: spec.minClipSeconds, maxClipTotalSeconds: spec.maxClipTotalSeconds } : {}),
    ...(allowed.min < spec.fullReferenceMinSeconds ? { fullReferenceMinSeconds: spec.fullReferenceMinSeconds, shortMaxImages: spec.shortMaxImages } : {}),
  };
  modelDefaults[name] = {
    displayName,
    vendor: spec.family === "kling" ? "Kling" : "ByteDance",
    icon: spec.family === "kling" ? "Kling.Color" : "Doubao.Color",
    description: { en: `${title} video generation at ${resolutions.join(" or ")}`, zh: `${title} 视频生成，支持 ${resolutions.join("、")}` },
    tags: ["video", spec.perSecond ? "per_second" : "per_request", ...resolutions],
    billingExpr: tiers.join(" : "),
    videoSpecs: resolutions.map(resolution => ({ resolution, preferred: resolution === preferred, controls, combinations: [{
      minima: [0, 0, 0], maxima: spec.media, total: allowed.total, ...(spec.videoSeconds ? { videoTotalSeconds: spec.videoSeconds } : {}),
    }] })),
  };
}
export function listConfiguredModelRoutes() { return Object.fromEntries(routes); }

export const meta = {
  apiVersion: 1, ...provider, version: offerBook.version, author: { name: "QuantumNous" }, website: provider.baseUrl,
  description: { en: "Video generation", zh: "视频生成" }, fetchMode: "per_task", protocols: ["openai_video"],
  requiredCapabilities: ["submit-no-retry@1"], models: Object.keys(modelDefaults), modelDefaults, usageProfiles,
};

// @include video-references.js

const videoFields = new Set(["model", "prompt", "seconds", "duration", "resolution", "ratio", "aspect_ratio", "size", "n",
  "images", "videos", "audios", "files", "references", "input_reference", "start_image", "end_image", "first_frame", "last_frame"]);

function videoOrder(ctx, uploadFiles = false) {
  const selected = ctx.upstreamModel || ctx.model;
  const name = routes.has(ctx.model) ? ctx.model : selected;
  const members = routes.get(name);
  if (!members) throw new Error("Model mapping is outside this video price tier");
  let wire;
  if (selected === name) {
    // The host task ID is stable across hook calls. Spread unpinned orders over equivalent offers.
    const id = ctx.publicTaskId;
    wire = members[id && members.length > 1 ? id.charCodeAt(id.length - 1) % members.length : 0];
  } else {
    wire = wireAliases.get(selected) || selected;
    if (!members.includes(wire)) throw new Error("Model mapping is outside this video price tier");
  }
  const pool = name !== members[0];
  const spec = poolTerms[name] ? { ...catalog[wire], ...poolTerms[name] } : catalog[wire];
  const req = ctx.requestBody;
  if (!req || typeof req !== "object" || Array.isArray(req)) throw new Error("Video request must be an object");
  for (const field of Object.keys(req)) {
    if (!videoFields.has(field)) throw new Error("Unsupported video field: " + field);
  }
  if (ctx.action === "remix" || ctx.originTaskId || ctx.originTasks?.length) throw new Error("This model does not support remix");
  if (typeof req.prompt !== "string" || !req.prompt.trim()) throw new Error("Video prompt is required");
  if (req.n !== undefined && req.n !== 1 && req.n !== "1") throw new Error("Each request generates one video");
  const res = req.resolution === undefined ? spec.defaultResolution || Object.keys(spec.costs)[0] : req.resolution;
  let resolution = typeof res === "string" ? res.toLowerCase() : "";
  let ratio = oneField(req, ["ratio", "aspect_ratio"]);
  if (req.size !== undefined) {
    if (ratio !== undefined) throw new Error("Use either size or aspect_ratio");
    const pixels = typeof req.size === "string" && /^(\d{1,4})x(\d{1,4})$/.exec(req.size);
    if (pixels) {
      const width = Number(pixels[1]), height = Number(pixels[2]);
      const fromSize = Math.min(width, height) + "p";
      if (req.resolution !== undefined && resolution !== fromSize) throw new Error("size conflicts with resolution");
      resolution = fromSize;
      ratio = spec.ratios.find(value => {
        const [w, h] = value.split(":").map(Number);
        return width * h === height * w;
      });
      if (!ratio) throw new Error("Unsupported video size");
    } else ratio = req.size;
  }
  if (!Object.hasOwn(spec.costs, resolution)) throw new Error("Unsupported output video resolution");
  if (ratio === undefined && pool) ratio = "16:9";
  if (ratio !== undefined && !spec.ratios.includes(ratio)) throw new Error("Unsupported aspect ratio");
  const body = { model: wire, prompt: req.prompt, resolution };
  let seconds = oneField(req, ["seconds", "duration"]);
  if (seconds === undefined && spec.min !== undefined) seconds = pool ? 5 : spec.defaultSeconds || 5;
  if (seconds !== undefined) {
    if (typeof seconds === "string" && /^\d+$/.test(seconds)) seconds = Number(seconds);
    if (!Number.isSafeInteger(seconds) || seconds < (spec.min || 1) || seconds > (spec.max || 3600)) throw new Error("Unsupported video duration");
    body.seconds = seconds;
  }
  if (ratio !== undefined) body[ratioField] = ratio;
  if (!spec.frames && ["first_frame", "last_frame", "start_image", "end_image"].some(key => req[key] !== undefined)) throw new Error("This model does not support frame inputs");
  const action = addProviderMedia(body, req, spec, ctx, uploadFiles);
  // Per-video prices count one order. Per-second prices here use the requested output duration.
  // A poll's processing time, quota or progress is never a delivered-duration measurement.
  const usage = spec.perSecond ? { seconds } : { requests: 1 };
  if (Object.keys(spec.costs).length > 1) usage.resolution = resolution;
  return { body, usage, action };
}

export const protocols = {
  openai_video: {
    decodeRequest(ctx) {
      let request = ctx.body?.value;
      if (ctx.body?.kind === "multipart") {
        request = {};
        for (const [key, values] of Object.entries(ctx.body.fields || {})) {
          if (!videoFields.has(key) || values.length !== 1) throw new Error("Unsupported or repeated video form field");
          request[key] = values[0];
        }
      } else if (ctx.body?.kind !== "json") throw new Error("Expected a JSON or multipart video request");
      const { action } = videoOrder({ model: ctx.model, upstreamModel: ctx.upstreamModel, requestBody: request, files: ctx.body.files });
      return { kind: "submit", model: ctx.model, action, requestBody: request };
    },
    render(_ctx, task) {
      if (task.status === "SUCCESS") return { content_url: "/v1/videos/" + encodeURIComponent(task.task_id) + "/content" };
      if (task.status === "FAILURE") return { error: { code: "video_generation_failed", message: "Video generation failed" } };
      return {};
    },
  },
};

function v1Endpoint(ctx, resource) {
  const base = ctx.baseUrl.replace(/\/+$/, "");
  return (base.endsWith("/v1") ? base : base + "/v1") + "/" + resource;
}

export function buildSubmitRequest(ctx) {
  if (!ctx.publicTaskId) throw new Error("Missing public task ID");
  const { body } = videoOrder(ctx, true);
  return { method: "POST", url: v1Endpoint(ctx, "videos"), headers: { Authorization: "Bearer " + ctx.apiKey,
    "Idempotency-Key": ctx.publicTaskId, "Content-Type": "application/json" }, body };
}

export function extractUsage(ctx) {
  return videoOrder(ctx).usage;
}

function taskPath(id) {
  if (typeof id !== "string" || !id.trim() || id !== id.trim() || id === "." || id === ".." || /[\x00-\x1f/\\?#]/.test(id)) throw new Error("Invalid upstream video task ID");
  return "/" + encodeURIComponent(id);
}

export function buildQueryRequest(ctx) {
  return { method: "GET", url: v1Endpoint(ctx, "videos") + taskPath(ctx.taskId), headers: { Authorization: "Bearer " + ctx.apiKey } };
}

export function parseTaskResult(ctx, data) {
  if (!data || data.id !== ctx.taskId) return { status: "UNKNOWN" };
  switch (data.status) {
    case "queued": return { status: "QUEUED" };
    case "processing": case "in_progress": return { status: "IN_PROGRESS" };
    case "completed": return { status: "SUCCESS", progress: "100%" };
    case "failed": case "cancelled": {
      const result = { status: "FAILURE", reason: "Video generation failed" };
      const code = data.error?.code || data.error_code;
      if (typeof code === "string") result.errorCode = code;
      if (typeof data.error?.type === "string") result.errorType = data.error.type;
      return result;
    }
    default: return { status: "UNKNOWN" };
  }
}

export function parseSubmitResponse(_ctx, response) {
  const data = response.body;
  taskPath(data?.id);
  const parsed = parseTaskResult({ taskId: data.id }, data);
  const result = { taskId: data.id, taskData: data };
  if (parsed.status === "SUCCESS" || parsed.status === "FAILURE") result.immediate = parsed;
  return result;
}

export function listArtifacts(task) {
  return task.status === "SUCCESS" ? [{ key: "video", type: "video", mimeType: "video/mp4" }] : [];
}

export function buildContentRequest(ctx) {
  if (ctx.artifactKey !== "video") throw new Error("artifact_not_found");
  return { method: ctx.clientRequest.method, url: v1Endpoint(ctx, "videos") + taskPath(ctx.upstreamTaskId) + "/content", headers: { Authorization: "Bearer " + ctx.apiKey } };
}
