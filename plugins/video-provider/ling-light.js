// https://ling-light.com/api/pricing and /zh-cn/docs/video-generation/
const provider = { key: "ling-light", name: "聆光 AI", baseUrl: "https://ling-light.com" };
const ratioField = "aspect_ratio";
// The PM listing rules out video. Its structured request limits cap images and audio.
const seedance = { family: "sd25", min: 4, max: 30, media: [9, 0, 3], total: 12,
  ratios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] };
const catalog = configureModelTable("routes", {
  "seedance2.5-LL-PM": { ...seedance, costs: { "720p": 460 } },
}, { kind: "videoRoutes", retire: true, optional: ["publicModel", "salePrices", "perSecond", "title", "defaultResolution", "defaultSeconds"] }, validateConfigVideoSpec);

function addProviderMedia(body, req, spec, ctx) {
  if (ctx.files?.length) throw new Error("Supply Ling Light reference media as HTTPS URLs");
  const refs = videoReferences(req, spec);
  const seen = new Set();
  const references = [];
  for (const { type, item } of refs) {
    const source = mediaURL(item);
    if (!source.startsWith("https://") || seen.has(source)) throw new Error("Use distinct HTTPS reference URLs");
    seen.add(source);
    references.push({ type, role: "reference", source });
  }
  if (references.length) body.references = references;
  return refs.length ? "reference_to_video" : "text_to_video";
}
