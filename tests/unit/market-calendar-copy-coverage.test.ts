import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('new published calendar text warns during deploy and fails strict i18n validation', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mcal-copy-coverage-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const unmapped = 'Special exchange holiday for national observance';
  const filename = 'calendar-2027.json';
  const createdAt = '2026-11-28T21:03:35Z';
  const rows = JSON.stringify([{
    date: '20270105', venue: 'nasdaq', status: 'closed', sessions: [],
    special: unmapped, reason: null, notes: [],
  }]);
  const manifest = {
    schema_version: 2,
    generation_id: '20261128T210000Z',
    created_at: createdAt,
    files: [{ path: filename, year: 2027, sha256: createHash('sha256').update(rows).digest('hex') }],
    scopes: [{ venue: 'nasdaq', year: 2027, included: true, validity: 'valid', last_checked_at: createdAt, reason: null, basis: 'library_rules' }],
  };
  fs.writeFileSync(path.join(directory, filename), rows);
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest));

  const summary = path.join(directory, 'step-summary.md');
  const advisory = spawnSync(process.execPath, ['--experimental-strip-types', 'scripts/check-market-calendar-copy.mjs', directory], {
    encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
  });
  assert.equal(advisory.status, 0, advisory.stderr);
  assert.deepEqual(advisory.stdout.split('\n').filter(line => line.startsWith('::warning')), [
    `::warning title=Unmapped market calendar text::${unmapped}`,
  ]);
  assert.ok(fs.readFileSync(summary, 'utf8').includes(`\n- ${unmapped}\n`));

  const strict = spawnSync(process.execPath, ['--experimental-strip-types', 'scripts/validate-i18n.mjs'], {
    encoding: 'utf8', env: { ...process.env, WORKLAZY_MCAL_DATA_DIR: directory },
  });
  assert.equal(strict.status, 1, strict.stderr);
  assert.ok(strict.stderr.includes(`Market calendar publication text has no display/hide decision: ${unmapped}`));
});
