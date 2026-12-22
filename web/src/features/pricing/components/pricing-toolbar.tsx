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
import { Cancel01Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { RotateCcw, SlidersHorizontal } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import {
  BILLING_UNITS,
  getQuotaTypeLabels,
  getPriceSort,
  priceUnit,
  type BillingUnit,
  type CatalogFilterKey,
  type UnitFilter,
  type ViewMode,
} from '../constants'
import type {
  ModelCategoryCounts,
  ModelCategoryFilter as CategoryFilter,
} from '../lib/model-categories'
import { UNASSIGNED_MODEL_FAMILY } from '../lib/model-families'
import type { TokenUnit } from '../types'
import { ModelCategoryFilter } from './model-category-filter'
import { PricingDisplaySettings } from './pricing-display-settings'
import { PricingSort, type PricingSortProps } from './pricing-sort'

export interface PricingToolbarProps extends PricingSortProps {
  resultKey: string
  categoryFilter: CategoryFilter
  categoryCounts: ModelCategoryCounts
  onCategoryChange: (value: CategoryFilter) => void
  search?: React.ReactNode
  compactFilters?: React.ReactNode
  activity?: React.ReactNode
  filteredCount: number
  comparableOnly: boolean
  onComparableChange: (value: boolean) => void
  unitCounts: Record<BillingUnit, number>
  onUnitChange: (value: UnitFilter) => void
  appliedFilters: { key: CatalogFilterKey; value: string }[]
  onRemoveFilter: (key: CatalogFilterKey) => void
  tokenUnit: TokenUnit
  onTokenUnitChange: (value: TokenUnit) => void
  showRechargePrice: boolean
  onRechargePriceChange: (value: boolean) => void
  viewMode: ViewMode
  onViewModeChange: (value: ViewMode) => void
  hasActiveFilters: boolean
  onClearFilters: () => void
}

export function PricingToolbar(props: PricingToolbarProps) {
  const { t, i18n } = useTranslation()
  const [displayOpen, setDisplayOpen] = useState(false)
  const panel = useRef<HTMLElement>(null)
  const previousResults = useRef(props.resultKey)
  useLayoutEffect(() => {
    if (previousResults.current === props.resultKey) return
    previousResults.current = props.resultKey
    const element = panel.current
    if (element && element.getBoundingClientRect().bottom < 0) {
      element.scrollIntoView({ block: 'start' })
    }
  }, [props.resultKey])
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const total = props.categoryCounts[props.categoryFilter]
  const count = formatNumber(props.filteredCount, locale)
  const resultLabel = props.filteredCount === 1 ? t('model') : t('models')
  const unitLabels = {
    all: t('All'),
    request: t('Per-request'),
    second: t('Per second'),
    image: t('Per image'),
    token: t('Per-token'),
  }
  const priceSort = getPriceSort(props.sortBy)
  const comparable = priceSort && (props.priceCounts[priceSort.kind] ?? 0)
  const showComparison =
    comparable !== undefined &&
    (props.comparableOnly ||
      (comparable > 0 && comparable < props.filteredCount))
  const comparisonUnit = priceSort && priceUnit(priceSort.kind)
  const activeUnit =
    props.comparableOnly &&
    comparisonUnit &&
    comparable === props.unitCounts[comparisonUnit]
      ? comparisonUnit
      : props.unitFilter
  const units = BILLING_UNITS.filter(
    (unit) => props.unitCounts[unit] > 0 || unit === activeUnit
  )

  return (
    <>
      <section
        ref={panel}
        className='stolas-catalog-toolbar'
        aria-label={t('Filter')}
      >
        <div className='stolas-catalog-discovery'>
          <ModelCategoryFilter
            value={props.categoryFilter}
            counts={props.categoryCounts}
            onChange={props.onCategoryChange}
          />
          <div className='stolas-catalog-discovery-search'>{props.search}</div>
        </div>
        {props.compactFilters}
        <div className='stolas-catalog-refine'>
          {units.length > 0 && (
            <>
              <span className='stolas-catalog-filter-label'>
                {t('Billing unit')}
              </span>
              <ToggleGroup
                aria-label={t('Billing unit')}
                spacing={1}
                size='sm'
                className='stolas-catalog-units'
                value={[activeUnit]}
                onValueChange={([value]) => {
                  const unit = units.find((item) => item === value)
                  props.onUnitChange(unit ?? 'all')
                }}
              >
                {['all' as const, ...units].map((unit) => (
                  <ToggleGroupItem key={unit} value={unit}>
                    {unitLabels[unit]}
                    {unit !== 'all' && (
                      <span className='text-xs tabular-nums'>
                        {formatNumber(props.unitCounts[unit], locale)}
                      </span>
                    )}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </>
          )}
          {props.hasActiveFilters && (
            <Button
              type='button'
              variant='ghost'
              size='sm'
              className='ms-auto'
              onClick={props.onClearFilters}
            >
              <RotateCcw data-icon='inline-start' aria-hidden='true' />
              {t('Reset')}
            </Button>
          )}
        </div>
        <PricingSort
          unitFilter={props.unitFilter}
          priceCounts={props.priceCounts}
          sortBy={props.sortBy}
          onSortChange={props.onSortChange}
        />
        {showComparison && (
          <div className='stolas-catalog-comparison'>
            <Label className='stolas-catalog-comparable'>
              <Checkbox
                checked={props.comparableOnly}
                onCheckedChange={props.onComparableChange}
              />
              {t('Comparable prices only')}
            </Label>
            <span className='text-muted-foreground text-xs tabular-nums'>
              {comparable === 1
                ? t('1 comparable price')
                : t('{{amount}} comparable prices', {
                    amount: formatNumber(comparable, locale),
                  })}
            </span>
          </div>
        )}
        {props.appliedFilters.length > 0 && (
          <div className='flex min-w-0 flex-wrap items-center gap-1.5'>
            <AppliedFilters
              appliedFilters={props.appliedFilters}
              onRemoveFilter={props.onRemoveFilter}
            />
          </div>
        )}
      </section>
      <div className='stolas-catalog-toolbar-bottom'>
        <div className='stolas-catalog-result-meta'>
          <p
            className='text-foreground text-sm font-semibold tabular-nums'
            role='status'
            aria-label={t('Models')}
            aria-atomic='true'
          >
            {props.filteredCount < total
              ? t('{{amount}} of {{total}} models', {
                  amount: count,
                  total: formatNumber(total, locale),
                })
              : `${count} ${resultLabel}`}
          </p>
          {props.activity}
        </div>
        <div className='stolas-catalog-toolbar-actions'>
          <Button
            type='button'
            variant='outline'
            title={t('Display')}
            aria-label={t('Display')}
            className='stolas-catalog-display'
            onClick={() => setDisplayOpen(true)}
          >
            <SlidersHorizontal data-icon='inline-start' aria-hidden='true' />
            <span>{t('Display')}</span>
          </Button>
        </div>
      </div>
      <Dialog
        open={displayOpen}
        onOpenChange={setDisplayOpen}
        title={t('Display')}
        contentClassName='sm:max-w-md'
      >
        <PricingDisplaySettings
          tokenUnit={props.tokenUnit}
          onTokenUnitChange={props.onTokenUnitChange}
          showRechargePrice={props.showRechargePrice}
          onRechargePriceChange={props.onRechargePriceChange}
          viewMode={props.viewMode}
          onViewModeChange={props.onViewModeChange}
        />
      </Dialog>
    </>
  )
}

function AppliedFilters(
  props: Pick<PricingToolbarProps, 'appliedFilters' | 'onRemoveFilter'>
) {
  const { t } = useTranslation()
  const labels = {
    family: t('Model series'),
    group: t('Groups'),
    vendor: t('Vendor'),
    quotaType: t('Pricing Type'),
    endpointType: t('Endpoint Type'),
    tag: t('Tag'),
  }
  const quotaLabels = getQuotaTypeLabels(t)
  return props.appliedFilters.map(({ key, value }) => {
    let label = value
    if (key === 'family') {
      label =
        value === UNASSIGNED_MODEL_FAMILY
          ? t('Unassigned series')
          : value.replace(/^series:/, '')
    }
    if (
      key === 'quotaType' &&
      (value === 'task' || value === 'request' || value === 'token')
    ) {
      label = quotaLabels[value]
    }
    return (
      <Button
        key={key}
        type='button'
        variant='secondary'
        size='sm'
        className='max-w-full min-w-0'
        aria-label={`${t('Remove filter')} · ${labels[key]} · ${label}`}
        title={`${labels[key]} · ${label}`}
        onClick={() => props.onRemoveFilter(key)}
      >
        <span className='text-muted-foreground'>{labels[key]}</span>
        <span className='truncate'>{label}</span>
        <HugeiconsIcon
          icon={Cancel01Icon}
          data-icon='inline-end'
          aria-hidden='true'
        />
      </Button>
    )
  })
}
