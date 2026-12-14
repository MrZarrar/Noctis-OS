import { z } from "zod";

export const BusinessRoleIdSchema = z.string().regex(/^[a-z0-9-]{2,40}$/);
const Colour = z.string().regex(/^#[0-9a-f]{6}$/i);

// Fixed, bounded geometry only. Positions and dimensions are in desk units, angles in radians.
const Axis = z.number().min(-5).max(5);
const Size = z.number().positive().max(4);
export const FigureSchema = z
  .array(
    z.tuple([
      z.enum(["orb", "box", "block", "tube", "cone", "ring"]),
      Colour,
      Axis,
      Axis,
      Axis,
      Size,
      Size,
      Size,
      Axis,
      Axis,
      Axis,
    ]),
  )
  .min(1)
  .max(320);
export const OfficeModelsSchema = z.record(BusinessRoleIdSchema, FigureSchema);
export type OfficeModels = z.infer<typeof OfficeModelsSchema>;

export const BusinessBrandSchema = z.object({
  colors: z.object({ background: Colour, surface: Colour, text: Colour, accent: Colour }).strict(),
  /** A file inside the business folder: svg, png or webp. */
  logo: z.string().trim().min(1).max(200),
});

/** One member of the team: a skill in `skills/<id>/SKILL.md` that any model can run. */
export const BusinessRoleSchema = z
  .object({
    id: BusinessRoleIdSchema,
    name: z.string().trim().min(1).max(60),
    /** The character this team member is played as, and the film or show they come from. */
    character: z
      .object({ name: z.string().trim().min(1).max(60), from: z.string().trim().min(1).max(80) })
      .strict()
      .optional(),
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

export const employeeName = (role: BusinessRole) => role.character?.name ?? role.name;
