import { parseArgs } from 'node:util';
import { ensureUpscayl, supportsUpscayl } from '../shared/upscayl.ts';

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log('pnpm build:upscayl\n准备当前平台的 Upscayl 超分二进制（缓存于 data/upscayl/<platform>/）。仅支持 macOS 与 Windows x64。');
  } else {
    const platform = `${process.platform}-${process.arch}`;
    if (!supportsUpscayl(platform)) {
      console.log(`当前平台 ${platform} 不支持 Upscayl 超分，跳过准备。`);
    } else {
      let lastMessage = '';
      const executable = await ensureUpscayl({
        report({ state, message }) {
          const line = `[upscayl:${state}] ${message}`;
          if (line !== lastMessage) {
            console.error(line);
            lastMessage = line;
          }
        },
      });
      console.log(executable);
    }
  }
}
