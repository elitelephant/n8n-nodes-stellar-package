import type {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { HorizonTransport, HorizonTransportError } from '../../transport';
import { bridgeHttpRequest } from '../helpers/httpRequestBridge';
import { throwHorizonNodeApiError } from '../helpers/nodeApiError';

/**
 * Stellar read node wired to HorizonTransport.
 * Does not hold a secret key. usableAsTool is set for the n8n community scanner.
 */
export class Stellar implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Stellar',
		name: 'stellar',
		icon: { light: 'file:stellar.svg', dark: 'file:stellar.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"]}}',
		description: 'Read Stellar accounts and payments through n8n httpRequest',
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
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Check Paid',
						value: 'checkPaid',
						action: 'Check whether account ID received a matching payment',
					},
					{ name: 'Get Account', value: 'getAccount', action: 'Get an account' },
					{ name: 'Get Fee Stats', value: 'getFeeStats', action: 'Get fee stats' },
					{ name: 'Get Payments', value: 'getPayments', action: 'Get payments for an account' },
					{
						name: 'Get Transaction',
						value: 'getTransaction',
						action: 'Get a transaction by hash',
					},
				],
				default: 'getAccount',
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
				description: 'Exact amount received (stroop-precise; up to 7 decimals)',
				displayOptions: {
					show: {
						operation: ['checkPaid'],
					},
				},
			},
			{
				displayName: 'Asset Code',
				name: 'assetCode',
				type: 'string',
				default: 'XLM',
				description: 'Use XLM or native for lumens; otherwise the credit asset code',
				displayOptions: {
					show: {
						operation: ['checkPaid'],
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
						operation: ['checkPaid'],
					},
				},
			},
			{
				displayName: 'Memo',
				name: 'memo',
				type: 'string',
				default: '',
				description:
					'Optional. Empty = do not filter by memo (shared accounts may match the wrong payer). When set, Memo Type is required.',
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
				description: 'Required when Memo is non-empty. Must match Horizon memo_type.',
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
				description: 'Horizon page size for Check Paid (max useful ~200)',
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
					'Pages to scan newest-first. If exhausted without a match, result includes searchExhausted: true (not a hard node error).',
				displayOptions: {
					show: {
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

		const transport = new HorizonTransport({
			httpRequest: bridgeHttpRequest(async (opts) => await this.helpers.httpRequest(opts as never)),
			horizonUrl,
		});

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
