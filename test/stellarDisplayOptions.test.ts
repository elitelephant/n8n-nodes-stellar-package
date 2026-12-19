/**
 * P1/F26: Stellar parameter visibility via real n8n-workflow displayParameter /
 * getNodeParameters (not rule-shape-only). Compound hide on '@version'+resource
 * is OR semantics and incorrectly blanks typeVersion 2 fields.
 */
import { describe, expect, it } from 'vitest';
import type { INodeProperties, INodeTypeDescription } from 'n8n-workflow';
import { displayParameter, getNodeParameters } from 'n8n-workflow';
import { StellarV1 } from '../nodes/Stellar/v1/StellarV1.node';

function description(): INodeTypeDescription {
	return new StellarV1().description;
}

function prop(name: string): INodeProperties {
	const p = description().properties.find((x) => x.name === name);
	if (!p) throw new Error(`missing property ${name}`);
	return p;
}

function networkOperationProp(): INodeProperties {
	const p = description().properties.find((x) => {
		if (x.name !== 'operation') return false;
		const show = x.displayOptions?.show;
		return Array.isArray(show?.resource) && show.resource.includes('network');
	});
	if (!p) throw new Error('missing network operation property');
	return p;
}

describe('P1/F26 Stellar displayOptions (displayParameter)', () => {
	it('Build sourceAccount visible for buildPayment (v1-shaped values and v2 payment)', () => {
		const desc = description();
		const sourceAccount = prop('sourceAccount');
		expect(
			displayParameter({ operation: 'buildPayment' }, sourceAccount, { typeVersion: 1 }, desc),
		).toBe(true);
		expect(
			displayParameter(
				{ resource: 'payment', operation: 'buildPayment' },
				sourceAccount,
				{ typeVersion: 2 },
				desc,
			),
		).toBe(true);
	});

	it('Check Paid accountId visible on v1 and v2 payment', () => {
		const desc = description();
		const accountId = prop('accountId');
		expect(
			displayParameter({ operation: 'checkPaid' }, accountId, { typeVersion: 1 }, desc),
		).toBe(true);
		expect(
			displayParameter(
				{ resource: 'payment', operation: 'checkPaid' },
				accountId,
				{ typeVersion: 2 },
				desc,
			),
		).toBe(true);
	});

	it('Get Fee Stats operation visible under network resource', () => {
		const desc = description();
		const op = networkOperationProp();
		expect(
			displayParameter(
				{ resource: 'network', operation: 'getFeeStats' },
				op,
				{ typeVersion: 2 },
				desc,
			),
		).toBe(true);
	});

	it('getNodeParameters for Fee Stats keeps unrelated fields out', () => {
		const desc = description();
		const params = getNodeParameters(
			desc.properties,
			{ resource: 'network', operation: 'getFeeStats' },
			true,
			false,
			{ typeVersion: 2 },
			desc,
		);
		expect(params).toBeTruthy();
		expect(params?.operation).toBe('getFeeStats');
		expect(params?.resource).toBe('network');
		expect(params).not.toHaveProperty('sourceAccount');
		expect(params).not.toHaveProperty('accountId');
		expect(params).not.toHaveProperty('transactionHash');
	});

	it('getNodeParameters includes Build / Check Paid / Get Transaction fields when selected', () => {
		const desc = description();
		const build = getNodeParameters(
			desc.properties,
			{ resource: 'payment', operation: 'buildPayment' },
			true,
			false,
			{ typeVersion: 2 },
			desc,
		);
		expect(build).toHaveProperty('sourceAccount');
		expect(build).toHaveProperty('destination');
		expect(build).toHaveProperty('amount');

		const checkPaid = getNodeParameters(
			desc.properties,
			{ resource: 'payment', operation: 'checkPaid' },
			true,
			false,
			{ typeVersion: 2 },
			desc,
		);
		expect(checkPaid).toHaveProperty('accountId');
		expect(checkPaid).toHaveProperty('amount');

		const v1CheckPaid = getNodeParameters(
			desc.properties,
			{ operation: 'checkPaid' },
			true,
			false,
			{ typeVersion: 1 },
			desc,
		);
		expect(v1CheckPaid).toHaveProperty('accountId');
		expect(v1CheckPaid).not.toHaveProperty('resource');

		const getTx = getNodeParameters(
			desc.properties,
			{ resource: 'transaction', operation: 'getTransaction' },
			true,
			false,
			{ typeVersion: 2 },
			desc,
		);
		expect(getTx).toHaveProperty('transactionHash');
	});

	it('anti-regression: no compound hide with @version + resource on field displayOptions', () => {
		const props = description().properties;
		for (const p of props) {
			const hide = p.displayOptions?.hide as Record<string, unknown> | undefined;
			if (!hide) continue;
			const keys = Object.keys(hide);
			expect(keys).not.toContain('@version');
			// No hide blocks left on field displayOptions after P1/F26.
			expect(keys.length).toBe(0);
		}
	});

	it('Fee (Stroops) description discloses Build cannot read wallet maxFee (F29)', () => {
		const fee = prop('fee');
		expect(fee.description).toMatch(/cannot read|API credential/i);
		expect(fee.description).toMatch(/1000/);
		expect(fee.description).toMatch(/Maximum Fee/i);
	});
});
