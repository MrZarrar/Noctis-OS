# Shared memory and the Dot connection: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every agent (Noctis's, Claude Code, Codex, ChatGPT Dots) shares one memory of the owner: a generated memory brief, vault search that finds differently worded notes and walks links, and a scoped Noctis connector for Dot.

**Architecture:** The core gains an FTS5 index over notes plus model-written enrichment, a link-walking neighbours query over the existing `vault_edges`/`vault_mentions`, a brief generator modelled on the promoter's Vesper turn, and one HTTP MCP endpoint with two scopes: `agent` (vault tools, per-turn token, used by Noctis runtimes) and `dot` (full Dot list, OAuth, used by ChatGPT). Everything new is default-off.

**Tech Stack:** TypeScript, Node 22.23.2, better-sqlite3/SQLite FTS5 as the core already uses, `@modelcontextprotocol/sdk` (already installed: `server/mcp.js`, `server/streamableHttp.js`, `server/auth/*`), vitest.

**Spec:** `docs/superpowers/specs/2026-12-08-shared-memory-and-dot-design.md`

## Global constraints

- Follow `AGENTS.md`: focused failing test first, red then green; never touch the donor repo; preserve unrelated uncommitted work (`apps/node-agent/src/runtimes/attachments*.ts`, `apps/web/src/conversation/PromptForm.tsx`, `debug.log` are not yours: never stage them).
- Default-off: new settings `vault.enrich.enabled`, `vault.brief.enabled`, `dot.connector.enabled` all false. Nothing is exposed publicly, scheduled live or enabled by this plan.
- No metered APIs. Model work runs as Vesper turns through existing subscription runtimes, cheapest tier (Claude Haiku).
- Tests use temporary vaults and databases, never `C:\Users\mmush\OneDrive\MindVault`.
- Owner notes are never edited to hold enrichment; it lives in the database.
- Writing style rules from the user's CLAUDE.md apply to UI copy, prompts and docs (no em dashes etc).
- Commit and push to `origin/main` after each task passes its tests (standing permission). Never force-push.
- Run only the test files you touched plus `npx tsc -b` for the package; do not run whole suites.

## Review focus

1. A query with FTS syntax characters (`"`, `*`, `-`, `:`, `AND`) must not throw: search escapes terms.
2. Sensitive notes (`vault_items.sensitive = 1`) never appear in search, neighbours, brief input or the Dot connector.
3. A note edited after enrichment: stale enrichment (hash mismatch) is ignored in search and the note is re-offered for enrichment.
4. The connector with `dot.connector.enabled = false` answers 404 on every `/mcp` and OAuth route; an `agent` token cannot call `dot` tools; an expired or revoked token is refused.
5. Brief generation when the vault has no `agent/` folder or the brief file is missing: no crash, injection simply omits it.

---

### Task 1: Full-text index with enrichment

**Files:**
- Create: `apps/core/migrations/0026_vault_search.sql`
- Modify: `apps/core/src/vault/indexer.ts` (populate FTS when an item is indexed or removed)
- Test: `apps/core/src/vault/search.test.ts`

**Interfaces:**
- Produces tables:
  - `vault_enrichments (path TEXT, content_hash TEXT, summary TEXT NOT NULL, phrasings_json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (path, content_hash))`
  - `vault_fts` FTS5 virtual table: `item_id UNINDEXED, title, body, summary, phrasings`, tokenizer `porter unicode61`.
- Produces `refreshSearchRow(db, item: {id, path, content_hash}, body: string): void` in `apps/core/src/vault/search.ts`: replaces the item's FTS row, joining enrichment only when `content_hash` matches.

- [ ] Step 1: failing test `indexes note bodies for search`: index a temp vault note whose body says "five-hour allowance", assert a raw `vault_fts MATCH 'allowance'` returns its item id.
- [ ] Step 2: failing test `uses enrichment only for the current hash`: insert enrichment for an old hash with phrasing "rate limit", assert MATCH 'rate' finds nothing; insert for current hash, refresh, assert found.
- [ ] Step 3: run, see red. Step 4: migration + `refreshSearchRow` + indexer calls (also delete row on item removal). Step 5: green. Step 6: commit "Vault notes get a full-text index".

### Task 2: Search and neighbours

**Files:**
- Modify: `apps/core/src/vault/search.ts`
- Test: `apps/core/src/vault/search.test.ts`

**Interfaces:**
- `searchVault(db, query: string, options: { limit?: number /*8*/; nearEntityIds?: string[]; includeSensitive?: boolean }): VaultHit[]`
- `interface VaultHit { path: string; title: string; summary?: string; snippet: string; score: number }`
- `neighboursOf(db, path: string, options?: { limit?: number /*20*/; includeSensitive?: boolean }): VaultNeighbour[]`
- `interface VaultNeighbour { name: string; path?: string; direction: "out" | "in"; type: string; quote: string }` (quote from `vault_mentions.quote` for the edge, the sentence that makes the link).

- [ ] Steps (test first each): `finds a note by a word in its body`; `finds a note by an enrichment phrasing`; `escapes FTS syntax` (query `claude "usage" -limit*` does not throw); `hides sensitive notes`; `ranks notes linked to nearEntityIds higher` (two equal-text notes, one linked to the near entity, it comes first); `neighbours lists links both ways with the linking sentence`.
- Ranking: bm25 with column weights title 4, summary 3, phrasings 3, body 1; terms OR-joined as quoted prefix terms; a hit one edge from any `nearEntityIds` gets its score multiplied by 1.5.
- [ ] Commit "Vault search finds by body and phrasings and walks links".

### Task 3: Write-time enrichment

**Files:**
- Create: `apps/core/src/vault/enrich.ts`, `apps/core/src/vault/enrich.test.ts`
- Modify: where the promoter is scheduled/wired (follow `promoter.ts` and its caller), settings for `vault.enrich.enabled`.

**Interfaces:**
- `nextEnrichBatch(db, root, max = 20): Array<{ path; hash; text }>`: indexed, non-sensitive items with no enrichment for their current hash.
- `enrichPrompt(batch): string`: asks for JSON `[{ "path": string, "summary": string (one line, max 160 chars), "phrasings": string[] (3 to 8 other ways the owner might ask about it) }]`.
- `applyEnrichment(db, answer: string, batch): number`: validates with zod, ignores paths not in the batch or whose hash changed, upserts `vault_enrichments`, calls `refreshSearchRow`; returns rows written.
- `enrichNow(...)`: runs one Vesper turn in its own "Vault upkeep" thread on Claude Haiku, like `promoteNow`. Only when `vault.enrich.enabled` is true.
- [ ] Tests first: batch skips sensitive and already-enriched; `applyEnrichment` rejects malformed JSON without throwing, ignores foreign paths, writes valid rows; disabled setting means no turn.
- [ ] Commit "Notes get a summary and other phrasings when filed".

### Task 4: Promoter links captures; recall cut back

**Files:**
- Modify: `apps/core/src/vault/promoter.ts` (`promoterPrompt`), `apps/core/src/vault/recall.ts` (`recallNamedIn`)
- Test: existing `promoter.test.ts`, `recall.test.ts`

- [ ] Test: `promoterPrompt` tells the agent to link each capture into the person and project notes it concerns and to add the fact to that node's facts block.
- [ ] Test: `recallNamedIn("can you fix the claude usage reading")` returns nothing when no person or project note is named; `recallNamedIn("what does huda think")` still finds the person `kasha-huda-amer`; tag-only matches no longer recall.
- Change: keep only entities with a note whose `type` is `person` or `project`, matched by exact key/alias or (persons) a name part. Drop the tag branch.
- [ ] Commit "Recall only fires on named people and projects; promoter links captures".

### Task 5: Memory brief

**Files:**
- Create: `apps/core/src/vault/brief.ts`, `apps/core/src/vault/brief.test.ts`
- Modify: `apps/core/src/vault/writes.ts` (allow the core, not runtimes, to write `agent/memory-brief.md`), `apps/core/src/conversation/recall-context.ts` (inject), Vault page in `apps/web/src/pages/` (show Core with a Copy button).

**Interfaces:**
- `BRIEF_PATH = "agent/memory-brief.md"`
- `briefInput(db, root, now): string`: `agent/brain.md`, openings of every people/projects/reference note, non-sensitive inbox notes from the last 30 days; capped at 40k chars, newest first when cut.
- `briefPrompt(input): string`: asks for exactly `## Core` (max 300 words: who he is, key people, how to speak to him, what he is building) then `## Living` (max 500 words: active projects, recent decisions, in flight). Plain prose bullets, `[[links]]` kept, no em dashes.
- `applyBrief(deps, answer): { written: boolean; coreChanged: boolean }`: validates both headings and word caps, writes with frontmatter `generated_at`, `source: noctis`.
- `briefNow(...)`: one Vesper turn, at most every 6 hours, only when notes changed since `generated_at` and `vault.brief.enabled` is true.
- `readBrief(root): string | undefined` used by `recall-context.ts` to put the brief before recalled notes in every turn, under a line saying it is the owner's memory brief.
- `GET /vault/brief` returns `{ core, living, generatedAt }`; the Vault page shows Core with "Copy for ChatGPT" and marks it changed since last copy (localStorage hash).
- [ ] Tests first: missing file means no injection and no throw; answer missing `## Living` or over the cap is refused; `coreChanged` true only when Core text differs; disabled setting means no turn.
- [ ] Commit "Noctis writes a memory brief every agent reads".

### Task 6: One MCP endpoint, agent scope

**Files:**
- Create: `apps/core/src/mcp/server.ts`, `apps/core/src/mcp/tokens.ts`, tests beside them
- Modify: `apps/core/src/api/http.ts` (mount `/mcp`), runtime turn payload and `apps/node-agent/src/runtimes/claude.ts` / `codex.ts` (add the core's HTTP MCP server to the turn's MCP config with the per-turn bearer token)

**Interfaces:**
- `mintMcpToken(db, scope: "agent" | "dot", ttlMs: number, subject: string): string`; stored hashed (sha256) in a new table in migration `0027_mcp_tokens.sql` with `expires_at`, `revoked_at`.
- `verifyMcpToken(db, token): { scope; subject } | undefined`.
- `createNoctisMcp(deps, scope): McpServer` with Streamable HTTP transport (stateless). `agent` scope tools: `vault_search`, `vault_read` (reuse `readNoteFor`), `vault_neighbours`, all `readOnlyHint: true`.
- Per-turn token: 2 hour TTL, minted when a turn is dispatched, revoked when it settles.
- [ ] Tests first: no/invalid/expired/revoked token gets 401; agent token can call the three tools and gets results from a temp vault; tool list for agent scope has exactly those three.
- [ ] Commit "Agents search the vault through Noctis's MCP endpoint".

### Task 7: Dot scope and OAuth

**Files:**
- Modify: `apps/core/src/mcp/server.ts`, settings (`dot.connector.enabled`), Settings page (connector status, revoke Dot's tokens)
- Create: `apps/core/src/mcp/oauth.ts` + test

**Interfaces:**
- OAuth 2.1 authorization code with PKCE and dynamic client registration, built on the SDK's `server/auth` router and a provider backed by the database. The authorize step requires the owner signed in to Noctis (existing gate session) and shows one Approve page. Access token = `mintMcpToken(db, "dot", 30 days, clientId)`, refresh supported.
- When `dot.connector.enabled` is false every `/mcp` and OAuth route answers 404.
- `dot` scope tools (agent tools plus):
  - read-only: `noctis_status`, `list_threads`, `read_thread`, `list_tasks`, `list_reminders`, `list_approvals`
  - free writes (`readOnlyHint: false`, `destructiveHint: false`): `save_inbox_note` (reuse `captureToInbox`), `create_reminder`, `start_session { folderGrantId, providerId, prompt }`, `steer_session { threadId, message }` (reuse the conversation service; sessions run under the owner's normal rules)
  - confirmed (`destructiveHint: true`, description says the owner must confirm aloud): `propose_task`, `propose_vault_revision`, `answer_approval { approvalId, decision }` (only approvals raised by threads Dot started; recorded with actor `dot` and note "confirmed in ChatGPT")
  - never exposed: settings, deletes, spending, posting.
- [ ] Tests first: disabled means 404; dot token sees the full list and agent token does not; `answer_approval` refuses an approval from a thread Dot did not start; `start_session` creates a thread attributed to Dot.
- [ ] Commit "Dot gets its own Noctis connector, off until the owner turns it on".

### Task 8: Owner setup guide

**Files:**
- Create: `docs/operations/DOT-SETUP.md`

- Contents: enable settings; expose `/mcp` with Tailscale Funnel (exact command, marked as the owner's decision); add the connector in ChatGPT (URL, OAuth sign-in); OneDrive connector to `MindVault`; the `@` import line for `~/.claude/CLAUDE.md`; the line for `~/.codex/AGENTS.md`; Dot custom-instructions template (Core paste slot, how to search and follow links, save rules: one fact per note, `[[links]]`, literal ISO dates, handover-file rules for when Noctis is unreachable); how to check voice-call confirmation and the spoken-code fallback.
- [ ] Commit "Setup guide for Dot and the memory brief".
