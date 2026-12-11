import type {
	ICredentialType,
	INodeProperties,
	ICredentialTestRequest,
} from 'n8n-workflow';

/**
 * Horizon URL + network passphrase for transport (read/build).
 * No wallet secret — signing secrets live only on `stellarWalletApi`.
 * Network passphrase is a public network identifier, not a secret key.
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
				'Public network identifier (not a secret key). Must match the Horizon network.',
		},
	];

	/**
	 * Reachability only. Submit path also asserts Horizon `network_passphrase`
	 * equals this credential (see HorizonTransport.assertNetworkPassphrase).
	 */
	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.horizonUrl}}',
			url: '/',
		},
	};
}
