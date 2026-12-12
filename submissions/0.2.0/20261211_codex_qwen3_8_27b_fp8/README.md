# Codex + Qwen3.8-27B-FP8

Authors: NIKA Team

This entry uses NIKA's built-in `cli.codex` agent (Codex) with self-hosted
Qwen3.8-27B-FP8 at `medium` reasoning effort and the standard NIKA MCP tools.

## Evaluation

- Benchmark release: nika-bench 0.2.0, test split, 85 tasks with 3 trials each.
- 255 trials finished: 243 scored submissions and 12 agent failures,
  which count as zero in primary means.
- Mean RCA F1: 0.6562105882 (65.62%).
- Mean localization F1: 0.7261458824 (72.61%).
- Mean detection score: 0.8705882353 (87.06%).
- Budgets: 100 steps, no output-token cap, 14400-second agent timeout and
  15000-second task timeout.

### Agent failures

These trials ended without a structured submission:

- `enterprise_branch__snat_port__h52fb6c69e2af__t01`
- `isp_abilene__bgp_max_prefix__h3f31ac15a8fa__t01`
- `isp_geant_ebgp_rpki__bgp_rpk__h084f2b27c006__t01`
- `isp_germany50__frr_service_d__h4af1d78aea8d__t03`
- `isp_pdh__bgp_acl_block__s__i__hbe4170621772__t03`
- `p4_dc_gateway__int_insuffici__h65e77e85f180__t02`
- `p4_dc_gateway__lb_pending_co__he9ad04263eac__t02`
- `p4_dc_gateway__lb_pending_co__he9ad04263eac__t03`
- `p4_dc_gateway__p4_table_reso__hd257eb075fea__t02`
- `sdn_l3_clos__arp_cache_poiso__hb377eed72e6e__t03`
- `sdn_l3_clos__healthy__m__t01`
- `sdn_l3_clos__healthy__m__t03`

## Provenance

All trials ran at NIKA commit `543fcae713ea58f3c3021ac6a5f74333a180cad1`, the
0.2.0 test release, with the same harness, reasoning effort, budgets and an
e2b-compatible sandbox. They come from the harness-comparison runs
(160 trials) and a completion run (95 trials).

The model was served with vLLM from the same FP8 weights (262144-token
context, prefix caching) through KAUST compute deployments. The run records
each trial's deployment alias; trials per deployment:

- `orix/Qwen3.8-27B-FP8-h100-freecycle-262k-wp5`: 15
- `orix/Qwen3.8-27B-FP8-h200-freecycle-262k-wp5`: 40
- `rocs/Qwen3.8-27B-FP8-2x40g-wp5-sxm`: 198
- `rocs/Qwen3.8-27B-FP8-conext-262k-noprefix`: 2

The entry's model identity is the base model, `Qwen3.8-27B-FP8`; the
deployment alias stays in each trial's `run.json`. Credential-like values in
trajectory files are replaced with `<REDACTED>`.

## Links

- Agent and benchmark: https://github.com/sands-lab/nika
- Model: https://huggingface.co/Qwen/Qwen3.8-27B-FP8
