import type {
	ICredentialType,
	INodeProperties,
	ICredentialTestFunction,
} from 'n8n-workflow';

import { DEFAULT_WALLET_MAX_FEE_STROOPS } from '../transport/feeDefaults';
import { testStellarWalletCredential } from './horizonCredentialTest';

/**
 * Wallet credential: secret key + signing policy + Horizon reachability fields.
 * `stellarApi` stays secret-free for Stellar read/build. Never paste the secret into
 * workflow parameters; expressions that resolve policy fields are an expression risk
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
				'Horizon endpoint for this wallet, used by Sign (network check, memo check and Submit to Horizon) and by Sign and Submit. Cleartext http upgrades to https except localhost / 127.0.0.1 / ::1 (e.g. Raven http://localhost:8000). Read/build without a secret still uses stellarApi.',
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
				'Operation types this wallet may sign, one per line: payment, pathPaymentStrictSend, pathPaymentStrictReceive, or createAccount. Leave empty to allow payment only. pathPaymentStrictSend is signed only when send and destination assets match. Non-payment Stellar ops (accountMerge, setOptions, …) are always refused.',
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
				'Highest amount per asset this wallet may send in one top-level run, one per line: XLM=100 or CODE:ISSUER=100. XLM may also be written native. An asset without a line is refused. All Sign items, Loop turns, parallel branches, Agent tool calls, and sub-workflows called from that run share one budget, and so do other credentials that hold the same wallet key (each credential checks its own limit against that shared total). A new top-level run, a new chat message, or another workflow starts fresh. The budget is kept in one n8n process. Required (non-empty) together with Allowed Destinations and a positive Maximum Fee.',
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
				'G-accounts this wallet may pay, one per line. Muxed M-addresses are not signed (use G + memo when SEP-29 requires one). Required (non-empty) together with Maximum Amounts and a positive Maximum Fee.',
		},
		{
			displayName: 'Maximum Fee',
			name: 'maxFee',
			type: 'number',
			typeOptions: {
				minValue: 1,
				numberPrecision: 0,
			},
			default: DEFAULT_WALLET_MAX_FEE_STROOPS,
			description:
				'Highest transaction fee in stroops (1 XLM = 10,000,000 stroops). Required, and at least 100 (the network minimum per operation; a lower limit could never sign). Required together with Maximum Amounts and Allowed Destinations. Build caps a blank Fee (Stroops) at this default (1000) so default Build→Sign works; raise this and set Fee explicitly under congestion.',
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
	 * Local checks only, no network call: Secret Key checksum (StrKey) and the
	 * incomplete-policy refuse (same WHY family as Sign). Does not echo
	 * secretKey. Horizon URL and passphrase are checked when a node runs.
	 */
	test: ICredentialTestFunction = testStellarWalletCredential;
}
