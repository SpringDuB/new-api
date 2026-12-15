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
import { ImageIcon, Music2, ScanFace, Timer, Video } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { resolveLocalizedText } from '@/lib/localized-text'

import {
  formatTaskUsageUnitPrice,
  type DynamicPriceOptions,
} from '../lib/dynamic-price'
import { groupSpecQuotes, resolutionHeight } from '../lib/model-helpers'
import type {
  CatalogVideoSpec,
  VideoInputCombination,
  VideoUnitRate,
} from '../types'
import { SpecOptions } from './spec-options'

function MaterialLimits({
  combination,
}: {
  combination: VideoInputCombination
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.language)
  const {
    maxima,
    minima,
    total,
    videoSeconds,
    videoTotalSeconds,
    videoWithinOutput,
    nativeFace,
  } = combination
  const sum = maxima.reduce((n, count) => n + count, 0)
  const materials = [
    { kind: 'image', label: t('Images'), Icon: ImageIcon },
    { kind: 'video', label: t('Videos'), Icon: Video },
    { kind: 'audio', label: t('Audio'), Icon: Music2 },
  ]
  return (
    <div
      role='group'
      aria-label={t('Reference material limits')}
      className='stolas-material-limits flex flex-wrap items-center gap-1'
    >
      {sum === 0 && <Badge variant='outline'>{t('No reference files')}</Badge>}
      {materials.map(({ kind, label, Icon }, index) => {
        const max = maxima[index]
        if (!max) return null
        const min = minima[index]
        const upper = formatNumber(max, locale)
        let range = `≤${upper}`
        if (min === max) range = upper
        else if (min > 0) range = `${formatNumber(min, locale)}–${upper}`
        return (
          <Badge key={kind} variant='outline' className='gap-1 font-normal'>
            <Icon aria-hidden='true' />
            {label} {range}
          </Badge>
        )
      })}
      {total < sum && (
        <Badge variant='outline'>
          {t('Total ≤{{limit}}', { limit: formatNumber(total, locale) })}
        </Badge>
      )}
      {!!videoSeconds && (
        <Badge variant='outline'>
          {t('≤{{seconds}} s per clip', {
            seconds: formatNumber(videoSeconds, locale),
          })}
        </Badge>
      )}
      {!!videoTotalSeconds && (
        <Badge variant='outline'>
          {t('≤{{seconds}} s of video in total', {
            seconds: formatNumber(videoTotalSeconds, locale),
          })}
        </Badge>
      )}
      {videoWithinOutput && (
        <Badge variant='outline' className='h-auto whitespace-normal'>
          {t('Reference duration ≤ output duration')}
        </Badge>
      )}
      {nativeFace && (
        <Badge
          variant='outline'
          className='border-emerald-600/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300'
        >
          <ScanFace aria-hidden='true' />
          {t('Native face support')}
        </Badge>
      )}
    </div>
  )
}

// Prefer a route that covers the current choice in every respect. Keep the
// catalog order when the routes offer different trade-offs.
function representativeCombination(combinations: VideoInputCombination[]) {
  return combinations.reduce<VideoInputCombination | undefined>(
    (best, next) => {
      if (!best) return next
      const coversCounts =
        next.total >= best.total &&
        next.maxima.every((max, i) => max >= best.maxima[i]) &&
        next.minima.every((min, i) => min <= best.minima[i])
      const coversVideo =
        !best.maxima[1] ||
        ((!next.videoWithinOutput || best.videoWithinOutput) &&
          (next.videoSeconds || Infinity) >= (best.videoSeconds || Infinity) &&
          (next.videoTotalSeconds || Infinity) >=
            (best.videoTotalSeconds || Infinity))
      return coversCounts &&
        coversVideo &&
        (!best.nativeFace || next.nativeFace)
        ? next
        : best
    },
    undefined
  )
}

// A plain per-call quote can be a range. Other tariffs keep their units and surcharges together.
function videoQuoteKey(row: CatalogVideoSpec) {
  const plain = row.without_reference ?? []
  const video = row.with_reference ?? []
  const perCall = [...plain, ...video].every((rate) => rate.unit === 'request')
  const rates = perCall
    ? 'request'
    : [plain, video].map((mode) =>
        mode.map(({ unit, amount }) => [unit, amount])
      )
  return JSON.stringify([
    rates,
    row.includedImages ?? 0,
    !!row.requiresSourceTask,
  ])
}

function outputPrice(
  rows: CatalogVideoSpec[],
  mode: 'without_reference' | 'with_reference',
  options: DynamicPriceOptions
) {
  const amounts = rows.flatMap((row) => {
    const output = row[mode]?.[0]
    return output ? [output.amount] : []
  })
  if (!amounts.length) return undefined
  const min = formatTaskUsageUnitPrice(Math.min(...amounts), options)
  const max = formatTaskUsageUnitPrice(Math.max(...amounts), options)
  return min === max ? min : `${min} – ${max}`
}

// Only explicit output ranges and choices belong here. A default or a reference
// clip limit does not establish what durations a model can generate.
function videoDurationLabel(
  rows: CatalogVideoSpec[],
  note: string | undefined,
  locale?: string
) {
  const controls = rows[0]?.controls
  let values: number[]
  let separator = '–'
  if (rows.some((row) => row.controls)) {
    if (
      !controls ||
      rows.some(
        (row) =>
          row.controls?.minSeconds !== controls.minSeconds ||
          row.controls.maxSeconds !== controls.maxSeconds
      )
    ) {
      return
    }
    values = [controls.minSeconds, controls.maxSeconds]
  } else {
    const field = note?.split(/[;；\n]/, 1)[0]
    const range = field?.match(
      /(?<![\d.])(\d+)\s*[–—~-]\s*(\d+)\s*(?:秒|s(?:econds?)?\b)/i
    )
    if (range) {
      values = [Number(range[1]), Number(range[2])]
    } else {
      const choices =
        field?.match(
          /(?<![\d.])(\d+(?:\s*\/\s*\d+)+)\s*(?:秒|s(?:econds?)?\b)/i
        ) ??
        field?.match(
          /(?:可选|固定(?:为)?|fixed(?: at)?)\s*(\d+)\s*(?:秒|s(?:econds?)?\b)/i
        )
      if (!choices) return
      values = choices[1].split('/').map(Number)
      separator = ' / '
    }
  }
  if (!values.every((value) => Number.isSafeInteger(value) && value > 0)) return
  if (separator === '–' && values[0] > values[1]) return
  return [...new Set(values)]
    .map((value) => formatNumber(value, locale))
    .join(separator)
}

export function VideoSpecPanel({
  specs,
  durationNote,
  priceOptions,
}: {
  specs: CatalogVideoSpec[]
  durationNote?: string
  priceOptions: DynamicPriceOptions
}) {
  const { t, i18n } = useTranslation()
  const [resolution, setResolution] = useState<string>()
  const [duration, setDuration] = useState<string>()
  const resolutions = [...new Set(specs.map((s) => s.resolution))].sort(
    (a, b) => resolutionHeight(a) - resolutionHeight(b)
  )
  const defaultResolution =
    specs.find((spec) => spec.preferred)?.resolution ?? resolutions[0]
  const activeResolution =
    resolution && resolutions.includes(resolution)
      ? resolution
      : defaultResolution
  const rows = specs.filter((s) => s.resolution === activeResolution)
  const durations = new Map<string, string>()
  for (const row of rows) {
    if (row.duration_tier && !durations.has(row.duration_tier)) {
      durations.set(
        row.duration_tier,
        resolveLocalizedText(row.duration_label, i18n.language) ||
          row.duration_tier
      )
    }
  }
  const activeDuration =
    duration && durations.has(duration)
      ? duration
      : durations.keys().next().value
  const quotes = groupSpecQuotes(
    rows.filter(
      (row) => !row.duration_tier || row.duration_tier === activeDuration
    ),
    videoQuoteKey
  )
  const resolutionPrices = new Map<string, number>()
  for (const spec of specs) {
    const rates = [
      ...(spec.without_reference ?? []),
      ...(spec.with_reference ?? []),
    ]
    const rate = rates[0]
    const existing = resolutionPrices.get(spec.resolution)
    if (
      spec.duration_tier ||
      rate?.unit !== 'request' ||
      rates.some(
        ({ unit, amount }) => unit !== 'request' || amount !== rate.amount
      ) ||
      (existing !== undefined && existing !== rate.amount)
    ) {
      resolutionPrices.clear()
      break
    }
    resolutionPrices.set(spec.resolution, rate.amount)
  }
  const showResolutionPrices = new Set(resolutionPrices.values()).size > 1
  const durationLabel =
    !activeDuration &&
    videoDurationLabel(rows, durationNote, toIntlLocale(i18n.language))
  const controls = (
    <div className='flex flex-wrap items-center gap-x-4 gap-y-1.5'>
      <SpecOptions
        label={t('Output resolution')}
        values={resolutions}
        active={activeResolution}
        onChange={setResolution}
        display={
          showResolutionPrices
            ? (value) => {
                const amount = resolutionPrices.get(value)
                const label = value.replace(/k$/i, 'K')
                return amount === undefined
                  ? label
                  : `${label} · ${formatTaskUsageUnitPrice(amount, priceOptions)}`
              }
            : undefined
        }
      />
      {durationLabel && (
        <span
          className='flex items-center gap-1 text-xs'
          title={t('Video duration')}
        >
          <Timer
            aria-hidden='true'
            className='text-muted-foreground size-3.5'
          />
          <span className='sr-only'>{t('Video duration')}</span>
          <span className='font-medium tabular-nums'>
            {durationLabel} {t('s')}
          </span>
        </span>
      )}
      {activeDuration && (
        <SpecOptions
          label={t('Duration')}
          values={[...durations.keys()]}
          active={activeDuration}
          onChange={setDuration}
          display={(value) => durations.get(value) ?? value}
        />
      )}
    </div>
  )
  return (
    <div className='grid min-w-0 gap-2'>
      {Array.from(quotes, ([key, group], index) => (
        <VideoQuote
          key={index === 0 ? 'primary' : key}
          rows={group}
          priceOptions={priceOptions}
        >
          {index === 0 && controls}
        </VideoQuote>
      ))}
    </div>
  )
}

function VideoQuote({
  rows,
  priceOptions,
  children,
}: {
  rows: CatalogVideoSpec[]
  priceOptions: DynamicPriceOptions
  children: ReactNode
}) {
  const { t } = useTranslation()
  const spec = rows[0]
  const combination = representativeCombination(
    rows.flatMap((row) => row.combinations)
  )
  const plain = rows.find((row) => row.without_reference?.length)
    ?.without_reference?.[0]
  const withVideo = rows.find((row) => row.with_reference?.length)
    ?.with_reference?.[0]
  const referenceRate = spec.with_reference?.find(
    (rate) => rate.unit === 'reference_second'
  )
  const imageRate = [
    ...(spec.without_reference ?? []),
    ...(spec.with_reference ?? []),
  ].find((r) => r.unit === 'reference_image')
  const primary = plain ?? withVideo
  const unitLabels: Record<VideoUnitRate['unit'], string> = {
    request: t('call'),
    second: t('second'),
    reference_image: t('image'),
    reference_second: t('second'),
    video_tokens: t('1M tokens'),
  }
  const plainPrice = outputPrice(rows, 'without_reference', priceOptions)
  const videoPrice = outputPrice(rows, 'with_reference', priceOptions)
  const showSeparatePrices =
    plain &&
    withVideo &&
    (plain.unit !== withVideo.unit || plainPrice !== videoPrice)
  return (
    <div className='grid min-w-0 gap-2'>
      <div className='stolas-video-spec-box bg-muted/30 min-w-0 rounded-xl border px-3 py-2'>
        {children}
        <div
          role='group'
          aria-label={t('Pricing')}
          aria-live='polite'
          aria-atomic='true'
          className='mt-1.5 grid gap-1 border-t pt-1.5 text-xs tabular-nums'
        >
          {primary && (
            <div>
              {showSeparatePrices && (
                <span className='text-muted-foreground me-1'>
                  {t('Without reference video')}
                </span>
              )}
              {!plainPrice && (
                <span className='text-muted-foreground me-1'>
                  {t('With reference video')}
                </span>
              )}
              <strong className='text-sm'>{plainPrice ?? videoPrice}</strong>
              <span className='text-muted-foreground'>
                {' '}
                / {unitLabels[primary.unit]}
              </span>
            </div>
          )}
          {showSeparatePrices && (
            <div>
              <span className='text-muted-foreground me-1'>
                {t('With reference video')}
              </span>
              <strong>{videoPrice}</strong> / {unitLabels[withVideo.unit]}
            </div>
          )}
          {referenceRate && referenceRate.amount > 0 && (
            <div className='text-muted-foreground'>
              {t('Reference video input')}{' '}
              <span className='text-foreground'>
                +{formatTaskUsageUnitPrice(referenceRate.amount, priceOptions)}
              </span>{' '}
              / {t('second')}
            </div>
          )}
          {imageRate && (
            <div className='text-muted-foreground'>
              {t('After {{count}} images', { count: spec.includedImages ?? 0 })}{' '}
              +{formatTaskUsageUnitPrice(imageRate.amount, priceOptions)} /{' '}
              {t('image')}
            </div>
          )}
        </div>
      </div>
      {spec.requiresSourceTask && (
        <Badge variant='outline'>{t('Completed source task required')}</Badge>
      )}
      {combination && <MaterialLimits combination={combination} />}
    </div>
  )
}
