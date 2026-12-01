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

it('offers the built-in reference alongside the configured external documentation', async () => {
  await renderReference('/docs', { docs_link: 'https://guide.example.com' })
  const header = within(screen.getByRole('banner'))
  expect(header.getByRole('link', { name: 'API Reference' })).toHaveAttribute(
    'href',
    '/docs'
  )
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
    { ...videoModel, model_name: 'unpublished', description: '' },
  ])
  expect(
    screen.getByText(
      'Detailed capabilities have not been published for this model yet.'
    )
  ).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Copy request' })).toBeNull()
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
    error: { code: 'video_generation_failed' },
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
})
