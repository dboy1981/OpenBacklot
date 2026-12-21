import { createHash } from 'node:crypto';

export const LOTTIE_RUNTIME_ID = 'runtime-lottie-light';
export const LOTTIE_VERSION = '5.13.0';
const PLAYER_SHA = '9588432bec30c8ef8200bac4a67d8aaad881047bc2a6c9fa624d90ec96402410';
const LICENSE_SHA = '9d8d4d8b4bb99572ee8b51025a30b8493d949798cac465c6c15b1b29420bcb06';
const matches = (buf, hash) => Buffer.isBuffer(buf) && createHash('sha256').update(buf).digest('hex') === hash;
export const verifiedPlayer = bytes => matches(bytes, PLAYER_SHA);
export const verifiedRuntime = (player, license) => verifiedPlayer(player) && matches(license, LICENSE_SHA);
