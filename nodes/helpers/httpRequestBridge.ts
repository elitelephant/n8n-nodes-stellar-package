import type { HttpRequestFn } from '../../transport';

/**
 * Bridge n8n this.helpers.httpRequest into HorizonTransport's HttpRequestFn.
 * Body may be a form-urlencoded string on submit paths.
 */
export function bridgeHttpRequest(
	httpRequest: (opts: Record<string, unknown>) => Promise<unknown>,
): HttpRequestFn {
	return async (options) =>
		await httpRequest({
			url: options.url,
			method: options.method,
			body: options.body,
			qs: options.qs,
			headers: options.headers,
			json: options.json,
			timeout: options.timeout,
			returnFullResponse: options.returnFullResponse,
			ignoreHttpStatusErrors: options.ignoreHttpStatusErrors,
		});
}
