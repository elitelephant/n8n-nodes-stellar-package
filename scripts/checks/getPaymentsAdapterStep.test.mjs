/**
 * The Code step that the workflow migration puts after a Get Payments node
 * saved with 0.0.4 (scripts/lib/workflowMigrations.mjs). The step's code is
 * run here the way n8n runs a Code node in "Run Once for All Items" mode: as
 * the body of a function with `$input` and `$`. As n8n 2.50.9 gives them to a
 * Code node, `$input.all()` items are paired only with their own position,
 * and `$("Get Payments").all()` returns the Get Payments items, each paired
 * with the Get Payments input item it was read for. It runs in a separate
 * `node:vm` context, so it lives here and not in test/.
 *
 * Limit: n8n's own Code node runner is not used here; the same grouping was
 * run on real n8n in the block's short local check.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';

import { getPaymentsAdapterCode } from '../lib/workflowMigrations.mjs';

/** rows: [inputIndexOfGetPayments, id]; n8n pairs the step's own input with its position. */
function runStep(rows, { name = 'Get Payments', readable = name } = {}) {
	const input = rows.map(([, id], index) => ({ json: { id, amount: '1.0000000' }, pairedItem: { item: index } }));
	const source = rows.map(([from, id]) => ({ json: { id }, pairedItem: { item: from } }));
	const $ = (wanted) => {
		if (wanted !== readable) throw new Error(`Referenced node doesn't exist: ${wanted}`);
		return { all: () => source };
	};
	const step = vm.runInNewContext(`(function ($input, $) {\n${getPaymentsAdapterCode(name)}\n})`);
	// Copy out of the vm context so deepEqual compares plain values.
	return JSON.parse(JSON.stringify(step({ all: () => input }, $)));
}

const ids = (out) => out.map((o) => o.json._embedded.records.map((r) => r.id));
const pairedRows = (o) => o.pairedItem.map((p) => p.item);

test('one item per input item of Get Payments, in input order, each with only its own payments', () => {
	const out = runStep([[0, 'a1'], [0, 'a2'], [1, 'b1'], [1, 'b2'], [1, 'b3']]);
	assert.deepEqual(ids(out), [['a1', 'a2'], ['b1', 'b2', 'b3']]);
	assert.deepEqual(Object.keys(out[0].json), ['_embedded']);
	// Each item is paired with the payment items it holds, which n8n traces back to the input item.
	assert.deepEqual(out.map(pairedRows), [[0, 1], [2, 3, 4]]);
});

test('reads the pairing from the Get Payments items, not from its own input', () => {
	// n8n pairs the step's own input 0, 1, 2; grouping by that would give one item per payment.
	const out = runStep([[0, 'a1'], [0, 'a2'], [0, 'a3']]);
	assert.equal(out.length, 1);
	assert.deepEqual(ids(out), [['a1', 'a2', 'a3']]);
});

test('no item for an input item with no payments; the others keep input order', () => {
	const out = runStep([[2, 'c1'], [0, 'a1'], [2, 'c2']]);
	assert.deepEqual(ids(out), [['a1'], ['c1', 'c2']]);
	assert.deepEqual(out.map(pairedRows), [[1], [0, 2]]);
});

test('no items give no items', () => {
	assert.deepEqual(runStep([]), []);
});

test('when the Get Payments items cannot be read, all payments go into one item', () => {
	const out = runStep([[0, 'a1'], [1, 'b1']], { readable: 'Another name' });
	assert.deepEqual(ids(out), [['a1', 'b1']]);
});

test('a node name with quotes is written as a valid string', () => {
	const out = runStep([[0, 'a1'], [1, 'b1']], { name: `Pay "it's" here` });
	assert.deepEqual(ids(out), [['a1'], ['b1']]);
});
