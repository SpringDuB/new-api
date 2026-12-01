// https://zenveo.vip/api/pricing and /docs/openapi-video.json. Prices are the public default-group listing.
const provider = { key: "zenveo", name: "Zenveo", baseUrl: "https://zenveo.vip" };
const ratioField = "ratio";
const ratios = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];
const sd25 = { family: "sd25", min: 5, max: 30, media: [30, 10, 10], total: 50, ratios };
const sd20 = { family: "sd2", title: "Seedance 2.0", min: 5, max: 15, media: [9, 3, 3], total: 15, ratios };
const noVideo = { media: [30, 0, 10], total: 40 };
// Keep vendor spellings verbatim. Only editions with interchangeable specifications share a series.
const catalog = {
  "活动seedanco2.5-720": { ...sd25, costs: { "720p": 350 } },
  "活动2seadanco2.5-720": { ...sd25, costs: { "720p": 350 } },
  "新货seadanco2.5-720": { ...sd25, costs: { "720p": 390 } },
  "按条seedance2.5-720": { ...sd25, costs: { "720p": 490 } },
  "稳定seadanco2.5-720": { ...sd25, costs: { "720p": 490 } },
  "高速seadanco2.5-720": { ...sd25, costs: { "720p": 490 } },
  "私按条seadanco2.5-720": { ...sd25, costs: { "720p": 490 } },
  "全天seedance2.5": { ...sd25, costs: { "720p": 550 } },
  "kkseadanco2.5": { ...sd25, costs: { "720p": 550 } },
  // This per-task listing does not publish a duration range. Leave an unspecified duration to the vendor.
  "官方按条SD2.5": { ...sd25, ...noVideo, series: "sd25-official", min: undefined, max: undefined, costs: { "720p": 680 } },
  "SD2.5-720": { ...sd25, perSecond: true, costs: { "720p": 25 } },
  "私seadanco2.5-720": { ...sd25, perSecond: true, costs: { "720p": 25 } },
  "TTseadanco2.5-720": { ...sd25, perSecond: true, costs: { "720p": 31 } },
  "BBseadanco2.5-720": { ...sd25, perSecond: true, costs: { "720p": 33 } },
  "稳seadanco2.5-720": { ...sd25, ...noVideo, perSecond: true, costs: { "720p": 45 } },
  "私seadanco2.5-480": { ...sd25, perSecond: true, costs: { "480p": 18 } },
  "TTseadanco2.5-480": { ...sd25, perSecond: true, costs: { "480p": 23 } },
  "BBseadanco2.5-480": { ...sd25, perSecond: true, costs: { "480p": 25 } },
  "稳seadanco2.5-480": { ...sd25, ...noVideo, perSecond: true, costs: { "480p": 35 } },
  "私seadanco2.5-1080": { ...sd25, perSecond: true, costs: { "1080p": 33 } },
  "TTseadanco2.5-1080": { ...sd25, perSecond: true, costs: { "1080p": 85 } },
  "私seadanco2.5-4K": { ...sd25, perSecond: true, costs: { "4k": 40 } },
  "TTseadanco2.0-720": { ...sd20, perSecond: true, costs: { "720p": 23 } },
  "按条sd2.0-fast": { ...sd20, series: "sd2-fast", title: "Seedance 2.0 Fast", costs: { "720p": 120 } },
  "seedance-2.0-mini": { ...sd20, title: "Seedance 2.0 Mini", media: [9, 0, 3], total: 12, defaultResolution: "720p", costs: { "480p": 50, "720p": 75 } },
  "按条SD2.0-mini": { ...sd20, title: "Seedance 2.0 Mini", media: [9, 0, 0], total: 9, defaultResolution: "720p", costs: { "480p": 100, "720p": 100 } },
  "JSadanco2.0": { ...sd20, media: [9, 0, 3], total: 12, costs: { "720p": 120 } },
  "JSadanco2.01": { ...sd20, media: [9, 0, 3], total: 12, costs: { "720p": 120 } },
};

function addProviderMedia(body, req, spec, ctx, uploadFiles) {
  if (ctx.files?.length > 16) throw new Error("Supply reference URLs for more than 16 files");
  // Zenveo selects its fixed output size by model ID. Send resolution only for selectable sizes.
  if (Object.keys(spec.costs).length === 1) delete body.resolution;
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
