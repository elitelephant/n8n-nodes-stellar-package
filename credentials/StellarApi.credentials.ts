import type {
	ICredentialType,
	INodeProperties,
	ICredentialTestRequest,
} from 'n8n-workflow';

/**
 * Horizon URL + network passphrase for transport (read/build).
 * No wallet secret — signing secrets live only on `stellarWalletApi`.
 * Network passphrase is a public network identifier, not a secret key.
 *
 * Credential Test is declarative: n8n itself sends one GET to the Horizon URL
 * root and reports a refused or failed connection. It does not compare the
 * network passphrase; Build, Sign and Submit pin it again at run time
 * (see COMPLIANCE.md).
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
				'Horizon base URL. Cleartext http upgrades to https except localhost / 127.0.0.1 / ::1 (e.g. Raven http://localhost:8000). Credential Test reaches this URL; the network passphrase is checked when a node runs.',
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
				'Public network identifier (not a secret key). Must match the Horizon network. Nodes check it against Horizon’s network_passphrase when they run; Credential Test does not.',
		},
	];

	/**
	 * One GET of the Horizon root, sent by n8n. Sign/Build/Submit still pin the
	 * network passphrase before money moves.
	 */
	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.horizonUrl}}',
			url: '/',
		},
		rules: [
			{
				// Fails when the root answer has no `network_passphrase`: not Horizon.
				type: 'responseSuccessBody',
				properties: {
					key: 'network_passphrase',
					value: undefined,
					message: 'This URL did not answer like Horizon (no network_passphrase at its root).',
				},
			},
		],
	};
}
