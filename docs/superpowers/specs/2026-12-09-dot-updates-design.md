# Dot keeps the owner in the loop

Agreed with the owner on 2026-12-09. Approach: both pull and push, with a Settings option for what gets a push.

## Intent

On the road the owner talks to ChatGPT Dots (his Dot is named Jarvis), by voice call or chat. Dot should tell him
what is happening in Noctis without him asking every time: a session that needs a decision (with its options), an
approval waiting, a failure, a session finishing. Hourly polling is the wrong shape.

## Approaches considered

- **Push only (MCP Events).** Noctis emits events, ChatGPT wakes Dot through a signed webhook, Dot sends a ChatGPT
  notification. Cannot reach into a running call; the spec is a draft and Dots runs may start without the event's
  details.
- **Pull only.** A `noctis_updates` tool Dot calls at the start of a call and when asked. Works today; never alerts.
- **Both (chosen).** One owner-facing feed in Noctis. Pull reads it in any conversation; push announces the items
  that matter. Noctis owns the rules, so they are tuned in one place.

## Design

- **Feed.** A broker subscriber turns committed events into feed items: `{ id, kind, threadId?, title, body,
  options?, createdAt, resolvedAt? }`. Kinds:
  - `needs_you`: an approval or session question waiting for the owner (`authority` request events, including asks
    raised inside a turn), with the question and its options when the runtime gave them. Resolved when answered.
  - `failed`: a turn or scheduled task failed.
  - `finished`: a turn completed.
  - `task_done`: a scheduled task run completed.
  Sensitive vault content never goes into a feed item. Bodies are short (the push limit is a lock screen).
- **Pull.** Dot-scope tool `noctis_updates { since?: string }` returns unresolved `needs_you` items plus everything
  newer than `since` (or than this client's last read), newest first, capped at 20, and records the read cursor per
  OAuth client. Read-only annotation. The custom-instructions template tells Dot to call it at the start of every
  call and whenever the owner asks for updates, and to answer a `needs_you` item through `answer_approval` or
  `steer_session` within the limits already agreed.
- **Push (MCP Events).** The Dot MCP server advertises one event, `noctis.update`, with a filter argument `kinds`.
  `events/subscribe` stores the subscription (webhook URL, secret, kinds, client id); `events/unsubscribe` removes
  it. Deliveries follow the spec: callback URL verified by challenge first, payloads signed with Standard Webhooks,
  one event per request, 256 KiB cap, retries with backoff, never more than one in flight per subscription. The
  webhook host must be an OpenAI or ChatGPT host (no SSRF to arbitrary URLs). Disconnect in Settings deletes the
  client's subscriptions.
- **What gets a push.** Setting `dotPushKinds` (multi-select in Settings under ChatGPT Dot), default
  `needs_you`, `failed`, and `finished` only for threads Dot started. A feed item is pushed when its kind is in the
  setting and a subscription's own `kinds` filter allows it.
- Everything stays behind the existing `dotConnector` switch.

## Left to the builder

Table names, the exact event field mapping, retry schedule, payload shape inside the spec's envelope, how the
Settings multi-select looks (match the existing Settings page).

## To verify live (owner)

Whether a Dots run started by an event gets the payload (one third-party doc says it currently does not); if not,
the push still wakes Dot and Dot calls `noctis_updates` to read the detail, so the instructions say to do that.
