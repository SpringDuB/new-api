import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  ArrowUpRight,
  ClipboardList,
  Layers,
  PencilLine,
  RotateCcw,
} from 'lucide-react'
import { useMemo, useState, useEffect, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { SectionPageLayout } from '@/components/layout'
import { LoadingState } from '@/components/loading-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { getServerErrorMessage } from '@/lib/server-error-message'

import {
  getTaskModelConfig,
  updateTaskModelConfig,
  listTaskPlugins,
  getTaskPluginVersions,
} from '../api'
import { OfferChannelDiff } from '../components/offer-channel-diff'
import { PluginIcon } from '../components/plugin-icon'
import { PluginOffers } from '../components/plugin-offers'
import { refreshOfferQueries } from '../lib/offer-prices'
import { ConfigEntryEditor } from './config-entry-editor'
import { ConfigTableView } from './config-table'
import {
  configuredRows,
  poolPublishesRetailModel,
  tableLabels,
  type ConfigState,
  type ConfigEdit,
  type ConfigPreview,
} from './config-types'
import { LecAPIMonitor } from './lecapi-monitor'
import { PublishedModelList } from './published-model-list'

type EditTarget = { table: string; entry?: string; template?: string }

export function UpstreamModelConsole(props: { initialPlugin?: string }) {
  const { t } = useTranslation()
  const plugins = useQuery({
    queryKey: ['task-plugins'],
    queryFn: listTaskPlugins,
  })
  const [selected, setSelected] = useState(props.initialPlugin ?? '')
  const [dirty, setDirty] = useState(false)
  const [switchTo, setSwitchTo] = useState('')
  const items = plugins.data ?? []
  const plugin =
    items.find((item) => item.meta.key === selected) ??
    items.find((item) => item.meta.key === 'lecapi') ??
    items[0]
  const key = plugin?.meta.key ?? ''
  const query = useQuery({
    queryKey: ['task-model-config', key],
    queryFn: () => getTaskModelConfig(key),
    enabled: !!key && key !== 'lecapi',
    retry: false,
    refetchOnWindowFocus: false,
  })
  let content: ReactNode
  if (key === 'lecapi') {
    content = <LecAPIMonitor />
  } else if (plugins.isError || query.isError) {
    content = (
      <ErrorState
        description={getServerErrorMessage(plugins.error ?? query.error)}
        onRetry={() =>
          void (plugins.isError ? plugins.refetch() : query.refetch())
        }
      />
    )
  } else if (plugins.isPending || (key && query.isPending)) {
    content = <LoadingState />
  } else if (query.data) {
    content = (
      <ConfigWorkspace key={key} state={query.data} onDirty={setDirty} />
    )
  } else {
    content = <EmptyState title={t('No plugins installed')} />
  }
  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>
        {t('Upstream model management')}
      </SectionPageLayout.Title>
      <SectionPageLayout.Description>
        {key === 'lecapi'
          ? t(
              'Sync image, video and audio models from a dedicated LecAPI channel. Each upstream ID stays separate.'
            )
          : t(
              'Manage the models, upstream routes, capabilities and pricing served by each task plugin.'
            )}
      </SectionPageLayout.Description>
      <SectionPageLayout.Actions>
        <div className='flex items-center gap-2'>
          {plugin && (
            <PluginIcon
              plugin={{ ...plugin.meta, hasIcon: plugin.has_icon }}
              size={26}
            />
          )}
          <Combobox
            aria-label={t('Task plugin')}
            className='w-56'
            options={items.map((item) => ({
              value: item.meta.key,
              label: item.meta.name,
              hint: item.meta.key,
            }))}
            value={key}
            onValueChange={(value) => {
              if (!value || value === key) return
              if (dirty) setSwitchTo(value)
              else setSelected(value)
            }}
            placeholder={t('Select plugin')}
          />
        </div>
      </SectionPageLayout.Actions>
      <SectionPageLayout.Content>
        {content}
        <ConfirmDialog
          open={!!switchTo}
          onOpenChange={(open) => {
            if (!open) setSwitchTo('')
          }}
          title={t('Discard draft changes?')}
          desc={t('Switching plugins will discard this unpublished draft.')}
          confirmText={t('Discard changes')}
          handleConfirm={() => {
            setDirty(false)
            setSelected(switchTo)
            setSwitchTo('')
          }}
        />
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}

function ConfigWorkspace({
  state,
  onDirty,
}: {
  state: ConfigState
  onDirty: (dirty: boolean) => void
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const client = useQueryClient()
  const key = state.meta.key
  const [tab, setTab] = useState(
    state.tables.length ? 'configuration' : 'models'
  )
  const [tableID, setTableID] = useState(state.tables[0]?.id ?? '')
  const [edits, setEdits] = useState<ConfigEdit[]>([])
  const [base, setBase] = useState(state.revision)
  const [target, setTarget] = useState<EditTarget | null>(null)
  const [preview, setPreview] = useState<ConfigPreview | null>(null)
  const [discard, setDiscard] = useState(false)
  const [lookup, setLookup] = useState('')
  const table =
    state.tables.find((table) => table.id === tableID) ?? state.tables[0]
  const rows = useMemo(
    () => (table ? configuredRows(table, edits) : {}),
    [table, edits]
  )
  const routeTable = state.tables.find((table) => table.id === 'routes')
  const wires = useMemo(
    () => (routeTable ? Object.keys(configuredRows(routeTable, edits)) : []),
    [routeTable, edits]
  )
  const history = useQuery({
    queryKey: ['task-plugin-versions', key],
    queryFn: () => getTaskPluginVersions(key),
    enabled: tab === 'versions',
  })
  useEffect(() => {
    onDirty(edits.length > 0)
  }, [onDirty, edits.length])
  const request = useMutation({
    mutationFn: (confirmation?: string) =>
      updateTaskModelConfig(key, base, edits, confirmation),
    onError: (error) => handleServerError(error),
    onSuccess: async (result, confirmation) => {
      if (!confirmation) {
        setPreview(result)
        return
      }
      setEdits([])
      setPreview(null)
      setBase(result.state.revision)
      client.setQueryData(['task-model-config', key], result.state)
      await Promise.all([
        refreshOfferQueries(client, key),
        client.invalidateQueries({ queryKey: ['model-pricing-config'] }),
        client.invalidateQueries({ queryKey: ['models'] }),
      ])
      toast.success(t('Model configuration published'))
    },
  })
  function stage(changes: ConfigEdit[]) {
    if (!edits.length) setBase(state.revision)
    setEdits((current) => {
      const next = current.filter(
        (edit) =>
          !changes.some(
            (change) => change.table === edit.table && change.id === edit.id
          )
      )
      for (const change of changes) {
        const original = state.tables.find((table) => table.id === change.table)
          ?.rows[change.id]
        if (JSON.stringify(original ?? null) !== JSON.stringify(change.value)) {
          next.push(change)
        }
      }
      return next
    })
    setTarget(null)
    setPreview(null)
  }
  function undo(id: string) {
    setEdits((current) =>
      current.filter((edit) => edit.table !== table.id || edit.id !== id)
    )
    setPreview(null)
  }
  const models = Object.keys(state.routes)
  const rootOptions = state.tables.map((item) => ({
    value: item.id,
    label: `${t(tableLabels[item.id] ?? item.id)} · ${formatNumber(Object.keys(item.rows).length, locale)}`,
  }))
  const lookupRows = lookup
    ? state.tables.flatMap((item) =>
        Object.entries(configuredRows(item, edits))
          .filter(
            ([id, record]) =>
              id === lookup ||
              state.routes[lookup]?.includes(id) ||
              poolPublishesRetailModel(record, lookup)
          )
          .map(([id]) => ({ table: item, id }))
      )
    : []
  const editTable =
    target && state.tables.find((item) => item.id === target.table)
  const tokenTable = state.tables.find((t) => t.kind === 'tokenPrices')
  const tokenRows = useMemo(
    () =>
      tokenTable && editTable?.kind === 'videoModels'
        ? configuredRows(tokenTable, edits)
        : undefined,
    [tokenTable, editTable, edits]
  )
  const editRows = useMemo(
    () => (editTable ? configuredRows(editTable, edits) : {}),
    [editTable, edits]
  )
  let versions: ReactNode
  if (history.isPending) {
    versions = <LoadingState />
  } else if (history.isError) {
    versions = (
      <ErrorState
        description={getServerErrorMessage(history.error)}
        onRetry={() => void history.refetch()}
      />
    )
  } else if (history.data.length) {
    versions = history.data.map((item) => (
      <div
        key={item.id}
        className='flex flex-wrap items-center gap-3 rounded-md border p-3'
      >
        <span className='font-mono text-sm'>{item.version}</span>
        {item.active && <Badge>{t('Active')}</Badge>}
        <span className='text-muted-foreground text-sm'>{item.remark}</span>
      </div>
    ))
  } else {
    versions = <EmptyState title={t('No version history')} />
  }
  return (
    <div className='space-y-4 pb-6'>
      <div className='flex flex-wrap items-center gap-2 border-b pb-3'>
        <Badge variant='secondary' className='font-mono'>
          {state.meta.version}
        </Badge>
        <span className='text-muted-foreground text-xs'>
          {t('{{count}} published models', { count: models.length })}
        </span>
        <div className='ml-auto flex items-center gap-2'>
          {edits.length > 0 && (
            <Button size='sm' variant='ghost' onClick={() => setDiscard(true)}>
              <RotateCcw />
              {t('Discard changes')}
            </Button>
          )}
          <Button
            size='sm'
            disabled={!edits.length || request.isPending}
            onClick={() => request.mutate(undefined)}
          >
            <ClipboardList />
            {t('Preview changes')} ({formatNumber(edits.length, locale)})
          </Button>
        </div>
      </div>
      <Tabs value={tab} onValueChange={(value) => setTab(String(value))}>
        <TabsList
          variant='line'
          className='flex h-auto flex-wrap justify-start'
        >
          {state.tables.length > 0 && (
            <TabsTrigger value='configuration'>
              <PencilLine />
              {t('Model configuration')}
            </TabsTrigger>
          )}
          <TabsTrigger value='models'>
            <Layers />
            {t('Published models')}
          </TabsTrigger>
          {state.offers && (
            <TabsTrigger value='offers'>{t('Upstream offers')}</TabsTrigger>
          )}
          <TabsTrigger value='versions'>{t('Version history')}</TabsTrigger>
        </TabsList>
        {table && (
          <TabsContent value='configuration' className='space-y-4 pt-3'>
            <div className='flex flex-wrap items-center gap-3'>
              <h3 className='text-sm font-semibold'>
                {t('Configuration table')}
              </h3>
              <Combobox
                className='w-64'
                aria-label={t('Configuration table')}
                value={table.id}
                onValueChange={(value) => {
                  if (value) setTableID(value)
                }}
                options={rootOptions}
              />
            </div>
            <ConfigTableView
              key={table.id}
              table={table}
              rows={rows}
              publishedModelIds={models}
              edits={edits}
              onCreate={() => setTarget({ table: table.id })}
              onEdit={(id, copy) =>
                setTarget(
                  copy
                    ? { table: table.id, template: id }
                    : { table: table.id, entry: id }
                )
              }
              onStage={stage}
              onUndo={undo}
            />
          </TabsContent>
        )}
        <TabsContent value='models' className='space-y-3 pt-3'>
          {!table && (
            <p className='bg-muted/40 text-muted-foreground rounded-md border p-3 text-sm'>
              {t(
                'This plugin exposes model pricing. Its driver defines the route and capability profiles.'
              )}
            </p>
          )}
          <PublishedModelList state={state} onConfigure={setLookup} />
        </TabsContent>
        {state.offers && (
          <TabsContent value='offers' className='max-w-3xl pt-3'>
            {edits.length ? (
              <p className='text-muted-foreground text-sm'>
                {t('Publish or discard the model draft before editing offers.')}
              </p>
            ) : (
              <PluginOffers pluginKey={key} />
            )}
          </TabsContent>
        )}
        <TabsContent value='versions' className='space-y-2 pt-3'>
          {versions}
        </TabsContent>
      </Tabs>
      {editTable && target && (
        <ConfigEntryEditor
          key={`${editTable.id}/${target.entry ?? ''}/${target.template ?? ''}`}
          table={editTable}
          rows={editRows}
          entry={target.entry}
          template={target.template}
          onClose={() => setTarget(null)}
          onStage={stage}
          tokenRows={tokenRows}
          routeOptions={wires}
          pluginKey={key}
        />
      )}
      <ConfirmDialog
        open={!!lookup}
        onOpenChange={(open) => {
          if (!open) setLookup('')
        }}
        title={lookup}
        desc={t('Configuration entries used by this model')}
        confirmText={t('Close')}
        handleConfirm={() => setLookup('')}
      >
        <div className='max-h-80 space-y-1 overflow-auto'>
          {lookupRows.map(({ table, id }) => (
            <Button
              key={`${table.id}/${id}`}
              variant='ghost'
              className='h-auto w-full justify-between gap-3 text-left whitespace-normal'
              onClick={() => {
                setLookup('')
                setTab('configuration')
                setTableID(table.id)
                setTarget({ table: table.id, entry: id })
              }}
            >
              <span>
                <small className='text-muted-foreground block'>
                  {t(tableLabels[table.id] ?? table.id)}
                </small>
                {id}
              </span>
              <ArrowUpRight />
            </Button>
          ))}
          {!lookupRows.length && (
            <p>{t('Use the upstream offers tab for this generated model.')}</p>
          )}
        </div>
      </ConfirmDialog>
      <ConfirmDialog
        open={discard}
        onOpenChange={setDiscard}
        title={t('Discard draft changes?')}
        desc={t('The published configuration stays active.')}
        confirmText={t('Discard changes')}
        handleConfirm={() => {
          setEdits([])
          setDiscard(false)
        }}
      />
      {preview && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open && !request.isPending) setPreview(null)
          }}
          title={t('Publish model configuration?')}
          desc={preview.version}
          className='sm:max-w-2xl'
          isLoading={request.isPending}
          confirmText={t('Publish')}
          handleConfirm={() => request.mutate(preview.confirmation)}
        >
          <div className='max-h-[55vh] space-y-4 overflow-auto text-sm'>
            <div>
              <h4 className='mb-1 font-medium'>{t('Draft changes')}</h4>
              {edits.map((edit) => (
                <div
                  className='text-muted-foreground break-all'
                  key={`${edit.table}/${edit.id}`}
                >
                  {t(tableLabels[edit.table] ?? edit.table)} · {edit.id}
                </div>
              ))}
            </div>
            {[
              [t('Added models'), preview.added],
              [t('Removed models'), preview.removed],
              [t('Updated models'), preview.updated],
              [
                t('Administrator pricing overrides take precedence'),
                preview.overrides,
              ],
            ].map(([label, items]) =>
              Array.isArray(items) && items.length > 0 ? (
                <div key={String(label)}>
                  <h4 className='mb-1 font-medium'>{label}</h4>
                  <div className='flex flex-wrap gap-1'>
                    {items.map((id) => (
                      <Badge key={id} variant='outline'>
                        {id}
                      </Badge>
                    ))}
                  </div>
                </div>
              ) : null
            )}
            <div>
              <h4 className='mb-1 font-medium'>{t('Channel changes')}</h4>
              <OfferChannelDiff channels={preview.channels} />
            </div>
          </div>
        </ConfirmDialog>
      )}
    </div>
  )
}
