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
export const ARK_VIDEO_PATH = '/api/v3/contents/generations/tasks'
export const ARK_VIDEO_TYPE = 'ark-video'

/** Convert a catalog example into the native Ark SDK payload. */
export function arkVideoRequest(example: Record<string, unknown>) {
  const content: Record<string, unknown>[] = []
  if (example.prompt) content.push({ type: 'text', text: example.prompt })
  for (const [field, type, role] of [
    ['images', 'image_url', 'reference_image'],
    ['videos', 'video_url', 'reference_video'],
    ['audios', 'audio_url', 'reference_audio'],
  ] as const) {
    const urls = example[field]
    if (Array.isArray(urls)) {
      for (const url of urls) content.push({ type, [type]: { url }, role })
    }
  }
  for (const [url, role] of [
    [example.first_frame ?? example.start_image, 'first_frame'],
    [example.last_frame ?? example.end_image, 'last_frame'],
  ] as const) {
    if (typeof url === 'string' && url) {
      content.push({ type: 'image_url', image_url: { url }, role })
    }
  }
  const duration = example.seconds ?? example.duration
  return {
    model: example.model,
    content,
    ...(duration !== undefined && { duration }),
    ...(example.resolution !== undefined && { resolution: example.resolution }),
    ...(example.aspect_ratio !== undefined && { ratio: example.aspect_ratio }),
  }
}
