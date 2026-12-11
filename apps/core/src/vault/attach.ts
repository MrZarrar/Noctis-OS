import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, extname, join } from "node:path";

import { addFact, undoEdit } from "./promote.js";
import type { PromoteDeps, VaultEdit } from "./promote.js";
import { isInsideRoot } from "./root.js";
import type { VaultRoot } from "./root.js";
import { VaultWriteRefused, hashOf, resolveWritePath, writeNewFile } from "./writes.js";

export const ATTACHMENTS_DIR = "attachments";

/**
 * The Vault path a file should land at: its own name if free or already holding
 * these exact bytes, otherwise `name-2.ext`, `name-3.ext`. An existing file is
 * never overwritten, so attaching can only add.
 */
function targetFor(root: VaultRoot, filename: string, bytes: Uint8Array): string {
  const extension = extname(filename);
  const stem = filename.slice(0, filename.length - extension.length);
  const same = hashOf(Buffer.from(bytes));

  for (let n = 1; ; n += 1) {
    const path = `${ATTACHMENTS_DIR}/${n === 1 ? filename : `${stem}-${String(n)}${extension}`}`;
    const file = resolveWritePath(root, path);

    if (!existsSync(file) || hashOf(readFileSync(file)) === same) {
      return path;
    }
  }
}

/**
 * A file from `attachments/`, for the Vault page. Only that folder is readable
 * through here, and the real path must stay inside it, so a link or `..` cannot
 * reach a note or anything beside the Vault.
 */
export function readAttachmentFile(
  root: VaultRoot,
  relative: string,
): { bytes: Buffer; name: string } | undefined {
  try {
    const folder = realpathSync(join(root.path, ATTACHMENTS_DIR));
    const file = realpathSync(join(folder, relative));

    return isInsideRoot(folder, file) ? { bytes: readFileSync(file), name: basename(file) } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Attaches a file to a note: the bytes go to `attachments/`, and the note gets an
 * Obsidian embed (`![[attachments/cv.pdf]]`) inside its Noctis block, so Obsidian
 * shows the file and the owner's own text is untouched. The embed is an ordinary
 * promoter edit, so it appears in the Vault edit list and can be undone.
 *
 * ponytail: undoing removes the embed but leaves the file in `attachments/`.
 * Deleting a synced binary is the owner's call, not an automated one.
 */
export function attachFile(
  deps: PromoteDeps,
  input: { path: string; filename: string; bytes: Uint8Array },
): VaultEdit {
  // Upload already validated the name; this keeps the function safe on its own.
  if (/[\\/]/.test(input.filename) || input.filename.startsWith(".") || input.filename === "") {
    throw new VaultWriteRefused(`Not a plain file name: ${input.filename}`);
  }

  const root = deps.root;
  const target =
    root === undefined
      ? `${ATTACHMENTS_DIR}/${input.filename}`
      : targetFor(root, input.filename, input.bytes);

  const edit = addFact(deps, {
    path: input.path,
    fact: `![[${target}]]`,
    source: target,
    line: `- ![[${target}]]`,
  });

  if (edit.status !== "applied" || root === undefined) {
    return edit;
  }

  if (!existsSync(resolveWritePath(root, target))) {
    try {
      writeNewFile({ root, env: deps.env }, target, input.bytes);
    } catch (error) {
      undoEdit(deps, edit.id);
      throw error;
    }
  }

  return edit;
}
