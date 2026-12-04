import { join } from 'node:path';
import lockfile from 'proper-lockfile';

const options = (directory: string) => ({ lockfilePath: join(directory, '.runner.lock') });

export async function acquireBodyPlanLock(directory: string) {
  try { return await lockfile.lock(directory, options(directory)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOCKED') throw Error('身体方案正在运行，不能重复启动', { cause: error });
    throw error;
  }
}

export const bodyPlanRunning = (directory: string) => lockfile.check(directory, options(directory));
