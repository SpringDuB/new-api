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
  ArrowRight02Icon,
  ClapperboardIcon,
  Download01Icon,
  Image01Icon,
} from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { Footer } from '@/components/layout/components/footer'
import { PublicLayout } from '@/components/layout/components/public-layout'
import { Button } from '@/components/ui/button'

import release from './release.json'

const pluginsPath = '_internal\\user_resources\\plugins\\'

export function TypeTalePlugins() {
  const { t } = useTranslation()
  const plugins = [
    {
      icon: Image01Icon,
      name: t('Stolas AI Image Plugin'),
      description: t(
        'Generate storyboard images from text or edit with multiple reference images. Choose the aspect ratio, resolution and quality for your model.'
      ),
    },
    {
      icon: ClapperboardIcon,
      name: t('Stolas AI Video Plugin'),
      description: t(
        'Set the first and last frames or add image, video and audio references. Match the shot duration or set it in seconds.'
      ),
    },
  ]

  return (
    <PublicLayout showMainContainer={false}>
      <main className='pt-(--stolas-public-header-offset)'>
        <section className='stolas-hero' aria-labelledby='typetale-title'>
          <div
            className='mx-auto flex max-w-7xl items-center bg-size-[auto_min(11rem,22svh)] bg-bottom bg-no-repeat px-6 pt-8 pb-[min(13rem,26svh)] sm:px-10 md:min-h-96 md:bg-size-[44%_auto] md:bg-position-[94%_center] md:py-12 lg:py-16'
            style={{ backgroundImage: 'url(/stolas/typetale/storyboard.webp)' }}
          >
            <div className='min-w-0 md:w-1/2'>
              <p className='stolas-hero-kicker tracking-normal!'>Stolas AI</p>
              <h1
                id='typetale-title'
                className='my-5 text-4xl leading-tight font-semibold tracking-normal text-balance sm:text-5xl xl:text-6xl'
              >
                {t('TypeTale plugins')}
              </h1>
              <p className='max-w-[28em] text-base leading-7 text-balance text-(--hero-muted) lg:text-lg lg:leading-8'>
                {t(
                  'Generate images and videos directly in your TypeTale storyboard. Both plugins share one Stolas API key and keep separate model settings.'
                )}
              </p>
              <div className='mt-7 flex flex-wrap gap-3'>
                <Button
                  role='link'
                  size='lg'
                  className='stolas-hero-action'
                  render={
                    <a
                      href={`/stolas/typetale/${release.fileName}`}
                      download={release.fileName}
                    />
                  }
                >
                  <HugeiconsIcon icon={Download01Icon} aria-hidden='true' />
                  {t('Download plugin bundle')}
                </Button>
                <Button
                  role='link'
                  size='lg'
                  variant='outline'
                  className='stolas-hero-action'
                  render={<Link to='/keys' />}
                >
                  {t('Get an API key')}
                  <HugeiconsIcon icon={ArrowRight02Icon} aria-hidden='true' />
                </Button>
              </div>
              <p className='mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[0.8125rem] text-(--hero-muted)'>
                <span className='font-mono'>
                  Windows · v{release.version} · ZIP
                </span>
                <span>
                  {t(
                    'Includes a Chinese installation and usage guide (Markdown)'
                  )}
                </span>
              </p>
            </div>
          </div>
        </section>

        <div className='mx-auto max-w-7xl px-6 sm:px-10'>
          <div className='grid gap-8 border-b py-10 md:grid-cols-2 lg:gap-12 lg:py-12'>
            {plugins.map((plugin) => (
              <section key={plugin.name} className='flex items-start gap-4'>
                <HugeiconsIcon
                  icon={plugin.icon}
                  strokeWidth={1.6}
                  className='size-7 shrink-0'
                  aria-hidden='true'
                />
                <div>
                  <h2 className='text-xl leading-7 font-semibold'>
                    {plugin.name}
                  </h2>
                  <p className='text-muted-foreground mt-2 max-w-lg text-[0.9375rem] leading-7 text-balance'>
                    {plugin.description}
                  </p>
                </div>
              </section>
            ))}
          </div>
          <section className='grid gap-6 py-10 lg:grid-cols-[1fr_3fr] lg:py-12'>
            <h2 className='text-2xl font-semibold'>
              {t('Installation and setup')}
            </h2>
            <ol className='text-muted-foreground marker:text-foreground list-decimal space-y-5 ps-6 text-[0.9375rem] leading-7 marker:font-mono'>
              <li className='ps-2'>
                {t(
                  'Quit TypeTale. Extract the ZIP and copy both plugin folders into this directory under your TypeTale installation.'
                )}
                <div className='bg-muted text-foreground mt-3 flex w-fit max-w-full items-center gap-1 rounded-lg py-1.5 ps-2 pe-1 sm:gap-3 sm:ps-4 sm:pe-1.5'>
                  <code className='text-xs wrap-anywhere sm:text-sm' dir='ltr'>
                    {pluginsPath}
                  </code>
                  <CopyButton
                    value={pluginsPath}
                    aria-label={t('Copy plugin folder path')}
                  />
                </div>
              </li>
              <li className='ps-2'>
                {t(
                  'Restart TypeTale and open a project. In image or video model management, open Custom Plugins and select the corresponding Stolas AI plugin.'
                )}
              </li>
              <li className='ps-2'>
                {t(
                  'Click Connect to Stolas and paste your API key into the Windows password field. Select a model and generate your first shot.'
                )}
              </li>
            </ol>
          </section>
        </div>
      </main>
      <Footer />
    </PublicLayout>
  )
}
