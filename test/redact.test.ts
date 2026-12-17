/**
 * The secret scrub: hides only text that decodes as a valid Stellar secret
 * seed (any letter case), leaves transaction envelopes, hashes and public
 * keys alone, and never throws on a Signer item; it returns the item cleaned.
 */
import { describe, expect, it } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import {
	HIDDEN,
	hideSecretsInItem,
	looksLikeSecretSeed,
	networkFailureText,
	scrubErrorInPlace,
	scrubJsonValue,
	scrubSecretShapes,
} from '../transport/redact';
import { continueFailErrorJson } from '../nodes/helpers/continueFailError';

const seed = () => sdk.Keypair.random().secret();

function holds(text: string, s: string): boolean {
	return text.toLowerCase().includes(s.slice(0, 20).toLowerCase());
}

/** A 56-character base32 text that starts with S but fails the checksum. */
function badChecksumLookAlike(): string {
	const s = seed();
	const last = s[55] === 'A' ? 'B' : 'A';
	return s.slice(0, 55) + last;
}

function signedEnvelope(): { xdr: string; hash: string } {
	const source = sdk.Keypair.random();
	const tx = new sdk.TransactionBuilder(new sdk.Account(source.publicKey(), '1'), {
		fee: '100',
		networkPassphrase: sdk.Networks.TESTNET,
		timebounds: { minTime: 0, maxTime: 0 },
	})
		.addOperation(
			sdk.Operation.payment({
				destination: sdk.Keypair.random().publicKey(),
				asset: sdk.Asset.native(),
				amount: '1',
			}),
		)
		.build();
	tx.sign(source);
	return { xdr: tx.toXDR(), hash: Buffer.from(tx.hash()).toString('hex') };
}

describe('scrubSecretShapes', () => {
	it('hides a seed in upper case, lower case, with spaces around and inside JSON', () => {
		const s = seed();
		for (const text of [
			s,
			s.toLowerCase(),
			`  ${s}  `,
			`getaddrinfo ENOTFOUND ${s.toLowerCase()}.example`,
			JSON.stringify({ detail: `bad ${s}` }),
		]) {
			const out = scrubSecretShapes(text);
			expect(holds(out, s)).toBe(false);
			expect(out).toContain(HIDDEN);
		}
	});

	it('hides a known secret in any letter case even when it is not word-bounded', () => {
		const s = seed();
		const out = scrubSecretShapes(`x${s.toLowerCase()}y`, [s]);
		expect(holds(out, s)).toBe(false);
	});

	it('leaves a signed envelope, a 64-hex hash and a G-address alone', () => {
		const { xdr, hash } = signedEnvelope();
		const g = sdk.Keypair.random().publicKey();
		for (const text of [xdr, hash, g, `${g} ${hash}`]) {
			expect(scrubSecretShapes(text)).toBe(text);
		}
		expect(looksLikeSecretSeed(g)).toBe(false);
		expect(looksLikeSecretSeed(hash)).toBe(false);
	});

	it('leaves a 56-character look-alike with a bad checksum alone', () => {
		const fake = badChecksumLookAlike();
		expect(looksLikeSecretSeed(fake)).toBe(false);
		expect(scrubSecretShapes(fake)).toBe(fake);
	});

	it('gives no false hit on 1000 random base64 strings', () => {
		let hits = 0;
		for (let n = 0; n < 1000; n++) {
			const text = Buffer.from(sdk.Keypair.random().rawPublicKey())
				.toString('base64')
				.repeat(4);
			if (scrubSecretShapes(text) !== text) hits++;
		}
		expect(hits).toBe(0);
	});

	it('gives no false hit on 200 real signed envelopes', () => {
		let hits = 0;
		for (let n = 0; n < 200; n++) {
			const { xdr } = signedEnvelope();
			if (scrubSecretShapes(xdr) !== xdr) hits++;
		}
		expect(hits).toBe(0);
	});
});

describe('scrubJsonValue', () => {
	it('walks every string at any depth and skips the keys that carry XDR or a hash', () => {
		const s = seed();
		const { xdr, hash } = signedEnvelope();
		const value = {
			a: [{ b: { c: `x ${s.toLowerCase()} y` } }],
			envelope_xdr: xdr,
			result_xdr: 'AAAA',
			result_meta_xdr: 'AAAA',
			fee_meta_xdr: 'AAAA',
			signedXdr: xdr,
			hash,
		};
		const out = scrubJsonValue(value) as typeof value;
		expect(holds(JSON.stringify(out), s)).toBe(false);
		expect(out.envelope_xdr).toBe(xdr);
		expect(out.signedXdr).toBe(xdr);
		expect(out.hash).toBe(hash);
	});
});

describe('Continue On Fail error items', () => {
	it('carry no seed in error or details, at any depth', () => {
		const s = seed().toLowerCase();
		const item = continueFailErrorJson(`failed ${s}`, {
			submit: { body: { detail: `relay ${s}` } },
			lookup: { transaction: { memo: s } },
		});
		expect(holds(JSON.stringify(item), s)).toBe(false);
	});
});

describe('hideSecretsInItem (the Signer output guard)', () => {
	it('returns a Continue On Fail error item cleaned and does not throw', () => {
		const wallet = seed();
		const item: Record<string, unknown> = {
			error: `bad ${wallet}`,
			details: { submit: { body: { extras: wallet.toLowerCase() } } },
		};
		expect(() => hideSecretsInItem(item, wallet)).not.toThrow();
		expect(holds(JSON.stringify(item), wallet)).toBe(false);
		expect(Object.keys(item).sort()).toEqual(['details', 'error']);
	});

	it('keeps a submitted success item with its hash and envelope, seed removed', () => {
		const wallet = seed();
		const { xdr, hash } = signedEnvelope();
		const item: Record<string, unknown> = {
			signedXdr: xdr,
			hash,
			submitted: true,
			submit: { body: { hash, note: `echo ${wallet.toLowerCase()}` }, lookup: { memo: wallet } },
			secretKey: wallet,
			seed: wallet,
		};
		hideSecretsInItem(item, wallet);
		expect(holds(JSON.stringify(item), wallet)).toBe(false);
		expect(item.submitted).toBe(true);
		expect(item.hash).toBe(hash);
		expect(item.signedXdr).toBe(xdr);
		expect(item).not.toHaveProperty('secretKey');
		expect(item).not.toHaveProperty('seed');
	});

	it('cleans the three places the Signer puts Horizon bodies', () => {
		const s = seed().toLowerCase();
		const paths: Array<Record<string, unknown>> = [
			{ error: 'x', details: { submit: { body: { detail: s } } } },
			{ error: 'x', details: { lookup: { transaction: { memo: s } } } },
			{ hash: 'h', submit: { body: { extras: { note: s } } } },
		];
		for (const item of paths) {
			hideSecretsInItem(item, '');
			expect(holds(JSON.stringify(item), s)).toBe(false);
		}
	});
});

describe('scrubErrorInPlace', () => {
	it('cleans message, description, stack and the error response of a thrown error', () => {
		const s = seed().toLowerCase();
		const err = new Error(`boom ${s}`) as Error & Record<string, unknown>;
		err.description = `d ${s}`;
		err.messages = [`m ${s}`];
		err.errorResponse = { body: { detail: s } };
		err.context = { data: { x: s } };
		err.cause = new Error(`inner ${s}`);
		scrubErrorInPlace(err);
		const dump = JSON.stringify([
			err.message,
			err.stack,
			err.description,
			err.messages,
			err.errorResponse,
			err.context,
			(err.cause as Error).message,
			(err.cause as Error).stack,
		]);
		expect(holds(dump, s)).toBe(false);
	});
});

describe('networkFailureText', () => {
	it('names the failure by its code and never repeats the host', () => {
		const host = `${seed().toLowerCase()}.example`;
		const cases: Array<[string, string, RegExp]> = [
			['ENOTFOUND', `getaddrinfo ENOTFOUND ${host}`, /host not found/i],
			['ECONNREFUSED', `connect ECONNREFUSED ${host}:443`, /refused/i],
			['ETIMEDOUT', `connect ETIMEDOUT ${host}`, /did not answer in time/i],
			['ECONNABORTED', `timeout of 30000ms exceeded`, /did not answer in time/i],
			['ECONNRESET', `socket hang up ${host}`, /closed the connection/i],
			['CERT_HAS_EXPIRED', `certificate has expired ${host}`, /certificate/i],
			['WEIRD', `something ${host}`, /network error/i],
		];
		for (const [code, message, wanted] of cases) {
			const err = Object.assign(new Error(message), { code });
			const text = networkFailureText(err);
			expect(text).toMatch(wanted);
			expect(text).not.toContain(host.slice(0, 20));
		}
	});

	it('reads the code from the message when the error has none', () => {
		const text = networkFailureText(new Error('getaddrinfo ENOTFOUND example.invalid'));
		expect(text).toMatch(/host not found/i);
		expect(text).toContain('ENOTFOUND');
		expect(text).not.toContain('example.invalid');
	});
});
