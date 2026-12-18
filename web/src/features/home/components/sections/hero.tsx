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
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { Button } from '@/components/ui/button'
import { resolveCatalogApiBaseUrl } from '@/features/pricing/lib/model-documentation'
import { useStatus } from '@/hooks/use-status'
import { parseHeaderNavModulesFromStatus } from '@/lib/nav-modules'
import { cn } from '@/lib/utils'

import { HeroTerminalDemo } from '../hero-terminal-demo'
import { StoryArt } from '../story-art'
import { RequestRouting } from './request-routing'

interface HeroProps {
  className?: string
  isAuthenticated?: boolean
}

export function Hero(props: HeroProps) {
  const { t } = useTranslation()
  const { status } = useStatus()
  const modules = parseHeaderNavModulesFromStatus(status)
  const docsLink =
    (typeof status?.docs_link === 'string' && status.docs_link) || '/docs'
  const origin = resolveCatalogApiBaseUrl(
    status?.server_address,
    window.location.origin
  )
  const sdkUrl = `${origin}/v1`

  return (
    <main className={cn('pt-(--stolas-public-header-offset)', props.className)}>
      <section className='stolas-hero' aria-labelledby='stolas-hero-title'>
        <div className='relative z-10 mx-auto w-full max-w-7xl px-6 pt-12 sm:px-10 sm:py-16 lg:py-[clamp(3rem,7.5vh,5rem)]'>
          <div className='flex flex-col items-start sm:max-w-[56%]'>
            <p className='stolas-hero-kicker'>Stolas API</p>
            <h1 id='stolas-hero-title' className='stolas-hero-title'>
              {t('One API key.')}
              <br />
              {t('Many AI models.')}
            </h1>
            <p className='stolas-hero-summary'>
              {t(
                'Keep your OpenAI SDK for chat. Use the same key to generate images and videos.'
              )}
            </p>
            <div className='mt-7 flex flex-wrap gap-3'>
              <Button
                role='link'
                size='lg'
                className='stolas-hero-action'
                render={
                  <Link
                    to={props.isAuthenticated ? '/keys' : '/sign-up'}
                    search={
                      props.isAuthenticated ? undefined : { redirect: '/keys' }
                    }
                  />
                }
              >
                {t('Get an API key')}
                <HugeiconsIcon icon={ArrowRight02Icon} aria-hidden='true' />
              </Button>
              {modules.pricing.enabled && (
                <Button
                  role='link'
                  variant='outline'
                  size='lg'
                  className='stolas-hero-action'
                  render={<Link to='/pricing' />}
                >
                  {t('Models and pricing')}
                </Button>
              )}
            </div>
            <div className='stolas-hero-url'>
              <span>{t('Base URL')}</span>
              <code dir='ltr'>{sdkUrl}</code>
              <CopyButton value={sdkUrl} aria-label={t('Copy base URL')} />
            </div>
          </div>
        </div>
        <StoryArt />
      </section>
      <div className='mx-auto max-w-7xl px-6 sm:px-10'>
        <HeroTerminalDemo
          origin={origin}
          docsLink={modules.docs ? docsLink : undefined}
        />
        <RequestRouting />
      </div>
    </main>
  )
}
