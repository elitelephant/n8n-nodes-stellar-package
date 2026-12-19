import type { INodeTypeBaseDescription, IVersionedNodeType } from 'n8n-workflow';
import { VersionedNodeType } from 'n8n-workflow';

import { StellarV1 } from './v1/StellarV1.node';
import { StellarV3 } from './v3/StellarV3.node';

/**
 * Stellar node: Horizon reads, Check Paid and unsigned Payment › Build. Holds no secret key.
 *
 * typeVersion 3 (new nodes) keeps optional inputs in Additional Fields. typeVersion 1 and 2
 * keep the layout of package versions up to 0.0.5 so saved workflows keep their parameters.
 */
export class Stellar extends VersionedNodeType {
	constructor() {
		const baseDescription: INodeTypeBaseDescription = {
			displayName: 'Stellar',
			name: 'stellar',
			icon: { light: 'file:stellar.svg', dark: 'file:stellar.svg' },
			group: ['transform'],
			subtitle: '={{$parameter["operation"]}}',
			description: 'Read accounts and payments, Check Paid, and build unsigned Stellar payments',
			defaultVersion: 3,
		};

		const nodeVersions: IVersionedNodeType['nodeVersions'] = {
			1: new StellarV1(),
			2: new StellarV1(),
			3: new StellarV3(),
		};

		super(nodeVersions, baseDescription);
	}
}
