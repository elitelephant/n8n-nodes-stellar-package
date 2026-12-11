import type {
	ICredentialType,
	INodeProperties,
	ICredentialTestRequest,
} from 'n8n-workflow';

/**
 * Wallet credential: secret key + signing policy + Horizon reachability fields.
 * `stellarApi` stays secret-free for Stellar read/build. Never paste the secret into
 * workflow parameters; expressions that resolve policy fields are a residual risk
 * (see COMPLIANCE.md). Secret-seed format is checked in the suite (never echoed).
 */
export class StellarWalletApi implements ICredentialType {
	name = 'stellarWalletApi';

	displayName = 'Stellar Wallet API';

	icon = 'file:stellar.svg' as const;

	documentationUrl = 'https://developers.stellar.org/docs';

	properties: INodeProperties[] = [
		{
			displayName: 'Secret Key',
			name: 'secretKey',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			required: true,
			placeholder: 'S… (56-character secret seed)',
			description:
				'Stellar secret seed for this wallet (starts with S). Store only in this credential — never in node parameters or workflow JSON.',
		},
		{
			displayName: 'Horizon URL',
			name: 'horizonUrl',
			type: 'string',
			default: 'https://horizon-testnet.stellar.org',
			required: true,
			description:
				'Horizon endpoint for this wallet (credential reachability test and optional Sign+Submit). Read/build without a secret still uses stellarApi.',
		},
		{
			displayName: 'Network Passphrase',
			name: 'networkPassphrase',
			type: 'string',
			typeOptions: { password: true },
			default: 'Test SDF Network ; September 2015',
			required: true,
			description:
				'Public network identifier (not a wallet secret). Must match the Horizon network.',
		},
		{
			displayName: 'Allowed Operations',
			name: 'allowedOperations',
			type: 'string',
			typeOptions: {
				rows: 4,
			},
			default: '',
			placeholder: 'e.g. payment',
			description:
				'Operation types this wallet may sign, one per line (SDK names such as payment or createAccount). A transaction with any other operation is refused. Leave empty to allow any operation type unless Maximum Amounts, Allowed Assets, or Allowed Destinations are set (payment-shaped ops only in that case).',
		},
		{
			displayName: 'Maximum Amounts',
			name: 'maxAmounts',
			type: 'string',
			typeOptions: {
				rows: 4,
			},
			default: '',
			placeholder: 'e.g. XLM=100',
			description:
				'Highest amount per payment-shaped operation, one per line: XLM=100 or CODE:ISSUER=100 (ISSUER = issuing account). XLM may also be written native. While any limit is set, a payment in an asset without a line is refused. Required (non-empty) for a product policy (emptiness B).',
		},
		{
			displayName: 'Allowed Assets',
			name: 'allowedAssets',
			type: 'string',
			typeOptions: {
				rows: 4,
			},
			default: '',
			placeholder: 'e.g. XLM',
			description:
				'Assets this wallet may pay in, one per line: XLM or CODE:ISSUER. XLM may also be written native. Leave empty to allow any asset.',
		},
		{
			displayName: 'Allowed Destinations',
			name: 'allowedDestinations',
			type: 'string',
			typeOptions: {
				rows: 4,
			},
			default: '',
			placeholder: 'e.g. G…',
			description:
				'Addresses this wallet may pay, one per line (G or muxed M). A G entry also allows muxed addresses of that account; an M entry allows only itself. Required (non-empty) for a product policy (emptiness B).',
		},
		{
			displayName: 'Maximum Fee',
			name: 'maxFee',
			type: 'number',
			typeOptions: {
				minValue: 1,
				numberPrecision: 0,
			},
			default: 1000,
			description:
				'Highest transaction fee in stroops (1 XLM = 10,000,000 stroops). Required and must be greater than 0. Required (with Maximum Amounts and Allowed Destinations) for a product policy (emptiness B).',
		},
		{
			displayName: 'Allow Message Signing',
			name: 'allowMessageSigning',
			type: 'boolean',
			default: false,
			description:
				'Reserved. Sign Message is not implemented in this package — leave off. The field is parsed only so a future op can respect it without changing the credential shape.',
		},
	];

	/**
	 * Horizon reachability only. Does not read or return secretKey.
	 * Secret-seed format is validated in unit tests (parseSecretKeyFormat).
	 */
	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.horizonUrl}}',
			url: '/',
		},
	};
}
