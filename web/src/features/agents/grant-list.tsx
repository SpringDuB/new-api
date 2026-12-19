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
import ClaudeCode from '@lobehub/icons/es/ClaudeCode/components/Color.js'
import Codex from '@lobehub/icons/es/Codex/components/Color.js'
import { useQuery } from '@tanstack/react-query'
import { Bot, RefreshCw, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { TitledCard } from '@/components/ui/titled-card'
import { toIntlLocale } from '@/i18n/languages'
import { useAuthStore } from '@/stores/auth-store'

import { portal, type Grant } from './portal'

export function GrantList() {
  const subject = useAuthStore((s) => s.auth.user?.id)
  if (!subject) return <LoadingState />
  return <Connections subject={subject} key={subject} />
}

function Connections(props: { subject: number }) {
  const { t } = useTranslation()
  const [target, setTarget] = useState<Grant | 'all' | null>(null)
  const [saving, setSaving] = useState(false)
  const list = useQuery({
    queryKey: ['agent-grants', props.subject],
    retry: false,
    gcTime: 0,
    staleTime: 15000,
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }) => {
      const reply = await portal(props.subject, { action: 'list' }, signal)
      if (reply.status !== 'listed') {
        throw new Error('Unexpected agent response')
      }
      return reply.grants
    },
  })
  async function revoke() {
    if (!target || saving) return
    setSaving(true)
    try {
      const reply = await portal(
        props.subject,
        target === 'all'
          ? { action: 'revokeAll' }
          : { action: 'revoke', connection: target.id }
      )
      if (reply.status !== 'revoked') {
        throw new Error('Unexpected revocation response')
      }
      toast.success(t('Access revoked. Tasks already submitted may continue.'))
    } catch {
      toast.error(
        t('Could not verify revocation. Refresh the list before trying again.')
      )
    } finally {
      setSaving(false)
      setTarget(null)
      void list.refetch()
    }
  }
  if (list.isPending) return <LoadingState />
  if (list.isError) {
    return (
      <ErrorState
        title={t('Unable to load authorizations')}
        onRetry={() => void list.refetch()}
      />
    )
  }
  return (
    <div className='space-y-5'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div className='space-y-1.5'>
          <h2 className='text-base font-semibold'>
            {t('Active authorizations')}
          </h2>
          <p className='text-muted-foreground max-w-xl text-sm'>
            {t(
              'Match the connection ID with account_info in your agent. Authorization does not mean the client is online.'
            )}
          </p>
        </div>
        <div className='flex gap-2'>
          <Button
            variant='outline'
            disabled={list.isFetching || saving}
            onClick={() => void list.refetch()}
          >
            <RefreshCw
              aria-hidden='true'
              className={list.isFetching ? 'motion-safe:animate-spin' : ''}
            />
            {t('Refresh')}
          </Button>
          {list.data.length > 0 && (
            <Button
              variant='destructive'
              disabled={saving || list.isFetching}
              onClick={() => setTarget('all')}
            >
              {t('Revoke all')}
            </Button>
          )}
        </div>
      </div>
      {list.data.length === 0 && (
        <EmptyState
          bordered
          icon={ShieldCheck}
          title={t('No active authorizations')}
          description={t('Run stolas_login in your agent to request access.')}
        />
      )}
      <div className='grid gap-4 xl:grid-cols-2'>
        {list.data.map((item) => (
          <GrantCard
            key={item.id}
            item={item}
            busy={saving || list.isFetching}
            onRevoke={() => setTarget(item)}
          />
        ))}
      </div>
      <ConfirmDialog
        destructive
        open={target !== null}
        onOpenChange={(open) => {
          if (!open && !saving) setTarget(null)
        }}
        isLoading={saving}
        title={
          target === 'all'
            ? t('Revoke all agent authorizations?')
            : t('Revoke this authorization?')
        }
        desc={
          <div className='space-y-2'>
            {target && target !== 'all' && (
              <code className='block'>{target.id}</code>
            )}
            <p>
              {t(
                'This stops new requests immediately. Tasks already submitted may continue and incur charges.'
              )}
            </p>
          </div>
        }
        confirmText={target === 'all' ? t('Revoke all') : t('Revoke')}
        handleConfirm={() => void revoke()}
      />
    </div>
  )
}

function GrantCard(props: {
  item: Grant
  busy: boolean
  onRevoke: () => void
}) {
  const { t, i18n } = useTranslation()
  const item = props.item
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const date = new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
  let label = 'Stolas Studio MCP'
  let icon = <Bot aria-hidden='true' />
  if (item.client === 'codex') {
    label = 'Codex'
    icon = <Codex size={22} />
  }
  if (item.client === 'claude') {
    label = 'Claude Code'
    icon = <ClaudeCode size={22} />
  }
  return (
    <TitledCard
      disableHoverEffect
      icon={icon}
      title={item.deviceName || label}
      description={
        <span className='flex flex-wrap gap-x-2'>
          {item.deviceName ? label : item.client && t('User label')}
          <code>{item.id}</code>
        </span>
      }
      action={
        <Button
          variant='outline'
          size='sm'
          disabled={props.busy}
          onClick={props.onRevoke}
          aria-label={`${t('Revoke')} ${item.id}`}
        >
          {t('Revoke')}
        </Button>
      }
      contentClassName='space-y-4'
    >
      <div className='flex flex-wrap gap-1.5'>
        {[
          t('Models'),
          t('Personal assets'),
          t('Canvas editing'),
          item.paidGeneration ? t('Paid generation') : t('Paid generation off'),
          item.live && t('Live selection and view'),
          item.drama && t('Short drama mode'),
        ]
          .filter(Boolean)
          .map((scope) => (
            <Badge key={String(scope)} variant='secondary'>
              {scope}
            </Badge>
          ))}
      </div>
      {!item.paidGeneration && (
        <p className='text-muted-foreground text-xs'>
          {t(
            'To enable paid generation, reconnect and approve it in your browser.'
          )}
        </p>
      )}
      <dl className='text-muted-foreground grid grid-cols-2 gap-3 border-t pt-4 text-xs'>
        <div>
          <dt>{t('Authorized')}</dt>
          <dd className='text-foreground mt-1'>
            {date.format(Date.parse(item.createdAt))}
          </dd>
        </div>
        <div>
          <dt>{t('Expires')}</dt>
          <dd className='text-foreground mt-1'>
            {item.duration === 'trusted'
              ? t('Until revoked')
              : date.format(Date.parse(item.expiresAt))}
          </dd>
        </div>
        {item.duration === 'trusted' && (
          <div>
            <dt>{t('Renew by')}</dt>
            <dd className='text-foreground mt-1'>
              {date.format(Date.parse(item.expiresAt))}
            </dd>
          </div>
        )}
        <div>
          <dt>{t('Last used')}</dt>
          <dd className='text-foreground mt-1'>
            {item.lastUsedAt
              ? date.format(Date.parse(item.lastUsedAt))
              : t('Not used yet')}
          </dd>
        </div>
        {item.platform && (
          <div>
            <dt>{t('Approval browser OS')}</dt>
            <dd className='text-foreground mt-1'>{item.platform}</dd>
          </div>
        )}
      </dl>
    </TitledCard>
  )
}
