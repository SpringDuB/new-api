import {
  getCoreRowModel,
  getPaginationRowModel,
  useReactTable,
  type ColumnDef,
} from '@tanstack/react-table'
import { Search } from 'lucide-react'
import { useState, useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { DataTablePage } from '@/components/data-table'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Input } from '@/components/ui/input'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { ModelPricingPanel } from '@/features/model-pricing/model-pricing-panel'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import { unitLabels, type ConfigState } from './config-types'

export function PublishedModelList(props: {
  state: ConfigState
  onConfigure: (model: string) => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [search, setSearch] = useState('')
  const [unit, setUnit] = useState('all')
  const [pricing, setPricing] = useState('')
  const all = useMemo(
    () =>
      Object.keys(props.state.routes).map((id) => {
        const defaults = props.state.meta.modelDefaults?.[id]
        const expression = props.state.prices[id] ?? defaults?.billingExpr ?? ''
        const profile = props.state.meta.usageProfiles?.find((item) =>
          item.models.includes(id)
        )
        const schema = profile?.schema ?? props.state.meta.usageSchema ?? {}
        const units = new Set<string>()
        for (const [key, field] of Object.entries(schema)) {
          if (
            field.type !== 'number' ||
            (expression && !expression.includes(`u("${key}")`))
          ) {
            continue
          }
          if (field.unit === 'count') {
            units.add(key.includes('image') ? 'image' : 'request')
          } else if (field.unit === 'token') units.add('million_tokens')
          else if (field.unit) units.add(field.unit)
        }
        return {
          id,
          name: defaults?.displayName || id,
          units: [...units],
          routes: props.state.routes[id],
          vendor: defaults?.vendor ?? '',
          priced: !!expression,
        }
      }),
    [props.state]
  )
  const data = useMemo(
    () =>
      all.filter(
        (row) =>
          (unit === 'all' || row.units.includes(unit)) &&
          [row.id, row.name, row.vendor, ...row.routes]
            .join(' ')
            .toLowerCase()
            .includes(search.trim().toLowerCase())
      ),
    [all, unit, search]
  )
  type Row = (typeof all)[number]
  const columns: ColumnDef<Row, unknown>[] = [
    {
      accessorKey: 'id',
      header: t('Public model ID'),
      cell: ({ row }) => (
        <div className='max-w-80'>
          <div className='truncate font-medium' title={row.original.name}>
            {row.original.name}
          </div>
          {row.original.name !== row.original.id && (
            <div
              className='text-muted-foreground truncate font-mono text-xs'
              title={row.original.id}
            >
              {row.original.id}
            </div>
          )}
        </div>
      ),
    },
    {
      id: 'billing',
      header: t('Billing unit'),
      cell: ({ row }) => (
        <div className='flex flex-wrap gap-1'>
          {row.original.units.map((u) => (
            <Badge key={u} variant='outline'>
              {t(unitLabels[u] ?? u)}
            </Badge>
          ))}
        </div>
      ),
    },
    {
      id: 'routes',
      header: t('Upstream routes'),
      cell: ({ row }) => (
        <div className='max-w-56' title={row.original.routes.join(', ')}>
          <span className='block truncate font-mono text-xs'>
            {row.original.routes[0]}
          </span>
          {row.original.routes.length > 1 && (
            <span className='text-muted-foreground text-xs'>
              {t('{{count}} routes', { count: row.original.routes.length })}
            </span>
          )}
        </div>
      ),
    },
    {
      id: 'pricing',
      header: t('Pricing'),
      cell: ({ row }) => (
        <Button
          size='sm'
          variant='outline'
          onClick={() => setPricing(row.original.id)}
        >
          {row.original.priced
            ? t('Edit model pricing')
            : t('Configure pricing')}
        </Button>
      ),
    },
    {
      id: 'configuration',
      header: '',
      cell: ({ row }) =>
        props.state.tables.length > 0 ? (
          <Button
            variant='ghost'
            size='sm'
            onClick={() => props.onConfigure(row.original.id)}
          >
            {t('View configuration')}
          </Button>
        ) : null,
    },
  ]
  const table = useReactTable({
    columns,
    data,
    getRowId: (row) => row.id,
    getCoreRowModel: getCoreRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageIndex: 0, pageSize: 20 } },
  })
  return (
    <>
      <DataTablePage
        table={table}
        columns={columns}
        fixedHeight={false}
        emptyTitle={t('No matching entries')}
        toolbar={
          <div className='flex flex-wrap items-center gap-2'>
            <div className='relative min-w-48 flex-1'>
              <Search className='text-muted-foreground absolute top-2 left-2.5 size-4' />
              <Input
                className='pl-8'
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t('Search models or routes...')}
              />
            </div>
            <Combobox
              className='w-44'
              options={[
                { value: 'all', label: t('All billing units') },
                ...[...new Set(all.flatMap((row) => row.units))].map(
                  (value) => ({ value, label: t(unitLabels[value] ?? value) })
                ),
              ]}
              value={unit}
              onValueChange={(value) => setUnit(value ?? 'all')}
            />
            <span className='text-muted-foreground text-xs'>
              {formatNumber(data.length, locale)} /{' '}
              {formatNumber(all.length, locale)}
            </span>
          </div>
        }
      />
      {pricing && (
        <Sheet
          open
          onOpenChange={(open) => {
            if (!open) setPricing('')
          }}
        >
          <SheetContent className='w-full gap-0 sm:max-w-4xl'>
            <SheetHeader className='border-b px-5 py-4'>
              <SheetTitle>{t('Edit model pricing')}</SheetTitle>
              <SheetDescription>{pricing}</SheetDescription>
            </SheetHeader>
            <div className='flex min-h-0 flex-1 flex-col overflow-auto p-4'>
              <ModelPricingPanel key={pricing} modelName={pricing} />
            </div>
          </SheetContent>
        </Sheet>
      )}
    </>
  )
}
