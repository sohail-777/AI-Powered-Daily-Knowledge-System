# AI integration notes

## 1. Principles (from the brief) and where each is enforced

| Principle | Enforcement |
|---|---|
| Keep AI output **separate** from the original note | AI results live in `ai_jobs` / `ai_outputs`. Nothing in `apps/api/src/modules/ai` writes to `nodes` or `node_tags` (test: *"NEVER changes the user's notes"*). The panel shows the original read-only beside the suggestions, labelled "never changed by AI". |
| **Review and edit before applying** | Suggestion cards are editable; each has **Accept** / **Dismiss**; **Apply selected (n)** is the only action that creates bullets/tags and is disabled at 0. Card states: proposed → (edited) → accepted → applied, or dismissed. |
| **Validate** output against a schema; reject invalid | Strict Zod schemas (`packages/shared/src/schemas.ts`, exported to [`json-schemas.json`](json-schemas.json)); unknown keys, wrong types, empty strings, categories outside the fixed set are rejected, the job is marked `invalid_output`, **nothing is stored**. |
| **Timeouts and failures** are harmless | Server-side hard timeout (`AI_TIMEOUT_MS`, default 8 s) via `AbortController` + race; typed errors `AI_TIMEOUT` (504), `AI_PROVIDER_ERROR` (502), `AI_INVALID_OUTPUT` (502), all `retryable`. UI shows an inline message + **Retry**; the outliner stays editable. A late rejection after the timeout cannot crash the server. |
| **Avoid duplicate processing** | `input_hash = sha256(kind, provider, model, noteDate, input)`. An identical successful request returns the stored output (`cached: true`, no provider call, no cost). Concurrent identical requests share one in-flight call. |
| **Provider credentials stay on the server** | `AI_API_KEY` is read only by the API process. `/api/ai/config` returns provider/model/timeout only. The OpenAI-compatible adapter sends the key as a bearer header from the server; a test asserts the key is never stored in `ai_jobs`. `.env` is git-ignored; `.env.example` has it empty. |
| **Provenance** | Applied bullets carry `nodes.source_ai_output_id` (UI badge "✨ AI"); AI-applied tags carry `node_tags.ai_output_id` with `source='ai'`; `ai_outputs.applied_at` records first use. |
| **Mock provider clearly documented** | The UI always shows `Provider: mock (offline demo, rule-based)`; this document and the README say the mock is heuristic. |

## 2. Provider contract
```ts
interface AIProvider {
  readonly name: string; readonly model?: string;
  summarize(input: string, opts?: AICallOptions): Promise<string>;
  extractStructuredData(input: string, opts?: AICallOptions): Promise<StructuredExtraction>;
  classify(input: string, opts?: AICallOptions): Promise<string[]>;
}
```
(`opts` carries an `AbortSignal` and, for the mock only, fault injection.) Providers return **raw** results; **validation is the service's job**, so a misbehaving model can never bypass it. Selecting a provider is configuration only (`AI_PROVIDER`).

### MockProvider (`apps/api/src/modules/ai/providers/mock.ts`)
Deterministic rules, no network, no key:
* **summarize** — notes ≤ 3 sentences are returned as is; longer notes keep the 4 highest-scoring sentences (decisions, owners/deadlines, numbers, first sentence) in original order.
* **extract** — per sentence, first match wins: *decision* (`decided`, `agreed`, `select`, `go with`…) → *follow-up* (`follow up`, `circle back`, `waiting for`…) → *owned task* (`<Name> will/to/must …`, pronouns such as *We/They/The* are never owners) → *imperative/need-to task* (`Finish…`, `Review…`, `need to…`). A due phrase (`by Friday`, `due tomorrow`, `next Monday`) is split from the title.
* **classify** — keyword hits per fixed category, top 3.
* Sample input → tasks: *Finish the assessment database schema* (due **Friday**) and *Handle backend APIs* (owner **Rahul**).
* **Fault injection** (`X-Mock-Fault: error|timeout|invalid`, non-production only) lets reviewers see every failure state.

### OpenAICompatibleProvider (`…/openaiCompatible.ts`)
`POST {AI_BASE_URL}/chat/completions` with `temperature: 0`, JSON mode for extraction/classification and a system prompt that states the exact JSON shape. Works with OpenAI, Azure gateways, Ollama, vLLM, LiteLLM. Tested against a local fake server for: valid answers, non-JSON, wrong shape, HTTP 500, hanging connection.

```bash
AI_PROVIDER=openai AI_API_KEY=sk-... AI_MODEL=gpt-4o-mini npm run dev -w @dks/api
# local model:  AI_BASE_URL=http://localhost:11434/v1 AI_MODEL=llama3.1 AI_API_KEY=ollama
```

## 3. Output schemas

```ts
StructuredExtraction = {
  tasks:      { title: string(1..300), owner: string|null, due: string|null /* phrase as written */, dueDate?: 'YYYY-MM-DD'|null }[]  (≤25)
  decisions:  { text: string(1..300) }[]                                                                                       (≤25)
  followUps:  { text: string, owner: string|null, due: string|null, dueDate?: 'YYYY-MM-DD'|null }[]                            (≤25)
}  // .strict(): no extra keys
Summary        = { summary: string(1..1500) }
Classification = { tags: ('Product'|'Engineering'|'Meeting'|'Ideas'|'Tasks'|'Personal')[] }   // ≤4, no duplicates
```
`dueDate` is **not** asked of the model: the service resolves the phrase relative to the note's date (`Friday` on Tue 2026-11-24 → 2026-11-27; a bare weekday means the next occurrence on or after the note date; `next Monday`, `tomorrow`, `today`, `EOD` supported). Unresolvable phrases stay `null`.

## 4. Request lifecycle
See [`diagrams/ai-sequence.svg`](diagrams/ai-sequence.svg). In short: dedupe lookup → `ai_jobs` row (`running`) → provider call with timeout → schema validation → `ai_outputs` row + job `succeeded`; every failure path updates the job (`timeout` / `failed` / `invalid_output`) and returns a retryable error.

## 5. What gets sent
Only the text of the selected scope (whole day or the selected bullet and its children), serialised as an indented outline and capped at 20 000 characters. The exact text is stored in `ai_jobs.input_text` for auditability. Production notes (PII redaction, per-user quotas, async jobs) are in [`discussion-prep.md`](discussion-prep.md).

## 6. Tag application semantics
Tags attach to bullets. With scope *Selected bullet*, accepted tags go to that bullet; with scope *Whole day* they go to the day's top-level bullets (the panel states the count before you apply). Tag names are matched case-insensitively to existing tags.
