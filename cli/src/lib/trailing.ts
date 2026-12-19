/**
 * The text without the characters of `chars` at its end: `withoutTrailing("/Team/Home//", "/")` is "/Team/Home". A loop
 * from the end instead of `/\/+$/`: that regex starts again at every slash of a long run that does not end the text, so a
 * long value takes seconds.
 */
export function withoutTrailing(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1])) end--;
  return text.slice(0, end);
}
