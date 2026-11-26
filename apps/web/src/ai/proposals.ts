import type { StructuredExtraction } from '@dks/shared';
import { formatLongDate } from '@dks/shared';

/** Review state of one suggestion. Nothing is written to the user's notes until it is `accepted` and "Apply selected" is pressed. */
export type ProposalStatus = 'proposed' | 'accepted' | 'dismissed' | 'applied';

export interface TaskProposal { id: string; kind: 'task'; title: string; owner: string; due: string; dueDate: string | null; status: ProposalStatus; edited: boolean }
export interface DecisionProposal { id: string; kind: 'decision'; text: string; status: ProposalStatus; edited: boolean }
export interface FollowUpProposal { id: string; kind: 'followup'; text: string; owner: string; due: string; dueDate: string | null; status: ProposalStatus; edited: boolean }
export interface SummaryProposal { id: string; kind: 'summary'; text: string; status: ProposalStatus; edited: boolean }
export interface TagProposal { name: string; status: ProposalStatus }

export type ItemProposal = TaskProposal | DecisionProposal | FollowUpProposal | SummaryProposal;

let n = 0;
const pid = () => `p${++n}`;

export function proposalsFromExtraction(e: StructuredExtraction): Array<TaskProposal | DecisionProposal | FollowUpProposal> {
  return [
    ...e.tasks.map<TaskProposal>((t) => ({ id: pid(), kind: 'task', title: t.title, owner: t.owner ?? '', due: t.due ?? '', dueDate: t.dueDate ?? null, status: 'proposed', edited: false })),
    ...e.decisions.map<DecisionProposal>((d) => ({ id: pid(), kind: 'decision', text: d.text, status: 'proposed', edited: false })),
    ...e.followUps.map<FollowUpProposal>((f) => ({ id: pid(), kind: 'followup', text: f.text, owner: f.owner ?? '', due: f.due ?? '', dueDate: f.dueDate ?? null, status: 'proposed', edited: false })),
  ];
}
export const summaryProposal = (text: string): SummaryProposal => ({ id: pid(), kind: 'summary', text, status: 'proposed', edited: false });

const dueText = (due: string, dueDate: string | null) => (due ? `due ${due}${dueDate ? ` (${formatLongDate(dueDate, 'en-GB').replace(/^\w+,\s*/, '')})` : ''}` : '');

/** The plain text of the bullet that gets created when a proposal is applied (the user's edits are included). */
export function proposalToBullet(p: ItemProposal): { content: string; nodeType: 'task' | 'decision' | 'text' } {
  switch (p.kind) {
    case 'task': {
      const meta = [p.owner.trim() && `owner: ${p.owner.trim()}`, dueText(p.due.trim(), p.dueDate)].filter(Boolean).join(', ');
      return { content: `${p.title.trim()}${meta ? ` (${meta})` : ''}`, nodeType: 'task' };
    }
    case 'followup': {
      const meta = [p.owner.trim() && `owner: ${p.owner.trim()}`, dueText(p.due.trim(), p.dueDate)].filter(Boolean).join(', ');
      return { content: `Follow up: ${p.text.trim()}${meta ? ` (${meta})` : ''}`, nodeType: 'task' };
    }
    case 'decision':
      return { content: p.text.trim(), nodeType: 'decision' };
    case 'summary':
      return { content: `Summary: ${p.text.trim()}`, nodeType: 'text' };
  }
}
