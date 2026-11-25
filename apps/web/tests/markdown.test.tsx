import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { Markdown } from '../src/domain/markdown';

const html = (t: string) => render(<Markdown text={t} />).container.innerHTML;

describe('basic Markdown', () => {
  it('renders bold, italic, code and links', () => {
    expect(html('a **bold** and *it* and _it2_')).toBe('a <strong>bold</strong> and <em>it</em> and <em>it2</em>');
    expect(html('use `npm test`')).toBe('use <code>npm test</code>');
    const a = render(<Markdown text="see [docs](https://example.com/x?y=1)" />).container.querySelector('a')!;
    expect(a.getAttribute('href')).toBe('https://example.com/x?y=1');
    expect(a.getAttribute('rel')).toContain('noopener');
    expect(a.getAttribute('target')).toBe('_blank');
  });
  it('nests emphasis inside links and bold', () => {
    expect(html('**a *b* c**')).toBe('<strong>a <em>b</em> c</strong>');
    expect(html('[**hi**](https://x.io)')).toContain('<strong>hi</strong>');
  });
  it('never creates HTML or unsafe links from note text', () => {
    expect(html('<img src=x onerror=alert(1)>')).toBe('&lt;img src=x onerror=alert(1)&gt;');
    expect(html('[x](javascript:alert(1))')).not.toContain('<a');
    expect(html('[x](data:text/html;base64,AAAA)')).not.toContain('<a');
  });
  it('leaves unmatched markers and snake_case alone', () => {
    expect(html('5 * 3 = 15')).toBe('5 * 3 = 15');
    expect(html('snake_case_name')).toBe('snake_case_name');
    expect(html('**unclosed')).toBe('**unclosed');
  });
});
