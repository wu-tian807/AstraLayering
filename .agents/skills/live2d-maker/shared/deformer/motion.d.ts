import type { EvaluatedRigFrame, KraLayerSnapshot, ParameterDocument, VTubeDocument, MotionDocument, MotionRef, Motion3Curve, Motion3Document } from './types.js';

export interface MotionAppearance { opacity: number; parts: Map<string, number> }
export function partIdForLayer(uuid: string): string;
export function applyMotionAppearance(frame: EvaluatedRigFrame, layers: readonly KraLayerSnapshot[], appearance?: MotionAppearance): EvaluatedRigFrame;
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
  readonly fadeIn: number;
  readonly fadeOut: number;
  readonly parts: readonly string[];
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
  onEvent?: (event: { id: string; time: number; value: string; iteration: number }) => void;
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
  appearance(state?: MotionAppearance): MotionAppearance;
  apply(values: Values, defaults?: Values, tracking?: Values,
    trace?: (id: string, role: 'idle' | 'tracking' | 'trigger', value: number, name?: string) => void): Values;
}
export function triggerFile(id: string): string;
export function hotkeyFile(file: string): string;
export function ease(elapsed: number, duration: number): number;
type FileHotkey = { StopsOnLastFrame?: boolean; FadeSecondsAmount?: number; HotkeyID?: string };
export function hotkeysByFile(vtube: VTubeDocument | null | undefined, action: string): Map<string, FileHotkey>;
export function motionHotkeys(doc: MotionDocument, vtube?: VTubeDocument | null): Map<string, FileHotkey>;
export function standardParameterGroups(ids: Iterable<string>): { Target: 'Parameter'; Name: string; Ids: string[] }[];
export function createMotionPlayer(motionsDoc: MotionDocument, animationsMap: ReadonlyMap<string, Motion3Document>, vtube?: VTubeDocument | null, parameters?: ParameterDocument): MotionPlayer;
export function mergeIdleMotions(entries: Array<{ ref: MotionRef; doc: Motion3Document }>, defaults?: Values): Motion3Document;
