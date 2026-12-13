import { useMemo, useState } from 'react'
import type { EChartsOption } from 'echarts'
import { ChartPanel } from '../components/ChartPanel'
import { SortableTh } from '../components/SortableTh'
import { CHART_TEXT, seriesColor } from '../lib/chartTheme'
import { familyColor, familyPalette, inferModelFamily } from '../lib/insights'
import { formatCount, formatPct, formatScore } from '../lib/data'
import { useLeaderboardData } from '../lib/LeaderboardDataContext'
import { benchmarkRevision } from '../lib/metrics'
import { modelReleaseDate } from '../lib/modelMeta'
import {
  formatUsd,
  modelKey,
  submissionCost,
  TASK_STAT_LABEL,
  taskCost,
  taskTokens,
} from '../lib/pricing'
import { TaskStatSelect } from '../components/TaskStatSelect'
import { sortByAccessors, useTableSort } from '../lib/tableSort'
import type { SubmissionSummary } from '../lib/types'

type ResolvedMetric = 'success' | 'rca'
type AnalyzeSortKey =
  | 'name'
  | 'release'
  | 'split'
  | 'model'
  | 'rca'
  | 'success'
  | 'avg_tokens'
  | 'median_tokens'
  | 'max_steps'
  | 'timeout'

const ANALYZE_ACCESSORS: Record<
  AnalyzeSortKey,
  (s: SubmissionSummary) => unknown
> = {
  name: (s) => s.name,
  release: (s) => benchmarkRevision(s),
  split: (s) => s.split,
  model: (s) => s.model,
  rca: (s) => s.mean_rca_f1,
  success: (s) => s.success_rate,
  avg_tokens: (s) => s.mean_tokens,
  median_tokens: (s) => taskTokens(s, 'median'),
  max_steps: (s) => s.max_steps,
  timeout: (s) => s.case_timeout_sec,
}



function resolvedValue(s: SubmissionSummary, metric: ResolvedMetric): number {
  return metric === 'success' ? s.success_rate ?? 0 : s.mean_rca_f1 ?? 0
}

function resolvedLabel(metric: ResolvedMetric): string {
  return metric === 'success' ? 'Diagnosis submitted (%)' : 'Mean RCA F1'
}

function scatterOption(args: {
  points: Array<{
    name: string
    x: number
    y: number
    family: string
    color: string
  }>
  xName: string
  yName: string
  xIsDate?: boolean
  /** Dollar amounts spanning orders of magnitude: log axis, USD labels. */
  xIsUsd?: boolean
  yMax?: number
  yAsPercent?: boolean
}): EChartsOption {
  const { points, xName, yName, xIsDate, xIsUsd, yMax, yAsPercent } = args
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const xPad = xIsDate
    ? paddedExtent(xs, 0.2, 5 * 24 * 60 * 60 * 1000)
    : paddedExtent(xs, 0.1, 0)
  // Keep scores in [0, yMax] but leave headroom so markers/labels stay inside.
  const yHi = yMax ?? 1
  const yDataMax = ys.length ? Math.max(...ys) : 0
  const yAxisMax = Math.min(yHi * 1.05, Math.max(yHi, yDataMax * 1.08))

  return {
    tooltip: {
      trigger: 'item',
      formatter: (p: unknown) => {
        const item = p as {
          data: { name: string; value: number[]; xLabel?: string }
        }
        const xVal =
          item.data.xLabel ?? Number(item.data.value[0]).toLocaleString()
        const yVal = item.data.value[1]
        const yText = yAsPercent
          ? `${(yVal * 100).toFixed(1)}%`
          : formatScore(yVal)
        return `${item.data.name}<br/>${xName}: ${xVal}<br/>${yName}: ${yText}`
      },
    },
    grid: { left: 64, right: 48, top: 36, bottom: 64, containLabel: true },
    xAxis: xIsDate
      ? {
          type: 'time',
          name: xName,
          nameLocation: 'middle',
          nameGap: 36,
          min: xPad.min,
          max: xPad.max,
        }
      : xIsUsd
        ? {
            type: 'log',
            name: xName,
            nameLocation: 'middle',
            nameGap: 36,
            axisLabel: { formatter: (v: number) => formatUsd(v) },
          }
        : {
          type: 'value',
          name: xName,
          nameLocation: 'middle',
          nameGap: 36,
          min: xPad.min,
          max: xPad.max,
          scale: true,
          // The padded ends are not data; label only the round ticks between.
          axisLabel: {
            showMinLabel: false,
            showMaxLabel: false,
            formatter: (v: number) => compactNumber(v),
          },
        },
    yAxis: {
      type: 'value',
      name: yName,
      nameLocation: 'middle',
      nameGap: 48,
      min: 0,
      max: yAxisMax,
      axisLabel: {
        showMaxLabel: yAxisMax <= yHi,
        formatter: (v: number) =>
          yAsPercent ? `${Math.round(v * 100)}%` : v.toFixed(2),
      },
    },
    // One series per model family, coloured as on the bubble chart, so the
    // legend names what a colour means; the direct labels name the entry.
    legend: { data: [...new Set(points.map((p) => p.family))].sort() },
    series: [...new Set(points.map((p) => p.family))].sort().map((family) => ({
        name: family,
        type: 'scatter' as const,
        symbolSize: 16,
        itemStyle: { color: points.find((p) => p.family === family)?.color },
        data: points.filter((pt) => pt.family === family).map((pt) => ({
          name: pt.name,
          value: [pt.x, pt.y],
          xLabel: xIsDate
            ? new Date(pt.x).toISOString().slice(0, 10)
            : xIsUsd
              ? formatUsd(pt.x)
              : undefined,
          itemStyle: { color: pt.color },
          label: {
            show: points.length <= 20,
            formatter: pt.name,
            position: 'top',
            distance: 8,
            fontSize: 11,
            color: CHART_TEXT,
          },
        })),
        labelLayout: { hideOverlap: true, moveOverlap: 'shiftX' as const },
      })),
  }
}

/** 1,200 -> "1.2k", 569,792,879 -> "570M". */
function compactNumber(value: number): string {
  const abs = Math.abs(value)
  if (abs >= 1e9) return `${+(value / 1e9).toFixed(1)}B`
  if (abs >= 1e6) return `${+(value / 1e6).toFixed(1)}M`
  if (abs >= 1e3) return `${+(value / 1e3).toFixed(1)}k`
  return `${+value.toFixed(1)}`
}

function paddedExtent(
  values: number[],
  padRatio = 0.1,
  minPad = 0,
): { min: number; max: number } {
  if (!values.length) return { min: 0, max: 1 }
  const lo = Math.min(...values)
  const hi = Math.max(...values)
  if (lo === hi) {
    const pad = Math.max(Math.abs(lo) * padRatio, minPad || Math.abs(lo) * 0.05 || 1)
    return { min: lo - pad, max: hi + pad }
  }
  const pad = Math.max((hi - lo) * padRatio, minPad)
  return { min: lo - pad, max: hi + pad }
}

export function AnalyzePage() {
  const { submissions, filtered, pricing, overrides, priceMode, taskStat, loading, error } =
    useLeaderboardData()
  const [resolvedMetric, setResolvedMetric] = useState<ResolvedMetric>('rca')
  const { sort, toggle } = useTableSort<AnalyzeSortKey>({
    key: 'rca',
    dir: 'desc',
  })

  const scoped = filtered
  const sortedRows = useMemo(
    () => sortByAccessors(scoped, sort, ANALYZE_ACCESSORS),
    [scoped, sort],
  )
  const versions = useMemo(
    () => [...new Set(scoped.map((r) => benchmarkRevision(r)))].sort(),
    [scoped],
  )

  const palette = useMemo(
    () => familyPalette(submissions),
    [submissions],
  )
  const colored = useMemo(
    () =>
      scoped.map((s) => {
        const family = inferModelFamily(s.model)
        return { s, family, color: familyColor(palette, family) }
      }),
    [scoped, palette],
  )

  const yName = resolvedLabel(resolvedMetric)
  const yAsPercent = resolvedMetric === 'success'
  const yMax = 1

  // Per task rather than per run: a full run's cost scales with how many
  // cases the release has, which says nothing about the agent.
  const costed = useMemo(
    () =>
      colored
        .map((c) => ({
          ...c,
          cost: taskCost(submissionCost(c.s, pricing, overrides, priceMode), taskStat),
        }))
        .filter((c): c is typeof c & { cost: number } => c.cost != null && c.cost > 0),
    [colored, pricing, overrides, priceMode, taskStat],
  )
  const costLabel = `${TASK_STAT_LABEL[taskStat]} cost per task, USD`

  const vsCost = useMemo((): EChartsOption => {
    const points = costed.map(({ s, family, color, cost }) => ({
      name: s.name,
      family,
      x: cost,
      y: resolvedValue(s, resolvedMetric),
      color,
    }))
    return scatterOption({
      points,
      xName: `${costLabel} (log)`,
      xIsUsd: true,
      yName,
      yMax,
      yAsPercent,
    })
  }, [costed, costLabel, resolvedMetric, yName, yAsPercent])

  const vsReleaseDate = useMemo((): EChartsOption => {
    const raw = colored
      .map(({ s, family, color }) => {
        const d = modelReleaseDate(modelKey(s))
        if (!d) return null
        return {
          name: s.name,
          family,
          x: d.getTime(),
          y: resolvedValue(s, resolvedMetric),
          color,
        }
      })
      .filter((p): p is NonNullable<typeof p> => p != null)
    // Nudge coincident release dates so markers/labels don't stack on the edge.
    const byX = new Map<number, number>()
    const points = raw.map((p) => {
      const n = byX.get(p.x) || 0
      byX.set(p.x, n + 1)
      const day = 24 * 60 * 60 * 1000
      return { ...p, x: p.x + n * day * 0.35 }
    })
    return scatterOption({
      points,
      xName: 'Model release date',
      yName,
      yMax,
      xIsDate: true,
      yAsPercent,
    })
  }, [colored, resolvedMetric, yName, yAsPercent])

  const vsAvgCost = useMemo((): EChartsOption => {
    const points = colored
      .filter(({ s }) => (s.mean_tokens ?? 0) > 0)
      .map(({ s, family, color }) => ({
        name: s.name,
        family,
        x: s.mean_tokens ?? 0,
        y: resolvedValue(s, resolvedMetric),
        color,
      }))
    return scatterOption({
      points,
      xName: 'Avg tokens / task',
      yName,
      yMax,
      yAsPercent,
    })
  }, [colored, resolvedMetric, yName, yAsPercent])

  const vsCostLimit = useMemo((): EChartsOption => {
    const points = colored
      .filter(({ s }) => s.case_timeout_sec != null && s.case_timeout_sec > 0)
      .map(({ s, family, color }) => ({
        name: s.name,
        family,
        x: s.case_timeout_sec ?? 0,
        y: resolvedValue(s, resolvedMetric),
        color,
      }))
    return scatterOption({
      points,
      xName: 'Task timeout (s)',
      yName,
      yMax,
      yAsPercent,
    })
  }, [colored, resolvedMetric, yName, yAsPercent])

  const vsStepLimit = useMemo((): EChartsOption => {
    const points = colored
      .filter(({ s }) => s.max_steps != null && s.max_steps > 0)
      .map(({ s, family, color }) => ({
        name: s.name,
        family,
        x: s.max_steps ?? 0,
        y: resolvedValue(s, resolvedMetric),
        color,
      }))
    return scatterOption({
      points,
      xName: 'Step limit (max_steps)',
      yName,
      yMax,
      yAsPercent,
    })
  }, [colored, resolvedMetric, yName, yAsPercent])

  const byVersionOption = useMemo((): EChartsOption => {
    const groups = new Map<string, number[]>()
    for (const r of scoped) {
      const rev = benchmarkRevision(r)
      const list = groups.get(rev) || []
      list.push(r.mean_rca_f1 ?? 0)
      groups.set(rev, list)
    }
    const labels = [...groups.keys()].sort()
    return {
      tooltip: {},
      xAxis: { type: 'category', data: labels, name: 'Release' },
      yAxis: { type: 'value', name: 'Mean RCA F1', min: 0, max: 1 },
      series: [
        {
          type: 'bar',
          // One release would otherwise render as a bar half the screen wide.
          barMaxWidth: 96,
          data: labels.map((v) => {
            const vals = groups.get(v) || []
            return vals.reduce((a, b) => a + b, 0) / (vals.length || 1)
          }),
          itemStyle: { color: seriesColor(0) },
        },
      ],
    }
  }, [scoped])

  const systemAcrossVersions = useMemo((): EChartsOption => {
    const byName = new Map<string, Map<string, number>>()
    for (const r of scoped) {
      // The unqualified label, so one system lines up across releases.
      const stem = r.base_name ?? r.name
      const m = byName.get(stem) || new Map<string, number>()
      const rev = benchmarkRevision(r)
      const prev = m.get(rev)
      const score = r.mean_rca_f1 ?? 0
      m.set(rev, prev == null ? score : Math.max(prev, score))
      byName.set(stem, m)
    }
    // Reverse alphabetical, so the list reads A-Z top-down on the category axis.
    const systems = [...byName.keys()].sort((a, b) =>
      b.localeCompare(a, undefined, { sensitivity: 'base', numeric: true }),
    )
    return {
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: { data: versions },
      grid: { left: 16, right: 32, top: 12, bottom: 40, containLabel: true },
      // Names on the vertical axis read horizontally at any length.
      yAxis: {
        type: 'category',
        data: systems,
        axisLabel: { interval: 0, fontSize: 11, color: CHART_TEXT },
        axisTick: { show: false },
      },
      xAxis: {
        type: 'value',
        min: 0,
        max: 1,
        name: 'RCA F1',
        nameLocation: 'middle',
        nameGap: 28,
      },
      series: versions.map((ver, i) => ({
        name: ver,
        type: 'bar',
        barMaxWidth: 14,
        data: systems.map((s) => byName.get(s)?.get(ver) ?? null),
        itemStyle: { color: seriesColor(i), borderRadius: [0, 4, 4, 0] },
      })),
    }
  }, [scoped, versions])

  const systemCount = useMemo(
    () => new Set(scoped.map((r) => r.base_name ?? r.name)).size,
    [scoped],
  )

  const hasStepLimit = colored.some(
    ({ s }) => s.max_steps != null && s.max_steps > 0,
  )
  const hasTimeout = colored.some(
    ({ s }) => s.case_timeout_sec != null && s.case_timeout_sec > 0,
  )
  const hasReleaseDates = colored.some(({ s }) => modelReleaseDate(modelKey(s)))

  if (loading) return <p className="status">Loading analyze view…</p>
  if (error) return <p className="status status--error">{error}</p>

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <h1>Score Trends</h1>
          <p className="lede">RCA F1 or diagnosis submissions against cost, tokens, and run limits.</p>
        </div>
        <div className="analyze-controls">
          <label
            className="filter"
            title={
              'Mean RCA F1: how well the submitted fault types match the injected ones, from 0 to 1, averaged over trials. A trial with no submission scores 0.\n\n' +
              'Diagnosis submitted (%): share of trials in which the agent produced a structured answer that could be scored, right or wrong.'
            }
          >
            <span>Y-axis</span>
            <select
              value={resolvedMetric}
              onChange={(e) =>
                setResolvedMetric(e.target.value as ResolvedMetric)
              }
            >
              <option value="rca">Mean RCA F1</option>
              <option value="success">Diagnosis submitted (%)</option>
            </select>
          </label>
        </div>
      </div>

      <h2 className="section-title">Scatters</h2>

      <div className="chart-grid chart-grid--stack">
        <ChartPanel
          title={`${yName} vs cost per task`}
          description={
            costed.length < scoped.length
              ? `${scoped.length - costed.length} of ${scoped.length} entries have no ${
                  taskStat === 'p95' ? 'per-task token counts' : 'token totals'
                } or no price and are not plotted.`
              : undefined
          }
          controls={<TaskStatSelect />}
          option={vsCost}
          filename="nika-resolved-vs-cost"
          empty={!costed.length}
          emptyMessage="No entry here has both token counts and a model price."
          height={520}
        />
        <ChartPanel
          title={`${yName} vs model release date`}
          option={vsReleaseDate}
          filename="nika-resolved-vs-release-date"
          empty={!hasReleaseDates}
          emptyMessage="No known model release dates for the current entries."
          height={520}
        />
        <ChartPanel
          title={`${yName} vs avg tokens / task`}
          option={vsAvgCost}
          filename="nika-resolved-vs-avg-cost"
          empty={!scoped.length}
          height={520}
        />
        {hasTimeout && (
          <ChartPanel
            title={`${yName} vs task timeout`}
            option={vsCostLimit}
            filename="nika-resolved-vs-timeout"
            height={520}
          />
        )}
        {hasStepLimit && (
          <ChartPanel
            title={`${yName} vs step limit`}
            option={vsStepLimit}
            filename="nika-resolved-vs-step-limit"
            height={520}
          />
        )}
      </div>

      <h2 className="section-title">
        Across releases
        {versions.length <= 1 && (
          <span className="muted section-title__note">
            {' '}only {versions[0] ?? 'one'} has entries so far
          </span>
        )}
      </h2>
      <div className="chart-grid chart-grid--stack">
        <ChartPanel
          title="Average RCA F1 by release"
          option={byVersionOption}
          filename="nika-by-version"
          empty={!scoped.length}
          height={360}
          zoomable={false}
        />
        {versions.length > 1 && (
          <ChartPanel
            title="Same system across releases"
            option={systemAcrossVersions}
            filename="nika-system-versions"
            empty={!scoped.length}
            height={Math.max(240, 64 + systemCount * versions.length * 16)}
            zoomable={false}
          />
        )}
      </div>

      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <SortableTh label="Name" sortKey="name" sort={sort} onSort={toggle} />
              <SortableTh
                label="Release"
                sortKey="release"
                sort={sort}
                onSort={toggle}
              />
              <SortableTh label="Split" sortKey="split" sort={sort} onSort={toggle} />
              <SortableTh label="Model" sortKey="model" sort={sort} onSort={toggle} />
              <SortableTh label="RCA F1" sortKey="rca" sort={sort} onSort={toggle} />
              <SortableTh
                label="Diagnosis submitted"
                sortKey="success"
                sort={sort}
                onSort={toggle}
              />
              <SortableTh
                label="Mean tokens / task"
                sortKey="avg_tokens"
                sort={sort}
                onSort={toggle}
              />
              <SortableTh
                label="Median tokens / task"
                sortKey="median_tokens"
                sort={sort}
                onSort={toggle}
              />
              <SortableTh
                label="Max steps"
                sortKey="max_steps"
                sort={sort}
                onSort={toggle}
              />
              <SortableTh
                label="Timeout"
                sortKey="timeout"
                sort={sort}
                onSort={toggle}
              />
            </tr>
          </thead>
          <tbody>
            {sortedRows.map((s) => (
              <tr key={s.id}>
                <td>{s.name}</td>
                <td>{benchmarkRevision(s)}</td>
                <td>{s.split}</td>
                <td>{s.model}</td>
                <td className="num">{formatScore(s.mean_rca_f1)}</td>
                <td className="num">{formatPct(s.success_rate)}</td>
                <td className="num">
                  {formatCount(s.mean_tokens)}
                </td>
                <td className="num">
                  {formatCount(taskTokens(s, 'median'))}
                </td>
                <td className="num">{s.max_steps ?? '—'}</td>
                <td className="num">{s.case_timeout_sec ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
