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
import { ImageIcon } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import {
  formatTaskUsageUnitPrice,
  type DynamicPriceOptions,
} from '../lib/dynamic-price'
import { groupSpecQuotes, resolutionHeight } from '../lib/model-helpers'
import type { CatalogImageSpec } from '../types'
import { SpecOptions } from './spec-options'

export function ImageSpecPanel({
  specs,
  priceOptions,
}: {
  specs: CatalogImageSpec[]
  priceOptions: DynamicPriceOptions
}) {
  const { t } = useTranslation()
  const [size, setSize] = useState<string>()
  const [action, setAction] = useState<string>()
  const sizes = [
    ...new Set(specs.map((s) => s.resolution ?? s.imageSize ?? '')),
  ].sort((a, b) => resolutionHeight(a) - resolutionHeight(b))
  const activeSize =
    size !== undefined && sizes.includes(size) ? size : sizes[0]
  const options = specs.filter(
    (s) => (s.resolution ?? s.imageSize ?? '') === activeSize
  )
  const actions = [...new Set(options.map((s) => s.action ?? ''))]
  const activeAction =
    action !== undefined && actions.includes(action) ? action : actions[0]
  const quotes = groupSpecQuotes(
    options.filter((s) => (s.action ?? '') === activeAction),
    (s) => `${s.rate.unit}:${s.rate.amount}`
  )
  const labels: Record<string, string> = {
    imagine: t('Generate'),
    edits: t('Edit'),
    blend: t('Blend'),
    hd_upscale: t('Upscale'),
  }
  return (
    <div className='grid min-w-0 gap-2'>
      {Array.from(quotes, ([key, rows], index) => {
        const { rate } = rows[0]
        const limits = new Map(
          rows.map((row) => [
            JSON.stringify([
              row.minImages ?? 0,
              row.maxImages,
              row.maxOutputs ?? 0,
              !!row.requiresSourceTask,
            ]),
            row,
          ])
        )
        return (
          <div
            className='grid min-w-0 gap-2'
            key={index === 0 ? 'primary' : key}
          >
            <div className='stolas-video-spec-box bg-muted/30 grid min-w-0 gap-1 rounded-xl border px-3 py-2'>
              {index === 0 && sizes.some(Boolean) && (
                <SpecOptions
                  label={
                    options[0].imageSize
                      ? t('Image size')
                      : t('Output resolution')
                  }
                  values={sizes}
                  active={activeSize}
                  onChange={setSize}
                />
              )}
              {index === 0 && actions.some(Boolean) && (
                <SpecOptions
                  label={t('Action')}
                  values={actions}
                  active={activeAction}
                  onChange={setAction}
                  display={(v) => labels[v] ?? v}
                />
              )}
              <div
                role='group'
                aria-label={t('Pricing')}
                aria-live='polite'
                aria-atomic='true'
                className='mt-1 border-t pt-1.5 text-xs tabular-nums'
              >
                <strong className='text-sm'>
                  {formatTaskUsageUnitPrice(rate.amount, priceOptions)}
                </strong>{' '}
                <span className='text-muted-foreground'>
                  / {rate.unit === 'image' ? t('image') : t('call')}
                </span>
              </div>
            </div>
            {Array.from(limits, ([limitKey, spec]) => (
              <ImageMaterialLimits key={limitKey} spec={spec} />
            ))}
          </div>
        )
      })}
    </div>
  )
}

function ImageMaterialLimits({ spec }: { spec: CatalogImageSpec }) {
  const { t, i18n } = useTranslation()
  const count = (n: number) => formatNumber(n, toIntlLocale(i18n.language))
  const min = spec.minImages ?? 0
  const max = spec.maxImages
  let range = min ? `≥${count(min)}` : ''
  if (max !== undefined && max > 0) {
    range = `≤${count(max)}`
    if (min === max) range = count(max)
    else if (min) range = `${count(min)}–${count(max)}`
  }
  return (
    <div
      role='group'
      aria-label={t('Reference material limits')}
      className='stolas-material-limits flex flex-wrap gap-1'
    >
      <Badge variant='outline' className='gap-1 font-normal'>
        <ImageIcon aria-hidden='true' />
        {max === 0
          ? t('No reference files')
          : [t('Reference images'), range].filter(Boolean).join(' ')}
      </Badge>
      {!!spec.maxOutputs && (
        <Badge variant='outline'>
          {t('Number of images to generate')} ≤{count(spec.maxOutputs)}
        </Badge>
      )}
      {spec.requiresSourceTask && (
        <Badge variant='outline'>{t('Completed source task required')}</Badge>
      )}
    </div>
  )
}
