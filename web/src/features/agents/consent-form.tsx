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
import { ArrowLeftRight, Bot, Check, Clock3, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { RiskAcknowledgementDialog } from '@/components/risk-acknowledgement-dialog'
import { StolasLogo } from '@/components/stolas-logo'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

import {
  duration,
  useSpendingPermission,
  type Decision,
  type Grant,
} from './portal'

export function ConsentForm(props: {
  name: string
  username: string
  canOfferDrama: boolean
  renewable?: boolean
  busy: boolean
  onDecision: (decision: Decision) => void
}) {
  const { t } = useTranslation()
  const [client, setClient] = useState('')
  const [live, setLive] = useState(false)
  const [drama, setDrama] = useState(false)
  const [deviceName, setDeviceName] = useState('')
  const [term, setTerm] = useState<Grant['duration']>(
    props.renewable ? '30d' : '1h'
  )
  const terms = [
    { value: '1h', label: t('1 hour') },
    { value: '1d', label: t('1 day') },
    { value: '7d', label: t('7 days') },
    { value: '30d', label: t('30 days') },
    { value: '90d', label: t('90 days') },
    { value: 'trusted', label: t('Until revoked') },
  ]
  const spending = useSpendingPermission()
  const { mode, valid, budget } = spending
  const [confirm, setConfirm] = useState(false)
  const scopes = [
    t('View balance, models and prices'),
    t('Access and transfer personal assets'),
    t(
      'Edit and export personal canvases, delete nodes and connections, and restore earlier versions'
    ),
  ]
  function approve(unlimitedConfirmed: boolean) {
    if (props.busy || !valid || (mode === 'unlimited' && !unlimitedConfirmed)) {
      return
    }
    let platform = ''
    if (/Windows/.test(navigator.userAgent)) platform = 'Windows'
    else if (/Macintosh/.test(navigator.userAgent)) platform = 'macOS'
    else if (
      /Linux/.test(navigator.userAgent) &&
      !/Android/.test(navigator.userAgent)
    ) {
      platform = 'Linux'
    }
    props.onDecision({
      action: 'allow',
      duration: term,
      deviceName: deviceName.trim(),
      client,
      platform,
      live,
      drama: props.canOfferDrama && drama,
      budget,
      unlimitedConfirmed,
    })
  }
  return (
    <div className='space-y-5 text-sm'>
      <header className='space-y-3 text-center'>
        <div
          className='flex items-center justify-center gap-3'
          aria-hidden='true'
        >
          <div className='grid size-12 place-items-center rounded-xl border'>
            <Bot className='size-6' />
          </div>
          <ArrowLeftRight className='text-muted-foreground size-4' />
          <div className='grid size-12 place-items-center rounded-xl border'>
            <StolasLogo variant='mark' className='size-8' />
          </div>
        </div>
        <h1 className='text-xl font-semibold text-balance'>
          {t('Allow Stolas Studio MCP to access your account?')}
        </h1>
        <div className='bg-muted flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-start'>
          <span className='min-w-0 font-medium wrap-anywhere'>
            {props.name}{' '}
            <span className='text-muted-foreground font-normal'>
              @{props.username}
            </span>
          </span>
          {!props.renewable && (
            <span className='text-muted-foreground inline-flex items-center gap-1 text-xs'>
              <Clock3 className='size-3.5' />
              {t('1 hour')}
            </span>
          )}
        </div>
      </header>
      <div className='grid gap-3 sm:grid-cols-2'>
        <div className='space-y-2'>
          <Label htmlFor='agent-device'>{t('Device name (optional)')}</Label>
          <Input
            id='agent-device'
            autoComplete='off'
            maxLength={48}
            value={deviceName}
            disabled={props.busy}
            onChange={(e) => setDeviceName(e.target.value)}
          />
        </div>
        {props.renewable ? (
          <div className='space-y-2'>
            <Label htmlFor='agent-term'>{t('Authorization duration')}</Label>
            <Select
              items={terms}
              value={term}
              disabled={props.busy}
              onValueChange={(value) => {
                if (value) setTerm(duration.parse(value))
              }}
            >
              <SelectTrigger id='agent-term' className='w-full'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {terms.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : (
          <p className='text-muted-foreground self-end text-xs leading-5'>
            {t(
              'Longer access requires an updated plugin and an unlocked system keychain.'
            )}
          </p>
        )}
        {term !== '1h' && (
          <p className='text-muted-foreground text-xs leading-5 sm:col-span-2'>
            {term === 'trusted'
              ? t(
                  'Only use this on a trusted device. Access ends after 90 days without renewal.'
                )
              : t(
                  'This device stays connected after you close the agent or sign out of Canvas.'
                )}
          </p>
        )}
      </div>
      <div className='space-y-2'>
        <p className='text-muted-foreground text-xs leading-5'>
          {t(
            'Optional label for your records. The client identity is not verified.'
          )}
        </p>
        <ToggleGroup
          variant='outline'
          aria-label={t('User label')}
          className='grid w-full grid-cols-2'
          value={client ? [client] : []}
          onValueChange={(items) => setClient(String(items[0] ?? ''))}
          disabled={props.busy}
        >
          <ToggleGroupItem value='codex'>
            <Codex size={18} aria-hidden='true' />
            Codex
          </ToggleGroupItem>
          <ToggleGroupItem value='claude'>
            <ClaudeCode size={18} aria-hidden='true' />
            Claude Code
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      <section className='space-y-3 border-t pt-4'>
        <h2 className='font-semibold'>{t('Requested access')}</h2>
        <ul className='space-y-2'>
          {scopes.map((scope) => (
            <li className='flex items-start gap-2.5 leading-5' key={scope}>
              <Check
                aria-hidden='true'
                className='text-primary mt-0.5 size-4 shrink-0'
              />
              {scope}
            </li>
          ))}
        </ul>
        <Label className='items-start leading-5 font-normal'>
          <Checkbox
            className='mt-0.5'
            disabled={props.busy}
            checked={live}
            onCheckedChange={setLive}
          />
          {t(
            'Share selections and let the agent control the Canvas view in this browser'
          )}
        </Label>
        {props.canOfferDrama && (
          <Label className='items-start leading-5 font-normal'>
            <Checkbox
              className='mt-0.5'
              disabled={props.busy}
              checked={drama}
              onCheckedChange={setDrama}
            />
            {t('Read, create, start and pause personal short dramas')}
          </Label>
        )}
      </section>
      <SpendingPermission spending={spending} busy={props.busy} />
      <p className='text-muted-foreground flex gap-2 text-xs leading-5'>
        <ShieldCheck className='mt-0.5 size-4 shrink-0' />
        {t(
          'Only approve a request you started on this computer. You can revoke access in Manage authorizations.'
        )}
      </p>
      <footer className='grid grid-cols-2 gap-3'>
        <Button
          size='lg'
          variant='outline'
          disabled={props.busy}
          onClick={() => props.onDecision({ action: 'deny' })}
        >
          {t('Cancel')}
        </Button>
        <Button
          size='lg'
          disabled={props.busy || !valid}
          onClick={() =>
            mode === 'unlimited' ? setConfirm(true) : approve(false)
          }
        >
          {t('Allow access')}
        </Button>
      </footer>
      <RiskAcknowledgementDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('Allow unlimited spending?')}
        checklist={[
          t(
            'I understand that this agent can spend my available Stolas balance.'
          ),
        ]}
        confirmText={t('Allow access')}
        isLoading={props.busy}
        onConfirm={() => {
          setConfirm(false)
          approve(true)
        }}
      />
    </div>
  )
}

export function SpendingPermission(props: {
  busy: boolean
  spending: ReturnType<typeof useSpendingPermission>
}) {
  const { t } = useTranslation()
  const { mode, setMode, amount, setAmount, valid } = props.spending
  return (
    <section className='space-y-3 border-t pt-4'>
      <h2 className='font-semibold' id='agent-spending'>
        {t('Spending permission')}
      </h2>
      <RadioGroup
        disabled={props.busy}
        value={mode}
        onValueChange={(value) => setMode(String(value))}
        aria-labelledby='agent-spending'
        className='gap-3'
      >
        <Label className='font-normal'>
          <RadioGroupItem value='off' />
          {t('Block spending')}
        </Label>
        <Label className='font-normal'>
          <RadioGroupItem value='limit' />
          {t('Limit spending')}
        </Label>
        {mode === 'limit' && (
          <div className='ms-6 space-y-1.5'>
            <Input
              autoComplete='off'
              inputMode='decimal'
              disabled={props.busy}
              aria-label={t('Limit in Stolas credits')}
              placeholder={t('Limit in Stolas credits')}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              aria-invalid={!!amount && !valid}
              aria-describedby='agent-limit-hint'
            />
            <p
              id='agent-limit-hint'
              className='text-muted-foreground text-xs leading-5'
            >
              {valid
                ? t(
                    'Credits are reserved at the maximum task cost. Automatic drama production requires unlimited spending.'
                  )
                : t(
                    'Enter a positive amount with up to 9 integer and 6 decimal digits.'
                  )}
            </p>
          </div>
        )}
        <Label className='font-normal'>
          <RadioGroupItem value='unlimited' />
          {t('Unlimited spending')}
        </Label>
      </RadioGroup>
      {mode === 'unlimited' && (
        <p role='alert' className='text-destructive text-xs leading-5'>
          {t(
            'The agent can spend your available balance. Automatic production may continue after you disconnect.'
          )}
        </p>
      )}
    </section>
  )
}
