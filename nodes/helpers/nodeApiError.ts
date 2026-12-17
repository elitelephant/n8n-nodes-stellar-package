import type { INode } from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';

import type { HorizonTransportError } from '../../transport';
import { boundBody, boundResponseBodies } from '../../transport/boundBody';
import { scrubJsonValue, scrubSecretShapes } from '../../transport/redact';

export type SignedXdrErrorExtras = {
	signedXdr: string;
	hash: string;
};

/**
 * Build NodeApiError without letting httpCode wipe the real message
 * (n8n setDefaultStatusCodeMessage).
 * Optional signedXdrExtras attach the already-signed envelope on the error body
 * (submit-after-sign failures) so hosts that expose error JSON can recover it.
 * Message, description and body pass the secret scrub before the error is built;
 * then the Horizon response body is size-bounded (see `boundBody`).
 */
export function throwHorizonNodeApiError(
	node: INode,
	error: HorizonTransportError,
	itemIndex?: number,
	signedXdrExtras?: SignedXdrErrorExtras,
): never {
	const responseBody = boundBody(error.body);
	const body: Record<string, unknown> =
		responseBody !== undefined && typeof responseBody === 'object' && responseBody !== null
			? { ...(responseBody as Record<string, unknown>) }
			: {};
	if (signedXdrExtras !== undefined) {
		body.signedXdr = signedXdrExtras.signedXdr;
		body.hash = signedXdrExtras.hash;
	}
	const message = scrubSecretShapes(error.message);
	const errorResponse: Record<string, unknown> = {
		message,
		description: error.kind,
	};
	if (error.statusCode != null) errorResponse.httpCode = String(error.statusCode);
	if (Object.keys(body).length > 0) errorResponse.body = boundResponseBodies(scrubJsonValue(body));
	const description =
		signedXdrExtras !== undefined
			? `${error.kind}; signedXdr in error body (hash ${signedXdrExtras.hash})`
			: error.kind;
	throw new NodeApiError(node, errorResponse as never, {
		message,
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
	const cleanMessage = scrubSecretShapes(message);
	const cleanDescription = scrubSecretShapes(description);
	throw new NodeApiError(
		node,
		{
			message: cleanMessage,
			description: cleanDescription,
			body: {
				...(boundResponseBodies(scrubJsonValue(extraBody ?? {})) as Record<string, unknown>),
				signedXdr: signedXdrExtras.signedXdr,
				hash: signedXdrExtras.hash,
			},
		} as never,
		{
			message: cleanMessage,
			description: `${cleanDescription}; signedXdr in error body (hash ${signedXdrExtras.hash})`,
			itemIndex,
		},
	);
}
