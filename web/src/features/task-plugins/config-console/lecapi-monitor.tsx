import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Switch } from '@/components/ui/switch'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber, formatTimestamp } from '@/lib/format'
import { handleServerError } from '@/lib/handle-server-error'
import { getServerErrorMessage } from '@/lib/server-error-message'

import {
  getLecAPIMonitor,
  listTaskModelCatalogChannels,
  updateLecAPIMonitor,
} from '../api'
import { refreshOfferQueries } from '../lib/offer-prices'
import { LecAPIModels } from './lecapi-models'
import { LecAPISchedule } from './lecapi-schedule'

const monitorKey = ['task-plugin-monitor', 'lecapi']

export function LecAPIMonitor() {
  const { t, i18n } = useTranslation()
  const client = useQueryClient()
  const [selection, setSelection] = useState('')
  const channels = useQuery({
    queryKey: ['task-model-catalog-channels', 'lecapi'],
    queryFn: ({ signal }) => listTaskModelCatalogChannels('lecapi', signal),
    retry: false,
  })
  const query = useQuery({
    queryKey: monitorKey,
    queryFn: ({ signal }) => getLecAPIMonitor(signal),
    refetchInterval: ({ state: { data } }) => {
      if (!data?.monitor.enabled) return false
      const remaining = data.monitor.next_check_at - data.server_time
      // Recheck just after the deadline instead of leaving the timer at zero.
      if (remaining > 0) return Math.min(15000, (remaining + 1) * 1000)
      return remaining > -45 ? 3000 : 15000
    },
    retry: false,
  })
  const state = query.data?.monitor
  const choices = channels.data ?? []
  let selected = selection || String(state?.channel_id || '')
  if (state?.enabled) selected = String(state.channel_id)
  if (!selected && choices.length === 1) selected = String(choices[0].id)
  const valid = choices.some((channel) => String(channel.id) === selected)
  const update = useMutation({
    mutationFn: updateLecAPIMonitor,
    onSuccess: async (result, { action }) => {
      await client.invalidateQueries({ queryKey: monitorKey })
      if (action === 'interval') {
        toast.success(t('Setting saved'))
        return
      }
      if (action === 'disable') return
      if (!result.problem) {
        toast.success(t('Sync completed'))
        await Promise.all([
          refreshOfferQueries(client, 'lecapi'),
          client.invalidateQueries({
            queryKey: ['perf-metrics-summary', 24, 'pricing'],
          }),
        ])
      }
    },
    onError: (error) => handleServerError(error),
  })
  if (query.isError || channels.isError) {
    return (
      <ErrorState
        description={getServerErrorMessage(query.error ?? channels.error)}
        onRetry={() => {
          void query.refetch()
          void channels.refetch()
        }}
      />
    )
  }
  if (!query.data || !state || channels.isPending) return <LoadingState />
  const problems: Record<string, string> = {
    credentials: t('The upstream rejected the channel credentials'),
    channel: t('This channel is unavailable for the selected plugin'),
    incomplete: t('Incomplete upstream catalog. The current models were kept.'),
    connection: t('Could not fetch upstream models from this channel'),
    custom: t('Switch to the built-in LecAPI plugin to enable sync.'),
    publish: t(
      'Could not publish the catalog. Check model pricing and channel mappings.'
    ),
  }
  const saving = update.isPending && update.variables.action === 'interval'
  const syncing =
    update.isPending && !saving && update.variables.action !== 'disable'
  const locale = toIntlLocale(i18n.language)
  const timestamp = (value: number) => (value ? formatTimestamp(value) : '—')
  const changes = [
    { label: t('Added models'), items: state.added },
    { label: t('Updated models'), items: state.updated },
    { label: t('Removed models'), items: state.removed },
    { label: t('Skipped'), items: state.skipped },
  ]
  return (
    <div className='space-y-5'>
      <section className='space-y-4 rounded-xl border p-4 sm:p-5'>
        <div className='flex flex-wrap items-center gap-3'>
          <Combobox
            className='w-full sm:w-64'
            aria-label={t('Channel')}
            placeholder={t('Select channel')}
            options={choices.map((channel) => ({
              label: channel.name,
              value: String(channel.id),
            }))}
            value={valid ? selected : ''}
            disabled={state.enabled || update.isPending || !choices.length}
            onValueChange={(value) => setSelection(value ?? '')}
          />
          <label className='flex items-center gap-2 text-sm font-medium'>
            <Switch
              checked={state.enabled}
              disabled={update.isPending || (!state.enabled && !valid)}
              onCheckedChange={(on) =>
                update.mutate({
                  action: on ? 'enable' : 'disable',
                  channel_id: Number(selected),
                })
              }
            />
            {t('Auto sync')}
          </label>
          <Button
            className='ml-auto'
            disabled={update.isPending || !valid}
            onClick={() =>
              update.mutate({ action: 'sync', channel_id: Number(selected) })
            }
          >
            <RefreshCw className={syncing ? 'animate-spin' : undefined} />
            {syncing ? t('Syncing...') : t('Sync now')}
          </Button>
        </div>
        <LecAPISchedule
          key={query.data.interval}
          interval={query.data.interval}
          deadline={
            state.enabled && state.next_check_at
              ? query.dataUpdatedAt +
                (state.next_check_at - query.data.server_time) * 1000
              : null
          }
          disabled={update.isPending}
          saving={saving}
          onSave={(interval) => update.mutate({ action: 'interval', interval })}
        />
        <div className='text-muted-foreground space-y-1 text-sm'>
          <p>
            {t(
              'Auto sync applies model additions, price changes and removals to the plugin and selected channel.'
            )}
          </p>
          <p>
            {t(
              'Remove lec- and replace qn with seedance. Image models add ¥0.01 per request. Audio and video models add ¥0.01 per second or ¥0.10 per request. Video models also add ¥0.10 per reference image or ¥1 per million tokens where applicable.'
            )}
          </p>
        </div>
        {!choices.length && (
          <p role='status' className='text-sm'>
            {t('Bind an enabled task channel to LecAPI to start syncing.')}
          </p>
        )}
        {state.problem && (
          <p role='alert' className='text-destructive text-sm'>
            {problems[state.problem] ?? t('Sync failed')}
          </p>
        )}
        {state.metrics_failed && !state.problem && (
          <p
            role='status'
            className='text-sm text-amber-700 dark:text-amber-400'
          >
            {t(
              'Models synced, but performance data could not be refreshed. Cards still use available data from the last 24 hours.'
            )}
          </p>
        )}
        <div
          className='text-muted-foreground flex flex-wrap items-center gap-x-5 gap-y-2 border-t pt-3 text-xs tabular-nums'
          aria-live='polite'
        >
          <Badge variant='secondary' className='font-mono'>
            {query.data.version || '—'}
          </Badge>
          <span>
            {t('Last checked')} · {timestamp(state.checked_at)}
          </span>
          <span>
            {t('Last successful sync')} · {timestamp(state.succeeded_at)}
          </span>
          {!!state.metrics_at && (
            <span>
              {t('Model performance')} · {timestamp(state.metrics_at)} ·{' '}
              {t('Models')} {formatNumber(state.metrics_models ?? 0, locale)} /{' '}
              {formatNumber(query.data.models.length, locale)}
            </span>
          )}
        </div>
        {changes.some((change) => change.items?.length) && (
          <details className='text-sm'>
            <summary className='cursor-pointer'>
              {t('Last change')} · {timestamp(state.changed_at)}
              {changes.map(({ label, items }) =>
                items?.length ? (
                  <span className='text-muted-foreground ms-3' key={label}>
                    {label} {formatNumber(items.length, locale)}
                  </span>
                ) : null
              )}
            </summary>
            <div className='mt-3 space-y-3'>
              {changes.map(({ label, items }) =>
                items?.length ? (
                  <div key={label} className='flex flex-wrap gap-1'>
                    <span className='mr-2'>
                      {label} ({formatNumber(items.length, locale)})
                    </span>
                    {items.map((id) => (
                      <Badge
                        key={id}
                        variant='outline'
                        className='font-mono break-all whitespace-normal'
                      >
                        {id}
                      </Badge>
                    ))}
                  </div>
                ) : null
              )}
            </div>
          </details>
        )}
      </section>
      <LecAPIModels models={query.data.models} />
    </div>
  )
}
