// Fails unless every version matches (and matches the tag, if one is given):
//   node scripts/check-version.mjs [v1.2.3]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')).version;
const versions = { 'extension/manifest.json': read('extension/manifest.json'), 'package.json': read('package.json') };
const tag = process.argv[2];
if (tag) versions[`tag ${tag}`] = tag.replace(/^v/, '');
const distinct = new Set(Object.values(versions));
if (distinct.size !== 1) {
  console.error('Version mismatch:', versions);
  process.exit(1);
}
console.log(`Version ${[...distinct][0]} is consistent`);
