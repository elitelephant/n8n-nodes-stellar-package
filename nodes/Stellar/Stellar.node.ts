import type {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import {
	buildPayment,
	HorizonTransport,
	HorizonTransportError,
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
			'Read Stellar accounts and payments, and build unsigned payment transactions',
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
						description: 'List recent payments for an account from Horizon',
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
						resource: ['account', 'payment'],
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
						resource: ['payment'],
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
						resource: ['payment'],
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
						resource: ['transaction'],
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
						resource: ['payment'],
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
						resource: ['payment'],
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
						resource: ['payment'],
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
					'Check Paid: required unless Match Any Memo is on; Hash/Return accept 64-hex or exact Horizon base64. Build: optional text memo (max 28 UTF-8 bytes); required when the destination publishes SEP-29 memo_required. Prefer a unique Memo per order; also set Received After / Since Transaction Hash / Since Cursor so one payment cannot mark many orders paid.',
				displayOptions: {
					show: {
						resource: ['payment'],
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
					'Whether Check Paid should treat an empty Memo as “any memo” (no memo filter). When off, empty Memo fails instead of returning paid:true on an unrelated payment. Turn on only when you intend “any memo”.',
				displayOptions: {
					show: {
						resource: ['payment'],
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
						resource: ['payment'],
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
					'How long after build the network accepts the transaction (maxTime). Build also sets minTime about 60 seconds before now. Sign and submit before the limit, or build again.',
				displayOptions: {
					show: {
						resource: ['payment'],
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
					'Optional. Only count payments with created_at strictly after this time (ISO-8601 or unix seconds). Use the order created time so an older payment cannot mark a new order paid.',
				displayOptions: {
					show: {
						resource: ['payment'],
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
					'Optional. Exclude this transaction and anything at or before its created_at. Pass a prior Check Paid match.transaction_hash so that payment cannot be reused.',
				displayOptions: {
					show: {
						resource: ['payment'],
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
					'Optional. Horizon payment paging_token; only match strictly newer tokens. Prefer match.paging_token from a prior Check Paid for exact “after this op” bounds.',
				displayOptions: {
					show: {
						resource: ['payment'],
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
					'Horizon page size for Check Paid. Horizon rejects values over 200 (HTTP 400).',
				displayOptions: {
					show: {
						resource: ['payment'],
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
						resource: ['payment'],
						operation: ['checkPaid'],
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
		const networkPassphrase = String(credentials.networkPassphrase ?? '');

		const transport = new HorizonTransport({
			httpRequest: bridgeHttpRequest(async (opts) => await this.helpers.httpRequest(opts as never)),
			horizonUrl,
		});
		const sourceCache: SourceAccountCache = new Map();
		// Pin reads (including Check Paid) to the credential network once per execute.
		await transport.assertNetworkPassphrase(networkPassphrase);
		// Within one execute, a transaction hash already returned as paid cannot pay a later item.
		const checkPaidUsedHashes: string[] = [];

		for (let i = 0; i < items.length; i++) {
			const operation = this.getNodeParameter('operation', i) as string;
			try {
				let json: unknown;
				if (operation === 'getAccount') {
					const accountId = requireStringParam(
						this.getNodeParameter('accountId', i),
						`Account ID (item ${i})`,
					);
					json = await transport.getAccount(accountId);
				} else if (operation === 'getPayments') {
					const accountId = requireStringParam(
						this.getNodeParameter('accountId', i),
						`Account ID (item ${i})`,
					);
					json = await transport.getPayments(accountId, {
						order: 'desc',
						limit: 50,
					});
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
					const searchLimit = coercePositiveIntParam(
						this.getNodeParameter('searchLimit', i),
						`Search Limit (item ${i})`,
						50,
					);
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
						excludeTransactionHashes: checkPaidUsedHashes.slice(),
					});
					const paidResult = json as { paid?: boolean; match?: { transaction_hash?: unknown } };
					if (paidResult.paid === true && paidResult.match?.transaction_hash != null) {
						const used = String(paidResult.match.transaction_hash).trim();
						if (used) checkPaidUsedHashes.push(used);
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
