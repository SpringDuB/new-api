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
import { z } from 'zod'

export const lecAPIScheduleSchema = z
  .object({
    amount: z.string().regex(/^\d+$/, 'Enter a positive integer'),
    unit: z.enum(['1', '60', '3600']),
  })
  .refine(
    ({ amount, unit }) => {
      const seconds = Number(amount) * Number(unit)
      return seconds >= 30 && seconds <= 7 * 24 * 60 * 60
    },
    {
      path: ['amount'],
      message: 'The sync interval must be between 30 seconds and 7 days.',
    }
  )

export type LecAPIScheduleValues = z.infer<typeof lecAPIScheduleSchema>
