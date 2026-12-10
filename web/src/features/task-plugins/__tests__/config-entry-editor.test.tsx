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
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'

import { ConfigEntryEditor } from '../config-console/config-entry-editor'
import type { ConfigTable } from '../config-console/config-types'

const { listTaskModelCatalogChannels, fetchTaskModelCatalog } = vi.hoisted(
  () => ({
    listTaskModelCatalogChannels: vi.fn(),
    fetchTaskModelCatalog: vi.fn(),
  })
)

vi.mock('../api', () => ({
  listTaskModelCatalogChannels,
  fetchTaskModelCatalog,
}))

const g7Videos: ConfigTable = {
  id: 'videos',
  kind: 'videoModels',
  retire: true,
  rows: {
    'template-video': { routes: ['template-route'], min: 5 },
    'alternate-video': { routes: ['alternate-route'], min: 8 },
  },
  changed: [],
}

function renderEditor(
  table = g7Videos,
  pluginKey = 'g7zy',
  routeOptions: string[] = []
) {
  const client = new QueryClient()
  const onStage = vi.fn()
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={client}>
      <ConfigEntryEditor
        table={table}
        rows={table.rows}
        pluginKey={pluginKey}
        routeOptions={routeOptions}
        onClose={() => {}}
        onStage={onStage}
      />
    </QueryClientProvider>
  )
  return { user, onStage }
}

beforeEach(() => {
  listTaskModelCatalogChannels
    .mockReset()
    .mockResolvedValue([{ id: 1, name: 'G7' }])
  fetchTaskModelCatalog
    .mockReset()
    .mockResolvedValue(['jw-happywan', 'namespaced/vendor-model'])
})

test('fetches a catalog and stages a manual alias with an independently chosen upstream ID', async () => {
  const { user, onStage } = renderEditor()
  await user.type(screen.getByLabelText('Public model ID'), 'happywan-custom')
  await screen.findByDisplayValue('G7 (#1)')
  await user.click(
    screen.getByRole('button', { name: 'Fetch upstream models' })
  )
  await screen.findByText(
    'Upstream models loaded. Search in the ID fields or enter your own.'
  )
  expect(fetchTaskModelCatalog).toHaveBeenCalledWith(
    'g7zy',
    '1',
    expect.any(AbortSignal)
  )
  const upstream = screen.getByLabelText('Upstream model IDs')
  await user.click(upstream)
  await user.type(upstream, 'happy')
  await user.click(await screen.findByRole('option', { name: 'jw-happywan' }))
  expect(screen.getByLabelText('Public model ID')).toHaveValue(
    'happywan-custom'
  )
  await user.click(screen.getByRole('button', { name: 'Save to draft' }))
  expect(onStage).toHaveBeenCalledWith([
    {
      table: 'videos',
      id: 'happywan-custom',
      value: { routes: ['jw-happywan'], min: 5 },
    },
  ])
})

test('selects a namespaced public ID without replacing a custom upstream ID and keeps both through a template change', async () => {
  const { user, onStage } = renderEditor()
  const upstream = screen.getByLabelText('Upstream model IDs')
  await user.type(upstream, 'other/custom{Enter}')
  await screen.findByDisplayValue('G7 (#1)')
  await user.click(
    screen.getByRole('button', { name: 'Fetch upstream models' })
  )
  const modelID = await screen.findByRole('combobox', {
    name: 'Public model ID',
  })
  await user.click(modelID)
  await user.type(modelID, 'namespaced')
  await user.click(
    await screen.findByRole('option', { name: 'namespaced/vendor-model' })
  )
  const template = screen.getByRole('combobox', { name: 'Capability profile' })
  await user.click(template)
  await user.click(
    await screen.findByRole('option', { name: 'alternate-video' })
  )
  await user.click(screen.getByRole('button', { name: 'Save to draft' }))
  expect(onStage).toHaveBeenCalledWith([
    {
      table: 'videos',
      id: 'namespaced/vendor-model',
      value: { routes: ['other/custom'], min: 8 },
    },
  ])
})

test('keeps manual entry available when a channel has no catalog', async () => {
  fetchTaskModelCatalog.mockRejectedValue(
    new Error('This channel does not expose a compatible model catalog')
  )
  const { user, onStage } = renderEditor()
  await screen.findByDisplayValue('G7 (#1)')
  await user.click(
    screen.getByRole('button', { name: 'Fetch upstream models' })
  )
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'This channel does not expose a compatible model catalog'
  )
  await user.type(screen.getByLabelText('Public model ID'), 'public-name')
  await user.type(
    screen.getByLabelText('Upstream model IDs'),
    'manual-route{Enter}'
  )
  await user.click(screen.getByRole('button', { name: 'Save to draft' }))
  expect(onStage).toHaveBeenCalledWith([
    {
      table: 'videos',
      id: 'public-name',
      value: { routes: ['manual-route'], min: 5 },
    },
  ])
})

test('switches to the selected channel and stages a single upstream ID for an image model', async () => {
  listTaskModelCatalogChannels.mockResolvedValue([
    { id: 1, name: 'MJAPI A' },
    { id: 2, name: 'MJAPI B' },
  ])
  fetchTaskModelCatalog
    .mockResolvedValueOnce(['image-from-a'])
    .mockResolvedValueOnce(['image-from-b'])
  const { user, onStage } = renderEditor(
    {
      id: 'images',
      kind: 'imageModels',
      retire: true,
      changed: [],
      rows: { template: { wire: 'template-wire', price: 0.02 } },
    },
    'mjapi'
  )
  const channel = screen.getByRole('combobox', {
    name: 'Upstream model catalog',
  })
  const fetch = screen.getByRole('button', { name: 'Fetch upstream models' })
  const chooseChannel = async (name: string) => {
    await user.click(channel)
    await user.type(channel, name)
    await user.click(
      await screen.findByRole('option', { name: new RegExp(name) })
    )
    await user.click(fetch)
    await screen.findByRole('status')
  }

  await screen.findByPlaceholderText('Choose an upstream channel')
  await user.type(screen.getByLabelText('Public model ID'), 'custom-image')
  await chooseChannel('MJAPI A')
  await chooseChannel('MJAPI B')
  await user.click(screen.getByRole('combobox', { name: 'Upstream model ID' }))
  expect(screen.queryByRole('option', { name: 'image-from-a' })).toBeNull()
  await user.click(await screen.findByRole('option', { name: 'image-from-b' }))
  await user.click(screen.getByRole('button', { name: 'Save to draft' }))
  expect(fetchTaskModelCatalog).toHaveBeenLastCalledWith(
    'mjapi',
    '2',
    expect.any(AbortSignal)
  )
  expect(onStage).toHaveBeenCalledWith([
    {
      table: 'images',
      id: 'custom-image',
      value: { wire: 'image-from-b', price: 0.02 },
    },
  ])
})

test('keeps LecAPI pool options scoped to the configured routes', async () => {
  const table: ConfigTable = {
    id: 'magiPools',
    kind: 'videoPools',
    retire: true,
    changed: [],
    rows: { 'template-pool': { wires: ['lec-first'] } },
  }
  const { user } = renderEditor(table, 'lecapi', ['lec-first', 'lec-second'])
  expect(
    screen.queryByRole('button', { name: 'Fetch upstream models' })
  ).toBeNull()
  await user.click(screen.getByRole('tab', { name: 'Upstream routes' }))
  const routes = await screen.findByRole('combobox', {
    name: /^Upstream routes/,
  })
  await user.click(routes)
  expect(
    await screen.findByRole('option', { name: 'lec-second' })
  ).toBeInTheDocument()
  expect(listTaskModelCatalogChannels).not.toHaveBeenCalled()
})
