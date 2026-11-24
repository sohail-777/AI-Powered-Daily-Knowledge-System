import { describe, expect, it } from 'vitest';
import { addDays, isDateKey, resolveDuePhrase, toDateKey } from '../src/dates';
import { dailyNoteId, newId } from '../src/ids';
import { AIOutputSchemas, ClassificationSchema, PushRequestSchema, StructuredExtractionSchema } from '../src/schemas';

describe('dates', () => {
  it('validates real calendar dates only', () => {
    expect(isDateKey('2026-11-24')).toBe(true);
    expect(isDateKey('2026-02-30')).toBe(false);
    expect(isDateKey('24-11-2026')).toBe(false);
  });
  it('adds days across month and year boundaries', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
    expect(toDateKey(new Date(2026, 10, 6))).toBe('2026-11-06');
  });
  it('resolves due phrases relative to the note date (2026-11-24 is a Tuesday)', () => {
    expect(resolveDuePhrase('Friday', '2026-11-24')).toBe('2026-11-27');
    expect(resolveDuePhrase('tomorrow', '2026-11-24')).toBe('2026-11-25');
    expect(resolveDuePhrase('Tuesday', '2026-11-24')).toBe('2026-11-24');
    expect(resolveDuePhrase('next Tuesday', '2026-11-24')).toBe('2026-12-01');
    expect(resolveDuePhrase('someday', '2026-11-24')).toBeNull();
  });
});

describe('ids', () => {
  it('daily note id is deterministic per workspace+date', () => {
    const ws = newId();
    expect(dailyNoteId(ws, '2026-11-24')).toBe(dailyNoteId(ws, '2026-11-24'));
    expect(dailyNoteId(ws, '2026-11-24')).not.toBe(dailyNoteId(ws, '2026-11-25'));
    expect(dailyNoteId(ws, '2026-11-24')).not.toBe(dailyNoteId(newId(), '2026-11-24'));
  });
});

describe('schemas', () => {
  it('extraction schema rejects unknown keys and wrong shapes', () => {
    expect(StructuredExtractionSchema.safeParse({ tasks: [], decisions: [], followUps: [] }).success).toBe(true);
    expect(StructuredExtractionSchema.safeParse({ tasks: [], decisions: [], followUps: [], extra: 1 }).success).toBe(false);
    expect(StructuredExtractionSchema.safeParse({ tasks: [{ title: '' , owner: null, due: null }], decisions: [], followUps: [] }).success).toBe(false);
    expect(StructuredExtractionSchema.safeParse({ tasks: 'nope' }).success).toBe(false);
  });
  it('classification only accepts the fixed categories, without duplicates', () => {
    expect(ClassificationSchema.safeParse(['Engineering', 'Tasks']).success).toBe(true);
    expect(ClassificationSchema.safeParse(['Engineering', 'Engineering']).success).toBe(false);
    expect(ClassificationSchema.safeParse(['Cooking']).success).toBe(false);
  });
  it('summary output must be non-empty text', () => {
    expect(AIOutputSchemas.summarize.safeParse({ summary: '   ' }).success).toBe(false);
  });
  it('push request enforces ids, op shape and batch size', () => {
    const op = { opId: newId(), type: 'node.delete', nodeId: newId(), baseVersion: 0, ts: 1 };
    expect(PushRequestSchema.safeParse({ deviceId: newId(), ops: [op] }).success).toBe(true);
    expect(PushRequestSchema.safeParse({ deviceId: newId(), ops: [] }).success).toBe(false);
    expect(PushRequestSchema.safeParse({ deviceId: 'x', ops: [op] }).success).toBe(false);
    expect(PushRequestSchema.safeParse({ deviceId: newId(), ops: [{ ...op, type: 'node.explode' }] }).success).toBe(false);
  });
});
