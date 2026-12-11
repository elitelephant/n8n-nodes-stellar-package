/**
 * Composite AI-tool execution signal (decision Q2 / 2B+C, 2026-12-10).
 *
 * Product: `isToolExecution() || name.endsWith('Tool') || rewireOutputLogTo === 'ai_tool'`
 * when the third field is reachable on the runtime node. Under refuse scope 1D (`always`)
 * the signal does not change emptiness-B refuse; it is still wired for SOW §6 “as a tool”
 * assays and for future as-tool-only contrast.
 *
 * Pure relative to n8n: callers pass a narrow context (typically `this` from execute).
 */

export type ToolSignalNode = {
	name?: string;
	rewireOutputLogTo?: unknown;
};

export type ToolSignalContext = {
	isToolExecution?: () => boolean;
	getNode?: () => ToolSignalNode;
};

/**
 * True when any reachable 2B+C probe says this execute is an AI-tool path.
 */
export function isToolExecutionSignal(ctx: ToolSignalContext): boolean {
	if (typeof ctx.isToolExecution === 'function') {
		try {
			if (ctx.isToolExecution() === true) return true;
		} catch {
			// Probe must not break Sign; fall through to name / rewire probes.
		}
	}

	let node: ToolSignalNode | undefined;
	if (typeof ctx.getNode === 'function') {
		try {
			node = ctx.getNode();
		} catch {
			node = undefined;
		}
	}
	if (node == null) return false;

	const name = node.name;
	if (typeof name === 'string' && name.endsWith('Tool')) return true;

	if (
		Object.prototype.hasOwnProperty.call(node, 'rewireOutputLogTo') &&
		node.rewireOutputLogTo === 'ai_tool'
	) {
		return true;
	}

	return false;
}
