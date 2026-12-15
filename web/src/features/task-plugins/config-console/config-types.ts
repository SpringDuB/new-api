import type { TaskPluginMeta, TaskOfferPreview } from '../types'

export type ConfigValue =
  | string
  | number
  | boolean
  | null
  | ConfigValue[]
  | ConfigRecord
export type ConfigRecord = { [key: string]: ConfigValue }
export type ConfigTable = {
  id: string
  kind: string
  optional?: string[]
  retire: boolean
  rows: Record<string, ConfigRecord>
  changed: string[]
}
export type ConfigState = {
  revision: string
  meta: TaskPluginMeta & {
    modelDefaults?: Record<
      string,
      {
        displayName?: string
        tags?: string[]
        billingExpr?: string
        vendor?: string
      }
    >
  }
  tables: ConfigTable[]
  routes: Record<string, string[]>
  offers: boolean
  prices: Record<string, string>
}
export type ConfigEdit = {
  table: string
  id: string
  value: ConfigRecord | null
}
export type ConfigPreview = {
  version: string
  added: string[]
  removed: string[]
  updated: string[]
  overrides: string[]
  channels: TaskOfferPreview['channels']
  confirmation: string
  state: ConfigState
}

export function isRecord(
  value: ConfigValue | undefined
): value is ConfigRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function poolPublishesRetailModel(
  record: ConfigRecord,
  modelId: string
): boolean {
  const series = Array.isArray(record.retailSeries) && record.retailSeries[0]
  if (typeof series !== 'string' || !modelId.startsWith(`${series}-`)) {
    return false
  }
  // Generated offers use <series>-<resolution>-per-video-<price>.
  return /^\d+p-per-video-\d+(?:\.\d+)?$/.test(modelId.slice(series.length + 1))
}

export const tableLabels: Record<string, string> = {
  routes: 'Upstream routes',
  seedancePools: 'Seedance pools',
  wanPools: 'Wan pools',
  magiPools: 'Magi pools',
  imagePools: 'Image pools',
  legacyPools: 'Legacy model pools',
  pricePolicy: 'Cost-plus fees',
  poolTerms: 'Shared model limits',
  videos: 'Video models',
  images: 'Image models',
  tokenRates: 'Token rate matrix',
}

export const fieldLabels: Record<string, string> = {
  name: 'Name',
  displayName: 'Display name',
  title: 'Display name',
  kind: 'Type',
  icon: 'Icon',
  tags: 'Tags',
  publicId: 'Public model ID',
  publicModel: 'Public model ID',
  privateRoute: 'Private pool route',
  retired: 'Retired',
  capabilityTemplate: 'Compatible request template',
  family: 'Model family',
  wire: 'Upstream model ID',
  legacy: 'Legacy alias',
  routes: 'Upstream routes',
  wires: 'Upstream routes',
  billing: 'Billing configuration',
  billing_unit: 'Billing unit',
  costs: 'Upstream cost (fen)',
  salePrices: 'Sale unit prices',
  prices: 'Sale unit prices',
  price: 'Unit price',
  perVideo: 'Per-video price',
  perSecond: 'Per-second billing',
  secondPrices: 'Per-second prices',
  resolution_prices: 'Resolution unit prices',
  token_prices_per_million: 'Price per million tokens',
  tokens_per_second: 'Estimated tokens per second',
  video_reference_prices: 'Price with reference video',
  video_reference_input_prices: 'Reference video input unit prices',
  duration_prices: 'Duration-tier unit prices',
  reference_prices: 'Reference unit prices',
  extra_image_price: 'Additional image unit price',
  action_prices: 'Action unit prices',
  upscale_prices: 'Upscaling unit prices',
  price_per_request: 'Per-request price',
  price_per_image: 'Per-image price',
  equivalent_second_price: 'Per-second price',
  with_video: 'With reference video',
  without_video: 'Without reference video',
  costLimits: 'Route cost limits',
  markup: 'Price multiplier',
  requestMarkupCap: 'Request markup cap',
  perSecondFee: 'Fee per second',
  perRequestFee: 'Fee per request',
  perMillionTokensFee: 'Fee per million tokens',
  unit: 'Billing unit',
  parameters: 'Request parameters',
  prompt: 'Prompt',
  duration: 'Duration',
  resolution: 'Resolution',
  aspect_ratio: 'Aspect ratio',
  image_size: 'Image size',
  n: 'Output count',
  images: 'Reference images',
  videos: 'Reference videos',
  audios: 'Reference audio',
  documents: 'Reference documents',
  first_frame: 'First frame',
  last_frame: 'Last frame',
  start_image: 'First frame',
  end_image: 'Last frame',
  mode: 'Mode',
  action: 'Action',
  type: 'Type',
  required: 'Required',
  default: 'Default value',
  min: 'Minimum',
  max: 'Maximum',
  step: 'Step size',
  values: 'Allowed values',
  constraints: 'Constraints',
  min_items: 'Minimum items',
  max_items: 'Maximum items',
  max_bytes: 'Maximum bytes',
  maxLength: 'Maximum length',
  url_schemes: 'URL schemes',
  mime_types: 'MIME types',
  allow_data_url: 'Allow data URLs',
  allow_files: 'Allow uploads',
  fixedOutput: 'Fixed upstream output',
  asyncImage: 'Async image generation',
  face_policy: 'Face policy',
  max_reference_total: 'Maximum reference items',
  max_reference_images: 'Maximum reference images',
  max_reference_video_seconds: 'Maximum reference video duration',
  max_reference_video_total_seconds: 'Total reference video duration',
  bill_reference_videos: 'Bill reference video',
  sequential: 'Sequential image generation',
  layers: 'Image layers',
  outputFormat: 'Output format',
  background: 'Background',
  tools: 'Tools',
  fastPromptMode: 'Fast prompt mode',
  videoInput: 'Video input',
  audio: 'Audio',
  minSeconds: 'Minimum duration',
  maxSeconds: 'Maximum duration',
  seconds: 'Default duration',
  defaultSeconds: 'Default duration',
  maxDuration: 'Maximum duration',
  defaultResolution: 'Default resolution',
  resolutions: 'Resolutions',
  ratios: 'Aspect ratios',
  media: 'Reference media limits (image/video/audio)',
  total: 'Maximum reference items',
  maxMedia: 'Maximum reference items',
  frames: 'Frame inputs',
  videoSeconds: 'Reference video duration',
  maxAudioVideo: 'Maximum audio/video items',
  presets: 'Resolution presets',
  maxReferenceImages: 'Maximum reference images',
  minPixels: 'Minimum pixels',
  maxPixels: 'Maximum pixels',
  anchor: 'Historical model ID',
  retailSeries: 'Automatic retail price tier',
}

const priceKeys = new Set([
  'billing',
  'billing_unit',
  'costs',
  'salePrices',
  'prices',
  'price',
  'perVideo',
  'perSecond',
  'secondPrices',
  'unit',
  'costLimits',
  'markup',
  'requestMarkupCap',
  'retailSeries',
])
const routeKeys = new Set([
  'routes',
  'wires',
  'wire',
  'anchor',
  'legacy',
  'publicId',
  'publicModel',
  'privateRoute',
  'capabilityTemplate',
])
const identityKeys = new Set([
  'name',
  'displayName',
  'title',
  'kind',
  'icon',
  'tags',
  'retired',
  'family',
])
export type ConfigGroup = 'general' | 'capabilities' | 'prices' | 'routes'
export function fieldGroup(key: string): ConfigGroup {
  if (priceKeys.has(key)) return 'prices'
  if (routeKeys.has(key)) return 'routes'
  if (identityKeys.has(key)) return 'general'
  return 'capabilities'
}

export function cloneEntry(
  row: ConfigRecord,
  table: ConfigTable,
  template: string
): ConfigRecord {
  const copy = structuredClone(row)
  delete copy.retired
  if (table.kind === 'mediaRoutes') {
    delete copy.publicId
    copy.capabilityTemplate ??= template
  }
  // A new pool can use its own stable ID and sale schedule instead of the
  // original automatically generated price-tier names.
  if (table.kind === 'videoPools') delete copy.retailSeries
  if (table.kind === 'videoRoutes') {
    delete copy.legacy
    delete copy.publicModel
  }
  return copy
}

export function configuredRows(table: ConfigTable, edits: ConfigEdit[]) {
  const rows = { ...table.rows }
  for (const edit of edits) {
    if (edit.table !== table.id) continue
    if (edit.value === null) delete rows[edit.id]
    else rows[edit.id] = edit.value
  }
  return rows
}

export function rowUnit(row: ConfigRecord, table: ConfigTable): string {
  if (isRecord(row.billing) && row.billing.price_per_image !== undefined) {
    return 'image'
  }
  if (isRecord(row.billing) && typeof row.billing.billing_unit === 'string') {
    return row.billing.billing_unit
  }
  if (typeof row.unit === 'string') return row.unit
  if (row.perSecond || row.secondPrices) return 'second'
  if (table.kind === 'tokenPrices') return 'million_tokens'
  if (
    table.kind === 'imagePools' ||
    table.kind === 'imageModels' ||
    row.kind === 'image'
  ) {
    return 'image'
  }
  if (
    row.perVideo !== undefined ||
    row.costs ||
    (table.kind === 'videoModels' && row.prices)
  ) {
    return 'request'
  }
  return ''
}

export function rowResolutions(
  row: ConfigRecord,
  table: ConfigTable
): string[] {
  if (table.kind === 'tokenPrices') return Object.keys(row)
  if (
    isRecord(row.parameters) &&
    isRecord(row.parameters.resolution) &&
    Array.isArray(row.parameters.resolution.values)
  ) {
    return row.parameters.resolution.values.map(String)
  }
  if (Array.isArray(row.resolutions)) return row.resolutions.map(String)
  if (Array.isArray(row.presets)) return row.presets.map(String)
  if (isRecord(row.billing)) {
    const prices =
      row.billing.resolution_prices ?? row.billing.token_prices_per_million
    if (isRecord(prices)) return Object.keys(prices)
  }
  for (const values of [row.costs, row.secondPrices, row.prices]) {
    if (isRecord(values)) return Object.keys(values)
  }
  if (typeof row.resolution === 'string') return [row.resolution]
  return []
}

export type ConfigRate = {
  tier: string[]
  subject: 'Upstream cost' | 'Sale price'
  field: string
  unit: string
  amount: number
}

export function rowRates(row: ConfigRecord, table: ConfigTable): ConfigRate[] {
  const unit = rowUnit(row, table)
  const rates: ConfigRate[] = []
  function collect(
    value: ConfigValue | undefined,
    field: string,
    subject: ConfigRate['subject'],
    rateUnit: string,
    tier: string[] = [],
    divisor = 1
  ) {
    if (typeof value === 'number') {
      rates.push({
        tier,
        field,
        subject,
        unit: rateUnit,
        amount: value / divisor,
      })
    } else if (isRecord(value)) {
      for (const [key, child] of Object.entries(value)) {
        collect(child, field, subject, rateUnit, [...tier, key], divisor)
      }
    }
  }
  if (table.kind === 'tokenPrices') {
    for (const [resolution, pair] of Object.entries(row)) {
      if (!Array.isArray(pair)) continue
      collect(pair[0], 'tokenRates', 'Sale price', unit, [
        resolution,
        'without_video',
      ])
      collect(pair[1], 'tokenRates', 'Sale price', unit, [
        resolution,
        'with_video',
      ])
    }
    return rates
  }
  collect(row.costs, 'costs', 'Upstream cost', unit, [], 100)
  for (const key of [
    'salePrices',
    'secondPrices',
    'prices',
    'perVideo',
    'price',
  ]) {
    collect(row[key], key, 'Sale price', unit)
  }
  if (!isRecord(row.billing)) return rates
  const subject = table.kind === 'mediaRoutes' ? 'Upstream cost' : 'Sale price'
  for (const [key, value] of Object.entries(row.billing)) {
    if (key === 'billing_unit' || key === 'tokens_per_second') continue
    let specialUnit = unit
    if (key === 'extra_image_price' || key === 'price_per_image') {
      specialUnit = 'image'
    } else if (
      [
        'reference_prices',
        'video_reference_input_prices',
        'equivalent_second_price',
      ].includes(key)
    ) {
      specialUnit = 'second'
    }
    const qualifier = [
      'resolution_prices',
      'token_prices_per_million',
      'price_per_image',
      'price_per_request',
      'price',
    ].includes(key)
      ? []
      : [key]
    collect(value, `billing.${key}`, subject, specialUnit, qualifier)
  }
  return rates
}

export const unitLabels: Record<string, string> = {
  request: 'Per request',
  second: 'Per second',
  million_tokens: 'Per million tokens',
  image: 'Per image',
  credit: 'Per credit',
}
