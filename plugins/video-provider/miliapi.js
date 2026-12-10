// Public default-group catalog and video input guide: https://miliapi.com/api/pricing and /docs.
const provider = { key: "miliapi", name: "米粒 API", baseUrl: "https://miliapi.com" };
const ratioField = "ratio";
const seedance = { family: "sd25", min: 4, max: 30, defaultSeconds: 30, minClipSeconds: 2, maxClipTotalSeconds: 30, fullReferenceMinSeconds: 5, shortMaxImages: 9, media: [30, 10, 10], total: 30, ratios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "auto"], videoSeconds: 30 };
const kling = { family: "kling", perSecond: true, min: 3, max: 30, media: [10, 5, 0], total: 15, ratios: ["16:9", "9:16", "1:1", "21:9"] };
const catalog = configureModelTable("routes", {
  "BD Seedance2.5": { ...seedance, legacy: "bd-seedance2.5", costs: { "720p": 500 } },
  "nv-kling4.0": { ...kling, title: "Kling 4.0", defaultResolution: "1080p", costs: { "720p": 25, "1080p": 35 }, frames: 2 },
  "nv-kling4.0-flash": { ...kling, title: "Kling 4.0 Flash", max: 20, costs: { "720p": 17 }, frames: 1 },
}, { kind: "videoRoutes", retire: true, optional: ["publicModel", "salePrices", "perSecond", "title", "defaultResolution", "defaultSeconds"] }, validateConfigVideoSpec);

function addProviderMedia(body, req, spec, ctx) {
  if (spec.family === "kling") {
    if (ctx.files?.length) throw new Error("Supply Kling reference media as URLs");
    const first = oneField(req, ["input_reference", "start_image", "first_frame"]);
    const last = oneField(req, ["end_image", "last_frame"]);
    if (first !== undefined || last !== undefined) {
      if (first === undefined || (last !== undefined && spec.frames < 2)) throw new Error("Unsupported frame combination");
      if (["images", "videos", "audios", "files", "references"].some(key => req[key] !== undefined)) throw new Error("Use frame or reference mode separately");
      body.start_image = mediaURL(first);
      if (last !== undefined) body.end_image = mediaURL(last);
      return "first_tail_to_video";
    }
    const references = videoReferences(req, spec);
    const ids = new Set();
    for (const { type, item } of references) {
      const url = mediaURL(item);
      const key = type === "image" ? "images" : "videos";
      let reference = url;
      if (item.id !== undefined) {
        if (typeof item.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(item.id) || ids.has(item.id)) throw new Error("Invalid or duplicate Kling reference ID");
        ids.add(item.id);
        reference = { url, id: item.id };
      }
      (body[key] ??= []).push(reference);
    }
    return references.length ? "reference_to_video" : "text_to_video";
  }
  const refs = videoReferences(req, spec, ctx.files);
  if (body.seconds < spec.fullReferenceMinSeconds && (refs.length > spec.shortMaxImages || refs.some(ref => ref.type !== "image"))) throw new Error("This reference combination requires at least 5 seconds");
  let referenceSeconds = 0;
  const files = [];
  for (const { type, item, upload } of refs) {
    if (upload) {
      if (type !== "image") throw new Error("Supply audio and video as URLs with their actual durations");
      files.push({ name: upload.filename, data: { __fileRef: upload.ref, encoding: "base64" } });
      continue;
    }
    const file = { url: mediaURL(item) };
    if (item.name !== undefined) {
      if (typeof item.name !== "string" || !item.name.trim() || /[\\/\x00-\x1f]/.test(item.name)) throw new Error("Invalid reference filename");
      file.name = item.name;
    }
    const kind = fileKind(file.name || file.url);
    if (kind !== type) throw new Error("Use a matching file extension or supply the reference filename");
    if (type !== "image") {
      if (!Number.isFinite(item.seconds) || item.seconds < spec.minClipSeconds || item.seconds > spec.maxClipTotalSeconds) throw new Error("Supply the reference audio or video duration in seconds (2–30)");
      referenceSeconds += item.seconds;
      file.seconds = item.seconds;
    }
    files.push(file);
  }
  if (referenceSeconds > spec.maxClipTotalSeconds) throw new Error("Reference audio and video duration exceeds 30 seconds in total");
  if (files.length) body.files = files;
  return files.length ? "reference_to_video" : "text_to_video";
}
