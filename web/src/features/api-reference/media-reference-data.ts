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
const secondTrack = `/v1/tasks/${taskId}/artifacts/audio-2/content`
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
const arkTaskId = 'task_rCDBZITr6Q5IVeMKtRyfEU0wvgUmUPHv'
const arkModel = 'doubao-seedance-2-0-260128'
const arkEditModel = 'doubao-seedance-2-5-260628'
const arkPrompt = {
  type: 'text',
  text: 'A small paper boat drifts under a stone bridge.',
}
const arkTextRequest = {
  model: arkModel,
  content: [arkPrompt],
  ratio: '16:9',
  resolution: '720p',
  duration: 5,
}
const arkFirstFrame = {
  type: 'image_url',
  role: 'first_frame',
  image_url: { url: 'https://example.com/first.png' },
}
const arkSucceeded = {
  content: {
    video_url:
      'https://ark-acg-beijing.tos-cn-beijing.volces.com/doubao-seedance-2-5/cgt-20261207004713-w6x57.mp4?[REDACTED]',
  },
  created_at: 1796575630,
  'doubao-id': 'cgt-20261207004711-ot7cg',
  draft: false,
  duration: 5,
  execution_expires_after: 172800,
  framespersecond: 24,
  generate_audio: true,
  group_ratio: 0.41,
  id: arkTaskId,
  model: 'doubao-seedance-2-5-260628',
  output_format: 'mp4',
  priority: 9,
  ratio: '9:16',
  resolution: '720p',
  seed: 73970,
  service_tier: 'default',
  status: 'succeeded',
  updated_at: 1796575983,
  usage: {
    completion_tokens: 104166,
    total_tokens: 104166,
  },
}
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

export function getMediaReferenceSections(
  t: TFunction,
  audioModel = 'tt-suno-music'
): ReferenceSection[] {
  const audioId = audioModel.replace(/^lec-/, '')
  const twoTracks = audioId === 'tt-suno-music'
  const firstTrack = `/v1/tasks/${taskId}/artifacts/${twoTracks ? 'audio-1' : 'audio'}/content`
  let download = 'audio'
  if (twoTracks) download = 'audio-1.m4a'
  if (audioId === 'ad-indextts-2') download = 'audio.wav'
  if (audioId.endsWith('-seed-audio-1-5')) download = 'audio.mp3'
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
            {
              id: 'unsupported-resolution',
              title: t('Invalid parameters'),
              description: t(
                'HTTP 400. Correct the field named by error.param before sending another request.'
              ),
              request: {
                payload: {
                  form: [
                    'model=gpt-image-2.6-sunburst',
                    'image=@source.png',
                    `prompt=${editPrompt}`,
                    'size=3456x4608',
                  ],
                },
              },
              response: {
                error: {
                  type: 'invalid_request_error',
                  code: 'unsupported_image_resolution',
                  param: 'size',
                  action: 'change_request',
                  message:
                    'This model does not support the requested resolution (3456x4608). Choose a different image size.',
                },
                request_id: 'req_edit_example',
              },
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
                request_id: 'req_query_example',
                error: {
                  code: 'submission_status_unknown',
                  action: 'contact_support',
                  message:
                    'Submission could not be confirmed. Do not resubmit. Contact support with the request ID.',
                },
              },
            },
          ],
        },
      ],
    },
    {
      id: 'audio',
      title: t('Audio'),
      endpoints: [
        {
          id: 'audio-create',
          title: t('Create an audio task'),
          summary: t(
            'Submit an asynchronous audio job to a compatible model and channel.'
          ),
          method: 'POST',
          path: '/v1/audios',
          auth: 'bearer',
          catalog: 'audio',
          fields: [model],
          response: {
            object: 'audio',
            id: taskId,
            task_id: taskId,
            status: 'queued',
            progress: 0,
          },
          responseNote: t(
            'Save the returned task ID and poll the audio status endpoint until it completes.'
          ),
          relatedIds: ['audio-status', 'audio-content'],
        },
        {
          id: 'audio-status',
          title: t('Check audio status'),
          summary: t(
            'Retrieve an audio task using the ID returned when it was created.'
          ),
          method: 'GET',
          path: '/v1/audios/{task_id}',
          examplePath: `/v1/audios/${taskId}`,
          auth: 'bearer',
          fields: [taskIdField],
          response: {
            object: 'audio',
            id: taskId,
            task_id: taskId,
            model: audioModel,
            status: 'completed',
            progress: 100,
            url: firstTrack,
            result_url: firstTrack,
            metadata: {
              url: firstTrack,
              clips: twoTracks
                ? [
                    { url: firstTrack, duration: 162 },
                    { url: secondTrack, duration: 184 },
                  ]
                : undefined,
            },
          },
          responseNote: t(
            'Poll while queued or in_progress. Download the audio after the task completes, and inspect error.message after a failure.'
          ),
          relatedIds: ['audio-create', 'audio-content'],
        },
        {
          id: 'audio-content',
          title: t('Download generated audio'),
          summary: t('Download audio after its generation task completes.'),
          method: 'GET',
          path: '/v1/audios/{task_id}/content',
          examplePath: `/v1/audios/${taskId}/content`,
          auth: 'bearer',
          fields: twoTracks
            ? [
                taskIdField,
                {
                  name: 'clip',
                  type: 'string',
                  required: false,
                  description: t(
                    'For a Suno task with two tracks, add ?clip=1 or ?clip=2 to select a clip.'
                  ),
                },
              ]
            : [taskIdField],
          download,
          response: `HTTP/1.1 302 Found\nLocation: ${firstTrack}`,
          examples: twoTracks
            ? [
                {
                  id: 'first',
                  title: t('First track'),
                  description: t(
                    'Download audio after its generation task completes.'
                  ),
                  request: { download },
                },
                {
                  id: 'second',
                  title: t('Second track'),
                  description: t(
                    'Use the second URL in metadata.clips or request clip=2.'
                  ),
                  request: { query: '?clip=2', download: 'audio-2.m4a' },
                  response: `HTTP/1.1 302 Found\nLocation: ${secondTrack}`,
                },
              ]
            : undefined,
          responseNote: twoTracks
            ? t(
                'Follow the redirect to download the file. Without clip, the first track is returned.'
              )
            : t('Follow the redirect to download the audio file.'),
          relatedIds: ['audio-status', 'audio-create'],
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
            'Submit an asynchronous Seedance task with your gateway API key and a model enabled on an Ark channel.'
          ),
          method: 'POST',
          path: ARK_VIDEO_PATH,
          auth: 'bearer',
          catalog: 'ark-video',
          fields: [
            {
              name: 'model',
              type: 'string',
              required: true,
              description: t(
                'Use a Seedance model enabled on this gateway and accepted by the upstream channel. The submitted model value is forwarded as provided.'
              ),
            },
            {
              name: 'content',
              type: 'array',
              required: true,
              description: t(
                'Provide at least one input. Choose text only, a first frame, first and last frames, or multimodal references. Frame inputs and multimodal references cannot be combined.'
              ),
            },
            {
              name: 'content[].text',
              type: 'string',
              required: 'conditional',
              description: t(
                'Use type: text and put the prompt in text. For media requests, describe how each reference should influence the result.'
              ),
            },
            {
              name: 'content[].image_url.url',
              type: 'string',
              required: 'conditional',
              description: t(
                'Use type: image_url. Set role to first_frame, last_frame, or reference_image. Supply the first frame when using a last frame.'
              ),
            },
            {
              name: 'content[].video_url.url',
              type: 'string',
              required: 'conditional',
              description: t(
                'Use type: video_url and role: reference_video. Supply an MP4 or MOV URL that Ark can access.'
              ),
            },
            {
              name: 'content[].audio_url.url',
              type: 'string',
              required: 'conditional',
              description: t(
                'Use type: audio_url and role: reference_audio. Supply a WAV or MP3 URL that Ark can access. Seedance 2.0 also requires an image or video reference.'
              ),
            },
            {
              name: 'resolution',
              type: 'string',
              required: false,
              description: t(
                'Output resolution. Depending on the model, choose 480p, 720p, 1080p, or 4k.'
              ),
            },
            {
              name: 'ratio',
              type: 'string',
              required: false,
              description: t(
                'Output aspect ratio, such as 16:9 or 9:16. Use adaptive to let Ark choose. Seedance 2.5 requires adaptive for first-frame, first-and-last-frame, edit, and extend requests.'
              ),
            },
            {
              name: 'duration',
              type: 'integer',
              required: false,
              description: t(
                'Output duration in seconds. Seedance 2.0 supports 4–15 seconds and Seedance 2.5 supports 4–30 seconds. Use -1 to let Ark choose on supported models. Send either duration or frames.'
              ),
            },
            {
              name: 'frames',
              type: 'integer',
              required: false,
              description: t(
                'Output frame count on supported models. Send either frames or duration.'
              ),
            },
            {
              name: 'generate_audio',
              type: 'boolean',
              required: false,
              description: t(
                'Generate synchronized audio on supported models. Input audio goes in content[].audio_url.'
              ),
            },
            {
              name: 'watermark',
              type: 'boolean',
              required: false,
              description: t('Add a watermark to the generated video.'),
            },
            {
              name: 'output_format',
              type: 'string',
              required: false,
              description: t(
                'Seedance 2.5 output container. Choose mp4 or mov. The default is mp4.'
              ),
            },
            {
              name: 'return_last_frame',
              type: 'boolean',
              required: false,
              description: t(
                'Request the last frame of the generated video. Read content.last_frame_url from an Ark-format query response.'
              ),
            },
            {
              name: 'omni_reference_task_type',
              type: 'string',
              required: false,
              description: t(
                'Seedance 2.5 task mode: auto, reference, edit, or extend. edit and extend need a reference video and ratio: adaptive. edit also requires duration: -1.'
              ),
            },
            {
              name: 'draft',
              type: 'boolean',
              required: false,
              description: t(
                'Create a 480p Seedance 2.5 draft. To create a final video, submit content with type: draft_task and put the successfully generated draft’s Ark ID in draft_task.id.'
              ),
            },
          ],
          response: { id: arkTaskId },
          responseNote: t(
            'The gateway forwards the request JSON as received. Save the upstream response id for polling.'
          ),
          relatedIds: ['ark-video-status', 'video-create'],
          examples: [
            {
              id: 'text-to-video',
              title: t('Text to Video'),
              description: t(
                'Use a Seedance model available on your gateway. Set the output options at the top level.'
              ),
              request: { payload: { json: arkTextRequest } },
            },
            {
              id: 'first-frame',
              title: t('First frame'),
              description: t(
                'Use an image URL that Ark can access as the starting frame.'
              ),
              request: {
                payload: {
                  json: {
                    ...arkTextRequest,
                    content: [arkPrompt, arkFirstFrame],
                  },
                },
              },
            },
            {
              id: 'first-last-frames',
              title: t('First and last frames'),
              description: t(
                'Use two image URLs to define the opening and closing frames. Set return_last_frame to also get the generated closing frame.'
              ),
              request: {
                payload: {
                  json: {
                    ...arkTextRequest,
                    content: [
                      arkPrompt,
                      arkFirstFrame,
                      {
                        type: 'image_url',
                        role: 'last_frame',
                        image_url: { url: 'https://example.com/last.png' },
                      },
                    ],
                    return_last_frame: true,
                  },
                },
              },
            },
            {
              id: 'multimodal-references',
              title: t('Multimodal references'),
              description: t(
                'Replace the example URLs with your media. Use the prompt to describe the subject, camera movement, and sound to borrow.'
              ),
              request: {
                payload: {
                  json: {
                    ...arkTextRequest,
                    ratio: 'adaptive',
                    generate_audio: true,
                    content: [
                      {
                        type: 'text',
                        text: 'Use the boat in the image, the camera movement in the video, and the sound of water in the audio.',
                      },
                      {
                        type: 'image_url',
                        role: 'reference_image',
                        image_url: { url: 'https://example.com/boat.png' },
                      },
                      {
                        type: 'video_url',
                        role: 'reference_video',
                        video_url: { url: 'https://example.com/camera.mp4' },
                      },
                      {
                        type: 'audio_url',
                        role: 'reference_audio',
                        audio_url: { url: 'https://example.com/water.mp3' },
                      },
                    ],
                  },
                },
              },
            },
            {
              id: 'edit-video',
              title: t('Edit a video'),
              description: t(
                'This Seedance 2.5 example uses the input clip as a reference and lets Ark set the output duration.'
              ),
              request: {
                payload: {
                  json: {
                    model: arkEditModel,
                    content: [
                      {
                        type: 'text',
                        text: 'Make the paper boat red and preserve the camera movement.',
                      },
                      {
                        type: 'video_url',
                        role: 'reference_video',
                        video_url: { url: 'https://example.com/boat.mp4' },
                      },
                    ],
                    omni_reference_task_type: 'edit',
                    ratio: 'adaptive',
                    resolution: '720p',
                    duration: -1,
                  },
                },
              },
            },
          ],
        },
        {
          id: 'ark-video-status',
          title: t('Check an Ark video task'),
          summary: t(
            'Use the Ark id returned by the native create endpoint and a gateway API key for the same account.'
          ),
          method: 'GET',
          path: `${ARK_VIDEO_PATH}/{task_id}`,
          examplePath: `${ARK_VIDEO_PATH}/${arkTaskId}`,
          auth: 'bearer',
          fields: [
            {
              ...taskIdField,
              description: t(
                'Use the exact id from the native Ark create response, regardless of its prefix.'
              ),
            },
          ],
          response: arkSucceeded,
          responseNote: [
            t(
              'The gateway forwards the upstream JSON and HTTP status, including error responses and extra fields such as doubao-id and group_ratio. This also applies with OSS delivery enabled.'
            ),
            t(
              'Poll every few seconds while status is queued or running. Stop at succeeded, failed, expired, or cancelled. On failure, check error.code and error.message when present.'
            ),
            t(
              'On success, download content.video_url. If requested, the last frame appears at content.last_frame_url. Original Ark download URLs expire after 24 hours.'
            ),
            t(
              'Tasks created before native passthrough can still be queried with their original gateway task ID. With OSS delivery enabled, those tasks may return object: video with a top-level url at completed.'
            ),
          ].join('\n\n'),
          relatedIds: ['ark-video-create'],
          examples: [
            {
              id: 'succeeded',
              title: completed,
              description: t(
                'Use content.video_url to download the generated video.'
              ),
            },
            {
              id: 'queued',
              title: t('Queued'),
              description: t(
                'The task has been submitted. Poll the same URL again.'
              ),
              response: { id: arkTaskId, status: 'queued' },
            },
            {
              id: 'running',
              title: inProgress,
              description: t(
                'The task is still running. Poll the same URL again.'
              ),
              response: { id: arkTaskId, model: arkModel, status: 'running' },
            },
            {
              id: 'failed',
              title: failed,
              description: t(
                'Stop polling and inspect error.code and error.message.'
              ),
              response: {
                id: arkTaskId,
                status: 'failed',
                error: { code: 'InternalServiceError', message: 'task failed' },
              },
            },
          ],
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
                request_id: 'req_query_example',
                error: {
                  code: 'reference_media_limit_exceeded',
                  action: 'change_request',
                  message:
                    'Too many reference videos and audio files combined. Remove some files and try again.',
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
            {
              id: 'download-failed',
              title: t('Retry download'),
              description: t(
                'HTTP 502. Retry this GET for the completed video. Do not submit a new generation request.'
              ),
              response: {
                error: {
                  code: 'video_delivery_failed',
                  action: 'retry_download',
                  type: 'new_api_error',
                  message:
                    'Video delivery failed. Retry downloading the original video without generating again.',
                },
                request_id: 'req_download_example',
              },
            },
          ],
        },
      ],
    },
  ]
}

function audioExampleDescription(
  t: TFunction,
  modelName: string,
  request: Record<string, unknown>
) {
  switch (modelName.replace(/^lec-/, '')) {
    case 'tt-suno-music':
      if (request.gpt_description_prompt) {
        return t(
          'Describe the song in gpt_description_prompt (up to 500 characters). Omit prompt for this mode.'
        )
      }
      if (request.task === 'sound' && request.sound_configs) {
        return t(
          'Set task to sound and describe the effect in prompt (up to 500 characters). In sound_configs, user_tempo accepts 1–400 BPM, user_key sets the key and user_loop toggles looping.'
        )
      }
      if (!request.task && request.prompt) {
        return t(
          'Set title or tags for custom lyrics. Enter up to 5000 characters in prompt.'
        )
      }
      break
    case 'ad-indextts-2':
      if (request.emo_random === true) {
        return t(
          'Set emo_random to true for random emotion. Omit the manual weights.'
        )
      }
      if (request.emo_random === false) {
        return t(
          'Set emo_random to false and adjust each emotion weight from 0 to 1.'
        )
      }
      if (request.emotion_audio) {
        return t(
          'Use emotion_audio for a separate emotion sample. Otherwise the voice sample supplies the emotion. Enabling emo_random ignores the manual weights.'
        )
      }
      if (request.reference_audio) {
        return t(
          'Put the script in text and the voice sample in reference_audio. Use a public HTTPS URL for each recording.'
        )
      }
      break
    case 'gt-seed-audio-1-5':
      if (request.scenario === 'text-reading') {
        return t(
          'Use a valid voice_id and up to 300 characters of text in prompt. Omit all media references.'
        )
      }
      if (request.scenario === 'omni-dubbing') {
        return t(
          'For omni-dubbing, voice_id is optional. Use a reference image alone or combine audio and video. Replace sample URLs with public HTTPS links.'
        )
      }
      break
    case 'mf-seed-audio-1-5':
      if (request.mode === 'voice_text') {
        return t(
          'Provide the script in prompt and a voice sample in audios. Optional duration is 2–120 seconds.'
        )
      }
      if (request.mode === 'voice_translation') {
        return t(
          'Supply a video in videos and optionally set target_language. Omit audios and duration.'
        )
      }
      if (request.mode === 'voice_video' || request.mode === 'sound_fx') {
        return t(
          'Both audios and videos are required. Use public HTTPS links and omit duration.'
        )
      }
      if (request.mode === 'music' || !request.mode) {
        return t(
          'For music, omit media references. Optional duration is 0–180 seconds.'
        )
      }
      break
    case 'mw-seed-audio-1-5':
      return t(
        'Enter narration or dialogue in prompt. Optional duration is 4–360 seconds. Use public HTTPS links for references.'
      )
  }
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
    endpoint.catalog === 'ark-video' ? 'video' : endpoint.catalog,
    parameters
  )
  const examples: Endpoint['examples'] = []
  const conditional = new Set<string>()
  if (requests) {
    const titles = {
      basic: t('Basic request'),
      settings: t('With output settings'),
      images: t('Reference images'),
      videos: t('Reference videos'),
      audios: t('Reference audio'),
      frames: t('Reference frames'),
      subjects: t('Subject names'),
      sound: t('Sound effects'),
      dubbing: t('Video dubbing'),
      weights: t('Emotion weights'),
      random: t('Random emotion'),
    }
    if (endpoint.catalog === 'audio') {
      if (requests.basic.gpt_description_prompt) {
        titles.basic = t('Song description')
        conditional.add('gpt_description_prompt')
        conditional.add('prompt')
      }
      if (requests.settings?.prompt && requests.basic.gpt_description_prompt) {
        titles.settings = t('Custom lyrics')
      }
      if (requests.settings?.scenario === 'text-reading') {
        titles.settings = t('Text reading')
        conditional.add('voice_id')
      }
      if (requests.settings?.emotion_audio) {
        titles.settings = t('Emotion reference')
      }
      if (requests.audios?.mode === 'voice_text') {
        titles.audios = t('Text dubbing')
        conditional.add('audios')
      }
      if (requests.videos?.mode === 'voice_translation') {
        titles.videos = t('Video translation')
        conditional.add('videos')
      }
    }
    for (const key of Object.keys(requests) as (keyof typeof requests)[]) {
      const json = requests[key]
      if (json) {
        const arkPayload = native ? arkVideoRequest(json) : undefined
        if (arkPayload) {
          const hasFrames = arkPayload.content.some(
            (item) => item.role === 'first_frame' || item.role === 'last_frame'
          )
          const hasReferences = arkPayload.content.some(
            (item) =>
              typeof item.role === 'string' &&
              item.role.startsWith('reference_')
          )
          if (!arkPayload.content.length || (hasFrames && hasReferences)) {
            continue
          }
        }
        const hint =
          endpoint.catalog === 'audio'
            ? audioExampleDescription(t, model.model_name, json)
            : undefined
        examples.push({
          id: key,
          title: titles[key],
          description:
            hint ??
            (key === 'basic'
              ? t(
                  'Start here. Replace any example URLs or task IDs with your own.'
                )
              : t(
                  'Use these fields together. Replace any example URLs or task IDs with your own.'
                )),
          request: { payload: { json: arkPayload ?? json } },
        })
      }
    }
  }
  if (requests && endpoint.id === 'image-generate') {
    examples.push({
      id: 'wait-timeout',
      title: t('Wait timeout'),
      description: t(
        'HTTP 504 with action poll. Use GET on status_url with the same API key, then fetch the task artifacts. Do not repeat the POST.'
      ),
      request: { payload: { json: requests.basic } },
      response: {
        error: {
          type: 'new_api_error',
          code: 'task_timeout',
          action: 'poll',
          message:
            'Generation is still running. Check the original task instead of submitting again.',
        },
        task_id: taskId,
        status_url: `/v1/tasks/${taskId}`,
        request_id: 'req_submit_example',
      },
    })
  }
  if (requests && endpoint.id === 'image-task-create') {
    examples.push({
      id: 'invalid-size',
      title: t('Invalid parameters'),
      description: t(
        'HTTP 400. Correct the field named by error.param before sending another request.'
      ),
      request: { payload: { json: { ...requests.basic, size: '1024×1024' } } },
      response: {
        error: {
          type: 'invalid_request_error',
          code: 'invalid_image_size',
          param: 'size',
          action: 'change_request',
          message: 'Use a lowercase x in size, for example 1024x1024.',
        },
        request_id: 'req_submit_example',
      },
    })
  }
  if (native) {
    const catalogFields: Record<string, string[]> = {
      'content[].image_url.url': ['images'],
      'content[].video_url.url': ['videos'],
      'content[].audio_url.url': ['audios'],
      duration: ['seconds', 'duration'],
      ratio: ['aspect_ratio'],
      resolution: ['resolution'],
    }
    const fields = endpoint.fields?.map((field) => {
      if (field.name === 'model') {
        return { ...field, description: model.model_name }
      }
      const limit = parameters.find((parameter) =>
        catalogFields[field.name]?.includes(parameter.name)
      )
      if (!limit) return field
      return {
        ...field,
        required: limit.unsupported ? ('unsupported' as const) : field.required,
        description: `${field.description}\n${limit.description}`,
      }
    })
    const referenceExamples = endpoint.examples?.filter(
      ({ id }) => id !== 'text-to-video' || !examples.length
    )
    return {
      ...endpoint,
      fields,
      examples: [...examples, ...(referenceExamples ?? [])],
    }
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
                (conditional.has(p.name) ||
                  (['images', 'videos', 'audios'].includes(p.name) &&
                    requests?.basic[p.name]))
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
      (endpoint.catalog === 'video' || endpoint.catalog === 'audio') &&
      typeof endpoint.response !== 'string'
        ? { ...endpoint.response, model: model.model_name }
        : endpoint.response,
  }
}
