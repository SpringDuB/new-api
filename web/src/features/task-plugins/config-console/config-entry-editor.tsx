import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { MultiSelect } from '@/components/multi-select'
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
import { getServerErrorMessage } from '@/lib/server-error-message'

import { fetchTaskModelCatalog, listTaskModelCatalogChannels } from '../api'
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

function validConfigID(id: string) {
  return (
    id.trim() !== '' &&
    id === id.trim() &&
    new TextEncoder().encode(id).length <= 160 &&
    !['__proto__', 'prototype', 'constructor'].includes(id) &&
    !/[\p{Cc},/\\]/u.test(id)
  )
}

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

function ConfigIDInput(props: {
  id: string
  value: string
  onChange: (value: string) => void
  options: { value: string; label: string }[]
  disabled?: boolean
  invalid?: boolean
}) {
  const { t } = useTranslation()
  if (!props.disabled && props.options.length > 0) {
    return (
      <Combobox
        id={props.id}
        value={props.value}
        onValueChange={(value) => props.onChange(value ?? '')}
        options={props.options}
        placeholder={t('Search or enter an ID')}
        allowCustomValue
        className='font-mono'
        aria-invalid={props.invalid}
      />
    )
  }
  return (
    <Input
      id={props.id}
      value={props.value}
      disabled={props.disabled}
      onChange={(event) => props.onChange(event.target.value)}
      placeholder={t('Enter exact upstream or public model ID')}
      className='font-mono'
      aria-invalid={props.invalid}
    />
  )
}

export function ConfigEntryEditor(props: {
  table: ConfigTable
  rows: Record<string, ConfigRecord>
  entry?: string
  template?: string
  tokenRows?: Record<string, ConfigRecord>
  routeOptions: string[]
  pluginKey: string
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
  const { kind, optional } = props.table
  const routeDefinition = kind === 'mediaRoutes' || kind === 'videoRoutes'
  const modelDefinition = kind === 'videoModels' || kind === 'imageModels'
  // Pool members reference configured routes. Their choices come from the
  // existing route table, while a model's own route can use any upstream ID.
  let identityField:
    | 'publicId'
    | 'publicModel'
    | 'routes'
    | 'wires'
    | 'wire'
    | undefined
  if (!props.entry) {
    if (kind === 'mediaRoutes') identityField = 'publicId'
    else if (kind === 'videoRoutes') identityField = 'publicModel'
    else if (modelDefinition) {
      identityField = (['routes', 'wires', 'wire'] as const).find(
        (key) => key in suggestions || optional?.includes(key)
      )
    }
  }
  const multiple = identityField === 'routes' || identityField === 'wires'
  const requiredUpstream =
    multiple || (identityField === 'wire' && !optional?.includes('wire'))
  const [secondaryID, setSecondaryID] = useState<string | string[]>(() => {
    const initial =
      props.template && identityField && !routeDefinition
        ? props.rows[props.template]?.[identityField]
        : undefined
    if (multiple) return Array.isArray(initial) ? initial.map(String) : []
    return typeof initial === 'string' ? initial : ''
  })
  const canFetchCatalog = !props.entry && (routeDefinition || modelDefinition)
  const [selectedChannel, setSelectedChannel] = useState<string | null>(null)
  const channels = useQuery({
    queryKey: ['task-model-catalog-channels', props.pluginKey],
    queryFn: ({ signal }) =>
      listTaskModelCatalogChannels(props.pluginKey, signal),
    enabled: canFetchCatalog,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const availableChannels = channels.data ?? []
  const defaultChannel =
    availableChannels.length === 1 ? String(availableChannels[0].id) : ''
  const channel =
    selectedChannel &&
    availableChannels.some(({ id }) => String(id) === selectedChannel)
      ? selectedChannel
      : defaultChannel
  const catalog = useQuery({
    queryKey: ['task-model-upstream-catalog', props.pluginKey, channel],
    queryFn: ({ signal }) =>
      fetchTaskModelCatalog(props.pluginKey, channel, signal),
    enabled: false,
    retry: false,
  })
  const upstreamOptions = useMemo(
    () => (catalog.data ?? []).map((id) => ({ value: id, label: id })),
    [catalog.data]
  )
  const modelOptions = useMemo(
    () => upstreamOptions.filter(({ value }) => validConfigID(value)),
    [upstreamOptions]
  )
  const entryOptions = useMemo(
    () => modelOptions.filter(({ value }) => !Object.hasOwn(props.rows, value)),
    [modelOptions, props.rows]
  )
  let entryLabel = t('Model or route ID')
  if (routeDefinition) entryLabel = t('Upstream model ID')
  else if (modelDefinition) entryLabel = t('Public model ID')
  const secondaryLabel = routeDefinition
    ? t('Public model ID')
    : t('Upstream model ID')
  const catalogError = channels.error ?? catalog.error
  let catalogStatus: string | undefined
  if (!channels.isFetching && channels.data?.length === 0) {
    catalogStatus = t(
      'No enabled channel is linked to this plugin. You can enter IDs manually.'
    )
  } else if (catalog.data && !catalog.isFetching) {
    catalogStatus = t(
      'Upstream models loaded. Search in the ID fields or enter your own.'
    )
  }
  const validID = validConfigID(id)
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
                <FieldLabel htmlFor='config-capability-profile'>
                  {t('Capability profile')}
                </FieldLabel>
                <Combobox
                  id='config-capability-profile'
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
            {canFetchCatalog && (
              <section className='space-y-2 rounded-lg border p-3'>
                <Field>
                  <FieldLabel htmlFor='config-catalog-channel'>
                    {t('Upstream model catalog')}
                  </FieldLabel>
                  <div className='flex flex-wrap items-start gap-2'>
                    <Combobox
                      id='config-catalog-channel'
                      className='min-w-40 flex-1'
                      disabled={!channels.data?.length}
                      value={channel}
                      onValueChange={setSelectedChannel}
                      options={availableChannels.map(({ id, name }) => ({
                        value: String(id),
                        label: `${name} (#${id})`,
                      }))}
                      placeholder={
                        channels.isFetching
                          ? t('Loading...')
                          : t('Choose an upstream channel')
                      }
                    />
                    <Button
                      variant='outline'
                      disabled={!channel || catalog.isFetching}
                      onClick={() => void catalog.refetch()}
                    >
                      {catalog.isFetching
                        ? t('Loading...')
                        : t('Fetch upstream models')}
                    </Button>
                  </div>
                  {catalogError ? (
                    <FieldDescription role='alert' className='text-destructive'>
                      {getServerErrorMessage(catalogError)}
                    </FieldDescription>
                  ) : (
                    catalogStatus && (
                      <FieldDescription role='status'>
                        {catalogStatus}
                      </FieldDescription>
                    )
                  )}
                </Field>
              </section>
            )}
            <div className='grid gap-3 sm:grid-cols-2'>
              <Field className={identityField ? undefined : 'sm:col-span-2'}>
                <FieldLabel htmlFor='config-entry-id'>{entryLabel}</FieldLabel>
                <ConfigIDInput
                  id='config-entry-id'
                  value={id}
                  options={entryOptions}
                  onChange={setID}
                  disabled={!!props.entry}
                  invalid={duplicate || (id !== '' && !validID)}
                />
                {duplicate && (
                  <FieldDescription className='text-destructive'>
                    {t('This upstream model is already configured')}
                  </FieldDescription>
                )}
                {!duplicate &&
                  modelDefinition &&
                  !props.entry &&
                  !identityField && (
                    <FieldDescription>
                      {t(
                        'This plugin uses the same ID for the public model and the upstream model.'
                      )}
                    </FieldDescription>
                  )}
              </Field>
              {identityField && (
                <Field>
                  <FieldLabel htmlFor='config-secondary-id'>
                    {multiple ? t('Upstream model IDs') : secondaryLabel}
                  </FieldLabel>
                  {Array.isArray(secondaryID) ? (
                    <MultiSelect
                      id='config-secondary-id'
                      ariaLabel={t('Upstream model IDs')}
                      selected={secondaryID}
                      options={upstreamOptions}
                      onChange={setSecondaryID}
                      allowCreate
                      placeholder={t('Select or enter values')}
                    />
                  ) : (
                    <ConfigIDInput
                      id='config-secondary-id'
                      value={secondaryID}
                      onChange={setSecondaryID}
                      options={routeDefinition ? modelOptions : upstreamOptions}
                    />
                  )}
                </Field>
              )}
            </div>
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
                if (identityField) delete candidates[identityField]
                const visibleKeys = keys.filter((key) => key !== identityField)
                return (
                  <TabsContent
                    key={item.id}
                    value={item.id}
                    className='mt-4 space-y-3'
                  >
                    <ConfigFields
                      value={row}
                      keys={visibleKeys}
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
                    {visibleKeys.length === 0 &&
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
            disabled={
              !validID || duplicate || (requiredUpstream && !secondaryID.length)
            }
            onClick={() => {
              const value = { ...row }
              if (identityField) {
                if (secondaryID.length > 0) value[identityField] = secondaryID
                else delete value[identityField]
              }
              if (
                !props.entry &&
                kind === 'mediaRoutes' &&
                !value.privateRoute &&
                !value.publicId
              ) {
                value.publicId = id.replace(/^lec-/, '')
              }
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
