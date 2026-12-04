import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const { ASTRA_CI_RUNNER_IMAGE, GITHUB_ENV, GITHUB_OUTPUT, ImageVersion, RUNNER_TEMP } = process.env;
if (!ImageVersion) {
  console.log('::notice::No runner image version is available. Native tool caching is disabled for this runner.');
}
const { dependencies } = JSON.parse(readFileSync('package.json', 'utf8'));
const js = join(RUNNER_TEMP, 'astra-ci-js');
const native = join(RUNNER_TEMP, 'astra-ci-native');
const chromium = join(RUNNER_TEMP, 'astra-ci-chromium');

appendFileSync(GITHUB_ENV, [
  'ASTRA_CI_JS=' + js,
  'ASTRA_CI_NATIVE=' + native,
  'PLAYWRIGHT_BROWSERS_PATH=' + chromium,
  '',
].join('\n'));
appendFileSync(GITHUB_OUTPUT, [
  'js=' + js,
  'native=' + native,
  'chromium=' + chromium,
  'runner_image=' + ASTRA_CI_RUNNER_IMAGE,
  'image_version=' + (ImageVersion ?? ''),
  'playwright=' + dependencies.playwright,
  '',
].join('\n'));
