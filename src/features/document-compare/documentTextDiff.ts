import type { WordDiffSegment } from "../word-compare/types";

export function diffText(before: string, after: string): WordDiffSegment[] {
  if (before === after) return before ? [{ type: "equal", text: before }] : [];
  const left = tokenize(before);
  const right = tokenize(after);
  return diffUnits(left, right, before, after);
}

export function diffCharacters(before: string, after: string): WordDiffSegment[] {
  if (before === after) return before ? [{ type: "equal", text: before }] : [];
  const left = Array.from(before);
  const right = Array.from(after);
  if ((left.length + 1) * (right.length + 1) > 1_500_000) return diffText(before, after);

  const matches: Array<{ left: number; right: number; size: number }> = [];
  const pending = [{ leftStart: 0, leftEnd: left.length, rightStart: 0, rightEnd: right.length }];
  while (pending.length) {
    const range = pending.pop()!;
    const match = longestContiguousMatch(left, right, range);
    if (!match.size) continue;
    matches.push(match);
    if (range.leftStart < match.left && range.rightStart < match.right) {
      pending.push({ leftStart: range.leftStart, leftEnd: match.left, rightStart: range.rightStart, rightEnd: match.right });
    }
    const leftAfter = match.left + match.size;
    const rightAfter = match.right + match.size;
    if (leftAfter < range.leftEnd && rightAfter < range.rightEnd) {
      pending.push({ leftStart: leftAfter, leftEnd: range.leftEnd, rightStart: rightAfter, rightEnd: range.rightEnd });
    }
  }
  matches.sort((a, b) => a.left - b.left || a.right - b.right);

  const segments: WordDiffSegment[] = [];
  const append = (type: WordDiffSegment["type"], text: string) => {
    if (!text) return;
    const previous = segments[segments.length - 1];
    if (previous?.type === type) previous.text += text;
    else segments.push({ type, text });
  };
  let leftIndex = 0;
  let rightIndex = 0;
  for (const match of matches) {
    append("deleted", left.slice(leftIndex, match.left).join(""));
    append("added", right.slice(rightIndex, match.right).join(""));
    append("equal", left.slice(match.left, match.left + match.size).join(""));
    leftIndex = match.left + match.size;
    rightIndex = match.right + match.size;
  }
  append("deleted", left.slice(leftIndex).join(""));
  append("added", right.slice(rightIndex).join(""));
  return segments;
}

export function longestContiguousMatch(
  left: string[],
  right: string[],
  range: { leftStart: number; leftEnd: number; rightStart: number; rightEnd: number },
) {
  const width = range.rightEnd - range.rightStart;
  let previous = new Uint32Array(width + 1);
  let best = { left: range.leftStart, right: range.rightStart, size: 0 };
  for (let leftIndex = range.leftStart; leftIndex < range.leftEnd; leftIndex += 1) {
    const current = new Uint32Array(width + 1);
    for (let offset = 1; offset <= width; offset += 1) {
      const rightIndex = range.rightStart + offset - 1;
      if (left[leftIndex] !== right[rightIndex]) continue;
      current[offset] = previous[offset - 1] + 1;
      const size = current[offset];
      const candidateLeft = leftIndex - size + 1;
      const candidateRight = rightIndex - size + 1;
      if (size > best.size || (size === best.size && (candidateLeft < best.left || (candidateLeft === best.left && candidateRight < best.right)))) {
        best = { left: candidateLeft, right: candidateRight, size };
      }
    }
    previous = current;
  }
  return best;
}

export function diffUnits(left: string[], right: string[], before: string, after: string): WordDiffSegment[] {
  const rows = left.length + 1;
  const cols = right.length + 1;
  if (rows * cols > 1_500_000) return [{ type: "deleted", text: before }, { type: "added", text: after }];
  const matrix = new Uint32Array(rows * cols);
  for (let row = 1; row < rows; row += 1) {
    for (let col = 1; col < cols; col += 1) {
      matrix[row * cols + col] = left[row - 1] === right[col - 1]
        ? matrix[(row - 1) * cols + col - 1] + 1
        : Math.max(matrix[(row - 1) * cols + col], matrix[row * cols + col - 1]);
    }
  }
  const reversed: WordDiffSegment[] = [];
  let row = left.length;
  let col = right.length;
  while (row > 0 || col > 0) {
    if (row > 0 && col > 0 && left[row - 1] === right[col - 1]) {
      reversed.push({ type: "equal", text: left[--row] });
      col -= 1;
    } else if (col > 0 && (row === 0 || matrix[row * cols + col - 1] >= matrix[(row - 1) * cols + col])) {
      reversed.push({ type: "added", text: right[--col] });
    } else {
      reversed.push({ type: "deleted", text: left[--row] });
    }
  }
  const result: WordDiffSegment[] = [];
  for (const segment of reversed.reverse()) {
    const previous = result[result.length - 1];
    if (previous?.type === segment.type) previous.text += segment.text;
    else result.push({ ...segment });
  }
  return coalesceWordDiffSegments(result);
}

/** Merge a substitution split by punctuation or spacing (`"one hundred, $100"` -> `"two hundred, $200"`)
 * back into one logical change, as Word's word-level compare shows it. Pure insertions and pure
 * deletions never merge across a separator, so no fake text is created. */
export function coalesceWordDiffSegments(segments: WordDiffSegment[]): WordDiffSegment[] {
  type Cluster = { deleted: string[]; added: string[] };
  type Piece = { cluster: Cluster } | { equal: string };
  const pieces: Piece[] = [];
  let cluster: Cluster | null = null;
  for (const segment of segments) {
    if (segment.type === "equal") {
      cluster = null;
      pieces.push({ equal: segment.text });
      continue;
    }
    if (!cluster) { cluster = { deleted: [], added: [] }; pieces.push({ cluster }); }
    (segment.type === "deleted" ? cluster.deleted : cluster.added).push(segment.text);
  }
  const join = (parts: string[]) => parts.join("");
  const mergeable = (left: Cluster, separator: string, right: Cluster) => {
    const separatorLength = Array.from(separator).length;
    if (!separatorLength || separatorLength > 8 || !/^[^\n\r\p{L}\p{N}]+$/u.test(separator)) return false;
    const leftDeleted = Boolean(join(left.deleted));
    const leftAdded = Boolean(join(left.added));
    const rightDeleted = Boolean(join(right.deleted));
    const rightAdded = Boolean(join(right.added));
    if (!((leftDeleted || rightDeleted) && (leftAdded || rightAdded))) return false;
    // At least one side is itself a substitution, or the gap is plain horizontal spacing.
    return (leftDeleted && leftAdded) || (rightDeleted && rightAdded) || /^[ \t]+$/.test(separator);
  };
  let index = 1;
  while (index + 1 < pieces.length) {
    const left = pieces[index - 1];
    const middle = pieces[index];
    const right = pieces[index + 1];
    if (!("cluster" in left) || !("equal" in middle) || !("cluster" in right)
      || !mergeable(left.cluster, middle.equal, right.cluster)) {
      index += 1;
      continue;
    }
    left.cluster.deleted.push(middle.equal, ...right.cluster.deleted);
    left.cluster.added.push(middle.equal, ...right.cluster.added);
    pieces.splice(index, 2);
    index = Math.max(1, index - 1);
  }
  const result: WordDiffSegment[] = [];
  for (const piece of pieces) {
    if ("equal" in piece) {
      const previous = result[result.length - 1];
      if (previous?.type === "equal") previous.text += piece.equal;
      else result.push({ type: "equal", text: piece.equal });
      continue;
    }
    const deleted = join(piece.cluster.deleted);
    const added = join(piece.cluster.added);
    if (deleted) {
      const previous = result[result.length - 1];
      if (previous?.type === "deleted") previous.text += deleted;
      else result.push({ type: "deleted", text: deleted });
    }
    if (added) {
      const previous = result[result.length - 1];
      if (previous?.type === "added") previous.text += added;
      else result.push({ type: "added", text: added });
    }
  }
  return result;
}

export function tokenize(text: string) {
  return text.match(/\s+|\p{N}+(?:[.,]\p{N}+)+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
}
