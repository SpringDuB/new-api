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
import { ArrowRight02Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { Link } from '@tanstack/react-router'
import { type ReactNode, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  getCurlExample,
  getReferenceSections,
} from '@/features/api-reference/reference-data'
import { isHttpUrl } from '@/lib/content-format'
import { getLobeIcon } from '@/lib/lobe-icon'

const protocols = [
  { id: 'openai-chat', name: 'OpenAI', icon: 'OpenAI' },
  { id: 'anthropic-messages', name: 'Claude', icon: 'Claude' },
  { id: 'gemini-generate', name: 'Gemini', icon: 'Gemini' },
  { id: 'ark-video-create', name: 'Seedance', icon: 'Volcengine' },
]

export function HeroTerminalDemo(props: { origin: string; docsLink?: string }) {
  const { t } = useTranslation()
  const [selected, setSelected] = useState(protocols[0].id)
  const endpoints = useMemo(
    () => getReferenceSections(t).flatMap((section) => section.endpoints),
    [t]
  )
  const listModels = endpoints.find((item) => item.id === 'openai-models')
  const endpoint = endpoints.find((item) => item.id === selected)
  if (!endpoint || !listModels) return null

  const origin = props.origin.replaceAll("'", '%27')
  const example = endpoint.examples?.find((item) => item.id === 'text-to-video')
  const request = getCurlExample(endpoint, origin, example)
  // Highlight the read-only example without loading an editor on the homepage.
  const highlighted: ReactNode[] = []
  let offset = 0
  for (const match of request.matchAll(
    /"[^"\n]*"|'[^'\n]+'|\bcurl\b|--data|-H|-X POST/g
  )) {
    const token = match[0]
    highlighted.push(request.slice(offset, match.index))
    offset = match.index + token.length
    let color = 'text-sky-300'
    if (token.startsWith('"') || token.startsWith("'")) {
      color = request[offset] === ':' ? 'text-amber-200' : 'text-teal-200'
    }
    highlighted.push(
      <span key={match.index} className={color}>
        {token}
      </span>
    )
  }
  highlighted.push(request.slice(offset))

  const docs =
    props.docsLink && isHttpUrl(props.docsLink) ? (
      <a href={props.docsLink} />
    ) : (
      <Link to='/docs' search={{ endpoint: selected }} />
    )

  return (
    <section
      className='stolas-quick-start'
      aria-labelledby='stolas-quick-title'
    >
      <div className='flex flex-col items-start gap-5 lg:pt-[clamp(2rem,4vw,4.5rem)]'>
        <p className='stolas-hero-kicker'>{t('Quick start')}</p>
        <h2
          id='stolas-quick-title'
          className='text-3xl font-semibold tracking-tight sm:text-4xl'
        >
          {t('Make your first API call')}
        </h2>
        <p className='text-muted-foreground max-w-md text-base leading-7 text-balance'>
          {t(
            'Set API_KEY to your Stolas key. Copy an example into your terminal and replace the model ID with one available to your key before running it.'
          )}
        </p>
        <div className='flex max-w-full flex-wrap items-center gap-3'>
          <CopyButton
            size='lg'
            variant='outline'
            className='h-auto min-h-10 max-w-full gap-2 px-4 whitespace-normal'
            value={getCurlExample(listModels, origin)}
            aria-label={t('Copy model list command')}
          >
            {t('Copy model list command')}
          </CopyButton>
          {props.docsLink && (
            <Button
              size='lg'
              role='link'
              variant='ghost'
              className='h-10'
              render={docs}
            >
              {t('Developer documentation')}
              <HugeiconsIcon icon={ArrowRight02Icon} aria-hidden='true' />
            </Button>
          )}
        </div>
      </div>
      <Tabs
        value={selected}
        onValueChange={setSelected}
        className='stolas-terminal'
      >
        <div className='flex flex-wrap items-center justify-between gap-1 border-b border-white/15 px-2 sm:px-5'>
          <TabsList aria-label={t('Code samples')} variant='line'>
            {protocols.map((protocol) => (
              <TabsTrigger key={protocol.id} value={protocol.id}>
                <span aria-hidden='true'>{getLobeIcon(protocol.icon, 18)}</span>
                {protocol.name}
              </TabsTrigger>
            ))}
          </TabsList>
          <CopyButton
            value={request}
            aria-label={t('Copy request')}
            tooltip={t('Copy request')}
            className='size-10 hover:bg-white/10 hover:text-white'
          />
        </div>
        {protocols.map(({ id }) => (
          <TabsContent key={id} value={id}>
            {id === selected && (
              <pre dir='ltr'>
                <code>{highlighted}</code>
              </pre>
            )}
          </TabsContent>
        ))}
      </Tabs>
    </section>
  )
}
