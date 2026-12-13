import { benchmarkRevision, parseBenchmarkRevision } from './metrics'
import type { SubmissionDetail, SubmissionSummary, TrialRow } from './types'

export interface CaseAggregate {
  case_key: string
  scenario: string
  problem: string
  topo_size: string | null
  root_cause_category: string | null
  mean_rca_f1: number
  success_rate: number
  n_trials: number
  /** Mean tokens per attempt of this case, averaged over its repeats. */
  mean_tokens: number | null
  /** Mean steps per attempt of this case, averaged over its repeats. */
  mean_steps: number | null
}

export function aggregateByCase(trials: TrialRow[]): CaseAggregate[] {
  const map = new Map<string, TrialRow[]>()
  for (const t of trials) {
    const key = t.case_key || `${t.scenario}__${t.problem}`
    const list = map.get(key) || []
    list.push(t)
    map.set(key, list)
  }
  const out: CaseAggregate[] = []
  for (const [case_key, group] of map) {
    const n = group.length
    const mean_rca_f1 = group.reduce((s, t) => s + (t.rca_f1 || 0), 0) / n
    const success_rate =
      group.filter((t) => t.outcome === 'success').length / n
    const tokenVals = group
      .map((t) => (t.in_tokens || 0) + (t.out_tokens || 0))
      .filter((v) => v > 0)
    const stepVals = group.map((t) => t.steps || 0).filter((v) => v > 0)
    out.push({
      case_key,
      scenario: group[0].scenario,
      problem: group[0].problem,
      topo_size: group[0].topo_size,
      root_cause_category: group[0].root_cause_category,
      mean_rca_f1,
      success_rate,
      n_trials: n,
      mean_tokens: tokenVals.length
        ? tokenVals.reduce((a, b) => a + b, 0) / tokenVals.length
        : null,
      mean_steps: stepVals.length
        ? stepVals.reduce((a, b) => a + b, 0) / stepVals.length
        : null,
    })
  }
  return out
}

export interface PairwiseResult {
  aId: string
  bId: string
  aName: string
  bName: string
  aWins: number
  bWins: number
  ties: number
  compared: number
  rows: Array<{
    case_key: string
    scenario: string
    problem: string
    a_rca: number
    b_rca: number
    delta: number
    winner: 'a' | 'b' | 'tie'
  }>
}

export function pairwiseCompare(
  a: SubmissionDetail,
  b: SubmissionDetail,
): PairwiseResult {
  const aCases = new Map(aggregateByCase(a.trials).map((c) => [c.case_key, c]))
  const bCases = new Map(aggregateByCase(b.trials).map((c) => [c.case_key, c]))
  const keys = [...aCases.keys()].filter((k) => bCases.has(k)).sort()
  let aWins = 0
  let bWins = 0
  let ties = 0
  const rows: PairwiseResult['rows'] = []
  for (const key of keys) {
    const ac = aCases.get(key)!
    const bc = bCases.get(key)!
    const delta = ac.mean_rca_f1 - bc.mean_rca_f1
    let winner: 'a' | 'b' | 'tie' = 'tie'
    if (Math.abs(delta) < 1e-9) {
      ties += 1
      winner = 'tie'
    } else if (delta > 0) {
      aWins += 1
      winner = 'a'
    } else {
      bWins += 1
      winner = 'b'
    }
    rows.push({
      case_key: key,
      scenario: ac.scenario,
      problem: ac.problem,
      a_rca: ac.mean_rca_f1,
      b_rca: bc.mean_rca_f1,
      delta,
      winner,
    })
  }
  rows.sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta))
  return {
    aId: a.id,
    bId: b.id,
    aName: a.name,
    bName: b.name,
    aWins,
    bWins,
    ties,
    compared: keys.length,
    rows,
  }
}

export function cdfPoints(values: number[]): Array<[number, number]> {
  if (!values.length) return []
  const sorted = [...values].sort((a, b) => a - b)
  const n = sorted.length
  return sorted.map((v, i) => [v, (i + 1) / n])
}

export function groupMean(
  trials: TrialRow[],
  keyFn: (t: TrialRow) => string,
): Array<{ key: string; mean: number; n: number }> {
  const map = new Map<string, number[]>()
  for (const t of trials) {
    const k = keyFn(t) || 'unknown'
    const list = map.get(k) || []
    list.push(t.rca_f1 || 0)
    map.set(k, list)
  }
  return [...map.entries()]
    .map(([key, vals]) => ({
      key,
      mean: vals.reduce((a, b) => a + b, 0) / vals.length,
      n: vals.length,
    }))
    .sort((a, b) => b.mean - a.mean)
}

/** Short axis labels for NIKA failure domains (docs/operations/failures.md). */
export const FAILURE_CATEGORY_SHORT: Record<string, string> = {
  link_interface: 'Link & Interface',
  routing_control_plane: 'Routing',
  forwarding_encapsulation_policy: 'Forwarding & Policy',
  service_networking: 'Service Networking',
  management_orchestration_plane: 'Mgmt & Orchestration',
  addressing_neighbor_naming: 'Addressing & Naming',
  endpoint_application: 'Endpoint & App',
  traffic_queueing_resource: 'Traffic & Queueing',
  security: 'Security',
  multiple_faults: 'Multiple faults',
  healthy: 'Healthy',
  unknown: 'Unknown',
}

export function shortFailureCategory(category: string): string {
  if (FAILURE_CATEGORY_SHORT[category]) return FAILURE_CATEGORY_SHORT[category]
  // fallback: last snake segment, title-ish
  const parts = category.split('_').filter(Boolean)
  if (!parts.length) return category
  if (parts.length === 1) return parts[0].slice(0, 10)
  return parts[parts.length - 1].slice(0, 10)
}

export function radarAxes(detail: SubmissionDetail) {
  const tokens = detail.mean_tokens ?? 0
  const steps = detail.mean_steps ?? 0
  // Raw cost; turned into an efficiency ratio against a release-wide baseline.
  return {
    detection: detail.mean_detection_score ?? 0,
    localization: detail.mean_localization_f1 ?? 0,
    rca: detail.mean_rca_f1 ?? 0,
    success: detail.success_rate ?? 0,
    tokens,
    steps,
  }
}

/** Observed range of a lower-is-better metric, used to normalize a radar axis. */
export interface CostRange {
  min: number
  max: number
}

export interface CostBaseline {
  tokens: CostRange | null
  steps: CostRange | null
  /** Releases the range was taken over, for labelling. */
  versions: string[]
}

/**
 * Range of mean tokens / steps per case across whole releases rather than the
 * current selection, so ticking another entry does not move everyone else's
 * cost axes.
 */
export function costBaseline(
  all: SubmissionSummary[],
  versions: Iterable<string>,
): CostBaseline {
  const wanted = new Set([...versions].map(parseBenchmarkRevision))
  const scope = wanted.size
    ? all.filter((s) => wanted.has(benchmarkRevision(s)))
    : all
  const range = (pick: (s: SubmissionSummary) => number | null): CostRange | null => {
    const vals = scope
      .map(pick)
      .filter((v): v is number => v != null && Number.isFinite(v) && v > 0)
    return vals.length ? { min: Math.min(...vals), max: Math.max(...vals) } : null
  }
  return {
    tokens: range((s) => s.mean_tokens),
    steps: range((s) => s.mean_steps),
    versions: [...wanted].sort(),
  }
}

/**
 * Min-max normalization with the sign flipped, the usual treatment for a
 * lower-is-better axis on a radar chart: cheapest in the release scores 1.0,
 * most expensive 0.0, so every axis reads "further from the centre is better".
 * A release where every entry costs the same collapses to 1.0.
 *
 * Returns null when the package reports no cost, so the radar draws a gap
 * rather than pinning the entry to the centre alongside the most expensive run.
 */
export function invertedMinMax(
  value: number | null | undefined,
  range: CostRange | null,
): number | null {
  if (range == null || value == null || !Number.isFinite(value) || value <= 0) {
    return null
  }
  const span = range.max - range.min
  if (span <= 0) return 1
  return Math.min(1, Math.max(0, 1 - (value - range.min) / span))
}

export interface CostScorePoint {
  id: string
  name: string
  /** Cost proxy (e.g. total tokens). */
  cost: number
  /** Quality score (e.g. mean RCA F1). */
  score: number
}

/**
 * Pareto frontier for minimize-cost / maximize-score.
 * Walk cost ascending; keep points that strictly improve best score so far.
 */
export function paretoFront(points: CostScorePoint[]): CostScorePoint[] {
  const sorted = [...points].sort(
    (a, b) => a.cost - b.cost || b.score - a.score,
  )
  const front: CostScorePoint[] = []
  let bestScore = -Infinity
  for (const p of sorted) {
    if (p.score > bestScore) {
      front.push(p)
      bestScore = p.score
    }
  }
  return front
}
