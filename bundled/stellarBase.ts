/**
 * Runtime import of the packaged `/base` bundle (shim + strkey rewrite).
 * Node source must not import `@stellar/stellar-sdk` directly (scanner /
 * empty dependencies).
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const stellarBase = require('./stellar-base.js') as StellarBaseModule;

export interface StellarBaseModule {
	Account: new (accountId: string, sequence: string) => unknown;
	Asset: { native: () => unknown };
	Keypair: {
		fromRawEd25519Seed: (seed: Buffer) => { publicKey: () => string; secret: () => string };
		random: () => { publicKey: () => string };
	};
	Memo: { text: (value: string) => unknown };
	Networks: { TESTNET: string; PUBLIC: string };
	Operation: {
		payment: (opts: {
			destination: string;
			asset: unknown;
			amount: string;
		}) => unknown;
	};
	StrKey: {
		isValidEd25519PublicKey: (value: string) => boolean;
		isValidMed25519PublicKey: (value: string) => boolean;
	};
	MuxedAccount: {
		fromAddress: (
			address: string,
			sequence: string,
		) => {
			accountId: () => string;
			id: () => string;
			baseAccount: () => { accountId: () => string };
		};
	};
	Transaction: unknown;
	TransactionBuilder: (new (
		account: unknown,
		opts: {
			fee: string;
			networkPassphrase: string;
			timebounds?: { minTime: number; maxTime: number };
		},
	) => {
		addOperation: (op: unknown) => unknown;
		addMemo: (memo: unknown) => unknown;
		build: () => { sign: (kp: unknown) => void; toXDR: () => string; hash: () => Buffer };
	}) & {
		fromXDR: (envelope: string, networkPassphrase: string) => unknown;
	};
	xdr: unknown;
}

export default stellarBase;
export const {
	Account,
	Asset,
	Keypair,
	Memo,
	MuxedAccount,
	Networks,
	Operation,
	StrKey,
	Transaction,
	TransactionBuilder,
	xdr,
} = stellarBase as StellarBaseModule & { MuxedAccount: StellarBaseModule['MuxedAccount'] };
