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
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import {
  PricingSidebar,
  type PricingSidebarProps,
} from '../components/pricing-sidebar'
import {
  PricingToolbar,
  type PricingToolbarProps,
} from '../components/pricing-toolbar'
import { extractAllTags, filterByQuotaType } from '../lib/filters'
import { applyModelSquareDisplay } from '../lib/model-square-display'
import type { PricingModel } from '../types'

function toolbarProps(): PricingToolbarProps {
  return {
    resultKey: 'all',
    categoryFilter: 'all',
    categoryCounts: { all: 2, video: 1, image: 1, audio: 0, chat: 0, other: 0 },
    onCategoryChange: vi.fn(),
    filteredCount: 2,
    unitFilter: 'all',
    unitCounts: { request: 1, second: 0, image: 0, token: 1 },
    onUnitChange: vi.fn(),
    priceCounts: { input: 1, request: 1 },
    comparableOnly: false,
    onComparableChange: vi.fn(),
    appliedFilters: [],
    onRemoveFilter: vi.fn(),
    sortBy: 'name',
    tokenUnit: 'M',
    showRechargePrice: false,
    viewMode: 'card',
    onSortChange: vi.fn(),
    onTokenUnitChange: vi.fn(),
    onRechargePriceChange: vi.fn(),
    onViewModeChange: vi.fn(),
    hasActiveFilters: false,
    onClearFilters: vi.fn(),
  }
}

function sidebarProps(): PricingSidebarProps {
  return {
    familyFilter: 'all',
    onFamilyChange: vi.fn(),
    groupFilter: 'all',
    onGroupChange: vi.fn(),
    groups: ['default', 'premium'],
    models: [],
    showGroups: true,
  }
}

describe('pricing controls', () => {
  it('keeps the sort choices with the filters and display settings beside the results', () => {
    render(<PricingToolbar {...toolbarProps()} />)
    const toolbar = screen
      .getByRole('navigation', { name: 'Model categories' })
      .closest('.stolas-catalog-toolbar')
    expect(toolbar).not.toHaveClass('sticky')
    expect(toolbar).toContainElement(
      screen.getByRole('group', { name: 'Sort' })
    )
    expect(toolbar).not.toContainElement(
      screen.getByRole('button', { name: 'Display' })
    )
    expect(
      screen.queryByRole('button', { name: 'More filters' })
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
  it('selects an icon-bearing model for each series even when the first model has no icon', () => {
    const base = {
      id: 1,
      quota_type: 1,
      model_ratio: 1,
      completion_ratio: 1,
      enable_groups: ['default'],
    }
    render(
      <PricingSidebar
        {...sidebarProps()}
        models={[
          { ...base, model_name: 'seedance-2.5-invalid', icon: 'UnlistedIcon' },
          { ...base, model_name: 'seedance-2.5-empty' },
          { ...base, model_name: 'seedance-2.5-icon', icon: 'Wan' },
          {
            ...base,
            model_name: 'seedance-2.0-vendor',
            icon: ' ',
            vendor_icon: 'Wan',
          },
        ]}
      />
    )
    for (const series of ['Seedance 2.5', 'Seedance 2.0']) {
      const choice = screen.getByRole('button', { name: new RegExp(series) })
      expect(
        choice.querySelector('[data-slot="series-icon"] img')
      ).not.toBeNull()
    }
  })
  it('selects an always-visible group with the keyboard without opening a popup', async () => {
    const props = sidebarProps()
    const user = userEvent.setup()
    render(<PricingSidebar {...props} />)
    const group = within(
      screen.getByRole('group', { name: 'Groups' })
    ).getByRole('button', { name: 'premium' })
    group.focus()
    await user.keyboard('{Enter}')
    expect(props.onGroupChange).toHaveBeenCalledWith('premium')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    for (const name of [
      'Vendor',
      'Model Tags',
      'Pricing Type',
      'Endpoint Type',
      'Model series',
      'Groups',
    ]) {
      expect(screen.queryByRole('combobox', { name })).not.toBeInTheDocument()
    }
  })

  it('keeps an unavailable selected series and group readable so they can be cleared', () => {
    render(
      <PricingSidebar
        {...sidebarProps()}
        familyFilter='series:Seedance 2.5'
        groupFilter='retired-group'
        showGroups
      />
    )
    expect(
      screen.getByRole('button', { name: /Seedance 2.5/ })
    ).toHaveAttribute('aria-pressed', 'true')
    expect(
      screen.getByRole('button', { name: 'retired-group' })
    ).toHaveAttribute('aria-pressed', 'true')
  })

  it('deduplicates full display tags without adding removed tag controls', () => {
    const label = 'High quality; text|image'
    const models = applyModelSquareDisplay(
      [
        {
          id: 1,
          model_name: 'example-model',
          quota_type: 1,
          model_ratio: 1,
          completion_ratio: 1,
          enable_groups: ['default'],
        },
      ],
      { order: [], models: { 'example-model': { tags: [label, label] } } }
    )
    expect(extractAllTags(models)).toEqual([label.toLowerCase()])
  })

  it('exposes common sorts directly and lists only prices with comparable models', async () => {
    const props = toolbarProps()
    render(<PricingToolbar {...props} />)
    const user = userEvent.setup()
    const sort = within(screen.getByRole('group', { name: 'Sort' }))
    expect(
      sort.getByRole('button', { name: 'Recommended order' })
    ).toBeVisible()
    expect(sort.getByRole('button', { name: 'Model series' })).toBeVisible()
    const price = sort.getByRole('combobox', {
      name: 'Filter and sort by price',
    })
    price.focus()
    await user.keyboard('{Enter}')
    expect(price).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getAllByRole('option')).toHaveLength(2)
    await user.click(screen.getByRole('option', { name: 'Input price' }))
    expect(props.onSortChange).toHaveBeenCalledWith('input-price-low')
    expect(price).toHaveAttribute('aria-expanded', 'false')
  })

  it('keeps an empty unit selected and lets the user remove it without showing unrelated price sorts', async () => {
    const props = toolbarProps()
    const user = userEvent.setup()
    render(<PricingToolbar {...props} unitFilter='second' priceCounts={{}} />)
    const units = within(screen.getByRole('group', { name: 'Billing unit' }))
    expect(
      units.getByRole('button', { name: /Per second\s*0/ })
    ).toHaveAttribute('aria-pressed', 'true')
    await user.click(units.getByRole('button', { name: 'All' }))
    expect(props.onUnitChange).toHaveBeenCalledWith('all')
    expect(
      screen.queryByRole('combobox', { name: 'Filter and sort by price' })
    ).toBeNull()
  })

  it('distinguishes a token comparison from a filter for all token prices', () => {
    render(
      <PricingToolbar
        {...toolbarProps()}
        sortBy='input-price-low'
        comparableOnly
        filteredCount={1}
        unitCounts={{ request: 1, second: 0, image: 0, token: 3 }}
      />
    )
    const units = within(screen.getByRole('group', { name: 'Billing unit' }))
    expect(
      units.getByRole('button', { name: /Per-token\s*3/ })
    ).toHaveAttribute('aria-pressed', 'false')
    const filters = within(screen.getByRole('region', { name: 'Filter' }))
    expect(
      filters.getByRole('checkbox', { name: 'Comparable prices only' })
    ).toBeChecked()
    expect(filters.getByText('1 comparable price')).toBeVisible()
  })

  it('offers compact series and group selectors on small screens and keeps long selected names readable', async () => {
    const props = sidebarProps()
    const user = userEvent.setup()
    const longName = 'Studio '.repeat(8).trim()
    render(
      <PricingSidebar {...props} compact familyFilter={`series:${longName}`} />
    )
    const series = screen.getByRole('combobox', { name: 'Model series' })
    expect(series).toHaveTextContent(longName)
    expect(series).toHaveAttribute('aria-expanded', 'false')
    const group = screen.getByRole('combobox', { name: 'Groups' })
    await user.click(group)
    expect(group).toHaveAttribute('aria-expanded', 'true')
    await user.click(screen.getByRole('option', { name: 'premium' }))
    expect(props.onGroupChange).toHaveBeenCalledWith('premium')
  })

  it('opens display settings separately and preserves the selected token unit', async () => {
    const props = toolbarProps()
    const user = userEvent.setup()
    const { rerender } = render(<PricingToolbar {...props} />)
    await user.click(screen.getByRole('button', { name: 'Display' }))
    const dialog = screen.getByRole('dialog', { name: 'Display' })
    await user.click(within(dialog).getByRole('radio', { name: '/1K' }))
    expect(props.onTokenUnitChange).toHaveBeenCalledWith('K')
    rerender(<PricingToolbar {...props} tokenUnit='K' />)
    expect(screen.getByRole('radio', { name: '/1K' })).toBeChecked()
    await user.click(screen.getByRole('radio', { name: '/1K' }))
    expect(props.onTokenUnitChange).toHaveBeenCalledTimes(1)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('switches display mode and currency with accessible radio controls', async () => {
    const props = toolbarProps()
    const user = userEvent.setup()
    render(<PricingToolbar {...props} />)
    await user.click(screen.getByRole('button', { name: 'Display' }))
    await user.click(screen.getByRole('radio', { name: 'Recharge' }))
    expect(props.onRechargePriceChange).toHaveBeenCalledWith(true)
    const table = screen.getByRole('radio', { name: 'Table view' })
    table.focus()
    await user.keyboard(' ')
    expect(props.onViewModeChange).toHaveBeenCalledWith('table')
  })

  it.each<{
    name: string
    pricing: Partial<PricingModel>
    matches: string[]
  }>([
    { name: 'legacy token pricing', pricing: {}, matches: ['token'] },
    {
      name: 'legacy per-request pricing',
      pricing: { quota_type: 1, model_price: 0.01 },
      matches: ['request'],
    },
    {
      name: 'dynamic fixed pricing with a legacy token quota type',
      pricing: {
        billing_mode: 'tiered_expr',
        billing_expr: 'tier("request", fixed(0.01))',
      },
      matches: ['request'],
    },
    {
      name: 'free dynamic per-request pricing',
      pricing: {
        billing_mode: 'tiered_expr',
        billing_expr: 'v1:tier("free", fixed(0))',
      },
      matches: ['request'],
    },
    {
      name: 'request-dependent fixed tiers with an extra multiplier',
      pricing: {
        billing_mode: 'tiered_expr',
        billing_expr:
          '(param("quality") == "hd" ? tier("hd", fixed(0.02)) : tier("base", fixed(0.01))) * (header("x-fast") == "true" ? 2 : 1)',
      },
      matches: ['request'],
    },
    {
      name: 'mixed pricing across nested time tiers classified only as token-based',
      pricing: {
        billing_mode: 'tiered_expr',
        billing_expr:
          'hour("UTC") < 12 ? (len < 1000 ? tier("short", fixed(0.01)) : tier("long", p * 2 + c * 8)) : tier("night", fixed(0.02))',
      },
      matches: ['token'],
    },
    {
      name: 'mixed pricing overriding a legacy request quota type',
      pricing: {
        quota_type: 1,
        billing_mode: 'tiered_expr',
        billing_expr:
          'len < 1000 ? tier("short", fixed(0.01)) : tier("long", p * 2 + c * 8)',
      },
      matches: ['token'],
    },
    {
      name: 'dynamic token pricing overriding a legacy request quota type',
      pricing: {
        quota_type: 1,
        billing_mode: 'tiered_expr',
        billing_expr: 'tier("base", p * 2 + c * 8)',
      },
      matches: ['token'],
    },
    {
      name: 'token pricing with fixed syntax only in its tier label',
      pricing: {
        billing_mode: 'tiered_expr',
        billing_expr: 'tier("fixed(0.01)", p * 2)',
      },
      matches: ['token'],
    },
    {
      name: 'task usage retaining its separate category',
      pricing: {
        billing_mode: 'tiered_expr',
        billing_expr: 'tier("base", u("seconds") * 0.4)',
        billing_usage_schema: { seconds: { type: 'number', unit: 'second' } },
      },
      matches: ['task'],
    },
    {
      name: 'unparseable dynamic pricing retaining its legacy category',
      pricing: {
        quota_type: 1,
        billing_mode: 'tiered_expr',
        billing_expr: 'tier("request", fixed(',
      },
      matches: ['request'],
    },
  ])(
    'classifies $name consistently when reused by catalog sorting',
    ({ pricing, matches }) => {
      const model: PricingModel = {
        id: 1,
        model_name: 'pricing-model',
        quota_type: 0,
        model_ratio: 1,
        completion_ratio: 1,
        enable_groups: ['default'],
        ...pricing,
      }
      const models = [model]
      for (const [quotaType] of [
        ['token', 'Token-based'],
        ['request', 'Per Request'],
        ['task', 'Task billing'],
      ]) {
        const included = matches.includes(quotaType)
        expect(filterByQuotaType(models, quotaType)).toEqual(
          included ? [model] : []
        )
      }
      expect(filterByQuotaType(models, 'all')).toEqual([model])
    }
  )
})
