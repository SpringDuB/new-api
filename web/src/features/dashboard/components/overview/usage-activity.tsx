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
import dayjs from 'dayjs'
import { ArrowDown, ArrowRight, ChartColumn } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { StaticDataTable } from '@/components/data-table'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useStatus } from '@/hooks/use-status'
import { toIntlLocale } from '@/i18n/languages'
import {
  formatQuotaWithCurrency,
  isCurrencyDisplayEnabled,
} from '@/lib/currency'
import { formatCompactNumber, formatNumber } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/auth-store'
import { useSystemConfigStore } from '@/stores/system-config-store'

import { getUserQuotaDates } from '../../api'
import { PanelWrapper } from '../ui/panel-wrapper'

const MAX_ACTIVITY_DAYS = 7
const MODEL_LIMIT = 4
const SECONDS_PER_DAY = 24 * 60 * 60

export function UsageActivity() {
  const { t, i18n } = useTranslation()
  const [metric, setMetric] = useState<'count' | 'quota'>('quota')
  const userId = useAuthStore((state) => state.auth.user?.id)
  const { status, loading } = useStatus()
  useSystemConfigStore((state) => state.config.currency)
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const maxRangeDays = Math.max(1, status?.log_max_range_days ?? 1)
  const days = Math.min(MAX_ACTIVITY_DAYS, maxRangeDays)
  const today = dayjs()
  const end = today.endOf('day').unix()
  const startOfFirstDay = today
    .subtract(days - 1, 'day')
    .startOf('day')
    .unix()
  const start = Math.max(startOfFirstDay, end - maxRangeDays * SECONDS_PER_DAY)
  const activityQuery = useQuery({
    queryKey: ['dashboard', 'overview', 'usage-activity', userId, start, end],
    queryFn: async () =>
      requireServerSuccess(
        await getUserQuotaDates({ start_timestamp: start, end_timestamp: end })
      ),
    enabled: userId != null && !loading,
    staleTime: 60_000,
    meta: { errorToast: false },
  })
  const { daily, models } = useMemo(() => {
    const daily = Array.from({ length: days }, (_, index) => ({
      date: dayjs.unix(startOfFirstDay).add(index, 'day').startOf('day'),
      count: 0,
      quota: 0,
    }))
    const dayByTimestamp = new Map(
      daily.map((entry) => [entry.date.unix(), entry])
    )
    const models = new Map<
      string,
      { name: string; count: number; quota: number }
    >()
    for (const row of activityQuery.data?.data ?? []) {
      const entry = dayByTimestamp.get(
        dayjs.unix(row.created_at).startOf('day').unix()
      )
      if (!entry) continue
      const count = row.count ?? 0
      entry.count += count
      entry.quota += row.quota ?? 0
      if (row.model_name) {
        const model = models.get(row.model_name) ?? {
          name: row.model_name,
          count: 0,
          quota: 0,
        }
        model.count += count
        model.quota += row.quota ?? 0
        models.set(model.name, model)
      }
    }
    return { daily, models: [...models.values()] }
  }, [activityQuery.data, days, startOfFirstDay])

  const topModels = useMemo(
    () =>
      models
        .filter((model) => model.count > 0 || model.quota > 0)
        .sort(
          (a, b) =>
            b[metric] - a[metric] ||
            b.count - a.count ||
            a.name.localeCompare(b.name, locale)
        )
        .slice(0, MODEL_LIMIT),
    [models, metric, locale]
  )
  const total = daily.reduce((sum, day) => sum + day[metric], 0)
  const peak = Math.max(...daily.map((day) => day[metric]))
  const hasUsage = daily.some((day) => day.count > 0 || day.quota > 0)
  const quotaLabel = isCurrencyDisplayEnabled() ? t('Cost') : t('Quota')
  const metricLabel = metric === 'count' ? t('Requests') : quotaLabel
  const monthAndDay = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
  })

  return (
    <PanelWrapper
      title={<h2 className='text-base font-semibold'>{t('Usage trends')}</h2>}
      description={
        loading
          ? undefined
          : monthAndDay.formatRange(
              dayjs.unix(startOfFirstDay).toDate(),
              dayjs.unix(end).toDate()
            )
      }
      loading={activityQuery.isPending}
      height='h-52'
      className='@container/usage min-w-0 rounded-xl shadow-none'
      headerActions={
        activityQuery.isSuccess && hasUsage ? (
          <ToggleGroup
            aria-label={t('Usage metric')}
            size='sm'
            spacing={1}
            className='bg-muted [&_[aria-pressed=true]]:bg-card flex-wrap rounded-lg p-0.5 [&_[aria-pressed=true]]:shadow-xs'
            value={[metric]}
            onValueChange={([value]) => {
              if (value === 'count' || value === 'quota') setMetric(value)
            }}
          >
            <ToggleGroupItem value='count'>{t('Requests')}</ToggleGroupItem>
            <ToggleGroupItem value='quota'>{quotaLabel}</ToggleGroupItem>
          </ToggleGroup>
        ) : undefined
      }
    >
      {activityQuery.isError && (
        <div role='status'>
          <ErrorState
            title={t('Unable to load usage')}
            onRetry={() => void activityQuery.refetch()}
            className='min-h-40 p-2'
          />
        </div>
      )}
      {activityQuery.isSuccess && !hasUsage && (
        <EmptyState
          icon={ChartColumn}
          title={t('No recent usage')}
          description={t(
            'Send a request to see daily usage and model rankings.'
          )}
          className='min-h-40 p-2'
          action={
            <Button
              role='link'
              size='sm'
              variant='outline'
              className='h-auto max-w-full py-1.5 whitespace-normal'
              render={<Link to='/playground' />}
            >
              {t('Open Playground')}
              <ArrowRight data-icon='inline-end' aria-hidden='true' />
            </Button>
          }
        />
      )}
      {activityQuery.isSuccess && hasUsage && (
        <div
          className={cn(
            'grid min-w-0 gap-5',
            topModels.length > 0 && '@2xl/usage:grid-cols-[1.15fr_1fr]'
          )}
        >
          <section
            aria-label={metricLabel}
            className='flex min-w-0 flex-col justify-between gap-4'
          >
            <div
              className='flex flex-wrap items-baseline gap-x-2'
              aria-live='polite'
            >
              <span className='text-2xl font-semibold tracking-tight [overflow-wrap:anywhere] tabular-nums'>
                {metric === 'count'
                  ? formatNumber(total, locale)
                  : formatQuotaWithCurrency(total, { locale })}
              </span>
              <h3 className='text-muted-foreground text-sm'>{metricLabel}</h3>
            </div>
            <ol className='flex gap-1.5 overflow-x-auto tabular-nums'>
              {daily.map((day) => {
                const value = day[metric]
                const formatted =
                  metric === 'count'
                    ? formatNumber(value, locale)
                    : formatQuotaWithCurrency(value, { locale })
                const label = `${monthAndDay.format(day.date.toDate())} · ${formatted}`
                return (
                  <li
                    key={day.date.unix()}
                    className='flex min-w-max flex-1 flex-col items-center gap-2'
                    title={label}
                  >
                    <span className='sr-only'>{label}</span>
                    <span
                      aria-hidden='true'
                      className='text-muted-foreground text-xs'
                    >
                      {metric === 'count'
                        ? formatCompactNumber(value, locale)
                        : formatted}
                    </span>
                    <div
                      aria-hidden='true'
                      className='bg-muted relative h-28 w-3/4 max-w-12 overflow-hidden rounded-md'
                    >
                      <div
                        className='bg-primary/85 absolute inset-x-0 bottom-0 rounded-md motion-safe:transition-[height]'
                        style={{
                          height: `${peak > 0 ? (value / peak) * 100 : 0}%`,
                        }}
                      />
                    </div>
                    <time
                      aria-hidden='true'
                      dateTime={day.date.format('YYYY-MM-DD')}
                      className='text-muted-foreground text-xs'
                    >
                      {formatNumber(day.date.date(), locale)}
                    </time>
                  </li>
                )
              })}
            </ol>
          </section>
          {topModels.length > 0 && (
            <section
              aria-label={t('Model ranking')}
              className='min-w-0 border-t pt-4 @2xl/usage:border-s @2xl/usage:border-t-0 @2xl/usage:ps-5 @2xl/usage:pt-0'
            >
              <h3 className='text-sm font-semibold'>{t('Model ranking')}</h3>
              <StaticDataTable
                className='mt-1 rounded-none border-0'
                tableClassName='[&_td]:text-[0.8125rem] [&_th]:text-xs'
              >
                <TableHeader>
                  <TableRow>
                    <TableHead
                      scope='col'
                      className='text-muted-foreground h-8 ps-0'
                    >
                      {t('Model')}
                    </TableHead>
                    <TableHead
                      scope='col'
                      aria-sort={metric === 'count' ? 'descending' : undefined}
                      className='text-muted-foreground h-8 w-px text-end'
                    >
                      {metric === 'count' && (
                        <ArrowDown
                          className='me-1 inline size-3'
                          aria-hidden='true'
                        />
                      )}
                      {t('Requests')}
                    </TableHead>
                    <TableHead
                      scope='col'
                      aria-sort={metric === 'quota' ? 'descending' : undefined}
                      className='text-muted-foreground h-8 w-px pe-0 text-end'
                    >
                      {metric === 'quota' && (
                        <ArrowDown
                          className='me-1 inline size-3'
                          aria-hidden='true'
                        />
                      )}
                      {quotaLabel}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className='[&>tr]:h-10'>
                  {topModels.map((model) => (
                    <TableRow key={model.name}>
                      <TableCell
                        className='max-w-0 min-w-24 truncate ps-0'
                        title={model.name}
                      >
                        {model.name}
                      </TableCell>
                      <TableCell className='text-end'>
                        {formatNumber(model.count, locale)}
                      </TableCell>
                      <TableCell className='pe-0 text-end'>
                        {formatQuotaWithCurrency(model.quota, { locale })}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </StaticDataTable>
            </section>
          )}
        </div>
      )}
    </PanelWrapper>
  )
}
