import { describe, expect, it, vi } from "vitest";
import type { BusinessRole } from "@noctis/contracts";
import type { CoreTransport } from "../transport/CoreTransport.js";
import {
  giveToJarvis,
  loadBusinessHome,
  loadTeam,
  roleModel,
  roleWork,
  deskActivity,
  runInNoctis,
  storeRoleModel,
} from "./dashboard.js";

const role: BusinessRole = {
  id: "bookkeeper",
  name: "Bookkeeper",
  summary: "Keep the books up to date for Example Joinery.",
  runner: "noctis",
  model: "gpt-6.1-sol",
};
const time = "2026-06-01T23:30:00Z";
const id = (number: number) => `a0aa8220-a699-7ab7-81f9-${String(number).padStart(12, "0")}`;
const record = (number: number) => ({
  id: id(number),
  revision: 1,
  createdAt: time,
  updatedAt: time,
});
const reminder = (number: number, text: string, status: string) => ({
  ...record(number),
  business: true,
  text,
  trigger: null,
  status,
});
const thread = (number: number, roleId: string, lastActiveAt = time) => ({
  ...record(number),
  identityId: "vesper",
  kind: "named",
  title: role.name,
  roleId,
  lastActiveAt,
});
const job = (number: number, stage: string) => ({
  ...record(number),
  stage,
  title: `Example Joinery job ${number}`,
  customerId: null,
  trade: "Joinery",
  source: "website",
  timeline: [],
});
const reply = (body: unknown) => ({ status: 200, body });

describe("Team", () => {
  it("shows current work for the right desk and never mistakes open tasks for running sessions", () => {
    const turn = {
      roleId: role.id,
      threadId: id(8),
      status: "running" as const,
      startedAt: time,
      request: "File receipts",
    };
    const todos = [{ id: id(2), text: "Reconcile the ledger" }];
    expect(deskActivity(role, todos, undefined).state).toBe("Unknown");
    expect(deskActivity(role, [], []).state).toBe("Idle");
    expect(deskActivity(role, todos, [{ ...turn, roleId: "lawyer" }]).state).toBe("Open");
    expect(deskActivity(role, todos, [{ ...turn, status: "queued" }]).state).toBe("Queued");
    expect(deskActivity(role, todos, [{ ...turn, status: "queued" }, turn])).toMatchObject({
      state: "Working",
      current: turn,
      count: 1,
    });
  });
  it("groups only open business to-dos by exact role prefix and sorts role conversations by activity", async () => {
    const request = vi.fn<CoreTransport["request"]>().mockImplementation((_method, path) => {
      if (path === "/reminders?scope=business&limit=200") {
        return Promise.resolve(
          reply({
            reminders: [
              reminder(1, "Bookkeeper: File receipts", "pending"),
              reminder(2, "Bookkeeper: Reconcile the ledger", "done"),
              reminder(3, "Bookkeeper assistant: Find the receipt", "pending"),
              { ...reminder(4, "Bookkeeper: Personal task", "pending"), business: undefined },
              {
                ...reminder(5, "Bookkeeper: Check on Monday", "pending"),
                trigger: { kind: "at", at: time },
              },
            ],
          }),
        );
      }
      if (path === "/conversations?identityId=vesper&scope=business") {
        return Promise.resolve(
          reply({
            conversations: [
              thread(6, role.id),
              thread(7, "estimator"),
              thread(8, role.id, "2026-06-02T10:00:00Z"),
            ],
          }),
        );
      }
      return Promise.resolve({ status: 404, body: {} });
    });
    const work = roleWork(role, await loadTeam({ request, subscribe: vi.fn() }));
    expect(work.todos.map(({ id: todoId, text }) => [todoId, text])).toEqual([
      [id(1), "File receipts"],
    ]);
    expect(work.conversations.map(({ id: threadId }) => threadId)).toEqual([id(8), id(6)]);
  });

  it("creates an assigned, undated business to-do for Jarvis", async () => {
    const request = vi.fn<CoreTransport["request"]>().mockResolvedValue(reply({}));
    await giveToJarvis({ request, subscribe: vi.fn() }, role, "File receipts", "assignment-key");
    expect(request).toHaveBeenCalledExactlyOnceWith("POST", "/commands/reminder.create", {
      idempotencyKey: "assignment-key",
      text: "Bookkeeper: File receipts",
      trigger: null,
      business: true,
      assignToJarvis: true,
    });
  });

  it("creates the role thread before sending its first message with the chosen model", async () => {
    const request = vi
      .fn<CoreTransport["request"]>()
      .mockResolvedValueOnce(reply({ id: id(10) }))
      .mockResolvedValueOnce({ status: 409, body: { message: "Try again" } })
      .mockResolvedValueOnce(reply({ id: id(10) }))
      .mockResolvedValueOnce(reply({}));
    const run = () =>
      runInNoctis({ request, subscribe: vi.fn() }, role.id, "Check the ledger", "gpt-6.1-terra", {
        create: "create-key",
        send: "send-key",
      });
    await expect(run()).rejects.toThrow("Try again");
    await expect(run()).resolves.toBe(id(10));
    const create = { idempotencyKey: "create-key", identityId: "vesper", roleId: role.id };
    const send = {
      idempotencyKey: "send-key",
      identityId: "vesper",
      threadId: id(10),
      text: "Check the ledger",
      model: { providerId: "codex", model: "gpt-6.1-terra" },
    };
    expect(request.mock.calls).toEqual([
      ["POST", "/commands/conversation.create_thread", create],
      ["POST", "/commands/conversation.send", send],
      ["POST", "/commands/conversation.create_thread", create],
      ["POST", "/commands/conversation.send", send],
    ]);
  });

  it("preselects the configured model and remembers each role's last supported choice", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };
    const other = { ...role, id: "estimator" };
    expect(roleModel(role, storage)).toBe("gpt-6.1-sol");
    storeRoleModel(role.id, "gpt-6.1-terra", storage);
    expect(roleModel(role, storage)).toBe("gpt-6.1-terra");
    expect(roleModel(other, storage)).toBe("gpt-6.1-sol");
    expect(roleModel({ ...other, model: "unknown" }, storage)).toBe("gpt-6.1-terra");
  });
});

it("loads the owner's agenda and stage counts using the London business date", async () => {
  const invoice = { number: "001", issuedAt: "2026-06-01", amount: 12000 };
  const visit = { at: time, tradespersonIds: [] };
  const responses: Record<string, unknown> = {
    "/approvals": {
      approvals: [
        { id: id(1), consequenceSummary: "Approve the quote", outcome: "require_confirmation" },
        {
          id: id(2),
          consequenceSummary: "Already handled",
          outcome: "require_confirmation",
          confirmedAt: time,
          nodeJobId: id(3),
        },
      ],
    },
    "/business/jobs": {
      jobs: [
        job(4, "enquiry"),
        { ...job(5, "done"), invoice },
        { ...job(6, "paid"), invoice: { ...invoice, paidAt: "2026-06-02" } },
        { ...job(7, "booked"), visits: [visit, { ...visit, at: "2026-06-03T09:00:00Z" }] },
        job(8, "lost"),
      ],
    },
    "/reminders?scope=business&limit=200": {
      reminders: [reminder(9, "Send the quote", "due"), reminder(10, "Call back", "pending")],
    },
  };
  const request = vi
    .fn<CoreTransport["request"]>()
    .mockImplementation((_method, path) =>
      Promise.resolve(path in responses ? reply(responses[path]) : { status: 404, body: {} }),
    );
  const agenda = await loadBusinessHome({ request, subscribe: vi.fn() }, new Date(time));
  expect(agenda.approvals.map(({ id: approvalId }) => approvalId)).toEqual([id(1)]);
  expect(agenda.visits.map(({ jobId, at }) => [jobId, at])).toEqual([[id(7), time]]);
  expect(agenda.enquiries.map(({ id: jobId }) => jobId)).toEqual([id(4)]);
  expect(agenda.invoices.map(({ jobId, amount }) => [jobId, amount])).toEqual([[id(5), 12000]]);
  expect(agenda.reminders.map(({ id: reminderId }) => reminderId)).toEqual([id(9)]);
  expect(agenda.pipeline).toEqual({ enquiry: 1, quoted: 0, booked: 1, done: 1, paid: 1, lost: 1 });
});

it("offers the live personal model catalogue, with no employer account or duplicates", async () => {
  const { officeModels } = await import("./dashboard.js");
  expect(
    officeModels([
      { providerId: "codex", model: "custom", label: "Personal" },
      { providerId: "codex", model: "custom" },
      { providerId: "claude", model: "work" },
    ]),
  ).toEqual({ custom: "Personal" });
});
it("prioritises overdue money and unfinished paperwork, excluding lost work", async () => {
  const { workQueue } = await import("./dashboard.js");
  const { JobSchema } = await import("@noctis/contracts");
  const invoice = { amount: 20000, number: "1", issuedAt: "2026-05-01", dueAt: "2026-06-01" };
  expect(
    workQueue(
      [job(1, "done"), job(2, "lost"), { ...job(3, "done"), invoice }, job(4, "paid")].map((j) =>
        JobSchema.parse(j),
      ),
      "2026-06-02",
    ).map((x) => x.action),
  ).toEqual(["Overdue", "Raise invoice"]);
});
