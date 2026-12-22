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
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useAuthStore } from '@/stores/auth-store'

import { useTopNavLinks } from '../use-top-nav-links'

const { useStatusMock } = vi.hoisted(() => ({ useStatusMock: vi.fn() }))

vi.mock('@/hooks/use-status', () => ({ useStatus: useStatusMock }))

afterEach(() => {
  cleanup()
  useStatusMock.mockReset()
  useAuthStore.getState().auth.reset()
})

describe('TypeTale top navigation', () => {
  it('shows the public download page for existing site configurations', () => {
    useStatusMock.mockReturnValue({
      status: { HeaderNavModules: JSON.stringify({ docs: false }) },
    })
    const { result } = renderHook(() => useTopNavLinks())
    expect(result.current).toContainEqual({
      title: 'TypeTale plugins',
      href: '/typetale',
    })
  })

  it('respects the site setting to hide the plugin link', () => {
    useStatusMock.mockReturnValue({
      status: { HeaderNavModules: JSON.stringify({ typetale: false }) },
    })
    const { result } = renderHook(() => useTopNavLinks())
    expect(result.current.map((link) => link.href)).not.toContain('/typetale')
  })
})

describe('documentation top navigation', () => {
  it.each([
    [undefined, '/docs'],
    ['/docs', '/docs'],
    ['https://stolas.example/docs', 'https://stolas.example/docs'],
    ['https://guide.example.com', 'https://guide.example.com'],
  ])(
    'enabled documentation with address %s renders only the Docs entry',
    (docsLink, expectedHref) => {
      useStatusMock.mockReturnValue({
        status: {
          canvas_enabled: false,
          docs_link: docsLink,
          HeaderNavModules: JSON.stringify({
            home: false,
            console: false,
            pricing: { enabled: false, requireAuth: false },
            typetale: false,
            docs: true,
          }),
        },
      })

      const { result } = renderHook(() => useTopNavLinks())

      expect(result.current).toHaveLength(1)
      expect(result.current[0]).toMatchObject({
        title: 'Docs',
        href: expectedHref,
      })
      expect(Boolean(result.current[0].external)).toBe(Boolean(docsLink))
    }
  )

  it('disabled documentation hides the Docs entry and the API Reference entry', () => {
    useStatusMock.mockReturnValue({
      status: {
        canvas_enabled: false,
        docs_link: '/docs',
        HeaderNavModules: JSON.stringify({
          home: false,
          console: false,
          pricing: { enabled: false, requireAuth: false },
          typetale: false,
          docs: false,
        }),
      },
    })

    const { result } = renderHook(() => useTopNavLinks())

    expect(result.current).toEqual([])
  })
})
