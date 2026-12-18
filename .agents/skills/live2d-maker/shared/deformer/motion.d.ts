import type { MotionDocument, MotionRef, Motion3Curve, Motion3Document } from './types.js';

type Values = Record<string, number>;
export interface CompiledCurve extends Motion3Curve { ends: number[] }
export function parseMotion3(doc: Motion3Document): Motion3Document & { Curves: CompiledCurve[] };
export function evaluateMotion3Curve(curve: Motion3Curve, time: number, duration: number,
  loop?: boolean, areBeziersRestricted?: boolean): number;
export interface MotionTrackInfo {
  id: string;
  name: string;
  role: 'idle' | 'trigger';
  source: string;
  blend: 'overwrite' | 'add';
  loop: boolean;
  duration: number;
  playing: boolean;
  enabled: boolean;
  time: number;
  params: string[];
}
export interface MotionPlayer {
  idleEnabled: boolean;
  readonly playing: boolean;
  setIdleTrackEnabled(id: string, enabled: boolean): void;
  isIdleTrackEnabled(id: string): boolean;
  tracks(): MotionTrackInfo[];
  trigger(id: string): void;
  stop(id: string): void;
  reset(): void;
  step(dt: number): void;
  apply(values: Values, defaults?: Values): Values;
}
export function createMotionPlayer(motionsDoc: MotionDocument, animationsMap: ReadonlyMap<string, Motion3Document>): MotionPlayer;
export function mergeIdleMotions(entries: Array<{ ref: MotionRef; doc: Motion3Document }>, defaults?: Values): Motion3Document;
