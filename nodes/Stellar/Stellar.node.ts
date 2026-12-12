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
				description: 'Use XLM or native for lumens; otherwise the credit asset code.',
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
				description: 'Required when Asset Code is not XLM/native.',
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
					'Check Paid: empty = no memo filter; when set, Memo Type is required. Build: optional text memo (max 28 UTF-8 bytes); required when the destination publishes SEP-29 memo_required.',
				displayOptions: {
					show: {
						resource: ['payment'],
						operation: ['checkPaid', 'buildPayment'],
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
				description: 'Required when Memo is non-empty. Must match Horizon memo_type.',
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
				displayName: 'Search Limit',
				name: 'searchLimit',
				type: 'number',
				default: 50,
				description: 'Horizon page size for Check Paid (max useful about 200).',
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

		for (let i = 0; i < items.length; i++) {
			const operation = this.getNodeParameter('operation', i) as string;
			try {
				let json: unknown;
				if (operation === 'getAccount') {
					const accountId = this.getNodeParameter('accountId', i) as string;
					json = await transport.getAccount(accountId);
				} else if (operation === 'getPayments') {
					const accountId = this.getNodeParameter('accountId', i) as string;
					json = await transport.getPayments(accountId, {
						order: 'desc',
						limit: 50,
					});
				} else if (operation === 'getTransaction') {
					const hash = this.getNodeParameter('transactionHash', i) as string;
					json = await transport.getTransaction(hash);
				} else if (operation === 'getFeeStats') {
					json = await transport.getFeeStats();
				} else if (operation === 'buildPayment') {
					const sourceAccount = this.getNodeParameter('sourceAccount', i) as string;
					const destination = this.getNodeParameter('destination', i) as string;
					const amount = this.getNodeParameter('amount', i) as string;
					const assetCode = this.getNodeParameter('assetCode', i) as string;
					const assetIssuer = this.getNodeParameter('assetIssuer', i) as string;
					const memo = this.getNodeParameter('memo', i) as string;
					const timeLimit = this.getNodeParameter('timeLimit', i) as number;
					json = await buildPayment(
						transport,
						{
							sourceAccount,
							destination,
							amount,
							assetCode,
							assetIssuer,
							memo,
							timeLimitSeconds: Number.isFinite(timeLimit)
								? Math.floor(timeLimit)
								: 300,
							networkPassphrase,
						},
						sourceCache,
					);
				} else if (operation === 'checkPaid') {
					const accountId = this.getNodeParameter('accountId', i) as string;
					const amount = this.getNodeParameter('amount', i) as string;
					const assetCode = this.getNodeParameter('assetCode', i) as string;
					const assetIssuer = this.getNodeParameter('assetIssuer', i) as string;
					const memo = this.getNodeParameter('memo', i) as string;
					const memoType = this.getNodeParameter('memoType', i) as string;
					const code = (assetCode || 'XLM').trim() || 'XLM';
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
					if (memo.trim() && !memoType) {
						throw new NodeOperationError(
							this.getNode(),
							'Memo Type is required when Memo is set',
							{ itemIndex: i },
						);
					}
					const searchLimit = this.getNodeParameter('searchLimit', i) as number;
					const searchMaxPages = this.getNodeParameter('searchMaxPages', i) as number;
					json = await transport.checkPaid({
						accountId,
						amount,
						// Credit codes are case-sensitive on Stellar; only XLM/native aliases are uppercased for the native path.
						assetCode: native ? code.toUpperCase() : code,
						assetIssuer: native ? undefined : assetIssuer.trim(),
						memo: memo.trim() || undefined,
						memoType: memo.trim() ? memoType : undefined,
						limit: Number.isFinite(searchLimit) ? Math.max(1, Math.floor(searchLimit)) : 50,
						maxPages: Number.isFinite(searchMaxPages)
							? Math.max(1, Math.floor(searchMaxPages))
							: 5,
					});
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
					returnData.push({
						json: {
							error: message,
							kind: error instanceof HorizonTransportError ? error.kind : undefined,
							statusCode:
								error instanceof HorizonTransportError ? error.statusCode : undefined,
							...(error instanceof HorizonTransportError && error.body !== undefined
								? { body: error.body as INodeExecutionData['json'] }
								: {}),
						},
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
