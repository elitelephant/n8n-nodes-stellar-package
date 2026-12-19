/**
 * Saved workflows from 0.0.3 and 0.0.4 hold the Trigger type
 * `@elitelephant/n8n-nodes-stellar.stellarTrigger`. The package now registers
 * `stellarInboundTrigger`, so those nodes must be retyped in place: same node
 * id, so n8n keeps the poll position it stores per workflow and node.
 *
 * The rules and the runner are pure; the n8n API is a fake here and the backup
 * writer is injected. The command-line wrapper that talks to a real n8n is
 * scripts/migrate-trigger-type.mjs.
 */
import { describe, expect, it } from 'vitest';

import saved003 from './fixtures/workflows/0.0.3-trigger.json';
import saved004 from './fixtures/workflows/0.0.4-trigger.json';
import savedPay004 from './fixtures/workflows/0.0.4-get-payments.json';
import {
	NODE_TYPE_RENAMES,
	READ_SHAPE_NOTE_TAG,
	classifyWorkflow,
	createPublicApi,
	getPaymentsAdapterCode,
	migrateExport,
	migrateWorkflow,
	readShapeFindings,
	runMigration,
} from '../scripts/lib/workflowMigrations.mjs';

const OLD = '@elitelephant/n8n-nodes-stellar.stellarTrigger';
const NEW = '@elitelephant/n8n-nodes-stellar.stellarInboundTrigger';

type Node = {
	id: string;
	name: string;
	type: string;
	typeVersion: number;
	position: number[];
	parameters: Record<string, unknown>;
	credentials?: Record<string, unknown>;
};
type Workflow = {
	id: string;
	name: string;
	nodes: Node[];
	connections: Record<string, unknown>;
	settings?: Record<string, unknown>;
	active?: boolean;
	versionId?: string;
	activeVersionId?: string | null;
	activeVersion?: { versionId: string; nodes: Node[]; connections: Record<string, unknown> } | null;
	isArchived?: boolean;
	[key: string]: unknown;
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function without<T extends object>(value: T, key: keyof T) {
	const copy = { ...value };
	delete copy[key];
	return copy;
}

describe('saved Trigger type migration (pure rules)', () => {
	it('maps the old Trigger type to the registered one, and only that type', () => {
		expect(NODE_TYPE_RENAMES).toEqual([{ from: OLD, to: NEW }]);
	});

	it('renames a Trigger saved by 0.0.4 and keeps its id, name, version, parameters, credentials and position', () => {
		const input = clone(saved004) as Workflow;
		const { workflow, changes } = migrateWorkflow(input);
		const before = input.nodes[0];
		const after = (workflow as Workflow).nodes[0];
		expect(after.type).toBe(NEW);
		expect(JSON.stringify(without(after, 'type'))).toBe(JSON.stringify(without(before, 'type')));
		expect(changes).toEqual([{ nodeId: before.id, nodeName: before.name, from: OLD, to: NEW }]);
	});

	it('leaves every other node, the connections and the workflow fields unchanged', () => {
		const input = clone(saved004) as Workflow;
		const { workflow } = migrateWorkflow(input);
		const out = workflow as Workflow;
		expect(JSON.stringify(out.nodes[1])).toBe(JSON.stringify(input.nodes[1]));
		expect(JSON.stringify(out.connections)).toBe(JSON.stringify(input.connections));
		expect(JSON.stringify(without(out, 'nodes'))).toBe(JSON.stringify(without(input, 'nodes')));
	});

	it('does not modify the workflow object it is given', () => {
		const input = clone(saved004) as Workflow;
		const snapshot = JSON.stringify(input);
		migrateWorkflow(input);
		expect(JSON.stringify(input)).toBe(snapshot);
	});

	it('changes nothing on a second run', () => {
		const once = migrateWorkflow(clone(saved004)).workflow;
		const twice = migrateWorkflow(once);
		expect(twice.changes).toEqual([]);
		expect(JSON.stringify(twice.workflow)).toBe(JSON.stringify(once));
	});

	it('leaves a Trigger type of another package alone', () => {
		const input = clone(saved004) as Workflow;
		input.nodes[0].type = 'n8n-nodes-stellar.stellarTrigger';
		input.nodes.push({ ...clone(input.nodes[1]), id: 'other', name: 'Other', type: 'n8n-nodes-base.stellarTrigger' });
		const { workflow, changes } = migrateWorkflow(input);
		expect(changes).toEqual([]);
		expect(JSON.stringify(workflow)).toBe(JSON.stringify(input));
	});

	it('reports no change for a workflow without the old type', () => {
		const input = migrateWorkflow(clone(saved004)).workflow;
		expect(migrateWorkflow(input).changes).toHaveLength(0);
	});

	it('renames a Trigger saved by 0.0.3 the same way, keeping id, name and parameters', () => {
		const input = clone(saved003) as Workflow;
		expect(input.nodes[0].type).toBe(OLD);
		const { workflow, changes } = migrateWorkflow(input);
		const after = (workflow as Workflow).nodes[0];
		expect(after.type).toBe(NEW);
		expect(after.id).toBe(input.nodes[0].id);
		expect(after.name).toBe(input.nodes[0].name);
		expect(JSON.stringify(after.parameters)).toBe(JSON.stringify(input.nodes[0].parameters));
		expect(changes).toHaveLength(1);
		expect(migrateWorkflow(workflow).changes).toEqual([]);
	});

	it('rewrites an export file that holds one workflow or a list of workflows', () => {
		const single = migrateExport(clone(saved004));
		expect((single.json as Workflow).nodes[0].type).toBe(NEW);
		expect(single.changes).toHaveLength(1);

		const list = migrateExport([clone(saved004), clone(saved003), migrateWorkflow(clone(saved004)).workflow]);
		const out = list.json as Workflow[];
		expect(out.map((w) => w.nodes[0].type)).toEqual([NEW, NEW, NEW]);
		expect(list.changes.map((c: { workflowId: string }) => c.workflowId)).toEqual([
			'fixtureWorkflow004',
			'fixtureWorkflow003',
		]);
	});
});

// ---------------------------------------------------------------------------
// The runner against a fake n8n public API.
// The fake follows n8n 2.x/3.x: every save makes a new versionId; the running
// (published) version is activeVersionId; an update to a published workflow
// re-publishes unless publishIfActive is false.
// ---------------------------------------------------------------------------

type Call = { op: string; id?: string; versionId?: string; publishIfActive?: boolean };

function fakeN8n(workflows: Workflow[]) {
	const store = new Map<string, Workflow>(workflows.map((w) => [w.id, clone(w)]));
	const calls: Call[] = [];
	let counter = 0;
	const publish = (w: Workflow, versionId: string) => {
		w.active = true;
		w.activeVersionId = versionId;
		w.activeVersion = { versionId, nodes: clone(w.nodes), connections: clone(w.connections) };
	};
	const api = {
		async listWorkflows() {
			calls.push({ op: 'list' });
			return [...store.values()].map((w) => clone(w));
		},
		async getWorkflow(id: string) {
			calls.push({ op: 'get', id });
			const w = store.get(id);
			if (!w) throw new Error(`404 ${id}`);
			return clone(w);
		},
		async updateWorkflow(id: string, body: Workflow, options: { publishIfActive: boolean }) {
			calls.push({ op: 'update', id, publishIfActive: options.publishIfActive });
			const w = store.get(id)!;
			w.nodes = clone(body.nodes);
			w.connections = clone(body.connections);
			w.versionId = `v-${++counter}`;
			if (w.active && options.publishIfActive !== false) publish(w, w.versionId);
			return clone(w);
		},
		async publishWorkflow(id: string, versionId: string) {
			calls.push({ op: 'publish', id, versionId });
			const w = store.get(id)!;
			if (w.versionId !== versionId) throw new Error('fake: only the current draft can be published');
			publish(w, versionId);
			return clone(w);
		},
	};
	return { api, calls, store };
}

/** A workflow as n8n holds it after the 0.0.4 → candidate update. */
function stored(id: string, opts: { active: boolean; draftDiffers?: boolean; migrated?: boolean }): Workflow {
	const base = clone(saved004) as Workflow;
	base.id = id;
	base.name = `wf ${id}`;
	base.nodes[0].id = `${id}-trigger`;
	if (opts.migrated) base.nodes[0].type = NEW;
	base.versionId = `${id}-v1`;
	base.active = opts.active;
	base.activeVersionId = opts.active ? base.versionId : null;
	base.activeVersion = opts.active
		? { versionId: base.versionId, nodes: clone(base.nodes), connections: clone(base.connections) }
		: null;
	if (opts.draftDiffers) {
		base.versionId = `${id}-v2`;
		(base.nodes[0].parameters as { accountId: string }).accountId = 'GEDITEDINDRAFT';
	}
	return base;
}

function backups() {
	const written: Array<{ id: string; versionId?: string; json: string }> = [];
	return {
		written,
		backup: async (w: Workflow) => {
			written.push({ id: w.id, versionId: w.versionId, json: JSON.stringify(w) });
		},
	};
}

describe('saved Trigger type migration (runner)', () => {
	it('backs up a workflow before it changes it', async () => {
		const { api, calls } = fakeN8n([stored('a', { active: true })]);
		const order: string[] = [];
		const report = await runMigration({
			api: {
				...api,
				updateWorkflow: async (...args: Parameters<typeof api.updateWorkflow>) => {
					order.push('update');
					return await api.updateWorkflow(...args);
				},
			},
			backup: async (w: Workflow) => {
				order.push(`backup ${w.id} ${w.versionId}`);
			},
		});
		expect(order).toEqual(['backup a a-v1', 'update']);
		expect(report.failed).toBe(0);
		expect(calls.filter((c) => c.op === 'publish')).toHaveLength(1);
	});

	it('updates and publishes exactly once an active workflow whose draft is its published version', async () => {
		const { api, calls, store } = fakeN8n([stored('a', { active: true })]);
		const { backup } = backups();
		const report = await runMigration({ api, backup });
		const updates = calls.filter((c) => c.op === 'update');
		const publishes = calls.filter((c) => c.op === 'publish');
		expect(updates).toEqual([{ op: 'update', id: 'a', publishIfActive: false }]);
		expect(publishes).toHaveLength(1);
		const w = store.get('a')!;
		expect(publishes[0].versionId).toBe(w.versionId);
		expect(w.active).toBe(true);
		expect(w.activeVersionId).toBe(w.versionId);
		expect(w.activeVersion!.nodes[0].type).toBe(NEW);
		expect(w.activeVersion!.nodes[0].id).toBe('a-trigger');
		expect(w.nodes[0].id).toBe('a-trigger');
		expect(report.workflows[0]).toMatchObject({ id: 'a', action: 'update-and-publish', result: 'migrated' });
	});

	it('publishes nothing on a second run', async () => {
		const { api, calls } = fakeN8n([stored('a', { active: true }), stored('b', { active: false })]);
		const { backup, written } = backups();
		await runMigration({ api, backup });
		const firstWrites = calls.filter((c) => c.op === 'update' || c.op === 'publish').length;
		const second = await runMigration({ api, backup });
		const allWrites = calls.filter((c) => c.op === 'update' || c.op === 'publish').length;
		expect(allWrites).toBe(firstWrites);
		expect(second.workflows.every((w: { action: string }) => w.action === 'none')).toBe(true);
		expect(written).toHaveLength(2);
	});

	it('updates an inactive workflow without publishing it, and it stays inactive', async () => {
		const { api, calls, store } = fakeN8n([stored('b', { active: false })]);
		const { backup, written } = backups();
		const report = await runMigration({ api, backup });
		expect(calls.filter((c) => c.op === 'update')).toEqual([{ op: 'update', id: 'b', publishIfActive: false }]);
		expect(calls.filter((c) => c.op === 'publish')).toHaveLength(0);
		const w = store.get('b')!;
		expect(w.active).toBe(false);
		expect(w.activeVersionId).toBeNull();
		expect(w.nodes[0]).toMatchObject({ id: 'b-trigger', type: NEW });
		expect(written.map((x) => x.id)).toEqual(['b']);
		expect(report.workflows[0]).toMatchObject({ action: 'update', result: 'migrated', active: false });
	});

	it('leaves an active workflow with unpublished draft edits unchanged and reports it', async () => {
		const original = stored('c', { active: true, draftDiffers: true });
		const { api, calls, store } = fakeN8n([original]);
		const { backup, written } = backups();
		const report = await runMigration({ api, backup });
		expect(calls.filter((c) => c.op === 'update' || c.op === 'publish')).toHaveLength(0);
		expect(written).toHaveLength(0);
		expect(JSON.stringify(store.get('c'))).toBe(JSON.stringify(original));
		expect(report.workflows[0]).toMatchObject({
			id: 'c',
			active: true,
			draftDiffers: true,
			action: 'skip-draft-differs',
		});
		expect(report.remaining).toBe(1);
	});

	it('check mode lists old-type workflows with their active flag and draft state, and changes nothing', async () => {
		const set = [
			stored('a', { active: true }),
			stored('b', { active: false }),
			stored('c', { active: true, draftDiffers: true }),
			stored('d', { active: true, migrated: true }),
		];
		const { api, calls, store } = fakeN8n(set);
		const { backup, written } = backups();
		const report = await runMigration({ api, backup, check: true });
		expect(calls.filter((c) => c.op === 'update' || c.op === 'publish')).toHaveLength(0);
		expect(written).toHaveLength(0);
		for (const w of set) expect(JSON.stringify(store.get(w.id))).toBe(JSON.stringify(w));
		const rows = report.workflows.map((w: { id: string; active: boolean; draftDiffers: boolean; action: string }) => [
			w.id,
			w.active,
			w.draftDiffers,
			w.action,
		]);
		expect(rows).toEqual([
			['a', true, false, 'update-and-publish'],
			['b', false, false, 'update'],
			['c', true, true, 'skip-draft-differs'],
		]);
		expect(report.remaining).toBe(3);
	});

	it('publishes without a new update when an earlier run saved the migrated draft but did not publish', async () => {
		const w = stored('e', { active: true });
		w.nodes[0].type = NEW;
		w.versionId = 'e-v2';
		const { api, calls, store } = fakeN8n([w]);
		const { backup } = backups();
		const report = await runMigration({ api, backup });
		expect(calls.filter((c) => c.op === 'update')).toHaveLength(0);
		expect(calls.filter((c) => c.op === 'publish')).toEqual([{ op: 'publish', id: 'e', versionId: 'e-v2' }]);
		expect(store.get('e')!.activeVersion!.nodes[0].type).toBe(NEW);
		expect(report.workflows[0]).toMatchObject({ action: 'publish', result: 'migrated' });
	});

	it('names a failed update in the report and does not publish that workflow', async () => {
		const { api, calls } = fakeN8n([stored('a', { active: true }), stored('b', { active: false })]);
		const { backup } = backups();
		const report = await runMigration({
			api: {
				...api,
				updateWorkflow: async (id: string, ...rest: [Workflow, { publishIfActive: boolean }]) => {
					if (id === 'a') throw new Error('400 request/body has an unknown field');
					return await api.updateWorkflow(id, ...rest);
				},
			},
			backup,
		});
		expect(calls.filter((c) => c.op === 'publish')).toHaveLength(0);
		expect(report.workflows.find((w: { id: string }) => w.id === 'a')).toMatchObject({
			result: 'failed',
			error: expect.stringContaining('unknown field'),
		});
		expect(report.workflows.find((w: { id: string }) => w.id === 'b')).toMatchObject({ result: 'migrated' });
		expect(report.failed).toBe(1);
	});

	it('classifies from the workflow fields n8n returns', () => {
		expect(classifyWorkflow(stored('x', { active: true, migrated: true })).action).toBe('none');
		expect(classifyWorkflow({ ...stored('y', { active: false }), isArchived: true }).action).toBe('skip-archived');
	});
});

describe('saved Trigger type migration (public API client)', () => {
	it('saves without publishing, then publishes the saved version, with the API key header', async () => {
		const seen: Array<{ url: string; method: string; key: string | null; body?: unknown }> = [];
		const fetch = async (url: string, init: { method?: string; headers: Record<string, string>; body?: string }) => {
			seen.push({
				url,
				method: init.method ?? 'GET',
				key: init.headers['X-N8N-API-KEY'] ?? null,
				body: init.body ? JSON.parse(init.body) : undefined,
			});
			const payload = url.includes('/workflows?') ? { data: [], nextCursor: null } : { id: 'a', versionId: 'v-9' };
			return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
		};
		const api = createPublicApi({ baseUrl: 'http://localhost:5678/', apiKey: 'test-key', fetch });
		const w = migrateWorkflow(stored('a', { active: true })).workflow as Workflow;
		await api.listWorkflows();
		await api.updateWorkflow('a', w, { publishIfActive: false });
		await api.publishWorkflow('a', 'v-9');
		expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
			'GET http://localhost:5678/api/v1/workflows?limit=100',
			'PUT http://localhost:5678/api/v1/workflows/a?publishIfActive=false',
			'POST http://localhost:5678/api/v1/workflows/a/publish',
		]);
		expect(seen.every((s) => s.key === 'test-key')).toBe(true);
		const put = seen[1].body as Record<string, unknown>;
		expect(Object.keys(put).sort()).toEqual(['connections', 'name', 'nodes', 'settings']);
		expect(seen[2].body).toEqual({ versionId: 'v-9' });
	});
});

// ---------------------------------------------------------------------------
// Get Payments and Get Account saved with 0.0.4.
// 0.0.4 returned one item per Get Payments input item ({ _links, _embedded:
// { records } }) and the full Horizon account record for Get Account. The
// package now returns one item per payment and, with Simplify on by default,
// a shorter field set. The migration turns Simplify off on those saved nodes,
// puts one step after each saved Get Payments node that groups its items back
// into the 0.0.4 shape, and leaves a note so that a later run does not touch
// nodes added after the update.
// ---------------------------------------------------------------------------


const STELLAR = '@elitelephant/n8n-nodes-stellar.stellar';
const CODE = 'n8n-nodes-base.code';
const STICKY = 'n8n-nodes-base.stickyNote';

type Conn = { node: string; type: string; index: number };
type Conns = Record<string, Record<string, Conn[][]>>;

const pay004 = () => clone(savedPay004) as Workflow;
const nodeNamed = (w: Workflow, name: string) => w.nodes.find((n) => n.name === name);
const mainTargets = (w: Workflow, name: string, output = 0) =>
	((w.connections as Conns)[name]?.main?.[output] ?? []).map((c) => c.node);
const adapters = (w: Workflow) => w.nodes.filter((n) => n.type === CODE && String(n.parameters.jsCode ?? '').includes('0.0.4 shape'));
const notes = (w: Workflow) => w.nodes.filter((n) => n.type === STICKY);

function stellarRead(name: string, opts: { typeVersion?: number; operation?: string; parameters?: Record<string, unknown> } = {}): Node {
	const parameters: Record<string, unknown> = { accountId: 'GCTRNEA5EZRN5RTRSE6BMNJ45QKOXZN7KXKRU6W4RWKCTTFGPIX5REFW', ...(opts.parameters ?? {}) };
	if (opts.operation) parameters.operation = opts.operation;
	return {
		parameters,
		id: `${name.replace(/\W+/g, '-').toLowerCase()}-id`,
		name,
		type: STELLAR,
		typeVersion: opts.typeVersion ?? 2,
		position: [200, 0],
	};
}

function noOp(name: string): Node {
	return { parameters: {}, id: `${name.toLowerCase()}-id`, name, type: 'n8n-nodes-base.noOp', typeVersion: 1, position: [400, 0] };
}

function workflowOf(nodes: Node[], connections: Conns = {}): Workflow {
	return { id: 'wfRead', name: 'reads', nodes, connections, settings: {} };
}

describe('saved Get Payments and Get Account (Simplify)', () => {
	it('turns Simplify off on saved Get Payments and Get Account nodes of both versions and keeps id, name, version, position and credentials', () => {
		const input = pay004();
		const extra = workflowOf([
			stellarRead('Payments v2', { operation: 'getPayments' }),
			stellarRead('Account v1', { typeVersion: 1, operation: 'getAccount' }),
			stellarRead('Account v1 default', { typeVersion: 1 }),
		]);
		for (const w of [input, extra]) {
			const { workflow } = migrateWorkflow(clone(w));
			for (const before of w.nodes.filter((n) => n.type === STELLAR && n.name !== 'Fee Stats')) {
				const after = nodeNamed(workflow as Workflow, before.name)!;
				expect(after.parameters.simplify, before.name).toBe(false);
				expect(without(after, 'parameters')).toEqual(without(before, 'parameters'));
				expect(without(after.parameters as Node['parameters'] & { simplify?: unknown }, 'simplify')).toEqual(before.parameters);
			}
		}
	});

	it('leaves a node whose Simplify setting was saved', () => {
		const w = workflowOf([
			stellarRead('Payments on', { operation: 'getPayments', parameters: { simplify: true } }),
			stellarRead('Account off', { operation: 'getAccount', parameters: { simplify: false } }),
		]);
		const { workflow, changes } = migrateWorkflow(clone(w));
		expect(changes).toEqual([]);
		expect(JSON.stringify(workflow)).toBe(JSON.stringify(w));
	});

	it('leaves other Stellar operations, the Trigger, the Signer and the Stellar tool node alone', () => {
		const w = workflowOf([
			stellarRead('Fee Stats', { parameters: { resource: 'network', operation: 'getFeeStats' } }),
			stellarRead('Check Paid', { parameters: { resource: 'payment', operation: 'checkPaid' } }),
			stellarRead('Build', { parameters: { resource: 'payment' } }),
			stellarRead('Transaction', { typeVersion: 1, operation: 'getTransaction' }),
			{ ...stellarRead('Tool', { operation: 'getPayments' }), type: `${STELLAR}Tool` },
			{ ...stellarRead('Signer', { operation: 'sign' }), type: '@elitelephant/n8n-nodes-stellar.stellarSigner' },
		]);
		const { workflow, changes } = migrateWorkflow(clone(w));
		expect(changes).toEqual([]);
		expect(JSON.stringify(workflow)).toBe(JSON.stringify(w));
	});

	it('leaves Get Payments and Get Account nodes of typeVersion 3 (added with 0.0.6 or later) alone', () => {
		const w = workflowOf(
			[
				stellarRead('Payments v3', { typeVersion: 3, operation: 'getPayments' }),
				stellarRead('Account v3', { typeVersion: 3, operation: 'getAccount' }),
				stellarRead('Account v3 default', { typeVersion: 3 }),
				{
					parameters: { jsCode: "return $input.all().map((i) => ({ json: { n: i.json._embedded?.records?.length } }));" },
					id: 'reads-embedded-id',
					name: 'Reads embedded',
					type: CODE,
					typeVersion: 2,
					position: [400, 0],
				},
			],
			{ 'Payments v3': { main: [[{ node: 'Reads embedded', type: 'main', index: 0 }]] } },
		);
		const { workflow, changes } = migrateWorkflow(clone(w));
		expect(changes).toEqual([]);
		expect(JSON.stringify(workflow)).toBe(JSON.stringify(w));
		expect(readShapeFindings(w)).toEqual([]);
	});

	it('in a workflow with saved typeVersion 1 or 2 reads and new typeVersion 3 reads, changes only the saved ones', () => {
		const w = workflowOf(
			[
				stellarRead('Payments v1', { typeVersion: 1, operation: 'getPayments' }),
				stellarRead('Payments v3', { typeVersion: 3, operation: 'getPayments' }),
				stellarRead('Account v2', { typeVersion: 2 }),
				stellarRead('Account v3', { typeVersion: 3 }),
				noOp('After v1'),
				noOp('After v3'),
			],
			{
				'Payments v1': { main: [[{ node: 'After v1', type: 'main', index: 0 }]] },
				'Payments v3': { main: [[{ node: 'After v3', type: 'main', index: 0 }]] },
			},
		);
		const { workflow, changes } = migrateWorkflow(clone(w));
		expect(changes.filter((c: { rule?: string }) => c.rule === 'simplify-off').map((c: { nodeName: string }) => c.nodeName)).toEqual([
			'Payments v1',
			'Account v2',
		]);
		expect(nodeNamed(workflow as Workflow, 'Payments v3')!.parameters).toEqual(w.nodes[1].parameters);
		expect(nodeNamed(workflow as Workflow, 'Account v3')!.parameters).toEqual(w.nodes[3].parameters);
		expect(adapters(workflow as Workflow).map((n) => n.name)).toEqual(['Payments v1 (0.0.4 shape)']);
		expect(mainTargets(workflow as Workflow, 'Payments v3')).toEqual(['After v3']);
	});

	it('does not modify the workflow object it is given', () => {
		const input = pay004();
		const copy = JSON.stringify(input);
		migrateWorkflow(input);
		expect(JSON.stringify(input)).toBe(copy);
	});

	it('changes nothing on a second run', () => {
		const once = migrateWorkflow(pay004()).workflow as Workflow;
		const twice = migrateWorkflow(clone(once));
		expect(twice.changes).toEqual([]);
		expect(JSON.stringify(twice.workflow)).toBe(JSON.stringify(once));
	});

	it('does not turn Simplify off on a Get Payments node added after the first run', () => {
		const once = migrateWorkflow(pay004()).workflow as Workflow;
		const added = stellarRead('New Payments', { operation: 'getPayments' });
		const later = clone(once);
		later.nodes.push(added);
		(later.connections as Conns)['New Payments'] = { main: [[{ node: 'Count', type: 'main', index: 0 }]] };
		const { workflow, changes } = migrateWorkflow(clone(later));
		expect(changes).toEqual([]);
		expect(nodeNamed(workflow as Workflow, 'New Payments')!.parameters).toEqual(added.parameters);
	});

	it('changes nothing in a workflow that holds the first-run note, even when the note names no node', () => {
		const w = workflowOf([
			stellarRead('Payments', { operation: 'getPayments' }),
			noOp('Next'),
			{
				parameters: { content: `Nothing to change.\n\n${READ_SHAPE_NOTE_TAG}` },
				id: 'note-id',
				name: 'Note',
				type: STICKY,
				typeVersion: 1,
				position: [0, -300],
			},
		], { Payments: { main: [[{ node: 'Next', type: 'main', index: 0 }]] } });
		const { workflow, changes } = migrateWorkflow(clone(w));
		expect(changes).toEqual([]);
		expect(JSON.stringify(workflow)).toBe(JSON.stringify(w));
	});

	it('leaves one note that names the nodes it changed', () => {
		const { workflow, changes } = migrateWorkflow(pay004());
		const out = workflow as Workflow;
		expect(notes(out)).toHaveLength(1);
		const content = String(notes(out)[0]!.parameters.content);
		expect(content).toContain(READ_SHAPE_NOTE_TAG);
		for (const name of ['Get Payments', 'Get Account', 'Get Payments (0.0.4 shape)']) expect(content).toContain(`"${name}"`);
		expect(content).not.toContain('Fee Stats');
		expect(changes.map((c: { rule?: string; nodeName: string }) => [c.rule, c.nodeName])).toEqual([
			['simplify-off', 'Get Payments'],
			['simplify-off', 'Get Account'],
			['adapter', 'Get Payments (0.0.4 shape)'],
			['note', notes(out)[0]!.name],
		]);
	});
});

describe('saved Get Payments (step that keeps the 0.0.4 shape)', () => {
	it('puts one step after a saved Get Payments node and moves its outgoing connections to that step', () => {
		const input = pay004();
		const out = migrateWorkflow(clone(input)).workflow as Workflow;
		const steps = adapters(out);
		expect(steps).toHaveLength(1);
		const step = steps[0]!;
		expect(step.name).toBe('Get Payments (0.0.4 shape)');
		expect(step.parameters).toEqual({ jsCode: getPaymentsAdapterCode('Get Payments') });
		expect(String(step.parameters.jsCode)).toContain('$("Get Payments").all()');
		expect(mainTargets(out, 'Get Payments')).toEqual([step.name]);
		expect(mainTargets(out, step.name)).toEqual(mainTargets(input, 'Get Payments'));
		expect(mainTargets(out, step.name)).toEqual(['Count', 'Sum']);
		// Nothing else is rewired; Get Account gets no step.
		expect(mainTargets(out, 'Manual')).toEqual(mainTargets(input, 'Manual'));
		expect(mainTargets(out, 'Get Account')).toEqual(['Links']);
	});

	it('works with one step after Get Payments', () => {
		const w = workflowOf([stellarRead('Payments', { operation: 'getPayments' }), noOp('Next')], {
			Payments: { main: [[{ node: 'Next', type: 'main', index: 0 }]] },
		});
		const out = migrateWorkflow(w).workflow as Workflow;
		expect(mainTargets(out, 'Payments')).toEqual(['Payments (0.0.4 shape)']);
		expect(mainTargets(out, 'Payments (0.0.4 shape)')).toEqual(['Next']);
	});

	it('adds no step when nothing runs after Get Payments, and still turns Simplify off', () => {
		const w = workflowOf([stellarRead('Payments', { operation: 'getPayments' })]);
		const out = migrateWorkflow(w).workflow as Workflow;
		expect(adapters(out)).toHaveLength(0);
		expect(nodeNamed(out, 'Payments')!.parameters.simplify).toBe(false);
		expect(out.connections).toEqual({});
	});

	it('keeps the error output of Get Payments on Get Payments', () => {
		const w = workflowOf([stellarRead('Payments', { operation: 'getPayments' }), noOp('Next'), noOp('Failed')], {
			Payments: {
				main: [[{ node: 'Next', type: 'main', index: 0 }], [{ node: 'Failed', type: 'main', index: 0 }]],
			},
		});
		const out = migrateWorkflow(w).workflow as Workflow;
		expect(mainTargets(out, 'Payments', 0)).toEqual(['Payments (0.0.4 shape)']);
		expect(mainTargets(out, 'Payments', 1)).toEqual(['Failed']);
		expect(mainTargets(out, 'Payments (0.0.4 shape)')).toEqual(['Next']);
	});

	it('names the step after a renamed Get Payments node and keeps node names unique', () => {
		const w = workflowOf(
			[stellarRead('Fetch history', { typeVersion: 1, operation: 'getPayments' }), noOp('Next'), { ...noOp('Taken'), name: 'Fetch history (0.0.4 shape)' }],
			{ 'Fetch history': { main: [[{ node: 'Next', type: 'main', index: 0 }]] } },
		);
		const out = migrateWorkflow(w).workflow as Workflow;
		expect(adapters(out).map((n) => n.name)).toEqual(['Fetch history (0.0.4 shape) 2']);
		expect(String(adapters(out)[0]!.parameters.jsCode)).toContain('$("Fetch history").all()');
		const names = out.nodes.map((n) => n.name);
		expect(new Set(names).size).toBe(names.length);
	});

	it('gives the step and the note ids that no other node has', () => {
		const out = migrateWorkflow(pay004()).workflow as Workflow;
		const ids = out.nodes.map((n) => n.id);
		expect(new Set(ids).size).toBe(ids.length);
		for (const added of [...adapters(out), ...notes(out)]) expect(added.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
	});

	it('adds the step disabled after a disabled Get Payments node, so items still pass through unchanged', () => {
		const node = { ...stellarRead('Payments', { operation: 'getPayments' }), disabled: true };
		const w = workflowOf([node, noOp('Next')], { Payments: { main: [[{ node: 'Next', type: 'main', index: 0 }]] } });
		const out = migrateWorkflow(w).workflow as Workflow;
		expect(adapters(out)[0]).toMatchObject({ disabled: true });
	});

	it('adds no second step on a second run', () => {
		const once = migrateWorkflow(pay004()).workflow as Workflow;
		const twice = migrateWorkflow(clone(once)).workflow as Workflow;
		expect(adapters(twice)).toHaveLength(1);
		expect(notes(twice)).toHaveLength(1);
	});

	it('rewrites an export file with a saved Get Payments node', () => {
		const { json, changes } = migrateExport(pay004());
		expect(adapters(json as Workflow)).toHaveLength(1);
		expect(changes).toHaveLength(1);
		expect(changes[0].changes.length).toBeGreaterThan(0);
	});
});

describe('steps that read fields of the 0.0.4 shape (report only)', () => {
	it('lists the steps after Get Payments or Get Account that read _embedded, _links, last_modified or sequence_ledger', () => {
		const findings = readShapeFindings(pay004());
		expect(findings.map((f: { readNodeName: string; nodeName: string; fields: string[] }) => [f.readNodeName, f.nodeName, f.fields])).toEqual([
			['Get Payments', 'Sum', ['_embedded']],
			['Get Account', 'Links', ['_links']],
		]);
	});

	it('also lists a step that reads Get Payments by name, and still lists them after the migration, but not the added step', () => {
		const w = pay004();
		w.nodes.push({
			parameters: { jsCode: "return [{ json: { last: $('Get Account').first().json.last_modified_ledger } }];" },
			id: 'later-id',
			name: 'Later',
			type: CODE,
			typeVersion: 2,
			position: [660, 320],
		});
		const after = migrateWorkflow(w).workflow as Workflow;
		const rows = readShapeFindings(after).map((f: { nodeName: string; via: string }) => [f.nodeName, f.via]);
		expect(rows).toEqual([
			['Sum', 'after'],
			['Links', 'after'],
			['Later', 'reference'],
		]);
	});

	it('gives an empty list for a workflow without such steps', () => {
		expect(readShapeFindings(clone(saved004))).toEqual([]);
		const w = workflowOf([stellarRead('Payments', { operation: 'getPayments' }), noOp('Next')], {
			Payments: { main: [[{ node: 'Next', type: 'main', index: 0 }]] },
		});
		expect(readShapeFindings(w)).toEqual([]);
	});
});

describe('saved Get Payments and Get Account (runner)', () => {
	function storedReads(id: string, active: boolean): Workflow {
		const w = pay004();
		w.id = id;
		w.name = `reads ${id}`;
		w.versionId = `${id}-v1`;
		w.active = active;
		w.activeVersionId = active ? w.versionId : null;
		w.activeVersion = active ? { versionId: w.versionId, nodes: clone(w.nodes), connections: clone(w.connections) } : null;
		return w;
	}

	it('saves and publishes once a published workflow with saved Get Payments and Get Account nodes; a second run changes nothing', async () => {
		const { api, calls, store } = fakeN8n([storedReads('p', true), storedReads('q', false)]);
		const { backup, written } = backups();
		const first = await runMigration({ api, backup });
		expect(first.workflows.map((w: { id: string; action: string; result: string }) => [w.id, w.action, w.result])).toEqual([
			['p', 'update-and-publish', 'migrated'],
			['q', 'update', 'migrated'],
		]);
		const p = store.get('p')!;
		expect(adapters(p)).toHaveLength(1);
		expect(adapters(p.activeVersion as unknown as Workflow)).toHaveLength(1);
		expect(nodeNamed(p, 'Get Account')!.parameters.simplify).toBe(false);
		expect(store.get('q')!.active).toBe(false);
		const writes = calls.filter((c) => c.op === 'update' || c.op === 'publish').length;
		const second = await runMigration({ api, backup });
		expect(calls.filter((c) => c.op === 'update' || c.op === 'publish').length).toBe(writes);
		expect(second.workflows).toEqual([]);
		expect(written.map((x) => x.id)).toEqual(['p', 'q']);
	});

	it('does not list or change a published workflow whose only reads are typeVersion 3', async () => {
		const w = workflowOf([stellarRead('Payments v3', { typeVersion: 3, operation: 'getPayments' }), noOp('Next')], {
			'Payments v3': { main: [[{ node: 'Next', type: 'main', index: 0 }]] },
		});
		w.id = 'v3';
		w.versionId = 'v3-v1';
		w.active = true;
		w.activeVersionId = w.versionId;
		w.activeVersion = { versionId: w.versionId, nodes: clone(w.nodes), connections: clone(w.connections) };
		const { api, calls } = fakeN8n([w]);
		const check = await runMigration({ api, backup: async () => {}, check: true });
		expect(check.workflows).toEqual([]);
		const report = await runMigration({ api, backup: async () => {} });
		expect(report.workflows).toEqual([]);
		expect(report.remaining).toBe(0);
		expect(calls.filter((c) => c.op === 'update' || c.op === 'publish')).toHaveLength(0);
	});

	it('check mode lists the workflow, the nodes it would change and the steps that read old fields, and changes nothing', async () => {
		const { api, calls } = fakeN8n([storedReads('p', true)]);
		const report = await runMigration({ api, backup: async () => {}, check: true });
		expect(calls.filter((c) => c.op === 'update' || c.op === 'publish')).toHaveLength(0);
		expect(report.workflows).toHaveLength(1);
		expect(report.workflows[0].changedNodes.map((n: { name: string }) => n.name)).toEqual(['Get Payments', 'Get Account']);
		expect(report.workflows[0].findings.map((f: { nodeName: string }) => f.nodeName)).toEqual(['Sum', 'Links']);
	});
});
