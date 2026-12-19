import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDriveGraph } from '../studio/drive-graph.js';
import { createMotionPlayer } from '../../.agents/skills/live2d-maker/shared/deformer/motion.js';

const clip = (id: string, value: number, duration = 4) => ({
  Version: 3 as const,
  Meta: {
    Duration: duration, Fps: 30, Loop: true, AreBeziersRestricted: true,
    CurveCount: 1, TotalSegmentCount: 1, TotalPointCount: 2, UserDataCount: 0, TotalUserDataSize: 0,
  },
  Curves: [{ Target: 'Parameter' as const, Id: id, Segments: [0, value, 0, duration, value] }],
});

test('buildDriveGraph classifies passive, active, and mixed cascading groups while keeping triggers out of active classification', () => {
  const motions = {
    version: 1,
    kind: 'motions',
    motions: [
      { id: 'breath', name: '呼吸', role: 'idle', source: 'breath' },
      { id: 'wave', name: '挥手', role: 'trigger', source: 'wave' },
    ],
  };
  const animations = new Map([
    ['breath', clip('ParamBreath', 1, 4)],
    ['wave', clip('ParamAngleX', 15, 2)],
  ]);
  const physics = {
    groups: [
      { id: 'hair_root', inputs: [{ param: 'ParamAngleX' }], outputs: [{ param: 'ParamHairRoot' }] },
      { id: 'hair_tip', inputs: [{ param: 'ParamHairRoot' }], outputs: [{ param: 'ParamHairTip' }] },
      { id: 'skirt', inputs: [{ param: 'ParamBodyAngleX' }, { param: 'ParamBreath' }], outputs: [{ param: 'ParamSkirt' }] },
      { id: 'skirt_hem', inputs: [{ param: 'ParamSkirt' }], outputs: [{ param: 'ParamSkirtHem' }] },
      { id: 'ear_idle', inputs: [{ param: 'ParamBreath' }], outputs: [{ param: 'ParamEarIdle' }] },
    ],
  };

  const graph = buildDriveGraph({ motions, animations, physics });
  // Trigger animation touching ParamAngleX must NOT misclassify passive hair groups as active.
  assert.equal(graph.kindOfGroup('hair_root'), 'passive');
  assert.equal(graph.kindOfGroup('hair_tip'), 'passive');
  assert.equal(graph.kindOfGroup('skirt'), 'mixed');
  assert.equal(graph.kindOfGroup('skirt_hem'), 'mixed');
  assert.equal(graph.kindOfGroup('ear_idle'), 'active');
  assert.deepEqual(graph.counts(), { all: 5, passive: 2, active: 1, mixed: 2 });

  // Both idle and trigger lookups include direct + cascaded downstream groups.
  assert.deepEqual(graph.groupsOfMotion('breath').direct.map(g => g.id), ['skirt', 'ear_idle']);
  assert.deepEqual(graph.groupsOfMotion('breath').downstream.map(g => g.id), ['skirt_hem']);
  assert.deepEqual(graph.groupsOfMotion('wave').direct.map(g => g.id), ['hair_root']);
  assert.deepEqual(graph.groupsOfMotion('wave').downstream.map(g => g.id), ['hair_tip']);
});

test('createMotionPlayer keeps enabled/playing distinct, uses override blend, and restartIdle preserves triggers and disabled idle tracks', () => {
  const player = createMotionPlayer(
    {
      version: 1,
      kind: 'motions',
      motions: [
        { id: 'breath', name: '呼吸', role: 'idle', source: 'breath', fadeIn: 0 },
        { id: 'ear', name: '猫耳偶发', role: 'idle', source: 'ear', blend: 'add', fadeIn: 0 },
        { id: 'badge', name: '隐藏徽章', role: 'trigger', source: 'badge', fadeIn: 0, fadeOut: 0 },
      ],
    },
    new Map([
      ['breath', clip('ParamBreath', 1, 4)],
      ['ear', clip('ParamEar', 0.5, 8)],
      ['badge', clip('ParamBadge', 1, 2)],
    ]),
  );

  const descs = player.descriptors();
  assert.equal(descs.find(d => d.id === 'breath')?.blend, 'override');
  assert.equal(descs.find(d => d.id === 'ear')?.blend, 'add');

  // Disable one idle track, advance time, start a trigger track, then restartIdle().
  player.setIdleTrackEnabled('ear', false);
  player.step(1.5);
  player.trigger('badge');
  player.step(0.5);
  player.restartIdle();

  const byId = new Map(player.state().map(s => [s.id, s]));
  assert.equal(byId.get('breath')?.enabled, true);
  assert.equal(byId.get('breath')?.playing, true);
  assert.equal(byId.get('breath')?.time, 0);
  assert.equal(byId.get('ear')?.enabled, false);
  assert.equal(byId.get('ear')?.playing, false);
  assert.equal(byId.get('badge')?.playing, true);
  assert.equal(byId.get('badge')?.time, 0.5);

  // Toggling global idleEnabled off keeps per-track enabled=true while playing=false.
  player.idleEnabled = false;
  const paused = new Map(player.state().map(s => [s.id, s]));
  assert.equal(paused.get('breath')?.enabled, true);
  assert.equal(paused.get('breath')?.playing, false);
});
