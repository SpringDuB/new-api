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
import { ArrowLeft01Icon, ArrowRight01Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { ScrollArea, ScrollBar } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

import type { TaskArtifact } from '../../types'

interface ImageDialogProps {
  imageUrl: string
  taskId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  gallery?: {
    index: number
    images: readonly TaskArtifact[]
    download: React.ReactNode
    onSelect: (index: number) => void
  }
}

function PreviewImage(props: { url: string; multiple: boolean }) {
  const { t } = useTranslation()
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  return (
    <div
      className={cn(
        'bg-muted/50 relative flex items-center justify-center rounded-lg border',
        props.multiple
          ? 'h-[clamp(8rem,calc(100dvh-17rem),48rem)]'
          : 'h-[min(68dvh,48rem,calc(100dvh-13rem))]'
      )}
    >
      {state === 'loading' && (
        <Skeleton className='absolute inset-0 size-full' />
      )}
      {state === 'failed' ? (
        <ErrorState
          className='min-h-0'
          title={t('Failed to load image')}
          onRetry={() => setState('loading')}
        />
      ) : (
        <img
          src={props.url}
          alt={t('Generated image')}
          className='size-full rounded-lg object-contain'
          onLoad={() => setState('ready')}
          onError={() => setState('failed')}
        />
      )}
    </div>
  )
}

export function ImageDialog(props: ImageDialogProps) {
  const { t, i18n } = useTranslation()
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const gallery = props.gallery
  const count = gallery?.images.length ?? 0
  const thumbnails = useRef<HTMLDivElement>(null)
  const selectedThumbnail = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const selected = selectedThumbnail.current
    if (!props.open || !selected) return
    if (thumbnails.current?.contains(document.activeElement)) {
      selected.focus({ preventScroll: true })
    }
    selected.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [props.open, gallery?.index, count])
  useEffect(() => {
    if (!props.open || !gallery || count < 2) return
    const navigate = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      ) {
        return
      }
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      const next = gallery.index + (event.key === 'ArrowLeft' ? -1 : 1)
      if (next >= 0 && next < count) gallery.onSelect(next)
    }
    window.addEventListener('keydown', navigate, true)
    return () => window.removeEventListener('keydown', navigate, true)
  }, [props.open, gallery, count])
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t('Image Preview')}
      description={
        props.taskId ? `${t('Task ID:')} ${props.taskId}` : undefined
      }
      contentClassName={gallery ? 'sm:max-w-5xl' : 'sm:max-w-3xl'}
      contentHeight='auto'
      bodyClassName='flex flex-col gap-4'
      footerClassName='flex-row flex-wrap items-center justify-center sm:justify-center'
      footer={
        gallery && (
          <>
            {count > 1 && (
              <div className='flex items-center gap-2'>
                <Button
                  type='button'
                  size='icon'
                  variant='outline'
                  aria-label={t('Previous')}
                  disabled={gallery.index === 0}
                  onClick={() => gallery.onSelect(gallery.index - 1)}
                >
                  <HugeiconsIcon icon={ArrowLeft01Icon} aria-hidden='true' />
                </Button>
                <span
                  className='min-w-16 text-center tabular-nums'
                  aria-live='polite'
                >
                  {formatNumber(gallery.index + 1, locale)} /{' '}
                  {formatNumber(count, locale)}
                </span>
                <Button
                  type='button'
                  size='icon'
                  variant='outline'
                  aria-label={t('Next')}
                  disabled={gallery.index === count - 1}
                  onClick={() => gallery.onSelect(gallery.index + 1)}
                >
                  <HugeiconsIcon icon={ArrowRight01Icon} aria-hidden='true' />
                </Button>
              </div>
            )}
            {gallery.download}
          </>
        )
      }
    >
      <PreviewImage
        key={props.imageUrl}
        url={props.imageUrl}
        multiple={count > 1}
      />
      {gallery && count > 1 && (
        <ScrollArea className='w-full'>
          <div
            ref={thumbnails}
            role='group'
            aria-label={t('Image Preview')}
            className='mx-auto flex w-max gap-2 px-1 pt-1 pb-3'
          >
            {gallery.images.map((image, index) => (
              <Button
                key={image.key}
                ref={index === gallery.index ? selectedThumbnail : undefined}
                type='button'
                variant='outline'
                size='icon'
                className='aria-current:ring-primary size-12 overflow-hidden p-0 aria-current:ring-2 aria-current:ring-offset-2 sm:size-14'
                aria-label={`${t('Image Preview')} ${image.key}`}
                aria-current={index === gallery.index ? 'true' : undefined}
                tabIndex={index === gallery.index ? 0 : -1}
                onClick={() => gallery.onSelect(index)}
              >
                <img
                  src={image.content_url}
                  alt=''
                  loading='lazy'
                  className='size-full object-cover'
                />
              </Button>
            ))}
          </div>
          <ScrollBar orientation='horizontal' />
        </ScrollArea>
      )}
      {!gallery && (
        <p className='bg-muted text-muted-foreground rounded-md p-3 font-mono text-xs break-all'>
          {props.imageUrl}
        </p>
      )}
    </Dialog>
  )
}
