// Sets the version everywhere it lives: npm run set-version 1.2.3
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version || '')) {
  console.error('Usage: npm run set-version <major.minor.patch>');
  process.exit(1);
}
for (const file of ['extension/manifest.json', 'package.json']) {
  const p = path.join(root, file);
  const json = JSON.parse(fs.readFileSync(p, 'utf8'));
  json.version = version;
  fs.writeFileSync(p, `${JSON.stringify(json, null, 2)}\n`);
  console.log(`${file} -> ${version}`);
}
