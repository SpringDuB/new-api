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
import type { TFunction } from 'i18next'

import { formatNumber } from '@/lib/format'

import type { CatalogVideoSpec } from '../types'
import type { DocumentedParameter } from './model-documentation'

function videoReferenceRange(
  min: number,
  max: number,
  locale: string | undefined
) {
  if (min === max) return formatNumber(max, locale)
  if (min > 0) {
    return `${formatNumber(min, locale)}–${formatNumber(max, locale)}`
  }
  return `≤${formatNumber(max, locale)}`
}

/** Use the same resolution-specific limits as the catalog cards and canvas. */
export function getVideoDocumentedParameters(
  specs: readonly CatalogVideoSpec[],
  t: TFunction,
  locale: string | undefined
): DocumentedParameter[] {
  const preferred =
    specs.find((spec) => spec.preferred && spec.controls) ??
    specs.find((spec) => spec.controls) ??
    specs.find((spec) => spec.preferred) ??
    specs[0]
  if (!preferred) return []
  const notes = new Map<string, Set<string>>()
  if (preferred.controls && !preferred.requiresSourceTask) {
    notes.set('prompt', new Set([t('Prompt')]))
  }
  const values: Record<string, string | number | undefined> = {
    seconds: preferred.controls?.defaultSeconds,
    resolution: preferred.resolution,
    aspect_ratio: preferred.controls?.defaultAspectRatio,
  }
  const labels = [t('Images'), t('Videos'), t('Audio')]
  for (const spec of specs) {
    const controls = spec.controls
    const fields: [string, string][] = []
    if (controls) {
      fields.push([
        'seconds',
        `${spec.resolution}: ${formatNumber(controls.minSeconds, locale)}–${formatNumber(controls.maxSeconds, locale)} ${t('seconds')}; ${t('Default')}: ${formatNumber(controls.defaultSeconds, locale)} ${t('seconds')}`,
      ])
      fields.push([
        'aspect_ratio',
        `${spec.resolution}: ${controls.aspectRatios.join(' / ')}; ${t('Default')}: ${controls.defaultAspectRatio}`,
      ])
      if (controls.frameInputs) {
        fields.push(['first_frame', `${spec.resolution}: ${labels[0]} ≤1`])
        if (controls.frameInputs > 1) {
          fields.push(['last_frame', `${spec.resolution}: ${labels[0]} ≤1`])
        }
      }
    }
    const alternatives = spec.combinations.map((combo) => {
      const parts = combo.maxima.flatMap((max, index) =>
        max > 0
          ? [
              `${labels[index]} ${videoReferenceRange(combo.minima[index], max, locale)}`,
            ]
          : []
      )
      const referenceCounts = parts.join(' + ') || t('No reference files')
      const limits: string[] = []
      if (combo.total < combo.maxima.reduce((sum, count) => sum + count, 0)) {
        limits.push(
          t('Total ≤{{limit}}', { limit: formatNumber(combo.total, locale) })
        )
      }
      if (combo.videoSeconds) {
        limits.push(
          t('≤{{seconds}} s per clip', {
            seconds: formatNumber(combo.videoSeconds, locale),
          })
        )
      }
      if (combo.videoTotalSeconds) {
        limits.push(
          t('≤{{seconds}} s of video in total', {
            seconds: formatNumber(combo.videoTotalSeconds, locale),
          })
        )
      }
      if (combo.videoWithinOutput) {
        limits.push(t('Reference duration ≤ output duration'))
      }
      if (combo.nativeFace) limits.push(t('Native face support'))
      return [referenceCounts, ...limits].join('; ')
    })
    const resolutionNotes = [
      `${spec.resolution}${spec.preferred ? ` (${t('Default')})` : ''}`,
    ]
    if (alternatives.length) {
      resolutionNotes.push(
        `${spec.resolution}: ${alternatives.join(` ${t('or')} `)}`
      )
    }
    if (controls?.maxAudioVideo) {
      resolutionNotes.push(
        `${labels[1]} + ${labels[2]} ≤${formatNumber(controls.maxAudioVideo, locale)}`
      )
    }
    if (controls?.minClipSeconds) {
      resolutionNotes.push(
        `${labels[1]}: ≥${formatNumber(controls.minClipSeconds, locale)} ${t('seconds')}`
      )
    }
    if (controls?.maxClipTotalSeconds) {
      resolutionNotes.push(
        `${labels[1]} + ${labels[2]}: ≤${formatNumber(controls.maxClipTotalSeconds, locale)} ${t('seconds')}`
      )
    }
    if (
      controls?.fullReferenceMinSeconds &&
      controls.shortMaxImages !== undefined
    ) {
      resolutionNotes.push(
        `<${formatNumber(controls.fullReferenceMinSeconds, locale)} ${t('seconds')}: ${labels[0]} ≤${formatNumber(controls.shortMaxImages, locale)}, ${labels[1]} + ${labels[2]}: 0`
      )
    }
    fields.push(['resolution', resolutionNotes.join('\n')])
    for (const [index, name] of ['images', 'videos', 'audios'].entries()) {
      const ranges = [
        ...new Set(
          spec.combinations.map((combo) =>
            videoReferenceRange(
              combo.minima[index],
              combo.maxima[index],
              locale
            )
          )
        ),
      ]
      if (ranges.length) {
        fields.push([
          name,
          `${spec.resolution}: ${ranges.join(` ${t('or')} `)}`,
        ])
      }
    }
    for (const [name, text] of fields) {
      const descriptions = notes.get(name) ?? new Set<string>()
      descriptions.add(text)
      notes.set(name, descriptions)
    }
  }
  return [...notes].map(([name, descriptions]) => {
    const mediaIndex = ['images', 'videos', 'audios'].indexOf(name)
    const valueType = mediaIndex >= 0 ? 'array' : 'string'
    return {
      name,
      description: [...descriptions].join('\n'),
      required: name === 'prompt',
      unsupported:
        mediaIndex >= 0 &&
        specs.every((spec) =>
          spec.combinations.every((combo) => combo.maxima[mediaIndex] === 0)
        ),
      type: name === 'seconds' ? 'integer' : valueType,
      exampleValue: values[name],
      fromCatalog: true,
    }
  })
}
