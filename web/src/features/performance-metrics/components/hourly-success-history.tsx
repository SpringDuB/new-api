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
import { useTranslation } from 'react-i18next'

import { toIntlLocale } from '@/i18n/languages'
import { cn } from '@/lib/utils'

import {
  formatLatency,
  formatUptimePct,
  getSuccessRateDotClass,
} from '../lib/format'
import type { CatalogMetricHour } from '../types'

export function HourlySuccessHistory(props: {
  points: CatalogMetricHour[]
  windowEnd: number
  className: string
  slotClassName?: string
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const clock = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
  })
  const latestHour = Math.floor(props.windowEnd / 3600) * 3600
  const points = new Map(
    props.points.map((point) => [Math.floor(point.ts / 3600) * 3600, point])
  )
  const health = {
    healthy: { color: 'bg-emerald-500', label: t('Healthy') },
    degraded: { color: 'bg-amber-500', label: t('Warning') },
    unhealthy: { color: 'bg-red-500', label: t('Error') },
  }
  const slots = Array.from({ length: 24 }, (_, index) => {
    const ts = latestHour - (24 - index - 1) * 3600
    const point = points.get(ts)
    const rate = point?.success_rate
    const valid =
      rate != null && Number.isFinite(rate) && rate >= 0 && rate <= 100
    const status = point?.status && health[point.status]
    const observed = valid || !!status
    const details = [clock.format(ts * 1000)]
    if (status) details.push(status.label)
    if (valid) details.push(formatUptimePct(rate))
    if (point?.avg_latency_ms && point.avg_latency_ms > 0) {
      details.push(formatLatency(point.avg_latency_ms))
    }
    return {
      ts,
      observed,
      color: status?.color ?? (valid && getSuccessRateDotClass(rate)),
      title:
        details.length > 1 ? details.join(' · ') : t('No recorded requests'),
    }
  })
  const observedHours = slots.filter((slot) => slot.observed).length
  return (
    <div
      className={props.className}
      role='img'
      aria-label={t('{{count}} of 24 hours have recorded requests', {
        count: observedHours,
      })}
    >
      {slots.map((slot) => (
        <span
          key={slot.ts}
          data-observed={slot.observed}
          className={cn(props.slotClassName, slot.color)}
          title={slot.title}
        />
      ))}
    </div>
  )
}
