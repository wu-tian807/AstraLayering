import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sectionKnowledgeDirectory } from '../../shared/knowledge.ts';
import type { RigToolContext } from '../../shared/tools/rig-context.ts';
import { createParameterBindingTool } from '../../shared/tools/rig-parameter.ts';

export function createBindHeadParameterTool(context: RigToolContext) {
  const tool = createParameterBindingTool(context, {
    name: 'bind_head_parameter',
    toolOverridesDir: fileURLToPath(new URL('.', import.meta.url)),
    allowedParameters: ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ'],
    allowedBindings: ['headXY', 'headRollZ'],
    allowDefineParameter: true,
    allowedModes: ['primary'],
    allowedInterpolations: ['linear'],
    forcedSource: 'head-xy',
  });
  const description = readFileSync(join(sectionKnowledgeDirectory('nine-axis'), 'tools', tool.name, 'description.md'), 'utf8').trim();
  return { ...tool, description };
}
