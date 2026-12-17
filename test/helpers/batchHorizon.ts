/**
 * Fake Horizon for multi-item Signer batches: answers to POST /transactions in
 * order, per-hash ledger answers to GET /transactions/{hash} once that hash was
 * posted, and faults injected on chosen GET / and GET /accounts/{id} calls.
 * Every request is logged with the hash it carried, so a test can say which
 * envelope was posted and which hash was looked up after its POST.
 * All state in memory, no network, no timers. Keys are made per test.
 */
import * as sdk from '@stellar/stellar-sdk/base';

export type HorizonAnswer = { statusCode: number; body: unknown };

export type BatchHorizonOpts = {
	passphrase: string;
	/** Account ids GET /accounts/{id} knows (SEP-29 check); others answer 404. */
	accounts?: string[];
	/**
	 * Answers to POST /transactions, in order. A missing entry answers a
	 * successful record for the posted hash. A function may throw.
	 */
	posts?: Array<HorizonAnswer | ((hash: string) => HorizonAnswer) | undefined>;
	/**
	 * Answer to GET /transactions/{hash} after that hash was posted.
	 * Default: a successful record when its POST answered 200, else 404.
	 */
	ledger?: Record<string, HorizonAnswer>;
	/** 1-based GET / call numbers that answer HTTP 503. */
	rootFailOn?: number[];
	/** 1-based GET /accounts/{id} call numbers that time out. */
	accountTimeoutOn?: number[];
};

export type BatchRequest = {
	method: string;
	path: string;
	/** Hash of the posted envelope (POST) or the hash looked up (GET /transactions/{hash}). */
	hash?: string;
	/** For a lookup: true when its hash had already been posted. */
	afterPost?: boolean;
};

function pathOf(url: string): string {
	try {
		return new URL(url).pathname;
	} catch {
		return url;
	}
}

function envelopeHash(body: unknown, passphrase: string): string {
	const text = String(body ?? '');
	const xdr = decodeURIComponent(text.replace(/^tx=/, ''));
	let tx = sdk.TransactionBuilder.fromXDR(xdr, passphrase);
	if (tx instanceof sdk.FeeBumpTransaction) tx = tx.innerTransaction;
	return Buffer.from(tx.hash()).toString('hex');
}

function httpError(statusCode: number, message: string, code?: string): Error {
	const err = new Error(message) as Error & {
		statusCode?: number;
		code?: string;
		response?: unknown;
	};
	if (statusCode) {
		err.statusCode = statusCode;
		err.response = { statusCode, body: { status: statusCode, title: message } };
	}
	if (code) err.code = code;
	return err;
}

export function successRecord(hash: string, ledger = 100): HorizonAnswer {
	return {
		statusCode: 200,
		body: { hash, successful: true, ledger, envelope_xdr: '', result_xdr: '' },
	};
}

export function failedRecord(hash: string): HorizonAnswer {
	return {
		statusCode: 200,
		body: { hash, successful: false, ledger: 101, fee_charged: '100' },
	};
}

export function rejectAnswer(code: string, operations?: string[]): HorizonAnswer {
	return {
		statusCode: 400,
		body: {
			title: 'Transaction Failed',
			extras: {
				result_codes: { transaction: code, ...(operations ? { operations } : {}) },
			},
		},
	};
}

export function statusAnswer(statusCode: number, title: string): HorizonAnswer {
	return { statusCode, body: { status: statusCode, title } };
}

export function batchHorizon(opts: BatchHorizonOpts) {
	const log: BatchRequest[] = [];
	const posted = new Map<string, HorizonAnswer>();
	let postCount = 0;
	let rootCount = 0;
	let accountCount = 0;
	const fn = async (req: Record<string, unknown>) => {
		const url = String(req.url ?? '');
		const method = String(req.method ?? 'GET').toUpperCase();
		const path = pathOf(url);
		if (method === 'GET' && (path === '/' || path === '')) {
			rootCount++;
			log.push({ method, path });
			if ((opts.rootFailOn ?? []).includes(rootCount)) {
				return Promise.reject(httpError(503, 'Service Unavailable'));
			}
			return { network_passphrase: opts.passphrase };
		}
		const account = /\/accounts\/([^/]+)$/.exec(path);
		if (method === 'GET' && account) {
			accountCount++;
			log.push({ method, path });
			if ((opts.accountTimeoutOn ?? []).includes(accountCount)) {
				return Promise.reject(httpError(0, 'timeout of 30000ms exceeded', 'ETIMEDOUT'));
			}
			const id = decodeURIComponent(account[1]!);
			if ((opts.accounts ?? []).includes(id)) {
				return { id, account_id: id, sequence: '1', data: {}, data_attr: {} };
			}
			return Promise.reject(httpError(404, 'Not Found'));
		}
		if (method === 'POST' && /\/transactions\/?$/.test(path)) {
			const hash = envelopeHash(req.body, opts.passphrase);
			log.push({ method, path, hash });
			const scripted = (opts.posts ?? [])[postCount];
			postCount++;
			const answer =
				typeof scripted === 'function' ? scripted(hash) : (scripted ?? successRecord(hash));
			posted.set(hash, answer);
			return { statusCode: answer.statusCode, body: answer.body, headers: {} };
		}
		const lookup = /\/transactions\/([0-9a-fA-F]+)$/.exec(path);
		if (method === 'GET' && lookup) {
			const hash = lookup[1]!.toLowerCase();
			const postAnswer = posted.get(hash);
			log.push({ method, path, hash, afterPost: postAnswer !== undefined });
			if (postAnswer === undefined) {
				return { statusCode: 404, body: { status: 404 }, headers: {} };
			}
			const answer =
				opts.ledger?.[hash] ??
				(postAnswer.statusCode === 200
					? successRecord(hash)
					: { statusCode: 404, body: { status: 404 } });
			return { statusCode: answer.statusCode, body: answer.body, headers: {} };
		}
		return Promise.reject(new Error(`batchHorizon: unexpected ${method} ${url}`));
	};
	return Object.assign(fn, {
		log,
		posts: () => log.filter((r) => r.method === 'POST'),
		postedHashes: () => log.filter((r) => r.method === 'POST').map((r) => r.hash!),
		/** GET /transactions/{hash} requests sent after that hash's POST. */
		lookupsAfterPost: (hash: string) =>
			log.filter((r) => r.method === 'GET' && r.hash === hash && r.afterPost === true),
	});
}

/** Unsigned payments from one source with consecutive sequences (seq0, seq0+1, ...). */
export function paymentBatch(opts: {
	source: ReturnType<typeof sdk.Keypair.random>;
	destination: string;
	count: number;
	passphrase: string;
	firstSequence?: number;
	amount?: string;
	maxTime?: number;
}): Array<{ xdr: string; hash: string }> {
	const maxTime = opts.maxTime ?? Math.floor(Date.now() / 1000) + 3000;
	const first = opts.firstSequence ?? 10;
	return Array.from({ length: opts.count }, (_, k) => {
		const tx = new sdk.TransactionBuilder(
			new sdk.Account(opts.source.publicKey(), String(first + k - 1)),
			{ fee: '100', networkPassphrase: opts.passphrase, timebounds: { minTime: 0, maxTime } },
		)
			.addOperation(
				sdk.Operation.payment({
					destination: opts.destination,
					asset: sdk.Asset.native(),
					amount: opts.amount ?? '1',
				}),
			)
			.build();
		return { xdr: tx.toXDR(), hash: Buffer.from(tx.hash()).toString('hex') };
	});
}

/** The same payments, signed by the source (for the Submit operation). */
export function signedBatch(
	source: ReturnType<typeof sdk.Keypair.random>,
	unsigned: Array<{ xdr: string; hash: string }>,
	passphrase: string,
): Array<{ xdr: string; hash: string }> {
	return unsigned.map(({ xdr, hash }) => {
		const tx = sdk.TransactionBuilder.fromXDR(xdr, passphrase);
		tx.sign(source);
		return { xdr: tx.toXDR(), hash };
	});
}
