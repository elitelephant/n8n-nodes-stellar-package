import type { INodeTypeBaseDescription, INodeTypeDescription } from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

/**
 * Stellar node typeVersion 1 and 2: the parameter layout of package versions up to 0.0.5,
 * frozen. Workflows saved with those versions keep their typeVersion and their parameters,
 * and n8n only keeps the saved parameters that the node's description still defines, so this
 * layout must not change. New nodes use typeVersion 3 (../v3/StellarV3.node.ts).
 *
 * The community scanner rule non-required-fields-in-collection reads property lists written
 * inside a .node.ts file only, so it does not check this list. The optional fields here are
 * at the top level on purpose, for saved workflows; they are not fixed in this layout.
 */
export const versionDescription: Omit<INodeTypeDescription, keyof INodeTypeBaseDescription> = {
	// v2: Resource + Operation split (Build and grouped reads). Keep [1, 2] so saved
	// 0.0.2 workflows still load; new drops default to v2.
	version: [1, 2],
	defaults: {
		name: 'Stellar',
	},
	inputs: [NodeConnectionTypes.Main],
	outputs: [NodeConnectionTypes.Main],
	credentials: [
		{
			name: 'stellarApi',
			required: true,
		},
	],
	properties: [
		{
			displayName: 'Resource',
			name: 'resource',
			type: 'options',
			noDataExpression: true,
			// v2 only — 0.0.2 workflows are typeVersion 1 without Resource; hiding it
			// keeps Check Paid / reads parameters visible.
			displayOptions: {
				show: {
					'@version': [2],
				},
			},
			options: [
				{ name: 'Account', value: 'account' },
				{ name: 'Network', value: 'network' },
				{ name: 'Payment', value: 'payment' },
				{ name: 'Transaction', value: 'transaction' },
			],
			default: 'account',
		},
		// v1 (0.0.2 shape): flat Operation list — no Resource gate.
		{
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			noDataExpression: true,
			displayOptions: {
				show: {
					'@version': [1],
				},
			},
			options: [
				{
					name: 'Check Paid',
					value: 'checkPaid',
					action: 'Check whether account ID received a matching payment',
					description: 'See whether an account received a matching inbound payment',
				},
				{
					name: 'Get Account',
					value: 'getAccount',
					action: 'Get an account',
					description: 'Retrieve account balances and sequence from Horizon',
				},
				{
					name: 'Get Fee Stats',
					value: 'getFeeStats',
					action: 'Get fee stats',
					description: 'Retrieve recent fee statistics from Horizon',
				},
				{
					name: 'Get Payments',
					value: 'getPayments',
					action: 'Get payments for an account',
					description:
						'One output item per recent payment (Limit 1–200). Includes memo when Horizon provides it. Muxed M-addresses keep only that customer’s inbound rows. Use Simplify for shorter Agent tool results.',
				},
				{
					name: 'Get Transaction',
					value: 'getTransaction',
					action: 'Get a transaction by hash',
					description: 'Retrieve a transaction by its hash from Horizon',
				},
			],
			default: 'getAccount',
		},
		{
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			noDataExpression: true,
			displayOptions: {
				show: {
					'@version': [2],
					resource: ['account'],
				},
			},
			options: [
				{
					name: 'Get',
					value: 'getAccount',
					action: 'Get an account',
					description: 'Retrieve account balances and sequence from Horizon',
				},
				{
					name: 'Get Payments',
					value: 'getPayments',
					action: 'Get payments for an account',
					description:
						'One output item per recent payment (Limit 1–200). Includes memo when Horizon provides it. Muxed M-addresses keep only that customer’s inbound rows. Use Simplify for shorter Agent tool results.',
				},
			],
			default: 'getAccount',
		},
		{
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			noDataExpression: true,
			displayOptions: {
				show: {
					'@version': [2],
					resource: ['payment'],
				},
			},
			options: [
				{
					name: 'Build',
					value: 'buildPayment',
					action: 'Build an unsigned payment transaction',
					description:
						'Create an unsigned payment envelope for Stellar Signer (pins Horizon network; minTime at least 60s before now)',
				},
				{
					name: 'Check Paid',
					value: 'checkPaid',
					action: 'Check whether account ID received a matching payment',
					description: 'See whether an account received a matching inbound payment',
				},
			],
			default: 'buildPayment',
		},
		{
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			noDataExpression: true,
			displayOptions: {
				show: {
					'@version': [2],
					resource: ['transaction'],
				},
			},
			options: [
				{
					name: 'Get',
					value: 'getTransaction',
					action: 'Get a transaction by hash',
					description: 'Retrieve a transaction by its hash from Horizon',
				},
			],
			default: 'getTransaction',
		},
		{
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			noDataExpression: true,
			displayOptions: {
				show: {
					'@version': [2],
					resource: ['network'],
				},
			},
			options: [
				{
					name: 'Get Fee Stats',
					value: 'getFeeStats',
					action: 'Get fee stats',
					description: 'Retrieve recent fee statistics from Horizon',
				},
			],
			default: 'getFeeStats',
		},
		{
			displayName: 'Account ID',
			name: 'accountId',
			type: 'string',
			default: '',
			required: true,
			// v1/v2: operation alone (values unique across resources; never compound hide).
			displayOptions: {
				show: {
					operation: ['getAccount', 'getPayments', 'checkPaid'],
				},
			},
		},
		{
			displayName: 'Source Account',
			name: 'sourceAccount',
			type: 'string',
			default: '',
			required: true,
			placeholder: 'e.g. GABCD…',
			description:
				'G-address that pays. Sequence comes from Horizon; Signer will use the matching secret later.',
			displayOptions: {
				show: {
					operation: ['buildPayment'],
				},
			},
		},
		{
			displayName: 'Destination',
			name: 'destination',
			type: 'string',
			default: '',
			required: true,
			placeholder: 'e.g. GABCD…',
			description:
				'G-address that receives the payment. Must already exist. Muxed M-addresses are not supported here.',
			displayOptions: {
				show: {
					operation: ['buildPayment'],
				},
			},
		},
		{
			displayName: 'Transaction Hash',
			name: 'transactionHash',
			type: 'string',
			default: '',
			required: true,
			displayOptions: {
				show: {
					operation: ['getTransaction'],
				},
			},
		},
		{
			displayName: 'Amount',
			name: 'amount',
			type: 'string',
			default: '',
			required: true,
			description:
				'For Check Paid: exact amount received (stroop-precise). For Build: how much to send (up to 7 decimals).',
			displayOptions: {
				show: {
					operation: ['checkPaid', 'buildPayment'],
				},
			},
		},
		{
			displayName: 'Asset Code',
			name: 'assetCode',
			type: 'string',
			default: 'XLM',
			description:
				'Use XLM or native for lumens; otherwise the credit asset code. Blank/empty is refused (does not mean XLM).',
			displayOptions: {
				show: {
					operation: ['checkPaid', 'buildPayment'],
				},
			},
		},
		{
			displayName: 'Asset Issuer',
			name: 'assetIssuer',
			type: 'string',
			default: '',
			description: 'Required when Asset Code is not XLM/native',
			displayOptions: {
				show: {
					operation: ['checkPaid', 'buildPayment'],
				},
			},
		},
		{
			displayName: 'Memo',
			name: 'memo',
			type: 'string',
			default: '',
			description:
				'Check Paid: required unless Match Any Memo is on; Hash/Return accept 64-hex or exact Horizon base64; text memos trim ends for matching (Build also trims on write). Build: optional text memo (max 28 UTF-8 bytes); required when the destination publishes SEP-29 memo_required. Prefer a unique Memo per order; also set Received After / Since Transaction Hash / Since Cursor so one payment cannot mark many orders paid.',
			displayOptions: {
				show: {
					operation: ['checkPaid', 'buildPayment'],
				},
			},
		},
		{
			displayName: 'Match Any Memo',
			name: 'matchAnyMemo',
			type: 'boolean',
			default: false,
			description:
				'Whether Check Paid should treat an empty Memo as “any memo” (no memo filter). When off, empty Memo fails instead of returning paid:true on an unrelated payment. When on, you must also set Received After, Since Transaction Hash, or Since Cursor — otherwise Check Paid fails closed (a sticky older payment could mark later orders paid across runs).',
			displayOptions: {
				show: {
					operation: ['checkPaid'],
				},
			},
		},
		{
			displayName: 'Memo Type',
			name: 'memoType',
			type: 'options',
			options: [
				{ name: 'Text', value: 'text' },
				{ name: 'ID', value: 'id' },
				{ name: 'Hash', value: 'hash' },
				{ name: 'Return', value: 'return' },
			],
			default: 'text',
			description:
				'Required when Memo is non-empty. Must match Horizon memo_type. Hash/Return: 64 hex or exact base64.',
			displayOptions: {
				show: {
					operation: ['checkPaid'],
				},
			},
		},
		{
			displayName: 'Time Limit (Seconds)',
			name: 'timeLimit',
			type: 'number',
			default: 300,
			description:
				'How long after build the network accepts the transaction (maxTime), at most 3600: the Stellar Signer refuses a longer window, so Build refuses it too. Build also sets minTime at least 60 seconds before now, moved back by a random amount so two Builds of the same payment get different hashes. Sign and submit before the limit, or build again. Large batches need a higher limit (payments are signed one after another, 8 seconds each, so at most 450 items in one batch); or use Loop Over Items.',
			displayOptions: {
				show: {
					operation: ['buildPayment'],
				},
			},
		},
		{
			displayName: 'Fee (Stroops)',
			name: 'fee',
			type: 'string',
			default: '',
			description:
				'Optional inclusive fee in stroops (≥ 100). When blank, Build uses Horizon fee_stats (max of last_ledger_base_fee and fee_charged.p50, floored at 100) capped at 1000 (Wallet Maximum Fee default). Build only has the API credential — it cannot read your wallet Maximum Fee. If the wallet Maximum Fee is below that cap (for example 100), set Fee (Stroops) explicitly to ≤ Maximum Fee or Sign will refuse the unsigned envelope. Under congestion, set Fee and raise Maximum Fee together.',
			displayOptions: {
				show: {
					operation: ['buildPayment'],
				},
			},
		},
		{
			displayName: 'Received After',
			name: 'receivedAfter',
			type: 'string',
			default: '',
			description:
				'Optional unless Match Any Memo is on (then at least one since bound is required). Only count payments with created_at strictly after this time (ISO-8601 or unix seconds). Use the order created time so an older payment cannot mark a new order paid.',
			displayOptions: {
				show: {
					operation: ['checkPaid'],
				},
			},
		},
		{
			displayName: 'Since Transaction Hash',
			name: 'sinceTransactionHash',
			type: 'string',
			default: '',
			description:
				'Optional unless Match Any Memo is on (then at least one since bound is required). Exclude this transaction and anything at or before its created_at. Pass a prior Check Paid match.transaction_hash so that payment cannot be reused.',
			displayOptions: {
				show: {
					operation: ['checkPaid'],
				},
			},
		},
		{
			displayName: 'Since Cursor',
			name: 'sinceCursor',
			type: 'string',
			default: '',
			description:
				'Optional unless Match Any Memo is on (then at least one since bound is required). Horizon payment paging_token; only match strictly newer tokens. Prefer match.paging_token from a prior Check Paid for exact “after this op” bounds.',
			displayOptions: {
				show: {
					operation: ['checkPaid'],
				},
			},
		},
		{
			displayName: 'Search Limit',
			name: 'searchLimit',
			type: 'number',
			default: 50,
			description:
				'Horizon page size for Check Paid. Must be 1–200 (Horizon rejects higher values with HTTP 400).',
			typeOptions: {
				minValue: 1,
				maxValue: 200,
			},
			displayOptions: {
				show: {
					operation: ['checkPaid'],
				},
			},
		},
		{
			displayName: 'Search Max Pages',
			name: 'searchMaxPages',
			type: 'number',
			default: 5,
			description:
				'Pages to scan newest-first. If exhausted without a match, the result includes searchExhausted: true (not a hard node error).',
			displayOptions: {
				show: {
					operation: ['checkPaid'],
				},
			},
		},
		{
			displayName: 'Limit',
			name: 'limit',
			type: 'number',
			default: 50,
			description: 'Max number of results to return',
			typeOptions: {
				minValue: 1,
				maxValue: 200,
			},
			displayOptions: {
				show: {
					operation: ['getPayments'],
				},
			},
		},
		{
			displayName: 'Simplify',
			name: 'simplify',
			type: 'boolean',
			default: true,
			description:
				'Whether to return a shorter field set (recommended for AI Agent tools and large responses). Turn off for the full Horizon record.',
			displayOptions: {
				show: {
					operation: ['getAccount', 'getPayments'],
				},
			},
		},
	],
};
