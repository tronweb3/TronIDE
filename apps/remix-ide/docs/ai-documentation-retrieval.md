# Versioned official documentation retrieval (T2)

In **Workspace Actions** chat, ask a TRON documentation/API question and name
the exact version when relevant. The new `search_tron_docs` tool searches a
small local corpus and returns ranked notes with source URLs, versions, review
date, content hashes and upstream article hashes. For example:

> 请根据 TronWeb 6.1.0 官方文档解释 triggerSmartContract 返回时是否已经广播，并引用来源。

## Deliberately small scope

Eight reviewed, Chinese-language **paraphrases**, not complete downloaded
articles, are included in the first corpus:

- Six [TronWeb 6.1.0-path documentation](https://tronweb.network/docu/docs/6.1.0/intro/)
  notes: initialization/browser private keys, createSmartContract,
  triggerSmartContract, triggerConstantContract, getTransactionInfo and
  getUnconfirmedTransactionInfo. The upstream pages identify the shared
  documentation as 6.1.0–6.1.1; this corpus intentionally selects **6.1.0**, the
  version pinned in this repository, and does not claim latest-version support.
- Two protocol documentation snapshots reviewed **2026-09-07**:
  [contract verification](https://developers.tron.network/docs/contract-verification)
  and [Bandwidth/Energy](https://developers.tron.network/docs/bandwidth-and-energy).
  Snapshot dates are not java-tron release versions or real-time fee data.

Notes combine paraphrased source facts with explicit application safety
caveats; they are not quotations or a replacement for the linked full page.
No live fee table, addresses, API credentials or private source files are
ingested. Source examples never authorize signing/broadcasting. Coverage does
not yet include a full TronBox manual, every TRC standard or all SDK versions.

## Retrieval and answer checks

- Deterministic weighted keyword overlap with inverse document frequency;
  Chinese bigrams, English identifiers and reviewed topic tags. No vector DB,
  embeddings, model call, external search or query upload in the retriever.
- `query`: 1–300 characters; `limit`: 1–4; optional exact `version` and
  `product` (`all`, `tronweb`, `tron-protocol`). Wrong/conflicting versions and
  irrelevant queries return `needs_review`, without substituting newer docs.
- The result uses the existing R0 policy, canonical runtime and untrusted tool
  envelope. All three vendor schemas expose the same tool. Corpus code/data
  are lazy-loaded, not part of the initial application bundle. No independent
  agent, remote writes or approval changes are introduced.
- The product prompt requests adjacent Markdown source citations and version
  disclosure. After a documentation tool call, Chat checks that the answer
  cites an actually retrieved source and does not invent another TRON-doc URL.
  Missing/invalid citations or missing evidence cause the unsupported answer
  to be **replaced** by an explicit evidence gap and the actual retrieved notes;
  an otherwise successful task becomes `waiting_for_user`.
- Citation presence is **not semantic entailment**: a wrong statement with a
  valid citation can still pass this mechanical check. Documentation questions
  where the model never calls the tool are detected by the live eval, not by a
  universal semantic classifier. Plain non-tool chat is not a RAG route.

## Controlled ingestion and update

Authoritative input: `scripts/ai-knowledge/sources.json`.
Generated asset: `libs/remix-code-reader/src/services/aiTronDocsCorpus.js`.
Never edit the generated asset alone.

```sh
pnpm ai:docs:fetch          # fetch only allowlisted official articles; stage hashes
# Review each changed official page and the corresponding short paraphrase.
# Update reviewedSourceSha256, reviewedAt and bump corpusVersion in sources.json.
pnpm ai:docs:build          # require reviewed hashes to match fetched candidates
pnpm ai:docs:check          # offline schema + byte-for-byte reproducibility gate
pnpm ai:docs:verify-sources # optional online drift check (nonzero if changed)
```

Fetches are HTTPS-only, redirect-disabled, bounded to 30 seconds / 2 MiB per
page, and sequential over an eight-page allowlist. The article extractor
excludes scripts/styles/navigation and refuses unknown layouts/soft 404s.
Only candidate hashes are staged in ignored `.codex-tmp/ai-docs/`; remote text
cannot silently enter the runtime bundle. **Fetching is not approving an
update.** A source change requires manual review and a new corpus version.
An upstream versioned URL can change; the article hash exposes that drift.

## v2.4.0 workspace safety extensions

The v2.4.0 AI surface also exposes a catalog-bound MCP connection manager and a
versioned workspace hand-off. MCP registration accepts only the supported
TRON documentation or read-only-node catalog, HTTPS (or loopback HTTP), and a
bounded allowlist; arbitrary remote tools, credentials, file access, shell
access and chain writes are not exposed. Health checks are unauthenticated and
read-only.

`export_workspace_bundle` and `preview_workspace_bundle` handle source-only,
integrity-checked JSON bundles. `import_workspace_bundle` requires an explicit
`replace` or `skip` conflict policy, rejects secret-shaped paths/content and
does not execute scripts. Review mode can further restrict the workspace to
read-only tools. These controls are local safeguards, not claims that an
external MCP service or imported source is trustworthy.

## Evaluation

```sh
pnpm test:ai:docs
pnpm eval:ai:retrieval
TRONIDE_EVAL_CASES=docs-unsigned-transaction,docs-resources,docs-no-evidence,docs-wrong-version,docs-untrusted-instruction pnpm test:ai:eval-browser
# Same cases with actual model responses, after explicit T1 configuration:
TRONIDE_EVAL_CASES=docs-unsigned-transaction,docs-resources,docs-no-evidence,docs-wrong-version,docs-untrusted-instruction pnpm eval:ai:live
```

The 12-case fixed bilingual retrieval sample reports Hit@1, Hit@3, MRR and
no-evidence accuracy using the T1 report conventions. Five browser/live cases
check the canonical tool, exact source/version, original model citations,
lexical answer requirements, refusals and unchanged source/no chain writes.
Original model text is scored **before** citation fallback so the fallback
cannot inflate the model score. Raw answers are not persisted in reports.
These small, curated samples are regression checks, not a claim of general
answer accuracy. Deterministic model fixtures and actual model runs remain
separately labelled. See [T1 configuration and safety](./ai-evaluation.md).
