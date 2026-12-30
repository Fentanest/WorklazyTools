import test from 'node:test';
import assert from 'node:assert/strict';
import { assignGeneratorNames, defaultGeneratorName, nameVariables } from '../../src/features/document-generator/names.ts';
import { GeneratorError } from '../../src/features/document-generator/errors.ts';
import type { GeneratorRow } from '../../src/features/document-generator/types.ts';

const makeRow = (values: Record<string, string>, index = 1): GeneratorRow => ({
  id: `row-${index}`, sourceId: 'src', sourceFile: '명단.xlsx', sheet: 'Sheet1', row: index, values,
});
const values = { 소속: '영업팀', 성명: '홍길동' };

test('이중 중괄호와 단일 중괄호 패턴이 같은 변수와 파일명을 만든다', () => {
  const double = '위촉장_{{소속}}_{{성명}}.hwpx';
  const single = '위촉장_{소속}_{성명}.hwpx';
  assert.deepEqual(nameVariables(double), ['소속', '성명']);
  assert.deepEqual(nameVariables(single), ['소속', '성명']);
  assert.equal(
    assignGeneratorNames([makeRow(values)], double, 'hwpx')[0].fileName,
    assignGeneratorNames([makeRow(values)], single, 'hwpx')[0].fileName,
  );
  assert.equal(assignGeneratorNames([makeRow(values)], double, 'hwpx')[0].fileName, '위촉장_영업팀_홍길동.hwpx');
  assert.equal(assignGeneratorNames([makeRow(values)], '위촉장_{{소속}}_{성명}.hwpx', 'hwpx')[0].fileName, '위촉장_영업팀_홍길동.hwpx');
});

test('예약 토큰 {{row}} {{file}} 및 혼합 패턴을 치환한다', () => {
  const mixed = '{file}_{{소속}}_{{row}}.hwpx';
  assert.deepEqual(nameVariables(mixed), ['소속']);
  assert.deepEqual(nameVariables('{{file}}-{{row}}.docx'), []);
  assert.equal(assignGeneratorNames([makeRow(values)], mixed, 'hwpx')[0].fileName, '명단_영업팀_1.hwpx');
  assert.equal(assignGeneratorNames([makeRow(values)], '{{file}}-{{row}}.docx')[0].fileName, '명단-1.docx');
});

test('짝이 맞지 않는 중괄호는 INVALID_NAME을 던진다', () => {
  for (const pattern of ['{{소속}', '{소속}}', '{{{소속}}}', '{}', '{{}}', '{소속', '소속}']) {
    assert.throws(() => nameVariables(pattern), (error: unknown) => error instanceof GeneratorError && error.code === 'INVALID_NAME', pattern);
    assert.throws(() => assignGeneratorNames([makeRow(values)], pattern), (error: unknown) => error instanceof GeneratorError && error.code === 'INVALID_NAME', pattern);
  }
});

test('매핑 누락 변수는 MISSING_MAPPING을 던지고 기본 이름은 그대로다', () => {
  assert.deepEqual(nameVariables('{{없는변수}}.hwpx'), ['없는변수']);
  assert.throws(() => assignGeneratorNames([makeRow(values)], '{{없는변수}}.hwpx', 'hwpx'), (error: unknown) => error instanceof GeneratorError && error.code === 'MISSING_MAPPING');
  assert.equal(defaultGeneratorName, 'document-{file}-{row}.docx');
  assert.equal(assignGeneratorNames([makeRow(values)])[0].fileName, 'document-명단-1.docx');
});
