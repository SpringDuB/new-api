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
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'

import { api } from '@/lib/api'

import { LecAPIMonitor } from './lecapi-monitor'

test('LecAPI sync uses the saved channel, keeps the catalog on error and displays per-unit prices', async () => {
  const user = userEvent.setup()
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const state = {
    enabled: false,
    channel_id: 0,
    checked_at: 0,
    succeeded_at: 0,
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
        : { monitor: { ...state }, models, interval: 60, version: '1.34.1' },
    },
  }))
  const post = vi.spyOn(api, 'post').mockImplementation(async (_url, body) => {
    const { action } = body as { action: string }
    state.enabled = action !== 'disable'
    state.channel_id = 21
    state.problem = action === 'sync' ? 'incomplete' : ''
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
    await user.click(toggle)
    await waitFor(() => expect(toggle).toBeChecked())
    expect(post).toHaveBeenCalledWith(
      '/api/plugin/task/lecapi/monitor',
      { channel_id: 21, action: 'enable' },
      expect.anything()
    )
    await user.click(screen.getByRole('button', { name: 'Sync now' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Incomplete upstream catalog'
    )
    expect(screen.getByText('mg-seedance-2-5')).toBeInTheDocument()
    await user.click(toggle)
    await waitFor(() => expect(toggle).not.toBeChecked())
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
