import { v4 as uuidv4, v5 as uuidv5, validate as uuidValidate } from 'uuid';

/** Client-generated, globally unique, stable for the whole life of a record. */
export function newId(): string {
  return uuidv4();
}

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && uuidValidate(v);
}

/**
 * Deterministic id of a daily page: uuidv5(date, namespace = workspaceId).
 * Two devices that both create "today" offline derive the SAME id, so "one page per date" never needs a merge.
 */
export function dailyNoteId(workspaceId: string, date: string): string {
  return uuidv5(date, workspaceId);
}

/** Deterministic id for server-derived rows (e.g. the REST device of a workspace). */
export function derivedId(namespace: string, name: string): string {
  return uuidv5(name, namespace);
}
