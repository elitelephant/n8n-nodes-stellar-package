/**
 * Shared fake-Horizon helpers for CI suites (Sign pin, SEP-29, submit, lookup).
 * No real network. Never place secret seeds here.
 */
import { vi } from 'vitest';

export type FakeHorizonOpts = {
	/** Horizon root network_passphrase (pin). */
	passphrase: string;
	/** Optional account id for GET /accounts/{id}. */
	accountId?: string;
	/** When true, account advertises SEP-29 memo_required. */
	memoRequired?: boolean;
	/** When set, GET /accounts/{id} returns this status (e.g. 404). */
	accountStatus?: number;
	/** POST /transactions response (returnFullResponse shape). */
	submit?: {
		statusCode: number;
		body: unknown;
		headers?: Record<string, string>;
	};
	/** GET /transactions/{hash} for uncertain lookup. */
	lookupByHash?: Record<
		string,
		{ statusCode: number; body: unknown } | (() => { statusCode: number; body: unknown })
	>;
	/** Extra handler after built-ins; throw to fail the test. */
	onOther?: (method: string, url: string, opts: Record<string, unknown>) => Promise<unknown>;
};

function isHorizonRoot(url: string): boolean {
	try {
		const u = new URL(url);
		return u.pathname === '/' || u.pathname === '';
	} catch {
		return url.endsWith('/') && !url.includes('/accounts/') && !url.includes('/transactions');
	}
}

/**
 * Build a vitest httpRequest mock that speaks enough Horizon for Sign/Submit checks.
 */
export function fakeHorizonHttp(opts: FakeHorizonOpts) {
	return vi.fn(async (req: Record<string, unknown>) => {
		const url = String(req.url ?? '');
		const method = String(req.method ?? 'GET').toUpperCase();

		if (method === 'GET' && isHorizonRoot(url)) {
			return { network_passphrase: opts.passphrase };
		}

		if (opts.accountId && method === 'GET' && url.includes(`/accounts/${opts.accountId}`)) {
			if (opts.accountStatus === 404) {
				const err = new Error('Not Found') as Error & {
					statusCode?: number;
					response?: { statusCode?: number; body?: unknown };
				};
				err.statusCode = 404;
				err.response = { statusCode: 404, body: { status: 404, title: 'Resource Missing' } };
				throw err;
			}
			const flag = opts.memoRequired ? { 'config.memo_required': 'MQ==' } : {};
			return {
				id: opts.accountId,
				account_id: opts.accountId,
				data: flag,
				data_attr: flag,
			};
		}

		if (method === 'POST' && /\/transactions\/?$/.test(url)) {
			if (!opts.submit) {
				throw new Error(`unexpected submit POST ${url}`);
			}
			return {
				statusCode: opts.submit.statusCode,
				body: opts.submit.body,
				headers: opts.submit.headers ?? {},
			};
		}

		if (method === 'GET' && /\/transactions\/[0-9a-fA-F]+/.test(url)) {
			if (opts.lookupByHash) {
				for (const [hash, spec] of Object.entries(opts.lookupByHash)) {
					if (url.includes(`/transactions/${hash}`)) {
						const resolved = typeof spec === 'function' ? spec() : spec;
						if (resolved.statusCode >= 400) {
							const err = new Error('lookup failed') as Error & {
								statusCode?: number;
								response?: { statusCode?: number; body?: unknown };
							};
							err.statusCode = resolved.statusCode;
							err.response = {
								statusCode: resolved.statusCode,
								body: resolved.body,
							};
							throw err;
						}
						return {
							statusCode: resolved.statusCode,
							body: resolved.body,
							headers: {},
						};
					}
				}
			}
			// Default: not on ledger yet (pre-submit idempotency lookup).
			return { statusCode: 404, body: { status: 404 }, headers: {} };
		}

		if (opts.onOther) {
			return opts.onOther(method, url, req);
		}
		throw new Error(`unexpected http ${method} ${url}`);
	});
}
