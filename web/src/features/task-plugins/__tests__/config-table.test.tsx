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
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'

import { ConfigTableView } from '../config-console/config-table'
import type { ConfigTable } from '../config-console/config-types'

test('finds the source Seedance pool by its published price tier ID', async () => {
  const stableId = 'sd25-720p-per-video-5.5'
  const flashId = 'sd25-flash-720p-per-video-4'
  const table: ConfigTable = {
    id: 'seedancePools',
    kind: 'videoPools',
    retire: true,
    changed: [],
    rows: {
      'seedance-2-5-per-request': { retailSeries: ['sd25', 'Seedance 2.5'] },
      'seedance-2-5-flash-per-request': {
        retailSeries: ['sd25-flash', 'Seedance 2.5 Flash'],
      },
    },
  }
  const user = userEvent.setup()
  render(
    <ConfigTableView
      table={table}
      rows={table.rows}
      publishedModelIds={[stableId, flashId]}
      edits={[]}
      onCreate={() => {}}
      onEdit={() => {}}
      onStage={() => {}}
      onUndo={() => {}}
    />
  )

  const stablePool = screen.getByRole('row', {
    name: /seedance-2-5-per-request/,
  })
  expect(within(stablePool).getByText(stableId)).toBeVisible()
  expect(within(stablePool).queryByText(flashId)).not.toBeInTheDocument()

  const search = screen.getByPlaceholderText('Search models or routes...')
  await user.type(search, flashId)
  expect(screen.queryByText(stableId)).not.toBeInTheDocument()
  expect(
    within(
      screen.getByRole('row', { name: /seedance-2-5-flash-per-request/ })
    ).getByText(flashId)
  ).toBeVisible()

  await user.clear(search)
  await user.type(search, stableId)
  expect(screen.getByText('seedance-2-5-per-request')).toBeVisible()
  expect(screen.queryByText(flashId)).not.toBeInTheDocument()
})
