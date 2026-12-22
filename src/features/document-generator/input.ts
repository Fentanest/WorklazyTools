import { parseSpreadsheetInput } from '../spreadsheet-core/inputAdapter.ts';
import { GeneratorError } from './errors.ts';
import { GENERATOR_DATA_FORMATS } from './types.ts';
export async function parseGeneratorData(fileName: string, buffer: ArrayBuffer, signal?: AbortSignal) {
  const book = await parseSpreadsheetInput(fileName, buffer, {signal});
  if (!(GENERATOR_DATA_FORMATS as readonly string[]).includes(book.format)) throw new GeneratorError('UNSUPPORTED_DATA');
  return book;
}
