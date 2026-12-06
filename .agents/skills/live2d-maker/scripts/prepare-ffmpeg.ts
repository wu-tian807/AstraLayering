import { ensureFFmpeg } from '../shared/ffmpeg.ts';
import { preparationMessage } from '../shared/preparation-progress.ts';

try {
  const executable = await ensureFFmpeg({
    report: event => console.log(preparationMessage(event)),
  });
  console.log(executable);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
