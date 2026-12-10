import { readFileSync, realpathSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";

import type { BusinessConfig, BusinessInfo } from "@noctis/contracts";
import { BusinessConfigSchema } from "@noctis/contracts";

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
  return { name: config.name, vaultTag: config.vaultTag, brand: { colors: config.brand.colors } };
}
