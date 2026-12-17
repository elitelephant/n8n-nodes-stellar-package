/**
 * Signer operation texts: the Sign and Submit operation says it submits.
 */
import { describe, expect, it } from 'vitest';

import { StellarSigner } from '../nodes/StellarSigner/StellarSigner.node';

type OperationOption = { value: string; action?: string };

describe('Signer operation texts', () => {
	it('words the Sign and Submit action as submitting', () => {
		const description = new StellarSigner().description;
		const operation = description.properties.find((property) => property.name === 'operation');
		const options = (operation?.options ?? []) as OperationOption[];
		const signAndSubmit = options.find((option) => option.value === 'signAndSubmit');
		expect(signAndSubmit, 'Sign and Submit operation is listed').toBeDefined();
		expect(String(signAndSubmit!.action)).toMatch(/submit/i);
	});
});
