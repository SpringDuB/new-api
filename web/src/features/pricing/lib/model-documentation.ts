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
import { t as translate, type TFunction } from 'i18next'

import type { PricingModel } from '../types'
import { ARK_VIDEO_TYPE } from './ark-video'
import { getVideoDocumentedParameters } from './video-model-documentation'

export type DocumentedParameter = {
  name: string
  description: string
  required: boolean
  unsupported: boolean
  type?: string
  exampleValue?: string | number
  fromCatalog?: boolean
}

export function parseModelDescription(description = '') {
  const matches = [
    ...description.matchAll(/(?:^|[\n;；])\s*([a-z][a-z0-9_]*)\s*[：:]\s*/g),
  ]
  const parameters: DocumentedParameter[] = matches
    .map((match, index) => {
      const start = (match.index ?? 0) + match[0].length
      const end = matches[index + 1]?.index ?? description.length
      const text = description
        .slice(start, end)
        .replace(/[;；\s]+$/, '')
        .trim()
      const fieldNote = text.split(/[;；\n]/, 1)[0]
      return {
        name: match[1],
        description: text,
        required:
          !/非必填|不必填|optional|not required/i.test(fieldNote) &&
          /必填|\brequired\b|\bmandatory\b/i.test(fieldNote),
        unsupported:
          /当前模型不支持|本模型不支持|^不支持此|^not supported|^unsupported|this model does not support|not supported (?:by|for) this model/i.test(
            fieldNote
          ),
      }
    })
    .filter((parameter) => parameter.description.length > 0)
  return { summary: description.slice(0, matches[0]?.index).trim(), parameters }
}

/** Resolve authored notes and structured catalog capabilities without using billing facts as inputs. */
export function getDocumentedParameters(
  model: PricingModel,
  t: TFunction = translate,
  locale?: string
): DocumentedParameter[] {
  const { parameters } = parseModelDescription(model.description ?? '')
  for (const parameter of getVideoDocumentedParameters(
    model.video_specs ?? [],
    t,
    locale
  )) {
    const aliases =
      parameter.name === 'seconds' ? ['seconds', 'duration'] : [parameter.name]
    if (!parameters.some((field) => aliases.includes(field.name))) {
      parameters.push(parameter)
    }
  }
  return parameters
}

const mediaFields = ['images', 'videos', 'audios'] as const
type MediaField = (typeof mediaFields)[number]
const mediaExtensions = { images: 'png', videos: 'mp4', audios: 'mp3' }
type RequestBody = Record<string, unknown>
type RequestExamples = { basic: RequestBody } & Partial<
  Record<'settings' | MediaField | 'frames' | 'subjects', RequestBody>
>

/** Only use values published in the field's own note (not a trailing, model-wide note). */
function documentedValue(field: DocumentedParameter) {
  if (field.exampleValue !== undefined) return field.exampleValue
  const note = field.description.split(/[;；\n]/, 1)[0]
  const value =
    note.match(
      /(?:默认(?:值)?(?:为)?|\bdefaults?(?: to| value)?)\s*[:：=]?\s*([^,，;；\s（()）]+)/i
    )?.[1] ??
    note.match(/(?:可选\s*|\boptions:\s*|\bone of\s+)([^/\s，,（(]+)/i)?.[1]
  if (
    field.name === 'duration' ||
    field.name === 'seconds' ||
    field.name === 'n' ||
    field.name === 'fps' ||
    /整数类型|数字类型|\b(?:integer|number)\b/i.test(note)
  ) {
    const number =
      value ??
      note.match(
        /(?:支持\s*|\bbetween\s+|\brange\s+|^|,\s*)(\d+)\s*[–—~-]/i
      )?.[1]
    return number && /^-?\d+(\.\d+)?$/.test(number) ? Number(number) : undefined
  }
  if (/布尔类型|\bboolean\b/i.test(note)) {
    if (value === 'true' || value === 'false') return value === 'true'
    return undefined
  }
  return value
}

/** Build reference inputs from ONE advertised combination at the example resolution. */
function referenceInputs(
  model: PricingModel,
  parameters: DocumentedParameter[],
  kind: 'image' | 'video',
  requested?: MediaField
): RequestBody | undefined {
  const supported = mediaFields.map((name) =>
    parameters.find((field) => field.name === name && !field.unsupported)
  )
  if (requested && !supported[mediaFields.indexOf(requested)]) return undefined
  const needed = supported.map((field) => {
    if (!field || (!field.required && field.name !== requested)) return 0
    const minimum = field.description.match(
      /(?:需传入\s*|exactly\s+)(\d+)|(\d+)\s*[–—~-]\s*\d+/i
    )
    return Math.max(1, Number(minimum?.[1] ?? minimum?.[2] ?? 1))
  })
  const resolutionField = parameters.find(
    (field) => field.name === 'resolution' && !field.unsupported
  )
  const resolution = resolutionField && documentedValue(resolutionField)
  const specs = model.video_specs ?? []
  const resolutionName =
    resolution ??
    specs.find((row) => row.preferred)?.resolution ??
    specs[0]?.resolution
  let counts = needed
  if (kind === 'video' && specs.length) {
    // Routes at the same resolution may have mutually exclusive input requirements.
    // Prefer the matching alternative with the fewest required references.
    const choices = specs
      .filter((row) => row.resolution === resolutionName)
      .flatMap((row) => row.combinations)
      .flatMap((combo) => {
        const candidate = needed.map((n, i) => Math.max(n, combo.minima[i]))
        const total = candidate.reduce((sum, n) => sum + n, 0)
        if (
          total > combo.total ||
          candidate.some(
            (n, i) => n > combo.maxima[i] || (n > 0 && !supported[i])
          )
        ) {
          return []
        }
        return [{ counts: candidate, total }]
      })
    const choice = choices.sort((a, b) => a.total - b.total)[0]
    if (!choice) return undefined
    counts = choice.counts
  }
  const result: RequestBody = {}
  for (const [i, name] of mediaFields.entries()) {
    const count = counts[i]
    if (!count) continue
    if (!Number.isSafeInteger(count) || count > 64) return undefined
    result[name] = Array.from(
      { length: count },
      (_, index) =>
        `https://example.com/reference${index ? `-${index + 1}` : ''}.${mediaExtensions[name]}`
    )
  }
  return result
}

/** Documentation only. Do not derive request fields from pricing or infer provider aliases. */
export function getDocumentedRequestExamples(
  model: PricingModel,
  kind: 'image' | 'video',
  parameters = getDocumentedParameters(model)
): RequestExamples | undefined {
  const supported = parameters.filter((field) => !field.unsupported)
  // Reference limits alone do not publish enough of the input contract for a request.
  if (
    supported.length &&
    supported.every((field) => field.fromCatalog && field.name !== 'prompt')
  ) {
    return undefined
  }
  const references = referenceInputs(model, parameters, kind)
  if (!references || !supported.length) return undefined
  const basic: RequestBody = { model: model.model_name }
  const settings: RequestBody = {}
  const outputFields = new Set([
    'duration',
    'seconds',
    'resolution',
    'aspect_ratio',
    'size',
    'quality',
    'output_format',
    'n',
    'fps',
    'tier',
  ])
  for (const field of supported) {
    const { name } = field
    if (name === 'model' || mediaFields.some((key) => key === name)) continue
    if (name === 'prompt') {
      basic.prompt =
        kind === 'video'
          ? 'A slow camera move through a sunlit forest.'
          : 'A quiet garden in soft morning light.'
      continue
    }
    let value = documentedValue(field)
    if (name === 'aspect_ratio' && !value) {
      const resolution = supported.find((p) => p.name === 'resolution')
      const target = resolution && documentedValue(resolution)
      const group = [
        ...field.description.matchAll(/([\w.-]+)\s*\(([^)]+)\)/g),
      ].find((match) => match[1] === target)
      value = group?.[2].split('/')[0].trim()
    }
    if (field.required) {
      if (
        ['source_task_id', 'original_task_id', 'draft_task_id'].includes(name)
      ) {
        value = 'task_example'
      }
      if (
        ['first_frame', 'start_image', 'last_frame', 'end_image'].includes(name)
      ) {
        value = `https://example.com/${name}.png`
      }
      if (value === undefined) return undefined
      basic[name] = value
    } else if (outputFields.has(name) && value !== undefined) {
      settings[name] = value
    }
  }
  Object.assign(basic, references)
  if (
    'prompt' in basic &&
    !supported.find((p) => p.name === 'prompt')?.required &&
    Object.keys(basic).length > 2
  ) {
    settings.prompt = basic.prompt
    delete basic.prompt
  }
  const examples: RequestExamples = { basic }
  if (Object.keys(settings).length) {
    examples.settings = { ...basic, ...settings }
  }
  for (const name of mediaFields) {
    if (basic[name]) continue
    const inputs = referenceInputs(model, parameters, kind, name)
    if (inputs) {
      // A paired reference works for both Ark generations, including 2.0 which requires a visual input for audio.
      if (
        name === 'audios' &&
        model.supported_endpoint_types?.includes(ARK_VIDEO_TYPE) &&
        !inputs.images &&
        !inputs.videos
      ) {
        Object.assign(
          inputs,
          referenceInputs(model, parameters, kind, 'images')
        )
      }
      examples[name] = { ...basic, ...inputs }
    }
  }
  if (supported.some((field) => field.name === 'subjects')) {
    const inputs = examples.images ?? basic
    if (Array.isArray(inputs.images)) {
      examples.subjects = {
        ...inputs,
        subjects: inputs.images.map(
          (_, index) => `Subject ${String.fromCharCode(65 + (index % 26))}`
        ),
      }
    }
  }
  if (kind === 'video' && !Object.keys(references).length) {
    const first =
      supported.find((p) => p.name === 'first_frame') ??
      supported.find((p) => p.name === 'start_image')
    const last =
      supported.find((p) => p.name === 'last_frame') ??
      supported.find((p) => p.name === 'end_image')
    if (first && !basic[first.name]) {
      examples.frames = {
        ...basic,
        [first.name]: 'https://example.com/first.png',
        ...(last && { [last.name]: 'https://example.com/last.png' }),
      }
    }
  }
  return examples
}

/** The card keeps its generic starter when no named parameters have been published. */
export function getDocumentedRequestBody(
  model: PricingModel,
  kind: 'image' | 'video'
): RequestBody | undefined {
  const parameters = getDocumentedParameters(model)
  if (parameters.length) {
    return getDocumentedRequestExamples(model, kind, parameters)?.basic
  }
  return {
    model: model.model_name,
    prompt:
      kind === 'video'
        ? 'A slow camera move through a sunlit forest.'
        : 'A quiet garden in soft morning light.',
  }
}

/** Prefer the browser's reachable HTTPS origin over a default loopback address. */
export function resolveCatalogApiBaseUrl(
  candidate: unknown,
  currentOrigin: string
): string {
  let baseUrl = currentOrigin
  if (typeof candidate === 'string' && candidate.trim()) {
    try {
      const configured = new URL(candidate)
      const current = new URL(currentOrigin)
      const loopback =
        ['localhost', '127.0.0.1', '[::1]'].includes(configured.hostname) ||
        configured.hostname.endsWith('.localhost')
      const reachable =
        !loopback ||
        configured.origin === current.origin ||
        configured.protocol === 'https:'
      if (['http:', 'https:'].includes(configured.protocol) && reachable) {
        baseUrl = configured.href
      }
    } catch {
      // An invalid configured URL must not break documentation rendering.
    }
  }
  return baseUrl.replace(/\/(?:v1|v1beta)\/?$/, '').replace(/\/$/, '')
}
