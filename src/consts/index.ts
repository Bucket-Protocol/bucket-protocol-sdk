import { normalizeSuiAddress } from '@mysten/sui/utils';

export * from './entry.js';
export * from './lazer.js';
export * from './lst.js';
export * from './supra.js';

export const DUMMY_ADDRESS = normalizeSuiAddress('0x0');

export const FLOAT_OFFSET = 10n ** 9n;
export const DOUBLE_OFFSET = 10n ** 18n;
