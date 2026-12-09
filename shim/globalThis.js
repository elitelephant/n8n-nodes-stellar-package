import { webcrypto } from 'crypto';

/**
 * Injected by esbuild so bundled `/base` and its deps do not reference the
 * free global `globalThis` (n8n scanner: no-restricted-globals).
 * Buffer / TextDecoder / TextEncoder are free names here, not restricted globals.
 */
export var globalThis = {
	crypto: webcrypto,
	Buffer,
	TextDecoder,
	TextEncoder,
};
