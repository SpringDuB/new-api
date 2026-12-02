// A versioned, data-only override for flat Seedance video offers. The admin editor
// replaces only this JSON literal. Keep technical capability profiles in the driver.
const offerBook = /*@offer-book*/{"version":"__PLUGIN_VERSION__","changes":[]}/*@end-offer-book*/;
const offerRows = [];
const offerOverrides = new Map(offerBook.changes.map(change => [change.wire + "\n" + change.resolution, change]));

function seedanceOffer(wire, resolution, series, costFen, saleFen = null, canClone = false) {
  const change = offerOverrides.get(wire + "\n" + resolution);
  if (change) ({ costFen, saleFen } = change);
  for (const value of [costFen, saleFen]) {
    if (value !== null && (!Number.isSafeInteger(value) || value < 1 || value > 1000000)) throw new Error("Invalid per-video price in fen");
  }
  if (costFen === null && saleFen === null) throw new Error("Supply a cost or a fixed sale price");
  if (saleFen !== null && costFen !== null && saleFen < costFen) throw new Error("Sale price is below the upstream cost");
  let price;
  if (saleFen !== null) price = saleFen / 100;
  else if (series === "sd25" && resolution === "720p" && (costFen === 280 || costFen === 300)) price = 3;
  else if (costFen >= 300) price = (Math.floor(costFen / 50) + 1) / 2;
  else price = (costFen * 10 + Math.min(costFen * 2, 500)) / 1000;
  const row = { wire, resolution, costFen, saleFen, price, enabled: change?.enabled ?? true,
    model: `${series}-${resolution}-per-video-${price}`, canClone, aliases: [wire], template: change?.template || "" };
  offerRows.push(row);
  return row;
}

export function listPricingOffers() { return offerRows; }
