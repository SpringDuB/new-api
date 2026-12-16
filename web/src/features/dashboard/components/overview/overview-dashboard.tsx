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
import { Link } from '@tanstack/react-router'
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  CreditCard,
  KeyRound,
  ListChecks,
  TerminalSquare,
  type LucideIcon,
} from 'lucide-react'
import { useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { SectionPageLayout } from '@/components/layout'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { IconBadge } from '@/components/ui/icon-badge'
import { fetchTokenKey, getApiKeys } from '@/features/keys/api'
import type { ApiKey } from '@/features/keys/types'
import { useWalletUser } from '@/features/wallet/hooks/use-wallet-user'
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard'
import { getUserModels } from '@/lib/api'
import { handleServerError } from '@/lib/handle-server-error'
import { ROLE } from '@/lib/roles'
import { requireServerSuccess } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/auth-store'

import { useAnnouncements, useApiInfo } from '../../hooks/use-status-data'
import { AnnouncementsPanel } from './announcements-panel'
import { CreativeWorkspace } from './creative-workspace'
import { SummaryCards } from './summary-cards'
import { UsageActivity } from './usage-activity'

const SETUP_GUIDE_VISIBILITY_STORAGE_KEY =
  'dashboard_overview_setup_guide_expanded'

type DashboardActionPath = '/keys' | '/wallet' | '/playground'

interface StartStep {
  title: string
  description: string
  to: DashboardActionPath
  icon: LucideIcon
  completed: boolean
}

interface RequestExample {
  endpoint: string
  model: string
  keyName: string
  keyId?: number
  displayKey: string
  ready: boolean
}

function getSavedSetupGuideExpanded(): boolean | null {
  if (typeof window === 'undefined') return null
  const saved = window.localStorage.getItem(SETUP_GUIDE_VISIBILITY_STORAGE_KEY)
  if (saved === 'expanded') return true
  if (saved === 'collapsed') return false
  return null
}

function saveSetupGuideExpanded(expanded: boolean): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(
    SETUP_GUIDE_VISIBILITY_STORAGE_KEY,
    expanded ? 'expanded' : 'collapsed'
  )
}

function getCurrentOrigin(): string {
  if (typeof window === 'undefined') return ''
  return window.location.origin
}

function normalizeBaseUrl(sourceUrl?: string): string {
  const baseUrl = (sourceUrl?.trim() || getCurrentOrigin())
    .replace(/\/+$/, '')
    .replace(/\/v1\/chat\/completions$/, '/v1')
  return baseUrl.endsWith('/v1') ? baseUrl : `${baseUrl}/v1`
}

function getPreferredKey(keys: ApiKey[]): ApiKey | null {
  return keys.find((item) => item.status === 1) ?? keys[0] ?? null
}

function formatDisplayKey(key?: string): string {
  if (!key) return 'sk-...'
  if (key.length <= 14) return key
  return `${key.slice(0, 7)}...${key.slice(-4)}`
}

function buildCurlCommand(args: {
  endpoint: string
  apiKey: string
  model: string
}): string {
  return [
    `curl ${args.endpoint} \\`,
    '  -H "Content-Type: application/json" \\',
    `  -H "Authorization: Bearer ${args.apiKey}" \\`,
    `  -d '{"model":"${args.model}","messages":[{"role":"user","content":"Say hello in one sentence."}]}'`,
  ].join('\n')
}

function StartStepItem(props: { step: StartStep }) {
  const { t } = useTranslation()
  const Icon = props.step.completed ? Check : props.step.icon

  return (
    <li>
      <Link
        to={props.step.to}
        className='hover:bg-muted/60 focus-visible:ring-ring flex min-w-0 items-center gap-3 rounded-lg px-2 py-2.5 transition-colors outline-none focus-visible:ring-2'
      >
        <IconBadge tone={props.step.completed ? 'success' : 'neutral'}>
          <Icon />
        </IconBadge>
        <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
          <span className='text-sm font-medium'>
            {props.step.title}
            {props.step.completed && (
              <span className='sr-only'> · {t('Completed')}</span>
            )}
          </span>
          <span className='text-muted-foreground text-xs leading-relaxed'>
            {props.step.description}
          </span>
        </span>
        <ArrowRight
          className='text-muted-foreground size-4 shrink-0'
          aria-hidden='true'
        />
      </Link>
    </li>
  )
}

function RequestPreview(props: { example: RequestExample }) {
  const { t } = useTranslation()
  const [isCopying, setIsCopying] = useState(false)
  const { copyToClipboard } = useCopyToClipboard({ notify: false })
  const previewCurl = buildCurlCommand({
    endpoint: props.example.endpoint,
    apiKey: props.example.displayKey,
    model: props.example.model,
  })
  const handleCopyRequest = async () => {
    if (!props.example.keyId || isCopying) return

    setIsCopying(true)
    try {
      const result = await fetchTokenKey(props.example.keyId)
      const key = result.success && result.data?.key ? result.data.key : ''
      if (!key) {
        handleServerError(result, t('Failed to copy to clipboard'))
        return
      }

      const realCurl = buildCurlCommand({
        endpoint: props.example.endpoint,
        apiKey: `sk-${key}`,
        model: props.example.model,
      })
      const copied = await copyToClipboard(realCurl)
      if (copied) {
        toast.success(t('Copied to clipboard'))
      } else {
        toast.error(t('Failed to copy to clipboard'))
      }
    } catch (error) {
      handleServerError(error, t('Failed to copy to clipboard'))
    } finally {
      setIsCopying(false)
    }
  }

  return (
    <div className='bg-muted/60 flex min-w-0 flex-col gap-3 rounded-lg p-4'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex min-w-0 items-center gap-2 text-sm font-medium'>
          <TerminalSquare className='size-4 shrink-0' aria-hidden='true' />
          <span>{t('First API request')}</span>
          {props.example.ready && (
            <span
              className='text-muted-foreground truncate text-xs'
              title={props.example.keyName}
            >
              {props.example.keyName}
            </span>
          )}
        </div>
        {props.example.ready ? (
          <Button
            variant='outline'
            size='sm'
            className='h-7 gap-1.5 px-2 text-xs'
            disabled={isCopying}
            onClick={handleCopyRequest}
            aria-label={t('Copy ready-to-run curl')}
          >
            <Copy data-icon='inline-start' />
            {isCopying ? t('Loading') : t('Copy')}
          </Button>
        ) : (
          <Button size='sm' variant='outline' render={<Link to='/keys' />}>
            {t('Create API Key')}
          </Button>
        )}
      </div>

      <pre className='text-xs leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap'>
        <code>{previewCurl}</code>
      </pre>
    </div>
  )
}

export function OverviewDashboard() {
  const { t } = useTranslation()
  const setupGuideId = useId()
  const setupGuideToggleRef = useRef<HTMLButtonElement>(null)
  const user = useAuthStore((state) => state.auth.user)
  const { data: wallet } = useWalletUser()
  const { items: apiInfoItems } = useApiInfo()
  const { items: announcements } = useAnnouncements()
  const [manualSetupGuideExpanded, setManualSetupGuideExpanded] = useState<
    boolean | null
  >(() => getSavedSetupGuideExpanded())

  const requestCount = Number(wallet?.request_count ?? user?.request_count ?? 0)
  const remainQuota = Number(wallet?.quota ?? user?.quota ?? 0)
  const usedQuota = Number(wallet?.used_quota ?? user?.used_quota ?? 0)
  const isAdmin = Boolean(user?.role && user.role >= ROLE.ADMIN)
  const apiBaseUrl = normalizeBaseUrl(apiInfoItems[0]?.url)

  const apiKeysQuery = useQuery({
    queryKey: ['dashboard', 'overview', 'api-keys', user?.id],
    queryFn: async () => {
      const result = requireServerSuccess(await getApiKeys({ p: 1, size: 10 }))
      return result.success ? (result.data?.items ?? []) : []
    },
    staleTime: 60 * 1000,
    enabled: Boolean(user),
  })

  const modelsQuery = useQuery({
    queryKey: ['dashboard', 'overview', 'user-models', user?.id],
    queryFn: async () => {
      const result = requireServerSuccess(await getUserModels())
      return result.success ? (result.data ?? []) : []
    },
    staleTime: 5 * 60 * 1000,
    enabled: Boolean(user),
  })

  const preferredKey = useMemo(
    () => getPreferredKey(apiKeysQuery.data ?? []),
    [apiKeysQuery.data]
  )

  const startSteps = useMemo<StartStep[]>(
    () => [
      {
        title: t('Create API Key'),
        description: t('Create a key for your app or service'),
        to: '/keys',
        icon: KeyRound,
        completed: Boolean(preferredKey),
      },
      {
        title: t('Add credits'),
        description: t('Check your wallet balance before sending a request.'),
        to: '/wallet',
        icon: CreditCard,
        completed: remainQuota > 0 || usedQuota > 0,
      },
      {
        title: t('Send a request'),
        description: t('Test a model in the playground.'),
        to: '/playground',
        icon: TerminalSquare,
        completed: requestCount > 0,
      },
    ],
    [preferredKey, remainQuota, requestCount, t, usedQuota]
  )

  const requestExample = useMemo<RequestExample>(() => {
    const endpoint = `${apiBaseUrl}/chat/completions`
    const model = modelsQuery.data?.[0] ?? 'gpt-4o-mini'
    const keyName = preferredKey?.name ?? t('No API key yet')
    const ready = Boolean(preferredKey?.id && model)

    return {
      endpoint,
      model,
      keyName,
      keyId: preferredKey?.id,
      displayKey: preferredKey
        ? formatDisplayKey(`sk-${preferredKey.key}`)
        : 'sk-...',
      ready,
    }
  }, [apiBaseUrl, modelsQuery.data, preferredKey, t])

  const completedStepCount = startSteps.filter((step) => step.completed).length
  const nextStep = startSteps.find((step) => !step.completed)
  const setupComplete = !nextStep
  const setupStatusReady = apiKeysQuery.isFetched && Boolean(user)
  const setupGuideExpanded =
    manualSetupGuideExpanded ?? (setupStatusReady && !setupComplete)

  const handleSetupGuideToggle = (nextExpanded: boolean) => {
    setManualSetupGuideExpanded(nextExpanded)
    saveSetupGuideExpanded(nextExpanded)
    if (!nextExpanded && setupComplete) {
      setupGuideToggleRef.current?.focus()
    }
  }

  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>{t('Console')}</SectionPageLayout.Title>
      <SectionPageLayout.Actions>
        {setupStatusReady && setupComplete && (
          <Button
            ref={setupGuideToggleRef}
            variant='ghost'
            size='sm'
            className='text-muted-foreground hover:text-foreground h-8 max-sm:size-8 max-sm:has-data-[icon=inline-start]:px-0'
            title={t('API setup guide')}
            aria-expanded={setupGuideExpanded}
            aria-controls={setupGuideId}
            onClick={() => handleSetupGuideToggle(!setupGuideExpanded)}
          >
            <BookOpen data-icon='inline-start' aria-hidden='true' />
            <span className='max-sm:sr-only'>{t('API setup guide')}</span>
          </Button>
        )}
        <Button
          variant='outline'
          size='sm'
          role='link'
          className='h-8'
          render={<Link to='/usage-logs' />}
        >
          {t('Usage Logs')}
          <ArrowUpRight data-icon='inline-end' aria-hidden='true' />
        </Button>
      </SectionPageLayout.Actions>
      <SectionPageLayout.Content>
        <div className='@container/overview flex flex-col gap-4'>
          <SummaryCards
            remainQuota={remainQuota}
            usedQuota={usedQuota}
            requestCount={requestCount}
          />
          <CreativeWorkspace apiBaseUrl={apiBaseUrl} isAdmin={isAdmin} />
          <Collapsible
            id={setupGuideId}
            hidden={!setupGuideExpanded && (!setupStatusReady || setupComplete)}
            open={setupGuideExpanded}
            onOpenChange={handleSetupGuideToggle}
            className='bg-card min-w-0 rounded-xl border'
          >
            <div className='flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5'>
              <div className='flex flex-wrap items-center gap-x-3 gap-y-1'>
                <h2 className='flex items-center gap-2 text-base font-semibold'>
                  <ListChecks className='size-4' aria-hidden='true' />
                  {t('API setup guide')}
                </h2>
                {nextStep && (
                  <span className='text-muted-foreground text-xs tabular-nums'>
                    {t('Setup progress: {{completed}}/{{total}}', {
                      completed: completedStepCount,
                      total: startSteps.length,
                    })}
                  </span>
                )}
                {!setupGuideExpanded && nextStep && (
                  <Button
                    variant='link'
                    size='sm'
                    className='h-auto max-w-full px-0 py-1 whitespace-normal'
                    role='link'
                    render={<Link to={nextStep.to} />}
                  >
                    {t('Next: {{step}}', { step: nextStep.title })}
                    <ArrowRight data-icon='inline-end' aria-hidden='true' />
                  </Button>
                )}
              </div>
              <CollapsibleTrigger
                render={
                  <Button
                    variant='ghost'
                    size='sm'
                    className='h-auto max-w-full py-1.5 whitespace-normal'
                  />
                }
              >
                {setupGuideExpanded
                  ? t('Hide setup guide')
                  : t('Show setup guide')}
                {setupGuideExpanded ? (
                  <ChevronUp data-icon='inline-end' aria-hidden='true' />
                ) : (
                  <ChevronDown data-icon='inline-end' aria-hidden='true' />
                )}
              </CollapsibleTrigger>
            </div>
            <CollapsibleContent>
              <div className='grid min-w-0 gap-4 border-t p-4 @3xl/overview:grid-cols-[5fr_7fr]'>
                <ol className='min-w-0 divide-y'>
                  {startSteps.map((step) => (
                    <StartStepItem key={step.to} step={step} />
                  ))}
                </ol>
                <RequestPreview example={requestExample} />
              </div>
            </CollapsibleContent>
          </Collapsible>
          <div
            className={cn(
              'grid min-w-0 gap-4',
              announcements.length > 0 &&
                '@5xl/overview:grid-cols-[minmax(0,2.25fr)_minmax(0,1fr)]'
            )}
          >
            <UsageActivity />
            {announcements.length > 0 && (
              <aside aria-label={t('Announcements')} className='min-w-0'>
                <AnnouncementsPanel items={announcements} />
              </aside>
            )}
          </div>
        </div>
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}
