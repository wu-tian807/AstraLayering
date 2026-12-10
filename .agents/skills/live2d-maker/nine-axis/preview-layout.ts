import type { PhysicsPose } from './view-tool.ts';
export { contactSheet, contactSheetLayout, escapeXml } from '../shared/preview-layout.ts';

export const poseParams = ({ x, y, z }: PhysicsPose) => ({ ParamAngleX: x, ParamAngleY: y, ParamAngleZ: z });
