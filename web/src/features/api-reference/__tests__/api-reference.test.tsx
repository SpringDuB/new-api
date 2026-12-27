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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'

import type { PricingModel } from '@/features/pricing/types'
import { STATUS_QUERY_KEY } from '@/lib/status-query'
import { Route } from '@/routes/docs'

const videoModel: PricingModel = {
  id: 1,
  model_name: 'seedance-2-0-per-request',
  quota_type: 1,
  model_ratio: 1,
  completion_ratio: 1,
  enable_groups: ['default'],
  supported_endpoint_types: ['openai-video'],
  description:
    'prompt：提示词，字符串类型，必填；duration：生成时长，整数类型，必填，支持 5–15 秒，默认 5 秒；aspect_ratio: 各分辨率的可用画幅：720p (16:9 / 9:16)；images：参考图片，数组类型，最多 9 张；videos：参考视频，数组类型，最多 3 段；audios：参考音频，数组类型，最多 3 段；resolution：输出分辨率，可选 720p，默认 720p',
  video_specs: [
    {
      resolution: '720p',
      preferred: true,
      combinations: [{ minima: [1, 1, 0], maxima: [9, 3, 3], total: 15 }],
    },
  ],
}
const audioModel: PricingModel = {
  ...videoModel,
  id: 3,
  model_name: 'lec-ad-indextts-2',
  supported_endpoint_types: ['audio-generation'],
  description:
    'text：合成文本，字符串类型，必填，最多 5000 个字符；reference_audio：音色参考音频，字符串类型，必填；emotion_audio：情绪参考音频，字符串类型；emo_happy：喜悦强度，数字类型，支持 0–1，默认 0',
  video_specs: undefined,
}
const seedAudioModel = {
  ...audioModel,
  model_name: 'gt-seed-audio-1-5',
  description:
    'audios：参考音频，数组类型，最多 6 段；prompt：提示词，字符串类型，必填；scenario：语音场景，可选 text-reading（文本朗读） / omni-dubbing（多模态配音），文本朗读需提供 voice_id；voice_id：音色 ID，字符串类型',
}
const upscaleModel = {
  ...videoModel,
  model_name: 'ms-minimax-h3-upscale',
  video_specs: [],
  description:
    'source_task_id：来源任务编号，字符串类型，必填；resolution：输出分辨率，可选 2K，默认 2K',
}
const imageModel: PricingModel = {
  ...videoModel,
  model_name: 'catalog-image',
  supported_endpoint_types: ['image-generation'],
  video_specs: undefined,
  description:
    'prompt：提示词，字符串类型，必填；resolution：输出分辨率，可选 1K / 2K，默认 1K；aspect_ratio：画面比例，可选 16:9 / 9:16 / 1:1，默认 1:1；images：参考图片，数组类型，最多 8 张',
}
const catalog = [
  videoModel,
  upscaleModel,
  imageModel,
  {
    ...videoModel,
    model_name: 'not-on-this-endpoint',
    supported_endpoint_types: ['openai'],
  },
]

async function renderReference(
  location = '/docs',
  status = {},
  models: PricingModel[] = catalog
) {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  })
  queryClient.setQueryData(STATUS_QUERY_KEY, {
    canvas_enabled: false,
    ...status,
  })
  queryClient.setQueryData(['pricing'], {
    success: true,
    data: models,
    vendors: [],
    group_ratio: {},
    usable_group: {},
    auto_groups: [],
    supported_endpoint: {
      'image-generation': { path: '/v1/images/generations', method: 'POST' },
      'openai-video': { path: '/v1/videos', method: 'POST' },
      'ark-video': {
        path: '/api/v3/contents/generations/tasks',
        method: 'POST',
      },
      'audio-generation': { path: '/v1/audios', method: 'POST' },
      openai: { path: '/v1/chat/completions', method: 'POST' },
    },
  })
  const root = createRootRoute()
  const docsOptions = {
    ...Route.options,
    id: '/docs',
    path: '/docs',
    getParentRoute: () => root,
  }
  const router = createRouter({
    routeTree: root.addChildren([Route.update(docsOptions)]),
    history: createMemoryHistory({ initialEntries: [location] }),
  })
  await router.load()
  await act(async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    )
  })
  return router
}

it('documents audio generation with each selected model’s request fields and status path', async () => {
  const user = userEvent.setup()
  const router = await renderReference('/docs?endpoint=audio-create', {}, [
    ...catalog,
    audioModel,
  ])
  const fields = within(
    screen.getByRole('region', { name: 'Model parameters' })
  )
  expect(fields.getByText('text')).toBeVisible()
  expect(fields.getByText('reference_audio')).toBeVisible()
  expect(fields.getByText('emotion_audio')).toBeVisible()

  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  const curl = await navigator.clipboard.readText()
  expect(curl).toContain('POST')
  expect(curl).toContain('/v1/audios')
  expect(JSON.parse(curl.split("--data '")[1].slice(0, -1))).toEqual(
    expect.objectContaining({
      model: audioModel.model_name,
      text: expect.any(String),
      reference_audio: expect.any(String),
    })
  )
  expect(curl).not.toContain('/lecapi/')

  await user.click(
    within(screen.getByRole('region', { name: 'Related endpoints' })).getByRole(
      'link',
      { name: 'Check audio status' }
    )
  )
  expect(router.state.location.search).toEqual({
    endpoint: 'audio-status',
    model: audioModel.model_name,
  })
  await user.click(screen.getByRole('tab', { name: 'Response' }))
  await user.click(screen.getByRole('button', { name: 'Copy response' }))
  const status = JSON.parse(await navigator.clipboard.readText())
  expect(status.model).toBe(audioModel.model_name)
  expect(status.metadata.clips).toBeUndefined()
  expect(status.result_url).toContain('/artifacts/audio/content')
  await user.click(screen.getByRole('tab', { name: 'Request' }))
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  expect(await navigator.clipboard.readText()).toContain(
    '/v1/audios/task_example'
  )
  await user.click(
    within(screen.getByRole('region', { name: 'Related endpoints' })).getByRole(
      'link',
      { name: 'Download generated audio' }
    )
  )
  await user.click(screen.getByRole('tab', { name: 'Request' }))
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  const download = await navigator.clipboard.readText()
  expect(download).toContain('/v1/audios/task_example/content')
  expect(download).toContain('--location')
  expect(download).toContain('--output audio.wav')
  expect(screen.queryByText('clip')).toBeNull()
  expect(screen.queryByRole('tab', { name: 'Second track' })).toBeNull()
  await user.click(
    within(screen.getByRole('navigation', { name: 'API endpoints' })).getByRole(
      'link',
      { name: 'Create an audio task' }
    )
  )
  expect(router.state.location.search).toEqual({
    endpoint: 'audio-create',
    model: audioModel.model_name,
  })
})

it('shows both Suno tracks and copies the matching second download', async () => {
  const user = userEvent.setup()
  await renderReference('/docs?endpoint=audio-status&model=tt-suno-music')
  await user.click(screen.getByRole('tab', { name: 'Response' }))
  await user.click(screen.getByRole('button', { name: 'Copy response' }))
  const status = JSON.parse(await navigator.clipboard.readText())
  expect(
    status.metadata.clips.map((track: { url: string }) => track.url)
  ).toEqual([status.result_url, expect.stringContaining('/audio-2/content')])
  await user.click(
    within(screen.getByRole('region', { name: 'Related endpoints' })).getByRole(
      'link',
      { name: 'Download generated audio' }
    )
  )
  await user.click(screen.getByRole('tab', { name: 'Second track' }))
  await user.click(screen.getByRole('tab', { name: 'Request' }))
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  const command = await navigator.clipboard.readText()
  expect(command).toContain('/v1/audios/task_example/content?clip=2')
  expect(command).toContain('--location')
  expect(command).toContain('--output audio-2.m4a')
  await user.click(screen.getByRole('tab', { name: 'Response' }))
  await user.click(screen.getByRole('button', { name: 'Copy response' }))
  expect(await navigator.clipboard.readText()).toContain('/audio-2/content')
})

it('keeps IndexTTS emotion samples, manual weights and random sampling separate', async () => {
  const user = userEvent.setup()
  await renderReference('/docs?endpoint=audio-create', {}, [
    {
      ...audioModel,
      description: `${audioModel.description}；emo_calm：平静，数字类型，支持 0–1，默认 0；emo_random：随机情绪，布尔类型，默认 false`,
    },
  ])
  for (const [label, settings] of [
    ['Emotion reference', { emotion_audio: 'https://example.com/emotion.mp3' }],
    ['Emotion weights', { emo_random: false, emo_happy: 0.5, emo_calm: 0.3 }],
    ['Random emotion', { emo_random: true }],
  ] as const) {
    await user.click(screen.getByRole('tab', { name: label }))
    await user.click(screen.getByRole('button', { name: 'Copy request' }))
    const curl = await navigator.clipboard.readText()
    expect(JSON.parse(curl.split("--data '")[1].slice(0, -1))).toEqual({
      model: audioModel.model_name,
      text: expect.any(String),
      reference_audio: expect.any(String),
      ...settings,
    })
  }
})

it('shows the voice requirement and sends only the selected Seed scenario fields', async () => {
  const user = userEvent.setup()
  await renderReference(
    '/docs?endpoint=audio-create&model=gt-seed-audio-1-5',
    {},
    [audioModel, seedAudioModel]
  )
  const fields = within(
    screen.getByRole('region', { name: 'Model parameters' })
  )
  expect(fields.getByText('voice_id').closest('dt')).toHaveTextContent(
    'Conditionally required'
  )
  expect(fields.getByText('audios').closest('dt')).toHaveTextContent('array')
  expect(fields.queryByText('reference_audio')).toBeNull()
  await user.click(screen.getByRole('tab', { name: 'Text reading' }))
  expect(
    screen.getByRole('tabpanel', { name: 'Text reading' })
  ).toHaveTextContent(/voice_id.*300/)
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  const reading = await navigator.clipboard.readText()
  expect(reading).toContain('"text-reading"')
  expect(reading).toContain('"voice_id": "7595874500562915867"')
  expect(reading).not.toContain('"audios"')
  const voices = screen.getByRole('combobox', { name: 'Voice' })
  await user.click(voices)
  await user.type(voices, '天津小哥')
  expect(screen.getAllByRole('option', { name: /天津小哥/ })).toHaveLength(2)
  await user.click(screen.getByRole('option', { name: /天津小哥.*情景演绎/ }))
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  expect(await navigator.clipboard.readText()).toContain(
    '"voice_id": "7595861929160086062"'
  )
  await user.click(screen.getByRole('tab', { name: 'Reference audio' }))
  expect(screen.queryByRole('combobox', { name: 'Voice' })).toBeNull()
  expect(
    screen.getByRole('tabpanel', { name: 'Reference audio' })
  ).toHaveTextContent(/omni-dubbing.*voice_id is optional/)
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  const dubbing = await navigator.clipboard.readText()
  expect(dubbing).toContain('"omni-dubbing"')
  expect(dubbing).toContain('"audios"')
  expect(dubbing).not.toContain('"voice_id"')
})

it('only uses a manual voice ID when explicitly selected for Seed reading', async () => {
  const user = userEvent.setup()
  await renderReference(
    '/docs?endpoint=audio-create&model=gt-seed-audio-1-5',
    {},
    [seedAudioModel]
  )
  await user.click(screen.getByRole('tab', { name: 'Text reading' }))
  const voices = screen.getByRole('combobox', { name: 'Voice' })
  expect(screen.queryByRole('textbox', { name: 'Voice ID' })).toBeNull()
  await user.click(voices)
  await user.type(voices, 'manually')
  await user.click(
    screen.getByRole('option', { name: 'Enter a voice ID manually' })
  )
  const input = screen.getByRole('textbox', { name: 'Voice ID' })
  expect(input).toHaveValue('')
  expect(screen.queryByRole('button', { name: 'Copy request' })).toBeNull()
  expect(screen.getByRole('tab', { name: 'Response' })).toBeVisible()
  await user.type(input, 'alloy')
  expect(input).toHaveAttribute('aria-invalid', 'true')
  expect(screen.queryByRole('button', { name: 'Copy request' })).toBeNull()
  await user.click(screen.getByRole('tab', { name: 'Response' }))
  expect(screen.getByRole('button', { name: 'Copy response' })).toBeVisible()
  await user.click(screen.getByRole('tab', { name: 'Request' }))
  await user.clear(input)
  await user.paste('9223372036854775808')
  expect(input).toHaveAttribute('aria-invalid', 'true')
  expect(screen.queryByRole('button', { name: 'Copy request' })).toBeNull()
  await user.clear(input)
  await user.click(input)
  await user.paste(' 7891234567890123456 ')
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  expect(await navigator.clipboard.readText()).toContain(
    '"voice_id": "7891234567890123456"'
  )
  await user.click(voices)
  await user.type(voices, '天真妹妹')
  await user.keyboard('{ArrowDown}{Enter}')
  expect(screen.queryByRole('textbox', { name: 'Voice ID' })).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  expect(await navigator.clipboard.readText()).toContain(
    '"voice_id": "7597003244434362926"'
  )
})

it('keeps Seed on audio navigation and downloads a single MP3 without clip options', async () => {
  const user = userEvent.setup()
  const router = await renderReference(
    '/docs?endpoint=audio-create&model=gt-seed-audio-1-5',
    {},
    [audioModel, seedAudioModel]
  )
  await user.click(
    within(screen.getByRole('navigation', { name: 'API endpoints' })).getByRole(
      'link',
      { name: 'Download generated audio' }
    )
  )
  expect(router.state.location.search.model).toBe(seedAudioModel.model_name)
  expect(screen.queryByText('clip')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  expect(await navigator.clipboard.readText()).toContain('--output audio.mp3')
  const related = within(
    screen.getByRole('region', { name: 'Related endpoints' })
  )
  await user.click(related.getByRole('link', { name: 'Check audio status' }))
  await user.click(screen.getByRole('tab', { name: 'Response' }))
  await user.click(screen.getByRole('button', { name: 'Copy response' }))
  const status = JSON.parse(await navigator.clipboard.readText())
  expect(status.model).toBe(seedAudioModel.model_name)
  expect(status.metadata.clips).toBeUndefined()
})

it('explains the Suno input limits beside each matching example', async () => {
  const user = userEvent.setup()
  await renderReference('/docs?endpoint=audio-create', {}, [
    {
      ...audioModel,
      model_name: 'tt-suno-music',
      description:
        'gpt_description_prompt：音乐灵感描述，字符串类型，最多 500 个字符；prompt：歌词，字符串类型，最多 5000 个字符；tags：风格，字符串类型；title：标题，字符串类型；task：音乐任务，可选 sound / cover；sound_configs：音效配置，对象类型',
    },
  ])
  expect(
    screen.getByRole('tabpanel', { name: 'Song description' })
  ).toHaveTextContent(/gpt_description_prompt.*500/)
  await user.click(screen.getByRole('tab', { name: 'Custom lyrics' }))
  expect(
    screen.getByRole('tabpanel', { name: 'Custom lyrics' })
  ).toHaveTextContent(/title.*tags.*5000/)
  await user.click(screen.getByRole('tab', { name: 'Sound effects' }))
  expect(
    screen.getByRole('tabpanel', { name: 'Sound effects' })
  ).toHaveTextContent(/user_tempo.*400/)
})

it('shows only Docs in the header when documentation has a configured address', async () => {
  await renderReference('/docs', { docs_link: 'https://guide.example.com' })
  const header = within(screen.getByRole('banner'))
  expect(header.queryByRole('link', { name: 'API Reference' })).toBeNull()
  expect(header.getByRole('link', { name: 'Docs' })).toHaveAttribute(
    'href',
    'https://guide.example.com'
  )
})

it('does not expose documentation in the header when the administrator hides it', async () => {
  await renderReference('/docs', { HeaderNavModules: { docs: false } })
  expect(
    within(screen.getByRole('banner')).queryByRole('link', {
      name: 'API Reference',
    })
  ).not.toBeInTheDocument()
  expect(
    screen.getByRole('heading', { name: 'API Reference', level: 1 })
  ).toBeVisible()
})

it('navigates to Anthropic Messages from the overview without losing the shareable URL', async () => {
  const user = userEvent.setup()
  const router = await renderReference()
  const directory = within(
    screen.getByRole('navigation', { name: 'API endpoints' })
  )
  await user.click(directory.getByRole('link', { name: 'Messages' }))

  expect(
    await screen.findByRole('heading', { name: 'Messages', level: 1 })
  ).toBeVisible()
  expect(router.state.location.href).toBe('/docs?endpoint=anthropic-messages')
  expect(directory.getByRole('link', { name: 'Messages' })).toHaveAttribute(
    'aria-current',
    'page'
  )
  await user.click(directory.getByRole('link', { name: 'Overview' }))
  expect(
    await screen.findByRole('heading', { name: 'API Reference', level: 1 })
  ).toBeVisible()
  expect(router.state.location.href).toBe('/docs')
})

it('opens a Gemini streaming link directly and copies an SSE request for this gateway', async () => {
  const user = userEvent.setup()
  await renderReference('/docs?endpoint=gemini-stream')

  expect(
    screen.getByRole('heading', { name: 'Stream content', level: 1 })
  ).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  const request = await navigator.clipboard.readText()
  expect(request).toContain('curl -N')
  expect(request).toContain(
    `${window.location.origin}/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse`
  )
  expect(request).toContain('x-goog-api-key: $API_KEY')

  await user.click(screen.getByRole('tab', { name: 'Response' }))
  expect(screen.getByRole('tab', { name: 'Response' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  await user.click(screen.getByRole('button', { name: 'Copy response' }))
  expect(await navigator.clipboard.readText()).toMatch(/^data:/)
})

it('copies a file download rather than a JSON request for completed video content', async () => {
  const user = userEvent.setup()
  await renderReference('/docs?endpoint=video-content')

  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  const request = await navigator.clipboard.readText()
  expect(request).toContain('/v1/videos/task_example/content')
  expect(request).toContain('--output video.mp4')
  expect(request).not.toContain('--data')
})

it('falls back to the overview for an unknown endpoint', async () => {
  await renderReference('/docs?endpoint=unknown')
  expect(
    screen.getByRole('heading', { name: 'API Reference', level: 1 })
  ).toBeVisible()
})

it('supports keyboard navigation from the mobile directory to an image upload example', async () => {
  const user = userEvent.setup()
  await renderReference()
  const trigger = screen.getByRole('button', { name: 'API endpoints' })
  trigger.focus()
  await user.keyboard('{Enter}')
  const directory = within(
    await screen.findByRole('dialog', { name: 'API Reference' })
  )
  const edit = directory.getByRole('link', { name: 'Edit an image' })
  edit.focus()
  await user.keyboard('{Enter}')

  expect(
    await screen.findByRole('heading', { name: 'Edit an image', level: 1 })
  ).toBeVisible()
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  const request = await navigator.clipboard.readText()
  expect(request).toContain('/v1/images/edits')
  expect(request).toContain("--form 'image=@source.png'")
  expect(request).not.toContain('Content-Type: application/json')
})

it('uses the selected image card for minimal, configured and reference-image requests', async () => {
  const user = userEvent.setup()
  await renderReference('/docs?endpoint=image-generate')
  const fields = within(
    screen.getByRole('region', { name: 'Model parameters' })
  )
  expect(fields.getByText('aspect_ratio')).toBeVisible()
  expect(fields.queryByText('size')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  expect(await navigator.clipboard.readText()).not.toMatch(
    /"resolution"|"aspect_ratio"|"images"/
  )
  await user.click(screen.getByRole('tab', { name: 'With output settings' }))
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  expect(await navigator.clipboard.readText()).toContain('"resolution": "1K"')
  expect(await navigator.clipboard.readText()).toContain(
    '"aspect_ratio": "1:1"'
  )
  await user.click(screen.getByRole('tab', { name: 'Reference images' }))
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  expect(await navigator.clipboard.readText()).toContain('"images": [')
  await user.click(screen.getByRole('tab', { name: 'Wait timeout' }))
  await user.click(screen.getByRole('tab', { name: 'Response' }))
  await user.click(screen.getByRole('button', { name: 'Copy response' }))
  expect(JSON.parse(await navigator.clipboard.readText())).toMatchObject({
    task_id: 'task_example',
    status_url: '/v1/tasks/task_example',
    error: { code: 'task_timeout', action: 'poll' },
  })
})

it('copies the matching image edit payload for masks, multiple files, and image URLs', async () => {
  const user = userEvent.setup()
  await renderReference('/docs?endpoint=image-edit')

  await user.click(screen.getByRole('tab', { name: 'With a mask' }))
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  expect(await navigator.clipboard.readText()).toContain(
    "--form 'mask=@mask.png'"
  )

  await user.click(screen.getByRole('tab', { name: 'Multiple source images' }))
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  const multiple = await navigator.clipboard.readText()
  expect(multiple).toContain("--form 'image[]=@source.png'")
  expect(multiple).toContain("--form 'image[]=@reference.png'")
  expect(multiple).not.toContain('mask=')

  await user.click(screen.getByRole('tab', { name: 'Edit from an image URL' }))
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  const remote = await navigator.clipboard.readText()
  expect(remote).toContain('Content-Type: application/json')
  expect(remote).toContain('"image": "https://example.com/source.png"')
  expect(remote).not.toContain('--form')
})

it('pairs an unsupported image edit size with an actionable error', async () => {
  const user = userEvent.setup()
  await renderReference('/docs?endpoint=image-edit')
  await user.click(screen.getByRole('tab', { name: 'Invalid parameters' }))
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  expect(await navigator.clipboard.readText()).toContain('size=3456x4608')
  await user.click(screen.getByRole('tab', { name: 'Response' }))
  await user.click(screen.getByRole('button', { name: 'Copy response' }))
  expect(JSON.parse(await navigator.clipboard.readText())).toMatchObject({
    error: {
      code: 'unsupported_image_resolution',
      param: 'size',
      action: 'change_request',
      message: expect.stringContaining('3456x4608'),
    },
  })
})

it('copies only the selected card’s fields and respects its required reference combination', async () => {
  const user = userEvent.setup()
  const router = await renderReference(
    '/docs?endpoint=video-create&model=seedance-2-0-per-request'
  )
  const fields = within(
    screen.getByRole('region', { name: 'Model parameters' })
  )
  expect(fields.getByText('duration')).toBeVisible()
  expect(
    fields.getByText('生成时长，整数类型，必填，支持 5–15 秒，默认 5 秒')
  ).toBeVisible()
  for (const name of [
    'seconds',
    'size',
    'input_reference',
    'generate_audio',
    'metadata',
  ]) {
    expect(fields.queryByText(name)).toBeNull()
  }
  async function copiedBody() {
    await user.click(screen.getByRole('button', { name: 'Copy request' }))
    const curl = await navigator.clipboard.readText()
    expect(curl).toContain('/v1/videos')
    return JSON.parse(curl.split("--data '")[1].slice(0, -1))
  }
  const basic = await copiedBody()
  expect(basic).toEqual({
    model: videoModel.model_name,
    prompt: expect.any(String),
    duration: 5,
    images: [expect.any(String)],
    videos: [expect.any(String)],
  })
  await user.click(screen.getByRole('tab', { name: 'With output settings' }))
  expect(await copiedBody()).toEqual({
    ...basic,
    resolution: '720p',
    aspect_ratio: '16:9',
  })
  await user.click(screen.getByRole('tab', { name: 'Reference audio' }))
  expect(await copiedBody()).toMatchObject({
    ...basic,
    audios: [expect.any(String)],
  })
  await user.click(screen.getByRole('combobox'))
  expect(
    screen.queryByRole('option', { name: 'not-on-this-endpoint' })
  ).toBeNull()
  await user.click(
    await screen.findByRole('option', { name: upscaleModel.model_name })
  )
  expect(router.state.location.search).toMatchObject({
    model: upscaleModel.model_name,
  })
  expect(fields.queryByText('duration')).toBeNull()
  expect(await copiedBody()).toEqual({
    model: upscaleModel.model_name,
    source_task_id: expect.any(String),
  })
  expect(screen.queryByRole('tab', { name: 'Reference audio' })).toBeNull()
  await user.click(screen.getByRole('tab', { name: 'Response' }))
  await user.click(screen.getByRole('button', { name: 'Copy response' }))
  expect(JSON.parse(await navigator.clipboard.readText()).model).toBe(
    upscaleModel.model_name
  )
})

it('does not substitute another model or guess fields when catalog notes are unavailable', async () => {
  await renderReference('/docs?endpoint=video-create&model=unpublished', {}, [
    {
      ...videoModel,
      model_name: 'unpublished',
      description: '',
      video_specs: undefined,
    },
  ])
  expect(
    screen.getByText(
      'Detailed capabilities have not been published for this model yet.'
    )
  ).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Copy request' })).toBeNull()
})

it('shows fields and copyable requests for a new video model with structured capabilities and a short description', async () => {
  const user = userEvent.setup()
  const structured: PricingModel = {
    ...videoModel,
    model_name: 'sd25-720p-per-video-2.6',
    description: 'Seedance 2.5 视频生成，支持 720p',
    video_specs: [
      {
        resolution: '720p',
        preferred: true,
        controls: {
          minSeconds: 5,
          maxSeconds: 15,
          defaultSeconds: 5,
          aspectRatios: ['16:9', '9:16', '1:1'],
          defaultAspectRatio: '16:9',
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
  }
  await renderReference(
    `/docs?endpoint=video-create&model=${structured.model_name}`,
    {},
    [structured]
  )

  const fields = within(
    screen.getByRole('region', { name: 'Model parameters' })
  )
  for (const name of [
    'model',
    'prompt',
    'seconds',
    'resolution',
    'aspect_ratio',
    'images',
    'videos',
    'audios',
  ]) {
    expect(fields.getByText(name, { selector: 'code' })).toBeVisible()
  }
  expect(fields.getByText(/720p: 5–15 seconds/)).toBeVisible()
  expect(fields.getByText(/≤30 s of video in total/)).toBeVisible()

  await user.click(screen.getByRole('tab', { name: 'With output settings' }))
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  const configured = await navigator.clipboard.readText()
  expect(configured).toContain('"model": "sd25-720p-per-video-2.6"')
  expect(configured).toContain('"prompt":')
  expect(configured).toContain('"seconds": 5')
  expect(configured).toContain('"resolution": "720p"')
  expect(configured).toContain('"aspect_ratio": "16:9"')
  expect(configured).not.toContain('"duration":')

  await user.click(screen.getByRole('tab', { name: 'Reference videos' }))
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  expect(await navigator.clipboard.readText()).toContain('"videos": [')
})

it('does not present a static sample for an unknown model', async () => {
  await renderReference('/docs?endpoint=video-create&model=unknown')
  expect(screen.getByText('Model not found')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Copy request' })).toBeNull()
})

it('does not display cached catalog data when the model library requires sign-in', async () => {
  await renderReference('/docs?endpoint=video-create', {
    HeaderNavModules: { pricing: { enabled: true, requireAuth: true } },
  })
  expect(screen.getByText('Model library unavailable')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Copy request' })).toBeNull()
  expect(screen.queryByText(videoModel.model_name)).toBeNull()
})

it('shows progress and failures for the same video status request', async () => {
  const user = userEvent.setup()
  await renderReference('/docs?endpoint=video-status')

  await user.click(screen.getByRole('tab', { name: 'In progress' }))
  await user.click(screen.getByRole('tab', { name: 'Response' }))
  await user.click(screen.getByRole('button', { name: 'Copy response' }))
  expect(JSON.parse(await navigator.clipboard.readText())).toMatchObject({
    id: 'task_example',
    status: 'in_progress',
  })

  await user.click(screen.getByRole('tab', { name: 'Failed' }))
  await user.click(screen.getByRole('button', { name: 'Copy response' }))
  expect(JSON.parse(await navigator.clipboard.readText())).toMatchObject({
    id: 'task_example',
    status: 'failed',
    request_id: 'req_query_example',
    error: { code: 'reference_media_limit_exceeded', action: 'change_request' },
  })
})

it('distinguishes a byte-range download from a HEAD request', async () => {
  const user = userEvent.setup()
  await renderReference('/docs?endpoint=video-content')

  await user.click(screen.getByRole('tab', { name: 'Byte range' }))
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  const range = await navigator.clipboard.readText()
  expect(range).toContain('-H "Range: bytes=0-1048575"')
  expect(range).toContain('--output video.part')

  await user.click(screen.getByRole('tab', { name: 'Headers only' }))
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  const head = await navigator.clipboard.readText()
  expect(head).toContain('curl --head')
  expect(head).not.toMatch(/Range:|--output|--data/)
})

it('links asynchronous image submission to polling and an artifact URL response', async () => {
  const user = userEvent.setup()
  const router = await renderReference('/docs?endpoint=image-task-create')

  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  expect(await navigator.clipboard.readText()).toContain('/v1/images/tasks')
  const next = screen.getByRole('region', { name: 'Related endpoints' })
  await user.click(
    within(next).getByRole('link', { name: 'Check image task status' })
  )
  expect(router.state.location.href).toBe('/docs?endpoint=image-task-status')

  await user.click(screen.getByRole('tab', { name: 'Response' }))
  await user.click(screen.getByRole('button', { name: 'Copy response' }))
  expect(JSON.parse(await navigator.clipboard.readText())).toMatchObject({
    object: 'image.task',
    status: 'completed',
    data: [{ url: expect.any(String) }],
  })
  await user.click(screen.getByRole('tab', { name: 'Failed' }))
  await user.click(screen.getByRole('button', { name: 'Copy response' }))
  expect(JSON.parse(await navigator.clipboard.readText())).toMatchObject({
    id: 'task_example',
    status: 'failed',
    request_id: 'req_query_example',
    error: { code: 'submission_status_unknown', action: 'contact_support' },
  })
})

it('uses the native content contract only for Ark-enabled video models', async () => {
  const user = userEvent.setup()
  const ark = {
    ...videoModel,
    model_name: 'ark-public',
    supported_endpoint_types: ['ark-video', 'openai-video'],
    video_specs: [],
    description:
      'prompt: required; duration: integer, required, default 5; aspect_ratio: default 16:9; first_frame: optional; last_frame: optional',
  }
  await renderReference(
    '/docs?endpoint=ark-video-create&model=ark-public',
    {},
    [videoModel, ark]
  )
  expect(
    await screen.findByRole('heading', {
      name: 'Generate video with Volcengine Ark',
    })
  ).toBeVisible()
  const fields = await screen.findByRole('region', {
    name: 'Model parameters',
  })
  expect(within(fields).getByText('content')).toBeVisible()
  expect(within(fields).queryByText('prompt')).not.toBeInTheDocument()
  expect(within(fields).getByText('duration')).toBeVisible()
  expect(within(fields).getByText('ratio')).toBeVisible()
  expect(
    within(screen.getByRole('region', { name: 'Related endpoints' })).getByRole(
      'link',
      { name: 'Check an Ark video task' }
    )
  ).toHaveAttribute('href', '/docs?endpoint=ark-video-status')
  await user.click(screen.getByRole('tab', { name: 'Reference frames' }))
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  const curl = await navigator.clipboard.readText()
  expect(JSON.parse(curl.split("--data '")[1].slice(0, -1))).toMatchObject({
    model: 'ark-public',
    duration: 5,
    content: [
      { type: 'text' },
      { type: 'image_url', role: 'first_frame' },
      { type: 'image_url', role: 'last_frame' },
    ],
  })
})

it('documents native Ark requests and polling even without a published catalog model', async () => {
  const user = userEvent.setup()
  const router = await renderReference('/docs?endpoint=ark-video-create')

  await user.click(screen.getByRole('tab', { name: 'First and last frames' }))
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  const curl = await navigator.clipboard.readText()
  expect(curl).toContain('/api/v3/contents/generations/tasks')
  expect(curl).not.toContain('/doubao/api/v3')
  expect(JSON.parse(curl.split("--data '")[1].slice(0, -1))).toMatchObject({
    content: [
      { type: 'text' },
      {
        type: 'image_url',
        role: 'first_frame',
        image_url: { url: expect.any(String) },
      },
      {
        type: 'image_url',
        role: 'last_frame',
        image_url: { url: expect.any(String) },
      },
    ],
    return_last_frame: true,
  })
  expect(
    screen.getByText(/forwards the request JSON as received/)
  ).toBeVisible()
  await user.click(screen.getByRole('tab', { name: 'Response' }))
  await user.click(screen.getByRole('button', { name: 'Copy response' }))
  const { id } = JSON.parse(await navigator.clipboard.readText())
  expect(id).toBe('task_rCDBZITr6Q5IVeMKtRyfEU0wvgUmUPHv')

  await user.click(
    within(screen.getByRole('region', { name: 'Related endpoints' })).getByRole(
      'link',
      { name: 'Check an Ark video task' }
    )
  )
  expect(router.state.location.href).toBe('/docs?endpoint=ark-video-status')
  await user.click(screen.getByRole('tab', { name: 'Request' }))
  await user.click(screen.getByRole('button', { name: 'Copy request' }))
  const statusCurl = await navigator.clipboard.readText()
  expect(statusCurl).toContain(`/api/v3/contents/generations/tasks/${id}`)
  expect(statusCurl).not.toContain('/doubao/api/v3')
  expect(
    screen.getByText(/also applies with OSS delivery enabled/)
  ).toBeVisible()
  await user.click(screen.getByRole('tab', { name: 'Response' }))
  await user.click(screen.getByRole('button', { name: 'Copy response' }))
  expect(JSON.parse(await navigator.clipboard.readText())).toEqual({
    content: {
      video_url:
        'https://ark-acg-beijing.tos-cn-beijing.volces.com/doubao-seedance-2-5/cgt-20261207004713-w6x57.mp4?[REDACTED]',
    },
    created_at: 1796575630,
    'doubao-id': 'cgt-20261207004711-ot7cg',
    draft: false,
    duration: 5,
    execution_expires_after: 172800,
    framespersecond: 24,
    generate_audio: true,
    group_ratio: 0.41,
    id,
    model: 'doubao-seedance-2-5-260628',
    output_format: 'mp4',
    priority: 9,
    ratio: '9:16',
    resolution: '720p',
    seed: 73970,
    service_tier: 'default',
    status: 'succeeded',
    updated_at: 1796575983,
    usage: { completion_tokens: 104166, total_tokens: 104166 },
  })

  expect(
    screen.getByText(/Tasks created before native passthrough/)
  ).toBeVisible()
})
