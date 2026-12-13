export interface TokenTotals {
  in_tokens?: number | null
  out_tokens?: number | null
}

export interface StepsTotals {
  steps?: number | null
  tool_calls?: number | null
  tool_errors?: number | null
}

/** A label and an icon path under `public/providers/`. */
export interface IconMark {
  label: string
  icon: string | null
}

/** Who made the model, resolved at build time (see scripts/vendors.py). */
export interface Vendor extends IconMark {
  /** Hugging Face organization, lowercased (`qwen`, `ornith-ai`). */
  id: string
}

export interface SubmissionSummary {
  id: string
  dirname: string
  rank?: number
  /**
   * Generated label, unique within a release. The site qualifies it with the
   * release when the visible entries span releases and repeat a label.
   */
  name: string
  /** The generated label before any release qualifier. */
  base_name?: string
  /** Submitter's original title; charts use the generated name. */
  submission_name?: string | null
  authors: string
  org: string | null
  site: string | null
  report: string | null
  logo: string | null
  github: string | null
  /** Hub tree URL for paired trajectories when identity.trajectories_relpath is set. */
  trajectories_url: string | null
  trajectories_relpath?: string | null
  /** Catalog display name once the model is catalogued, else the submitted string. */
  model: string | null
  /** Catalog key (runtime model ID); null while the model is not catalogued. */
  model_id?: string | null
  /** `agent.model` exactly as the package records it. */
  submitted_model?: string | null
  /** Recorded reasoning effort: identity `run.reasoning_effort`, else `agent.extra`. */
  reasoning_effort?: string | null
  framework: string | null
  agent_type: string | null
  /** `run.llm_provider` as recorded: how the run reached the model. */
  llm_provider: string | null
  vendor: Vendor | null
  /** The model's own icon (Claude, Qwen), when it has one; shown before the vendor's. */
  model_icon?: IconMark | null
  tools: string[]
  skills: string[]
  optimization_methods: string[]
  tags: string[]
  /** Free-form `agent.extra` from metadata.yaml. */
  extra?: Record<string, unknown>
  benchmark_version: string
  /** Benchmark revision (EDITION.REVISION), e.g. `0.2`, used for grouping and display. */
  benchmark_revision?: string
  split: string | null
  case_count: number | null
  n_trials: number | null
  primary_metric: string
  mean_rca_f1: number | null
  mean_localization_f1: number | null
  mean_detection_score: number | null
  n_trials_expected: number
  n_trials_present: number | null
  n_success: number | null
  n_agent_failed: number | null
  success_rate: number | null
  token_totals: TokenTotals
  /** False when some trials lack usage; partial counts cannot estimate cost. */
  token_usage_complete?: boolean
  steps_totals: StepsTotals
  /** Mean (in+out) tokens per expected trial. */
  mean_tokens: number | null
  /** Mean steps per expected trial. */
  mean_steps: number | null
  /** Total in+out tokens across the run. */
  total_tokens: number | null
  /** Mean [in, out] tokens per case over its repeats; null without per-trial counts. */
  task_tokens?: [number, number][] | null
  max_steps: number | null
  case_timeout_sec: number | null
  /** Package identity created_at (ISO-8601). */
  created_at: string | null
  run_id: string | null
  official: boolean | null
  verification_status?: 'verified' | 'unverified'
  verification_reason?: string | null
  nika_git_commit?: string | null
  /** 95% bootstrap CI of mean RCA F1; null without per-trial data. */
  rca_f1_ci?: [number, number] | null
  /** Same-release entries whose RCA F1 is significantly higher. */
  beaten_by?: string[]
}

export interface TrialRow {
  trial_id: string
  case_key: string
  trial_index: number
  scenario: string
  problem: string
  outcome: string
  topo_size: string | null
  root_cause_category: string | null
  /** Gold RCA names from the packed trial (multi-label). */
  gt_root_cause_name?: string[]
  detection_score: number
  localization_f1: number
  rca_f1: number
  in_tokens: number | null
  out_tokens: number | null
  steps: number | null
  tool_calls: number | null
  tool_errors: number | null
  /** Packed predicted_root_cause_name; null when the agent submitted none. */
  predicted_root_cause_name?: string[] | null
  /** @deprecated alias — prefer predicted_root_cause_name */
  predicted_root_cause_names?: string[] | null
  /** Categories derived from predicted names via catalog. */
  predicted_root_cause_categories?: string[]
}

export interface RcaConfusionPairRow {
  gt: string
  predicted: string
  count: number
}

export interface RcaConfusionBlock {
  labeling?: string
  pairs: RcaConfusionPairRow[]
  n_missing_prediction: number
  missing_prediction_trial_ids?: string[]
}

export interface SubmissionDetail extends SubmissionSummary {
  audit?: {
    kb_revision: string
    rca_f1_audited: number
    flagged_trials: Record<string, { rule: string; title: string; steps: number[] }[]>
  }
  /** The package's README.md, verbatim. */
  readme?: string | null
  trials: TrialRow[]
  rca_confusion?: RcaConfusionBlock | null
  /** problem / root-cause name → failure category */
  name_to_category?: Record<string, string>
}

export interface LeaderboardIndex {
  submissions: SubmissionSummary[]
}

export interface MetaFilters {
  framework: string[]
  /** Vendor IDs, ordered by label. */
  llm_provider: string[]
  model: string[]
  optimization_methods: string[]
  tags: string[]
  org: string[]
  split: string[]
}

export interface MetaFile {
  versions: string[]
  filters: MetaFilters
  /** Label and icon for every vendor in `filters.llm_provider`. */
  vendors?: Record<string, Omit<Vendor, 'id'>>
  primary_metric: string
  /** ISO timestamp of the build that produced this data. */
  generated_at?: string
  /** BibTeX from catalog/citation.bib, when the archive ships one. */
  citation?: string
  ranking?: {
    method: string
    resamples: number
    seed: number
    confidence: number
  }
}

export interface CatalogCase {
  scenario: string
  problem: string
  topo_size: string | null
  root_cause_category: string | null
  split: string
}

export interface CatalogFile {
  version: string
  by_scenario_problem: Record<
    string,
    {
      topo_size: string | null
      root_cause_category: string | null
      split: string
    }
  >
  categories: string[]
  problems: string[]
  cases: CatalogCase[]
}

/** Facets that take several values; an empty list means "all". */
export type MultiFilterKey =
  | 'split'
  | 'framework'
  | 'llm_provider'
  | 'model'
  | 'optimization_method'
  | 'tag'
  | 'org'

export type FilterState = {
  /** The release sets the scope, so it takes one value or 'all'. */
  version: string | 'all'
  query: string
} & Record<MultiFilterKey, string[]>
