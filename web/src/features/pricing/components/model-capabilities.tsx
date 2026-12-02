import type { TFunction } from 'i18next'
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
import { ArrowRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { toIntlLocale } from '@/i18n/languages'
import { formatCompactNumber, formatNumber } from '@/lib/format'

import {
  getModelCategory,
  getModelCategoryLabels,
} from '../lib/model-categories'
import {
  getDocumentedParameters,
  type DocumentedParameter,
} from '../lib/model-documentation'
import type { CatalogVideoSpec, PricingModel } from '../types'

const PARAMETER_LABELS: Record<string, string> = {
  prompt: 'Prompt',
  duration: 'Video duration',
  seconds: 'Video duration',
  resolution: 'Output resolution',
  aspect_ratio: 'Aspect ratio',
  size: 'Image size',
  images: 'Reference images',
  videos: 'Reference videos',
  audios: 'Reference audio',
  first_frame: 'First frame',
  last_frame: 'Last frame',
  n: 'Image count',
}
const MODALITY_LABELS: Record<string, string> = {
  text: 'Text',
  image: 'Image',
  audio: 'Audio',
  video: 'Video',
  file: 'File',
}
const CAPABILITY_LABELS: Record<string, string> = {
  function_calling: 'Function calling',
  streaming: 'Streaming',
  vision: 'Vision',
  json_mode: 'JSON mode',
  structured_output: 'Structured output',
  reasoning: 'Reasoning',
  tools: 'Tools',
  system_prompt: 'System prompt',
  web_search: 'Web search',
  code_interpreter: 'Code interpreter',
  caching: 'Prompt caching',
  embeddings: 'Embeddings',
}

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
function videoCapabilityParameters(
  specs: readonly CatalogVideoSpec[],
  t: TFunction,
  locale: string | undefined
): DocumentedParameter[] {
  const notes = new Map<string, Set<string>>()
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
  return [...notes].map(([name, descriptions]) => ({
    name,
    description: [...descriptions].join('\n'),
    required: false,
    unsupported: false,
  }))
}

export function ModelCapabilities(props: { model: PricingModel }) {
  const { t, i18n } = useTranslation()
  const parameters = getDocumentedParameters(props.model)
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  for (const parameter of videoCapabilityParameters(
    props.model.video_specs ?? [],
    t,
    locale
  )) {
    const names =
      parameter.name === 'seconds' ? ['seconds', 'duration'] : [parameter.name]
    if (!parameters.some((field) => names.includes(field.name))) {
      parameters.push(parameter)
    }
  }
  const input = props.model.input_modalities?.map((modality) =>
    t(MODALITY_LABELS[modality])
  )
  const output = props.model.output_modalities?.map((modality) =>
    t(MODALITY_LABELS[modality])
  )
  const highlights = parameters.filter((parameter) =>
    ['duration', 'seconds', 'resolution', 'aspect_ratio', 'size'].includes(
      parameter.name
    )
  )
  const materials = parameters.filter(
    (parameter) =>
      ![
        'duration',
        'seconds',
        'resolution',
        'aspect_ratio',
        'size',
        'prompt',
      ].includes(parameter.name)
  )

  return (
    <section
      aria-label={t('Capabilities')}
      className='stolas-model-capabilities'
    >
      <div className='stolas-model-output'>
        <div>
          <span className='text-muted-foreground text-xs'>
            {t('Model type')}
          </span>
          <p className='mt-1 text-lg font-medium'>
            {getModelCategoryLabels(t)[getModelCategory(props.model)]}
          </p>
        </div>
        {input?.length || output?.length ? (
          <div className='flex flex-wrap items-center gap-3 text-sm'>
            <span>{input?.join(' / ')}</span>
            <ArrowRight
              aria-hidden='true'
              className='text-muted-foreground size-4'
            />
            <span>{output?.join(' / ')}</span>
          </div>
        ) : null}
        <dl className='flex flex-wrap gap-6 text-sm'>
          {props.model.context_length ? (
            <div>
              <dt className='text-muted-foreground'>{t('Context')}</dt>
              <dd>{formatCompactNumber(props.model.context_length, locale)}</dd>
            </div>
          ) : null}
          {props.model.max_output_tokens ? (
            <div>
              <dt className='text-muted-foreground'>{t('Max output')}</dt>
              <dd>
                {formatCompactNumber(props.model.max_output_tokens, locale)}
              </dd>
            </div>
          ) : null}
        </dl>
      </div>
      {props.model.capabilities?.length ? (
        <div className='flex flex-wrap gap-2'>
          {props.model.capabilities.map((capability) => (
            <Badge variant='secondary' key={capability}>
              {t(CAPABILITY_LABELS[capability] ?? capability)}
            </Badge>
          ))}
        </div>
      ) : null}
      {highlights.length > 0 && (
        <dl className='stolas-model-capability-grid'>
          {highlights.map((parameter) => (
            <div key={parameter.name}>
              <dt>
                {t(PARAMETER_LABELS[parameter.name] ?? parameter.name)}
                <code className='stolas-model-field'>{parameter.name}</code>
              </dt>
              <dd className='whitespace-pre-line'>{parameter.description}</dd>
            </div>
          ))}
        </dl>
      )}
      {materials.length > 0 && (
        <section>
          <h3 className='mb-3 text-sm font-medium'>
            {t('Inputs and requirements')}
          </h3>
          <dl className='stolas-model-requirements'>
            {materials.map((parameter) => (
              <div key={parameter.name}>
                <dt>
                  {PARAMETER_LABELS[parameter.name] &&
                    t(PARAMETER_LABELS[parameter.name])}
                  <code className='stolas-model-field'>{parameter.name}</code>
                  {parameter.required && (
                    <Badge variant='outline'>{t('required')}</Badge>
                  )}
                </dt>
                <dd
                  className={
                    parameter.unsupported
                      ? 'text-muted-foreground whitespace-pre-line'
                      : 'whitespace-pre-line'
                  }
                >
                  {parameter.description}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      {parameters.length === 0 && props.model.description && (
        <p className='text-muted-foreground text-sm leading-7 whitespace-pre-line'>
          {props.model.description}
        </p>
      )}
      {parameters.length === 0 &&
        !props.model.description &&
        !props.model.capabilities?.length && (
          <p className='text-muted-foreground text-sm'>
            {t(
              'Detailed capabilities have not been published for this model yet.'
            )}
          </p>
        )}
    </section>
  )
}
