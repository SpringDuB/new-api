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

import { formatUptimePct, getSuccessRateDotClass } from '../lib/format'
import type { SuccessRatePoint } from '../types'

export function HourlySuccessHistory(props: {
  points: SuccessRatePoint[]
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
    props.points
      .filter(
        (point) =>
          Number.isFinite(point.success_rate) &&
          point.success_rate >= 0 &&
          point.success_rate <= 100
      )
      .map((point) => [Math.floor(point.ts / 3600) * 3600, point.success_rate])
  )
  const slots = Array.from({ length: 24 }, (_, index) => {
    const ts = latestHour - (24 - index - 1) * 3600
    return { ts, rate: points.get(ts) }
  })
  const observedHours = slots.filter((slot) => slot.rate != null).length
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
          data-observed={slot.rate != null}
          className={cn(
            props.slotClassName,
            slot.rate != null && getSuccessRateDotClass(slot.rate)
          )}
          title={
            slot.rate == null
              ? t('No recorded requests')
              : `${clock.format(slot.ts * 1000)} · ${formatUptimePct(slot.rate)}`
          }
        />
      ))}
    </div>
  )
}
