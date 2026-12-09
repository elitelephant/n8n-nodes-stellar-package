import { config } from '@n8n/node-cli/eslint';

export default [
	{
		ignores: ['vitest.config.mjs', 'test/**', 'dist/**', 'scripts/**'],
	},
	...config,
];
