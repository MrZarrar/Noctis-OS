import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import {
  ArchivePalaceCommandSchema,
  MAX_ORIGINAL_BYTES,
  PalaceListQuerySchema,
  PalaceReceiptSchema,
  SavePalaceCommandSchema,
  UuidSchema,
} from "@noctis/contracts";
import type {
  ArchivePalaceCommand,
  PalaceEntry,
  PalaceOriginal,
  PalaceListQuery,
  PalaceReceipt,
  SavePalaceCommand,
} from "@noctis/contracts";
import { conflict, PalaceFormatError } from "@noctis/domain";
import { ok, pagePalaceEntries, parsePalaceEntry, serializePalaceEntry } from "@noctis/domain";
import type { ParsedPalaceEntry, Result } from "@noctis/domain";
import type { CommandContext, Kernel } from "../kernel.js";
import { runCommand } from "../kernel.js";
import { indexVault } from "../vault/indexer.js";
import { isUnlocked } from "../vault/passcode.js";
import type { VaultRoot } from "../vault/root.js";
import { isInsideRoot } from "../vault/root.js";
import {
  hashOf,
  resolveWritePath,
  VaultConflict,
  VaultWriteRefused,
  writeNoteAtomically,
} from "../vault/writes.js";

export interface PalaceDeps {
  kernel: Kernel;
  root: VaultRoot | undefined;
  env: Readonly<Record<string, string | undefined>>;
  principal: string;
}
export class PalaceUnavailable extends Error {}
const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "ENOENT";
const pathFor = (id: string): string => `palace/entries/${UuidSchema.parse(id)}.md`;
function rootFor(deps: PalaceDeps): VaultRoot {
  if (deps.root === undefined) throw new PalaceUnavailable("Vault is not configured");
  return deps.root;
}
function unlocked(deps: PalaceDeps): boolean {
  return isUnlocked(deps.kernel.db, deps.kernel.clock.now(), deps.principal);
}

function guardedPath(root: VaultRoot, path: string): string {
  const absolute = resolveWritePath(root, path);
  let cursor = root.path;
  for (const segment of path.split("/")) {
    cursor = join(cursor, segment);
    try {
      if (lstatSync(cursor).isSymbolicLink() || !isInsideRoot(root.path, realpathSync(cursor)))
        throw new VaultWriteRefused("Palace paths cannot follow links outside their entry folder");
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }
  return absolute;
}

function documentFor(deps: PalaceDeps, id: string): ParsedPalaceEntry | undefined {
  const absolute = guardedPath(rootFor(deps), pathFor(id));
  let bytes: Buffer;
  try {
    if (lstatSync(absolute).size > 2_000_000)
      throw new PalaceUnavailable("Palace entry is too large");
    bytes = readFileSync(absolute);
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
  const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  return parsePalaceEntry(raw, id, hashOf(bytes));
}

export function readPalaceEntry(deps: PalaceDeps, id: string): PalaceEntry | undefined {
  const parsed = documentFor(deps, id);
  return parsed === undefined || (parsed.entry.sensitive && !unlocked(deps))
    ? undefined
    : parsed.entry;
}

const suffix = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
};
function originalPath(id: string, file: PalaceOriginal) {
  return `palace/originals/${UuidSchema.parse(id)}/${file.hash}.${suffix[file.type]}`;
}

function matches(file: PalaceOriginal, bytes: Buffer) {
  if (hashOf(bytes) !== file.hash) return false;
  switch (file.type) {
    case "video/mp4":
      return (
        bytes.length >= 16 &&
        bytes.readUInt32BE(0) >= 16 &&
        bytes.readUInt32BE(0) <= bytes.length &&
        bytes.subarray(4, 8).toString("ascii") === "ftyp" &&
        /^(isom|iso[2-9]|mp4[12]|avc1|M4V )$/.test(bytes.subarray(8, 12).toString("latin1"))
      );
    case "application/pdf":
      return bytes.subarray(0, 5).toString() === "%PDF-";
    case "image/png":
      return bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
    case "image/jpeg":
      return bytes.subarray(0, 3).toString("hex") === "ffd8ff";
    case "image/webp":
      return (
        bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP"
      );
  }
}

function existingOriginal(root: VaultRoot, path: string, file: PalaceOriginal) {
  const absolute = guardedPath(root, path);
  try {
    const stat = lstatSync(absolute);
    if (!stat.isFile() || stat.size > MAX_ORIGINAL_BYTES)
      throw new PalaceFormatError("Invalid original");
    const bytes = readFileSync(absolute);
    if (!matches(file, bytes)) throw new PalaceFormatError("Original changed on disk");
    return bytes;
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
}

export function readOriginal(deps: PalaceDeps, id: string, hash: string) {
  const file = readPalaceEntry(deps, id)?.originals?.find((item) => item.hash === hash);
  if (!file) return undefined;
  const bytes = existingOriginal(rootFor(deps), originalPath(id, file), file);
  return bytes && { data: bytes.toString("base64") };
}

// Immutable files are written first. A retry can reuse them after an interrupted note save.
function storeOriginals(
  deps: PalaceDeps,
  command: SavePalaceCommand,
  previous: PalaceEntry | undefined,
) {
  const uploads = command.uploads ?? [];
  const files = command.contents.originals ?? [];
  const root = rootFor(deps);
  if (
    new Set(files.map((f) => f.hash)).size !== files.length ||
    uploads.some((upload) => !files.some((f) => f.hash === upload.hash)) ||
    uploads.reduce((sum, u) => sum + u.data.length, 0) > (MAX_ORIGINAL_BYTES * 4) / 3 + 24
  )
    throw new PalaceFormatError("Invalid original set");
  const writes = [];
  for (const file of files) {
    const upload = uploads.find((u) => u.hash === file.hash);
    if (
      !upload &&
      previous?.originals?.some((old) => old.hash === file.hash && old.type === file.type)
    )
      continue;
    if (!upload) throw new PalaceFormatError("Missing original");
    const path = originalPath(command.entryId, file);
    const contents = Buffer.from(upload.data, "base64");
    if (!matches(file, contents)) throw new PalaceFormatError("Invalid original");
    if (!existingOriginal(root, path, file)) writes.push({ path, contents });
  }
  for (const write of writes) writeNoteAtomically({ root, env: deps.env }, write);
}

export function listPalaceEntries(deps: PalaceDeps, input: PalaceListQuery) {
  const options = PalaceListQuerySchema.parse(input);
  const root = rootFor(deps);
  const directory = guardedPath(root, "palace/entries");
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch (error) {
    if (missing(error)) return { entries: [] };
    throw error;
  }
  const includeSensitive = unlocked(deps);
  const entries: PalaceEntry[] = [];
  for (const name of names) {
    if (!name.endsWith(".md") || !UuidSchema.safeParse(name.slice(0, -3)).success) continue;
    try {
      const parsed = documentFor(deps, name.slice(0, -3));
      if (parsed !== undefined && (!parsed.entry.sensitive || includeSensitive))
        entries.push(parsed.entry);
    } catch {
      deps.kernel.logger.log("warn", "A palace entry could not be read");
    }
  }
  return pagePalaceEntries(entries, options);
}

function refreshIndex(
  deps: PalaceDeps,
  context: CommandContext,
  receipt: PalaceReceipt,
): PalaceReceipt {
  try {
    const indexed = indexVault(
      deps.kernel,
      context,
      rootFor(deps),
      `palace-index-${deps.kernel.ids.nextId()}`,
    );
    return { ...receipt, indexStatus: indexed.ok ? "current" : "pending" };
  } catch {
    deps.kernel.logger.log("warn", "Palace file saved; Vault indexing remains pending");
    return { ...receipt, indexStatus: "pending" };
  }
}

function mutate(
  deps: PalaceDeps,
  context: CommandContext,
  name: "save" | "archive" | "restore",
  command: SavePalaceCommand | ArchivePalaceCommand,
): Result<PalaceReceipt> {
  const current = documentFor(deps, command.entryId);
  if (
    (current?.entry.sensitive || ("contents" in command && command.contents.sensitive)) &&
    !unlocked(deps)
  )
    return conflict({ kind: "not_found", entity: "palace_entry", id: command.entryId });
  const scope = `palace.${name}`;
  const requestHash = hashOf(JSON.stringify(command));
  const previous = deps.kernel.db
    .prepare(
      `SELECT e.payload_json FROM idempotency_keys k JOIN orchestration_events e ON e.stream_id = k.result_id
     WHERE k.scope = ? AND k.key = ? AND e.type = 'palace.saved.v1' LIMIT 1`,
    )
    .get(scope, command.idempotencyKey) as { payload_json: string } | undefined;
  if (previous !== undefined) {
    const payload = JSON.parse(previous.payload_json) as { requestHash: string; receipt: unknown };
    if (payload.requestHash !== requestHash)
      return conflict({ kind: "idempotent_replay", key: command.idempotencyKey, existingId: "" });
    return ok(refreshIndex(deps, context, PalaceReceiptSchema.parse(payload.receipt)));
  }
  const path = pathFor(command.entryId);
  if (current?.entry.contentHash !== command.expectedHash)
    throw new VaultConflict(path, command.expectedHash, current?.entry.contentHash);
  if (name !== "save" && current === undefined)
    return conflict({ kind: "not_found", entity: "palace_entry", id: command.entryId });
  const now = new Date(deps.kernel.clock.now()).toISOString();
  const contents =
    "contents" in command ? command.contents : { ...current!.entry, archived: name === "archive" };
  const entry: PalaceEntry = {
    ...contents,
    id: command.entryId,
    createdAt: current?.entry.createdAt ?? now,
    updatedAt: now,
    contentHash: current?.entry.contentHash ?? "0".repeat(64),
  };
  const serialized = serializePalaceEntry(entry, current);
  const root = rootFor(deps);
  const receiptId = deps.kernel.ids.nextId();
  // ponytail: no crash journal; add recovery receipts if interrupted saves become a real problem.
  const outcome = runCommand<PalaceReceipt>(
    deps.kernel,
    { scope, key: command.idempotencyKey, resultId: receiptId },
    () => {
      guardedPath(root, path);
      if ("contents" in command) storeOriginals(deps, command, current?.entry);
      const contentHash = writeNoteAtomically(
        { root, env: deps.env },
        {
          path,
          contents: serialized,
          ...(command.expectedHash === undefined ? {} : { expectedHash: command.expectedHash }),
        },
      );
      const receipt: PalaceReceipt = {
        entryId: entry.id,
        contentHash,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
        indexStatus: "pending",
      };
      return ok({
        value: receipt,
        events: [
          {
            id: deps.kernel.ids.nextId(),
            streamType: "vault",
            streamId: receiptId,
            type: "palace.saved.v1",
            actorType: context.actorType,
            actorId: context.actorId,
            payloadVersion: 1,
            payload: { requestHash, receipt },
            correlationId: context.correlationId,
            occurredAt: now,
          },
        ],
      });
    },
  );
  return outcome.ok ? ok(refreshIndex(deps, context, outcome.value)) : outcome;
}

export function savePalaceEntry(
  deps: PalaceDeps,
  context: CommandContext,
  command: SavePalaceCommand,
) {
  return mutate(deps, context, "save", SavePalaceCommandSchema.parse(command));
}
export function archivePalaceEntry(
  deps: PalaceDeps,
  context: CommandContext,
  command: ArchivePalaceCommand,
) {
  return mutate(deps, context, "archive", ArchivePalaceCommandSchema.parse(command));
}
export function restorePalaceEntry(
  deps: PalaceDeps,
  context: CommandContext,
  command: ArchivePalaceCommand,
) {
  return mutate(deps, context, "restore", ArchivePalaceCommandSchema.parse(command));
}
