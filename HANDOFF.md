# Immediate steering handoff

Worktree `C:/Users/mmush/Documents/Jarvis/Noctis-OS-immediate-steering`, branch `wip/immediate-steering`, base `7666e89`.

Claude follow-ups use immediate human input and show a receipt in Threads and Presence. Stop and send validates the replacement before cancelling the previous turn and resumes its provider session when the node reports it. A missed receipt is visible, and a late browser response cannot overwrite a newer receipt.

## Verification

- Node 22.23.2 build passed. The 15 focused Vitest suites passed all 792 tests. Claude's 62 tests passed again after the test-only lint fix.
- The isolated browser checks passed for Send, Stop and send, and the existing Stop flow. They used a fake node. The live Claude and Astra workflow remains unverified.
- Prettier passed for all changed source files. ESLint still flags the existing `require-await` violation in the Codex usage-limit fixture, present at the base commit.

## Rollout

The change is local. When rollout is approved, update the core before the node agent because the agent can return an extended delivery receipt. Then verify a live Claude session receives a correction and can hand work to Astra while the earlier tool is still running.
