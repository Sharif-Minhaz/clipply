/** `{name}`: starts with a letter (of any script), so `{}`, `{0}` and most code are left alone. */
const BLANK = /\{\s*(\p{L}[\p{L}\p{M}\p{N} _-]{0,39}?)\s*\}/gu;

/** The names of the blanks in a snippet, each once, in the order they appear. */
export const blanksIn = (text: string): string[] => [...new Set([...text.matchAll(BLANK)].map((m) => m[1]!))];

/** Blanks without a value stay as they are. */
export const fillBlanks = (text: string, values: ReadonlyMap<string, string>): string =>
  text.replace(BLANK, (blank, name: string) => values.get(name) || blank);
