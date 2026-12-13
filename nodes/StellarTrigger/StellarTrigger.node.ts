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
 * Polling trigger: inbound payments via HorizonTransport.pollPayments.
 * Cursor is keyed by Account ID + Horizon URL + network passphrase.
 * Manual / Fetch Test Event returns one recent inbound without moving the production cursor.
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
		description:
			'Poll Horizon for new inbound payments to an account (outbound sends are ignored)',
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
				description:
					'G-account (or muxed M…) to watch. Only inbound payments are emitted. Changing Account ID, Horizon URL, or network passphrase resets the cursor. Unfunded accounts wait at cursor 0 until the first deposit.',
			},
		],
	};

	async poll(this: IPollFunctions): Promise<INodeExecutionData[][] | null> {
		const credentials = await this.getCredentials('stellarApi');
		const horizonUrl = String(credentials.horizonUrl ?? '').trim();
		const networkPassphrase = String(credentials.networkPassphrase ?? '').trim();
		const accountId = String(this.getNodeParameter('accountId') ?? '').trim();
		const staticData = this.getWorkflowStaticData('node');
		const isManual = this.getMode() === 'manual';

		// Bind cursor to account + Horizon + network so a Testnet→Mainnet credential
		// switch cannot replay old Mainnet history as "new".
		const cursorScope = `${accountId}\n${horizonUrl}\n${networkPassphrase}`;
		if (staticData.paymentCursorScope !== cursorScope) {
			delete staticData.paymentCursor;
			staticData.paymentCursorScope = cursorScope;
			staticData.paymentAccountId = accountId;
		}

		const transport = new HorizonTransport({
			httpRequest: bridgeHttpRequest(async (opts) => await this.helpers.httpRequest(opts as never)),
			horizonUrl,
		});

		this.declareBoundedPoll?.();

		let caught: unknown;
		let result:
			| { records: Array<Record<string, unknown>>; nextCursor?: string; bootstrapped?: boolean }
			| undefined;
		try {
			if (isManual) {
				result = await transport.pollPayments(accountId, undefined, 200, {
					sampleOnly: true,
				});
			} else {
				const cursor =
					typeof staticData.paymentCursor === 'string'
						? staticData.paymentCursor
						: undefined;
				result = await transport.pollPayments(accountId, cursor, 200);
			}
		} catch (error) {
			caught = error;
		}
		if (caught !== undefined) {
			if (caught instanceof HorizonTransportError) {
				throwHorizonNodeApiError(this.getNode(), caught);
			}
			throw new NodeApiError(
				this.getNode(),
				{
					message: caught instanceof Error ? caught.message : String(caught),
				} as never,
				{
					message: caught instanceof Error ? caught.message : String(caught),
				},
			);
		}
		if (!result) return null;

		// Manual / Fetch Test Event must not advance the production cursor.
		if (!isManual && result.nextCursor) {
			staticData.paymentCursor = result.nextCursor;
		}

		if (result.records.length === 0) return null;
		return [
			result.records.map((row, index) => ({
				json: row as INodeExecutionData['json'],
				pairedItem: { item: index },
			})),
		];
	}
}
