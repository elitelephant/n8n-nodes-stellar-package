import type {
	ICredentialType,
	INodeProperties,
	ICredentialTestFunction,
} from 'n8n-workflow';

import { testStellarApiCredential } from './horizonCredentialTest';

/**
 * Horizon URL + network passphrase for transport (read/build).
 * No wallet secret — signing secrets live only on `stellarWalletApi`.
 * Network passphrase is a public network identifier, not a secret key.
 *
 * Credential Test is a function (not declarative `ICredentialTestRequest`):
 * n8n rules cannot compare Horizon `network_passphrase` to this credential’s
 * Network Passphrase field (see `horizonCredentialTest.ts` header / COMPLIANCE.md).
 */
export class StellarApi implements ICredentialType {
	name = 'stellarApi';

	displayName = 'Stellar API';

	icon = 'file:stellar.svg' as const;

	documentationUrl = 'https://developers.stellar.org/docs';

	properties: INodeProperties[] = [
		{
			displayName: 'Horizon URL',
			name: 'horizonUrl',
			type: 'string',
			default: 'https://horizon-testnet.stellar.org',
			required: true,
			description:
				'Horizon base URL. Cleartext http upgrades to https except localhost / 127.0.0.1 / ::1 (e.g. Raven http://localhost:8000). Credential Test checks Horizon-shaped JSON and that Network Passphrase matches this host.',
		},
		{
			displayName: 'Network Passphrase',
			name: 'networkPassphrase',
			type: 'string',
			// n8n credential-password-field requires password:true on *passphrase* names;
			// this value is a public network id, not a wallet secret.
			typeOptions: { password: true },
			default: 'Test SDF Network ; September 2015',
			required: true,
			description:
				'Public network identifier (not a secret key). Must match the Horizon network. Credential Test compares it to Horizon’s network_passphrase.',
		},
	];

	/**
	 * Horizon-shaped root + passphrase match. Sign/Build/Submit still pin again
	 * before money moves.
	 */
	test: ICredentialTestFunction = testStellarApiCredential;
}
