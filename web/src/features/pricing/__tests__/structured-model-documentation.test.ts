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
import { describe, expect, it } from 'vitest'

import {
  getDocumentedParameters,
  getDocumentedRequestExamples,
} from '../lib/model-documentation'
import type { CatalogVideoSpec, PricingModel } from '../types'

const spec = {
  resolution: '720p',
  preferred: true,
  controls: {
    minSeconds: 5,
    maxSeconds: 15,
    defaultSeconds: 7,
    aspectRatios: ['16:9', '9:16'],
    defaultAspectRatio: '9:16',
    frameInputs: 2,
  },
  combinations: [{ minima: [0, 0, 0], maxima: [2, 1, 0], total: 3 }],
} satisfies CatalogVideoSpec

const model: PricingModel = {
  id: 1,
  model_name: 'structured-video',
  quota_type: 1,
  model_ratio: 1,
  completion_ratio: 1,
  enable_groups: ['default'],
  description: 'A video model with catalog capabilities.',
  video_specs: [spec],
}

describe('structured video model documentation', () => {
  it('shows published reference limits without inventing duration or a request when controls are absent', () => {
    const partial: PricingModel = {
      ...model,
      description: '',
      video_specs: [{ ...spec, controls: undefined }],
    }
    const parameters = getDocumentedParameters(partial)

    expect(parameters.map((field) => field.name)).toEqual([
      'resolution',
      'images',
      'videos',
      'audios',
    ])
    expect(getDocumentedRequestExamples(partial, 'video')).toBeUndefined()
  })

  it('uses typed defaults from the preferred resolution for request examples', () => {
    const configured: PricingModel = {
      ...model,
      video_specs: [
        { ...spec, preferred: false },
        {
          ...spec,
          resolution: '480p',
          controls: {
            ...spec.controls,
            defaultSeconds: 9,
            aspectRatios: ['1:1'],
            defaultAspectRatio: '1:1',
          },
        },
      ],
    }
    const examples = getDocumentedRequestExamples(configured, 'video')

    expect(examples?.settings).toMatchObject({
      model: model.model_name,
      prompt: expect.any(String),
      seconds: 9,
      resolution: '480p',
      aspect_ratio: '1:1',
    })
    expect(examples?.basic).toEqual({
      model: model.model_name,
      prompt: expect.any(String),
    })
  })

  it('preserves authored duration notes and fills only the missing parameters', () => {
    const parameters = getDocumentedParameters({
      ...model,
      description: 'duration: Optional integer, defaults to 7',
    })

    expect(parameters.find((field) => field.name === 'duration')).toMatchObject(
      {
        description: 'Optional integer, defaults to 7',
        required: false,
      }
    )
    expect(parameters.some((field) => field.name === 'seconds')).toBe(false)
    expect(parameters.some((field) => field.name === 'resolution')).toBe(true)
  })

  it('deduplicates equal channel capabilities without publishing channel labels', () => {
    const parameters = getDocumentedParameters({
      ...model,
      video_specs: [
        { ...spec, provider: 'Route one' },
        { ...spec, provider: 'Route two' },
      ],
    })
    const duration = parameters.find((field) => field.name === 'seconds')

    expect(duration?.description.split('\n')).toHaveLength(1)
    expect(parameters.filter((field) => field.name === 'seconds')).toHaveLength(
      1
    )
    expect(JSON.stringify(parameters)).not.toMatch(/Route one|Route two/)
  })

  it('offers supported references and frame examples while omitting unsupported audio', () => {
    const parameters = getDocumentedParameters(model)
    const examples = getDocumentedRequestExamples(model, 'video', parameters)

    expect(
      parameters.find((field) => field.name === 'audios')?.unsupported
    ).toBe(true)
    expect(examples?.images?.images).toEqual([expect.any(String)])
    expect(examples?.videos?.videos).toEqual([expect.any(String)])
    expect(examples?.audios).toBeUndefined()
    expect(examples?.frames).toMatchObject({
      model: model.model_name,
      prompt: expect.any(String),
      first_frame: expect.any(String),
      last_frame: expect.any(String),
    })
  })
})
