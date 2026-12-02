import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { toIntlLocale } from '@/i18n/languages'
import { handleServerError } from '@/lib/handle-server-error'

import { getTaskOffers, updateTaskOffer } from '../api'
import type { TaskOfferEdit, TaskOfferPreview, TaskPriceOffer } from '../types'

function parseFen(text: string) {
  if (!text.trim()) return null
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(text.trim())) return Number.NaN
  const [yuan, fraction = ''] = text.trim().split('.')
  return Number(yuan) * 100 + Number(fraction.padEnd(2, '0'))
}

export function PluginOffers({ pluginKey }: { pluginKey: string }) {
  const { t } = useTranslation()
  const result = useQuery({
    queryKey: ['task-offers', pluginKey],
    queryFn: () => getTaskOffers(pluginKey),
  })
  const [selected, setSelected] = useState('')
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
  const keyFor = (offer: TaskPriceOffer) => `${offer.wire}\n${offer.resolution}`
  const current =
    offers.find((offer) => keyFor(offer) === selected) ?? offers[0]
  if (!current) return null
  return (
    <div className='space-y-5'>
      <div className='space-y-2'>
        <Label htmlFor='upstream-offer'>{t('Upstream offer')}</Label>
        <Combobox
          id='upstream-offer'
          value={keyFor(current)}
          onValueChange={(value) => setSelected(value ?? '')}
          options={offers.map((offer) => ({
            value: keyFor(offer),
            label: `${offer.wire} · ${offer.resolution}${offer.enabled ? '' : ` · ${t('Disabled')}`}`,
          }))}
        />
      </div>
      <OfferForm
        key={revision + keyFor(current)}
        pluginKey={pluginKey}
        revision={revision}
        current={current}
        onPublished={setSelected}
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
  onPublished: (key: string) => void
}) {
  const { t, i18n } = useTranslation()
  const client = useQueryClient()
  const [clone, setClone] = useState(false)
  const [wire, setWire] = useState('')
  const [cost, setCost] = useState(
    current.costFen == null ? '' : String(current.costFen / 100)
  )
  const [sale, setSale] = useState(
    current.saleFen == null ? '' : String(current.saleFen / 100)
  )
  const [enabled, setEnabled] = useState(current.enabled)
  const [review, setReview] = useState<{
    offer: TaskOfferEdit
    preview: TaskOfferPreview
  } | null>(null)
  const costFen = parseFen(cost),
    saleFen = parseFen(sale)
  const bad =
    [costFen, saleFen].some(
      (p) => p !== null && (!Number.isInteger(p) || p <= 0 || p > 1000000)
    ) ||
    (saleFen == null && costFen == null) ||
    (costFen !== null && saleFen !== null && saleFen < costFen) ||
    (clone && (!wire.trim() || costFen === null))
  const offer = {
    wire: clone ? wire.trim() : current.wire,
    resolution: current.resolution,
    costFen,
    saleFen,
    enabled: clone || enabled,
    template: clone ? current.wire : current.template,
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
      onPublished(`${data.next.wire}\n${data.next.resolution}`)
      toast.success(t('Offer published'))
      await Promise.all(
        [
          ['task-offers', pluginKey],
          ['task-plugin', pluginKey],
          ['task-plugin-versions', pluginKey],
          ['task-plugins'],
          ['pricing'],
          ['channels'],
          ['model-pricing-issues'],
        ].map((queryKey) => client.invalidateQueries({ queryKey }))
      )
    },
    onError: (err) => {
      setReview(null)
      handleServerError(err)
      void client.invalidateQueries({ queryKey: ['task-offers', pluginKey] })
    },
  })
  // The provider contract is always quoted in CNY, independent of site display currency.
  const price = new Intl.NumberFormat(toIntlLocale(i18n.language), {
    style: 'currency',
    currency: 'CNY',
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  })
  return (
    <div className='space-y-5'>
      <div className='rounded-md border p-3 text-sm'>
        <span className='text-muted-foreground'>{t('Public model')} </span>
        <code className='break-all'>{current.model}</code> ·{' '}
        {price.format(current.price)} / {t('request')}
      </div>
      {current.canClone && !current.template && (
        <label className='flex items-center gap-3'>
          <Switch checked={clone} onCheckedChange={setClone} />
          {t('Add a model with these capabilities')}
        </label>
      )}
      {clone && (
        <div className='space-y-2'>
          <Label htmlFor='new-wire'>{t('New upstream model ID')}</Label>
          <Input
            id='new-wire'
            value={wire}
            onChange={(e) => setWire(e.target.value)}
          />
        </div>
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
      {!clone && (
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
                {review.preview.previous?.enabled
                  ? review.preview.previous.model
                  : t('Disabled')}{' '}
                →{' '}
                {review.preview.next.enabled
                  ? `${review.preview.next.model} (${price.format(review.preview.next.price)})`
                  : t('Disabled')}
              </div>
              {review.preview.channels.length ? (
                review.preview.channels.map((ch) => (
                  <div key={ch.id} className='break-all'>
                    #{ch.id} {ch.name}
                    {ch.remove?.map((id) => (
                      <div key={id}>− {id}</div>
                    ))}
                    {ch.add?.map((id) => (
                      <div key={id}>+ {id}</div>
                    ))}
                  </div>
                ))
              ) : (
                <p>{t('Channel model lists are unchanged.')}</p>
              )}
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
