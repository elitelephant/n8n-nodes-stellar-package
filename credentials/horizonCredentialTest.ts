import type {
	ICredentialDataDecryptedObject,
	ICredentialTestFunctions,
	ICredentialsDecrypted,
	INodeCredentialTestResult,
} from 'n8n-workflow';

import { StrKey } from '../bundled/stellarBase';
import { whyIncompletePolicy } from '../nodes/StellarSigner/policyGuard';

/**
 * Shared Horizon root checks for credential Test.
 *
 * Why not declarative `ICredentialTestRequest` for passphrase match:
 * n8n `rules` only support `responseCode` (on HTTP errors) and
 * `responseSuccessBody` (fails when `get(body, key) === static value` — used to
 * detect error payloads on 2xx). Rules do not evaluate `$credentials.*` against
 * the response, so they cannot require `network_passphrase === credential
 * networkPassphrase` or prove Horizon-shaped JSON. StellarApi therefore uses
 * this function test (literal `helpers.request`) instead of a string-split
 * dodge. See COMPLIANCE.md.
 *
 * Credential tests only expose `helpers.request` (ICredentialTestFunctions),
 * not `httpRequest` (node execute). Calling httpRequest throws
 * "is not a function" (N1). Literal `.request` may trip
 * `no-deprecated-workflow-functions`; that is intentional and documented —
 * do not obfuscate the helper name.
 */

const OK: INodeCredentialTestResult = {
	status: 'OK',
	message: 'Connection tested successfully',
};

function trimField(data: Record<string, unknown>, name: string): string {
	return String(data[name] ?? '').trim();
}

/** Validate Horizon root JSON against the credential Network Passphrase. */
export function evaluateHorizonRoot(
	body: unknown,
	wantPass: string,
): INodeCredentialTestResult {
	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		return {
			status: 'Error',
			message: 'This URL did not return Horizon JSON (expected network_passphrase on /)',
		};
	}
	const record = body as Record<string, unknown>;
	if (typeof record.network_passphrase !== 'string' || !record.network_passphrase) {
		return {
			status: 'Error',
			message: 'This URL did not return Horizon JSON (missing network_passphrase)',
		};
	}
	if (record.network_passphrase !== wantPass) {
		return {
			status: 'Error',
			message:
				'Network Passphrase does not match what this Horizon reports. Fix the passphrase (or the URL) so they refer to the same network.',
		};
	}
	return OK;
}

/**
 * GET Horizon `/` via the credential-test helper surface.
 * Uses literal `this.helpers.request` (no string-split obfuscation).
 */
export async function requestHorizonRoot(
	this: ICredentialTestFunctions,
	horizonUrl: string,
): Promise<{ ok: true; body: unknown } | { ok: false; message: string }> {
	const base = horizonUrl.replace(/\/+$/, '');
	try {
		// Credential tests only expose helpers.request (ICredentialTestFunctions), not httpRequest (N1).
		// eslint-disable-next-line @n8n/community-nodes/no-deprecated-workflow-functions -- intentional; see COMPLIANCE.md
		const body = await this.helpers.request({
			uri: `${base}/`,
			method: 'GET',
			json: true,
			timeout: 15_000,
		});
		return { ok: true, body };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			ok: false,
			message: `Could not reach Horizon at this URL (${message})`,
		};
	}
}

function validateSecretKey(secret: string): INodeCredentialTestResult | null {
	if (!secret) {
		return { status: 'Error', message: 'Secret Key is required' };
	}
	if (StrKey.isValidEd25519PublicKey(secret)) {
		return {
			status: 'Error',
			message:
				'Secret Key must be a Stellar secret seed (56 characters starting with S). A public G-address is not valid here.',
		};
	}
	if (!StrKey.isValidEd25519SecretSeed(secret)) {
		return {
			status: 'Error',
			message:
				'Secret Key is not a valid Stellar secret seed (bad checksum or malformed). Use an S… seed from a wallet; do not paste a public G-address.',
		};
	}
	return null;
}

/**
 * Stellar API credential Test: Horizon-shaped `/` + passphrase match.
 * (Declarative alternative cannot express passphrase-match — see file header.)
 */
export async function testStellarApiCredential(
	this: ICredentialTestFunctions,
	credential: ICredentialsDecrypted<ICredentialDataDecryptedObject>,
): Promise<INodeCredentialTestResult> {
	const data = (credential.data ?? {}) as Record<string, unknown>;
	const horizonUrl = trimField(data, 'horizonUrl');
	const wantPass = trimField(data, 'networkPassphrase');
	if (!horizonUrl) {
		return { status: 'Error', message: 'Horizon URL is required' };
	}
	if (!wantPass) {
		return { status: 'Error', message: 'Network Passphrase is required' };
	}

	const reached = await requestHorizonRoot.call(this, horizonUrl);
	if (!reached.ok) {
		return { status: 'Error', message: reached.message };
	}
	return evaluateHorizonRoot(reached.body, wantPass);
}

/**
 * Stellar Wallet API credential Test: StrKey/Keypair secret check, incomplete
 * policy (same WHY family as Sign refuse), then Horizon root + passphrase.
 * Does not echo secretKey.
 */
export async function testStellarWalletCredential(
	this: ICredentialTestFunctions,
	credential: ICredentialsDecrypted<ICredentialDataDecryptedObject>,
): Promise<INodeCredentialTestResult> {
	const data = (credential.data ?? {}) as Record<string, unknown>;
	const horizonUrl = trimField(data, 'horizonUrl');
	const wantPass = trimField(data, 'networkPassphrase');
	const secret = trimField(data, 'secretKey');

	if (!horizonUrl) {
		return { status: 'Error', message: 'Horizon URL is required' };
	}
	if (!wantPass) {
		return { status: 'Error', message: 'Network Passphrase is required' };
	}

	const secretError = validateSecretKey(secret);
	if (secretError) {
		return secretError;
	}

	const policyWhy = whyIncompletePolicy({
		maxAmounts: data.maxAmounts,
		allowedDestinations: data.allowedDestinations,
		maxFee: data.maxFee,
	});
	if (policyWhy) {
		return { status: 'Error', message: policyWhy };
	}

	const reached = await requestHorizonRoot.call(this, horizonUrl);
	if (!reached.ok) {
		return { status: 'Error', message: reached.message };
	}
	return evaluateHorizonRoot(reached.body, wantPass);
}
