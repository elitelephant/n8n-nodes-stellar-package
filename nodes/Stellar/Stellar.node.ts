import type {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import {
	assertTimeLimitCoversBatch,
	buildPayment,
	enrichPaymentRecord,
	hasCheckPaidSinceBound,
	HorizonTransport,
	HorizonTransportError,
	isInboundToAccount,
	requireHorizonRecords,
	resolveAccountRef,
	type HorizonJson,
	type SourceAccountCache,
} from '../../transport';
import {
	coercePositiveIntParam,
	coerceTimeLimitSeconds,
	coerceToStringParam,
	requireStringParam,
} from '../../transport/paramCoerce';
import { continueFailErrorJson } from '../helpers/continueFailError';
import { bridgeHttpRequest } from '../helpers/httpRequestBridge';
import { throwHorizonNodeApiError } from '../helpers/nodeApiError';

const HORIZON_PAGE_LIMIT_MAX = 200;

const SIMPLIFY_ACCOUNT_KEYS = [
	'id',
	'account_id',
	'sequence',
	'subentry_count',
	'balances',
	'thresholds',
	'flags',
	'signers',
	'data',
] as const;

const SIMPLIFY_PAYMENT_KEYS = [
	'id',
	'paging_token',
	'type',
	'created_at',
	'transaction_hash',
	'transaction_successful',
	'from',
	'to',
	'amount',
	'asset_type',
	'asset_code',
	'asset_issuer',
	'memo',
	'memo_type',
	'source_account',
	'account',
	'into',
	'starting_balance',
	'funder',
] as const;

function pickSimplifyFields(
	row: HorizonJson,
	keys: readonly string[],
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const key of keys) {
		if (row[key] !== undefined) out[key] = row[key];
	}
	return out;
}

/**
 * Stellar node wired to HorizonTransport: reads + unsigned Payment › Build.
 * Does not hold a secret key. usableAsTool is set for the n8n community scanner.
 */
export class Stellar implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Stellar',
		name: 'stellar',
		icon: { light: 'file:stellar.svg', dark: 'file:stellar.svg' },
		group: ['transform'],
		// v2: Resource + Operation split (Build and grouped reads). Keep [1, 2] so saved
		// 0.0.2 workflows still load; new drops default to v2.
		version: [1, 2],
		defaultVersion: 2,
		subtitle: '={{$parameter["operation"]}}',
		description:
			'Read accounts and payments, Check Paid, and build unsigned Stellar payments',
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
				// v2 only — 0.0.2 workflows are typeVersion 1 without Resource; hiding it
				// keeps Check Paid / reads parameters visible (finding 34).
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
							'Create an unsigned payment envelope for Stellar Signer (pins Horizon network; minTime about 60s before now)',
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
				// v1: operation alone. v2: hide when Resource is Network/Transaction.
				displayOptions: {
					show: {
						operation: ['getAccount', 'getPayments', 'checkPaid'],
					},
					hide: {
						'@version': [2],
						resource: ['network', 'transaction'],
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
					hide: {
						'@version': [2],
						resource: ['account', 'network', 'transaction'],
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
					hide: {
						'@version': [2],
						resource: ['account', 'network', 'transaction'],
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
					hide: {
						'@version': [2],
						resource: ['account', 'network', 'payment'],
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
					hide: {
						'@version': [2],
						resource: ['account', 'network', 'transaction'],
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
					hide: {
						'@version': [2],
						resource: ['account', 'network', 'transaction'],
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
					hide: {
						'@version': [2],
						resource: ['account', 'network', 'transaction'],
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
					hide: {
						'@version': [2],
						resource: ['account', 'network', 'transaction'],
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
					hide: {
						'@version': [2],
						resource: ['account', 'network', 'transaction'],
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
					hide: {
						'@version': [2],
						resource: ['account', 'network', 'transaction'],
					},
				},
			},
			{
				displayName: 'Time Limit (Seconds)',
				name: 'timeLimit',
				type: 'number',
				default: 300,
				description:
					'How long after build the network accepts the transaction (maxTime). Build also sets minTime about 60 seconds before now. Sign and submit before the limit, or build again. Large batches need a higher limit (payments are signed one after another); or use Loop Over Items.',
				displayOptions: {
					show: {
						operation: ['buildPayment'],
					},
					hide: {
						'@version': [2],
						resource: ['account', 'network', 'transaction'],
					},
				},
			},
			{
				displayName: 'Fee (Stroops)',
				name: 'fee',
				type: 'string',
				default: '',
				description:
					'Optional inclusive fee in stroops (≥ 100). When blank, Build uses Horizon fee_stats (max of last_ledger_base_fee and fee_charged.p50, floored at 100) capped at the Wallet Maximum Fee default (1000) so default Build→Sign works. Under congestion, set this explicitly and raise Maximum Fee in the wallet credential.',
				displayOptions: {
					show: {
						operation: ['buildPayment'],
					},
					hide: {
						'@version': [2],
						resource: ['account', 'network', 'transaction'],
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
					hide: {
						'@version': [2],
						resource: ['account', 'network', 'transaction'],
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
					hide: {
						'@version': [2],
						resource: ['account', 'network', 'transaction'],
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
					hide: {
						'@version': [2],
						resource: ['account', 'network', 'transaction'],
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
					hide: {
						'@version': [2],
						resource: ['account', 'network', 'transaction'],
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
					hide: {
						'@version': [2],
						resource: ['account', 'network', 'transaction'],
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
					hide: {
						'@version': [2],
						resource: ['network', 'payment', 'transaction'],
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
					hide: {
						'@version': [2],
						resource: ['network', 'payment', 'transaction'],
					},
				},
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const credentials = await this.getCredentials('stellarApi');
		const horizonUrl = String(credentials.horizonUrl ?? '');
		const networkPassphrase = String(credentials.networkPassphrase ?? '').trim();

		const transport = new HorizonTransport({
			httpRequest: bridgeHttpRequest(async (opts) => await this.helpers.httpRequest(opts as never)),
			horizonUrl,
		});
		const sourceCache: SourceAccountCache = new Map();
		// Pin reads (including Check Paid) to the credential network once per execute.
		await transport.assertNetworkPassphrase(networkPassphrase);
		// Within one execute, an operation id already returned as paid cannot pay a later item
		// (N9: two equal payments in one tx have distinct op ids).
		const checkPaidUsedOpIds: string[] = [];
		// Finding 27: multi-item Build must have a Time Limit that covers sequential Sign+submit.
		const buildPaymentBatchSize = items.reduce((n, _row, idx) => {
			try {
				return this.getNodeParameter('operation', idx) === 'buildPayment' ? n + 1 : n;
			} catch {
				return n;
			}
		}, 0);

		for (let i = 0; i < items.length; i++) {
			const operation = this.getNodeParameter('operation', i) as string;
			try {
				let json: unknown;
				if (operation === 'getAccount') {
					const accountId = requireStringParam(
						this.getNodeParameter('accountId', i),
						`Account ID (item ${i})`,
					);
					const simplify = this.getNodeParameter('simplify', i, true) as boolean;
					const account = await transport.getAccount(accountId);
					json = simplify
						? pickSimplifyFields(account, SIMPLIFY_ACCOUNT_KEYS)
						: account;
				} else if (operation === 'getPayments') {
					const accountId = requireStringParam(
						this.getNodeParameter('accountId', i),
						`Account ID (item ${i})`,
					);
					const limit = coercePositiveIntParam(
						this.getNodeParameter('limit', i, 50),
						`Limit (item ${i})`,
						50,
					);
					if (limit > HORIZON_PAGE_LIMIT_MAX) {
						throw new NodeOperationError(
							this.getNode(),
							`Limit can be at most ${HORIZON_PAGE_LIMIT_MAX} (Horizon page size max)`,
							{ itemIndex: i },
						);
					}
					const simplify = this.getNodeParameter('simplify', i, true) as boolean;
					const body = await transport.getPayments(accountId, {
						order: 'desc',
						limit,
						join: 'transactions',
					});
					const records = requireHorizonRecords(body, 'getPayments');
					const ref = resolveAccountRef(accountId);
					const filtered =
						ref.muxedAddress != null
							? records.filter((op) =>
									isInboundToAccount(op, ref.horizonAccountId, ref),
								)
							: records;
					for (const op of filtered) {
						const enriched = enrichPaymentRecord(op);
						const row = simplify
							? pickSimplifyFields(enriched, SIMPLIFY_PAYMENT_KEYS)
							: enriched;
						returnData.push({
							json: row as INodeExecutionData['json'],
							pairedItem: { item: i },
						});
					}
					continue;
				} else if (operation === 'getTransaction') {
					const hash = requireStringParam(
						this.getNodeParameter('transactionHash', i),
						`Transaction Hash (item ${i})`,
					);
					json = await transport.getTransaction(hash);
				} else if (operation === 'getFeeStats') {
					json = await transport.getFeeStats();
				} else if (operation === 'buildPayment') {
					const sourceAccount = requireStringParam(
						this.getNodeParameter('sourceAccount', i),
						`Source Account (item ${i})`,
					);
					const destination = requireStringParam(
						this.getNodeParameter('destination', i),
						`Destination (item ${i})`,
					);
					const amount = requireStringParam(
						this.getNodeParameter('amount', i),
						`Amount (item ${i})`,
					);
					const assetCode = requireStringParam(
						this.getNodeParameter('assetCode', i),
						`Asset Code (item ${i})`,
					);
					const assetIssuer = coerceToStringParam(
						this.getNodeParameter('assetIssuer', i),
						`Asset Issuer (item ${i})`,
						{ allowEmpty: true },
					);
					const memo = coerceToStringParam(
						this.getNodeParameter('memo', i),
						`Memo (item ${i})`,
						{ allowEmpty: true },
					);
					const timeLimitSeconds = coerceTimeLimitSeconds(
						this.getNodeParameter('timeLimit', i),
						`Time Limit (Seconds) (item ${i})`,
					);
					assertTimeLimitCoversBatch(timeLimitSeconds, buildPaymentBatchSize);
					const fee = coerceToStringParam(
						this.getNodeParameter('fee', i, ''),
						`Fee (Stroops) (item ${i})`,
						{ allowEmpty: true },
					);
					json = await buildPayment(
						transport,
						{
							sourceAccount,
							destination,
							amount,
							assetCode,
							assetIssuer,
							memo,
							timeLimitSeconds,
							networkPassphrase,
							fee: fee || undefined,
						},
						sourceCache,
					);
				} else if (operation === 'checkPaid') {
					const accountId = requireStringParam(
						this.getNodeParameter('accountId', i),
						`Account ID (item ${i})`,
					);
					const amount = requireStringParam(
						this.getNodeParameter('amount', i),
						`Amount (item ${i})`,
					);
					const assetCode = requireStringParam(
						this.getNodeParameter('assetCode', i),
						`Asset Code (item ${i})`,
					);
					const assetIssuer = coerceToStringParam(
						this.getNodeParameter('assetIssuer', i),
						`Asset Issuer (item ${i})`,
						{ allowEmpty: true },
					);
					const memo = coerceToStringParam(
						this.getNodeParameter('memo', i),
						`Memo (item ${i})`,
						{ allowEmpty: true },
					);
					const matchAnyMemo = this.getNodeParameter('matchAnyMemo', i, false) as boolean;
					const memoType = coerceToStringParam(
						this.getNodeParameter('memoType', i),
						`Memo Type (item ${i})`,
						{ allowEmpty: true },
					);
					const code = assetCode.trim();
					const native =
						code.toUpperCase() === 'XLM' || code.toUpperCase() === 'NATIVE';
					if (native && assetIssuer.trim()) {
						throw new NodeOperationError(
							this.getNode(),
							'Asset Issuer must be empty when Asset Code is XLM/native',
							{ itemIndex: i },
						);
					}
					if (!native && !assetIssuer.trim()) {
						throw new NodeOperationError(
							this.getNode(),
							'Asset Issuer is required when Asset Code is not XLM/native',
							{ itemIndex: i },
						);
					}
					if (!memo && !matchAnyMemo) {
						throw new NodeOperationError(
							this.getNode(),
							`Memo is empty for item ${i}. Set a Memo, or enable Match Any Memo (empty must not silently match any payment).`,
							{ itemIndex: i },
						);
					}
					if (memo && !memoType) {
						throw new NodeOperationError(
							this.getNode(),
							'Memo Type is required when Memo is set',
							{ itemIndex: i },
						);
					}
					const receivedAfter = coerceToStringParam(
						this.getNodeParameter('receivedAfter', i, ''),
						`Received After (item ${i})`,
						{ allowEmpty: true },
					);
					const sinceTransactionHash = coerceToStringParam(
						this.getNodeParameter('sinceTransactionHash', i, ''),
						`Since Transaction Hash (item ${i})`,
						{ allowEmpty: true },
					);
					const sinceCursor = coerceToStringParam(
						this.getNodeParameter('sinceCursor', i, ''),
						`Since Cursor (item ${i})`,
						{ allowEmpty: true },
					);
					if (
						matchAnyMemo &&
						!hasCheckPaidSinceBound({
							receivedAfter,
							sinceTransactionHash,
							sinceCursor,
						})
					) {
						throw new NodeOperationError(
							this.getNode(),
							`Match Any Memo is on for item ${i} but no since bound is set. Set at least one of Received After, Since Transaction Hash, or Since Cursor so the same payment cannot mark later orders paid across runs.`,
							{ itemIndex: i },
						);
					}
					const searchLimit = coercePositiveIntParam(
						this.getNodeParameter('searchLimit', i),
						`Search Limit (item ${i})`,
						50,
					);
					if (searchLimit > HORIZON_PAGE_LIMIT_MAX) {
						throw new NodeOperationError(
							this.getNode(),
							`Search Limit can be at most ${HORIZON_PAGE_LIMIT_MAX} (Horizon page size max)`,
							{ itemIndex: i },
						);
					}
					const searchMaxPages = coercePositiveIntParam(
						this.getNodeParameter('searchMaxPages', i),
						`Search Max Pages (item ${i})`,
						5,
					);
					json = await transport.checkPaid({
						accountId,
						amount,
						// Credit codes are case-sensitive on Stellar; only XLM/native aliases are uppercased for the native path.
						assetCode: native ? code.toUpperCase() : code,
						assetIssuer: native ? undefined : assetIssuer.trim(),
						memo: memo || undefined,
						memoType: memo ? memoType : undefined,
						limit: searchLimit,
						maxPages: searchMaxPages,
						receivedAfter: receivedAfter || undefined,
						sinceTransactionHash: sinceTransactionHash || undefined,
						sinceCursor: sinceCursor || undefined,
						excludeOperationIds: checkPaidUsedOpIds.slice(),
					});
					const paidResult = json as {
						paid?: boolean;
						match?: { id?: unknown; transaction_hash?: unknown };
					};
					if (paidResult.paid === true && paidResult.match?.id != null) {
						const used = String(paidResult.match.id).trim();
						if (used) checkPaidUsedOpIds.push(used);
					}
				} else {
					throw new NodeOperationError(this.getNode(), `Unknown operation: ${operation}`, {
						itemIndex: i,
					});
				}
				returnData.push({
					json: json as INodeExecutionData['json'],
					pairedItem: { item: i },
				});
			} catch (error) {
				if (this.continueOnFail()) {
					const message =
						error instanceof HorizonTransportError
							? error.message
							: error instanceof Error
								? error.message
								: String(error);
					// Only error/message/details — extra top-level keys keep the item on Success.
					returnData.push({
						json: continueFailErrorJson(message, {
							kind: error instanceof HorizonTransportError ? error.kind : undefined,
							statusCode:
								error instanceof HorizonTransportError ? error.statusCode : undefined,
							body:
								error instanceof HorizonTransportError ? error.body : undefined,
						}) as INodeExecutionData['json'],
						pairedItem: { item: i },
					});
					continue;
				}
				if (error instanceof HorizonTransportError) {
					throwHorizonNodeApiError(this.getNode(), error, i);
				}
				throw new NodeOperationError(
					this.getNode(),
					error instanceof Error ? error.message : String(error),
					{ itemIndex: i },
				);
			}
		}

		return [returnData];
	}
}
