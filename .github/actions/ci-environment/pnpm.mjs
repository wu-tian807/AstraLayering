import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const version = '10.33.0';
const sha512 = 'EFaLtKavtYyes2MNqQzJUWQXq+vT+rvmc58K55VyjaFJHp21pUTHatjrdXD1xLs9bGN7LLQb/c20f6gjyGSTGQ==';
const { packageManager } = JSON.parse(await readFile('package.json', 'utf8'));
if (packageManager !== 'pnpm@' + version) {
  throw new Error('Update the CI pnpm version and tarball digest to match package.json');
}

async function downloadTarball() {
  const url = 'https://registry.npmjs.org/pnpm/-/pnpm-' + version + '.tgz';
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('HTTP ' + response.status + ' from ' + url);
      }
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (attempt === 3) throw new Error('Could not download the pinned pnpm tarball', { cause: error });
      console.warn('pnpm tarball download failed, retrying:', error);
      await wait(attempt * 2_000);
    }
  }
}

const cacheHit = process.env.ASTRA_CI_JS_HIT === 'true';
const cache = process.env.ASTRA_CI_JS;
const file = join(cache, 'pnpm.tgz');
const tarball = cacheHit ? await readFile(file) : await downloadTarball();
if (createHash('sha512').update(tarball).digest('base64') !== sha512) {
  throw new Error('The pnpm tarball does not match the pinned SHA-512 digest');
}
if (!cacheHit) {
  await mkdir(cache, { recursive: true });
  await writeFile(file, tarball);
}
