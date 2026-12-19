import type { INodeTypeBaseDescription, INodeTypeDescription } from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

/**
 * Stellar Signer typeVersion 1: the parameter layout of package versions up to 0.0.5,
 * frozen. Workflows saved with those versions keep their typeVersion and their parameters,
 * and n8n only keeps the saved parameters that the node's description still defines, so this
 * layout must not change. New nodes use typeVersion 2 (../v2/StellarSignerV2.node.ts).
 *
 * The community scanner rule non-required-fields-in-collection reads property lists written
 * inside a .node.ts file only, so it does not check this list. Submit to Horizon and the
 * expected Transaction Hash are at the top level on purpose, for saved workflows; they are
 * not fixed in this layout.
 */
export const versionDescription: Omit<INodeTypeDescription, keyof INodeTypeBaseDescription> = {
	version: 1,
	defaults: {
		name: 'Stellar Signer',
	},
	inputs: [NodeConnectionTypes.Main],
	outputs: [NodeConnectionTypes.Main],
	// One credential per operation: the wallet for Sign and Sign and Submit, the Stellar API
	// credential for Submit. The condition reads Operation through the root path
	// '/operation', never through a key named 'operation': n8n's editor takes a property
	// whose option values all appear under its own name in credential display options for
	// an authentication selector, hides it and lets the picked credential rewrite it.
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
					action: 'Sign within wallet policy and submit to horizon only if the submit switch is on',
					description:
						'Requires Maximum Amounts, Allowed Destinations, and a positive Maximum Fee. Checks policy and SEP-29 memo rules, then signs within those limits. Does not submit to Horizon unless the Submit to Horizon toggle is enabled (default off — Sign alone does not pay).',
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
				// Three real ops; community scanner gets `action` on each. No placeholder option.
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
			displayName: 'Submit to Horizon',
			name: 'submit',
			type: 'boolean',
			default: false,
			displayOptions: {
				show: {
					operation: ['sign'],
				},
			},
			description:
				'Whether to submit the signed envelope through the wallet credential Horizon URL after a successful within-policy sign. Must be a real boolean (or the text true/false). Prefer Operation "Sign and Submit" for Agent tools that must pay. Uses the Horizon URL and network on the credential. Prefer Testnet until you intentionally switch to the Public network.',
		},
		{
			displayName: 'Transaction Hash',
			name: 'transactionHash',
			type: 'string',
			default: '',
			displayOptions: {
				show: {
					operation: ['submit'],
				},
			},
			description:
				'Optional. If set, must match the envelope hash or the lookup hash (inner hash for fee-bumps). Lookup uses the inner hash for fee-bumps.',
		},
	],
};
