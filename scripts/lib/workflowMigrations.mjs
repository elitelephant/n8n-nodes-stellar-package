/**
 * Saved-workflow migrations for @elitelephant/n8n-nodes-stellar.
 *
 * 1. Trigger type. n8n finds a saved node by `<package>.<node type name>`.
 *    Workflows saved with 0.0.3 or 0.0.4 hold the Trigger type
 *    `stellarTrigger`; the package now registers `stellarInboundTrigger`. The
 *    rule rewrites the saved type in place and changes nothing else: the node
 *    name and id stay. n8n stores the poll position per workflow under the
 *    node's name, so the Trigger resumes where it stopped; renaming the
 *    Trigger node resets it.
 * 2. Get Payments and Get Account output. 0.0.4 returned one item per Get
 *    Payments input item (`{ _links, _embedded: { records } }`) and the full
 *    Horizon account record for Get Account. The package now returns one item
 *    per payment and, with Simplify on by default, a shorter field set. For
 *    nodes saved before the update (no saved Simplify value) the rules turn
 *    Simplify off, put one Code step after each saved Get Payments node that
 *    groups its items back into one `{ _embedded: { records } }` item per input
 *    item, and leave a sticky note. While the note is in a workflow, later runs
 *    leave its Get Payments and Get Account nodes alone, so a node added after
 *    the update keeps Simplify on. `readShapeFindings` lists the steps that
 *    still read fields of the 0.0.4 shape; it changes nothing.
 *
 * Pure functions plus a runner that takes the n8n API as an argument, so they
 * are unit-tested without a server. The command-line wrapper is
 * scripts/migrate-trigger-type.mjs. Node built-ins only; not in the npm files.
 */

export const PACKAGE_NAME = '@elitelephant/n8n-nodes-stellar';

/** One rule per saved node type that the package no longer registers. */
export const NODE_TYPE_RENAMES = Object.freeze([
	Object.freeze({
		from: `${PACKAGE_NAME}.stellarTrigger`,
		to: `${PACKAGE_NAME}.stellarInboundTrigger`,
	}),
]);

function renameFor(type, renames) {
	return renames.find((r) => r.from === type);
}

// --- Get Payments and Get Account saved with 0.0.4 --------------------------

export const STELLAR_NODE_TYPE = `${PACKAGE_NAME}.stellar`;
const CODE_NODE_TYPE = 'n8n-nodes-base.code';
const STICKY_NOTE_TYPE = 'n8n-nodes-base.stickyNote';

/** Text the migration's sticky note always holds; a workflow with it is not changed again. */
export const READ_SHAPE_NOTE_TAG = 'Marker: n8n-nodes-stellar 0.0.5 read-shape migration';
const READ_SHAPE_NOTE_NAME = 'Stellar 0.0.5 migration';
const ADAPTER_SUFFIX = ' (0.0.4 shape)';
const ADAPTER_TAG = 'n8n-nodes-stellar 0.0.5 migration: Get Payments 0.0.4 shape';

/**
 * Code of the step put after the saved Get Payments node named `nodeName` (n8n
 * Code node, "Run Once for All Items"). Get Payments emits one item per payment,
 * each paired with the input item it was read for. n8n gives a Code node its
 * input items paired only with their own position, so the step reads the pairing
 * from the Get Payments node's items (`$("<name>").all()`, same order as its
 * input). It groups the payments by that input item and returns one
 * `{ _embedded: { records } }` item per group, in input order, as 0.0.4 returned
 * one page per input item. Each output item is paired with the payment items it
 * holds, so n8n can still trace it back to its input item. An input item with no
 * payments gives no output item (0.0.4 gave a page with empty `records`). When
 * the Get Payments items cannot be read, every payment goes into one item.
 */
export function getPaymentsAdapterCode(nodeName) {
	return `// ${ADAPTER_TAG}.
// Get Payments now returns one item per payment. This step groups them back into one
// item per input item of Get Payments, { _embedded: { records } }, as 0.0.4 returned,
// so the steps after it run as many times as before. Remove it once those steps read
// one payment per item.
const rows = $input.all();
let source = [];
try {
	source = $(${JSON.stringify(String(nodeName))}).all();
} catch (error) {
	source = [];
}
const groups = new Map();
rows.forEach((item, index) => {
	const paired = source.length === rows.length ? source[index].pairedItem : undefined;
	const first = Array.isArray(paired) ? paired[0] : paired;
	const from = typeof first === 'number' ? first : first && typeof first.item === 'number' ? first.item : 0;
	if (!groups.has(from)) groups.set(from, { records: [], rows: [] });
	groups.get(from).records.push(item.json);
	groups.get(from).rows.push({ item: index });
});
return [...groups.keys()]
	.sort((a, b) => a - b)
	.map((from) => ({
		json: { _embedded: { records: groups.get(from).records } },
		pairedItem: groups.get(from).rows,
	}));
`;
}

/** Fields that only the 0.0.4 shape had, for the report of steps to check. */
export const OLD_SHAPE_FIELDS = Object.freeze(['_embedded', '_links', 'last_modified', 'sequence_ledger']);

function isReadShapeNote(node) {
	return node?.type === STICKY_NOTE_TYPE && String(node.parameters?.content ?? '').includes(READ_SHAPE_NOTE_TAG);
}

function isAdapter(node) {
	return node?.type === CODE_NODE_TYPE && String(node.parameters?.jsCode ?? '').includes(ADAPTER_TAG);
}

/** Stellar typeVersions 0.0.4 registered. n8n never moves a saved node to a newer typeVersion, so a node of another version was not saved with 0.0.4. */
export const SAVED_READ_TYPE_VERSIONS = Object.freeze([1, 2]);

/**
 * `getPayments` or `getAccount` for a Stellar node of typeVersion 1 or 2 that runs one of them, else null.
 * n8n leaves parameters equal to their default out of a saved node: a missing
 * Operation is Get Account (the default of version 1 and of version 2's Account
 * resource), a missing Resource is Account. Tool nodes (`...stellarTool`) are not
 * matched: their output goes to a model, not to a next step. Nodes of typeVersion 3
 * (added with 0.0.6 or later) are not matched: they never had the 0.0.4 output.
 */
export function readOperation(node) {
	if (!node || node.type !== STELLAR_NODE_TYPE) return null;
	const version = Number(node.typeVersion);
	if (!SAVED_READ_TYPE_VERSIONS.includes(version)) return null;
	const parameters = node.parameters ?? {};
	if (version !== 1 && (parameters.resource ?? 'account') !== 'account') return null;
	const operation = parameters.operation ?? 'getAccount';
	return operation === 'getPayments' || operation === 'getAccount' ? operation : null;
}

/** Deterministic id in n8n's uuid format, so a run is repeatable and comparable. */
function stableId(seed, taken) {
	for (let attempt = 0; ; attempt++) {
		let hex = '';
		for (let part = 0; hex.length < 32; part++) {
			let h = 0xcbf29ce484222325n;
			for (const ch of `${seed}#${attempt}#${part}`) {
				h ^= BigInt(ch.codePointAt(0));
				h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
			}
			hex += h.toString(16).padStart(16, '0');
		}
		const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
		if (!taken.has(id)) return id;
	}
}

function uniqueName(base, taken) {
	if (!taken.has(base)) return base;
	for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
}

function position(node) {
	const [x, y] = Array.isArray(node?.position) ? node.position : [0, 0];
	return [Number(x) || 0, Number(y) || 0];
}

/**
 * The Get Payments / Get Account rules for one workflow (nodes and connections).
 * Returns new nodes and connections and one change entry per node changed or added.
 */
function migrateReadShapes(workflow) {
	const nodes = workflow.nodes;
	const unchanged = { nodes, connections: workflow.connections, changes: [] };
	if (nodes.some(isReadShapeNote)) return unchanged;
	const targets = nodes.filter((n) => readOperation(n) && !Object.hasOwn(n.parameters ?? {}, 'simplify'));
	if (targets.length === 0) return unchanged;

	const changes = [];
	const names = new Set(nodes.map((n) => n?.name));
	const ids = new Set(nodes.map((n) => n?.id));
	const connections = JSON.parse(JSON.stringify(workflow.connections ?? {}));
	const out = nodes.map((node) => {
		if (!targets.includes(node)) return node;
		changes.push({ nodeId: node.id, nodeName: node.name, rule: 'simplify-off', operation: readOperation(node) });
		return { ...node, parameters: { ...(node.parameters ?? {}), simplify: false } };
	});

	const added = [];
	const adapterFor = [];
	for (const node of targets) {
		if (readOperation(node) !== 'getPayments') continue;
		const outputs = connections[node.name]?.main;
		const next = Array.isArray(outputs) ? outputs[0] : undefined;
		if (!Array.isArray(next) || next.length === 0) continue;
		const name = uniqueName(`${node.name}${ADAPTER_SUFFIX}`, names);
		const id = stableId(`${workflow.id ?? ''}:${node.id}:adapter`, ids);
		names.add(name);
		ids.add(id);
		const [x, y] = position(node);
		const adapter = {
			parameters: { jsCode: getPaymentsAdapterCode(node.name) },
			id,
			name,
			type: CODE_NODE_TYPE,
			typeVersion: 2,
			position: [x, y + 200],
			...(node.disabled === true ? { disabled: true } : {}),
		};
		connections[name] = { main: [next] };
		connections[node.name] = {
			...connections[node.name],
			main: [[{ node: name, type: 'main', index: 0 }], ...outputs.slice(1)],
		};
		added.push(adapter);
		adapterFor.push([node.name, name]);
		changes.push({ nodeId: id, nodeName: name, rule: 'adapter', after: node.name, added: true });
	}

	const quoted = (list) => list.map((n) => `"${n}"`).join(', ');
	const lines = [
		`## ${READ_SHAPE_NOTE_NAME}`,
		`Saved with 0.0.4. Simplify was turned off on ${quoted(targets.map((n) => n.name))}, so they return the full Horizon records as 0.0.4 did.`,
		...adapterFor.map(
			([from, step]) =>
				`"${step}" was added after "${from}": it returns one item per input item with \`_embedded.records\`, as 0.0.4 did.`,
		),
		'While this note is here, running the migration again leaves the Get Payments and Get Account nodes of this workflow as they are.',
		'',
		READ_SHAPE_NOTE_TAG,
	];
	const xs = nodes.map((n) => position(n)[0]);
	const ys = nodes.map((n) => position(n)[1]);
	const noteName = uniqueName(READ_SHAPE_NOTE_NAME, names);
	const note = {
		parameters: { content: lines.join('\n'), height: 300, width: 480 },
		id: stableId(`${workflow.id ?? ''}:${targets.map((n) => n.id).join(',')}:note`, ids),
		name: noteName,
		type: STICKY_NOTE_TYPE,
		typeVersion: 1,
		position: [Math.min(...xs), Math.min(...ys) - 360],
	};
	changes.push({ nodeId: note.id, nodeName: note.name, rule: 'note', added: true });
	return { nodes: [...out, ...added, note], connections, changes };
}

function stringsIn(value, out = []) {
	if (typeof value === 'string') out.push(value);
	else if (Array.isArray(value)) for (const v of value) stringsIn(v, out);
	else if (value && typeof value === 'object') for (const v of Object.values(value)) stringsIn(v, out);
	return out;
}

function namesNode(parameters, name) {
	const forms = [`$('${name}')`, `$("${name}")`, `$node["${name}"]`, `$node['${name}']`];
	return stringsIn(parameters).some((text) => forms.some((f) => text.includes(f)));
}

/**
 * Report only: for each Stellar Get Payments or Get Account node, the steps
 * after it (through main connections) and the steps that read it by name whose
 * parameters or code mention a field of the 0.0.4 shape. Changes nothing.
 */
export function readShapeFindings(workflow) {
	const nodes = Array.isArray(workflow?.nodes) ? workflow.nodes : [];
	const connections = workflow?.connections ?? {};
	const byName = new Map(nodes.map((n) => [n?.name, n]));
	const findings = [];
	for (const read of nodes) {
		const operation = readOperation(read);
		if (!operation) continue;
		const seen = new Set([read.name]);
		const queue = [read.name];
		const after = [];
		while (queue.length > 0) {
			for (const list of connections[queue.shift()]?.main ?? []) {
				for (const c of Array.isArray(list) ? list : []) {
					if (!c || seen.has(c.node)) continue;
					seen.add(c.node);
					queue.push(c.node);
					after.push(c.node);
				}
			}
		}
		const candidates = [
			...after.map((name) => [byName.get(name), 'after']),
			...nodes.filter((n) => n && !seen.has(n.name) && namesNode(n.parameters, read.name)).map((n) => [n, 'reference']),
		];
		for (const [node, via] of candidates) {
			if (!node || isAdapter(node) || isReadShapeNote(node)) continue;
			const text = stringsIn(node.parameters).join('\n');
			const fields = OLD_SHAPE_FIELDS.filter((f) => text.includes(f));
			if (fields.length === 0) continue;
			findings.push({
				readNodeId: read.id,
				readNodeName: read.name,
				operation,
				nodeId: node.id,
				nodeName: node.name,
				fields,
				via,
			});
		}
	}
	return findings;
}

// --- One workflow ------------------------------------------------------------

/**
 * Apply every rule to one workflow: the Trigger type rename, then the Get
 * Payments and Get Account rules (`readShape: false` skips them). Returns a new
 * workflow object (the input is not modified) and the list of nodes changed or
 * added. Nodes not named in the list are kept as they are.
 */
export function migrateWorkflow(workflow, renames = NODE_TYPE_RENAMES, { readShape = true } = {}) {
	const changes = [];
	if (!workflow || !Array.isArray(workflow.nodes)) return { workflow, changes };
	let nodes = workflow.nodes.map((node) => {
		const rule = node && renameFor(node.type, renames);
		if (!rule) return node;
		changes.push({ nodeId: node.id, nodeName: node.name, from: rule.from, to: rule.to });
		return { ...node, type: rule.to };
	});
	let connections = workflow.connections;
	if (readShape) {
		const read = migrateReadShapes({ id: workflow.id, nodes, connections });
		nodes = read.nodes;
		connections = read.connections;
		changes.push(...read.changes);
	}
	if (changes.length === 0) return { workflow, changes };
	return { workflow: { ...workflow, nodes, connections }, changes };
}

function needsMigration(nodes, connections, renames) {
	return Array.isArray(nodes) && migrateWorkflow({ nodes, connections }, renames).changes.length > 0;
}

/**
 * Rewrite an exported workflow file: one workflow object (editor download) or
 * a list of workflows (`n8n export:workflow --all`).
 */
export function migrateExport(json, renames = NODE_TYPE_RENAMES) {
	const list = Array.isArray(json) ? json : [json];
	const changes = [];
	const out = list.map((workflow) => {
		const result = migrateWorkflow(workflow, renames);
		if (result.changes.length > 0) {
			changes.push({ workflowId: workflow?.id ?? null, workflowName: workflow?.name ?? null, changes: result.changes });
		}
		return result.workflow;
	});
	return { json: Array.isArray(json) ? out : out[0], changes };
}

function sameJson(a, b) {
	return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Decide what the migration does with one workflow, from the fields n8n's
 * public API returns (n8n 2.x and 3.x): `active`, `versionId` (the saved
 * draft), `activeVersionId` and `activeVersion` (the published version).
 *
 * Actions:
 * - `none`: nothing to migrate in the draft or the published version.
 * - `update`: inactive; save the migrated draft, do not publish (publishing
 *   would start a Trigger nobody asked to start).
 * - `update-and-publish`: published, and the draft is the published version;
 *   save the migrated draft, then publish it once.
 * - `publish`: published with something to migrate, and the draft is exactly the
 *   published version migrated (an earlier run saved but did not publish);
 *   publish the draft.
 * - `skip-draft-differs`: published, and the draft holds other unpublished
 *   edits; publishing would ship them too, so nothing is changed.
 * - `skip-archived`: archived; nothing is changed.
 */
export function classifyWorkflow(workflow, renames = NODE_TYPE_RENAMES) {
	const nodes = workflow?.nodes ?? [];
	const published = workflow?.activeVersion ?? null;
	const active = workflow?.active === true;
	const draftHasOld = needsMigration(nodes, workflow?.connections, renames);
	const publishedHasOld = needsMigration(published?.nodes, published?.connections, renames);
	const draftDiffers =
		active && workflow?.activeVersionId != null && workflow?.versionId !== workflow?.activeVersionId;
	// Nodes that exist now and that the migration changes (added nodes are not listed).
	const changedNodes = [
		...migrateWorkflow({ id: workflow?.id, nodes, connections: workflow?.connections }, renames).changes,
		...(published
			? migrateWorkflow({ id: workflow?.id, nodes: published.nodes ?? [], connections: published.connections }, renames)
					.changes
			: []),
	]
		.filter((c) => !c.added)
		.map((c) => ({ id: c.nodeId, name: c.nodeName }))
		.filter((n, i, all) => all.findIndex((m) => m.id === n.id) === i);
	const base = {
		id: workflow?.id,
		name: workflow?.name,
		active,
		draftDiffers,
		changedNodes,
		findings: readShapeFindings(workflow),
	};
	let action;
	if (!draftHasOld && !publishedHasOld) action = 'none';
	else if (workflow?.isArchived === true) action = 'skip-archived';
	else if (!active) action = 'update';
	else if (!draftDiffers) action = 'update-and-publish';
	else if (
		!draftHasOld &&
		published &&
		sameJson(
			(({ nodes: n, connections: c }) => ({ n, c }))(
				migrateWorkflow({ id: workflow.id, nodes: published.nodes, connections: published.connections }, renames)
					.workflow,
			),
			{ n: nodes, c: workflow.connections },
		)
	)
		action = 'publish';
	else action = 'skip-draft-differs';
	return { ...base, action };
}

/** The body n8n's public API accepts for an update: required fields only. */
export function updateBody(workflow) {
	return {
		name: workflow.name,
		nodes: workflow.nodes,
		connections: workflow.connections,
		settings: workflow.settings ?? {},
	};
}

function errorText(error) {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Run the migration over every workflow the API lists.
 *
 * api: { listWorkflows(), getWorkflow(id), updateWorkflow(id, body, { publishIfActive }),
 *        publishWorkflow(id, versionId) }
 * backup(workflow): called with the full workflow before any change to it.
 * check: list only; change nothing.
 *
 * Returns { workflows, migrated, failed, remaining }: one entry per workflow
 * that needs or needed the migration; `remaining` counts those that still
 * need it after the run.
 */
export async function runMigration({ api, backup, check = false, renames = NODE_TYPE_RENAMES }) {
	const listed = await api.listWorkflows();
	const workflows = [];
	for (const summary of listed) {
		const first = classifyWorkflow(summary, renames);
		if (first.action === 'none') continue;
		if (check) {
			workflows.push(first);
			continue;
		}
		const entry = { ...first };
		workflows.push(entry);
		try {
			// Re-read: the list may be stale, and the backup must hold the full workflow.
			const current = await api.getWorkflow(summary.id);
			const plan = classifyWorkflow(current, renames);
			Object.assign(entry, plan);
			if (plan.action === 'none') {
				entry.result = 'unchanged';
				continue;
			}
			if (plan.action.startsWith('skip-')) {
				entry.result = 'skipped';
				continue;
			}
			await backup(current);
			let versionId = current.versionId;
			if (plan.action === 'update' || plan.action === 'update-and-publish') {
				const { workflow: migrated } = migrateWorkflow(current, renames);
				const saved = await api.updateWorkflow(current.id, updateBody(migrated), { publishIfActive: false });
				versionId = saved?.versionId;
			}
			if (plan.action === 'update-and-publish' || plan.action === 'publish') {
				if (!versionId) throw new Error('the update returned no versionId to publish');
				await api.publishWorkflow(current.id, versionId);
			}
			const after = await api.getWorkflow(current.id);
			const left = classifyWorkflow(after, renames);
			const idsKept = plan.changedNodes.every((n) => (after.nodes ?? []).some((m) => m.id === n.id));
			entry.after = {
				active: after.active === true,
				versionId: after.versionId ?? null,
				activeVersionId: after.activeVersionId ?? null,
				nodeIdsKept: idsKept,
			};
			if (left.action !== 'none' || !idsKept || entry.after.active !== plan.active) {
				entry.result = 'failed';
				entry.error = `after the run: action ${left.action}, node ids kept ${idsKept}, active ${entry.after.active}`;
			} else {
				entry.result = 'migrated';
			}
		} catch (error) {
			entry.result = 'failed';
			entry.error = errorText(error);
		}
	}
	const migrated = workflows.filter((w) => w.result === 'migrated').length;
	const failed = workflows.filter((w) => w.result === 'failed').length;
	const remaining = workflows.filter((w) => w.result !== 'migrated' && w.result !== 'unchanged').length;
	return { workflows, migrated, failed, remaining };
}

/**
 * n8n public API client (`/api/v1`, header X-N8N-API-KEY). `fetch` is
 * injected (Node's global fetch in the command-line wrapper).
 */
export function createPublicApi({ baseUrl, apiKey, fetch, pageSize = 100 }) {
	const root = `${String(baseUrl).replace(/\/+$/, '')}/api/v1`;
	async function call(method, path, body) {
		const headers = { 'X-N8N-API-KEY': apiKey, accept: 'application/json' };
		if (body !== undefined) headers['content-type'] = 'application/json';
		const res = await fetch(`${root}${path}`, {
			method,
			headers,
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const text = await res.text();
		if (!res.ok) throw new Error(`${method} ${path} answered ${res.status}: ${text.slice(0, 300)}`);
		return text ? JSON.parse(text) : null;
	}
	return {
		async listWorkflows() {
			const all = [];
			let cursor = null;
			do {
				const query = `limit=${pageSize}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
				const page = await call('GET', `/workflows?${query}`);
				all.push(...(page?.data ?? []));
				cursor = page?.nextCursor ?? null;
			} while (cursor);
			return all;
		},
		async getWorkflow(id) {
			return await call('GET', `/workflows/${encodeURIComponent(id)}`);
		},
		async updateWorkflow(id, body, { publishIfActive }) {
			return await call(
				'PUT',
				`/workflows/${encodeURIComponent(id)}?publishIfActive=${publishIfActive ? 'true' : 'false'}`,
				// The update schema is strict: send only the fields it accepts. Fields left
				// out (description, pin data, static data) are kept as stored.
				updateBody(body),
			);
		},
		async publishWorkflow(id, versionId) {
			return await call('POST', `/workflows/${encodeURIComponent(id)}/publish`, { versionId });
		},
	};
}
