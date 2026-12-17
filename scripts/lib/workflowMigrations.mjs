/**
 * Saved-workflow migrations for @elitelephant/n8n-nodes-stellar.
 *
 * n8n finds a saved node by `<package>.<node type name>`. Workflows saved with
 * 0.0.3 or 0.0.4 hold the Trigger type `stellarTrigger`; the package now
 * registers `stellarInboundTrigger`. These rules rewrite the saved type in
 * place and change nothing else: the node id stays, so n8n keeps the poll
 * position it stores per workflow and node, and the Trigger resumes where it
 * stopped.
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

function hasOldType(nodes, renames = NODE_TYPE_RENAMES) {
	return Array.isArray(nodes) && nodes.some((n) => n && renameFor(n.type, renames));
}

/**
 * Rewrite the old node types of one workflow. Returns a new workflow object
 * (the input is not modified) and the list of nodes that changed. Only the
 * `type` of a matching node changes; every other field and node is kept as is.
 */
export function migrateWorkflow(workflow, renames = NODE_TYPE_RENAMES) {
	const changes = [];
	if (!workflow || !Array.isArray(workflow.nodes)) return { workflow, changes };
	const nodes = workflow.nodes.map((node) => {
		const rule = node && renameFor(node.type, renames);
		if (!rule) return node;
		changes.push({ nodeId: node.id, nodeName: node.name, from: rule.from, to: rule.to });
		return { ...node, type: rule.to };
	});
	if (changes.length === 0) return { workflow, changes };
	return { workflow: { ...workflow, nodes }, changes };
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
 * - `none`: no old type in the draft or the published version.
 * - `update`: inactive; save the migrated draft, do not publish (publishing
 *   would start a Trigger nobody asked to start).
 * - `update-and-publish`: published, and the draft is the published version;
 *   save the migrated draft, then publish it once.
 * - `publish`: published with the old type, and the draft is exactly the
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
	const draftHasOld = hasOldType(nodes, renames);
	const publishedHasOld = hasOldType(published?.nodes, renames);
	const draftDiffers =
		active && workflow?.activeVersionId != null && workflow?.versionId !== workflow?.activeVersionId;
	const oldTypeNodes = [...nodes, ...(published?.nodes ?? [])]
		.filter((n) => n && renameFor(n.type, renames))
		.map((n) => ({ id: n.id, name: n.name }))
		.filter((n, i, all) => all.findIndex((m) => m.id === n.id) === i);
	const base = {
		id: workflow?.id,
		name: workflow?.name,
		active,
		draftDiffers,
		oldTypeNodes,
	};
	let action;
	if (!draftHasOld && !publishedHasOld) action = 'none';
	else if (workflow?.isArchived === true) action = 'skip-archived';
	else if (!active) action = 'update';
	else if (!draftDiffers) action = 'update-and-publish';
	else if (
		!draftHasOld &&
		published &&
		sameJson(migrateWorkflow({ nodes: published.nodes }, renames).workflow.nodes, nodes) &&
		sameJson(published.connections, workflow.connections)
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
 * that holds or held the old type; `remaining` counts those still on the old
 * type after the run.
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
			const idsKept = plan.oldTypeNodes.every((n) => (after.nodes ?? []).some((m) => m.id === n.id));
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
