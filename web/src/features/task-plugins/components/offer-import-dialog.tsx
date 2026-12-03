import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { Dialog } from '@/components/dialog'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { UpstreamModelSelection } from '@/features/channels/components/upstream-model-selection'
import { handleServerError } from '@/lib/handle-server-error'

import { discoverTaskOffers, importTaskOffers } from '../api'
import {
  formatOfferPrice,
  parseFen,
  refreshOfferQueries,
} from '../lib/offer-prices'
import type {
  CatalogOffer,
  TaskOfferBatch,
  TaskOfferCatalog,
  TaskOfferImport,
} from '../types'

type Props = { pluginKey: string; revision: string; onClose: () => void }

export function OfferImportDialog(props: Props) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const catalog = useQuery({
    queryKey: ['task-offer-catalog', props.pluginKey, props.revision],
    queryFn: () => discoverTaskOffers(props.pluginKey),
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: 'always',
  })
  if (catalog.isFetching || !catalog.data || catalog.isError) {
    return (
      <Dialog
        open
        title={t('Import from upstream')}
        onOpenChange={(open) => {
          if (!open) props.onClose()
        }}
      >
        {catalog.isError ? (
          <ErrorState
            description={t(catalog.error.message)}
            onRetry={() => void catalog.refetch()}
          />
        ) : (
          <LoadingState />
        )}
      </Dialog>
    )
  }
  return (
    <ImportSelection
      {...props}
      catalog={catalog.data}
      onRefresh={() => {
        void client.invalidateQueries({
          queryKey: ['task-offers', props.pluginKey],
        })
        void catalog.refetch()
      }}
    />
  )
}

type Draft = { template: string; cost: string; sale: string }
function defaultDraft(row: CatalogOffer): Draft {
  return {
    template: row.templates[0],
    cost: row.costFen == null ? '' : String(row.costFen / 100),
    sale: '',
  }
}

function ImportSelection({
  pluginKey,
  revision,
  onClose,
  catalog,
  onRefresh,
}: Props & { catalog: TaskOfferCatalog; onRefresh: () => void }) {
  const { t, i18n } = useTranslation()
  const client = useQueryClient()
  const [selected, setSelected] = useState<string[]>([])
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [review, setReview] = useState<{
    result: TaskOfferBatch
    imports: TaskOfferImport[]
  } | null>(null)
  const names = catalog.candidates.map((row) => row.wire)
  const rows = catalog.candidates.filter((row) => selected.includes(row.wire))
  const imports = rows.map((row) => {
    const draft = drafts[row.wire] ?? defaultDraft(row)
    return {
      wire: row.wire,
      template: draft.template,
      resolution: '720p',
      enabled: true,
      costFen: parseFen(draft.cost),
      saleFen: parseFen(draft.sale),
      quote: row.quote,
    }
  })
  const valid =
    imports.length > 0 &&
    imports.length <= 50 &&
    imports.every(
      ({ costFen, saleFen }) =>
        costFen != null &&
        Number.isInteger(costFen) &&
        costFen > 0 &&
        costFen <= 1000000 &&
        (saleFen == null ||
          (Number.isInteger(saleFen) &&
            saleFen >= costFen &&
            saleFen <= 1000000))
    )
  const preview = useMutation({
    mutationFn: (edits: TaskOfferImport[]) =>
      importTaskOffers(pluginKey, revision, edits),
    onSuccess: (result, edits) => setReview({ result, imports: edits }),
    onError: (error) => handleServerError(error),
  })
  const publish = useMutation({
    mutationFn: (r: NonNullable<typeof review>) =>
      importTaskOffers(pluginKey, revision, r.imports, r.result.confirmation),
    onSuccess: async () => {
      toast.success(t('Offer published'))
      onClose()
      await refreshOfferQueries(client, pluginKey)
    },
    onError: (err) => {
      setReview(null)
      handleServerError(err)
    },
  })
  const busy = preview.isPending || publish.isPending
  function editRow(row: CatalogOffer, patch: Partial<Draft>) {
    setDrafts((prev) => ({
      ...prev,
      [row.wire]: { ...(prev[row.wire] ?? defaultDraft(row)), ...patch },
    }))
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
      showCloseButton={!busy}
      title={review ? t('Preview channel changes') : t('Import from upstream')}
      bodyClassName='space-y-4'
      description={
        review
          ? undefined
          : t(
              'Check the duration, reference inputs and cost against the selected 720p per-video template.'
            )
      }
      footer={
        <>
          {review ? (
            <Button
              variant='outline'
              disabled={busy}
              onClick={() => setReview(null)}
            >
              {t('Back')}
            </Button>
          ) : (
            <Button variant='outline' disabled={busy} onClick={onRefresh}>
              {t('Refresh catalog')}
            </Button>
          )}
          {review ? (
            <Button disabled={busy} onClick={() => publish.mutate(review)}>
              {t('Publish')}
            </Button>
          ) : (
            <Button
              disabled={busy || !valid}
              onClick={() => preview.mutate(imports)}
            >
              {t('Preview channel changes')}
            </Button>
          )}
        </>
      }
    >
      {review ? (
        <>
          <ul className='divide-y'>
            {review.result.offers.map((row) => (
              <li key={row.wire} className='space-y-1 py-2'>
                <strong className='break-all'>{row.wire}</strong>
                <div className='break-all'>
                  <code>{row.model}</code> ·{' '}
                  {formatOfferPrice(row.price, i18n.language)} / {t('request')}
                </div>
              </li>
            ))}
          </ul>
          {review.result.channels.length ? (
            review.result.channels.map((ch) => (
              <div key={ch.id}>
                <strong>
                  #{ch.id} {ch.name}
                </strong>
                {ch.add?.map((id) => (
                  <div className='break-all' key={id}>
                    + {id}
                  </div>
                ))}
              </div>
            ))
          ) : (
            <p>{t('Channel model lists are unchanged.')}</p>
          )}
        </>
      ) : (
        <fieldset disabled={busy} className='min-w-0 space-y-4'>
          {names.length ? (
            <UpstreamModelSelection
              models={names}
              selected={selected}
              onChange={setSelected}
              existingModels={[]}
              showChanges={false}
            />
          ) : (
            <EmptyState
              className='min-h-28'
              title={t('No new models match an existing template')}
            />
          )}
          {catalog.unmatched.length > 0 && (
            <details>
              <summary className='cursor-pointer text-sm'>
                {t('Models requiring a different or unverified profile')} (
                {catalog.unmatched.length})
              </summary>
              <ul className='mt-2 space-y-1 text-sm'>
                {catalog.unmatched.map((name) => (
                  <li className='break-all' key={name}>
                    {name}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {rows.map((row) => {
            const draft = drafts[row.wire] ?? defaultDraft(row)
            const id = `offer-import-${row.wire}`
            return (
              <fieldset
                key={row.wire}
                className='grid min-w-0 gap-3 rounded-md border p-3 sm:grid-cols-2'
              >
                <legend className='px-1 text-sm font-medium break-all'>
                  {row.wire}
                </legend>
                {row.details && (
                  <p className='text-muted-foreground text-sm break-words sm:col-span-2'>
                    {row.details}
                  </p>
                )}
                <div className='space-y-1 sm:col-span-2'>
                  <Label htmlFor={`${id}-template`}>
                    {t('Capability template')}
                  </Label>
                  <Combobox
                    id={`${id}-template`}
                    options={row.templates.map((value) => ({
                      value,
                      label: value,
                    }))}
                    value={draft.template}
                    onValueChange={(value) => {
                      if (value) editRow(row, { template: value })
                    }}
                  />
                </div>
                <div className='space-y-1'>
                  <Label htmlFor={`${id}-cost`}>
                    {t('Upstream cost (CNY per video)')}
                  </Label>
                  <Input
                    id={`${id}-cost`}
                    inputMode='decimal'
                    value={draft.cost}
                    onChange={(e) => editRow(row, { cost: e.target.value })}
                  />
                </div>
                <div className='space-y-1'>
                  <Label htmlFor={`${id}-sale`}>
                    {t('Fixed sale price (CNY per video)')}
                  </Label>
                  <Input
                    id={`${id}-sale`}
                    inputMode='decimal'
                    placeholder={t('Automatic')}
                    value={draft.sale}
                    onChange={(e) => editRow(row, { sale: e.target.value })}
                  />
                </div>
              </fieldset>
            )
          })}
          {selected.length > 50 && (
            <p role='alert'>{t('Select between one and 50 upstream offers')}</p>
          )}
        </fieldset>
      )}
    </Dialog>
  )
}
