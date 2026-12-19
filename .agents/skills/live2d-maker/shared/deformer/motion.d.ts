import type { VTubeDocument, MotionDocument, MotionRef, Motion3Curve, Motion3Document } from './types.js';

type Values = Record<string, number>;
export interface CompiledCurve extends Motion3Curve { ends: number[] }
export function parseMotion3(doc: Motion3Document): Motion3Document & { Curves: CompiledCurve[] };
export function evaluateMotion3Curve(curve: Motion3Curve, time: number, duration: number,
  loop?: boolean, areBeziersRestricted?: boolean): number;
export interface MotionTrackDescriptor {
  readonly id: string;
  readonly name: string;
  readonly role: 'idle' | 'trigger';
  readonly source: string;
  readonly blend: 'override' | 'add';
  readonly loop: boolean;
  readonly duration: number;
  readonly hold?: boolean;
  readonly params: readonly string[];
}
export interface MotionTrackState {
  id: string;
  role: 'idle' | 'trigger';
  enabled: boolean;
  playing: boolean;
  held?: boolean;
  time: number;
}
export interface MotionTrackInfo extends Omit<MotionTrackDescriptor, 'params'> {
  params: string[];
  enabled: boolean;
  playing: boolean;
  held?: boolean;
  time: number;
}
export interface MotionPlayer {
  idleEnabled: boolean;
  readonly playing: boolean;
  restartIdle(): void;
  setIdleTrackEnabled(id: string, enabled: boolean): void;
  isIdleTrackEnabled(id: string): boolean;
  descriptors(): readonly MotionTrackDescriptor[];
  state(): MotionTrackState[];
  tracks(): MotionTrackInfo[];
  trigger(id: string): void;
  stop(id: string): void;
  reset(): void;
  step(dt: number): void;
  apply(values: Values, defaults?: Values): Values;
}
export function triggerFile(id: string): string;
export function hotkeyFile(file: string): string;
export function createMotionPlayer(motionsDoc: MotionDocument, animationsMap: ReadonlyMap<string, Motion3Document>, vtube?: VTubeDocument | null): MotionPlayer;
export function mergeIdleMotions(entries: Array<{ ref: MotionRef; doc: Motion3Document }>, defaults?: Values): Motion3Document;
