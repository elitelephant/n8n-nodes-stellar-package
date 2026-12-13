import { HorizonTransportError } from './types';

/**
 * Turn n8n expression results (number | string | …) into a plain decimal/text string.
 * Rejects missing values with a field-named message (no programmer TypeError).
 */
export function coerceToStringParam(
	value: unknown,
	fieldName: string,
	opts: { allowEmpty?: boolean } = {},
): string {
	if (value === undefined || value === null) {
		if (opts.allowEmpty) return '';
		throw new HorizonTransportError(`${fieldName} is empty`, { kind: 'invalid_parameter' });
	}
	if (typeof value === 'boolean') {
		throw new HorizonTransportError(`${fieldName} must be text or a number, not a boolean`, {
			kind: 'invalid_parameter',
		});
	}
	if (typeof value === 'bigint') {
		return value.toString();
	}
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) {
			throw new HorizonTransportError(`${fieldName} must be a finite number`, {
				kind: 'invalid_parameter',
			});
		}
		return numberToPlainDecimal(value);
	}
	if (typeof value === 'string') {
		return value.trim();
	}
	throw new HorizonTransportError(`${fieldName} must be text or a number`, {
		kind: 'invalid_parameter',
	});
}

/** Require a non-empty coerced string. */
export function requireStringParam(value: unknown, fieldName: string): string {
	const s = coerceToStringParam(value, fieldName);
	if (s === '') {
		throw new HorizonTransportError(`${fieldName} is empty`, { kind: 'invalid_parameter' });
	}
	return s;
}

/**
 * Time Limit (and similar): accept number or numeric text ("30"); blank → default.
 */
export function coerceTimeLimitSeconds(
	value: unknown,
	fieldName = 'Time Limit (Seconds)',
	defaultSeconds = 300,
): number {
	if (value === undefined || value === null) return defaultSeconds;
	if (typeof value === 'string' && value.trim() === '') return defaultSeconds;
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) {
			throw new HorizonTransportError(`${fieldName} must be a whole number of seconds`, {
				kind: 'invalid_time_bounds',
			});
		}
		return Math.floor(value);
	}
	if (typeof value === 'string') {
		const n = Number(value.trim());
		if (!Number.isFinite(n)) {
			throw new HorizonTransportError(
				`${fieldName} must be a whole number of seconds (got ${JSON.stringify(value)})`,
				{ kind: 'invalid_time_bounds' },
			);
		}
		return Math.floor(n);
	}
	throw new HorizonTransportError(`${fieldName} must be a whole number of seconds`, {
		kind: 'invalid_time_bounds',
	});
}

/**
 * Search Limit / Max Pages: accept number or numeric text; blank → default.
 */
export function coercePositiveIntParam(
	value: unknown,
	fieldName: string,
	defaultValue: number,
): number {
	if (value === undefined || value === null) return defaultValue;
	if (typeof value === 'string' && value.trim() === '') return defaultValue;
	let n: number;
	if (typeof value === 'number') {
		n = value;
	} else if (typeof value === 'string') {
		n = Number(value.trim());
	} else {
		throw new HorizonTransportError(`${fieldName} must be a positive whole number`, {
			kind: 'invalid_parameter',
		});
	}
	if (!Number.isFinite(n)) {
		throw new HorizonTransportError(`${fieldName} must be a positive whole number`, {
			kind: 'invalid_parameter',
		});
	}
	return Math.max(1, Math.floor(n));
}

/** Avoid scientific notation for typical Stellar amounts / memo ids. */
export function numberToPlainDecimal(n: number): string {
	if (Object.is(n, -0)) return '0';
	if (Number.isInteger(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER) {
		return String(n);
	}
	const asFixed = n.toFixed(7);
	if (!asFixed.includes('e') && !asFixed.includes('E')) {
		return asFixed.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
	}
	// Extreme magnitudes: fall back to locale plain form, then fixed.
	const localized = n.toLocaleString('en-US', {
		useGrouping: false,
		maximumFractionDigits: 20,
	});
	if (!/[eE]/.test(localized)) return localized;
	return asFixed.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}
