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
import { useQueryClient, useIsFetching } from '@tanstack/react-query'
import { useNavigate, getRouteApi } from '@tanstack/react-router'
import type { Table } from '@tanstack/react-table'
import { useState, useEffect, useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { buildSearchParams } from '../lib/filter'
import { DEFAULT_LOG_RANGE_DAYS, getDefaultTimeRange } from '../lib/utils'
import { MJ_STATUS_MAPPINGS, TASK_STATUS_MAPPINGS } from '../constants'
import type { DrawingLogFilters, LogCategory, TaskLogFilters } from '../types'
import { useLogModelOptions } from '../hooks/use-log-model-options'
import { CompactDateTimeRangePicker } from './compact-date-time-range-picker'
import { Combobox } from '@/components/ui/combobox'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  LogsFilterField,
  LogsFilterInput,
  LogsFilterToolbar,
} from './logs-filter-toolbar'
import { useLogsViewScope } from './usage-logs-provider'

const route = getRouteApi('/_authenticated/usage-logs/$section')

type TaskLikeLogCategory = Extract<LogCategory, 'drawing' | 'task'>
type TaskLogsFilters = DrawingLogFilters | TaskLogFilters

interface TaskLogsFilterBarProps<TData> {
  table: Table<TData>
  logCategory: TaskLikeLogCategory
}

function getFilterValue(
  filters: TaskLogsFilters,
  logCategory: TaskLikeLogCategory
): string {
  if (logCategory === 'drawing') {
    return (filters as DrawingLogFilters).mjId || ''
  }
  return (filters as TaskLogFilters).taskId || ''
}

function setFilterValue(
  filters: TaskLogsFilters,
  logCategory: TaskLikeLogCategory,
  value: string
): TaskLogsFilters {
  if (logCategory === 'drawing') {
    return { ...filters, mjId: value }
  }
  return { ...filters, taskId: value }
}

export function TaskLogsFilterBar<TData>(props: TaskLogsFilterBarProps<TData>) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const searchParams = route.useSearch()
  const { isAdminView: isAdmin } = useLogsViewScope()
  const modelOptions = useLogModelOptions()
  const fetchingLogs = useIsFetching({ queryKey: ['logs', props.logCategory] })

  const [filters, setFilters] = useState<TaskLogsFilters>({})

  useEffect(() => {
    const baseFilters = {
      startTime:
        searchParams.startTime != null
          ? new Date(searchParams.startTime)
          : undefined,
      endTime:
        searchParams.endTime != null
          ? new Date(searchParams.endTime)
          : undefined,
      ...(searchParams.channel
        ? { channel: String(searchParams.channel) }
        : {}),
      ...(searchParams.model ? { model: searchParams.model } : {}),
      ...(searchParams.status ? { status: searchParams.status } : {}),
    }
    const next: TaskLogsFilters =
      props.logCategory === 'drawing'
        ? {
            ...baseFilters,
            ...(searchParams.filter ? { mjId: searchParams.filter } : {}),
          }
        : {
            ...baseFilters,
            ...(searchParams.filter ? { taskId: searchParams.filter } : {}),
          }

    setFilters(next)
  }, [
    props.logCategory,
    searchParams.startTime,
    searchParams.endTime,
    searchParams.channel,
    searchParams.model,
    searchParams.status,
    searchParams.filter,
  ])

  const handleChange = useCallback(
    (field: keyof TaskLogsFilters, value: Date | string | undefined) => {
      setFilters((prev) => ({ ...prev, [field]: value }))
    },
    []
  )

  const handleApply = useCallback(
    (nextFilters: TaskLogsFilters = filters) => {
      const filterParams = buildSearchParams(nextFilters, props.logCategory)
      navigate({
        to: '/usage-logs/$section',
        params: { section: props.logCategory },
        search: { ...filterParams, page: 1, pageSize: searchParams.pageSize },
      })
      queryClient.invalidateQueries({ queryKey: ['logs', props.logCategory] })
    },
    [filters, navigate, props.logCategory, queryClient, searchParams.pageSize]
  )

  const handleReset = () => {
    setFilters({})
    handleApply({})
  }

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') handleApply()
    },
    [handleApply]
  )

  const handleFilterChange = useCallback(
    (value: string) => {
      setFilters((prev) => setFilterValue(prev, props.logCategory, value))
    },
    [props.logCategory]
  )

  const filterValue = getFilterValue(filters, props.logCategory)
  const placeholder = t('Filter by task ID')
  const hasCustomRange = filters.startTime != null || filters.endTime != null
  const hasActiveFilters =
    hasCustomRange ||
    searchParams.startTime != null ||
    searchParams.endTime != null ||
    !!filterValue ||
    !!filters.model ||
    !!filters.status ||
    !!filters.channel
  const statusOptions = useMemo(() => {
    const mappings =
      props.logCategory === 'drawing'
        ? MJ_STATUS_MAPPINGS
        : TASK_STATUS_MAPPINGS
    return [
      { value: 'all', label: t('All Status') },
      ...Object.entries(mappings).map(([value, config]) => ({
        value,
        label: t(config.label),
      })),
    ]
  }, [props.logCategory, t])
  const defaultRange = hasCustomRange ? undefined : getDefaultTimeRange()
  const dateRangeFilter = (
    <LogsFilterField wide>
      <CompactDateTimeRangePicker
        start={filters.startTime ?? defaultRange?.start}
        end={filters.endTime ?? defaultRange?.end}
        rollingRangeDays={DEFAULT_LOG_RANGE_DAYS}
        isRollingRange={!hasCustomRange}
        onChange={({ start, end }) =>
          handleApply({ ...filters, startTime: start, endTime: end })
        }
      />
    </LogsFilterField>
  )
  const taskIdFilter = (
    <LogsFilterField>
      <LogsFilterInput
        aria-label={t('Task ID')}
        placeholder={placeholder}
        value={filterValue}
        onChange={(e) => handleFilterChange(e.target.value)}
        onKeyDown={handleKeyDown}
      />
    </LogsFilterField>
  )
  const modelFilter = (
    <LogsFilterField>
      <Combobox
        options={modelOptions}
        aria-label={t('Model')}
        emptyText={t('No models found.')}
        placeholder={t('Model')}
        className='h-8 min-w-0 text-sm leading-5'
        value={filters.model || ''}
        onValueChange={(value) => handleChange('model', value ?? '')}
        onKeyDown={handleKeyDown}
      />
    </LogsFilterField>
  )
  const statusFilter = (
    <LogsFilterField>
      <Select
        items={statusOptions}
        value={filters.status || 'all'}
        onValueChange={(value) => {
          const selected = value == null ? 'all' : String(value)
          handleChange('status', selected === 'all' ? '' : selected)
        }}
      >
        <SelectTrigger aria-label={t('Status')}>
          <SelectValue placeholder={t('All Status')} />
        </SelectTrigger>
        <SelectContent>
          {statusOptions.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </LogsFilterField>
  )
  const channelFilter = isAdmin ? (
    <LogsFilterField>
      <LogsFilterInput
        aria-label={t('Channel ID')}
        placeholder={t('Channel ID')}
        value={filters.channel || ''}
        onChange={(e) => handleChange('channel', e.target.value)}
        onKeyDown={handleKeyDown}
      />
    </LogsFilterField>
  ) : null

  return (
    <LogsFilterToolbar
      table={props.table}
      compactFilters
      compactMobile
      primaryFilters={
        <>
          {dateRangeFilter}
          {modelFilter}
          {statusFilter}
          {taskIdFilter}
        </>
      }
      advancedFilters={channelFilter}
      hasAdvancedActiveFilters={!!filters.channel}
      advancedFilterCount={filters.channel ? 1 : 0}
      mobilePinnedFilters={
        <div className='grid gap-2'>
          {dateRangeFilter}
          {modelFilter}
          {statusFilter}
          {taskIdFilter}
        </div>
      }
      mobileFilters={channelFilter}
      hasActiveFilters={hasActiveFilters}
      onSearch={() => handleApply()}
      searchLoading={fetchingLogs > 0}
      onReset={handleReset}
    />
  )
}
