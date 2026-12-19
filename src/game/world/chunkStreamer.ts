/**
 * Continuous chunk streaming engine with skirted seamless terrain meshes,
 * hysteresis ring (loadRadius < unloadRadius), time-sliced build budget,
 * outer 3.9 km mountain horizon ring, advanced GLSL anti-tiling triplanar PBR
 * terrain shader (coupled to SkyWeatherSystem + bootprints/ripples),
 * and optical Beer-Lambert flowing river + swamp water shaders.
 */

import * as THREE from 'three';
import type { WeatherSurfaceUniforms } from '../atmosphere/surfaceWetness';
import type { TextureLibrary } from '../textures';
import { chunkKey } from './seed';
import {
  HORIZON_OUTER_RADIUS,
  PLAYABLE_RADIUS,
  getGroundHeight,
  sampleTerrainFromHeights,
} from './terrainField';
import {
  MAIN_RIVER_SAMPLES,
  OUTER_LAKE_CENTER,
  SWAMP_CENTER,
  WEST_TRIBUTARY_SAMPLES,
  type RiverSamplePt,
} from './splinesAndWater';
import {
  VegetationAssetLibrary,
  buildChunkVegetation,
  type ChunkVegetationResult,
  type ExclusionZone,
} from './vegetationSystem';
import type { WorldCollisionIndex } from './worldCollision';

export const CHUNK_SIZE = 80;
const CHUNK_LOAD_RADIUS = 3; // 3 chunks = ~240 m active full-detail radius around player
const CHUNK_UNLOAD_RADIUS = 4; // hysteresis avoids thrashing on chunk boundaries
const SKIRT_DROP = 3.2;

export interface TerrainFootprintUniforms {
  uBootTex: { value: THREE.Texture | null };
  uFootRipples: { value: THREE.Vector4[] };
  uFootA: { value: THREE.Vector4[] };
  uFootB: { value: THREE.Vector4[] };
  uFootTime?: { value: number };
  uFootBounds?: { value: THREE.Vector4 };
  uRippleBounds?: { value: THREE.Vector4 };
}

interface ActiveChunk {
  cx: number;
  cz: number;
  key: string;
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  veg: ChunkVegetationResult;
  lodTier: 0 | 1 | 2;
}

/**
 * Builds a single square terrain chunk mesh with downward skirts along all 4 borders
 * so zero T-junction cracks ever appear between chunks at differing LOD resolutions.
 */
function buildTerrainChunkGeometry(cx: number, cz: number, segs: number): THREE.BufferGeometry {
  const originX = cx * CHUNK_SIZE;
  const originZ = cz * CHUNK_SIZE;
  const vertsPerSide = segs + 1;
  const gridVertCount = vertsPerSide * vertsPerSide;
  const skirtVertCount = vertsPerSide * 4;
  const totalVerts = gridVertCount + skirtVertCount;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  // Attribute aBiome: x=trailMask, y=swamp/moisture, z=rock/ravine, w=clearing/puddle
  const biomeAttr = new Float32Array(totalVerts * 4);
  // Attribute aBankWet: 0..1 proximity & elevation wetness band along river & swamp shorelines
  const bankWetAttr = new Float32Array(totalVerts);

  const step = CHUNK_SIZE / segs;
  const startX = originX - CHUNK_SIZE * 0.5;
  const startZ = originZ - CHUNK_SIZE * 0.5;

  // Compute heightfield once on a 1-ring halo grid so finite-difference normals cost O(1) per vertex
  const haloSide = vertsPerSide + 2;
  const hGrid = new Float32Array(haloSide * haloSide);
  for (let hz = 0; hz < haloSide; hz++) {
    const wz = startZ + (hz - 1) * step;
    const row = hz * haloSide;
    for (let hx = 0; hx < haloSide; hx++) {
      hGrid[row + hx] = getGroundHeight(startX + (hx - 1) * step, wz);
    }
  }

  for (let iz = 0; iz <= segs; iz++) {
    const wz = startZ + iz * step;
    const hRow = (iz + 1) * haloSide;
    for (let ix = 0; ix <= segs; ix++) {
      const idx = iz * vertsPerSide + ix;
      const wx = startX + ix * step;
      const hi = hRow + ix + 1;
      const { sample: s, river: rq, swamp: sq } = sampleTerrainFromHeights(
        wx,
        wz,
        hGrid[hi],
        hGrid[hi - 1],
        hGrid[hi + 1],
        hGrid[hi - haloSide],
        hGrid[hi + haloSide],
        step
      );

      positions[idx * 3] = wx;
      positions[idx * 3 + 1] = s.height;
      positions[idx * 3 + 2] = wz;

      normals[idx * 3] = s.normalX;
      normals[idx * 3 + 1] = s.normalY;
      normals[idx * 3 + 2] = s.normalZ;

      uvs[idx * 2] = wx * 0.08;
      uvs[idx * 2 + 1] = wz * 0.08;

      biomeAttr[idx * 4] = s.trailMask;
      biomeAttr[idx * 4 + 1] = Math.min(1, s.moisture + s.biomes.swamp_marsh * 0.35);
      biomeAttr[idx * 4 + 2] = Math.min(1, s.biomes.rocky_ravine * 0.8 + s.biomes.high_ridge * 0.7 + s.slope * 1.1);
      biomeAttr[idx * 4 + 3] = Math.max(s.puddleMask, s.biomes.cabin_clearing * 0.45);

      let bw = 0;
      const rEdgeDist = rq.dist - rq.halfWidth;
      if (rEdgeDist < 8.5) {
        const elev = s.height - rq.waterY;
        const elevFade = elev < 0 ? 1.0 : Math.max(0, 1.0 - elev / 1.45);
        const distFade = rEdgeDist < 0 ? 1.0 : Math.max(0, 1.0 - rEdgeDist / 8.5);
        bw = Math.max(bw, elevFade * elevFade * Math.min(1, distFade * 1.35));
      }
      if (sq.mask > 0.02 || sq.shoreMask > 0.02) {
        const elevS = s.height - sq.waterY;
        const elevFadeS = elevS < 0 ? 1.0 : Math.max(0, 1.0 - elevS / 1.25);
        bw = Math.max(bw, elevFadeS * Math.min(1, sq.mask * 1.2 + sq.shoreMask * 0.95));
      }
      bankWetAttr[idx] = Math.max(0, Math.min(1, bw));
    }
  }

  // Skirt vertices duplicated from each border edge dropped by SKIRT_DROP meters
  const indices: number[] = [];
  for (let iz = 0; iz < segs; iz++) {
    for (let ix = 0; ix < segs; ix++) {
      const a = iz * vertsPerSide + ix;
      const b = a + 1;
      const c = a + vertsPerSide;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  let sCursor = gridVertCount;
  const emitSkirt = (getEdgeIdx: (k: number) => number, flipWinding: boolean) => {
    const start = sCursor;
    for (let k = 0; k < vertsPerSide; k++) {
      const src = getEdgeIdx(k);
      const dst = sCursor++;
      positions[dst * 3] = positions[src * 3];
      positions[dst * 3 + 1] = positions[src * 3 + 1] - SKIRT_DROP;
      positions[dst * 3 + 2] = positions[src * 3 + 2];
      normals[dst * 3] = normals[src * 3];
      normals[dst * 3 + 1] = normals[src * 3 + 1];
      normals[dst * 3 + 2] = normals[src * 3 + 2];
      uvs[dst * 2] = uvs[src * 2];
      uvs[dst * 2 + 1] = uvs[src * 2 + 1];
      biomeAttr[dst * 4] = biomeAttr[src * 4];
      biomeAttr[dst * 4 + 1] = biomeAttr[src * 4 + 1];
      biomeAttr[dst * 4 + 2] = biomeAttr[src * 4 + 2];
      biomeAttr[dst * 4 + 3] = biomeAttr[src * 4 + 3];
      bankWetAttr[dst] = bankWetAttr[src];
    }
    for (let k = 0; k < segs; k++) {
      const t0 = getEdgeIdx(k);
      const t1 = getEdgeIdx(k + 1);
      const b0 = start + k;
      const b1 = start + k + 1;
      if (flipWinding) indices.push(t0, t1, b0, t1, b1, b0);
      else indices.push(t0, b0, t1, t1, b0, b1);
    }
  };

  emitSkirt((k) => k, false);
  emitSkirt((k) => segs * vertsPerSide + k, true);
  emitSkirt((k) => k * vertsPerSide, true);
  emitSkirt((k) => k * vertsPerSide + segs, false);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aBiome', new THREE.BufferAttribute(biomeAttr, 4));
  geo.setAttribute('aBankWet', new THREE.BufferAttribute(bankWetAttr, 1));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/** Builds continuous outer horizon mountain ring covering full valley + ~3.9 km diameter horizon. */
function buildHorizonMountainRing(): THREE.BufferGeometry {
  const innerR = 48;
  const outerR = HORIZON_OUTER_RADIUS;
  const angSegs = 128;
  const radSegs = 40;
  const cols = angSegs + 1;
  const rows = radSegs + 1;

  const pos = new Float32Array(cols * rows * 3);
  const norm = new Float32Array(cols * rows * 3);
  const col = new Float32Array(cols * rows * 3);
  const idx: number[] = [];

  // Pass 1: single ground height query per vertex (instead of 5x via finite differences)
  const heights = new Float32Array(cols * rows);
  for (let r = 0; r <= radSegs; r++) {
    const rt = r / radSegs;
    const rad = innerR + Math.pow(rt, 1.55) * (outerR - innerR);
    for (let a = 0; a <= angSegs; a++) {
      const id = r * cols + a;
      if (a === angSegs) {
        const s0 = r * cols;
        pos[id * 3] = pos[s0 * 3];
        pos[id * 3 + 1] = pos[s0 * 3 + 1];
        pos[id * 3 + 2] = pos[s0 * 3 + 2];
        heights[id] = heights[s0];
        continue;
      }
      const ang = (a / angSegs) * Math.PI * 2;
      const wx = Math.cos(ang) * rad;
      const wz = Math.sin(ang) * rad;
      // Tuck slightly beneath active terrain chunks so skirt edges hide the seam cleanly
      const h = getGroundHeight(wx, wz);
      heights[id] = h;
      pos[id * 3] = wx;
      pos[id * 3 + 1] = h - 1.2;
      pos[id * 3 + 2] = wz;
    }
  }

  // Pass 2: seamless upward-facing normals & vertex colors from adjacent grid positions
  for (let r = 0; r <= radSegs; r++) {
    const rD = r > 0 ? r - 1 : r;
    const rU = r < radSegs ? r + 1 : r;
    for (let a = 0; a <= angSegs; a++) {
      const id = r * cols + a;
      const aL = (a === 0 ? angSegs - 1 : a - 1);
      const aR = (a >= angSegs ? 1 : a + 1);
      const iL = r * cols + aL;
      const iR = r * cols + aR;
      const iD = rD * cols + a;
      const iU = rU * cols + a;

      const ax = pos[iR * 3] - pos[iL * 3];
      const ay = pos[iR * 3 + 1] - pos[iL * 3 + 1];
      const az = pos[iR * 3 + 2] - pos[iL * 3 + 2];
      const rx = pos[iU * 3] - pos[iD * 3];
      const ry = pos[iU * 3 + 1] - pos[iD * 3 + 1];
      const rz = pos[iU * 3 + 2] - pos[iD * 3 + 2];
      let nx = ay * rz - az * ry;
      let ny = az * rx - ax * rz;
      let nz = ax * ry - ay * rx;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;
      if (ny < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      norm[id * 3] = nx;
      norm[id * 3 + 1] = ny;
      norm[id * 3 + 2] = nz;

      const wx = pos[id * 3];
      const wz = pos[id * 3 + 2];
      const h = heights[id];
      const slope = Math.max(0, Math.min(1, 1 - ny));
      // Dark boreal forest lower foothills -> textured slate granite & misty alpine crest
      const rockMix = Math.min(1, slope * 2.4 + Math.max(0, (h - 46) / 62));
      const macroVar = 0.78 + 0.36 * Math.sin(wx * 0.015 + wz * 0.019);
      col[id * 3] = (0.055 + rockMix * 0.13) * macroVar;
      col[id * 3 + 1] = (0.095 + rockMix * 0.10) * macroVar;
      col[id * 3 + 2] = (0.068 + rockMix * 0.14) * macroVar;
    }
  }

  for (let r = 0; r < radSegs; r++) {
    for (let a = 0; a < angSegs; a++) {
      const v0 = r * cols + a;
      const v1 = v0 + 1;
      const v2 = v0 + cols;
      const v3 = v2 + 1;
      idx.push(v0, v1, v2, v1, v3, v2);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(idx);
  return geo;
}

/** Builds sloping river ribbon mesh aligned to spline downstream tangent for flow-map shader. */
function buildRiverRibbon(samples: readonly RiverSamplePt[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const flow: number[] = [];
  const idx: number[] = [];

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const px = -s.tz;
    const pz = s.tx;
    const w = s.halfWidth * 1.18;
    // Left bank vertex & right bank vertex
    pos.push(s.x - px * w, s.waterY, s.z - pz * w);
    pos.push(s.x + px * w, s.waterY, s.z + pz * w);
    uv.push(0, s.arcS * 0.14);
    uv.push(1, s.arcS * 0.14);
    flow.push(s.tx, s.tz);
    flow.push(s.tx, s.tz);
    if (i > 0) {
      const b = i * 2;
      idx.push(b - 2, b, b - 1, b - 1, b, b + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Advanced GLSL PBR terrain material with triplanar rock cliffs, dual-scale rotated
 * anti-tiling soil/gravel height-blend, real roughness maps, localized basin puddles,
 * weather wetness/cloud shadows, 3D Vibram parallax bootprints, damped Lagarde/Frostbite
 * capillary rain ripples, and live footstep wave trains.
 */
function createAdvancedTerrainMaterial(
  textures: TextureLibrary,
  weatherUniforms: WeatherSurfaceUniforms,
  footUniforms: TerrainFootprintUniforms
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.soil.map,
    normalMap: textures.soil.normalMap,
    normalScale: new THREE.Vector2(0.74, 0.74),
    roughness: 0.94,
    metalness: 0.0,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWeatherTime = weatherUniforms.uWeatherTime;
    shader.uniforms.uFootTime = footUniforms.uFootTime ?? weatherUniforms.uWeatherTime;
    shader.uniforms.uWetness = weatherUniforms.uWetness;
    shader.uniforms.uRainIntensity = weatherUniforms.uRainIntensity;
    shader.uniforms.uWeatherMapTex = weatherUniforms.uWeatherMapTex;
    shader.uniforms.uCloudCoverage = weatherUniforms.uCloudCoverage;
    shader.uniforms.uCloudOffset = weatherUniforms.uCloudOffset;
    shader.uniforms.uCloudShadowStrength = weatherUniforms.uCloudShadowStrength;
    shader.uniforms.uSunDir = weatherUniforms.uSunDir;
    shader.uniforms.uFogTint = weatherUniforms.uFogTint;
    shader.uniforms.uHeightFogDensity = weatherUniforms.uHeightFogDensity;
    shader.uniforms.uCemeteryCenter = { value: new THREE.Vector2(-28, 4) };
    shader.uniforms.uSoilRough = { value: textures.soil.roughnessMap };
    shader.uniforms.uGravelMap = { value: textures.gravel.map };
    shader.uniforms.uGravelRough = { value: textures.gravel.roughnessMap };
    shader.uniforms.uRockTex = { value: textures.stone.map };
    shader.uniforms.uNoiseTex = weatherUniforms.uNoiseTex;
    shader.uniforms.uBootTex = footUniforms.uBootTex;
    shader.uniforms.uFootRipples = footUniforms.uFootRipples;
    shader.uniforms.uFootA = footUniforms.uFootA;
    shader.uniforms.uFootB = footUniforms.uFootB;
    shader.uniforms.uFootBounds = footUniforms.uFootBounds ?? { value: new THREE.Vector4(1e9, 1e9, -1e9, -1e9) };
    shader.uniforms.uRippleBounds = footUniforms.uRippleBounds ?? { value: new THREE.Vector4(1e9, 1e9, -1e9, -1e9) };

    shader.vertexShader =
      `
      attribute vec4 aBiome;
      attribute float aBankWet;
      varying vec3 vWPos;
      varying vec3 vWNorm;
      varying vec4 vBiome;
      varying float vBankWet;
      ` +
      shader.vertexShader.replace(
        '#include <worldpos_vertex>',
        `
        #include <worldpos_vertex>
        vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vWNorm = normalize(mat3(modelMatrix) * objectNormal);
        vBiome = aBiome;
        vBankWet = aBankWet;
        `
      );

    shader.fragmentShader =
      `
      uniform float uWeatherTime;
      uniform float uFootTime;
      uniform float uWetness;
      uniform float uRainIntensity;
      uniform sampler2D uWeatherMapTex;
      uniform float uCloudCoverage;
      uniform vec2 uCloudOffset;
      uniform float uCloudShadowStrength;
      uniform vec3 uSunDir;
      uniform vec3 uFogTint;
      uniform float uHeightFogDensity;
      uniform vec2 uCemeteryCenter;
      uniform sampler2D uSoilRough;
      uniform sampler2D uGravelMap;
      uniform sampler2D uGravelRough;
      uniform sampler2D uRockTex;
      uniform sampler2D uNoiseTex;
      uniform sampler2D uBootTex;
      uniform vec4 uFootRipples[16];
      uniform vec4 uFootA[28];
      uniform vec4 uFootB[28];
      uniform vec4 uFootBounds;
      uniform vec4 uRippleBounds;
      varying vec3 vWPos;
      varying vec3 vWNorm;
      varying vec4 vBiome;
      varying float vBankWet;

      vec2 umbraHash22(vec2 p) {
        p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
        return fract(sin(p) * 43758.5453);
      }
      float umbraNoise(vec2 p) {
        return texture2D(uNoiseTex, p * 0.0625).r;
      }
      float umbraFbm(vec2 p) {
        float s = 0.0;
        float a = 0.5;
        mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
        for (int i = 0; i < 3; i++) {
          s += a * umbraNoise(p);
          p = rot * p * 2.09 + vec2(3.1, -1.7);
          a *= 0.48;
        }
        return s;
      }

      // Analytic Lagarde/Frostbite damped capillary wave packet returning exact spatial height gradient
      vec2 umbraComputeRipple(vec2 uv, float tVal, float freq, float decay) {
        vec2 cell = floor(uv);
        vec2 fuv = fract(uv);
        vec2 qBase = step(vec2(0.5), fuv) - 1.0;
        vec2 grad = vec2(0.0);
        for (int j = 0; j <= 1; j++) {
          for (int i = 0; i <= 1; i++) {
            vec2 off = qBase + vec2(float(i), float(j));
            vec2 cid = cell + off;
            vec2 rnd = umbraHash22(cid);
            float life = fract(tVal + rnd.x);
            vec2 center = off + 0.18 + rnd * 0.64;
            vec2 delta = fuv - center;
            float dist = length(delta);
            float waveFront = life * 0.58;
            float diff = dist - waveFront;
            float env = exp(-diff * diff * decay)
                      * smoothstep(0.0, 0.04, dist)
                      * (1.0 - life) * (1.0 - life);
            float phase = diff * freq;
            vec2 dir = delta / max(dist, 0.002);
            grad += dir * (cos(phase) * env);
          }
        }
        return grad;
      }

      // Triplanar rock projection for steep cliffs & ravine walls (zero vertical stretch!)
      vec3 sampleTriplanarRock(sampler2D tex, vec3 wp, vec3 wn) {
        vec3 blend = abs(wn);
        blend = pow(blend, vec3(4.0));
        blend /= max(blend.x + blend.y + blend.z, 0.0001);
        vec3 cx = texture2D(tex, wp.zy * 0.24).rgb;
        vec3 cy = texture2D(tex, wp.xz * 0.24).rgb;
        vec3 cz = texture2D(tex, wp.xy * 0.24).rgb;
        return cx * blend.x + cy * blend.y + cz * blend.z;
      }
      ` +
      shader.fragmentShader
        .replace(
          '#include <map_fragment>',
          `
          vec2 wpXZ = vWPos.xz;
          float tCamDist = length(cameraPosition - vWPos);
          mat2 antiRot = mat2(0.80, -0.60, 0.60, 0.80);

          float _slope = clamp(1.0 - vWNorm.y, 0.0, 1.0);
          float _trail = clamp(vBiome.x, 0.0, 1.0);
          float _moist = clamp(vBiome.y, 0.0, 1.0);
          float _rockMask = clamp(smoothstep(0.16, 0.42, _slope) + vBiome.z * smoothstep(0.12, 0.38, _slope), 0.0, 1.0);
          float _puddleBias = clamp(vBiome.w, 0.0, 1.0);

          // Dual-scale rotated anti-tiling soil & gravel samples (zero double-multiply!)
          vec3 soilClose = texture2D(map, wpXZ * 0.62).rgb;
          vec3 soilMacro = texture2D(map, antiRot * wpXZ * 0.17 + vec2(0.37, -0.61)).rgb;
          vec3 soilMix = mix(soilClose, soilClose * soilMacro * 2.05, 0.45);

          vec3 gravClose = texture2D(uGravelMap, wpXZ * 0.70).rgb;
          vec3 gravMacro = texture2D(uGravelMap, antiRot * wpXZ * 0.20 + vec2(-0.41, 0.29)).rgb;
          vec3 gravMix = mix(gravClose, gravClose * gravMacro * 2.1, 0.40);

          // Height-based pebble splatting along forest trails
          float hSoil = dot(soilClose, vec3(0.32, 0.50, 0.18)) * 1.45;
          float hGrav = dot(gravClose, vec3(0.35, 0.48, 0.17)) * 1.65;
          float hDetail = umbraNoise(wpXZ * 8.5) * 0.18 + umbraNoise(wpXZ * 19.0) * 0.10;
          float macroEdge = umbraFbm(wpXZ * 0.21 + vec2(1.4, -2.3));
          float pathBias = clamp(_trail + (macroEdge - 0.5) * 0.34, 0.0, 1.0);
          float gravWeight = smoothstep(-0.14, 0.16, (hGrav + pathBias * 0.88) - (hSoil + (1.0 - pathBias) * 0.58));
          vec3 baseAlbedo = mix(soilMix, gravMix, gravWeight);
          float surfHeight = mix(hSoil, hGrav, gravWeight) + hDetail;

          // Subtle boreal moss & pine-needle macro tint modulation (preserves real texture contrast!)
          float _macroVar = umbraFbm(wpXZ * 0.075 + vec2(-3.2, 5.1));
          float _midVar = umbraNoise(wpXZ * 0.21 + vec2(4.7, -3.1));
          vec3 _biomeTint = mix(vec3(1.06, 0.90, 0.74), vec3(0.76, 1.08, 0.72), smoothstep(0.30, 0.75, _moist));
          _biomeTint = mix(_biomeTint, vec3(1.04, 0.99, 0.92), _trail * 0.72);
          baseAlbedo *= _biomeTint * mix(0.74, 1.18, _macroVar);

          // Triplanar rock cliffs with subtle horizontal geological strata (skipped on flat soil/trails!)
          vec3 _rockTex = vec3(0.0);
          if (_rockMask > 0.005) {
            _rockTex = sampleTriplanarRock(uRockTex, vWPos, vWNorm) * vec3(0.64, 0.66, 0.69);
            float _strata = 0.84 + 0.16 * sin(vWPos.y * 2.4 + umbraNoise(wpXZ * 0.18) * 3.5);
            baseAlbedo = mix(baseAlbedo, _rockTex * _strata * (0.82 + 0.30 * _midVar), _rockMask);
          }

          // North-facing damp mossy lichen sheen on sheltered rock & slopes
          float _northMoss = clamp(-vWNorm.z * 0.5 + 0.5, 0.0, 1.0) * _moist * (1.0 - _trail) * 0.40;
          baseAlbedo = mix(baseAlbedo, vec3(0.085, 0.15, 0.068), _northMoss * 0.42);

          // Height-driven localized rainwater puddles (only in basins/low spots, never whole forest flat)
          vec2 pWarp = vec2(umbraNoise(wpXZ * 0.14 + vec2(2.1, -4.3)), umbraNoise(wpXZ * 0.14 + vec2(-5.7, 1.9))) * 0.58;
          float wLevel = umbraFbm(wpXZ * 0.17 + pWarp + vec2(3.1, -7.4)) + _puddleBias * 0.24 + _trail * 0.08;
          float wDiff = (wLevel - mix(0.84, 0.66, uWetness)) - (surfHeight * 0.28) - _rockMask * 0.55;
          float wetZone = clamp(smoothstep(-0.14, 0.02, wDiff) * uWetness + _puddleBias * uWetness * 0.30, 0.0, 1.0);
          float waterDepth = smoothstep(0.0, 0.075, wDiff) * smoothstep(0.22, 0.90, uWetness) * (1.0 - _rockMask);

          // Porosity darkening when wet (physically realistic saturated dark soil & pebbles)
          vec3 darkPorous = pow(max(baseAlbedo, vec3(0.001)), vec3(1.22)) * 0.64;
          baseAlbedo = mix(baseAlbedo, darkPorous, clamp(wetZone * 0.72 + uWetness * 0.18, 0.0, 0.85));
          baseAlbedo = mix(baseAlbedo, baseAlbedo * vec3(0.55, 0.63, 0.72), waterDepth * 0.66);

          // River & swamp bank wet mud / rounded cobble transition (replaces abrupt water edge!)
          float bankMask = smoothstep(0.04, 0.88, vBankWet);
          if (bankMask > 0.01) {
            float bankNoise = umbraFbm(wpXZ * 0.55 + vec2(-2.3, 4.1));
            float cobbleSel = smoothstep(0.32, 0.72, gravMix.r * 1.4 + bankNoise * 0.5 - 0.15);
            vec3 riverMud = vec3(0.045, 0.036, 0.026) * (0.78 + 0.44 * bankNoise);
            vec3 bankRock = _rockMask > 0.005 ? _rockTex : sampleTriplanarRock(uRockTex, vWPos, vWNorm) * vec3(0.64, 0.66, 0.69);
            vec3 wetCobble = bankRock * vec3(0.46, 0.49, 0.50);
            vec3 bankCol = mix(riverMud, wetCobble, cobbleSel * 0.58);
            baseAlbedo = mix(baseAlbedo, bankCol, bankMask * 0.78);
          }

          // Dynamic cloud shadow modulation across terrain
          vec2 _cUv = wpXZ * 0.0022 + uCloudOffset;
          float _cDens = texture2D(uWeatherMapTex, _cUv).r;
          float _cShadow = 1.0 - smoothstep(0.45, 0.82, _cDens) * uCloudCoverage * uCloudShadowStrength * 0.45;
          baseAlbedo *= _cShadow;

          // Swirling mud/silt cloud + churning lacy foam wake from live footsteps (culled past 20m)
          float footStir = 0.0;
          float footFoam = 0.0;
          bool inRippleBounds = wpXZ.x >= uRippleBounds.x && wpXZ.x <= uRippleBounds.z && wpXZ.y >= uRippleBounds.y && wpXZ.y <= uRippleBounds.w;
          if (inRippleBounds && tCamDist < 20.0 && (waterDepth > 0.02 || wetZone > 0.35)) {
            for (int k = 0; k < 16; k++) {
              vec4 rp = uFootRipples[k];
              float rAge = uFootTime - rp.z;
              if (rp.w > 0.02 && rAge >= 0.0 && rAge < 2.2) {
                float rd = length(wpXZ - rp.xy);
                float plumeRad = 0.14 + rAge * 0.18;
                if (rd < plumeRad + 0.52) {
                  float sw = umbraFbm(wpXZ * 7.8 + vec2(rAge * 0.65, -rAge * 0.45));
                  float pMask = (1.0 - smoothstep(plumeRad * 0.25, plumeRad + 0.14, rd))
                              * (1.0 - smoothstep(0.25, 2.2, rAge))
                              * rp.w;
                  footStir = max(footStir, pMask * smoothstep(0.22, 0.8, sw));

                  if (rAge < 1.15 && waterDepth > 0.06) {
                    float fRad = 0.08 + rAge * 0.58;
                    float fBand = exp(-pow((rd - fRad) / (0.09 + rAge * 0.11), 2.0));
                    float fCenter = (1.0 - smoothstep(0.0, 0.26, rd)) * (1.0 - smoothstep(0.0, 0.55, rAge));
                    float lacy = umbraFbm(wpXZ * 13.5 + vec2(-rAge * 0.9, rAge * 0.7));
                    float fDecay = (1.0 - smoothstep(0.18, 1.15, rAge)) * smoothstep(0.0, 0.04, rAge) * rp.w;
                    footFoam = max(footFoam, (fBand * 0.95 + fCenter * 0.85) * smoothstep(0.32, 0.78, lacy) * fDecay);
                  }
                }
              }
            }
            baseAlbedo = mix(baseAlbedo, baseAlbedo * vec3(0.72, 0.66, 0.58), footStir * waterDepth * 0.44);
            baseAlbedo = mix(baseAlbedo, vec3(0.24, 0.29, 0.36), clamp(footFoam * waterDepth * 0.68, 0.0, 0.55));
          }

          // Real-time 3D Vibram bootprints carved directly into the active terrain soil/mud/gravel (culled past 22m)
          float footCavity = 0.0;
          float footLip = 0.0;
          float footWaterPool = 0.0;
          float footAO = 1.0;
          vec2 footNormGrad = vec2(0.0);
          vec3 camToP = normalize(cameraPosition - vWPos);
          bool inFootBounds = wpXZ.x >= uFootBounds.x && wpXZ.x <= uFootBounds.z && wpXZ.y >= uFootBounds.y && wpXZ.y <= uFootBounds.w;
          if (inFootBounds && tCamDist < 22.0) {
            for (int i = 0; i < 28; i++) {
              vec4 fa = uFootA[i];
              vec4 fb = uFootB[i];
              if (fb.y < 0.02) continue;
              vec2 dF = wpXZ - fa.xy;
              if (abs(dF.x) > 0.36 || abs(dF.y) > 0.36) continue;
              float fAge = uFootTime - fa.w;
              if (fAge < 0.0 || fAge >= fb.w) continue;

              float cs = cos(fa.z);
              float sn = sin(fa.z);
              vec2 fwdB = vec2(-sn, -cs);
              vec2 rightB = vec2(cs, -sn);
              float lR = dot(dF, rightB);
              float lF = dot(dF, fwdB) * (1.0 - fb.z * 0.14);
              vec2 buv = vec2(lR / 0.28 + 0.5, lF / 0.46 + 0.5);
              if (buv.x <= 0.002 || buv.x >= 0.998 || buv.y <= 0.002 || buv.y >= 0.998) continue;

              float isLeft = fb.x < 0.0 ? 1.0 : 0.0;
              if (isLeft > 0.5) buv.x = 1.0 - buv.x;

              // Progressive heel-to-toe stamp wave
              float stamp = clamp(fAge / 0.16, 0.0, 1.0);
              float rollM = smoothstep(buv.y - 0.18, buv.y + 0.09, stamp * 1.24);
              float erode = 1.0 - smoothstep(fb.w * 0.52, fb.w, fAge);
              float wMask = rollM * erode * fb.y;
              if (wMask < 0.01) continue;

              // 2-step perspective parallax shift so mud cavities feel genuinely recessed
              vec2 viewLocal = vec2(dot(camToP.xz, rightB) * (isLeft > 0.5 ? -1.0 : 1.0), dot(camToP.xz, fwdB));
              float hPre = texture2D(uBootTex, buv).r;
              vec2 pOff = -viewLocal * ((0.5 - hPre) * 0.032 * wMask / max(0.35, camToP.y));
              vec2 uvP = clamp(buv + pOff, 0.002, 0.998);

              vec4 bd = texture2D(uBootTex, uvP);
              float cav = bd.g * wMask;
              float lip = bd.b * wMask;
              float surfCode = floor(abs(fb.x) - 0.5); // 0=gravel, 1=mud, 2=puddle
              float poolFill = surfCode > 1.5
                ? smoothstep(0.15, 2.2, fAge) * 0.95 + 0.15
                : surfCode > 0.5
                  ? smoothstep(1.2, 10.5, fAge) * 0.72 + wetZone * 0.25
                  : wetZone * 0.35 + smoothstep(4.0, 16.0, fAge) * 0.28;

              footCavity = max(footCavity, cav);
              footLip = max(footLip, lip);
              footWaterPool = max(footWaterPool, cav * clamp(poolFill, 0.0, 1.0));
              footAO = min(footAO, mix(1.0, clamp(0.18 + bd.r * 1.48, 0.18, 1.0), max(cav, lip * 0.72)));

              // Physical heightfield normal gradient carving from boot sole texture
              vec2 texel = vec2(1.0 / 256.0, 1.0 / 512.0) * 1.45;
              float hL = texture2D(uBootTex, uvP - vec2(texel.x, 0.0)).r;
              float hR = texture2D(uBootTex, uvP + vec2(texel.x, 0.0)).r;
              float hD = texture2D(uBootTex, uvP - vec2(0.0, texel.y)).r;
              float hU = texture2D(uBootTex, uvP + vec2(0.0, texel.y)).r;
              float flipSign = isLeft > 0.5 ? -1.0 : 1.0;
              float nAmp = mix(9.2, 15.8, clamp(surfCode * 0.5, 0.0, 1.0)) * wMask;
              footNormGrad += (rightB * (flipSign * (hR - hL)) + fwdB * (hU - hD)) * nAmp;
            }
          }

          vec3 rawMud = vec3(0.014, 0.009, 0.005);
          baseAlbedo = mix(baseAlbedo, rawMud, footCavity * 0.86 * (1.0 - waterDepth * 0.60));
          baseAlbedo = mix(baseAlbedo, rawMud * 2.15, footLip * 0.60 * (1.0 - waterDepth * 0.70));
          baseAlbedo *= footAO;

          diffuseColor.rgb = baseAlbedo;
          `
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `
          #include <roughnessmap_fragment>
          float soilRough = texture2D(uSoilRough, wpXZ * 0.62).g;
          float gravRough = texture2D(uGravelRough, wpXZ * 0.70).g;
          // Authentic matte-satin soil/needle floor vs crushed wet gravel pebbles
          float dryRough = mix(clamp(soilRough * 1.04, 0.82, 0.96), clamp(gravRough * 1.06, 0.66, 0.94), gravWeight);
          dryRough = mix(dryRough, 0.90, _rockMask);
          float wetRough = mix(dryRough, 0.54, wetZone);
          // Damp slick river mud & water-darkened rounded bank stones (0.18..0.38)
          float bankRoughTarget = mix(0.24, 0.36, gravWeight);
          wetRough = mix(wetRough, bankRoughTarget, bankMask * 0.84);
          roughnessFactor = mix(wetRough, 0.042, waterDepth);
          // Smooth wet clay inside bootprint cavity; mirror-flat rainwater-filled lugs
          roughnessFactor = mix(roughnessFactor, 0.19, footCavity * 0.88);
          roughnessFactor = mix(roughnessFactor, 0.042, footWaterPool * 0.96);
          roughnessFactor = mix(roughnessFactor, 0.62, footFoam * 0.55);
          `
        )
        .replace(
          '#include <normal_fragment_maps>',
          `
          #include <normal_fragment_maps>
          float camDistT = length(vViewPosition);
          // 1. High-frequency close-up stone/needle micro-grit normal (skipped past 15m!)
          float detailFade = clamp(1.0 - camDistT / 15.0, 0.0, 1.0);
          if (detailFade > 0.01 && waterDepth < 0.96) {
            float epsM = 0.018;
            float d0 = umbraNoise(wpXZ * 18.0) * 0.55 + umbraNoise(wpXZ * 42.0) * 0.45;
            float dxM = umbraNoise((wpXZ + vec2(epsM, 0.0)) * 18.0) * 0.55 + umbraNoise((wpXZ + vec2(epsM, 0.0)) * 42.0) * 0.45;
            float dzM = umbraNoise((wpXZ + vec2(0.0, epsM)) * 18.0) * 0.55 + umbraNoise((wpXZ + vec2(0.0, epsM)) * 42.0) * 0.45;
            vec3 gritGradW = vec3(-(dxM - d0), 0.0, -(dzM - d0)) * (1.2 * detailFade * (1.0 - waterDepth * 0.95));
            normal = normalize(normal + mat3(viewMatrix) * gritGradW);
          }

          // 1b. Carve real 3D Vibram bootprint relief directly into active terrain normal
          if (dot(footNormGrad, footNormGrad) > 0.0001) {
            vec3 fpGradW = vec3(-footNormGrad.x, 0.0, -footNormGrad.y) * (1.0 - footWaterPool * 0.72);
            normal = normalize(normal + mat3(viewMatrix) * fpGradW);
          }

          // 2. Crisp 2-layer damped Lagarde/Frostbite capillary rain ripples + live footstep wave trains
          float ripMask = clamp(waterDepth * 1.0 + wetZone * 0.20, 0.0, 1.0);
          if (ripMask > 0.02 && camDistT < 22.0) {
            float rFade = smoothstep(22.0, 3.5, camDistT) * clamp(waterDepth * 1.0 + wetZone * 0.08, 0.0, 1.0);
            mat2 rRot1 = mat2(0.84, -0.54, 0.54, 0.84);
            vec2 rip1 = umbraComputeRipple(wpXZ * 1.85, uWeatherTime * 0.86, 48.0, 52.0);
            vec2 rip2 = umbraComputeRipple(rRot1 * wpXZ * 2.75 + vec2(3.7, -2.1), uWeatherTime * 1.04 + 0.37, 56.0, 62.0);
            vec2 breeze = vec2(
              cos(wpXZ.x * 10.5 + uWeatherTime * 2.4) * sin(wpXZ.y * 7.2 - uWeatherTime * 1.6),
              sin(wpXZ.x * 8.4 - uWeatherTime * 1.9) * cos(wpXZ.y * 10.1 + uWeatherTime * 2.2)
            ) * 0.018;
            vec2 rainGrad = (rip1 * 0.52 + rip2 * 0.34) * (0.24 * uRainIntensity) + breeze;

            vec2 footGrad = vec2(0.0);
            float footBoost = 0.0;
            if (inRippleBounds) {
            for (int k = 0; k < 16; k++) {
              vec4 rp = uFootRipples[k];
              float rAge = uFootTime - rp.z;
              if (rp.w > 0.01 && rAge >= 0.0 && rAge < 4.6) {
                vec2 dVec = wpXZ - rp.xy;
                float rd = length(dVec);
                if (rd < 3.1) {
                  float rad1 = 0.07 + rAge * (1.06 - rAge * 0.068);
                  float w1 = 0.08 + rAge * 0.04;
                  float df1 = rd - rad1;
                  float env1 = exp(-(df1 * df1) / (w1 * w1));

                  float rad2 = 0.045 + rAge * (0.68 - rAge * 0.04);
                  float w2 = 0.068 + rAge * 0.03;
                  float df2 = rd - rad2;
                  float env2 = exp(-(df2 * df2) / (w2 * w2)) * 0.72;

                  float rad3 = 0.03 + rAge * (0.40 - rAge * 0.02);
                  float df3 = rd - rad3;
                  float env3 = exp(-(df3 * df3) / 0.009) * 0.46;

                  float ang = atan(dVec.y, dVec.x);
                  float wobble = 0.84 + 0.16 * sin(ang * 5.0 + rp.x * 3.7) * cos(ang * 3.0 - rp.y * 2.9);

                  float envFade = (1.0 - smoothstep(0.0, 4.6, rAge))
                                * smoothstep(0.0, 0.045, rAge)
                                * smoothstep(0.04, 0.22, rd)
                                * exp(-rd * 0.44)
                                * rp.w * wobble;
                  float slope = (sin(df1 * 32.0) * env1 + sin(df2 * 46.0) * env2 + sin(df3 * 62.0) * env3) * envFade;
                  vec2 rDir = dVec / max(rd, 0.012);
                  footGrad += rDir * (slope * 1.12);
                  footBoost = max(footBoost, (env1 + env2 * 0.6 + env3 * 0.4) * envFade);
                }
              }
            }
            }

            vec2 totalGrad = rainGrad * rFade + footGrad * clamp(waterDepth * 1.0 + wetZone * 0.36, 0.0, 1.0);
            vec3 waterNormW = normalize(vec3(-totalGrad.x, 1.0, -totalGrad.y));
            vec3 waterNormV = normalize(mat3(viewMatrix) * waterNormW);
            float blendW = clamp(waterDepth * 0.96 + wetZone * 0.10 + footBoost * wetZone * 0.35, 0.0, 1.0);
            normal = normalize(mix(normal, waterNormV, blendW));
          }
          `
        )
        .replace(
          '#include <dithering_fragment>',
          `if (uCloudShadowStrength > 0.01 && uSunDir.y > 0.03) {
            vec2 sunProj = vWPos.xz - uSunDir.xz * (85.0 / max(0.22, uSunDir.y));
            vec2 wmUv = sunProj * 0.0028 + uCloudOffset;
            float wmRaw = texture2D(uWeatherMapTex, wmUv).r;
            float wmCov = smoothstep(1.0 - uCloudCoverage * 1.08, 1.0 - uCloudCoverage * 0.42 + 0.12, wmRaw);
            float cShade = 1.0 - wmCov * uCloudShadowStrength * smoothstep(0.02, 0.22, uSunDir.y);
            gl_FragColor.rgb *= cShade;
          }
          {
            float tDist = length(vWPos - cameraPosition);
            float cemBias = exp(-dot(vWPos.xz - uCemeteryCenter, vWPos.xz - uCemeteryCenter) / 560.0);
            float hDens = uHeightFogDensity * (1.0 + cemBias * 0.9) * exp(-max(0.0, vWPos.y - 0.3) * 0.60);
            float hFog = 1.0 - exp(-tDist * hDens);
            gl_FragColor.rgb = mix(gl_FragColor.rgb, uFogTint, clamp(hFog * 0.24, 0.0, 0.24));
          }
          #include <dithering_fragment>`
        );
  };
  mat.customProgramCacheKey = () => 'umbra_openworld_terrain_v3';
  return mat;
}

/**
 * Optical Beer-Lambert + Fresnel + damped capillary rain ripples + sun/moon glints
 * + live tungsten flashlight shimmer water shader for river stream & dark swamp.
 */
function createOpticalWaterMaterial(weatherUniforms: WeatherSurfaceUniforms, isSwamp: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: weatherUniforms.uWeatherTime,
      uRainIntensity: weatherUniforms.uRainIntensity,
      uSunDir: weatherUniforms.uSunDir,
      uMoonDir: weatherUniforms.uMoonDir,
      uMoonColor: weatherUniforms.uMoonColor,
      uSkyZenithColor: weatherUniforms.uSkyZenithColor,
      uFogTint: weatherUniforms.uFogTint,
      uFlashPos: weatherUniforms.uFlashPos,
      uFlashDir: weatherUniforms.uFlashDir,
      uFlashOn: weatherUniforms.uFlashOn,
      uWeatherMapTex: weatherUniforms.uWeatherMapTex,
      uCloudCoverage: weatherUniforms.uCloudCoverage,
      uCloudOffset: weatherUniforms.uCloudOffset,
      uFlarePos: weatherUniforms.uFlarePos,
      uFlareIntensity: weatherUniforms.uFlareIntensity,
      uLightningFlash: weatherUniforms.uLightningFlash,
      uIsSwamp: { value: isSwamp ? 1.0 : 0.0 },
    },
    vertexShader: /* glsl */ `
      attribute vec2 aFlow;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec2 vFlow;
      void main() {
        vUv = uv;
        vFlow = aFlow;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uRainIntensity;
      uniform vec3 uSunDir;
      uniform vec3 uMoonDir;
      uniform vec3 uMoonColor;
      uniform vec3 uSkyZenithColor;
      uniform vec3 uFogTint;
      uniform vec3 uFlashPos;
      uniform vec3 uFlashDir;
      uniform float uFlashOn;
      uniform sampler2D uWeatherMapTex;
      uniform float uCloudCoverage;
      uniform vec2 uCloudOffset;
      uniform vec3 uFlarePos;
      uniform float uFlareIntensity;
      uniform float uLightningFlash;
      uniform float uIsSwamp;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec2 vFlow;

      float wHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      vec2 wHash22(vec2 p) {
        p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
        return fract(sin(p) * 43758.5453);
      }
      float wNoise(vec2 p) {
        vec2 i = floor(p), f = fract(p), u = f*f*(3.0-2.0*f);
        return mix(mix(wHash(i), wHash(i+vec2(1.,0.)), u.x), mix(wHash(i+vec2(0.,1.)), wHash(i+vec2(1.,1.)), u.x), u.y);
      }
      vec2 wComputeRipple(vec2 uv, float tVal, float freq, float decay) {
        vec2 cell = floor(uv);
        vec2 fuv = fract(uv);
        vec2 qBase = step(vec2(0.5), fuv) - 1.0;
        vec2 grad = vec2(0.0);
        for (int j = 0; j <= 1; j++) {
          for (int i = 0; i <= 1; i++) {
            vec2 off = qBase + vec2(float(i), float(j));
            vec2 rnd = wHash22(cell + off);
            float life = fract(tVal + rnd.x);
            vec2 delta = fuv - (off + 0.18 + rnd * 0.64);
            float dist = length(delta);
            float diff = dist - life * 0.56;
            float env = exp(-diff * diff * decay) * smoothstep(0.0, 0.04, dist) * (1.0 - life) * (1.0 - life);
            grad += (delta / max(dist, 0.002)) * (cos(diff * freq) * env);
          }
        }
        return grad;
      }

      void main() {
        vec2 flowDir = uIsSwamp > 0.5 ? vec2(0.08, 0.05) : normalize(vFlow + vec2(0.0001));
        vec2 uvA = vWorldPos.xz * 0.48 - flowDir * uTime * (uIsSwamp > 0.5 ? 0.12 : 1.05);
        vec2 uvB = vWorldPos.xz * 0.96 - flowDir * uTime * (uIsSwamp > 0.5 ? 0.08 : 1.52) + vec2(3.1, -2.4);

        float n1 = wNoise(uvA);
        float n2 = wNoise(uvB);

        // Damped capillary rain ripple gradients (replaces periodic tiled rings)
        float camDist = length(cameraPosition - vWorldPos);
        vec2 rainGrad = vec2(0.0);
        if (uRainIntensity > 0.03 && camDist < 34.0) {
          float rFade = smoothstep(34.0, 4.0, camDist) * uRainIntensity;
          mat2 rr = mat2(0.84, -0.54, 0.54, 0.84);
          rainGrad = (
            wComputeRipple(vWorldPos.xz * 1.45, uTime * 0.82, 46.0, 50.0) * 0.55 +
            wComputeRipple(rr * vWorldPos.xz * 2.25 + vec2(4.1, -1.7), uTime * 1.02 + 0.31, 54.0, 58.0) * 0.35
          ) * (0.28 * rFade);
        }

        vec3 n = normalize(vec3(
          (n1 - 0.5) * 0.24 + (n2 - 0.5) * 0.14 - rainGrad.x,
          1.0,
          (n2 - 0.5) * 0.24 - (n1 - 0.5) * 0.14 - rainGrad.y
        ));
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        vec3 reflDir = reflect(-viewDir, n);
        float fresnel = 0.03 + 0.97 * pow(1.0 - max(0.0, dot(viewDir, n)), 5.0);

        // Optical Beer-Lambert absorption: shallow translucent olive/pebble -> murky deep black-teal
        float bankMask = uIsSwamp > 0.5 ? 1.0 : sin(clamp(vUv.x, 0.0, 1.0) * 3.14159265);
        float depth = mix(0.15, uIsSwamp > 0.5 ? 2.4 : 1.8, clamp(bankMask, 0.0, 1.0));
        vec3 absorb = exp(-vec3(1.6, 0.85, 0.72) * depth);
        vec3 shallowBed = uIsSwamp > 0.5 ? vec3(0.06, 0.08, 0.05) : vec3(0.18, 0.16, 0.12);
        vec3 deepCol = uIsSwamp > 0.5 ? vec3(0.015, 0.028, 0.022) : vec3(0.02, 0.048, 0.052);
        vec3 waterCol = mix(deepCol, shallowBed, absorb.g);

        // Dynamic sky + cloud coverage + dark bank treeline reflection (zero extra scene pass)
        float skyUp = smoothstep(-0.04, 0.55, reflDir.y);
        vec3 reflCol = mix(uFogTint * 1.18, uSkyZenithColor * 1.32, skyUp);
        if (reflDir.y > 0.02) {
          vec2 cProj = reflDir.xz / (reflDir.y + 0.18);
          vec2 cUv = (vWorldPos.xz + cProj * 18.0) * 0.0028 + uCloudOffset;
          float cRaw = texture2D(uWeatherMapTex, cUv).r;
          float cMask = smoothstep(1.0 - uCloudCoverage * 1.05, 1.0 - uCloudCoverage * 0.35 + 0.14, cRaw);
          vec3 cloudLight = mix(uFogTint * 0.85, uMoonColor * 0.65 + vec3(0.18, 0.22, 0.28) * smoothstep(-0.02, 0.25, uSunDir.y), 0.55);
          cloudLight += vec3(0.55, 0.68, 0.92) * uLightningFlash * 0.9;
          reflCol = mix(reflCol, cloudLight, cMask * 0.58 * smoothstep(0.02, 0.22, reflDir.y));
        }
        // Dark opposite-bank conifer silhouette band in reflected horizon
        float treeAng = atan(reflDir.z, reflDir.x);
        float treeJag = wNoise(vec2(treeAng * 14.0, 2.7)) * 0.6 + wNoise(vec2(treeAng * 32.0, -1.9)) * 0.4;
        float treeTop = mix(0.08, 0.21, treeJag);
        float treeSil = (1.0 - smoothstep(treeTop - 0.03, treeTop + 0.02, max(0.0, reflDir.y))) * smoothstep(-0.02, 0.05, reflDir.y + 0.04);
        reflCol = mix(reflCol, uFogTint * 0.28, treeSil * 0.72);
        reflCol += vec3(0.32, 0.44, 0.68) * uLightningFlash * 0.55 * skyUp;

        // Sun specular glint + cool Moon specular glint
        vec3 sunHalf = normalize(viewDir + normalize(uSunDir + vec3(0.0, 0.08, 0.0)));
        float sunSpec = pow(max(0.0, dot(n, sunHalf)), 128.0) * smoothstep(-0.04, 0.16, uSunDir.y) * 1.8;
        vec3 moonHalf = normalize(viewDir + normalize(uMoonDir + vec3(0.0, 0.08, 0.0)));
        float moonSpec = pow(max(0.0, dot(n, moonHalf)), 110.0) * smoothstep(-0.04, 0.14, uMoonDir.y) * 0.95;

        // Live warm tungsten flashlight pool & shimmer across the water surface
        vec3 flashContrib = vec3(0.0);
        if (uFlashOn > 0.01) {
          vec3 toP = vWorldPos - uFlashPos;
          float fDist = length(toP);
          if (fDist > 0.1 && fDist < 46.0) {
            vec3 lDir = toP / fDist;
            float cone = smoothstep(0.76, 0.96, dot(lDir, normalize(uFlashDir)));
            float atten = 1.0 / (1.0 + fDist * fDist * 0.045);
            vec3 fHalf = normalize(viewDir - lDir);
            float fSpec = pow(max(0.0, dot(n, fHalf)), 72.0) * 1.45;
            float fDiff = max(0.0, -lDir.y) * 0.12;
            flashContrib = vec3(1.0, 0.89, 0.72) * (fSpec + fDiff) * cone * atten * uFlashOn * 4.5;
          }
        }

        // Live crimson flare reflection & wet ripple sheen across dark water
        vec3 flareContrib = vec3(0.0);
        if (uFlareIntensity > 0.01) {
          vec3 toF = uFlarePos - vWorldPos;
          float flD = length(toF);
          if (flD > 0.1 && flD < 44.0) {
            vec3 fDir = toF / flD;
            vec3 fHalf = normalize(viewDir + fDir);
            float fSpec = pow(max(0.0, dot(n, fHalf)), 58.0) * 2.2;
            float fBounce = max(0.0, fDir.y) * 0.35;
            float fAtt = exp(-flD * 0.095) * uFlareIntensity;
            flareContrib = vec3(1.0, 0.24, 0.12) * (fSpec + fBounce) * fAtt;
          }
        }

        // Bank foam along stream edges
        float foamEdge = (1.0 - smoothstep(0.0, 0.18, min(vUv.x, 1.0 - vUv.x))) * (1.0 - uIsSwamp);
        float foam = foamEdge * smoothstep(0.32, 0.74, n1 * 0.65 + n2 * 0.5);

        vec3 col =
          mix(waterCol, reflCol, fresnel * 0.86) +
          vec3(1.0, 0.95, 0.85) * sunSpec +
          uMoonColor * moonSpec +
          flashContrib +
          flareContrib +
          mix(uFogTint * 1.4, vec3(0.75, 0.82, 0.90), 0.35) * (foam * 0.32);

        float alpha = clamp(0.60 + (1.0 - absorb.r) * 0.36 + fresnel * 0.16 + foam * 0.24, 0.0, 0.96);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

export class WorldChunkStreamer {
  public readonly terrainGroup = new THREE.Group();
  public readonly vegetationGroup = new THREE.Group();
  public readonly waterGroup = new THREE.Group();
  public readonly horizonGroup = new THREE.Group();

  private readonly chunks = new Map<string, ActiveChunk>();
  private readonly terrainMat: THREE.MeshStandardMaterial;
  private readonly vegLib: VegetationAssetLibrary;
  private readonly waterMatRiver: THREE.ShaderMaterial;
  private readonly waterMatSwamp: THREE.ShaderMaterial;
  private readonly exclusionZones: ExclusionZone[];
  private readonly collision: WorldCollisionIndex;
  private readonly horizonMesh: THREE.Mesh;
  private readonly horizonMat: THREE.MeshStandardMaterial;
  private lastCenterCx = 99999;
  private lastCenterCz = 99999;
  private pendingQueue: Array<{ cx: number; cz: number; dist2: number; lodTier: 0 | 1 | 2 }> = [];
  private warmupStreamingActive = false;
  private disposed = false;

  constructor(
    textures: TextureLibrary,
    weatherUniforms: WeatherSurfaceUniforms,
    footUniforms: TerrainFootprintUniforms,
    collision: WorldCollisionIndex,
    exclusionZones: ExclusionZone[]
  ) {
    this.collision = collision;
    this.exclusionZones = exclusionZones;

    this.terrainGroup.name = 'StreamedTerrainChunks';
    this.vegetationGroup.name = 'StreamedVegetationChunks';
    this.waterGroup.name = 'OpticalWaterSystem';
    this.horizonGroup.name = 'HorizonMountainRing';

    this.terrainMat = createAdvancedTerrainMaterial(textures, weatherUniforms, footUniforms);
    this.vegLib = new VegetationAssetLibrary(
      textures.bark.map,
      textures.bark.normalMap,
      textures.stone.map,
      textures.stone.normalMap,
      weatherUniforms
    );

    // Outer continuous 3.9 km mountain horizon ring with dynamic loaded-chunk clipmap cutout
    this.horizonMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.02,
      color: 0xffffff,
    });
    this.horizonMat.userData.uLoadedCenter = { value: new THREE.Vector2(0, 0) };
    this.horizonMat.userData.uClipHalfSize = { value: CHUNK_SIZE * (CHUNK_LOAD_RADIUS - 0.55) };
    this.horizonMat.onBeforeCompile = (shader) => {
      shader.uniforms.uLoadedCenter = this.horizonMat.userData.uLoadedCenter;
      shader.uniforms.uClipHalfSize = this.horizonMat.userData.uClipHalfSize;
      shader.uniforms.uWetness = weatherUniforms.uWetness;
      shader.uniforms.uFogTint = weatherUniforms.uFogTint;
      shader.vertexShader =
        `varying vec3 vHorizWPos;\nvarying vec3 vHorizWNorm;\n` +
        shader.vertexShader.replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>\nvHorizWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvHorizWNorm = normalize(mat3(modelMatrix) * objectNormal);`
        );
      shader.fragmentShader =
        `uniform vec2 uLoadedCenter;\nuniform float uClipHalfSize;\nuniform float uWetness;\nuniform vec3 uFogTint;\nvarying vec3 vHorizWPos;\nvarying vec3 vHorizWNorm;\n
         float hzHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
         float hzNoise(vec2 p) {
           vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
           return mix(
             mix(hzHash(i), hzHash(i + vec2(1.0, 0.0)), u.x),
             mix(hzHash(i + vec2(0.0, 1.0)), hzHash(i + vec2(1.0, 1.0)), u.x),
             u.y
           );
         }\n` +
        shader.fragmentShader
          .replace(
            '#include <clipping_planes_fragment>',
            `#include <clipping_planes_fragment>
             vec2 _hd = abs(vHorizWPos.xz - uLoadedCenter);
             if (max(_hd.x, _hd.y) < uClipHalfSize) discard;`
          )
          .replace(
            '#include <map_fragment>',
            `#include <map_fragment>
             float hzSlope = 1.0 - clamp(vHorizWNorm.y, 0.0, 1.0);
             float hzMacro = hzNoise(vHorizWPos.xz * 0.0085) * 0.6 + hzNoise(vHorizWPos.xz * 0.024) * 0.4;
             float hzStrata = hzNoise(vec2(vHorizWPos.x * 0.015 + vHorizWPos.z * 0.011, vHorizWPos.y * 0.095));
             float hzCanopy = hzNoise(vHorizWPos.xz * 0.075);
             float rockW = smoothstep(0.18, 0.56, hzSlope + max(0.0, (vHorizWPos.y - 52.0) / 85.0));
             vec3 forestCol = mix(vec3(0.026, 0.044, 0.032), vec3(0.056, 0.078, 0.052), hzCanopy * 0.7 + hzMacro * 0.3);
             vec3 slateCol = mix(vec3(0.075, 0.082, 0.094), vec3(0.165, 0.172, 0.185), hzStrata * 0.65 + hzMacro * 0.35);
             vec3 ridgeMist = vec3(0.24, 0.27, 0.32) * smoothstep(95.0, 165.0, vHorizWPos.y) * smoothstep(0.12, 0.45, hzMacro);
             vec3 hzBase = mix(forestCol, slateCol, rockW) + ridgeMist * 0.32;
             // Subtle wet darkening in storms
             diffuseColor.rgb = mix(diffuseColor.rgb, hzBase, 0.88) * mix(1.0, 0.76, uWetness * (1.0 - rockW * 0.3));`
          )
          .replace(
            '#include <roughnessmap_fragment>',
            `#include <roughnessmap_fragment>
             roughnessFactor = mix(0.95, 0.78, uWetness * 0.65);`
          )
          .replace(
            '#include <dithering_fragment>',
            `{
               float hzD = length(vHorizWPos - cameraPosition);
               float hzAtm = smoothstep(260.0, 1650.0, hzD) * 0.68;
               gl_FragColor.rgb = mix(gl_FragColor.rgb, uFogTint * 1.08, hzAtm);
             }
             #include <dithering_fragment>`
          );
    };
    this.horizonMat.customProgramCacheKey = () => 'umbra_horizon_clipmap_v2';
    this.horizonMesh = new THREE.Mesh(buildHorizonMountainRing(), this.horizonMat);
    this.horizonMesh.receiveShadow = false;
    this.horizonMesh.castShadow = false;
    this.horizonGroup.add(this.horizonMesh);

    // Optical sloping river ribbons + dark swamp & outer lake sheets
    this.waterMatRiver = createOpticalWaterMaterial(weatherUniforms, false);
    this.waterMatSwamp = createOpticalWaterMaterial(weatherUniforms, true);

    const mainRiverMesh = new THREE.Mesh(buildRiverRibbon(MAIN_RIVER_SAMPLES), this.waterMatRiver);
    mainRiverMesh.renderOrder = 2;
    this.waterGroup.add(mainRiverMesh);

    const tribRiverMesh = new THREE.Mesh(buildRiverRibbon(WEST_TRIBUTARY_SAMPLES), this.waterMatRiver);
    tribRiverMesh.renderOrder = 2;
    this.waterGroup.add(tribRiverMesh);

    const makeFlatSheet = (cx: number, cz: number, r: number, y: number) => {
      const g = new THREE.CircleGeometry(r, 40);
      g.rotateX(-Math.PI / 2);
      const count = g.attributes.position.count;
      g.setAttribute('aFlow', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
      const m = new THREE.Mesh(g, this.waterMatSwamp);
      m.position.set(cx, y, cz);
      m.renderOrder = 2;
      this.waterGroup.add(m);
    };
    makeFlatSheet(SWAMP_CENTER.x, SWAMP_CENTER.z, SWAMP_CENTER.radius * 1.05, SWAMP_CENTER.waterY);
    makeFlatSheet(OUTER_LAKE_CENTER.x, OUTER_LAKE_CENTER.z, OUTER_LAKE_CENTER.radius * 1.08, OUTER_LAKE_CENTER.waterY);
  }

  /** Pre-loads immediate spawn 3x3 chunk square synchronously; streams outer rings closest-first with zero sky gap. */
  public warmUpAround(x: number, z: number, syncRadius = 1): void {
    const ccx = Math.floor(x / CHUNK_SIZE + 0.5);
    const ccz = Math.floor(z / CHUNK_SIZE + 0.5);
    this.lastCenterCx = ccx;
    this.lastCenterCz = ccz;
    this.horizonMat.userData.uLoadedCenter.value.set(ccx * CHUNK_SIZE, ccz * CHUNK_SIZE);
    this.pendingQueue.length = 0;
    const maxR = Math.min(CHUNK_LOAD_RADIUS, Math.max(1, syncRadius));
    for (let dz = -CHUNK_LOAD_RADIUS; dz <= CHUNK_LOAD_RADIUS; dz++) {
      for (let dx = -CHUNK_LOAD_RADIUS; dx <= CHUNK_LOAD_RADIUS; dx++) {
        const d2 = dx * dx + dz * dz;
        if (d2 > CHUNK_LOAD_RADIUS * CHUNK_LOAD_RADIUS + 1) continue;
        const lod: 0 | 1 | 2 = d2 <= 1 ? 0 : d2 <= 4 ? 1 : 2;
        if (Math.abs(dx) <= maxR && Math.abs(dz) <= maxR) {
          this.buildAndMountChunk(ccx + dx, ccz + dz, lod);
        } else {
          this.pendingQueue.push({ cx: ccx + dx, cz: ccz + dz, dist2: d2, lodTier: lod });
        }
      }
    }
    this.pendingQueue.sort((a, b) => a.dist2 - b.dist2);
    this.warmupStreamingActive = this.pendingQueue.length > 0;
    this.horizonMat.userData.uClipHalfSize.value =
      this.pendingQueue.length > 0
        ? CHUNK_SIZE * (maxR + 0.42)
        : CHUNK_SIZE * (CHUNK_LOAD_RADIUS - 0.55);
  }

  private buildAndMountChunk(cx: number, cz: number, lodTier: 0 | 1 | 2): void {
    const key = chunkKey(cx, cz);
    const existing = this.chunks.get(key);
    if (existing && existing.lodTier === lodTier) return;
    if (existing) this.disposeChunk(existing);

    const segs = lodTier === 0 ? 40 : lodTier === 1 ? 26 : 16;
    const geometry = buildTerrainChunkGeometry(cx, cz, segs);
    const mesh = new THREE.Mesh(geometry, this.terrainMat);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.name = `TerrainChunk_${cx}_${cz}`;
    this.terrainGroup.add(mesh);

    const veg = buildChunkVegetation(cx, cz, CHUNK_SIZE, this.vegLib, this.exclusionZones, lodTier);
    this.vegetationGroup.add(veg.group);
    this.collision.registerChunkColliders(key, veg.colliders);

    this.chunks.set(key, { cx, cz, key, mesh, geometry, veg, lodTier });
    this.graphVersion++;
  }

  private disposeChunk(chunk: ActiveChunk): void {
    this.terrainGroup.remove(chunk.mesh);
    chunk.geometry.dispose();
    this.vegetationGroup.remove(chunk.veg.group);
    chunk.veg.dispose();
    this.collision.unregisterChunk(chunk.key);
    this.chunks.delete(chunk.key);
    this.graphVersion++;
  }

  /** Monotonically increasing counter bumped whenever streamed chunk meshes change. */
  public graphVersion = 0;

  /** Time-sliced streaming update around player position (zero GC when steady). */
  public update(playerX: number, playerZ: number, maxBuildsPerFrame = 1): void {
    if (this.disposed) return;
    const ccx = Math.floor(playerX / CHUNK_SIZE + 0.5);
    const ccz = Math.floor(playerZ / CHUNK_SIZE + 0.5);

    if (ccx !== this.lastCenterCx || ccz !== this.lastCenterCz) {
      this.lastCenterCx = ccx;
      this.lastCenterCz = ccz;
      this.horizonMat.userData.uLoadedCenter.value.set(ccx * CHUNK_SIZE, ccz * CHUNK_SIZE);

      // Unload chunks beyond hysteresis radius
      for (const ch of Array.from(this.chunks.values())) {
        const dx = ch.cx - ccx;
        const dz = ch.cz - ccz;
        if (dx * dx + dz * dz > CHUNK_UNLOAD_RADIUS * CHUNK_UNLOAD_RADIUS) {
          this.disposeChunk(ch);
        }
      }

      // Queue needed chunks sorted closest-first
      this.pendingQueue.length = 0;
      for (let dz = -CHUNK_LOAD_RADIUS; dz <= CHUNK_LOAD_RADIUS; dz++) {
        for (let dx = -CHUNK_LOAD_RADIUS; dx <= CHUNK_LOAD_RADIUS; dx++) {
          const d2 = dx * dx + dz * dz;
          if (d2 > CHUNK_LOAD_RADIUS * CHUNK_LOAD_RADIUS + 1) continue;
          const cx = ccx + dx;
          const cz = ccz + dz;
          const k = chunkKey(cx, cz);
          const lod: 0 | 1 | 2 = d2 <= 1 ? 0 : d2 <= 4 ? 1 : 2;
          const ex = this.chunks.get(k);
          if (!ex || ex.lodTier !== lod) {
            this.pendingQueue.push({ cx, cz, dist2: d2, lodTier: lod });
          }
        }
      }
      this.pendingQueue.sort((a, b) => a.dist2 - b.dist2);
    }

    const budget = this.warmupStreamingActive ? Math.max(maxBuildsPerFrame, 2) : maxBuildsPerFrame;
    let built = 0;
    while (this.pendingQueue.length > 0 && built < budget) {
      const next = this.pendingQueue.shift()!;
      this.buildAndMountChunk(next.cx, next.cz, next.lodTier);
      built++;
    }
    if (this.pendingQueue.length === 0) {
      this.warmupStreamingActive = false;
      this.horizonMat.userData.uClipHalfSize.value = CHUNK_SIZE * (CHUNK_LOAD_RADIUS - 0.55);
    }
  }

  /** Rebuilds entire world chunks + horizon ring after seed change. */
  public rebuildForSeed(playerX: number, playerZ: number): void {
    for (const ch of Array.from(this.chunks.values())) {
      this.disposeChunk(ch);
    }
    this.horizonMesh.geometry.dispose();
    this.horizonMesh.geometry = buildHorizonMountainRing();
    this.lastCenterCx = 99999;
    this.warmUpAround(playerX, playerZ);
  }

  public getStats(): {
    loadedChunks: number;
    pendingChunks: number;
    totalTrees: number;
    totalUnderstory: number;
    playableRadius: number;
  } {
    let totalTrees = 0;
    let totalUnderstory = 0;
    for (const ch of this.chunks.values()) {
      totalTrees += ch.veg.treeCount;
      totalUnderstory += ch.veg.understoryCount;
    }
    return {
      loadedChunks: this.chunks.size,
      pendingChunks: this.pendingQueue.length,
      totalTrees,
      totalUnderstory,
      playableRadius: PLAYABLE_RADIUS,
    };
  }

  public dispose(): void {
    this.disposed = true;
    for (const ch of Array.from(this.chunks.values())) {
      this.disposeChunk(ch);
    }
    this.horizonMesh.geometry.dispose();
    this.horizonMat.dispose();
    this.terrainMat.dispose();
    this.vegLib.dispose();
    this.waterMatRiver.dispose();
    this.waterMatSwamp.dispose();
    this.waterGroup.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry) m.geometry.dispose();
    });
  }
}

/** Helper to sample height quickly without allocating objects. */
export function sampleFastHeight(x: number, z: number): number {
  return getGroundHeight(x, z);
}
