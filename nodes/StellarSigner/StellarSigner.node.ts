import type {
	IExecuteFunctions,
	INode,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import {
	HorizonTransport,
	HorizonTransportError,
	MemoRequiredError,
	UNCERTAIN_SUBMIT_KINDS,
} from '../../transport';
import { continueFailErrorJson } from '../helpers/continueFailError';
import { bridgeHttpRequest } from '../helpers/httpRequestBridge';
import {
	throwHorizonNodeApiError,
	throwSignedSubmitNodeApiError,
} from '../helpers/nodeApiError';
import {
	evaluatePolicyGuard,
	type PolicyFields,
	WHY,
} from './policyGuard';
import {
	formatPolicyProblem,
	parsePolicyFields,
	parseSecretKeyFormat,
	POLICY_LABELS,
} from './policyParse';
import {
	getExecutionFlowContext,
	loadExecutionSpend,
	reloadExecutionSpend,
	saveExecutionSpend,
	walletCredentialSpendScopeKey,
} from './executionSpend';
import {
	commitAndSign,
	dryCheckWithinPolicy,
	publicKeyFromSecretSeed,
} from './signWithinPolicy';
import { isToolExecutionSignal } from './toolSignal';

/**
 * Map wallet credential policy fields without reading or returning secretKey.
 */
export function policyFieldsFromWalletCredential(
	credential: Record<string, unknown>,
): PolicyFields {
	return {
		allowedOperations: credential.allowedOperations,
		maxAmounts: credential.maxAmounts,
		allowedAssets: credential.allowedAssets,
		allowedDestinations: credential.allowedDestinations,
		maxFee: credential.maxFee,
		allowMessageSigning: credential.allowMessageSigning,
	};
}

/**
 * Stellar Signer: Sign within wallet policy (bundled `/base`) and optional submit;
 * Submit of already-signed XDR via stellarApi. usableAsTool for the community scanner.
 */
export class StellarSigner implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Stellar Signer',
		name: 'stellarSigner',
		icon: { light: 'file:stellar.svg', dark: 'file:stellar.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"]}}',
		description:
			'Sign a transaction within wallet policy (optional Horizon submit) or submit an already-signed XDR',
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
				displayOptions: {
					show: {
						operation: ['submit'],
					},
				},
			},
			{
				name: 'stellarWalletApi',
				required: true,
				displayOptions: {
					show: {
						operation: ['sign'],
					},
				},
			},
		],
		properties: [
			// Single Resource so AI Agent auto tool descriptions use each Operation's `action`
			// (n8n only does that when Operation is tied to a Resource).
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [{ name: 'Transaction', value: 'transaction' }],
				default: 'transaction',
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
						name: 'Sign',
						value: 'sign',
						action: 'Sign a transaction within wallet policy',
						description:
							'Requires Maximum Amounts, Allowed Destinations, and a positive Maximum Fee. Checks policy and SEP-29 memo rules, then signs within those limits. Optional Submit to Horizon sends the payment.',
					},
					{
						name: 'Submit',
						value: 'submit',
						action: 'Submit a signed transaction',
						description: 'Submit an already-signed envelope via Horizon (no wallet secret)',
					},
					// Third value breaks n8n's "auth field" heuristic (every option mapped 1:1 to a
					// credential displayOptions). Without it, Operation is hidden and the newest
					// credential silently overwrites Sign ↔ Submit.
					// Keep `action`: community scanner ignores eslint-disable and fails without it
					// (`npm run scan`). Execute refuses this value — not a sign/submit/spend path.
					// Residual platform limit: Agent auto tool labels may still list this action.
					{
						name: '—',
						value: '_editorDecoy',
						action: 'Do not use — editor placeholder only',
						description: 'Not used. Choose Sign or Submit.',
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
				displayOptions: {
					show: {
						operation: ['submit'],
					},
				},
				description: 'Signed transaction envelope (base64 XDR). This operation does not sign.',
			},
			{
				displayName: 'Transaction XDR',
				name: 'transactionXdr',
				type: 'string',
				default: '',
				required: true,
				displayOptions: {
					show: {
						operation: ['sign'],
					},
				},
				description:
					'Unsigned transaction envelope (base64 XDR). Incomplete-policy refuse, within-policy checks, and SEP-29 run before any signing.',
			},
			{
				displayName: 'Submit to Horizon',
				name: 'submit',
				type: 'boolean',
				default: false,
				displayOptions: {
					show: {
						operation: ['sign'],
					},
				},
				description:
					'Whether to submit the signed envelope through the wallet credential Horizon URL after a successful within-policy sign. Must be a real boolean (or the text true/false). Uses the Horizon URL and network on the credential. Prefer Testnet until you intentionally switch to the Public network.',
			},
			{
				displayName: 'Transaction Hash',
				name: 'transactionHash',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						operation: ['submit'],
					},
				},
				description:
					'Optional. If set, must match the envelope hash or the lookup hash (inner hash for fee-bumps). Lookup uses the inner hash for fee-bumps.',
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const operation = this.getNodeParameter('operation', 0) as string;

		if (operation === 'sign') {
			return await executeSign.call(this, items);
		}
		if (operation === 'submit') {
			return await executeSubmit.call(this, items);
		}

		throw new NodeOperationError(
			this.getNode(),
			'Select Operation Sign or Submit (the "—" entry is not used; it only keeps Operation visible in the editor).',
		);
	}
}

/**
 * Strict parse for Submit to Horizon. String "false" must not submit (n8n Agent tools often
 * pass booleans as text; a non-empty string is truthy under `if (submit)`).
 */
export function parseSubmitToHorizonFlag(
	raw: unknown,
	node: INode,
	itemIndex: number,
): boolean {
	if (raw === true || raw === false) return raw;
	if (raw === undefined || raw === null) return false;
	if (typeof raw === 'string') {
		const t = raw.trim().toLowerCase();
		if (t === '' || t === 'false' || t === '0' || t === 'no') return false;
		if (t === 'true' || t === '1' || t === 'yes') return true;
		throw new NodeOperationError(
			node,
			`'Submit to Horizon' must be true or false (got ${JSON.stringify(raw)}).`,
			{ itemIndex },
		);
	}
	if (typeof raw === 'number') {
		if (raw === 0) return false;
		if (raw === 1) return true;
	}
	throw new NodeOperationError(
		node,
		`'Submit to Horizon' must be true or false (got ${typeof raw}).`,
		{ itemIndex },
	);
}

/** Append already-submitted hashes so Stop-mode throws do not hide paid items. */
function withAlreadySubmittedContext(message: string, paidHashes: string[]): string {
	if (paidHashes.length === 0) return message;
	const n = paidHashes.length;
	return `${message} ${n} earlier item(s) in this run were already submitted — hashes: ${paidHashes.join(', ')}. Do not rebuild or re-run those payments.`;
}

/** Hint when a refused item left a sequence hole for later envelopes in the same batch. */
function withSeqGapContext(message: string, refusedIndexes: number[]): string {
	if (refusedIndexes.length === 0) return message;
	return `${message} An earlier item was refused (0-based index ${refusedIndexes.join(', ')}); Build assigns consecutive sequences, so later envelopes can hit tx_bad_seq. Rebuild the remaining items after the refused one, then Sign again.`;
}

function unsettledSignSubmitMessage(
	kind: string,
	hash: string,
	lookup?: { found?: boolean; statusCode?: number; successful?: boolean },
): string {
	const lookupStatus = lookup?.statusCode != null ? ` HTTP ${lookup.statusCode}` : '';
	const detail = lookup?.found
		? `lookup successful=${String(lookup.successful)}`
		: lookup
			? `lookup not found yet${lookupStatus} (do not rebuild; Horizon may still be ingesting)`
			: 'no lookup';
	return `Signed successfully but submit did not settle (${kind}; ${detail}). Hash ${hash} may have been paid — do not rebuild; look up this hash on Horizon before retrying.`;
}

/**
 * Sign path: tool signal → incomplete-policy refuse → parse policy → pin Horizon network →
 * dry policy → SEP-29 → commit spend + Keypair.sign → optional submit.
 * Never emit secretKey. Amount caps accumulate across Sign executes in the same workflow
 * execution (flow context; Loop + Agent tool calls) and are debited only after a valid sign.
 * Submit failure after a valid sign still returns signedXdr (submit is not a spend gate).
 */
async function executeSign(
	this: IExecuteFunctions,
	items: INodeExecutionData[],
): Promise<INodeExecutionData[][]> {
	const asTool = isToolExecutionSignal(this);
	const wallet = (await this.getCredentials('stellarWalletApi')) as Record<string, unknown>;
	const fields = policyFieldsFromWalletCredential(wallet);
	const guarded = evaluatePolicyGuard({ fields, asTool });
	const secretKey = String(wallet.secretKey ?? '');
	const networkPassphraseEarly = String(wallet.networkPassphrase ?? '').trim();
	let walletPublicKeyForSpend: string | undefined;
	try {
		walletPublicKeyForSpend = publicKeyFromSecretSeed(secretKey);
	} catch {
		walletPublicKeyForSpend = undefined;
	}
	const flowContext = getExecutionFlowContext(this);
	const spendScopeKey = walletCredentialSpendScopeKey({
		node: this.getNode(),
		walletPublicKey: walletPublicKeyForSpend,
		networkPassphrase: networkPassphraseEarly,
	});
	const spentByAsset = loadExecutionSpend(flowContext, spendScopeKey);
	/** Sync local map from shared flow (parallel Sign branches may have committed). */
	const reloadSpend = (): void => {
		reloadExecutionSpend(flowContext, spendScopeKey, spentByAsset);
	};
	const persistSpend = (): void => {
		saveExecutionSpend(flowContext, spendScopeKey, spentByAsset);
	};
	/** Hashes settled on Horizon in this execute (Stop-mode context). */
	const paidHashes: string[] = [];
	/** 0-based indexes refused by policy/decode (sequence-gap context). */
	const refusedIndexes: number[] = [];

	const returnData: INodeExecutionData[] = [];

	const stopMessage = (message: string): string =>
		withAlreadySubmittedContext(message, paidHashes);

	for (let i = 0; i < items.length; i++) {
		if (guarded.refuse) {
			const why = guarded.why ?? WHY.incompletePolicy;
			refusedIndexes.push(i);
			if (this.continueOnFail()) {
				const failed = continueFailErrorJson(why, { refused: true, asTool });
				assertNoSecretLeak(failed as Record<string, unknown>, secretKey, this.getNode(), i);
				returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
				continue;
			}
			throw new NodeOperationError(this.getNode(), stopMessage(why), { itemIndex: i });
		}

		const parsedPolicy = parsePolicyFields(wallet);
		if (!parsedPolicy.ok) {
			const message = formatPolicyProblem(parsedPolicy.invalid);
			refusedIndexes.push(i);
			if (this.continueOnFail()) {
				const failed = continueFailErrorJson(message, { refused: true, asTool });
				assertNoSecretLeak(failed as Record<string, unknown>, secretKey, this.getNode(), i);
				returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
				continue;
			}
			throw new NodeOperationError(this.getNode(), stopMessage(message), { itemIndex: i });
		}

		const secretFormat = parseSecretKeyFormat(wallet.secretKey);
		if (!secretFormat.ok) {
			const message = formatPolicyProblem(secretFormat.invalid);
			refusedIndexes.push(i);
			if (this.continueOnFail()) {
				const failed = continueFailErrorJson(message, { refused: true, asTool });
				assertNoSecretLeak(failed as Record<string, unknown>, secretKey, this.getNode(), i);
				returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
				continue;
			}
			throw new NodeOperationError(this.getNode(), stopMessage(message), { itemIndex: i });
		}

		const transactionXdr = this.getNodeParameter('transactionXdr', i) as string;
		const submit = parseSubmitToHorizonFlag(
			this.getNodeParameter('submit', i, false),
			this.getNode(),
			i,
		);
		// Trim so trailing spaces do not pass pin then fail submit with tx_bad_auth.
		const networkPassphrase = String(wallet.networkPassphrase ?? '').trim();
		const horizonUrl = String(wallet.horizonUrl ?? '');
		const transport = new HorizonTransport({
			httpRequest: bridgeHttpRequest(async (opts) => await this.helpers.httpRequest(opts as never)),
			horizonUrl,
		});

		// Pin Horizon to the signing network before any signature is returned.
		try {
			await transport.assertNetworkPassphrase(networkPassphrase);
		} catch (error) {
			refusedIndexes.push(i);
			if (error instanceof HorizonTransportError) {
				if (this.continueOnFail()) {
					const failed = continueFailErrorJson(error.message, {
						refused: true,
						asTool,
						kind: error.kind,
						statusCode: error.statusCode,
					});
					assertNoSecretLeak(failed as Record<string, unknown>, secretKey, this.getNode(), i);
					returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
					continue;
				}
				throwHorizonNodeApiError(this.getNode(), error, i);
			}
			if (this.continueOnFail()) {
				const failed = continueFailErrorJson(
					error instanceof Error ? error.message : String(error),
					{ refused: true, asTool },
				);
				assertNoSecretLeak(failed as Record<string, unknown>, secretKey, this.getNode(), i);
				returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
				continue;
			}
			throw new NodeOperationError(
				this.getNode(),
				stopMessage(error instanceof Error ? error.message : String(error)),
				{ itemIndex: i },
			);
		}

		// Wallet G for dry source-guard (no Keypair.fromSecret; signing Keypair stays post-SEP-29).
		let walletPublicKey: string;
		try {
			walletPublicKey = publicKeyFromSecretSeed(secretKey);
		} catch {
			const message = formatPolicyProblem({
				field: POLICY_LABELS.secretKey,
				problem: 'is not a valid Stellar secret seed',
				fix: 'Enter a Stellar secret seed (56 characters starting with S) in the credential.',
			});
			refusedIndexes.push(i);
			if (this.continueOnFail()) {
				const failed = continueFailErrorJson(message, { refused: true, asTool });
				assertNoSecretLeak(failed as Record<string, unknown>, secretKey, this.getNode(), i);
				returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
				continue;
			}
			throw new NodeOperationError(this.getNode(), stopMessage(message), { itemIndex: i });
		}

		// 1–2: decode + policy dry (no spend mutation, Keypair.fromSecret not loaded).
		// Reload before dry so parallel branches see commits that landed during pin/await.
		reloadSpend();
		const dry = dryCheckWithinPolicy({
			unsignedXdr: transactionXdr,
			networkPassphrase,
			policy: parsedPolicy.policy,
			spentByAsset,
			walletPublicKey,
		});

		if (!dry.ok) {
			const message = dry.kind === 'policy' ? dry.violation.message : dry.message;
			const description = dry.kind === 'policy' ? dry.violation.description : undefined;
			refusedIndexes.push(i);
			if (this.continueOnFail()) {
				// Every unsigned item sets refused:true (including invalid_xdr), so IF on
				// refused does not treat decode failures as signed successes.
				const failed = continueFailErrorJson(message, {
					refused: true,
					asTool,
					kind: dry.kind,
					...(description ? { description } : {}),
				});
				assertNoSecretLeak(failed as Record<string, unknown>, secretKey, this.getNode(), i);
				returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
				continue;
			}
			throw new NodeOperationError(this.getNode(), stopMessage(message), {
				itemIndex: i,
				...(description ? { description } : {}),
			});
		}

		// 3: SEP-29 before Keypair load / sign / spend commit.
		// 404 ⇒ refuse (align with Build: payment destinations must exist; closes TOCTOU).
		try {
			await transport.assertMemoRequirements({
				destinations: dry.paymentDestinations,
				hasMemo: dry.hasMemo,
			});
		} catch (error) {
			refusedIndexes.push(i);
			if (error instanceof MemoRequiredError || error instanceof HorizonTransportError) {
				if (this.continueOnFail()) {
					const failed = continueFailErrorJson(error.message, {
						refused: true,
						asTool,
						kind: error.kind,
						statusCode: error.statusCode,
					});
					assertNoSecretLeak(failed as Record<string, unknown>, secretKey, this.getNode(), i);
					returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
					continue;
				}
				throwHorizonNodeApiError(this.getNode(), error, i);
			}
			if (this.continueOnFail()) {
				const failed = continueFailErrorJson(
					error instanceof Error ? error.message : String(error),
					{ refused: true, asTool },
				);
				assertNoSecretLeak(failed as Record<string, unknown>, secretKey, this.getNode(), i);
				returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
				continue;
			}
			throw new NodeOperationError(
				this.getNode(),
				stopMessage(error instanceof Error ? error.message : String(error)),
				{ itemIndex: i },
			);
		}

		// 4–5: reload spend (SEP-29 awaited) → re-check+commit+sign → persist immediately.
		// Sync reload+commit+save (no await) so parallel branches cannot both pass the same remainder.
		reloadSpend();
		const signed = commitAndSign({
			decoded: dry.decoded,
			policyTx: dry.policyTx,
			secretKey,
			policy: parsedPolicy.policy,
			spentByAsset,
		});

		if (!signed.ok) {
			const message =
				signed.kind === 'policy' ? signed.violation.message : signed.message;
			const description = signed.kind === 'policy' ? signed.violation.description : undefined;
			refusedIndexes.push(i);
			if (this.continueOnFail()) {
				const failed = continueFailErrorJson(message, {
					refused: true,
					asTool,
					kind: signed.kind,
					...(description ? { description } : {}),
				});
				assertNoSecretLeak(failed as Record<string, unknown>, secretKey, this.getNode(), i);
				returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
				continue;
			}
			throw new NodeOperationError(this.getNode(), stopMessage(message), {
				itemIndex: i,
				...(description ? { description } : {}),
			});
		}

		// Persist cupo to flow context only after a successful sign (Loop / Agent re-entry).
		persistSpend();

		const json: Record<string, unknown> = {
			signedXdr: signed.signedXdr,
			hash: signed.hash,
			publicKey: signed.publicKey,
			source: signed.source,
			fee: signed.fee,
			operationCount: signed.operationCount,
			networkPassphrase,
			refused: false,
			asTool,
			submitted: false,
		};

		if (submit) {
			let caught: unknown;
			let result: Awaited<ReturnType<HorizonTransport['submitAndResolve']>> | undefined;
			try {
				result = await transport.submitAndResolve(signed.signedXdr, {
					networkPassphrase,
					expectedHash: signed.hash,
					skipMemoRequiredCheck: true,
					skipNetworkPassphraseCheck: true,
				});
			} catch (error) {
				caught = error;
			}

			if (caught !== undefined) {
				// Valid sign already committed spend — always surface signedXdr with the submit error.
				const signedExtras = { signedXdr: signed.signedXdr, hash: signed.hash };
				const safeMeta = {
					...signedExtras,
					publicKey: signed.publicKey,
					source: signed.source,
					fee: signed.fee,
					operationCount: signed.operationCount,
					networkPassphrase,
					refused: false,
					asTool,
					submitted: false,
				};
				if (caught instanceof MemoRequiredError || caught instanceof HorizonTransportError) {
					const submitErrMsg = stopMessage(
						withSeqGapContext(caught.message, refusedIndexes),
					);
					if (this.continueOnFail()) {
						const failed = continueFailErrorJson(submitErrMsg, {
							...safeMeta,
							kind: caught.kind,
							statusCode: caught.statusCode,
						});
						assertNoSecretLeak(failed as Record<string, unknown>, secretKey, this.getNode(), i);
						returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
						continue;
					}
					throwSignedSubmitNodeApiError(
						this.getNode(),
						submitErrMsg,
						caught.kind,
						i,
						signedExtras,
						{
							kind: caught.kind,
							statusCode: caught.statusCode,
							body: caught.body,
						},
					);
				}
				if (this.continueOnFail()) {
					const errMessage = caught instanceof Error ? caught.message : String(caught);
					const failed = continueFailErrorJson(withSeqGapContext(errMessage, refusedIndexes), {
						...safeMeta,
					});
					assertNoSecretLeak(failed as Record<string, unknown>, secretKey, this.getNode(), i);
					returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
					continue;
				}
				throwSignedSubmitNodeApiError(
					this.getNode(),
					stopMessage(
						withSeqGapContext(
							caught instanceof Error ? caught.message : String(caught),
							refusedIndexes,
						),
					),
					'submit_failed_after_sign',
					i,
					signedExtras,
				);
			}

			if (result) {
				json.submit = result;
				if (!result.settled) {
					const kind = result.submit.kind;
					const uncertain = (UNCERTAIN_SUBMIT_KINDS as readonly string[]).includes(kind);
					let message = uncertain
						? unsettledSignSubmitMessage(kind, signed.hash, result.lookup)
						: `Signed successfully but submit did not settle (${kind}). Hash ${signed.hash}.`;
					if (kind === 'tx_bad_seq') {
						message = withSeqGapContext(message, refusedIndexes);
					}
					const signedExtras = { signedXdr: signed.signedXdr, hash: signed.hash };
					if (this.continueOnFail()) {
						const failed = continueFailErrorJson(message, {
							...signedExtras,
							publicKey: signed.publicKey,
							source: signed.source,
							fee: signed.fee,
							operationCount: signed.operationCount,
							networkPassphrase,
							refused: false,
							asTool,
							// Uncertain: not a plain false (payment may still land). Final fail: false.
							submitted: uncertain ? null : false,
							...(uncertain ? { outcomeUnknown: true } : {}),
							kind,
							submit: result,
						});
						assertNoSecretLeak(failed as Record<string, unknown>, secretKey, this.getNode(), i);
						returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
						continue;
					}
					throwSignedSubmitNodeApiError(
						this.getNode(),
						stopMessage(message),
						kind,
						i,
						signedExtras,
						{
							...result,
							submitted: uncertain ? null : false,
							...(uncertain ? { outcomeUnknown: true } : {}),
						},
					);
				}
				json.submitted = true;
				paidHashes.push(signed.hash);
			}
		}

		assertNoSecretLeak(json, secretKey, this.getNode(), i);
		returnData.push({
			json: json as INodeExecutionData['json'],
			pairedItem: { item: i },
		});
	}

	return [returnData];
}

/** Defense in depth: never ship the credential secret string in execution json. */
function executionJsonLeaksSecret(json: Record<string, unknown>, secretKey: string): boolean {
	if (!secretKey) return false;
	if (
		Object.prototype.hasOwnProperty.call(json, 'secretKey') ||
		Object.prototype.hasOwnProperty.call(json, 'seed')
	) {
		return true;
	}
	return JSON.stringify(json).includes(secretKey);
}

function assertNoSecretLeak(
	json: Record<string, unknown>,
	secretKey: string,
	node: INode,
	itemIndex: number,
): void {
	if (executionJsonLeaksSecret(json, secretKey)) {
		throw new NodeOperationError(
			node,
			'Refusing to return execution data that contains wallet secret material',
			{ itemIndex },
		);
	}
}

async function executeSubmit(
	this: IExecuteFunctions,
	items: INodeExecutionData[],
): Promise<INodeExecutionData[][]> {
	const returnData: INodeExecutionData[] = [];
	const credentials = await this.getCredentials('stellarApi');
	const horizonUrl = String(credentials.horizonUrl ?? '');
	const networkPassphrase = String(credentials.networkPassphrase ?? '').trim();

	const transport = new HorizonTransport({
		httpRequest: bridgeHttpRequest(async (opts) => await this.helpers.httpRequest(opts as never)),
		horizonUrl,
	});

	for (let i = 0; i < items.length; i++) {
		const transactionXdr = this.getNodeParameter('transactionXdr', i) as string;
		const transactionHash = this.getNodeParameter('transactionHash', i) as string;

		let caught: unknown;
		let result: Awaited<ReturnType<HorizonTransport['submitAndResolve']>> | undefined;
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
						json: continueFailErrorJson(caught.message, {
							kind: caught.kind,
							statusCode: caught.statusCode,
						}) as INodeExecutionData['json'],
						pairedItem: { item: i },
					});
					continue;
				}
				throwHorizonNodeApiError(this.getNode(), caught, i);
			}
			if (this.continueOnFail()) {
				const message = caught instanceof Error ? caught.message : String(caught);
				returnData.push({
					json: continueFailErrorJson(message) as INodeExecutionData['json'],
					pairedItem: { item: i },
				});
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
