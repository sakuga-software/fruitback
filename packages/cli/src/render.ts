/**
 * The answers of the tools as lines a person reads in a terminal.
 *
 * WARNING: the text of a note comes from a visitor of the site. Every value goes through `clean`
 * before it is printed: an escape sequence in a note can move the cursor, change the title of the
 * terminal or hide the lines before it.
 */

/**
 * The C0 controls but the tab and the new line, DEL, the C1 controls, and the marks that change the
 * direction of the text (the bidirectional overrides and isolates). A carriage return is one: it
 * lets a line print over the line before it.
 */
function unsafe(code: number): boolean {
  return (
    (code < 0x20 && code !== 0x09 && code !== 0x0a) ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

export function clean(value: unknown): string {
  let kept = '';
  for (const character of String(value ?? '')) {
    if (!unsafe(character.codePointAt(0) ?? 0)) kept += character;
  }

  return kept;
}

/** One line: new lines and tabs become spaces, and a long line ends with `…`. */
export function oneLine(value: unknown, width: number): string {
  const line = clean(value).replace(/\s+/gu, ' ').trim();

  return line.length > width ? `${line.slice(0, width - 1)}…` : line;
}

type Entry = Record<string, unknown>;

function record(value: unknown): Entry {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Entry) : {};
}

function statusOf(entry: Entry): string {
  const named = [entry.stateName, entry.status, entry.stage].find((value) => typeof value === 'string' && value !== '');

  return clean(named ?? '');
}

/** A row of `notes list`: the id, the status, where, and the first words. */
export function noteRow(entry: Entry): string {
  if (entry.kind === 'task') {
    const task = record(entry.task);

    return [
      clean(entry.id),
      clean(entry.identifier),
      statusOf(entry),
      '(task)',
      oneLine(task.title ?? task.text, 80),
    ].join('  ');
  }
  const note = record(entry.note);
  const page = record(note.page);

  return [
    clean(entry.id),
    clean(entry.identifier),
    statusOf(entry),
    oneLine(page.path ?? page.url, 40),
    oneLine(note.text, 80),
  ].join('  ');
}

/** A note or a task with all its fields, for `notes show`. */
export function noteDetail(answer: Entry): string[] {
  const entry = record(answer.note ?? answer.task);
  const lines: string[] = [];
  const add = (label: string, value: unknown): void => {
    if (value !== undefined && value !== null && value !== '') lines.push(`${label}: ${clean(value)}`);
  };
  add('Id', entry.id);
  add('Reference', entry.identifier);
  add('Site', entry.site);
  add('Status', statusOf(entry));
  if (entry.kind === 'task' || answer.task !== undefined) {
    const task = record(entry.task);
    add('Title', task.title);
    add('By', record(task.reporter).name);
    fields(record(entry.fields), add);
    if (task.text !== undefined) lines.push('', ...clean(task.text).split('\n'));
  } else {
    const note = record(entry.note);
    const page = record(note.page);
    const anchor = record(note.anchor);
    const source = record(note.source);
    add('Page', page.url);
    add('Element', [...((anchor.hosts as unknown[] | undefined) ?? []), anchor.selector].filter(Boolean).join(' >>> '));
    add('Component', source.component);
    if (source.file !== undefined)
      add('File', source.line === undefined ? source.file : `${clean(source.file)}:${clean(source.line)}`);
    add('By', record(note.reporter).name);
    add('Written', note.createdAt);
    add('Picture', record(note.screenshot).url);
    fields(record(entry.task), add);
    lines.push('', ...clean(note.text).split('\n'));
  }
  const comments = Array.isArray(entry.comments) ? (entry.comments as Entry[]) : [];
  for (const comment of comments) {
    const author = `${clean(comment.author ?? 'someone')}${comment.by === 'agent' ? ' (agent)' : ''}`;
    lines.push('', `Reply from ${author}, ${clean(comment.createdAt)}:`, ...clean(comment.body).split('\n'));
  }

  return lines;
}

function fields(task: Entry, add: (label: string, value: unknown) => void): void {
  add('Assignee', record(task.assignee).name);
  add('Priority', task.priority);
  add('Due', task.dueOn);
  const labels = Array.isArray(task.labels)
    ? (task.labels as Entry[]).map((label) => clean(label.name)).join(', ')
    : '';
  add('Labels', labels);
  if (task.archived === true) add('Archived', 'yes');
}
