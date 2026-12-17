/**
 * Hand-made n8n execute context for the Stellar Signer, plus an unsigned
 * payment builder and a wallet credential with a complete policy.
 * Keys are generated in memory per test; never place real seeds here.
 */
import { vi } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

export const TESTNET_PASSPHRASE = sdk.Networks.TESTNET;

export function unsignedPayment(opts: {
	source: ReturnType<typeof sdk.Keypair.random>;
	destination: string;
	amount?: string;
	maxTime: number;
}): { xdr: string; hash: string } {
	const account = new sdk.Account(opts.source.publicKey(), '9');
	const tx = new sdk.TransactionBuilder(account, {
		fee: '100',
		networkPassphrase: TESTNET_PASSPHRASE,
		timebounds: { minTime: 0, maxTime: opts.maxTime },
	})
		.addOperation(
			sdk.Operation.payment({
				destination: opts.destination,
				asset: sdk.Asset.native(),
				amount: opts.amount ?? '1',
			}),
		)
		.build();
	return { xdr: tx.toXDR(), hash: Buffer.from(tx.hash()).toString('hex') };
}

export function walletCredential(source: ReturnType<typeof sdk.Keypair.random>, destination: string) {
	return {
		secretKey: source.secret(),
		horizonUrl: 'https://horizon-testnet.stellar.org',
		networkPassphrase: TESTNET_PASSPHRASE,
		maxAmounts: 'XLM=10',
		allowedDestinations: destination,
		allowedOperations: 'payment',
		allowedAssets: 'XLM',
		maxFee: 1000,
		allowMessageSigning: false,
	};
}

/**
 * Signer context. `parameters` answers getNodeParameter by name; a name that
 * is present with the value undefined is returned as undefined (an unset
 * parameter), a missing name falls back to the caller's default.
 */
export function signerContext(opts: {
	operation: 'sign' | 'signAndSubmit' | 'submit';
	wallet: Record<string, unknown>;
	items: Array<{ xdr: string }>;
	httpRequest: (req: Record<string, unknown>) => Promise<unknown>;
	continueOnFail?: boolean;
	parameters?: Record<string, unknown>;
}) {
	const node = { name: 'Stellar Signer' };
	const parameters = opts.parameters ?? {};
	return {
		getInputData: () => opts.items.map(() => ({ json: {} })),
		getNodeParameter: (name: string, itemIndex: number, fallback?: unknown) => {
			if (name === 'operation') return opts.operation;
			if (name === 'transactionXdr') return opts.items[itemIndex]?.xdr ?? '';
			if (name === 'transactionHash') return '';
			if (Object.prototype.hasOwnProperty.call(parameters, name)) return parameters[name];
			if (fallback !== undefined) return fallback;
			throw new Error(`unexpected parameter ${name}`);
		},
		getCredentials: vi.fn(async () => opts.wallet),
		getNode: () => node,
		isToolExecution: () => false,
		continueOnFail: () => opts.continueOnFail === true,
		helpers: { httpRequest: opts.httpRequest },
	};
}

/** Count the POST requests a vitest-mocked httpRequest received. */
export function postCount(httpRequest: { mock: { calls: unknown[][] } }): number {
	return httpRequest.mock.calls.filter(
		(c) => String((c[0] as { method?: string }).method ?? 'GET').toUpperCase() === 'POST',
	).length;
}
