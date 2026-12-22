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
import { Settings02Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { lazy, Suspense, useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { PublicLayout } from '@/components/layout'
import { LoadingState } from '@/components/loading-state'
import { PageTransition } from '@/components/page-transition'
import { Button } from '@/components/ui/button'
import { getCatalogMetrics } from '@/features/performance-metrics/api'
import { useMediaQuery } from '@/hooks/use-media-query'
import { toIntlLocale } from '@/i18n/languages'
import { ROLE } from '@/lib/roles'
import { requireServerSuccess } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import '@/styles/stolas-catalog.css'

import {
  LoadingSkeleton,
  EmptyState,
  SearchBar,
  PricingTable,
  PricingToolbar,
  PricingSidebar,
  ModelCardGrid,
  ModelDetailsDrawer,
} from './components'
import type { CatalogActivity } from './components/model-perf-badge'
import { EXCLUDED_GROUPS, VIEW_MODES } from './constants'
import { useFilters } from './hooks/use-filters'
import { usePricingData } from './hooks/use-pricing-data'

const METRICS_REFRESH_SECONDS = 30

const ModelSquareManager = lazy(
  () => import('./components/model-square-manager')
)

export function Pricing() {
  const { t, i18n } = useTranslation()
  const compact = useMediaQuery('(max-width: 899px)')
  const viewer = useAuthStore((state) => state.auth.user?.id)
  const canManage = useAuthStore(
    (state) => (state.auth.user?.role ?? 0) >= ROLE.ADMIN
  )
  const [managerOpen, setManagerOpen] = useState(false)
  const [selectedModelName, setSelectedModelName] = useState<string | null>(
    null
  )

  const {
    models,
    catalogModels,
    groupRatio,
    usableGroup,
    endpointMap,
    autoGroups,
    isLoading,
    priceRate,
    usdExchangeRate,
    refetch,
  } = usePricingData(true, { refetchOnMount: 'always' })

  const {
    categoryFilter,
    familyFilter,
    setFamilyFilter,
    familyModels,
    unitFilter,
    setUnitFilter,
    unitCounts,
    priceCounts,
    comparableOnly,
    setComparableOnly,
    appliedFilters,
    removeFilter,
    categoryCounts,
    setCategoryFilter,
    searchInput,
    sortBy,
    groupFilter,
    tokenUnit,
    viewMode,
    showRechargePrice,
    setSearchInput,
    setSortBy,
    setGroupFilter,
    setTokenUnit,
    setViewMode,
    setShowRechargePrice,
    filteredModels,
    hasActiveFilters,
    clearFilters,
    clearAllFilters,
    clearSearch,
    resultKey,
  } = useFilters(models)

  const showActivity = viewMode === VIEW_MODES.CARD && filteredModels.length > 0
  const metrics = useQuery({
    queryKey: ['perf-metrics-summary', 24, 'pricing', viewer],
    // A failed poll is shown on the cards and must not trigger the global 500 page.
    queryFn: ({ signal }) =>
      getCatalogMetrics(signal)
        .then((response) => requireServerSuccess(response).data)
        .catch(() => null),
    enabled: showActivity,
    refetchInterval: METRICS_REFRESH_SECONDS * 1000,
    staleTime: METRICS_REFRESH_SECONDS * 1000,
    retry: false,
  })
  const activity = useMemo<CatalogActivity>(() => {
    const data = metrics.data
    if (metrics.status !== 'success' || !Array.isArray(data?.models)) {
      return {
        status: metrics.status === 'pending' ? 'pending' : 'error',
        models: new Map(),
      }
    }
    return {
      status: 'success',
      windowEnd: data.window_end,
      models: new Map(data.models.map((item) => [item.model_name, item])),
    }
  }, [metrics.data, metrics.status])
  const updatedAt =
    activity.windowEnd &&
    new Date(activity.windowEnd * 1000).toLocaleTimeString(
      toIntlLocale(i18n.resolvedLanguage || i18n.language),
      { hour: '2-digit', minute: '2-digit', second: '2-digit' }
    )

  let refreshLabel = updatedAt
    ? `${t('Last updated')} ${updatedAt}`
    : t('Refresh')
  if (activity.status === 'error') refreshLabel = t('Refresh failed')

  const handleModelClick = useCallback(
    (modelName: string) => {
      setSelectedModelName(modelName)
      void refetch()
    },
    [refetch]
  )

  const selectedModel = useMemo(
    () =>
      selectedModelName
        ? (models || []).find(
            (model) => model.model_name === selectedModelName
          ) || null
        : null,
    [models, selectedModelName]
  )

  const availableGroups = useMemo(
    () =>
      Object.keys(usableGroup || {}).filter(
        (g) => !EXCLUDED_GROUPS.includes(g)
      ),
    [usableGroup]
  )

  const renderPricingContent = () => {
    if (filteredModels.length === 0) {
      return (
        <EmptyState
          searchQuery={searchInput}
          hasActiveFilters={hasActiveFilters || categoryFilter !== 'all'}
          onClearFilters={clearAllFilters}
        />
      )
    }

    if (viewMode === VIEW_MODES.CARD) {
      return (
        <ModelCardGrid
          key={resultKey}
          presentation='directory'
          activity={activity}
          models={filteredModels}
          onModelClick={handleModelClick}
          priceRate={priceRate}
          usdExchangeRate={usdExchangeRate}
          tokenUnit={tokenUnit}
          showRechargePrice={showRechargePrice}
          selectedGroup={groupFilter}
        />
      )
    }

    return (
      <PricingTable
        sortBy={sortBy}
        onSortChange={setSortBy}
        models={filteredModels}
        priceRate={priceRate}
        usdExchangeRate={usdExchangeRate}
        tokenUnit={tokenUnit}
        showRechargePrice={showRechargePrice}
        selectedGroup={groupFilter}
        onModelClick={handleModelClick}
      />
    )
  }

  if (isLoading) {
    return (
      <PublicLayout showMainContainer={false}>
        <div className='stolas-catalog'>
          <LoadingSkeleton viewMode={viewMode} />
        </div>
      </PublicLayout>
    )
  }

  const sidebar = (
    <PricingSidebar
      familyFilter={familyFilter}
      onFamilyChange={setFamilyFilter}
      models={familyModels}
      groupFilter={groupFilter}
      onGroupChange={setGroupFilter}
      groups={availableGroups}
      showGroups
      compact={compact}
    />
  )

  return (
    <PublicLayout showMainContainer={false}>
      <PageTransition className='stolas-catalog'>
        <header className='stolas-catalog-header'>
          <img
            src='/stolas/art/collection/catalog-banner.webp'
            alt=''
            width={960}
            height={320}
            decoding='async'
            className='stolas-catalog-banner'
          />
          <div className='stolas-catalog-introduction'>
            <div className='stolas-catalog-heading'>
              <h1 className='stolas-editorial stolas-catalog-title'>
                {t('Model library')}
              </h1>
              {canManage && (
                <Button variant='outline' onClick={() => setManagerOpen(true)}>
                  <HugeiconsIcon
                    icon={Settings02Icon}
                    data-icon='inline-start'
                    aria-hidden='true'
                  />
                  {t('Manage display')}
                </Button>
              )}
            </div>
            <p className='text-muted-foreground stolas-catalog-purpose'>
              {t(
                'Compare capabilities and pricing, then choose a model for your next project.'
              )}
            </p>
          </div>
        </header>

        <main className='stolas-catalog-layout'>
          {!compact && (
            <aside
              className='stolas-catalog-filter-rail'
              aria-label={t('Filter')}
            >
              <h2 className='stolas-catalog-filter-title'>{t('Filter')}</h2>
              {sidebar}
            </aside>
          )}
          <div className='stolas-catalog-results'>
            <PricingToolbar
              resultKey={resultKey}
              compactFilters={compact && sidebar}
              categoryFilter={categoryFilter}
              categoryCounts={categoryCounts}
              onCategoryChange={setCategoryFilter}
              search={
                <SearchBar
                  value={searchInput}
                  onChange={setSearchInput}
                  onClear={clearSearch}
                  placeholder={t('Search models...')}
                />
              }
              activity={
                showActivity && (
                  <Button
                    type='button'
                    variant='ghost'
                    size='sm'
                    className='text-muted-foreground gap-1.5 px-1 text-xs font-normal tabular-nums'
                    aria-label={`${t('Refresh')} · ${t('Performance metrics for the last 24 hours')}`}
                    title={t('Auto-refreshing every {{seconds}}s', {
                      seconds: METRICS_REFRESH_SECONDS,
                    })}
                    onClick={() => void metrics.refetch()}
                    disabled={metrics.isFetching}
                  >
                    <RefreshCw
                      aria-hidden='true'
                      className={
                        metrics.isFetching
                          ? 'motion-safe:animate-spin'
                          : undefined
                      }
                    />
                    {t('Performance')} · {refreshLabel}
                  </Button>
                )
              }
              filteredCount={filteredModels.length}
              unitFilter={unitFilter}
              unitCounts={unitCounts}
              onUnitChange={setUnitFilter}
              priceCounts={priceCounts}
              comparableOnly={comparableOnly}
              onComparableChange={setComparableOnly}
              appliedFilters={appliedFilters}
              onRemoveFilter={removeFilter}
              sortBy={sortBy}
              onSortChange={setSortBy}
              tokenUnit={tokenUnit}
              onTokenUnitChange={setTokenUnit}
              showRechargePrice={showRechargePrice}
              onRechargePriceChange={setShowRechargePrice}
              viewMode={viewMode}
              onViewModeChange={setViewMode}
              hasActiveFilters={hasActiveFilters}
              onClearFilters={clearFilters}
            />

            {renderPricingContent()}
          </div>
        </main>

        {selectedModel && (
          <ModelDetailsDrawer
            open={Boolean(selectedModel)}
            onOpenChange={(open) => {
              if (!open) setSelectedModelName(null)
            }}
            model={selectedModel}
            groupRatio={groupRatio || {}}
            usableGroup={usableGroup || {}}
            endpointMap={endpointMap}
            autoGroups={autoGroups || []}
            priceRate={priceRate ?? 1}
            usdExchangeRate={usdExchangeRate ?? 1}
            tokenUnit={tokenUnit}
            showRechargePrice={showRechargePrice}
          />
        )}
        {canManage && managerOpen && (
          <Suspense fallback={<LoadingState />}>
            <ModelSquareManager
              models={catalogModels}
              initialCategory={categoryFilter}
              initialFamily={familyFilter}
              priceRate={priceRate}
              usdExchangeRate={usdExchangeRate}
              onClose={() => setManagerOpen(false)}
            />
          </Suspense>
        )}
      </PageTransition>
    </PublicLayout>
  )
}
