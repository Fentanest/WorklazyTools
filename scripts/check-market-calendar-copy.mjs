import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { hasPublicationTextMapping } from '../src/features/market-calendar/calendarDisplay.ts';

export function checkPublicationTextCoverage(directory) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  const values = new Set(manifest.scopes.map(scope => scope.reason).filter(Boolean));
  for (const file of manifest.files) {
    const rows = JSON.parse(fs.readFileSync(path.join(directory, file.path), 'utf8'));
    for (const row of rows) {
      for (const value of [row.special, row.reason, ...row.notes]) {
        if (value) values.add(value);
      }
    }
  }
  return { checked: values.size, unmapped: [...values].filter(value => !hasPublicationTextMapping(value)) };
}

function warnAboutPublicationText(directory) {
  if (!directory) throw new Error('Expected the deployed market calendar directory.');
  if (!fs.statSync(directory, { throwIfNoEntry: false })) {
    console.log('No market calendar publication to check.');
    return;
  }

  const { checked, unmapped } = checkPublicationTextCoverage(directory);
  for (const value of unmapped) {
    const message = value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
    console.log(`::warning title=Unmapped market calendar text::${message}`);
  }
  if (unmapped.length && process.env.GITHUB_STEP_SUMMARY) {
    const items = unmapped.map(value => {
      const text = value.replace(/[\r\n]+/g, ' ').replace(/[&<>`*_[\]~\\]/g, character => `&#${character.charCodeAt(0)};`);
      return `- ${text}`;
    });
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Unmapped market calendar texts (${unmapped.length})\n\n${items.join('\n')}\n`);
  }
  console.log(`Checked ${checked} distinct published calendar texts; ${unmapped.length} unmapped.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  warnAboutPublicationText(process.argv[2]);
}
