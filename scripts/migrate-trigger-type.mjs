#!/usr/bin/env node
/**
 * Migrate workflows saved with 0.0.3 or 0.0.4 to this version:
 * - Stellar Trigger nodes move from the type used by 0.0.3 and 0.0.4
 *   (`@elitelephant/n8n-nodes-stellar.stellarTrigger`) to the type the package
 *   registers now (`...stellarInboundTrigger`), keeping each node's name and
 *   id. n8n stores the poll position under the node's name, so the Trigger
 *   resumes from its stored position.
 * - Stellar Get Payments and Get Account nodes saved before the update get
 *   Simplify off (the full Horizon records, as 0.0.4 returned), and each saved
 *   Get Payments node with a step after it gets a Code step, "<name> (0.0.4
 *   shape)", that groups its one-item-per-payment output back into one
 *   `{ _embedded: { records } }` item per input item, as 0.0.4 returned. A
 *   sticky note marks the workflow; while it is there, later runs leave its Get
 *   Payments and Get Account nodes alone. The command also lists the steps that
 *   read fields of the 0.0.4 shape (`_embedded`, `_links`, `last_modified`,
 *   `sequence_ledger`) so they can be checked.
 * Only Stellar nodes of typeVersion 1 or 2 (the versions 0.0.4 had) are changed;
 * typeVersion 3 nodes, added with 0.0.6 or later, are left alone.
 *
 * Against a running n8n (public API; create an API key in Settings > n8n API):
 *   N8N_URL=http://localhost:5678 N8N_API_KEY=... node scripts/migrate-trigger-type.mjs --check
 *   N8N_URL=http://localhost:5678 N8N_API_KEY=... node scripts/migrate-trigger-type.mjs [--backup-dir DIR]
 *
 * On an exported workflow file (before importing it):
 *   node scripts/migrate-trigger-type.mjs --file workflow.json [--out migrated.json]
 *
 * What it does with each workflow that needs the migration:
 * - published, and the draft is the published version: saves the change and
 *   publishes it once;
 * - not published: saves the change and leaves it unpublished;
 * - published, with unpublished edits in the draft: changes nothing and lists
 *   it (publish or discard the draft, then run again);
 * - archived: changes nothing and lists it.
 * Every workflow is written to the backup folder before it is changed.
 * Running it again changes nothing.
 *
 * Exit code: 0 when no workflow is left to migrate, 1 otherwise, 2 on a usage
 * or connection error. Node built-ins only.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { createPublicApi, migrateExport, readShapeFindings, runMigration } from './lib/workflowMigrations.mjs';

const USAGE = `Usage:
  N8N_URL=<base url> N8N_API_KEY=<key> node scripts/migrate-trigger-type.mjs [--check] [--backup-dir DIR]
  node scripts/migrate-trigger-type.mjs --file <export.json> [--out <file>]`;

function describeChange(n) {
	if (n.from) return `node "${n.nodeName}" (${n.nodeId}) ${n.from} -> ${n.to}`;
	if (n.rule === 'simplify-off') return `node "${n.nodeName}" (${n.nodeId}) Simplify off`;
	if (n.rule === 'adapter') return `step "${n.nodeName}" added after "${n.after}"`;
	if (n.rule === 'note') return `note "${n.nodeName}" added`;
	return `node "${n.nodeName}" (${n.nodeId}) ${n.rule ?? 'changed'}`;
}

function printFindings(workflows) {
	for (const workflow of workflows) {
		for (const f of readShapeFindings(workflow)) {
			console.log(
				`${workflow?.name ?? workflow?.id}: check step "${f.nodeName}" (${f.via === 'after' ? 'after' : 'reads'} "${f.readNodeName}"): it mentions ${f.fields.join(', ')}`,
			);
		}
	}
}

function fail(message) {
	console.error(message);
	console.error(USAGE);
	process.exit(2);
}

let args;
try {
	args = parseArgs({
		options: {
			check: { type: 'boolean', default: false },
			file: { type: 'string' },
			out: { type: 'string' },
			'backup-dir': { type: 'string' },
			help: { type: 'boolean', default: false },
		},
	}).values;
} catch (error) {
	fail(error instanceof Error ? error.message : String(error));
}
if (args.help) {
	console.log(USAGE);
	process.exit(0);
}

if (args.file) {
	const input = resolve(args.file);
	const json = JSON.parse(readFileSync(input, 'utf8'));
	const { json: migrated, changes } = migrateExport(json);
	const nodes = changes.reduce((sum, c) => sum + c.changes.length, 0);
	for (const c of changes) {
		for (const n of c.changes) console.log(`${c.workflowName ?? c.workflowId}: ${describeChange(n)}`);
	}
	printFindings(Array.isArray(migrated) ? migrated : [migrated]);
	if (args.check) {
		console.log(`${input}: ${nodes} node change(s) in ${changes.length} workflow(s). Nothing was written.`);
		process.exit(nodes > 0 ? 1 : 0);
	}
	const output = resolve(args.out ?? input.replace(/\.json$/i, '') + '.migrated.json');
	writeFileSync(output, `${JSON.stringify(migrated, null, 2)}\n`);
	console.log(`${nodes} node change(s); written to ${output}`);
	process.exit(0);
}

const baseUrl = process.env.N8N_URL;
const apiKey = process.env.N8N_API_KEY;
if (!baseUrl || !apiKey) fail('Set N8N_URL and N8N_API_KEY, or use --file.');

const api = createPublicApi({ baseUrl, apiKey, fetch: globalThis.fetch });
const backupDir = resolve(
	args['backup-dir'] ?? `n8n-workflow-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`,
);
let backupDirMade = false;
const backup = async (workflow) => {
	if (!backupDirMade) {
		mkdirSync(backupDir, { recursive: true, mode: 0o700 });
		backupDirMade = true;
	}
	const file = join(backupDir, `${workflow.id}-${workflow.versionId ?? 'noversion'}.json`);
	writeFileSync(file, `${JSON.stringify(workflow, null, 2)}\n`, { mode: 0o600 });
	chmodSync(file, 0o600);
};

let report;
try {
	report = await runMigration({ api, backup, check: args.check });
} catch (error) {
	console.error(`Could not read workflows from ${baseUrl}: ${error instanceof Error ? error.message : String(error)}`);
	process.exit(2);
}

const label = {
	'update-and-publish': 'published; save and publish once',
	update: 'not published; save only',
	publish: 'published; draft already migrated, publish it',
	'skip-draft-differs': 'published with unpublished draft edits; NOT changed (publish or discard the draft, then run again)',
	'skip-archived': 'archived; NOT changed',
};
for (const w of report.workflows) {
	const nodes = w.changedNodes.map((n) => `"${n.name}" (${n.id})`).join(', ');
	const result = w.result ? ` -> ${w.result}${w.error ? `: ${w.error}` : ''}` : '';
	console.log(`${w.id} "${w.name}": ${label[w.action] ?? w.action}; node(s) ${nodes}${result}`);
	for (const f of w.findings ?? []) {
		console.log(
			`  check step "${f.nodeName}" (${f.via === 'after' ? 'after' : 'reads'} "${f.readNodeName}"): it mentions ${f.fields.join(', ')}`,
		);
	}
}
if (args.check) {
	console.log(`${report.workflows.length} workflow(s) need the migration. Nothing was changed.`);
} else {
	console.log(
		`${report.migrated} migrated, ${report.failed} failed, ${report.remaining} still to migrate.` +
			(backupDirMade ? ` Backups: ${backupDir}` : ''),
	);
}
process.exit(report.remaining > 0 ? 1 : 0);
