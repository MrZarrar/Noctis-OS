import { randomUUID } from "node:crypto";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { UtcTimestampSchema } from "@noctis/contracts";
import { z } from "zod";

import type { LoadedBusiness } from "../business/config.js";
import { businessCard, businessInfo, findRole } from "../business/config.js";
import type { ConversationService } from "../conversation/service.js";
import type { CommandContext, Kernel } from "../kernel.js";
import { createNote, createReminder, listNotes, listReminders } from "../productivity/service.js";
import { searchVault } from "../vault/search.js";

export interface DotBusinessDeps {
  kernel: Kernel;
  business: LoadedBusiness;
  conversations: Pick<ConversationService, "createThread" | "sendMessage">;
}

// ChatGPT may attach transport metadata to tool arguments. It is ignored, not authorization.
const dotTransportMetadata = z.unknown().optional();
const text = (value: unknown) => ({
  content: [
    { type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value) },
  ],
});
const failure = (message: string) => ({
  content: [{ type: "text" as const, text: message }],
  isError: true,
});
const READ = { readOnlyHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

/**
 * Jarvis at the business's door: everything in business mode, through the same records the
 * owner's pages use. Roles are skills, so Jarvis can read one and do the work on his own
 * quota, or start it as a Noctis session on its ChatGPT model.
 */
export function registerDotBusiness(
  server: McpServer,
  deps: DotBusinessDeps,
  clientId: string,
): void {
  const { kernel, business } = deps;
  const { db } = kernel;
  const context = (): CommandContext => ({
    correlationId: kernel.ids.nextId(),
    actorType: "user",
    actorId: "dot",
  });
  const name = business.config.name;

  server.registerTool(
    "business_status",
    {
      description: `What is open in ${name}: its roles, open to-dos, reminders due and recent notes. Start here for anything about the business.`,
      inputSchema: { dot: dotTransportMetadata },
      annotations: READ,
    },
    () => {
      const reminders = listReminders(db, 200, undefined, "business");
      return text({
        ...businessInfo(business),
        openTodos: reminders
          .filter((r) => r.trigger === null && r.status === "pending")
          .map((r) => ({ id: r.id, text: r.text })),
        remindersDue: reminders
          .filter((r) => r.status === "due")
          .map((r) => ({ id: r.id, text: r.text })),
        recentNotes: listNotes(db, 10, "", "business").map((n) => ({ id: n.id, title: n.title })),
      });
    },
  );

  server.registerTool(
    "business_role",
    {
      description: `The full brief and skill for one of ${name}'s roles (ids from business_status). Read it, then do the work yourself with these tools, following its rules: anything that spends, sends, posts or signs waits for the owner's explicit yes.`,
      inputSchema: { dot: dotTransportMetadata, roleId: z.string().min(1).max(40) },
      annotations: READ,
    },
    ({ roleId }) => {
      const role = findRole(business, roleId);
      return role === undefined
        ? failure("No such role. Role ids are in business_status.")
        : text(businessCard(business, role));
    },
  );

  server.registerTool(
    "business_vault_search",
    {
      description: `Search ${name}'s own notes only. Read one with vault_read.`,
      inputSchema: {
        dot: dotTransportMetadata,
        query: z.string().min(1).max(500),
        limit: z.number().int().min(1).max(20).optional(),
      },
      annotations: READ,
    },
    ({ query, limit }) =>
      text(searchVault(db, query, { limit: limit ?? 8, onlyTag: business.config.vaultTag })),
  );

  server.registerTool(
    "list_business_todos",
    {
      description: `${name}'s open to-dos.`,
      inputSchema: { dot: dotTransportMetadata },
      annotations: READ,
    },
    () =>
      text(
        listReminders(db, 200, "pending", "business")
          .filter((r) => r.trigger === null)
          .map((r) => ({ id: r.id, text: r.text, note: r.note, revision: r.revision })),
      ),
  );

  server.registerTool(
    "create_business_todo",
    {
      description: `Add a to-do to ${name}. Put the role it is for at the start, as "Bookkeeper: ..." when there is one.`,
      inputSchema: {
        dot: dotTransportMetadata,
        text: z.string().trim().min(1).max(2000),
        note: z.string().max(20_000).optional(),
      },
      annotations: WRITE,
    },
    ({ text: body, note }) => {
      const made = createReminder(kernel, context(), {
        idempotencyKey: randomUUID(),
        text: body,
        ...(note === undefined ? {} : { note }),
        trigger: null,
        business: true,
      });
      return made.ok ? text({ id: made.value.id }) : failure(`Not added: ${made.conflict.kind}.`);
    },
  );

  server.registerTool(
    "create_business_reminder",
    {
      description: `A reminder for ${name} at a time (ISO 8601 with offset, in the future).`,
      inputSchema: {
        dot: dotTransportMetadata,
        text: z.string().trim().min(1).max(2000),
        at: UtcTimestampSchema,
      },
      annotations: WRITE,
    },
    ({ text: body, at }) => {
      const made = createReminder(kernel, context(), {
        idempotencyKey: randomUUID(),
        text: body,
        trigger: { kind: "at", at },
        business: true,
      });
      return made.ok ? text({ id: made.value.id }) : failure(`Not added: ${made.conflict.kind}.`);
    },
  );

  server.registerTool(
    "create_business_note",
    {
      description: `A Noctis note for ${name}: drafts, prices, call notes. Durable facts about the business go to the business Vault through save_inbox_note with the business tag in its tags.`,
      inputSchema: {
        dot: dotTransportMetadata,
        title: z.string().trim().min(1).max(200),
        body: z.string().max(100_000),
      },
      annotations: WRITE,
    },
    ({ title, body }) => {
      const made = createNote(kernel, context(), {
        idempotencyKey: randomUUID(),
        title,
        body,
        business: true,
      });
      return made.ok ? text({ id: made.value.id }) : failure(`Not saved: ${made.conflict.kind}.`);
    },
  );

  server.registerTool(
    "start_role_session",
    {
      description: `Run one of ${name}'s roles as a Noctis session on the home PC, on its ChatGPT model, instead of doing it yourself. Use when the work needs the home PC's files or browser. Follow it with read_thread.`,
      inputSchema: {
        dot: dotTransportMetadata,
        roleId: z.string().min(1).max(40),
        prompt: z.string().min(1).max(20_000),
        model: z.string().min(1).max(120).optional(),
      },
      annotations: WRITE,
    },
    ({ roleId, prompt, model }) => {
      const role = findRole(business, roleId);
      if (role === undefined) return failure("No such role. Role ids are in business_status.");

      const thread = deps.conversations.createThread(context(), {
        idempotencyKey: randomUUID(),
        identityId: "vesper",
        roleId: role.id,
      });
      if (!thread.ok) return failure(`Not started: ${thread.conflict.kind}.`);

      // Recorded before the first message, so approvals the session raises are Jarvis's to answer.
      db.prepare(
        `INSERT INTO mcp_dot_threads (thread_id, client_id, created_at) VALUES (?, ?, ?)`,
      ).run(thread.value.id, clientId, new Date(kernel.clock.now()).toISOString());

      const sent = deps.conversations.sendMessage(context(), {
        idempotencyKey: randomUUID(),
        identityId: "vesper",
        threadId: thread.value.id,
        text: prompt,
        model: { providerId: "codex", model: model ?? role.model },
      });
      return sent.ok
        ? text({ threadId: thread.value.id, turnId: sent.value.id })
        : failure(`Created the conversation but could not send: ${sent.conflict.kind}.`);
    },
  );
}
