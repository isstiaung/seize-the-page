// Zips the extension folder into dist/tallshot-<version>.zip
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'extension/manifest.json'), 'utf8'));
const dist = path.join(root, 'dist');
fs.mkdirSync(dist, { recursive: true });
const zip = path.join(dist, `tallshot-${version}.zip`);
fs.rmSync(zip, { force: true });
// The zip unpacks into a tallshot/ folder, ready for "Load unpacked".
const stage = fs.mkdtempSync(path.join(dist, '.stage-'));
fs.cpSync(path.join(root, 'extension'), path.join(stage, 'tallshot'), { recursive: true });
execFileSync('zip', ['-qrX', zip, 'tallshot', '-x', '*.DS_Store'], { cwd: stage });
fs.rmSync(stage, { recursive: true, force: true });
console.log(path.relative(root, zip));
