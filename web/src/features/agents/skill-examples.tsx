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
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { Card, CardContent } from '@/components/ui/card'
import { cn } from '@/lib/utils'

export function SkillExamples(props: { drama: boolean }) {
  const { t } = useTranslation()
  const examples = [
    {
      name: 'stolas-creation',
      art: 'lighthouse',
      prompt: t(
        'Compare two Stolas image models for a lighthouse at dusk. Show prices and wait for approval.'
      ),
    },
    {
      name: 'stolas-canvas',
      art: 'ink-bridge',
      prompt: t(
        'Create a Stolas canvas for a rainy night on a bridge. Arrange three text shots and share the link.'
      ),
    },
  ]
  if (props.drama) {
    examples.push({
      name: 'stolas-drama',
      art: 'hourglass',
      prompt: t(
        'Turn my script into a vertical Stolas drama draft with a linked storyboard canvas. Do not start production.'
      ),
    })
  }
  return (
    <section aria-labelledby='official-skills' className='space-y-3'>
      <div>
        <h3 id='official-skills' className='stolas-editorial text-xl'>
          {t('Official skills')}
        </h3>
        <p className='text-muted-foreground mt-1 text-sm'>
          {t(
            'Skills help agents use native MCP tools. To upgrade, back up and move existing Stolas skill folders first. The installer skips them.'
          )}
        </p>
      </div>
      <div
        className={cn(
          'grid gap-4 @xl/agents:grid-cols-2',
          props.drama && '@4xl/agents:grid-cols-3'
        )}
      >
        {examples.map((example) => (
          <Card key={example.name} className='overflow-hidden py-0'>
            <CardContent className='flex h-full flex-col gap-3 p-4'>
              <div className='flex items-center gap-3'>
                <img
                  src={`/stolas/art/collection/home/${example.art}.webp`}
                  alt=''
                  width={48}
                  height={48}
                  className='size-12 rounded-lg object-cover object-right'
                />
                <h4 className='flex-1 font-mono text-sm font-medium'>
                  {example.name}
                </h4>
                <CopyButton
                  value={example.prompt}
                  tooltip={t('Copy prompt')}
                  aria-label={`${t('Copy prompt')} · ${example.name}`}
                />
              </div>
              <p className='text-muted-foreground text-sm leading-relaxed'>
                {example.prompt}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>
    </section>
  )
}
