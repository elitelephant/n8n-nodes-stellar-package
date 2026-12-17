import type {
	IExecuteFunctions,
	INode,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import {
	boundResponseBodies,
	formatResultCodes,
	HorizonTransport,
	HorizonTransportError,
	MemoRequiredError,
	MIN_REMAINING_SUBMIT_SECONDS,
	UNCERTAIN_SUBMIT_KINDS,
	type LookupByHashResult,
	type SubmitOutcome,
} from '../../transport';
import { hideSecretsInItem, scrubErrorInPlace, scrubJsonValue } from '../../transport/redact';
import { continueFailErrorJson } from '../helpers/continueFailError';
import { bridgeHttpRequest } from '../helpers/httpRequestBridge';
import {
	throwHorizonNodeApiError,
	throwSignedSubmitNodeApiError,
} from '../helpers/nodeApiError';
import { preLoopFailure } from '../helpers/preLoopFailure';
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
	openExecutionSpend,
	SEPARATE_BUDGET_NOTE,
	spendAdded,
	spendWithoutDebit,
	type ExecutionSpend,
	type SpendHost,
} from './executionSpend';
import {
	commitAndSign,
	dryCheckWithinPolicy,
	envelopeSequenceSource,
	publicKeyFromSecretSeed,
	unsignedEnvelopeHash,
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
 * Stellar Signer: Sign within wallet policy (bundled `/base`) and optional submit, with the
 * wallet credential only; Submit of already-signed XDR with the Stellar API credential only.
 * usableAsTool for the community scanner.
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
			'Stellar Signer. Sign signs a transaction within wallet policy and submits it only if its Submit to Horizon switch is on. Sign and Submit signs and pays. Submit sends an already signed transaction.',
		defaults: {
			name: 'Stellar Signer',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		// One credential per operation: the wallet for Sign and Sign and Submit, the Stellar API
		// credential for Submit. The condition reads Operation through the root path
		// '/operation', never through a key named 'operation': n8n's editor takes a property
		// whose option values all appear under its own name in credential display options for
		// an authentication selector, hides it and lets the picked credential rewrite it.
		credentials: [
			{
				name: 'stellarWalletApi',
				required: true,
				displayOptions: {
					show: {
						'/operation': ['sign', 'signAndSubmit'],
					},
				},
			},
			{
				name: 'stellarApi',
				required: true,
				displayOptions: {
					show: {
						'/operation': ['submit'],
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
						action: 'Sign within wallet policy and submit to horizon only if the submit switch is on',
						description:
							'Requires Maximum Amounts, Allowed Destinations, and a positive Maximum Fee. Checks policy and SEP-29 memo rules, then signs within those limits. Does not submit to Horizon unless the Submit to Horizon toggle is enabled (default off — Sign alone does not pay).',
					},
					{
						name: 'Sign and Submit',
						value: 'signAndSubmit',
						action: 'Sign within wallet policy and submit to horizon',
						description:
							'Same policy checks as Sign, then always submits the signed envelope to Horizon through the wallet credential. Use this when the tool must pay.',
					},
					{
						name: 'Submit',
						value: 'submit',
						action: 'Submit an already signed transaction to horizon',
						description:
							'Submit an already-signed envelope via Horizon (no wallet secret). Does not sign.',
					},
					// Three real ops; community scanner gets `action` on each. No placeholder option.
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
						operation: ['sign', 'signAndSubmit'],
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
					'Whether to submit the signed envelope through the wallet credential Horizon URL after a successful within-policy sign. Must be a real boolean (or the text true/false). Prefer Operation "Sign and Submit" for Agent tools that must pay. Uses the Horizon URL and network on the credential. Prefer Testnet until you intentionally switch to the Public network.',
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
		// One exit for thrown errors: n8n saves, logs and hands to a model whatever leaves here.
		let output: INodeExecutionData[][] | undefined;
		let caught: unknown;
		try {
			output = await executeOperation.call(this);
		} catch (error) {
			caught = error;
		}
		if (caught !== undefined) throw scrubErrorInPlace(caught);
		return output ?? [[]];
	}
}

/**
 * Exit for a failure before the per-item loop (Operation guard, credential load). Under
 * Continue On Fail every input item gets an error item (unsigned, not submitted); in Stop
 * mode the same error is thrown. See `preLoopFailure`.
 */
function signerPreLoopFailure(
	this: IExecuteFunctions,
	items: INodeExecutionData[],
	error: unknown,
	secretKey?: string,
): INodeExecutionData[][] {
	return preLoopFailure(this, items, error, {
		secretKey,
		details: { refused: true, asTool: isToolExecutionSignal(this) },
	});
}

async function executeOperation(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
	const items = this.getInputData();
	let operation: string;
	try {
		operation = this.getNodeParameter('operation', 0) as string;
		if (operation !== 'sign' && operation !== 'signAndSubmit' && operation !== 'submit') {
			throw new NodeOperationError(
				this.getNode(),
				'Select Operation Sign, Sign and Submit, or Submit.',
			);
		}
	} catch (error) {
		return signerPreLoopFailure.call(this, items, error);
	}

	if (operation === 'sign') {
		return await executeSign.call(this, items, { forceSubmit: false });
	}
	if (operation === 'signAndSubmit') {
		return await executeSign.call(this, items, { forceSubmit: true });
	}
	return await executeSubmit.call(this, items);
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
			"'Submit to Horizon' must be true or false (the value is not repeated).",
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

const ALREADY_SUBMITTED = 'earlier item(s) in this run were already submitted';

/** Append already-submitted hashes so Stop-mode throws do not hide paid items (once). */
function withAlreadySubmittedContext(message: string, paidHashes: string[]): string {
	if (paidHashes.length === 0 || message.includes(ALREADY_SUBMITTED)) return message;
	const n = paidHashes.length;
	// Upstream texts such as "Service Unavailable" carry no full stop of their own.
	const lead = /[.!?]\s*$/.test(message) ? message.trimEnd() : `${message.trimEnd()}.`;
	return `${lead} ${n} ${ALREADY_SUBMITTED} — hashes: ${paidHashes.join(', ')}. Do not rebuild or re-run those payments.`;
}

/**
 * Text for the later items of a batch after an item that would submit ended
 * without using its sequence number (refused, rejected and not on the ledger,
 * answered 429/403/415, tx_bad_seq, tx_too_late, or an error before its submit).
 */
function batchAbortMessage(firstUnpaidIndex: number): string {
	return `Batch aborted: the item at 0-based index ${firstUnpaidIndex} was not paid and did not use its sequence number, so the later envelopes of this batch can no longer be applied. This item was not signed or submitted, and nothing was paid for it. The first unpaid item is 0-based index ${firstUnpaidIndex}: rebuild the items from that index on, then sign again.`;
}

/** Submit: the same rule, for later envelopes from the same source account only. */
function submitBatchAbortMessage(firstUnpaidIndex: number): string {
	return `Batch aborted for this source account: the envelope at 0-based index ${firstUnpaidIndex} from the same account was not paid and did not use its sequence number, so this later envelope from that account can no longer be applied. It was not submitted, and nothing was paid for it. The first unpaid envelope of that account is 0-based index ${firstUnpaidIndex}: rebuild its envelopes from that index on, then sign and submit again.`;
}

/**
 * Add the hashes already paid in this run to an error that stops the run, keeping
 * its class (NodeApiError or NodeOperationError), its body and its item index.
 * Any other error (for example an expression error) becomes a NodeOperationError.
 */
function stopErrorWithPaidHashes(
	node: INode,
	error: unknown,
	itemIndex: number,
	paidHashes: string[],
): Error {
	if (error instanceof NodeApiError || error instanceof NodeOperationError) {
		error.message = withAlreadySubmittedContext(error.message, paidHashes);
		if (error.context.itemIndex === undefined) error.context.itemIndex = itemIndex;
		return error;
	}
	const message = withAlreadySubmittedContext(
		error instanceof Error ? error.message : String(error),
		paidHashes,
	);
	return new NodeOperationError(node, error instanceof Error ? error : message, {
		itemIndex,
		message,
	});
}

/** Hint when a refused item left a sequence hole for later envelopes in the same batch. */
function withSeqGapContext(message: string, refusedIndexes: number[]): string {
	if (refusedIndexes.length === 0) return message;
	return `${message} An earlier item was refused (0-based index ${refusedIndexes.join(', ')}); Build assigns consecutive sequences, so later envelopes are invalid for submit. This envelope was not paid. Rebuild only the remaining items after the refused one, then Sign again. Do not rebuild already-submitted hashes.`;
}

/** Definitive Horizon reject (not uncertain) — include result codes + hash. */
function rejectedSignSubmitMessage(
	kind: string,
	hash: string,
	body: unknown,
): string {
	const codes = formatResultCodes(body);
	const reason = codes || kind;
	return `Signed successfully but Horizon rejected the submit (${reason}). Hash ${hash}. Nothing was paid for this envelope.`;
}

function unsettledSignSubmitMessage(
	submit: SubmitOutcome,
	hash: string,
	lookup?: LookupByHashResult,
): string {
	const kind = submit.kind;
	// tx_bad_seq / tx_too_late after lookup miss are not "may have been paid" for this envelope.
	if (kind === 'tx_bad_seq' || kind === 'tx_too_late') {
		return `Signed successfully but Horizon rejected the submit (${kind}). Hash ${hash}. Nothing was paid for this envelope.`;
	}
	return uncertainSubmitMessage('Signed successfully but submit', submit, hash, lookup);
}

/**
 * Text for an uncertain submit that the lookup did not settle. It always says the
 * payment may have been paid, names the hash, and says "do not rebuild" only with
 * its condition. After a timeout or a dropped connection with no record found, it
 * also names the same-sequence case (two runs that used the same sequence number:
 * the losing one never lands). For the kind `unknown` it repeats why the answer was
 * not taken as a result (for example HTTP 200 without a transaction record).
 */
function uncertainSubmitMessage(
	lead: string,
	submit: SubmitOutcome,
	hash: string,
	lookup?: LookupByHashResult,
): string {
	const kind = submit.kind;
	const lookupStatus = lookup?.statusCode != null ? ` HTTP ${lookup.statusCode}` : '';
	const detail = lookup?.found
		? 'lookup found a record that does not say successful'
		: lookup
			? `lookup not found yet${lookupStatus}`
			: 'no lookup';
	const why = kind === 'unknown' && submit.message ? `: ${submit.message}` : '';
	const sameSequence =
		(kind === 'timeout' || kind === 'network_error') && lookup !== undefined && !lookup.found
			? ' It may also never land: another transaction from this account may have used the same sequence number (for example two runs started together).'
			: '';
	return `${lead} did not settle (${kind}${why}; ${detail}). Hash ${hash} may have been paid: Horizon may still be ingesting it.${sameSequence} Do not rebuild until a lookup of this hash on Horizon shows it is not on the ledger after the envelope's time limit has passed.`;
}

/**
 * Definitive text when the ledger lookup found this transaction as failed: the
 * payment did not happen; the fee was charged and the sequence number was used.
 */
function failedOnLedgerMessage(
	lead: string,
	hash: string,
	lookup?: LookupByHashResult,
	submitBody?: unknown,
): string {
	const fee = lookup?.transaction?.fee_charged;
	const feeText =
		fee !== undefined && fee !== null && String(fee).trim() !== ''
			? ` (fee_charged ${String(fee)} stroops)`
			: '';
	// A reject found on the ledger keeps Horizon's result codes (for example op_underfunded).
	const codes = submitBody !== undefined ? formatResultCodes(submitBody) : '';
	const codesText = codes ? ` (${codes})` : '';
	return `${lead}: hash ${hash} is on the ledger as failed${codesText}. The payment did not happen; only the network fee was charged${feeText} and this envelope's sequence number is used.`;
}

function remainingSubmitWindowSeconds(maxTimeRaw: string | number | undefined | null): number | undefined {
	if (maxTimeRaw == null || maxTimeRaw === '') return undefined;
	try {
		const maxTime = typeof maxTimeRaw === 'bigint' ? maxTimeRaw : BigInt(String(maxTimeRaw));
		if (maxTime <= 0n) return undefined;
		const now = BigInt(Math.floor(Date.now() / 1000));
		return Number(maxTime - now);
	} catch {
		return undefined;
	}
}

/**
 * Sign path: tool signal → incomplete-policy refuse → parse policy → pin Horizon network →
 * dry policy → SEP-29 → commit spend + Keypair.sign → optional submit.
 * Never emit secretKey. Amount caps accumulate per wallet per top-level run (Loop turns,
 * Agent tool calls and called sub-workflows share it; see executionSpend.ts) and are
 * debited only after a valid sign.
 * Submit failure after a valid sign still returns signedXdr (submit is not a spend gate).
 */
async function executeSign(
	this: IExecuteFunctions,
	items: INodeExecutionData[],
	opts: { forceSubmit: boolean },
): Promise<INodeExecutionData[][]> {
	const known: { secretKey?: string } = {};
	let setup: SignSetup;
	try {
		setup = await prepareSign.call(this, opts, known);
	} catch (error) {
		return signerPreLoopFailure.call(this, items, error, known.secretKey);
	}
	return await runSign.call(this, items, opts, setup);
}

type SignSetup = {
	asTool: boolean;
	wallet: Record<string, unknown>;
	guarded: ReturnType<typeof evaluatePolicyGuard>;
	secretKey: string;
	spentByAsset: Map<string, bigint>;
	reloadSpend: () => void;
	persistSpend: () => void;
	/** False when sub-workflows cannot share the budget on this host (refusals say so). */
	budgetShared: boolean;
	debitedFor: ExecutionSpend['debitedFor'];
	recordDebit: ExecutionSpend['recordDebit'];
};

/**
 * Everything Sign needs before its per-item loop: the wallet credential, the policy
 * guard and the execution spend. A throw here is handled by the caller (a failure
 * before the loop); `known` receives the wallet secret as soon as it is loaded so the
 * error items can be scrubbed of it.
 */
async function prepareSign(
	this: IExecuteFunctions,
	opts: { forceSubmit: boolean },
	known: { secretKey?: string },
): Promise<SignSetup> {
	const asTool = isToolExecutionSignal(this);
	// Sign, Sign with Submit to Horizon and Sign and Submit use the wallet credential only:
	// its secret signs, its Horizon URL and network passphrase pin and submit.
	const wallet = (await requireSignerCredential.call(
		this,
		'stellarWalletApi',
		opts.forceSubmit
			? 'Sign and Submit requires a Stellar Wallet API credential.'
			: 'Sign within wallet policy requires a Stellar Wallet API credential.',
	)) as Record<string, unknown>;
	const fields = policyFieldsFromWalletCredential(wallet);
	const guarded = evaluatePolicyGuard({ fields, asTool });
	const secretKey = String(wallet.secretKey ?? '');
	known.secretKey = secretKey;
	const networkPassphraseEarly = String(wallet.networkPassphrase ?? '').trim();
	let walletPublicKeyForSpend: string | undefined;
	try {
		walletPublicKeyForSpend = publicKeyFromSecretSeed(secretKey);
	} catch {
		walletPublicKeyForSpend = undefined;
	}
	// One budget per wallet per top-level run: the run's own executions and the
	// sub-workflows it calls share it (see executionSpend.ts).
	const spend = openExecutionSpend(this as unknown as SpendHost, {
		node: this.getNode(),
		walletPublicKey: walletPublicKeyForSpend,
		networkPassphrase: networkPassphraseEarly,
	});
	return {
		asTool,
		wallet,
		guarded,
		secretKey,
		spentByAsset: spend.spentByAsset,
		reloadSpend: spend.reload,
		persistSpend: spend.persist,
		budgetShared: spend.sharedWithCallers,
		debitedFor: spend.debitedFor,
		recordDebit: spend.recordDebit,
	};
}

/** What the loop-level catch needs to know about the item that failed. */
type SignTurn = {
	/** This item would submit (Sign and Submit, or the toggle on). */
	willSubmit: boolean;
	/** Set just before the submit call: from then on the POST may have been sent. */
	postAttempted: boolean;
	/** The success item once its payment is on the ledger (submitted and settled). */
	paid?: Record<string, unknown>;
};

async function runSign(
	this: IExecuteFunctions,
	items: INodeExecutionData[],
	opts: { forceSubmit: boolean },
	setup: SignSetup,
): Promise<INodeExecutionData[][]> {
	const {
		asTool,
		wallet,
		guarded,
		secretKey,
		spentByAsset,
		reloadSpend,
		persistSpend,
		budgetShared,
		debitedFor,
		recordDebit,
	} = setup;
	/** Amount refusals say when sub-workflows cannot share the budget on this host. */
	const scopeNote = (violation: { description: string; amountCap?: true }): string =>
		violation.amountCap && !budgetShared
			? `${violation.description} ${SEPARATE_BUDGET_NOTE}`
			: violation.description;
	/** Hashes settled on Horizon in this execute (Stop-mode context). */
	const paidHashes: string[] = [];
	/** 0-based indexes refused by policy/decode (sequence-gap context). */
	const refusedIndexes: number[] = [];
	/**
	 * After an item that would submit ends without using its sequence number, later
	 * pre-built envelopes are invalid: abort them without sign/submit.
	 */
	let abortRestMessage: string | undefined;
	/** Some item of this batch would submit (decides the abort when an item's own toggle is unreadable). */
	let submitIntentSeen = false;

	const returnData: INodeExecutionData[] = [];

	const markAbortRestAfterRefuse = (refusedIndex: number, willSubmit: boolean): void => {
		if (!willSubmit || abortRestMessage) return;
		if (refusedIndex >= items.length - 1) return;
		abortRestMessage = batchAbortMessage(refusedIndex);
	};

	/** Continue On Fail: one error item for this input item. */
	const pushRefused = (i: number, message: string, extra: Record<string, unknown> = {}): void => {
		const failed = continueFailErrorJson(message, { refused: true, asTool, ...extra });
		hideSecretsInItem(failed as Record<string, unknown>, secretKey);
		returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
	};

	/**
	 * One item. Under Continue On Fail every expected failure becomes an error item
	 * here; in Stop mode it is thrown. Anything thrown reaches the loop-level catch,
	 * which adds the paid hashes (Stop) or makes an error item (Continue).
	 */
	const signItem = async (i: number, turn: SignTurn): Promise<void> => {
		// Until this item's own toggle is read, its intent is unknown: fail closed
		// when the batch already submits.
		turn.willSubmit = opts.forceSubmit || submitIntentSeen;
		const willSubmit = opts.forceSubmit
			? true
			: parseSubmitToHorizonFlag(this.getNodeParameter('submit', i, false), this.getNode(), i);
		turn.willSubmit = willSubmit;
		if (willSubmit) submitIntentSeen = true;

		if (guarded.refuse) {
			const why = guarded.why ?? WHY.incompletePolicy;
			refusedIndexes.push(i);
			markAbortRestAfterRefuse(i, willSubmit);
			if (this.continueOnFail()) return pushRefused(i, why);
			throw new NodeOperationError(this.getNode(), why, { itemIndex: i });
		}

		const parsedPolicy = parsePolicyFields(wallet);
		if (!parsedPolicy.ok) {
			const message = formatPolicyProblem(parsedPolicy.invalid);
			refusedIndexes.push(i);
			markAbortRestAfterRefuse(i, willSubmit);
			if (this.continueOnFail()) return pushRefused(i, message);
			throw new NodeOperationError(this.getNode(), message, { itemIndex: i });
		}

		const secretFormat = parseSecretKeyFormat(wallet.secretKey);
		if (!secretFormat.ok) {
			const message = formatPolicyProblem(secretFormat.invalid);
			refusedIndexes.push(i);
			markAbortRestAfterRefuse(i, willSubmit);
			if (this.continueOnFail()) return pushRefused(i, message);
			throw new NodeOperationError(this.getNode(), message, { itemIndex: i });
		}

		const transactionXdr = this.getNodeParameter('transactionXdr', i) as string;
		const submit = willSubmit;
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
			markAbortRestAfterRefuse(i, willSubmit);
			if (error instanceof HorizonTransportError) {
				if (this.continueOnFail()) {
					return pushRefused(i, error.message, {
						kind: error.kind,
						statusCode: error.statusCode,
					});
				}
				throwHorizonNodeApiError(this.getNode(), error, i);
			}
			if (this.continueOnFail()) {
				return pushRefused(i, error instanceof Error ? error.message : String(error));
			}
			throw new NodeOperationError(
				this.getNode(),
				error instanceof Error ? error.message : String(error),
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
			markAbortRestAfterRefuse(i, willSubmit);
			if (this.continueOnFail()) return pushRefused(i, message);
			throw new NodeOperationError(this.getNode(), message, { itemIndex: i });
		}

		// One envelope can be paid at most once. A second Sign of the same envelope
		// in this run (Retry On Fail, an Agent calling again) is checked without its
		// earlier debit and is not debited again.
		const envelopeHash = unsignedEnvelopeHash(transactionXdr, networkPassphrase);

		// 1–2: decode + policy dry (no spend mutation, Keypair.fromSecret not loaded).
		// Reload before dry so parallel branches see commits that landed during pin/await.
		reloadSpend();
		const earlierDebit = envelopeHash !== undefined ? debitedFor(envelopeHash) : undefined;
		const dry = dryCheckWithinPolicy({
			unsignedXdr: transactionXdr,
			networkPassphrase,
			policy: parsedPolicy.policy,
			spentByAsset: earlierDebit ? spendWithoutDebit(spentByAsset, earlierDebit) : spentByAsset,
			walletPublicKey,
		});

		if (!dry.ok) {
			const message = dry.kind === 'policy' ? dry.violation.message : dry.message;
			const description = dry.kind === 'policy' ? scopeNote(dry.violation) : undefined;
			refusedIndexes.push(i);
			markAbortRestAfterRefuse(i, willSubmit);
			if (this.continueOnFail()) {
				// Every unsigned item sets refused:true (including invalid_xdr), so IF on
				// refused does not treat decode failures as signed successes.
				return pushRefused(i, message, {
					kind: dry.kind,
					...(description ? { description } : {}),
				});
			}
			throw new NodeOperationError(this.getNode(), message, {
				itemIndex: i,
				...(description ? { description } : {}),
			});
		}

		// Before spend/sign+submit: refuse when the remaining time window is too small (finding 27).
		if (submit) {
			const remaining = remainingSubmitWindowSeconds(dry.policyTx.timeBounds?.maxTime);
			if (remaining !== undefined && remaining < MIN_REMAINING_SUBMIT_SECONDS) {
				const message = `Remaining time window is ${remaining}s (need at least ${MIN_REMAINING_SUBMIT_SECONDS}s before submit). Rebuild with a higher Time Limit or fewer items — refusing before sign/submit so the batch does not expire mid-run.`;
				refusedIndexes.push(i);
				markAbortRestAfterRefuse(i, true);
				if (this.continueOnFail()) {
					return pushRefused(i, message, { kind: 'time_window_too_small', submitted: false });
				}
				throw new NodeOperationError(this.getNode(), message, { itemIndex: i });
			}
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
			markAbortRestAfterRefuse(i, willSubmit);
			if (error instanceof MemoRequiredError || error instanceof HorizonTransportError) {
				if (this.continueOnFail()) {
					return pushRefused(i, error.message, {
						kind: error.kind,
						statusCode: error.statusCode,
					});
				}
				throwHorizonNodeApiError(this.getNode(), error, i);
			}
			if (this.continueOnFail()) {
				return pushRefused(i, error instanceof Error ? error.message : String(error));
			}
			throw new NodeOperationError(
				this.getNode(),
				error instanceof Error ? error.message : String(error),
				{ itemIndex: i },
			);
		}

		// 4–5: reload spend (SEP-29 awaited) → re-check+commit+sign → persist immediately.
		// Sync reload+commit+save (no await) so parallel branches cannot both pass the same remainder.
		reloadSpend();
		const debitAtCommit = envelopeHash !== undefined ? debitedFor(envelopeHash) : undefined;
		const spentBefore = new Map(spentByAsset);
		const signed = commitAndSign({
			decoded: dry.decoded,
			policyTx: dry.policyTx,
			secretKey,
			policy: parsedPolicy.policy,
			// Same envelope again: check without its earlier debit, commit to a copy only.
			spentByAsset: debitAtCommit ? spendWithoutDebit(spentByAsset, debitAtCommit) : spentByAsset,
		});

		if (!signed.ok) {
			const message =
				signed.kind === 'policy' ? signed.violation.message : signed.message;
			const description = signed.kind === 'policy' ? scopeNote(signed.violation) : undefined;
			refusedIndexes.push(i);
			markAbortRestAfterRefuse(i, willSubmit);
			if (this.continueOnFail()) {
				return pushRefused(i, message, {
					kind: signed.kind,
					...(description ? { description } : {}),
				});
			}
			throw new NodeOperationError(this.getNode(), message, {
				itemIndex: i,
				...(description ? { description } : {}),
			});
		}

		// Persist budget only after a successful sign (Loop / Agent re-entry); a
		// second Sign of an envelope already debited in this run debits nothing.
		if (debitAtCommit === undefined) {
			persistSpend();
			if (envelopeHash !== undefined) {
				recordDebit(envelopeHash, spendAdded(spentBefore, spentByAsset));
			}
		}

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
			turn.postAttempted = true;
			try {
				result = await transport.submitAndResolve(signed.signedXdr, {
					networkPassphrase,
					expectedHash: signed.hash,
					skipMemoRequiredCheck: true,
					skipNetworkPassphraseCheck: true,
					// A definitive reject is looked up once: on the ledger as failed means
					// its sequence number was used and the batch can go on.
					lookupAfterReject: true,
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
					const submitErrMsg = withAlreadySubmittedContext(
						withSeqGapContext(caught.message, refusedIndexes),
						paidHashes,
					);
					if (this.continueOnFail()) {
						const failed = continueFailErrorJson(submitErrMsg, {
							...safeMeta,
							kind: caught.kind,
							statusCode: caught.statusCode,
						});
						hideSecretsInItem(failed as Record<string, unknown>, secretKey);
						returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
						return;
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
					hideSecretsInItem(failed as Record<string, unknown>, secretKey);
					returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
					return;
				}
				throwSignedSubmitNodeApiError(
					this.getNode(),
					withSeqGapContext(
						caught instanceof Error ? caught.message : String(caught),
						refusedIndexes,
					),
					'submit_failed_after_sign',
					i,
					signedExtras,
				);
			}

			if (result) {
				json.submit = boundResponseBodies(result) as typeof json.submit;
				// Fail-closed duplicate: hash already on ledger — not a fresh payment (finding 26).
				if (result.alreadyOnLedger) {
					const message = withAlreadySubmittedContext(
						`Hash ${signed.hash} is already on ledger (duplicate submit; not a new payment). Do not treat this as a second success.`,
						paidHashes,
					);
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
							submitted: false,
							alreadyOnLedger: true,
							kind: 'duplicate',
							submit: result,
						});
						hideSecretsInItem(failed as Record<string, unknown>, secretKey);
						returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
						return;
					}
					throwSignedSubmitNodeApiError(
						this.getNode(),
						message,
						'duplicate',
						i,
						signedExtras,
						{ ...result, submitted: false, alreadyOnLedger: true },
					);
				}
				if (!result.settled) {
					const kind = result.submit.kind;
					const uncertain = (UNCERTAIN_SUBMIT_KINDS as readonly string[]).includes(kind);
					const failedOnLedger = result.failedOnLedger === true;
					// Definitive rejects (incl. underfunded): show result_codes + hash (finding 21).
					// Found failed on the ledger: definitive, nothing paid.
					// Uncertain kinds keep may-have-been-paid — except tx_bad_seq / tx_too_late.
					let message: string;
					if (failedOnLedger) {
						message = failedOnLedgerMessage(
							'Signed successfully, but',
							signed.hash,
							result.lookup,
							result.submit.body,
						);
					} else if (kind === 'transaction_failed' || kind === 'transaction_malformed') {
						message = rejectedSignSubmitMessage(kind, signed.hash, result.submit.body);
					} else if (uncertain) {
						message = unsettledSignSubmitMessage(result.submit, signed.hash, result.lookup);
					} else {
						message = rejectedSignSubmitMessage(kind, signed.hash, result.submit.body);
					}
					if (kind === 'tx_bad_seq') {
						message = withSeqGapContext(message, refusedIndexes);
					}
					// For uncertain outcomes that are NOT "may have been paid", treat submitted as false.
					const outcomeUnknown =
						!failedOnLedger && uncertain && kind !== 'tx_bad_seq' && kind !== 'tx_too_late';
					// The outcome decides the abort, not a list of kinds: unless the envelope
					// is on the ledger as failed (sequence used) or may have been paid, its
					// sequence number is unused and the later envelopes cannot be applied.
					if (!failedOnLedger && !outcomeUnknown) {
						refusedIndexes.push(i);
						markAbortRestAfterRefuse(i, true);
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
							// Uncertain (timeout etc.): not a plain false (payment may still land).
							submitted: outcomeUnknown ? null : false,
							...(outcomeUnknown ? { outcomeUnknown: true } : {}),
							...(failedOnLedger ? { failedOnLedger: true } : {}),
							kind,
							submit: result,
						});
						hideSecretsInItem(failed as Record<string, unknown>, secretKey);
						returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
						return;
					}
					throwSignedSubmitNodeApiError(
						this.getNode(),
						message,
						kind,
						i,
						signedExtras,
						{
							...result,
							submitted: outcomeUnknown ? null : false,
							...(outcomeUnknown ? { outcomeUnknown: true } : {}),
						},
					);
				}
				json.submitted = true;
				paidHashes.push(signed.hash);
				turn.paid = json;
			}
		}

		hideSecretsInItem(json, secretKey);
		returnData.push({
			json: json as INodeExecutionData['json'],
			pairedItem: { item: i },
		});
	};

	/**
	 * The loop-level catch: every error that leaves one item comes here.
	 * - The item is already paid: Continue returns its scrubbed success item; Stop
	 *   rethrows with its hash among the paid hashes.
	 * - The item would submit and its POST was not attempted: its sequence number
	 *   is unused, so the later items are aborted (named from this index).
	 * - Stop rethrows with the paid hashes and "do not re-run"; Continue returns one
	 *   error item (refused when nothing was submitted).
	 */
	const itemFailure = (i: number, turn: SignTurn, error: unknown): void => {
		if (turn.paid !== undefined) {
			if (this.continueOnFail()) {
				hideSecretsInItem(turn.paid, secretKey);
				returnData.push({ json: turn.paid as INodeExecutionData['json'], pairedItem: { item: i } });
				return;
			}
			throw stopErrorWithPaidHashes(this.getNode(), error, i, paidHashes);
		}
		if (turn.willSubmit && !turn.postAttempted) {
			refusedIndexes.push(i);
			markAbortRestAfterRefuse(i, true);
		}
		if (this.continueOnFail()) {
			const message = error instanceof Error ? error.message : String(error);
			if (turn.postAttempted) {
				const failed = continueFailErrorJson(message, { refused: false, asTool });
				hideSecretsInItem(failed as Record<string, unknown>, secretKey);
				returnData.push({ json: failed as INodeExecutionData['json'], pairedItem: { item: i } });
				return;
			}
			return pushRefused(i, message, { submitted: false });
		}
		throw stopErrorWithPaidHashes(this.getNode(), error, i, paidHashes);
	};

	for (let i = 0; i < items.length; i++) {
		if (abortRestMessage) {
			const message = withAlreadySubmittedContext(abortRestMessage, paidHashes);
			if (this.continueOnFail()) {
				pushRefused(i, message, { kind: 'batch_aborted_seq_gap', submitted: false });
				continue;
			}
			throw new NodeOperationError(this.getNode(), message, { itemIndex: i });
		}
		const turn: SignTurn = { willSubmit: opts.forceSubmit, postAttempted: false };
		try {
			await signItem(i, turn);
		} catch (error) {
			itemFailure(i, turn, error);
		}
	}

	return [returnData];
}

/**
 * Load the one credential this operation uses, with an error that names its type when it is
 * missing or cannot be loaded.
 */
async function requireSignerCredential(
	this: IExecuteFunctions,
	name: 'stellarApi' | 'stellarWalletApi',
	purpose: string,
): Promise<Record<string, unknown>> {
	try {
		return (await this.getCredentials(name)) as Record<string, unknown>;
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		const hint =
			name === 'stellarWalletApi'
				? 'Select a Stellar Wallet API credential (secret + policy + Horizon).'
				: 'Select a Stellar API credential (Horizon URL + network passphrase; no secret).';
		throw new NodeOperationError(this.getNode(), `${purpose} ${hint}`, {
			description: detail,
		});
	}
}

async function executeSubmit(
	this: IExecuteFunctions,
	items: INodeExecutionData[],
): Promise<INodeExecutionData[][]> {
	const returnData: INodeExecutionData[] = [];
	let transport: HorizonTransport;
	let networkPassphrase: string;
	try {
		const credentials = await requireSignerCredential.call(
			this,
			'stellarApi',
			'Submit requires a Stellar API credential (Horizon URL + network passphrase; no wallet secret).',
		);
		const horizonUrl = String(credentials.horizonUrl ?? '');
		networkPassphrase = String(credentials.networkPassphrase ?? '').trim();
		transport = new HorizonTransport({
			httpRequest: bridgeHttpRequest(
				async (opts) => await this.helpers.httpRequest(opts as never),
			),
			horizonUrl,
		});
	} catch (error) {
		return signerPreLoopFailure.call(this, items, error);
	}

	/** Hashes settled on Horizon in this execute (Stop-mode context). */
	const paidHashes: string[] = [];
	/**
	 * Source account → index of its envelope that ended without using its sequence
	 * number: later envelopes from that account are not sent.
	 */
	const abortedSources = new Map<string, number>();

	const submitItem = async (i: number): Promise<void> => {
		let caught: unknown;
		let result: Awaited<ReturnType<HorizonTransport['submitAndResolve']>> | undefined;
		let source: string | undefined;
		let abortedBy: number | undefined;
		try {
			const transactionXdr = this.getNodeParameter('transactionXdr', i) as string;
			const transactionHash = this.getNodeParameter('transactionHash', i) as string;
			source = envelopeSequenceSource(transactionXdr, networkPassphrase);
			abortedBy = source !== undefined ? abortedSources.get(source) : undefined;
			if (abortedBy === undefined) {
				result = await transport.submitAndResolve(transactionXdr, {
					networkPassphrase,
					expectedHash: transactionHash.trim() ? transactionHash : undefined,
					// A definitive reject is looked up once: on the ledger as failed means
					// its sequence number was used.
					lookupAfterReject: true,
				});
			}
		} catch (error) {
			caught = error;
		}

		if (abortedBy !== undefined) {
			const message = submitBatchAbortMessage(abortedBy);
			if (this.continueOnFail()) {
				returnData.push({
					json: continueFailErrorJson(message, {
						kind: 'batch_aborted_seq_gap',
						submitted: false,
					}) as INodeExecutionData['json'],
					pairedItem: { item: i },
				});
				return;
			}
			throw new NodeOperationError(this.getNode(), message, { itemIndex: i });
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
					return;
				}
				throwHorizonNodeApiError(this.getNode(), caught, i);
			}
			if (this.continueOnFail()) {
				const message = caught instanceof Error ? caught.message : String(caught);
				returnData.push({
					json: continueFailErrorJson(message) as INodeExecutionData['json'],
					pairedItem: { item: i },
				});
				return;
			}
			throw new NodeOperationError(
				this.getNode(),
				caught instanceof Error ? caught.message : String(caught),
				{ itemIndex: i },
			);
		}

		if (!result) return;

		if (result.alreadyOnLedger) {
			const hash = result.derivedHash;
			const message = `Hash ${hash} is already on ledger (duplicate submit; not a new payment). Do not treat this as a second success.`;
			if (this.continueOnFail()) {
				// F28: recovery fields under details only — never spread ...result at top level
				// (extra keys keep the item on Success in n8n Error routing).
				returnData.push({
					json: continueFailErrorJson(message, {
						kind: 'duplicate',
						hash,
						alreadyOnLedger: true,
						submitted: false,
						settled: result.settled,
						derivedHash: result.derivedHash,
						submit: result.submit,
						lookup: result.lookup,
					}) as INodeExecutionData['json'],
					pairedItem: { item: i },
				});
				return;
			}
			throw new NodeApiError(
				this.getNode(),
				{ message, description: 'duplicate', body: boundResponseBodies(result) } as never,
				{ message, description: 'duplicate', itemIndex: i },
			);
		}

		if (!result.settled) {
			const kind = result.submit.kind;
			const hash = result.derivedHash;
			const codes = formatResultCodes(result.submit.body);
			const uncertain = (UNCERTAIN_SUBMIT_KINDS as readonly string[]).includes(kind);
			const failedOnLedger = result.failedOnLedger === true;
			// The outcome decides the abort: unless the envelope is on the ledger as
			// failed (sequence used) or may have been paid, its sequence number is
			// unused and later envelopes from the same account cannot be applied.
			const mayHaveBeenPaid =
				!failedOnLedger && uncertain && kind !== 'tx_bad_seq' && kind !== 'tx_too_late';
			if (!failedOnLedger && !mayHaveBeenPaid && source !== undefined && !abortedSources.has(source)) {
				abortedSources.set(source, i);
			}
			let message: string;
			if (failedOnLedger) {
				message = failedOnLedgerMessage('Submit', hash, result.lookup, result.submit.body);
			} else if (kind === 'transaction_failed' || kind === 'transaction_malformed' || !uncertain) {
				const reason = codes || kind;
				message = `Submit rejected (${reason}). Hash ${hash}. Nothing was paid for this envelope.`;
			} else if (kind === 'tx_bad_seq' || kind === 'tx_too_late') {
				message = `Submit rejected (${kind}). Hash ${hash}. Nothing was paid for this envelope.`;
			} else {
				message = uncertainSubmitMessage('Submit', result.submit, hash, result.lookup);
			}
			if (this.continueOnFail()) {
				returnData.push({
					json: continueFailErrorJson(message, {
						kind,
						hash,
						...(failedOnLedger ? { submitted: false, failedOnLedger: true } : {}),
						settled: result.settled,
						alreadyOnLedger: result.alreadyOnLedger,
						derivedHash: result.derivedHash,
						submit: result.submit,
						lookup: result.lookup,
					}) as INodeExecutionData['json'],
					pairedItem: { item: i },
				});
				return;
			}
			throw new NodeApiError(
				this.getNode(),
				{
					message,
					description: kind,
					body: boundResponseBodies(
						failedOnLedger ? { ...result, submitted: false } : result,
					),
				} as never,
				{ message, description: kind, itemIndex: i },
			);
		}

		paidHashes.push(result.derivedHash);
		returnData.push({
			json: boundResponseBodies(scrubJsonValue(result)) as INodeExecutionData['json'],
			pairedItem: { item: i },
		});
	};

	for (let i = 0; i < items.length; i++) {
		try {
			await submitItem(i);
		} catch (error) {
			// Stop mode: every stop names the hashes this run already settled.
			if (!this.continueOnFail()) {
				throw stopErrorWithPaidHashes(this.getNode(), error, i, paidHashes);
			}
			const message = error instanceof Error ? error.message : String(error);
			returnData.push({
				json: continueFailErrorJson(message) as INodeExecutionData['json'],
				pairedItem: { item: i },
			});
		}
	}


	return [returnData];
}
