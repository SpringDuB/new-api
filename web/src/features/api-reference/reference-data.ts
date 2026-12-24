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
import type { TFunction } from 'i18next'

import { getMediaReferenceSections } from './media-reference-data'

const authHeaders = {
  bearer: ['Authorization: Bearer $API_KEY'],
  gemini: ['x-goog-api-key: $API_KEY'],
  anthropic: ['x-api-key: $API_KEY', 'anthropic-version: 2023-06-01'],
} as const

type RequestField = {
  name: string
  type?: string
  description: string
  required?: boolean | 'conditional' | 'unsupported'
}

type RequestPayload = { json: Record<string, unknown> } | { form: string[] }

type ExampleRequest = {
  payload?: RequestPayload
  stream?: boolean
  download?: string
}

type ExampleResponse = Record<string, unknown> | string

type EndpointExample = {
  id: string
  title: string
  description: string
  request?: ExampleRequest & {
    query?: string
    method?: 'HEAD'
    headers?: string[]
    showResponseHeaders?: boolean
  }
  response?: ExampleResponse
}

type Endpoint = ExampleRequest & {
  id: string
  title: string
  summary: string
  method: 'GET' | 'POST'
  path: `/${string}`
  examplePath?: `/${string}`
  auth: keyof typeof authHeaders
  catalog?: 'image' | 'video' | 'ark-video' | 'audio'
  fields?: RequestField[]
  response: ExampleResponse
  responseNote: string
  examples?: EndpointExample[]
  relatedIds?: string[]
}

type ReferenceSection = {
  id: string
  title: string
  endpoints: Endpoint[]
}

const chatModel = 'gpt-4o-mini'
const geminiModel = 'gemini-2.5-flash'
const claudeModel = 'claude-sonnet-4-6'
const textPrompt = 'Say hello in one sentence.'
const geminiInput = { contents: [{ parts: [{ text: textPrompt }] }] }
const geminiOutput = {
  candidates: [{ content: { role: 'model', parts: [{ text: 'Hello!' }] } }],
}

export function getReferenceSections(
  t: TFunction,
  audioModel?: string
): ReferenceSection[] {
  const model = {
    name: 'model',
    type: 'string',
    required: true,
    description: t('A model ID enabled for your API key.'),
  }
  const messages = {
    name: 'messages',
    type: 'array',
    required: true,
    description: t(
      'The conversation in order, with a role and content for each message.'
    ),
  }
  const stream = {
    name: 'stream',
    type: 'boolean',
    description: t('Set to true to receive server-sent events (SSE).'),
  }
  const geminiFields = [
    { ...model, name: '{model}' },
    {
      name: 'contents',
      type: 'array',
      description: t(
        'Conversation turns. Each turn contains an array of parts.'
      ),
      required: true,
    },
  ]
  return [
    {
      id: 'openai',
      title: 'OpenAI',
      endpoints: [
        {
          id: 'openai-models',
          title: t('List models'),
          summary: t('Discover the model IDs available to your API key.'),
          method: 'GET',
          path: '/v1/models',
          auth: 'bearer',
          response: {
            object: 'list',
            data: [{ id: chatModel, object: 'model' }],
          },
          responseNote: t(
            'The list depends on your key permissions and gateway configuration.'
          ),
        },
        {
          id: 'openai-chat',
          title: t('Chat completions'),
          summary: t(
            'Generate a reply using the OpenAI-compatible chat format.'
          ),
          method: 'POST',
          path: '/v1/chat/completions',
          auth: 'bearer',
          payload: {
            json: {
              model: chatModel,
              messages: [{ role: 'user', content: textPrompt }],
            },
          },
          fields: [model, messages, stream],
          response: {
            id: 'chatcmpl_example',
            object: 'chat.completion',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'Hello!' },
                finish_reason: 'stop',
              },
            ],
          },
          responseNote: t(
            'Read the reply from choices[].message.content. Streaming replies use choices[].delta.'
          ),
        },
        {
          id: 'openai-responses',
          title: t('Responses'),
          summary: t('Generate output using the OpenAI Responses format.'),
          method: 'POST',
          path: '/v1/responses',
          auth: 'bearer',
          payload: { json: { model: chatModel, input: textPrompt } },
          fields: [
            model,
            {
              name: 'input',
              type: 'string | array',
              required: true,
              description: t('Plain text or a list of input items.'),
            },
            stream,
          ],
          response: {
            id: 'resp_example',
            object: 'response',
            status: 'completed',
            output: [
              {
                type: 'message',
                role: 'assistant',
                content: [{ type: 'output_text', text: 'Hello!' }],
              },
            ],
          },
          responseNote: t(
            'Text appears in output[].content[] items of type output_text.'
          ),
        },
        {
          id: 'openai-embeddings',
          title: t('Embeddings'),
          summary: t(
            'Convert text into vectors for search and similarity matching.'
          ),
          method: 'POST',
          path: '/v1/embeddings',
          auth: 'bearer',
          payload: {
            json: {
              model: 'text-embedding-3-small',
              input: 'A mountain lake.',
            },
          },
          fields: [
            model,
            {
              name: 'input',
              type: 'string | string[]',
              required: true,
              description: t('Text or a list of texts to embed.'),
            },
          ],
          response: {
            object: 'list',
            data: [
              {
                object: 'embedding',
                index: 0,
                embedding: [0.019, -0.013, 0.022],
              },
            ],
          },
          responseNote: t(
            'Read vectors from data[].embedding. The example vector is shortened.'
          ),
        },
      ],
    },
    {
      id: 'gemini',
      title: 'Gemini',
      endpoints: [
        {
          id: 'gemini-generate',
          title: t('Generate content'),
          summary: t(
            'Generate a reply using Gemini’s native contents and parts format.'
          ),
          method: 'POST',
          path: '/v1beta/models/{model}:generateContent',
          examplePath: `/v1beta/models/${geminiModel}:generateContent`,
          auth: 'gemini',
          payload: { json: geminiInput },
          fields: geminiFields,
          response: geminiOutput,
          responseNote: t(
            'Read the reply from candidates[].content.parts[].text.'
          ),
        },
        {
          id: 'gemini-stream',
          title: t('Stream content'),
          summary: t(
            'Receive Gemini output incrementally as server-sent events.'
          ),
          method: 'POST',
          path: '/v1beta/models/{model}:streamGenerateContent?alt=sse',
          examplePath: `/v1beta/models/${geminiModel}:streamGenerateContent?alt=sse`,
          auth: 'gemini',
          payload: { json: geminiInput },
          fields: geminiFields,
          response: `data: ${JSON.stringify(geminiOutput)}`,
          responseNote: t(
            'With alt=sse, each data event contains a Gemini response chunk.'
          ),
          stream: true,
        },
      ],
    },
    {
      id: 'anthropic',
      title: 'Anthropic',
      endpoints: [
        {
          id: 'anthropic-messages',
          title: t('Messages'),
          summary: t(
            'Generate a Claude reply using the Anthropic Messages format.'
          ),
          method: 'POST',
          path: '/v1/messages',
          auth: 'anthropic',
          payload: {
            json: {
              model: claudeModel,
              max_tokens: 256,
              messages: [{ role: 'user', content: textPrompt }],
            },
          },
          fields: [
            model,
            messages,
            {
              name: 'max_tokens',
              type: 'integer',
              required: true,
              description: t('The maximum number of output tokens.'),
            },
            stream,
          ],
          response: {
            id: 'msg_example',
            type: 'message',
            role: 'assistant',
            content: [{ type: 'text', text: 'Hello!' }],
            stop_reason: 'end_turn',
          },
          responseNote: t('Read the reply from text blocks in content[].'),
        },
      ],
    },
    ...getMediaReferenceSections(t, audioModel),
  ]
}

export type { Endpoint, RequestField, ReferenceSection }

export function getRequestHeaders(endpoint: Endpoint): readonly string[] {
  return authHeaders[endpoint.auth]
}

export function getCurlExample(
  endpoint: Endpoint,
  origin: string,
  example?: EndpointExample
) {
  const request = example?.request ?? endpoint
  const method = example?.request?.method ?? endpoint.method
  const url = `${origin}${endpoint.examplePath ?? endpoint.path}${example?.request?.query ?? ''}`
  const command = [
    'curl',
    request.stream && '-N',
    request.download && '--fail',
    endpoint.id === 'audio-content' && '--location',
    method === 'HEAD' && '--head',
    example?.request?.showResponseHeaders && '--dump-header -',
    method === 'POST' && '-X POST',
    `'${url}'`,
  ]
    .filter(Boolean)
    .join(' ')
  const args = [
    ...getRequestHeaders(endpoint),
    ...(example?.request?.headers ?? []),
  ].map((header) => `-H "${header}"`)
  if (request.payload && 'json' in request.payload) {
    const json = JSON.stringify(request.payload.json, null, 2).replaceAll(
      "'",
      "'\\''"
    )
    args.push("-H 'Content-Type: application/json'", `--data '${json}'`)
  } else if (request.payload && 'form' in request.payload) {
    args.push(
      ...request.payload.form.map(
        (field) => `--form '${field.replaceAll("'", "'\\''")}'`
      )
    )
  }
  if (request.download) args.push(`--output ${request.download}`)
  return [command, ...args.map((arg) => `  ${arg}`)].join(' \\\n')
}
