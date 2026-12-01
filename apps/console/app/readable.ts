/**
 * The words of a text with the marks of Markdown taken away: what a person reads in the tracker.
 * Bold, code and links only: the marks the worker and the trackers write. A link gives its address,
 * never its words alone: the console shows text, and the reader sees where a link goes.
 *
 * For the preview of a template (`destination-settings.tsx`) and the replies of a note (FRU-775).
 * Text, never markup: React writes it as text, and nothing here builds HTML.
 */
export function readable(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$2');
}
