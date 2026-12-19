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
import ClaudeCode from '@lobehub/icons/es/ClaudeCode/components/Color.js'
import Codex from '@lobehub/icons/es/Codex/components/Color.js'
import { Bot, ShieldCheck, Terminal } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CopyButton } from '@/components/copy-button'
import { EmptyState } from '@/components/empty-state'
import { SectionPageLayout } from '@/components/layout/components/section-page-layout'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { TitledCard } from '@/components/ui/titled-card'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { configuredCanvasOrigin } from '@/features/canvas-connect/connection'
import { useStatus } from '@/hooks/use-status'

import {
  name as packageName,
  version,
} from '../../../../stolas-mcp/package.json'
import { GrantList } from './grant-list'
import { SkillExamples } from './skill-examples'

// Both origins are pasted into a shell command. A syntactically valid URL
// alone is not sufficient: hostnames can contain shell metacharacters.
const httpsOrigin = /^https:\/\/[a-z0-9.-]+(?::\d+)?$/
const developmentOrigin = /^http:\/\/(localhost|127\.0\.0\.1)(?::\d+)?$/

export function ConnectAgents(props: {
  tab?: 'setup' | 'authorizations'
  onChange?: (tab: 'setup' | 'authorizations') => void
}) {
  const { t } = useTranslation()
  const { status, loading, error } = useStatus()
  const canvas = configuredCanvasOrigin(status)
  const site = window.location.origin
  const available =
    !loading &&
    !error &&
    canvas &&
    httpsOrigin.test(canvas) &&
    (httpsOrigin.test(site) || developmentOrigin.test(site))

  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>{t('Connect agents')}</SectionPageLayout.Title>
      <SectionPageLayout.Description>
        {t(
          'Use your Stolas models and personal canvases from a local AI agent. No API key needed.'
        )}
      </SectionPageLayout.Description>
      <SectionPageLayout.Content>
        {loading && (
          <Skeleton
            role='status'
            aria-label={t('Loading...')}
            className='h-72'
          />
        )}
        {!loading && !available && (
          <EmptyState
            icon={Bot}
            title={t('Agent connection unavailable')}
            description={t(
              'Open this site over HTTPS and check that Canvas is enabled and configured.'
            )}
          />
        )}
        {available && canvas && (
          <Tabs
            className='mx-auto w-full max-w-7xl gap-5'
            defaultValue='setup'
            value={props.tab}
            onValueChange={(tab) =>
              props.onChange?.(
                tab === 'authorizations' ? 'authorizations' : 'setup'
              )
            }
          >
            <TabsList
              variant='line'
              aria-label={t('Connect agents')}
              className='h-10! max-w-full gap-3 border-b'
            >
              <TabsTrigger value='setup'>
                <Terminal aria-hidden='true' />
                {t('Installation and setup')}
              </TabsTrigger>
              <TabsTrigger value='authorizations'>
                <ShieldCheck aria-hidden='true' />
                {t('Manage authorizations')}
              </TabsTrigger>
            </TabsList>
            <TabsContent value='setup' keepMounted>
              <AgentSetup site={site} canvas={canvas} />
            </TabsContent>
            <TabsContent value='authorizations'>
              <GrantList />
            </TabsContent>
          </Tabs>
        )}
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}

type AgentSetupProps = { site: string; canvas: string }

function AgentSetup(props: AgentSetupProps) {
  const { t } = useTranslation()
  const [client, setClient] = useState<'codex' | 'claude'>('codex')
  const [windows, setWindows] = useState(() =>
    /Windows/i.test(navigator.userAgent)
  )
  const [drama, setDrama] = useState(false)
  const [media, setMedia] = useState(false)
  const runner =
    import.meta.env.STOLAS_MCP_NPM_VERSION === version
      ? `npx --yes --registry=https://registry.npmjs.org/ ${packageName}@${version}`
      : `npx --yes ${props.site}/stolas/mcp/stolas-mcp-${version}.tgz`
  const registration =
    client === 'codex'
      ? 'codex mcp add stolas'
      : 'claude mcp add --transport stdio --scope user stolas'
  const dramaFlag = drama ? ' --drama' : ''
  const connect = `${registration} -- ${windows ? 'cmd /d /c ' : ''}${runner} --origin ${props.canvas}${dramaFlag}${media ? ' --local-media' : ''}`
  const skills = `${runner} install-skills --client ${client}${dramaFlag}`
  const remove =
    client === 'codex'
      ? 'codex mcp remove stolas'
      : 'claude mcp remove --scope user stolas'
  const login = t(
    'Use Stolas Studio MCP, not browser clicks. Check stolas_status, connect if needed, and list my image models and prices. Do not generate anything.'
  )

  return (
    <div className='@container/agents mx-auto max-w-7xl space-y-7'>
      <div className='grid gap-5 @4xl/agents:grid-cols-[minmax(18rem,2fr)_minmax(0,3fr)]'>
        <TitledCard
          title={t('Client')}
          icon={<Bot />}
          iconTone='primary'
          contentClassName='space-y-5'
        >
          <ToggleGroup
            aria-label={t('Client')}
            value={[client]}
            onValueChange={(values) => {
              const next = values[0]
              if (next === 'codex' || next === 'claude') setClient(next)
            }}
            className='grid w-full grid-cols-2'
            variant='outline'
            spacing={2}
            size='lg'
          >
            <ToggleGroupItem
              value='codex'
              className='aria-pressed:border-primary aria-pressed:bg-primary/5 h-12 gap-2'
            >
              <Codex aria-hidden='true' />
              Codex
            </ToggleGroupItem>
            <ToggleGroupItem
              value='claude'
              className='aria-pressed:border-primary aria-pressed:bg-primary/5 h-12 gap-2'
            >
              <ClaudeCode aria-hidden='true' />
              Claude Code
            </ToggleGroupItem>
          </ToggleGroup>
          <Field orientation='horizontal'>
            <Checkbox
              id='agents-windows'
              checked={windows}
              onCheckedChange={setWindows}
            />
            <FieldLabel htmlFor='agents-windows'>Windows</FieldLabel>
          </Field>
          <Field orientation='horizontal' className='border-t pt-5'>
            <FieldContent>
              <FieldLabel htmlFor='agents-drama'>
                {t('Short drama mode')}
              </FieldLabel>
              <FieldDescription id='agents-drama-info'>
                {t(
                  'Add drama tools and a third skill. Starting production requires separate approval and may incur multiple charges.'
                )}
              </FieldDescription>
            </FieldContent>
            <Switch
              id='agents-drama'
              aria-describedby='agents-drama-info'
              checked={drama}
              onCheckedChange={setDrama}
            />
          </Field>
          <Field orientation='horizontal'>
            <FieldContent>
              <FieldLabel htmlFor='agents-media'>{t('Local media')}</FieldLabel>
              <FieldDescription id='agents-media-info'>
                {t(
                  'Upload from ~/Stolas/Input and save to ~/Stolas/Output. These folders are created on first launch.'
                )}
              </FieldDescription>
            </FieldContent>
            <Switch
              id='agents-media'
              aria-describedby='agents-media-info'
              checked={media}
              onCheckedChange={setMedia}
            />
          </Field>
          <div className='border-t pt-4'>
            <p className='text-muted-foreground text-xs leading-relaxed'>
              {t(
                'Changing these options only updates the commands. To reconfigure, remove the old entry first, then register again.'
              )}
            </p>
            <div className='mt-1 flex items-center justify-between gap-2'>
              <code dir='ltr' className='text-xs wrap-anywhere select-all'>
                {remove}
              </code>
              <CopyButton value={remove} tooltip={t('Copy removal command')} />
            </div>
          </div>
        </TitledCard>
        <TitledCard
          title={t('Run in your terminal')}
          icon={<Terminal />}
          iconTone='primary'
          description={t(
            'Requires Node.js 22.19+ and the selected client CLI on this computer.'
          )}
          className='min-w-0'
          contentClassName='space-y-4'
        >
          <Command
            title={t('Register Stolas Studio MCP')}
            value={connect}
            label={t('Copy MCP command')}
          />
          <Command
            title={t('Install official skills (optional)')}
            value={skills}
            label={t('Copy skills command')}
          />
          <div className='space-y-1.5 border-t pt-4'>
            <h3 className='text-sm font-medium'>
              {t('Restart the client and send this message')}
            </h3>
            <div className='bg-primary/5 flex items-center gap-2 rounded-lg py-2 ps-3 pe-2'>
              <p className='flex-1 text-sm leading-relaxed'>{login}</p>
              <CopyButton value={login} tooltip={t('Copy login prompt')} />
            </div>
            <p className='text-muted-foreground text-xs leading-relaxed'>
              {t(
                'Approve in your browser. Spending is blocked by default. You can set a limit in Stolas credits or explicitly allow unlimited spending.'
              )}
            </p>
          </div>
        </TitledCard>
      </div>
      <SkillExamples drama={drama} />
    </div>
  )
}

function Command(props: { title: string; value: string; label: string }) {
  return (
    <div className='space-y-1.5'>
      <h3 className='text-sm font-medium'>{props.title}</h3>
      <div className='bg-muted flex min-w-0 items-start gap-2 rounded-lg py-2 ps-3 pe-2'>
        <code
          dir='ltr'
          className='min-w-0 flex-1 py-1.5 font-mono text-xs leading-5 wrap-anywhere select-all'
        >
          {props.value}
        </code>
        <CopyButton value={props.value} tooltip={props.label} />
      </div>
    </div>
  )
}
