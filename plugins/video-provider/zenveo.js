// https://zenveo.vip/api/pricing and /docs/openapi-video.json. Prices are the public default-group listing.
const provider = { key: "zenveo", name: "Zenveo", baseUrl: "https://zenveo.vip" };
const ratioField = "ratio";
const ratios = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];
const seedance = { family: "sd25", min: 5, max: 30, media: [30, 10, 10], total: 50, ratios };
const catalog = configureModelTable("routes", {
  "按条seedance2.5-720": { ...seedance, costs: { "720p": 470 } },
  "稳定seadanco2.5-720": { ...seedance, costs: { "720p": 490 } },
  "私按条seadanco2.5-720": { ...seedance, costs: { "720p": 490 } },
  "全天seedance2.5": { ...seedance, costs: { "720p": 550 } },
}, { kind: "videoRoutes", retire: true, optional: ["publicModel", "salePrices", "perSecond", "title", "defaultResolution", "defaultSeconds"] }, validateConfigVideoSpec);

function addProviderMedia(body, req, spec, ctx, uploadFiles) {
  if (ctx.files?.length > 16) throw new Error("Supply reference URLs for more than 16 files");
  // These offers select 720p by model ID.
  delete body.resolution;
  const refs = videoReferences(req, spec, ctx.files);
  for (const { type, item, upload } of refs) {
    let url;
    if (upload) {
      if (!uploadFiles) continue;
      const response = utils.uploadFile({ url: v1Endpoint(ctx, "media"), fileRef: upload.ref, headers: { Authorization: "Bearer " + ctx.apiKey } });
      if (response.status < 200 || response.status >= 300) throw new Error("Reference upload failed");
      url = mediaURL(response.body?.url);
    } else {
      url = mediaURL(item);
    }
    (body[type + "s"] ??= []).push(url);
  }
  return refs.length ? "reference_to_video" : "text_to_video";
}
