import type {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';

import { executeStellar } from '../execute';
import { versionDescription } from './versionDescription';

/**
 * Stellar node typeVersion 1 and 2, for workflows saved with package versions up to 0.0.5.
 * Same parameters and behaviour as those versions; see ./versionDescription.ts.
 */
export class StellarV1 implements INodeType {
	// Base fields as in the versioned entry file (a test keeps them equal); the icon is
	// declared here because n8n's lint checks each node class's own description.
	description: INodeTypeDescription = {
		displayName: 'Stellar',
		name: 'stellar',
		icon: { light: 'file:stellar.svg', dark: 'file:stellar.svg' },
		group: ['transform'],
		subtitle: '={{$parameter["operation"]}}',
		description: 'Read accounts and payments, Check Paid, and build unsigned Stellar payments',
		defaultVersion: 3,
		usableAsTool: true,
		...versionDescription,
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		return await executeStellar.call(this, 'flat');
	}
}
