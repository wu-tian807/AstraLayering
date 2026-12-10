import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join } from 'node:path';
import lockfile from 'proper-lockfile';
import { fromTaskPath, toTaskPath } from '../task-paths.ts';
import { closedPathPoints, svgHeader } from './alpha-trace.ts';
import type { Canvas } from './svg-render.ts';

export type ContourPaths = { taskRoot: string; stepDir: string };

export async function contourInput({ taskRoot, stepDir }: ContourPaths, path: string) {
  if (typeof path !== 'string' || !path.trim()) throw Error('Expected an image path');
  return readFile(fromTaskPath(taskRoot, path)).catch(error => {
    if (error.code !== 'ENOENT' || isAbsolute(path)) throw error;
    return readFile(fromTaskPath(fromTaskPath(taskRoot, stepDir), path));
  });
}

export async function withContourSvg<T>({ taskRoot, stepDir }: ContourPaths, path: string, run: (file: string) => Promise<T>) {
  if (typeof path !== 'string' || extname(path).toLowerCase() !== '.svg') throw Error('Expected an SVG path');
  const step = fromTaskPath(taskRoot, stepDir), taskPath = fromTaskPath(taskRoot, path);
  if (isAbsolute(toTaskPath(taskRoot, step))) throw Error('Step directory must be inside the task');
  const candidate = isAbsolute(path) || !isAbsolute(toTaskPath(step, taskPath)) ? taskPath : fromTaskPath(step, path);
  const inside = toTaskPath(step, candidate);
  if (isAbsolute(inside) || inside === '.') throw Error('SVG must be inside the step directory');
  const file = join(step, inside);
  await mkdir(step, { recursive: true });
  const root = await realpath(taskRoot);
  const physicalStep = await realpath(step);
  if (isAbsolute(toTaskPath(root, physicalStep))) throw Error('Step directory resolves outside the task');
  const parent = dirname(file);
  // Reject symlinks in the output path before creating missing parents.
  for (let current = parent; current !== step; current = dirname(current)) {
    const entry = await lstat(current).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (entry && !entry.isDirectory()) throw Error('SVG parent must be a plain directory inside the step');
  }
  await mkdir(parent, { recursive: true });
  const release = await lockfile.lock(file, { realpath: false, retries: { retries: 30, minTimeout: 100, factor: 1 } });
  try {
    const entry = await lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (entry && !entry.isFile()) throw Error('SVG must be a regular file');
    return await run(file);
  } finally { await release(); }
}

export function simplifyTolerance(value: number | undefined) {
  const tolerance = value ?? 0.75;
  if (!Number.isFinite(tolerance) || tolerance < 0) throw Error('simplifyPx must be nonnegative');
  return tolerance;
}

export function contourMetadata(d: string) {
  if (!d) throw Error('The contour has no filled pixels');
  const paths = closedPathPoints(d);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity, vertices = 0;
  for (const points of paths) for (const [x, y] of points) {
    left = Math.min(left, x); top = Math.min(top, y);
    right = Math.max(right, x); bottom = Math.max(bottom, y);
    vertices++;
  }
  return { d, bounds: [left, top, right, bottom], subpaths: paths.length, vertices };
}

export function contourSvg(canvas: Canvas, d: string) {
  return `${svgHeader(canvas)}<path fill="#5797d8" fill-rule="evenodd" d="${d}"/></svg>\n`;
}
