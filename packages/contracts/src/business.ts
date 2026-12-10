import { z } from "zod";

const Colour = z.string().regex(/^#[0-9a-f]{6}$/i);

export const BusinessBrandSchema = z.object({
  colors: z.object({ background: Colour, surface: Colour, text: Colour, accent: Colour }).strict(),
  /** A file inside the business folder: svg, png or webp. */
  logo: z.string().trim().min(1).max(200),
});

/**
 * The owner's business, from `business.json` in the folder `NOCTIS_BUSINESS_DIR` names.
 * Not strict: roles and folders are read by the parts that use them.
 */
export const BusinessConfigSchema = z.object({
  name: z.string().trim().min(1).max(80),
  vaultTag: z.string().regex(/^[a-z0-9-]{2,40}$/),
  brand: BusinessBrandSchema,
});

/** What the web app is told: no paths. */
export const BusinessInfoSchema = z
  .object({
    name: z.string(),
    vaultTag: z.string(),
    brand: z.object({ colors: BusinessBrandSchema.shape.colors }).strict(),
  })
  .strict();

export type BusinessConfig = z.infer<typeof BusinessConfigSchema>;
export type BusinessInfo = z.infer<typeof BusinessInfoSchema>;
