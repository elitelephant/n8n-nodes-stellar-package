/**
 * The one place a check starts lint, the scanner or npm as a child process.
 * vitest sets NODE_ENV=test (and VITEST*, TEST, MODE) in its own process, and
 * with NODE_ENV=test the package's `eslint .` reports more errors than a clean
 * run. A check that spawned a tool with the parent's environment would then
 * pass or fail for the wrong reason, so the child never sees those variables.
 */
import { spawnSync } from 'node:child_process';

const RUNNER_VARIABLES = new Set(['NODE_ENV', 'TEST', 'MODE']);

/** Copy of the parent environment without the test-runner variables. */
export function cleanEnv(parentEnv = process.env) {
	const env = {};
	for (const [key, value] of Object.entries(parentEnv)) {
		if (value == null) continue;
		if (RUNNER_VARIABLES.has(key) || key.startsWith('VITEST')) continue;
		env[key] = value;
	}
	return env;
}

/**
 * spawnSync with a clean environment. `parentEnv` stands in for the
 * environment of the calling process (default: this process).
 */
export function runTool(command, args, { cwd, parentEnv = process.env, timeout = 120_000 } = {}) {
	return spawnSync(command, args, {
		cwd,
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
		timeout,
		env: cleanEnv(parentEnv),
	});
}
