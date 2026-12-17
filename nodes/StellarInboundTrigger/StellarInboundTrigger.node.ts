import type {
	INodeType,
	INodeTypeDescription,
	IPollFunctions,
	INodeExecutionData,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes } from 'n8n-workflow';

import {
	HorizonTransport,
	HorizonTransportError,
	normalizeHorizonUrl,
} from '../../transport';
import { scrubErrorInPlace, scrubSecretShapes } from '../../transport/redact';
import { bridgeHttpRequest } from '../helpers/httpRequestBridge';
import { throwHorizonNodeApiError } from '../helpers/nodeApiError';

/**
 * Polling trigger: inbound payments via HorizonTransport.pollPayments.
 * Cursor is keyed by Account ID + normalized Horizon URL + network passphrase.
 * Manual / Fetch Test Event returns one recent inbound and never touches the
 * production cursor or its scope (even when Account ID / credential differ for the sample).
 * description.name ends with Trigger (scanner trigger-node-conventions).
 * Triggers are not usableAsTool.
 *
 * Name must NOT be `stellarTrigger`: n8n Node Creator pairs `X` + `XTrigger`
 * (strip one "Trigger" suffix) and overwrites the action node's search
 * description with the trigger's. `stellarInboundTrigger` → `stellarInbound`
 * so it does not collide with `stellar`. n8n loads the class named after this
 * file, so file, class and type name change together.
 *
 * Workflows saved by 0.0.3 and 0.0.4 still hold the type `stellarTrigger`.
 * No alias is registered: scripts/migrate-trigger-type.mjs rewrites the saved
 * type and keeps the node's name and id. n8n stores the poll position per
 * workflow under the node's name, so the position survives the migration;
 * renaming the Trigger node resets it (README, Upgrade notes).
 */
export class StellarInboundTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Stellar Trigger',
		name: 'stellarInboundTrigger',
		icon: { light: 'file:stellar.svg', dark: 'file:stellar.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["accountId"]}}',
		description:
			'Poll Horizon for new inbound payments to one account (including contract transfers). Distinct from the Stellar node, which reads/builds on demand.',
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
					'G-account (or muxed M…) to watch. Only inbound payments are emitted (including SAC invoke_host_function transfers). For a contract row, amount, asset, from and to come from the change to the watched account, one item per such change; asset_balance_changes is the full Horizon list for the operation and can name other accounts. Changing Account ID, Horizon URL, or network passphrase resets the cursor. Unfunded accounts wait at cursor 0 until the first deposit. On first poll, inbound ops with created_at inside a ~5 minute catch-up window may emit once (not XDR TTL); older history does not. A page cap can still drop older in-window history (incompleteBootstrap). Prefer a poll interval ≤ 5 minutes. Each poll pins Horizon network_passphrase to the credential.',
			},
		],
	};

	async poll(this: IPollFunctions): Promise<INodeExecutionData[][] | null> {
		// One exit for thrown errors: n8n saves and logs whatever leaves here.
		let output: INodeExecutionData[][] | null = null;
		let caught: unknown;
		try {
			output = await StellarInboundTrigger.pollOnce.call(this);
		} catch (error) {
			caught = error;
		}
		if (caught !== undefined) throw scrubErrorInPlace(caught);
		return output;
	}

	static async pollOnce(this: IPollFunctions): Promise<INodeExecutionData[][] | null> {
		const credentials = await this.getCredentials('stellarApi');
		const networkPassphrase = String(credentials.networkPassphrase ?? '').trim();
		const accountId = String(this.getNodeParameter('accountId') ?? '').trim();
		const staticData = this.getWorkflowStaticData('node');
		const isManual = this.getMode() === 'manual';

		let horizonUrl: string;
		try {
			// Same normalize as HorizonTransport (http→https, trailing slash) so scope
			// matches the URL the poll actually uses.
			horizonUrl = normalizeHorizonUrl(String(credentials.horizonUrl ?? ''));
		} catch (error) {
			if (error instanceof HorizonTransportError) {
				throwHorizonNodeApiError(this.getNode(), error);
			}
			throw new NodeApiError(
				this.getNode(),
				{
					message: scrubSecretShapes(error instanceof Error ? error.message : String(error)),
				} as never,
				{
					message: scrubSecretShapes(error instanceof Error ? error.message : String(error)),
				},
			);
		}

		// Bind cursor to account + Horizon + network so a Testnet→Mainnet credential
		// switch cannot replay old Mainnet history as "new". Fetch Test Event must not
		// wipe production state when the sample uses a different Account ID / credential.
		// 0.0.4 had paymentCursor without paymentCursorScope — migrate in place when the
		// account is unchanged so an upgrade does not re-bootstrap and replay/lose.
		if (!isManual) {
			const cursorScope = `${accountId}\n${horizonUrl}\n${networkPassphrase}`;
			if (staticData.paymentCursorScope !== cursorScope) {
				const legacyCursor =
					typeof staticData.paymentCursor === 'string'
						? staticData.paymentCursor
						: undefined;
				const legacyAccount =
					typeof staticData.paymentAccountId === 'string'
						? staticData.paymentAccountId
						: undefined;
				const migrate004 =
					staticData.paymentCursorScope == null &&
					legacyCursor != null &&
					(legacyAccount == null || legacyAccount === accountId);
				if (!migrate004) {
					delete staticData.paymentCursor;
				}
				staticData.paymentCursorScope = cursorScope;
				staticData.paymentAccountId = accountId;
			}
		}

		const transport = new HorizonTransport({
			httpRequest: bridgeHttpRequest(async (opts) => await this.helpers.httpRequest(opts as never)),
			horizonUrl,
		});

		this.declareBoundedPoll?.();

		let caught: unknown;
		let result:
			| {
					records: Array<Record<string, unknown>>;
					nextCursor?: string;
					bootstrapped?: boolean;
					incompleteBootstrap?: boolean;
			  }
			| undefined;
		try {
			// Pin Horizon network_passphrase like Build/Sign/credential Test so a
			// Testnet↔Mainnet credential mismatch cannot silently poll the wrong ledger.
			await transport.assertNetworkPassphrase(networkPassphrase);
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
					message: scrubSecretShapes(caught instanceof Error ? caught.message : String(caught)),
				} as never,
				{
					message: scrubSecretShapes(caught instanceof Error ? caught.message : String(caught)),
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
				// A manual run (Fetch Test Event, a manual test) returns a real past
				// payment: mark it so a workflow can branch before any paying step.
				json: (isManual ? { ...row, testEvent: true } : row) as INodeExecutionData['json'],
				pairedItem: { item: index },
			})),
		];
	}
}
