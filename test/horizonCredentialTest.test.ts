import { describe, expect, it, vi } from 'vitest';
import {
	testStellarApiCredential,
	testStellarWalletCredential,
	evaluateHorizonRoot,
} from '../credentials/horizonCredentialTest';
import { WHY } from '../nodes/StellarSigner/policyGuard';
import * as sdk from '@stellar/stellar-sdk/base';

const PASSPHRASE = 'Test SDF Network ; September 2015';
/** Checksum-valid throwaway seed (not a funded account). Regenerated each process. */
const VALID_SEED = sdk.Keypair.random().secret();
/** Well-formed S-shape that fails StrKey checksum (Problem 23). */
const BAD_CHECKSUM_SEED = `S${'A'.repeat(55)}`;
const G_ADDRESS = sdk.Keypair.random().publicKey();

function makeCtx(request: ReturnType<typeof vi.fn>) {
	return {
		helpers: { request },
		logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	};
}

const completePolicy = {
	maxAmounts: 'XLM=10',
	allowedDestinations: G_ADDRESS,
	maxFee: 1000,
};

describe('evaluateHorizonRoot', () => {
	it('accepts Horizon-shaped body with matching passphrase', () => {
		expect(evaluateHorizonRoot({ network_passphrase: PASSPHRASE }, PASSPHRASE)).toEqual({
			status: 'OK',
			message: 'Connection tested successfully',
		});
	});

	it('rejects missing network_passphrase', () => {
		const result = evaluateHorizonRoot({ hello: 'world' }, PASSPHRASE);
		expect(result.status).toBe('Error');
		expect(result.message).toMatch(/missing network_passphrase/);
	});
});

describe('testStellarApiCredential (literal helpers.request)', () => {
	it('succeeds with Horizon-shaped root and matching passphrase', async () => {
		const request = vi.fn(async () => ({ network_passphrase: PASSPHRASE }));
		const ctx = makeCtx(request);
		const result = await testStellarApiCredential.call(ctx as never, {
			data: {
				horizonUrl: 'https://horizon-testnet.stellar.org',
				networkPassphrase: PASSPHRASE,
			},
		});
		expect(result).toEqual({ status: 'OK', message: 'Connection tested successfully' });
		expect(request).toHaveBeenCalledOnce();
		expect(request.mock.calls[0]?.[0]).toMatchObject({
			uri: 'https://horizon-testnet.stellar.org/',
			method: 'GET',
			json: true,
		});
	});

	it('fails distinctly when helpers.request throws (bad URL / unreachable)', async () => {
		const request = vi.fn(async () => {
			throw new Error('connect ECONNREFUSED');
		});
		const ctx = makeCtx(request);
		const result = await testStellarApiCredential.call(ctx as never, {
			data: {
				horizonUrl: 'https://not-horizon.example',
				networkPassphrase: PASSPHRASE,
			},
		});
		expect(result.status).toBe('Error');
		expect(result.message).toMatch(/Could not reach Horizon/);
		expect(result.message).toMatch(/ECONNREFUSED/);
	});

	it('fails distinctly when body is not Horizon JSON', async () => {
		const request = vi.fn(async () => ({ hello: 'world' }));
		const ctx = makeCtx(request);
		const result = await testStellarApiCredential.call(ctx as never, {
			data: {
				horizonUrl: 'https://example.com',
				networkPassphrase: PASSPHRASE,
			},
		});
		expect(result.status).toBe('Error');
		expect(result.message).toMatch(/missing network_passphrase/);
	});

	it('fails distinctly when passphrase does not match Horizon', async () => {
		const request = vi.fn(async () => ({ network_passphrase: PASSPHRASE }));
		const ctx = makeCtx(request);
		const result = await testStellarApiCredential.call(ctx as never, {
			data: {
				horizonUrl: 'https://horizon-testnet.stellar.org',
				networkPassphrase: 'Public Global Stellar Network ; September 2015',
			},
		});
		expect(result.status).toBe('Error');
		expect(result.message).toMatch(/does not match/);
	});

	it('does not call httpRequest (credential helpers expose request only)', async () => {
		const request = vi.fn(async () => ({ network_passphrase: PASSPHRASE }));
		const httpRequest = vi.fn(async () => {
			throw new Error('httpRequest must not be used in credential test');
		});
		const ctx = {
			helpers: { request, httpRequest },
			logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
		};
		const result = await testStellarApiCredential.call(ctx as never, {
			data: {
				horizonUrl: 'https://horizon-testnet.stellar.org',
				networkPassphrase: PASSPHRASE,
			},
		});
		expect(result.status).toBe('OK');
		expect(request).toHaveBeenCalled();
		expect(httpRequest).not.toHaveBeenCalled();
	});
});

describe('testStellarWalletCredential (StrKey + policy + Horizon)', () => {
	it('succeeds when secret checksum, policy, and Horizon match', async () => {
		const request = vi.fn(async () => ({ network_passphrase: PASSPHRASE }));
		const ctx = makeCtx(request);
		const result = await testStellarWalletCredential.call(ctx as never, {
			data: {
				horizonUrl: 'https://horizon-testnet.stellar.org/',
				networkPassphrase: PASSPHRASE,
				secretKey: VALID_SEED,
				...completePolicy,
			},
		});
		expect(result.status).toBe('OK');
		expect(request).toHaveBeenCalledOnce();
	});

	it('fails distinctly for missing secret before calling request', async () => {
		const request = vi.fn(async () => ({ network_passphrase: PASSPHRASE }));
		const ctx = makeCtx(request);
		const result = await testStellarWalletCredential.call(ctx as never, {
			data: {
				horizonUrl: 'https://horizon-testnet.stellar.org',
				networkPassphrase: PASSPHRASE,
				secretKey: '',
				...completePolicy,
			},
		});
		expect(result.status).toBe('Error');
		expect(result.message).toMatch(/Secret Key is required/);
		expect(request).not.toHaveBeenCalled();
	});

	it('fails distinctly for G-address before calling request', async () => {
		const request = vi.fn(async () => ({ network_passphrase: PASSPHRASE }));
		const ctx = makeCtx(request);
		const result = await testStellarWalletCredential.call(ctx as never, {
			data: {
				horizonUrl: 'https://horizon-testnet.stellar.org',
				networkPassphrase: PASSPHRASE,
				secretKey: G_ADDRESS,
				...completePolicy,
			},
		});
		expect(result.status).toBe('Error');
		expect(result.message).toMatch(/public G-address/i);
		expect(request).not.toHaveBeenCalled();
	});

	it('fails distinctly for well-formed but invalid S-key checksum (Problem 23)', async () => {
		expect(sdk.StrKey.isValidEd25519SecretSeed(BAD_CHECKSUM_SEED)).toBe(false);
		const request = vi.fn(async () => ({ network_passphrase: PASSPHRASE }));
		const ctx = makeCtx(request);
		const result = await testStellarWalletCredential.call(ctx as never, {
			data: {
				horizonUrl: 'https://horizon-testnet.stellar.org',
				networkPassphrase: PASSPHRASE,
				secretKey: BAD_CHECKSUM_SEED,
				...completePolicy,
			},
		});
		expect(result.status).toBe('Error');
		expect(result.message).toMatch(/checksum|malformed/i);
		expect(request).not.toHaveBeenCalled();
	});

	it('fails with combined WHY when several policy bounds are missing', async () => {
		const request = vi.fn(async () => ({ network_passphrase: PASSPHRASE }));
		const ctx = makeCtx(request);
		const result = await testStellarWalletCredential.call(ctx as never, {
			data: {
				horizonUrl: 'https://horizon-testnet.stellar.org',
				networkPassphrase: PASSPHRASE,
				secretKey: VALID_SEED,
				maxAmounts: '',
				allowedDestinations: '',
				maxFee: 0,
			},
		});
		expect(result.status).toBe('Error');
		expect(result.message).toBe(WHY.incompletePolicy);
		expect(request).not.toHaveBeenCalled();
	});

	it('fails with missingMaxAmounts WHY when only amounts are blank', async () => {
		const request = vi.fn(async () => ({ network_passphrase: PASSPHRASE }));
		const ctx = makeCtx(request);
		const result = await testStellarWalletCredential.call(ctx as never, {
			data: {
				horizonUrl: 'https://horizon-testnet.stellar.org',
				networkPassphrase: PASSPHRASE,
				secretKey: VALID_SEED,
				maxAmounts: '',
				allowedDestinations: G_ADDRESS,
				maxFee: 1000,
			},
		});
		expect(result.status).toBe('Error');
		expect(result.message).toBe(WHY.missingMaxAmounts);
		expect(request).not.toHaveBeenCalled();
	});

	it('fails with missingAllowedDestinations WHY when only destinations are blank', async () => {
		const request = vi.fn(async () => ({ network_passphrase: PASSPHRASE }));
		const ctx = makeCtx(request);
		const result = await testStellarWalletCredential.call(ctx as never, {
			data: {
				horizonUrl: 'https://horizon-testnet.stellar.org',
				networkPassphrase: PASSPHRASE,
				secretKey: VALID_SEED,
				maxAmounts: 'XLM=10',
				allowedDestinations: '',
				maxFee: 1000,
			},
		});
		expect(result.status).toBe('Error');
		expect(result.message).toBe(WHY.missingAllowedDestinations);
		expect(request).not.toHaveBeenCalled();
	});

	it('fails with missingMaxFee WHY when fee is zero', async () => {
		const request = vi.fn(async () => ({ network_passphrase: PASSPHRASE }));
		const ctx = makeCtx(request);
		const result = await testStellarWalletCredential.call(ctx as never, {
			data: {
				horizonUrl: 'https://horizon-testnet.stellar.org',
				networkPassphrase: PASSPHRASE,
				secretKey: VALID_SEED,
				maxAmounts: 'XLM=10',
				allowedDestinations: G_ADDRESS,
				maxFee: 0,
			},
		});
		expect(result.status).toBe('Error');
		expect(result.message).toBe(WHY.missingMaxFee);
		expect(request).not.toHaveBeenCalled();
	});
});
