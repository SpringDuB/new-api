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
import type { Table } from '@tanstack/react-table'
import { ChevronDown, Loader2, SlidersHorizontal } from 'lucide-react'
import { useState, type ComponentProps, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import {
  DataTableMobileFilterPanel,
  DataTableViewOptions,
} from '@/components/data-table'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from '@/components/ui/drawer'
import { Input } from '@/components/ui/input'
import { useMediaQuery } from '@/hooks'
import { cn } from '@/lib/utils'

import '@/styles/stolas-activity.css'

interface LogsFilterToolbarProps<TData> {
  table: Table<TData>
  primaryFilters: ReactNode
  advancedFilters?: ReactNode
  compactFilters?: boolean
  compactMobile?: boolean
  mobilePinnedFilters?: ReactNode
  mobileFilters?: ReactNode
  mobileFilterCount?: number
  stats?: ReactNode
  actionStart?: ReactNode
  actionEnd?: ReactNode
  viewToggle?: ReactNode
  hasActiveFilters: boolean
  hasAdvancedActiveFilters?: boolean
  advancedFilterCount?: number
  searchLoading?: boolean
  onReset: () => void
  onSearch: () => void
  className?: string
}

interface LogsFilterFieldProps {
  children: ReactNode
  wide?: boolean
  className?: string
}

export function LogsFilterField(props: LogsFilterFieldProps) {
  return (
    <div
      className={cn(
        'min-w-0 [&_[data-slot=select-trigger]]:w-full [&_[data-slot=select-trigger]]:text-sm [&_[data-slot=select-value]]:leading-5',
        props.wide && 'sm:col-span-2',
        props.className
      )}
    >
      {props.children}
    </div>
  )
}

export function LogsFilterInput(props: ComponentProps<typeof Input>) {
  return (
    <Input
      {...props}
      autoComplete='off'
      className={cn('h-8 min-w-0 text-sm leading-5', props.className)}
    />
  )
}

export function LogsFilterToolbar<TData>(props: LogsFilterToolbarProps<TData>) {
  const { t } = useTranslation()
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false)
  const isMobile = useMediaQuery('(max-width: 640px)')

  const hasAdvancedFilters = props.advancedFilters != null
  const activeAdvancedCount =
    props.advancedFilterCount ?? (props.hasAdvancedActiveFilters ? 1 : 0)
  const activeMobileFilterCount = props.mobileFilterCount ?? activeAdvancedCount

  const handleMobileReset = () => {
    props.onReset()
    setMobileFiltersOpen(false)
  }

  const handleMobileSearch = () => {
    props.onSearch()
    setMobileFiltersOpen(false)
  }

  const filterLabel = t(props.compactFilters ? 'More filters' : 'Filter')
  const resetButton = (
    <Button
      type='button'
      variant={props.compactFilters ? 'ghost' : 'outline'}
      onClick={props.onReset}
      disabled={!props.hasActiveFilters}
    >
      {t('Reset')}
    </Button>
  )
  const searchButton = (
    <Button
      type='button'
      onClick={props.onSearch}
      disabled={props.searchLoading}
      aria-busy={props.searchLoading}
    >
      {props.searchLoading && (
        <Loader2 aria-hidden='true' className='animate-spin' />
      )}
      {t('Search')}
    </Button>
  )
  const viewActions = (
    <>
      {props.actionStart}
      {props.actionEnd}
      <DataTableViewOptions table={props.table} />
      {props.viewToggle}
    </>
  )

  const advancedToggle = hasAdvancedFilters ? (
    <Button
      type='button'
      variant={props.compactFilters ? 'outline' : 'ghost'}
      onClick={() => setAdvancedOpen((open) => !open)}
      aria-expanded={advancedOpen}
      className={cn(
        'text-muted-foreground hover:text-foreground gap-1 px-2',
        props.hasAdvancedActiveFilters &&
          !advancedOpen &&
          'text-primary hover:text-primary'
      )}
    >
      <SlidersHorizontal aria-hidden='true' className='size-3.5' />
      {filterLabel}
      {activeAdvancedCount > 0 && (
        <Badge className='ml-0.5 size-5 justify-center p-0 text-[10px]'>
          {activeAdvancedCount}
        </Badge>
      )}
      <ChevronDown
        className={cn(
          'size-3.5 transition-transform duration-200',
          advancedOpen && 'rotate-180'
        )}
      />
    </Button>
  ) : null

  if (isMobile && props.mobilePinnedFilters != null) {
    return (
      <Drawer open={mobileFiltersOpen} onOpenChange={setMobileFiltersOpen}>
        <DataTableMobileFilterPanel
          compact={props.compactMobile}
          className={cn('stolas-activity-filters', props.className)}
          actions={
            <>
              {!props.compactFilters && props.actionStart}
              {(!props.compactFilters || hasAdvancedFilters) && (
                <DrawerTrigger asChild>
                  <Button
                    type='button'
                    variant='ghost'
                    aria-label={filterLabel}
                    className={cn(
                      'text-muted-foreground hover:text-foreground gap-1 px-2',
                      props.compactMobile && 'min-h-9 gap-1.5',
                      activeMobileFilterCount > 0 &&
                        'text-primary hover:text-primary'
                    )}
                  >
                    {props.compactFilters && (
                      <SlidersHorizontal
                        aria-hidden='true'
                        className='size-3.5'
                      />
                    )}
                    {filterLabel}
                    {activeMobileFilterCount > 0 && (
                      <Badge
                        className={cn(
                          !props.compactMobile &&
                            'ml-0.5 size-5 justify-center p-0 text-[10px]'
                        )}
                      >
                        {activeMobileFilterCount}
                      </Badge>
                    )}
                  </Button>
                </DrawerTrigger>
              )}
              {props.compactFilters && props.hasActiveFilters && resetButton}
              {searchButton}
              {!props.compactFilters && (
                <>
                  {props.actionEnd}
                  <DataTableViewOptions table={props.table} />
                  {props.viewToggle}
                </>
              )}
            </>
          }
        >
          {props.compactMobile ? (
            <div className='flex min-w-0 flex-col gap-2.5'>
              {!props.compactFilters && props.stats}
              <div className='w-full min-w-0 [&_button]:min-h-9'>
                {props.mobilePinnedFilters}
              </div>
            </div>
          ) : (
            <div className='grid gap-2'>
              <div className='grid gap-2'>{props.mobilePinnedFilters}</div>
              {props.stats}
            </div>
          )}
        </DataTableMobileFilterPanel>

        {props.compactFilters && (
          <div className='stolas-activity-log-tools stolas-activity-log-tools-mobile'>
            {props.stats}
            <div className='stolas-activity-log-view-actions'>
              {viewActions}
            </div>
          </div>
        )}

        <DrawerContent className='max-h-[85dvh] p-0'>
          <div className='mx-auto flex w-full max-w-md flex-1 flex-col overflow-hidden'>
            <DrawerHeader className='border-border/70 border-b px-4 py-3 text-left'>
              <DrawerTitle>{filterLabel}</DrawerTitle>
              <DrawerDescription>
                {t('Adjust filters, then search to refresh the logs.')}
              </DrawerDescription>
            </DrawerHeader>
            <div className='flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 py-3'>
              {props.mobileFilters ?? (
                <>
                  {props.primaryFilters}
                  {props.advancedFilters}
                </>
              )}
            </div>
            <DrawerFooter className='border-border/70 grid grid-cols-2 gap-2 border-t px-4 py-3'>
              <Button
                type='button'
                variant='outline'
                onClick={handleMobileReset}
                disabled={!props.hasActiveFilters}
              >
                {t('Reset')}
              </Button>
              <Button
                type='button'
                onClick={handleMobileSearch}
                disabled={props.searchLoading}
              >
                {props.searchLoading && <Loader2 className='animate-spin' />}
                {t('Search')}
              </Button>
            </DrawerFooter>
          </div>
        </DrawerContent>
      </Drawer>
    )
  }

  return (
    <div
      className={cn(
        'stolas-activity-filters',
        props.compactFilters && 'stolas-activity-filters-compact',
        props.className
      )}
    >
      <div className='stolas-activity-quick-row'>
        <div className='stolas-activity-quick-fields'>
          {props.primaryFilters}
        </div>
        <div className='stolas-activity-filter-actions'>
          {!props.compactFilters && props.actionStart}
          {advancedToggle}
          {resetButton}
          {searchButton}
          {!props.compactFilters && (
            <>
              {props.actionEnd}
              <DataTableViewOptions table={props.table} />
              {props.viewToggle}
            </>
          )}
        </div>
        {props.compactFilters && !props.stats && (
          <div className='stolas-activity-log-view-actions'>{viewActions}</div>
        )}
      </div>
      {advancedOpen && props.advancedFilters && (
        <div className='stolas-activity-expanded-filters'>
          {props.advancedFilters}
        </div>
      )}
      {props.stats && (
        <div
          className={cn(
            'stolas-activity-stats-row',
            props.compactFilters && 'stolas-activity-log-tools'
          )}
        >
          {props.stats}
          {props.compactFilters && (
            <div className='stolas-activity-log-view-actions'>
              {viewActions}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
