/** Business constants shared by API and web. Changing these is a code change (see README "Configuration"). */

export const NODE_TYPES = ['text', 'task', 'meeting', 'idea', 'decision', 'link'] as const;
export type NodeType = (typeof NODE_TYPES)[number];

/** Label + icon for each node type. Icons are always shown together with the text label (never colour alone). */
export const NODE_TYPE_META: Record<NodeType, { label: string; icon: string }> = {
  text: { label: 'Text', icon: '¶' },
  task: { label: 'Task', icon: '☑' },
  meeting: { label: 'Meeting', icon: '👥' },
  idea: { label: 'Idea', icon: '💡' },
  decision: { label: 'Decision', icon: '⚖' },
  link: { label: 'Link', icon: '🔗' },
};

/** Fixed tag categories used for AI classification and seeded into every workspace. */
export const TAG_CATEGORIES = ['Product', 'Engineering', 'Meeting', 'Ideas', 'Tasks', 'Personal'] as const;
export type TagCategory = (typeof TAG_CATEGORIES)[number];

export const LIMITS = {
  contentMax: 10_000,
  tagNameMax: 40,
  tagsPerNodeMax: 12,
  pushBatchMax: 100,
  pullPageDefault: 200,
  pullPageMax: 500,
  aiInputMax: 20_000,
  searchResultsMax: 200,
} as const;

export const AI_KINDS = ['summarize', 'extract', 'classify'] as const;
export type AIKind = (typeof AI_KINDS)[number];

/** Sync retry policy (documented in docs/sync-and-conflicts.md). */
export const SYNC_BACKOFF = { baseMs: 1_000, factor: 2, maxMs: 30_000, jitter: 0.2 } as const;
export const SYNC_POLL_INTERVAL_MS = 15_000;
