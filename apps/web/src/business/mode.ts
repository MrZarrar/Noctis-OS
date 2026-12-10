import type { BusinessInfo } from "@noctis/contracts";
import type { RailItem as Page } from "@noctis/ui";
import { BUSINESS_ITEMS } from "@noctis/ui";
import { useEffect, useState } from "react";
import { getBusiness } from "../core-client.js";
import type { CoreTransport } from "../transport/CoreTransport.js";

const KEY = "noctis.businessMode";
const PERSONAL_PAGES: readonly Page[] = ["Health", "Lights", "Thought Palace"];
const BUSINESS_PAGES: readonly Page[] = BUSINESS_ITEMS;

function prefersBusinessMode(storage?: Pick<Storage, "getItem">): boolean {
  try {
    return (storage ?? globalThis.localStorage)?.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function businessModeEnabled(
  business: BusinessInfo | undefined,
  storage?: Pick<Storage, "getItem">,
): boolean {
  return business !== undefined && prefersBusinessMode(storage);
}

export function storeBusinessMode(
  on: boolean,
  storage?: Pick<Storage, "setItem" | "removeItem">,
): void {
  try {
    const deviceStorage = storage ?? globalThis.localStorage;
    if (on) deviceStorage?.setItem(KEY, "1");
    else deviceStorage?.removeItem(KEY);
  } catch {
    // Keep the in-memory choice when device storage is unavailable.
  }
}

export function pagesFor<T extends Page>(on: boolean, pages: readonly T[]): T[] {
  return pages.filter((page) => !(on ? PERSONAL_PAGES : BUSINESS_PAGES).includes(page));
}

export function pageFor(on: boolean, requested?: Page): Page {
  const page = requested === undefined ? undefined : pagesFor(on, [requested])[0];
  return page ?? (on ? "Home" : "Presence");
}

export function themeVars({ colors }: BusinessInfo["brand"]): Record<string, string> {
  return {
    "--noctis-background": colors.background,
    "--noctis-surface": colors.surface,
    "--noctis-text": colors.text,
    "--noctis-accent": colors.accent,
  };
}

export function useBusinessMode(transport?: CoreTransport): {
  business: BusinessInfo | undefined;
  on: boolean;
  restoring: boolean;
  setOn: (on: boolean) => void;
} {
  const [loaded, setLoaded] = useState<{
    transport: CoreTransport;
    business: BusinessInfo | undefined;
    on: boolean;
  }>();
  const current = loaded?.transport === transport ? loaded : undefined;
  const business = current?.business;
  const on = current?.on ?? false;

  useEffect(() => {
    if (!transport) return;
    let cancelled = false;
    const resolve = (business: BusinessInfo | undefined) => {
      if (!cancelled) setLoaded({ transport, business, on: businessModeEnabled(business) });
    };
    void getBusiness(transport)
      .then(resolve)
      .catch(() => resolve(undefined));
    return () => {
      cancelled = true;
    };
  }, [transport]);

  useEffect(() => {
    if (!business || !on) return;
    const root = document.documentElement;
    const vars = Object.entries(themeVars(business.brand));
    for (const [key, value] of vars) root.style.setProperty(key, value);
    return () => {
      for (const [key] of vars) root.style.removeProperty(key);
    };
  }, [business, on]);

  return {
    business,
    on,
    restoring: transport !== undefined && current === undefined && prefersBusinessMode(),
    setOn: (on) => {
      if (!current?.business) return;
      storeBusinessMode(on);
      setLoaded({ ...current, on });
    },
  };
}
