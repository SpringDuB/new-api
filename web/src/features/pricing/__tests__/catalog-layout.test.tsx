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
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { createAppQueryClient } from '@/lib/query-client'
import { useAuthStore } from '@/stores/auth-store'

import { Pricing } from '..'
import { LoadingSkeleton } from '../components/loading-skeleton'

const refreshCatalog = vi.hoisted(() => vi.fn().mockResolvedValue({}))

vi.mock('@visactor/react-vchart', () => ({ VChart: () => null }))

vi.mock('@/components/layout', () => ({
  PublicLayout: (props: { children: ReactNode }) => props.children,
}))

vi.mock('../hooks/use-pricing-data', () => {
  const models = [
    {
      id: 1,
      model_name: 'seedance-2-5-studio',
      description: 'Create video from a prompt or reference image.',
      square_category: 'video',
      quota_type: 1,
      model_price: 0.4,
      model_ratio: 1,
      completion_ratio: 1,
      enable_groups: ['default', 'premium'],
      vendor_name: 'Studio models',
    },
    {
      id: 2,
      model_name: 'seedance-2-0-fast',
      square_category: 'video',
      quota_type: 1,
      model_price: 0.2,
      model_ratio: 1,
      completion_ratio: 1,
      enable_groups: ['default'],
    },
    {
      id: 3,
      model_name: 'image-2',
      square_category: 'image',
      quota_type: 1,
      model_price: 0.1,
      model_ratio: 1,
      completion_ratio: 1,
      enable_groups: ['default'],
    },
    {
      id: 4,
      model_name: 'studio-chat',
      square_category: 'chat',
      vendor_icon: 'Wan',
      quota_type: 0,
      model_ratio: 1,
      completion_ratio: 1,
      enable_groups: ['default'],
    },
  ]
  return {
    usePricingData: () => ({
      models,
      catalogModels: models,
      vendors: [{ id: 1, name: 'Studio models' }],
      groupRatio: { default: 1, premium: 2 },
      usableGroup: { default: 1, premium: 2 },
      endpointMap: {},
      autoGroups: [],
      isLoading: false,
      refetch: refreshCatalog,
      priceRate: 1,
      usdExchangeRate: 1,
    }),
  }
})

let queryClient: QueryClient

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { models: [] } },
  })
  useAuthStore.getState().auth.setUser(null)
})

afterEach(() => {
  queryClient.clear()
  useAuthStore.getState().auth.setUser(null)
})

function renderCatalog(path = '/pricing/') {
  const root = createRootRoute()
  const route = createRoute({
    getParentRoute: () => root,
    path: '/pricing/',
    component: Pricing,
  })
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
}

describe('model library layout', () => {
  it('keeps the tile grid geometry while loading cards and retains rows for table loading', () => {
    const { rerender } = render(<LoadingSkeleton viewMode='card' />)
    const loading = screen.getByRole('status', { name: 'Loading...' })
    expect(loading).toHaveAttribute('aria-busy', 'true')
    expect(loading.querySelector('.stolas-model-gallery')).not.toBeNull()
    expect(
      loading.querySelector('.stolas-catalog-filter-rail')
    ).toHaveAttribute('aria-hidden', 'true')
    rerender(<LoadingSkeleton viewMode='table' />)
    expect(loading.querySelector('.stolas-model-gallery')).toBeNull()
  })
  it('presents the tile grid beside a permanent filter sidebar with series and groups visible on arrival', async () => {
    renderCatalog()
    expect(
      await screen.findByRole('heading', { name: 'Model library', level: 1 })
    ).toBeVisible()
    expect(screen.getByRole('textbox', { name: 'Search models' })).toBeVisible()
    expect(
      screen.getByRole('navigation', { name: 'Model categories' })
    ).toBeVisible()
    const filters = screen.getByRole('complementary', { name: 'Filter' })
    expect(
      within(filters).getByRole('group', { name: 'Model series' })
    ).toBeVisible()
    expect(within(filters).getByRole('group', { name: 'Groups' })).toBeVisible()
    expect(
      screen.queryByRole('button', { name: /More filters/ })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Manage display' })
    ).not.toBeInTheDocument()
    const directory = screen.getByRole('list', { name: 'Models' })
    expect(directory).toHaveClass('stolas-model-gallery')
    expect(within(directory).getAllByRole('listitem')).toHaveLength(4)
    const model = within(directory).getByRole('article', {
      name: 'seedance-2-5-studio',
    })
    expect(directory.querySelector('.stolas-model-cover-image')).toBeNull()
    expect(within(model).getByText('Videos')).toBeVisible()
    const textModel = within(directory).getByRole('article', {
      name: 'studio-chat',
    })
    expect(
      textModel.querySelector('.stolas-model-card-icon img')
    ).toHaveAttribute('src', expect.stringContaining('wan.png'))
    expect(within(textModel).getByText('Conversations')).toBeVisible()
    expect(
      within(model).getByText('Create video from a prompt or reference image.')
    ).toBeVisible()
    expect(
      within(model).getByRole('group', { name: 'Pricing' })
    ).toHaveTextContent('/ request')
    expect(within(model).getByRole('button', { name: 'Details' })).toBeVisible()
    expect(
      within(model).queryByRole('img', { name: 'Latest active hours' })
    ).not.toBeInTheDocument()
  })

  it('loads one 24-hour summary for the gallery and leaves gaps in the actual activity timeline', async () => {
    const hour = 1_800_000_000
    vi.mocked(api.get).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          window_end: hour + 30,
          models: [
            {
              model_name: 'seedance-2-5-studio',
              request_count: 3,
              success_rate: 0,
              avg_latency_ms: 28230,
              recent_success_series: [
                { ts: hour - 25 * 3600, success_rate: 100 },
                { ts: hour - 2 * 3600, success_rate: 0 },
                { ts: hour, success_rate: 0 },
              ],
            },
          ],
        },
      },
    })
    renderCatalog()
    const card = within(
      await screen.findByRole('article', { name: 'seedance-2-5-studio' })
    )
    expect(await card.findByText('0.00%')).toBeVisible()
    expect(card.queryByText('Requests')).not.toBeInTheDocument()
    expect(card.queryByText('3')).not.toBeInTheDocument()
    expect(card.getByText('28.23s')).toBeVisible()
    const history = card.getByRole('img', {
      name: '2 of 24 hours have recorded requests',
    })
    expect(history.children).toHaveLength(24)
    expect(history.children[21]).toHaveAttribute('data-observed', 'true')
    expect(history.children[22]).toHaveAttribute('data-observed', 'false')
    expect(history.children[23]).toHaveAttribute('data-observed', 'true')
    expect(screen.getAllByText('No recorded requests')).toHaveLength(3)
    expect(api.get).toHaveBeenCalledOnce()
    expect(api.get).toHaveBeenCalledWith(
      '/api/perf-metrics/summary',
      expect.objectContaining({ params: { hours: 24, view: 'catalog' } })
    )
    const user = userEvent.setup()
    const info = card.getByRole('button', { name: 'About these metrics' })
    info.focus()
    await user.keyboard('{Enter}')
    expect(
      await screen.findByRole('dialog', { name: 'About these metrics' })
    ).toHaveTextContent('Success rate excludes business rejections')
    expect(info).toHaveAttribute('aria-expanded', 'true')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(info).toHaveAttribute('aria-expanded', 'false'))
  })

  it('shows one combined series with status-only hours and no calculation popover', async () => {
    const hour = 1_800_000_000
    vi.mocked(api.get).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          window_end: hour + 60,
          models: [
            {
              model_name: 'seedance-2-5-studio',
              supplemented: true,
              success_rate: 82.5,
              avg_latency_ms: 4000,
              recent_success_series: [
                { ts: hour - 7200, status: 'degraded', success_rate: null },
                {
                  ts: hour - 3600,
                  status: 'healthy',
                  success_rate: 90,
                  avg_latency_ms: 6000,
                },
                { ts: hour, success_rate: 75, avg_latency_ms: 2000 },
              ],
            },
          ],
        },
      },
    })
    renderCatalog()
    const card = within(
      await screen.findByRole('article', { name: 'seedance-2-5-studio' })
    )
    expect(await card.findByText('82.50%')).toBeVisible()
    expect(card.getByText('4.00s')).toBeVisible()
    expect(card.getAllByText('Success rate')).toHaveLength(1)
    expect(card.queryByText('Requests')).toBeNull()
    const history = card.getByRole('img', {
      name: '3 of 24 hours have recorded requests',
    })
    expect(history.children[21].getAttribute('title')).toMatch(/Warning$/)
    expect(history.children[22].getAttribute('title')).toMatch(
      /Healthy · 90.00% · 6.00s$/
    )
    expect(history.children[23].getAttribute('title')).toMatch(
      /75.00% · 2.00s$/
    )
    expect(
      card.queryByRole('button', { name: 'About these metrics' })
    ).not.toBeInTheDocument()
  })

  it('distinguishes failed refreshes from empty traffic and retries from the toolbar', async () => {
    vi.mocked(api.get).mockResolvedValueOnce({
      data: { success: false, message: 'Unavailable' },
    })
    renderCatalog()
    const model = within(
      await screen.findByRole('article', { name: 'image-2' })
    )
    expect(await model.findByText('Refresh failed')).toBeVisible()
    expect(model.queryByText('No recorded requests')).toBeNull()
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: /^Refresh · Performance/ }))
    expect(await model.findByText('No recorded requests')).toBeVisible()
    expect(model.queryByText(/%/)).toBeNull()
    expect(api.get).toHaveBeenCalledTimes(2)
  })

  it('keeps the gallery open without a global notification when the metrics endpoint returns 500', async () => {
    const redirect = vi.fn()
    const notify = vi.spyOn(toast, 'error').mockReturnValue('metrics-error')
    queryClient = createAppQueryClient(redirect)
    vi.mocked(api.get).mockRejectedValueOnce({ response: { status: 500 } })
    renderCatalog()
    const card = within(await screen.findByRole('article', { name: 'image-2' }))
    expect(await card.findByText('Refresh failed')).toBeVisible()
    expect(redirect).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
    expect(card.getByRole('button', { name: 'Details' })).toBeEnabled()
  })

  it('skips the activity request for table view', async () => {
    renderCatalog('/pricing/?view=table')
    expect(await screen.findByRole('table')).toBeVisible()
    expect(api.get).not.toHaveBeenCalled()
  })

  it('filters from the always-open sidebar and resets the group without clearing the model category', async () => {
    renderCatalog('/pricing/?category=video')
    const user = userEvent.setup()
    const filters = await screen.findByRole('complementary', { name: 'Filter' })
    await user.click(
      within(screen.getByRole('group', { name: 'Groups' })).getByRole(
        'button',
        { name: 'premium' }
      )
    )
    expect(
      within(screen.getByRole('list', { name: 'Models' })).getAllByRole(
        'article'
      )
    ).toHaveLength(1)
    await user.keyboard('{Escape}')
    expect(within(filters).getByRole('group', { name: 'Groups' })).toBeVisible()
    expect(
      within(filters).getByRole('button', { name: 'premium' })
    ).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    expect(
      screen.getByRole('button', { name: /^Videos\s*2$/ })
    ).toHaveAttribute('aria-pressed', 'true')
    expect(
      within(screen.getByRole('list', { name: 'Models' })).getAllByRole(
        'article'
      )
    ).toHaveLength(2)
  })

  it('lets keyboard category navigation and search recover from an empty directory', async () => {
    renderCatalog()
    const user = userEvent.setup()
    const images = await screen.findByRole('button', { name: /^Images\s*1$/ })
    images.focus()
    await user.keyboard('{Enter}')
    expect(images).toHaveAttribute('aria-pressed', 'true')
    expect(
      within(screen.getByRole('list', { name: 'Models' })).getAllByRole(
        'article'
      )
    ).toHaveLength(1)
    await user.type(
      screen.getByRole('textbox', { name: 'Search models' }),
      'unavailable-model'
    )
    expect(
      await screen.findByRole('heading', { name: 'No models found' })
    ).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Clear search' }))
    await waitFor(() =>
      expect(screen.getByRole('article', { name: 'image-2' })).toBeVisible()
    )
    expect(images).toHaveAttribute('aria-pressed', 'true')
  })

  it('preserves group and URL display choices when switching layouts', async () => {
    renderCatalog(
      '/pricing/?category=video&group=premium&tokenUnit=K&rechargePrice=true'
    )
    const user = userEvent.setup()
    expect(
      await screen.findByRole('button', { name: 'premium' })
    ).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'Display' }))
    expect(screen.getByRole('radio', { name: 'Recharge' })).toBeChecked()
    expect(screen.getByRole('radio', { name: '/1K' })).toBeChecked()
    await user.click(screen.getByRole('radio', { name: 'Table view' }))
    await user.keyboard('{Escape}')
    expect(await screen.findByRole('table')).toBeVisible()
    expect(screen.getByRole('button', { name: 'premium' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await user.click(screen.getByRole('button', { name: 'Display' }))
    expect(screen.getByRole('radio', { name: 'Table view' })).toBeChecked()
    expect(screen.getByRole('radio', { name: '/1K' })).toBeChecked()
  })

  it('refreshes endpoint and price metadata when opening a model detail', async () => {
    renderCatalog()
    const user = userEvent.setup()
    const model = await screen.findByRole('article', {
      name: 'seedance-2-5-studio',
    })
    await user.click(within(model).getByRole('button', { name: 'Details' }))
    expect(refreshCatalog).toHaveBeenCalledOnce()
    expect(
      screen.getByRole('dialog', { name: 'seedance-2-5-studio' })
    ).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    )
  })

  it('retains display management access for an administrator in the new heading', async () => {
    useAuthStore.getState().auth.setUser({ id: 1, username: 'admin', role: 10 })
    renderCatalog()
    expect(
      await screen.findByRole('button', { name: 'Manage display' })
    ).toBeVisible()
  })
})
