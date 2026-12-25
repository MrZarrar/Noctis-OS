import type { RuntimeTurnPayload } from "@noctis/contracts";

import type { ResolvedRoots } from "./Runtime.js";

/** A runtime process kept open for one thread between its turns. */
export interface LiveProcess {
  /** What the process was opened with. A turn that needs anything else reopens it. */
  readonly key: string;
  /** Opened with no tools, for text the core does not trust. Never shared with a tool turn. */
  readonly toolless?: boolean;
  /** The session the runtime reported, once it has. */
  sessionRef: string | undefined;
  readonly alive: boolean;
  close(): void | Promise<void>;
}

/** Long enough to cover reading a reply and typing the next one; short enough not to hoard memory. */
export const RUNTIME_IDLE_MS = 10 * 60_000;

/** Everything a process is opened with that a later turn could ask for differently. */
export function processKey(payload: RuntimeTurnPayload, roots: ResolvedRoots): string {
  return JSON.stringify([
    payload.model.model,
    payload.model.effort,
    roots.cwd,
    roots.writable,
    roots.readable,
    payload.toolless === true,
  ]);
}

export interface ProcessPool<P extends LiveProcess> {
  run<T>(
    threadId: string,
    want: { key: string; sessionRef: string | undefined; toolless?: boolean; signal?: AbortSignal },
    open: () => P,
    turn: (process: P) => Promise<T>,
  ): Promise<T>;
  closeAll(): Promise<void>;
}

/**
 * One live process per thread. A turn reuses it only when it is alive, was opened
 * the same way, and holds the session the core names; otherwise it is closed and
 * a new one is opened, which resumes `sessionRef` exactly as a cold turn would.
 * A thread's turns run one at a time, and a process idle for `idleMs` is closed.
 */
export function createProcessPool<P extends LiveProcess>(idleMs = RUNTIME_IDLE_MS): ProcessPool<P> {
  const live = new Map<string, P>();
  const timers = new Map<string, NodeJS.Timeout>();
  const queues = new Map<string, Promise<unknown>>();
  let closed = false;

  async function retire(threadId: string): Promise<void> {
    clearTimeout(timers.get(threadId));
    timers.delete(threadId);
    const current = live.get(threadId);
    await current?.close();
    if (live.get(threadId) === current) live.delete(threadId);
  }

  async function runNow<T>(
    threadId: string,
    want: { key: string; sessionRef: string | undefined; toolless?: boolean; signal?: AbortSignal },
    open: () => P,
    turn: (process: P) => Promise<T>,
  ): Promise<T> {
    if (closed) throw new Error("runtime process pool is closed");
    // Stopped while it waited behind the previous turn: never open or prompt for it.
    if (want.signal?.aborted === true) throw new Error("job was cancelled");
    clearTimeout(timers.get(threadId));
    timers.delete(threadId);

    let current = live.get(threadId);

    // A process the core names no session for is carrying context the core does not know about.
    if (
      current === undefined ||
      !current.alive ||
      current.key !== want.key ||
      want.sessionRef === undefined ||
      current.sessionRef !== want.sessionRef
    ) {
      await retire(threadId);
      if (closed) throw new Error("runtime process pool is closed");
      current = open();
      live.set(threadId, current);
    }

    // Whatever the key says, a toolless turn never runs on a process with tools, nor the reverse.
    if ((current.toolless === true) !== (want.toolless === true)) {
      await retire(threadId);
      throw new Error("a toolless turn and a tool turn cannot share a runtime process");
    }

    try {
      return await turn(current);
    } finally {
      if (live.get(threadId) === current) {
        if (current.alive) {
          const timer = setTimeout(() => {
            void retire(threadId);
          }, idleMs);

          timer.unref();
          timers.set(threadId, timer);
        } else {
          await current.close();
          live.delete(threadId);
        }
      }
    }
  }

  return {
    run(threadId, want, open, turn) {
      const prior = queues.get(threadId) ?? Promise.resolve();
      const next = prior.then(
        () => runNow(threadId, want, open, turn),
        () => runNow(threadId, want, open, turn),
      );
      const forget = (): void => {
        if (queues.get(threadId) === next) {
          queues.delete(threadId);
        }
      };

      queues.set(threadId, next);
      next.then(forget, forget);

      return next;
    },
    async closeAll() {
      closed = true;
      await Promise.all([...live.keys()].map(retire));
    },
  };
}
