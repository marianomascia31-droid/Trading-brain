import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const destination = process.argv[2];
if (!destination) throw new Error('Uso: npm run preview:package -- <radice-staging>');
const root = fileURLToPath(new URL('../', import.meta.url));
const preview = join(resolve(destination), 'preview');
const html = await readFile(join(root, 'index.html'), 'utf8');
const head = '<head>';
if (!html.includes(head)) throw new Error('Tag head mancante');
await mkdir(resolve(destination), { recursive: true });
await mkdir(preview);
const staticAssets = ['src', 'icons', 'mobile.css', 'manifest.webmanifest', 'sw.js', 'pwa-assets.js'];
for (const name of staticAssets) {
  await cp(join(root, name), join(preview, name), { recursive: true, errorOnExist: true, force: false });
}
await writeFile(join(preview, 'index.html'), html.replace(head,
  head + '\n<meta name="trading-brain-storage" content="preview">'), { flag: 'wx' });
console.log(preview);
