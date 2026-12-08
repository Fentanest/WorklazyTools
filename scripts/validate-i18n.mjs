import fs from "fs";
import path from "path";
import { auditTsxTree } from "./i18n-literal-audit.mjs";
import { checkPublicationTextCoverage } from './check-market-calendar-copy.mjs';

const langs = ["ko", "en"];
let hasError = false;
const publicationCopy = JSON.parse(fs.readFileSync('src/features/market-calendar/publicationCopy.json', 'utf8'));
const decisions = [...Object.values(publicationCopy.exact), ...Object.values(publicationCopy.prefix), ...publicationCopy.patterns.map(p => p.key)];
const publicationKeys = [...new Set(decisions.filter(value => typeof value === 'string'))];
if (decisions.some(value => value !== null && typeof value !== 'string')) {
  console.error('Every calendar text needs an explicit display key or null (hidden) decision');
  hasError = true;
}
for (const code of ['krx_csat_unregistered_guard', 'Early Close', '연초 개장일', '신정', 'nasdaq_overnight_provisional']) {
  if (!Object.hasOwn(publicationCopy.exact, code)) {
    console.error(`Market calendar publication code '${code}' has no display/hide decision`);
    hasError = true;
  }
}
if (publicationCopy.exact['krx_csat_unregistered_guard'] !== null) {
  console.error(`Internal calendar code 'krx_csat_unregistered_guard' must be hidden`);
  hasError = true;
}
for (const code of ['Early Close', '연초 개장일', '신정', 'nasdaq_overnight_provisional']) {
  if (typeof publicationCopy.exact[code] !== 'string') {
    console.error(`User-facing calendar label '${code}' must remain visible`);
    hasError = true;
  }
}
const internalTokens = /special_expected|forced_unknown|early_close|opening_auction|closing_auction|\bexpected\b|special 불일치|cross_check_mismatch|krx_csat_unregistered_guard|nasdaq_overnight_provisional/;

for (const lang of langs) {
  const calendar = JSON.parse(fs.readFileSync(`src/locales/${lang}/features.json`, 'utf8')).marketCalendar;
  for (const key of new Set([...publicationKeys, ...Object.keys(calendar)])) {
    const value = calendar[key];
    if (typeof value !== 'string' || !value.trim() || internalTokens.test(value) || lang === 'en' && /[가-힣]/.test(value)) {
      console.error(`[${lang}] Invalid market calendar publication translation '${key}'`);
      hasError = true;
    }
  }
  const guidePath = path.join("src/locales", lang, "guides.json");
  const guides = JSON.parse(fs.readFileSync(guidePath, "utf-8"));
  
  for (const [slug, guide] of Object.entries(guides)) {
    if (!guide.title || typeof guide.title !== "string" || !guide.title.trim()) {
      console.error(`[${lang}] Guide '${slug}' is missing a valid 'title'`);
      hasError = true;
    }
    if (!guide.description || typeof guide.description !== "string" || !guide.description.trim()) {
      console.error(`[${lang}] Guide '${slug}' is missing a valid 'description'`);
      hasError = true;
    }
    if (!Array.isArray(guide.blocks)) {
      console.error(`[${lang}] Guide '${slug}' is missing a valid 'blocks' array`);
      hasError = true;
    } else {
      guide.blocks.forEach((block, i) => {
        if (!block.title || typeof block.title !== "string" || !block.title.trim()) {
          console.error(`[${lang}] Guide '${slug}' blocks[${i}] is missing a valid 'title'`);
          hasError = true;
        }
      });
    }
    
    if (guide.faq) {
      for (const [k, v] of Object.entries(guide.faq)) {
        if (!v.q || !v.a) {
           console.error(`[${lang}] Guide '${slug}' faq '${k}' is missing q or a`);
           hasError = true;
        }
      }
    }
  }
}

// Optional real publication coverage, including dynamic reasons and scope codes.
// No network or data-branch mutation is needed for this check.
if (process.env.WORKLAZY_MCAL_DATA_DIR) {
  const { checked, unmapped } = checkPublicationTextCoverage(process.env.WORKLAZY_MCAL_DATA_DIR);
  for (const value of unmapped) {
    console.error(`Market calendar publication text has no display/hide decision: ${value}`);
    hasError = true;
  }
  console.log(`Checked ${checked} distinct published calendar texts.`);
}


// Explicit bilingual landing/native-language labels, never general English UI.
const englishHangulAllowlist = new Set([
  'common.language.ko', 'common.landing.titleSecondary',
  'common.landing.descriptionSecondary', 'common.landing.continueKo',
]);
function checkEnglish(value, key) {
  if (typeof value === 'string' && /[가-힣ㄱ-ㅎ]/u.test(value) && !englishHangulAllowlist.has(key)) {
    console.error(`[en] Korean literal in locale value: ${key}`);
    hasError = true;
  } else if (value && typeof value === 'object') {
    for (const [name, child] of Object.entries(value)) checkEnglish(child, `${key}.${name}`);
  }
}
for (const file of fs.readdirSync('src/locales/en').filter(file => file.endsWith('.json'))) {
  checkEnglish(JSON.parse(fs.readFileSync(path.join('src/locales/en', file), 'utf8')), file.slice(0, -5));
}
const literalAudit = auditTsxTree();
for (const finding of literalAudit.findings) {
  console.error(`${finding.file}:${finding.line}: Unlocalized Korean ${finding.kind}: ${finding.text.trim()}`);
  hasError = true;
}
console.log(`Checked ${literalAudit.files} TSX files for hardcoded Korean UI; ${literalAudit.findings.length} violations, ${literalAudit.excluded.length} documented language/data exclusions.`);

if (hasError) {
  process.exit(1);
}
console.log(`i18n validation passed; ${publicationKeys.length} visible calendar labels checked in each language; internal records have explicit hide decisions.`);
