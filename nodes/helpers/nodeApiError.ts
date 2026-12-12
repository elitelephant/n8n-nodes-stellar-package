import type { INode } from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';

import type { HorizonTransportError } from '../../transport';

export type SignedXdrErrorExtras = {
	signedXdr: string;
	hash: string;
};

/**
 * Build NodeApiError without letting httpCode wipe the real message
 * (n8n setDefaultStatusCodeMessage).
 * Optional signedXdrExtras attach the already-signed envelope on the error body
 * (submit-after-sign failures) so hosts that expose error JSON can recover it.
 */
export function throwHorizonNodeApiError(
	node: INode,
	error: HorizonTransportError,
	itemIndex?: number,
	signedXdrExtras?: SignedXdrErrorExtras,
): never {
	const body: Record<string, unknown> =
		error.body !== undefined && typeof error.body === 'object' && error.body !== null
			? { ...(error.body as Record<string, unknown>) }
			: {};
	if (signedXdrExtras !== undefined) {
		body.signedXdr = signedXdrExtras.signedXdr;
		body.hash = signedXdrExtras.hash;
	}
	const errorResponse: Record<string, unknown> = {
		message: error.message,
		description: error.kind,
	};
	if (error.statusCode != null) errorResponse.httpCode = String(error.statusCode);
	if (Object.keys(body).length > 0) errorResponse.body = body;
	const description =
		signedXdrExtras !== undefined
			? `${error.kind}; signedXdr in error body (hash ${signedXdrExtras.hash})`
			: error.kind;
	throw new NodeApiError(node, errorResponse as never, {
		message: error.message,
		description,
		itemIndex,
	});
}

/**
 * Throw NodeApiError carrying signedXdr/hash on the error body after a valid sign.
 * n8n does not emit an output item when continueOnFail is false; body is the attach point.
 */
export function throwSignedSubmitNodeApiError(
	node: INode,
	message: string,
	description: string,
	itemIndex: number,
	signedXdrExtras: SignedXdrErrorExtras,
	extraBody?: Record<string, unknown>,
): never {
	throw new NodeApiError(
		node,
		{
			message,
			description,
			body: {
				...(extraBody ?? {}),
				signedXdr: signedXdrExtras.signedXdr,
				hash: signedXdrExtras.hash,
			},
		} as never,
		{
			message,
			description: `${description}; signedXdr in error body (hash ${signedXdrExtras.hash})`,
			itemIndex,
		},
	);
}
