import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { handleServerError } from '@/lib/handle-server-error'

import { getTaskOffers, updateTaskOffer } from '../api'
import {
  formatOfferPrice,
  parseFen,
  refreshOfferQueries,
} from '../lib/offer-prices'
import type { TaskOfferEdit, TaskOfferPreview, TaskPriceOffer } from '../types'
import { OfferChannelDiff } from './offer-channel-diff'
import { OfferImportDialog } from './offer-import-dialog'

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

function OfferForm({
  pluginKey,
  revision,
  current,
  onPublished,
}: {
  pluginKey: string
  revision: string
  current: TaskPriceOffer
  onPublished: (offer: TaskPriceOffer) => void
}) {
  const { t, i18n } = useTranslation()
  const client = useQueryClient()
  const [clone, setClone] = useState(false)
  const adding = clone
  const [wire, setWire] = useState('')
  const [cost, setCost] = useState(
    current.costFen == null ? '' : String(current.costFen / 100)
  )
  const currentSale =
    current.saleFen == null ? '' : String(current.saleFen / 100)
  const [sale, setSale] = useState(currentSale)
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
    (adding && (!wire.trim() || costFen === null))
  const offer: TaskOfferEdit = {
    wire: adding ? wire.trim() : current.wire,
    resolution: current.resolution,
    costFen,
    saleFen,
    enabled: adding || enabled,
    template: adding ? current.template || current.wire : current.template,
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
      <div className='rounded-md border p-3 text-sm'>
        <span className='text-muted-foreground'>{t('Public model')} </span>
        <code className='break-all'>{current.model}</code> ·{' '}
        {formatOfferPrice(current.price, i18n.language)} / {t('request')}
      </div>
      {current.canClone && !current.template && (
        <label className='flex items-center gap-3'>
          <Switch checked={clone} onCheckedChange={setClone} />
          {t('Add a model with these capabilities')}
        </label>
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
            value={sale}
            onChange={(e) => setSale(e.target.value)}
          />
        </div>
      </div>
      <p className='text-muted-foreground text-sm'>
        {t(
          'Leave the sale price blank to assign the model to its price channel automatically.'
        )}
      </p>
      {!adding && (
        <label className='flex items-center gap-3'>
          <Switch checked={enabled} onCheckedChange={setEnabled} />
          {t('Offer enabled')}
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
