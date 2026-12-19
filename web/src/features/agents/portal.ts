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
import { useState } from 'react'
import { z } from 'zod'

import { api } from '@/lib/api'
import { requireServerSuccess } from '@/lib/server-error-message'

export const duration = z.enum(['1h', '1d', '7d', '30d', '90d', 'trusted'])
const grant = z.object({
  deviceName: z.string().optional(),
  duration: duration.default('1h'),
  budgetVersion: z.number().int().nonnegative().default(0),
  id: z.string().regex(/^[a-f0-9]{16}$/),
  createdAt: z.iso.datetime({ offset: true }),
  expiresAt: z.iso.datetime({ offset: true }),
  lastUsedAt: z.iso.datetime({ offset: true }).optional(),
  budget: z.number(),
  remainingBudget: z.number(),
  live: z.boolean(),
  drama: z.boolean(),
  client: z.enum(['codex', 'claude']).optional(),
  platform: z.enum(['Windows', 'macOS', 'Linux']).optional(),
})
export type Grant = z.infer<typeof grant>

export function useSpendingPermission(current = 0) {
  const [mode, setMode] = useState(() => {
    if (current === -1) return 'unlimited'
    return current > 0 ? 'limit' : 'off'
  })
  const [amount, setAmount] = useState(current > 0 ? String(current) : '')
  const valid =
    mode !== 'limit' ||
    (/^(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?$/.test(amount) && Number(amount) > 0)
  let budget = 0
  if (mode === 'unlimited') budget = -1
  if (mode === 'limit') budget = Number(amount)
  return { mode, setMode, amount, setAmount, valid, budget }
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
      budget: number
      unlimitedConfirmed: boolean
      platform: string
    }
type Command =
  | { action: 'list' | 'revokeAll' }
  | { action: 'revoke'; connection: string }
  | {
      action: 'budget'
      connection: string
      budget: number
      budgetVersion: number
      unlimitedConfirmed: boolean
    }
  | { action: 'preview' | 'result'; flow: string }
  | (Decision & { flow: string })

const reply = z.discriminatedUnion('status', [
  z.object({ status: z.literal('listed'), grants: z.array(grant).default([]) }),
  z.object({
    status: z.literal('pending'),
    drama: z.boolean().default(false),
    renewable: z.boolean().default(false),
  }),
  z.object({
    status: z.literal('decided'),
    canvas: z.string(),
    ticket: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.object({
    status: z.enum([
      'connected',
      'cancelled',
      'failed',
      'revoked',
      'waiting',
      'updated',
    ]),
  }),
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
