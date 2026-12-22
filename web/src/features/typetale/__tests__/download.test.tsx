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

import { STATUS_QUERY_KEY } from '@/lib/status-query'
import { Route } from '@/routes/typetale'

import release from '../release.json'

it('offers the complete bundle and a copyable installation path to visitors', async () => {
  const user = userEvent.setup()
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  })
  client.setQueryData(STATUS_QUERY_KEY, { canvas_enabled: false })
  const root = createRootRoute()
  const options = {
    ...Route.options,
    id: '/typetale',
    path: '/typetale',
    getParentRoute: () => root,
  }
  const router = createRouter({
    routeTree: root.addChildren([Route.update(options)]),
    history: createMemoryHistory({ initialEntries: ['/typetale'] }),
  })
  await router.load()
  await act(async () => {
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    )
  })

  const header = within(screen.getByRole('banner'))
  expect(
    header.getByRole('link', { name: 'TypeTale plugins' })
  ).toHaveAttribute('aria-current', 'page')
  const page = within(screen.getByRole('main'))
  for (const name of ['Stolas AI Image Plugin', 'Stolas AI Video Plugin']) {
    expect(page.getByRole('heading', { name })).toBeVisible()
  }
  const download = page.getByRole('link', { name: 'Download plugin bundle' })
  expect(download).toHaveAttribute(
    'href',
    `/stolas/typetale/${release.fileName}`
  )
  expect(download).toHaveAttribute('download', release.fileName)
  expect(page.getByRole('link', { name: 'Get an API key' })).toHaveAttribute(
    'href',
    '/keys'
  )
  await user.click(
    page.getByRole('button', { name: 'Copy plugin folder path' })
  )
  expect(await navigator.clipboard.readText()).toBe(
    '_internal\\user_resources\\plugins\\'
  )
})
