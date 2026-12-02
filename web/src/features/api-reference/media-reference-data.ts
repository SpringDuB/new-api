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

import {
  ARK_VIDEO_PATH,
  arkVideoRequest,
} from '@/features/pricing/lib/ark-video'
import {
  getDocumentedParameters,
  getDocumentedRequestExamples,
} from '@/features/pricing/lib/model-documentation'
import type { PricingModel } from '@/features/pricing/types'

import type { Endpoint, RequestField, ReferenceSection } from './reference-data'

const imageModel = 'gpt-image-1'
const imageUrlModel = 'doubao-seedream-4-5-251128'
const taskId = 'task_example'
const editPrompt = 'Add a small boat to the lake.'
const sourceUrl = 'https://example.com/source.png'
const base64Image = { data: [{ b64_json: '<base64 image data>' }] }
const urlImage = { data: [{ url: 'https://example.com/generated.png' }] }
const imageEditForm = [
  `model=${imageModel}`,
  'image=@source.png',
  `prompt=${editPrompt}`,
]
const videoTask = { id: taskId, object: 'video' }
const imageTask = { id: taskId, object: 'image.task', created_at: 1710000000 }
const videoContentHeaders = 'Content-Type: video/mp4\nContent-Length: 7340032'

function imageStreamResponse(operation: 'generation' | 'edit') {
  const event = `image_${operation}`
  return [
    `event: ${event}.partial_image\ndata: {"type":"${event}.partial_image","partial_image_index":0,"b64_json":"<preview data>"}`,
    `event: ${event}.completed\ndata: {"type":"${event}.completed","b64_json":"<base64 image data>"}`,
    'data: [DONE]',
  ].join('\n\n')
}

export function getMediaReferenceSections(t: TFunction): ReferenceSection[] {
  const requiredOnly = t('Required fields only')
  const imageSettings = t('With size and quality')
  const streaming = t('Streaming previews')
  const queued = t('Queued')
  const inProgress = t('In progress')
  const completed = t('Completed')
  const failed = t('Failed')
  const model = {
    name: 'model',
    type: 'string',
    required: true,
    description: t('A model ID enabled for your API key.'),
  }
  const prompt = {
    name: 'prompt',
    type: 'string',
    required: true,
    description: t('A description of the media to generate or edit.'),
  }
  const imageSize = {
    name: 'size',
    type: 'string',
    description: t(
      'Use WIDTHxHEIGHT, such as 1536x1024 for GPT Image. Some models use presets such as Seedream 2K.'
    ),
  }
  const quality = {
    name: 'quality',
    type: 'string',
    description: t(
      'For GPT Image: auto, low, medium, or high. Other models may use different values.'
    ),
  }
  const count = {
    name: 'n',
    type: 'integer',
    description: t(
      'Number of images. Defaults to 1; supported counts depend on the model.'
    ),
  }
  const imageResponseFormat = {
    name: 'response_format',
    type: 'string',
    description: t(
      'For channels that accept it: url returns data[].url; b64_json returns Base64. Omit this field for GPT Image.'
    ),
  }
  const outputFormat = {
    name: 'output_format',
    type: 'string',
    description: t(
      'For GPT Image: png, jpeg, or webp. This sets the file format, not the response format.'
    ),
  }
  const imageStreamFields = [
    {
      name: 'stream',
      type: 'boolean',
      description: t('Set to true to receive server-sent events (SSE).'),
    },
    {
      name: 'partial_images',
      type: 'integer',
      description: t(
        'For GPT Image streaming: request 0 to 3 previews. A channel may return only the final image.'
      ),
    },
  ]
  const imageResponseNote = t(
    'Read data[].url or decode data[].b64_json. Save URLs promptly; providers may expire them.'
  )
  const streamNote = t(
    'Use curl -N to see SSE events as they arrive. Save the completed image, not a partial preview.'
  )
  const taskIdField = {
    name: '{task_id}',
    type: 'string',
    required: true,
    description: t(
      'Replace task_example with the id returned when you created the task.'
    ),
  }

  return [
    {
      id: 'images',
      title: t('Images'),
      endpoints: [
        {
          id: 'image-generate',
          title: t('Generate an image'),
          summary: t('Generate an image from a text prompt.'),
          method: 'POST',
          path: '/v1/images/generations',
          auth: 'bearer',
          catalog: 'image',
          response: urlImage,
          responseNote: imageResponseNote,
          relatedIds: ['image-edit', 'image-task-create'],
        },
        {
          id: 'image-edit',
          title: t('Edit an image'),
          summary: t(
            'These OpenAI-compatible editing examples are for GPT Image and Seedream. For a catalog model, check its own reference-image fields on the generation page.'
          ),
          method: 'POST',
          path: '/v1/images/edits',
          auth: 'bearer',
          payload: { form: imageEditForm },
          fields: [
            model,
            prompt,
            {
              name: 'image / image[]',
              type: 'file | file[]',
              required: true,
              description: t(
                'Use image for one file or repeat image[] for multiple files. On supported Seedream channels, send image as a URL in JSON instead.'
              ),
            },
            {
              name: 'mask',
              type: 'file',
              description: t(
                'Optional PNG mask the same size as the first input image. Transparent areas mark where to edit.'
              ),
            },
            imageSize,
            quality,
            count,
            outputFormat,
            imageResponseFormat,
            {
              name: 'input_fidelity',
              type: 'string',
              description: t(
                'For supported GPT Image models: low or high. Use high to better preserve details from the inputs.'
              ),
            },
            ...imageStreamFields,
          ],
          response: base64Image,
          responseNote: imageResponseNote,
          relatedIds: ['image-generate'],
          examples: [
            {
              id: 'minimal',
              title: requiredOnly,
              description: t(
                'Upload model, prompt, and image as multipart form data. Replace source.png with your file; curl sets the Content-Type boundary.'
              ),
            },
            {
              id: 'settings',
              title: imageSettings,
              description: t(
                'Ask for a square, high-quality image and preserve more detail from the source.'
              ),
              request: {
                payload: {
                  form: [
                    ...imageEditForm,
                    'size=1024x1024',
                    'quality=high',
                    'input_fidelity=high',
                    'output_format=png',
                  ],
                },
              },
            },
            {
              id: 'mask',
              title: t('With a mask'),
              description: t(
                'Upload mask.png alongside source.png. The mask must match the source dimensions and have an alpha channel.'
              ),
              request: {
                payload: { form: [...imageEditForm, 'mask=@mask.png'] },
              },
            },
            {
              id: 'multiple',
              title: t('Multiple source images'),
              description: t(
                'Use image[] for both files; do not mix image and image[] in the same upload.'
              ),
              request: {
                payload: {
                  form: [
                    `model=${imageModel}`,
                    'image[]=@source.png',
                    'image[]=@reference.png',
                    'prompt=Restyle the first image using the second as a reference.',
                  ],
                },
              },
            },
            {
              id: 'url',
              title: t('Edit from an image URL'),
              description: t(
                'Seedream accepts image as a JSON URL. Replace the example URL with one the provider can read.'
              ),
              request: {
                payload: {
                  json: {
                    model: imageUrlModel,
                    prompt: editPrompt,
                    image: sourceUrl,
                    size: '2K',
                    response_format: 'url',
                  },
                },
              },
              response: urlImage,
            },
            {
              id: 'stream',
              title: streaming,
              description: streamNote,
              request: {
                payload: {
                  form: [...imageEditForm, 'stream=true', 'partial_images=2'],
                },
                stream: true,
              },
              response: imageStreamResponse('edit'),
            },
          ],
        },
        {
          id: 'image-task-create',
          title: t('Submit an image task'),
          summary: t(
            'Queue image generation without keeping the request open.'
          ),
          method: 'POST',
          path: '/v1/images/tasks',
          auth: 'bearer',
          catalog: 'image',
          response: { ...imageTask, status: 'queued', progress: '0%' },
          responseNote: t(
            'HTTP 202 means the task was queued. Save id and poll the status endpoint. This endpoint accepts JSON and does not support streaming.'
          ),
          relatedIds: ['image-task-status', 'image-generate'],
        },
        {
          id: 'image-task-status',
          title: t('Check image task status'),
          summary: t(
            'Retrieve the progress or result of an asynchronous image task.'
          ),
          method: 'GET',
          path: '/v1/images/tasks/{task_id}',
          examplePath: `/v1/images/tasks/${taskId}`,
          auth: 'bearer',
          fields: [taskIdField],
          response: {
            ...imageTask,
            status: 'completed',
            progress: '100%',
            data: [
              {
                url: 'https://gateway.example/v1/tasks/task_example/artifacts/image-1/content?access=EXAMPLE_TOKEN',
              },
            ],
          },
          responseNote: t(
            'No body or query parameters. Poll while queued or in_progress. When completed, use the full data[].url without removing its access token.'
          ),
          relatedIds: ['image-task-create'],
          examples: [
            {
              id: 'completed',
              title: completed,
              description: t(
                'Use the returned artifact URLs to download the images.'
              ),
            },
            {
              id: 'progress',
              title: inProgress,
              description: t(
                'The task is still running. Poll the same URL again.'
              ),
              response: {
                ...imageTask,
                status: 'in_progress',
                progress: '35%',
              },
            },
            {
              id: 'failed',
              title: failed,
              description: t(
                'Stop polling and inspect error.code and error.message.'
              ),
              response: {
                ...imageTask,
                status: 'failed',
                error: {
                  code: 'image_generation_failed',
                  message: 'Image generation failed',
                },
              },
            },
          ],
        },
      ],
    },
    {
      id: 'video',
      title: t('Video'),
      endpoints: [
        {
          id: 'video-create',
          title: t('Create a video'),
          summary: t(
            'Submit an asynchronous video job to a compatible model and channel.'
          ),
          method: 'POST',
          path: '/v1/videos',
          auth: 'bearer',
          catalog: 'video',
          response: { ...videoTask, status: 'queued', progress: 0 },
          responseNote: t(
            'Save the returned id. You will use it to check status and download the result.'
          ),
          relatedIds: ['video-status', 'video-content'],
        },
        {
          id: 'ark-video-create',
          title: t('Generate video with Volcengine Ark'),
          summary: t(
            'Send an Ark content array to this gateway using your platform API key.'
          ),
          method: 'POST',
          path: ARK_VIDEO_PATH,
          auth: 'bearer',
          catalog: 'ark-video',
          response: { id: taskId },
          responseNote: t('Save the id returned by the creation request.'),
          relatedIds: ['ark-video-status', 'video-create'],
        },
        {
          id: 'ark-video-status',
          title: t('Check an Ark video task'),
          summary: t('Query the task until it succeeds or fails.'),
          method: 'GET',
          path: `${ARK_VIDEO_PATH}/{task_id}`,
          examplePath: `${ARK_VIDEO_PATH}/${taskId}`,
          auth: 'bearer',
          fields: [taskIdField],
          response: {
            id: taskId,
            status: 'succeeded',
            content: { video_url: 'https://example.com/result.mp4' },
          },
          responseNote: t(
            'When status is succeeded, download the video from content.video_url.'
          ),
          relatedIds: ['ark-video-create'],
        },
        {
          id: 'video-status',
          title: t('Check video status'),
          summary: t(
            'Retrieve a video job using the ID returned when it was created.'
          ),
          method: 'GET',
          path: '/v1/videos/{task_id}',
          examplePath: `/v1/videos/${taskId}`,
          auth: 'bearer',
          fields: [taskIdField],
          response: {
            ...videoTask,
            status: 'completed',
            progress: 100,
          },
          responseNote: t(
            'No body or query parameters. Poll while queued or in_progress. Stop on failed, and check error before downloading a completed task.'
          ),
          relatedIds: ['video-content', 'video-create'],
          examples: [
            {
              id: 'completed',
              title: completed,
              description: t(
                'If there is no error, call the content endpoint to download the file.'
              ),
            },
            {
              id: 'queued',
              title: queued,
              description: t('The task was accepted but has not started.'),
              response: { ...videoTask, status: 'queued', progress: 0 },
            },
            {
              id: 'progress',
              title: inProgress,
              description: t(
                'The task is still running. Poll the same URL again.'
              ),
              response: { ...videoTask, status: 'in_progress', progress: 45 },
            },
            {
              id: 'failed',
              title: failed,
              description: t(
                'Stop polling and inspect error.code and error.message.'
              ),
              response: {
                ...videoTask,
                status: 'failed',
                error: {
                  code: 'video_generation_failed',
                  message: 'Video generation failed.',
                },
              },
            },
          ],
        },
        {
          id: 'video-content',
          title: t('Download a video'),
          summary: t('Download the result of a completed video job.'),
          method: 'GET',
          path: '/v1/videos/{task_id}/content',
          examplePath: `/v1/videos/${taskId}/content`,
          auth: 'bearer',
          fields: [
            taskIdField,
            {
              name: 'Range',
              type: 'HTTP header',
              description: t(
                'Optional byte range, such as bytes=0-1048575. If supported, the response is 206 Partial Content; otherwise it may return the full file.'
              ),
            },
          ],
          response: `HTTP/1.1 200 OK\n${videoContentHeaders}`,
          responseNote: t(
            'Wait for completed before downloading. GET returns binary data; HEAD returns headers without a body.'
          ),
          download: 'video.mp4',
          relatedIds: ['video-status'],
          examples: [
            {
              id: 'full',
              title: t('Full file'),
              description: t(
                'No request body, query parameters, or Range header. Save the response to video.mp4.'
              ),
            },
            {
              id: 'range',
              title: t('Byte range'),
              description: t(
                'Ask for the first 1 MiB. Check for HTTP 206 and Content-Range before treating the output as a fragment.'
              ),
              request: {
                headers: ['Range: bytes=0-1048575'],
                download: 'video.part',
                showResponseHeaders: true,
              },
              response:
                'HTTP/1.1 206 Partial Content\nContent-Type: video/mp4\nContent-Range: bytes 0-1048575/7340032\nContent-Length: 1048576',
            },
            {
              id: 'headers',
              title: t('Headers only'),
              description: t(
                'Use HEAD to inspect the file type and, when available, its size without downloading it.'
              ),
              request: { method: 'HEAD' },
            },
          ],
        },
      ],
    },
  ]
}

/** Bind the example and field table to the same public model card. */
export function getCatalogReference(
  t: TFunction,
  endpoint: Endpoint,
  model?: PricingModel
): Endpoint {
  if (!model || !endpoint.catalog) return endpoint
  const parameters = getDocumentedParameters(model, t)
  const native = endpoint.catalog === 'ark-video'
  const requests = getDocumentedRequestExamples(
    model,
    endpoint.catalog === 'image' ? 'image' : 'video',
    parameters
  )
  const examples: Endpoint['examples'] = []
  if (requests) {
    const titles = {
      basic: t('Basic request'),
      settings: t('With output settings'),
      images: t('Reference images'),
      videos: t('Reference videos'),
      audios: t('Reference audio'),
      frames: t('Reference frames'),
      subjects: t('Subject names'),
    }
    for (const key of Object.keys(requests) as (keyof typeof requests)[]) {
      const json = requests[key]
      if (json) {
        examples.push({
          id: key,
          title: titles[key],
          description:
            key === 'basic'
              ? t(
                  'Start here. Replace any example URLs or task IDs with your own.'
                )
              : t(
                  'Use these fields together. Replace any example URLs or task IDs with your own.'
                ),
          request: { payload: { json: native ? arkVideoRequest(json) : json } },
        })
      }
    }
  }
  if (native) {
    const fields: RequestField[] = [
      {
        name: 'model',
        type: 'string',
        required: true,
        description: model.model_name,
      },
      {
        name: 'content',
        type: 'array',
        required: true,
        description: t(
          'Ordered text, image_url, video_url and audio_url entries. Put each media URL inside its matching object.'
        ),
      },
    ]
    for (const field of parameters) {
      const name = (
        {
          seconds: 'duration',
          duration: 'duration',
          aspect_ratio: 'ratio',
          resolution: 'resolution',
        } as Record<string, string>
      )[field.name]
      if (name && !fields.some((entry) => entry.name === name)) {
        fields.push({
          name,
          type: field.type,
          required: false,
          description:
            field.description +
            (name === 'duration'
              ? ` ${t('Use -1 to let Ark choose the duration.')}`
              : ''),
        })
      }
    }
    return { ...endpoint, examples, fields }
  }
  return {
    ...endpoint,
    examples,
    fields: parameters.length
      ? [
          {
            name: 'model',
            type: 'string',
            description: model.model_name,
            required: true,
          },
          ...parameters
            .filter((p) => p.name !== 'model')
            .map((p) => {
              let required: RequestField['required'] = p.required
              if (p.unsupported) required = 'unsupported'
              else if (
                !p.required &&
                ['images', 'videos', 'audios'].includes(p.name) &&
                requests?.basic[p.name]
              ) {
                required = 'conditional'
              }
              return {
                name: p.name,
                type: p.type,
                description: p.description,
                required,
              }
            }),
        ]
      : undefined,
    response:
      endpoint.catalog === 'video' && typeof endpoint.response !== 'string'
        ? { ...endpoint.response, model: model.model_name }
        : endpoint.response,
  }
}
