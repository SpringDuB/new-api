import type { QueryClient } from '@tanstack/react-query'

import { toIntlLocale } from '@/i18n/languages'

export function parseFen(text: string) {
  if (!text.trim()) return null
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(text.trim())) return Number.NaN
  const [yuan, fraction = ''] = text.trim().split('.')
  return Number(yuan) * 100 + Number(fraction.padEnd(2, '0'))
}

// Upstream offers are quoted in CNY, independently of the site's display currency.
export function formatOfferPrice(price: number, language: string, maximumFractionDigits = 3) {
  return new Intl.NumberFormat(toIntlLocale(language), {
    style: 'currency',
    currency: 'CNY',
    minimumFractionDigits: 0,
    maximumFractionDigits,
  }).format(price)
}
export async function refreshOfferQueries(
  client: QueryClient,
  pluginKey: string
) {
  await Promise.all(
    [
      ['task-offers', pluginKey],
      ['task-model-config', pluginKey],
      ['task-plugin', pluginKey],
      ['task-plugin-versions', pluginKey],
      ['task-plugins'],
      ['pricing'],
      ['channels'],
      ['model-pricing-issues'],
    ].map((queryKey) => client.invalidateQueries({ queryKey }))
  )
}
