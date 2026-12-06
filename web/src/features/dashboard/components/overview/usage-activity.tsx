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
import dayjs from 'dayjs'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { useStatus } from '@/hooks/use-status'
import { toIntlLocale } from '@/i18n/languages'
import {
  formatQuotaWithCurrency,
  isCurrencyDisplayEnabled,
} from '@/lib/currency'
import { formatCompactNumber, formatNumber } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'
import { useSystemConfigStore } from '@/stores/system-config-store'

import { getUserQuotaDates } from '../../api'
import { PanelWrapper } from '../ui/panel-wrapper'

const MAX_ACTIVITY_DAYS = 7
const MODEL_LIMIT = 4
const SECONDS_PER_DAY = 24 * 60 * 60

export function UsageActivity() {
  const { t, i18n } = useTranslation()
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
  const { daily, topModels, peak, total } = useMemo(() => {
    const daily = Array.from({ length: days }, (_, index) => ({
      date: dayjs.unix(startOfFirstDay).add(index, 'day').startOf('day'),
      count: 0,
    }))
    const dayByTimestamp = new Map(
      daily.map((entry) => [entry.date.unix(), entry])
    )
    const models = new Map<
      string,
      { name: string; count: number; quota: number }
    >()
    let total = 0
    let peak = 0
    for (const row of activityQuery.data?.data ?? []) {
      const entry = dayByTimestamp.get(
        dayjs.unix(row.created_at).startOf('day').unix()
      )
      if (!entry) continue
      const count = row.count ?? 0
      entry.count += count
      total += count
      peak = Math.max(peak, entry.count)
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
    const topModels = [...models.values()]
      .filter((model) => model.count > 0)
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, locale))
      .slice(0, MODEL_LIMIT)
    return { daily, topModels, peak, total }
  }, [activityQuery.data, days, locale, startOfFirstDay])

  const monthAndDay = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
  })
  const noUsage = activityQuery.isSuccess && total === 0

  return (
    <PanelWrapper
      title={<h2>{t('Usage')}</h2>}
      description={
        loading
          ? undefined
          : monthAndDay.formatRange(
              dayjs.unix(startOfFirstDay).toDate(),
              dayjs.unix(end).toDate()
            )
      }
      loading={activityQuery.isPending}
      empty={noUsage}
      emptyMessage={t('No recent usage')}
      height='h-28'
      className='@container/usage'
    >
      {activityQuery.isError ? (
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <p role='status' className='text-muted-foreground text-sm'>
            {t('Unable to load usage')}
          </p>
          <Button
            size='sm'
            variant='outline'
            onClick={() => void activityQuery.refetch()}
          >
            {t('Retry')}
          </Button>
        </div>
      ) : (
        <div className='grid min-w-0 gap-5 @2xl/usage:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]'>
          <section aria-label={t('Requests')} className='min-w-0'>
            <div className='mb-2 flex flex-wrap items-baseline justify-between gap-x-3'>
              <h3 className='text-muted-foreground text-xs font-medium'>
                {t('Requests')}
              </h3>
              <span className='font-mono text-xl font-semibold tabular-nums'>
                {formatNumber(total, locale)}
              </span>
            </div>
            <ol className='flex gap-1.5 sm:gap-2'>
              {daily.map(({ date, count }) => (
                <li
                  key={date.unix()}
                  className='flex min-w-0 flex-1 flex-col items-center gap-1'
                  title={`${monthAndDay.format(date.toDate())} · ${formatNumber(count, locale)}`}
                >
                  <span className='sr-only'>
                    {monthAndDay.format(date.toDate())} ·{' '}
                    {formatNumber(count, locale)}
                  </span>
                  <span
                    aria-hidden='true'
                    className='text-muted-foreground max-w-full truncate text-xs tabular-nums'
                  >
                    {formatCompactNumber(count, locale)}
                  </span>
                  <div
                    aria-hidden='true'
                    className='bg-muted/70 relative h-20 w-full max-w-16 overflow-hidden rounded-sm'
                  >
                    <div
                      className='bg-primary/80 absolute inset-x-0 bottom-0 rounded-sm'
                      style={{
                        height: `${peak > 0 ? (count / peak) * 100 : 0}%`,
                      }}
                    />
                  </div>
                  <time
                    aria-hidden='true'
                    dateTime={date.format('YYYY-MM-DD')}
                    className='text-muted-foreground text-xs tabular-nums'
                  >
                    {formatNumber(date.date(), locale)}
                  </time>
                </li>
              ))}
            </ol>
          </section>
          {topModels.length > 0 && (
            <section aria-label={t('Top models')} className='min-w-0'>
              <h3 className='text-muted-foreground text-xs font-medium'>
                {t('Top models')}
              </h3>
              <Table className='table-fixed [&_td]:text-xs [&_th]:text-xs'>
                <TableHeader>
                  <TableRow>
                    <TableHead
                      scope='col'
                      className='text-muted-foreground h-7 pl-0'
                    >
                      {t('Model')}
                    </TableHead>
                    <TableHead
                      scope='col'
                      className='text-muted-foreground h-7 w-[26%] text-right'
                    >
                      {t('Requests')}
                    </TableHead>
                    <TableHead
                      scope='col'
                      className='text-muted-foreground h-7 w-[24%] pr-0 text-right'
                    >
                      {isCurrencyDisplayEnabled() ? t('Cost') : t('Quota')}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className='[&>tr]:h-8'>
                  {topModels.map((model) => (
                    <TableRow key={model.name}>
                      <TableCell
                        className='truncate py-1.5 pl-0'
                        title={model.name}
                      >
                        {model.name}
                      </TableCell>
                      <TableCell className='py-1.5 text-right'>
                        {formatNumber(model.count, locale)}
                      </TableCell>
                      <TableCell className='py-1.5 pr-0 text-right'>
                        {formatQuotaWithCurrency(model.quota, { locale })}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </section>
          )}
        </div>
      )}
    </PanelWrapper>
  )
}
