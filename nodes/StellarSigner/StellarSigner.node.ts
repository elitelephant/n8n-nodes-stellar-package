import type { INodeTypeBaseDescription, IVersionedNodeType } from 'n8n-workflow';
import { VersionedNodeType } from 'n8n-workflow';

import { StellarSignerV1 } from './v1/StellarSignerV1.node';
import { StellarSignerV2 } from './v2/StellarSignerV2.node';

/**
 * Stellar Signer: Sign within wallet policy and optional submit (wallet credential only);
 * Submit of an already-signed envelope (Stellar API credential only).
 *
 * typeVersion 2 (new nodes) keeps Submit to Horizon and the expected Transaction Hash in
 * Options. typeVersion 1 keeps the layout of package versions up to 0.0.5 so saved workflows
 * keep their parameters.
 */
export class StellarSigner extends VersionedNodeType {
	constructor() {
		const baseDescription: INodeTypeBaseDescription = {
			displayName: 'Stellar Signer',
			name: 'stellarSigner',
			icon: { light: 'file:stellar.svg', dark: 'file:stellar.svg' },
			group: ['transform'],
			subtitle: '={{$parameter["operation"]}}',
			description:
				'Stellar Signer. Sign signs a transaction within wallet policy and submits it only if its Submit to Horizon switch is on. Sign and Submit signs and pays. Submit sends an already signed transaction.',
			defaultVersion: 2,
		};

		const nodeVersions: IVersionedNodeType['nodeVersions'] = {
			1: new StellarSignerV1(),
			2: new StellarSignerV2(),
		};

		super(nodeVersions, baseDescription);
	}
}
