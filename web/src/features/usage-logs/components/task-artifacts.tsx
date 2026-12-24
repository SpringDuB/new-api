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
import {
  Alert02Icon,
  Download01Icon,
  File01Icon,
  Image01Icon,
  MusicNote01Icon,
  RefreshIcon,
  Video01Icon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { requireServerSuccess } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'

import { getTaskArtifacts } from '../api'
import {
  resolveTaskPreviewMode,
  shouldLoadTaskArtifacts,
} from '../lib/task-artifacts'
import type {
  TaskArtifact,
  TaskArtifactArchiveStatus,
  TaskArtifactType,
  TaskLog,
} from '../types'
import { AudioClipList } from './dialogs/audio-preview-dialog'
import { ImageDialog } from './dialogs/image-dialog'

function artifactIcon(type: TaskArtifactType) {
  switch (type) {
    case 'image':
      return Image01Icon
    case 'video':
      return Video01Icon
    case 'audio':
      return MusicNote01Icon
    case 'file':
      return File01Icon
  }
}

function artifactTypeLabel(type: TaskArtifactType): string {
  switch (type) {
    case 'image':
      return 'Image'
    case 'video':
      return 'Video'
    case 'audio':
      return 'Audio'
    case 'file':
      return 'File'
  }
}

function ArtifactMedia(props: {
  artifact: TaskArtifact
  mediaUrl: string
  onError: () => void
  onPreview: (key: string) => void
}) {
  const { t } = useTranslation()
  if (props.artifact.type === 'image') {
    return (
      <Button
        type='button'
        variant='ghost'
        className='h-auto w-full cursor-zoom-in p-0'
        aria-label={`${t('Image Preview')} ${props.artifact.key}`}
        aria-haspopup='dialog'
        onClick={() => props.onPreview(props.artifact.key)}
      >
        <img
          src={props.mediaUrl}
          alt={props.artifact.key}
          loading='lazy'
          className='max-h-[60vh] w-full rounded-md object-contain'
          onError={props.onError}
        />
      </Button>
    )
  }
  if (props.artifact.type === 'video') {
    return (
      <video
        src={props.mediaUrl}
        controls
        preload='metadata'
        className='max-h-[60vh] w-full rounded-md bg-black'
        onError={props.onError}
      />
    )
  }
  if (props.artifact.type === 'audio') {
    return (
      <audio
        src={props.mediaUrl}
        aria-label={props.artifact.key}
        controls
        preload='none'
        className='w-full'
        onError={props.onError}
      />
    )
  }
  return null
}

function MediaFailure(props: { onRetry: () => void }) {
  const { t } = useTranslation()
  return (
    <Alert variant='destructive'>
      <HugeiconsIcon icon={Alert02Icon} strokeWidth={2} aria-hidden='true' />
      <AlertTitle>{t('Media preview failed. Please try again.')}</AlertTitle>
      <AlertDescription>{t('Preview unavailable')}</AlertDescription>
      <AlertAction>
        <Button
          type='button'
          variant='outline'
          size='xs'
          onClick={props.onRetry}
        >
          <HugeiconsIcon
            icon={RefreshIcon}
            strokeWidth={2}
            data-icon='inline-start'
          />
          {t('Retry')}
        </Button>
      </AlertAction>
    </Alert>
  )
}

function isReady(artifact: TaskArtifact): boolean {
  return (
    !!artifact.content_url &&
    (!artifact.archive_status || artifact.archive_status === 'completed')
  )
}

function ArtifactDownload(props: { artifact: TaskArtifact }) {
  const { t } = useTranslation()
  return (
    <Button
      variant='outline'
      size='sm'
      nativeButton={false}
      aria-label={t('Download')}
      render={
        <a
          href={props.artifact.content_url}
          download={props.artifact.key}
          target='_blank'
          rel='noopener noreferrer'
        />
      }
    >
      <HugeiconsIcon
        icon={Download01Icon}
        data-icon='inline-start'
        aria-hidden='true'
      />
      <span>{t('Download')}</span>
    </Button>
  )
}

function TaskArtifactCard(props: {
  artifact: TaskArtifact
  onPreview: (key: string) => void
  mediaFailed: boolean
  onMediaFailureChange: (artifact: TaskArtifact, failed: boolean) => void
}) {
  const { t } = useTranslation()
  const icon = artifactIcon(props.artifact.type)
  const isVisualArtifact =
    props.artifact.type === 'image' || props.artifact.type === 'video'

  let cardContent = (
    <div
      className={cn(
        'bg-muted/40 text-muted-foreground flex items-center justify-center rounded-md',
        isVisualArtifact ? 'aspect-video min-h-48' : 'min-h-20'
      )}
    >
      <HugeiconsIcon icon={icon} className='size-6' strokeWidth={1.5} />
    </div>
  )
  const status = props.artifact.archive_status
  const ready = isReady(props.artifact)
  if (status === 'pending' || status === 'archiving') {
    cardContent = (
      <LoadingState inline message={t('Artifacts are being archived')} />
    )
  } else if (status && status !== 'completed') {
    cardContent = (
      <ErrorState
        className='min-h-20'
        title={
          status === 'expired'
            ? t('The 15-day retention period for this media has ended.')
            : t('Artifact archival failed')
        }
      />
    )
  } else if (!ready) {
    cardContent = (
      <ErrorState className='min-h-20' title={t('Preview unavailable')} />
    )
  } else if (props.mediaFailed) {
    cardContent = (
      <MediaFailure
        onRetry={() => props.onMediaFailureChange(props.artifact, false)}
      />
    )
  } else if (props.artifact.type !== 'file') {
    cardContent = (
      <ArtifactMedia
        key={props.artifact.content_url}
        artifact={props.artifact}
        mediaUrl={props.artifact.content_url}
        onError={() => props.onMediaFailureChange(props.artifact, true)}
        onPreview={props.onPreview}
      />
    )
  }

  return (
    <Card size='sm'>
      <CardHeader>
        <CardTitle className='flex min-w-0 items-center gap-1.5'>
          <HugeiconsIcon
            icon={icon}
            className='size-4 shrink-0'
            strokeWidth={2}
            aria-hidden='true'
          />
          <span className='truncate'>
            {t(artifactTypeLabel(props.artifact.type))}
          </span>
        </CardTitle>
        <CardDescription className='min-w-0'>
          <span className='block truncate font-mono text-xs'>
            {props.artifact.key}
          </span>
          {props.artifact.mime_type ? (
            <span className='block truncate font-mono text-[11px]'>
              {props.artifact.mime_type}
            </span>
          ) : null}
        </CardDescription>
      </CardHeader>
      <CardContent>{cardContent}</CardContent>
      {ready && (
        <CardFooter>
          <ArtifactDownload artifact={props.artifact} />
        </CardFooter>
      )}
    </Card>
  )
}

interface TaskArtifactsProps {
  taskId: string
  enabled: boolean
  emptyContent?: (legacyContentUrl: string) => React.ReactNode
}

function RefreshPreview(props: { pending: boolean; onClick: () => void }) {
  const { t } = useTranslation()
  return (
    <Button
      type='button'
      variant='outline'
      size='sm'
      disabled={props.pending}
      onClick={props.onClick}
    >
      {props.pending ? (
        <Spinner data-icon='inline-start' />
      ) : (
        <HugeiconsIcon
          icon={RefreshIcon}
          data-icon='inline-start'
          aria-hidden='true'
        />
      )}
      {t('Refresh preview')}
    </Button>
  )
}

export function TaskArtifacts(props: TaskArtifactsProps) {
  const { t } = useTranslation()
  const artifactsQuery = useQuery({
    queryKey: ['usage-logs', 'task-artifacts', props.taskId],
    queryFn: async () =>
      requireServerSuccess(await getTaskArtifacts(props.taskId)),
    enabled: props.enabled,
    retry: false,
    // A user can open the log before the response observer publishes its
    // results. Reopening an incomplete batch must fetch its latest state.
    staleTime: (query) => {
      const data = query.state.data
      if (
        !data?.artifacts.length ||
        data.hasInvalidArtifacts ||
        (data.archiveStatus && data.archiveStatus !== 'completed') ||
        data.artifacts.some((item) => !isReady(item))
      ) {
        return 0
      }
      return 30_000
    },
    refetchInterval: (query) => {
      const status = query.state.data?.archiveStatus
      return status === 'pending' || status === 'archiving' ? 2000 : false
    },
  })

  if (!props.enabled) return null

  if (artifactsQuery.isPending) {
    return (
      <div aria-label={t('Loading...')}>
        <Skeleton className='aspect-video min-h-48 w-full rounded-xl' />
      </div>
    )
  }

  if (artifactsQuery.isLoadingError) {
    return (
      <Alert variant='destructive'>
        <HugeiconsIcon icon={Alert02Icon} strokeWidth={2} aria-hidden='true' />
        <AlertTitle>{t('Failed to load artifacts')}</AlertTitle>
        <AlertDescription>{t('Preview unavailable')}</AlertDescription>
        <AlertAction>
          <Button
            type='button'
            variant='outline'
            size='xs'
            disabled={artifactsQuery.isFetching}
            onClick={() => void artifactsQuery.refetch()}
          >
            {artifactsQuery.isFetching ? (
              <Spinner data-icon='inline-start' />
            ) : (
              <HugeiconsIcon
                icon={RefreshIcon}
                strokeWidth={2}
                data-icon='inline-start'
              />
            )}
            {t('Retry')}
          </Button>
        </AlertAction>
      </Alert>
    )
  }

  const archiveStatus = artifactsQuery.data.archiveStatus
  if (archiveStatus === 'expired') {
    return (
      <p className='text-muted-foreground text-sm'>
        {t('The 15-day retention period for this media has ended.')}
      </p>
    )
  }
  const artifacts = artifactsQuery.data.artifacts
  const refresh = (
    <RefreshPreview
      pending={artifactsQuery.isFetching}
      onClick={() => void artifactsQuery.refetch()}
    />
  )
  // Older gateways only reported the batch status. Both signed content
  // routes can serve individual results while other items are pending.
  const running = archiveStatus === 'pending' || archiveStatus === 'archiving'
  const batch = artifacts.length > 1 || artifactsQuery.data.hasInvalidArtifacts
  const hasReadyItem = artifacts.some(
    (item) => isReady(item) && (batch || item.archive_status === 'completed')
  )
  if (!hasReadyItem && running) {
    return <LoadingState message={t('Artifacts are being archived')} />
  }
  if (!hasReadyItem && archiveStatus === 'failed') {
    return (
      <ErrorState
        title={t('Artifact archival failed')}
        description={t('Generation succeeded. Artifact archival failed.')}
        action={refresh}
      />
    )
  }

  if (artifacts.length === 0) {
    const clips = artifactsQuery.data.legacyAudioClips
    if (clips?.length && !archiveStatus) {
      return <AudioClipList clips={clips} />
    }
    if (props.emptyContent && artifactsQuery.data.legacyContentUrl) {
      return props.emptyContent(artifactsQuery.data.legacyContentUrl)
    }
    return <EmptyTaskArtifacts action={refresh} />
  }

  return (
    <ArtifactList
      key={props.taskId}
      artifacts={artifacts}
      archiveStatus={archiveStatus}
      hasInvalidArtifacts={artifactsQuery.data.hasInvalidArtifacts}
      refreshing={artifactsQuery.isFetching}
      refreshFailed={artifactsQuery.isRefetchError}
      onRefresh={async () => (await artifactsQuery.refetch()).isSuccess}
    />
  )
}

function ArtifactList(props: {
  artifacts: TaskArtifact[]
  archiveStatus?: TaskArtifactArchiveStatus
  hasInvalidArtifacts?: boolean
  refreshing: boolean
  refreshFailed: boolean
  onRefresh: () => Promise<boolean>
}) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const [selectedKey, setSelectedKey] = useState<string>()
  const [failures, setFailures] = useState(
    () => new Map<string, { url: string; status?: TaskArtifactArchiveStatus }>()
  )
  // The signed content URL is stable. A new archive state can make the
  // same URL usable without changing the image selected in the gallery.
  function mediaFailed(artifact: TaskArtifact) {
    const failure = failures.get(artifact.key)
    return (
      failure?.url === artifact.content_url &&
      failure.status === (artifact.archive_status ?? props.archiveStatus)
    )
  }
  function onMediaFailureChange(artifact: TaskArtifact, failed: boolean) {
    setFailures((previous) => {
      const next = new Map(previous)
      if (failed) {
        next.set(artifact.key, {
          url: artifact.content_url,
          status: artifact.archive_status ?? props.archiveStatus,
        })
      } else {
        next.delete(artifact.key)
      }
      return next
    })
  }
  const images = props.artifacts.filter(
    (item) =>
      item.type === 'image' &&
      isReady(item) &&
      (!mediaFailed(item) || item.key === selectedKey)
  )
  // New siblings can finish archiving while the viewer is open.
  const index = images.findIndex((item) => item.key === selectedKey)
  const current = images[index]
  const canRefresh =
    props.archiveStatus === 'partial' ||
    props.archiveStatus === 'failed' ||
    props.hasInvalidArtifacts ||
    props.refreshFailed ||
    props.artifacts.some(
      (item) =>
        mediaFailed(item) ||
        item.archive_status === 'failed' ||
        ((!item.archive_status || item.archive_status === 'completed') &&
          !item.content_url)
    )
  return (
    <div className='flex flex-col gap-3'>
      {canRefresh && (
        <div className='flex flex-wrap items-center justify-end gap-3'>
          {props.hasInvalidArtifacts && (
            <p className='text-muted-foreground text-sm' role='status'>
              {t('Preview unavailable')}
            </p>
          )}
          {props.refreshFailed && (
            <p className='text-muted-foreground text-sm' role='status'>
              {t('Refresh failed. Showing the last successful snapshot.')}
            </p>
          )}
          <RefreshPreview
            pending={props.refreshing}
            onClick={async () => {
              if (await props.onRefresh()) setFailures(new Map())
            }}
          />
        </div>
      )}
      {images.length > 1 && (
        <Button
          type='button'
          variant='outline'
          size='sm'
          className='self-start'
          aria-haspopup='dialog'
          onClick={() => setSelectedKey(images[0].key)}
        >
          <HugeiconsIcon
            icon={Image01Icon}
            data-icon='inline-start'
            aria-hidden='true'
          />
          {t('Image Preview')} ({formatNumber(images.length, locale)})
        </Button>
      )}
      <div
        className={cn(
          'grid grid-cols-1 gap-3',
          props.artifacts.length > 1 && 'lg:grid-cols-2'
        )}
      >
        {props.artifacts.map((artifact) => (
          <TaskArtifactCard
            key={artifact.key}
            artifact={artifact}
            mediaFailed={mediaFailed(artifact)}
            onMediaFailureChange={onMediaFailureChange}
            onPreview={setSelectedKey}
          />
        ))}
      </div>
      {current && (
        <ImageDialog
          open
          onOpenChange={(open) => {
            if (!open) setSelectedKey(undefined)
          }}
          imageUrl={current.content_url}
          gallery={{
            index,
            images,
            download: <ArtifactDownload artifact={current} />,
            onSelect: (next) => setSelectedKey(images[next].key),
          }}
        />
      )}
    </div>
  )
}

function EmptyTaskArtifacts(props: { action: React.ReactNode }) {
  const { t } = useTranslation()
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant='icon'>
          <HugeiconsIcon icon={File01Icon} strokeWidth={2} aria-hidden='true' />
        </EmptyMedia>
        <EmptyTitle>{t('Artifacts')}</EmptyTitle>
        <EmptyDescription>{t('None')}</EmptyDescription>
      </EmptyHeader>
      {props.action}
    </Empty>
  )
}

export function TaskArtifactsCell(props: { log: TaskLog }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const previewMode = resolveTaskPreviewMode(props.log)

  if (previewMode === 'discarded') {
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger
            render={
              <span className='text-muted-foreground cursor-help text-xs' />
            }
          >
            {t('Result not retained')}
          </TooltipTrigger>
          <TooltipContent>
            {t(
              'The result was returned in the API response and was not saved as an artifact'
            )}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    )
  }
  if (!shouldLoadTaskArtifacts(props.log, true)) {
    return <span className='text-muted-foreground/60 text-xs'>-</span>
  }
  const legacyAudio = previewMode === 'legacy-suno'
  const legacyVideo = previewMode === 'legacy-video'
  const legacy = legacyAudio || legacyVideo
  let title: React.ReactNode = (
    <span className='flex items-center gap-2'>
      <HugeiconsIcon
        icon={File01Icon}
        className='text-muted-foreground size-4'
        strokeWidth={2}
        aria-hidden='true'
      />
      {t('Artifacts')}
    </span>
  )
  if (legacy) title = legacyAudio ? t('Audio Preview') : t('Preview')

  return (
    <>
      <Button
        type='button'
        variant={legacy ? 'link' : 'outline'}
        size='xs'
        className={legacy ? 'text-foreground px-0' : undefined}
        onClick={() => setOpen(true)}
      >
        {!legacyVideo && (
          <HugeiconsIcon
            icon={legacyAudio ? MusicNote01Icon : File01Icon}
            strokeWidth={2}
            data-icon='inline-start'
          />
        )}
        {legacyAudio && t('Click to preview audio')}
        {legacyVideo && t('Click to preview video')}
        {!legacy && t('Artifacts')}
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={title}
        contentClassName={legacy ? 'sm:max-w-xl' : 'sm:max-w-4xl'}
        contentHeight='auto'
        bodyClassName='pr-2 sm:pr-4'
      >
        <TaskArtifacts
          taskId={props.log.detail_id || props.log.task_id}
          enabled={shouldLoadTaskArtifacts(props.log, open)}
          emptyContent={(legacyContentUrl) => (
            <LegacyVideoMedia contentUrl={legacyContentUrl} />
          )}
        />
      </Dialog>
    </>
  )
}

interface LegacyVideoMediaProps {
  contentUrl: string
}

function LegacyVideoMedia(props: LegacyVideoMediaProps) {
  const [mediaFailed, setMediaFailed] = useState(false)
  const [mediaRevision, setMediaRevision] = useState(0)

  return mediaFailed ? (
    <MediaFailure
      onRetry={() => {
        setMediaFailed(false)
        setMediaRevision((revision) => revision + 1)
      }}
    />
  ) : (
    <video
      key={mediaRevision}
      src={props.contentUrl}
      controls
      preload='metadata'
      className='max-h-[60vh] w-full rounded-md bg-black'
      onError={() => setMediaFailed(true)}
    />
  )
}
