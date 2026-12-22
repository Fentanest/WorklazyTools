const CJK = /[\u3000-\u303f\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/gu;

export function countMarkdownLines(markdown: string): number {
  if (!markdown) return 0;
  return markdown.split(/\r\n|\r|\n/).length;
}

/** Rough LLM context estimate: CJK characters count individually, other words ~4 chars/token. */
export function estimateMarkdownTokens(markdown: string): number {
  if (!markdown) return 0;
  const cjk = markdown.match(CJK)?.length ?? 0;
  const rest = markdown.replace(CJK, " ").trim();
  const other = rest
    ? rest.split(/\s+/).reduce((total, word) => total + Math.ceil(word.length / 4), 0)
    : 0;
  return cjk + other;
}
