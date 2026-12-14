import { z } from "zod";

const Colour = z.string().regex(/^#[0-9a-f]{6}$/i);

export const BusinessBrandSchema = z.object({
  colors: z.object({ background: Colour, surface: Colour, text: Colour, accent: Colour }).strict(),
  /** A file inside the business folder: svg, png or webp. */
  logo: z.string().trim().min(1).max(200),
});

export const BusinessRoleIdSchema = z.string().regex(/^[a-z0-9-]{2,40}$/);

/** One member of the team: a skill in `skills/<id>/SKILL.md` that any model can run. */
export const BusinessRoleSchema = z
  .object({
    id: BusinessRoleIdSchema,
    name: z.string().trim().min(1).max(60),
    summary: z.string().trim().min(1).max(300),
    /** Where work goes when the owner hands it off: Jarvis, or a Noctis session. */
    runner: z.enum(["jarvis", "noctis"]),
    /** The model preselected when the role runs in Noctis. */
    model: z.string().trim().min(1).max(120),
  })
  .strict();

/**
 * The owner's business, from `business.json` in the folder `NOCTIS_BUSINESS_DIR` names.
 * Not strict, so a newer file still loads on an older core.
 */
export const BusinessConfigSchema = z.object({
  name: z.string().trim().min(1).max(80),
  vaultTag: z.string().regex(/^[a-z0-9-]{2,40}$/),
  brand: BusinessBrandSchema,
  company: z
    .discriminatedUnion("status", [
      z.object({ status: z.literal("pending") }).strict(),
      z
        .object({
          status: z.literal("registered"),
          legalName: z.string().trim().min(1).max(200),
          number: z.string().trim().min(1).max(30),
          office: z.string().trim().min(1).max(1000),
          jurisdiction: z.string().trim().min(1).max(100),
        })
        .strict(),
    ])
    .optional(),
  /** The shared folder role sessions work in: outside git, never the business repo. */
  workspaceGrantId: z.string().trim().min(1).max(128).optional(),
  /** More shared folders that belong to the business: its repos. Work in them is the business's. */
  folders: z.array(z.string().trim().min(1).max(128)).max(20).default([]),
  roles: z.array(BusinessRoleSchema).max(40).default([]),
});

/** What the web app is told: no paths. */
export const BusinessInfoSchema = z
  .object({
    name: z.string(),
    companyStatus: z.enum(["pending", "registered"]).optional(),
    vaultTag: z.string(),
    brand: z.object({ colors: BusinessBrandSchema.shape.colors }).strict(),
    roles: z.array(BusinessRoleSchema).default([]),
    /** Grant ids of the business's folders (its workspace and repos), for filtering conversations and folder pickers. */
    folders: z.array(z.string()).default([]),
  })
  .strict();

export type BusinessConfig = z.infer<typeof BusinessConfigSchema>;
export type BusinessInfo = z.infer<typeof BusinessInfoSchema>;
export type BusinessRole = z.infer<typeof BusinessRoleSchema>;

const roster: Record<string, string> = {
  manager: "Iris",
  "customer-support": "Kit",
  estimator: "Felix",
  scheduler: "June",
  "lead-finder": "Ash",
  marketing: "Cleo",
  bookkeeper: "Ellis",
  accountant: "Hugo",
  lawyer: "Ada",
  compliance: "Ravi",
  "tech-lead": "Nova",
};
export const employeeName = (role: BusinessRole) =>
  Object.hasOwn(roster, role.id) ? (roster[role.id] ?? role.name) : role.name;
