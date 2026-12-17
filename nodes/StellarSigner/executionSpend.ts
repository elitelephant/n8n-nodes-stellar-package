/**
 * Maximum Amounts budget: one per wallet per top-level run.
 *
 * Scope. Everything one top-level run signs with one wallet counts against one
 * budget: Sign items, Loop turns, parallel branches, Agent tool calls, and the
 * sub-workflows that run calls (an Agent "Call n8n Workflow" tool runs its
 * sub-workflow as its own execution). A new top-level run starts fresh. The
 * wallet is the public key plus the network passphrase, so two credentials
 * that hold the same secret key share one budget.
 *
 * Where it lives. Two places, and a load takes the larger total per asset:
 * - the shared record, a map in this process keyed by the top-level run's
 *   execution id and the wallet. Sub-workflow executions find it through the
 *   execution context n8n gives them (`parentExecutionId`).
 * - the execution's own flow context (`getContext('flow')`), saved with the
 *   execution, so an execution that resumes after a wait or a restart still
 *   sees what it signed itself.
 *
 * Release. Only a top-level run (no parent) registers `onExecutionFinish` to
 * drop its entries; a sub-workflow's end never touches its caller's budget.
 * Where no top-level hook exists (the Signer runs only in sub-workflows, or the
 * host has no lifecycle hooks), an entry is dropped after it has not been read
 * or written for {@link SHARED_SPEND_IDLE_MS}. A full record refuses a new run
 * instead of dropping a live entry.
 *
 * Limits (documented): the record is in memory, so it is shared only inside one
 * n8n process; after a restart a run keeps what its own executions saved in
 * their flow context, not what its sub-workflows spent. A sub-workflow called
 * by another sub-workflow counts against its direct caller's run. If the host
 * gives no execution context, each execution keeps its own budget.
 *
 * Values are stroops as decimal strings in the flow context (bigint is not
 * JSON-safe). Debits happen only after a valid sign; callers reload before each
 * commit so parallel branches cannot both spend the same remainder.
 *
 * Same envelope twice. Each debit is also recorded by the hash of the envelope
 * it paid for, in the same two places. One envelope (one source, one sequence
 * number) can be applied at most once, so a second Sign of the same envelope in
 * the same run (Retry On Fail, an Agent calling again) is checked without its
 * earlier debit and is not debited again.
 */

export const EXECUTION_SPEND_KEY_PREFIX = 'stellarSpendByAsset:';

/** Flow key prefix of the per-envelope debits (same wallet scope as the spend). */
export const EXECUTION_DEBITS_KEY_PREFIX = 'stellarDebitByEnvelope:';

/** Entries not read or written for this long are dropped (24 hours). */
export const SHARED_SPEND_IDLE_MS = 24 * 60 * 60 * 1000;

/** Most top-level-run entries held at once; beyond this a new run is refused. */
export const SHARED_SPEND_MAX_RUNS = 20_000;

export type FlowContextBag = Record<string, unknown>;

type CredentialRef = { id?: string | null; name?: string };

type SharedEntry = {
	spent: Map<string, bigint>;
	/** Envelope hash → stroops debited for it, per asset. */
	debits: Map<string, Map<string, bigint>>;
	touchedAt: number;
};

/** rootExecutionId → wallet scope key → entry. */
const sharedRecord = new Map<string, Map<string, SharedEntry>>();
/** Top-level runs that already registered their release handler. */
const releaseRegistered = new Set<string>();
let entryCount = 0;

/**
 * Scope key for one wallet: G-address + network passphrase (public strings,
 * never the secret seed). The credential id is not part of it.
 */
export function walletCredentialSpendScopeKey(args: {
	node?: { credentials?: Record<string, CredentialRef | undefined> };
	walletPublicKey?: string;
	networkPassphrase?: string;
}): string {
	const g = (args.walletPublicKey ?? '').trim();
	const pass = (args.networkPassphrase ?? '').trim();
	if (g.startsWith('G') && g.length >= 56) {
		return `${EXECUTION_SPEND_KEY_PREFIX}G:${g}|pass:${pass}`;
	}
	// Last resort (an unreadable key is refused before signing anyway).
	return `${EXECUTION_SPEND_KEY_PREFIX}anon`;
}

/** Flow key an earlier version used: the credential id. Read once, then removed. */
function legacyFlowKey(node?: { credentials?: Record<string, CredentialRef | undefined> }): string | undefined {
	const credId = node?.credentials?.stellarWalletApi?.id;
	if (typeof credId === 'string' && credId.trim() !== '') {
		return `${EXECUTION_SPEND_KEY_PREFIX}id:${credId.trim()}`;
	}
	return undefined;
}

/**
 * Read spent stroops from flow context. Values are JSON-safe decimal strings.
 * Unknown / malformed entries are skipped.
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

function dropIdleEntries(now: number): void {
	for (const [root, wallets] of sharedRecord) {
		for (const [wallet, entry] of wallets) {
			if (now - entry.touchedAt > SHARED_SPEND_IDLE_MS) {
				wallets.delete(wallet);
				entryCount -= 1;
			}
		}
		if (wallets.size === 0) {
			sharedRecord.delete(root);
			releaseRegistered.delete(root);
		}
	}
}

function liveEntry(rootId: string, walletKey: string, now: number): SharedEntry | undefined {
	const entry = sharedRecord.get(rootId)?.get(walletKey);
	if (entry === undefined) return undefined;
	if (now - entry.touchedAt > SHARED_SPEND_IDLE_MS) {
		dropIdleEntries(now);
		return undefined;
	}
	entry.touchedAt = now;
	return entry;
}

/**
 * Make sure the shared record holds an entry for this run and wallet.
 * Returns false when the record is full (after dropping idle entries): the
 * caller must refuse, so no live budget is ever dropped to make room.
 */
export function reserveSharedSpend(rootExecutionId: string, walletKey: string): boolean {
	const now = Date.now();
	if (liveEntry(rootExecutionId, walletKey, now) !== undefined) return true;
	if (entryCount >= SHARED_SPEND_MAX_RUNS) dropIdleEntries(now);
	if (entryCount >= SHARED_SPEND_MAX_RUNS) return false;
	let wallets = sharedRecord.get(rootExecutionId);
	if (wallets === undefined) {
		wallets = new Map();
		sharedRecord.set(rootExecutionId, wallets);
	}
	wallets.set(walletKey, { spent: new Map(), debits: new Map(), touchedAt: now });
	entryCount += 1;
	return true;
}

/** Drop every entry of one top-level run. Safe to call more than once. */
export function releaseSharedSpend(rootExecutionId: string): void {
	const wallets = sharedRecord.get(rootExecutionId);
	if (wallets !== undefined) {
		entryCount -= wallets.size;
		sharedRecord.delete(rootExecutionId);
	}
	releaseRegistered.delete(rootExecutionId);
}

/** Empty the shared record (tests; a new process starts empty). */
export function resetSharedSpendStore(): void {
	sharedRecord.clear();
	releaseRegistered.clear();
	entryCount = 0;
}

/** Thrown when the shared record is full; the Sign is refused before signing. */
export class SharedSpendFullError extends Error {
	constructor() {
		super(
			`The Signer's shared Maximum Amounts budget record is full (${SHARED_SPEND_MAX_RUNS} runs signed within the last 24 hours have an open budget). Nothing was signed. A budget is never dropped to make room; try again after running workflows end.`,
		);
		this.name = 'SharedSpendFullError';
	}
}

/** What n8n gives a node about its execution (all optional for other hosts and fakes). */
export type SpendHost = {
	getContext?: (type: 'flow' | 'node') => FlowContextBag;
	getExecutionId?: () => string;
	getExecutionContext?: () => unknown;
	onExecutionFinish?: (handler: () => unknown) => void;
};

export type ExecutionSpend = {
	/** Current spent stroops per asset (mutated by the policy commit). */
	spentByAsset: Map<string, bigint>;
	/** Re-read the larger of the shared record and the flow bag into `spentByAsset`. */
	reload: () => void;
	/** Write `spentByAsset` to the shared record and the flow bag. */
	persist: () => void;
	/**
	 * True when sub-workflows share this budget with the run that called them.
	 * False when the host gives no execution context: each execution keeps its own.
	 */
	sharedWithCallers: boolean;
	/** Stroops per asset already debited in this run for this envelope hash, if any. */
	debitedFor: (envelopeHash: string) => Map<string, bigint> | undefined;
	/** Record what one envelope's sign debited (call after `persist`). */
	recordDebit: (envelopeHash: string, amounts: Map<string, bigint>) => void;
};

function readParentExecutionId(host: SpendHost): { visible: boolean; parent?: string } {
	if (typeof host.getExecutionContext !== 'function') return { visible: false };
	let context: unknown;
	try {
		context = host.getExecutionContext();
	} catch {
		return { visible: false };
	}
	if (context === null || typeof context !== 'object') return { visible: false };
	const parent = (context as { parentExecutionId?: unknown }).parentExecutionId;
	if (typeof parent === 'string' && parent.trim() !== '') {
		return { visible: true, parent: parent.trim() };
	}
	return { visible: true };
}

function readExecutionId(host: SpendHost): string | undefined {
	if (typeof host.getExecutionId !== 'function') return undefined;
	try {
		const id = host.getExecutionId();
		return typeof id === 'string' && id.trim() !== '' ? id.trim() : undefined;
	} catch {
		return undefined;
	}
}

function maxPerAsset(...maps: Array<Map<string, bigint> | undefined>): Map<string, bigint> {
	const out = new Map<string, bigint>();
	for (const map of maps) {
		if (map === undefined) continue;
		for (const [asset, value] of map) {
			const current = out.get(asset);
			if (current === undefined || value > current) out.set(asset, value);
		}
	}
	return out;
}

/**
 * Open the Maximum Amounts budget for one Sign execute.
 * Throws {@link SharedSpendFullError} when the shared record is full.
 */
export function openExecutionSpend(
	host: SpendHost,
	args: {
		node?: { credentials?: Record<string, CredentialRef | undefined> };
		walletPublicKey?: string;
		networkPassphrase?: string;
	},
): ExecutionSpend {
	const flow = getExecutionFlowContext(host);
	const walletKey = walletCredentialSpendScopeKey(args);
	const legacyKey = legacyFlowKey(args.node);
	const executionId = readExecutionId(host);
	const parent = readParentExecutionId(host);
	const rootId = parent.visible && executionId !== undefined ? (parent.parent ?? executionId) : undefined;

	if (rootId !== undefined) {
		if (!reserveSharedSpend(rootId, walletKey)) {
			throw new SharedSpendFullError();
		}
		const isTopLevel = parent.parent === undefined;
		if (
			isTopLevel &&
			typeof host.onExecutionFinish === 'function' &&
			!releaseRegistered.has(rootId)
		) {
			releaseRegistered.add(rootId);
			host.onExecutionFinish(() => {
				releaseSharedSpend(rootId);
			});
		}
	}

	const spentByAsset = new Map<string, bigint>();
	const reload = (): void => {
		const shared = rootId !== undefined ? liveEntry(rootId, walletKey, Date.now())?.spent : undefined;
		const legacy = legacyKey !== undefined ? loadExecutionSpend(flow, legacyKey) : undefined;
		const latest = maxPerAsset(shared, loadExecutionSpend(flow, walletKey), legacy);
		spentByAsset.clear();
		for (const [asset, value] of latest) spentByAsset.set(asset, value);
	};
	const persist = (): void => {
		saveExecutionSpend(flow, walletKey, spentByAsset);
		if (legacyKey !== undefined && legacyKey !== walletKey) delete flow[legacyKey];
		if (rootId === undefined) return;
		let entry = liveEntry(rootId, walletKey, Date.now());
		if (entry === undefined && reserveSharedSpend(rootId, walletKey)) {
			entry = liveEntry(rootId, walletKey, Date.now());
		}
		if (entry === undefined) return;
		entry.spent = maxPerAsset(entry.spent, spentByAsset);
	};
	const debitsKey = walletKey.replace(EXECUTION_SPEND_KEY_PREFIX, EXECUTION_DEBITS_KEY_PREFIX);
	const debitedFor = (envelopeHash: string): Map<string, bigint> | undefined => {
		const hash = envelopeHash.toLowerCase();
		const shared =
			rootId !== undefined ? liveEntry(rootId, walletKey, Date.now())?.debits.get(hash) : undefined;
		const bag = flow[debitsKey];
		const own =
			bag !== null && typeof bag === 'object' && !Array.isArray(bag)
				? loadExecutionSpend(bag as FlowContextBag, hash)
				: undefined;
		const found = maxPerAsset(shared, own);
		return found.size > 0 ? found : undefined;
	};
	const recordDebit = (envelopeHash: string, amounts: Map<string, bigint>): void => {
		const hash = envelopeHash.toLowerCase();
		const positive = new Map([...amounts].filter(([, value]) => value > BigInt(0)));
		if (positive.size === 0) return;
		const current = flow[debitsKey];
		const bag: FlowContextBag =
			current !== null && typeof current === 'object' && !Array.isArray(current)
				? (current as FlowContextBag)
				: {};
		saveExecutionSpend(bag, hash, positive);
		flow[debitsKey] = bag;
		if (rootId === undefined) return;
		const entry = liveEntry(rootId, walletKey, Date.now());
		if (entry !== undefined) entry.debits.set(hash, maxPerAsset(entry.debits.get(hash), positive));
	};
	reload();
	return {
		spentByAsset,
		reload,
		persist,
		sharedWithCallers: rootId !== undefined,
		debitedFor,
		recordDebit,
	};
}

/** `spent` minus one earlier debit, per asset, never below zero (a copy). */
export function spendWithoutDebit(
	spent: Map<string, bigint>,
	debit: Map<string, bigint>,
): Map<string, bigint> {
	const out = new Map(spent);
	for (const [asset, value] of debit) {
		const current = out.get(asset) ?? BigInt(0);
		out.set(asset, current > value ? current - value : BigInt(0));
	}
	return out;
}

/** What a commit added to `after` compared with `before`, per asset. */
export function spendAdded(
	before: Map<string, bigint>,
	after: Map<string, bigint>,
): Map<string, bigint> {
	const out = new Map<string, bigint>();
	for (const [asset, value] of after) {
		const added = value - (before.get(asset) ?? BigInt(0));
		if (added > BigInt(0)) out.set(asset, added);
	}
	return out;
}

/**
 * Sentence added to an amount refusal when sub-workflows cannot share the budget
 * on this host.
 */
export const SEPARATE_BUDGET_NOTE =
	'On this n8n the Signer cannot see which run called it, so each sub-workflow run has its own budget here.';
