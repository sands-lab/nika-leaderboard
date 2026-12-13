import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { EntryLinks, LinkIcon } from '../components/EntryLinks'
import {
  HarnessCell,
  ProviderIcon,
  RankBadge,
  RcaCell,
  ScoreValue,
  VerifiedMark,
} from '../components/LeaderboardTable'
import {
  entryLinks,
  formatCount,
  formatDateUtc,
  formatInt,
  formatPct,
  formatScore,
  SCORE_DIGITS,
  loadSubmissionDetail,
} from '../lib/data'
import { useLeaderboardData } from '../lib/LeaderboardDataContext'
import {
  benchmarkRevision,
  formatAdaptation,
  parseBenchmarkRevision,
  scaffoldTags,
  scoreRange,
  tieCount,
  withRanks,
} from '../lib/metrics'
import { modelLink, modelReleaseDate } from '../lib/modelMeta'
import {
  BASIS_LABEL,
  catalogEntry,
  formatUsd,
  modelKey,
  packageDate,
  priceFor,
  priceStatus,
  submissionCost,
  taskTokens,
} from '../lib/pricing'
import { servingLabel } from '../lib/providerMeta'
import type { SubmissionDetail, SubmissionSummary } from '../lib/types'

const NIKA_REPO = 'https://github.com/sands-lab/nika'
const ARCHIVE_REPO = 'https://github.com/sands-lab/nika-leaderboard'

type Row = [label: string, value: ReactNode]

/** A titled list of label/value pairs; rows with no value are left out. */
function Facts({ title, rows }: { title: string; rows: Row[] }) {
  const shown = rows.filter(([, v]) => v != null && v !== '' && v !== false)
  if (shown.length === 0) return null
  return (
    <section className="entry-facts">
      <h2>{title}</h2>
      <dl>
        {shown.map(([label, value]) => (
          <div key={label} className="entry-facts__row">
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="entry-stat">
      <span className="entry-stat__label">{label}</span>
      <span className="entry-stat__value">{children}</span>
    </div>
  )
}

function list(values: string[] | null | undefined): string | null {
  return values && values.length > 0 ? values.join(', ') : null
}

function seconds(value: number | null | undefined): string | null {
  if (value == null) return null
  return value >= 120 ? `${formatInt(value)} s (${Math.round(value / 60)} min)` : `${value} s`
}

/**
 * The package README as plain blocks. Its title repeats the page heading, so it
 * is dropped; bullets become a list. Text only: nothing is parsed as HTML.
 */
function Readme({ text }: { text: string }) {
  const blocks = text
    .replace(/^#\s+.*\n?/, '')
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean)
  if (blocks.length === 0) return null
  return (
    <section className="entry-facts entry-readme">
      <h2>Notes from the submitter</h2>
      {blocks.map((block, i) => {
        const lines = block.split('\n')
        if (lines.every((l) => /^[-*]\s/.test(l))) {
          return (
            <ul key={i}>
              {lines.map((l, j) => (
                <li key={j}>{l.replace(/^[-*]\s+/, '')}</li>
              ))}
            </ul>
          )
        }
        return <p key={i}>{block.replace(/^#+\s+/, '')}</p>
      })}
    </section>
  )
}

function extraRows(s: SubmissionSummary): Row[] {
  return Object.entries(s.extra ?? {})
    // Reasoning effort has its own row in the Model facts.
    .filter(([key]) => key !== 'retry_policy' && key !== 'reasoning_effort')
    .map(([k, v]) => [
      k.replace(/_/g, ' ').replace(/^./, (letter) => letter.toUpperCase()),
      typeof v === 'string' ? v : JSON.stringify(v),
    ])
}

export function EntryPage() {
  const { version = '', dirname = '' } = useParams()
  const { search } = useLocation()
  const { submissions, pricing, overrides, priceMode, loading, error } =
    useLeaderboardData()
  const id = `${version}/${dirname}`
  const [detail, setDetail] = useState<SubmissionDetail | null>(null)
  const audit = detail?.id === id ? detail.audit : undefined
  const flagged = Object.entries(audit?.flagged_trials ?? {})

  // Rank among the whole benchmark revision (e.g. 0.2.0 and 0.2.1 together),
  // not the filtered table the visitor came from.
  const entryRevision = useMemo(() => {
    const match = submissions.find((r) => r.id === id)
    return match ? benchmarkRevision(match) : parseBenchmarkRevision(version)
  }, [submissions, id, version])
  const release = useMemo(
    () => withRanks(submissions.filter((s) => benchmarkRevision(s) === entryRevision)),
    [submissions, entryRevision],
  )
  const s = release.find((r) => r.id === id)

  useEffect(() => {
    let cancelled = false
    setDetail(null)
    if (!s) return
    loadSubmissionDetail(s.id)
      .then((d) => {
        if (!cancelled) setDetail(d)
      })
      .catch(() => {
        // The official score still comes from the index.
      })
    return () => {
      cancelled = true
    }
  }, [s])

  const back = (
    <Link className="entry-back" to={{ pathname: '/', search }}>
      ← Leaderboard
    </Link>
  )

  if (loading) return <p className="status">Loading entry…</p>
  if (error) return <p className="status status--error">{error}</p>
  if (!s) {
    return (
      <div className="page entry-page">
        {back}
        <p className="status">No entry {id} in the archive.</p>
      </div>
    )
  }

  const cost = submissionCost(s, pricing, overrides, priceMode)
  const price =
    cost?.price ??
    priceFor(modelKey(s), pricing, overrides, { date: packageDate(s.dirname), mode: priceMode })
  const status = priceStatus(modelKey(s), pricing)
  const missingPrice =
    s.token_usage_complete === false ? 'None'
      : status === 'unavailable' ? 'n/a' : status === 'pending' ? 'pending' : '—'
  const modelUrl = modelLink(modelKey(s))
  const tied = tieCount(release, s)
  // Tinted against the rest of the release, as on the leaderboard.
  const ranges = {
    rca: scoreRange(release.map((r) => r.mean_rca_f1)),
    loc: scoreRange(release.map((r) => r.mean_localization_f1)),
    detection: scoreRange(release.map((r) => r.mean_detection_score)),
  }
  const inTok = s.token_totals?.in_tokens ?? 0
  const outTok = s.token_totals?.out_tokens ?? 0
  const hasTokens = inTok > 0 || outTok > 0
  const trials = s.n_trials_present ?? s.n_trials_expected
  const runSize = [
    `${formatInt(trials)} trials`,
    s.case_count && s.n_trials
      ? ` (${formatInt(s.case_count)} tasks × ${s.n_trials} trials each)`
      : '',
  ].join('')
  const links = entryLinks(s)

  return (
    <div className="page entry-page">
      {back}

      <header className="entry-head">
        <div>
          <h1>
            {modelUrl ? (
              <a href={modelUrl} target="_blank" rel="noreferrer">
                {s.model ?? s.name}
              </a>
            ) : s.model ?? s.name}
            {s.model && s.reasoning_effort ? ` (${s.reasoning_effort})` : ''}
            <VerifiedMark official={s.official} status={s.verification_status} reason={s.verification_reason} />
          </h1>
          <p className="lede">
            {s.name} · NIKA {benchmarkRevision(s)}
            {s.split ? ` ${s.split} split` : ''}
          </p>
        </div>
        {links.length > 0 && <EntryLinks links={links} />}
      </header>

      <div className="entry-stats">
        <Stat label="Rank">
          <RankBadge rank={s.rank} />
          {s.rca_f1_ci && tied > 1 && <span className="rank-tie">=</span>}
          <small> of {release.length}</small>
        </Stat>
        <Stat label="RCA F1">
          <RcaCell s={s} range={ranges.rca} />
        </Stat>
        <Stat label="Loc F1">
          <ScoreValue value={s.mean_localization_f1} range={ranges.loc} />
        </Stat>
        <Stat label="Detection">
          <ScoreValue value={s.mean_detection_score} range={ranges.detection} />
        </Stat>
        <Stat label={cost?.perTaskStat === 'mean' ? 'Mean cost / task' : 'Median cost / task'}>
          {cost?.perTask != null ? formatUsd(cost.perTask) : missingPrice}
        </Stat>
      </div>

      {audit && (
        <section className="entry-facts entry-audit">
          <h2>Audited RCA F1 · {formatScore(audit.rca_f1_audited, SCORE_DIGITS)}</h2>
          <p>Trials flagged by blocking rules count as zero here. Rank uses the original RCA F1.</p>
          <details>
            <summary>{flagged.length} flagged {flagged.length === 1 ? 'trial' : 'trials'} · Rule set {audit.kb_revision.slice(0, 12)}</summary>
            <p>Knowledge base SHA-256 <code>{audit.kb_revision}</code></p>
            {flagged.map(([trial, hits]) => (
              <div className="entry-facts__row" key={trial}>
                <code>{trial}</code>
                <div>
                  {hits.map(({ rule, title, steps }) => (
                    <div key={rule}>
                      <strong>{title}</strong> · <code>{rule}</code>
                      {steps.length > 0 ? ` · ${steps.length === 1 ? 'Step' : 'Steps'} ${steps.join(', ')}` : ' · Trial-level finding'}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </details>
        </section>
      )}

      <div className="entry-grid">
        <Facts
          title="Model"
          rows={[
            [
              'Model',
              <span className="entry-inline">
                {s.model ?? '—'}
                {modelUrl && (
                  <LinkIcon link={{ kind: 'model', label: 'Model page', href: modelUrl }} />
                )}
                {s.submitted_model && s.submitted_model !== s.model && (
                  <small className="entry-sub">
                    submitted as <code>{s.submitted_model}</code>
                  </small>
                )}
              </span>,
            ],
            ['Reasoning effort', s.reasoning_effort],
            [
              'Vendor',
              s.vendor && (
                <span className="entry-inline">
                  <ProviderIcon vendor={s.vendor} />
                  {s.vendor.label}
                </span>
              ),
            ],
            ['Released', modelReleaseDate(modelKey(s)) && formatDateUtc(modelReleaseDate(modelKey(s)))],
            ['Served via', servingLabel(s.llm_provider)],
            [
              'Reference price',
              price ? (
                <span>
                  {formatUsd(price.input)} in / {formatUsd(price.output)} out per 1M tokens
                  <small className="entry-sub">
                    {cost?.edited ? 'edited in this browser' : BASIS_LABEL[price.basis]}
                    {price.provider ? ` · ${price.provider}` : ''}
                    {price.retrieved ? ` · retrieved ${price.retrieved}` : ''}
                    {price.retrieved_via ? ` via ${price.retrieved_via}` : ''}
                    {!cost?.edited &&
                      (priceMode === 'current' ? ' · latest quote' : ' · quote on submission date')}
                    {price.source && (
                      <>
                        {' · '}
                        <a href={price.source} target="_blank" rel="noreferrer">
                          source
                        </a>
                      </>
                    )}
                  </small>
                  {price.note && <small className="entry-sub">{price.note}</small>}
                </span>
              ) : status === 'unavailable' ? (
                <span>
                  Not available
                  <small className="entry-sub">
                    {catalogEntry(pricing?.models, modelKey(s))?.note ??
                      'No public price exists for this model.'}
                  </small>
                </span>
              ) : (
                <span>
                  Pending
                  <small className="entry-sub">
                    Curators add a reference price from public price lists after the
                    entry's pull request is merged.
                  </small>
                </span>
              ),
            ],
          ]}
        />

        <Facts
          title="Agent"
          rows={[
            ['Harness', <HarnessCell s={s} />],
            ['NIKA agent', s.agent_type && <code>{s.agent_type}</code>],
            ['Agent optimizations', formatAdaptation(s)],
            ['Skills', list(scaffoldTags(s))],
            ['Tools', list(s.tools)],
            ['Tags', list(s.tags)],
            ...extraRows(s),
          ]}
        />

        <Facts
          title="Run"
          rows={[
            ['Benchmark', `NIKA ${benchmarkRevision(s)}${s.split ? ` · ${s.split} split` : ''}`],
            ['Release version', s.benchmark_version],
            [
              'Design',
              s.case_count != null &&
                `${formatInt(s.case_count)} tasks × ${s.n_trials ?? '?'} trials each`,
            ],
            [
              'Trials scored',
              s.n_trials_present != null &&
                `${formatInt(s.n_trials_present)} of ${formatInt(s.n_trials_expected)}`,
            ],
            [
              'Diagnosis submitted',
              s.n_success != null &&
                `${formatInt(s.n_success)} (${formatPct(s.success_rate)})`,
            ],
            ['Agent failures', s.n_agent_failed != null && formatInt(s.n_agent_failed)],
            ['Max steps', s.max_steps != null && formatInt(s.max_steps)],
            ['Task timeout', seconds(s.case_timeout_sec)],
            ['Run ID', s.run_id && <code>{s.run_id}</code>],
            [
              'NIKA commit',
              s.nika_git_commit && (
                <a
                  href={`${NIKA_REPO}/commit/${s.nika_git_commit}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <code>{s.nika_git_commit.slice(0, 10)}</code>
                </a>
              ),
            ],
            [
              'Official run',
              s.official == null ? null : s.official ? 'Yes' : 'No, self-reported',
            ],
            ['Verification', (s.verification_status ?? (s.official ? 'verified' : 'unverified')) === 'unverified'
              ? `Unverified: ${s.verification_reason || 'scores are self-reported'}`
              : 'Verified: packaged from an official release run'],
            ['Submitted', s.created_at && formatDateUtc(s.created_at)],
          ]}
        />

        <Facts
          title="Usage and cost"
          rows={[
            [
              'Median tokens / task',
              hasTokens && Boolean(s.task_tokens?.length) && formatCount(taskTokens(s, 'median')),
            ],
            [
              'p95 tokens / task',
              taskTokens(s, 'p95') != null && formatCount(taskTokens(s, 'p95')),
            ],
            ['Mean tokens / task', hasTokens && formatCount(s.mean_tokens)],
            [
              'Avg steps / trial',
              formatCount(s.mean_steps) !== '—' && (
                <span title="Total recorded agent steps divided by all expected trials, including failed trials. Claude Code steps sum result.num_turns in the diagnosis phase.">
                  {s.mean_steps?.toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </span>
              ),
            ],
            [
              'Tool calls',
              (s.steps_totals?.tool_calls ?? 0) > 0 && formatInt(s.steps_totals?.tool_calls),
            ],
            [
              'Tool errors',
              (s.steps_totals?.tool_calls ?? 0) > 0 && formatInt(s.steps_totals?.tool_errors),
            ],
            [
              'Median cost / task',
              cost?.perTaskStat === 'median' && cost.perTask != null && formatUsd(cost.perTask),
            ],
            ['p95 cost / task', cost?.perTaskP95 != null && formatUsd(cost.perTaskP95)],
            ['Mean cost / task', cost?.perCase != null && formatUsd(cost.perCase)],
            ['Run total, input tokens', hasTokens && formatInt(inTok)],
            ['Run total, output tokens', hasTokens && formatInt(outTok)],
            ['Run total, cost', cost && formatUsd(cost.total)],
            ['Run size', hasTokens && runSize],
            [
              'Accounting',
              s.token_usage_complete === false
                ? 'Token accounting is incomplete; cost is unavailable.'
                : !hasTokens && 'This package reports no token counts, so no cost',
            ],
          ]}
        />

        <Facts
          title="Result package"
          rows={[
            ['Submitted name', s.submission_name],
            ['Display name', s.name],
            ['Authors', s.authors],
            ['Organization', s.org],
            [
              'Package',
              <a
                href={`${ARCHIVE_REPO}/tree/main/submissions/${s.id}`}
                target="_blank"
                rel="noreferrer"
              >
                <code className="entry-wrap">{`submissions/${s.id}`}</code>
              </a>,
            ],
          ]}
        />

        {detail?.id === id && detail.readme && <Readme text={detail.readme} />}
      </div>
    </div>
  )
}
