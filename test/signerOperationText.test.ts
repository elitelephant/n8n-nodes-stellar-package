/**
 * Signer operation texts: the Sign and Submit operation says it submits.
 */
import { describe, expect, it } from 'vitest';

import { StellarSignerV1 } from '../nodes/StellarSigner/v1/StellarSignerV1.node';

type OperationOption = { value: string; action?: string };

describe('Signer operation texts', () => {
	it('words the Sign and Submit action as submitting', () => {
		const description = new StellarSignerV1().description;
		const operation = description.properties.find((property) => property.name === 'operation');
		const options = (operation?.options ?? []) as OperationOption[];
		const signAndSubmit = options.find((option) => option.value === 'signAndSubmit');
		expect(signAndSubmit, 'Sign and Submit operation is listed').toBeDefined();
		expect(String(signAndSubmit!.action)).toMatch(/submit/i);
	});

	it('does not tell the model that Sign does not submit while its Submit to Horizon switch can be on', () => {
		const description = new StellarSignerV1().description;
		const operation = description.properties.find((property) => property.name === 'operation');
		const options = (operation?.options ?? []) as OperationOption[];
		const sign = options.find((option) => option.value === 'sign');
		const switchOnSign = description.properties.some(
			(property) =>
				property.name === 'submit' &&
				property.type === 'boolean' &&
				(property.displayOptions?.show?.operation ?? []).includes('sign'),
		);
		expect(switchOnSign, 'Sign still carries the Submit to Horizon switch').toBe(true);
		expect(String(sign!.action)).not.toMatch(/without\s+submit/i);
		expect(String(sign!.action)).toMatch(/only if|when/i);
		expect(String(sign!.action)).toMatch(/submit/i);
	});
});
