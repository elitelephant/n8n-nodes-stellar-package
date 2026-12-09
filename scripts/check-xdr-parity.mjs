/**
 * Compare Transaction.toXDR() from unbundled @stellar/stellar-sdk/base vs
 * the packaged inject+rewrite bundle. Fixed time bounds; no network; no keys
 * printed. Seed is generated in memory only.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const unbundled = require('@stellar/stellar-sdk/base');
const bundled = require(join(root, 'dist', 'bundled', 'stellar-base.js'));

const seed = randomBytes(32);

function buildSignedXdr(sdk) {
	const kp = sdk.Keypair.fromRawEd25519Seed(seed);
	const destination = sdk.Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2)).publicKey();
	const account = new sdk.Account(kp.publicKey(), '1');
	const tx = new sdk.TransactionBuilder(account, {
		fee: '100',
		networkPassphrase: sdk.Networks.TESTNET,
		timebounds: { minTime: 1, maxTime: 2000000000 },
	})
		.addOperation(
			sdk.Operation.payment({
				destination,
				asset: sdk.Asset.native(),
				amount: '1',
			}),
		)
		.addMemo(sdk.Memo.text('INV-1001'))
		.build();
	tx.sign(kp);
	return { publicKey: kp.publicKey(), xdr: tx.toXDR() };
}

const a = buildSignedXdr(unbundled);
const b = buildSignedXdr(bundled);

const report = {
	pubkey_match: a.publicKey === b.publicKey,
	xdr_equal: a.xdr === b.xdr,
	xdr_length: a.xdr.length,
};

console.log(JSON.stringify(report, null, 2));

if (!report.pubkey_match || !report.xdr_equal) {
	process.exit(1);
}
