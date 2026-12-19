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
import { useQuery } from '@tanstack/react-query'
import { CircleCheck, CircleX, Clock3, Unplug } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { LoadingState } from '@/components/loading-state'
import { StolasLogo } from '@/components/stolas-logo'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { SecureVerificationDialog } from '@/features/auth/secure-verification'
import { configuredCanvasOrigin } from '@/features/canvas-connect/connection'
import { useAccountSecurity } from '@/features/security/hooks/use-account-security'
import { useAuthStore } from '@/stores/auth-store'

import { ConsentForm } from './consent-form'
import { portal, type Decision } from './portal'

export function AuthorizeAgent() {
  const user = useAuthStore((s) => s.auth.user)
  const match = /^#(result:)?([a-f0-9]{32})$/.exec(window.location.hash)
  return (
    <main className='bg-muted/35 grid min-h-svh place-items-center px-4 py-8 sm:py-12'>
      <div className='w-full max-w-lg space-y-6'>
        <StolasLogo className='mx-auto h-8' />
        <Card className='gap-0 p-6 shadow-sm sm:p-8' data-card-hover='false'>
          {user && match && window.self === window.top ? (
            <Request
              key={`${user.id}:${match[0]}`}
              flow={match[2]}
              result={!!match[1]}
              subject={user.id}
              name={user.display_name || user.username}
              username={user.username}
            />
          ) : (
            <Outcome status='expired' />
          )}
        </Card>
      </div>
    </main>
  )
}

function Request(props: {
  flow: string
  subject: number
  result: boolean
  name: string
  username: string
}) {
  const [busy, setBusy] = useState(false)
  const { t } = useTranslation()
  const security = useAccountSecurity()
  const [outcome, setOutcome] = useState<'failed' | 'connected' | 'cancelled'>()
  const handoff = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      handoff.current?.abort()
    },
    []
  )
  const request = useQuery({
    queryKey: ['agent-request', props.subject, props.flow, props.result],
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) =>
      portal(
        props.subject,
        { flow: props.flow, action: props.result ? 'result' : 'preview' },
        signal
      ),
  })
  async function decide(decision: Decision, proof?: string) {
    if (busy || handoff.current) return
    setBusy(true)
    // Native clients receive a top-level loopback navigation, not an AJAX
    // request to a private address. Keep the result page on the dashboard.
    // Detach the opener before the window ever leaves our origin.
    const controller = new AbortController()
    handoff.current = controller
    const { signal } = controller
    let child: Window | null = null
    try {
      child = window.open('about:blank', '_blank', 'popup,width=460,height=360')
      if (child) {
        child.opener = null
        child.document.title = 'Stolas Studio MCP'
      }
      const reply = await portal(
        props.subject,
        { ...decision, flow: props.flow },
        signal,
        proof
      )
      if (signal.aborted) return
      if (reply.status !== 'decided') throw new Error('Expected a decision')
      const origin = configuredCanvasOrigin({
        canvas_enabled: true,
        canvas_url: reply.canvas,
      })
      if (!origin || useAuthStore.getState().auth.user?.id !== props.subject) {
        throw new Error('Session changed')
      }
      const destination = `${origin}/mcp/connect#${props.flow}:${reply.ticket}`
      if (!child || child.closed) {
        // Popup blockers: preserve the original v0.1.0 top-level handshake.
        window.location.replace(destination)
        return
      }
      child.location.replace(destination)
      // Once detached, the native callback owns its window. Do not try to
      // close or inspect a different origin after exchange.
      child = null
      for (const delay of [1200, 2000, 4000, 8000, 12000]) {
        await new Promise((resolve) => window.setTimeout(resolve, delay))
        if (
          signal.aborted ||
          useAuthStore.getState().auth.user?.id !== props.subject
        ) {
          return
        }
        const result = await portal(
          props.subject,
          { action: 'result', flow: props.flow },
          signal
        )
        if (signal.aborted) return
        if (result.status === 'waiting') continue
        if (result.status === 'connected' || result.status === 'cancelled') {
          window.history.replaceState(
            window.history.state,
            '',
            `#result:${props.flow}`
          )
          setOutcome(result.status)
          return
        }
        break
      }
      setOutcome('failed')
    } catch {
      if (!signal.aborted) setOutcome('failed')
    } finally {
      child?.close()
      handoff.current = null
    }
  }
  if (outcome) return <Outcome status={outcome} />
  if (busy) return <LoadingState />
  if (request.isPending) return <LoadingState />
  if (request.isError) return <Outcome status='expired' />
  if (props.result) {
    if (
      request.data.status === 'connected' ||
      request.data.status === 'cancelled'
    ) {
      return <Outcome status={request.data.status} />
    }
    return <Outcome status='failed' />
  }
  if (request.data.status !== 'pending') return <Outcome status='expired' />
  return (
    <>
      <ConsentForm
        name={props.name}
        username={props.username}
        canOfferDrama={request.data.drama}
        renewable={request.data.renewable}
        busy={busy || security.pending}
        onDecision={(decision) => {
          if (
            decision.action === 'deny' ||
            (decision.duration === '1h' && !decision.paidGeneration)
          ) {
            void decide(decision)
            return
          }
          void security.run(async (signal) => {
            const proof = await security.verify(
              {
                scope: 'canvas.agent.authorize',
                title: t('Authorize device'),
                context: {
                  target: props.flow,
                  duration: decision.duration,
                  paidGeneration: decision.paidGeneration,
                  live: decision.live,
                  drama: decision.drama,
                },
              },
              signal
            )
            await decide(decision, proof)
            return {}
          })
        }}
      />
      <SecureVerificationDialog {...security.verificationDialogProps} />
    </>
  )
}

function Outcome(props: {
  status: 'connected' | 'cancelled' | 'failed' | 'expired'
}) {
  const { t } = useTranslation()
  const states = {
    connected: {
      icon: CircleCheck,
      title: t('Agent connected'),
      detail: t(
        'Return to your agent to start creating. You can close this page.'
      ),
    },
    cancelled: {
      icon: CircleX,
      title: t('Request cancelled'),
      detail: t('No access was granted. You can close this page.'),
    },
    failed: {
      icon: Unplug,
      title: t('Connection not confirmed'),
      detail: t(
        'Check stolas_status in your agent. If disconnected, start a new request with stolas_login.'
      ),
    },
    expired: {
      icon: Clock3,
      title: t('Request expired or unavailable'),
      detail: t(
        'Check your account and run stolas_login again from the same computer.'
      ),
    },
  }
  const { icon: Icon, title, detail } = states[props.status]
  return (
    <section className='space-y-4 py-5 text-center' role='status'>
      <Icon
        aria-hidden='true'
        className='text-primary mx-auto size-12'
        strokeWidth={1.5}
      />
      <h1 className='text-xl font-semibold'>{title}</h1>
      <p className='text-muted-foreground text-sm leading-6'>{detail}</p>
      <Button className='mt-2' render={<a href='/agents?tab=authorizations' />}>
        {t('Manage authorizations')}
      </Button>
    </section>
  )
}
