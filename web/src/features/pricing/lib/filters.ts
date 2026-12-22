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
import {
  getPriceSort,
  SORT_OPTIONS,
  FILTER_ALL,
  QUOTA_TYPES,
  QUOTA_TYPE_VALUES,
  ENDPOINT_TYPES,
  type QuotaTypeOption,
  type BillingUnit,
  type PriceKind,
} from '../constants'
import type { PricingModel } from '../types'
import { compileBillingExpression } from './billing-expression/parser'
import { visitExpression } from './billing-expression/types'
import {
  getDynamicPricingSummary,
  hasTaskUsageSchema,
  isUnconfiguredTaskUsageModel,
} from './dynamic-price'
import {
  getModelFamilies,
  getModelFamily,
  getModelFamilyKey,
} from './model-families'
import {
  getDisplayGroupRatio,
  isTokenBasedModel,
  selectImageSpecs,
  selectVideoSpecs,
} from './model-helpers'
import { calculateTokenPrice } from './price'

// ----------------------------------------------------------------------------
// Filter Utilities
// ----------------------------------------------------------------------------

/**
 * Filter models by search query
 */
export function filterBySearch(
  models: PricingModel[],
  query: string
): PricingModel[] {
  const lowerQuery = query.trim().toLowerCase()
  if (!lowerQuery) return models

  return models.filter(
    (m) =>
      m.model_name?.toLowerCase().includes(lowerQuery) ||
      m.display_name?.toLowerCase().includes(lowerQuery) ||
      getModelFamily(m)?.toLowerCase().includes(lowerQuery) ||
      m.description?.toLowerCase().includes(lowerQuery) ||
      (Array.isArray(m.tags) ? m.tags.join(',') : m.tags)
        ?.toLowerCase()
        .includes(lowerQuery) ||
      m.vendor_name?.toLowerCase().includes(lowerQuery)
  )
}

/**
 * Filter models by vendor
 */
export function filterByVendor(
  models: PricingModel[],
  vendor: string
): PricingModel[] {
  if (vendor === FILTER_ALL) return models
  return models.filter((m) => m.vendor_name === vendor)
}

/**
 * Filter models by group
 */
export function filterByGroup(
  models: PricingModel[],
  group: string
): PricingModel[] {
  if (group === FILTER_ALL) return models
  return models.filter((m) => m.enable_groups?.includes(group))
}

/** Pricing category of the active configuration, shared by filters and counts. */
export function getModelQuotaType(
  model: PricingModel
): Exclude<QuotaTypeOption, 'all'> | undefined {
  // Task-usage models retain their own category.
  if (hasTaskUsageSchema(model)) return QUOTA_TYPES.TASK

  if (model.billing_mode === 'tiered_expr' && model.billing_expr) {
    const compiled = compileBillingExpression(model.billing_expr)
    if (compiled.status === 'ready') {
      if (!compiled.functions.has('fixed')) return QUOTA_TYPES.TOKEN

      // Only models whose pricing leaves are all fixed count as per-request.
      let hasTokenPricing = false
      visitExpression(compiled.ast, (node) => {
        if (node.kind !== 'call' || node.name !== 'tier') return
        const price = node.args[1]
        if (price.kind !== 'call' || price.name !== 'fixed') {
          hasTokenPricing = true
        }
      })
      return hasTokenPricing ? QUOTA_TYPES.TOKEN : QUOTA_TYPES.REQUEST
    }
  }

  // Preserve legacy classification when the expression cannot be parsed.
  if (model.quota_type === QUOTA_TYPE_VALUES.TOKEN) return QUOTA_TYPES.TOKEN
  if (model.quota_type === QUOTA_TYPE_VALUES.REQUEST) {
    return QUOTA_TYPES.REQUEST
  }
  return undefined
}

/**
 * Filter models by quota type
 */
export function filterByQuotaType(
  models: PricingModel[],
  quotaType: string
): PricingModel[] {
  if (quotaType === QUOTA_TYPES.ALL) return models
  return models.filter((model) => getModelQuotaType(model) === quotaType)
}

/**
 * Filter models by endpoint type
 */
export function filterByEndpointType(
  models: PricingModel[],
  endpointType: string
): PricingModel[] {
  if (endpointType === ENDPOINT_TYPES.ALL) return models
  return models.filter((m) =>
    m.supported_endpoint_types?.includes(endpointType)
  )
}

type CatalogPrices = Partial<Record<PriceKind, number>>

/** Compare the main default quote on each card. A task example is a total,
 * not a per-call rate, and reference surcharges are separate from output. */
export function getCatalogPrices(model: PricingModel): CatalogPrices {
  const prices: CatalogPrices = {}
  function include(kind: PriceKind, amount: number | undefined) {
    if (amount === undefined || !Number.isFinite(amount) || amount < 0) return
    prices[kind] = Math.min(prices[kind] ?? Infinity, amount)
  }

  if (model.video_specs?.length) {
    const { selected } = selectVideoSpecs(model.video_specs)
    for (const row of selected) {
      const rate = row.without_reference?.[0] ?? row.with_reference?.[0]
      if (rate?.unit === 'request' || rate?.unit === 'second') {
        include(rate.unit, rate.amount)
      } else if (rate?.unit === 'video_tokens') {
        include('token', rate.amount)
      }
    }
    return prices
  }
  if (model.image_specs?.length) {
    for (const { rate } of selectImageSpecs(model.image_specs).selected) {
      include(rate.unit, rate.amount)
    }
    return prices
  }

  const summary = getDynamicPricingSummary(model, { tokenUnit: 'M' })
  if (summary) {
    for (const entry of summary.primaryEntries) {
      const price = entry.minValue ?? entry.value
      // Counted outputs have a field-specific unit. Additional reference
      // material is a surcharge, even when it is also metered in seconds.
      if (entry.field === 'reference_seconds') continue
      if (entry.unit === 'count') {
        if (entry.field === 'requests') include('request', price)
        if (entry.field === 'image_count') include('image', price)
      } else if (entry.unit === 'token') {
        if (entry.field === 'inputPrice') include('input', price)
        else if (entry.field === 'outputPrice') include('output', price)
        else if (entry.labelKind === 'schema') include('token', price)
      } else if (
        entry.unit === 'request' ||
        entry.unit === 'image' ||
        entry.unit === 'second'
      ) {
        include(entry.unit, price)
      }
    }
    return prices
  }

  if (isUnconfiguredTaskUsageModel(model)) return prices
  if (isTokenBasedModel(model)) {
    include('input', calculateTokenPrice(model, 'input', 1))
    include('output', calculateTokenPrice(model, 'output', 1))
  } else {
    include('request', model.model_price)
  }
  return prices
}

export function hasBillingUnit(
  prices: CatalogPrices,
  unit: BillingUnit
): boolean {
  if (unit === 'token') {
    return (
      prices.input !== undefined ||
      prices.output !== undefined ||
      prices.token !== undefined
    )
  }
  return prices[unit] !== undefined
}

export function sortModels(
  models: PricingModel[],
  sortBy: string,
  group?: string,
  prices?: ReadonlyMap<PricingModel, CatalogPrices>
): PricingModel[] {
  const sorted = [...models]
  const priceSort = getPriceSort(sortBy)
  if (priceSort) {
    const direction = sortBy === priceSort.desc ? -1 : 1
    const quotes = new Map<PricingModel, number>()
    for (const model of models) {
      const price = (prices?.get(model) ?? getCatalogPrices(model))[
        priceSort.kind
      ]
      if (price === undefined) continue
      const value = price * getDisplayGroupRatio(model, group)
      if (Number.isFinite(value)) quotes.set(model, value)
    }
    // A missing quote must stay last in either direction.
    sorted.sort((a, b) => {
      const priceA = quotes.get(a)
      const priceB = quotes.get(b)
      if (priceA === undefined || priceB === undefined) {
        return Number(priceA === undefined) - Number(priceB === undefined)
      }
      return direction * (priceA - priceB)
    })
    return sorted
  }

  switch (sortBy) {
    case SORT_OPTIONS.FAMILY: {
      const families = new Map<string, PricingModel[]>()
      for (const model of sorted) {
        const key = getModelFamilyKey(model)
        const family = families.get(key)
        if (family) family.push(model)
        else families.set(key, [model])
      }
      // Keep the saved recommendation order within each series.
      return getModelFamilies(sorted).flatMap(
        (family) => families.get(family.value) ?? []
      )
    }
    case SORT_OPTIONS.NAME:
    case SORT_OPTIONS.NAME_DESC: {
      const direction = sortBy === SORT_OPTIONS.NAME_DESC ? -1 : 1
      const collator = new Intl.Collator(undefined, {
        numeric: true,
        sensitivity: 'base',
      })
      sorted.sort(
        (a, b) =>
          direction *
          (collator.compare(
            a.display_name || a.model_name,
            b.display_name || b.model_name
          ) || collator.compare(a.model_name, b.model_name))
      )
      break
    }
  }

  return sorted
}

/**
 * Apply all filters and sorting to models
 */
export function filterAndSortModels(
  models: PricingModel[],
  filters: {
    search: string
    vendor: string
    group: string
    quotaType: string
    endpointType: string
    tag: string
    sortBy?: string
  }
): PricingModel[] {
  let result = filterBySearch(models, filters.search)
  result = filterByVendor(result, filters.vendor)
  result = filterByGroup(result, filters.group)
  result = filterByQuotaType(result, filters.quotaType)
  result = filterByEndpointType(result, filters.endpointType)
  result = filterByTag(result, filters.tag)
  return filters.sortBy
    ? sortModels(result, filters.sortBy, filters.group)
    : result
}

/**
 * Parse legacy catalog text while keeping normalized display labels intact.
 */
export function parseTags(tags?: string | string[]): string[] {
  if (!tags) return []
  if (Array.isArray(tags)) return tags
  return tags
    .split(/[,;|\s]+/)
    .map((t) => t.trim())
    .filter(Boolean)
}

/**
 * Extract all unique tags from models
 */
export function extractAllTags(models: PricingModel[]): string[] {
  const tagSet = new Set<string>()

  models.forEach((model) => {
    if (model.tags) {
      const tags = parseTags(model.tags)
      tags.forEach((tag) => {
        tagSet.add(tag.toLowerCase())
      })
    }
  })

  return [...tagSet].sort((a, b) => a.localeCompare(b))
}

/**
 * Filter models by tag
 */
export function filterByTag(
  models: PricingModel[],
  tag: string
): PricingModel[] {
  if (tag === FILTER_ALL) return models

  const tagLower = tag.toLowerCase()
  return models.filter((m) => {
    if (!m.tags) return false
    const modelTags = parseTags(m.tags).map((t) => t.toLowerCase())
    return modelTags.includes(tagLower)
  })
}
