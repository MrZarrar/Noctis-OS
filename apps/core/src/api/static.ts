import { readFile, realpath, stat } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { CORE_PATH_PATTERN } from "@noctis/contracts";

/**
 * Serving the built page from the core, for the one deployment where it has to
 * be: `tailscale serve` maps the whole tailnet hostname to a single port, so a
 * phone opening that URL reaches the core and nothing else. Serving the page
 * from a second origin is not an alternative — ADR-0028's session cookie is
 * `SameSite=Strict`, and a page on another origin would never get it attached.
 *
 * Unauthenticated on purpose: these bytes are the login screen and the code
 * that draws it, they carry no user data, and the tailnet is the boundary. A
 * page that could not load before it had a session could never obtain one.
 */

/**
 * Static is consulted only for paths outside the API's first-segment set, which
 * is what makes it a last resort by path rather than by position — it has to
 * run before the credential gate, since the login screen loads before there is
 * a session to check.
 *
 * The set itself lives in `@noctis/contracts` (`api.ts`), because
 * `apps/web/vite.config.ts` needs the same one for its dev proxy and the two
 * hand-maintained copies had already drifted apart — that one omitted `node`
 * and `session`, which silently disabled session resume behind `vite dev`. Its
 * remaining ceilings are recorded there; the client-route collision asserted as
 * current behaviour is in `apps/web/e2e/tokenless.test.mjs`.
 */
export function isApiPath(pathname: string): boolean {
  return CORE_PATH_PATTERN.test(pathname);
}

/**
 * A conservative allowlist. Anything not named here is `application/octet-stream`
 * rather than a guess: a wrong type on a script or a document is how a stored
 * file becomes executable content in someone's browser.
 */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

export function contentTypeFor(pathname: string): string {
  return CONTENT_TYPES[extname(pathname).toLowerCase()] ?? "application/octet-stream";
}

/** True when `candidate` is `root` itself or beneath it, decided lexically. */
function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);

  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * The path a request names, or `undefined` when it names nothing inside the
 * root. The check is on the *resolved* path, never on the spelling: `..`,
 * `%2e%2e`, a doubled slash and an absolute path all normalise to something
 * `isInside` can answer, while a string filter has to anticipate each of them.
 */
function candidateFor(root: string, pathname: string): string | undefined {
  let decoded: string;

  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // A malformed escape is not a path any built page emits.
    return undefined;
  }

  if (decoded.includes("\0")) {
    return undefined;
  }

  const candidate = resolve(root, `.${decoded.startsWith("/") ? "" : "/"}${decoded}`);

  return isInside(root, candidate) ? candidate : undefined;
}

/**
 * Reads a file, or `undefined` for anything that is not one inside the root.
 *
 * `realpath` is what makes the symlink case safe: the lexical check above
 * cannot see that `/escape/secret.txt` leaves the root, because every segment
 * of it is innocent until the link is followed.
 */
async function readWithin(root: string, candidate: string): Promise<Buffer | undefined> {
  try {
    const real = await realpath(candidate);

    if (!isInside(await realpath(root), real)) {
      return undefined;
    }

    if (!(await stat(real)).isFile()) {
      return undefined;
    }

    // ponytail: the whole file into memory, because a built workbench is a few
    // hundred kilobytes. Upgrade to `createReadStream().pipe(res)` if anything
    // large — a video, a model — ever lands in the web root.
    return await readFile(real);
  } catch {
    return undefined;
  }
}

/**
 * A path with no extension on its last segment is a client route. A path with
 * one named a file, and if that file is gone it must 404: answering
 * `/assets/app.js` with index.html would serve HTML as JavaScript, which breaks
 * module loading in a way that reads as a syntax error in nobody's source.
 *
 * A trailing slash names a directory, not a route, so a directory with no
 * index.html is a 404 rather than the app shell under a misleading URL.
 */
function looksLikeRoute(pathname: string): boolean {
  return extname(pathname) === "" && !pathname.endsWith("/");
}

/**
 * Vite writes a content hash into every `/assets/` filename, so the URL changes
 * whenever the bytes do and the old one can be cached forever. Everything else
 * — index.html above all — must be revalidated, or a deploy leaves a phone on
 * the previous build pointing at asset URLs that no longer exist.
 */
function cacheControlFor(pathname: string): string {
  return pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache";
}

/**
 * What the front door is allowed to be, said once for every answer this module
 * gives — the 200, the SPA fallback, and the 404 alike, because they all go
 * through `respond`.
 *
 * `frame-ancestors 'none'` is the one that closes a real hole. The origin gate
 * in `http.ts` cannot help here: a top-level navigation and a cross-site
 * `<iframe>` both send no `Origin`, so `isOriginAllowed` returns true and any
 * page anywhere could frame this one. `SameSite=Strict` means the framed page
 * shows the login form rather than a live session — which makes it clickjacking
 * of a password field, and that field takes the credential owning two PCs.
 *
 * `default-src 'self'` covers scripts, styles, fonts, images, `fetch`, the
 * `EventSource` and the service worker, all of which this page loads from its
 * own origin and nowhere else. There is deliberately no `'unsafe-inline'`: the
 * app's inline styles are React `style` props, which are CSSOM writes and
 * outside CSP's reach, and the one hand-written `<style>` block in index.html
 * was moved into a bundled stylesheet so the policy did not have to be widened
 * to keep it. Adding a font CDN, an inline script, or an analytics endpoint
 * means changing this line first, which is the point.
 *
 * Images are `'self'` plus `blob:`, and only because the composer previews a
 * screenshot the owner just pasted or dropped: the page makes that URL itself
 * from bytes already in the browser, so it names no origin and loads nothing
 * from anywhere else.
 */
const BASE_POLICY =
  "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'";
const CONTENT_SECURITY_POLICY = `${BASE_POLICY}; img-src 'self' blob:; media-src 'self' blob:`;

/**
 * The policy above, widened for the embedded remote desktop (ADR-0035) when —
 * and only when — the core has Gateways configured, and only to those origins.
 *
 * Each widening is the IronRDP element's, measured (remote-access.md §9.1): its
 * WASM is an inlined `data:` URL it `fetch()`es and compiles, it injects its
 * own `<style>` and `style` attributes, its cursors are `data:` images, and
 * its one socket is the Gateway's `wss:`. No `'unsafe-eval'`, and no inline
 * script. The same four widenings as the desktop shell's `tauri.conf.json`.
 *
 * `videoEditorOrigin` widens separately, the same way and for the same reason:
 * `default-src 'self'` is what `frame-src` falls back to with no directive of
 * its own, so an `<iframe>` pointing at the video editor's own `host:port` is
 * blocked until that one origin is named. Once the directive is present it
 * replaces that fallback entirely rather than adding to it, so `'self'` is
 * named explicitly alongside it — otherwise this would also block the
 * same-origin `<iframe>` the visual-panel surface already ships
 * (`/visuals/content`). Nothing wider than `'self'` plus that one origin, and
 * nothing else about the policy changes for it.
 */
export function pageSecurityPolicy(
  gatewayOrigins: readonly string[],
  videoEditorOrigin?: string,
  glance = false,
): string {
  let base =
    gatewayOrigins.length === 0
      ? CONTENT_SECURITY_POLICY
      : `${BASE_POLICY}; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' data: ${gatewayOrigins.join(" ")}`;

  // Only the Glance document can reach the optional local playback bridge.
  if (glance) {
    base +=
      gatewayOrigins.length === 0
        ? "; connect-src 'self' ws://127.0.0.1:47637"
        : " ws://127.0.0.1:47637";
  }
  return videoEditorOrigin === undefined ? base : `${base}; frame-src 'self' ${videoEditorOrigin}`;
}

function respond(
  res: ServerResponse,
  status: number,
  contentType: string,
  cacheControl: string,
  body: Buffer,
  policy: string = CONTENT_SECURITY_POLICY,
): void {
  res.writeHead(status, {
    "content-type": contentType,
    "content-length": String(body.byteLength),
    "cache-control": cacheControl,
    // The same header every JSON response sets (`send` in `http.ts`). This is
    // the origin that holds the session cookie, so a browser talked into
    // treating one of these bodies as a script is a same-origin script.
    "x-content-type-options": "nosniff",
    "content-security-policy": policy,
    // For a browser too old to read `frame-ancestors`. Saying both is the whole
    // cost of covering it.
    "x-frame-options": "DENY",
    // The URL of a tailnet-private core is not a thing to hand to whatever the
    // page links out to, and a session path could carry a cursor.
    "referrer-policy": "no-referrer",
  });
  res.end(body);
}

/**
 * Answers a GET for the built page. Always answers something: this is the last
 * handler in the chain, and every refusal is a 404 — a 403 for a path outside
 * the root would confirm the root's shape to whoever probed for it.
 */
export async function serveStatic(
  root: string,
  pathname: string,
  res: ServerResponse,
  policy: string = CONTENT_SECURITY_POLICY,
): Promise<void> {
  const candidate = candidateFor(root, pathname);

  if (candidate === undefined) {
    // Outside the root. No SPA fallback here: laundering an escape attempt into
    // a 200 with the app shell would hide the attempt from every log that looks
    // at status codes.
    notFound(res, policy);
    return;
  }

  const target = pathname.endsWith("/") ? join(candidate, "index.html") : candidate;
  const file = await readWithin(root, target);

  // ponytail: `no-cache` with no `etag` or `last-modified` means a revalidation
  // is a full re-download, so index.html costs its whole size on every load.
  // Upgrade by hashing the buffer into an `etag` and answering 304 to a
  // matching `if-none-match`; the body is already in memory when that is
  // decided. The hashed assets, which are the bulk of the bytes, are already
  // never re-fetched.
  if (file !== undefined) {
    respond(res, 200, contentTypeFor(target), cacheControlFor(pathname), file, policy);
    return;
  }

  if (looksLikeRoute(pathname)) {
    const index = await readWithin(root, join(root, "index.html"));

    if (index !== undefined) {
      respond(res, 200, "text/html; charset=utf-8", "no-cache", index, policy);
      return;
    }
  }

  notFound(res, policy);
}

function notFound(res: ServerResponse, policy: string): void {
  respond(res, 404, "text/plain; charset=utf-8", "no-store", Buffer.from("not found"), policy);
}
