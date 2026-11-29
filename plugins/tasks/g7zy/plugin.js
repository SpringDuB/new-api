// The video catalog returned by GET /v1/models for the integration key.
// Every listed model offers per-video billing. Retail prices are set by the gateway.
const MODELS = {
  "fh-magi2": { name: "Magi 2 FH", min: 4, max: 30, seconds: 5, resolution: "1080p", media: [9, 3, 3], videoSeconds: 30 },
  "vm-magi2": { name: "Magi 2", min: 4, max: 12, seconds: 5, resolution: "1080p", media: [10, 3, 3], videoSeconds: 90 },
  "seedance_v2.0_fast": { name: "dd 2.0 快速", min: 4, max: 15, seconds: 15, resolution: "720p", media: [9, 0, 0], videoSeconds: 0 },
  "seedance_v2.5": { name: "dd 2.5", min: 4, max: 30, seconds: 30, resolution: "720p", media: [30, 10, 10], videoSeconds: 30 },
  "seedance_v2.5_full": { name: "dd 2.5 满参", min: 5, max: 30, seconds: 30, resolution: "720p", media: [30, 10, 10], videoSeconds: 30 },
};

const modelDefaults = {};
for (const [id, spec] of Object.entries(MODELS)) {
  const [images, videos, audios] = spec.media;
  const limits = { maxima: spec.media, total: images + videos + audios, videoTotalSeconds: spec.videoSeconds };
  // Magi accepts audio only alongside an image or video.
  const combinations = id.endsWith("magi2") ? [
    { ...limits, minima: [0, 0, 0], maxima: [images, videos, 0] },
    { ...limits, minima: [1, 0, 1] },
    { ...limits, minima: [0, 1, 1] },
  ] : [{ ...limits, minima: [0, 0, 0] }];
  modelDefaults[id] = { displayName: spec.name, videoSpecs: [{ resolution: spec.resolution, combinations }] };
}

export const meta = {
  apiVersion: 1,
  key: "g7zy",
  name: "见微灵矩",
  icon: "text:见微",
  version: "1.0.0",
  author: { name: "QuantumNous" },
  description: { en: "Seedance and Magi video generation through Jianwei Lingju", zh: "通过见微灵矩生成 Seedance 和 Magi 视频" },
  website: "https://transefr.api.g7zy.com/docs/videos",
  baseUrl: "https://transefr.api.g7zy.com",
  models: Object.keys(MODELS),
  modelDefaults,
  protocols: ["openai_video"],
  fetchMode: "per_task",
  requiredCapabilities: ["submit-no-retry@1"],
  usageSchema: {
    requests: { type: "number", unit: "count", description: { en: "Video generation unit price per video", zh: "视频生成按条单价" } },
  },
};

const RATIOS = ["auto", "1:1", "3:4", "4:3", "9:16", "16:9", "21:9"];
const FIELDS = new Set(["model", "prompt", "seconds", "duration", "size", "ratio", "aspect_ratio", "billing_mode", "max_cost", "face_privacy", "files", "images", "input_reference", "n"]);
const UPLOAD_FIELDS = ["files[]", "files", "input_reference"];

function vendorReferences(req) {
  const references = [];
  for (const name of ["files", "images", "input_reference"]) {
    const value = req[name];
    if (value === undefined) continue;
    const items = name === "input_reference" && !Array.isArray(value) ? [value] : value;
    if (!Array.isArray(items)) throw new Error(name + " must be an array");
    if (!items.length) continue;
    if (references.length) throw new Error("use only one reference field");
    if (items.length > 54) throw new Error("too many reference files");
    for (const item of items) {
      const ref = typeof item === "string" ? { url: item } : item;
      if (!ref || typeof ref !== "object" || Array.isArray(ref)) throw new Error("invalid reference file");
      if (ref.name !== undefined && (typeof ref.name !== "string" || !ref.name.trim() || /[/\\]/.test(ref.name))) throw new Error("invalid reference filename");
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
  return references;
}

function vendorBody(ctx) {
  const model = ctx.upstreamModel || ctx.model;
  if (!Object.hasOwn(MODELS, model)) throw new Error("unsupported G7ZY video model");
  const spec = MODELS[model];
  const req = ctx.requestBody;
  for (const field of Object.keys(req)) {
    if (!FIELDS.has(field)) throw new Error("unsupported G7ZY video field: " + field);
  }
  if (typeof req.prompt !== "string" || !req.prompt.trim() || Array.from(req.prompt).length > 45000) throw new Error("prompt must contain 1 to 45000 characters");
  if (req.billing_mode !== undefined && req.billing_mode !== "per_video") throw new Error("this model requires per_video billing");
  if (req.n !== undefined && req.n !== 1 && req.n !== "1") throw new Error("a request generates one video");
  if (req.seconds !== undefined && req.duration !== undefined) throw new Error("use only one duration field");
  let seconds = req.seconds !== undefined ? req.seconds : req.duration !== undefined ? req.duration : spec.seconds;
  // OpenAI video clients may send a string; the vendor JSON endpoint requires a number.
  if (typeof seconds === "string" && /^\d+$/.test(seconds)) seconds = Number(seconds);
  if (!Number.isInteger(seconds) || seconds < spec.min || seconds > spec.max) throw new Error("seconds must be an integer between " + spec.min + " and " + spec.max);
  const body = { model, prompt: req.prompt, seconds, billing_mode: "per_video" };
  const ratioFields = ["ratio", "aspect_ratio", "size"].filter((name) => req[name] !== undefined);
  if (ratioFields.length > 1) throw new Error("use only one aspect ratio or size field");
  if (ratioFields.length) {
    const field = ratioFields[0];
    const value = req[field];
    if (RATIOS.includes(value)) body.ratio = value;
    else if (field === "size" && typeof value === "string" && /^[1-9]\d*x[1-9]\d*$/.test(value)) body.size = value;
    else throw new Error("invalid aspect ratio or video size");
  }
  if (req.face_privacy !== undefined) {
    if (typeof req.face_privacy !== "boolean") throw new Error("face_privacy must be a boolean");
    body.face_privacy = req.face_privacy;
  }
  if (req.max_cost !== undefined) {
    if (!Number.isFinite(req.max_cost) || req.max_cost < 0) throw new Error("max_cost must be a non-negative number");
    body.max_cost = req.max_cost;
  }
  const refs = vendorReferences(req);
  const uploads = ctx.files || [];
  if (uploads.length && refs.length) throw new Error("uploaded files cannot be combined with JSON references");
  // Up to four extra text documents. Upstream identifies the actual media type
  // and validates its model-specific count, size and combined duration.
  const [images, videos, audios] = spec.media;
  if (uploads.length + refs.length > images + videos + audios + 4) throw new Error("too many reference files for this model");
  for (const file of uploads) {
    if (!UPLOAD_FIELDS.includes(file.field)) throw new Error("unexpected upload field: " + file.field);
  }
  if (refs.length) body.files = refs;
  return body;
}

function videosURL(ctx) {
  const base = ctx.baseUrl.replace(/\/+$/, "");
  return base.endsWith("/v1") ? base + "/videos" : base + "/v1/videos";
}

export function buildSubmitRequest(ctx) {
  if (ctx.action === "remix" || ctx.originTaskId) throw new Error("G7ZY does not support video remix");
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
export function extractUsage() {
  return { requests: 1 };
}

export function buildQueryRequest(ctx) {
  return { url: videosURL(ctx) + "/" + encodeURIComponent(ctx.taskId), method: "GET", headers: { Authorization: "Bearer " + ctx.apiKey } };
}

export function parseTaskResult(ctx, body) {
  if (!body || body.id !== ctx.taskId) return { status: "UNKNOWN", reason: "G7ZY response does not identify the requested task" };
  switch (body.status) {
    case "queued": return { status: "QUEUED" };
    case "processing": return { status: "IN_PROGRESS" };
    case "completed": return { status: "SUCCESS", progress: "100%" };
    case "failed":
    case "cancelled": return { status: "FAILURE", reason: body.error_message || body.error_code || "G7ZY task " + body.status };
    default: return { status: "UNKNOWN", reason: "Unrecognized G7ZY task status" };
  }
}

export function parseSubmitResponse(ctx, response) {
  const body = response.body;
  if (typeof body?.id !== "string" || !body.id.trim() || body.id === "." || body.id === "..") throw new Error("G7ZY did not return a valid task id");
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
  // content_url remains valid during retention, unlike the short-lived download_url.
  const data = ctx.data;
  if (data?.id === ctx.upstreamTaskId && typeof data.content_url === "string" && /^https:\/\/[^\s]+$/i.test(data.content_url)) {
    return { url: data.content_url, method: ctx.clientRequest.method, credentialless: true };
  }
  const query = buildQueryRequest({ ...ctx, taskId: ctx.upstreamTaskId });
  return { ...query, url: query.url + "/content", method: "GET" };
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
          if (!FIELDS.has(name)) throw new Error("unsupported G7ZY video field: " + name);
          if (values.length !== 1) throw new Error(name + " must be provided once");
          let value = values[0];
          if (name === "max_cost" && /^\d+(\.\d+)?$/.test(value)) value = Number(value);
          if (name === "face_privacy" && ["true", "false"].includes(value)) value = value === "true";
          req[name] = value;
        }
      } else throw new Error("JSON or multipart body required");
      const model = ctx.upstreamModel || ctx.model;
      if (Object.hasOwn(MODELS, model)) vendorBody({ model, requestBody: req, files: body.files });
      const inputReference = Array.isArray(req.input_reference) ? req.input_reference.length : req.input_reference;
      const hasReferences = body.files?.length || req.files?.length || req.images?.length || inputReference;
      return { kind: "submit", model: ctx.model, action: hasReferences ? "image_to_video" : "text_to_video", requestBody: req };
    },
    render(_ctx, task) {
      const data = task.data || {};
      const result = {};
      for (const key of ["seconds", "requested_seconds"]) {
        if (Number.isInteger(data[key])) result[key] = data[key];
      }
      if (task.status === "SUCCESS") result.content_url = "/v1/videos/" + encodeURIComponent(task.task_id) + "/content";
      if (task.status === "FAILURE") result.error = { code: data.error_code || "video_generation_failed", message: task.fail_reason || data.error_message || "Video generation failed" };
      return result;
    },
  },
};
