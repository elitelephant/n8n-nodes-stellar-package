import type {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';

import { executeStellarSigner } from '../execute';
import { versionDescription } from './versionDescription';

/**
 * Stellar Signer typeVersion 1, for workflows saved with package versions up to 0.0.5.
 * Same parameters and behaviour as those versions; see ./versionDescription.ts.
 */
export class StellarSignerV1 implements INodeType {
	// Base fields as in the versioned entry file (a test keeps them equal); the icon is
	// declared here because n8n's lint checks each node class's own description.
	description: INodeTypeDescription = {
		displayName: 'Stellar Signer',
		name: 'stellarSigner',
		icon: { light: 'file:stellar.svg', dark: 'file:stellar.svg' },
		group: ['transform'],
		subtitle: '={{$parameter["operation"]}}',
		description:
			'Stellar Signer. Sign signs a transaction within wallet policy and submits it only if its Submit to Horizon switch is on. Sign and Submit signs and pays. Submit sends an already signed transaction.',
		defaultVersion: 2,
		usableAsTool: true,
		...versionDescription,
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		return await executeStellarSigner.call(this, 'flat');
	}
}
