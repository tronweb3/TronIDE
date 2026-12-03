# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### v2.4.0 release scope

v2.4.0 includes the changes originally planned for v2.3.3, which was not released separately. No release date has been set here. The in-app Release Notes combine both versions under v2.4.0.

### Added
- Guided AI tasks with Home shortcuts, visible steps, local session/run/artifact history, TRON knowledge, context-bound write approvals, and read-only Review mode with editable workspace copies.
- Bank of AI as the default BYOK provider, model discovery and capability checks, manual/automatic routing, session budgets, local Ollama setup, and approved read-only MCP tools.
- Complete project handoff packages, local VM snapshots, and encrypted workspace backup export/restore with import previews and conflict protection. These do not provide a live cloud-sync service.
- UUPS proxy deployment/upgrades, Prague/Osaka capability checks and examples, and explicit limits for unsupported or unverified node behavior.
- An ABI-based DApp workbench with AI editing, UI-only isolated previews, project checks, and export; TronBox project export and read-only FullNode diagnostics. A local helper connection and controlled local compile/test/deploy are not included in this public release.
- An isolated local ZK teaching package; full on-chain ZK execution, real-chain instruction tracing, historical chain-state forks, and real-time collaboration are not included.
- Optional, consent-based visit and AI usage analytics with separate question/request counts, browser-level unique users, and English/Simplified Chinese/Traditional Chinese privacy controls and isolated test/production GA4 destinations selected by exact HTTPS domain; API keys, prompts and source code are excluded.
- English, Simplified Chinese, and Traditional Chinese interface selection in the header and Settings; immediate switching and browser-local language preferences without resetting workspaces or contract instances.
- Version-pinned TRON documentation retrieval with citations and explicit evidence-gap handling in AI workspace tasks.
- Opt-in AI workflow evaluations through real IDE tools and approval dialogs, with isolated test-site support and credential-free reports.
- Open-source release scaffolding: `CODE_OF_CONDUCT.md`, `SECURITY.md`, `CHANGELOG.md`, minimal GitHub Actions CI workflow.
- `.env.example` templates documenting the variables used by e2e tests.

### Changed
- Workspace storage migrates from LocalStorage to verified IndexedDB stores, with durable-save status, recovery guidance, and multi-tab write protection.
- Contract Verification compares compiled runtime bytecode with FullNode code and exports source material and comparison evidence. A local match is not TronScan source publication or certification.
- Transaction history adds receipt, event, resource-cost, filtering, and export details; wallet/network changes invalidate stale context. GitHub organization access, expired-session guidance, and historical Git file diffs are clearer.
- Compiler downloads use timeouts, bounded retries, and explicit fallbacks; optional IDE tools load on demand. Local plugins and remixd enforce token, origin, and path boundaries.
- README now clearly identifies TronIDE as a fork of the Remix Project and links to the upstream repository.
- `package.json` metadata points to the public GitHub repository (`tronweb3/TronIDE`); workspace `name` renamed from `remix-project` to `tronide`.

### Fixed
- Workspace backup/import integrity, editor state and empty-file saves, search/replace edge cases, stale analysis results, VM debugger values, wallet signing, transaction outcome reporting, and dependency security issues.
- AI transaction receipt lookup now supports VM Web3 wrappers whose metadata shadows the function's `call` method.

### Removed
- `.env` files are no longer tracked in the repository; copy `.env.example` to set up local development.

## [2.1.8] - 2026-04

Baseline release forked from the internal TronIDE codebase. Includes TRON-specific validation, TRC10 handling, and the integrated AI assistant.

---

Earlier releases (pre-open-source) were tracked internally and are not reproduced here. For historical context, see git tags `v2.1.x` in the repository.
