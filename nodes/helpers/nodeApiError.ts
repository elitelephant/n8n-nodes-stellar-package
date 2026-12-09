import type { INode } from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';

import type { HorizonTransportError } from '../../transport';

/**
 * Build NodeApiError without letting httpCode wipe the real message
 * (n8n setDefaultStatusCodeMessage).
 */
export function throwHorizonNodeApiError(
	node: INode,
	error: HorizonTransportError,
	itemIndex?: number,
): never {
	const errorResponse: Record<string, unknown> = {
		message: error.message,
		description: error.kind,
	};
	if (error.statusCode != null) errorResponse.httpCode = String(error.statusCode);
	if (error.body !== undefined) errorResponse.body = error.body;
	throw new NodeApiError(node, errorResponse as never, {
		message: error.message,
		description: error.kind,
		itemIndex,
	});
}
