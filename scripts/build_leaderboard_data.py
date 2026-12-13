#!/usr/bin/env python3
"""Build catalog + leaderboard JSON from submissions and NIKA release data."""

from __future__ import annotations

import argparse
import functools
import json
import random
from datetime import datetime, timezone
import re
import sys
import urllib.error
import urllib.request
from collections import defaultdict
from pathlib import Path
from typing import Any

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))

from model_catalog import find_key, model_display_name, validate_catalog  # noqa: E402
from vendors import (  # noqa: E402
    load_hf_orgs,
    load_lobehub,
    load_vendors,
    model_display,
    model_hf_repo,
    vendor_display,
    vendor_id,
)

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_NIKA_ROOT = REPO_ROOT.parent / "nika"
NAME_RE = re.compile(r'root_cause_name(?::\s*\w+)?\s*=\s*"(?P<name>[^"]+)"')
# NIKA's failure taxonomy: each registered failure class declares one
# ``failure_domain = FailureDomain.<NAME>`` (see docs/operations/failures.md).
DOMAIN_RE = re.compile(
    r"failure_domain(?::\s*[\w.]+)?\s*=\s*FailureDomain\.(?P<dom>[A-Z_]+)"
)


def harness_name(value: str | None) -> str | None:
    aliases = {
        "cli.claude": "Claude Code",
        "claudecode": "Claude Code",
        "claude code": "Claude Code",
        "cli.codex": "Codex",
        "byo.langgraph": "ReAct",
        "langgraph": "ReAct",
        "react": "ReAct",
    }
    return aliases.get(value.strip().lower(), value.strip()) if value else None


def reasoning_effort(run: dict[str, Any], extra: dict[str, Any]) -> str | None:
    """Return the reasoning effort recorded for this evaluation, if any.

    NIKA records the effective value in `identity.yaml` `run.reasoning_effort`;
    older packages may carry it only in `agent.extra`. Missing values stay
    missing: historical runs must not inherit today's default.
    """
    for value in (run.get("reasoning_effort"), extra.get("reasoning_effort")):
        if value is not None and str(value).strip():
            return str(value).strip()
    return None


def entry_name(summary: dict[str, Any]) -> str:
    """Compose chart labels from recorded model, harness and adaptations."""
    model = summary.get("model")
    effort = summary.get("reasoning_effort")
    parts = [f"{model} ({effort})" if model and effort else model, summary.get("framework")]
    extra = summary.get("extra") or {}
    for method in summary.get("optimization_methods") or []:
        variant = extra.get(f"{str(method).lower()}_variant")
        parts.append(f"{method} ({variant})" if variant else method)
    parts.extend(summary.get("skills") or [])
    return " · ".join(
        dict.fromkeys(str(p).strip() for p in parts if p and str(p).strip())
    ) or "Unknown model · Unknown harness"


def serving_provider(explicit: str | None) -> str | None:
    """``run.llm_provider`` as recorded: how the run reached the model."""
    if explicit and str(explicit).strip():
        return str(explicit).strip().lower().replace(" ", "-").replace("_", "-")
    return None


def load_yaml(path: Path) -> Any:
    with path.open(encoding="utf-8") as f:
        return yaml.safe_load(f)


def load_json(path: Path) -> Any:
    with path.open(encoding="utf-8") as f:
        return json.load(f)


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")


def case_key(
    scenario: str,
    problem: str,
    inject: dict[str, Any] | None,
    *,
    topo_size: str | None = None,
) -> str:
    """Match NIKA packing: scenario__problem__[topo]__[inject fields]."""
    parts = [scenario, problem]
    if topo_size:
        parts.append(str(topo_size))
    for key, value in sorted((inject or {}).items()):
        if isinstance(value, dict):
            for nested_key, nested_value in sorted(value.items()):
                parts.append(f"{key}-{nested_key}-{nested_value}")
        else:
            parts.append(f"{key}-{value}")
    return "__".join(parts)


def discover_problem_categories(nika_root: Path) -> dict[str, str]:
    """Map problem name -> NIKA ``failure_domain``.

    Parses class bodies in the NIKA problems package. Class attributes may appear
    in either order and with or without type annotations.
    """
    problems_dir = nika_root / "src" / "nika" / "problems"
    mapping: dict[str, str] = {}
    if not problems_dir.is_dir():
        return mapping

    class_re = re.compile(r"^class\s+\w+.*?:", re.MULTILINE)
    for py in problems_dir.rglob("*.py"):
        text = py.read_text(encoding="utf-8", errors="ignore")
        spans = [m.start() for m in class_re.finditer(text)] + [len(text)]
        for i in range(len(spans) - 1):
            body = text[spans[i] : spans[i + 1]]
            names = NAME_RE.findall(body)
            domains = DOMAIN_RE.findall(body)
            if not names or not domains:
                continue
            for name in names:
                mapping[name] = domains[0].lower()
    # Legacy ids NIKA rewrites at load time take their target's domain.
    registry = problems_dir / "registry.py"
    if registry.is_file():
        block = re.search(
            r"_PROBLEM_ALIASES[^{]*\{(?P<body>.*?)\}", registry.read_text(), re.DOTALL
        )
        for old, new in re.findall(
            r'"(\w+)":\s*"(\w+)"', block["body"] if block else ""
        ):
            if new in mapping:
                mapping.setdefault(old, mapping[new])
    # No-fault control cases carry no failure_domain; label them explicitly.
    mapping["healthy"] = "healthy"
    return mapping


def build_release_catalog(
    nika_root: Path, version: str, out_dir: Path
) -> dict[str, Any]:
    release_dir = nika_root / "benchmark" / "releases" / version
    if not release_dir.is_dir():
        raise FileNotFoundError(f"Release directory not found: {release_dir}")

    categories = discover_problem_categories(nika_root)
    cases: list[dict[str, Any]] = []
    by_key: dict[str, dict[str, Any]] = {}

    for split in ("dev", "test"):
        path = release_dir / f"{split}.yaml"
        if not path.exists():
            continue
        doc = load_yaml(path)
        for case in doc.get("cases") or []:
            scenario = case["scenario"]
            problem = case["problem"]
            topo_size = case.get("topo_size")
            inject = case.get("inject") or {}
            # Prefer matching by scenario+problem; hash may differ if inject
            # serialization differs from packer. Store both lookup keys.
            entry = {
                "scenario": scenario,
                "problem": problem,
                "topo_size": topo_size,
                "root_cause_category": categories.get(problem),
                "split": split,
                "inject": inject,
                "case_key_guess": case_key(
                    scenario, problem, inject, topo_size=topo_size
                ),
            }
            cases.append(entry)
            by_key[f"{scenario}__{problem}"] = entry

    catalog = {
        "version": version,
        "cases": cases,
        "by_scenario_problem": {
            k: {
                "topo_size": v["topo_size"],
                "root_cause_category": v["root_cause_category"],
                "split": v["split"],
            }
            for k, v in by_key.items()
        },
        "categories": sorted(set(categories.values())),
        "problems": sorted(categories.keys()),
        # Every NIKA failure, so predictions outside this release still resolve.
        "problem_domains": dict(sorted(categories.items())),
    }
    write_json(out_dir / version / "cases.json", catalog)
    return catalog


def score_or_zero(value: Any) -> float:
    if value is None:
        return 0.0
    try:
        v = float(value)
    except (TypeError, ValueError):
        return 0.0
    if v < 0:
        return 0.0
    return v


def problem_to_category(
    catalog_lookup: dict[str, dict[str, Any]],
    problem_domains: dict[str, str] | None = None,
) -> dict[str, str]:
    mapping: dict[str, str] = dict(problem_domains or {})
    for key, meta in catalog_lookup.items():
        if "__" not in key:
            continue
        problem = key.split("__", 1)[1]
        cat = meta.get("root_cause_category")
        if problem and cat:
            mapping[str(problem)] = str(cat)
    return mapping


def normalize_name_list(value: Any) -> list[str] | None:
    """Normalize packed root-cause name field. None stays None (missing pred)."""
    if value is None:
        return None
    if isinstance(value, str):
        text = value.strip()
        return [text] if text else []
    if isinstance(value, list):
        out: list[str] = []
        for item in value:
            if item is None:
                continue
            text = str(item).strip()
            if text:
                out.append(text)
        return out
    return None


def aggregate_trials(
    trials: list[dict[str, Any]],
    catalog_lookup: dict[str, dict[str, Any]],
    problem_domains: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    name_to_cat = problem_to_category(catalog_lookup, problem_domains)
    out: list[dict[str, Any]] = []
    for t in trials:
        scenario = t.get("scenario") or ""
        problem = t.get("problem") or ""
        meta = catalog_lookup.get(f"{scenario}__{problem}", {})
        metrics = t.get("metrics") or {}
        in_tokens = metrics.get("in_tokens")
        out_tokens = metrics.get("out_tokens")
        # Treat zero usage on active trials as missing accounting.
        if in_tokens == out_tokens == 0 and (
            metrics.get("steps") or metrics.get("tool_calls")
        ):
            in_tokens = out_tokens = None

        if "predicted_fault_types" in t:
            predicted = normalize_name_list(t.get("predicted_fault_types"))
        elif "predicted_root_cause_name" in t:
            predicted = normalize_name_list(t.get("predicted_root_cause_name"))
        elif "predicted_root_cause_names" in t:
            predicted = normalize_name_list(t.get("predicted_root_cause_names"))
        else:
            predicted = None

        gt_names = normalize_name_list(t.get("gt_fault_types"))
        if not gt_names:
            gt_names = normalize_name_list(t.get("gt_root_cause_name"))
        if not gt_names:
            gt_names = [problem] if problem else []

        pred_cats = (
            sorted({name_to_cat[n] for n in predicted if n in name_to_cat})
            if predicted
            else []
        )

        out.append(
            {
                "trial_id": t.get("trial_id"),
                "case_key": t.get("case_key"),
                "trial_index": t.get("trial_index"),
                "scenario": scenario,
                "problem": problem,
                "outcome": t.get("outcome"),
                "topo_size": meta.get("topo_size"),
                "root_cause_category": meta.get("root_cause_category"),
                "gt_root_cause_name": gt_names,
                "predicted_root_cause_name": predicted,
                "predicted_root_cause_categories": pred_cats,
                "detection_score": score_or_zero(metrics.get("detection_score")),
                "localization_f1": score_or_zero(metrics.get("localization_f1")),
                "rca_f1": score_or_zero(metrics.get("rca_f1")),
                "in_tokens": in_tokens,
                "out_tokens": out_tokens,
                "steps": metrics.get("steps"),
                "tool_calls": metrics.get("tool_calls"),
                "tool_errors": metrics.get("tool_errors"),
            }
        )
    return out


def task_tokens(trials: list[dict[str, Any]]) -> list[list[int]] | None:
    """Mean [in, out] tokens per case; None when any trial lacks counts.

    The site prices each pair and takes the median, so one runaway case does
    not set the cost of a typical task.
    """
    sums: dict[str, list[float]] = {}
    for t in trials:
        in_tok, out_tok = t.get("in_tokens"), t.get("out_tokens")
        if in_tok is None or out_tok is None:
            return None
        acc = sums.setdefault(str(t.get("case_key")), [0.0, 0.0, 0])
        acc[0] += float(in_tok)
        acc[1] += float(out_tok)
        acc[2] += 1
    if not sums:
        return None
    return [
        [round(acc[0] / acc[2]), round(acc[1] / acc[2])]
        for _, acc in sorted(sums.items())
    ]


@functools.cache
def model_catalog(repo_root: Path) -> dict[str, Any]:
    path = repo_root / "catalog" / "models.json"
    return load_json(path) if path.is_file() else {}


def model_identity(repo_root: Path, submitted: str | None) -> dict[str, str | None]:
    """Display name and catalog key for a submitted ``agent.model``.

    Submitters spell models freely (``claude-sonnet-5-5``, ``Claude Opus 5.5``).
    Once the model is catalogued, every page shows the catalog's display name.
    Until then, format the submitted ID without inventing catalog metadata.
    """
    models = model_catalog(repo_root)
    key = find_key(models, submitted)
    return {
        "model": model_display_name(submitted, models),
        "model_id": key,
        "submitted_model": submitted,
    }


@functools.cache
def vendor_tables(repo_root: Path) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    return load_vendors(repo_root), load_hf_orgs(repo_root), load_lobehub(repo_root)


def model_vendor(
    repo_root: Path, agent: dict[str, Any], run: dict[str, Any]
) -> dict[str, str | None] | None:
    """Who made the model, with the label and icon the site shows for them."""
    vendors, hf_orgs, lobehub = vendor_tables(repo_root)
    model = agent.get("model") or run.get("model")
    repo = model_hf_repo(
        model_catalog(repo_root),
        model,
        agent.get("extra"),
        run.get("model"),
        run.get("llm_provider"),
    )
    vendor = vendor_id(
        vendors, model=model, hf_repo=repo, llm_provider=run.get("llm_provider")
    )
    return vendor_display(vendor, vendors, hf_orgs, lobehub) if vendor else None


def model_icon(
    repo_root: Path, model: str | None, vendor: dict[str, Any] | None
) -> dict[str, str] | None:
    """The model's own icon (Claude, Qwen); the site falls back to the vendor's."""
    vendors, _, lobehub = vendor_tables(repo_root)
    return model_display(model, vendors, lobehub, vendor["id"] if vendor else None)


def benchmark_revision(version: str) -> str:
    """Return ``EDITION.REVISION`` from ``EDITION.REVISION.PATCH``."""
    raw = str(version).strip()
    parts = raw.split(".")
    if len(parts) >= 2 and parts[0].isdigit() and parts[1].isdigit():
        return f"{parts[0]}.{parts[1]}"
    return raw


def _summary_revision(summary: dict[str, Any]) -> str:
    rev = summary.get("benchmark_revision")
    if rev and str(rev).strip():
        return str(rev).strip()
    return benchmark_revision(str(summary.get("benchmark_version") or ""))


def package_id(version: str, dirname: str) -> str:
    return f"{version}/{dirname}"


TRAJECTORIES_DATASET = "nika-bench/nika-trajectories"
NO_TRAJECTORIES_REASON = "Trajectories were not provided."


def published_trajectories(version: str) -> set[str]:
    """Trajectory folders on the dataset's main branch for one release."""
    url: str | None = (
        f"https://huggingface.co/api/datasets/{TRAJECTORIES_DATASET}"
        f"/tree/main/trajectories/{version}"
    )
    folders: set[str] = set()
    while url:
        try:
            with urllib.request.urlopen(url, timeout=60) as response:
                entries = json.load(response)
                link = response.headers.get("Link") or ""
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                return folders
            raise
        folders.update(e["path"] for e in entries if e.get("type") == "directory")
        match = re.search(r'<([^>]+)>;\s*rel="next"', link)
        url = match.group(1) if match else None
    return folders


def load_submission(
    package_dir: Path,
    version: str,
    catalog_lookup: dict[str, dict[str, Any]],
    *,
    repo_root: Path,
    published: set[str] | None = None,
    problem_domains: dict[str, str] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    metadata = load_yaml(package_dir / "metadata.yaml")
    identity = load_yaml(package_dir / "results" / "identity.yaml")
    metrics = load_json(package_dir / "results" / "metrics.json")

    trials_raw: list[dict[str, Any]] = []
    trials_dir = package_dir / "results" / "trials"
    if trials_dir.is_dir():
        for result_path in sorted(trials_dir.glob("*/result.json")):
            trials_raw.append(load_json(result_path))

    trials = aggregate_trials(trials_raw, catalog_lookup, problem_domains)
    dirname = package_dir.name
    pid = package_id(version, dirname)

    rca_confusion = None
    confusion_path = package_dir / "results" / "rca_confusion.json"
    if confusion_path.is_file():
        try:
            rca_confusion = load_json(confusion_path)
        except (OSError, json.JSONDecodeError) as exc:
            print(f"Warning: could not load {confusion_path}: {exc}", file=sys.stderr)

    info = metadata.get("info") or {}
    agent = metadata.get("agent") or {}
    bench = identity.get("benchmark") or {}
    run = identity.get("run") or {}
    reviews_path = repo_root / "catalog" / "unverified.json"
    reviews = load_json(reviews_path) if reviews_path.is_file() else {}
    review = reviews.get(pid)
    if pid in reviews and (
        not isinstance(review, dict)
        or not isinstance(review.get("reason"), str)
        or not review["reason"].strip()
    ):
        raise ValueError(f"Unverified entry {pid} requires a reason")

    n_expected = int(metrics.get("n_trials_expected") or 0) or len(trials)
    raw_n_success = metrics.get("n_success")
    if raw_n_success is None:
        n_success = None
        success_rate = None
    else:
        n_success = int(raw_n_success)
        success_rate = (n_success / n_expected) if n_expected else 0.0
    token_totals = metrics.get("token_totals") or {}
    token_usage_complete = bool(trials) and all(
        t["in_tokens"] is not None and t["out_tokens"] is not None for t in trials
    )
    steps_totals = metrics.get("steps_totals") or {}
    in_tokens = float(token_totals.get("in_tokens") or 0)
    out_tokens = float(token_totals.get("out_tokens") or 0)
    steps = float(steps_totals.get("steps") or 0)
    denom = float(n_expected) if n_expected else 0.0
    mean_tokens = (
        (in_tokens + out_tokens) / denom if denom and token_usage_complete else None
    )
    mean_steps = (steps / denom) if denom else None

    original_traj_rel = identity.get("trajectories_relpath")
    traj_rel = original_traj_rel
    trajectories_url = None
    if review is None and isinstance(traj_rel, str) and traj_rel.strip():
        framework = harness_name(agent.get("framework") or run.get("agent_type"))
        model = agent.get("model") or run.get("model")
        date = dirname.split("_", 1)[0]
        if framework and model and re.fullmatch(r"\d{8}", date):
            slug = re.sub(r"[^a-z0-9]+", "_", f"{framework} {model}".lower()).strip("_")
            traj_rel = f"trajectories/{version}/{date}_{slug}"
        trajectories_url = (
            "https://huggingface.co/datasets/nika-bench/nika-trajectories/"
            f"tree/main/{traj_rel.strip().strip('/')}"
        )
    # With the published folders known, an entry without them is unverified.
    reason = review["reason"] if review else None
    folder = traj_rel.strip().strip("/") if isinstance(traj_rel, str) else None
    if (
        published is not None
        and review is None
        and run.get("official")
        and folder not in published
    ):
        reason = NO_TRAJECTORIES_REASON
        trajectories_url = None
    verification_status = (
        "unverified" if reason is not None or not run.get("official") else "verified"
    )

    full_version = str(bench.get("version") or version)
    revision = str(bench.get("revision") or benchmark_revision(full_version))
    summary = {
        "id": pid,
        "dirname": dirname,
        "submission_name": info.get("name"),
        "authors": info.get("authors"),
        "org": info.get("org"),
        "site": info.get("site"),
        "report": info.get("report"),
        "logo": info.get("logo"),
        "github": info.get("github"),
        "trajectories_url": trajectories_url,
        "trajectories_relpath": traj_rel if isinstance(traj_rel, str) else None,
        **model_identity(repo_root, agent.get("model") or run.get("model")),
        "framework": harness_name(agent.get("framework") or run.get("agent_type")),
        "agent_type": run.get("agent_type"),
        "llm_provider": serving_provider(run.get("llm_provider")),
        "vendor": model_vendor(repo_root, agent, run),
        "tools": agent.get("tools") or [],
        "skills": agent.get("skills") or [],
        "optimization_methods": agent.get("optimization_methods") or [],
        "tags": agent.get("tags") or [],
        "extra": agent.get("extra") or {},
        "reasoning_effort": reasoning_effort(run, agent.get("extra") or {}),
        "benchmark_version": full_version,
        "benchmark_revision": revision,
        "split": bench.get("split"),
        "case_count": bench.get("case_count"),
        "n_trials": bench.get("n_trials"),
        "primary_metric": metrics.get("primary_metric") or "rca_f1",
        "mean_rca_f1": metrics.get("mean_rca_f1"),
        "mean_localization_f1": metrics.get("mean_localization_f1"),
        "mean_detection_score": metrics.get("mean_detection_score"),
        "n_trials_expected": n_expected,
        "n_trials_present": metrics.get("n_trials_present"),
        "n_success": n_success,
        "n_agent_failed": metrics.get("n_agent_failed"),
        "success_rate": (
            round(success_rate, 6) if success_rate is not None else None
        ),
        "token_totals": token_totals,
        "token_usage_complete": token_usage_complete,
        "steps_totals": steps_totals,
        "mean_tokens": round(mean_tokens, 3) if mean_tokens is not None else None,
        "mean_steps": round(mean_steps, 3) if mean_steps is not None else None,
        "total_tokens": int(in_tokens + out_tokens) if token_usage_complete else None,
        "task_tokens": task_tokens(trials),
        "max_steps": run.get("max_steps"),
        "case_timeout_sec": run.get("case_timeout_sec"),
        "created_at": identity.get("created_at"),
        "run_id": run.get("run_id"),
        "official": run.get("official"),
        "verification_status": verification_status,
        "verification_reason": reason,
        "nika_git_commit": run.get("nika_git_commit"),
    }

    summary["model_icon"] = model_icon(
        repo_root, agent.get("model") or run.get("model"), summary["vendor"]
    )
    summary["name"] = entry_name(summary)
    readme_path = package_dir / "README.md"
    readme = readme_path.read_text(encoding="utf-8").strip() if readme_path.is_file() else None
    if readme and original_traj_rel and traj_rel:
        readme = readme.replace(original_traj_rel, traj_rel)
    detail = {
        **summary,
        "readme": readme,
        "trials": trials,
        "rca_confusion": rca_confusion,
        "name_to_category": problem_to_category(catalog_lookup, problem_domains),
    }
    # Older audit reports use a different shortcut heuristic and have no KB revision.
    audit_path = package_dir / "audit.json"
    if verification_status == "verified" and audit_path.is_file():
        audit = load_json(audit_path)
        if audit.get("kb_revision"):
            detail["audit"] = {
                "kb_revision": audit["kb_revision"],
                "rca_f1_audited": audit["scores"]["rca_f1_audited"],
                "flagged_trials": audit["flagged_trials"],
            }
    return summary, detail


# Paired cluster bootstrap over cases (Miller 2024, "Adding Error Bars to
# Evals"): every entry is scored on the same resampled cases, and a case's
# trials move together, so trial-to-trial noise stays inside the case.
BOOTSTRAP_RESAMPLES = 10_000
BOOTSTRAP_SEED = 0
CONFIDENCE = 0.95


def case_scores(detail: dict[str, Any]) -> dict[str, float] | None:
    """Per-case mean RCA F1 (missing trials count 0); None without full trials."""
    n_trials = detail.get("n_trials")
    case_count = detail.get("case_count")
    trials = detail.get("trials") or []
    if not n_trials or not case_count or not trials:
        return None
    totals: dict[str, float] = defaultdict(float)
    for t in trials:
        totals[str(t.get("case_key"))] += float(t.get("rca_f1") or 0.0)
    if len(totals) != int(case_count):
        return None
    return {key: total / int(n_trials) for key, total in totals.items()}


def _percentile(sorted_values: list[float], q: float) -> float:
    idx = q * (len(sorted_values) - 1)
    lo = int(idx)
    hi = min(lo + 1, len(sorted_values) - 1)
    return sorted_values[lo] + (sorted_values[hi] - sorted_values[lo]) * (idx - lo)


def rank_statistics(
    summaries: list[dict[str, Any]],
    scores: dict[str, dict[str, float] | None],
) -> None:
    """Annotate summaries with bootstrap CIs, ``beaten_by`` and consecutive ranks.

    An entry only drops below those that are significantly better on the paired
    difference, so statistically indistinguishable neighbours share a rank.
    The next distinct group takes the next integer. Entries without per-trial
    data fall back to point-estimate comparison.
    """
    alpha = (1.0 - CONFIDENCE) / 2.0
    groups: dict[tuple[Any, Any], list[dict[str, Any]]] = defaultdict(list)
    for s in summaries:
        s["rca_f1_ci"] = None
        s["beaten_by"] = []
        groups[(_summary_revision(s), s.get("split"))].append(s)

    for members in groups.values():
        tested = [s for s in members if scores.get(s["id"]) is not None]
        cohorts: dict[tuple[str, ...], list[dict[str, Any]]] = defaultdict(list)
        for entry in tested:
            cohorts[tuple(sorted(scores[entry["id"]]))].append(entry)
        diffs: dict[tuple[str, str], list[float]] = {}
        for case_keys, tested in cohorts.items():
            vectors = {s["id"]: [scores[s["id"]][k] for k in case_keys] for s in tested}
            n = len(case_keys)
            rng = random.Random(BOOTSTRAP_SEED)
            means: dict[str, list[float]] = {sid: [] for sid in vectors}
            for _ in range(BOOTSTRAP_RESAMPLES):
                idx = [rng.randrange(n) for _ in range(n)]
                for sid, vec in vectors.items():
                    means[sid].append(sum(vec[i] for i in idx) / n)
            for s in tested:
                dist = sorted(means[s["id"]])
                s["rca_f1_ci"] = [
                    round(_percentile(dist, alpha), 6),
                    round(_percentile(dist, 1.0 - alpha), 6),
                ]
            for a in tested:
                for b in tested:
                    if a is not b:
                        diffs[(a["id"], b["id"])] = sorted(
                            x - y for x, y in zip(means[a["id"]], means[b["id"]])
                        )

        for s in members:
            for other in members:
                if other is s:
                    continue
                if (other["id"], s["id"]) in diffs:
                    better = _percentile(diffs[(other["id"], s["id"])], alpha) > 0
                else:
                    better = (other.get("mean_rca_f1") or 0.0) > (
                        s.get("mean_rca_f1") or 0.0
                    )
                if better:
                    s["beaten_by"].append(other["id"])
            s["beaten_by"].sort()
        levels = sorted({len(s["beaten_by"]) for s in members})
        rank_of = {n: i + 1 for i, n in enumerate(levels)}
        for s in members:
            s["rank"] = rank_of[len(s["beaten_by"])]


def unique_sorted(values: set[Any]) -> list[Any]:
    return sorted(v for v in values if v is not None and v != "")


def _version_sort_key(version: str) -> tuple[int | str, ...]:
    parts: list[int | str] = []
    for part in version.split("."):
        try:
            parts.append(int(part))
        except ValueError:
            parts.append(part)
    return tuple(parts)


def _read_citation(repo_root: Path) -> str | None:
    """BibTeX for the benchmark, if the archive ships one."""
    path = repo_root / "catalog" / "citation.bib"
    if not path.is_file():
        return None
    text = path.read_text(encoding="utf-8").strip()
    return text or None


def _reset_dir(path: Path) -> None:
    if path.exists():
        for child in path.iterdir():
            if child.is_file():
                child.unlink()
    else:
        path.mkdir(parents=True, exist_ok=True)


def disambiguate_names(summaries: list[dict[str, Any]]) -> None:
    """Give repeated configurations within one release distinct labels.

    Labels only need to be unique inside a release: the site shows one release
    at a time and qualifies cross-release repeats with the release itself. A
    qualifier must stay readable in a chart legend, so it is, in order: the
    recorded tags the repeats do not share, else the split when the repeats
    ran on different splits, else the run's order by submission date - never
    a run id or hash. A qualifier that would recreate another entry's label
    in the same release falls through to the next option.
    """
    groups: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for summary in summaries:
        groups[(_summary_revision(summary), summary["name"])].append(summary)
    taken: dict[str, set[str]] = defaultdict(set)
    for version, name in groups:
        taken[version].add(name)

    def usable(version: str, name: str, labels: list[str]) -> bool:
        full = [f"{name} · {label}" if label else name for label in labels]
        others = taken[version] - {name}
        return len(set(full)) == len(full) and not others.intersection(full)

    for (version, name), group in groups.items():
        if len(group) < 2:
            continue
        shared = set.intersection(*(set(s.get("tags") or []) for s in group))
        candidates = [
            [" · ".join(t for t in (s.get("tags") or []) if t not in shared) for s in group],
            [s.get("split") or "" for s in group],
        ]
        ordered = sorted(group, key=lambda s: (s.get("created_at") or "", s["id"]))
        by_run = [f"run {ordered.index(s) + 1}" for s in group]
        labels = next((c for c in candidates if usable(version, name, c)), by_run)
        for summary, label in zip(group, labels):
            if label:
                summary["name"] += f" · {label}"
                taken[version].add(summary["name"])


def build_leaderboard(
    repo_root: Path,
    catalogs: dict[str, dict[str, Any]],
    out_dir: Path,
    *,
    check_trajectories: bool = False,
) -> None:
    submissions_root = repo_root / "submissions"
    summaries: list[dict[str, Any]] = []
    scores: dict[str, dict[str, float] | None] = {}
    versions: set[str] = set(catalogs)

    frameworks: set[str] = set()
    vendors: dict[str, dict[str, str | None]] = {}
    models: set[str] = set()
    methods: set[str] = set()
    tags: set[str] = set()
    orgs: set[str] = set()
    splits: set[str] = set()

    submissions_out = out_dir / "submissions"
    catalog_out = out_dir / "catalog"
    _reset_dir(submissions_out)
    _reset_dir(catalog_out)

    catalogs_by_revision: dict[str, dict[str, Any]] = {}
    for ver in sorted(catalogs, key=_version_sort_key):
        cat = catalogs[ver]
        if cat.get("cases") or cat.get("by_scenario_problem"):
            catalogs_by_revision[benchmark_revision(ver)] = cat

    details: dict[str, dict[str, Any]] = {}
    for version_dir in sorted(submissions_root.iterdir()):
        if not version_dir.is_dir() or version_dir.name.startswith("."):
            continue
        version = version_dir.name
        versions.add(version)
        raw_catalog = catalogs.get(version) or {}
        catalog = (
            raw_catalog
            if (raw_catalog.get("by_scenario_problem") or raw_catalog.get("cases"))
            else catalogs_by_revision.get(benchmark_revision(version)) or {}
        )
        lookup = catalog.get("by_scenario_problem") or {}
        published = published_trajectories(version) if check_trajectories else None

        for package_dir in sorted(version_dir.iterdir()):
            if not package_dir.is_dir():
                continue
            if not (package_dir / "metadata.yaml").exists():
                continue
            summary, detail = load_submission(
                package_dir,
                version,
                lookup,
                repo_root=repo_root,
                problem_domains=catalog.get("problem_domains"),
                published=published,
            )
            summaries.append(summary)
            scores[summary["id"]] = case_scores(detail)
            details[summary["id"]] = detail

            frameworks.add(summary.get("framework"))
            if vendor := summary.get("vendor"):
                vendors[vendor["id"]] = {"label": vendor["label"], "icon": vendor["icon"]}
            models.add(summary.get("model"))
            methods.update(summary.get("optimization_methods") or [])
            tags.update(summary.get("tags") or [])
            orgs.add(summary.get("org"))
            splits.add(summary.get("split"))

    disambiguate_names(summaries)
    rank_statistics(summaries, scores)
    for summary in summaries:
        detail = details[summary["id"]]
        detail.update({key: summary[key] for key in ("rca_f1_ci", "beaten_by", "rank")})
        detail["name"] = summary["name"]
        safe_id = summary["id"].replace("/", "__")
        write_json(submissions_out / f"{safe_id}.json", detail)

    summaries.sort(
        key=lambda s: (
            _summary_revision(s),
            s["rank"],
            -(s.get("mean_rca_f1") or 0.0),
            s.get("name") or "",
            s.get("id") or "",
        )
    )

    # Copy catalogs into public data (both per-version and per-revision).
    def _public_catalog(label: str, catalog: dict[str, Any]) -> dict[str, Any]:
        return {
            "version": label,
            "by_scenario_problem": catalog.get("by_scenario_problem") or {},
            "categories": catalog.get("categories") or [],
            "problems": catalog.get("problems") or [],
            "cases": [
                {
                    "scenario": c["scenario"],
                    "problem": c["problem"],
                    "topo_size": c["topo_size"],
                    "root_cause_category": c["root_cause_category"],
                    "split": c["split"],
                }
                for c in catalog.get("cases") or []
            ],
        }

    for version, catalog in catalogs.items():
        write_json(catalog_out / f"{version}.json", _public_catalog(version, catalog))
    for rev, catalog in catalogs_by_revision.items():
        write_json(catalog_out / f"{rev}.json", _public_catalog(rev, catalog))

    revisions = sorted({benchmark_revision(v) for v in versions}, key=_version_sort_key)

    write_json(out_dir / "index.json", {"submissions": summaries})
    write_json(
        out_dir / "meta.json",
        {
            "versions": revisions,
            "filters": {
                "framework": unique_sorted(frameworks),
                "llm_provider": sorted(vendors, key=lambda v: str(vendors[v]["label"]).lower()),
                "model": unique_sorted(models),
                "optimization_methods": unique_sorted(methods),
                "tags": unique_sorted(tags),
                "org": unique_sorted(orgs),
                "split": unique_sorted(splits),
            },
            "vendors": dict(sorted(vendors.items())),
            "primary_metric": "mean_rca_f1",
            "ranking": {
                "method": "paired cluster bootstrap over cases",
                "resamples": BOOTSTRAP_RESAMPLES,
                "seed": BOOTSTRAP_SEED,
                "confidence": CONFIDENCE,
            },
            # So the page can say how fresh its numbers are.
            "generated_at": datetime.now(timezone.utc)
            .replace(microsecond=0)
            .isoformat(),
            **(
                {"citation": citation_text}
                if (citation_text := _read_citation(repo_root))
                else {}
            ),
        },
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=REPO_ROOT,
        help="nika-leaderboard repository root",
    )
    parser.add_argument(
        "--nika-root",
        type=Path,
        default=DEFAULT_NIKA_ROOT,
        help="Local NIKA checkout used to build / refresh catalog",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=None,
        help="Output directory (default: web/public/data)",
    )
    parser.add_argument(
        "--skip-catalog-refresh",
        action="store_true",
        help="Use existing catalog/*.json only; do not read NIKA release YAML",
    )
    parser.add_argument(
        "--check-trajectories",
        action="store_true",
        help="Mark entries without trajectories on Hugging Face main as unverified",
    )
    args = parser.parse_args(argv)

    repo_root: Path = args.repo_root.resolve()
    out_dir = (args.out or (repo_root / "web" / "public" / "data")).resolve()
    catalog_dir = repo_root / "catalog"

    catalogs: dict[str, dict[str, Any]] = {}

    # Discover versions from submissions and existing catalog
    versions: set[str] = set()
    submissions_root = repo_root / "submissions"
    if submissions_root.is_dir():
        for p in submissions_root.iterdir():
            if p.is_dir() and not p.name.startswith("."):
                versions.add(p.name)
    if catalog_dir.is_dir():
        for p in catalog_dir.iterdir():
            if p.is_dir() and (p / "cases.json").exists():
                versions.add(p.name)
    # Refresh only known versions, plus the newest NIKA release for bootstrap.
    # Do not reintroduce retired release catalogs (e.g. deleted 0.1.0).
    if not args.skip_catalog_refresh and args.nika_root.is_dir():
        releases = args.nika_root.resolve() / "benchmark" / "releases"
        if releases.is_dir():
            nika_versions = [
                p.name
                for p in releases.iterdir()
                if p.is_dir() and (p / "RELEASE.yaml").is_file()
            ]
            if nika_versions:
                versions.add(max(nika_versions, key=_version_sort_key))

    if not versions:
        versions.add("0.2.0")

    for version in sorted(versions, key=_version_sort_key):
        catalog_path = catalog_dir / version / "cases.json"
        if not args.skip_catalog_refresh and args.nika_root.is_dir():
            try:
                catalogs[version] = build_release_catalog(
                    args.nika_root.resolve(), version, catalog_dir
                )
                print(f"Refreshed catalog/{version}/cases.json", file=sys.stderr)
                continue
            except FileNotFoundError as exc:
                print(f"Warning: {exc}", file=sys.stderr)
        if catalog_path.exists():
            catalogs[version] = load_json(catalog_path)
            print(f"Loaded existing catalog/{version}/cases.json", file=sys.stderr)
        else:
            print(
                f"Warning: no catalog for {version}; size/category enrich skipped",
                file=sys.stderr,
            )
            catalogs[version] = {"by_scenario_problem": {}, "cases": []}

    build_leaderboard(
        repo_root, catalogs, out_dir, check_trajectories=args.check_trajectories
    )

    pricing_path = catalog_dir / "pricing.json"
    if pricing_path.exists():
        # The site picks each submission's quote by date from this file, so a
        # malformed catalog would misprice entries rather than fail visibly.
        errors = validate_catalog(
            load_json(catalog_dir / "models.json"), load_json(pricing_path)
        )
        if errors:
            for error in errors:
                print(f"Error: {error}", file=sys.stderr)
            return 1
        write_json(out_dir / "pricing.json", load_json(pricing_path))
        print("Copied catalog/pricing.json", file=sys.stderr)
    else:
        print("Warning: no catalog/pricing.json; cost axis falls back to tokens",
              file=sys.stderr)

    print(f"Wrote leaderboard data to {out_dir}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
