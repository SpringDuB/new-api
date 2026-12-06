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
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import dayjs from 'dayjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'
import { useSystemConfigStore } from '@/stores/system-config-store'

import type { QuotaDataItem } from '../../../types'
import { OverviewDashboard } from '../overview-dashboard'

const storageKey = 'dashboard_overview_setup_guide_expanded'
let client: QueryClient
let keyLookupError: Error | null
let availableModels: string[]
let activityRows: QuotaDataItem[]
let activityLookupFails: boolean
let maxLogDays: number

beforeEach(() => {
  window.localStorage.clear()
  useSystemConfigStore.setState(useSystemConfigStore.getInitialState(), true)
  useAuthStore.getState().auth.setUser({
    id: 1,
    username: 'dashboard-user',
    role: 1,
    quota: 1000000,
    used_quota: 1000,
    request_count: 1,
  })
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  keyLookupError = null
  availableModels = ['gpt-4o-mini']
  activityRows = []
  activityLookupFails = false
  maxLogDays = 30
  vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
    switch (url) {
      case '/api/token/?p=1&size=10':
        if (keyLookupError) throw keyLookupError
        return {
          data: {
            success: true,
            data: {
              items: [{ id: 1, name: 'App key', key: 'masked', status: 1 }],
            },
          },
        }
      case '/api/status':
        return {
          data: {
            data: {
              api_info_enabled: false,
              announcements_enabled: false,
              faq_enabled: false,
              uptime_kuma_enabled: false,
              log_max_range_days: maxLogDays,
            },
          },
        }
      case '/api/user/models':
        return { data: { success: true, data: availableModels } }
      case '/api/data/self':
        if (
          config?.params &&
          typeof config.params === 'object' &&
          'default_time' in config.params
        ) {
          return { data: { success: true, data: [] } }
        }
        return {
          data: { success: !activityLookupFails, data: activityRows },
        }
      default:
        throw new Error(`Unexpected dashboard request: ${url}`)
    }
  })
})

afterEach(() => {
  cleanup()
  client.clear()
  useAuthStore.setState(useAuthStore.getInitialState(), true)
  useSystemConfigStore.setState(useSystemConfigStore.getInitialState(), true)
  window.localStorage.clear()
})

async function renderOverview() {
  const router = createRouter({
    routeTree: createRootRoute({ component: OverviewDashboard }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
}

describe('overview setup guide', () => {
  it('keeps announcements after the shortcuts and opens the newest notice', async ({
    onTestFinished,
  }) => {
    // The Base UI scroll viewport checks for active animations; jsdom has none.
    if (!HTMLElement.prototype.getAnimations) {
      Object.defineProperty(HTMLElement.prototype, 'getAnimations', {
        configurable: true,
        value: () => [],
      })
      onTestFinished(() => {
        Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations')
      })
    }
    client.setQueryData(['status'], {
      announcements_enabled: true,
      announcements: [
        { id: 1, content: 'Older notice', publishDate: '2026-11-01' },
        {
          id: 2,
          content: 'Current notice',
          publishDate: '2026-11-25',
          extra: 'Full notice details',
        },
      ],
    })
    await renderOverview()
    const heading = await screen.findByRole('heading', {
      name: 'Announcements',
    })
    expect(
      screen
        .getByRole('heading', { name: 'API access' })
        .compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    const newest = screen.getByRole('button', { name: /Current notice/ })
    expect(
      newest.compareDocumentPosition(
        screen.getByRole('button', { name: /Older notice/ })
      ) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    await userEvent.setup().click(newest)
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'Full notice details'
    )
  })

  it('omits model health and channel status from the admin console', async () => {
    const auth = useAuthStore.getState().auth
    expect(auth.user).toBeDefined()
    if (!auth.user) throw new Error('Missing dashboard user fixture')
    auth.setUser({ ...auth.user, role: ROLE.ADMIN })
    availableModels = ['seedance-2-5-per-second']
    await renderOverview()

    expect(
      await screen.findByRole('heading', { name: 'API access' })
    ).toBeVisible()
    expect(screen.getByRole('link', { name: 'Channels' })).toHaveAttribute(
      'href',
      '/channels'
    )
    expect(
      screen.queryByRole('region', { name: 'Seedance model health' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('tab', { name: 'Channel status' })
    ).not.toBeInTheDocument()
    expect(vi.mocked(api.get).mock.calls.map(([url]) => url)).not.toContain(
      '/api/perf-metrics/summary'
    )
  })

  it('prioritizes the remaining credit and usage before quick actions and preserves the collapsed setup guide', async () => {
    await renderOverview()

    const toggle = await screen.findByRole('button', { name: 'Setup guide' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(
      screen.getAllByRole('heading').map((heading) => heading.textContent)
    ).toEqual([
      'Console',
      'Usage at a glance',
      'Infinite Canvas',
      'API access',
      'Usage',
    ])
    const usage = screen.getByRole('region', { name: 'Usage at a glance' })
    expect(usage.querySelector('dt')).toHaveTextContent('Credit remaining')
    expect(
      screen.getByRole('link', { name: 'Open Infinite Canvas' })
    ).toHaveAttribute('href', 'https://canvas.stolas.cc/api/auth/stolas/start')
    expect(screen.getByRole('link', { name: 'API Keys' })).toHaveAttribute(
      'href',
      '/keys'
    )
    expect(screen.getByRole('link', { name: 'Model Square' })).toHaveAttribute(
      'href',
      '/pricing'
    )
    expect(screen.getByRole('link', { name: /Usage Logs/ })).toHaveAttribute(
      'href',
      '/usage-logs'
    )
    expect(screen.getByText(`${window.location.origin}/v1`)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Copy API URL' })).toBeVisible()
    expect(
      screen.queryByRole('link', { name: 'Channels' })
    ).not.toBeInTheDocument()
    expect(await screen.findByText('No recent usage')).toBeVisible()
    expect(screen.queryByText('Setup guide complete')).not.toBeInTheDocument()
    expect(screen.queryByText('Setup progress: 3/3')).not.toBeInTheDocument()
    const panel = document.getElementById(
      toggle.getAttribute('aria-controls') ?? ''
    )
    expect(panel).toBeInTheDocument()
    expect(panel).not.toBeVisible()
  })

  it('toggles the completed guide with the keyboard and restores focus after hiding it', async () => {
    const user = userEvent.setup()
    await renderOverview()
    const toggle = await screen.findByRole('button', { name: 'Setup guide' })

    await user.tab()
    expect(toggle).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(
      document.getElementById(toggle.getAttribute('aria-controls') ?? '')
    ).toBeVisible()
    expect(
      screen.getByRole('heading', {
        name: 'Build on your API gateway in minutes',
      })
    ).toBeVisible()
    await waitFor(() =>
      expect(screen.getAllByRole('link', { name: 'API Keys' })).toHaveLength(1)
    )

    await user.keyboard(' ')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveFocus()
    await user.click(toggle)
    await user.click(screen.getByRole('button', { name: 'Hide setup guide' }))
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveFocus()
  })

  it('restores the completed guide preference after remounting', async () => {
    const user = userEvent.setup()
    const first = await renderOverview()
    await user.click(await screen.findByRole('button', { name: 'Setup guide' }))
    first.unmount()

    const second = await renderOverview()
    expect(
      await screen.findByRole('button', { name: 'Setup guide' })
    ).toHaveAttribute('aria-expanded', 'true')
    await user.click(screen.getByRole('button', { name: 'Hide setup guide' }))
    second.unmount()

    await renderOverview()
    expect(
      await screen.findByRole('button', { name: 'Setup guide' })
    ).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Setup guide complete')).not.toBeInTheDocument()
  })

  it('keeps the existing progress banner when an incomplete guide is manually collapsed', async () => {
    const user = userEvent.setup()
    useAuthStore
      .getState()
      .auth.setUser({ id: 1, username: 'new-user', role: 1 })
    await renderOverview()

    await user.click(
      await screen.findByRole('button', { name: 'Hide setup guide' })
    )
    expect(screen.getByText('Setup progress: 1/3')).toBeVisible()
    expect(
      screen.getByText('Setup guide is collapsed. Expand it anytime.')
    ).toBeVisible()
    expect(screen.getByRole('link', { name: 'API Keys' })).toBeVisible()
    expect(
      screen.queryByRole('button', { name: 'Setup guide' })
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show setup guide' }))
    expect(
      screen.getByRole('button', { name: 'Hide setup guide' })
    ).toBeVisible()
  })

  it('removes the collapsed progress banner when the remaining setup step completes', async () => {
    useAuthStore.getState().auth.setUser({
      id: 1,
      username: 'dashboard-user',
      role: 1,
      quota: 1000000,
    })
    window.localStorage.setItem(storageKey, 'collapsed')
    await renderOverview()
    expect(await screen.findByText('Setup progress: 2/3')).toBeVisible()

    act(() => {
      useAuthStore.getState().auth.setUser({
        id: 1,
        username: 'dashboard-user',
        role: 1,
        quota: 1000000,
        request_count: 1,
      })
    })
    expect(
      await screen.findByRole('button', { name: 'Setup guide' })
    ).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText(/Setup progress:/)).not.toBeInTheDocument()
  })

  it('does not show a completed setup entry when the key lookup fails', async () => {
    keyLookupError = new Error('Key lookup unavailable')
    await renderOverview()

    expect(
      await screen.findByRole('button', { name: 'Hide setup guide' })
    ).toBeVisible()
    expect(
      screen.queryByRole('button', { name: 'Setup guide' })
    ).not.toBeInTheDocument()
  })
})

describe('overview usage activity', () => {
  it('uses the log window and groups requests and costs by day and model', async () => {
    maxLogDays = 2
    const today = dayjs().startOf('day')
    const yesterday = today.subtract(1, 'day')
    activityRows = [
      {
        created_at: yesterday.unix(),
        model_name: 'seedance',
        count: 2,
        quota: 500000,
      },
      {
        created_at: today.unix(),
        model_name: 'gpt-4o-mini',
        count: 4,
        quota: 500000,
      },
      {
        created_at: today.unix(),
        model_name: 'seedance',
        count: 3,
        quota: 1000000,
      },
    ]
    await renderOverview()

    expect(
      await screen.findByRole('row', { name: 'seedance 5 $3' })
    ).toBeVisible()
    expect(screen.getAllByRole('row')[2]).toHaveTextContent('gpt-4o-mini')
    const requests = screen.getByRole('region', { name: 'Requests' })
    const days = requests.querySelectorAll('li')
    expect(days).toHaveLength(2)
    expect(days[0]).toHaveTextContent(/· 2/)
    expect(days[1]).toHaveTextContent(/· 7/)
    expect(vi.mocked(api.get)).toHaveBeenCalledWith('/api/data/self', {
      params: {
        start_timestamp: yesterday.unix(),
        end_timestamp: today.endOf('day').unix(),
      },
    })
  })

  it('lets the user retry a failed activity request', async () => {
    activityLookupFails = true
    await renderOverview()

    const retry = await screen.findByRole('button', { name: 'Retry' })
    expect(screen.getByText('Unable to load usage')).toBeVisible()
    activityLookupFails = false
    await userEvent.setup().click(retry)
    expect(await screen.findByText('No recent usage')).toBeVisible()
  })
})
