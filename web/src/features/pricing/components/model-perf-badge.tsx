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
import { Activity, Info } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { HourlySuccessHistory } from '@/features/performance-metrics/components/hourly-success-history'
import {
  formatLatency,
  formatUptimePct,
  getSuccessRateTextClass,
} from '@/features/performance-metrics/lib/format'
import type { CatalogMetric } from '@/features/performance-metrics/types'

export type CatalogActivity = {
  status: 'pending' | 'error' | 'success'
  models: ReadonlyMap<string, CatalogMetric>
  windowEnd?: number
}

export function ModelPerfBadge(props: {
  activity: CatalogActivity
  modelName: string
  children: ReactNode
}) {
  const { t } = useTranslation()
  const { status, models, windowEnd } = props.activity
  const metrics = models.get(props.modelName)
  const recorded = status === 'success' && metrics
  const rate = metrics?.success_rate
  const validRate = typeof rate === 'number' && rate >= 0 && rate <= 100
  let message = t('No recorded requests')
  if (status === 'pending') message = t('Loading...')
  if (status === 'error') message = t('Refresh failed')

  return (
    <div
      className='stolas-model-health'
      role='group'
      aria-label={t('Performance metrics for the last 24 hours')}
    >
      <div className='flex items-center justify-between gap-2'>
        <div className='text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs'>
          <Activity aria-hidden='true' className='size-3.5' />
          {t('Past 24 hours')}
          {recorded && !metrics.supplemented && (
            <Popover>
              <PopoverTrigger
                aria-label={t('About these metrics')}
                className='inline-flex size-5 items-center justify-center rounded-sm focus-visible:ring-2'
              >
                <Info className='size-3.5' aria-hidden='true' />
              </PopoverTrigger>
              <PopoverContent
                side='top'
                aria-label={t('About these metrics')}
                className='text-xs leading-relaxed'
              >
                {t(
                  'Success rate excludes business rejections and includes the current partial hour.'
                )}
              </PopoverContent>
            </Popover>
          )}
          {!recorded && (
            <span className='before:me-1.5 before:content-["·"]'>
              {message}
            </span>
          )}
        </div>
        {props.children}
      </div>
      {recorded && (
        <>
          <dl className='stolas-model-metrics'>
            <div>
              <dt>{t('Success rate')}</dt>
              <dd
                className={
                  validRate ? getSuccessRateTextClass(rate) : undefined
                }
              >
                {validRate ? formatUptimePct(rate) : '—'}
              </dd>
            </div>
            <div>
              <dt>{t('Average completion time')}</dt>
              <dd>{formatLatency(metrics.avg_latency_ms)}</dd>
            </div>
          </dl>
          {windowEnd != null && !!metrics.recent_success_series?.length && (
            <HourlySuccessHistory
              points={metrics.recent_success_series}
              windowEnd={windowEnd}
              className='stolas-model-hours'
            />
          )}
        </>
      )}
    </div>
  )
}
