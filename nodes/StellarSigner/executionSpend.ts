/**
 * Execution-scoped Maximum Amounts spend bag.
 *
 * Lives in n8n `this.getContext('flow')` (runExecutionData.contextData.flow) so Loop
 * re-entries and Agent tool executes in the **same workflow execution** share one budget.
 * Prefer this over `getWorkflowStaticData`, which can persist across executions and races
 * under concurrency — not the intended budget lifetime.
 *
 * Keyed by credential identity **within one workflow execution** only. This is not a
 * wallet-global ceiling: concurrent executions and other workflows each get a full budget.
 * Debit only via the caller's Map after a successful sign; callers must reload from flow
 * before each commit so parallel Sign branches cannot both spend the same remainder.
 */

export const EXECUTION_SPEND_KEY_PREFIX = 'stellarSpendByAsset:';

export type FlowContextBag = Record<string, unknown>;

type CredentialRef = { id?: string | null; name?: string };

/**
 * Scope key for one wallet credential inside one workflow execution.
 * Prefer the n8n credential id on the node; fall back to G + network passphrase
 * (public strings — never the secret seed).
 */
export function walletCredentialSpendScopeKey(args: {
	node?: { credentials?: Record<string, CredentialRef | undefined> };
	walletPublicKey?: string;
	networkPassphrase?: string;
}): string {
	const credId = args.node?.credentials?.stellarWalletApi?.id;
	if (typeof credId === 'string' && credId.trim() !== '') {
		return `${EXECUTION_SPEND_KEY_PREFIX}id:${credId.trim()}`;
	}
	const g = (args.walletPublicKey ?? '').trim();
	const pass = (args.networkPassphrase ?? '').trim();
	if (g.startsWith('G') && g.length >= 56) {
		return `${EXECUTION_SPEND_KEY_PREFIX}G:${g}|pass:${pass}`;
	}
	// Last resort: still isolate this execute's bag from other credentials' keys.
	return `${EXECUTION_SPEND_KEY_PREFIX}anon`;
}

/**
 * Read spent stroops from flow context. Values are JSON-safe decimal strings.
 * Unknown / malformed entries are skipped (fail closed toward zero prior spend).
 */
export function loadExecutionSpend(
	flow: FlowContextBag,
	scopeKey: string,
): Map<string, bigint> {
	const spent = new Map<string, bigint>();
	const raw = flow[scopeKey];
	if (raw === undefined || raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
		return spent;
	}
	for (const [asset, value] of Object.entries(raw as Record<string, unknown>)) {
		if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
			continue;
		}
		try {
			const n = BigInt(typeof value === 'bigint' ? value.toString() : value);
			if (n >= BigInt(0)) spent.set(asset, n);
		} catch {
			// skip illegible
		}
	}
	return spent;
}

/** Persist spent map as decimal strings (bigint is not JSON-safe). */
export function saveExecutionSpend(
	flow: FlowContextBag,
	scopeKey: string,
	spent: Map<string, bigint>,
): void {
	const out: Record<string, string> = {};
	for (const [asset, value] of spent) {
		out[asset] = value.toString();
	}
	flow[scopeKey] = out;
}

/**
 * Replace `spent` with the latest flow bag values (parallel Sign branches may have
 * committed while this execute awaited Horizon / SEP-29).
 */
export function reloadExecutionSpend(
	flow: FlowContextBag,
	scopeKey: string,
	spent: Map<string, bigint>,
): void {
	const latest = loadExecutionSpend(flow, scopeKey);
	spent.clear();
	for (const [asset, value] of latest) {
		spent.set(asset, value);
	}
}

/**
 * Shared flow bag for this workflow execution when `getContext('flow')` is available
 * (real n8n execute + Agent tool path). Without it, returns a fresh object so isolated
 * unit tests keep per-execute-only behaviour.
 */
export function getExecutionFlowContext(ctx: {
	getContext?: (type: 'flow' | 'node') => FlowContextBag;
}): FlowContextBag {
	if (typeof ctx.getContext === 'function') {
		try {
			const bag = ctx.getContext('flow');
			if (bag !== null && typeof bag === 'object' && !Array.isArray(bag)) {
				return bag as FlowContextBag;
			}
		} catch {
			// Missing executionData / stub — fall through to ephemeral.
		}
	}
	return {};
}
