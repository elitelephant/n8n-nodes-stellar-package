import type {
	INodeType,
	INodeTypeDescription,
	IPollFunctions,
	INodeExecutionData,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes } from 'n8n-workflow';

import { HorizonTransport, HorizonTransportError } from '../../transport';
import { bridgeHttpRequest } from '../helpers/httpRequestBridge';
import { throwHorizonNodeApiError } from '../helpers/nodeApiError';

/**
 * Polling trigger: payments via HorizonTransport.pollPayments.
 * First poll bootstraps the cursor and emits no historical flood.
 * description.name ends with Trigger (scanner trigger-node-conventions).
 * Triggers are not usableAsTool.
 */
export class StellarTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Stellar Trigger',
		name: 'stellarTrigger',
		icon: { light: 'file:stellar.svg', dark: 'file:stellar.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["accountId"]}}',
		description: 'Poll Stellar payments through n8n httpRequest transport',
		defaults: {
			name: 'Stellar Trigger',
		},
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'stellarApi',
				required: true,
			},
		],
		polling: true,
		properties: [
			{
				displayName: 'Account ID',
				name: 'accountId',
				type: 'string',
				default: '',
				required: true,
			},
		],
	};

	async poll(this: IPollFunctions): Promise<INodeExecutionData[][] | null> {
		const credentials = await this.getCredentials('stellarApi');
		const horizonUrl = String(credentials.horizonUrl ?? '');
		const accountId = this.getNodeParameter('accountId') as string;
		const staticData = this.getWorkflowStaticData('node');

		// Bind cursor to Account ID so changing the account does not reuse a foreign cursor.
		if (staticData.paymentAccountId !== accountId) {
			delete staticData.paymentCursor;
			staticData.paymentAccountId = accountId;
		}
		const cursor =
			typeof staticData.paymentCursor === 'string' ? staticData.paymentCursor : undefined;

		const transport = new HorizonTransport({
			httpRequest: bridgeHttpRequest(async (opts) => await this.helpers.httpRequest(opts as never)),
			horizonUrl,
		});

		let caught: unknown;
		let result: { records: Array<Record<string, unknown>>; nextCursor?: string } | undefined;
		try {
			result = await transport.pollPayments(accountId, cursor);
		} catch (error) {
			caught = error;
		}
		if (caught !== undefined) {
			if (caught instanceof HorizonTransportError) {
				throwHorizonNodeApiError(this.getNode(), caught);
			}
			throw new NodeApiError(this.getNode(), {
				message: caught instanceof Error ? caught.message : String(caught),
			} as never, {
				message: caught instanceof Error ? caught.message : String(caught),
			});
		}
		if (!result) return null;
		if (result.nextCursor) staticData.paymentCursor = result.nextCursor;
		if (result.records.length === 0) return null;
		return [
			result.records.map((row, index) => ({
				json: row as INodeExecutionData['json'],
				pairedItem: { item: index },
			})),
		];
	}
}
