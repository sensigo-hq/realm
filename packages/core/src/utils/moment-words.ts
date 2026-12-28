// moment-words.ts — a day, a time and a moment as a person reads them, in the machine's own time zone.

/** `25 Dec` */
export const dayWords = (when: Date): string =>
  when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
/** `14:03` */
export const timeWords = (when: Date): string =>
  when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
/** `25 Dec, 14:03` */
export function momentWords(stamp: string): string {
  const at = new Date(stamp);
  return `${dayWords(at)}, ${timeWords(at)}`;
}
