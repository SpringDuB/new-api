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
import { describe, expect, test } from 'vitest'

import { SORT_OPTIONS } from '../constants'
import { getCatalogPrices, hasBillingUnit, sortModels } from '../lib/filters'
import type { PricingModel } from '../types'

function pricingModel(
  modelName: string,
  overrides: Partial<PricingModel>
): PricingModel {
  return {
    id: 1,
    model_name: modelName,
    quota_type: 0,
    model_ratio: 1,
    completion_ratio: 1,
    enable_groups: ['default'],
    ...overrides,
  }
}

const models = [
  pricingModel('legacy-ratio', { model_ratio: 1, completion_ratio: 4 }),
  pricingModel('legacy-per-call', { quota_type: 1, model_price: 0.05 }),
  pricingModel('expr-tokens', {
    billing_mode: 'tiered_expr',
    billing_expr: 'tier("base", p * 1 + c * 10)',
  }),
  pricingModel('expr-long-context', {
    billing_mode: 'tiered_expr',
    billing_expr:
      'len <= 200000 ? tier("standard", p * 3 + c * 15) : tier("long", p * 6 + c * 22.5)',
  }),
  pricingModel('expr-input-only', {
    billing_mode: 'tiered_expr',
    billing_expr: 'tier("base", p * 0.1)',
  }),
  pricingModel('expr-fixed', {
    billing_mode: 'tiered_expr',
    billing_expr: 'tier("request", fixed(0.02))',
  }),
  pricingModel('expr-task', {
    billing_mode: 'tiered_expr',
    billing_expr: 'tier("base", u("seconds") * 0.1)',
    billing_usage_schema: { seconds: { type: 'number', unit: 'second' } },
    billing_usage_examples: [{ label: '5s', facts: { seconds: 5 } }],
  }),
]

describe('price sorting', () => {
  test('ranks only per-call quotes ahead of video token and duration examples within the same series', () => {
    const token = pricingModel('seedance-2-5-token', {
      quota_type: 1,
      model_price: 0,
      video_specs: [
        {
          resolution: '720p',
          combinations: [],
          without_reference: [{ unit: 'video_tokens', amount: 2 }],
        },
      ],
    })
    const second = pricingModel('seedance-2-5-second', {
      video_specs: [
        {
          resolution: '720p',
          combinations: [],
          without_reference: [{ unit: 'second', amount: 0.02 }],
        },
      ],
    })
    const call = pricingModel('seedance-2-5-call', {
      video_specs: [
        {
          resolution: '720p',
          combinations: [],
          without_reference: [{ unit: 'request', amount: 0.4 }],
        },
      ],
    })
    expect(sortModels([token, second, call], 'request-price-low')).toEqual([
      call,
      token,
      second,
    ])
    expect(getCatalogPrices(token)).toEqual({ token: 2 })
    expect(getCatalogPrices(second)).toEqual({ second: 0.02 })
  })

  test.each([
    ['requests', 'request', 'request-price-low'],
    ['image_count', 'image', 'image-price-low'],
  ] as const)(
    'includes %s in the matching unit filter and price order without counting reference inputs',
    (field, unit, sort) => {
      const task = pricingModel('task', {
        billing_mode: 'tiered_expr',
        billing_expr: `tier("base", u("${field}") * 0.2 + u("reference_seconds") * 0.01 + u("extra_images") * 0.02)`,
        billing_usage_schema: {
          [field]: { type: 'number', unit: 'count' },
          reference_seconds: { type: 'number', unit: 'second' },
          extra_images: { type: 'number', unit: 'count' },
        },
      })
      const prices = getCatalogPrices(task)
      expect(hasBillingUnit(prices, unit)).toBe(true)
      expect(prices).toEqual({ [unit]: 0.2 })
      expect(sortModels([models[0], task], sort)).toEqual([task, models[0]])
    }
  )

  test('compares output duration even when the reference video costs less', () => {
    const task = pricingModel('video', {
      billing_mode: 'tiered_expr',
      billing_expr:
        'tier("standard", u("seconds") * 0.4 + u("reference_seconds") * 0.01)',
      billing_usage_schema: {
        seconds: { type: 'number', unit: 'second' },
        reference_seconds: { type: 'number', unit: 'second' },
      },
    })
    expect(sortModels([task, models[6]], 'second-price-low')).toEqual([
      models[6],
      task,
    ])
  })

  test.each([
    [
      SORT_OPTIONS.INPUT_PRICE_LOW,
      [
        'expr-input-only',
        'expr-tokens',
        'legacy-ratio',
        'expr-long-context',
        'legacy-per-call',
        'expr-fixed',
        'expr-task',
      ],
    ],
    [
      SORT_OPTIONS.INPUT_PRICE_HIGH,
      [
        'expr-long-context',
        'legacy-ratio',
        'expr-tokens',
        'expr-input-only',
        'legacy-per-call',
        'expr-fixed',
        'expr-task',
      ],
    ],
    [
      SORT_OPTIONS.OUTPUT_PRICE_LOW,
      [
        'legacy-ratio',
        'expr-tokens',
        'expr-long-context',
        'legacy-per-call',
        'expr-input-only',
        'expr-fixed',
        'expr-task',
      ],
    ],
    [
      SORT_OPTIONS.REQUEST_PRICE_HIGH,
      [
        'legacy-per-call',
        'expr-fixed',
        'legacy-ratio',
        'expr-tokens',
        'expr-long-context',
        'expr-input-only',
        'expr-task',
      ],
    ],
  ])(
    '%s compares the same unit and keeps models without that quote last, including tasks with only example totals',
    (sortBy, expected) => {
      expect(sortModels(models, sortBy).map((m) => m.model_name)).toEqual(
        expected
      )
    }
  )

  test('per-second ordering uses the preferred resolution, primary quote and displayed group discount', () => {
    const video = pricingModel('video', {
      video_specs: [
        {
          resolution: '480p',
          combinations: [],
          without_reference: [{ unit: 'second', amount: 0.01 }],
        },
        {
          resolution: '720p',
          preferred: true,
          combinations: [],
          without_reference: [{ unit: 'second', amount: 0.3 }],
          with_reference: [{ unit: 'second', amount: 0.05 }],
        },
      ],
    })
    const discounted = pricingModel('discounted', {
      enable_groups: ['default', 'premium'],
      group_ratio: { default: 1, premium: 0.5 },
      video_specs: [
        {
          resolution: '720p',
          combinations: [],
          with_reference: [{ unit: 'second', amount: 0.4 }],
        },
      ],
    })
    const catalog = [models[1], video, discounted, models[6]]
    expect(sortModels(catalog, 'second-price-low')).toEqual([
      models[6],
      discounted,
      video,
      models[1],
    ])
    expect(sortModels(catalog, 'second-price-high')).toEqual([
      video,
      discounted,
      models[6],
      models[1],
    ])
    expect(sortModels(catalog, 'second-price-low', 'default')).toEqual([
      models[6],
      video,
      discounted,
      models[1],
    ])
  })

  test('sorts default image quotes separately from per-call offers and preserves a free rate', () => {
    const image = pricingModel('image', {
      image_specs: [
        { resolution: '4K', rate: { unit: 'image', amount: 0.8 } },
        { resolution: '1K', rate: { unit: 'image', amount: 0 } },
      ],
    })
    const paid = pricingModel('paid', {
      image_specs: [{ rate: { unit: 'image', amount: 0.25 } }],
    })
    const call = pricingModel('call', {
      image_specs: [{ rate: { unit: 'request', amount: 0.02 } }],
    })
    expect(sortModels([call, paid, image], 'image-price-low')).toEqual([
      image,
      paid,
      call,
    ])
    expect(sortModels([image, models[1], call], 'request-price-low')).toEqual([
      call,
      models[1],
      image,
    ])
  })

  test('sorts by the visible model name with numeric versions before using the model id', () => {
    const ten = pricingModel('a', { display_name: 'Studio 10' })
    const two = pricingModel('z', { display_name: 'Studio 2' })
    expect(sortModels([ten, two], 'name')).toEqual([two, ten])
    expect(sortModels([two, ten], 'name-desc')).toEqual([ten, two])
  })
})
