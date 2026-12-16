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
import { Link } from '@tanstack/react-router'
import { Boxes, KeyRound, Network, SquareTerminal } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { CanvasEntry } from '@/components/canvas-entry'
import { CopyButton } from '@/components/copy-button'
import { Button } from '@/components/ui/button'

interface CreativeWorkspaceProps {
  apiBaseUrl: string
  isAdmin: boolean
}

export function CreativeWorkspace(props: CreativeWorkspaceProps) {
  const { t } = useTranslation()
  const actions = [
    { to: '/keys', label: t('API Keys'), icon: KeyRound },
    { to: '/playground', label: t('Playground'), icon: SquareTerminal },
    { to: '/pricing', label: t('Model library'), icon: Boxes },
    { to: '/channels', label: t('Channels'), icon: Network },
  ] as const

  return (
    <section
      aria-label={t('Quick actions')}
      className='grid min-w-0 grid-cols-1 gap-4 @3xl/overview:grid-cols-[5fr_7fr]'
    >
      <div className='bg-card relative isolate flex min-w-0 flex-col items-start justify-between gap-5 overflow-hidden rounded-xl border p-5'>
        <img
          src='/stolas/art/collection/home/birds-in-flight.webp'
          alt=''
          width={960}
          height={320}
          className='pointer-events-none absolute inset-0 -z-10 size-full [mask-image:linear-gradient(95deg,transparent_8%,rgba(0,0,0,0.17)_44%,black_90%)] object-cover object-right dark:opacity-70'
        />
        <div className='max-w-[66%]'>
          <h2 className='stolas-editorial text-xl leading-7'>
            {t('Infinite Canvas')}
          </h2>
          <p className='mt-1 max-w-64 text-sm leading-relaxed text-pretty'>
            {t('Arrange scripts, images and video on one canvas.')}
          </p>
        </div>
        <CanvasEntry className='h-auto min-h-9 max-w-full py-1.5 whitespace-normal' />
      </div>
      <div className='bg-card @container/api flex min-w-0 flex-col justify-between gap-3 rounded-xl border p-5'>
        <h2 className='stolas-editorial text-xl leading-7'>
          {t('API access')}
        </h2>
        <div className='bg-muted flex min-w-0 items-center gap-3 rounded-lg py-1 ps-3 pe-1'>
          <span className='text-muted-foreground hidden shrink-0 border-e pe-3 text-xs @xs/api:inline'>
            {t('Base URL')}
          </span>
          <code
            className='min-w-0 flex-1 truncate text-[0.8125rem]'
            title={props.apiBaseUrl}
          >
            {props.apiBaseUrl}
          </code>
          <CopyButton value={props.apiBaseUrl} tooltip={t('Copy API URL')} />
        </div>
        <div className='flex flex-wrap gap-2'>
          {actions.map((action) => {
            if (action.to === '/channels' && !props.isAdmin) return null
            return (
              <Button
                key={action.to}
                role='link'
                size='sm'
                variant='outline'
                className='h-8 gap-1.5'
                render={<Link to={action.to} />}
              >
                <action.icon data-icon='inline-start' aria-hidden='true' />
                {action.label}
              </Button>
            )
          })}
        </div>
      </div>
    </section>
  )
}
