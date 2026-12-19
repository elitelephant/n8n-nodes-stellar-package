import type {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import { executeStellarSigner } from '../execute';

/**
 * Stellar Signer typeVersion 2: Sign within wallet policy (bundled `/base`) and optional
 * submit, with the wallet credential only; Submit of already-signed XDR with the Stellar API
 * credential only. Submit to Horizon and the expected Transaction Hash are in each
 * operation's Options collection. Workflows saved with typeVersion 1 keep that layout
 * (../v1/StellarSignerV1.node.ts).
 */
export class StellarSignerV2 implements INodeType {
	// Base fields as in the versioned entry file (a test keeps them equal); the icon is
	// declared here because n8n's lint checks each node class's own description.
	description: INodeTypeDescription = {
		displayName: 'Stellar Signer',
		name: 'stellarSigner',
		icon: { light: 'file:stellar.svg', dark: 'file:stellar.svg' },
		group: ['transform'],
		subtitle: '={{$parameter["operation"]}}',
		description:
			'Stellar Signer. Sign signs a transaction within wallet policy and submits it only if its Submit to Horizon switch is on. Sign and Submit signs and pays. Submit sends an already signed transaction.',
		defaultVersion: 2,
		version: 2,
		defaults: {
			name: 'Stellar Signer',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		// One credential per operation: the wallet for Sign and Sign and Submit, the Stellar
		// API credential for Submit. The condition reads Operation through the root path
		// '/operation', never through a key named 'operation': n8n's editor takes a property
		// whose option values all appear under its own name in credential display options
		// for an authentication selector, hides it and lets the picked credential rewrite it.
		credentials: [
			{
				name: 'stellarWalletApi',
				required: true,
				displayOptions: {
					show: {
						'/operation': ['sign', 'signAndSubmit'],
					},
				},
			},
			{
				name: 'stellarApi',
				required: true,
				displayOptions: {
					show: {
						'/operation': ['submit'],
					},
				},
			},
		],
		properties: [
			// Single Resource so AI Agent auto tool descriptions use each Operation's `action`
			// (n8n only does that when Operation is tied to a Resource).
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [{ name: 'Transaction', value: 'transaction' }],
				default: 'transaction',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['transaction'],
					},
				},
				options: [
					{
						name: 'Sign',
						value: 'sign',
						action:
							'Sign within wallet policy and submit to horizon only if the submit switch is on',
						description:
							'Requires Maximum Amounts, Allowed Destinations, and a positive Maximum Fee. Checks policy and SEP-29 memo rules, then signs within those limits. Does not submit to Horizon unless the Submit to Horizon option is on (off when not set — Sign alone does not pay).',
					},
					{
						name: 'Sign and Submit',
						value: 'signAndSubmit',
						action: 'Sign within wallet policy and submit to horizon',
						description:
							'Same policy checks as Sign, then always submits the signed envelope to Horizon through the wallet credential. Use this when the tool must pay.',
					},
					{
						name: 'Submit',
						value: 'submit',
						action: 'Submit an already signed transaction to horizon',
						description:
							'Submit an already-signed envelope via Horizon (no wallet secret). Does not sign.',
					},
				],
				default: 'submit',
			},
			{
				displayName: 'Transaction XDR',
				name: 'transactionXdr',
				type: 'string',
				default: '',
				required: true,
				displayOptions: {
					show: {
						operation: ['submit'],
					},
				},
				description: 'Signed transaction envelope (base64 XDR). This operation does not sign.',
			},
			{
				displayName: 'Transaction XDR',
				name: 'transactionXdr',
				type: 'string',
				default: '',
				required: true,
				displayOptions: {
					show: {
						operation: ['sign', 'signAndSubmit'],
					},
				},
				description:
					'Unsigned transaction envelope (base64 XDR). Incomplete-policy refuse, within-policy checks, and SEP-29 run before any signing.',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: {
						operation: ['sign'],
					},
				},
				options: [
					{
						displayName: 'Submit to Horizon',
						name: 'submit',
						type: 'boolean',
						default: false,
						description:
							'Whether to submit the signed envelope through the wallet credential Horizon URL after a successful within-policy sign; off when not set. Must be a real boolean (or the text true/false). Prefer Operation "Sign and Submit" for Agent tools that must pay. Uses the Horizon URL and network on the credential. Prefer Testnet until you intentionally switch to the Public network.',
					},
				],
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: {
						operation: ['submit'],
					},
				},
				options: [
					{
						displayName: 'Transaction Hash',
						name: 'transactionHash',
						type: 'string',
						default: '',
						description:
							'If set, must match the envelope hash or the lookup hash (inner hash for fee-bumps). Lookup uses the inner hash for fee-bumps.',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		return await executeStellarSigner.call(this, 'options');
	}
}
