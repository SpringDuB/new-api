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
import { ArrowRight01Icon, BookOpen01Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { CodeBlock } from '@/components/ai-elements/code-block'
import { CopyButton } from '@/components/copy-button'
import { EmptyState } from '@/components/empty-state'
import { ErrorState } from '@/components/error-state'
import { PublicLayout } from '@/components/layout/components/public-layout'
import { LoadingState } from '@/components/loading-state'
import { ModelSelector } from '@/components/model-group-selector'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { usePricingData } from '@/features/pricing/hooks/use-pricing-data'
import { ARK_VIDEO_PATH } from '@/features/pricing/lib/ark-video'
import { resolveCatalogApiBaseUrl } from '@/features/pricing/lib/model-documentation'
import { getModelFamily } from '@/features/pricing/lib/model-families'
import { getModuleAccessFromStatus } from '@/lib/nav-modules'
import { statusQueryOptions } from '@/lib/status-query'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/auth-store'

import { getCatalogReference } from './media-reference-data'
import {
  getCurlExample,
  getReferenceSections,
  getRequestHeaders,
  type Endpoint,
  type ReferenceSection,
} from './reference-data'
import seedAudioCatalog from './seed-audio-voices.json'

// Keep the three GT examples first. Decimal IDs must stay strings to preserve all digits.
// https://api.lecapi.net/docs/audios/lec-gt-seed-audio-1-5
// https://console.prompt-hubs.com/docs/model/seed-audio-1.5
const seedAudioVoices = Object.entries(seedAudioCatalog).map(
  ([value, [name, style, tags]]) => ({
    value,
    label: [name, style].filter(Boolean).join(' · '),
    description: [tags, value].filter(Boolean).join(' · '),
  })
)

function MethodLabel({ method }: { method: Endpoint['method'] }) {
  return (
    <Badge
      variant='outline'
      className={cn(
        'shrink-0 border-transparent px-1.5 font-mono text-[10px] font-semibold tracking-wide',
        method === 'GET'
          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
          : 'bg-blue-500/10 text-blue-700 dark:text-blue-300'
      )}
    >
      {method}
    </Badge>
  )
}

function ReferenceDirectory({
  sections,
  activeId,
  audioModel,
  onNavigate,
}: {
  sections: ReferenceSection[]
  activeId?: string
  audioModel?: string
  onNavigate?: () => void
}) {
  const { t } = useTranslation()
  const linkStyle =
    'hover:bg-muted hover:text-foreground aria-[current=page]:bg-muted aria-[current=page]:text-foreground focus-visible:ring-ring/50 text-muted-foreground flex min-h-8 items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-sm outline-none focus-visible:ring-2'

  return (
    <nav aria-label={t('API endpoints')} className='space-y-4'>
      <Link
        to='/docs'
        search={{ endpoint: undefined }}
        activeOptions={{ exact: true, explicitUndefined: true }}
        aria-current={!activeId ? 'page' : undefined}
        className={cn(linkStyle, 'justify-start font-medium')}
        onClick={onNavigate}
      >
        <HugeiconsIcon
          icon={BookOpen01Icon}
          className='size-4 shrink-0'
          aria-hidden='true'
        />
        {t('Overview')}
      </Link>
      {sections.map((section) => (
        <div key={section.id}>
          <div className='text-foreground px-2.5 pb-1 text-xs font-semibold'>
            {section.title}
          </div>
          <ul className='space-y-0.5'>
            {section.endpoints.map((endpoint) => (
              <li key={endpoint.id}>
                <Link
                  to='/docs'
                  search={{
                    endpoint: endpoint.id,
                    model: section.id === 'audio' ? audioModel : undefined,
                  }}
                  activeOptions={{ exact: true }}
                  className={linkStyle}
                  onClick={onNavigate}
                >
                  <span>{endpoint.title}</span>
                  <span aria-hidden='true'>
                    <MethodLabel method={endpoint.method} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  )
}

function ReferenceOverview({
  origin,
  sections,
}: {
  origin: string
  sections: ReferenceSection[]
}) {
  const { t } = useTranslation()
  const listModels = sections[0].endpoints[0]
  const request = getCurlExample(listModels, origin)

  return (
    <div className='space-y-10'>
      <section aria-labelledby='reference-title'>
        <p className='text-muted-foreground mb-3 font-mono text-xs font-medium tracking-[0.16em] uppercase'>
          {t('Developer documentation')}
        </p>
        <h1
          id='reference-title'
          className='text-4xl font-semibold tracking-tight sm:text-5xl'
        >
          {t('API Reference')}
        </h1>
        <p className='text-muted-foreground mt-4 max-w-2xl text-base/7'>
          {t(
            'Send text, image, audio, and video requests through one gateway. Choose an endpoint for its parameters and examples.'
          )}
        </p>
      </section>

      <section
        aria-labelledby='reference-quick-start'
        className='border-border border-y py-6 sm:py-7'
      >
        <div className='grid gap-5 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] xl:gap-8'>
          <div className='min-w-0 space-y-3'>
            <h2
              id='reference-quick-start'
              className='text-xl font-semibold tracking-tight'
            >
              {t('Quick start')}
            </h2>
            <p className='text-muted-foreground text-sm/6'>
              {t(
                'Set the API_KEY environment variable before running the examples. Use a gateway key, not a provider key, and keep it private.'
              )}
            </p>
            <p className='text-muted-foreground text-sm/6'>
              {t(
                'List the models available to your key before sending a request. Replace the model IDs in the examples with models enabled for your key.'
              )}
            </p>
            <div className='flex flex-wrap gap-2 pt-1'>
              <Link
                to='/keys'
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
              >
                {t('API Keys')}
                <HugeiconsIcon
                  icon={ArrowRight01Icon}
                  aria-hidden='true'
                  data-icon='inline-end'
                />
              </Link>
              <Link
                to='/pricing'
                className={buttonVariants({ variant: 'ghost', size: 'sm' })}
              >
                {t('Model library')}
                <HugeiconsIcon
                  icon={ArrowRight01Icon}
                  aria-hidden='true'
                  data-icon='inline-end'
                />
              </Link>
            </div>
          </div>
          <div className='min-w-0 space-y-3'>
            <div className='bg-muted/35 flex items-center gap-3 rounded-lg border py-2 ps-3 pe-2'>
              <div className='min-w-0 space-y-0.5'>
                <div className='text-muted-foreground text-xs'>
                  {t('API Base URL')}
                </div>
                <code className='block text-sm wrap-anywhere'>{origin}</code>
              </div>
              <CopyButton
                value={origin}
                className='ms-auto'
                aria-label={t('Copy base URL')}
              />
            </div>
            <CodeBlock
              code={request}
              title={`${listModels.method} ${listModels.path}`}
              language='bash'
              className='my-0'
              showToolbar
            >
              <CopyButton value={request} aria-label={t('Copy request')} />
            </CodeBlock>
          </div>
        </div>
      </section>

      <section aria-labelledby='reference-endpoints'>
        <h2
          id='reference-endpoints'
          className='text-xl font-semibold tracking-tight'
        >
          {t('API endpoints')}
        </h2>
        <div className='mt-4 grid gap-x-8 gap-y-5 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2'>
          {sections.map((section) => (
            <section key={section.id} className='min-w-0 border-t pt-3'>
              <h3 className='mb-1 text-sm font-semibold'>{section.title}</h3>
              <ul>
                {section.endpoints.map((endpoint) => (
                  <li key={endpoint.id}>
                    <Link
                      to='/docs'
                      search={{ endpoint: endpoint.id }}
                      className='hover:bg-muted/60 focus-visible:ring-ring/50 block rounded-md px-2.5 py-2 outline-none focus-visible:ring-2'
                    >
                      <span className='flex items-center gap-2 text-sm font-medium'>
                        <MethodLabel method={endpoint.method} />
                        {endpoint.title}
                        <HugeiconsIcon
                          icon={ArrowRight01Icon}
                          className='text-muted-foreground ms-auto size-3.5 shrink-0'
                          aria-hidden='true'
                        />
                      </span>
                      <code className='text-muted-foreground mt-1 block text-xs wrap-anywhere'>
                        {endpoint.path}
                      </code>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </section>
    </div>
  )
}

function EndpointExamples({
  endpoint,
  origin,
}: {
  endpoint: Endpoint
  origin: string
}) {
  const { t } = useTranslation()
  const [scenarioId, setScenarioId] = useState(endpoint.examples?.[0]?.id)
  const [selectedVoice, setSelectedVoice] = useState<string | null>(null)
  const [manualVoiceId, setManualVoiceId] = useState('')
  const [view, setView] = useState(
    endpoint.examples?.every(({ request }) => !request) ? 'response' : 'request'
  )
  const example =
    endpoint.examples?.find(({ id }) => id === scenarioId) ??
    endpoint.examples?.[0]
  const payload = example?.request?.payload
  const json = payload && 'json' in payload ? payload.json : undefined
  const readingVoice =
    endpoint.catalog === 'audio' &&
    String(json?.model).replace(/^lec-/, '') === 'gt-seed-audio-1-5' &&
    json?.scenario === 'text-reading' &&
    typeof json.voice_id === 'string'
      ? (selectedVoice ?? json.voice_id)
      : undefined
  const voiceId = readingVoice === 'manual' ? manualVoiceId : readingVoice
  // IDs are positive int64 strings. Number would round distinct voices together.
  const invalidVoice =
    readingVoice === 'manual' &&
    (!/^[1-9]\d{0,18}$/.test(manualVoiceId) ||
      BigInt(manualVoiceId) > 9223372036854775807n)
  const request = getCurlExample(
    endpoint,
    origin,
    voiceId && !invalidVoice && example
      ? {
          ...example,
          request: {
            ...example.request,
            payload: { json: { ...json, voice_id: voiceId } },
          },
        }
      : example
  )
  const responseData = example?.response ?? endpoint.response
  const isTextResponse = typeof responseData === 'string'
  const response = isTextResponse
    ? responseData
    : JSON.stringify(responseData, null, 2)
  const isStreaming = example?.request?.stream ?? endpoint.stream
  const textResponseFormat = isStreaming ? 'SSE' : 'HTTP'
  const requestResponse = (
    <Tabs value={view} onValueChange={setView}>
      <TabsList aria-label={t('Examples')}>
        <TabsTrigger value='request' className='px-3'>
          {t('Request')}
        </TabsTrigger>
        <TabsTrigger value='response' className='px-3'>
          {t('Response')}
        </TabsTrigger>
      </TabsList>
      <TabsContent value='request'>
        {!invalidVoice && (
          <CodeBlock
            code={request}
            language='bash'
            title='cURL'
            showToolbar
            className='my-0'
          >
            <CopyButton value={request} aria-label={t('Copy request')} />
          </CodeBlock>
        )}
      </TabsContent>
      <TabsContent value='response'>
        <CodeBlock
          code={response}
          language={isTextResponse ? 'plaintext' : 'json'}
          title={isTextResponse ? textResponseFormat : 'JSON'}
          showToolbar
          className='my-0'
        >
          <CopyButton value={response} aria-label={t('Copy response')} />
        </CodeBlock>
      </TabsContent>
    </Tabs>
  )

  if (!endpoint.examples || !example) return requestResponse

  return (
    <section aria-labelledby='example-scenarios' className='space-y-2'>
      <h2 id='example-scenarios' className='text-base font-semibold'>
        {t('Example scenarios')}
      </h2>
      <Tabs value={example.id} onValueChange={setScenarioId}>
        <TabsList
          aria-labelledby='example-scenarios'
          className='w-full flex-wrap justify-start gap-1 group-data-horizontal/tabs:h-auto'
        >
          {endpoint.examples.map(({ id, title }) => (
            <TabsTrigger
              key={id}
              value={id}
              className='h-auto min-h-8 max-w-full flex-none px-2.5 py-1 text-start whitespace-normal'
            >
              {title}
            </TabsTrigger>
          ))}
        </TabsList>
        {endpoint.examples.map(({ id, description }) => (
          <TabsContent key={id} value={id} className='space-y-3'>
            <p className='text-muted-foreground text-sm/6'>{description}</p>
            {id === example.id && readingVoice && (
              <FieldGroup className='gap-3'>
                <Field className='gap-1.5'>
                  <FieldLabel htmlFor='seed-reading-voice'>
                    {t('Voice')}
                  </FieldLabel>
                  <Combobox
                    id='seed-reading-voice'
                    options={[
                      ...seedAudioVoices.slice(0, 3),
                      {
                        value: 'manual',
                        label: t('Enter a voice ID manually'),
                      },
                      ...seedAudioVoices.slice(3),
                    ]}
                    value={readingVoice}
                    onValueChange={setSelectedVoice}
                    searchPlaceholder={t('Search by voice name or ID')}
                  />
                </Field>
                {readingVoice === 'manual' && (
                  <Field className='gap-1.5'>
                    <FieldLabel htmlFor='seed-reading-voice-id'>
                      {t('Voice ID')}
                    </FieldLabel>
                    <Input
                      id='seed-reading-voice-id'
                      inputMode='numeric'
                      required
                      aria-invalid={invalidVoice}
                      aria-describedby={
                        invalidVoice ? 'seed-voice-error' : undefined
                      }
                      value={manualVoiceId}
                      onChange={(event) =>
                        setManualVoiceId(event.target.value.trim())
                      }
                    />
                    {invalidVoice && (
                      <FieldError id='seed-voice-error'>
                        {t('Enter a valid numeric voice ID.')}
                      </FieldError>
                    )}
                  </Field>
                )}
              </FieldGroup>
            )}
            {id === example.id && requestResponse}
          </TabsContent>
        ))}
      </Tabs>
    </section>
  )
}

type DetailProps = {
  endpoint: Endpoint
  section: ReferenceSection
  origin: string
}

function EndpointDetail({
  endpoint,
  section,
  origin,
  catalogControls,
  modelName,
}: DetailProps & { catalogControls?: ReactNode; modelName?: string }) {
  const { t } = useTranslation()
  const relatedEndpoints = endpoint.relatedIds?.flatMap((id) =>
    section.endpoints.filter((candidate) => candidate.id === id)
  )

  return (
    <article className='space-y-6'>
      <div className='space-y-3'>
        <div className='text-muted-foreground flex items-center gap-2 text-sm'>
          <Link
            to='/docs'
            search={{ endpoint: undefined }}
            className='hover:text-foreground hover:underline'
          >
            {t('API Reference')}
          </Link>
          <HugeiconsIcon
            icon={ArrowRight01Icon}
            className='size-3.5'
            aria-hidden='true'
          />
          <span>{section.title}</span>
        </div>
        <h1 className='text-3xl font-semibold tracking-tight sm:text-4xl'>
          {endpoint.title}
        </h1>
        <p className='text-muted-foreground max-w-2xl text-base/7'>
          {endpoint.summary}
        </p>
      </div>

      <div className='bg-muted/35 flex items-center gap-3 rounded-lg border py-2 ps-3 pe-2'>
        <MethodLabel method={endpoint.method} />
        <code className='min-w-0 flex-1 text-sm wrap-anywhere'>
          {endpoint.path}
        </code>
        <CopyButton
          value={endpoint.path}
          aria-label={t('Copy endpoint path')}
        />
      </div>

      {catalogControls}
      <div className='grid min-w-0 items-start gap-7 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] xl:gap-8'>
        <div className='min-w-0 space-y-6'>
          <section aria-labelledby='endpoint-authentication'>
            <h2
              id='endpoint-authentication'
              className='mb-2 text-base font-semibold'
            >
              {t('Authentication')}
            </h2>
            <ul className='text-muted-foreground space-y-1 text-sm'>
              {getRequestHeaders(endpoint).map((header) => (
                <li key={header}>
                  <code className='wrap-anywhere'>{header}</code>
                </li>
              ))}
            </ul>
          </section>
          {endpoint.fields && (
            <section aria-labelledby='endpoint-parameters'>
              <h2
                id='endpoint-parameters'
                className='mb-2 text-base font-semibold'
              >
                {endpoint.catalog
                  ? t('Model parameters')
                  : t('Common parameters')}
              </h2>
              <dl className='divide-y border-y'>
                {endpoint.fields.map((field) => {
                  let requirement: string | undefined
                  if (field.required === 'unsupported') {
                    requirement = t('Unsupported field')
                  } else if (field.required === 'conditional') {
                    requirement = t('Conditionally required')
                  } else if (field.required) {
                    requirement = t('Required')
                  } else if (
                    field.required === false ||
                    (!endpoint.catalog && endpoint.examples)
                  ) {
                    requirement = t('Optional')
                  }

                  return (
                    <div key={field.name} className='space-y-1 py-2.5'>
                      <dt className='flex flex-wrap items-center gap-x-2 gap-y-1 text-sm'>
                        <code className='font-medium'>{field.name}</code>
                        {field.type && (
                          <code className='text-muted-foreground text-xs'>
                            {field.type}
                          </code>
                        )}
                        {requirement && (
                          <Badge
                            variant={
                              field.required === true ? 'secondary' : 'outline'
                            }
                          >
                            {requirement}
                          </Badge>
                        )}
                      </dt>
                      <dd className='text-muted-foreground text-sm/6 whitespace-pre-line'>
                        {field.description}
                      </dd>
                    </div>
                  )
                })}
              </dl>
            </section>
          )}
          <section aria-labelledby='endpoint-response'>
            <h2 id='endpoint-response' className='mb-2 text-base font-semibold'>
              {t('Response')}
            </h2>
            <p className='text-muted-foreground text-sm/6 whitespace-pre-line'>
              {endpoint.responseNote}
            </p>
          </section>
          {relatedEndpoints && relatedEndpoints.length > 0 && (
            <section aria-labelledby='related-endpoints'>
              <h2
                id='related-endpoints'
                className='mb-2 text-base font-semibold'
              >
                {t('Related endpoints')}
              </h2>
              <ul className='divide-y border-y'>
                {relatedEndpoints.map(({ id, title }) => (
                  <li key={id}>
                    <Link
                      to='/docs'
                      search={{
                        endpoint: id,
                        model: section.id === 'audio' ? modelName : undefined,
                      }}
                      className='hover:bg-muted/60 focus-visible:ring-ring/50 flex items-center justify-between gap-2 rounded-md px-2 py-2 text-sm outline-none focus-visible:ring-2'
                    >
                      {title}
                      <HugeiconsIcon
                        icon={ArrowRight01Icon}
                        className='text-muted-foreground size-3.5 shrink-0'
                        aria-hidden='true'
                      />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        {!endpoint.catalog || endpoint.examples?.length ? (
          <div className='min-w-0 max-xl:row-start-1'>
            <EndpointExamples
              key={modelName}
              endpoint={endpoint}
              origin={origin}
            />
          </div>
        ) : null}
      </div>
    </article>
  )
}

function CatalogEndpointDetail({
  endpoint,
  section,
  origin,
  modelName,
}: DetailProps & { modelName?: string }) {
  const { t } = useTranslation()
  const navigate = useNavigate({ from: '/docs' })
  const {
    data: status,
    isLoading: loadingStatus,
    error: statusError,
    refetch: refetchStatus,
  } = useQuery(statusQueryOptions)
  const signedIn = useAuthStore((state) => !!state.auth.user)
  const access = getModuleAccessFromStatus(status ?? null, 'pricing')
  const canRead =
    !!status &&
    !statusError &&
    access.enabled &&
    (!access.requireAuth || signedIn)
  const { models, endpointMap, isLoading, error, refetch } =
    usePricingData(canRead)
  // The async image endpoint replays a JSON generation request. Match the same
  // published POST binding that supplies the example on the model details page.
  const path = {
    image: '/v1/images/generations',
    'ark-video': ARK_VIDEO_PATH,
    video: '/v1/videos',
    audio: '/v1/audios',
  }[endpoint.catalog ?? 'video']
  const options =
    canRead && !error
      ? models.filter((model) =>
          model.supported_endpoint_types?.some((type) => {
            const binding = endpointMap[type]
            return (
              binding?.path === path &&
              (!binding.method || binding.method.toUpperCase() === 'POST')
            )
          })
        )
      : []
  const model = modelName
    ? options.find((item) => item.model_name === modelName)
    : options[0]
  const documented = getCatalogReference(t, endpoint, model)
  let controls: ReactNode
  if (loadingStatus || (canRead && isLoading)) {
    controls = <LoadingState inline message={t('Loading...')} />
  } else if (!status || statusError || (canRead && error)) {
    controls = (
      <ErrorState
        title={t('Could not load the model library.')}
        onRetry={() =>
          void (status && !statusError ? refetch() : refetchStatus())
        }
      />
    )
  } else if (!canRead) {
    controls = (
      <EmptyState
        title={t('Model library unavailable')}
        action={
          access.enabled && (
            <Link
              to='/pricing'
              className={buttonVariants({ variant: 'outline' })}
            >
              {t('Sign in')}
            </Link>
          )
        }
      />
    )
  } else if (!options.length) {
    controls = <EmptyState title={t('No models available in this category')} />
  } else {
    controls = (
      <section aria-label={t('Select Model')} className='space-y-2'>
        <p className='text-muted-foreground text-sm'>
          {endpoint.catalog === 'ark-video'
            ? t(
                'Select a model to see its published limits. Each example shows which model it uses in the request body.'
              )
            : t(
                'Select a model to see the same fields and limits as its model card.'
              )}
        </p>
        <div className='flex flex-wrap items-center gap-3'>
          <ModelSelector
            selectedModel={model?.model_name ?? ''}
            models={options.map((m) => ({
              value: m.model_name,
              label: m.model_name,
              category: getModelFamily(m),
            }))}
            onModelChange={(name) =>
              void navigate({
                search: { endpoint: endpoint.id, model: name },
                resetScroll: false,
              })
            }
          />
          {model && (
            <Link
              to='/pricing/$modelId'
              params={{ modelId: model.model_name }}
              className='text-primary inline-flex items-center gap-1 text-sm hover:underline'
            >
              <span className='sm:hidden'>{model.model_name} · </span>
              {t('Model details')}
              <HugeiconsIcon
                icon={ArrowRight01Icon}
                className='size-3.5'
                aria-hidden='true'
              />
            </Link>
          )}
        </div>
        {!model && <p role='status'>{t('Model not found')}</p>}
        {model && !documented.examples?.length && (
          <p className='text-muted-foreground text-sm whitespace-pre-line'>
            {documented.fields?.length
              ? t(
                  'No request example is available for these model requirements.'
                )
              : model.description ||
                t(
                  'Detailed capabilities have not been published for this model yet.'
                )}
          </p>
        )}
      </section>
    )
  }
  return (
    <EndpointDetail
      endpoint={documented}
      section={section}
      origin={resolveCatalogApiBaseUrl(status?.server_address, origin)}
      catalogControls={controls}
      modelName={model?.model_name}
    />
  )
}

export function ApiReference({
  endpointId,
  modelName,
}: {
  endpointId?: string
  modelName?: string
}) {
  const { t } = useTranslation()
  const [directoryOpen, setDirectoryOpen] = useState(false)
  const audioModel = endpointId?.startsWith('audio-') ? modelName : undefined
  const sections = getReferenceSections(t, audioModel)
  const section = sections.find(({ endpoints }) =>
    endpoints.some(({ id }) => id === endpointId)
  )
  const endpoint = section?.endpoints.find(({ id }) => id === endpointId)
  const origin = window.location.origin
  let detail = <ReferenceOverview origin={origin} sections={sections} />
  if (endpoint && section) {
    detail = endpoint.catalog ? (
      <CatalogEndpointDetail
        endpoint={endpoint}
        section={section}
        origin={origin}
        modelName={modelName}
      />
    ) : (
      <EndpointDetail
        key={endpoint.id}
        endpoint={endpoint}
        section={section}
        modelName={audioModel}
        origin={origin}
      />
    )
  }

  return (
    <PublicLayout showMainContainer={false}>
      <main className='mx-auto max-w-7xl pt-(--stolas-public-header-offset) md:grid md:grid-cols-[13rem_minmax(0,1fr)] md:px-6 lg:grid-cols-[15rem_minmax(0,1fr)] lg:px-10'>
        <div className='bg-background sticky top-(--stolas-public-header-offset) z-30 flex items-center justify-between gap-2 border-b px-4 py-2 md:hidden'>
          <Sheet open={directoryOpen} onOpenChange={setDirectoryOpen}>
            <SheetTrigger render={<Button variant='outline' size='sm' />}>
              <HugeiconsIcon
                icon={BookOpen01Icon}
                aria-hidden='true'
                data-icon='inline-start'
              />
              {t('API endpoints')}
            </SheetTrigger>
            <SheetContent side='left' className='w-[min(22rem,90vw)] gap-0'>
              <SheetHeader className='border-b'>
                <SheetTitle>{t('API Reference')}</SheetTitle>
                <SheetDescription className='sr-only'>
                  {t('Choose an endpoint to view its documentation.')}
                </SheetDescription>
              </SheetHeader>
              <div className='min-h-0 overflow-y-auto p-3'>
                <ReferenceDirectory
                  sections={sections}
                  activeId={endpoint?.id}
                  audioModel={audioModel}
                  onNavigate={() => setDirectoryOpen(false)}
                />
              </div>
            </SheetContent>
          </Sheet>
          <span className='text-muted-foreground truncate text-xs'>
            {endpoint?.title ?? t('Overview')}
          </span>
        </div>

        <aside className='hidden md:sticky md:top-(--stolas-public-header-offset) md:block md:h-[calc(100dvh-var(--stolas-public-header-offset))] md:self-start md:overflow-y-auto md:border-e md:py-6 md:pe-3 lg:pe-5'>
          <ReferenceDirectory
            sections={sections}
            activeId={endpoint?.id}
            audioModel={audioModel}
          />
        </aside>

        <div className='min-w-0 px-4 py-6 sm:px-6 md:py-9 md:ps-7 md:pe-0 lg:ps-10'>
          {detail}
        </div>
      </main>
    </PublicLayout>
  )
}
