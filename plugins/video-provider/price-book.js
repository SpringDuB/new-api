// A versioned, data-only override for flat Seedance video offers. The admin editor
// replaces only this JSON literal. Keep technical capability profiles in the driver.
const offerBook = /*@offer-book*/{"version":"__PLUGIN_VERSION__","changes":[]}/*@end-offer-book*/;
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
