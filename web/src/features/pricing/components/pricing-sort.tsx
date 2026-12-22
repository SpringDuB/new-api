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
  ArrowDown02Icon,
  ArrowUp02Icon,
  Sorting01Icon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import {
  getSortLabels,
  getPriceSort,
  priceUnit,
  PRICE_SORTS,
  SORT_OPTIONS,
  type PriceKind,
  type SortOption,
  type UnitFilter,
} from '../constants'

export interface PricingSortProps {
  unitFilter: UnitFilter
  priceCounts: Partial<Record<PriceKind, number>>
  sortBy: SortOption
  onSortChange: (value: SortOption) => void
}

export function PricingSort(props: PricingSortProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const sortLabels = getSortLabels(t)
  const general = [
    SORT_OPTIONS.FAMILY,
    SORT_OPTIONS.RECOMMENDED,
    SORT_OPTIONS.NAME,
  ].map((value) => ({ value, label: sortLabels[value] }))
  const priceSort = getPriceSort(props.sortBy)
  const prices = PRICE_SORTS.flatMap(({ kind, asc, desc }) => {
    if (props.unitFilter !== 'all' && priceUnit(kind) !== props.unitFilter) {
      return []
    }
    const count = props.priceCounts[kind] ?? 0
    if (!count && kind !== priceSort?.kind) return []
    return [{ value: asc, desc, label: sortLabels[asc], count }]
  })
  const singlePrice = prices.length === 1 ? prices[0] : undefined
  const byName =
    props.sortBy === SORT_OPTIONS.NAME ||
    props.sortBy === SORT_OPTIONS.NAME_DESC
  const descending =
    props.sortBy === SORT_OPTIONS.NAME_DESC || priceSort?.desc === props.sortBy
  const reverseLabel = descending
    ? t('Switch to ascending order')
    : t('Switch to descending order')

  const directionIcon = descending ? ArrowDown02Icon : ArrowUp02Icon
  const directionLabel = descending ? t('High to low') : t('Low to high')
  const activeMode = byName ? SORT_OPTIONS.NAME : props.sortBy

  return (
    <div
      className='stolas-catalog-sort-group'
      role='group'
      aria-label={t('Sort')}
    >
      <span className='stolas-catalog-filter-label'>{t('Sort')}</span>
      <ToggleGroup
        size='sm'
        spacing={1}
        className='stolas-catalog-sort-modes'
        value={priceSort ? [priceSort.asc] : [activeMode]}
        onValueChange={([value]) => {
          if (
            singlePrice &&
            (value === singlePrice.value || (!value && priceSort))
          ) {
            props.onSortChange(
              priceSort && !descending ? singlePrice.desc : singlePrice.value
            )
            return
          }
          if (!value && byName) {
            props.onSortChange(
              descending ? SORT_OPTIONS.NAME : SORT_OPTIONS.NAME_DESC
            )
            return
          }
          const choice = general.find((item) => item.value === value)
          if (choice) props.onSortChange(choice.value)
        }}
      >
        {general.map(({ value, label }) => {
          const name = value === SORT_OPTIONS.NAME
          return (
            <ToggleGroupItem
              key={value}
              value={value}
              aria-label={label}
              title={name && byName ? reverseLabel : undefined}
              aria-description={name && byName ? reverseLabel : undefined}
            >
              {label}
              {name && (
                <HugeiconsIcon
                  icon={byName ? directionIcon : Sorting01Icon}
                  aria-hidden='true'
                  data-icon='inline-end'
                />
              )}
            </ToggleGroupItem>
          )
        })}
        {singlePrice && (
          <ToggleGroupItem
            value={singlePrice.value}
            aria-label={singlePrice.label}
            title={priceSort ? reverseLabel : undefined}
            aria-description={priceSort ? reverseLabel : undefined}
            disabled={!singlePrice.count}
          >
            {singlePrice.label}
            <HugeiconsIcon
              icon={priceSort ? directionIcon : Sorting01Icon}
              aria-hidden='true'
              data-icon='inline-end'
            />
            {priceSort && <span>{directionLabel}</span>}
          </ToggleGroupItem>
        )}
      </ToggleGroup>
      {prices.length > 1 && (
        <ButtonGroup
          className='stolas-catalog-price-sort'
          aria-label={t('Price')}
        >
          <Select
            items={prices}
            value={priceSort?.asc ?? null}
            onValueChange={(value) => {
              if (value) props.onSortChange(value)
            }}
          >
            <SelectTrigger
              aria-label={t('Filter and sort by price')}
              className='stolas-catalog-sort'
              data-active={priceSort ? 'true' : undefined}
            >
              <SelectValue
                className='min-w-0 font-medium'
                placeholder={t('Price')}
              />
            </SelectTrigger>
            <SelectContent
              align='start'
              alignItemWithTrigger={false}
              className='w-max max-w-[calc(100vw-2rem)] min-w-52'
            >
              <SelectGroup>
                <SelectLabel>{t('Filter and sort by price')}</SelectLabel>
                {prices.map((option) => (
                  <SelectItem
                    key={option.value}
                    value={option.value}
                    className='min-h-10'
                    aria-label={option.label}
                    disabled={!option.count}
                  >
                    <span className='flex-1 whitespace-normal'>
                      {option.label}
                    </span>
                    <span className='text-muted-foreground ms-auto self-center ps-3 text-xs tabular-nums'>
                      {formatNumber(option.count, locale)}
                    </span>
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {priceSort && (
            <Button
              type='button'
              variant='outline'
              size='sm'
              disabled={!props.priceCounts[priceSort.kind]}
              title={reverseLabel}
              aria-label={reverseLabel}
              onClick={() =>
                props.onSortChange(descending ? priceSort.asc : priceSort.desc)
              }
            >
              <HugeiconsIcon
                icon={directionIcon}
                aria-hidden='true'
                data-icon='inline-start'
              />
              <span>{directionLabel}</span>
            </Button>
          )}
        </ButtonGroup>
      )}
    </div>
  )
}
