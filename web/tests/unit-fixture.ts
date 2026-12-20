import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { sectionSteps } from '../progress.js';
import { putFile, recordStep } from './execution-fixture.ts';
import { clothingPreparationStep, partFiles, partSteps, type PartStep } from '../../.agents/skills/live2d-maker/shared/step-paths.js';
import { knowledgeSteps } from '../../.agents/skills/live2d-maker/shared/knowledge-steps.ts';
import { headAngleModelStep, headHairStep, nineAxisHairRounds, nineAxisModelRounds } from '../../.agents/skills/live2d-maker/shared/nine-axis.ts';

export function expectedRounds(section: string, step: string) {
  if (section === 'nine-axis' && step === headAngleModelStep) return [...nineAxisModelRounds];
  if (section === 'nine-axis' && step === headHairStep) return [...nineAxisHairRounds];
  const continuation = knowledgeSteps.find(item => item.section === section && item.step === step)?.mainContinuation;
  return continuation?.length ? ['initial', ...continuation] : undefined;
}

const sections = ['part-layering', 'raster-layering', 'clothing-part-layering', 'clothing-raster-layering',
  'character-assembly', 'shadow', 'nine-axis', 'body-nine-axis', 'facial-rig', 'normal-depth', 'default-motion'];

// Real on-disk request and assignment formats. No model, CLI or network calls.
export async function seedUnits(root: string, picture: Buffer) {
  const expected: { node: string; phase: string; count: number }[] = [];
  await putFile(root, 'clothing.png', picture);
  for (const [index, steps] of sectionSteps.entries()) {
    const section = sections[index];
    const parts = section.endsWith('part-layering');
    if (parts) {
      const paths = partFiles(section);
      const groups = ['front', 'back'].map(id => ({ id, groups: [{ id: id + '/piece', kind: 'part' }] }));
      await putFile(root, paths.groups, { groups });
      for (const { id } of groups.flatMap(group => [group, ...group.groups])) {
        await putFile(root, paths.parts + '/' + id + '.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="6" fill="teal"/></svg>');
      }
    }
    for (const step of steps.flatMap(s => parts && s.children.length ? s.children : [s])) {
      const phase = step.id;
      const key = section + '/' + (phase === 'clothing' ? clothingPreparationStep : parts ? partSteps[phase as PartStep]
        : index === 5 ? 'step01_mask' : index === 9 ? 'step01_normal-depth' : phase);
      const layer = phase === 'outline' || phase === 'children';
      const node = index + ':' + (layer ? 'layers' : phase);
      if (layer) {
        for (const depth of [1, 2]) {
          const work = await recordStep(root, key + '/depth0' + depth, 'completed');
          for (const target of ['front', 'back']) {
            const a = await work.agent(step.title, target, [depth === 1 ? target : target + '/piece']);
            await putFile(root, a.request + '/result.json', { status: 'completed', finalResponse: `第 ${depth} 层 · ${target} · ${step.title}` });
            await putFile(root, a.workspace + '/draft.png', picture);
          }
        }
        expected.push({ node, phase, count: 4 });
        continue;
      }
      const review = section.endsWith('raster-layering') && phase === 'step01';
      const ids = review ? ['draw', 'review-01', 'repair-01', 'review-02'] : expectedRounds(section, phase) ?? ['main'];
      const work = await recordStep(root, key, 'completed');
      const painter = await work.agent(step.title, ids[0]);
      for (const [order, id] of ids.entries()) {
        const reviewer = id.startsWith('review-');
        const a = reviewer ? await work.agent(step.title, id) : painter;
        const member = reviewer || order === 0 ? a.member : { ...a.member, id, requestId: randomUUID() };
        if (!reviewer && order) work.execution.units.push(member);
        const { assignment, requestId } = member;
        const request = dirname(a.request) + '/' + requestId;
        const scope = { executionId: work.execution.executionId, assignment, unit: id };
        await putFile(root, request + '/request.json', { requestId, task: { scope, name: step.title } });
        const image = a.workspace + '/views/' + id + '.png';
        await putFile(root, image, picture);
        if (reviewer) {
          member.role = 'review';
          const result = order === 1 ? { verdict: 'revise', summary: '发现一处接缝。', issues: [{ id: '01', description: '补齐轮廓边缘。' }] }
            : { verdict: 'pass', summary: '修复后轮廓已衔接。' };
          await putFile(root, request + '/review.json', { tool: 'submit_review', requestId, scope, result: { ...result, evidence: [image] } });
        } else {
          if (id === 'repair-01') member.repairsUsed = 1;
          await putFile(root, request + '/result.json', { status: 'completed', finalResponse: `${step.title} · 第 ${order + 1} 轮（模拟）` });
        }
      }
      await work.save();
      expected.push({ node, phase, count: ids.length });
    }
  }
  return expected;
}
