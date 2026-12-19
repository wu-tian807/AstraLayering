import type { StepStatus } from '../.agents/skills/live2d-maker/shared/step-chain.ts';
export type ExecutionStatus = 'unrecorded' | 'pending' | 'running' | 'throttled' | 'available' | 'done' | 'failed' | 'blocked' | 'interrupted' | 'saving' | 'unconfirmed' | 'skipped';
export function executionStatus(marker: StepStatus, observation?: { active?: boolean; failed?: boolean; waiting?: boolean }): ExecutionStatus;
export function aggregateStatus(values: (ExecutionStatus | undefined)[]): ExecutionStatus;
