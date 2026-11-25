import { Fragment, type ReactNode } from 'react';

/**
 * Basic Markdown subset: **bold**, *italic* / _italic_, `code`, [text](https://link).
 * Rendered as React elements (never innerHTML), and links are limited to http(s)/mailto, so note content cannot inject markup.
 */
const PATTERNS: Array<{ re: RegExp; render: (m: RegExpExecArray, key: string) => ReactNode }> = [
  {
    re: /\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/,
    render: (m, key) => (
      <a key={key} href={m[2]} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>
        {renderInline(m[1]!, key)}
      </a>
    ),
  },
  { re: /`([^`\n]+)`/, render: (m, key) => <code key={key}>{m[1]}</code> },
  { re: /\*\*((?:[^*\n]|\*(?!\*))+?)\*\*|__([^_\n]+?)__/, render: (m, key) => <strong key={key}>{renderInline((m[1] ?? m[2])!, key)}</strong> },
  { re: /(?<![*\w])\*([^*\s][^*\n]*?)\*(?!\*)|(?<![_\w])_([^_\s][^_\n]*?)_(?![_\w])/, render: (m, key) => <em key={key}>{renderInline((m[1] ?? m[2])!, key)}</em> },
];

export function renderInline(text: string, keyPrefix = 'm'): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  let i = 0;
  while (rest) {
    let best: { idx: number; len: number; node: ReactNode } | null = null;
    for (const p of PATTERNS) {
      const m = p.re.exec(rest);
      if (m && (best === null || m.index < best.idx)) best = { idx: m.index, len: m[0].length, node: p.render(m, `${keyPrefix}-${i}`) };
    }
    if (!best) {
      out.push(<Fragment key={`${keyPrefix}-t${i}`}>{rest}</Fragment>);
      break;
    }
    if (best.idx > 0) out.push(<Fragment key={`${keyPrefix}-p${i}`}>{rest.slice(0, best.idx)}</Fragment>);
    out.push(best.node);
    rest = rest.slice(best.idx + best.len);
    i++;
  }
  return out;
}

export function Markdown({ text }: { text: string }) {
  return <>{renderInline(text)}</>;
}
