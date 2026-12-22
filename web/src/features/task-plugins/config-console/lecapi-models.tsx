import {
  getCoreRowModel,
  getPaginationRowModel,
  useReactTable,
  type ColumnDef,
} from '@tanstack/react-table'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DataTablePage, StaticDataTable } from '@/components/data-table'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Input } from '@/components/ui/input'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import { formatOfferPrice } from '../lib/offer-prices'
import type { LecAPIModel } from '../types'
import { unitLabels } from './config-types'

export function LecAPIModels(props: { models: LecAPIModel[] }) {
  const { t, i18n } = useTranslation()
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState('all')
  const [unit, setUnit] = useState('all')
  const [details, setDetails] = useState('')
  const kinds = {
    image: t('Images'),
    video: t('Videos'),
    audio: t('Audio'),
  }
  const current = props.models.find((row) => row.id === details)
  const data = useMemo(() => {
    const text = search.trim().toLowerCase()
    return props.models.filter(
      (row) =>
        (kind === 'all' || row.kind === kind) &&
        [row.id, row.upstream, row.name].some((value) =>
          value.toLowerCase().includes(text)
        ) &&
        (unit === 'all' || row.rates.some((rate) => rate.unit === unit))
    )
  }, [props.models, search, kind, unit])
  const price = (amount: number) => formatOfferPrice(amount, i18n.language, 8)
  const columns: ColumnDef<LecAPIModel>[] = [
    {
      accessorKey: 'id',
      header: t('Public model'),
      cell: ({ row }) => (
        <div className='grid min-w-40 gap-1 whitespace-normal'>
          <span className='flex flex-wrap items-center gap-2 font-medium'>
            {row.original.name}
            <Badge variant='secondary'>{kinds[row.original.kind]}</Badge>
          </span>
          <code className='text-muted-foreground text-xs break-all'>
            {row.original.id}
          </code>
        </div>
      ),
    },
    {
      accessorKey: 'upstream',
      header: t('Upstream model ID'),
      cell: ({ row }) => (
        <code className='text-xs break-all whitespace-normal'>
          {row.original.upstream}
        </code>
      ),
    },
    {
      id: 'unit',
      header: t('Billing unit'),
      cell: ({ row }) => (
        <div className='grid justify-items-start gap-1'>
          {[...new Set(row.original.rates.map((rate) => rate.unit))].map(
            (u) => (
              <Badge key={u} variant='outline'>
                {t(unitLabels[u] ?? u)}
              </Badge>
            )
          )}
        </div>
      ),
    },
    ...(['cost', 'sale'] as const).map((field) => ({
      id: field,
      header: field === 'cost' ? t('Upstream cost') : t('Default sale price'),
      cell: ({ row }: { row: { original: LecAPIModel } }) => {
        const rates = row.original.rates
        if (!rates.length) return '—'
        const units = [...new Set(rates.map((rate) => rate.unit))]
        return (
          <div className='grid gap-1 tabular-nums'>
            {units.map((u) => {
              const values = rates
                .filter((rate) => rate.unit === u)
                .map((rate) => rate[field])
              const min = Math.min(...values)
              const max = Math.max(...values)
              return (
                <span key={u}>
                  {price(min)}
                  {min !== max && ` – ${price(max)}`}
                  {units.length > 1 && (
                    <span className='text-muted-foreground ms-1 text-xs'>
                      {t(unitLabels[u] ?? u)}
                    </span>
                  )}
                </span>
              )
            })}
            {field === 'sale' && row.original.override && (
              <Badge variant='secondary'>{t('Price override')}</Badge>
            )}
          </div>
        )
      },
    })),
    {
      id: 'details',
      header: '',
      cell: ({ row }) => (
        <Button
          variant='ghost'
          size='sm'
          onClick={() => setDetails(row.original.id)}
        >
          {t('Details')}
        </Button>
      ),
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
            <Input
              className='min-w-44 flex-1'
              aria-label={t('Search models')}
              placeholder={t('Search models')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <Combobox
              className='w-36'
              aria-label={t('Model type')}
              options={[
                { value: 'all', label: t('All model types') },
                ...Object.entries(kinds).map(([value, label]) => ({
                  value,
                  label,
                })),
              ]}
              value={kind}
              onValueChange={(value) => setKind(value ?? 'all')}
            />
            <Combobox
              className='w-44'
              aria-label={t('Billing unit')}
              options={[
                { value: 'all', label: t('All billing units') },
                ...[
                  ...new Set(
                    props.models.flatMap((row) =>
                      row.rates.map((rate) => rate.unit)
                    )
                  ),
                ].map((value) => ({
                  value,
                  label: t(unitLabels[value] ?? value),
                })),
              ]}
              value={unit}
              onValueChange={(v) => setUnit(v ?? 'all')}
            />
            <span className='text-muted-foreground text-xs'>
              {formatNumber(data.length, toIntlLocale(i18n.language))} /{' '}
              {formatNumber(props.models.length, toIntlLocale(i18n.language))}
            </span>
          </div>
        }
      />
      {current && (
        <Sheet
          open
          onOpenChange={(open) => {
            if (!open) setDetails('')
          }}
        >
          <SheetContent className='w-full gap-0 sm:max-w-2xl'>
            <SheetHeader className='border-b'>
              <SheetTitle>{current.name}</SheetTitle>
              <SheetDescription className='font-mono break-all'>
                {current.upstream} → {current.id}
              </SheetDescription>
            </SheetHeader>
            <div className='min-h-0 flex-1 space-y-3 overflow-auto p-4'>
              {current.override && (
                <p className='text-muted-foreground text-sm'>
                  {t('A manual price overrides these defaults.')}
                </p>
              )}
              <StaticDataTable
                data={current.rates}
                columns={[
                  {
                    id: 'label',
                    header: t('Specification'),
                    cell: (r) => <code className='text-xs'>{r.label}</code>,
                  },
                  {
                    id: 'unit',
                    header: t('Billing unit'),
                    cell: (r) => t(unitLabels[r.unit] ?? r.unit),
                  },
                  {
                    id: 'cost',
                    header: t('Upstream cost'),
                    cell: (r) => price(r.cost),
                  },
                  {
                    id: 'sale',
                    header: t('Default sale price'),
                    cell: (r) => price(r.sale),
                  },
                ]}
              />
            </div>
          </SheetContent>
        </Sheet>
      )}
    </>
  )
}
