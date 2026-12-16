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
import { ArrowUpRight, Wallet } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { getUserQuotaDates } from '@/features/dashboard/api'
import { useSummaryCardsConfig } from '@/features/dashboard/hooks/use-dashboard-config'
import { useStatus } from '@/hooks/use-status'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber, formatQuota } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { computeTimeRange } from '@/lib/time'
import { useAuthStore } from '@/stores/auth-store'
import { useSystemConfigStore } from '@/stores/system-config-store'

interface SummaryCardsProps {
  remainQuota: number
  usedQuota: number
  requestCount: number
}

export function SummaryCards(props: SummaryCardsProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const userId = useAuthStore((state) => state.auth.user?.id)
  const { loading } = useStatus()
  useSystemConfigStore((state) => state.config.currency)
  const timeRange = useMemo(() => computeTimeRange(1), [])
  const usageQuery = useQuery({
    queryKey: [
      'dashboard',
      'overview',
      'summary-sparklines',
      userId,
      timeRange.start_timestamp,
      timeRange.end_timestamp,
    ],
    queryFn: async () =>
      requireServerSuccess(
        await getUserQuotaDates({
          start_timestamp: timeRange.start_timestamp,
          end_timestamp: timeRange.end_timestamp,
          default_time: 'hour',
        })
      ),
    staleTime: 60 * 1000,
    enabled: userId != null,
  })
  const recentUsage = (usageQuery.data?.data ?? []).reduce(
    (total, item) => total + (Number(item.quota) || 0),
    0
  )
  const items = useSummaryCardsConfig({
    usedDisplay: formatQuota(props.usedQuota),
    requestCountDisplay: formatNumber(props.requestCount, locale),
    todayUsageDisplay: formatQuota(recentUsage),
  })

  return (
    <section aria-labelledby='stolas-usage-title'>
      <h2 id='stolas-usage-title' className='sr-only'>
        {t('Usage at a glance')}
      </h2>
      <dl className='bg-border grid grid-cols-2 gap-px overflow-hidden rounded-xl border @3xl/overview:grid-cols-4'>
        <div
          className='bg-primary text-primary-foreground flex min-w-0 flex-col justify-between gap-2 p-4 @3xl/overview:p-5'
          aria-busy={loading}
        >
          <dt className='flex min-h-6 flex-wrap items-center justify-between gap-x-2 text-sm'>
            <span className='flex items-center gap-2'>
              <Wallet
                className='hidden size-4 shrink-0 @lg/overview:block'
                aria-hidden='true'
              />
              {t('Credit remaining')}
            </span>
            <Button
              variant='link'
              size='sm'
              role='link'
              className='text-primary-foreground h-6 px-0 text-xs has-data-[icon=inline-end]:pr-0'
              render={<Link to='/wallet' />}
            >
              {t('Wallet')}
              <ArrowUpRight data-icon='inline-end' aria-hidden='true' />
            </Button>
          </dt>
          <dd className='text-2xl font-semibold tracking-tight [overflow-wrap:anywhere] tabular-nums @3xl/overview:text-3xl'>
            {loading ? (
              <Skeleton className='bg-primary-foreground/20 h-8 w-24 max-w-full' />
            ) : (
              formatQuota(props.remainQuota)
            )}
          </dd>
        </div>
        {items.map((item) => {
          const pending =
            loading || (item.key === 'todayUsage' && usageQuery.isPending)
          const failed = item.key === 'todayUsage' && usageQuery.isError
          let valueContent: ReactNode = item.value
          if (failed) valueContent = '—'
          if (pending) {
            valueContent = <Skeleton className='h-8 w-24 max-w-full' />
          }
          return (
            <div
              key={item.key}
              className='bg-card flex min-w-0 flex-col justify-between gap-2 p-4 @3xl/overview:p-5'
              aria-busy={pending}
            >
              <dt className='text-muted-foreground flex min-h-6 items-center gap-2 text-sm'>
                <item.icon
                  className='hidden size-4 shrink-0 @lg/overview:block'
                  aria-hidden='true'
                />
                {item.title}
              </dt>
              <dd className='text-2xl font-medium tracking-tight [overflow-wrap:anywhere] tabular-nums @3xl/overview:text-3xl'>
                {valueContent}
                {failed && (
                  <span className='text-muted-foreground ml-2 text-xs font-normal'>
                    {t('Unable to load usage')}
                  </span>
                )}
              </dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}
