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
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { useDebounce } from '@/hooks/use-debounce'

import {
  BILLING_UNITS,
  CATALOG_FILTER_KEYS,
  DEFAULT_TOKEN_UNIT,
  FILTER_ALL,
  getPriceSort,
  PRICE_SORTS,
  priceUnit,
  SORT_OPTIONS,
  VIEW_MODES,
  type BillingUnit,
  type CatalogFilterKey,
  type PriceKind,
  type SortOption,
  type UnitFilter,
  type ViewMode,
} from '../constants'
import {
  filterAndSortModels,
  getCatalogPrices,
  hasBillingUnit,
  sortModels,
} from '../lib/filters'
import {
  countModelCategories,
  getModelCategory,
  type ModelCategoryFilter,
} from '../lib/model-categories'
import { ALL_MODEL_FAMILIES, getModelFamilyKey } from '../lib/model-families'
import type { PricingModel, TokenUnit } from '../types'

// Keep the direction when changing the unit of a price comparison. Token
// models can quote generation, input or output separately.
function sortForUnit(
  sort: SortOption,
  unit: UnitFilter,
  counts: Partial<Record<PriceKind, number>>
): SortOption {
  const current = getPriceSort(sort)
  if (!current || unit === FILTER_ALL || priceUnit(current.kind) === unit) {
    return sort
  }
  const candidates = PRICE_SORTS.filter(({ kind }) => priceUnit(kind) === unit)
  const next = candidates.find(({ kind }) => counts[kind]) ?? candidates[0]
  return sort === current.desc ? next.desc : next.asc
}

export function useFilters(models: PricingModel[]) {
  const search = useSearch({ from: '/pricing/' })
  const navigate = useNavigate({ from: '/pricing/' })
  const updateFilters = useCallback(
    (updates: Partial<typeof search>) =>
      navigate({
        search: (previous) => ({ ...previous, ...updates }),
        replace: true,
        resetScroll: false,
      }),
    [navigate]
  )

  // Only in-progress typing is local. Links and browser navigation restore the
  // same committed filters, including when the category hasn't changed.
  const [draft, setDraft] = useState<string>()
  const debouncedDraft = useDebounce(draft, 200)
  const searchInput = draft ?? search.search ?? ''
  useEffect(() => {
    if (draft === undefined || draft !== debouncedDraft) return
    void updateFilters({ search: draft || undefined }).then(() => {
      setDraft((current) => (current === draft ? undefined : current))
    })
  }, [draft, debouncedDraft, updateFilters])

  const categoryFilter = search.category ?? FILTER_ALL
  const familyFilter = search.family || ALL_MODEL_FAMILIES
  const groupFilter = search.group || FILTER_ALL
  const unitFilter: UnitFilter = search.unit ?? FILTER_ALL
  const viewMode =
    search.view === VIEW_MODES.TABLE ? VIEW_MODES.TABLE : VIEW_MODES.CARD
  const tokenUnit: TokenUnit =
    search.tokenUnit === 'K' ? 'K' : DEFAULT_TOKEN_UNIT
  const showRechargePrice = search.rechargePrice === true

  const prices = useMemo(
    () => new Map(models.map((model) => [model, getCatalogPrices(model)])),
    [models]
  )
  const matchingModels = useMemo(
    () =>
      filterAndSortModels(models, {
        search: search.search ?? '',
        group: groupFilter,
        vendor: search.vendor || FILTER_ALL,
        quotaType: search.quotaType || FILTER_ALL,
        endpointType: search.endpointType || FILTER_ALL,
        tag: search.tag || FILTER_ALL,
      }),
    [
      models,
      search.search,
      groupFilter,
      search.vendor,
      search.quotaType,
      search.endpointType,
      search.tag,
    ]
  )

  // Category totals describe the same search and group, before refinements.
  const categoryCounts = useMemo(
    () => countModelCategories(matchingModels),
    [matchingModels]
  )
  const { candidates, unitCounts, priceCounts, matchingCount } = useMemo(() => {
    let matchingCount = 0
    const unitCounts: Record<BillingUnit, number> = {
      request: 0,
      second: 0,
      image: 0,
      token: 0,
    }
    const priceCounts: Partial<Record<PriceKind, number>> = {}
    const candidates = matchingModels.map((model) => {
      const category = getModelCategory(model)
      const quote = prices.get(model) ?? {}
      const inCategory =
        categoryFilter === FILTER_ALL || categoryFilter === category
      const inFamily =
        familyFilter === ALL_MODEL_FAMILIES ||
        familyFilter === getModelFamilyKey(model)
      if (inCategory && inFamily) {
        matchingCount++
        for (const unit of BILLING_UNITS) {
          if (hasBillingUnit(quote, unit)) unitCounts[unit]++
        }
        for (const { kind } of PRICE_SORTS) {
          if (quote[kind] !== undefined) {
            priceCounts[kind] = (priceCounts[kind] ?? 0) + 1
          }
        }
      }
      return { model, category, quote, inCategory, inFamily }
    })
    return { candidates, unitCounts, priceCounts, matchingCount }
  }, [matchingModels, prices, categoryFilter, familyFilter])

  const requestedSort = sortForUnit(
    search.sort ?? SORT_OPTIONS.FAMILY,
    unitFilter,
    priceCounts
  )
  const priceKind = getPriceSort(requestedSort)?.kind
  const comparableKind = search.comparable ? priceKind : undefined
  const { familyModels, results } = useMemo(() => {
    const familyModels: PricingModel[] = []
    const results: PricingModel[] = []
    for (const item of candidates) {
      if (!item.inCategory) continue
      if (
        unitFilter !== FILTER_ALL &&
        !hasBillingUnit(item.quote, unitFilter)
      ) {
        continue
      }
      if (comparableKind && item.quote[comparableKind] === undefined) continue
      familyModels.push(item.model)
      if (item.inFamily) results.push(item.model)
    }
    return { familyModels, results }
  }, [candidates, unitFilter, comparableKind])

  const setCategoryFilter = (category: ModelCategoryFilter) => {
    if (category === FILTER_ALL) {
      return updateFilters({
        category: undefined,
        family: undefined,
        unit: undefined,
        comparable: undefined,
      })
    }

    // Keep compatible choices when switching categories. A shared link or a
    // search with no matches must never silently lose its selected filters.
    const changes: Partial<typeof search> = { category }
    let scope = candidates.filter((item) => item.category === category)
    if (!scope.length) return updateFilters(changes)
    const family = scope.filter((item) => item.inFamily)
    if (family.length) scope = family
    else changes.family = undefined
    if (unitFilter !== FILTER_ALL) {
      const unit = scope.filter((item) =>
        hasBillingUnit(item.quote, unitFilter)
      )
      if (unit.length) scope = unit
      else changes.unit = undefined
    }
    if (
      priceKind &&
      !scope.some((item) => item.quote[priceKind] !== undefined)
    ) {
      changes.sort = undefined
      changes.comparable = undefined
    }
    return updateFilters(changes)
  }

  // Keep an explicit comparison filter removable even when it has no matches.
  // A sort alone should never leave a nonempty list ordered by a missing price.
  const sortBy =
    results.length && priceKind && !priceCounts[priceKind]
      ? SORT_OPTIONS.FAMILY
      : requestedSort
  useEffect(() => {
    if (!results.length || !search.sort || search.sort === sortBy) return
    void updateFilters({
      sort: sortBy === SORT_OPTIONS.FAMILY ? undefined : sortBy,
    })
  }, [results.length, search.sort, sortBy, updateFilters])

  const filteredModels = useMemo(
    () => sortModels(results, sortBy, groupFilter, prices),
    [results, sortBy, groupFilter, prices]
  )

  const appliedFilters = CATALOG_FILTER_KEYS.flatMap((key) => {
    const value = search[key]
    return value && value !== FILTER_ALL ? [{ key, value }] : []
  })
  const hasActiveFilters = Boolean(
    searchInput || search.sort || search.unit || appliedFilters.length
  )

  const clearFilters = (allCategories = false) => {
    setDraft(undefined)
    void updateFilters({
      category: allCategories ? undefined : search.category,
      search: undefined,
      sort: undefined,
      unit: undefined,
      comparable: undefined,
      family: undefined,
      group: undefined,
      vendor: undefined,
      quotaType: undefined,
      endpointType: undefined,
      tag: undefined,
    })
  }

  return {
    categoryFilter,
    categoryCounts,
    familyFilter,
    familyModels,
    unitFilter,
    unitCounts,
    comparableOnly: Boolean(comparableKind),
    setComparableOnly: (value: boolean) =>
      updateFilters({ comparable: value || undefined }),
    groupFilter,
    searchInput,
    sortBy,
    priceCounts,
    appliedFilters,
    removeFilter: (key: CatalogFilterKey) =>
      updateFilters({ [key]: undefined }),
    tokenUnit,
    viewMode,
    showRechargePrice,
    filteredModels,
    hasActiveFilters,
    resultKey: JSON.stringify([
      categoryFilter,
      familyFilter,
      groupFilter,
      unitFilter,
      comparableKind,
      search.search,
      sortBy,
      search.vendor,
      search.quotaType,
      search.tag,
      search.endpointType,
    ]),
    setSearchInput: setDraft,
    clearSearch: () => {
      setDraft(undefined)
      void updateFilters({ search: undefined })
    },
    clearFilters: () => clearFilters(),
    clearAllFilters: () => clearFilters(true),
    setCategoryFilter,
    setFamilyFilter: useCallback(
      (family: string) =>
        updateFilters({
          family: family === ALL_MODEL_FAMILIES ? undefined : family,
        }),
      [updateFilters]
    ),
    setGroupFilter: useCallback(
      (group: string) =>
        updateFilters({ group: group === FILTER_ALL ? undefined : group }),
      [updateFilters]
    ),
    setUnitFilter: (unit: UnitFilter) =>
      updateFilters({
        unit: unit === FILTER_ALL ? undefined : unit,
        sort:
          sortBy === SORT_OPTIONS.FAMILY
            ? undefined
            : sortForUnit(sortBy, unit, priceCounts),
        comparable: undefined,
      }),
    setSortBy: (sort: SortOption) => {
      const nextKind = getPriceSort(sort)?.kind
      // Picking a different price selects its quotes. Reversing the same
      // comparison keeps the user's choice to include other models.
      const scopeCount =
        unitFilter === FILTER_ALL ? matchingCount : unitCounts[unitFilter]
      const comparable =
        nextKind &&
        (nextKind === priceKind
          ? search.comparable
          : (priceCounts[nextKind] ?? 0) < scopeCount)
      return updateFilters({
        sort: sort === SORT_OPTIONS.FAMILY ? undefined : sort,
        comparable: comparable ? true : undefined,
      })
    },
    setTokenUnit: (unit: TokenUnit) =>
      updateFilters({
        tokenUnit: unit === DEFAULT_TOKEN_UNIT ? undefined : unit,
      }),
    setViewMode: (view: ViewMode) =>
      updateFilters({ view: view === VIEW_MODES.CARD ? undefined : view }),
    setShowRechargePrice: (value: boolean) =>
      updateFilters({ rechargePrice: value || undefined }),
  }
}
