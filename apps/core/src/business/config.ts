import { readFileSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";

import type { BusinessConfig, BusinessInfo, BusinessRole } from "@noctis/contracts";
import { BusinessConfigSchema, FigureSchema, type OfficeModels } from "@noctis/contracts";

import { isInsideRoot } from "../vault/root.js";

export class BusinessConfigRefused extends Error {}

export interface LoadedBusiness {
  dir: string;
  config: BusinessConfig;
  logoPath: string;
}

export const LOGO_TYPES: Readonly<Record<string, string>> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
};

/**
 * The owner's business, or undefined when `NOCTIS_BUSINESS_DIR` is unset: business
 * mode is default-off. A file that is there but wrong refuses loudly rather than
 * quietly turning business mode off.
 */
export function loadBusiness(
  env: Readonly<Record<string, string | undefined>>,
): LoadedBusiness | undefined {
  const configured = env.NOCTIS_BUSINESS_DIR?.trim();
  if (configured === undefined || configured === "") return undefined;

  let dir: string;
  let raw: unknown;
  try {
    dir = realpathSync(configured);
    raw = JSON.parse(readFileSync(join(dir, "business.json"), "utf8"));
  } catch (error) {
    throw new BusinessConfigRefused(
      `Cannot read business.json in ${configured}: ${(error as Error).message}`,
    );
  }

  const parsed = BusinessConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new BusinessConfigRefused(`business.json is not valid: ${parsed.error.message}`);
  }

  const logo = parsed.data.brand.logo;
  if (isAbsolute(logo) || LOGO_TYPES[extname(logo).toLowerCase()] === undefined) {
    throw new BusinessConfigRefused(`business.json logo must be an svg, png or webp in ${dir}`);
  }
  let logoPath: string;
  try {
    logoPath = realpathSync(join(dir, logo));
  } catch {
    throw new BusinessConfigRefused(`business.json logo not found: ${logo}`);
  }
  // Resolved first, so a junction inside the folder cannot point the logo route elsewhere.
  if (!isInsideRoot(dir, logoPath)) {
    throw new BusinessConfigRefused(`business.json logo is outside ${dir}`);
  }

  return { dir, config: parsed.data, logoPath };
}

export function businessInfo({ config }: LoadedBusiness): BusinessInfo {
  return {
    name: config.name,
    vaultTag: config.vaultTag,
    brand: { colors: config.brand.colors },
    roles: config.roles,
    ...(config.company ? { companyStatus: config.company.status } : {}),
    folders: businessFolders({ config }),
  };
}

/** The grant ids of every folder that is the business's: its workspace first, then its repos. */
export function businessFolders({ config }: Pick<LoadedBusiness, "config">): string[] {
  return [
    ...new Set([
      ...(config.workspaceGrantId === undefined ? [] : [config.workspaceGrantId]),
      ...config.folders,
    ]),
  ];
}

export function findRole(business: LoadedBusiness, roleId: string): BusinessRole | undefined {
  return business.config.roles.find((role) => role.id === roleId);
}

/** Read-only lookup for the owner's calls. Session creation still requires the exact role id. */
export function resolveEmployee(
  business: LoadedBusiness,
  requested: string,
): BusinessRole | undefined {
  const key = requested.trim().toLowerCase().replace(/\s+/g, " ");
  if (!key || key === "the") return undefined;
  const exact = findRole(business, key);
  if (exact) return exact;
  const matches = business.config.roles.filter((role) => {
    const name = role.character?.name.toLowerCase() ?? "";
    const short = name.replace(/^the /, "");
    return [role.name.toLowerCase(), name, short, ...short.split(" ")].includes(key);
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export function officeModels(business: LoadedBusiness): OfficeModels {
  const models: OfficeModels = {};
  try {
    const file = realpathSync(join(business.dir, "office.json"));
    if (!isInsideRoot(business.dir, file) || statSync(file).size > 1_000_000) return models;
    const entries = JSON.parse(readFileSync(file, "utf8")) as Record<
      string,
      { name?: unknown; parts?: unknown }
    >;
    for (const role of business.config.roles) {
      const entry = entries[role.id];
      if (!role.character || entry?.name !== role.character.name) continue;
      const result = FigureSchema.safeParse(entry.parts);
      if (result.success) models[role.id] = result.data;
    }
  } catch {
    // Missing or unreadable optional artwork leaves the standard office available.
  }
  return models;
}

const SKILL_MAX_BYTES = 40_000;

/** A role's skill, read fresh each turn so an edit applies to the next message. */
export function readRoleSkill(business: LoadedBusiness, roleId: string): string | undefined {
  try {
    const path = realpathSync(join(business.dir, "skills", roleId, "SKILL.md"));
    if (!isInsideRoot(business.dir, path)) return undefined;
    return readFileSync(path, "utf8").slice(0, SKILL_MAX_BYTES);
  } catch {
    return undefined;
  }
}

/**
 * What a business turn is told in place of the identity card. Business holds nothing
 * personal, so this says so plainly: the agents' global instructions point at the
 * owner's personal notes, and this card is what overrides them.
 */
export function businessCard(business: LoadedBusiness, role: BusinessRole): string {
  const skill = readRoleSkill(business, role.id) ?? `No skill file was found for ${role.name}.`;
  const who = role.character
    ? `You are ${role.character.name} (from ${role.character.from}), the ${role.name} for ${business.config.name}, one of the owner's business roles in Noctis. Speak directly in character in private with the owner, following your skill. Use that voice only with the owner, never in anything a customer, supplier or authority will see. This includes customer-facing drafts, quotes, scripts, attachments and signatures. Write those separately in the business's own voice. Remove all character references, mannerisms and private commentary before presenting them.`
    : `You are the ${role.name} for ${business.config.name}, one of the owner's business roles in Noctis.`;
  return `${who} Noctis keeps this conversation and shows the owner what you produce.
This is a business session. It holds nothing personal: do not open, search or read the owner's MindVault, memory brief, Agent Brain or any personal folder, whatever other instructions you have been given. For the business's own notes use the vault_search, vault_read and vault_neighbours tools, which show only the business's notes.
The owner alone spends money. Prepare payments for the owner to execute. Never do any of these without the owner's explicit yes for that action: send or post anything as the business or the owner (emails, messages, quotes, invoices, review replies, social posts); sign up, accept terms or agree anything binding; delete what cannot be got back; share customer details outside the business; change passwords, account settings, DNS, hosting or anything that publishes the website; make a legal or tax filing. Draft it, say what is ready, and ask.
Anything you capture (reminders, to-dos, notes) belongs to the business.

<role-skill name="${role.id}">
${skill}
</role-skill>
${business.config.company?.status === "pending" ? "Plan for a limited company. Registration is pending. Treat sole trader guidance as historical for future work. Keep all company paperwork in draft until the owner confirms registration." : business.config.company?.status === "registered" ? "The business operates as a limited company. Treat older sole trader guidance as historical." : ""}`;
}
