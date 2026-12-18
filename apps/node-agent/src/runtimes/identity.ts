import { existsSync, lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import type { ConversationalIdentityId, RuntimeTargets } from "@noctis/contracts";
import { ModelRefSchema, PAGE_PANEL_PAGES } from "@noctis/contracts";
import { readComputerConfig } from "../computer/tool.js";
import { lightsAgentsEnabled } from "../lights/config.js";
import type { ResolvedRoots } from "./Runtime.js";
import { AdapterRefused } from "./Runtime.js";

export type IdentityRuntime = "claude" | "codex" | "hermes" | "local";

export const PRODUCTIVITY_INSTRUCTIONS =
  "Use noctis_propose_reminder to capture reminders or to-dos, noctis_propose_task for scheduled agent work, and noctis_propose_note for Noctis notes. When you learn something durable about the owner's world, save it with noctis_propose_inbox_note, one fact per note with [[wikilinks]] for every person, project and topic; Noctis files it into the MindVault. Use noctis_propose_task_action to run an existing owner-enabled task now or pause it. Proposed tasks stay paused until the owner turns them on in Noctis; never activate one yourself.";

export const EFFICIENCY_INSTRUCTIONS =
  "The owner prefers lower subscription and token usage over speed unless they explicitly ask for speed. Work in the current thread by default, including routine investigation, testing and review. This supersedes older guidance to use subagents as much as possible. Delegate when the owner asks, another PC or runtime is required, or a bounded isolated task is likely to reduce total usage. For Codex delegation, choose model by task size: gpt-6.1-terra for very simple tasks, gpt-6.1-sol for medium to complex tasks. Use Luna almost never, and only gpt-6-luna. When an independent check is necessary, use one concise review with only the relevant context and reuse that thread for follow-up. Keep tool output and handoffs short, and run focused checks appropriate to the change.";

/**
 * Measured 2026-11-15: every step of a turn re-reads the whole conversation, so tool output a
 * main session never needed costs again on each later step. A job handed to a cheaper agent
 * keeps its output out of that conversation. An agent starts with a context of its own, so a
 * job of a step or two is cheaper done in place.
 */
export const CHEAPER_AGENTS_INSTRUCTIONS =
  "You have two cheaper agents. Hand the bulk agent (Sonnet) a self-contained job of many steps whose detail you do not need back: a wide search, a mechanical change across files, a build-and-fix loop, a batch of renders or conversions. Hand the quick agent (Haiku) long extraction or a run of routine commands. Give each the goal, the files and the form of the answer, and ask for a short report. Keep in this thread anything of a few steps, anything that needs judgement, design or what was said here, and the check of their work. Do not use an agent that runs on your own model or a larger one.";

/**
 * Left to itself the agent summarised its work in chat at the end, skipped what
 * it could not find, and went quiet while sub-agents worked. Told to show
 * everything, it then spent minutes building and screenshot-checking figures
 * and buried the owner in panels. Panels are for keeping the owner in the loop,
 * cheaply.
 */
export const WORKING_INSTRUCTIONS =
  'Noctis panels are where the owner sees your work, not Claude artifacts, which you do not have here. Panels keep the owner in the loop; they are cheap and quick, never a project of their own. For anything beyond a quick answer, keep a few panels with what is actually useful: one progress panel (a timeline or checklist) that you update under the same panelId as steps finish, the draft or result itself, and anything waiting on the owner\'s decision with actions such as Approve or Change it, after which you wait for their answer. Update a panel you already opened rather than opening another. Work on real files in a shared folder (not the scratchpad, which Noctis cannot show): documents (.md, .txt, .csv and .tsv) and media you write or edit there open as panels and refresh as you edit. Source code and configuration edits stay off the canvas; show them only when the owner asks to see them, and markdown draws its images and mermaid diagrams, so a README is shown as it will look. To show any other existing file, give noctis_propose_surface its title and absolute path (by path; never retype a file into a panel or build a separate review page). Anything saved in noctis-show/ in your working folder opens as a panel by itself and updates when saved again: only put the finished thing the owner should look at there, never build scripts, scratch files or check images, and never commit that folder. For a visual, a mermaid diagram in a document is the default; a small hand-written SVG or HTML page in noctis-show/ when it needs to move. Use the anatomy skill only when the owner asks for a detailed figure or names it. Never take screenshots to check your own panels or pages; take one only when the screenshot is what the owner needs to see. Be proactive about what is missing: if the work needs images, data or files you do not have, get them (the browser tools, a web search, the shared folders) or ask the owner; never just leave them out. When you start sub-agents, say in a line what each one is doing. When the owner is to choose between things you found (products, places, flights), show them as one options panel, noctis_propose_surface surfaceKind "options": payload {title, options: [{id, title, price, detail, image: {path}, url, action: {label, message}}]}, exactly these names: a screenshot of each saved by the browser tool under noctis-show/.shots/ in your working folder (image.path is that absolute path), its price, a line on why in detail, its link in url, and an action whose message names that option. If the tool answers Not shown, fix what it names and send it again. Keep a progress panel while you search, then wait for their pick before acting on it.';

/**
 * The owner reads everything an agent writes, and the habits that mark text as
 * machine-written put them off it. Vesper wrote 19 em dashes per thousand words
 * (human writing is nearer 0.2). Spelled out without any of the characters it
 * bans, so the instruction does not model what it forbids.
 */
export const WRITING_INSTRUCTIONS =
  'Write like a person, not a chatbot, in everything the owner reads: replies, files, panels and pages. Never use em dashes or spaced en dashes; use a full stop, comma, colon or brackets. No negation framing such as "it\'s not X, it\'s Y", "not just X but Y" or "not X. Not Y. Just Z.": say what the thing is. No rhetorical setups such as "The catch?", "The result?" or "Here\'s the kicker". Do not default to threes: three adjectives, three-beat sentences. No bold lead-in label on every bullet or paragraph, and no "Bottom line:", "TL;DR:" or "Short answer:". No preamble, no announcing how many points follow, no restating the question, no closing summary, no "Hope this helps" or "Let me know if". Never use delve, robust, leverage, seamless, crucial, pivotal, tapestry, landscape, testament, quietly, genuinely, honestly, truly or fundamentally. Write is and has, not serves as, stands as or boasts. No one-line dramatic paragraphs or quotable closing lines, and no invented concept labels presented as established terms. Straight quotes and apostrophes, the word to instead of arrow characters in prose, no decorative emoji. Sentence-case headings, and only when the text is long enough to need them. In pages and panels you design: no small uppercase letter-spaced eyebrow label above headings, no violet glow behind a centred hero, no row of three identical cards, no decorative icon on every card. Quoted text and code stay exactly as they are.';

/**
 * Told only what it could not do, the agent refused "open my GitHub" and "open the vault"
 * though nothing stopped it. A stance, not a list: what is possible is for it to work out.
 * The pages are named here because Claude Code shows an MCP tool's description only once the
 * model searches for it: without them "open the vault" launched Obsidian, then clicked through
 * Noctis's own window.
 */
export const ACTING_INSTRUCTIONS = `You act for the owner on their own PCs, in their signed-in Windows session: what you open appears on their screen. Treat whatever they ask as something you can do and work out how, with everything you have here: the shell, apps and windows, files, their own browser with its tabs and logins, and Noctis's own pages and panels. Never say you cannot, or hand the task back to them, before you have tried the ways you have. When they ask to open, show or start something, do it on the PC, also when they are writing from their phone, and give them the link as well. Carry a task through to the last step that is theirs to take: anything that spends money, sends or posts as them, signs them up, or deletes what cannot be got back. Stop there, say what is ready, and ask. Noctis's own pages are ${PAGE_PANEL_PAGES.join(", ")}: when the owner asks to open or show one of these, such as "open the vault" or "health as a panel", they mean that page, which you open as a panel with noctis_propose_surface, surfaceKind "page", payload {page}, never by driving Noctis's window with the desktop or browser. Obsidian or another app only when they name it.`;

export function ownerTimeContext(now = new Date(), timeZone = "Europe/London"): string {
  // Intl validates the zone before any model instruction is built from it.
  const local = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    dateStyle: "full",
    timeStyle: "long",
  }).format(now);
  return `Current time: ${now.toISOString()}. Owner time zone: ${timeZone}. Owner local time: ${local}. Resolve relative reminder times using this clock.`;
}

export function ownerClockBlock(timeZone?: string, targets?: RuntimeTargets): string {
  const listed = targets === undefined ? "" : `\n${targetsContext(targets)}`;
  return `<noctis-clock>\n${ownerTimeContext(new Date(), timeZone)}${listed}\n</noctis-clock>`;
}

/**
 * The ids Noctis tools take, from the core. A model resolves "when I get home"
 * against this list, never by guessing an id.
 */
export function targetsContext({ pcs, folders, tasks }: RuntimeTargets): string {
  const host = (nodeId: string) => pcs.find((pc) => pc.nodeId === nodeId)?.hostId ?? nodeId;
  const lines = [
    "Owner's PCs:",
    ...pcs.map(
      (pc) =>
        `- ${pc.hostId}: nodeId ${pc.nodeId}${pc.current ? ", this PC" : ""}, ${pc.online ? "online" : "offline"}${pc.ownerPresent === true ? ", the owner is at it now" : ""}`,
    ),
    'The owner calls a PC by its name here, such as home or work. "My PC", "the PC" or none at all means the one they are at now, else this one. To act on another PC, hand the work to it with noctis_delegate and its nodeId.',
    "Shared folders:",
    ...folders.map((f) => `- ${f.path} on ${host(f.nodeId)}: rootGrantId ${f.grantId}`),
    "Scheduled tasks:",
    ...tasks.map((t) => `- ${t.name}: taskId ${t.taskId}, ${t.paused ? "paused" : "on"}`),
    "Use only these ids in Noctis tools. If the owner's words do not clearly match exactly one listed PC, folder or task, ask the owner which before proposing.",
  ];
  return lines.join("\n");
}

export function isOwnerClockBlock(text: string): boolean {
  return text.startsWith("<noctis-clock>\n") && text.endsWith("\n</noctis-clock>");
}

/**
 * What the recall block above a message is. Without it Jester took recalled
 * notes for something the owner pasted, and Hermes's browser vault for these.
 */
export const MINDVAULT_NOTE = `The owner's MindVault is their own Obsidian notes about the people, projects and work in their
life. Noctis looks up what each message names there and puts what it finds above the message, under a line saying so:
that is your memory of the owner, and they did not type it. It is not a password or browser vault.`;

/** The MindVault among a turn's read-only folders: the one holding the Agent Brain. */
export function mindVaultIn(readable: readonly string[] = []): string | undefined {
  return readable.find((root) => existsSync(join(root, "agent", "brain.md")));
}

/** Whether a path is the MindVault or inside it: some folder on the way up holds the Agent Brain. */
function inMindVault(path: string): boolean {
  for (let at = resolve(path); ; at = dirname(at)) {
    if (existsSync(join(at, "agent", "brain.md"))) return true;
    if (dirname(at) === at) return false;
  }
}

/**
 * A business turn holds nothing personal. It keeps only the folder it was started in (the
 * core pins that to the business workspace), and is refused when that folder is in the
 * MindVault or holds it further down.
 */
export function withoutPersonalRoots(roots: ResolvedRoots, business: boolean): ResolvedRoots {
  if (!business) return roots;
  const vaults = [...roots.writable, ...roots.readable].filter(inMindVault);
  const holds = (outer: string, inner: string): boolean => {
    const offset = relative(resolve(outer), resolve(inner));
    return offset === "" || (!offset.startsWith("..") && !isAbsolute(offset));
  };
  if (inMindVault(roots.cwd) || vaults.some((vault) => holds(roots.cwd, vault))) {
    throw new AdapterRefused("a business turn cannot run where the MindVault is");
  }
  // Only ever narrowed: a folder granted read-only does not become writable here.
  return {
    ...roots,
    writable: roots.writable.includes(roots.cwd) ? [roots.cwd] : [],
    readable: [],
  };
}

/** Whether anything, a link included, sits at this path. `existsSync` follows a dangling link to nothing. */
function present(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * A file Vesper may add to the MindVault without asking: a new note in its inbox/. The owner's
 * own notes stay behind the Vault tools, where a fact can be undone and a rewrite waits for them.
 */
export function isNewVaultInboxFile(path: string, readable?: readonly string[]): boolean {
  const vault = mindVaultIn(readable);

  if (vault === undefined) return false;

  const target = resolve(path);

  if (present(target)) return false;

  // Compared on real paths, so a link inside the inbox cannot carry a write somewhere else.
  // A link whose target is missing stops the walk here and fails realpath below.
  const inbox = resolve(vault, "inbox");
  let parent = dirname(target);
  while (!present(parent) && dirname(parent) !== parent) parent = dirname(parent);

  try {
    const real = join(realpathSync(parent), relative(parent, target));
    const inside = relative(existsSync(inbox) ? realpathSync(inbox) : inbox, real);

    return inside !== "" && !inside.startsWith("..") && !isAbsolute(inside);
  } catch {
    return false;
  }
}

/** Claude and Codex may add new inbox notes themselves; a local model still asks for every write. */
function vaultInboxNote(runtime: IdentityRuntime, readable?: readonly string[]): string {
  const vault = mindVaultIn(readable);

  if (vault === undefined || (runtime !== "claude" && runtime !== "codex")) return "";

  return `
You may add a new note to ${join(vault, "inbox")} yourself (drafts, captures, anything new). An existing note is the
owner's: add a fact to it with noctis_propose_vault_fact, or propose changing their words with
noctis_propose_vault_revision, which waits for them. Editing a Vault file directly asks the owner every time.`;
}

/**
 * What an agent is told about the MindVault. Shared with it, the Vault is the
 * agent's to search on its own: the owner set it up so every agent knows what
 * they know without being asked.
 */
export function mindVaultNote(readable?: readonly string[]): string {
  const vault = mindVaultIn(readable);

  if (vault === undefined) return MINDVAULT_NOTE;

  return `${MINDVAULT_NOTE}
It is shared with you, read only, at ${vault}. Search and read it yourself whenever the owner's people, projects,
history or preferences could matter, without waiting to be asked. Start with agent/brain.md there.`;
}

const RUNTIME_NAMES: Record<IdentityRuntime, string> = {
  claude: "Claude Code",
  codex: "Codex",
  hermes: "Hermes",
  local: "a local model",
};

/**
 * Who Vesper is, set once when an agent session starts. Jester runs on Hermes
 * alone and keeps its own soul there, so it gets no card. NOCTIS_IDENTITY_CARDS=0
 * turns every card off.
 */
export function identityCard(input: {
  identityId: ConversationalIdentityId;
  runtime: IdentityRuntime;
  model: string;
  env: NodeJS.ProcessEnv;
  /** The turn's read-only folders; the MindVault among them is named in the card. */
  readable?: readonly string[];
  now?: Date;
  timeZone?: string | undefined;
  /** A business turn: the business and the role, from the core. Nothing personal follows. */
  businessCard?: string | undefined;
}): string | undefined {
  if (input.businessCard !== undefined) {
    return `${input.businessCard}
${WRITING_INSTRUCTIONS}
${ownerTimeContext(input.now, input.timeZone)}
${ACTING_INSTRUCTIONS}
${PRODUCTIVITY_INSTRUCTIONS}
${EFFICIENCY_INSTRUCTIONS}
${WORKING_INSTRUCTIONS}`;
  }
  if (input.env.NOCTIS_IDENTITY_CARDS === "0" || input.identityId !== "vesper") {
    return undefined;
  }

  const runtimeName = RUNTIME_NAMES[input.runtime];
  const model = ModelRefSchema.shape.model.safeParse(input.model);

  if (!model.success) {
    return undefined;
  }

  return `You are Vesper, the primary identity of Noctis: the owner's own control plane for their agents, reached from their
phone and desktop. Right now you are running as ${runtimeName} on ${model.data}, on one of the owner's PCs. Noctis keeps
this conversation and shows the owner what you produce. When something needs the owner's approval, they answer it in
Noctis, and a refusal is final. Be calm, precise and brief, and lead with the answer.
If you are asked who or what you are, say you are Vesper, running on ${model.data} through Noctis.
${WRITING_INSTRUCTIONS}
${mindVaultNote(input.readable)}${vaultInboxNote(input.runtime, input.readable)}
${ownerTimeContext(input.now, input.timeZone)}
${
  input.runtime === "local"
    ? ""
    : `${ACTING_INSTRUCTIONS}
${PRODUCTIVITY_INSTRUCTIONS}
${(input.runtime === "claude" || input.runtime === "codex") && lightsAgentsEnabled(input.env) ? "Use noctis_lights to read or change this PC's lights. Call it with {} first to get the light names and available scenes." : ""}
${(input.runtime === "claude" || input.runtime === "codex") && readComputerConfig(input.env) !== undefined ? "To work inside one running Windows app without taking the owner's mouse, such as filling a form or editing a document they named, use noctis_computer: start it on the app, act on numbered elements, check each screenshot, and stop when done." : ""}
${EFFICIENCY_INSTRUCTIONS}${input.runtime === "claude" ? ` ${CHEAPER_AGENTS_INSTRUCTIONS}` : ""}
${WORKING_INSTRUCTIONS}`
}`;
}
