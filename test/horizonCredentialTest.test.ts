import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const { testHorizonCredential } = require(
	join(root, 'dist/credentials/horizonCredentialTest.js'),
) as typeof import('../credentials/horizonCredentialTest');

const PASSPHRASE = 'Test SDF Network ; September 2015';
/** Format-only fake seed (S + 55 base32 chars). Not a funded account. */
const VALID_SEED = `S${'A'.repeat(55)}`;

function makeCtx(request: ReturnType<typeof vi.fn>) {
	return {
		helpers: { request },
		logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
	};
}

describe('horizonCredentialTest (helpers.request)', () => {
	it('succeeds with Horizon-shaped root and matching passphrase (API)', async () => {
		const request = vi.fn(async () => ({ network_passphrase: PASSPHRASE }));
		const ctx = makeCtx(request);
		const result = await testHorizonCredential.call(ctx as never, {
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
		expect(request.mock.calls[0]?.[0]).not.toHaveProperty('httpRequest');
	});

	it('succeeds for wallet when secret seed format is valid', async () => {
		const request = vi.fn(async () => ({ network_passphrase: PASSPHRASE }));
		const ctx = makeCtx(request);
		const result = await testHorizonCredential.call(
			ctx as never,
			{
				data: {
					horizonUrl: 'https://horizon-testnet.stellar.org/',
					networkPassphrase: PASSPHRASE,
					secretKey: VALID_SEED,
				},
			},
			{ requireSecretKey: true },
		);
		expect(result.status).toBe('OK');
	});

	it('fails distinctly when helpers.request throws (bad URL / unreachable)', async () => {
		const request = vi.fn(async () => {
			throw new Error('connect ECONNREFUSED');
		});
		const ctx = makeCtx(request);
		const result = await testHorizonCredential.call(ctx as never, {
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
		const result = await testHorizonCredential.call(ctx as never, {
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
		const result = await testHorizonCredential.call(ctx as never, {
			data: {
				horizonUrl: 'https://horizon-testnet.stellar.org',
				networkPassphrase: 'Public Global Stellar Network ; September 2015',
			},
		});
		expect(result.status).toBe('Error');
		expect(result.message).toMatch(/does not match/);
	});

	it('fails distinctly for non-seed secret before calling request', async () => {
		const request = vi.fn(async () => ({ network_passphrase: PASSPHRASE }));
		const ctx = makeCtx(request);
		const result = await testHorizonCredential.call(
			ctx as never,
			{
				data: {
					horizonUrl: 'https://horizon-testnet.stellar.org',
					networkPassphrase: PASSPHRASE,
					secretKey: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
				},
			},
			{ requireSecretKey: true },
		);
		expect(result.status).toBe('Error');
		expect(result.message).toMatch(/secret seed/i);
		expect(request).not.toHaveBeenCalled();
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
		const result = await testHorizonCredential.call(ctx as never, {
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
