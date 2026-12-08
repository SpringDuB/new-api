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
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth-store'

import { usageLogSchema } from '../../data/schema'
import type { LogCategory, TaskLog } from '../../types'
import { UsageLogsProvider, useUsageLogsContext } from '../usage-logs-provider'
import { UsageLogsTable } from '../usage-logs-table'

async function renderActivity(
  options: {
    mobile?: boolean
    category?: LogCategory
    admin?: boolean
    maxRangeDays?: number
    search?: string
    catalogIcon?: boolean
    liveTaskStatus?: () => TaskLog['status'] | undefined
  } = {}
) {
  const category = options.category ?? 'common'
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  const originalMatchMedia = window.matchMedia
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    ...originalMatchMedia(query),
    matches: query === '(max-width: 640px)' && !!options.mobile,
  }))
  useAuthStore.getState().auth.setUser({
    id: 1,
    username: 'viewer',
    role: options.admin ? 10 : 1,
  })
  const commonLog = usageLogSchema.parse({
    id: 1,
    user_id: 7,
    created_at: 1788840000,
    type: 2,
    content: '',
    model_name: 'story-model',
    username: 'studio-owner',
    token_name: 'production-key',
    channel: 42,
    channel_name: 'private-channel',
    group: 'premium',
    quota: 5000,
    other: '{}',
  })
  const task: TaskLog = {
    id: 2,
    user_id: 7,
    username: 'studio-owner',
    platform: 'video',
    task_id: 'story-task',
    action: 'video_generation',
    channel_id: 42,
    group: 'premium',
    quota: 5000,
    submit_time: 1788840000,
    finish_time: 1788840020,
    status: 'SUCCESS',
    properties: { origin_model_name: 'story-model' },
    image_artifacts_available: true,
  }
  vi.spyOn(api, 'get').mockImplementation(async (url) => {
    if (url === '/api/pricing') {
      return {
        data: {
          success: true,
          data: options.catalogIcon
            ? [
                {
                  model_name: 'story-model',
                  icon: 'Doubao.Color',
                  vendor_id: 1,
                },
              ]
            : [],
          vendors: [{ id: 1, name: 'Doubao' }],
        },
      }
    }
    let data: unknown = { quota: 0, rpm: 0, tpm: 0 }
    if (/^\/api\/(log|task|image-log)(\/self)?\?/.test(url)) {
      const status = options.liveTaskStatus
        ? options.liveTaskStatus()
        : task.status
      const items = []
      if (category === 'common') items.push(commonLog)
      else if (status) items.push({ ...task, status })
      data = {
        items,
        total: items.length,
        page: 1,
        page_size: 100,
      }
    } else if (url === '/api/status') {
      data = { log_max_range_days: options.maxRangeDays ?? 365 }
    } else if (url === '/api/subscription/self') {
      data = { subscriptions: [] }
    } else if (
      url === '/api/subscription/admin/plans' ||
      url === '/api/group/'
    ) {
      data = []
    } else if (url === '/api/user/self/groups') {
      data = { premium: { desc: '', ratio: 1 } }
    } else if (url.includes('/client-request')) {
      data = { recorded: false, snapshot: null }
    } else if (url.includes('/response')) {
      data = { recorded: false, snapshot: null }
    }
    return { data: { success: true, data } }
  })
  const root = createRootRoute()
  const auth = createRoute({ getParentRoute: () => root, id: '_authenticated' })
  const logs = createRoute({
    getParentRoute: () => auth,
    path: '/usage-logs/$section',
    component: function ActivityFixture() {
      const context = useUsageLogsContext()
      return (
        <>
          <button type='button' onClick={() => context.setViewScope('self')}>
            Only my activity
          </button>
          <button
            type='button'
            onClick={() => context.setSensitiveVisible(false)}
          >
            Hide private details
          </button>
          <UsageLogsTable logCategory={category} />
        </>
      )
    },
    validateSearch: (search: Record<string, unknown>) => search,
  })
  const router = createRouter({
    routeTree: root.addChildren([auth.addChildren([logs])]),
    history: createMemoryHistory({
      initialEntries: [`/usage-logs/${category}${options.search ?? ''}`],
    }),
  })
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false } },
        })
      }
    >
      <UsageLogsProvider>
        <RouterProvider router={router} />
      </UsageLogsProvider>
    </QueryClientProvider>
  )
  await screen.findByText(
    options.liveTaskStatus ? 'No Logs Found' : 'story-model'
  )
  return router
}

afterEach(() => {
  vi.useRealTimers()
  focusManager.setFocused(undefined)
  vi.restoreAllMocks()
  useAuthStore.setState(useAuthStore.getInitialState(), true)
  localStorage.clear()
})

it.each([false, true])(
  'defaults to one table row per usage record and opens full details on mobile=%s',
  async (mobile) => {
    await renderActivity({ mobile })
    const record = screen.getByRole('row', { name: /story-model/ })
    expect(within(record).getByText('$0.01')).toBeVisible()
    expect(screen.getAllByRole('row')).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Table view' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await userEvent.click(
      within(record).getByTitle('Click to view full details')
    )
    expect(
      await screen.findByRole('dialog', { name: /Log Details/ })
    ).toBeVisible()
  }
)

it.each(['common', 'task', 'drawing'] as const)(
  'shows the catalog icon for a model alias in %s logs',
  async (category) => {
    await renderActivity({ category, catalogIcon: true })
    expect(await screen.findByLabelText('Doubao')).toBeVisible()
  }
)

it.each(['common', 'task', 'drawing'] as const)(
  'applies a date preset immediately and can return to the rolling range in %s logs',
  async (category) => {
    const router = await renderActivity({ category, search: '?pageSize=20' })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /Past 15 days/ }))
    await user.click(screen.getByRole('button', { name: 'Today' }))
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({
        startTime: expect.any(Number),
        endTime: expect.any(Number),
        pageSize: 20,
      })
    )
    await user.click(screen.getByRole('button', { name: /^\d{4}-\d{2}/ }))
    await user.click(screen.getByRole('button', { name: 'Past 15 days' }))
    await waitFor(() =>
      expect(router.state.location.search).not.toHaveProperty('startTime')
    )
    expect(router.state.location.search).not.toHaveProperty('endTime')
    expect(router.state.location.search).toHaveProperty('pageSize', 20)
  }
)

it('masks administrator task amounts and removes privileged fields after switching to personal scope', async () => {
  await renderActivity({ category: 'task', admin: true })
  const record = screen.getByRole('row', { name: /story-task/ })
  expect(within(record).getByText('studio-owner')).toBeVisible()
  expect(within(record).getByText('$0.01')).toBeVisible()
  await userEvent.click(
    screen.getByRole('button', { name: 'Hide private details' })
  )
  expect(within(record).queryByText('studio-owner')).not.toBeInTheDocument()
  expect(within(record).queryByText('$0.01')).not.toBeInTheDocument()
  await userEvent.click(
    screen.getByRole('button', { name: 'Only my activity' })
  )
  await screen.findByRole('row', { name: /story-task/ })
  for (const name of ['User', 'Channel', 'Cost']) {
    expect(screen.queryByRole('columnheader', { name })).not.toBeInTheDocument()
  }
})

it('keeps applied URL filters and unapplied model input when switching to the detailed table', async () => {
  const router = await renderActivity({ search: '?group=premium' })
  await userEvent.type(screen.getByPlaceholderText('Model Name'), 'draft-model')
  await userEvent.click(screen.getByRole('button', { name: 'Card view' }))
  expect(screen.getByRole('article', { name: 'Activity record' })).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Table view' }))
  expect(screen.getByRole('table')).toBeVisible()
  expect(screen.getByPlaceholderText('Model Name')).toHaveValue('draft-model')
  expect(router.state.location.search).toMatchObject({ group: 'premium' })
  expect(router.state.location.search).not.toHaveProperty('model')
  await userEvent.click(screen.getByRole('button', { name: 'Search' }))
  await waitFor(() =>
    expect(router.state.location.search).toMatchObject({
      group: 'premium',
      model: 'draft-model',
      page: 1,
    })
  )
  expect(router.state.location.search).not.toHaveProperty('startTime')
  expect(router.state.location.search).not.toHaveProperty('endTime')
})

it('keeps secondary filters collapsed until requested and preserves drafts across collapse', async () => {
  const router = await renderActivity()
  expect(
    screen.queryByRole('combobox', { name: 'Group' })
  ).not.toBeInTheDocument()
  const toggle = screen.getByRole('button', { name: /^More filters/ })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await userEvent.click(toggle)
  await userEvent.type(screen.getByPlaceholderText('Token Name'), 'draft-key')
  await userEvent.click(toggle)
  expect(screen.queryByPlaceholderText('Token Name')).not.toBeInTheDocument()
  await userEvent.click(toggle)
  expect(screen.getByPlaceholderText('Token Name')).toHaveValue('draft-key')
  expect(router.state.location.search).not.toHaveProperty('token')
  await userEvent.click(screen.getByRole('button', { name: 'Reset' }))
  await waitFor(() =>
    expect(screen.getByPlaceholderText('Token Name')).toHaveValue('')
  )
})

it.each([
  { category: 'task', mobile: false },
  { category: 'task', mobile: true },
  { category: 'drawing', mobile: true },
] as const)(
  'keeps $category actions in a row even with a saved card view on mobile=$mobile',
  async ({ category, mobile }) => {
    localStorage.setItem(`usage-logs:${category}:self:view-mode`, 'card')
    await renderActivity({ mobile, category })
    expect(screen.queryByRole('article')).not.toBeInTheDocument()
    if (category === 'drawing') {
      expect(
        screen.getByRole('columnheader', { name: 'Request type' })
      ).toBeVisible()
    }
    const record = screen.getByRole('row', { name: /story-task/ })
    expect(within(record).getByText('story-task')).toBeVisible()
    expect(
      within(record).getByRole('button', { name: 'Artifacts' })
    ).toBeVisible()
    expect(within(record).queryByText('studio-owner')).not.toBeInTheDocument()
    expect(within(record).queryByText('$0.01')).not.toBeInTheDocument()
    await userEvent.click(
      within(record).getByRole('button', { name: 'View details' })
    )
    const dialog = await screen.findByRole('dialog', { name: /Task Details/ })
    expect(within(dialog).queryByText('Admin Only')).not.toBeInTheDocument()
  }
)

it.each([
  { category: 'common', endpoint: '/api/log/self' },
  { category: 'task', endpoint: '/api/task/self' },
  { category: 'drawing', endpoint: '/api/image-log/self' },
] as const)(
  'loads the last 15 days by default in $category logs',
  async ({ category, endpoint }) => {
    vi.setSystemTime(new Date('2026-12-07T12:00:00Z'))
    await renderActivity({ category })

    const requests = vi.mocked(api.get).mock.calls.map(([url]) => url)
    for (const path of category === 'common'
      ? [endpoint, '/api/log/self/stat']
      : [endpoint]) {
      const request = requests.find((url) => url.startsWith(`${path}?`))
      expect(request).toBeDefined()
      const filters = new URL(request ?? '', 'http://localhost').searchParams
      expect(filters.get('start_timestamp')).toBe('1795348800')
      expect(filters.get('end_timestamp')).toBe('1796644800')
    }
  }
)

it('uses the server limit for personal usage logs when it is under 15 days', async () => {
  vi.setSystemTime(new Date('2026-12-07T12:00:00Z'))
  await renderActivity({ maxRangeDays: 7 })
  const requests = vi.mocked(api.get).mock.calls.map(([url]) => url)
  for (const path of ['/api/log/self', '/api/log/self/stat']) {
    const matching = requests.filter((url) => url.startsWith(`${path}?`))
    expect(matching).toHaveLength(1)
    const filters = new URL(matching[0], 'http://localhost').searchParams
    expect(filters.get('start_timestamp')).toBe('1796040000')
    expect(filters.get('end_timestamp')).toBe('1796644800')
  }
})

it('resets an explicit date-only filter back to the moving default', async () => {
  const router = await renderActivity({
    category: 'task',
    search: '?startTime=1796054400000&endTime=1796659199999',
  })
  const request = vi
    .mocked(api.get)
    .mock.calls.find(([url]) => url.startsWith('/api/task/self?'))?.[0]
  expect(request).toBeDefined()
  const filters = new URL(request ?? '', 'http://localhost').searchParams
  expect(filters.get('start_timestamp')).toBe('1796054400')
  expect(filters.get('end_timestamp')).toBe('1796659199')

  await userEvent.click(screen.getByRole('button', { name: 'Reset' }))
  await waitFor(() => {
    expect(router.state.location.search).not.toHaveProperty('startTime')
    expect(router.state.location.search).not.toHaveProperty('endTime')
  })
})

it('discovers a new submission on an empty task log and updates its failure status', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  focusManager.setFocused(true)
  let status: TaskLog['status'] | undefined
  await renderActivity({ category: 'task', liveTaskStatus: () => status })

  status = 'SUBMITTING'
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000)
  })
  const record = await screen.findByRole('row', { name: /Submitting/ })
  expect(within(record).getByText('Submitting')).toBeVisible()

  status = 'SUBMIT_FAILED'
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000)
  })
  const failed = await screen.findByText('Task submission failed')
  expect(record).toContainElement(failed)
  expect(within(record).queryByText('Submitting')).not.toBeInTheDocument()
})
