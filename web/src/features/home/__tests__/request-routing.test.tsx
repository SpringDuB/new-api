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
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { RequestRouting } from '../components/sections/request-routing'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function observeScene(): (ratio: number) => void {
  let notify: IntersectionObserverCallback
  const observer = {
    observe: vi.fn(),
    disconnect: vi.fn(),
  } as unknown as IntersectionObserver
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: IntersectionObserverCallback) {
        notify = callback
        return observer
      }
    }
  )
  return (ratio) => {
    act(() =>
      notify(
        [{ intersectionRatio: ratio } as IntersectionObserverEntry],
        observer
      )
    )
  }
}

function mockPlaybackClock(): (milliseconds: number) => void {
  const matchMedia = window.matchMedia
  vi.stubGlobal('matchMedia', (query: string) => ({
    ...matchMedia(query),
    matches: false,
  }))
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(Date.now()), 16)
  )
  vi.stubGlobal('cancelAnimationFrame', (frame: number) =>
    window.clearTimeout(frame)
  )
  return (milliseconds) => {
    act(() => vi.advanceTimersByTime(milliseconds))
  }
}

describe('homepage request routing', () => {
  it('starts when the scene comes into view and automatically routes the next request to another provider', () => {
    const setIntersection = observeScene()
    const advance = mockPlaybackClock()
    render(<RequestRouting />)

    setIntersection(0.1)
    advance(7000)
    expect(screen.getByRole('status')).toHaveTextContent('Simulated request')

    setIntersection(0.6)
    expect(screen.getByRole('status')).toHaveTextContent(
      'Sending a video request'
    )
    advance(5400)
    expect(screen.getByRole('status')).toHaveTextContent(
      'Video result received'
    )
    expect(screen.getByRole('listitem', { current: true })).toHaveTextContent(
      'Volcengine'
    )

    advance(6100)
    expect(screen.getByRole('status')).toHaveTextContent(
      'Video result received'
    )
    expect(screen.getByRole('listitem', { current: true })).toHaveTextContent(
      'MiniMax'
    )
  })

  it('holds the current result offscreen and continues cycling when the scene returns', () => {
    const setIntersection = observeScene()
    const advance = mockPlaybackClock()
    render(<RequestRouting />)
    setIntersection(1)
    advance(5400)

    setIntersection(0)
    advance(15000)
    expect(screen.getByRole('listitem', { current: true })).toHaveTextContent(
      'Volcengine'
    )

    setIntersection(1)
    advance(6600)
    expect(screen.getByRole('listitem', { current: true })).toHaveTextContent(
      'MiniMax'
    )
  })

  it('holds playback on pause and resumes the same request from its current phase', () => {
    const setIntersection = observeScene()
    const advance = mockPlaybackClock()
    render(<RequestRouting />)
    setIntersection(1)
    advance(4200)
    const phase = screen.getByRole('status').textContent

    fireEvent.click(screen.getByRole('button', { name: 'Pause animation' }))
    advance(15000)
    expect(screen.getByRole('status').textContent).toBe(phase)

    fireEvent.click(screen.getByRole('button', { name: 'Resume animation' }))
    advance(1200)
    expect(screen.getByRole('status')).toHaveTextContent(
      'Video result received'
    )
    expect(screen.getByRole('listitem', { current: true })).toHaveTextContent(
      'Volcengine'
    )
  })

  it('shows a static result with reduced motion and lets keyboard users switch providers', async () => {
    const setIntersection = observeScene()
    const user = userEvent.setup()
    render(<RequestRouting />)
    const demo = screen.getByRole('region', {
      name: 'The journey of a request',
    })
    const providers = within(demo).getByRole('list', {
      name: 'Simulated upstream providers',
    })
    const result = within(demo).getByRole('status')
    expect(result).toHaveTextContent('Simulated request')

    setIntersection(0.6)
    expect(
      screen.queryByRole('button', { name: 'Pause animation' })
    ).not.toBeInTheDocument()
    expect(result).toHaveTextContent('Video result received')
    expect(
      within(providers).getByRole('listitem', { current: true })
    ).toHaveTextContent('Volcengine')

    await user.tab()
    expect(
      within(demo).getByRole('button', { name: 'Replay request' })
    ).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(result).toHaveTextContent('Video result received')
    expect(
      within(providers).getByRole('listitem', { current: true })
    ).toHaveTextContent('MiniMax')
    await user.keyboard('{Enter}')
    expect(result).toHaveTextContent('Response received')
    expect(
      within(providers).getByRole('listitem', { current: true })
    ).toHaveTextContent('OpenAI')
  })
})
