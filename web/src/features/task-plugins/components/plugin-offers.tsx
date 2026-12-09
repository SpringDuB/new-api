import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { MultiSelect } from '@/components/multi-select'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'

import { disableTaskOfferModel, getTaskOffers, updateTaskOffer } from '../api'
import {
  formatOfferPrice,
  parseFen,
  refreshOfferQueries,
} from '../lib/offer-prices'
import type {
  TaskOfferBatch,
  TaskOfferEdit,
  TaskOfferPreview,
  TaskOfferState,
  TaskPriceOffer,
} from '../types'
import { OfferChannelDiff } from './offer-channel-diff'
import { OfferImportDialog } from './offer-import-dialog'

type OfferEditorMode = 'edit' | 'add-route' | 'add-model'

function offerKey(offer: TaskPriceOffer) {
  return `${offer.wire}\n${offer.resolution}`
}

export function PluginOffers({ pluginKey }: { pluginKey: string }) {
  const { t } = useTranslation()
  const result = useQuery({
    queryKey: ['task-offers', pluginKey],
    queryFn: () => getTaskOffers(pluginKey),
  })
  const [selected, setSelected] = useState('')
  const [importOpen, setImportOpen] = useState(false)
  if (result.isPending) return <LoadingState />
  if (result.isError) {
    return (
      <ErrorState
        description={result.error.message}
        onRetry={() => void result.refetch()}
      />
    )
  }
  const { offers, revision } = result.data
  if (result.data.canManageModels) {
    return <LecAPIModelOffers pluginKey={pluginKey} state={result.data} />
  }
  const current =
    offers.find((offer) => offerKey(offer) === selected) ?? offers[0]
  if (!current) return <EmptyState title={t('No data')} />
  return (
    <div className='space-y-5'>
      {result.data.canImport && (
        <>
          <Button variant='outline' onClick={() => setImportOpen(true)}>
            {t('Import from upstream')}
          </Button>
          {importOpen && (
            <OfferImportDialog
              key={revision}
              pluginKey={pluginKey}
              revision={revision}
              onClose={() => setImportOpen(false)}
            />
          )}
        </>
      )}
      <div className='space-y-2'>
        <Label htmlFor='upstream-offer'>{t('Upstream offer')}</Label>
        <Combobox
          id='upstream-offer'
          value={offerKey(current)}
          onValueChange={(value) => setSelected(value ?? '')}
          options={offers.map((offer) => ({
            value: offerKey(offer),
            label: `${offer.wire} · ${offer.resolution}${offer.enabled ? '' : ` · ${t('Disabled')}`}`,
          }))}
        />
      </div>
      <OfferForm
        key={revision + offerKey(current)}
        pluginKey={pluginKey}
        revision={revision}
        current={current}
        onPublished={(offer) => setSelected(offerKey(offer))}
      />
    </div>
  )
}

const UNASSIGNED = '__unassigned'

function LecAPIModelOffers({
  pluginKey,
  state,
}: {
  pluginKey: string
  state: TaskOfferState
}) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const [selectedModel, setSelectedModel] = useState<string>()
  const [selectedRoute, setSelectedRoute] = useState('')
  const [template, setTemplate] = useState('')
  const [mode, setMode] = useState<OfferEditorMode>('edit')
  const [review, setReview] = useState<{
    model: string
    revision: string
    preview: TaskOfferBatch
  } | null>(null)
  const disable = useMutation({
    mutationFn: (draft: {
      model: string
      revision: string
      confirmation?: string
    }) =>
      disableTaskOfferModel(
        pluginKey,
        draft.revision,
        draft.model,
        draft.confirmation
      ),
    onSuccess: async (preview, draft) => {
      if (!draft.confirmation) {
        setReview({ model: draft.model, revision: draft.revision, preview })
        return
      }
      setReview(null)
      toast.success(t('Model taken offline'))
      await refreshOfferQueries(client, pluginKey)
    },
    onError: (error) => {
      setReview(null)
      handleServerError(error)
      void client.invalidateQueries({ queryKey: ['task-offers', pluginKey] })
    },
  })
  const groups = new Map<string, TaskPriceOffer[]>()
  for (const offer of state.offers) {
    const id = offer.model || UNASSIGNED
    const routes = groups.get(id)
    if (routes) routes.push(offer)
    else groups.set(id, [offer])
  }
  const fallbackModel =
    state.offers.find((offer) => offer.enabled)?.model ?? state.offers[0]?.model
  const model =
    selectedModel && groups.has(selectedModel)
      ? selectedModel
      : fallbackModel || UNASSIGNED
  const routes = groups.get(model) ?? []
  const templates = state.offers.filter(
    (offer) => offer.canClone && !offer.template
  )
  const candidates = mode === 'add-model' ? templates : routes
  const selected = mode === 'add-model' ? template : selectedRoute
  const current =
    candidates.find((offer) => offerKey(offer) === selected) ??
    candidates.find((offer) => offer.enabled) ??
    candidates[0]
  if (!current) return <EmptyState title={t('No data')} />
  const active = routes.some((offer) => offer.enabled)

  return (
    <div className='space-y-5'>
      <p className='text-muted-foreground text-sm'>
        {t('Manage flat-rate Seedance video models and their upstream routes.')}
      </p>
      {mode !== 'add-model' && (
        <Field>
          <FieldLabel htmlFor='offer-model'>{t('Public model')}</FieldLabel>
          <Combobox
            id='offer-model'
            value={model}
            onValueChange={(value) => {
              if (!value) return
              setSelectedModel(value)
              setSelectedRoute('')
              setMode('edit')
            }}
            options={Array.from(groups, ([id, offers]) => {
              if (id === UNASSIGNED) {
                return { value: id, label: t('Unassigned routes') }
              }
              const online = offers.some((offer) => offer.enabled)
              return {
                value: id,
                label: online ? id : `${id} · ${t('Disabled')}`,
              }
            })}
          />
        </Field>
      )}
      {mode === 'edit' ? (
        <div className='flex flex-wrap gap-2'>
          <Button
            variant='outline'
            disabled={!templates.length}
            onClick={() => {
              setTemplate(current.canClone ? offerKey(current) : '')
              setMode('add-model')
            }}
          >
            {t('Add model')}
          </Button>
          <Button
            variant='outline'
            disabled={
              !current.model || (!current.canClone && !current.template)
            }
            onClick={() => setMode('add-route')}
          >
            {t('Add upstream route')}
          </Button>
          <Button
            variant='outline'
            disabled={!active || disable.isPending}
            onClick={() => disable.mutate({ model, revision: state.revision })}
          >
            {t('Take model offline')}
          </Button>
        </div>
      ) : (
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <h3 className='text-sm font-medium'>
            {mode === 'add-model' ? t('Add model') : t('Add upstream route')}
          </h3>
          <Button variant='ghost' size='sm' onClick={() => setMode('edit')}>
            {t('Cancel')}
          </Button>
        </div>
      )}
      <Field>
        <FieldLabel htmlFor='offer-route'>
          {mode === 'edit' ? t('Upstream route') : t('Capability template')}
        </FieldLabel>
        <Combobox
          id='offer-route'
          value={offerKey(current)}
          onValueChange={(value) => {
            if (mode === 'add-model') setTemplate(value ?? '')
            else setSelectedRoute(value ?? '')
          }}
          options={candidates.map((offer) => ({
            value: offerKey(offer),
            label: `${offer.wire} · ${offer.resolution}${mode === 'edit' && !offer.enabled ? ` · ${t('Disabled')}` : ''}`,
          }))}
        />
      </Field>
      <OfferForm
        key={`${state.revision}:${mode}:${offerKey(current)}`}
        pluginKey={pluginKey}
        revision={state.revision}
        current={current}
        mode={mode}
        onPublished={(offer) => {
          setSelectedModel(offer.model || UNASSIGNED)
          setSelectedRoute(offerKey(offer))
          setMode('edit')
        }}
      />
      {review && (
        <ConfirmDialog
          open
          destructive
          onOpenChange={(open) => {
            if (!open && !disable.isPending) setReview(null)
          }}
          title={t('Take model offline?')}
          confirmText={t('Publish')}
          isLoading={disable.isPending}
          handleConfirm={() =>
            disable.mutate({
              model: review.model,
              revision: review.revision,
              confirmation: review.preview.confirmation,
            })
          }
          desc={
            <div className='space-y-3'>
              <code className='break-all'>{review.model}</code>
              <ul className='list-inside list-disc break-all'>
                {review.preview.offers.map((offer) => (
                  <li key={offerKey(offer)}>
                    {offer.wire} · {offer.resolution}
                  </li>
                ))}
              </ul>
              <OfferChannelDiff channels={review.preview.channels} />
            </div>
          }
        />
      )}
    </div>
  )
}

function OfferForm({
  pluginKey,
  revision,
  current,
  mode = 'edit',
  onPublished,
}: {
  pluginKey: string
  revision: string
  current: TaskPriceOffer
  mode?: OfferEditorMode
  onPublished: (offer: TaskPriceOffer) => void
}) {
  const { t, i18n } = useTranslation()
  const client = useQueryClient()
  const [clone, setClone] = useState(false)
  const adding = mode !== 'edit' || clone
  const [wire, setWire] = useState('')
  const [newModel, setNewModel] = useState('')
  const publicModel =
    mode === 'add-model' ? newModel.trim() : current.publicModel
  const [cost, setCost] = useState(
    mode !== 'edit' || current.costFen == null
      ? ''
      : String(current.costFen / 100)
  )
  const currentSale =
    current.saleFen == null ? '' : String(current.saleFen / 100)
  const [sale, setSale] = useState(
    mode !== 'edit' && current.price > 0 ? String(current.price) : currentSale
  )
  const limits = current.limits
  const [maxSeconds, setMaxSeconds] = useState(
    String(current.maxSeconds ?? limits?.maxSeconds ?? '')
  )
  const [aspectRatios, setAspectRatios] = useState(
    current.aspectRatios ?? limits?.aspectRatios ?? []
  )
  const durationCap =
    maxSeconds === '' ? limits?.maxSeconds : Number(maxSeconds)
  const selectedRatios = limits?.aspectRatios.filter((ratio) =>
    aspectRatios.includes(ratio)
  )
  const [enabled, setEnabled] = useState(current.enabled)
  const [review, setReview] = useState<{
    offer: TaskOfferEdit
    preview: TaskOfferPreview
  } | null>(null)
  const costFen = parseFen(cost)
  const saleFen = parseFen(sale)
  const bad =
    [costFen, saleFen].some(
      (p) => p !== null && (!Number.isInteger(p) || p <= 0 || p > 1000000)
    ) ||
    (saleFen == null && costFen == null) ||
    (costFen !== null && saleFen !== null && saleFen < costFen) ||
    (adding && (!wire.trim() || costFen === null)) ||
    (mode === 'add-model' &&
      !/^lecapi-[a-z0-9][a-z0-9_.-]{0,88}$/.test(publicModel ?? '')) ||
    ((mode === 'add-model' || current.publicModel) && saleFen === null) ||
    (limits &&
      (durationCap == null ||
        !Number.isInteger(durationCap) ||
        durationCap < limits.minSeconds ||
        durationCap > limits.maxSeconds ||
        !selectedRatios?.length))
  const offer: TaskOfferEdit = {
    wire: adding ? wire.trim() : current.wire,
    resolution: current.resolution,
    costFen,
    saleFen,
    enabled: adding || enabled,
    template: adding ? current.template || current.wire : current.template,
    publicModel,
    maxSeconds: durationCap !== limits?.maxSeconds ? durationCap : undefined,
    aspectRatios:
      selectedRatios?.length !== limits?.aspectRatios.length
        ? selectedRatios
        : undefined,
  }
  const preview = useMutation({
    mutationFn: (edit: TaskOfferEdit) =>
      updateTaskOffer(pluginKey, revision, edit),
    onSuccess: (data, edit) => setReview({ offer: edit, preview: data }),
    onError: (error) => handleServerError(error),
  })
  const publish = useMutation({
    mutationFn: (r: NonNullable<typeof review>) =>
      updateTaskOffer(pluginKey, revision, r.offer, r.preview.confirmation),
    onSuccess: async (data) => {
      setReview(null)
      onPublished(data.next)
      toast.success(t('Offer published'))
      await refreshOfferQueries(client, pluginKey)
    },
    onError: (err) => {
      setReview(null)
      handleServerError(err)
      void client.invalidateQueries({ queryKey: ['task-offers', pluginKey] })
    },
  })
  return (
    <div className='space-y-5'>
      {!limits && (
        <div className='rounded-md border p-3 text-sm'>
          <span className='text-muted-foreground'>{t('Public model')} </span>
          <code className='break-all'>{current.model}</code> ·{' '}
          {formatOfferPrice(current.price, i18n.language)} / {t('request')}
        </div>
      )}
      {!limits && current.canClone && !current.template && (
        <label className='flex items-center gap-3'>
          <Switch checked={clone} onCheckedChange={setClone} />
          {t('Add a model with these capabilities')}
        </label>
      )}
      {adding && (
        <FieldGroup>
          {mode === 'add-model' && (
            <Field>
              <FieldLabel htmlFor='new-public-model'>
                {t('Public model ID')}
              </FieldLabel>
              <Input
                id='new-public-model'
                placeholder='lecapi-'
                value={newModel}
                onChange={(e) => setNewModel(e.target.value)}
              />
            </Field>
          )}
          {adding && (
            <Field>
              <FieldLabel htmlFor='new-wire'>
                {t('New upstream model ID')}
              </FieldLabel>
              <Input
                id='new-wire'
                value={wire}
                onChange={(e) => setWire(e.target.value)}
              />
            </Field>
          )}
        </FieldGroup>
      )}
      <div className='grid gap-4 sm:grid-cols-2'>
        <div className='space-y-2'>
          <Label htmlFor='offer-cost'>
            {t('Upstream cost (CNY per video)')}
          </Label>
          <Input
            id='offer-cost'
            inputMode='decimal'
            value={cost}
            onChange={(e) => setCost(e.target.value)}
          />
        </div>
        <div className='space-y-2'>
          <Label htmlFor='offer-sale'>
            {t('Fixed sale price (CNY per video)')}
          </Label>
          <Input
            id='offer-sale'
            inputMode='decimal'
            placeholder={t('Automatic')}
            readOnly={mode === 'add-route'}
            value={sale}
            onChange={(e) => setSale(e.target.value)}
          />
        </div>
      </div>
      {mode === 'edit' && (
        <p className='text-muted-foreground text-sm'>
          {current.publicModel
            ? t('The sale price applies to every route on this model.')
            : t(
                'Leave the sale price blank to assign the model to its price channel automatically.'
              )}
        </p>
      )}
      {limits && (
        <FieldGroup className='grid gap-4 sm:grid-cols-2'>
          <Field>
            <FieldLabel htmlFor='offer-duration'>
              {t('Maximum duration (seconds)')}
            </FieldLabel>
            <Input
              id='offer-duration'
              type='number'
              min={limits.minSeconds}
              max={limits.maxSeconds}
              value={maxSeconds}
              aria-describedby='offer-duration-range'
              onChange={(e) => setMaxSeconds(e.target.value)}
            />
            <FieldDescription id='offer-duration-range'>
              {formatNumber(limits.minSeconds, toIntlLocale(i18n.language))}–
              {formatNumber(limits.maxSeconds, toIntlLocale(i18n.language))}
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor='offer-ratios'>{t('Aspect ratios')}</FieldLabel>
            <MultiSelect
              id='offer-ratios'
              options={limits.aspectRatios.map((ratio) => ({
                value: ratio,
                label: ratio,
              }))}
              selected={aspectRatios}
              onChange={setAspectRatios}
            />
          </Field>
        </FieldGroup>
      )}
      {!adding && (
        <label className='flex items-center gap-3'>
          <Switch checked={enabled} onCheckedChange={setEnabled} />
          {limits ? t('Route enabled') : t('Offer enabled')}
        </label>
      )}
      <Button
        disabled={bad || preview.isPending || publish.isPending}
        onClick={() => preview.mutate(offer)}
      >
        {t('Preview channel changes')}
      </Button>
      {review && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open && !publish.isPending) setReview(null)
          }}
          title={t('Publish upstream offer?')}
          desc={
            <div className='space-y-3'>
              <div className='font-mono break-all'>
                {review.preview.next.wire}
              </div>
              <div>
                {review.preview.previous && (
                  <>
                    {review.preview.previous.enabled
                      ? review.preview.previous.model
                      : t('Disabled')}{' '}
                    →{' '}
                  </>
                )}
                {review.preview.next.enabled
                  ? `${review.preview.next.model} (${formatOfferPrice(review.preview.next.price, i18n.language)})`
                  : t('Disabled')}
              </div>
              {review.preview.next.limits && (
                <div className='grid gap-1'>
                  <span>
                    {t('Maximum duration (seconds)')} ·{' '}
                    {formatNumber(
                      review.preview.next.maxSeconds ??
                        review.preview.next.limits.maxSeconds,
                      toIntlLocale(i18n.language)
                    )}
                  </span>
                  <span>
                    {t('Aspect ratios')} ·{' '}
                    {(
                      review.preview.next.aspectRatios ??
                      review.preview.next.limits.aspectRatios
                    ).join(' / ')}
                  </span>
                </div>
              )}
              <OfferChannelDiff channels={review.preview.channels} />
            </div>
          }
          confirmText={t('Publish')}
          isLoading={publish.isPending}
          handleConfirm={() => publish.mutate(review)}
        />
      )}
    </div>
  )
}
