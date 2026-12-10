import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'

import { ConfigFields } from './config-fields'
import {
  cloneEntry,
  fieldGroup,
  isRecord,
  type ConfigEdit,
  type ConfigGroup,
  type ConfigRecord,
  type ConfigTable,
} from './config-types'

function mergeSuggestions(
  left: ConfigRecord,
  right: ConfigRecord
): ConfigRecord {
  const merged = { ...left }
  for (const [key, value] of Object.entries(right)) {
    if (isRecord(merged[key]) && isRecord(value)) {
      merged[key] = mergeSuggestions(merged[key], value)
    } else if (!Object.hasOwn(merged, key)) merged[key] = value
  }
  return merged
}

export function ConfigEntryEditor(props: {
  table: ConfigTable
  rows: Record<string, ConfigRecord>
  entry?: string
  template?: string
  tokenRows?: Record<string, ConfigRecord>
  routeOptions: string[]
  onClose: () => void
  onStage: (edits: ConfigEdit[]) => void
}) {
  const { t } = useTranslation()
  const initialTemplate =
    props.template ?? props.entry ?? Object.keys(props.rows)[0] ?? ''
  const [template, setTemplate] = useState(initialTemplate)
  const [id, setID] = useState(props.entry ?? '')
  const [row, setRow] = useState<ConfigRecord>(() => {
    const source = props.rows[initialTemplate] ?? {}
    return props.entry
      ? structuredClone(source)
      : cloneEntry(source, props.table, initialTemplate)
  })
  const [group, setGroup] = useState<ConfigGroup>(
    props.table.kind === 'tokenPrices' || props.table.kind === 'pricing'
      ? 'prices'
      : 'general'
  )
  const [tokenRates, setTokenRates] = useState<ConfigRecord | undefined>(
    () => props.tokenRows?.[initialTemplate]
  )
  const tokenTable = props.table.kind === 'tokenPrices'
  const suggestions = useMemo(
    () => Object.values(props.rows).reduce(mergeSuggestions, {}),
    [props.rows]
  )
  const validID =
    id.trim() !== '' &&
    id === id.trim() &&
    id.length <= 160 &&
    !['__proto__', 'prototype', 'constructor'].includes(id) &&
    !/[,/\\]/.test(id) &&
    [...id].every((char) => char.charCodeAt(0) >= 32)
  const duplicate = !props.entry && Object.hasOwn(props.rows, id)
  const allGroups: { id: ConfigGroup; label: string }[] = [
    { id: 'general', label: t('General') },
    { id: 'routes', label: t('Upstream routes') },
    { id: 'capabilities', label: t('Capabilities') },
    { id: 'prices', label: t('Pricing') },
  ]
  const groups = tokenTable
    ? allGroups.filter((item) => item.id === 'prices')
    : allGroups
  function chooseTemplate(key: string | null) {
    if (!key || !props.rows[key]) return
    setTemplate(key)
    setTokenRates(props.tokenRows?.[key])
    setRow(cloneEntry(props.rows[key], props.table, key))
  }
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) props.onClose()
      }}
    >
      <SheetContent className='w-full gap-0 sm:max-w-3xl'>
        <SheetHeader className='border-b px-5 py-4 pr-12'>
          <SheetTitle>
            {props.entry
              ? t('Edit model configuration')
              : t('Add model configuration')}
          </SheetTitle>
          <SheetDescription className='break-all'>
            {props.entry ??
              t('Choose an existing capability profile as a starting point.')}
          </SheetDescription>
        </SheetHeader>
        <div className='min-h-0 flex-1 overflow-y-auto px-5 py-4'>
          <div className='space-y-4'>
            {!props.entry && (
              <Field>
                <FieldLabel>{t('Capability profile')}</FieldLabel>
                <Combobox
                  value={template}
                  onValueChange={chooseTemplate}
                  options={Object.keys(props.rows).map((key) => ({
                    value: key,
                    label: key,
                  }))}
                  placeholder={t('Choose template')}
                  className='w-full'
                />
              </Field>
            )}
            <Field>
              <FieldLabel htmlFor='config-entry-id'>
                {t('Model or route ID')}
              </FieldLabel>
              <Input
                id='config-entry-id'
                value={id}
                disabled={!!props.entry}
                onChange={(event) => setID(event.target.value)}
                placeholder={t('Enter exact upstream or public model ID')}
                className='font-mono'
                aria-invalid={duplicate || (id !== '' && !validID)}
              />
              {duplicate && (
                <FieldDescription className='text-destructive'>
                  {t('This upstream model is already configured')}
                </FieldDescription>
              )}
            </Field>
            <Tabs
              value={group}
              onValueChange={(value) => setGroup(value as ConfigGroup)}
            >
              <TabsList
                className='flex h-auto flex-wrap justify-start'
                variant='line'
              >
                {groups.map((item) => (
                  <TabsTrigger key={item.id} value={item.id}>
                    {item.label}
                  </TabsTrigger>
                ))}
              </TabsList>
              {groups.map((item) => {
                const keys = tokenTable
                  ? Object.keys(row)
                  : Object.keys(row).filter(
                      (key) => fieldGroup(key) === item.id
                    )
                const candidates = tokenTable
                  ? { ...suggestions }
                  : Object.fromEntries(
                      Object.entries(suggestions).filter(
                        ([key]) => fieldGroup(key) === item.id
                      )
                    )
                for (const key of props.table.optional ?? []) {
                  if (fieldGroup(key) !== item.id || key in candidates) continue
                  const defaults: ConfigRecord = {
                    wire: '',
                    publicModel: '',
                    total: 0,
                    title: '',
                    defaultResolution: '',
                    defaultSeconds: row.min ?? 5,
                    secondPrices: { '720p': 0 },
                    perSecond: false,
                  }
                  if (key in defaults) candidates[key] = defaults[key]
                }
                if (item.id === 'general' && props.table.retire) {
                  candidates.retired = false
                }
                if (
                  item.id === 'routes' &&
                  props.table.kind === 'videoRoutes'
                ) {
                  candidates.publicModel = ''
                }
                if (
                  item.id === 'prices' &&
                  props.table.kind === 'videoRoutes'
                ) {
                  candidates.salePrices = isRecord(row.costs)
                    ? Object.fromEntries(
                        Object.entries(row.costs).map(([key, value]) => [
                          key,
                          typeof value === 'number' ? value / 100 : 0,
                        ])
                      )
                    : {}
                }
                if (
                  item.id === 'routes' &&
                  props.table.kind === 'mediaRoutes'
                ) {
                  candidates.publicId = ''
                  candidates.privateRoute = true
                }
                return (
                  <TabsContent
                    key={item.id}
                    value={item.id}
                    className='mt-4 space-y-3'
                  >
                    <ConfigFields
                      value={row}
                      keys={keys}
                      suggestions={candidates}
                      onChange={setRow}
                      routeOptions={props.routeOptions}
                      path={[props.table.id]}
                    />
                    {item.id === 'prices' && props.tokenRows && (
                      <section className='space-y-3 rounded-lg border p-4'>
                        <h4 className='text-sm font-medium'>
                          {t('Price per million tokens')}
                        </h4>
                        {tokenRates ? (
                          <ConfigFields
                            value={tokenRates}
                            onChange={setTokenRates}
                            routeOptions={[]}
                            path={['tokenRates']}
                          />
                        ) : (
                          <Button
                            size='sm'
                            variant='outline'
                            onClick={() => setTokenRates({ '720p': [0, 0] })}
                          >
                            {t('Add token rates')}
                          </Button>
                        )}
                      </section>
                    )}
                    {keys.length === 0 &&
                      !(item.id === 'prices' && props.tokenRows) && (
                        <p className='text-muted-foreground text-sm'>
                          {t('Add the fields needed by this configuration.')}
                        </p>
                      )}
                  </TabsContent>
                )
              })}
            </Tabs>
          </div>
        </div>
        <SheetFooter className='border-t px-5 py-3'>
          <Button variant='outline' onClick={props.onClose}>
            {t('Cancel')}
          </Button>
          <Button
            disabled={!validID || duplicate}
            onClick={() => {
              const value =
                !props.entry &&
                props.table.kind === 'mediaRoutes' &&
                !row.privateRoute &&
                !row.publicId
                  ? { ...row, publicId: id.replace(/^lec-/, '') }
                  : row
              const changes: ConfigEdit[] = [
                { table: props.table.id, id, value },
              ]
              if (props.tokenRows && tokenRates) {
                changes.push({ table: 'tokenRates', id, value: tokenRates })
              }
              props.onStage(changes)
            }}
          >
            {t('Save to draft')}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
