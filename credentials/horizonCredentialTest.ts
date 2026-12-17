import type {
	ICredentialDataDecryptedObject,
	ICredentialsDecrypted,
	INodeCredentialTestResult,
} from 'n8n-workflow';

import { StrKey } from '../bundled/stellarBase';
import { whyIncompletePolicy } from '../nodes/StellarSigner/policyGuard';
import { formatPolicyProblem, parsePolicyFields } from '../nodes/StellarSigner/policyParse';

/**
 * Stellar Wallet API credential Test: local checks only.
 *
 * n8n gives a function credential test one network helper, the deprecated
 * `request`, and the community scanner reports any use of it. So this test
 * makes no network call and reads nothing from `this`. The Stellar API
 * credential reaches Horizon through n8n's own declarative test instead.
 * What it checks: the Secret Key is a checksum-valid S… seed (a G-address,
 * a bad checksum and an empty field each get their own text), the signing
 * policy is complete (same WHY texts as Sign), and every policy field reads
 * the way Sign reads it (the same parser, including the 100-stroop Maximum Fee
 * floor). Horizon URL and network passphrase are only checked for presence
 * here; Sign pins the passphrase against Horizon when it runs. Messages name
 * the field and the line, never the entered value or the secret key.
 */

const OK: INodeCredentialTestResult = {
	status: 'OK',
	message: 'Connection tested successfully',
};

function trimField(data: Record<string, unknown>, name: string): string {
	return String(data[name] ?? '').trim();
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

export async function testStellarWalletCredential(
	credential: ICredentialsDecrypted<ICredentialDataDecryptedObject>,
): Promise<INodeCredentialTestResult> {
	const data = (credential.data ?? {}) as Record<string, unknown>;

	if (!trimField(data, 'horizonUrl')) {
		return { status: 'Error', message: 'Horizon URL is required' };
	}
	if (!trimField(data, 'networkPassphrase')) {
		return { status: 'Error', message: 'Network Passphrase is required' };
	}

	const secretError = validateSecretKey(trimField(data, 'secretKey'));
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

	const parsed = parsePolicyFields(data);
	if (!parsed.ok) {
		return { status: 'Error', message: formatPolicyProblem(parsed.invalid) };
	}

	return OK;
}
