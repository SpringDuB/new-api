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
  PauseIcon,
  PlayIcon,
  RotateLeft01Icon,
  UserIcon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { StolasLogo } from '@/components/stolas-logo'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { getLobeIcon } from '@/lib/lobe-icon'

import {
  createRoutingDrawing,
  ROUTING_TIME,
} from '../../lib/request-routing-animation'

const providers = [
  'OpenAI',
  'Anthropic',
  'Google',
  'Volcengine',
  'MiniMax',
] as const
const firstVideoProvider = 3
const visibleThreshold = 0.4
const resultHoldMs = 1200
const phases = [
  [ROUTING_TIME.result, 'complete'],
  [ROUTING_TIME.reply, 'returning'],
  [ROUTING_TIME.upstream, 'upstream'],
  [ROUTING_TIME.route, 'selected'],
  [ROUTING_TIME.gateway, 'gateway'],
  [0, 'intake'],
] as const
type Phase = (typeof phases)[number][1] | 'ready'

export function RequestRouting() {
  const { t } = useTranslation()
  const headingId = useId()
  const scene = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const gateway = useRef<HTMLDivElement>(null)
  const client = useRef<HTMLSpanElement>(null)
  const upstream = useRef<HTMLUListElement>(null)
  const controls = useRef<{ replay: () => void; togglePause: () => void }>(null)
  const [target, setTarget] = useState(firstVideoProvider)
  const [phase, setPhase] = useState<Phase>('ready')
  const [paused, setPaused] = useState(false)
  const [reducedMotion, setReducedMotion] = useState(false)

  useEffect(() => {
    if (
      !scene.current ||
      !canvas.current ||
      !gateway.current ||
      !client.current ||
      !upstream.current
    ) {
      return
    }

    const sceneElement = scene.current
    const drawing = createRoutingDrawing({
      scene: sceneElement,
      canvas: canvas.current,
      gateway: gateway.current,
      client: client.current,
      upstream: upstream.current,
    })
    const motionPreference = window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    )
    let inView = typeof IntersectionObserver === 'undefined'
    let userPaused = false
    let selected = firstVideoProvider
    let currentPhase: Phase = 'ready'
    let elapsed = -1
    let startedAt: number | undefined
    let frame: number | undefined
    let nextRound: number | undefined

    function update(time: number): void {
      elapsed = time
      drawing.draw(elapsed, selected, selected >= firstVideoProvider)
      const nextPhase =
        phases.find(([start]) => elapsed >= start)?.[1] ?? 'ready'
      if (nextPhase !== currentPhase) {
        currentPhase = nextPhase
        setPhase(nextPhase)
      }
    }

    function beginRound(): void {
      if (elapsed >= 0) selected = (selected + 1) % providers.length
      setTarget(selected)
      startedAt = undefined
      update(motionPreference.matches ? ROUTING_TIME.end : 0)
    }

    function schedule(): void {
      if (elapsed < ROUTING_TIME.end) {
        frame = requestAnimationFrame((now) => {
          frame = undefined
          startedAt ??= now - elapsed
          update(Math.min(now - startedAt, ROUTING_TIME.end))
          schedule()
        })
      } else {
        nextRound = window.setTimeout(() => {
          nextRound = undefined
          beginRound()
          schedule()
        }, resultHoldMs)
      }
    }

    function stopClock(): void {
      if (frame !== undefined) cancelAnimationFrame(frame)
      if (nextRound !== undefined) window.clearTimeout(nextRound)
      frame = undefined
      nextRound = undefined
      startedAt = undefined
    }

    function syncPlayback(): void {
      const visible = inView && !document.hidden
      const running = visible && !userPaused && !motionPreference.matches
      sceneElement.toggleAttribute('data-paused', !running)

      if (visible && !userPaused && elapsed < 0) beginRound()
      if (!running) stopClock()
      else if (frame === undefined && nextRound === undefined) schedule()
    }

    function refreshDrawing(): void {
      drawing.measure()
      drawing.draw(elapsed, selected, selected >= firstVideoProvider)
    }

    function handleMotionChange(): void {
      setReducedMotion(motionPreference.matches)
      if (motionPreference.matches && elapsed >= 0) update(ROUTING_TIME.end)
      syncPlayback()
    }

    controls.current = {
      replay() {
        stopClock()
        userPaused = false
        setPaused(false)
        beginRound()
        syncPlayback()
      },
      togglePause() {
        userPaused = !userPaused
        setPaused(userPaused)
        syncPlayback()
      },
    }
    refreshDrawing()
    const resize = new ResizeObserver(refreshDrawing)
    resize.observe(sceneElement)
    resize.observe(upstream.current)
    const theme = new MutationObserver(refreshDrawing)
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    })
    const visibility =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(
            (entries) => {
              inView =
                (entries.at(-1)?.intersectionRatio ?? 0) >= visibleThreshold
              syncPlayback()
            },
            { threshold: visibleThreshold }
          )
    visibility?.observe(sceneElement)
    document.addEventListener('visibilitychange', syncPlayback)
    motionPreference.addEventListener('change', handleMotionChange)
    handleMotionChange()
    return () => {
      stopClock()
      controls.current = null
      visibility?.disconnect()
      resize.disconnect()
      theme.disconnect()
      document.removeEventListener('visibilitychange', syncPlayback)
      motionPreference.removeEventListener('change', handleMotionChange)
    }
  }, [])

  const video = target >= firstVideoProvider
  const providerName = (provider: (typeof providers)[number]): string =>
    provider === 'Volcengine' ? t('Volcengine') : provider
  const messages: Record<Phase, string> = {
    ready: t('Simulated request'),
    intake: video ? t('Sending a video request') : t('Sending a request'),
    gateway: t('Stolas is selecting a provider'),
    selected: t('Routing to {{provider}}', {
      provider: providerName(providers[target]),
    }),
    upstream: video ? t('Generating video') : t('Processing request'),
    returning: t('Returning the response through Stolas'),
    complete: video ? t('Video result received') : t('Response received'),
  }
  const hasRoute =
    phase === 'selected' ||
    phase === 'upstream' ||
    phase === 'returning' ||
    phase === 'complete'
  const playbackLabel = paused ? t('Resume animation') : t('Pause animation')

  return (
    <section
      aria-labelledby={headingId}
      className='stolas-routing mb-14 sm:mb-20'
    >
      <h2
        id={headingId}
        className='text-3xl font-semibold tracking-tight sm:text-4xl'
      >
        {t('The journey of a request')}
      </h2>
      <div ref={scene} className='stolas-routing-scene'>
        <canvas
          ref={canvas}
          className='stolas-routing-canvas'
          aria-hidden='true'
        />
        <div className='stolas-routing-client'>
          <span
            ref={client}
            className='stolas-routing-client-icon'
            data-phase={phase}
            aria-hidden='true'
          >
            <HugeiconsIcon icon={UserIcon} size={18} />
          </span>
          <span className='stolas-routing-client-label'>
            {video ? t('Video request') : t('User request')}
          </span>
        </div>
        <div className='stolas-routing-gateway'>
          <div
            ref={gateway}
            className='stolas-routing-frame'
            data-processing={phase === 'gateway' || undefined}
          >
            <StolasLogo variant='mark' className='stolas-routing-mark' />
          </div>
          <span
            className='stolas-editorial stolas-routing-gateway-label'
            aria-hidden='true'
          >
            Stolas
          </span>
        </div>
        <ul
          ref={upstream}
          className='stolas-routing-providers'
          aria-label={t('Simulated upstream providers')}
        >
          {providers.map((provider, index) => (
            <li
              key={provider}
              aria-current={(hasRoute && index === target) || undefined}
              data-returning={
                phase === 'returning' || phase === 'complete' || undefined
              }
            >
              <span className='stolas-routing-provider-icon' aria-hidden='true'>
                {getLobeIcon(provider === 'MiniMax' ? 'Minimax' : provider, 16)}
              </span>
              <span>{providerName(provider)}</span>
            </li>
          ))}
        </ul>
      </div>
      <Separator className='bg-[var(--routing-line)]' />
      <div className='stolas-routing-footer'>
        <span
          className='text-xs'
          role='status'
          aria-live={reducedMotion ? 'polite' : 'off'}
        >
          {messages[phase]}
        </span>
        <div className='flex shrink-0 items-center'>
          {!reducedMotion && (
            <Button
              variant='ghost'
              size='icon'
              type='button'
              className='size-11'
              aria-label={playbackLabel}
              title={playbackLabel}
              onClick={() => controls.current?.togglePause()}
            >
              <HugeiconsIcon
                icon={paused ? PlayIcon : PauseIcon}
                aria-hidden='true'
              />
            </Button>
          )}
          <Button
            variant='ghost'
            size='sm'
            type='button'
            className='min-h-11 motion-reduce:transition-none'
            onClick={() => controls.current?.replay()}
          >
            <HugeiconsIcon
              icon={RotateLeft01Icon}
              data-icon='inline-start'
              aria-hidden='true'
            />
            {t('Replay request')}
          </Button>
        </div>
      </div>
    </section>
  )
}
