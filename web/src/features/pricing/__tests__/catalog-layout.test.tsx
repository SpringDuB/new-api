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
import { pricingSearchSchema } from '../lib/pricing-search'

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
    validateSearch: pricingSearchSchema,
    component: Pricing,
  })
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  return { ...view, router }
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

  it('reveals the start of the filtered catalog when the sidebar is used far down the page', async () => {
    renderCatalog()
    const user = userEvent.setup()
    const panel = await screen.findByRole('region', { name: 'Filter' })
    const bounds = vi.spyOn(panel, 'getBoundingClientRect')
    const scroll = vi.spyOn(panel, 'scrollIntoView')
    try {
      bounds.mockReturnValue(new DOMRect(0, -1200, 600, 180))
      await user.click(screen.getByRole('button', { name: /^Seedance 2\.5/ }))
      expect(screen.getByRole('article')).toHaveAccessibleName(
        'seedance-2-5-studio'
      )
      expect(scroll).toHaveBeenCalledWith(
        expect.objectContaining({ block: 'start' })
      )
      scroll.mockClear()
      bounds.mockReturnValue(new DOMRect(0, 240, 600, 180))
      await user.click(screen.getByRole('button', { name: /^Seedance 2\.0/ }))
      expect(screen.getByRole('article')).toHaveAccessibleName(
        'seedance-2-0-fast'
      )
      expect(scroll).not.toHaveBeenCalled()
    } finally {
      bounds.mockRestore()
      scroll.mockRestore()
    }
  })

  it('shows the available category count and drops just the incompatible price comparison on selection', async () => {
    const { router } = renderCatalog(
      '/pricing/?group=default&sort=input-price-low&comparable=true'
    )
    const user = userEvent.setup()
    expect(await screen.findByRole('article')).toHaveAccessibleName(
      'studio-chat'
    )
    const videos = screen.getByRole('button', { name: /^Videos/ })
    expect(videos).toHaveTextContent('2')
    await user.click(videos)
    expect(videos).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getAllByRole('article')).toHaveLength(2)
    expect(router.state.location.search).toMatchObject({
      category: 'video',
      group: 'default',
    })
    expect(router.state.location.search.sort).toBeUndefined()
    expect(router.state.location.search.comparable).toBeUndefined()
  })

  it('keeps category totals consistent and restores the whole search when All is pressed again', async () => {
    const { router } = renderCatalog(
      '/pricing/?search=2&family=series%3ASeedance%202.5&group=default&unit=request&sort=request-price-low&comparable=true'
    )
    const user = userEvent.setup()
    const categories = within(
      await screen.findByRole('navigation', { name: 'Model categories' })
    )
    expect(
      categories.getByRole('button', { name: /^Videos/ })
    ).toHaveTextContent('2')
    expect(
      categories.getByRole('button', { name: /^Images/ })
    ).toHaveTextContent('1')
    const all = categories.getByRole('button', {
      name: /^All\s*3$/,
      pressed: true,
    })
    expect(screen.getByRole('status', { name: 'Models' })).toHaveTextContent(
      '1 of 3 models'
    )
    expect(screen.getByRole('article')).toHaveAccessibleName(
      'seedance-2-5-studio'
    )
    await user.click(all)
    expect(screen.getAllByRole('article')).toHaveLength(3)
    expect(screen.getAllByRole('article')[0]).toHaveAccessibleName('image-2')
    expect(router.state.location.search).toEqual({
      search: '2',
      group: 'default',
      sort: 'request-price-low',
    })
  })

  it('keeps the selected category total separate from series matches and clears only the series on removal', async () => {
    renderCatalog('/pricing/?category=video&family=series%3ASeedance%202.5')
    const user = userEvent.setup()
    const count = await screen.findByRole('status', { name: 'Models' })
    expect(count).toHaveTextContent('1 of 2 models')
    expect(
      screen.getByRole('button', { name: /^Videos\s*2$/, pressed: true })
    ).toBeVisible()
    await user.click(
      screen.getByRole('button', { name: /Remove filter.*Seedance/ })
    )
    expect(count).toHaveTextContent(/^2 models$/)
    expect(screen.getAllByRole('article')).toHaveLength(2)
  })

  it('retains compatible billing and search choices while leaving an incompatible series and unit behind', async () => {
    const { router } = renderCatalog(
      '/pricing/?category=video&family=series%3ASeedance%202.5&unit=request&sort=name-desc&search=2'
    )
    const user = userEvent.setup()
    const images = await screen.findByRole('button', { name: /^Images/ })
    expect(images).toHaveTextContent('1')
    await user.click(images)
    expect(screen.getByRole('article')).toHaveAccessibleName('image-2')
    expect(router.state.location.search.family).toBeUndefined()
    expect(router.state.location.search).toMatchObject({
      unit: 'request',
      search: '2',
      sort: 'name-desc',
    })
    await user.click(screen.getByRole('button', { name: 'Clear search' }))
    await user.click(
      screen.getByRole('button', { name: /^Conversations\s*1$/ })
    )
    expect(screen.getByRole('article')).toHaveAccessibleName('studio-chat')
    expect(router.state.location.search.unit).toBeUndefined()
    expect(router.state.location.search.sort).toBe('name-desc')
  })

  it('switches directly between series, name and recommendation and reverses name order with the keyboard', async () => {
    const { router } = renderCatalog()
    const user = userEvent.setup()
    const sort = within(await screen.findByRole('group', { name: 'Sort' }))
    expect(
      sort.getByRole('button', { name: 'Model series', pressed: true })
    ).toBeVisible()
    const name = sort.getByRole('button', { name: 'Model name' })
    await user.click(name)
    expect(name).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getAllByRole('article')[0]).toHaveAccessibleName('image-2')
    await user.keyboard('{Enter}')
    expect(router.state.location.search.sort).toBe('name-desc')
    expect(screen.getAllByRole('article')[0]).toHaveAccessibleName(
      'studio-chat'
    )
    await user.click(sort.getByRole('button', { name: 'Recommended order' }))
    expect(router.state.location.search.sort).toBe('recommended')
    expect(screen.getAllByRole('article')[0]).toHaveAccessibleName(
      'seedance-2-5-studio'
    )
    await user.click(sort.getByRole('button', { name: 'Model series' }))
    expect(router.state.location.search.sort).toBeUndefined()
  })

  it('synchronizes the model column order with the catalog toolbar in table view', async () => {
    renderCatalog('/pricing/?view=table')
    const user = userEvent.setup()
    const table = within(await screen.findByRole('table'))
    await user.click(screen.getByRole('combobox', { name: '' }))
    await user.click(await screen.findByRole('option', { name: '50' }))
    await user.click(table.getByRole('button', { name: 'Model' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Desc' }))
    expect(screen.getByRole('combobox', { name: '' })).toHaveTextContent('50')
    expect(table.getAllByRole('row')[1]).toHaveTextContent('studio-chat')
    const byName = screen.getByRole('button', {
      name: 'Model name',
      pressed: true,
    })
    expect(byName).toHaveAccessibleDescription('Switch to ascending order')
    await user.click(byName)
    expect(table.getAllByRole('row')[1]).toHaveTextContent('image-2')
  })

  it('removes a series and a linked vendor separately without losing the category or price order', async () => {
    renderCatalog(
      '/pricing/?category=video&family=series%3ASeedance%202.5&vendor=Studio%20models&sort=request-price-low'
    )
    const user = userEvent.setup()
    expect(await screen.findByRole('article')).toHaveAccessibleName(
      'seedance-2-5-studio'
    )
    await user.click(
      screen.getByRole('button', { name: /Remove filter.*Seedance 2\.5/ })
    )
    expect(screen.getByRole('article')).toHaveAccessibleName(
      'seedance-2-5-studio'
    )
    const vendor = screen.getByRole('button', {
      name: /Remove filter.*Studio models/,
    })
    vendor.focus()
    await user.keyboard('{Enter}')
    expect(screen.getAllByRole('article')).toHaveLength(2)
    expect(screen.getAllByRole('article')[0]).toHaveAccessibleName(
      'seedance-2-0-fast'
    )
    expect(
      screen.getByRole('button', { name: 'Price per request', pressed: true })
    ).toBeVisible()
  })

  it('shows how many quotes can be compared and keeps the unpriced model last in either direction', async () => {
    renderCatalog('/pricing/?sort=request-price-high')
    const user = userEvent.setup()
    const cards = await screen.findAllByRole('article')
    expect(cards).toHaveLength(4)
    expect(cards[0]).toHaveAccessibleName('seedance-2-5-studio')
    expect(cards.at(-1)).toHaveAccessibleName('studio-chat')
    expect(screen.getByText('3 comparable prices')).toBeVisible()
    await user.click(
      screen.getByRole('button', { name: 'Switch to ascending order' })
    )
    expect(screen.getAllByRole('article')[0]).toHaveAccessibleName('image-2')
    expect(screen.getAllByRole('article').at(-1)).toHaveAccessibleName(
      'studio-chat'
    )
    await user.click(screen.getByRole('button', { name: /Per-request\s*3/ }))
    expect(screen.queryByText('3 comparable prices')).not.toBeInTheDocument()
  })

  it('filters by the price selected in the sort menu and preserves an explicit opt-out when reversing', async () => {
    const { router } = renderCatalog()
    const user = userEvent.setup()
    const sort = await screen.findByRole('combobox', {
      name: 'Filter and sort by price',
    })
    await user.click(sort)
    const request = screen.getByRole('option', { name: 'Price per request' })
    expect(request).toHaveTextContent('3')
    await user.click(request)
    const only = screen.getByRole('checkbox', {
      name: 'Comparable prices only',
    })
    expect(only).toBeChecked()
    const units = within(screen.getByRole('group', { name: 'Billing unit' }))
    expect(units.getByRole('button', { name: /Per-request/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(screen.getAllByRole('article')).toHaveLength(3)
    expect(screen.getAllByRole('article')[0]).toHaveAccessibleName('image-2')
    expect(router.state.location.search).toMatchObject({
      sort: 'request-price-low',
      comparable: true,
    })
    await user.click(only)
    expect(
      units.getByRole('button', { name: 'All', pressed: true })
    ).toBeVisible()
    const reverse = screen.getByRole('button', {
      name: 'Switch to descending order',
    })
    expect(reverse).toHaveTextContent('Low to high')
    await user.click(reverse)
    expect(reverse).toHaveTextContent('High to low')
    expect(only).not.toBeChecked()
    expect(screen.getAllByRole('article')).toHaveLength(4)
    expect(screen.getAllByRole('article').at(-1)).toHaveAccessibleName(
      'studio-chat'
    )
    await user.click(sort)
    await user.click(screen.getByRole('option', { name: 'Input price' }))
    expect(only).toBeChecked()
    expect(screen.getByRole('article')).toHaveAccessibleName('studio-chat')
    expect(
      units.getByRole('button', { name: /Per-token/, pressed: true })
    ).toBeVisible()
    await user.click(units.getByRole('button', { name: 'All' }))
    expect(screen.getAllByRole('article')).toHaveLength(4)
    expect(only).not.toBeChecked()
  })

  it('places series and group selectors with search on narrow screens and filters the actual results', async () => {
    const media = window.matchMedia
    vi.stubGlobal('matchMedia', (query: string) => ({
      ...media(query),
      matches: query.includes('max-width'),
    }))
    try {
      renderCatalog()
      const user = userEvent.setup()
      const panel = within(
        await screen.findByRole('region', { name: 'Filter' })
      )
      expect(
        panel.getByRole('textbox', { name: 'Search models' })
      ).toBeVisible()
      const series = panel.getByRole('combobox', { name: 'Model series' })
      await user.click(series)
      await user.click(screen.getByRole('option', { name: /Seedance 2\.5/ }))
      expect(screen.getByRole('article')).toHaveAccessibleName(
        'seedance-2-5-studio'
      )
      expect(series).toHaveAttribute('aria-expanded', 'false')
      expect(panel.getByRole('combobox', { name: 'Groups' })).toBeVisible()
      await user.click(panel.getByRole('button', { name: 'Reset' }))
      expect(screen.getAllByRole('article')).toHaveLength(4)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('returns to series order when the new category has no quotes of the selected kind', async () => {
    const { router } = renderCatalog('/pricing/?category=chat')
    const user = userEvent.setup()
    const sort = await screen.findByRole('combobox', {
      name: 'Filter and sort by price',
    })
    await user.click(sort)
    await user.click(screen.getByRole('option', { name: 'Input price' }))
    expect(
      screen.queryByRole('checkbox', { name: 'Comparable prices only' })
    ).toBeNull()
    expect(sort).toHaveTextContent('Input price')
    await user.click(screen.getByRole('button', { name: /^Videos\s*2$/ }))
    expect(
      screen.getByRole('button', { name: 'Model series', pressed: true })
    ).toBeVisible()
    expect(screen.getAllByRole('article')[0]).toHaveAccessibleName(
      'seedance-2-5-studio'
    )
    await waitFor(() =>
      expect(router.state.location.search.sort).toBeUndefined()
    )
    expect(
      screen.getByRole('button', { name: 'Price per request', pressed: false })
    ).toBeVisible()
    expect(sort).not.toBeInTheDocument()
  })

  it('restores the selected series and unit from a link and lets each be cleared independently', async () => {
    const { router, unmount } = renderCatalog('/pricing/?category=video')
    const user = userEvent.setup()
    await user.click(
      await screen.findByRole('button', { name: /^Seedance 2\.5/ })
    )
    await user.click(screen.getByRole('button', { name: /Per-request\s*1/ }))
    const link = router.state.location.href
    unmount()
    renderCatalog(link)
    expect(await screen.findByRole('article')).toHaveAccessibleName(
      'seedance-2-5-studio'
    )
    await user.click(
      screen.getByRole('button', { name: /Remove filter.*Seedance 2\.5/ })
    )
    expect(screen.getAllByRole('article')).toHaveLength(2)
    const units = within(screen.getByRole('group', { name: 'Billing unit' }))
    expect(
      units.getByRole('button', { name: /Per-request\s*2/, pressed: true })
    ).toBeVisible()
    await user.click(units.getByRole('button', { name: 'All' }))
    expect(
      screen.getByRole('button', { name: /^Videos\s*2$/, pressed: true })
    ).toBeVisible()
  })

  it('keeps the price direction and updates the link when switching billing units', async () => {
    const { router } = renderCatalog(
      '/pricing/?sort=input-price-high&unit=token'
    )
    const user = userEvent.setup()
    await user.click(
      await screen.findByRole('button', { name: /Per-request\s*3/ })
    )
    expect(
      screen.getByRole('button', { name: 'Price per request', pressed: true })
    ).toHaveTextContent('High to low')
    expect(router.state.location.search).toMatchObject({
      unit: 'request',
      sort: 'request-price-high',
    })
    expect(
      screen
        .getAllByRole('article')
        .map((card) => within(card).getByRole('heading').textContent)
    ).toEqual(['seedance-2-5-studio', 'seedance-2-0-fast', 'image-2'])
    await user.click(screen.getByRole('button', { name: /Per-token\s*1/ }))
    expect(
      screen.getByRole('combobox', { name: 'Filter and sort by price' })
    ).toHaveTextContent('Input price')
    expect(router.state.location.search).toMatchObject({
      unit: 'token',
      sort: 'input-price-high',
    })
  })

  it('lets the user narrow a mixed price order to comparable quotes and restore it from the link', async () => {
    const { router, unmount } = renderCatalog(
      '/pricing/?sort=request-price-low'
    )
    const user = userEvent.setup()
    const only = await screen.findByRole('checkbox', {
      name: 'Comparable prices only',
    })
    expect(only).not.toBeChecked()
    only.focus()
    await user.keyboard(' ')
    expect(only).toBeChecked()
    expect(screen.getAllByRole('article')).toHaveLength(3)
    expect(screen.queryByRole('article', { name: 'studio-chat' })).toBeNull()
    expect(
      screen.getByRole('button', { name: /^Conversations\s*1$/ })
    ).toBeVisible()
    expect(
      within(screen.getByRole('group', { name: 'Model series' })).getByRole(
        'button',
        { name: /^All\s*3$/, pressed: true }
      )
    ).toBeVisible()
    const link = router.state.location.href
    unmount()
    renderCatalog(link)
    expect(
      await screen.findByRole('checkbox', { name: 'Comparable prices only' })
    ).toBeChecked()
    expect(screen.getAllByRole('article')).toHaveLength(3)
    await user.click(
      screen.getByRole('button', { name: 'Switch to descending order' })
    )
    expect(screen.getAllByRole('article')[0]).toHaveAccessibleName(
      'seedance-2-5-studio'
    )
    await user.click(screen.getByRole('button', { name: 'Model name' }))
    expect(
      screen.queryByRole('checkbox', { name: 'Comparable prices only' })
    ).toBeNull()
    expect(screen.getAllByRole('article')).toHaveLength(4)
  })

  it('keeps a zero-match price filter removable without losing the selected category', async () => {
    renderCatalog(
      '/pricing/?category=chat&sort=request-price-low&comparable=true'
    )
    const user = userEvent.setup()
    const only = await screen.findByRole('checkbox', {
      name: 'Comparable prices only',
    })
    expect(only).toBeChecked()
    expect(
      screen.getByRole('heading', { name: 'No models found' })
    ).toBeVisible()
    await user.click(only)
    expect(screen.getByRole('article')).toHaveAccessibleName('studio-chat')
    expect(
      screen.getByRole('button', { name: 'Model series', pressed: true })
    ).toBeVisible()
    expect(
      screen.getByRole('button', { name: /^Conversations\s*1$/ })
    ).toHaveAttribute('aria-pressed', 'true')
  })

  it('keeps numeric searches usable on direct links and clears a group without clearing the search', async () => {
    renderCatalog('/pricing/?search=2&group=default&sort=name-desc')
    const user = userEvent.setup()
    expect(
      await screen.findByRole('textbox', { name: 'Search models' })
    ).toHaveValue('2')
    await user.click(
      screen.getByRole('button', { name: /Remove filter.*default/ })
    )
    expect(screen.getAllByRole('article')).toHaveLength(3)
    expect(screen.getByRole('textbox', { name: 'Search models' })).toHaveValue(
      '2'
    )
    expect(
      screen.getByRole('button', { name: 'Model name', pressed: true })
    ).toHaveAccessibleDescription('Switch to ascending order')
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

  it('filters by billing unit and sorts only the matching cards in both directions with the keyboard', async () => {
    renderCatalog()
    const user = userEvent.setup()
    const units = within(
      await screen.findByRole('group', { name: 'Billing unit' })
    )
    const perRequest = units.getByRole('button', { name: /Per-request\s*3/ })
    perRequest.focus()
    await user.keyboard('{Enter}')
    expect(perRequest).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getAllByRole('article')).toHaveLength(3)
    expect(screen.queryByRole('article', { name: 'studio-chat' })).toBeNull()
    const sort = screen.getByRole('button', {
      name: 'Price per request',
      pressed: false,
    })
    expect(
      screen.queryByRole('combobox', { name: 'Filter and sort by price' })
    ).toBeNull()
    sort.focus()
    await user.keyboard('{Enter}')
    expect(sort).toHaveAttribute('aria-pressed', 'true')
    expect(sort).toHaveTextContent('Low to high')
    expect(screen.getAllByRole('article')[0]).toHaveAccessibleName('image-2')
    expect(
      screen.queryByRole('checkbox', { name: 'Comparable prices only' })
    ).toBeNull()
    expect(
      units.getByRole('button', { name: /Per-request/, pressed: true })
    ).toBeVisible()
    expect(sort).toHaveFocus()
    expect(sort).toHaveAccessibleDescription('Switch to descending order')
    await user.keyboard(' ')
    expect(screen.getAllByRole('article')[0]).toHaveAccessibleName(
      'seedance-2-5-studio'
    )
    expect(sort).toHaveTextContent('High to low')
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    expect(
      screen.getByRole('button', { name: 'Model series', pressed: true })
    ).toBeVisible()
    expect(screen.getAllByRole('article')).toHaveLength(4)
  })

  it('keeps group, search and unit constraints when changing categories and clears them together on reset', async () => {
    renderCatalog('/pricing/?group=premium&unit=request&search=studio')
    const user = userEvent.setup()
    const videos = await screen.findByRole('button', { name: /^Videos\s*1$/ })
    await user.click(videos)
    expect(screen.getByRole('button', { name: 'premium' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(screen.getByRole('article')).toHaveAccessibleName(
      'seedance-2-5-studio'
    )
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    expect(screen.getByRole('textbox', { name: 'Search models' })).toHaveValue(
      ''
    )
    expect(videos).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getAllByRole('article')).toHaveLength(2)
  })

  it('allows a category with zero matches to recover using clear all', async () => {
    renderCatalog('/pricing/?category=other&unit=request')
    const user = userEvent.setup()
    await user.click(
      await screen.findByRole('button', { name: 'Clear all filters' })
    )
    expect(await screen.findAllByRole('article')).toHaveLength(4)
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
