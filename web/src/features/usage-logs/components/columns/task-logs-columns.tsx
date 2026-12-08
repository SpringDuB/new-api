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
import { ViewIcon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import type { ColumnDef } from '@tanstack/react-table'
/* eslint-disable react-refresh/only-export-components */
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { TruncatedCell } from '@/components/data-table'
import { StatusBadge } from '@/components/status-badge'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { getUserAvatarFallback, getUserAvatarStyle } from '@/lib/avatar'
import { formatLogQuota, formatTimestampToDate } from '@/lib/format'
import { translateServerText } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'

import { taskStatusMapper } from '../../lib/mappers'
import type { TaskLog } from '../../types'
import { TaskDetailsDialog } from '../dialogs/task-details-dialog'
import { ModelBadge } from '../model-badge'
import { TaskArtifactsCell } from '../task-artifacts'
import { useUsageLogsContext } from '../usage-logs-provider'
import {
  createDurationColumn,
  createChannelColumn,
  createProgressColumn,
} from './column-helpers'

function TaskDetailsCell(props: {
  log: TaskLog
  isAdmin: boolean
  isRoot: boolean
}) {
  const { t } = useTranslation()
  const [dialogOpen, setDialogOpen] = useState(false)

  return (
    <>
      <div className='flex max-w-36 min-w-0 items-center gap-1.5'>
        <Button
          type='button'
          variant='ghost'
          size='icon-xs'
          className='shrink-0'
          aria-label={t('View details')}
          title={t('View details')}
          onClick={() => setDialogOpen(true)}
        >
          <HugeiconsIcon
            icon={ViewIcon}
            className='size-3'
            strokeWidth={2}
            aria-hidden='true'
          />
        </Button>
        {props.log.fail_reason ? (
          <TruncatedCell className='text-destructive text-xs' tabIndex={0}>
            {translateServerText(t, props.log.fail_reason)}
          </TruncatedCell>
        ) : null}
      </div>
      <TaskDetailsDialog
        log={props.log}
        isAdmin={props.isAdmin}
        isRoot={props.isRoot}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
      />
    </>
  )
}

export function useTaskLogsColumns(
  isAdmin: boolean,
  isRoot: boolean,
  imageLogs = false
): ColumnDef<TaskLog>[] {
  const { t } = useTranslation()
  return useMemo(() => {
    const columns: ColumnDef<TaskLog>[] = [
      {
        accessorKey: 'submit_time',
        header: t('Submit Time'),
        cell: ({ row }) => (
          <span className='font-mono text-xs tabular-nums'>
            {formatTimestampToDate(row.original.submit_time, 'seconds')}
          </span>
        ),
        size: 156,
      },
      {
        id: 'model',
        header: t('Model'),
        accessorFn: (row) => row.properties?.origin_model_name || '-',
        cell: ({ row }) => {
          const name = row.original.properties?.origin_model_name
          return name ? (
            <div className='max-w-52 min-w-0'>
              <ModelBadge modelName={name} truncateText showFallbackIcon />
            </div>
          ) : (
            <span className='text-muted-foreground'>-</span>
          )
        },
        size: 180,
      },
      {
        accessorKey: 'status',
        header: t('Status'),
        cell: ({ row }) => {
          const status = row.getValue('status') as string
          return (
            <StatusBadge
              label={t(
                taskStatusMapper.getLabel(status, status || 'Submitting')
              )}
              variant={taskStatusMapper.getVariant(status)}
              size='sm'
              copyable={false}
            />
          )
        },
        size: 112,
      },
    ]

    if (imageLogs) {
      columns.push({
        id: 'request_mode',
        header: t('Request type'),
        accessorFn: (row) => row.request_mode || '-',
        cell: ({ row }) => {
          if (row.original.request_mode === 'synchronous') {
            return t('Synchronous')
          }
          if (row.original.request_mode === 'asynchronous') {
            return t('Asynchronous')
          }
          return '-'
        },
        size: 110,
      })
    }

    columns.push(
      {
        id: 'artifacts',
        header: t('Artifacts'),
        cell: ({ row }) => (
          <TaskArtifactsCell key={row.original.task_id} log={row.original} />
        ),
        size: 88,
        maxSize: 140,
      },
      {
        accessorKey: 'fail_reason',
        header: t('Details'),
        cell: ({ row }) => (
          <TaskDetailsCell
            key={row.original.task_id}
            log={row.original}
            isAdmin={isAdmin}
            isRoot={isRoot}
          />
        ),
        size: 100,
        maxSize: 160,
      },
      {
        accessorKey: 'task_id',
        header: t('Task ID'),
        cell: ({ row }) => {
          const taskId = row.getValue('task_id') as string
          if (!taskId) {
            return <span className='text-muted-foreground/60 text-xs'>-</span>
          }
          return (
            <StatusBadge
              label={taskId}
              copyText={taskId}
              variant='neutral'
              size='sm'
              showDot={false}
              className='max-w-36 font-mono'
            />
          )
        },
        meta: { mobileTitle: true },
        size: 150,
      },
      {
        ...createDurationColumn<TaskLog>({
          submitTimeKey: 'submit_time',
          finishTimeKey: 'finish_time',
          unit: 'seconds',
          headerLabel: t('Duration'),
          warningThresholdSec: 300,
        }),
        size: 84,
      },
      {
        ...createProgressColumn<TaskLog>({ headerLabel: t('Progress') }),
        size: 80,
      }
    )

    if (isAdmin) {
      columns.push(
        {
          ...createChannelColumn<TaskLog>({ headerLabel: t('Channel') }),
          size: 84,
        },
        {
          id: 'user',
          header: t('User'),
          accessorFn: (row) => row.username || row.user_id,
          cell: function UserCell({ row }) {
            const {
              sensitiveVisible,
              setSelectedUserId,
              setUserInfoDialogOpen,
            } = useUsageLogsContext()
            const log = row.original
            const displayName = log.username || String(log.user_id || '?')

            return (
              <button
                type='button'
                className='flex items-center gap-1.5 text-left'
                onClick={(e) => {
                  e.stopPropagation()
                  setSelectedUserId(log.user_id)
                  setUserInfoDialogOpen(true)
                }}
              >
                <Avatar className='ring-border/60 size-6 ring-1 max-sm:hidden'>
                  <AvatarFallback
                    className={cn(
                      'text-[11px] font-semibold',
                      !sensitiveVisible && 'bg-muted text-muted-foreground'
                    )}
                    style={
                      sensitiveVisible
                        ? getUserAvatarStyle(displayName)
                        : undefined
                    }
                  >
                    {sensitiveVisible
                      ? getUserAvatarFallback(displayName)
                      : '•'}
                  </AvatarFallback>
                </Avatar>
                <span className='text-muted-foreground max-w-28 truncate text-sm hover:underline'>
                  {sensitiveVisible ? displayName : '••••'}
                </span>
              </button>
            )
          },
          size: 100,
        },
        {
          id: 'cost',
          header: t('Cost'),
          cell: function CostCell({ row }) {
            const { sensitiveVisible } = useUsageLogsContext()
            return sensitiveVisible
              ? formatLogQuota(row.original.quota)
              : '••••'
          },
          size: 94,
        },
        {
          id: 'plugin',
          header: t('Plugin'),
          accessorFn: (row) => row.admin_info?.task_plugin?.key ?? '',
          cell: ({ row }) => {
            const plugin = row.original.admin_info?.task_plugin
            return plugin ? (
              <TruncatedCell className='max-w-32' tabIndex={0}>
                {plugin.name || plugin.key}
              </TruncatedCell>
            ) : (
              '—'
            )
          },
          size: 114,
        }
      )
    }

    return columns
  }, [t, isAdmin, isRoot, imageLogs])
}
