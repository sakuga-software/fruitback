/**
 * A reply as the worker writes it under a note (FRU-257, `reply-text.ts` of the worker): a first line
 * in Markdown with the name and what the worker knows of the person (`**Ana** via Fruitback · member
 * of Acme`), then what they typed, quoted, or the line of an edit, a withdrawal, a move or a verdict.
 *
 * The Activity of a note shows the name as the author and the text as it was typed (FRU-775), as the
 * thread of the widget does (`replyFromPage`, `editFromPage` and `verdictFromPage` of its
 * `overlay.ts`). The expressions are the same: the console does not depend on the widget. Any other
 * comment is `undefined`, and is shown as it is, less its marks of Markdown (`readable`).
 *
 * WARNING: a person who comments in the tracker can type the same first line. The console then shows
 * the name they typed: they are people of the team of the site, who can change the issue too.
 */

/** What a reply of the worker says: a reply, or the line of an edit, a withdrawal, a move or a verdict. */
export type ReplyKind = 'reply' | 'edited' | 'withdrawn' | 'moved' | 'fixed' | 'wrong';

/** `name` and `who` as the line wrote them; `text`, what the person typed, unquoted, or empty. */
export type ReplyLine = { name: string; who: string; kind: ReplyKind; text: string };

const FROM_PAGE = /^\*\*([^*\n]+)\*\* via Fruitback · ([^\n]+)\n\n((?:>(?: [^\n]*)?(?:\n|$))+)$/u;
const EDITED =
  /^\*\*([^*\n]+)\*\* via Fruitback · ([^\n]+)\n(?:Edited the note|A modifié la note)(?:\n\n((?:>(?: [^\n]*)?(?:\n|$))+))?$/u;
const WITHDREW = /^\*\*([^*\n]+)\*\* via Fruitback · ([^\n]+)\n(?:Withdrew the note|A retiré la note)$/u;
const MOVED =
  /^\*\*([^*\n]+)\*\* via Fruitback · ([^\n]+)\n(?:Moved the note|A déplacé la note)\n\n> [^\n]*(?:\n\n```fruitback-place\n[A-Za-z0-9_-]+\n```)?$/u;
const VERDICT = new RegExp(
  '^\\*\\*([^*\\n]+)\\*\\* via Fruitback · ([^\\n]+)\\n' +
    '(Checked: looks fixed|Vérifié : semble corrigé|Reopened: still wrong|Rouvert : toujours faux)' +
    '(?:\\n\\n((?:>(?: [^\\n]*)?(?:\\n|$))+))?$',
  'u',
);

/** The lines of a quote, without their `>`. */
function unquoted(quote: string | undefined): string {
  return (quote ?? '')
    .replace(/\n$/u, '')
    .split('\n')
    .map((line) => line.replace(/^> ?/u, ''))
    .join('\n');
}

/** The reply of the worker that `body` holds, or `undefined` for any other comment. */
export function replyLineOf(body: string): ReplyLine | undefined {
  const text = body.replace(/\r\n?/gu, '\n');
  const reply = FROM_PAGE.exec(text);
  if (reply !== null) return { name: reply[1] ?? '', who: reply[2] ?? '', kind: 'reply', text: unquoted(reply[3]) };
  const verdict = VERDICT.exec(text);
  if (verdict !== null) {
    const fixed = verdict[3]?.startsWith('Checked') === true || verdict[3]?.startsWith('Vérifié') === true;

    return {
      name: verdict[1] ?? '',
      who: verdict[2] ?? '',
      kind: fixed ? 'fixed' : 'wrong',
      text: unquoted(verdict[4]),
    };
  }
  // In a tracker an edit holds its new text, quoted (FRU-605): the Activity keeps it under the words.
  // The worker's own store writes none, and its History holds the text of before.
  const edited = EDITED.exec(text);
  if (edited !== null)
    return { name: edited[1] ?? '', who: edited[2] ?? '', kind: 'edited', text: unquoted(edited[3]) };
  // A move quotes the element it points at now: a selector, which the panel keeps under « Technical
  // details » (FRU-687). The Activity says the move alone, as the widget does.
  for (const [kind, expression] of [
    ['withdrawn', WITHDREW],
    ['moved', MOVED],
  ] as const) {
    const match = expression.exec(text);
    if (match !== null) return { name: match[1] ?? '', who: match[2] ?? '', kind, text: '' };
  }

  return undefined;
}
