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
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { DEFAULT_SYSTEM_NAME } from '@/lib/constants'
import { STATUS_STORAGE_KEY } from '@/lib/status-query'

const html = readFileSync(
  resolve(import.meta.dirname, '../../../index.html'),
  'utf8'
)

function readPageBeforeAppStarts(): Document {
  const page = new DOMParser().parseFromString(html, 'text/html')
  for (const script of page.querySelectorAll('script:not([src]):not([type])')) {
    new Function('document', script.textContent ?? '')(page)
  }
  return page
}

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('initial tab title before the app bundle runs', () => {
  test.each([
    ['New API', DEFAULT_SYSTEM_NAME],
    ['NEWAPI', DEFAULT_SYSTEM_NAME],
    ['NEWAPI Studio', 'NEWAPI Studio'],
  ])('shows %s from cache as %s', (cachedName, expectedTitle) => {
    window.localStorage.setItem(
      STATUS_STORAGE_KEY,
      JSON.stringify({ system_name: cachedName })
    )

    const page = readPageBeforeAppStarts()
    expect(page.title).toBe(expectedTitle)
    expect(page.querySelector('[role="status"] strong')?.textContent).toBe(
      expectedTitle
    )
  })

  test.each([
    ['missing', null],
    ['invalid JSON', '{'],
    ['invalid site name', '{"system_name":42}'],
    ['blank site name', '{"system_name":" "}'],
  ])(
    'uses the site default when the cached status is %s',
    (_, cachedStatus) => {
      if (cachedStatus !== null) {
        window.localStorage.setItem(STATUS_STORAGE_KEY, cachedStatus)
      }

      expect(readPageBeforeAppStarts().title).toBe(DEFAULT_SYSTEM_NAME)
    }
  )

  test('uses the site default when localStorage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Storage unavailable', 'SecurityError')
    })

    expect(readPageBeforeAppStarts().title).toBe(DEFAULT_SYSTEM_NAME)
  })
})
