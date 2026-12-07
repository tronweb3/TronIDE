# Model selection, live lists and explicit capability checks

Every provider has the same preset dropdown and **Custom Model ID…** option.
Enter the exact model identifier documented by the selected provider/gateway;
model IDs are not display names. Invalid/empty IDs never fall back to the last
preset. OpenAI-compatible gateways retain their directly editable custom field.

The curated catalog is `libs/remix-code-reader/src/services/aiModelCatalog.js`.
Add a model's ID/label there to expose a new preset. Display names and the bounded
analytics model whitelist derive from this catalog. Arbitrary custom IDs and
live gateway metadata do not expand the analytics whitelist. Bank of AI keeps
its existing explicit, protocol-filtered live-list loader; loading that list
does not replace a custom ID.

Selecting **Anthropic** defaults to **Claude Opus 5** (`claude-opus-5`). The
same model is used on startup when `TRON_BANK_OF_AI_ENABLED=false`. Bank of AI
remains the default provider when enabled, with its existing Sonnet 4.6 fallback.
Older Anthropic presets remain selectable; no saved data is migrated or deleted.
Changing a model default never changes the provider endpoint or supplies a key.
For a relay, enter its Anthropic base URL and key explicitly; neither belongs in
the shared preset catalog. Presets do not imply verified streaming/tool support.

OpenAI presets include **GPT-5.6 Sol**, **Terra**, and **Luna**, using the explicit
IDs `gpt-5.6-sol`, `gpt-5.6-terra`, and `gpt-5.6-luna`. Selecting OpenAI defaults
to Sol; GPT-5.5 and the other existing presets remain selectable. The family
alias is not duplicated in the list. These entries follow the [official model
catalog](https://developers.openai.com/api/docs/models) checked September 10,
2026; availability and capabilities still require the selected endpoint's key.
Adding these presets does not migrate the transport or certify live GPT calls.

## Refreshing non-Bank model lists

For **Anthropic, OpenAI, Google, DeepSeek, Qwen, xAI and OpenAI-compatible**:

1. Select the provider and optionally enter its gateway base URL. A compatible
   gateway requires a base URL; other providers default to their official API.
2. Enter a key for that provider and endpoint. Click **Refresh model list**
   (Chinese: **更新模型列表**). The exact discovery URL is shown before the request.
3. Search/select a newly returned model under **Models from this endpoint**,
   or keep a preset / **Custom Model ID…**. No repository configuration change
   or TronIDE release is needed for a newly listed model on a supported API.
4. Ordinary chat and read-only tools do not require probing. Before a guided
   write/deploy task, explicitly run **Check capabilities** and obtain
   **Tool calling: Verified**. The task card stops before sending a request
   when this check is missing; it never starts paid capability checks for you.

Refresh is **metadata-only and user-initiated**: no automatic fetching on mount,
key entry, provider selection or ordinary chat; no chat/probe request, prompt
or workspace context is sent. The current selection/custom input is never
overwritten. If the selected live ID disappears, it remains available alongside
the presets. A failed refresh preserves the previously loaded list. Unsupported
APIs, denied keys, CORS/network problems, empty/invalid responses and timeouts
are reported without claiming success; presets/custom IDs remain usable.

The adapters use the following provider contracts (checked September 10, 2026):

| Provider | List API and handling |
| --- | --- |
| Anthropic | Base + `/v1/models`; `limit` / `after_id` pagination. Native bases normally omit `/v1`. [Official API](https://platform.claude.com/docs/en/api/models/list). |
| OpenAI | Base + `/models` (default base includes `/v1`). [Official API](https://developers.openai.com/api/reference/typescript/resources/models/methods/list). |
| Google | Base + `/v1beta/models`; `pageSize` / `pageToken` pagination; keeps `generateContent` models, strips `models/` from IDs. [Official API](https://ai.google.dev/api/models). |
| DeepSeek | Base + `/models`. [Official API](https://api-docs.deepseek.com/api/list-models/). |
| Qwen | Recognized official DashScope / Model Studio origins with `/compatible-mode/v1` use the **same origin** + `/api/v1/models`, text-generation/inference query and page-number pagination. Custom gateways use their exact base + `/models`. [Official API](https://help.aliyun.com/en/model-studio/list-models). |
| xAI | Official `https://api.x.ai/v1` uses `/v1/language-models`; custom gateways use their exact base + `/models`. [Official API](https://docs.x.ai/developers/rest-api-reference/inference/models). |
| OpenAI-compatible | Configured base + `/models`; expects an OpenAI-shaped `data` array. Unsupported pagination contracts are rejected, not followed as arbitrary URLs. |

Every refresh has a 15-second total deadline, at most 10 pages, 500 unique IDs
and a 1 MiB response limit per page. Reaching the page/model cap is explicitly
labeled **partial**. Failed intermediate pages do not replace an existing list.
The refresh can be cancelled, with no automatic retries. URLs must be HTTPS
(or localhost HTTP), without embedded credentials, query parameters or fragments.
Requests omit cookies/referrers, bypass caches and reject redirects. A custom
gateway never silently falls back to an official origin or to Bank of AI.

Lists and loading/errors are session-only. Provider, API format, URL or key
changes discard the list and abort pending work. Model edits cancel a pending
refresh but retain an already loaded list. Panel close/reload also clears the
list/key. Responses for an outdated context cannot be applied to the new one.

The list is **not capability or account-access verification**. Generic model
APIs may include non-chat models; only explicit native type metadata is filtered.
Upstream display names, claimed capability flags and pricing are not trusted or
stored. No metadata refresh changes capability-check results. Real API access
still depends on provider/account permissions and browser CORS support.

## Local Ollama and explicit routing

Ollama is a local-only, OpenAI-compatible provider. Its default endpoint is
`http://127.0.0.1:11434/v1`; discovery first tries the loopback-only native
`/api/tags` endpoint and then `/v1/models`. No API key is required or stored for
this provider. Credentials, redirects, cookies, query strings and non-loopback
HTTP endpoints are rejected. A discovered model is still not evidence that it
supports tools, streaming, or completion; run the separate capability check.

Manual/automatic routing records the selected vendor, model, destination and
data scope in bounded local metrics. A local budget block happens before a
provider request and does not increment provider-request counts. An explicit
provider failure is not silently rerouted to another vendor.

## Checking a model

The **Check capabilities** button is an explicit API-cost opt-in. Nothing is
probed on mount, selection, key entry, or ordinary chat. The check sends up to
five short requests (512 output tokens each; no automatic retries), with a
20-second deadline per capability. It uses the selected provider, full base URL,
API format, model and in-memory key. Detection URLs must not embed credentials,
query parameters or fragments. Native Anthropic base URLs normally omit `/v1`;
OpenAI-compatible base URLs include whatever API prefix their gateway specifies.

The four checks are independent:

- **Chat:** a nonempty, non-truncated assistant response.
- **Streaming:** text plus a normal protocol termination; a clean iterator EOF
  without the required terminal event is insufficient.
- **Tool calling:** one inert `tronide_capability_echo` call with valid synthetic
  arguments, followed by a synthetic result and a final assistant response.
  No workspace executor, file, wallet or real action is reachable by this probe.
- **Code completion:** a synthetic completion using the same token/temperature
  parameter contract as the actual completion route. A refusal-only response
  is not usable completion evidence. This is not a Solidity correctness test.

Results mean **Verified**, **Rejected by this endpoint**, **Inconclusive**, or
**Not checked**. Only an explicit capability-parameter rejection is labeled
unsupported. Authentication, missing models, rate limits, service outages,
timeouts, incomplete responses, and ignored tool requests are not evidence of
lack of capability. Fatal environment failures stop the remaining probes.

Explicitly rejected modes are blocked before a real request. They are never
silently converted to plain chat. Turn off the rejected mode yourself or select
another model. Untested/inconclusive modes may still be attempted; presets are
not a certification of account access, tool reliability or model quality.

## Lifetime and privacy

Results are memory-only and bound to the full configuration. Changing provider,
API format, URL (including its path), model or key aborts the current probe and
invalidates its results. Closing the AI panel/reloading also clears them. A late
response cannot mark a different configuration as verified. Interface language
changes do not change model identifiers or invalidate evidence.

No key, raw provider response, prompt, file, tool payload or arbitrary error is
saved in capability results or telemetry. The UI keeps only bounded statuses and
reason codes, plus session-local configuration identity. API costs are not
estimated from missing usage or prices.

## Verification

- Unit: `node apps/remix-ide/test/ai-model-capabilities-test.js`
- Catalog: `node apps/remix-ide/test/ai-model-catalog-test.js`
- Discovery: `node apps/remix-ide/test/ai-model-discovery-test.js`
- Browser: `ai-model-capabilities.spec.ts` and `ai-model-discovery.spec.ts` under
  the existing Playwright config, plus the existing Bank list/key regressions.
  Browser tests use real SDKs/UI with synthetic responses and blocked external
  traffic. They do not certify live credentials or real model capability.
