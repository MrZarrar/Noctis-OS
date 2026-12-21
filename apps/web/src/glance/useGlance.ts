import { useEffect, useState } from "react";

import type { CoreTransport, Subscription } from "../transport/CoreTransport.js";
import type { GlanceSnapshot } from "./model.js";
import { createSnapshotReader } from "./snapshot.js";

/** A good snapshot is re-read this often even when no event arrives: the reconcile. */
const REFRESH_MS = 15_000;
/** While reads fail, they are retried this often. */
const RETRY_MS = 3_000;
/** Events arriving together become one read. */
const SETTLE_MS = 250;

const relevant = (type: string): boolean =>
  type.startsWith("identity.turn") ||
  type.startsWith("identity.thread") ||
  type.startsWith("authority.") ||
  type.startsWith("bridge.");

interface GlanceState {
  snapshot?: GlanceSnapshot;
  lastOk?: number;
  failing: boolean;
}

/**
 * One snapshot, then the live stream from where it ended. Every relevant event
 * and a timer re-read the snapshot, so whatever the stream missed while it was
 * down (a turn that finished, an approval someone decided on the phone) is
 * reconciled by the next read rather than patched in by hand.
 */
export function useGlance(transport: CoreTransport | undefined): GlanceState & { now: number } {
  const [state, setState] = useState<GlanceState>({ failing: false });
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const tick = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(tick);
    };
  }, []);

  useEffect(() => {
    if (transport === undefined) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let subscription: Promise<Subscription> | undefined;
    let reading = false;
    let readAgain = false;
    const readSnapshot = createSnapshotReader(transport);

    const subscribe = (afterSequence: number): void => {
      subscription = transport
        .subscribe({
          afterSequence,
          onEvent: (event) => {
            if (!relevant(event.type)) return;
            clearTimeout(settle);
            settle = setTimeout(() => void refresh(), SETTLE_MS);
          },
          onError: () => {
            if (!live) return;
            setState((current) => ({ ...current, failing: true }));
            void refresh();
          },
          // The core's ledger is behind this cursor (a restored database): start over from its head.
          onGap: () => {
            void subscription?.then((open) => {
              open.close();
            });
            subscription = undefined;
            void refresh();
          },
        })
        .catch(() => {
          subscription = undefined;
          return { close: () => undefined };
        });
    };

    const refresh = async (): Promise<void> => {
      if (reading) {
        readAgain = true;
        return;
      }
      reading = true;
      clearTimeout(timer);
      let ok = false;
      try {
        const { snapshot, latestSequence } = await readSnapshot(Date.now());
        if (!live) return;
        ok = true;
        setState({ snapshot, lastOk: Date.now(), failing: false });
        if (subscription === undefined) subscribe(latestSequence);
      } catch {
        if (live) setState((current) => ({ ...current, failing: true }));
      } finally {
        reading = false;
        if (live) {
          if (readAgain) {
            readAgain = false;
            void refresh();
          } else {
            timer = setTimeout(() => void refresh(), ok ? REFRESH_MS : RETRY_MS);
          }
        }
      }
    };

    // Shown again after being hidden, or back on the network: read now, not at the next tick.
    const wake = (): void => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    void refresh();

    return () => {
      live = false;
      clearTimeout(timer);
      clearTimeout(settle);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
      void subscription?.then((open) => {
        open.close();
      });
    };
  }, [transport]);

  return { ...state, now };
}
