import { TAG_CATEGORIES, type AICallOptions, type AIProvider, type StructuredExtraction } from '@dks/shared';
import { ProviderError } from './errors';

/**
 * MockProvider: deterministic, rule-based, offline. It is a DOCUMENTED stand-in for a real model (see docs/ai-integration.md):
 * the rules below are simple heuristics, not intelligence. It exists so the whole review flow (schema validation, timeouts,
 * provenance, apply) is demonstrable without a key and is fully testable.
 */

const STOP_OWNERS = new Set(['We', 'I', 'They', 'The', 'It', 'This', 'That', 'He', 'She', 'You', 'There', 'Everyone', 'Someone', 'Team', 'Also', 'Then', 'Next']);
const DAY = '(?:next\\s+)?(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?|today|tomorrow|eod|end of day';
const DUE_RE = new RegExp(`\\b(?:by|due|before|on)\\s+(${DAY})\\b`, 'i');
const OWNER_RE = /^(?:@)?([A-Z][a-z]{1,20})\s+(?:will|to|should|is going to|needs to|must|can you|has to)\s+(.+)$/;
const DECISION_RE = /\b(decided|decision|agreed|settled on|go with|going with|chose|chosen|select|selected|choose)\b/i;
const FOLLOWUP_RE = /\b(follow[- ]?up|circle back|check back|revisit|waiting (?:on|for)|ping|remind|pending)\b/i;
const IMPERATIVE_RE = /^(finish|complete|write|review|send|prepare|update|fix|schedule|draft|create|build|implement|finali[sz]e|submit|book|call|email|ship|deploy|test|document|refactor|set up|add|migrate|design|plan)\b/i;
const NEED_RE = /\b(need(?:s)? to|have to|has to|must|todo|to-do)\b/i;

const KEYWORDS: Record<(typeof TAG_CATEGORIES)[number], string[]> = {
  Product: ['product', 'roadmap', 'feature', 'customer', 'user story', 'launch', 'release', 'pricing', 'ux', 'design', 'career vault', 'requirements'],
  Engineering: ['engineering', 'database', 'schema', 'api', 'apis', 'backend', 'frontend', 'code', 'bug', 'deploy', 'architecture', 'server', 'postgres', 'postgresql', 'sql', 'sync', 'indexeddb', 'react', 'migration', 'test', 'tests'],
  Meeting: ['discussed', 'meeting', 'standup', 'agenda', 'attendees', 'minutes', '1:1', 'call with', 'retro', 'sync call', 'workshop'],
  Ideas: ['idea', 'what if', 'maybe', 'brainstorm', 'concept', 'explore', 'could we', 'thinking about', 'prototype'],
  Tasks: ['todo', 'task', 'finish', 'complete', 'deadline', 'due', 'will handle', 'need to', 'follow up', 'by friday', 'by monday'],
  Personal: ['personal', 'family', 'gym', 'health', 'groceries', 'birthday', 'weekend', 'trip', 'home', 'dinner'],
};

const clean = (s: string) => s.replace(/^[\s\-*•\d.)\[\]xX]+/, '').replace(/\*\*|__/g, '').trim();
const sentences = (input: string): string[] =>
  input.split(/\n+|(?<=[.!?])\s+/).map(clean).filter((s) => s.length > 2);
const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
const strip = (s: string) => s.replace(/[.!?]+$/, '').trim();

function takeDue(sentence: string): { text: string; due: string | null } {
  const m = DUE_RE.exec(sentence);
  if (!m) return { text: strip(sentence), due: null };
  const due = m[1]!.replace(/^./, (c) => c.toUpperCase());
  return { text: strip(sentence.replace(m[0], '').replace(/\s{2,}/g, ' ').replace(/\s+([,.;])/g, '$1')), due };
}

export class MockProvider implements AIProvider {
  readonly name = 'mock';
  readonly model = 'rules-v1';

  private async fault(opts?: AICallOptions): Promise<void> {
    if (opts?.fault === 'error') throw new ProviderError('Mock provider simulated failure (503)', 503);
    if (opts?.fault === 'timeout') {
      await new Promise<void>((_, reject) => {
        if (opts.signal?.aborted) return reject(new ProviderError('aborted'));
        opts.signal?.addEventListener('abort', () => reject(new ProviderError('aborted')), { once: true });
      });
    }
  }

  async summarize(input: string, opts?: AICallOptions): Promise<string> {
    await this.fault(opts);
    if (opts?.fault === 'invalid') return '   ';
    const ss = sentences(input);
    if (ss.length <= 3) return ss.join(' ').slice(0, 600);
    const scored = ss.map((s, i) => {
      let score = i === 0 ? 1 : 0;
      if (DECISION_RE.test(s)) score += 3;
      if (DUE_RE.test(s) || NEED_RE.test(s) || OWNER_RE.test(s)) score += 2;
      if (/\d/.test(s)) score += 1;
      if (FOLLOWUP_RE.test(s)) score += 1;
      return { s, i, score };
    });
    const top = [...scored].sort((a, b) => b.score - a.score || a.i - b.i).slice(0, 4).sort((a, b) => a.i - b.i);
    return top.map((t) => (/[.!?]$/.test(t.s) ? t.s : `${t.s}.`)).join(' ').slice(0, 900);
  }

  async extractStructuredData(input: string, opts?: AICallOptions): Promise<StructuredExtraction> {
    await this.fault(opts);
    if (opts?.fault === 'invalid') return { tasks: 'not-an-array' } as never;
    const out: StructuredExtraction = { tasks: [], decisions: [], followUps: [] };
    const seen = new Set<string>();
    const once = (k: string) => (seen.has(k.toLowerCase()) ? false : (seen.add(k.toLowerCase()), true));

    for (const raw of sentences(input)) {
      if (DECISION_RE.test(raw)) {
        const text = cap(strip(raw.replace(/^decision:\s*/i, '')));
        if (once(text) && out.decisions.length < 25) out.decisions.push({ text: text.slice(0, 300) });
        continue;
      }
      const { text, due } = takeDue(raw);
      if (FOLLOWUP_RE.test(raw)) {
        const o = OWNER_RE.exec(text);
        const t = cap(text);
        if (once(t) && out.followUps.length < 25) out.followUps.push({ text: t.slice(0, 300), owner: o && !STOP_OWNERS.has(o[1]!) ? o[1]! : null, due });
        continue;
      }
      const owned = OWNER_RE.exec(text);
      if (owned && !STOP_OWNERS.has(owned[1]!)) {
        const title = cap(strip(owned[2]!));
        if (once(title) && out.tasks.length < 25) out.tasks.push({ title: title.slice(0, 300), owner: owned[1]!, due });
        continue;
      }
      if (IMPERATIVE_RE.test(text) || NEED_RE.test(text)) {
        const title = cap(text.replace(/^(?:we|i)\s+(?:need to|have to|must)\s+/i, ''));
        if (once(title) && out.tasks.length < 25) out.tasks.push({ title: title.slice(0, 300), owner: null, due });
      }
    }
    return out;
  }

  async classify(input: string, opts?: AICallOptions): Promise<string[]> {
    await this.fault(opts);
    if (opts?.fault === 'invalid') return ['Cooking'];
    const text = input.toLowerCase();
    const scores = TAG_CATEGORIES.map((c, order) => {
      let hits = 0;
      for (const k of KEYWORDS[c]) {
        const re = new RegExp(`(?:^|[^a-z0-9])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-z0-9])`, 'g');
        hits += (text.match(re) ?? []).length;
      }
      return { c, hits, order };
    });
    return scores.filter((s) => s.hits > 0).sort((a, b) => b.hits - a.hits || a.order - b.order).slice(0, 3).map((s) => s.c);
  }
}
