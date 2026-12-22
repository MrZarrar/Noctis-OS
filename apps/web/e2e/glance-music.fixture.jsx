import React from "react";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import { Glance } from "../src/glance/Glance.js";

// The real panel over a scripted core with three sessions running. The test plays the music bridge.
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const thread = (n) => `0193a000-0000-7000-8000-00000000000${String(n)}`;
const titles = ["Glance panel music", "Portfolio site", "Quote templates", "Lights scenes"];
const turn = (n, extra) => ({
  id: `turn-${String(n)}`,
  threadId: thread(n),
  identityId: "vesper",
  userMessageId: "m",
  model: { providerId: "claude", model: "fixture", label: "Fixture" },
  status: "running",
  items: [
    {
      itemId: "a",
      status: "completed",
      kind: "agent_message",
      text: "Reading the aurora shader and working out where the midrange should land.",
    },
  ],
  startedAt: ago(6),
  ...extra,
});
const reminder = (n, text) => ({
  id: thread(n),
  text,
  trigger: null,
  status: "pending",
  revision: 1,
  createdAt: ago(300),
  updatedAt: ago(300),
});
const answers = {
  "/turns": {
    turns: [
      turn(0),
      turn(1),
      turn(2),
      turn(3, { status: "completed", startedAt: ago(40), completedAt: ago(22) }),
    ],
  },
  "/approvals": { approvals: [] },
  "/live-sessions": { sessions: [] },
  "/reminders": {
    reminders: [reminder(5, "Pick up the long black umbrella"), reminder(6, "Book the MOT")],
  },
  "/events": { latestSequence: 0, events: [] },
};
const transport = {
  request: (_, path) => {
    const [name] = path.split("?");
    const body = answers[name] ?? { title: titles[Number(name.at(-1))] };
    return Promise.resolve({ status: 200, body });
  },
  subscribe: () => Promise.resolve({ close: () => undefined }),
};

createRoot(document.getElementById("root")).render(<Glance transport={transport} />);
