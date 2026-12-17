/**
 * Fake Horizon for submit-outcome tests: one scripted answer to POST /transactions
 * and scripted answers to GET /transactions/{hash}, with a request log, plus
 * signed payment and fee-bump envelopes made from keys generated in memory.
 * No network, no timers of its own. Never place real seeds here.
 */
import { vi } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

export const PASSPHRASE = sdk.Networks.TESTNET;
export const HORIZON = 'https://horizon-testnet.stellar.org';

export type Answer = { statusCode: number; body: unknown };

export type SubmitScenarioOpts = {
	/** Answer to POST /transactions. A function may throw (network failure). */
	submit: Answer | (() => Answer);
	/**
	 * Answers to GET /transactions/{hash} after the POST, in order (the last one
	 * repeats). Before the POST every lookup answers 404 (not on ledger yet).
	 * Default: 404.
	 */
	lookupAfterPost?: Answer[];
	/** Account ids GET /accounts/{id} knows (SEP-29 check). */
	accounts?: string[];
};

export type LoggedRequest = { method: string; path: string; afterPost: boolean };

function pathOf(url: string): string {
	try {
		return new URL(url).pathname;
	} catch {
		return url;
	}
}

export function submitScenario(opts: SubmitScenarioOpts) {
	const log: LoggedRequest[] = [];
	let posted = false;
	let lookupIndex = 0;
	const fn = vi.fn(async (req: Record<string, unknown>) => {
		const url = String(req.url ?? '');
		const method = String(req.method ?? 'GET').toUpperCase();
		const path = pathOf(url);
		log.push({ method, path, afterPost: posted });
		if (method === 'GET' && (path === '/' || path === '')) {
			return { network_passphrase: PASSPHRASE };
		}
		const account = /\/accounts\/([^/]+)$/.exec(path);
		if (method === 'GET' && account) {
			const id = decodeURIComponent(account[1]!);
			if ((opts.accounts ?? []).includes(id)) {
				return { id, account_id: id, sequence: '1', data: {}, data_attr: {} };
			}
			const err = new Error('Not Found') as Error & { statusCode?: number; response?: unknown };
			err.statusCode = 404;
			err.response = { statusCode: 404, body: { status: 404 } };
			throw err;
		}
		if (method === 'POST' && /\/transactions\/?$/.test(path)) {
			posted = true;
			const answer = typeof opts.submit === 'function' ? opts.submit() : opts.submit;
			return { statusCode: answer.statusCode, body: answer.body, headers: {} };
		}
		if (method === 'GET' && /\/transactions\/[0-9a-fA-F]+$/.test(path)) {
			if (!posted) return { statusCode: 404, body: { status: 404 }, headers: {} };
			const list = opts.lookupAfterPost ?? [{ statusCode: 404, body: { status: 404 } }];
			const answer = list[Math.min(lookupIndex, list.length - 1)]!;
			lookupIndex++;
			return { statusCode: answer.statusCode, body: answer.body, headers: {} };
		}
		throw new Error(`submitScenario: unexpected ${method} ${url}`);
	});
	return Object.assign(fn, {
		log,
		/** GET /transactions/{hash} requests sent after the POST. */
		lookupsAfterPost: (hash?: string) =>
			log.filter(
				(r) =>
					r.afterPost &&
					r.method === 'GET' &&
					/\/transactions\/[0-9a-fA-F]+$/.test(r.path) &&
					(hash === undefined || r.path.endsWith(`/${hash}`)),
			),
		posts: () => log.filter((r) => r.method === 'POST'),
	});
}

/** Signed native payment envelope (source sequence 10). */
export function signedPayment(opts: { maxTime?: number } = {}) {
	const source = sdk.Keypair.random();
	const destination = sdk.Keypair.random().publicKey();
	const tx = new sdk.TransactionBuilder(new sdk.Account(source.publicKey(), '9'), {
		fee: '100',
		networkPassphrase: PASSPHRASE,
		timebounds: { minTime: 0, maxTime: opts.maxTime ?? Math.floor(Date.now() / 1000) + 300 },
	})
		.addOperation(
			sdk.Operation.payment({ destination, asset: sdk.Asset.native(), amount: '1' }),
		)
		.build();
	tx.sign(source);
	return {
		source,
		destination,
		xdr: tx.toXDR(),
		hash: Buffer.from(tx.hash()).toString('hex'),
	};
}

/** Signed fee-bump envelope around a signed payment. lookupHash is the inner hash. */
export function signedFeeBump() {
	const inner = signedPayment();
	const feeSource = sdk.Keypair.random();
	const innerTx = sdk.TransactionBuilder.fromXDR(inner.xdr, PASSPHRASE) as sdk.Transaction;
	const bump = sdk.TransactionBuilder.buildFeeBumpTransaction(
		feeSource,
		'200',
		innerTx,
		PASSPHRASE,
	);
	bump.sign(feeSource);
	return {
		destination: inner.destination,
		xdr: bump.toXDR(),
		innerHash: inner.hash,
		outerHash: Buffer.from(bump.hash()).toString('hex'),
	};
}

/**
 * Run `fn` with setTimeout faked, advancing the clock until it settles, so the
 * lookup waits between attempts (n8n's sleep) take no wall time.
 */
export async function withFastSleep<T>(fn: () => Promise<T>): Promise<T> {
	vi.useFakeTimers({ toFake: ['setTimeout'] });
	try {
		let done = false;
		const settled = fn().then(
			(value) => ({ ok: true as const, value }),
			(error: unknown) => ({ ok: false as const, error }),
		);
		void settled.then(() => {
			done = true;
		});
		while (!done) await vi.advanceTimersByTimeAsync(1000);
		const result = await settled;
		if (!result.ok) throw result.error;
		return result.value;
	} finally {
		vi.useRealTimers();
	}
}

/** Text of a thrown node error: message plus description. */
export function errorText(error: unknown): string {
	if (!(error instanceof Error)) return String(error ?? '');
	const extra = error as Error & { description?: unknown };
	return `${error.message}\n${String(extra.description ?? '')}`;
}
