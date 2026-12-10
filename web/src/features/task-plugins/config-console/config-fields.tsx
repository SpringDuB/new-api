import { Plus, Trash2 } from 'lucide-react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { MultiSelect } from '@/components/multi-select'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'

import {
  fieldLabels,
  isRecord,
  unitLabels,
  type ConfigRecord,
  type ConfigValue,
} from './config-types'

const forbiddenNames = new Set(['__proto__', 'constructor', 'prototype'])
const billingChoices = {
  request: unitLabels.request,
  second: unitLabels.second,
  million_tokens: unitLabels.million_tokens,
  image: unitLabels.image,
}
const choiceLabels: Record<string, Record<string, string>> = {
  kind: { image: 'Image', video: 'Video' },
  billing_unit: billingChoices,
  unit: billingChoices,
  type: {
    string: 'String',
    integer: 'Integer',
    number: 'Number',
    boolean: 'Boolean',
    enum: 'Enum',
    array: 'Array',
  },
  face_policy: {
    supported: 'Supported',
    native: 'Native',
    unsupported: 'Unsupported',
  },
}

export function ConfigFields(props: {
  value: ConfigRecord
  onChange: (value: ConfigRecord) => void
  suggestions?: ConfigRecord
  path?: string[]
  routeOptions: string[]
  keys?: string[]
  allowAdd?: boolean
  allowTiers?: boolean
}) {
  const { t } = useTranslation()
  const [newKey, setNewKey] = useState('')
  const keys = props.keys ?? Object.keys(props.value)
  const suggestions = props.suggestions ?? {}
  const candidates = Object.keys(suggestions).filter(
    (key) => !Object.hasOwn(props.value, key)
  )
  const inherited = props.path?.at(-1)
  const tierMap =
    props.allowTiers !== false &&
    [
      'costs',
      'salePrices',
      'prices',
      'secondPrices',
      'resolution_prices',
      'tokens_per_second',
      'token_prices_per_million',
      'video_reference_prices',
      'video_reference_input_prices',
      'reference_prices',
      'duration_prices',
      'costLimits',
      'tokenRates',
    ].includes(inherited ?? '')
  const numericMap =
    Object.values(props.value).length > 0 &&
    Object.values(props.value).every((v) => typeof v === 'number')
  const add = (key: string) => {
    key = key.trim()
    if (!key || forbiddenNames.has(key) || Object.hasOwn(props.value, key)) {
      return
    }
    let value = suggestions[key]
    if (value === undefined && tierMap) {
      value = structuredClone(
        Object.values(props.value)[0] ??
          (inherited === 'tokenRates' ? [0, 0] : 0)
      )
    }
    if (value === undefined && numericMap) value = 0
    if (value === undefined && inherited?.includes('prices')) {
      value = structuredClone(
        Object.values(props.value)[0] ??
          (inherited === 'tokenRates' ? [0, 0] : 0)
      )
    }
    if (value === undefined) value = ''
    if (inherited === 'parameters' && !isRecord(value)) {
      value = { type: 'string', required: false }
    }
    props.onChange({ ...props.value, [key]: structuredClone(value) })
    setNewKey('')
  }
  const simpleKeys = keys.filter((key) => !isRecord(props.value[key]))
  const complexKeys = keys.filter((key) => isRecord(props.value[key]))
  const field = (key: string) => (
    <ConfigField
      key={key}
      name={key}
      path={[...(props.path ?? []), key]}
      value={props.value[key]}
      suggestion={suggestions[key]}
      routeOptions={props.routeOptions}
      onChange={(value) => props.onChange({ ...props.value, [key]: value })}
      onRemove={() => {
        const next = { ...props.value }
        delete next[key]
        props.onChange(next)
      }}
    />
  )
  return (
    <div className='space-y-4'>
      {simpleKeys.length > 0 && (
        <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
          {simpleKeys.map(field)}
        </div>
      )}
      {complexKeys.map(field)}
      {props.allowAdd !== false && (
        <div className='flex flex-wrap items-center gap-2'>
          {candidates.length > 0 && (
            <Combobox
              className='min-w-48 flex-1'
              options={candidates.map((key) => ({
                value: key,
                label: t(fieldLabels[key] ?? key),
              }))}
              value=''
              onValueChange={(key: string | null) => {
                if (key) add(key)
              }}
              placeholder={t('Add optional field')}
            />
          )}
          {tierMap && (
            <div className='flex min-w-40 flex-1 items-center gap-2'>
              <Input
                aria-label={t('Resolution tier')}
                placeholder={t('Resolution tier')}
                value={newKey}
                onChange={(event) => setNewKey(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    add(newKey)
                  }
                }}
              />
              <Button
                variant='outline'
                size='icon-sm'
                aria-label={t('Add field')}
                disabled={
                  !newKey.trim() || Object.hasOwn(props.value, newKey.trim())
                }
                onClick={() => add(newKey)}
              >
                <Plus />
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function ConfigField(props: {
  name: string
  path: string[]
  value: ConfigValue
  suggestion?: ConfigValue
  routeOptions: string[]
  onChange: (value: ConfigValue) => void
  onRemove?: () => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const label = t(fieldLabels[props.name] ?? props.name)
  const value = props.value
  const remove = props.onRemove && (
    <Button
      variant='ghost'
      size='icon-xs'
      aria-label={`${t('Remove')} ${label}`}
      onClick={props.onRemove}
      className='text-muted-foreground hover:text-destructive shrink-0'
    >
      <Trash2 className='size-3' />
    </Button>
  )
  if (isRecord(value)) {
    return (
      <section className='rounded-lg border p-3 sm:p-4'>
        <div className='mb-3 flex items-center justify-between gap-2'>
          <div>
            <h4 className='text-sm font-semibold'>{label}</h4>
            {label !== props.name && (
              <span className='text-muted-foreground font-mono text-[11px]'>
                {props.name}
              </span>
            )}
          </div>
          {remove}
        </div>
        <ConfigFields
          value={value}
          onChange={props.onChange}
          suggestions={
            isRecord(props.suggestion) ? props.suggestion : undefined
          }
          path={props.path}
          routeOptions={props.routeOptions}
        />
      </section>
    )
  }
  let control: React.ReactNode
  const labels = choiceLabels[props.name]
  if (typeof value === 'boolean') {
    control = (
      <Switch id={id} checked={value} onCheckedChange={props.onChange} />
    )
  } else if (Array.isArray(value)) {
    if (
      value.every((item) => typeof item === 'string') &&
      (value.length ||
        [
          'routes',
          'wires',
          'tags',
          'values',
          'ratios',
          'resolutions',
          'presets',
        ].includes(props.name))
    ) {
      const route = ['routes', 'wires'].includes(props.name)
      const values = value.map(String)
      const candidates = [
        ...new Set([
          ...(route ? props.routeOptions : []),
          ...values,
          ...(Array.isArray(props.suggestion)
            ? props.suggestion.filter((item) => typeof item === 'string')
            : []),
        ]),
      ]
      control = (
        <MultiSelect
          id={id}
          ariaLabel={label}
          options={candidates.map((item) => ({ value: item, label: item }))}
          selected={values}
          onChange={props.onChange}
          allowCreate={!route || props.routeOptions.length === 0}
          placeholder={t('Select or enter values')}
        />
      )
    } else {
      const fixedLength =
        props.name === 'media' ||
        props.path.includes('tokenRates') ||
        props.name === 'retailSeries'
      let itemLabels: string[] = []
      if (props.name === 'media') {
        itemLabels = ['Reference images', 'Reference videos', 'Reference audio']
      } else if (value.length === 2 && props.path.includes('tokenRates')) {
        itemLabels = ['Without reference video', 'With reference video']
      }
      control = (
        <div className='space-y-2'>
          {value.map((item, index) => (
            // eslint-disable-next-line react/no-array-index-key -- The configuration stores positional values that can repeat.
            <div className='flex items-end gap-1' key={index}>
              <div className='min-w-0 flex-1'>
                <ConfigField
                  name={itemLabels[index] ?? String(index + 1)}
                  path={props.path}
                  value={item}
                  routeOptions={props.routeOptions}
                  onChange={(next) =>
                    props.onChange(
                      value.map((v, i) => (i === index ? next : v))
                    )
                  }
                />
              </div>
              {!fixedLength && (
                <Button
                  variant='ghost'
                  size='icon-sm'
                  aria-label={t('Remove item')}
                  onClick={() =>
                    props.onChange(value.filter((_, i) => i !== index))
                  }
                >
                  <Trash2 />
                </Button>
              )}
            </div>
          ))}
          {!fixedLength && (
            <Button
              variant='outline'
              size='sm'
              onClick={() =>
                props.onChange([...value, structuredClone(value[0] ?? 0)])
              }
            >
              <Plus />
              {t('Add item')}
            </Button>
          )}
        </div>
      )
    }
  } else if (typeof value === 'number' || value === null) {
    control = (
      <Input
        id={id}
        type='number'
        step='any'
        value={value ?? ''}
        onChange={(event) =>
          props.onChange(
            event.target.value === '' ? null : Number(event.target.value)
          )
        }
      />
    )
  } else if (labels) {
    const options = [...new Set([...Object.keys(labels), value])]
    control = (
      <Combobox
        id={id}
        options={options.map((item) => ({
          value: item,
          label: t(labels[item] ?? item),
        }))}
        value={value}
        onValueChange={(next) => {
          if (next != null) props.onChange(next)
        }}
      />
    )
  } else {
    control = (
      <Input
        id={id}
        value={value}
        onChange={(event) => props.onChange(event.target.value)}
      />
    )
  }
  return (
    <Field className='min-w-0 gap-1.5'>
      <div className='flex min-w-0 items-center justify-between gap-1'>
        <FieldLabel htmlFor={id} className='min-w-0 break-words'>
          {label}
        </FieldLabel>
        {remove}
      </div>
      {control}
    </Field>
  )
}
