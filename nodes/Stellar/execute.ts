import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import {
	assertTimeLimitCoversBatch,
	buildPayment,
	createBuildRequestCache,
	enrichPaymentRecords,
	hasCheckPaidSinceBound,
	HorizonTransport,
	HorizonTransportError,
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
import { scrubErrorInPlace } from '../../transport/redact';
import { continueFailErrorJson } from '../helpers/continueFailError';
import { bridgeHttpRequest } from '../helpers/httpRequestBridge';
import { throwHorizonNodeApiError } from '../helpers/nodeApiError';
import { failureDetails, failureMessage, preLoopFailure } from '../helpers/preLoopFailure';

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
 * Where each Stellar parameter lives in a node version's layout. typeVersion 1 and 2
 * (packages up to 0.0.5) keep every field at the top level; typeVersion 3 keeps optional
 * fields in the operation's Additional Fields collection.
 */
export type StellarParameterLayout = 'flat' | 'additionalFields';

/**
 * Fallbacks of the flat layout: the same values earlier versions passed to
 * getNodeParameter. A parameter not listed here is read without a fallback, as before.
 */
const FLAT_FALLBACKS: Record<string, unknown> = {
	simplify: true,
	limit: 50,
	matchAnyMemo: false,
	fee: '',
	receivedAfter: '',
	sinceTransactionHash: '',
	sinceCursor: '',
};

/**
 * Fields of the typeVersion 3 Additional Fields collections, with the value used when the
 * user did not add the field. These are the defaults the same fields have at the top level
 * of typeVersion 1 and 2, so an empty collection behaves like an untouched earlier node.
 */
export const ADDITIONAL_FIELD_DEFAULTS: Readonly<Record<string, string | number | boolean>> = {
	assetIssuer: '',
	memo: '',
	memoType: 'text',
	matchAnyMemo: false,
	timeLimit: 300,
	fee: '',
	receivedAfter: '',
	sinceTransactionHash: '',
	sinceCursor: '',
	searchLimit: 50,
	searchMaxPages: 5,
};

export function readStellarParameter(
	ctx: IExecuteFunctions,
	layout: StellarParameterLayout,
	name: string,
	itemIndex: number,
): unknown {
	if (layout === 'additionalFields' && Object.prototype.hasOwnProperty.call(ADDITIONAL_FIELD_DEFAULTS, name)) {
		return ctx.getNodeParameter(`additionalFields.${name}`, itemIndex, ADDITIONAL_FIELD_DEFAULTS[name]);
	}
	if (Object.prototype.hasOwnProperty.call(FLAT_FALLBACKS, name)) {
		return ctx.getNodeParameter(name, itemIndex, FLAT_FALLBACKS[name]);
	}
	return ctx.getNodeParameter(name, itemIndex);
}

export async function executeStellar(
	this: IExecuteFunctions,
	layout: StellarParameterLayout,
): Promise<INodeExecutionData[][]> {
	// One exit for thrown errors: n8n saves, logs and hands to a model whatever leaves here.
	let output: INodeExecutionData[][] | undefined;
	let caught: unknown;
	try {
		output = await runOperations.call(this, layout);
	} catch (error) {
		caught = error;
	}
	if (caught !== undefined) throw scrubErrorInPlace(caught);
	return output ?? [[]];
}

async function runOperations(
	this: IExecuteFunctions,
	layout: StellarParameterLayout,
): Promise<INodeExecutionData[][]> {
	const items = this.getInputData();
	const param = (name: string, i: number): unknown => readStellarParameter(this, layout, name, i);
	const returnData: INodeExecutionData[] = [];
	let transport: HorizonTransport;
	let networkPassphrase: string;
	try {
		const credentials = await this.getCredentials('stellarApi');
		const horizonUrl = String(credentials.horizonUrl ?? '');
		networkPassphrase = String(credentials.networkPassphrase ?? '').trim();
		transport = new HorizonTransport({
			httpRequest: bridgeHttpRequest(
				async (opts) => await this.helpers.httpRequest(opts as never),
			),
			horizonUrl,
		});
		// Pin reads (including Check Paid) to the credential network once per execute.
		await transport.assertNetworkPassphrase(networkPassphrase);
	} catch (error) {
		// A throw here would reach n8n as a failed execute(), which Continue On Fail
		// answers by passing the input items on the Success output.
		return preLoopFailure(this, items, error);
	}
	const sourceCache: SourceAccountCache = new Map();
	// Build reads the network, the suggested fee and each destination once per execute;
	// the pin above already checked this passphrase.
	const buildRequests = createBuildRequestCache();
	buildRequests.networkCheckedFor = networkPassphrase;
	// Within one execute, an operation id already returned as paid cannot pay a later item
	// (two equal payments in one tx have distinct op ids).
	const checkPaidUsedOpIds: string[] = [];
	// Multi-item Build must have a Time Limit that covers sequential Sign+submit.
	const buildPaymentBatchSize = items.reduce((n, _row, idx) => {
		try {
			return this.getNodeParameter('operation', idx) === 'buildPayment' ? n + 1 : n;
		} catch {
			return n;
		}
	}, 0);

	for (let i = 0; i < items.length; i++) {
		try {
			const operation = this.getNodeParameter('operation', i) as string;
			let json: unknown;
			if (operation === 'getAccount') {
				const accountId = requireStringParam(
					param('accountId', i),
					`Account ID (item ${i})`,
				);
				const simplify = param('simplify', i) as boolean;
				const account = await transport.getAccount(accountId);
				json = simplify
					? pickSimplifyFields(account, SIMPLIFY_ACCOUNT_KEYS)
					: account;
			} else if (operation === 'getPayments') {
				const accountId = requireStringParam(
					param('accountId', i),
					`Account ID (item ${i})`,
				);
				const limit = coercePositiveIntParam(
					param('limit', i),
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
				const simplify = param('simplify', i) as boolean;
				const ref = resolveAccountRef(accountId);
				// G-address: one page of Limit rows. M-address: older pages are read until
				// Limit rows to that customer are found (Limit counts payment operations).
				const records =
					ref.muxedAddress != null
						? await transport.getMuxedPayments(ref, limit)
						: requireHorizonRecords(
								await transport.getPayments(accountId, {
									order: 'desc',
									limit,
									join: 'transactions',
								}),
								'getPayments',
							);
				// An M-address row reports the change to that customer (a contract row can list
				// another account's change first). A G-address row keeps its first change.
				const watched = ref.muxedAddress != null ? ref : undefined;
				for (const op of records) {
					for (const enriched of enrichPaymentRecords(op, watched)) {
						const row = simplify
							? pickSimplifyFields(enriched, SIMPLIFY_PAYMENT_KEYS)
							: enriched;
						returnData.push({
							json: row as INodeExecutionData['json'],
							pairedItem: { item: i },
						});
					}
				}
				continue;
			} else if (operation === 'getTransaction') {
				const hash = requireStringParam(
					param('transactionHash', i),
					`Transaction Hash (item ${i})`,
				);
				json = await transport.getTransaction(hash);
			} else if (operation === 'getFeeStats') {
				json = await transport.getFeeStats();
			} else if (operation === 'buildPayment') {
				const sourceAccount = requireStringParam(
					param('sourceAccount', i),
					`Source Account (item ${i})`,
				);
				const destination = requireStringParam(
					param('destination', i),
					`Destination (item ${i})`,
				);
				const amount = requireStringParam(
					param('amount', i),
					`Amount (item ${i})`,
				);
				const assetCode = requireStringParam(
					param('assetCode', i),
					`Asset Code (item ${i})`,
				);
				const assetIssuer = coerceToStringParam(
					param('assetIssuer', i),
					`Asset Issuer (item ${i})`,
					{ allowEmpty: true },
				);
				const memo = coerceToStringParam(
					param('memo', i),
					`Memo (item ${i})`,
					{ allowEmpty: true },
				);
				const timeLimitSeconds = coerceTimeLimitSeconds(
					param('timeLimit', i),
					`Time Limit (Seconds) (item ${i})`,
				);
				assertTimeLimitCoversBatch(timeLimitSeconds, buildPaymentBatchSize);
				const fee = coerceToStringParam(
					param('fee', i),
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
					buildRequests,
				);
			} else if (operation === 'checkPaid') {
				const accountId = requireStringParam(
					param('accountId', i),
					`Account ID (item ${i})`,
				);
				const amount = requireStringParam(
					param('amount', i),
					`Amount (item ${i})`,
				);
				const assetCode = requireStringParam(
					param('assetCode', i),
					`Asset Code (item ${i})`,
				);
				const assetIssuer = coerceToStringParam(
					param('assetIssuer', i),
					`Asset Issuer (item ${i})`,
					{ allowEmpty: true },
				);
				const memo = coerceToStringParam(
					param('memo', i),
					`Memo (item ${i})`,
					{ allowEmpty: true },
				);
				const matchAnyMemo = param('matchAnyMemo', i) as boolean;
				const memoType = coerceToStringParam(
					param('memoType', i),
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
					param('receivedAfter', i),
					`Received After (item ${i})`,
					{ allowEmpty: true },
				);
				const sinceTransactionHash = coerceToStringParam(
					param('sinceTransactionHash', i),
					`Since Transaction Hash (item ${i})`,
					{ allowEmpty: true },
				);
				const sinceCursor = coerceToStringParam(
					param('sinceCursor', i),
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
					param('searchLimit', i),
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
					param('searchMaxPages', i),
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
				throw new NodeOperationError(
					this.getNode(),
					'Unknown operation (the value is not repeated). Select an operation from the list.',
					{ itemIndex: i },
				);
			}
			returnData.push({
				json: json as INodeExecutionData['json'],
				pairedItem: { item: i },
			});
		} catch (error) {
			if (this.continueOnFail()) {
				// Only error/message/details — extra top-level keys keep the item on Success.
				returnData.push({
					json: continueFailErrorJson(
						failureMessage(error),
						failureDetails(error),
					) as INodeExecutionData['json'],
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
