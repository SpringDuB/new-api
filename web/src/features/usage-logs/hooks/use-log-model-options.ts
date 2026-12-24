import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { requireServerSuccess } from '@/lib/server-error-message'

import { getLogModels } from '../api'
import { useLogsViewScope } from '../components/usage-logs-provider'

function getTodayRange() {
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setHours(23, 59, 59, 999)
  return { start, end }
}

export function useLogModelOptions() {
  const { t } = useTranslation()
  const { isAdminView } = useLogsViewScope()
  const [today, setToday] = useState(() => new Date().toDateString())
  const { start, end } = useMemo(getTodayRange, [today])

  useEffect(() => {
    const now = new Date()
    const nextMidnight = new Date(now)
    nextMidnight.setHours(24, 0, 0, 0)
    const timer = window.setTimeout(
      () => setToday(new Date().toDateString()),
      nextMidnight.getTime() - now.getTime()
    )
    return () => window.clearTimeout(timer)
  }, [today])

  const startTimestamp = Math.floor(start.getTime() / 1000)
  const endTimestamp = Math.floor(end.getTime() / 1000)
  const { data: models = [] } = useQuery({
    queryKey: ['log-models', isAdminView, startTimestamp, endTimestamp],
    queryFn: async () =>
      requireServerSuccess(
        await getLogModels(
          { start_timestamp: startTimestamp, end_timestamp: endTimestamp },
          isAdminView
        )
      ).data ?? [],
    staleTime: 60_000,
    refetchInterval: 60_000,
  })

  return useMemo(
    () => [
      { value: '', label: t('All Models') },
      ...(Array.isArray(models) ? models : []).map((model) => ({
        value: model,
        label: model,
      })),
    ],
    [models, t]
  )
}
