import {
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
} from '@tanstack/react-table'
import { Copy, Pencil, Plus, Search, Trash2, Undo2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { DataTablePage } from '@/components/data-table'
import { DataTableRowActionMenu } from '@/components/data-table/core/row-action-menu'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Combobox } from '@/components/ui/combobox'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import { formatOfferPrice } from '../lib/offer-prices'
import {
  fieldLabels,
  poolPublishesRetailModel,
  rowRates,
  rowResolutions,
  rowUnit,
  unitLabels,
  type ConfigEdit,
  type ConfigRecord,
  type ConfigTable,
} from './config-types'

type Row = {
  id: string
  record: ConfigRecord
  retailModelIds: string[]
  unit: string
  retired: boolean
  pending: boolean
}

export function ConfigTableView(props: {
  table: ConfigTable
  rows: Record<string, ConfigRecord>
  publishedModelIds: string[]
  edits: ConfigEdit[]
  onEdit: (id: string, copy?: boolean) => void
  onCreate: () => void
  onStage: (edits: ConfigEdit[]) => void
  onUndo: (id: string) => void
}) {
  const { t, i18n } = useTranslation()
  const [search, setSearch] = useState('')
  const [unit, setUnit] = useState('all')
  const [status, setStatus] = useState('all')
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const all = useMemo<Row[]>(
    () =>
      Object.entries(props.rows).map(([id, record]) => ({
        id,
        record,
        retailModelIds: Array.isArray(record.retailSeries)
          ? props.publishedModelIds.filter((modelId) =>
              poolPublishesRetailModel(record, modelId)
            )
          : [],
        unit: rowUnit(record, props.table),
        retired: record.retired === true,
        pending: props.edits.some(
          (edit) => edit.table === props.table.id && edit.id === id
        ),
      })),
    [props.rows, props.table, props.publishedModelIds, props.edits]
  )
  const rows = useMemo(
    () =>
      all.filter(
        (row) =>
          (unit === 'all' || row.unit === unit) &&
          (status === 'all' ||
            (status === 'retired' ? row.retired : !row.retired)) &&
          (!search.trim() ||
            [row.id, ...row.retailModelIds, JSON.stringify(row.record)]
              .join(' ')
              .toLowerCase()
              .includes(search.trim().toLowerCase()))
      ),
    [all, unit, status, search]
  )
  function changeStatus(row: Row, retire: boolean): ConfigEdit {
    return {
      table: props.table.id,
      id: row.id,
      value: props.table.retire ? { ...row.record, retired: retire } : null,
    }
  }
  const columns: ColumnDef<Row, unknown>[] = [
    {
      id: 'select',
      header: ({ table }) => (
        <Checkbox
          aria-label={t('Select all')}
          checked={table.getIsAllPageRowsSelected()}
          indeterminate={table.getIsSomePageRowsSelected()}
          onCheckedChange={(value) =>
            table.toggleAllPageRowsSelected(value === true)
          }
        />
      ),
      cell: ({ row }) => (
        <Checkbox
          aria-label={`${t('Select')} ${row.original.id}`}
          checked={row.getIsSelected()}
          onCheckedChange={(value) => row.toggleSelected(value === true)}
        />
      ),
    },
    {
      accessorKey: 'id',
      header: t('Model or route ID'),
      cell: ({ row }) => (
        <div className='max-w-[20rem]'>
          <button
            type='button'
            className='block max-w-full text-left hover:underline'
            onClick={() => props.onEdit(row.original.id)}
          >
            <span
              className='block truncate font-medium'
              title={row.original.id}
            >
              {String(
                row.original.record.displayName ??
                  row.original.record.name ??
                  row.original.record.title ??
                  row.original.id
              )}
            </span>
            {!!(
              row.original.record.name ||
              row.original.record.displayName ||
              row.original.record.title
            ) && (
              <span
                className='text-muted-foreground block truncate font-mono text-xs'
                title={row.original.id}
              >
                {row.original.id}
              </span>
            )}
          </button>
          {row.original.retailModelIds.length > 0 && (
            <div className='text-muted-foreground mt-1 text-xs'>
              <span>{t('Published models')}</span>
              <ul className='font-mono break-all'>
                {row.original.retailModelIds.map((id) => (
                  <li key={id}>{id}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ),
    },
    {
      accessorKey: 'unit',
      header: t('Billing unit'),
      cell: ({ row }) =>
        row.original.unit ? (
          <Badge variant='outline'>
            {t(unitLabels[row.original.unit] ?? row.original.unit)}
          </Badge>
        ) : (
          '—'
        ),
    },
    {
      id: 'resolution',
      header: t('Resolution'),
      cell: ({ row }) => (
        <span className='text-muted-foreground text-xs'>
          {rowResolutions(row.original.record, props.table).join(' / ') || '—'}
        </span>
      ),
    },
    {
      id: 'price',
      header: t('Configured rates'),
      cell: ({ row }) => {
        const rates = rowRates(row.original.record, props.table)
        if (!rates.length) return '—'
        const lines = rates.map((rate) => (
          <div
            key={JSON.stringify([rate.field, ...rate.tier])}
            className='flex items-baseline justify-between gap-3 text-xs whitespace-nowrap'
          >
            <span className='text-muted-foreground'>
              {[
                ...rate.tier.map((key) => t(fieldLabels[key] ?? key)),
                t(rate.subject),
              ].join(' · ')}
            </span>
            <span
              className='font-medium tabular-nums'
              title={t(unitLabels[rate.unit] ?? rate.unit)}
            >
              {formatOfferPrice(rate.amount, i18n.language, 12)}
              {rate.unit !== row.original.unit &&
                ` · ${t(unitLabels[rate.unit] ?? rate.unit)}`}
            </span>
          </div>
        ))
        return (
          <div className='min-w-32 space-y-1'>
            {lines.slice(0, 2)}
            {lines.length > 2 && (
              <details>
                <summary className='text-muted-foreground cursor-pointer text-xs'>
                  {t('Show {{count}} more rates', { count: lines.length - 2 })}
                </summary>
                <div className='mt-1 space-y-1'>{lines.slice(2)}</div>
              </details>
            )}
          </div>
        )
      },
    },
    {
      id: 'routes',
      header: t('Routes'),
      cell: ({ row }) => {
        const members = row.original.record.routes ?? row.original.record.wires
        return Array.isArray(members) ? (
          <span title={members.join(', ')}>
            {formatNumber(members.length, locale)}
          </span>
        ) : (
          '—'
        )
      },
    },
    {
      accessorKey: 'retired',
      header: t('Status'),
      cell: ({ row }) => (
        <div className='flex flex-wrap gap-1'>
          <Badge variant={row.original.retired ? 'secondary' : 'outline'}>
            {row.original.retired ? t('Retired') : t('Active')}
          </Badge>
          {row.original.pending && <Badge>{t('Draft')}</Badge>}
        </div>
      ),
    },
    {
      id: 'actions',
      header: '',
      cell: ({ row }) => (
        <DataTableRowActionMenu ariaLabel={t('Actions')}>
          <DropdownMenuItem onClick={() => props.onEdit(row.original.id)}>
            <Pencil />
            {t('Edit')}
          </DropdownMenuItem>
          {props.table.kind !== 'pricing' &&
            props.table.kind !== 'legacyPools' && (
              <DropdownMenuItem
                onClick={() => props.onEdit(row.original.id, true)}
              >
                <Copy />
                {t('Copy as new configuration')}
              </DropdownMenuItem>
            )}
          {props.table.kind !== 'pricing' && (
            <DropdownMenuItem
              onClick={() =>
                props.onStage([
                  changeStatus(row.original, !row.original.retired),
                ])
              }
            >
              <Trash2 />
              {props.table.retire
                ? t(row.original.retired ? 'Enable' : 'Retire')
                : t('Delete')}
            </DropdownMenuItem>
          )}
          {row.original.pending && (
            <DropdownMenuItem onClick={() => props.onUndo(row.original.id)}>
              <Undo2 />
              {t('Undo draft change')}
            </DropdownMenuItem>
          )}
        </DataTableRowActionMenu>
      ),
    },
  ]
  const table = useReactTable({
    data: rows,
    columns,
    getRowId: (row) => row.id,
    getCoreRowModel: getCoreRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    getSortedRowModel: getSortedRowModel(),
    initialState: { pagination: { pageIndex: 0, pageSize: 20 } },
  })
  const selected = table.getSelectedRowModel().rows.map((row) => row.original)
  return (
    <DataTablePage
      table={table}
      columns={columns}
      fixedHeight={false}
      hideMobile={false}
      toolbar={
        <div className='space-y-2'>
          <div className='flex flex-wrap items-center gap-2'>
            <div className='relative min-w-44 flex-1'>
              <Search className='text-muted-foreground absolute top-2 left-2.5 size-4' />
              <Input
                className='pl-8'
                placeholder={t('Search models or routes...')}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            <Combobox
              className='w-40'
              value={unit}
              onValueChange={(value) => setUnit(value ?? 'all')}
              options={[
                { value: 'all', label: t('All billing units') },
                ...[...new Set(all.map((row) => row.unit).filter(Boolean))].map(
                  (value) => ({
                    value,
                    label: t(unitLabels[value] ?? value),
                  })
                ),
              ]}
            />
            <Combobox
              className='w-32'
              value={status}
              onValueChange={(value) => setStatus(value ?? 'all')}
              options={[
                { value: 'all', label: t('All statuses') },
                { value: 'active', label: t('Active') },
                { value: 'retired', label: t('Retired') },
              ]}
            />
            {props.table.kind !== 'pricing' &&
              props.table.kind !== 'legacyPools' && (
                <Button onClick={props.onCreate}>
                  <Plus />
                  {t('Add configuration')}
                </Button>
              )}
          </div>
          {selected.length > 0 && (
            <div className='bg-muted/50 flex flex-wrap items-center gap-2 rounded-md px-3 py-2'>
              <span className='text-sm'>
                {t('{{count}} selected', { count: selected.length })}
              </span>
              {props.table.kind !== 'pricing' && (
                <Button
                  variant='outline'
                  size='sm'
                  onClick={() => {
                    props.onStage(
                      selected.map((row) => changeStatus(row, true))
                    )
                    table.resetRowSelection()
                  }}
                >
                  {props.table.retire
                    ? t('Retire selected')
                    : t('Delete selected')}
                </Button>
              )}
              {props.table.retire && (
                <Button
                  variant='outline'
                  size='sm'
                  onClick={() => {
                    props.onStage(
                      selected.map((row) => changeStatus(row, false))
                    )
                    table.resetRowSelection()
                  }}
                >
                  {t('Enable selected')}
                </Button>
              )}
              <Button
                variant='ghost'
                size='sm'
                onClick={() => table.resetRowSelection()}
              >
                {t('Clear selection')}
              </Button>
            </div>
          )}
        </div>
      }
      emptyTitle={t('No matching entries')}
    />
  )
}
