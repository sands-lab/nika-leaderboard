# ReAct + GPT-6.1 Sol (high)

Authors: NIKA Team

This entry uses NIKA's built-in `byo.langgraph` ReAct agent with GPT-6.1 Sol
(`gpt-6.1-sol`) at `high` reasoning effort and the standard NIKA MCP tools.
Each trial has separate diagnosis and structured-submission phases.

## Evaluation

- Benchmark release: nika-bench 0.2.0, test split, 85 tasks with 3 trials each.
- All 255 trials finished: 253 scored submissions and 2 agent failures without
  submissions, which count as zero in primary means.
- Mean RCA F1: 0.7117654902 (71.18%).
- Mean localization F1: 0.8004678431 (80.05%).
- Mean detection score: 0.8980392157 (89.80%).
- Budgets: 100 steps, 128,000 maximum output tokens, 1800-second agent timeout
  and 2400-second task timeout.

### Agent failures

Two trials ended without writing a structured submission:
`campus_lan__device_forwardin__h0b9011ea426b__t02` and
`sdn_l3_clos__sdn_controller__h7b118290aaf1__t01`.

### Validity notes

- In all three trials of `enterprise_branch__nat_mappi__h9a2736339326`, the
  injected fault was absent at cleanup. The trials are scored as recorded.

## Provenance

The trials come from the NIKA harness-comparison runs and a completion run.

- 234 trials ran at NIKA commit `5096d23a3b79cd0d425d65ef1ebcb647ac2e8918`.
  Their task definitions and recorded ground truth match the 0.2.0 test release
  at `543fcae713ea58f3c3021ac6a5f74333a180cad1`, and their scores reproduce
  under that release's scorer.
- 21 trials ran at `543fcae713ea58f3c3021ac6a5f74333a180cad1` for the seven
  tasks whose task ID or ground truth changed in the repaired release. These
  tasks are BGP hijacking, BGP max-prefix exceeded, RPKI-invalid route leak,
  MTU mismatch, link capacity, CoreDNS isolation and incast traffic.
- Model requests used the OpenAI API for 233 trials and OpenRouter for 22
  trials, with the same model and reasoning effort.
