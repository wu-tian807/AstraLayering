import type { ParameterDocument, PhysicsDocument, Vec2 } from './types.js';

type Parameters = Record<string, number>;
export interface PhysicsSnapshot {
  readonly groups: readonly {
    readonly id: string;
    readonly particles: readonly {
      readonly position: Readonly<Vec2>;
      readonly velocity: Readonly<Vec2>;
    }[];
    /** Signed angles in radians, in group output order, before scaling and weighting. */
    readonly outputs: readonly number[];
  }[];
}

export class PhysicsRuntime {
  constructor(physicsDoc: PhysicsDocument, parameterDoc: ParameterDocument);
  stabilize(params: Parameters): Parameters;
  /** dt in seconds. Fixed-rate solves retain the remainder and publish the latest angles. */
  step(params: Parameters, dt: number, forces?: { gravity: Vec2; wind: Vec2 }): Parameters;
  reset(params?: Parameters): Parameters;
  snapshot(): PhysicsSnapshot;
}
export function createPhysicsRuntime(physicsDoc: PhysicsDocument, parameterDoc: ParameterDocument): PhysicsRuntime;
