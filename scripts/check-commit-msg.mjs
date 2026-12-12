#!/usr/bin/env node
/**
 * Shared commit-message policy for local hooks (via bash) and CI.
 * Exit 0 if the message is clean; exit 1 with a generic error otherwise.
 * Usage: node scripts/check-commit-msg.mjs <message-file | - for stdin | raw string...>
 */
import { readFileSync } from 'node:fs';

const GENERIC =
  'Commit message contains forbidden lab or agent attribution patterns. See CONTRIBUTING.md.';

function loadMessage(argv) {
  if (argv.length === 0 || argv[0] === '-') {
    return readFileSync(0, 'utf8');
  }
  if (argv.length === 1) {
    try {
      return readFileSync(argv[0], 'utf8');
    } catch {
      return argv[0];
    }
  }
  return argv.join(' ');
}

function forbidden(msg) {
  const text = msg.replace(/\r/g, '');
  const lower = text.toLowerCase();

  const substrings = [
    'co-authored-by',
    'coauthored-by',
    'co_authored_by',
    'made-with:',
    'made_with:',
    'generated-by:',
    'generated_by:',
    'cursor agent',
    'claude agent',
    'gpt agent',
    'copilot agent',
    'lab shorthand',
    'lab jargon',
    'lab notebook',
    'public cut',
    'instawards',
    'instaward',
    'thermonuclear',
    'thermo-nuclear',
    'thermo nuclear',
    'emptinessb',
    'emptiness_b',
    'emptiness-b',
    'emptiness b',
    '1d+b',
    '1d-b',
    '1d + b',
    '1d +b',
    '1d+ b',
    '1d - b',
    '1d -b',
    '1d- b',
    '2b+c',
    '2b-c',
    '2b + c',
    "owner's ok",
    'owners ok',
    'hard-off',
    'hard off',
    'hardoff',
  ];

  for (const s of substrings) {
    if (lower.includes(s)) return true;
  }

  // neutralize ... public (any chars between)
  if (/neutralize[\s\S]{0,40}public/i.test(text)) return true;

  // Whole-word Lote / EMPTINESS / 1D|1d
  if (/(^|[^A-Za-z0-9_])Lote([^A-Za-z0-9_]|$)/i.test(text)) return true;
  if (/(^|[^A-Za-z0-9_])EMPTINESS([^A-Za-z0-9_]|$)/i.test(text)) return true;
  if (/(^|[^A-Za-z0-9_])1[Dd]([^A-Za-z0-9_]|$)/.test(text)) return true;

  return false;
}

const msg = loadMessage(process.argv.slice(2));
if (!msg.trim()) {
  console.error('commit-msg check: empty message.');
  process.exit(1);
}
if (forbidden(msg)) {
  console.error(GENERIC);
  process.exit(1);
}
process.exit(0);
