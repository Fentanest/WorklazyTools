import { SafeFileNameRegistry, reserveSafeFileName } from '../../utils/fileNameSafety.ts';
import { GeneratorError } from './errors.ts';
import type { GeneratorRow, RowOrigin } from './types.ts';

export const defaultGeneratorName = 'document-{file}-{row}.docx';
export type GeneratorNameExtension = 'docx' | 'hwpx';
const placeholder = /\{\{([^{}]+)\}\}|\{([^{}]+)\}/g;
function placeholderKey(double?: string, single?: string): string { return (double ?? single)!; }
export function sourceBaseName(name: string) { return name.split(/[\\/]/).pop()!.replace(/\.[^.]*$/, '').normalize('NFC'); }
export function nameVariables(pattern: string): string[] {
  const keys: string[] = [];
  const remainder = pattern.replace(placeholder, (_, double?: string, single?: string) => { keys.push(placeholderKey(double, single)); return ''; });
  if (/[{}]/.test(remainder)) throw new GeneratorError('INVALID_NAME');
  return keys.filter(key => key !== 'row' && key !== 'file');
}
export function switchGeneratorNameExtension(pattern: string, from: GeneratorNameExtension, to: GeneratorNameExtension): string {
  const suffix = new RegExp(`\\.${from}$`, 'i');
  if (!suffix.test(pattern)) return pattern;
  return pattern.slice(0, -from.length) + to;
}
export function assignGeneratorNames(rows: readonly GeneratorRow[], pattern = defaultGeneratorName, extension: GeneratorNameExtension = 'docx'): GeneratorRow[] {
  nameVariables(pattern);
  const registry = new SafeFileNameRegistry();
  const owners = new Map<string, RowOrigin>();
  const suffix = `.${extension}`;
  const occurrences = new RegExp(`\\.${extension}`, 'gi');
  return rows.map(row => {
    if (row.error) return row;
    const replaced = pattern.replace(placeholder, (_, double?: string, single?: string) => {
      const key = placeholderKey(double, single);
      if (key === 'row') return String(row.row);
      if (key === 'file') return sourceBaseName(row.sourceFile);
      if (!Object.hasOwn(row.values, key)) throw new GeneratorError('MISSING_MAPPING', { variables: [key] });
      return row.values[key];
    });
    const segments = replaced.match(occurrences) ?? [];
    let name = replaced;
    if (new RegExp(`\\.${extension}$`, 'i').test(name)) {
      if (segments.length !== 1) throw new GeneratorError('INVALID_NAME');
      name = name.slice(0, -suffix.length) + suffix;
    } else {
      if (segments.length || /\.[^.]+$/.test(name)) throw new GeneratorError('INVALID_NAME');
      name += suffix;
    }
    name = name.normalize('NFC');
    const collisionKey = name.toLocaleLowerCase('en-US');
    if (owners.has(collisionKey)) throw new GeneratorError('NAME_COLLISION', { origins: [owners.get(collisionKey)!, row] });
    try { const fileName = reserveSafeFileName(name, registry); owners.set(collisionKey, row); return { ...row, fileName }; }
    catch { throw new GeneratorError('INVALID_NAME'); }
  });
}
