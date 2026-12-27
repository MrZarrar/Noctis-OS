# Immediate steering handoff

Worktree `C:/Users/mmush/Documents/Jarvis/Noctis-OS-immediate-steering`. Base `7666e89`.

- Claude now sends human follow-ups with `priority: "now"` and tracks SDK receipts. Threads and Presence target the active job and show delivery status. Stop and send validates the replacement before cancelling the original job, then waits for the stopped runtime's session reference when available.
- The feature is WIP. The latest build fails on `PromptFormProps.current.rootGrantId` in Threads and Presence under `exactOptionalPropertyTypes`. The browser case received the steer and showed its receipt, then timed out waiting for the next turn's approval. The test sends the second prompt as soon as the steer reply appears, before the first turn is known to have finished.
- Earlier build passed. Focused run had 721 passes and one migration version assertion failure. The assertion was updated from 36 to 37 and the new columns were added to the check. The latest build failure prevented the rerun. No live Claude or Astra launch was tested.

Next step: normalize the active turn when passing `current` to `PromptForm`, or widen `current.rootGrantId` to `string | undefined`. In `chat.test.mjs`, wait for the steered turn to complete before sending the next prompt. Then run `npm.cmd run build`, the focused Vitest suites for conversation, node runtimes, migration and composer, and `node --test --test-name-pattern "steers from Send" apps/web/e2e/chat.test.mjs`. The browser test required execution outside the Windows sandbox because the fake node's pairing call to `os.userInfo()` failed inside it.
