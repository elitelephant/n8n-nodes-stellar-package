/**
 * Scripted fake Horizon over the n8n httpRequest signature, for tests that
 * drive whole node executions. All state in memory, no network.
 *
 * Tests import the package code they exercise with plain relative imports
 * (for example `../nodes/Stellar/Stellar.node` or `@stellar/stellar-sdk/base`),
 * so the same files also run against dist/ in `npm run test:dist`. Checks that
 * need files on disk, the build output, npm pack or the lint and scanner tools
 * belong in scripts/checks/ (see scripts/lib/packageFiles.mjs), not here.
 */

export const TESTNET = 'Test SDF Network ; September 2015';
export const PUBLIC = 'Public Global Stellar Network ; September 2015';

export type ScriptedHorizonOpts = {
	passphrase: string;
	/** Account ids that exist (GET /accounts/{id}); others answer 404. */
	accounts?: string[];
	/** POST /transactions answers, in order; the last one repeats. */
	submits?: Array<{ statusCode: number; body: unknown }>;
	/** GET /accounts/{id}/payments body. */
	payments?: unknown;
	/** Make every request fail as if Horizon were unreachable. */
	unreachable?: boolean;
};

export type ScriptedRequest = { method: string; url: string; body?: unknown };

function pathOf(url: string): string {
	try {
		return new URL(url).pathname;
	} catch {
		return url;
	}
}

function notFound(): Error {
	const err = new Error('Not Found') as Error & { statusCode?: number; response?: unknown };
	err.statusCode = 404;
	err.response = { statusCode: 404, body: { status: 404, title: 'Resource Missing' } };
	return err;
}

export function scriptedHorizon(opts: ScriptedHorizonOpts) {
	const log: ScriptedRequest[] = [];
	let submitCount = 0;
	const fn = async (req: Record<string, unknown>) => {
		const url = String(req.url ?? '');
		const method = String(req.method ?? 'GET').toUpperCase();
		log.push({ method, url, body: req.body });
		if (opts.unreachable) {
			const e = new Error('connect ECONNREFUSED 127.0.0.1:1') as Error & { code?: string };
			e.code = 'ECONNREFUSED';
			throw e;
		}
		const path = pathOf(url);
		if (method === 'GET' && (path === '/' || path === '')) {
			return { network_passphrase: opts.passphrase };
		}
		if (method === 'GET' && /\/accounts\/[^/]+\/payments/.test(path)) {
			return opts.payments ?? { _embedded: { records: [] } };
		}
		const account = /\/accounts\/([^/]+)$/.exec(path);
		if (method === 'GET' && account) {
			const id = decodeURIComponent(account[1]!);
			if ((opts.accounts ?? []).includes(id)) {
				return { id, account_id: id, data: {}, data_attr: {} };
			}
			throw notFound();
		}
		if (method === 'POST' && /\/transactions\/?$/.test(path)) {
			const list = opts.submits ?? [];
			const answer = list[Math.min(submitCount, list.length - 1)];
			submitCount++;
			if (!answer) throw new Error('scriptedHorizon: unexpected submit POST');
			return { statusCode: answer.statusCode, body: answer.body, headers: {} };
		}
		if (method === 'GET' && /\/transactions\/[0-9a-fA-F]+/.test(path)) {
			return { statusCode: 404, body: { status: 404 }, headers: {} };
		}
		throw new Error(`scriptedHorizon: unexpected ${method} ${url}`);
	};
	return Object.assign(fn, {
		log,
		posts: () => log.filter((entry) => entry.method === 'POST'),
	});
}
