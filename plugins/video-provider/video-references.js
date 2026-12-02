function oneField(req, names) {
  const present = names.filter(name => req[name] !== undefined);
  if (present.length > 1) throw new Error("Use only one of " + names.join(", "));
  return present.length ? req[present[0]] : undefined;
}

function mediaURL(item) {
  const url = typeof item === "string" ? item : item?.url;
  if (typeof url !== "string" || !/^https?:\/\/[^\s/@?#\\]+(?:[/?][^\s#\\]*)?$/i.test(url)) throw new Error("Use a direct HTTP(S) reference URL");
  return url;
}

function fileKind(name) {
  if (typeof name !== "string") return "";
  const ext = /\.([a-z0-9]+)$/i.exec(name.split(/[?#]/, 1)[0])?.[1]?.toLowerCase();
  if (["png", "jpg", "jpeg", "webp", "avif", "heic", "gif", "bmp", "tif", "tiff"].includes(ext)) return "image";
  if (["mp4", "mov", "m4v", "webm", "mkv", "avi"].includes(ext)) return "video";
  if (["mp3", "wav"].includes(ext)) return "audio";
  return "";
}

// Public reference arrays share the same shape across channels. Each vendor builds its own wire representation.
function videoReferences(req, spec, uploads = []) {
  const groups = ["image", "video", "audio"];
  const counts = [0, 0, 0];
  const refs = [];
  const native = oneField(req, ["references", "files"]);
  if (native !== undefined && ["images", "videos", "audios", "input_reference"].some(key => req[key] !== undefined)) {
    throw new Error("Use either typed reference arrays or one reference list");
  }
  if (req.images !== undefined && req.input_reference !== undefined) throw new Error("Use either images or input_reference");
  for (const field of ["files", "references", "images", "videos", "audios", "input_reference"]) {
    let list = req[field];
    if (list === undefined) continue;
    if (field === "input_reference" && !Array.isArray(list)) list = [list];
    if (!Array.isArray(list) || list.length > spec.total - refs.length) throw new Error("Invalid reference list or total count");
    for (const entry of list) {
      const item = typeof entry === "string" ? { url: entry } : entry;
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid reference");
      let type = field.slice(0, -1);
      if (field === "input_reference") type = "image";
      if (field === "files" || field === "references") type = item.type || fileKind(item.name || item.url || item.source);
      if (item.type !== undefined && item.type !== type) throw new Error("Reference type conflicts with its field");
      if (item.role !== undefined && item.role !== "reference") throw new Error("This model requires ordinary references in this field");
      const index = groups.indexOf(type);
      if (index < 0 || ++counts[index] > spec.media[index]) throw new Error("Unsupported reference type or count");
      const source = oneField(item, ["url", "source"]);
      const url = mediaURL(source);
      refs.push({ type, item: { url, name: item.name, seconds: item.seconds, id: item.id } });
    }
  }
  if (uploads.length && refs.length) throw new Error("Use reference URLs or uploaded files separately");
  if (uploads.length > spec.total) throw new Error("Too many uploaded references");
  for (const upload of uploads) {
    const field = upload.field.replace(/\[\]$/, "");
    const type = fileKind(upload.filename);
    const index = groups.indexOf(type);
    if (index < 0 || !["files", type, type + "s", ...(type === "image" ? ["input_reference"] : [])].includes(field)) throw new Error("Unsupported uploaded reference type or field");
    if (!upload.ref || !upload.filename || /[\\/\x00-\x1f]/.test(upload.filename)) throw new Error("Invalid uploaded reference");
    if (++counts[index] > spec.media[index]) throw new Error("Too many uploaded references of this type");
    refs.push({ type, upload });
  }
  if (spec.maxAudioVideo && counts[1] + counts[2] > spec.maxAudioVideo) throw new Error("Too many combined video and audio references");
  return refs;
}
