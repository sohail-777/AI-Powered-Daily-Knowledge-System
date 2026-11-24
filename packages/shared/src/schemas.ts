import { z } from 'zod';
import { AI_KINDS, LIMITS, NODE_TYPES, TAG_CATEGORIES } from './constants';
import { CONFLICT_KINDS } from './conflict';
import { isDateKey } from './dates';
import { POSITION_RE } from './fractional';

/* ------------------------------------------------------------------ primitives */
export const UuidSchema = z.string().uuid();
export const DateKeySchema = z.string().refine(isDateKey, 'Expected a calendar date YYYY-MM-DD');
export const NodeTypeSchema = z.enum(NODE_TYPES);
export const PositionSchema = z.string().min(1).max(64).regex(POSITION_RE).refine((p) => !p.endsWith('0'), 'position must not end with 0');
export const ContentSchema = z.string().max(LIMITS.contentMax);
export const TagNameSchema = z.string().trim().min(1).max(LIMITS.tagNameMax);
export const TagsSchema = z.array(TagNameSchema).max(LIMITS.tagsPerNodeMax);

/* ------------------------------------------------------------------ auth */
export const LoginSchema = z.object({ email: z.string().trim().email().max(254), password: z.string().min(1).max(200) });
export const RegisterSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(200),
  displayName: z.string().trim().min(1).max(80),
});

/* ------------------------------------------------------------------ nodes on the wire */
export const WireNodeSchema = z.object({
  id: UuidSchema,
  noteDate: DateKeySchema,
  parentId: UuidSchema.nullable(),
  position: PositionSchema,
  nodeType: NodeTypeSchema,
  content: ContentSchema,
  done: z.boolean(),
  collapsed: z.boolean(),
  tags: TagsSchema,
  linkTargetId: UuidSchema.nullable(),
  aiOutputId: UuidSchema.nullable(),
  deleted: z.boolean(),
  version: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type WireNode = z.infer<typeof WireNodeSchema>;

export const WireNoteSchema = z.object({ id: UuidSchema, date: DateKeySchema, version: z.number().int().nonnegative() });
export type WireNote = z.infer<typeof WireNoteSchema>;

/* ------------------------------------------------------------------ sync operations */
const Placement = z.object({ parentId: UuidSchema.nullable(), position: PositionSchema });
export type Placement = z.infer<typeof Placement>;

export const NodePatchSchema = z
  .object({
    content: ContentSchema,
    nodeType: NodeTypeSchema,
    done: z.boolean(),
    collapsed: z.boolean(),
    tags: TagsSchema,
    /** When set together with `tags`, tags added by this patch are recorded as AI-provenance rows. */
    tagsAiOutputId: UuidSchema.nullable(),
    linkTargetId: UuidSchema.nullable(),
    placement: Placement,
  })
  .partial()
  .strict();
export type NodePatch = z.infer<typeof NodePatchSchema>;

const OpBase = { opId: UuidSchema, ts: z.number().int().nonnegative() };

export const SyncOpSchema = z.discriminatedUnion('type', [
  z.object({ ...OpBase, type: z.literal('note.ensure'), date: DateKeySchema }),
  z.object({
    ...OpBase,
    type: z.literal('node.create'),
    nodeId: UuidSchema,
    node: z.object({
      noteDate: DateKeySchema,
      parentId: UuidSchema.nullable(),
      position: PositionSchema,
      nodeType: NodeTypeSchema,
      content: ContentSchema,
      done: z.boolean(),
      collapsed: z.boolean(),
      tags: TagsSchema,
      linkTargetId: UuidSchema.nullable(),
      aiOutputId: UuidSchema.nullable(),
    }),
  }),
  z.object({
    ...OpBase,
    type: z.literal('node.update'),
    nodeId: UuidSchema,
    baseVersion: z.number().int().nonnegative(),
    patch: NodePatchSchema.refine((p) => Object.keys(p).length > 0, 'empty patch'),
  }),
  z.object({ ...OpBase, type: z.literal('node.delete'), nodeId: UuidSchema, baseVersion: z.number().int().nonnegative() }),
]);
export type SyncOp = z.infer<typeof SyncOpSchema>;

export const PushRequestSchema = z.object({
  deviceId: UuidSchema,
  deviceLabel: z.string().trim().max(80).optional(),
  ops: z.array(SyncOpSchema).min(1).max(LIMITS.pushBatchMax),
});
export type PushRequest = z.infer<typeof PushRequestSchema>;

export const OP_RESULT_STATUS = ['applied', 'noop', 'conflict', 'rejected', 'duplicate'] as const;
export type OpResultStatus = (typeof OP_RESULT_STATUS)[number];
export interface OpResult {
  opId: string;
  status: OpResultStatus;
  /** Server change sequence produced by this op (absent for noop/rejected). */
  version?: number;
  reason?: string;
}
export interface PushResponse {
  results: OpResult[];
  serverCursor: number;
}

export const PullQuerySchema = z.object({
  deviceId: UuidSchema,
  cursor: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().positive().max(LIMITS.pullPageMax).default(LIMITS.pullPageDefault),
});

export const WireConflictSchema = z.object({
  id: UuidSchema,
  kind: z.enum(CONFLICT_KINDS),
  nodeId: UuidSchema,
  noteDate: DateKeySchema.nullable(),
  field: z.string().nullable(),
  /** The value that did NOT win (what the user typed on this device). */
  yourValue: z.unknown(),
  /** What the node holds now (undefined when the node was deleted). */
  currentValue: z.unknown(),
  createdAt: z.string(),
});
export type WireConflict = z.infer<typeof WireConflictSchema>;

export interface PullResponse {
  nodes: WireNode[];
  notes: WireNote[];
  conflicts: WireConflict[];
  /** Cursor to send next time. Only ever moves forward. */
  cursor: number;
  hasMore: boolean;
}

/* ------------------------------------------------------------------ search */
export const SearchQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  from: DateKeySchema.optional(),
  to: DateKeySchema.optional(),
  type: NodeTypeSchema.optional(),
  tag: TagNameSchema.optional(),
  limit: z.coerce.number().int().positive().max(LIMITS.searchResultsMax).default(50),
});
export type SearchQuery = z.infer<typeof SearchQuerySchema>;

export interface SearchHit {
  nodeId: string;
  noteDate: string;
  nodeType: (typeof NODE_TYPES)[number];
  content: string;
  tags: string[];
  done: boolean;
}

/* ------------------------------------------------------------------ AI */
const ShortText = (max: number) => z.string().trim().min(1).max(max);

export const ExtractedTaskSchema = z
  .object({
    title: ShortText(300),
    owner: ShortText(80).nullable(),
    /** Raw phrase from the note, e.g. "Friday". */
    due: ShortText(60).nullable(),
    /** Resolved ISO date, filled by the service from the note date (providers may omit it). */
    dueDate: DateKeySchema.nullable().optional(),
  })
  .strict();
export const ExtractedDecisionSchema = z.object({ text: ShortText(300) }).strict();
export const ExtractedFollowUpSchema = z
  .object({ text: ShortText(300), owner: ShortText(80).nullable(), due: ShortText(60).nullable(), dueDate: DateKeySchema.nullable().optional() })
  .strict();

export const StructuredExtractionSchema = z
  .object({
    tasks: z.array(ExtractedTaskSchema).max(25),
    decisions: z.array(ExtractedDecisionSchema).max(25),
    followUps: z.array(ExtractedFollowUpSchema).max(25),
  })
  .strict();
export type StructuredExtraction = z.infer<typeof StructuredExtractionSchema>;

export const SummarySchema = z.string().trim().min(1).max(1500);
export const ClassificationSchema = z
  .array(z.enum(TAG_CATEGORIES))
  .max(4)
  .refine((a) => new Set(a).size === a.length, 'duplicate tags');

/** What is stored in ai_outputs.output (jsonb) for each job kind. */
export const AIOutputSchemas = {
  summarize: z.object({ summary: SummarySchema }).strict(),
  extract: StructuredExtractionSchema,
  classify: z.object({ tags: ClassificationSchema }).strict(),
} as const;

export const AIRequestSchema = z.object({
  noteDate: DateKeySchema,
  input: z.string().trim().min(1, 'Nothing to analyse').max(LIMITS.aiInputMax),
  /** Optional: id of the bullet the request is scoped to (soft reference, may not be synced yet). */
  sourceNodeId: UuidSchema.nullable().optional(),
});
export type AIRequest = z.infer<typeof AIRequestSchema>;

export const AI_ERROR_CODES = ['AI_TIMEOUT', 'AI_PROVIDER_ERROR', 'AI_INVALID_OUTPUT'] as const;
export type AIErrorCode = (typeof AI_ERROR_CODES)[number];

export interface AIOutputDTO {
  id: string;
  jobId: string;
  kind: (typeof AI_KINDS)[number];
  noteDate: string;
  provider: string;
  output: unknown;
  cached: boolean;
  createdAt: string;
  appliedAt: string | null;
}

/** The provider contract required by the brief. */
export interface AIProvider {
  readonly name: string;
  readonly model?: string;
  summarize(input: string, opts?: AICallOptions): Promise<string>;
  extractStructuredData(input: string, opts?: AICallOptions): Promise<StructuredExtraction>;
  classify(input: string, opts?: AICallOptions): Promise<string[]>;
}
export interface AICallOptions {
  signal?: AbortSignal;
  /** Fault injection, honoured only by the mock provider and never in production. */
  fault?: 'timeout' | 'error' | 'invalid';
}

/* ------------------------------------------------------------------ errors */
export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}
