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
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'

import { api } from '@/lib/api'

import { LecAPIModels } from './lecapi-models'
import { LecAPIMonitor } from './lecapi-monitor'
import { LecAPISchedule } from './lecapi-schedule'

test('audio filters combine with search and show audio pricing details', async () => {
  const user = userEvent.setup()
  const view = render(
    <LecAPIModels
      models={[
        {
          id: 'gt-seed-audio-1-5',
          upstream: 'lec-gt-seed-audio-1-5',
          name: 'Seed Audio',
          kind: 'audio',
          rates: [
            { label: 'without_video', unit: 'second', cost: 0.01, sale: 0.02 },
            { label: 'with_video', unit: 'second', cost: 0.06, sale: 0.07 },
          ],
        },
        {
          id: 'video-with-audio',
          upstream: 'lec-video-with-audio',
          name: 'Video with audio',
          kind: 'video',
          rates: [{ label: '720p', unit: 'second', cost: 1, sale: 1.01 }],
        },
      ]}
    />
  )
  await user.click(screen.getByRole('combobox', { name: 'Model type' }))
  await user.click(await screen.findByRole('option', { name: 'Audio' }))
  expect(screen.queryByText('video-with-audio')).not.toBeInTheDocument()
  await user.type(
    screen.getByRole('textbox', { name: 'Search models' }),
    'audio'
  )
  expect(screen.getByText('gt-seed-audio-1-5')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Details' }))
  expect(await screen.findByText('with_video')).toBeVisible()
  expect(screen.getByText('without_video')).toBeVisible()
  view.unmount()
})

test('LecAPI sync uses the saved channel, keeps the catalog on error and displays per-unit prices', async () => {
  const user = userEvent.setup()
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const state = {
    enabled: false,
    interval: 300,
    next_check_at: 0,
    channel_id: 0,
    checked_at: 0,
    succeeded_at: 0,
    metrics_at: 0,
    metrics_models: 0,
    metrics_failed: false,
    changed_at: 0,
    problem: '',
    skipped: [],
  }
  const models = [
    {
      id: 'mg-seedance-2-5',
      name: 'Seedance 2.5（MG）',
      upstream: 'lec-mg-qn-2-5',
      kind: 'video',
      rates: [
        { unit: 'second', label: '720p', cost: 0.12, sale: 0.13 },
        { unit: 'image', label: 'extra_images', cost: 0.05, sale: 0.15 },
        { unit: 'image', label: 'output', cost: 0.05, sale: 0.06 },
      ],
    },
  ]
  const get = vi.spyOn(api, 'get').mockImplementation(async (url) => ({
    data: {
      success: true,
      data: url.endsWith('/catalog-channels')
        ? [{ id: 21, name: 'LecAPI' }]
        : {
            monitor: { ...state },
            models,
            interval: state.interval,
            server_time: 10000,
            version: '1.34.2',
          },
    },
  }))
  const post = vi.spyOn(api, 'post').mockImplementation(async (_url, body) => {
    const { action, interval } = body as { action: string; interval: number }
    if (action === 'interval') {
      state.interval = interval
    } else {
      state.enabled = action !== 'disable'
      state.channel_id = 21
      state.metrics_at = 1789387200
      state.metrics_models = 1
      state.metrics_failed = action === 'enable'
      state.problem = action === 'sync' ? 'incomplete' : ''
    }
    state.next_check_at = state.enabled ? 10000 + state.interval : 0
    return { data: { success: true, data: { ...state } } }
  })
  try {
    const view = render(
      <QueryClientProvider client={client}>
        <LecAPIMonitor />
      </QueryClientProvider>
    )
    expect(await screen.findByText('mg-seedance-2-5')).toBeInTheDocument()
    expect(screen.getByText('lec-mg-qn-2-5')).toBeInTheDocument()
    expect(screen.getByText(/0\.13/)).toBeInTheDocument()
    expect(screen.getByText(/0\.15/)).toBeInTheDocument()
    expect(screen.getByText(/0\.06/)).toBeInTheDocument()
    const toggle = screen.getByRole('switch')
    const amount = screen.getByRole('spinbutton', { name: 'Sync interval' })
    const unit = screen.getByRole('combobox', { name: 'Interval unit' })
    const save = screen.getByRole('button', { name: 'Save' })
    expect(amount).toHaveValue(5)
    expect(unit).toHaveDisplayValue('minutes')
    expect(save).toBeDisabled()
    expect(screen.queryByRole('timer')).not.toBeInTheDocument()
    await user.selectOptions(unit, 'seconds')
    expect(
      await screen.findByText(/between 30 seconds and 7 days/)
    ).toBeVisible()
    expect(amount).toHaveAttribute('aria-invalid', 'true')
    expect(save).toBeDisabled()
    await user.clear(amount)
    await user.type(amount, '30')
    await waitFor(() => expect(save).toBeEnabled())
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        '/api/plugin/task/lecapi/monitor',
        { action: 'interval', interval: 30 },
        expect.anything()
      )
    )
    await waitFor(() => expect(toggle).toBeEnabled())
    expect(toggle).not.toBeChecked()
    expect(screen.queryByRole('timer')).not.toBeInTheDocument()
    await user.click(toggle)
    await waitFor(() => expect(toggle).toBeChecked())
    expect(
      await screen.findByText(/Models synced, but performance data/)
    ).toBeVisible()
    expect(screen.getByText(/Model performance ·/)).toHaveTextContent(
      'Models 1 / 1'
    )
    expect(post).toHaveBeenCalledWith(
      '/api/plugin/task/lecapi/monitor',
      { channel_id: 21, action: 'enable' },
      expect.anything()
    )
    expect(
      await screen.findByRole('timer', { name: 'Next sync' })
    ).toHaveTextContent('00:00:30')
    const nextAmount = screen.getByRole('spinbutton', { name: 'Sync interval' })
    await user.clear(nextAmount)
    await user.type(nextAmount, '2')
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Interval unit' }),
      'hours'
    )
    await act(async () => {
      await client.refetchQueries()
    })
    expect(nextAmount).toHaveValue(2)
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(screen.getByRole('timer')).toHaveTextContent('02:00:00')
    )
    expect(post).toHaveBeenLastCalledWith(
      '/api/plugin/task/lecapi/monitor',
      { action: 'interval', interval: 7200 },
      expect.anything()
    )
    expect(toggle).toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Sync now' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Incomplete upstream catalog'
    )
    expect(screen.getByText('mg-seedance-2-5')).toBeInTheDocument()
    await user.click(toggle)
    await waitFor(() => expect(toggle).not.toBeChecked())
    expect(screen.queryByRole('timer')).not.toBeInTheDocument()
    await user.type(
      screen.getByRole('textbox', { name: 'Search models' }),
      'not-in-catalog'
    )
    expect(screen.queryByText('mg-seedance-2-5')).not.toBeInTheDocument()
    view.unmount()
  } finally {
    post.mockRestore()
    get.mockRestore()
    client.clear()
  }
})

test('the countdown follows the server deadline and stops while waiting for a fresh schedule', () => {
  vi.useFakeTimers()
  const props = {
    interval: 60,
    disabled: false,
    saving: false,
    onSave: vi.fn(),
  }
  try {
    const view = render(
      <LecAPISchedule {...props} deadline={Date.now() + 2000} />
    )
    const timer = screen.getByRole('timer', { name: 'Next sync' })
    expect(timer).toHaveTextContent('00:00:02')
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(timer).toHaveTextContent('00:00:01')
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(timer).toHaveTextContent('Waiting')
    view.rerender(<LecAPISchedule {...props} deadline={Date.now() + 60000} />)
    expect(timer).toHaveTextContent('00:01:00')
    expect(props.onSave).not.toHaveBeenCalled()
    view.unmount()
  } finally {
    vi.useRealTimers()
  }
})
