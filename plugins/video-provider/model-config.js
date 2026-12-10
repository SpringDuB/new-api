// JSON-only model data overrides. The driver still owns request building and settlement.
const modelConfigBook = /*@model-config*/{"version":"","tables":{}}/*@end-model-config*/;
const modelConfigTables = [];

function configureModelTable(id, factory, options, validate) {
  const rows = { ...factory };
  const changes = modelConfigBook.tables[id] ?? {};
  const fields = new Set(Object.values(factory).flatMap(row => Object.keys(row)));
  for (const field of options.optional || []) fields.add(field);
  if (options.retire) fields.add("retired");
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) {
      if (options.retire) throw new Error("Retire model configuration instead of deleting its historical profile: " + key);
      delete rows[key];
      continue;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a configuration row: " + key);
    if (options.kind !== "tokenPrices") {
      for (const field of Object.keys(value)) if (!fields.has(field)) throw new Error("Unknown configuration field: " + id + "." + field);
    }
    if (value.retired !== undefined && typeof value.retired !== "boolean") throw new Error("Invalid retirement status: " + key);
    if (validate) validate(value, key, factory[key]);
    rows[key] = value;
  }
  modelConfigTables.push({ id, kind: options.kind, retire: !!options.retire,
    optional: options.optional || [], rows: JSON.parse(JSON.stringify(rows)), changed: Object.keys(changes) });
  return rows;
}

export function listModelConfiguration() { return modelConfigTables; }

function validateConfigRates(value, path) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0 || value > 1000000000) throw new Error("Invalid rate: " + path);
    return;
  }
  if (!value || typeof value !== "object" || !Object.keys(value).length) throw new Error("Missing rate: " + path);
  for (const [key, rate] of Object.entries(value)) validateConfigRates(rate, path + "." + key);
}

function validateConfigBounds(min, max, label, limit = 3600) {
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 0 || min > max || max > limit)
    throw new Error("Invalid limits: " + label);
}

function validateConfigVideoSpec(spec, key, previous) {
  if (!spec || typeof spec !== "object") throw new Error("Missing video capability profile: " + key);
  validateConfigBounds(spec.min, spec.max, key);
  if (spec.min < 1) throw new Error("Video duration must be positive: " + key);
  if (spec.defaultSeconds !== undefined && (!Number.isSafeInteger(spec.defaultSeconds) || spec.defaultSeconds < spec.min || spec.defaultSeconds > spec.max))
    throw new Error("Default duration must be within limits: " + key);
  if (!Array.isArray(spec.media) || spec.media.length !== 3 || spec.media.some(n => !Number.isSafeInteger(n) || n < 0 || n > 128))
    throw new Error("Invalid reference media limits: " + key);
  if (spec.costs) {
    validateConfigRates(spec.costs, key);
    if (Object.keys(spec.costs).some(r => !/^\d+p$|^[1-9]\d*k$/.test(r))) throw new Error("Invalid resolution: " + key);
    if (spec.defaultResolution && !Object.hasOwn(spec.costs, spec.defaultResolution)) throw new Error("Invalid default resolution: " + key);
  }
  if (spec.salePrices) {
    validateConfigRates(spec.salePrices, key);
    if (!spec.costs || Object.keys(spec.salePrices).some(r => !Object.hasOwn(spec.costs, r))) throw new Error("Sale prices must match supported resolutions: " + key);
    for (const [res, sale] of Object.entries(spec.salePrices)) if (sale < spec.costs[res] / 100) throw new Error("Sale price below route cost: " + key + " " + res);
  }
  if (spec.ratios && (!Array.isArray(spec.ratios) || !spec.ratios.length)) throw new Error("Missing aspect ratios: " + key);
  if (spec.secondPrices) validateConfigRates(spec.secondPrices, key);
  if (spec.perVideo !== undefined) validateConfigRates(spec.perVideo, key);
  if (previous && (spec.family !== previous.family || !!spec.perSecond !== !!previous.perSecond || !!spec.secondPrices !== !!previous.secondPrices))
    throw new Error("Use a new model ID when changing its protocol or billing unit: " + key);
}
