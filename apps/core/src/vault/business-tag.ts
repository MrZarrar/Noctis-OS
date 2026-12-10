import type { SetBusinessTagCommand } from "@noctis/contracts";
import { ok } from "@noctis/domain";

import { runCommand } from "../kernel.js";
import { normalTag } from "./indexer.js";
import {
  applyRevision,
  frontmatterPrefix,
  getEdit,
  proposeRevision,
  type PromoteDeps,
  type VaultEdit,
} from "./promote.js";
import { VaultWriteRefused } from "./writes.js";

const TAGS_FIELD = /^(?:tags|"tags"|'tags')[ \t]*:[ \t]*(.*)$/;
const LIST_ITEM = /^([ ]*-[ \t]+)(.+)$/;
const SCALAR = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s,[\]{}"'#&*!|>@`][^,[\]{}#]*?)$/;
const FLOW_SEPARATOR = /,(?=(?:[^"']|"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')*$)/;

export function withTag(raw: string, tag: string, on: boolean): string {
  if (!/^[a-z0-9-]{2,40}$/.test(tag)) throw new VaultWriteRefused("invalid_business_tag");

  const prefix = frontmatterPrefix(raw);
  const opening = /^\uFEFF?---(\r?\n)/.exec(prefix);
  if (opening === null) {
    if (!on) return raw;
    const eol = /\r?\n/.exec(raw)?.[0] ?? "\n";
    return `${prefix}---${eol}tags: [${tag}]${eol}---${eol}${raw.slice(prefix.length)}`;
  }

  const eol = opening[1] ?? "\n";
  const closing = /---(?:\r?\n)?$/.exec(prefix)!;
  const metadata = prefix.slice(opening[0].length, closing.index);
  const lines = metadata === "" ? [] : metadata.replace(/\r?\n$/, "").split(/\r?\n/);
  const field = lines.findIndex((line) => TAGS_FIELD.test(line));
  const inline = (entries: string[]): string => `tags: [${entries.join(", ")}]`;
  const matches = (entry: string): boolean =>
    normalTag(
      entry
        .replace(/^["']|["']$/g, "")
        .trim()
        .replace(/^#/, ""),
    ) === tag;

  if (field === -1) {
    if (!on) return raw;
    lines.push(inline([tag]));
  } else {
    const unsupported = () => new VaultWriteRefused("unsupported_tags_frontmatter");
    if (lines.slice(field + 1).some((line) => TAGS_FIELD.test(line))) throw unsupported();
    const value = TAGS_FIELD.exec(lines[field] ?? "")?.[1]?.trim() ?? "";
    if (value === "") {
      const rows: { line: number; prefix: string; value: string }[] = [];
      let end = field + 1;
      for (const line of lines.slice(end)) {
        const item = LIST_ITEM.exec(line);
        if (item?.[1] !== undefined && item[2] !== undefined) {
          const entry = item[2].trim();
          if (!SCALAR.test(entry)) throw unsupported();
          rows.push({ line: end, prefix: item[1], value: entry });
        } else if (line.trim() !== "" && !line.trimStart().startsWith("#")) {
          if (/^[ \t]/.test(line)) throw unsupported();
          break;
        }
        end += 1;
      }
      const tagged = rows.filter((row) => matches(row.value));
      if (on === tagged.length > 0) return raw;
      if (on) {
        const last = rows.at(-1);
        if (last === undefined) lines[field] = inline([tag]);
        else lines.splice(last.line + 1, 0, `${last.prefix}${tag}`);
      } else {
        for (const row of tagged.reverse()) lines.splice(row.line, 1);
        if (tagged.length === rows.length) lines[field] = inline([]);
      }
    } else {
      const flow = /^\[(.*)\]$/.exec(value);
      const entries = flow
        ? (flow[1] ?? "")
            .trim()
            .replace(/,$/, "")
            .split(FLOW_SEPARATOR)
            .map((entry) => entry.trim())
        : [value];
      if (flow && entries.length === 1 && entries[0] === "") entries.pop();
      if (
        entries.some(
          (entry) => !SCALAR.test(entry) || (/:(?:\s|$)/.test(entry) && !/^["']/.test(entry)),
        )
      ) {
        throw unsupported();
      }
      if (on === entries.some(matches)) return raw;
      lines[field] = inline(on ? [...entries, tag] : entries.filter((entry) => !matches(entry)));
    }
  }

  return `${opening[0]}${lines.join(eol)}${eol}${closing[0]}${raw.slice(prefix.length)}`;
}

export function setBusinessTag(
  deps: PromoteDeps,
  tag: string,
  command: SetBusinessTagCommand,
): VaultEdit[] {
  const { db } = deps.kernel;
  const scope = "vault.set_business_tag";
  type Batch = { ids: string[]; apply: boolean };

  // Commit the batch of proposals before applying any filesystem changes.
  const outcome = runCommand<Batch>(
    deps.kernel,
    { scope, key: command.idempotencyKey, resultId: "" },
    (tx) => {
      const ids: string[] = [];
      for (const path of new Set(command.paths)) {
        const edit = proposeRevision(deps, {
          path,
          reason: command.on ? "Add to business" : "Remove from business",
          businessTag: (raw) => {
            try {
              const next = withTag(raw, tag, command.on);
              if (next === raw) return undefined;
              return { find: frontmatterPrefix(raw), replace: frontmatterPrefix(next) };
            } catch (error) {
              if (error instanceof VaultWriteRefused) return { reason: error.message };
              throw error;
            }
          },
        });
        if (edit !== undefined) ids.push(edit.id);
      }
      const result = { ids, apply: command.apply };
      tx.prepare("UPDATE idempotency_keys SET result_id = ? WHERE scope = ? AND key = ?").run(
        JSON.stringify(result),
        scope,
        command.idempotencyKey,
      );
      return ok({ value: result, events: [] });
    },
  );
  let batch: Batch;
  if (outcome.ok) {
    batch = outcome.value;
  } else if (outcome.conflict.kind === "idempotent_replay") {
    batch = JSON.parse(outcome.conflict.existingId) as Batch;
  } else {
    throw new Error(`Could not record the business tag revisions (${outcome.conflict.kind}).`);
  }

  return batch.ids.flatMap((id) => {
    const edit = getEdit(db, id);
    if (edit === undefined) return [];
    return batch.apply && edit.status === "pending" ? applyRevision(deps, edit.id) : edit;
  });
}
