import { resolve } from 'node:path';
import { ensurePython } from '../shared/python.ts';
import { preparationMessage } from '../shared/preparation-progress.ts';

function parseArgs(argv: readonly string[]): { root?: string; platform?: string } {
  const options: { root?: string; platform?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--root' && argv[i + 1]) options.root = resolve(argv[++i]!);
    else if (arg === '--platform' && argv[i + 1]) options.platform = argv[++i]!;
    else if (arg === '--help' || arg === '-h') {
      console.log('node scripts/prepare-python.ts [--root <dir>] [--platform <platform-arch>]');
      process.exit(0);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
}

if (import.meta.main) {
  const services = parseArgs(process.argv.slice(2));
  const executable = await ensurePython(
    { report: event => console.error(preparationMessage(event)) },
    services,
  );
  console.log(executable);
}
