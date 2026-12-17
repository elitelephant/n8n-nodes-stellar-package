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
import {
	NODE_TYPE_RENAMES,
	classifyWorkflow,
	createPublicApi,
	migrateExport,
	migrateWorkflow,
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
