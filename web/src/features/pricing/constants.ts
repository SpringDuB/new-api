/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import type { TFunction } from 'i18next'

import type { TokenUnit } from './types'

// ----------------------------------------------------------------------------
// Pricing Constants
// ----------------------------------------------------------------------------

/** Sort options for pricing models */
export const SORT_OPTIONS = {
  FAMILY: 'family',
  RECOMMENDED: 'recommended',
  NAME: 'name',
  NAME_DESC: 'name-desc',
  INPUT_PRICE_LOW: 'input-price-low',
  INPUT_PRICE_HIGH: 'input-price-high',
  OUTPUT_PRICE_LOW: 'output-price-low',
  OUTPUT_PRICE_HIGH: 'output-price-high',
  REQUEST_PRICE_LOW: 'request-price-low',
  REQUEST_PRICE_HIGH: 'request-price-high',
  SECOND_PRICE_LOW: 'second-price-low',
  SECOND_PRICE_HIGH: 'second-price-high',
  IMAGE_PRICE_LOW: 'image-price-low',
  IMAGE_PRICE_HIGH: 'image-price-high',
  TOKEN_PRICE_LOW: 'token-price-low',
  TOKEN_PRICE_HIGH: 'token-price-high',
} as const

export type SortOption = (typeof SORT_OPTIONS)[keyof typeof SORT_OPTIONS]

export const BILLING_UNITS = ['request', 'second', 'image', 'token'] as const
export type BillingUnit = (typeof BILLING_UNITS)[number]
export type UnitFilter = BillingUnit | 'all'

export const PRICE_SORTS = [
  {
    kind: 'request',
    asc: SORT_OPTIONS.REQUEST_PRICE_LOW,
    desc: SORT_OPTIONS.REQUEST_PRICE_HIGH,
  },
  {
    kind: 'second',
    asc: SORT_OPTIONS.SECOND_PRICE_LOW,
    desc: SORT_OPTIONS.SECOND_PRICE_HIGH,
  },
  {
    kind: 'image',
    asc: SORT_OPTIONS.IMAGE_PRICE_LOW,
    desc: SORT_OPTIONS.IMAGE_PRICE_HIGH,
  },
  {
    kind: 'token',
    asc: SORT_OPTIONS.TOKEN_PRICE_LOW,
    desc: SORT_OPTIONS.TOKEN_PRICE_HIGH,
  },
  {
    kind: 'input',
    asc: SORT_OPTIONS.INPUT_PRICE_LOW,
    desc: SORT_OPTIONS.INPUT_PRICE_HIGH,
  },
  {
    kind: 'output',
    asc: SORT_OPTIONS.OUTPUT_PRICE_LOW,
    desc: SORT_OPTIONS.OUTPUT_PRICE_HIGH,
  },
] as const
export type PriceKind = (typeof PRICE_SORTS)[number]['kind']

export function getPriceSort(sort?: string) {
  return PRICE_SORTS.find(({ asc, desc }) => sort === asc || sort === desc)
}

export function priceUnit(kind: PriceKind): BillingUnit {
  return kind === 'input' || kind === 'output' ? 'token' : kind
}

export function getSortLabels(t: TFunction) {
  return {
    [SORT_OPTIONS.FAMILY]: t('Model series'),
    [SORT_OPTIONS.RECOMMENDED]: t('Recommended order'),
    [SORT_OPTIONS.NAME]: t('Model name'),
    [SORT_OPTIONS.INPUT_PRICE_LOW]: t('Input price'),
    [SORT_OPTIONS.OUTPUT_PRICE_LOW]: t('Output price'),
    [SORT_OPTIONS.REQUEST_PRICE_LOW]: t('Price per request'),
    [SORT_OPTIONS.SECOND_PRICE_LOW]: t('Price per second'),
    [SORT_OPTIONS.IMAGE_PRICE_LOW]: t('Price per image'),
    [SORT_OPTIONS.TOKEN_PRICE_LOW]: t('Price per million tokens'),
  }
}

/** Filter values */
export const FILTER_ALL = 'all'

export const CATALOG_FILTER_KEYS = [
  'family',
  'group',
  'vendor',
  'quotaType',
  'endpointType',
  'tag',
] as const
export type CatalogFilterKey = (typeof CATALOG_FILTER_KEYS)[number]

/** Quota type options */
export const QUOTA_TYPES = {
  ALL: 'all',
  TOKEN: 'token',
  REQUEST: 'request',
  TASK: 'task',
} as const

export type QuotaTypeOption = (typeof QUOTA_TYPES)[keyof typeof QUOTA_TYPES]

/** Quota type labels */
export function getQuotaTypeLabels(
  t: TFunction
): Record<QuotaTypeOption, string> {
  return {
    [QUOTA_TYPES.ALL]: t('All Models'),
    [QUOTA_TYPES.TOKEN]: t('Token-based'),
    [QUOTA_TYPES.REQUEST]: t('Per Request'),
    [QUOTA_TYPES.TASK]: t('Task billing'),
  }
}

/** Endpoint type options */
export const ENDPOINT_TYPES = {
  ALL: 'all',
  OPENAI: 'openai',
  OPENAI_RESPONSE: 'openai-response',
  ANTHROPIC: 'anthropic',
  GEMINI: 'gemini',
  JINA_RERANK: 'jina-rerank',
  IMAGE_GENERATION: 'image-generation',
  EMBEDDINGS: 'embeddings',
  OPENAI_VIDEO: 'openai-video',
} as const

export type EndpointTypeOption =
  (typeof ENDPOINT_TYPES)[keyof typeof ENDPOINT_TYPES]

/** Endpoint type labels */
export function getEndpointTypeLabels(
  t: TFunction
): Record<EndpointTypeOption, string> {
  return {
    [ENDPOINT_TYPES.ALL]: t('All Types'),
    [ENDPOINT_TYPES.OPENAI]: 'Chat',
    [ENDPOINT_TYPES.OPENAI_RESPONSE]: 'Response',
    [ENDPOINT_TYPES.ANTHROPIC]: 'Anthropic',
    [ENDPOINT_TYPES.GEMINI]: 'Gemini',
    [ENDPOINT_TYPES.JINA_RERANK]: 'Rerank',
    [ENDPOINT_TYPES.IMAGE_GENERATION]: t('Image'),
    [ENDPOINT_TYPES.EMBEDDINGS]: t('Embeddings'),
    [ENDPOINT_TYPES.OPENAI_VIDEO]: t('Video'),
  }
}

/** Filter section keys */
export const FILTER_SECTIONS = {
  PRICING_TYPE: 'pricingType',
  ENDPOINT_TYPE: 'endpointType',
  VENDOR: 'vendor',
  GROUP: 'group',
  TAG: 'tag',
} as const

/** Maximum number of tags to display in model row */
export const MAX_TAGS_DISPLAY = 5

/** Maximum number of filter items to display before showing "More..." */
export const MAX_FILTER_ITEMS = 5

/** Sidebar width */
export const SIDEBAR_WIDTH = 'w-64'

/** Excluded groups */
export const EXCLUDED_GROUPS = ['', 'auto']

/** Quota type values */
export const QUOTA_TYPE_VALUES = {
  TOKEN: 0,
  REQUEST: 1,
} as const

/** Token unit divisors */
export const TOKEN_UNIT_DIVISORS = {
  M: 1,
  K: 1000,
} as const

/** Default token unit for pricing display */
export const DEFAULT_TOKEN_UNIT: TokenUnit = 'M'

/** View mode options */
export const VIEW_MODES = {
  CARD: 'card',
  TABLE: 'table',
} as const

export type ViewMode = (typeof VIEW_MODES)[keyof typeof VIEW_MODES]

/** Default page size for pricing table */
export const DEFAULT_PRICING_PAGE_SIZE = 20
