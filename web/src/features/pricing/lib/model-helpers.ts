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
import { EXCLUDED_GROUPS, FILTER_ALL, QUOTA_TYPE_VALUES } from '../constants'
import type { CatalogImageSpec, CatalogVideoSpec, PricingModel } from '../types'

// ----------------------------------------------------------------------------
// Model Helper Utilities
// ----------------------------------------------------------------------------

/**
 * Get available groups for a model
 */
export function getAvailableGroups(
  model: PricingModel,
  usableGroup: Record<string, { desc: string; ratio: number }>
): string[] {
  const modelEnableGroups = Array.isArray(model.enable_groups)
    ? model.enable_groups
    : []

  return Object.keys(usableGroup)
    .filter((g) => !EXCLUDED_GROUPS.includes(g))
    .filter((g) => modelEnableGroups.includes(g))
}

/**
 * Read a configured group ratio while preserving valid zero ratios.
 */
export function getConfiguredGroupRatio(
  groupRatio: Record<string, number>,
  group: string
): number {
  const ratio = groupRatio[group]
  return typeof ratio === 'number' && Number.isFinite(ratio) ? ratio : 1
}

/**
 * Resolve the group ratio used by model square summary prices.
 *
 * When no specific group is selected, the model square shows the best price
 * available to the viewer. When a group filter is active, it shows that
 * group's price instead.
 */
export function getDisplayGroupRatio(
  model: PricingModel,
  selectedGroup?: string
): number {
  const modelEnableGroups = Array.isArray(model.enable_groups)
    ? model.enable_groups
    : []
  const groupRatio = model.group_ratio || {}

  if (
    selectedGroup &&
    selectedGroup !== FILTER_ALL &&
    modelEnableGroups.includes(selectedGroup)
  ) {
    return getConfiguredGroupRatio(groupRatio, selectedGroup)
  }

  if (modelEnableGroups.length === 0) {
    return 1
  }

  let minRatio = Number.POSITIVE_INFINITY

  for (const group of modelEnableGroups) {
    const ratio = groupRatio[group]
    if (
      typeof ratio === 'number' &&
      Number.isFinite(ratio) &&
      ratio < minRatio
    ) {
      minRatio = ratio
    }
  }

  return minRatio === Number.POSITIVE_INFINITY ? 1 : minRatio
}

/**
 * Replace model placeholder in endpoint path
 */
export function replaceModelInPath(path: string, modelName: string): string {
  return path.replaceAll('{model}', modelName)
}

/**
 * Check if model is token-based pricing
 */
export function isTokenBasedModel(model: PricingModel): boolean {
  return model.quota_type === QUOTA_TYPE_VALUES.TOKEN
}

// K labels refer to canvas width, p labels to height (2K/4K ≈ 1080p/2160p).
export function resolutionHeight(value: string): number {
  const match = /^(\d+(?:\.\d+)?)([pk])$/i.exec(value)
  if (!match) {
    return /^\d+(?:\.\d+)?$/.test(value)
      ? Number(value)
      : Number.MAX_SAFE_INTEGER
  }
  return Number(match[1]) * (match[2].toLowerCase() === 'k' ? 540 : 1)
}

/** The catalog order and the initial card must use the same specification. */
export function selectVideoSpecs(
  specs: CatalogVideoSpec[],
  resolution?: string,
  duration?: string
) {
  const resolutions = [...new Set(specs.map((s) => s.resolution))].sort(
    (a, b) => resolutionHeight(a) - resolutionHeight(b)
  )
  const activeResolution =
    resolution && resolutions.includes(resolution)
      ? resolution
      : (specs.find((spec) => spec.preferred)?.resolution ?? resolutions[0])
  const rows = specs.filter((s) => s.resolution === activeResolution)
  const durations = new Map<string, CatalogVideoSpec['duration_label']>()
  for (const row of rows) {
    if (row.duration_tier && !durations.has(row.duration_tier)) {
      durations.set(row.duration_tier, row.duration_label)
    }
  }
  const activeDuration =
    duration && durations.has(duration)
      ? duration
      : durations.keys().next().value
  const selected = rows.filter(
    (row) => !row.duration_tier || row.duration_tier === activeDuration
  )
  return { resolutions, activeResolution, durations, activeDuration, selected }
}

export function selectImageSpecs(
  specs: CatalogImageSpec[],
  size?: string,
  action?: string
) {
  const sizes = [
    ...new Set(specs.map((s) => s.resolution ?? s.imageSize ?? '')),
  ].sort((a, b) => resolutionHeight(a) - resolutionHeight(b))
  const activeSize =
    size !== undefined && sizes.includes(size) ? size : sizes[0]
  const options = specs.filter(
    (s) => (s.resolution ?? s.imageSize ?? '') === activeSize
  )
  const actions = [...new Set(options.map((s) => s.action ?? ''))]
  const activeAction =
    action !== undefined && actions.includes(action) ? action : actions[0]
  const selected = options.filter((s) => (s.action ?? '') === activeAction)
  return { sizes, activeSize, actions, activeAction, selected }
}

/** Collect catalog rows with the same customer-facing price terms. */
export function groupSpecQuotes<T>(rows: T[], quoteKey: (row: T) => string) {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const key = quoteKey(row)
    const group = groups.get(key)
    if (group) group.push(row)
    else groups.set(key, [row])
  }
  return groups
}
