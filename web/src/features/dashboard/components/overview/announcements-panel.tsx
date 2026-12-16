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
import { ChevronRight, Megaphone } from 'lucide-react'
import { memo, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { getPreviewText } from '@/features/dashboard/lib'
import type { AnnouncementItem } from '@/features/dashboard/types'
import { getAnnouncementColorClass } from '@/lib/colors'
import { formatDateTimeObject } from '@/lib/time'
import { cn } from '@/lib/utils'

import { PanelWrapper } from '../ui/panel-wrapper'
import { AnnouncementDetailModal } from './announcement-detail-dialog'

const AnnouncementStatusDot = memo(function AnnouncementStatusDot(props: {
  type?: string
}) {
  return (
    <span
      className={cn(
        'mt-1.5 inline-block size-2 shrink-0 self-start rounded-full',
        getAnnouncementColorClass(props.type)
      )}
    />
  )
})

export function AnnouncementsPanel({ items }: { items: AnnouncementItem[] }) {
  const { t } = useTranslation()
  const list = useMemo(
    () =>
      [...items].sort(
        (a, b) =>
          (Date.parse(b.publishDate ?? '') || 0) -
          (Date.parse(a.publishDate ?? '') || 0)
      ),
    [items]
  )
  const [selectedAnnouncement, setSelectedAnnouncement] =
    useState<AnnouncementItem | null>(null)
  const [isDialogOpen, setIsDialogOpen] = useState(false)

  const handleAnnouncementClick = (item: AnnouncementItem) => {
    setSelectedAnnouncement(item)
    setIsDialogOpen(true)
  }

  return (
    <PanelWrapper
      title={
        <h2 className='flex items-center gap-2 text-base font-semibold'>
          <Megaphone className='size-4' aria-hidden='true' />
          {t('Announcements')}
        </h2>
      }
      description={t('Latest platform updates and notices')}
      empty={!list.length}
      emptyMessage={t('No announcements at this time')}
      className='h-full rounded-xl shadow-none'
      contentClassName='p-0 sm:p-0'
    >
      <ScrollArea className='max-h-80 [&_[data-slot=scroll-area-viewport]]:max-h-80'>
        <div>
          {list.map((item: AnnouncementItem, idx: number) => {
            const key = item.id ?? `announcement-${idx}`
            return (
              <Button
                variant='ghost'
                key={key}
                type='button'
                onClick={() => handleAnnouncementClick(item)}
                className={cn(
                  'h-auto w-full justify-start gap-2.5 rounded-none border-0 px-4 py-4 text-start whitespace-normal focus-visible:ring-inset sm:px-5',
                  idx < list.length - 1 && 'border-border/60 border-b'
                )}
              >
                <AnnouncementStatusDot type={item.type} />
                <span className='flex min-w-0 flex-1 flex-col gap-1.5'>
                  <span
                    className={
                      idx === 0
                        ? 'line-clamp-2 text-sm font-semibold [overflow-wrap:anywhere]'
                        : 'line-clamp-1 text-sm font-medium [overflow-wrap:anywhere]'
                    }
                  >
                    {getPreviewText(item.content, idx === 0 ? 120 : 60)}
                  </span>
                  {item.publishDate && (
                    <time className='text-muted-foreground text-xs font-normal'>
                      {formatDateTimeObject(new Date(item.publishDate))}
                    </time>
                  )}
                </span>
                <ChevronRight
                  className='text-muted-foreground size-3.5'
                  aria-hidden='true'
                />
              </Button>
            )
          })}
        </div>
      </ScrollArea>

      <AnnouncementDetailModal
        open={isDialogOpen}
        onOpenChange={setIsDialogOpen}
        announcement={selectedAnnouncement}
      />
    </PanelWrapper>
  )
}
