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
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

export const duration = z.enum(['1h', '1d', '7d', '30d', '90d', 'trusted'])
const grant = z.object({
  deviceName: z.string().optional(),
  duration: duration.default('1h'),
  id: z.string().regex(/^[a-f0-9]{16}$/),
  createdAt: z.iso.datetime({ offset: true }),
  expiresAt: z.iso.datetime({ offset: true }),
  lastUsedAt: z.iso.datetime({ offset: true }).optional(),
  paidGeneration: z.boolean(),
  live: z.boolean(),
  drama: z.boolean(),
  client: z.enum(['codex', 'claude']).optional(),
  platform: z.enum(['Windows', 'macOS', 'Linux']).optional(),
})
export type Grant = z.infer<typeof grant>

export function useAuthorizationTerms() {
  const { t } = useTranslation()
  return [
    { value: '1h', label: t('1 hour') },
    { value: '1d', label: t('1 day') },
    { value: '7d', label: t('7 days') },
    { value: '30d', label: t('30 days') },
    { value: '90d', label: t('90 days') },
    { value: 'trusted', label: t('Until revoked') },
  ]
}

export type Decision =
  | { action: 'deny' }
  | {
      action: 'allow'
      duration: z.infer<typeof duration>
      deviceName: string
      client: string
      live: boolean
      drama: boolean
      paidGeneration: boolean
      platform: string
    }
type Command =
  | { action: 'list' | 'revokeAll' }
  | { action: 'revoke'; connection: string }
  | { action: 'preview' | 'result'; flow: string }
  | (Decision & { flow: string })

const reply = z.discriminatedUnion('status', [
  z.object({ status: z.literal('listed'), grants: z.array(grant).default([]) }),
  z.object({
    status: z.literal('pending'),
    drama: z.boolean().default(false),
    renewable: z.boolean().default(false),
    recentLogin: z.boolean().default(false),
  }),
  z.object({
    status: z.literal('decided'),
    canvas: z.string(),
    ticket: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.object({ status: z.literal('connected'), grant: grant.optional() }),
  z.object({ status: z.enum(['cancelled', 'failed', 'revoked', 'waiting']) }),
])

export async function portal(
  subject: number,
  command: Command,
  signal?: AbortSignal,
  proof?: string
) {
  const result = await api.post(
    '/api/canvas/agents',
    { ...command, subject },
    {
      headers: {
        'X-Stolas-Portal': '1',
        ...(proof ? { 'X-Security-Proof': proof } : {}),
      },
      signal,
      singleUseAuthorization: true,
      skipErrorHandler: true,
    }
  )
  return reply.parse(requireServerSuccess(result.data).data)
}
