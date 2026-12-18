import { z } from "zod";
import { IdempotencyKeySchema, UtcTimestampSchema, UuidSchema } from "./primitives.js";
import { ContentHashSchema } from "./vault.js";

export const PalaceKindSchema = z.enum([
  "thought",
  "book",
  "quote",
  "art",
  "letter",
  "film",
  "show",
]);
/** Books, films and shows: the kinds that carry a status and can have notes pointing at them. */
export const PALACE_WORK_KINDS: readonly string[] = ["book", "film", "show"];
export const PalaceRoomSchema = z.enum(["library", "gallery", "screening", "lists"]);
export const PalaceConnectionSchema = z
  .object({
    relationship: z.enum(["related", "inspired_by", "responds_to"]),
    targetId: UuidSchema,
    reason: z.string().max(1000).optional(),
  })
  .strict();

export const MAX_ORIGINAL_BYTES = 18 * 1024 * 1024;
export const FRENCH_BOOK_ID = "019afe8d-e000-7cc0-87c7-94e3a18ba77a";
export const MANAGED_TAG = "palace-french-managed";
export function isFrenchStudyEntry(entry: PalaceEntry): boolean {
  return (
    entry.id === FRENCH_BOOK_ID ||
    entry.bookId === FRENCH_BOOK_ID ||
    entry.tags.includes(MANAGED_TAG)
  );
}
export const PalaceOriginalSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(255)
      .regex(/^[^/\\]+$/),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
    type: z.enum(["application/pdf", "image/png", "image/jpeg", "image/webp", "video/mp4"]),
    role: z.enum(["manuscript", "artwork", "video"]),
  })
  .strict()
  .refine(
    (file) => (file.type === "video/mp4") === (file.role === "video"),
    "Video tabs require MP4 files",
  );
export type PalaceOriginal = z.infer<typeof PalaceOriginalSchema>;

export const PalaceContentsSchema = z
  .object({
    kind: PalaceKindSchema,
    title: z.string().min(1).max(200).optional(),
    body: z.string().max(100_000),
    transcript: z.string().max(100_000).optional(),
    originals: z.array(PalaceOriginalSchema).max(8).optional(),
    tags: z.array(z.string().min(1).max(100)).max(50),
    sensitive: z.boolean(),
    archived: z.boolean(),
    /** A polished piece, as opposed to a raw jotting. */
    refined: z.boolean().optional(),
    /** The book, film or show this entry is about. */
    bookId: UuidSchema.optional(),
    location: z.string().max(1000).optional(),
    author: z.string().max(200).optional(),
    edition: z.string().max(500).optional(),
    readingStatus: z.enum(["planned", "reading", "paused", "finished"]).optional(),
    readingLane: z.string().max(100).optional(),
    connections: z.array(PalaceConnectionSchema).max(200),
  })
  .strict()
  .superRefine((entry, context) => {
    const work = PALACE_WORK_KINDS.includes(entry.kind);
    if (entry.kind === "quote" && entry.bookId === undefined)
      context.addIssue({ code: "custom", path: ["bookId"], message: "A quote needs a source" });
    if (work && !entry.title?.trim())
      context.addIssue({
        code: "custom",
        path: ["title"],
        message: `A ${entry.kind} needs a title`,
      });
    if (
      !work &&
      [entry.author, entry.edition, entry.readingStatus, entry.readingLane].some(
        (value) => value !== undefined,
      )
    )
      context.addIssue({
        code: "custom",
        message: "Reading details belong on a book, film or show",
      });
  });

export const PalaceEntrySchema = PalaceContentsSchema.extend({
  id: UuidSchema,
  createdAt: UtcTimestampSchema,
  updatedAt: UtcTimestampSchema,
  contentHash: ContentHashSchema,
});
const CommandBase = { idempotencyKey: IdempotencyKeySchema, entryId: UuidSchema };
export const SavePalaceCommandSchema = z
  .object({
    ...CommandBase,
    contents: PalaceContentsSchema,
    uploads: z
      .array(
        z
          .object({
            hash: PalaceOriginalSchema.shape.hash,
            data: z
              .string()
              .min(1)
              .max((MAX_ORIGINAL_BYTES * 4) / 3),
          })
          .strict(),
      )
      .max(8)
      .optional(),
    expectedHash: ContentHashSchema.optional(),
  })
  .strict();
export const ArchivePalaceCommandSchema = z
  .object({ ...CommandBase, expectedHash: ContentHashSchema })
  .strict();
export const RestorePalaceCommandSchema = ArchivePalaceCommandSchema;
export const PalaceListQuerySchema = z
  .object({
    query: z.string().max(500).optional(),
    kind: PalaceKindSchema.optional(),
    bookId: UuidSchema.optional(),
    archived: z.enum(["false", "true", "all"]).default("false"),
    room: PalaceRoomSchema.optional(),
    /** Leave the unfiltered API available to the French study and sync clients. */
    excludeStudy: z.literal("true").optional(),
    cursor: UuidSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(100),
  })
  .strict();
export const PalaceListSchema = z
  .object({
    entries: z.array(PalaceEntrySchema).max(200),
    nextCursor: UuidSchema.optional(),
  })
  .strict();

export const PalaceReceiptSchema = z
  .object({
    entryId: UuidSchema,
    contentHash: ContentHashSchema,
    createdAt: UtcTimestampSchema,
    updatedAt: UtcTimestampSchema,
    indexStatus: z.enum(["current", "pending"]),
  })
  .strict();
export type PalaceReceipt = z.infer<typeof PalaceReceiptSchema>;

export type PalaceKind = z.infer<typeof PalaceKindSchema>;
export type PalaceRoom = z.infer<typeof PalaceRoomSchema>;
export type PalaceConnection = z.infer<typeof PalaceConnectionSchema>;
export type PalaceContents = z.infer<typeof PalaceContentsSchema>;
export type PalaceEntry = z.infer<typeof PalaceEntrySchema>;
export type PalaceListQuery = z.infer<typeof PalaceListQuerySchema>;
export type PalaceList = z.infer<typeof PalaceListSchema>;
export type SavePalaceCommand = z.infer<typeof SavePalaceCommandSchema>;
export type ArchivePalaceCommand = z.infer<typeof ArchivePalaceCommandSchema>;
export type RestorePalaceCommand = z.infer<typeof RestorePalaceCommandSchema>;
