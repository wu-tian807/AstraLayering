import { ensureChromium } from '../shared/chromium.ts';

if (import.meta.main) console.log('Chromium 已准备', await ensureChromium());
