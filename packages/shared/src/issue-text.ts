/**
 * The words of an issue that a destination sets (FRU-744): a template of the title and of the
 * description, and the boxes of the technical details. `docs/decisions/worker.md`, « The settings of a
 * destination », is the model.
 *
 * - A template has variables in double braces and no logic: no condition, no loop, no filter.
 * - A variable that is empty writes nothing, and a line whose variables all came out empty goes. So
 *   « Component · {{component}} » goes away on a production build. A blank line of the template stays.
 * - The block of the note is never here: `buildIssueDescription` writes it after these words, always.
 */

/** Each variable a template may name, in the order the panel lists them. */
export const TEMPLATE_VARIABLES = [
  'note',
  'note.first_line',
  'page.url',
  'page.path',
  'page.title',
  'element',
  'component',
  'file',
  'reporter',
  'viewport',
  'browser',
  'site',
  'client',
] as const;
export type TemplateVariable = (typeof TEMPLATE_VARIABLES)[number];

/** The five lines of the technical details, each one a box of the panel. */
export const DETAIL_LINES = ['element', 'component', 'viewport', 'browser', 'reporter'] as const;
export type DetailLine = (typeof DETAIL_LINES)[number];

/** What a destination sets on the words of an issue. Each field is optional: absent is today's issue. */
export type IssueText = {
  template?: { title?: string; description?: string };
  details?: Partial<Record<DetailLine, boolean>>;
};

export const MAX_TEMPLATE_TITLE = 200;
export const MAX_TEMPLATE_DESCRIPTION = 4_000;

/**
 * Whether a box is ticked. Absent is today's description: every line, and no line « Browser », which
 * no description had before FRU-744.
 */
export function detailShown(details: IssueText['details'], line: DetailLine): boolean {
  return details?.[line] ?? line !== 'browser';
}

/**
 * Whatever stands in double braces, spaces around it allowed. `{{#if note}}` is one variable that does
 * not exist, so a condition or a loop is refused by its name, never written as text.
 */
// The group always takes part in a match: `match[1]` is a string, empty at the least.
const VARIABLE = /\{\{([^{}]*)\}\}/g;

/** The names a template uses, in order, each once. */
export function templateVariables(template: string): string[] {
  return [...new Set([...template.matchAll(VARIABLE)].map((match) => (match[1] as string).trim()))];
}

/** Why a template is refused, or `undefined`: it is one. */
export type TemplateProblem =
  | { problem: 'unknown-variable'; variable: string }
  | { problem: 'fence' }
  | { problem: 'too-long' };

/**
 * Checks a template before it is kept.
 *
 * - A variable the list does not have is refused with its name, never left empty in silence.
 * - A line that opens a fenced block (three backticks or tildes) is refused: it would pair with the
 *   fence of the block of the note, and the note would not be read back.
 */
export function checkTemplate(template: string, maxLength: number): TemplateProblem | undefined {
  if (template.length > maxLength) return { problem: 'too-long' };
  const unknown = templateVariables(template).find((name) => !(TEMPLATE_VARIABLES as readonly string[]).includes(name));
  if (unknown !== undefined) return { problem: 'unknown-variable', variable: unknown };
  if (template.split(/\r\n?|\n/).some((line) => /^ {0,3}(?:`{3,}|~{3,})/.test(line))) return { problem: 'fence' };

  return undefined;
}

/**
 * The template with each variable written. A value that is empty writes nothing, and a line whose
 * variables all came out empty goes; a line with no variable stays as it is. A variable the list does
 * not have writes nothing too: a template is checked when it is kept, and an old one never fails an
 * issue.
 */
export function renderTemplate(template: string, values: Readonly<Partial<Record<TemplateVariable, string>>>): string {
  const lines = renderTemplateLines(template, values).map((parts) => parts.map((part) => part.text).join(''));

  // A line that went can leave two blank lines side by side: one is enough.
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * A part of a line of a rendered template: words of the template, or the value of a variable. A writer
 * that reads marks (the ADF of Jira) reads them in the words of the team, never in a value, which
 * can be the text of a visitor.
 */
export type TemplatePart = { text: string; variable?: TemplateVariable };

/** The lines of the template that stay, each as its parts, by the rules of `renderTemplate`. */
export function renderTemplateLines(
  template: string,
  values: Readonly<Partial<Record<TemplateVariable, string>>>,
): TemplatePart[][] {
  const known = (name: string): name is TemplateVariable => (TEMPLATE_VARIABLES as readonly string[]).includes(name);
  const value = (name: string): string => (known(name) ? (values[name] ?? '') : '');
  const lines: TemplatePart[][] = [];
  for (const line of template.replace(/\r\n?/g, '\n').split('\n')) {
    const names = [...line.matchAll(VARIABLE)].map((match) => (match[1] as string).trim());
    if (names.length > 0 && names.every((name) => value(name).trim() === '')) continue;
    const parts: TemplatePart[] = [];
    let at = 0;
    for (const match of line.matchAll(VARIABLE)) {
      const index = match.index as number;
      if (index > at) parts.push({ text: line.slice(at, index) });
      const name = (match[1] as string).trim();
      parts.push(known(name) ? { text: value(name), variable: name } : { text: '' });
      at = index + match[0].length;
    }
    if (at < line.length || parts.length === 0) parts.push({ text: line.slice(at) });
    lines.push(parts);
  }

  return lines;
}
