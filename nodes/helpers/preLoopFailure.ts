import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';

import { HorizonTransportError } from '../../transport';
import { hideSecretsInItem } from '../../transport/redact';
import { continueFailErrorJson } from './continueFailError';

/** The error text an item carries: the message of the error, or the error as text. */
export function failureMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Recovery fields of a failure, for `details` of an error item. A Horizon failure
 * carries its kind, HTTP status and body; any other failure carries none.
 */
export function failureDetails(error: unknown): Record<string, unknown> {
	if (error instanceof HorizonTransportError) {
		return { kind: error.kind, statusCode: error.statusCode, body: error.body };
	}
	return {};
}

/**
 * Exit for a failure before the per-item loop (credential, network pin, Operation
 * guard). A throw there leaves `execute()`, and n8n answers a throw under Continue
 * On Fail by passing the input items on the Success output: a green run in which
 * nothing was done.
 *
 * Stop mode: rethrow the same error, so the message is unchanged.
 * Continue mode: return one error item per input item, shaped for n8n's error output
 * (only `error` and `details`), with the secret scrub of every other error item.
 */
export function preLoopFailure(
	ctx: Pick<IExecuteFunctions, 'continueOnFail'>,
	items: readonly INodeExecutionData[],
	error: unknown,
	opts: { secretKey?: string; details?: Record<string, unknown> } = {},
): INodeExecutionData[][] {
	if (!ctx.continueOnFail()) throw error;
	const message = failureMessage(error);
	return [
		items.map((_item, i) => {
			const json = continueFailErrorJson(message, {
				...failureDetails(error),
				...opts.details,
			}) as Record<string, unknown>;
			if (opts.secretKey) hideSecretsInItem(json, opts.secretKey);
			return { json: json as INodeExecutionData['json'], pairedItem: { item: i } };
		}),
	];
}
