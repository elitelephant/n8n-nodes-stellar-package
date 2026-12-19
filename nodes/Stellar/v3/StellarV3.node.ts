import type {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import { executeStellar } from '../execute';

/**
 * Stellar node typeVersion 3: reads, Check Paid and unsigned Payment › Build over Horizon.
 * Holds no secret key. Required inputs are at the top level; optional ones are in each
 * operation's Additional Fields collection. Workflows saved with typeVersion 1 or 2 keep
 * that layout (../v1/StellarV1.node.ts).
 */
export class StellarV3 implements INodeType {
	// Base fields as in the versioned entry file (a test keeps them equal); the icon is
	// declared here because n8n's lint checks each node class's own description.
	description: INodeTypeDescription = {
		displayName: 'Stellar',
		name: 'stellar',
		icon: { light: 'file:stellar.svg', dark: 'file:stellar.svg' },
		group: ['transform'],
		subtitle: '={{$parameter["operation"]}}',
		description: 'Read accounts and payments, Check Paid, and build unsigned Stellar payments',
		defaultVersion: 3,
		version: 3,
		defaults: {
			name: 'Stellar',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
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
				options: [
					{ name: 'Account', value: 'account' },
					{ name: 'Network', value: 'network' },
					{ name: 'Payment', value: 'payment' },
					{ name: 'Transaction', value: 'transaction' },
				],
				default: 'account',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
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
				required: true,
				description:
					'Use XLM or native for lumens; otherwise the credit asset code (then also add Asset Issuer under Additional Fields). Blank is refused (does not mean XLM).',
				displayOptions: {
					show: {
						operation: ['checkPaid', 'buildPayment'],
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
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: {
					show: {
						operation: ['buildPayment'],
					},
				},
				options: [
					{
						displayName: 'Asset Issuer',
						name: 'assetIssuer',
						type: 'string',
						default: '',
						description:
							'G-address of the asset issuer. Required when Asset Code is not XLM/native; leave out for XLM.',
					},
					{
						displayName: 'Fee (Stroops)',
						name: 'fee',
						type: 'string',
						default: '',
						description:
							'Inclusive fee in stroops (≥ 100). When not set, Build uses Horizon fee_stats (max of last_ledger_base_fee and fee_charged.p50, floored at 100) capped at 1000 (Wallet Maximum Fee default). Build only has the API credential — it cannot read your wallet Maximum Fee. If the wallet Maximum Fee is below that cap (for example 100), set Fee (Stroops) to ≤ Maximum Fee or Sign will refuse the unsigned envelope. Under congestion, set Fee and raise Maximum Fee together.',
					},
					{
						displayName: 'Memo',
						name: 'memo',
						type: 'string',
						default: '',
						description:
							'Text memo (max 28 UTF-8 bytes; ends are trimmed). Required when the destination publishes SEP-29 memo_required; Build refuses without it then.',
					},
					{
						displayName: 'Time Limit (Seconds)',
						name: 'timeLimit',
						type: 'number',
						default: 300,
						description:
							'How long after build the network accepts the transaction (maxTime), at most 3600; 300 when not set. The Stellar Signer refuses a longer window, so Build refuses it too. Build also sets minTime at least 60 seconds before now, moved back by a random amount so two Builds of the same payment get different hashes. Sign and submit before the limit, or build again. Large batches need a higher limit (payments are signed one after another, 8 seconds each, so at most 450 items in one batch); or use Loop Over Items.',
					},
				],
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				description:
					'Add a Memo, or turn on Match Any Memo with at least one since bound: Check Paid refuses an empty Memo otherwise',
				displayOptions: {
					show: {
						operation: ['checkPaid'],
					},
				},
				options: [
					{
						displayName: 'Asset Issuer',
						name: 'assetIssuer',
						type: 'string',
						default: '',
						description:
							'G-address of the asset issuer. Required when Asset Code is not XLM/native; leave out for XLM.',
					},
					{
						displayName: 'Match Any Memo',
						name: 'matchAnyMemo',
						type: 'boolean',
						default: false,
						description:
							'Whether Check Paid should treat an empty Memo as “any memo” (no memo filter). When off, empty Memo fails instead of returning paid:true on an unrelated payment. When on, you must also set Received After, Since Transaction Hash, or Since Cursor — otherwise Check Paid fails closed (a sticky older payment could mark later orders paid across runs).',
					},
					{
						displayName: 'Memo',
						name: 'memo',
						type: 'string',
						default: '',
						description:
							'Memo the payment must carry. Required unless Match Any Memo is on. Hash/Return accept 64-hex or exact Horizon base64; text memos trim ends for matching. Prefer a unique Memo per order; also set Received After / Since Transaction Hash / Since Cursor so one payment cannot mark many orders paid.',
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
							'Type of the Memo; Text when not set. Must match Horizon memo_type. Hash/Return: 64 hex or exact base64.',
					},
					{
						displayName: 'Received After',
						name: 'receivedAfter',
						type: 'string',
						default: '',
						description:
							'Only count payments with created_at strictly after this time (ISO-8601 or unix seconds). Use the order created time so an older payment cannot mark a new order paid. With Match Any Memo, at least one since bound is required.',
					},
					{
						displayName: 'Search Limit',
						name: 'searchLimit',
						type: 'number',
						default: 50,
						description:
							'Horizon page size for Check Paid; 50 when not set. Must be 1–200 (Horizon rejects higher values with HTTP 400).',
						typeOptions: {
							minValue: 1,
							maxValue: 200,
						},
					},
					{
						displayName: 'Search Max Pages',
						name: 'searchMaxPages',
						type: 'number',
						default: 5,
						description:
							'Pages to scan newest-first; 5 when not set. If exhausted without a match, the result includes searchExhausted: true (not a hard node error).',
					},
					{
						displayName: 'Since Cursor',
						name: 'sinceCursor',
						type: 'string',
						default: '',
						description:
							'Horizon payment paging_token; only match strictly newer tokens. Prefer match.paging_token from a prior Check Paid for exact “after this op” bounds. With Match Any Memo, at least one since bound is required.',
					},
					{
						displayName: 'Since Transaction Hash',
						name: 'sinceTransactionHash',
						type: 'string',
						default: '',
						description:
							'Exclude this transaction and anything at or before its created_at. Pass a prior Check Paid match.transaction_hash so that payment cannot be reused. With Match Any Memo, at least one since bound is required.',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		return await executeStellar.call(this, 'additionalFields');
	}
}
