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
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import { api } from '@/lib/api'

import { parseTaskArtifactsResponse } from '../../lib/task-artifacts'
import type { TaskLog } from '../../types'
import { TaskArtifacts, TaskArtifactsCell } from '../task-artifacts'

function taskLog(overrides: Partial<TaskLog> = {}): TaskLog {
  return {
    id: 1,
    user_id: 7,
    platform: 'alibaba',
    task_id: 'task-public',
    action: 'text_to_image',
    channel_id: 357,
    group: 'default',
    quota: 25000,
    submit_time: 1,
    status: 'SUCCESS',
    admin_info: {
      task_plugin: {
        key: 'alibaba',
        name: 'Alibaba Bailian',
        version: '1.4.0',
      },
    },
    ...overrides,
  }
}

function renderCell(log: TaskLog) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <TaskArtifactsCell log={log} />
    </QueryClientProvider>
  )
}

describe('task artifacts cell', () => {
  test('given a synchronous result the gateway did not retain, a hint replaces the artifacts button', () => {
    renderCell(taskLog({ result_discarded: true }))

    expect(screen.getByText('Result not retained')).toBeVisible()
    expect(
      screen.queryByRole('button', { name: /Artifacts/ })
    ).not.toBeInTheDocument()
  })

  test('given a retained successful plugin task, the artifacts button is offered', () => {
    renderCell(taskLog())

    expect(screen.getByRole('button', { name: /Artifacts/ })).toBeVisible()
    expect(screen.queryByText('Result not retained')).not.toBeInTheDocument()
  })

  test('an inline response archived separately in OSS offers image preview', () => {
    renderCell(
      taskLog({ result_discarded: true, image_artifacts_available: true })
    )
    expect(screen.getByRole('button', { name: /Artifacts/ })).toBeVisible()
    expect(screen.queryByText('Result not retained')).not.toBeInTheDocument()
  })

  test('given an unfinished task, neither the button nor the hint is shown', () => {
    renderCell(taskLog({ status: 'IN_PROGRESS', result_discarded: true }))

    expect(screen.getByText('-')).toBeVisible()
    expect(screen.queryByText('Result not retained')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /Artifacts/ })
    ).not.toBeInTheDocument()
  })
})

describe('artifact archival state', () => {
  beforeEach(() => {
    // ScrollArea checks running animations after mount. jsdom has no Web Animations API.
    if ('getAnimations' in HTMLElement.prototype) return
    Object.defineProperty(HTMLElement.prototype, 'getAnimations', {
      configurable: true,
      value: () => [],
    })
    return () => {
      Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations')
    }
  })

  test('a mixed batch lets the user jump to any ready image without leaving the preview', async () => {
    const items = ['image-2', 'audio-1', 'image-3', 'image-4', 'image-10'].map(
      (key) => ({
        key,
        type: key.split('-')[0],
        archive_status: key === 'image-3' ? 'failed' : 'completed',
        content_url: `https://gateway.example/v1/tasks/task-public/artifacts/${key}/content?access=${'a'.repeat(43)}&archive=1`,
      })
    )
    vi.spyOn(api, 'get').mockResolvedValue({
      data: {
        success: true,
        data: { artifacts: items, archive_status: 'partial' },
      },
    })
    renderCell(taskLog({ artifact_archive_status: 'partial' }))
    fireEvent.click(screen.getByRole('button', { name: 'Artifacts' }))
    const track = await screen.findByLabelText('audio-1')
    fireEvent.click(
      screen.getByRole('button', { name: 'Image Preview image-2' })
    )
    const viewer = within(
      await screen.findByRole('dialog', { name: 'Image Preview' })
    )
    const strip = within(viewer.getByRole('group', { name: 'Image Preview' }))
    expect(
      strip
        .getAllByRole('button')
        .map((item) => item.getAttribute('aria-label'))
    ).toEqual([
      'Image Preview image-2',
      'Image Preview image-4',
      'Image Preview image-10',
    ])
    const last = strip.getByRole('button', { name: 'Image Preview image-10' })
    fireEvent.click(last)
    expect(last).toHaveAttribute('aria-current', 'true')
    expect(viewer.getByText('3 / 3')).toBeVisible()
    expect(viewer.getByRole('img')).toHaveAttribute('src', items[4].content_url)
    expect(viewer.getByRole('button', { name: 'Download' })).toHaveAttribute(
      'href',
      items[4].content_url
    )
    last.focus()
    fireEvent.keyDown(last, { key: 'ArrowLeft' })
    expect(
      strip.getByRole('button', { name: 'Image Preview image-4' })
    ).toHaveFocus()
    expect(
      strip.getByRole('button', { name: 'Image Preview image-4' })
    ).toHaveAttribute('aria-current', 'true')
    expect(viewer.getByRole('img')).toHaveAttribute('src', items[3].content_url)
    fireEvent.click(viewer.getByRole('button', { name: 'Close' }))
    expect(await screen.findByLabelText('audio-1')).toBe(track)
  })

  test('a stale legacy video link cannot block a valid image gallery', async () => {
    const artifacts = ['image-1', 'image-2'].map((key) => ({
      key,
      type: 'image',
      content_url: `https://gateway.example/v1/tasks/task-public/artifacts/${key}/content?access=${'a'.repeat(43)}&archive=1`,
    }))
    const get = vi.spyOn(api, 'get').mockResolvedValue({
      data: {
        success: true,
        data: { artifacts, legacy_content_url: 'https://vendor.example/old' },
      },
    })
    try {
      renderCell(taskLog())
      fireEvent.click(screen.getByRole('button', { name: 'Artifacts' }))
      fireEvent.click(
        await screen.findByRole('button', { name: 'Image Preview image-2' })
      )
      expect(await screen.findByText('2 / 2')).toBeVisible()
    } finally {
      get.mockRestore()
    }
  })

  test('refresh retries a failed thumbnail at the same URL and keeps the audio player mounted', async () => {
    const artifacts = ['image-1', 'audio-1', 'image-2'].map((key) => ({
      key,
      type: key.split('-')[0],
      archive_status: 'completed',
      content_url: `https://gateway.example/v1/tasks/task-public/artifacts/${key}/content?access=${'a'.repeat(43)}&archive=1`,
    }))
    const get = vi.spyOn(api, 'get').mockResolvedValue({
      data: { success: true, data: { artifacts, archive_status: 'completed' } },
    })
    try {
      renderCell(taskLog())
      fireEvent.click(screen.getByRole('button', { name: 'Artifacts' }))
      const audio = await screen.findByLabelText('audio-1')
      fireEvent.error(screen.getByRole('img', { name: 'image-1' }))
      expect(screen.getByRole('img', { name: 'image-2' })).toBeVisible()
      fireEvent.click(screen.getByRole('button', { name: 'Refresh preview' }))
      fireEvent.click(
        await screen.findByRole('button', { name: 'Image Preview (2)' })
      )
      const viewer = within(
        await screen.findByRole('dialog', { name: 'Image Preview' })
      )
      expect(viewer.getByRole('img')).toHaveAttribute(
        'src',
        artifacts[0].content_url
      )
      fireEvent.click(viewer.getByRole('button', { name: 'Close' }))
      expect(await screen.findByLabelText('audio-1')).toBe(audio)
    } finally {
      get.mockRestore()
    }
  })

  test('a malformed sibling cannot hide the last signed image in an older failed batch', async () => {
    const url = `https://gateway.example/v1/tasks/task-public/artifacts/image-2/content?access=${'a'.repeat(43)}&archive=1`
    const get = vi.spyOn(api, 'get').mockResolvedValue({
      data: {
        success: true,
        data: {
          archive_status: 'failed',
          artifacts: [
            null,
            { key: 'image-2', type: 'image', content_url: url },
          ],
        },
      },
    })
    try {
      renderCell(taskLog({ artifact_archive_status: 'failed' }))
      fireEvent.click(screen.getByRole('button', { name: 'Artifacts' }))
      fireEvent.click(
        await screen.findByRole('button', { name: 'Image Preview image-2' })
      )
      const viewer = within(
        await screen.findByRole('dialog', { name: 'Image Preview' })
      )
      expect(viewer.getByRole('img')).toHaveAttribute('src', url)
    } finally {
      get.mockRestore()
    }
  })

  test('a running batch with signed content links shows ready images and excludes explicitly pending items', async () => {
    const images = ['image-1', 'image-2', 'image-3'].map((key) => ({
      key,
      type: 'image',
      archive_status: key === 'image-2' ? 'pending' : undefined,
      content_url: `https://gateway.example/v1/tasks/task-public/artifacts/${key}/content?access=${'a'.repeat(43)}`,
    }))
    vi.spyOn(api, 'get').mockResolvedValue({
      data: {
        success: true,
        data: { archive_status: 'archiving', artifacts: images },
      },
    })
    renderCell(taskLog({ artifact_archive_status: 'archiving' }))
    fireEvent.click(screen.getByRole('button', { name: 'Artifacts' }))
    fireEvent.click(
      await screen.findByRole('button', { name: 'Image Preview image-3' })
    )
    const viewer = within(
      await screen.findByRole('dialog', { name: 'Image Preview' })
    )
    expect(viewer.getByText('2 / 2')).toBeVisible()
    expect(viewer.getByRole('img')).toHaveAttribute(
      'src',
      images[2].content_url
    )
    fireEvent.click(viewer.getByRole('button', { name: 'Previous' }))
    expect(viewer.getByRole('img')).toHaveAttribute(
      'src',
      images[0].content_url
    )
  })

  test('a pending batch plays both signed tracks and skips the track still being archived', async () => {
    const tracks = ['audio-1', 'audio-2', 'audio-3'].map((key) => ({
      key,
      type: 'audio',
      archive_status: key === 'audio-2' ? 'archiving' : undefined,
      content_url: `https://gateway.example/v1/tasks/task-public/artifacts/${key}/content?access=${'a'.repeat(43)}`,
    }))
    const get = vi.spyOn(api, 'get').mockResolvedValue({
      data: {
        success: true,
        data: { archive_status: 'pending', artifacts: tracks },
      },
    })
    try {
      renderCell(taskLog({ artifact_archive_status: 'pending' }))
      fireEvent.click(screen.getByRole('button', { name: 'Artifacts' }))
      expect(await screen.findByLabelText('audio-1')).toHaveAttribute(
        'src',
        tracks[0].content_url
      )
      expect(screen.queryByLabelText('audio-2')).toBeNull()
      expect(screen.getByLabelText('audio-3')).toHaveAttribute(
        'src',
        tracks[2].content_url
      )
      expect(
        screen
          .getAllByRole('button', { name: 'Download' })
          .map((button) => button.getAttribute('href'))
      ).toEqual([tracks[0].content_url, tracks[2].content_url])
    } finally {
      get.mockRestore()
    }
  })

  test('a running legacy batch previews signed images and picks up a recovered thumbnail on completion', async () => {
    const client = new QueryClient()
    const queryKey = ['usage-logs', 'task-artifacts', 'task-public']
    const items = ['image-1', 'image-2', 'image-3'].map((key) => ({
      key,
      type: 'image',
      content_url: `https://gateway.example/v1/tasks/task-public/artifacts/${key}/content?access=${'a'.repeat(43)}&archive=1`,
    }))
    client.setQueryData(queryKey, {
      artifacts: items,
      archiveStatus: 'archiving',
    })
    render(
      <QueryClientProvider client={client}>
        <TaskArtifacts taskId='task-public' enabled />
      </QueryClientProvider>
    )
    fireEvent.error(screen.getByRole('img', { name: 'image-2' }))
    fireEvent.click(
      screen.getByRole('button', { name: 'Image Preview image-3' })
    )
    const viewer = within(
      await screen.findByRole('dialog', { name: 'Image Preview' })
    )
    expect(viewer.getByText('2 / 2')).toBeVisible()
    act(() => {
      client.setQueryData(queryKey, {
        artifacts: items,
        archiveStatus: 'completed',
      })
    })
    expect(await viewer.findByText('3 / 3')).toBeVisible()
    fireEvent.click(viewer.getByRole('button', { name: 'Previous' }))
    expect(viewer.getByRole('img')).toHaveAttribute('src', items[1].content_url)
    client.clear()
  })

  test('an invalid result between two valid images cannot hide the gallery or a playable track', async () => {
    const items = ['image-1', 'image-3', 'audio-1'].map((key) => ({
      key,
      type: key.split('-')[0],
      content_url: `https://gateway.example/v1/tasks/task-public/artifacts/${key}/content?access=${'a'.repeat(43)}`,
    }))
    const get = vi.spyOn(api, 'get').mockResolvedValue({
      data: {
        success: true,
        data: {
          artifacts: [
            items[0],
            null,
            { ...items[0], key: 'bad:key' },
            ...items.slice(1),
          ],
        },
      },
    })
    try {
      renderCell(taskLog())
      fireEvent.click(screen.getByRole('button', { name: 'Artifacts' }))
      expect(await screen.findByLabelText('audio-1')).toHaveAttribute(
        'src',
        items[2].content_url
      )
      expect(screen.getByText('Preview unavailable')).toBeVisible()
      expect(screen.getAllByRole('button', { name: 'Download' })).toHaveLength(
        3
      )
      fireEvent.click(
        screen.getByRole('button', { name: 'Image Preview image-3' })
      )
      expect(await screen.findByText('2 / 2')).toBeVisible()
    } finally {
      get.mockRestore()
    }
  })

  test('a failed legacy batch still opens the gallery for each usable image without individual status', async () => {
    const images = ['image-1', 'image-3'].map((key) => ({
      key,
      type: 'image',
      content_url: `https://gateway.example/v1/tasks/task-public/artifacts/${key}/content?access=${'a'.repeat(43)}&archive=1`,
    }))
    const get = vi.spyOn(api, 'get').mockResolvedValue({
      data: {
        success: true,
        data: {
          archive_status: 'failed',
          artifacts: [
            images[0],
            { key: 'image-2', type: 'image', archive_status: 'failed' },
            images[1],
          ],
        },
      },
    })
    try {
      renderCell(taskLog({ artifact_archive_status: 'failed' }))
      fireEvent.click(screen.getByRole('button', { name: 'Artifacts' }))
      fireEvent.click(
        await screen.findByRole('button', { name: 'Image Preview (2)' })
      )
      const viewer = within(
        await screen.findByRole('dialog', { name: 'Image Preview' })
      )
      expect(viewer.getByRole('img')).toHaveAttribute(
        'src',
        images[0].content_url
      )
      fireEvent.click(viewer.getByRole('button', { name: 'Next' }))
      expect(viewer.getByRole('img')).toHaveAttribute(
        'src',
        images[1].content_url
      )
      expect(viewer.getByText('2 / 2')).toBeVisible()
    } finally {
      get.mockRestore()
    }
  })

  test('an early empty preview can refresh and open the second stored image', async () => {
    const images = ['delivery-image-1', 'delivery-image-2'].map((key) => ({
      key,
      type: 'image',
      archive_status: 'completed',
      content_url: `https://gateway.example/v1/tasks/task-public/artifacts/${key}/content?access=${'a'.repeat(43)}&archive=1`,
    }))
    const get = vi
      .spyOn(api, 'get')
      .mockResolvedValueOnce({
        data: { success: true, data: { artifacts: [] } },
      })
      .mockResolvedValueOnce({
        data: {
          success: true,
          data: { archive_status: 'completed', artifacts: images },
        },
      })
    try {
      renderCell(taskLog({ image_artifacts_available: true }))
      fireEvent.click(screen.getByRole('button', { name: 'Artifacts' }))
      expect(await screen.findByText('None')).toBeVisible()
      fireEvent.click(screen.getByRole('button', { name: 'Refresh preview' }))
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Image Preview delivery-image-2',
        })
      )
      const viewer = within(
        await screen.findByRole('dialog', { name: 'Image Preview' })
      )
      expect(viewer.getByText('2 / 2')).toBeVisible()
      expect(viewer.getByRole('img')).toHaveAttribute(
        'src',
        images[1].content_url
      )
    } finally {
      get.mockRestore()
    }
  })

  test('a Suno row without archive state opens all newly archived tracks instead of stale clips', async () => {
    const tracks = ['audio-1', 'audio-2'].map((key) => ({
      key,
      type: 'audio',
      archive_status: 'completed',
      content_url: `https://gateway.example/v1/tasks/task-public/artifacts/${key}/content?access=${'a'.repeat(43)}&archive=1`,
    }))
    const get = vi.spyOn(api, 'get').mockResolvedValue({
      data: {
        success: true,
        data: {
          archive_status: 'completed',
          artifacts: tracks,
          legacy_audio_clips: [
            { title: 'Old link', audio_url: 'https://vendor.example/old.mp3' },
          ],
        },
      },
    })
    try {
      renderCell(taskLog({ platform: 'suno', admin_info: undefined }))
      fireEvent.click(
        screen.getByRole('button', { name: 'Click to preview audio' })
      )
      for (const track of tracks) {
        expect(await screen.findByLabelText(track.key)).toHaveAttribute(
          'src',
          track.content_url
        )
      }
      expect(screen.queryByText('Old link')).toBeNull()
    } finally {
      get.mockRestore()
    }
  })

  test('task details show all original Suno clips when there are no projected results', () => {
    const client = new QueryClient()
    client.setQueryData(['usage-logs', 'task-artifacts', 'task-public'], {
      artifacts: [],
      legacyAudioClips: [
        { title: 'One', audio_url: 'https://media.example/one.mp3' },
        { title: 'Two', audio_url: 'https://media.example/two.mp3' },
      ],
    })
    render(
      <QueryClientProvider client={client}>
        <TaskArtifacts taskId='task-public' enabled />
      </QueryClientProvider>
    )
    expect(screen.getByText('One')).toBeVisible()
    expect(screen.getByText('Two')).toBeVisible()
    client.clear()
  })

  test('skips a broken thumbnail and keeps the selected image when an earlier image recovers', async () => {
    const client = new QueryClient()
    const key = ['usage-logs', 'task-artifacts', 'task-public']
    const items = ['image-1', 'image-2', 'image-3'].map((key) => ({
      key,
      type: 'image',
      archive_status: 'completed',
      content_url: `https://gateway.example/v1/tasks/task-public/artifacts/${key}/content?access=${'a'.repeat(43)}&archive=1`,
    }))
    client.setQueryData(key, {
      artifacts: [
        { ...items[0], archive_status: 'archiving' },
        ...items.slice(1),
      ],
      archiveStatus: 'archiving',
    })
    render(
      <QueryClientProvider client={client}>
        <TaskArtifacts taskId='task-public' enabled />
      </QueryClientProvider>
    )
    fireEvent.error(screen.getByRole('img', { name: 'image-2' }))
    expect(
      screen.queryByRole('button', { name: 'Image Preview (2)' })
    ).toBeNull()
    fireEvent.click(
      screen.getByRole('button', { name: 'Image Preview image-3' })
    )
    const viewer = within(
      await screen.findByRole('dialog', { name: 'Image Preview' })
    )
    expect(viewer.queryByRole('button', { name: 'Previous' })).toBeNull()
    act(() => {
      client.setQueryData(key, { artifacts: items, archiveStatus: 'completed' })
    })
    expect(await viewer.findByText('2 / 2')).toBeVisible()
    expect(viewer.getByRole('img')).toHaveAttribute('src', items[2].content_url)
    fireEvent.click(viewer.getByRole('button', { name: 'Previous' }))
    expect(viewer.getByRole('img')).toHaveAttribute('src', items[0].content_url)
    fireEvent.click(viewer.getByRole('button', { name: 'Close' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(
      screen.getByRole('button', { name: 'Image Preview (3)' })
    ).toBeVisible()
    fireEvent.click(
      screen.getByRole('button', { name: 'Image Preview image-2' })
    )
    expect(await screen.findByText('2 / 3')).toBeVisible()
    client.clear()
  })

  test('refreshing a partial batch keeps previews on error and picks up recovered images', async () => {
    const items = ['image-1', 'image-2', 'image-3'].map((key) => ({
      key,
      type: 'image',
      archive_status: 'completed',
      content_url: `https://gateway.example/v1/tasks/task-public/artifacts/${key}/content?access=${'a'.repeat(43)}&archive=1`,
    }))
    const get = vi
      .spyOn(api, 'get')
      .mockResolvedValueOnce({
        data: {
          success: true,
          data: {
            archive_status: 'partial',
            artifacts: [
              items[0],
              { ...items[1], archive_status: 'failed' },
              items[2],
            ],
          },
        },
      })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({
        data: {
          success: true,
          data: { archive_status: 'completed', artifacts: items },
        },
      })
    try {
      renderCell(taskLog({ artifact_archive_status: 'partial' }))
      fireEvent.click(screen.getByRole('button', { name: 'Artifacts' }))
      const last = await screen.findByRole('button', {
        name: 'Image Preview image-3',
      })
      fireEvent.click(screen.getByRole('button', { name: 'Refresh preview' }))
      expect(
        await screen.findByText(
          'Refresh failed. Showing the last successful snapshot.'
        )
      ).toBeVisible()
      expect(last).toBeVisible()
      fireEvent.click(screen.getByRole('button', { name: 'Refresh preview' }))
      const second = await screen.findByRole('button', {
        name: 'Image Preview image-2',
      })
      expect(
        screen.queryByRole('button', { name: 'Refresh preview' })
      ).toBeNull()
      fireEvent.click(second)
      const viewer = within(
        await screen.findByRole('dialog', { name: 'Image Preview' })
      )
      expect(viewer.getByText('2 / 3')).toBeVisible()
      expect(viewer.getByRole('img')).toHaveAttribute(
        'src',
        items[1].content_url
      )
    } finally {
      get.mockRestore()
    }
  })

  test('opening a batch with a broken link keeps valid images and audio accessible', async () => {
    const items = ['image-1', 'image-2', 'audio-1', 'image-3'].map((key) => ({
      key,
      type: key.split('-')[0],
      archive_status: 'completed',
      content_url:
        key === 'image-2'
          ? 'https://vendor.example/private.png'
          : `https://gateway.example/v1/tasks/task-public/artifacts/${key}/content?access=${'a'.repeat(43)}&archive=1`,
    }))
    const get = vi.spyOn(api, 'get').mockResolvedValue({
      data: {
        success: true,
        data: { archive_status: 'completed', artifacts: items },
      },
    })
    try {
      renderCell(
        taskLog({
          result_discarded: true,
          artifact_archive_status: 'completed',
        })
      )
      fireEvent.click(screen.getByRole('button', { name: 'Artifacts' }))
      const last = await screen.findByRole('button', {
        name: 'Image Preview image-3',
      })
      expect(screen.getByLabelText('audio-1')).toHaveAttribute(
        'src',
        items[2].content_url
      )
      expect(screen.getByText('Preview unavailable')).toBeVisible()
      expect(screen.queryByRole('img', { name: 'image-2' })).toBeNull()
      expect(screen.getAllByRole('button', { name: 'Download' })).toHaveLength(
        3
      )
      expect(
        screen.getByRole('button', { name: 'Refresh preview' })
      ).toBeVisible()
      fireEvent.click(last)
      const dialog = within(
        await screen.findByRole('dialog', { name: 'Image Preview' })
      )
      expect(dialog.getByText('2 / 2')).toBeVisible()
      fireEvent.click(dialog.getByRole('button', { name: 'Previous' }))
      expect(dialog.getByRole('img')).toHaveAttribute(
        'src',
        items[0].content_url
      )
      fireEvent.click(dialog.getByRole('button', { name: 'Close' }))
      const recoveredUrl = items[0].content_url.replace('image-1', 'image-2')
      const recovered = [...items]
      recovered[1] = { ...items[1], content_url: recoveredUrl }
      get.mockResolvedValueOnce({
        data: {
          success: true,
          data: { archive_status: 'completed', artifacts: recovered },
        },
      })
      fireEvent.click(
        await screen.findByRole('button', { name: 'Refresh preview' })
      )
      expect(
        await screen.findByRole('img', { name: 'image-2' })
      ).toHaveAttribute('src', recoveredUrl)
      expect(
        screen.queryByRole('button', { name: 'Refresh preview' })
      ).toBeNull()
    } finally {
      get.mockRestore()
    }
  })

  test('opens the selected image and navigates only ready images in upstream order', async () => {
    const client = new QueryClient()
    const items = ['image-2', 'audio-1', 'image-3', 'image-10'].map((key) => ({
      key,
      type: key.split('-')[0],
      archive_status: key === 'image-3' ? 'failed' : 'completed',
      content_url: `https://gateway.example/v1/tasks/task-public/artifacts/${key}/content?access=${'a'.repeat(43)}&archive=1`,
    }))
    client.setQueryData(
      ['usage-logs', 'task-artifacts', 'task-public'],
      parseTaskArtifactsResponse({
        success: true,
        data: { artifacts: items, archive_status: 'partial' },
      })
    )
    render(
      <QueryClientProvider client={client}>
        <TaskArtifactsCell
          log={taskLog({ artifact_archive_status: 'partial' })}
        />
      </QueryClientProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Artifacts' }))
    const thumbnail = await screen.findByRole('button', {
      name: 'Image Preview image-10',
    })
    expect(
      screen.queryByRole('button', { name: 'Image Preview image-3' })
    ).toBeNull()
    fireEvent.click(thumbnail)
    const viewer = within(
      await screen.findByRole('dialog', { name: 'Image Preview' })
    )
    expect(viewer.getByRole('img')).toHaveAttribute('src', items[3].content_url)
    expect(viewer.getByText('2 / 2')).toBeVisible()
    const download = viewer.getByRole('button', { name: 'Download' })
    expect(download).toHaveAttribute('href', items[3].content_url)
    expect(download).toHaveAttribute('download', 'image-10')
    expect(download.closest('[data-slot="dialog-footer"]')).not.toBeNull()
    expect(viewer.getByRole('button', { name: 'Next' })).toBeDisabled()
    fireEvent.click(viewer.getByRole('button', { name: 'Previous' }))
    expect(viewer.getByRole('img')).toHaveAttribute('src', items[0].content_url)
    expect(download).toHaveAttribute('href', items[0].content_url)
    expect(download).toHaveAttribute('download', 'image-2')
    expect(viewer.getByRole('button', { name: 'Previous' })).toBeDisabled()
    fireEvent.error(viewer.getByRole('img'))
    expect(viewer.getByText('Failed to load image')).toBeVisible()
    fireEvent.click(viewer.getByRole('button', { name: 'Retry' }))
    expect(viewer.getByRole('img')).toHaveAttribute('src', items[0].content_url)
    expect(viewer.getByText('1 / 2')).toBeVisible()
    fireEvent.error(viewer.getByRole('img'))
    fireEvent.keyDown(viewer.getByRole('button', { name: 'Next' }), {
      key: 'ArrowRight',
    })
    expect(viewer.getByRole('img')).toHaveAttribute('src', items[3].content_url)
    expect(viewer.queryByText('Failed to load image')).toBeNull()
    fireEvent.keyDown(viewer.getByRole('button', { name: 'Previous' }), {
      key: 'ArrowLeft',
    })
    expect(viewer.getByText('1 / 2')).toBeVisible()
    fireEvent.click(viewer.getByRole('button', { name: 'Next' }))
    fireEvent.click(viewer.getByRole('button', { name: 'Close' }))
    expect(await screen.findByLabelText('audio-1')).toHaveAttribute(
      'src',
      items[1].content_url
    )
    client.clear()
  })

  test('a non-admin Suno row with archived tracks opens the artifacts viewer', () => {
    renderCell(
      taskLog({
        platform: 'suno',
        admin_info: undefined,
        artifact_archive_status: 'partial',
      })
    )
    expect(screen.getByRole('button', { name: 'Artifacts' })).toBeVisible()
  })

  test('a failed track without a URL does not prevent the remaining image preview', async () => {
    const client = new QueryClient()
    const url = `https://gateway.example/v1/tasks/task-public/artifacts/image/content?access=${'a'.repeat(43)}&archive=1`
    client.setQueryData(
      ['usage-logs', 'task-artifacts', 'task-public'],
      parseTaskArtifactsResponse({
        success: true,
        data: {
          archive_status: 'partial',
          artifacts: [
            {
              key: 'audio',
              type: 'audio',
              archive_status: 'failed',
              content_url: '',
            },
            {
              key: 'image',
              type: 'image',
              archive_status: 'completed',
              content_url: url,
            },
          ],
        },
      })
    )
    render(
      <QueryClientProvider client={client}>
        <TaskArtifacts taskId='task-public' enabled />
      </QueryClientProvider>
    )
    expect(screen.getByText('Artifact archival failed')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Download' })).toHaveAttribute(
      'href',
      url
    )
    fireEvent.click(screen.getByRole('button', { name: 'Image Preview image' }))
    const viewer = within(
      await screen.findByRole('dialog', { name: 'Image Preview' })
    )
    expect(viewer.getByRole('img')).toHaveAttribute('src', url)
    expect(viewer.queryByRole('button', { name: 'Next' })).toBeNull()
    client.clear()
  })

  test.each(['failed', 'archiving', 'completed'])(
    'with batch status %s each ready image and audio track is available independently',
    (status) => {
      const client = new QueryClient()
      const items = ['image-1', 'image-2', 'audio-1', 'audio-2'].map((key) => ({
        key,
        type: key.split('-')[0],
        archive_status: key === 'image-2' ? status : 'completed',
        content_url: `https://gateway.example/v1/tasks/task-public/artifacts/${key}/content?access=${'a'.repeat(43)}&archive=1`,
      }))
      const projection = parseTaskArtifactsResponse({
        success: true,
        data: {
          artifacts: items,
          archive_status: status === 'failed' ? 'partial' : status,
        },
      })
      client.setQueryData(
        ['usage-logs', 'task-artifacts', 'task-public'],
        projection
      )
      render(
        <QueryClientProvider client={client}>
          <TaskArtifacts taskId='task-public' enabled />
        </QueryClientProvider>
      )
      const ready = items.filter((item) => item.archive_status === 'completed')
      expect(
        screen
          .getAllByRole('button', { name: /Download/ })
          .map((el) => el.getAttribute('href'))
      ).toEqual(ready.map((item) => item.content_url))
      expect(
        screen.getAllByRole('img').map((img) => img.getAttribute('alt'))
      ).toEqual(status === 'completed' ? ['image-1', 'image-2'] : ['image-1'])
      for (const item of items.slice(2)) {
        expect(screen.getByLabelText(item.key)).toHaveAttribute(
          'src',
          item.content_url
        )
      }
      if (status === 'failed') {
        expect(screen.getByText('Artifact archival failed')).toBeVisible()
      }
      if (status === 'archiving') {
        expect(screen.getByText('Artifacts are being archived')).toBeVisible()
      }
      fireEvent.error(screen.getByLabelText('audio-1'))
      expect(screen.getByLabelText('audio-2')).toBeVisible()
      expect(screen.getByRole('img', { name: 'image-1' })).toBeVisible()
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      expect(screen.getByLabelText('audio-1')).toBeVisible()
      client.clear()
    }
  )

  test.each(['pending', 'archiving', 'failed'])(
    'a discarded successful result with %s archival still opens the viewer',
    (status) => {
      renderCell(
        taskLog({
          result_discarded: true,
          artifact_archive_status: status,
        } as Partial<TaskLog>)
      )
      expect(screen.getByRole('button', { name: /Artifacts/ })).toBeVisible()
      expect(screen.queryByText('Result not retained')).not.toBeInTheDocument()
    }
  )

  test.each([
    ['pending', 'Artifacts are being archived'],
    ['archiving', 'Artifacts are being archived'],
    ['failed', 'Artifact archival failed'],
    ['expired', 'The 15-day retention period for this media has ended.'],
  ])(
    '%s archival shows its own state without requesting unfinished media',
    (status, message) => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      client.setQueryData(['usage-logs', 'task-artifacts', 'task-public'], {
        artifacts: [
          {
            key: 'image-1',
            type: 'image',
            content_url: 'https://media.example/image.png',
          },
        ],
        archiveStatus: status,
      })
      render(
        <QueryClientProvider client={client}>
          <TaskArtifacts taskId='task-public' enabled />
        </QueryClientProvider>
      )
      expect(screen.getByText(message)).toBeVisible()
      expect(screen.queryByRole('img')).not.toBeInTheDocument()
      expect(
        screen.queryByRole('link', { name: /Download/ })
      ).not.toBeInTheDocument()
      client.clear()
    }
  )
})
