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
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { LoadingState } from '@/components/loading-state'
import { StolasLogo } from '@/components/stolas-logo'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { SecureVerificationDialog } from '@/features/auth/secure-verification'
import { configuredCanvasOrigin } from '@/features/canvas-connect/connection'
import { useAccountSecurity } from '@/features/security/hooks/use-account-security'
import { AuthOperationError } from '@/lib/secure-verification'
import { useAuthStore } from '@/stores/auth-store'

import { ConsentForm } from './consent-form'
import {
  portal,
  useAuthorizationTerms,
  type Decision,
  type Grant,
} from './portal'

export function AuthorizeAgent() {
  const user = useAuthStore((s) => s.auth.user)
  const match = /^#(result:)?([a-f0-9]{32})$/.exec(window.location.hash)
  const invalid = window.location.hash === '#failed' ? 'failed' : 'expired'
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
            <Outcome status={invalid} />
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
  const [stage, setStage] = useState<'idle' | 'connecting' | 'failed'>('idle')
  const { t } = useTranslation()
  const security = useAccountSecurity()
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
  async function decide(
    decision: Decision,
    signal: AbortSignal,
    proof?: string
  ) {
    try {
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
      // Keep the browser-bound ticket in the fragment. Only the native
      // listener returns here, after the exchange and local credential save.
      setStage('connecting')
      window.location.replace(
        `${origin}/mcp/connect#${props.flow}:${reply.ticket}`
      )
    } catch (error) {
      if (signal.aborted) return
      // The login can age out while the consent form is open. Only an
      // explicit pre-decision challenge can trigger interactive verification.
      if (
        !proof &&
        AuthOperationError.from(error).code === 'SECURITY_PROOF_REQUIRED'
      ) {
        return 'verify'
      }
      setStage('failed')
    }
  }
  if (stage === 'failed') return <Outcome status='failed' />
  if (stage === 'connecting' || (props.result && request.isPending)) {
    return <LoadingState message={t('Connecting your agent...')} />
  }
  if (request.isPending) return <LoadingState />
  if (request.isError) return <Outcome status='expired' />
  if (props.result) {
    if (request.data.status === 'connected') {
      return <Outcome status='connected' grant={request.data.grant} />
    }
    if (request.data.status === 'cancelled') {
      return <Outcome status='cancelled' />
    }
    return <Outcome status='failed' />
  }
  if (request.data.status !== 'pending') return <Outcome status='expired' />
  const recentLogin = request.data.recentLogin
  return (
    <>
      <ConsentForm
        name={props.name}
        username={props.username}
        canOfferDrama={request.data.drama}
        renewable={request.data.renewable}
        busy={security.pending}
        onDecision={(decision) => {
          void security.run(async (signal) => {
            if (
              decision.action === 'deny' ||
              (decision.duration === '1h' && !decision.paidGeneration)
            ) {
              await decide(decision, signal)
              return {}
            }
            if (recentLogin && (await decide(decision, signal)) !== 'verify') {
              return {}
            }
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
            await decide(decision, signal, proof)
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
  grant?: Grant
}) {
  const { t } = useTranslation()
  const terms = useAuthorizationTerms()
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
      {props.grant && (
        <dl className='bg-muted/50 divide-y rounded-xl px-4 text-start text-sm'>
          <div className='flex items-center justify-between gap-3 py-3'>
            <dt className='text-muted-foreground'>
              {t('Authorization duration')}
            </dt>
            <dd className='font-medium'>
              {
                terms.find((term) => term.value === props.grant?.duration)
                  ?.label
              }
            </dd>
          </div>
          {[
            {
              label: t('Paid generation'),
              enabled: props.grant.paidGeneration,
            },
            { label: t('Live selection and view'), enabled: props.grant.live },
            { label: t('Short drama mode'), enabled: props.grant.drama },
          ].map((item) => (
            <div
              key={item.label}
              className='flex items-center justify-between gap-3 py-3'
            >
              <dt className='text-muted-foreground'>{item.label}</dt>
              <dd className='font-medium'>
                {item.enabled ? t('Enabled') : t('Disabled')}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <Button className='mt-2' render={<a href='/agents?tab=authorizations' />}>
        {t('Manage authorizations')}
      </Button>
    </section>
  )
}
