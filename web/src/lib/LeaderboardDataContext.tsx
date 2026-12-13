import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useSearchParams } from 'react-router-dom'
import { loadIndex, loadMeta, loadPricing } from './data'
import {
  applyFilters,
  benchmarkRevision,
  defaultFilters,
  FILTER_PARAM_KEYS,
  filtersFromParams,
  filtersToParams,
  parseBenchmarkRevision,
  qualifyNames,
} from './metrics'
import {
  loadOverrides,
  loadPriceMode,
  loadTaskStat,
  saveOverrides,
  savePriceMode,
  saveTaskStat,
} from './pricing'
import type { PriceMode, PriceOverrides, PricingFile, TaskStat } from './pricing'
import type { FilterState, MetaFile, SubmissionSummary } from './types'

interface LeaderboardDataValue {
  submissions: SubmissionSummary[]
  meta: MetaFile | null
  filters: FilterState
  setFilters: (next: FilterState) => void
  filtered: SubmissionSummary[]
  /** Give loaded details the labels their summaries carry in this view. */
  withLabels: <T extends { id: string; name: string }>(rows: T[]) => T[]
  /** Reference token prices, shared so every page costs runs identically. */
  pricing: PricingFile | null
  overrides: PriceOverrides
  setOverrides: (next: PriceOverrides) => void
  /** Frozen per-submission quotes, or every run at its model's latest quote. */
  priceMode: PriceMode
  setPriceMode: (next: PriceMode) => void
  /** Per-task figure the analytics cost charts plot. */
  taskStat: TaskStat
  setTaskStat: (next: TaskStat) => void
  loading: boolean
  error: string | null
}

const LeaderboardDataContext = createContext<LeaderboardDataValue | null>(null)

export function LeaderboardDataProvider({ children }: { children: ReactNode }) {
  const [submissions, setSubmissions] = useState<SubmissionSummary[]>([])
  const [meta, setMeta] = useState<MetaFile | null>(null)
  const [params, setParams] = useSearchParams()
  // The load effect wants the URL as it was on arrival, not as it drifts.
  const initialParams = useRef(params)
  const [filters, setFiltersState] = useState<FilterState>(() =>
    filtersFromParams(params, defaultFilters()),
  )
  const [pricing, setPricing] = useState<PricingFile | null>(null)
  const [overrides, setOverridesState] = useState<PriceOverrides>(() =>
    loadOverrides(),
  )
  const [priceMode, setPriceModeState] = useState<PriceMode>(() => loadPriceMode())
  const [taskStat, setTaskStatState] = useState<TaskStat>(() => loadTaskStat())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const [index, metaFile, priceFile] = await Promise.all([
          loadIndex(),
          loadMeta(),
          loadPricing(),
        ])
        if (cancelled) return
        setSubmissions(index.submissions)
        setMeta(metaFile)
        setPricing(priceFile)
        // Prefer the latest revision that has submissions; else latest known revision.
        const versionsWithData = [
          ...new Set(
            index.submissions
              .map((s) => benchmarkRevision(s))
              .filter((v): v is string => Boolean(v)),
          ),
        ].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        const initialVersion =
          versionsWithData.length > 0
            ? versionsWithData[versionsWithData.length - 1]
            : metaFile.versions.length > 0
              ? metaFile.versions[metaFile.versions.length - 1]
              : 'all'
        // A release pinned in the URL wins over the newest-with-data default.
        // Normalize legacy full-version URLs (e.g. `?release=0.2.0`) to their revision (`0.2`).
        const parsed = filtersFromParams(
          initialParams.current,
          defaultFilters(initialVersion),
        )
        if (
          parsed.version !== 'all' &&
          !metaFile.versions.includes(parsed.version)
        ) {
          const rev = parseBenchmarkRevision(parsed.version)
          if (metaFile.versions.includes(rev)) parsed.version = rev
        }
        setFiltersState(parsed)
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  /** Filters live in the query string so a filtered view can be linked. */
  const setFilters = useCallback(
    (next: FilterState) => {
      setFiltersState(next)
      setParams(
        (prev) => {
          const merged = new URLSearchParams(prev)
          for (const key of FILTER_PARAM_KEYS) merged.delete(key)
          for (const [k, v] of filtersToParams(next)) merged.append(k, v)
          return merged
        },
        { replace: true },
      )
    },
    [setParams],
  )

  const setOverrides = useCallback((next: PriceOverrides) => {
    saveOverrides(next)
    setOverridesState(next)
  }, [])

  const setPriceMode = useCallback((next: PriceMode) => {
    savePriceMode(next)
    setPriceModeState(next)
  }, [])

  const setTaskStat = useCallback((next: TaskStat) => {
    saveTaskStat(next)
    setTaskStatState(next)
  }, [])

  const filtered = useMemo(
    () => qualifyNames(applyFilters(submissions, filters)),
    [submissions, filters],
  )

  const withLabels = useCallback(
    <T extends { id: string; name: string }>(rows: T[]): T[] => {
      const names = new Map(filtered.map((s) => [s.id, s.name]))
      return rows.map((r) => {
        const name = names.get(r.id)
        return name && name !== r.name ? { ...r, name } : r
      })
    },
    [filtered],
  )

  const value = useMemo(
    () => ({
      submissions,
      meta,
      filters,
      setFilters,
      filtered,
      withLabels,
      pricing,
      overrides,
      setOverrides,
      priceMode,
      setPriceMode,
      taskStat,
      setTaskStat,
      loading,
      error,
    }),
    [
      submissions,
      meta,
      filters,
      setFilters,
      filtered,
      withLabels,
      pricing,
      overrides,
      setOverrides,
      priceMode,
      setPriceMode,
      taskStat,
      setTaskStat,
      loading,
      error,
    ],
  )

  return (
    <LeaderboardDataContext.Provider value={value}>
      {children}
    </LeaderboardDataContext.Provider>
  )
}

export function useLeaderboardData(): LeaderboardDataValue {
  const ctx = useContext(LeaderboardDataContext)
  if (!ctx) {
    throw new Error('useLeaderboardData must be used within LeaderboardDataProvider')
  }
  return ctx
}
