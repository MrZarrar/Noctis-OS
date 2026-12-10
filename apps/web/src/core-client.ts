import {
  BusinessInfoSchema,
  type BusinessInfo,
  type SetBusinessTagCommand,
} from "@noctis/contracts";
import type { CoreResponse, CoreTransport } from "./transport/CoreTransport.js";
import { BrowserTransport } from "./transport/BrowserTransport.js";
import { SessionTransport } from "./transport/SessionTransport.js";
import { tauriTransportFromGlobal } from "./transport/TauriTransport.js";

/**
 * The core's origin.
 *
 * The page's own origin by default, which is the deployed shape: the core
 * serves the built page (`NOCTIS_WEB_ROOT`), so the page and the core are one
 * origin — the only arrangement in which ADR-0028's `SameSite=Strict` session
 * cookie is ever sent. `VITE_CORE_URL` overrides it for a dev build, where Vite
 * serves the page and proxies the core.
 */
export function coreBaseUrl(): string {
  return (import.meta.env.VITE_CORE_URL as string | undefined) ?? window.location.origin;
}

/**
 * LARP mode's transport, installed at boot when the toggle is on (see
 * `larp/install.ts`). While it is set, nothing below talks to the core.
 */
let larp: CoreTransport | undefined;
let editor: CoreTransport | undefined;

/** The standalone Editor hosts this same frontend behind its authenticated local relay. */
export function installEditorTransport(transport: CoreTransport | undefined): void {
  editor = transport;
}

export function installLarpTransport(transport: CoreTransport | undefined): void {
  larp = transport;
}

/** True when there is no Tauri bridge and no build-time token: this page must log in. */
export function needsLogin(): boolean {
  const token = import.meta.env.VITE_CORE_TOKEN as string | undefined;

  return (
    larp === undefined &&
    editor === undefined &&
    tauriTransportFromGlobal() === undefined &&
    (token === undefined || token === "")
  );
}

/**
 * The packaged shell is the only supported production path for a desktop —
 * Rust holds the core token there (Section 9.2). A `vite dev` build that was
 * handed a token keeps `BrowserTransport`, so the local iteration loop is
 * unchanged.
 *
 * Everything else is a page served over Tailscale with no token at all. It logs
 * in once, holds the CSRF value in memory, and gets the session realm — which
 * is the only realm an `EventSource` can authenticate, since it cannot carry an
 * `Authorization` header.
 *
 * `undefined` means "this page cannot reach the core", which is also what a
 * tokenless page says before it has logged in. Every caller already handles it.
 */
export function resolveCoreTransport(csrf?: string): CoreTransport | undefined {
  if (editor !== undefined) return editor;
  if (larp !== undefined) {
    return larp;
  }

  const tauri = tauriTransportFromGlobal();

  if (tauri !== undefined) {
    return tauri;
  }

  const token = import.meta.env.VITE_CORE_TOKEN as string | undefined;

  if (token !== undefined && token !== "") {
    return new BrowserTransport({ baseUrl: coreBaseUrl(), token });
  }

  return csrf === undefined ? undefined : new SessionTransport({ baseUrl: coreBaseUrl(), csrf });
}

export async function getBusiness(transport: CoreTransport): Promise<BusinessInfo | undefined> {
  const response = await transport.request("GET", "/business");
  return response.status === 200 ? BusinessInfoSchema.safeParse(response.body).data : undefined;
}

export function setBusinessTag(
  transport: CoreTransport,
  path: string,
  on: boolean,
): Promise<CoreResponse> {
  const command: SetBusinessTagCommand = {
    idempotencyKey: crypto.randomUUID(),
    paths: [path],
    on,
    apply: true,
  };
  return transport.request("POST", "/commands/vault.set_business_tag", command);
}

export function productivityListPath(
  list: "reminders" | "notes" | "tasks",
  businessMode: boolean,
): string {
  return `/${list}${businessMode && list !== "tasks" ? "?scope=business" : ""}`;
}

async function sendProductivityCommand(
  transport: CoreTransport | undefined,
  name: string,
  payload: object,
): Promise<void> {
  if (!transport) throw new Error("Connect to the core to save changes.");
  const result = await transport.request("POST", `/commands/${name}`, {
    idempotencyKey: crypto.randomUUID(),
    ...payload,
  });
  if (result.status !== 200) {
    const body = result.body as { message?: string; error?: string } | null;
    throw new Error(
      body?.message ?? body?.error ?? "The change was refused. Refresh and try again.",
    );
  }
}

export function productivityCommand(
  transport: CoreTransport | undefined,
  name: string,
  payload: object,
  businessMode = false,
): Promise<void> {
  const normalized = { ...payload } as Record<string, unknown>;
  const entity = name.split(".")[0];
  if ("id" in normalized) {
    normalized[`${entity}Id`] = normalized.id;
    delete normalized.id;
  }
  if (name === "note.update" || name === "reminder.update" || name === "task.update")
    delete normalized.identityId;
  if (businessMode && (name === "note.create" || name === "reminder.create"))
    normalized.business = true;
  return sendProductivityCommand(transport, name, normalized);
}

export function setBusiness(
  transport: CoreTransport | undefined,
  payload: { entity: "reminder" | "note"; id: string; expectedRevision: number; business: boolean },
): Promise<void> {
  return sendProductivityCommand(transport, "productivity.set_business", payload);
}
