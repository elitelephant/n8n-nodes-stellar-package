import type {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { HorizonTransport, HorizonTransportError, MemoRequiredError } from '../../transport';
import { bridgeHttpRequest } from '../helpers/httpRequestBridge';
import { throwHorizonNodeApiError } from '../helpers/nodeApiError';

/**
 * Submit a signed transaction XDR through HorizonTransport.
 * Does not hold a secret key or sign. SEP-29 reads destinations and memo from the XDR
 * via the bundled `/base`. usableAsTool is set for the n8n community scanner.
 */
export class StellarSigner implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Stellar Signer',
		name: 'stellarSigner',
		icon: { light: 'file:stellar.svg', dark: 'file:stellar.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"]}}',
		description: 'Submit signed Stellar transaction XDR through n8n httpRequest transport',
		defaults: {
			name: 'Stellar Signer',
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
						name: 'Submit',
						value: 'submit',
						action: 'Submit a signed transaction',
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
				description: 'Signed transaction envelope (base64 XDR). This node does not sign.',
			},
			{
				displayName: 'Transaction Hash',
				name: 'transactionHash',
				type: 'string',
				default: '',
				description:
					'Optional. If set, must match the envelope hash or the lookup hash (inner hash for fee-bumps). Lookup uses the inner hash for fee-bumps.',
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

		for (let i = 0; i < items.length; i++) {
			const transactionXdr = this.getNodeParameter('transactionXdr', i) as string;
			const transactionHash = this.getNodeParameter('transactionHash', i) as string;

			let caught: unknown;
			let result:
				| Awaited<ReturnType<HorizonTransport['submitAndResolve']>>
				| undefined;
			try {
				result = await transport.submitAndResolve(transactionXdr, {
					networkPassphrase,
					expectedHash: transactionHash.trim() ? transactionHash : undefined,
				});
			} catch (error) {
				caught = error;
			}

			if (caught !== undefined) {
				if (caught instanceof MemoRequiredError || caught instanceof HorizonTransportError) {
					if (this.continueOnFail()) {
						returnData.push({
							json: {
								error: caught.message,
								kind: caught.kind,
								statusCode: caught.statusCode,
							},
							pairedItem: { item: i },
						});
						continue;
					}
					throwHorizonNodeApiError(this.getNode(), caught, i);
				}
				if (this.continueOnFail()) {
					const message = caught instanceof Error ? caught.message : String(caught);
					returnData.push({ json: { error: message }, pairedItem: { item: i } });
					continue;
				}
				throw new NodeOperationError(
					this.getNode(),
					caught instanceof Error ? caught.message : String(caught),
					{ itemIndex: i },
				);
			}

			if (!result) continue;

			if (!result.settled) {
				const kind = result.submit.kind;
				const lookupStatus =
					result.lookup?.statusCode != null ? ` HTTP ${result.lookup.statusCode}` : '';
				const detail = result.lookup?.found
					? `lookup successful=${String(result.lookup.successful)}`
					: result.lookup
						? `lookup not found yet${lookupStatus} (do not rebuild; Horizon may still be ingesting)`
						: 'no lookup';
				const message = `Submit did not settle (${kind}; ${detail})`;
				if (this.continueOnFail()) {
					returnData.push({
						json: {
							...result,
							error: message,
							kind,
						} as unknown as INodeExecutionData['json'],
						pairedItem: { item: i },
					});
					continue;
				}
				throw new NodeApiError(
					this.getNode(),
					{
						message,
						description: kind,
						body: result,
					} as never,
					{ message, description: kind, itemIndex: i },
				);
			}

			returnData.push({
				json: result as unknown as INodeExecutionData['json'],
				pairedItem: { item: i },
			});
		}

		return [returnData];
	}
}
