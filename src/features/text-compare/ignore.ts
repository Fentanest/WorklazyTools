import {TEXT_NORMALIZATION_POLICY as policy} from "./normalizationPolicy.ts";
import type { MappedText, RemovedSpan, TextOptions } from "./resultTypes.ts";

const MAX_RULES = 100, MAX_RULE_LENGTH = 512, MAX_MATCHES = 2_000_000, REGEX_TIME_BUDGET_MS = 1500;
const checkRules = (rules: string[]) => {
  if (rules.length > MAX_RULES || rules.some(rule => !rule.length || rule.length > MAX_RULE_LENGTH)) throw new Error("IGNORE_RULE_INVALID");
};

function unionSpans(found: RemovedSpan[]): RemovedSpan[] {
  found.sort((a, b) => a.start - b.start || a.end - b.end);
  const union: RemovedSpan[] = [];
  for (const span of found) {
    const last = union.at(-1);
    if (last && span.start <= last.end) { last.end = Math.max(last.end, span.end); last.rules = [...new Set([...last.rules, ...span.rules])]; }
    else union.push({ ...span });
  }
  return union;
}

// Literal matches are found against the ORIGINAL text, then unioned. Removing
// one match must never create a new match for another rule in the same run.
export function literalSpans(raw: string, rules: string[]): RemovedSpan[] {
  checkRules(rules);
  const found: RemovedSpan[] = [];
  const seen=new Set<string>();
  rules.forEach((rule, id) => {
    if(seen.has(rule))return;seen.add(rule);
    let offset = raw.indexOf(rule);
    while (offset >= 0) {
      // A match touching this rule's previous one extends it (a run of matches is one span).
      const last = found.at(-1);
      if (last && last.rules[0] === id && offset <= last.end) last.end = Math.max(last.end, offset + rule.length);
      else found.push({ start: offset, end: offset + rule.length, rules: [id] });
      if (found.length > MAX_MATCHES) throw new Error("IGNORE_MATCH_LIMIT");
      offset = raw.indexOf(rule, offset + 1);
    }
  });
  return unionSpans(found);
}

interface Quantifier { repeats: boolean; variable: boolean; next: number }
function readQuantifier(source: string, at: number): Quantifier | undefined {
  const ch = source[at];
  if (ch === "*" || ch === "+") return { repeats: true, variable: true, next: at + 1 };
  if (ch === "?") return { repeats: false, variable: true, next: at + 1 };
  if (ch === "{") {
    const match = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(at));
    if (match) {
      const min = Number(match[1]);
      const max = match[3] === undefined ? min : match[3] === "" ? Infinity : Number(match[3]);
      return { repeats: max > 1, variable: max !== min, next: at + match[0].length };
    }
  }
  return undefined;
}
/** Reject nested repetition before compiling, which is what makes patterns like
 * `(a+)+`, `([a-z]+)*` or `(.*a){2,}` catastrophically backtrack on real input.
 * Fixed-length repetitions such as `\d{4}` do not split a match ambiguously. */
function hasNestedQuantifier(source: string): boolean {
  const stack: boolean[] = [];
  const markEnclosing = () => { for (let i = 0; i < stack.length; i++) stack[i] = true; };
  const consumeQuantifiers = (at: number): { repeats: boolean; variable: boolean; next: number } => {
    let repeats = false, variable = false, position = at, count = 0;
    for (;;) {
      const quant = readQuantifier(source, position);
      if (!quant) break;
      if (++count > 1 || quant.repeats) repeats = true;
      if (quant.variable) variable = true;
      if (source[quant.next] === "?" ) { position = quant.next + 1; continue; } // lazy modifier
      position = quant.next;
    }
    return { repeats, variable, next: position };
  };
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") { i = Math.min(source.length, i + 2); const q = consumeQuantifiers(i); if (q.variable) markEnclosing(); i = q.next; continue; }
    if (ch === "[") {
      i++; if (source[i] === "^") i++; if (source[i] === "]") i++;
      while (i < source.length && source[i] !== "]") { if (source[i] === "\\") i++; i++; }
      i++;
      const q = consumeQuantifiers(i); if (q.variable) markEnclosing(); i = q.next; continue;
    }
    if (ch === "(") {
      stack.push(false); i++;
      if (source[i] === "?") {
        i++;
        while (i < source.length && /[A-Za-z0-9_$=!<>:]/.test(source[i])) {
          const marker = source[i++];
          if (marker === ":" || marker === "=" || marker === "!" || marker === ">") break;
        }
      }
      continue;
    }
    if (ch === ")") {
      const quantified = stack.pop();
      if (quantified === undefined) return false; // unbalanced; compilation will report it
      const q = consumeQuantifiers(i + 1);
      if (q.repeats && quantified) return true;
      if (q.variable || quantified) markEnclosing();
      i = q.next; continue;
    }
    if (ch === "|" || ch === "^" || ch === "$") { i++; continue; }
    i++;
    const q = consumeQuantifiers(i);
    if (q.variable) markEnclosing();
    i = q.next;
  }
  return false;
}
/** Compile every regex rule once; shared by the diff engine and the UI's live validation. */
export function compileRegexRules(rules: string[]): RegExp[] {
  checkRules(rules);
  return rules.map(rule => {
    if (hasNestedQuantifier(rule)) throw new Error("IGNORE_REGEX_UNSAFE");
    try { return new RegExp(rule, "gm"); }
    catch { throw new Error("IGNORE_REGEX_INVALID"); }
  });
}

export function regexSpans(raw: string, rules: string[]): RemovedSpan[] {
  const compiled = compileRegexRules(rules);
  const found: RemovedSpan[] = [];
  const seen = new Set<string>();
  const deadline = performance.now() + REGEX_TIME_BUDGET_MS;
  const checkTime = () => { if (performance.now() > deadline) throw new Error("IGNORE_REGEX_TIMEOUT"); };
  rules.forEach((rule, id) => {
    if (seen.has(rule)) return; seen.add(rule);
    const regex = compiled[id];
    regex.lastIndex = 0;
    let match: RegExpExecArray | null, iterations = 0;
    while ((match = regex.exec(raw)) !== null) {
      if (++iterations % 64 === 0) checkTime();
      if (!match[0].length) {
        // Zero-length matches do not remove text; advance by one code point to avoid an infinite loop.
        const point = raw.codePointAt(regex.lastIndex);
        if (point === undefined) break;
        regex.lastIndex = Math.min(raw.length, regex.lastIndex + String.fromCodePoint(point).length);
        continue;
      }
      const start = match.index, end = start + match[0].length;
      const last = found.at(-1);
      if (last && last.rules[0] === id && start <= last.end) last.end = Math.max(last.end, end);
      else found.push({ start, end, rules: [id] });
      if (found.length > MAX_MATCHES) throw new Error("IGNORE_MATCH_LIMIT");
    }
    checkTime();
  });
  return unionSpans(found);
}

export function mapText(raw: string, options: TextOptions): MappedText {
  const removed = options.ignoreRegex ? regexSpans(raw, options.ignoreRules) : literalSpans(raw, options.ignoreRules);
  const starts: number[] = [], ends: number[] = [], pieces: string[] = [];
  let span = 0;
  for (let offset = 0; offset < raw.length;) {
    const point = String.fromCodePoint(raw.codePointAt(offset)!); const end = offset + point.length;
    while (removed[span] && removed[span].end <= offset) span++;
    let value = point;
    if (removed[span] && removed[span].start < end && removed[span].end > offset) value = "";
    else {
      if (options.ignoreWhitespace && policy.whitespace.includes(value)) value = "";
      if (options.normalizeLineEndings && value === "\r") value = raw[end] === "\n" ? "" : "\n";
      if (options.ignoreQuotes && value) value = policy.singleQuotes.includes(value) ? "'" : policy.doubleQuotes.includes(value) ? '"' : value;
      if (options.ignoreDashes && value) value = policy.dashes.includes(value) ? "-" : value;
    }
    pieces.push(value);
    for (let i = 0; i < value.length; i++) { starts.push(offset); ends.push(end); }
    offset = end;
  }
  const value=pieces.join("");
  if(!options.ignoreCase)return { raw, value, starts, ends, removed };
  // Lowercase the complete string: final Greek sigma depends on surrounding
  // letters. Map expansions (e.g. İ -> i + dot) back to their original span.
  const lower=value.toLowerCase(),lowerStarts:number[]=[],lowerEnds:number[]=[];
  let position=0;
  for(const point of value){
    for(let i=0;i<point.toLowerCase().length;i++){lowerStarts.push(starts[position]);lowerEnds.push(ends[position+point.length-1]);}
    position+=point.length;
  }
  if(lowerStarts.length!==lower.length)throw new Error("CASE_MAPPING_UNAVAILABLE");
  return {raw,value:lower,starts:lowerStarts,ends:lowerEnds,removed};
}
