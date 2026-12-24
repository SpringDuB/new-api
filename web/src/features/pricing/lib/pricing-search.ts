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
import z from 'zod'

import { BILLING_UNITS, QUOTA_TYPES, SORT_OPTIONS } from '../constants'
import { MODEL_CATEGORIES } from './model-categories'

// TanStack Router decodes unquoted values such as 2 and true as JSON.
const textFilter = z
  .union([z.string(), z.number(), z.boolean()])
  .transform(String)
  .optional()
  .catch(undefined)

export const pricingSearchSchema = z.object({
  category: z
    .enum(['all', ...MODEL_CATEGORIES])
    .optional()
    .catch(undefined),
  search: textFilter,
  family: z.string().max(80).optional().catch(undefined),
  sort: z.enum(SORT_OPTIONS).optional().catch(undefined),
  unit: z.enum(BILLING_UNITS).optional().catch(undefined),
  comparable: z.boolean().optional().catch(undefined),
  vendor: textFilter,
  group: textFilter,
  quotaType: z.enum(QUOTA_TYPES).optional().catch(undefined),
  endpointType: textFilter,
  tag: textFilter,
  tokenUnit: z.enum(['M', 'K']).optional().catch(undefined),
  view: z.enum(['card', 'table']).optional().catch(undefined),
  rechargePrice: z.boolean().optional().catch(undefined),
})
