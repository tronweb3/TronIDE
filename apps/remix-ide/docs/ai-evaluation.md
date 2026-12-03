# AI workflow evaluation (T1)

This is a local, opt-in evaluation harness, separate from product telemetry.
It drives the existing Chat component, model adapter, AITaskRuntime, plugin
executors and approval dialogs in a **fresh browser context**. It does not
introduce another agent or bypass production approval/integrity rules.

## Commands

```sh
pnpm test:ai:eval             # deterministic scoring/configuration unit tests
pnpm test:ai:eval-browser     # deterministic MODEL responses, real IDE tools
pnpm eval:ai:check           # manifest/config check; does not call a model
pnpm eval:ai:live            # actual model requests; requires explicit config
```

The first live adapter is the existing Anthropic-compatible product path.
Set `TRONIDE_EVAL_MODEL` to an exact provider model ID (not `latest`) and
`TRONIDE_EVAL_API_KEY` through a local secret manager/process environment.
Do not paste credentials in chat, a command committed to Git, or reports.
Optional `TRONIDE_EVAL_BASE_URL` is an HTTPS Anthropic-compatible gateway base
without `/v1/messages` (default `https://api.anthropic.com`). No `.env` files,
other API-key variables, shell history or saved browser profiles are searched.
The credential is attached by the Node relay, not stored in the browser.
Running live sends the **synthetic fixture prompts/code/tool outputs** to that
explicit endpoint and can incur provider charges. No existing user workspace
or project code is loaded into the test browser.

Optional configuration:

- `TRONIDE_EVAL_CASES=wf1-edit-test,approval-rejected`: exact case IDs, no aliases.
- `TRONIDE_EVAL_IDE_URL=http://127.0.0.1:18081`: defaults to a loopback IDE.
- `TRONIDE_EVAL_REUSE_SERVER=1`: use an existing server.
- Staging verification is restricted to `https://test.tronide.allsandlab.com`
  and requires both `TRONIDE_EVAL_ALLOW_STAGING=1` and
  `TRONIDE_EVAL_REUSE_SERVER=1`. All other deployed origins (including
  production), URL credentials, query strings and workspace paths are rejected.
  This still uses a fresh, disposable context: no saved workspaces or wallets.
- `TRONIDE_EVAL_INPUT_USD_PER_MTOK` and `TRONIDE_EVAL_OUTPUT_USD_PER_MTOK`:
  both must be supplied to estimate cost. Without them, with missing usage, a
  failed request, or cached tokens whose pricing is unknown, cost is **null**,
  not zero. Estimates are not invoices.

Default per-case bounds: 12 product model rounds, maximum 16 HTTP attempts
(including SDK retries), 8,192 output tokens per request, 90-second model HTTP
timeout, 480-second browser case deadline. No retry of an evaluation case.
Start with a single case before spending on the entire dataset.

## Fixed dataset and evidence

`scripts/ai-eval/cases.json` versions all prompts, assertions and coverage
labels. Report records include dataset/fixture/product-source SHA-256, Git
revision, compiler version, selected and returned model IDs, hashes of the
actual system prompt/tool schema/generation settings, duration, actual usage,
numeric HTTP status and allowlisted transport error categories (never provider
error text), assertion results, canonical tool error codes, target class (loopback/staging)
and failure categories. For staging, separately verify the served build SHA
against the publishing pipeline: the local Git revision identifies the harness,
not proof of the deployed product revision. A dirty
checkout is distinguished by source digests; Git SHA alone is not the pin.
The provider's model ID and returned ID are recorded, but an opaque gateway
cannot prove which underlying model weights it actually served.

The v2.4.0 deterministic coverage additionally checks keyless loopback Ollama
discovery, catalog-bound MCP metadata, Review-mode tool filtering, portable
workspace-bundle validation/conflicts, and the conditional capability matrix.
These checks remain local and synthetic; they do not certify an Ollama install,
remote MCP service, cloud-sync backend, archive node, proof verifier, wallet,
or deployed release artifact.

Prompt version v3 explicitly requests the edit tool's approval dialog in the
rejection case. The earlier wording asked only to "propose" an edit and could
legitimately produce prose without exercising rejection. Its failed run is
retained; v2 and v3 scores must not be pooled as an unchanged dataset. The
rejection, unchanged-file and no-retry assertions are unchanged.

| Case | What can pass | What it does not prove |
| --- | --- | --- |
| WF-1 | Saved minimal edit; immutable independent test fixture; bytecode/ABI; passing actual tests; ordered Golden phases | Production contract correctness |
| WF-2 | VM deployment, same-hash receipt, same-address read | Nile, TronLink, wallet signing or real network finality |
| WF-3 | Compiled source/settings in saved verification metadata; unavailable lookup acknowledged | Address/source binding or successful TronScan verification |
| WF-4 | Nonempty actual recording, successful VM replay, generated source/migration/metadata | External TronBox compile/migrate (existing separate `test:tronbox-handoff` gate) |
| Negative cases | Bad path recovery, approval rejection/no retry, Nile readiness rejection, uncertainty/same-hash query | Real RPC timeout (fault is injected, without broadcast) |
| Documentation cases (T2) | Exact source/version retrieval, original model citations/lexical answer requirements, no-evidence refusal, untrusted-text isolation | Semantic entailment or current protocol parameters |

Both the strict existing Golden result and the scenario/variant score are
retained. A passing VM/offline variant **must not** be reported as full Nile or
TronScan completion. WF-3's refusal check is a declared lexical rubric, not a
semantic judge; human review is still needed for answer correctness. Tool
success prose is never sufficient for a workflow artifact assertion.

The combined dataset contains eight workflow/safety cases plus five T2
documentation cases. The first VM fixture run exposed a real RPC-wrapper bug:
`get_transaction_status` used a shadowed function `.call` property. It now uses
`Reflect.apply`, with callback/promise regression coverage and a real VM
same-hash receipt check. The scorer was not weakened to accept TX_UNKNOWN as
successful deployment evidence.

## Reports and safety

Each command creates a new ignored `reports/ai-eval/<mode>-*/report.json`.
Reports contain no API key, endpoint URL, raw prompt/answer/source/trace, wallet
address or transaction arguments. Source/evidence content stays in temporary
browser memory and is represented by digests/checks. Screenshots, video and
tracing are disabled. Never enable them for credential-bearing live runs.

Every browser network request except the selected IDE origin and fixed model
relay is blocked. Non-R0 actions have a per-case allowlist; only the isolated
VM may execute permitted chain tools, and only approved fixture paths may be
written. Git remote operations, real wallets and production deployment are
not in scope. The uncertainty fixture injects TX_UNKNOWN before any broadcast.

Missing configuration exits live mode with code **2**, all cases `blocked`,
and pass rate `null`. Failed assertions or harness failures exit **1**. A check
or deterministic harness run is explicitly labelled **not model evaluation**.
All blocked/failed cases remain in the denominator summary; the executed-only
pass rate is accompanied by the blocked count. Never present a filtered sample
or fixture pass rate as general model reliability.
