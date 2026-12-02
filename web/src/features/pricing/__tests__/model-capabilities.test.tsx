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
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { ModelCapabilities } from '../components/model-capabilities'
import {
  getDocumentedParameters,
  getDocumentedRequestBody,
  getDocumentedRequestExamples,
  resolveCatalogApiBaseUrl,
} from '../lib/model-documentation'
import type { PricingModel } from '../types'

const model: PricingModel = {
  id: 1,
  model_name: 'documented-video',
  square_category: 'video',
  quota_type: 1,
  model_ratio: 1,
  completion_ratio: 1,
  enable_groups: ['default'],
}
afterEach(cleanup)

describe('published model capabilities', () => {
  it('shows plugin video controls and reference limits when its description is only a summary', () => {
    render(
      <ModelCapabilities
        model={{
          ...model,
          model_name: 'sd25-720p-per-video-2.6',
          description: 'Seedance 2.5 video generation at 720p',
          video_specs: [
            {
              resolution: '720p',
              preferred: true,
              controls: {
                minSeconds: 5,
                maxSeconds: 15,
                defaultSeconds: 5,
                aspectRatios: ['16:9', '9:16'],
                defaultAspectRatio: '16:9',
                maxAudioVideo: 10,
              },
              combinations: [
                {
                  minima: [0, 0, 0],
                  maxima: [30, 10, 10],
                  total: 50,
                  videoTotalSeconds: 30,
                },
              ],
            },
          ],
        }}
      />
    )
    expect(screen.getByText('Video duration')).toBeVisible()
    expect(screen.getByText(/5–15 seconds.*Default: 5 seconds/)).toBeVisible()
    expect(screen.getByText('Aspect ratio')).toBeVisible()
    expect(screen.getByText(/16:9 \/ 9:16.*Default: 16:9/)).toBeVisible()
    expect(screen.getByText('Reference images')).toBeVisible()
    expect(screen.getByText('720p: ≤30')).toBeVisible()
    expect(screen.getByText(/Videos \+ Audio ≤10/)).toBeVisible()
    expect(screen.getByText(/≤30 s of video in total/)).toBeVisible()
  })
  it('keeps authored parameter notes without duplicating their structured equivalents', () => {
    render(
      <ModelCapabilities
        model={{
          ...model,
          description:
            'duration: 5–15 seconds, integer values only; images: Use distinct public HTTPS URLs',
          video_specs: [
            {
              resolution: '720p',
              preferred: true,
              controls: {
                minSeconds: 5,
                maxSeconds: 15,
                defaultSeconds: 5,
                aspectRatios: ['16:9'],
                defaultAspectRatio: '16:9',
              },
              combinations: [
                { minima: [0, 0, 0], maxima: [30, 10, 10], total: 50 },
              ],
            },
          ],
        }}
      />
    )
    expect(screen.getAllByText('Video duration')).toHaveLength(1)
    expect(screen.getByText('5–15 seconds, integer values only')).toBeVisible()
    expect(screen.getAllByText('Reference images')).toHaveLength(1)
    expect(screen.getByText('Use distinct public HTTPS URLs')).toBeVisible()
    expect(screen.getByText('Aspect ratio')).toBeVisible()
    expect(screen.getByText('Reference videos')).toBeVisible()
  })
  it('keeps reference alternatives and resolution limits separate', () => {
    render(
      <ModelCapabilities
        model={{
          ...model,
          video_specs: [
            {
              resolution: '480p',
              combinations: [
                { minima: [1, 0, 0], maxima: [1, 0, 1], total: 2 },
                { minima: [0, 1, 0], maxima: [0, 1, 0], total: 1 },
              ],
            },
            {
              resolution: '720p',
              preferred: true,
              combinations: [
                { minima: [0, 0, 0], maxima: [9, 0, 0], total: 9 },
              ],
            },
          ],
        }}
      />
    )
    expect(
      screen.getByText(/480p: Images 1 \+ Audio ≤1.*or.*Videos 1/)
    ).toBeVisible()
    expect(screen.getByText(/720p: Images ≤9/)).toBeVisible()
    expect(screen.queryByText('Video duration')).not.toBeInTheDocument()
    expect(screen.queryByText('Aspect ratio')).not.toBeInTheDocument()
  })
  it('shows video duration, resolution and reference requirements from the selected model documentation', () => {
    const documented: PricingModel = {
      ...model,
      description:
        'prompt：提示词，必填；duration：生成时长，支持 4–15 秒，默认 4 秒；resolution：输出分辨率，可选 720p；images：参考图片，最多 9 张；videos：参考视频，数组类型，当前模型不支持此素材',
      billing_usage_schema: { video_input: { enum: ['none', 'video'] } },
    }
    render(<ModelCapabilities model={documented} />)
    expect(screen.getByText('Video duration')).toBeVisible()
    expect(screen.getByText('生成时长，支持 4–15 秒，默认 4 秒')).toBeVisible()
    expect(screen.getByText('Output resolution')).toBeVisible()
    expect(screen.getByText('Reference images')).toBeVisible()
    expect(screen.getByText('images', { selector: 'code' })).toBeVisible()
    expect(screen.getByText('duration', { selector: 'code' })).toBeVisible()
    expect(screen.getByText('参考图片，最多 9 张')).toBeVisible()
    expect(
      getDocumentedParameters(documented).find(
        (field) => field.name === 'videos'
      )?.unsupported
    ).toBe(true)
    expect(screen.queryByText('video_input')).not.toBeInTheDocument()
    expect(screen.queryByText('Context')).not.toBeInTheDocument()
  })
  it('keeps reference alternatives separate at the documented resolution', () => {
    const item: PricingModel = {
      ...model,
      description:
        'prompt: required string; resolution: options: 480p / 720p, default 720p; aspect_ratio: Aspect ratios by resolution: 480p (1:1) | 720p (9:16); images: optional array; videos: optional array; audios: optional array; seed: not supported by this model',
      video_specs: [
        {
          resolution: '480p',
          combinations: [{ minima: [0, 1, 0], maxima: [0, 1, 1], total: 2 }],
        },
        {
          resolution: '720p',
          preferred: true,
          combinations: [
            { minima: [1, 0, 0], maxima: [1, 0, 1], total: 2 },
            { minima: [0, 0, 0], maxima: [1, 0, 0], total: 1 },
          ],
        },
      ],
    }
    const examples = getDocumentedRequestExamples(item, 'video')
    expect(examples?.basic).toEqual(getDocumentedRequestBody(item, 'video'))
    expect(examples?.basic).toEqual({
      model: item.model_name,
      prompt: expect.any(String),
    })
    expect(examples?.settings).toEqual({
      ...examples?.basic,
      resolution: '720p',
      aspect_ratio: '9:16',
    })
    expect(examples?.audios).toEqual({
      ...examples?.basic,
      images: ['https://example.com/reference.png'],
      audios: ['https://example.com/reference.mp3'],
    })
    expect(examples?.videos).toBeUndefined()
  })
  it('does not invent a payload when a required field has no documented example value', () => {
    const item = {
      ...model,
      description: 'prompt: required; custom_options: required object',
    }
    expect(getDocumentedRequestExamples(item, 'video')).toBeUndefined()
    expect(getDocumentedRequestBody(item, 'video')).toBeUndefined()
  })
  it('parses new model fields on selection without a per-model definition', () => {
    const { rerender } = render(<ModelCapabilities model={model} />)
    rerender(
      <ModelCapabilities
        model={{
          ...model,
          model_name: 'future-model',
          description: 'reference_assets: Required array of public HTTPS URLs',
        }}
      />
    )
    expect(
      screen.getByText('reference_assets', { selector: 'code' })
    ).toBeVisible()
    expect(
      screen.getByText('Required array of public HTTPS URLs')
    ).toBeVisible()
    expect(screen.getByText('required')).toBeVisible()
  })
  it('does not invent capabilities when metadata is absent', () => {
    render(<ModelCapabilities model={model} />)
    expect(
      screen.getByText(
        'Detailed capabilities have not been published for this model yet.'
      )
    ).toBeVisible()
    expect(screen.queryByText('Function calling')).not.toBeInTheDocument()
    expect(screen.queryByText('Max output')).not.toBeInTheDocument()
  })
  it('keeps unstructured descriptions intact and does not treat optional fields as required', () => {
    expect(
      getDocumentedParameters({
        ...model,
        description: 'A model for creative work.',
      })
    ).toEqual([])
    const documented = {
      ...model,
      description:
        'prompt: Required prompt; duration: optional, defaults to 5; images: not required; audios: optional, URLs must be HTTPS',
    }
    expect(
      getDocumentedParameters(documented)
        .filter((parameter) => parameter.required)
        .map((parameter) => parameter.name)
    ).toEqual(['prompt'])
    expect(getDocumentedRequestBody(documented, 'video')).toEqual({
      model: model.model_name,
      prompt: 'A slow camera move through a sunlit forest.',
    })
  })
})

describe('documented API base URL', () => {
  it.each([
    ['http://localhost:3000', 'https://stolas.localhost:8443'],
    ['javascript:alert(1)', 'https://stolas.localhost:8443'],
    ['not a URL', 'https://stolas.localhost:8443'],
    ['https://gateway.example.com/v1/', 'https://gateway.example.com'],
  ])('resolves %s to the reachable gateway %s', (configured, expected) => {
    expect(
      resolveCatalogApiBaseUrl(configured, 'https://stolas.localhost:8443')
    ).toBe(expected)
  })
})
