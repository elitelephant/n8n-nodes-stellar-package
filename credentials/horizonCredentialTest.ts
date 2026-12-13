import type {
	ICredentialDataDecryptedObject,
	ICredentialTestFunctions,
	ICredentialsDecrypted,
	INodeCredentialTestResult,
} from 'n8n-workflow';

/**
 * Shared Horizon credential Test: require Horizon-shaped root JSON and matching
 * network_passphrase. Does not read or echo wallet secrets.
 */
export async function testHorizonCredential(
	this: ICredentialTestFunctions,
	credential: ICredentialsDecrypted<ICredentialDataDecryptedObject>,
	opts: { requireSecretKey?: boolean } = {},
): Promise<INodeCredentialTestResult> {
	const data = (credential.data ?? {}) as Record<string, unknown>;
	const horizonUrl = String(data.horizonUrl ?? '').trim();
	const wantPass = String(data.networkPassphrase ?? '').trim();
	if (!horizonUrl) {
		return { status: 'Error', message: 'Horizon URL is required' };
	}
	if (!wantPass) {
		return { status: 'Error', message: 'Network Passphrase is required' };
	}

	if (opts.requireSecretKey) {
		const secret = String(data.secretKey ?? '').trim();
		if (!secret) {
			return { status: 'Error', message: 'Secret Key is required' };
		}
		if (!/^S[A-Z2-7]{55}$/.test(secret)) {
			return {
				status: 'Error',
				message:
					'Secret Key must be a Stellar secret seed (56 characters starting with S). A public G-address is not valid here.',
			};
		}
	}

	const base = horizonUrl.replace(/\/+$/, '');
	let body: unknown;
	let requestFailed: unknown;
	try {
		// ICredentialTestFunctions typings expose `request`; runtime helpers also have httpRequest.
		const helpers = this.helpers as ICredentialTestFunctions['helpers'] & {
			httpRequest: (opts: {
				url: string;
				method?: string;
				json?: boolean;
				timeout?: number;
			}) => Promise<unknown>;
		};
		body = await helpers.httpRequest({
			url: `${base}/`,
			method: 'GET',
			json: true,
			timeout: 15_000,
		});
	} catch (error) {
		requestFailed = error;
	}
	if (requestFailed !== undefined) {
		const message =
			requestFailed instanceof Error ? requestFailed.message : String(requestFailed);
		return {
			status: 'Error',
			message: `Could not reach Horizon at this URL (${message})`,
		};
	}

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

	return { status: 'OK', message: 'Connection tested successfully' };
}
