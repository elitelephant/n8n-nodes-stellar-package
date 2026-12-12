import type {
	IExecuteFunctions,
	INode,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { HorizonTransport, HorizonTransportError, MemoRequiredError } from '../../transport';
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
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Sign',
						value: 'sign',
						action: 'Sign a transaction within wallet policy',
						description:
							'Requires Maximum Amounts, Allowed Destinations, and a positive Maximum Fee. Checks policy and SEP-29 memo rules, then signs within those limits.',
					},
					{
						name: 'Submit',
						value: 'submit',
						action: 'Submit a signed transaction',
						description: 'Submit an already-signed envelope via Horizon (no wallet secret)',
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
					'Whether to submit the signed envelope through the wallet credential Horizon URL after a successful within-policy sign. Uses the Horizon URL and network on the credential. Prefer Testnet until you intentionally switch to the Public network.',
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

		return await executeSubmit.call(this, items);
	}
}

/**
 * Sign path: tool signal → incomplete-policy refuse → parse policy → pin Horizon network →
 * dry policy → SEP-29 → commit spend + Keypair.sign → optional submit.
 * Never emit secretKey. Amount caps accumulate across items only after a valid sign.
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
	const spentByAsset = new Map<string, bigint>();

	const returnData: INodeExecutionData[] = [];

	for (let i = 0; i < items.length; i++) {
		if (guarded.refuse) {
			const why = guarded.why ?? WHY.incompletePolicy;
			if (this.continueOnFail()) {
				const failed = { error: why, refused: true, asTool };
				assertNoSecretLeak(failed, secretKey, this.getNode(), i);
				returnData.push({ json: failed, pairedItem: { item: i } });
				continue;
			}
			throw new NodeOperationError(this.getNode(), why, { itemIndex: i });
		}

		const parsedPolicy = parsePolicyFields(wallet);
		if (!parsedPolicy.ok) {
			const message = formatPolicyProblem(parsedPolicy.invalid);
			if (this.continueOnFail()) {
				const failed = { error: message, refused: true, asTool };
				assertNoSecretLeak(failed, secretKey, this.getNode(), i);
				returnData.push({ json: failed, pairedItem: { item: i } });
				continue;
			}
			throw new NodeOperationError(this.getNode(), message, { itemIndex: i });
		}

		const secretFormat = parseSecretKeyFormat(wallet.secretKey);
		if (!secretFormat.ok) {
			const message = formatPolicyProblem(secretFormat.invalid);
			if (this.continueOnFail()) {
				const failed = { error: message, refused: true, asTool };
				assertNoSecretLeak(failed, secretKey, this.getNode(), i);
				returnData.push({ json: failed, pairedItem: { item: i } });
				continue;
			}
			throw new NodeOperationError(this.getNode(), message, { itemIndex: i });
		}

		const transactionXdr = this.getNodeParameter('transactionXdr', i) as string;
		const submit = this.getNodeParameter('submit', i, false) as boolean;
		const networkPassphrase = String(wallet.networkPassphrase ?? '');
		const horizonUrl = String(wallet.horizonUrl ?? '');
		const transport = new HorizonTransport({
			httpRequest: bridgeHttpRequest(async (opts) => await this.helpers.httpRequest(opts as never)),
			horizonUrl,
		});

		// Pin Horizon to the signing network before any signature is returned.
		try {
			await transport.assertNetworkPassphrase(networkPassphrase);
		} catch (error) {
			if (error instanceof HorizonTransportError) {
				if (this.continueOnFail()) {
					const failed = {
						error: error.message,
						refused: true,
						asTool,
						kind: error.kind,
						statusCode: error.statusCode,
					};
					assertNoSecretLeak(failed, secretKey, this.getNode(), i);
					returnData.push({ json: failed, pairedItem: { item: i } });
					continue;
				}
				throwHorizonNodeApiError(this.getNode(), error, i);
			}
			if (this.continueOnFail()) {
				const failed = {
					error: error instanceof Error ? error.message : String(error),
					refused: true,
					asTool,
				};
				assertNoSecretLeak(failed, secretKey, this.getNode(), i);
				returnData.push({ json: failed, pairedItem: { item: i } });
				continue;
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
			if (this.continueOnFail()) {
				const failed = { error: message, refused: true, asTool };
				assertNoSecretLeak(failed, secretKey, this.getNode(), i);
				returnData.push({ json: failed, pairedItem: { item: i } });
				continue;
			}
			throw new NodeOperationError(this.getNode(), message, { itemIndex: i });
		}

		// 1–2: decode + policy dry (no spend mutation, Keypair.fromSecret not loaded).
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
			if (this.continueOnFail()) {
				const failed = {
					error: message,
					refused: dry.kind === 'policy',
					asTool,
					...(description ? { description } : {}),
				};
				assertNoSecretLeak(failed, secretKey, this.getNode(), i);
				returnData.push({ json: failed, pairedItem: { item: i } });
				continue;
			}
			throw new NodeOperationError(this.getNode(), message, {
				itemIndex: i,
				...(description ? { description } : {}),
			});
		}

		// 3: SEP-29 before Keypair load / sign / spend commit.
		// 404 ⇒ account absent on this Horizon ⇒ not memo_required (TOCTOU residual if it
		// appears later with memo_required; Build refuses missing destinations).
		try {
			await transport.assertMemoRequirements({
				destinations: dry.paymentDestinations,
				hasMemo: dry.hasMemo,
			});
		} catch (error) {
			if (error instanceof MemoRequiredError || error instanceof HorizonTransportError) {
				if (this.continueOnFail()) {
					const failed = {
						error: error.message,
						refused: true,
						asTool,
						kind: error.kind,
						statusCode: error.statusCode,
					};
					assertNoSecretLeak(failed, secretKey, this.getNode(), i);
					returnData.push({ json: failed, pairedItem: { item: i } });
					continue;
				}
				throwHorizonNodeApiError(this.getNode(), error, i);
			}
			if (this.continueOnFail()) {
				const failed = {
					error: error instanceof Error ? error.message : String(error),
					refused: true,
					asTool,
				};
				assertNoSecretLeak(failed, secretKey, this.getNode(), i);
				returnData.push({ json: failed, pairedItem: { item: i } });
				continue;
			}
			throw new NodeOperationError(
				this.getNode(),
				error instanceof Error ? error.message : String(error),
				{ itemIndex: i },
			);
		}

		// 4–5: commit spend + load Keypair + sign → return signedXdr.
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
			if (this.continueOnFail()) {
				const failed = {
					error: message,
					refused: signed.kind === 'policy',
					asTool,
					...(description ? { description } : {}),
				};
				assertNoSecretLeak(failed, secretKey, this.getNode(), i);
				returnData.push({ json: failed, pairedItem: { item: i } });
				continue;
			}
			throw new NodeOperationError(this.getNode(), message, {
				itemIndex: i,
				...(description ? { description } : {}),
			});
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
					if (this.continueOnFail()) {
						const failed = {
							...safeMeta,
							error: caught.message,
							kind: caught.kind,
							statusCode: caught.statusCode,
						};
						assertNoSecretLeak(failed, secretKey, this.getNode(), i);
						returnData.push({ json: failed, pairedItem: { item: i } });
						continue;
					}
					throwHorizonNodeApiError(this.getNode(), caught, i, signedExtras);
				}
				if (this.continueOnFail()) {
					const errMessage = caught instanceof Error ? caught.message : String(caught);
					const failed = { ...safeMeta, error: errMessage };
					assertNoSecretLeak(failed, secretKey, this.getNode(), i);
					returnData.push({ json: failed, pairedItem: { item: i } });
					continue;
				}
				throwSignedSubmitNodeApiError(
					this.getNode(),
					caught instanceof Error ? caught.message : String(caught),
					'submit_failed_after_sign',
					i,
					signedExtras,
				);
			}

			if (result) {
				json.submitted = true;
				json.submit = result;
				if (!result.settled) {
					const kind = result.submit.kind;
					const message = `Signed successfully but submit did not settle (${kind})`;
					const signedExtras = { signedXdr: signed.signedXdr, hash: signed.hash };
					if (this.continueOnFail()) {
						const failed = {
							...signedExtras,
							publicKey: signed.publicKey,
							source: signed.source,
							fee: signed.fee,
							operationCount: signed.operationCount,
							networkPassphrase,
							refused: false,
							asTool,
							submitted: false,
							error: message,
							kind,
							submit: result,
						};
						assertNoSecretLeak(failed, secretKey, this.getNode(), i);
						returnData.push({ json: failed, pairedItem: { item: i } });
						continue;
					}
					throwSignedSubmitNodeApiError(this.getNode(), message, kind, i, signedExtras, {
						...result,
					});
				}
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
	const networkPassphrase = String(credentials.networkPassphrase ?? '');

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
