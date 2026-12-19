/**
 * Catmull-Rom trail network SDF, wagon-rut cross-section profile,
 * carved river/ravine hydrology splines, flow-tangent field, and dark swamp basin.
 */

import { clamp, smoothstep5, valueNoise2D } from './seed';

export interface Vec2 {
  x: number;
  z: number;
}

export interface RiverSamplePt {
  x: number;
  z: number;
  waterY: number;
  halfWidth: number;
  bankWidth: number;
  depth: number;
  tx: number; // unit tangent X (downstream flow direction)
  tz: number; // unit tangent Z
  arcS: number; // cumulative distance along stream (meters)
}

export interface TrailSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  width: number;
  isMain: boolean;
}

export interface RiverQuery {
  dist: number;       // unsigned distance to river centerline
  halfWidth: number;  // water half-width at nearest point
  bankWidth: number;  // full carved valley bank half-width
  waterY: number;     // interpolated water surface height
  depth: number;      // max channel bed depth below waterY
  tx: number;         // unit downstream tangent X
  tz: number;         // unit downstream tangent Z
  signedSide: number; // -1..1 across river
  arcS: number;
  inWater: boolean;
  waterDepth: number; // depth below waterY at query point (>0 means submerged)
}

export interface SwampQuery {
  mask: number;       // 0 = dry, 1 = deep swamp heart
  shoreMask: number;  // 0..1 shoreline band for reeds & mud
  waterY: number;     // flat swamp water elevation
  bedDepth: number;   // target carving depth below waterY
}

export interface TrailQuery {
  dist: number;
  mask: number;       // 0 = off trail, 1 = center of packed dirt/gravel trail
  rutDepth: number;   // subtle double wagon-rut depression in meters (0..0.11)
  edgeLitter: number; // 0..1 leaf litter/gravel fade band along margins
  isMain: boolean;
}

/** Evaluated Catmull-Rom 2D spline helper. */
export function sampleCatmullRom2D(pts: readonly Vec2[], tNorm: number): Vec2 {
  const n = pts.length;
  if (n === 0) return { x: 0, z: 0 };
  if (n === 1) return { x: pts[0].x, z: pts[0].z };
  const segs = n - 1;
  const f = clamp(tNorm, 0, 1) * segs;
  const i1 = Math.min(segs - 1, Math.floor(f));
  const t = f - i1;
  const p0 = pts[Math.max(0, i1 - 1)];
  const p1 = pts[i1];
  const p2 = pts[Math.min(n - 1, i1 + 1)];
  const p3 = pts[Math.min(n - 1, i1 + 2)];
  const t2 = t * t;
  const t3 = t2 * t;
  return {
    x:
      0.5 *
      (2 * p1.x +
        (-p0.x + p2.x) * t +
        (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
        (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
    z:
      0.5 *
      (2 * p1.z +
        (-p0.z + p2.z) * t +
        (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 +
        (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3),
  };
}

/** Canonical coordinates for all expanded Umbra POIs (original anchors preserved exactly). */
export const WORLD_POI_COORDS = {
  // Original anchor POIs
  spawn: { x: 0, z: 36 },
  gate: { x: 0, z: 30 },
  crossroads: { x: 0, z: 8 },
  chapel: { x: -2, z: -26 },
  cabin_ranger: { x: 26, z: 2 },
  cabin_lumber: { x: -38, z: 26 },
  cabin_hunter: { x: 54, z: -28 },
  cabin_infirmary: { x: -56, z: -18 },
  cemetery: { x: -28, z: 4 },
  generator: { x: 22, z: -28 },
  shrine: { x: -24, z: -26 },
  // New open-world POIs across ~1.36 km valley
  bridge_south: { x: 118, z: 48 },
  bridge_west: { x: -124, z: -16 },
  sawmill: { x: 172, z: 122 },
  fire_lookout: { x: 224, z: -148 },
  swamp_boardwalk: { x: -158, z: 142 },
  campsite: { x: -96, z: 74 },
  crypt_ruins: { x: -18, z: -248 },
  monoliths: { x: -224, z: -122 },
  overlook: { x: 318, z: -248 },
  north_well: { x: -116, z: -114 },
} as const;

export const SWAMP_CENTER = { x: -168, z: 150, radius: 74, waterY: -1.45 } as const;
export const OUTER_LAKE_CENTER = { x: -410, z: 255, radius: 138, waterY: -1.85 } as const;

// Build smooth polyline segments from Catmull-Rom control splines
function tessellateSpline(
  pts: readonly Vec2[],
  stepsPerSeg: number,
  width: number,
  isMain: boolean,
  out: TrailSegment[]
): void {
  const totalSteps = Math.max(2, (pts.length - 1) * stepsPerSeg);
  let prev = sampleCatmullRom2D(pts, 0);
  for (let i = 1; i <= totalSteps; i++) {
    const cur = sampleCatmullRom2D(pts, i / totalSteps);
    out.push({ ax: prev.x, az: prev.z, bx: cur.x, bz: cur.z, width, isMain });
    prev = cur;
  }
}

const _trailSegments: TrailSegment[] = [];

// Central anchor avenues (preserved exact coverage over spawn, gate, crossroads, chapel, cabins, cemetery)
tessellateSpline(
  [
    { x: 0, z: 44 },
    { x: 0, z: 36 },
    { x: 0, z: 28 },
    { x: 1.5, z: 16 },
    { x: 0, z: 8 },
    { x: -2, z: -8 },
    { x: -2, z: -26 },
  ],
  4,
  2.35,
  true,
  _trailSegments
);
// East fork: crossroads -> ranger cabin -> bridge_south -> sawmill
tessellateSpline(
  [
    { x: 0, z: 8 },
    { x: 13, z: 6 },
    { x: 26, z: 2 },
    { x: 64, z: 16 },
    { x: 96, z: 34 },
    { x: 118, z: 48 },
    { x: 148, z: 82 },
    { x: 172, z: 122 },
  ],
  4,
  2.2,
  true,
  _trailSegments
);
// West fork: crossroads -> cemetery -> infirmary -> bridge_west -> monoliths
tessellateSpline(
  [
    { x: 0, z: 8 },
    { x: -14, z: 7 },
    { x: -28, z: 4 },
    { x: -46, z: -8 },
    { x: -56, z: -18 },
    { x: -92, z: -18 },
    { x: -124, z: -16 },
    { x: -176, z: -58 },
    { x: -224, z: -122 },
  ],
  4,
  2.15,
  true,
  _trailSegments
);
// Chapel -> radio generator -> hunter cabin -> fire lookout -> overlook ridge
tessellateSpline(
  [
    { x: -2, z: -16 },
    { x: 10, z: -21 },
    { x: 22, z: -28 },
    { x: 38, z: -28 },
    { x: 54, z: -28 },
    { x: 102, z: -68 },
    { x: 168, z: -108 },
    { x: 224, z: -148 },
    { x: 274, z: -196 },
    { x: 318, z: -248 },
  ],
  4,
  2.1,
  true,
  _trailSegments
);
// Ranger cabin -> radio generator connector
tessellateSpline(
  [
    { x: 22, z: -2 },
    { x: 22, z: -16 },
    { x: 22, z: -28 },
  ],
  3,
  2.0,
  false,
  _trailSegments
);
// Chapel -> old well -> north mossy well -> monoliths
tessellateSpline(
  [
    { x: -2, z: -16 },
    { x: -13, z: -20 },
    { x: -24, z: -26 },
    { x: -40, z: -21 },
    { x: -56, z: -18 },
  ],
  3,
  1.95,
  false,
  _trailSegments
);
tessellateSpline(
  [
    { x: -24, z: -26 },
    { x: -64, z: -72 },
    { x: -116, z: -114 },
    { x: -178, z: -118 },
    { x: -224, z: -122 },
  ],
  4,
  1.85,
  false,
  _trailSegments
);
// Cemetery -> crypt ruins (far north road)
tessellateSpline(
  [
    { x: -2, z: -26 },
    { x: -6, z: -74 },
    { x: -12, z: -138 },
    { x: -16, z: -196 },
    { x: -18, z: -248 },
  ],
  4,
  2.2,
  true,
  _trailSegments
);
// Gate -> lumber cabin -> campsite -> swamp boardwalk -> monolith loop
tessellateSpline(
  [
    { x: 0, z: 24 },
    { x: -16, z: 26 },
    { x: -38, z: 26 },
    { x: -68, z: 48 },
    { x: -96, z: 74 },
    { x: -128, z: 108 },
    { x: -158, z: 142 },
  ],
  4,
  2.1,
  true,
  _trailSegments
);
// Sawmill -> lookout ridge east connector
tessellateSpline(
  [
    { x: 172, z: 122 },
    { x: 224, z: 54 },
    { x: 242, z: -44 },
    { x: 224, z: -148 },
  ],
  4,
  1.8,
  false,
  _trailSegments
);
// Cemetery -> old well connector (original trail preserved)
tessellateSpline(
  [
    { x: -25, z: 0 },
    { x: -24, z: -14 },
    { x: -24, z: -26 },
  ],
  3,
  1.9,
  false,
  _trailSegments
);

// Build spatial bounds per segment for fast rejection
interface TrailSegPacked {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  abx: number;
  abz: number;
  invLenSq: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  width: number;
  isMain: boolean;
}

const _trailPacked: TrailSegPacked[] = _trailSegments.map((s) => {
  const abx = s.bx - s.ax;
  const abz = s.bz - s.az;
  const lenSq = abx * abx + abz * abz;
  const pad = s.width + 4.5;
  return {
    ax: s.ax,
    az: s.az,
    bx: s.bx,
    bz: s.bz,
    abx,
    abz,
    invLenSq: lenSq > 1e-6 ? 1 / lenSq : 0,
    minX: Math.min(s.ax, s.bx) - pad,
    maxX: Math.max(s.ax, s.bx) + pad,
    minZ: Math.min(s.az, s.bz) - pad,
    maxZ: Math.max(s.az, s.bz) + pad,
    width: s.width,
    isMain: s.isMain,
  };
});

export function getTrailSegments(): readonly TrailSegment[] {
  return _trailSegments;
}

/** Fast distance-to-trail query (meters). */
export function distanceToTrail(x: number, z: number): number {
  let minD = 9999;
  for (let i = 0; i < _trailPacked.length; i++) {
    const s = _trailPacked[i];
    if (x < s.minX - 6 || x > s.maxX + 6 || z < s.minZ - 6 || z > s.maxZ + 6) continue;
    const t = clamp(((x - s.ax) * s.abx + (z - s.az) * s.abz) * s.invLenSq, 0, 1);
    const dx = x - (s.ax + s.abx * t);
    const dz = z - (s.az + s.abz * t);
    const d = Math.hypot(dx, dz);
    if (d < minD) minD = d;
  }
  return minD;
}

/** Full trail query with wagon-rut profile and organic leaf-litter edge fade. */
export function queryTrail(x: number, z: number): TrailQuery {
  let minD = 9999;
  let width = 2.15;
  let isMain = false;
  for (let i = 0; i < _trailPacked.length; i++) {
    const s = _trailPacked[i];
    if (x < s.minX || x > s.maxX || z < s.minZ || z > s.maxZ) continue;
    const t = clamp(((x - s.ax) * s.abx + (z - s.az) * s.abz) * s.invLenSq, 0, 1);
    const dx = x - (s.ax + s.abx * t);
    const dz = z - (s.az + s.abz * t);
    const d = Math.hypot(dx, dz);
    if (d < minD) {
      minD = d;
      width = s.width;
      isMain = s.isMain;
    }
  }
  if (minD > width + 4.0) {
    return { dist: minD, mask: 0, rutDepth: 0, edgeLitter: 0, isMain: false };
  }
  const wobble = (valueNoise2D(x * 0.24, z * 0.24, 9127) - 0.5) * 0.72;
  const effD = minD + wobble;
  const inner = width * 0.6;
  const outer = width * 1.42;
  const mask = 1 - smoothstep5(inner, outer, effD);
  // Subtle wagon ruts ~0.78 m on each side of centerline on main trails
  const rutBand = isMain ? Math.exp(-Math.pow((Math.abs(minD) - 0.78) / 0.26, 2)) : 0;
  const rutDepth = rutBand * mask * 0.085;
  const edgeLitter = smoothstep5(inner * 0.85, width * 1.05, effD) * (1 - smoothstep5(width * 1.05, outer + 1.2, effD));
  return { dist: minD, mask, rutDepth, edgeLitter, isMain };
}

// =====================================================================
// HYDROLOGY: Main Mountain Stream -> Ravine -> Dark Swamp -> Outer Lake
// + West Ravine Tributary under bridge_west
// =====================================================================

interface RiverControl {
  x: number;
  z: number;
  waterY: number;
  halfWidth: number;
  bankWidth: number;
  depth: number;
}

const MAIN_RIVER_CONTROLS: readonly RiverControl[] = [
  { x: 420, z: -270, waterY: 11.2, halfWidth: 2.8, bankWidth: 11.0, depth: 0.75 },
  { x: 315, z: -120, waterY: 5.4, halfWidth: 3.4, bankWidth: 13.5, depth: 0.95 },
  { x: 224, z: -20, waterY: 1.6, halfWidth: 4.2, bankWidth: 15.0, depth: 1.15 },
  { x: 152, z: 22, waterY: -0.45, halfWidth: 4.9, bankWidth: 16.5, depth: 1.3 },
  { x: 118, z: 48, waterY: -1.15, halfWidth: 5.4, bankWidth: 16.5, depth: 1.45 }, // under bridge_south
  { x: 76, z: 86, waterY: -1.35, halfWidth: 6.0, bankWidth: 17.5, depth: 1.5 },
  { x: 18, z: 112, waterY: -1.42, halfWidth: 6.8, bankWidth: 19.0, depth: 1.55 },
  { x: -64, z: 126, waterY: -1.45, halfWidth: 8.5, bankWidth: 21.0, depth: 1.6 },
  { x: -158, z: 142, waterY: -1.45, halfWidth: 13.0, bankWidth: 26.0, depth: 1.65 }, // feeds swamp
  { x: -252, z: 176, waterY: -1.62, halfWidth: 11.5, bankWidth: 25.0, depth: 1.9 },
  { x: -348, z: 218, waterY: -1.78, halfWidth: 14.0, bankWidth: 29.0, depth: 2.3 },
  { x: -420, z: 265, waterY: -1.85, halfWidth: 20.0, bankWidth: 36.0, depth: 3.1 }, // drains to outer lake
];

const WEST_TRIBUTARY_CONTROLS: readonly RiverControl[] = [
  { x: -285, z: -265, waterY: 8.5, halfWidth: 2.6, bankWidth: 11.0, depth: 0.7 },
  { x: -206, z: -182, waterY: 3.8, halfWidth: 3.1, bankWidth: 12.5, depth: 0.9 },
  { x: -152, z: -86, waterY: 0.55, halfWidth: 3.8, bankWidth: 13.5, depth: 1.1 },
  { x: -124, z: -16, waterY: -0.75, halfWidth: 4.5, bankWidth: 13.5, depth: 1.3 }, // under bridge_west
  { x: -134, z: 54, waterY: -1.28, halfWidth: 5.2, bankWidth: 15.0, depth: 1.4 },
  { x: -162, z: 128, waterY: -1.45, halfWidth: 7.5, bankWidth: 18.0, depth: 1.55 }, // joins swamp
];

function buildRiverSamples(controls: readonly RiverControl[], stepsPerSeg = 14): RiverSamplePt[] {
  const pts2 = controls.map((c) => ({ x: c.x, z: c.z }));
  const total = (controls.length - 1) * stepsPerSeg;
  const raw: RiverSamplePt[] = [];
  let arcS = 0;
  for (let i = 0; i <= total; i++) {
    const tNorm = i / total;
    const p = sampleCatmullRom2D(pts2, tNorm);
    const segF = clamp(tNorm, 0, 1) * (controls.length - 1);
    const i0 = Math.min(controls.length - 2, Math.floor(segF));
    const lt = segF - i0;
    const a = controls[i0];
    const b = controls[i0 + 1];
    const w = lt * lt * (3 - 2 * lt);
    if (i > 0) {
      arcS += Math.hypot(p.x - raw[i - 1].x, p.z - raw[i - 1].z);
    }
    raw.push({
      x: p.x,
      z: p.z,
      waterY: a.waterY + (b.waterY - a.waterY) * w,
      halfWidth: a.halfWidth + (b.halfWidth - a.halfWidth) * w,
      bankWidth: a.bankWidth + (b.bankWidth - a.bankWidth) * w,
      depth: a.depth + (b.depth - a.depth) * w,
      tx: 0,
      tz: 1,
      arcS,
    });
  }
  for (let i = 0; i < raw.length; i++) {
    const prev = raw[Math.max(0, i - 1)];
    const next = raw[Math.min(raw.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    const len = Math.hypot(dx, dz) || 1;
    raw[i].tx = dx / len;
    raw[i].tz = dz / len;
  }
  return raw;
}

export const MAIN_RIVER_SAMPLES: readonly RiverSamplePt[] = buildRiverSamples(MAIN_RIVER_CONTROLS, 16);
export const WEST_TRIBUTARY_SAMPLES: readonly RiverSamplePt[] = buildRiverSamples(WEST_TRIBUTARY_CONTROLS, 14);

function queryRiverChain(x: number, z: number, samples: readonly RiverSamplePt[]): RiverQuery {
  let bestD2 = Infinity;
  let bestIdx = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const dx = x - s.x;
    const dz = z - s.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestIdx = i;
    }
  }
  const s = samples[bestIdx];
  const dist = Math.sqrt(bestD2);
  const dx = x - s.x;
  const dz = z - s.z;
  const side = dx * -s.tz + dz * s.tx;
  const signedSide = clamp(side / Math.max(s.halfWidth, 1), -1, 1);
  const inWater = dist < s.halfWidth;
  const profile = 1 - smoothstep5(0, s.halfWidth, dist);
  return {
    dist,
    halfWidth: s.halfWidth,
    bankWidth: s.bankWidth,
    waterY: s.waterY,
    depth: s.depth,
    tx: s.tx,
    tz: s.tz,
    signedSide,
    arcS: s.arcS,
    inWater,
    waterDepth: inWater ? s.depth * Math.pow(profile, 0.72) : 0,
  };
}

/** Combined nearest-channel query across main mountain stream and west tributary. */
export function queryRiver(x: number, z: number): RiverQuery {
  const main = queryRiverChain(x, z, MAIN_RIVER_SAMPLES);
  const trib = queryRiverChain(x, z, WEST_TRIBUTARY_SAMPLES);
  return main.dist - main.halfWidth <= trib.dist - trib.halfWidth ? main : trib;
}

/** Dark stagnant swamp basin + outer glacial lake perimeter query. */
export function querySwampAndLake(x: number, z: number): SwampQuery {
  // Warped organic shoreline for dark forest swamp
  const warpS = (valueNoise2D(x * 0.025, z * 0.025, 4411) - 0.5) * 26.0;
  const ds = Math.hypot(x - SWAMP_CENTER.x, z - SWAMP_CENTER.z) + warpS;
  const swampMask = 1 - smoothstep5(SWAMP_CENTER.radius * 0.35, SWAMP_CENTER.radius, ds);
  const swampShore = smoothstep5(SWAMP_CENTER.radius * 0.62, SWAMP_CENTER.radius * 0.92, ds) * (1 - smoothstep5(SWAMP_CENTER.radius * 0.92, SWAMP_CENTER.radius * 1.38, ds));

  // Outer perimeter cold forest lake (natural SW barrier)
  const warpL = (valueNoise2D(x * 0.018, z * 0.018, 6619) - 0.5) * 34.0;
  const dl = Math.hypot(x - OUTER_LAKE_CENTER.x, z - OUTER_LAKE_CENTER.z) + warpL;
  const lakeMask = 1 - smoothstep5(OUTER_LAKE_CENTER.radius * 0.32, OUTER_LAKE_CENTER.radius, dl);
  const lakeShore = smoothstep5(OUTER_LAKE_CENTER.radius * 0.68, OUTER_LAKE_CENTER.radius * 0.96, dl) * (1 - smoothstep5(OUTER_LAKE_CENTER.radius * 0.96, OUTER_LAKE_CENTER.radius * 1.28, dl));

  if (lakeMask > swampMask) {
    return {
      mask: lakeMask,
      shoreMask: Math.max(swampShore, lakeShore),
      waterY: OUTER_LAKE_CENTER.waterY,
      bedDepth: lakeMask * 3.8,
    };
  }
  return {
    mask: swampMask,
    shoreMask: Math.max(swampShore, lakeShore),
    waterY: SWAMP_CENTER.waterY,
    bedDepth: swampMask * 1.65,
  };
}
