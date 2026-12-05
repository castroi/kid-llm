/**
 * Takes a secret (the API key, a tool server's token) out of text a provider or a server sent
 * back, before it is shown in the parent area. Not only an exact copy: a provider may echo part
 * of a key, or a short form of it.
 */

/** What stands in for a secret, or a piece of one. */
export const MASK = '••••';
/** A run of this many characters of the secret, or more, is taken out wherever it appears. */
export const MIN_PIECE = 6;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `text` with the secret taken out: every exact copy; a short form that keeps its first and
 * last four characters with dots, stars or the like between (`sk-a…wxyz`, `sk-a****wxyz`); and
 * any run of at least `MIN_PIECE` of its characters in a row.
 */
export function redactSecret(text: string, secret: string): string {
  if (!secret) return text;
  let out = text.split(secret).join(MASK);
  if (secret.length >= 12) {
    const shortForm = new RegExp(`${escape(secret.slice(0, 4))}[.*•…xX_ -]{1,12}${escape(secret.slice(-4))}`, 'g');
    out = out.replace(shortForm, MASK);
  }
  if (secret.length < MIN_PIECE) return out;
  // Every piece of MIN_PIECE characters, to find where a longer run may start.
  const starts = new Set<string>();
  for (let i = 0; i + MIN_PIECE <= secret.length; i++) starts.add(secret.slice(i, i + MIN_PIECE));
  let result = '';
  let i = 0;
  while (i < out.length) {
    if (!starts.has(out.slice(i, i + MIN_PIECE))) {
      result += out[i];
      i += 1;
      continue;
    }
    // The longest run from here that is still a piece of the secret.
    let length = MIN_PIECE;
    while (i + length < out.length && secret.includes(out.slice(i, i + length + 1))) length += 1;
    result += MASK;
    i += length;
  }
  return result;
}
