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

function word(reSource, flags = 'i') {
	return new RegExp(`(^|[^A-Za-z0-9_])(?:${reSource})([^A-Za-z0-9_]|$)`, flags);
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
		'lab codeword',
		'product wording',
		'history rewrite',
		'pre-rewrite',
		'post-rewrite',
		'honest tip',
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
		'ultracritical',
		// Process slang (public history must stay product-facing)
		'tip-candidate',
		'spike-local',
		'remediate hunt',
		'integrador',
	];

	for (const s of substrings) {
		if (lower.includes(s)) return true;
	}

	// Meta / cleanup confess tokens (whole word)
	if (word('jargon').test(text)) return true;
	if (word('shorthand').test(text)) return true;
	if (word('neutralize|neutralised|neutralized').test(text)) return true;
	if (word('audit').test(text)) return true;
	if (word('lab').test(text)) return true;

	// neutralize ... public (any chars between)
	if (/neutralize[\s\S]{0,40}public/i.test(text)) return true;

	// Whole-word Lote / EMPTINESS / 1D|1d
	if (word('Lote').test(text)) return true;
	if (word('EMPTINESS').test(text)) return true;
	if (word('1[Dd]').test(text)) return true;

	// Process slang (whole word)
	if (word('coa').test(text)) return true;
	if (word('residual|residuals').test(text)) return true;
	if (word('hunt').test(text)) return true;
	if (word('decoy').test(text)) return true;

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
