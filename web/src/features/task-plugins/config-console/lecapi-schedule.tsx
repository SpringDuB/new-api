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
import { zodResolver } from '@hookform/resolvers/zod'
import { useEffect } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { useCountdown } from '@/hooks/use-countdown'
import { toIntlLocale } from '@/i18n/languages'
import { formatNumber } from '@/lib/format'

import {
  lecAPIScheduleSchema,
  type LecAPIScheduleValues,
} from '../lib/lecapi-schedule'

function NextSync(props: { deadline: number }) {
  const { t, i18n } = useTranslation()
  const { secondsLeft, start, reset } = useCountdown({ initialSeconds: 0 })
  useEffect(() => {
    const refresh = () => {
      const remaining = Math.ceil((props.deadline - Date.now()) / 1000)
      if (remaining > 0) start(remaining)
      else reset()
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    return () => document.removeEventListener('visibilitychange', refresh)
  }, [props.deadline, start, reset])

  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const clock = [
    Math.floor(secondsLeft / 3600),
    Math.floor(secondsLeft / 60) % 60,
    secondsLeft % 60,
  ]
    .map((part) => formatNumber(part, locale).padStart(2, '0'))
    .join(':')
  return (
    <span className='text-muted-foreground inline-flex items-center gap-2 text-sm'>
      {t('Next sync')}
      <span
        className='text-foreground font-medium tabular-nums'
        role='timer'
        aria-label={t('Next sync')}
      >
        {secondsLeft > 0 ? clock : t('Waiting')}
      </span>
    </span>
  )
}

export function LecAPISchedule(props: {
  interval: number
  deadline: number | null
  disabled: boolean
  saving: boolean
  onSave: (interval: number) => void
}) {
  const { t } = useTranslation()
  let defaultUnit: LecAPIScheduleValues['unit'] = '1'
  if (props.interval % 3600 === 0) defaultUnit = '3600'
  else if (props.interval % 60 === 0) defaultUnit = '60'
  const form = useForm<LecAPIScheduleValues>({
    resolver: zodResolver(lecAPIScheduleSchema),
    mode: 'onChange',
    defaultValues: {
      amount: String(props.interval / Number(defaultUnit)),
      unit: defaultUnit,
    },
  })
  const [amount, unit] = useWatch({
    control: form.control,
    name: ['amount', 'unit'],
  })
  const changed = Number(amount) * Number(unit) !== props.interval
  const canSave = form.formState.isValid && changed && !props.disabled
  return (
    <div className='flex flex-wrap items-center justify-between gap-3'>
      <Form {...form}>
        <form
          noValidate
          onSubmit={form.handleSubmit((values) => {
            if (canSave) {
              props.onSave(Number(values.amount) * Number(values.unit))
            }
          })}
        >
          <FormField
            control={form.control}
            name='amount'
            render={({ field }) => (
              <FormItem>
                <div className='flex flex-wrap items-center gap-2'>
                  <FormLabel>{t('Sync interval')}</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      type='number'
                      inputMode='numeric'
                      className='w-24 tabular-nums'
                      min={Math.ceil(30 / Number(unit))}
                      max={604800 / Number(unit)}
                      step={1}
                      disabled={props.disabled}
                    />
                  </FormControl>
                  <NativeSelect
                    {...form.register('unit', { deps: 'amount' })}
                    aria-label={t('Interval unit')}
                    disabled={props.disabled}
                  >
                    <NativeSelectOption value='1'>
                      {t('seconds')}
                    </NativeSelectOption>
                    <NativeSelectOption value='60'>
                      {t('minutes')}
                    </NativeSelectOption>
                    <NativeSelectOption value='3600'>
                      {t('hours')}
                    </NativeSelectOption>
                  </NativeSelect>
                  <Button type='submit' variant='outline' disabled={!canSave}>
                    {props.saving ? t('Saving...') : t('Save')}
                  </Button>
                </div>
                <FormMessage />
              </FormItem>
            )}
          />
        </form>
      </Form>
      {props.deadline !== null && <NextSync deadline={props.deadline} />}
    </div>
  )
}
