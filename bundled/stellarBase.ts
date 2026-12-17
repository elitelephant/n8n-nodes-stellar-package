/**
 * Runtime import of the packaged `/base` bundle (shim + strkey rewrite).
 * Node source must not import `@stellar/stellar-sdk` directly (scanner /
 * empty dependencies).
 */
import stellarBase from './stellar-base.js';

export interface StellarAsset {
	isNative: () => boolean;
	getCode: () => string;
	getIssuer: () => string;
}

export interface StellarAccount {
	accountId: () => string;
	sequenceNumber: () => string;
}

export interface StellarBaseModule {
	Account: new (accountId: string, sequence: string) => StellarAccount;
	Asset: (new (code: string, issuer: string) => StellarAsset) & {
		native: () => StellarAsset;
	};
	Keypair: {
		fromRawEd25519Seed: (seed: Buffer) => { publicKey: () => string; secret: () => string };
		fromSecret: (secret: string) => { publicKey: () => string; secret: () => string };
		random: () => { publicKey: () => string; secret: () => string };
		fromPublicKey: (publicKey: string) => {
			publicKey: () => string;
			signatureHint: () => Buffer | Uint8Array;
			verify: (data: Buffer | Uint8Array, signature: Buffer | Uint8Array) => boolean;
		};
	};
	Memo: {
		text: (value: string) => unknown;
		id: (value: string) => unknown;
		hash: (value: string | Buffer) => unknown;
		return: (value: string | Buffer) => unknown;
		none: () => unknown;
	};
	Networks: { TESTNET: string; PUBLIC: string };
	Operation: {
		payment: (opts: {
			destination: string;
			asset: StellarAsset | unknown;
			amount: string;
		}) => unknown;
	};
	StrKey: {
		isValidEd25519PublicKey: (value: string) => boolean;
		isValidEd25519SecretSeed: (value: string) => boolean;
		isValidMed25519PublicKey: (value: string) => boolean;
		decodeEd25519SecretSeed: (value: string) => Buffer | Uint8Array;
		decodeEd25519PublicKey: (value: string) => Buffer | Uint8Array;
		encodeEd25519PublicKey: (value: Buffer | Uint8Array) => string;
	};
	extractBaseAddress: (address: string) => string;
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
		account: StellarAccount | unknown,
		opts: {
			fee: string;
			networkPassphrase: string;
			timebounds?: { minTime: number; maxTime: number };
		},
	) => {
		addOperation: (op: unknown) => {
			addOperation: (op: unknown) => unknown;
			addMemo: (memo: unknown) => unknown;
			build: () => {
				sign: (kp: unknown) => void;
				toXDR: () => string;
				toXdr?: () => string;
				hash: () => Buffer;
				sequence: string;
				fee: string;
				source: string;
				operations: unknown[];
				signatures: unknown[];
			};
		};
		addMemo: (memo: unknown) => {
			addOperation: (op: unknown) => unknown;
			addMemo: (memo: unknown) => unknown;
			build: () => {
				sign: (kp: unknown) => void;
				toXDR: () => string;
				toXdr?: () => string;
				hash: () => Buffer;
				sequence: string;
				fee: string;
				source: string;
				operations: unknown[];
				signatures: unknown[];
			};
		};
		build: () => {
			sign: (kp: unknown) => void;
			toXDR: () => string;
			toXdr?: () => string;
			hash: () => Buffer;
			sequence: string;
			fee: string;
			source: string;
			operations: unknown[];
			signatures: unknown[];
		};
	}) & {
		fromXDR: (
			envelope: string,
			networkPassphrase: string,
		) => {
			sign: (kp: unknown) => void;
			toXDR: () => string;
			toXdr?: () => string;
			hash: () => Buffer;
			fee: string;
			source?: string;
			operations?: unknown[];
			signatures: unknown[];
			innerTransaction?: {
				sign: (kp: unknown) => void;
				toXDR: () => string;
				hash: () => Buffer;
				fee: string;
				operations: unknown[];
				signatures: unknown[];
			};
		};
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
	extractBaseAddress,
} = stellarBase as StellarBaseModule & {
	MuxedAccount: StellarBaseModule['MuxedAccount'];
	extractBaseAddress: StellarBaseModule['extractBaseAddress'];
};
