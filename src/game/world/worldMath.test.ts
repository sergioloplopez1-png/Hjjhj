import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_WORLD_SEED,
  createMulberry32,
  setWorldSeed,
  smoothstep5,
} from './seed.ts';
import {
  HORIZON_OUTER_RADIUS,
  PLAYABLE_RADIUS,
  POI_TERRACE_PADS,
  getGroundHeight,
  sampleTerrain,
} from './terrainField.ts';
import {
  SWAMP_CENTER,
  WORLD_POI_COORDS,
  queryRiver,
  querySwampAndLake,
  queryTrail,
} from './splinesAndWater.ts';
import { BIOME_LABELS_ES, type BiomeId } from './biomes.ts';
import { WorldCollisionIndex } from './worldCollision.ts';

test('deterministic PRNG and seed switching yield reproducible heightfields', () => {
  const rngA = createMulberry32(42);
  const rngB = createMulberry32(42);
  for (let i = 0; i < 10; i++) {
    assert.equal(rngA(), rngB());
  }

  setWorldSeed(DEFAULT_WORLD_SEED);
  const h1 = getGroundHeight(245, -180);
  const h2 = getGroundHeight(245, -180);
  assert.equal(h1, h2);

  setWorldSeed(133799);
  const hOther = getGroundHeight(245, -180);
  assert.notEqual(h1, hOther, 'Changing seed should alter geomorphology outside anchor basin');

  // Restore default seed for subsequent deterministic checks
  setWorldSeed(DEFAULT_WORLD_SEED);
  assert.equal(getGroundHeight(245, -180), h1);
});

test('quintic smoothstep5 is strictly C2 bounded [0,1]', () => {
  assert.equal(smoothstep5(0, 1, -1), 0);
  assert.equal(smoothstep5(0, 1, 0), 0);
  assert.equal(smoothstep5(0, 1, 0.5), 0.5);
  assert.equal(smoothstep5(0, 1, 1), 1);
  assert.equal(smoothstep5(0, 1, 2), 1);
});

test('terrain heightfield is finite across 1.36 km valley and 3.9 km horizon mountains', () => {
  const centerH = getGroundHeight(0, 0);
  assert.ok(Number.isFinite(centerH));
  for (let x = -PLAYABLE_RADIUS; x <= PLAYABLE_RADIUS; x += 85) {
    for (let z = -PLAYABLE_RADIUS; z <= PLAYABLE_RADIUS; z += 85) {
      const s = sampleTerrain(x, z);
      assert.ok(Number.isFinite(s.height), `Non-finite height at ${x},${z}`);
      assert.ok(Number.isFinite(s.slope) && s.slope >= 0 && s.slope <= 1);
      assert.ok(s.normalY > 0, `Normal must point upward at ${x},${z}`);
    }
  }
  // Outer horizon peaks rise dramatically above valley center
  const farPeak = getGroundHeight(HORIZON_OUTER_RADIUS - 120, 0);
  assert.ok(farPeak > centerH + 60, `Expected horizon mountains >> valley floor, got ${farPeak}`);
});

test('quintic SDF POI terraces flatten pads cleanly so structures never float or bury', () => {
  for (const pad of POI_TERRACE_PADS) {
    const c = getGroundHeight(pad.x, pad.z);
    const e = getGroundHeight(pad.x + pad.innerR * 0.65, pad.z);
    const n = getGroundHeight(pad.x, pad.z - pad.innerR * 0.65);
    assert.ok(
      Math.abs(c - pad.targetY) < 0.35,
      `Pad ${pad.id} center height ${c.toFixed(2)} drifted from target ${pad.targetY}`
    );
    assert.ok(Math.abs(e - c) < 0.45, `Pad ${pad.id} east edge not level`);
    assert.ok(Math.abs(n - c) < 0.45, `Pad ${pad.id} north edge not level`);
  }
});

test('hydrology carves river & swamp channels below water surface and trails stay connected', () => {
  const rv = queryRiver(WORLD_POI_COORDS.bridge_south.x, WORLD_POI_COORDS.bridge_south.z);
  assert.ok(rv.inWater, 'South bridge should span the stream channel');
  const bedH = getGroundHeight(WORLD_POI_COORDS.bridge_south.x, WORLD_POI_COORDS.bridge_south.z);
  assert.ok(bedH < rv.waterY - 0.5, `Stream bed (${bedH.toFixed(2)}) must be carved below waterY (${rv.waterY.toFixed(2)})`);

  const sw = querySwampAndLake(SWAMP_CENTER.x, SWAMP_CENTER.z);
  assert.ok(sw.mask > 0.85, 'Swamp center must register high swamp mask');
  assert.ok(getGroundHeight(SWAMP_CENTER.x, SWAMP_CENTER.z) < SWAMP_CENTER.waterY);

  assert.ok(queryTrail(WORLD_POI_COORDS.spawn.x, WORLD_POI_COORDS.spawn.z).mask > 0.7);
  assert.ok(queryTrail(WORLD_POI_COORDS.crypt_ruins.x, WORLD_POI_COORDS.crypt_ruins.z).mask > 0.5);
  assert.ok(queryTrail(WORLD_POI_COORDS.fire_lookout.x, WORLD_POI_COORDS.fire_lookout.z).mask > 0.5);
});

test('all 6 boreal horror biomes are reachable across the valley map', () => {
  const probes: Array<[number, number]> = [
    [160, 40], // ancient_forest
    [WORLD_POI_COORDS.cabin_ranger.x, WORLD_POI_COORDS.cabin_ranger.z], // cabin_clearing
    [WORLD_POI_COORDS.cemetery.x, WORLD_POI_COORDS.cemetery.z], // cemetery_hollow
    [WORLD_POI_COORDS.bridge_south.x, WORLD_POI_COORDS.bridge_south.z], // rocky_ravine
    [SWAMP_CENTER.x, SWAMP_CENTER.z], // swamp_marsh
    [WORLD_POI_COORDS.overlook.x, WORLD_POI_COORDS.overlook.z], // high_ridge
  ];
  const seen = new Set<BiomeId>();
  for (const [px, pz] of probes) {
    const s = sampleTerrain(px, pz);
    seen.add(s.biomes.dominant);
    assert.ok(BIOME_LABELS_ES[s.biomes.dominant].length > 0);
  }
  assert.equal(seen.size, 6, `Expected all 6 biomes reachable, saw: ${[...seen].join(', ')}`);
});

test('spatial hash collision index supports O(1) chunk registration, elevated decks, and perimeter pushback', () => {
  const col = new WorldCollisionIndex();
  col.registerChunkColliders('1,2', [{ x: 100, z: 160, r: 0.5, kind: 'tree' }]);
  assert.equal(col.queryColliders(100, 160, 2).circles.length, 1);
  assert.equal(col.queryColliders(-100, -160, 2).circles.length, 0);

  col.unregisterChunk('1,2');
  assert.equal(col.queryColliders(100, 160, 2).circles.length, 0);

  col.addDeck({
    id: 'test_bridge',
    cx: 50,
    cz: 50,
    rotY: 0,
    halfLen: 8,
    halfWid: 2,
    yStart: 3.0,
    yEnd: 7.0,
    surface: 'wood',
    isRamp: true,
    stepUpLimit: 5,
  });
  const mid = col.sampleDeckAt(50, 50, 4.5);
  assert.ok(mid !== null && Math.abs(mid.y - 5.0) < 0.05);
  assert.equal(mid?.surface, 'wood');

  const pushed = col.applyPerimeterConstraint(PLAYABLE_RADIUS + 100, 0);
  assert.equal(pushed.pushed, true);
  assert.ok(Math.hypot(pushed.x, pushed.z) < PLAYABLE_RADIUS);
});
