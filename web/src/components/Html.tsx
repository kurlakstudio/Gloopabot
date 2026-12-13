import { Fragment, type ReactNode } from 'react';

// Строки бота размечены HTML Telegram: <b>, <i>, <code>, <s>, <u>, <a href>. На сайте текст сводок,
// справочника и уведомлений показываем с той же разметкой, но не вставляем HTML как есть:
// разбираем сами и рисуем только эти теги, остальное — текст. Переводы строк — <br>.

const TAG = /<\/?(b|strong|i|em|code|s|u|a)(\s[^>]*)?>|<br\s*\/?>/gi;
const INLINE: Record<string, keyof JSX.IntrinsicElements> = { b: 'b', strong: 'b', i: 'i', em: 'i', code: 'code', s: 's', u: 'u', a: 'span' };

/** Текст с тегами → React-узлы (теги вне списка выводятся как текст без угловых скобок). */
export function htmlToNodes(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const stack: { tag: keyof JSX.IntrinsicElements; children: ReactNode[] }[] = [];
  const push = (node: ReactNode) => (stack.length ? stack[stack.length - 1].children : out).push(node);
  let key = 0;
  const pushText = (s: string) => {
    if (!s) return;
    const lines = s.split('\n');
    lines.forEach((line, i) => {
      if (i) push(<br key={`br${key++}`} />);
      if (line) push(line);
    });
  };
  let last = 0;
  for (const m of text.matchAll(TAG)) {
    pushText(text.slice(last, m.index));
    last = m.index! + m[0].length;
    if (/^<br/i.test(m[0])) { push(<br key={`br${key++}`} />); continue; }
    const name = m[1].toLowerCase();
    if (m[0].startsWith('</')) {
      const open = stack.pop();
      if (open) { const Tag = open.tag; push(<Tag key={`t${key++}`}>{open.children}</Tag>); }
    } else {
      stack.push({ tag: INLINE[name], children: [] });
    }
  }
  pushText(text.slice(last));
  while (stack.length) { const open = stack.pop()!; const Tag = open.tag; push(<Tag key={`t${key++}`}>{open.children}</Tag>); }
  return out;
}

/** Абзац с разметкой бота. */
export function Html({ text, className }: { text: string; className?: string }) {
  return <p className={className}>{htmlToNodes(text).map((n, i) => <Fragment key={i}>{n}</Fragment>)}</p>;
}
