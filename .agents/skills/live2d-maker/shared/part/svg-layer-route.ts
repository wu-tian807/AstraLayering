import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { partSteps } from '../step-paths.js';

export const svgLayerRouteFile = 'layering-route.json';
export const svgLayerRoute = 'svg-layer-v1';
export const svgLayerSession = { initial: partSteps.initial, groups: partSteps.children, draw: partSteps.outline } as const;

export function usesSvgLayers(directory: string, requested = false): boolean {
  const file = join(directory, svgLayerRouteFile);
  if (existsSync(file)) {
    const route = JSON.parse(readFileSync(file, 'utf8')).route;
    if (route !== svgLayerRoute && route !== 'legacy') throw new Error('未知人物分层路线。');
    return route === svgLayerRoute;
  }
  return requested && ![partSteps.initial, partSteps.outline, 'groups.json'].some(path => existsSync(join(directory, path)));
}

export function svgLayerSessionForStep(step: string): string | undefined {
  const name = step.split('/')[0];
  if (name === partSteps.outline) return svgLayerSession.draw;
  if (name === partSteps.initial) return svgLayerSession.initial;
  if (name === partSteps.children) return svgLayerSession.groups;
}
