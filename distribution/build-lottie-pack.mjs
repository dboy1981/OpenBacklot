// Input: unpacked npm pack --ignore-scripts lottie-web@5.13.0. Never execute package code.
import fs from 'node:fs';
import path from 'node:path';
import { buildZip } from '../packages/media/zip.js';
import { LOTTIE_RUNTIME_ID, LOTTIE_VERSION, verifiedRuntime } from '../packages/project/lottie-runtime.js';
import { ASSET_PACK_FORMAT } from '../packages/project/asset-pack.js';

const source = process.argv[2];
if (!source) throw new Error('Usage: node distribution/build-lottie-pack.mjs <unpacked package directory>');
const player = fs.readFileSync(path.join(source, 'build/player/lottie_light.min.js'));
const license = fs.readFileSync(path.join(source, 'LICENSE.md'));
if (!verifiedRuntime(player, license)) throw new Error('Unexpected lottie-web light or license checksum');
const manifest = {
  format: ASSET_PACK_FORMAT, id: LOTTIE_RUNTIME_ID, name: 'Lottie Light (SVG)',
  version: LOTTIE_VERSION, author: 'Bodymovin', license: 'MIT',
  description: 'https://github.com/airbnb/lottie-web · Offline SVG player without expressions',
  items: [{ type: 'lottie_runtime', file: 'player.txt' }]
};
const out = new URL('../resources/', import.meta.url);
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(new URL(LOTTIE_RUNTIME_ID + '.obpack.zip', out), buildZip([
  { name: 'manifest.json', data: JSON.stringify(manifest, null, 2) },
  { name: 'player.txt', data: player }, { name: 'LICENSE.md', data: license }
]));
