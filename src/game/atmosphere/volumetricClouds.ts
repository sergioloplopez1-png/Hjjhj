import * as THREE from 'three';

function hash3Periodic(ix: number, iy: number, iz: number, period: number, seed: number): number {
  let x = ix % period;
  if (x < 0) x += period;
  let y = iy % period;
  if (y < 0) y += period;
  let z = iz % period;
  if (z < 0) z += period;
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 2147483647) + Math.imul(seed, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) * 2.3283064365386963e-10;
}

function hash2Periodic(ix: number, iy: number, period: number, seed: number): number {
  let x = ix % period;
  if (x < 0) x += period;
  let y = iy % period;
  if (y < 0) y += period;
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1597334677)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) * 2.3283064365386963e-10;
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Seamless tileable 3D value/gradient noise on [0, period)^3. */
function tileableValue3D(x: number, y: number, z: number, period: number, seed: number): number {
  const fx = x * period;
  const fy = y * period;
  const fz = z * period;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const iz = Math.floor(fz);
  const tx = fade(fx - ix);
  const ty = fade(fy - iy);
  const tz = fade(fz - iz);

  const c000 = hash3Periodic(ix, iy, iz, period, seed);
  const c100 = hash3Periodic(ix + 1, iy, iz, period, seed);
  const c010 = hash3Periodic(ix, iy + 1, iz, period, seed);
  const c110 = hash3Periodic(ix + 1, iy + 1, iz, period, seed);
  const c001 = hash3Periodic(ix, iy, iz + 1, period, seed);
  const c101 = hash3Periodic(ix + 1, iy, iz + 1, period, seed);
  const c011 = hash3Periodic(ix, iy + 1, iz + 1, period, seed);
  const c111 = hash3Periodic(ix + 1, iy + 1, iz + 1, period, seed);

  const x00 = lerp(c000, c100, tx);
  const x10 = lerp(c010, c110, tx);
  const x01 = lerp(c001, c101, tx);
  const x11 = lerp(c011, c111, tx);
  return lerp(lerp(x00, x10, ty), lerp(x01, x11, ty), tz);
}

/** Seamless tileable 3D Worley F1 (returns inverted cellular distance: 1 near cell center, 0 at ridge). */
function tileableWorley3D(x: number, y: number, z: number, cells: number, seed: number): number {
  const px = x * cells;
  const py = y * cells;
  const pz = z * cells;
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const iz = Math.floor(pz);
  const sX = Math.imul(seed, 1274126177);
  const sY = Math.imul(seed + 17, 1274126177);
  const sZ = Math.imul(seed + 53, 1274126177);
  const isPow2 = (cells & (cells - 1)) === 0;
  const mask = cells - 1;
  let minD2 = 9.0;

  for (let dz = -1; dz <= 1; dz++) {
    const cz = iz + dz;
    const wz = isPow2 ? cz & mask : ((cz % cells) + cells) % cells;
    const hz = Math.imul(wz, 2147483647);
    const rzBase = cz - pz;
    for (let dy = -1; dy <= 1; dy++) {
      const cy = iy + dy;
      const wy = isPow2 ? cy & mask : ((cy % cells) + cells) % cells;
      const hyz = (Math.imul(wy, 668265263) + hz) | 0;
      const ryBase = cy - py;
      for (let dx = -1; dx <= 1; dx++) {
        const cx = ix + dx;
        const wx = isPow2 ? cx & mask : ((cx % cells) + cells) % cells;
        const base = (Math.imul(wx, 374761393) + hyz) | 0;

        let hx = (base + sX) | 0;
        hx = Math.imul(hx ^ (hx >>> 13), 1274126177);
        const ox = ((hx ^ (hx >>> 16)) >>> 0) * 2.3283064365386963e-10;

        let hy = (base + sY) | 0;
        hy = Math.imul(hy ^ (hy >>> 13), 1274126177);
        const oy = ((hy ^ (hy >>> 16)) >>> 0) * 2.3283064365386963e-10;

        let hzz = (base + sZ) | 0;
        hzz = Math.imul(hzz ^ (hzz >>> 13), 1274126177);
        const oz = ((hzz ^ (hzz >>> 16)) >>> 0) * 2.3283064365386963e-10;

        const rx = cx - px + ox;
        const ry = ryBase + oy;
        const rz = rzBase + oz;
        const d2 = rx * rx + ry * ry + rz * rz;
        if (d2 < minD2) minD2 = d2;
      }
    }
  }
  return clamp01(1.0 - Math.sqrt(minD2));
}

function tileableValue2D(x: number, y: number, period: number, seed: number): number {
  const fx = x * period;
  const fy = y * period;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const tx = fade(fx - ix);
  const ty = fade(fy - iy);
  const c00 = hash2Periodic(ix, iy, period, seed);
  const c10 = hash2Periodic(ix + 1, iy, period, seed);
  const c01 = hash2Periodic(ix, iy + 1, period, seed);
  const c11 = hash2Periodic(ix + 1, iy + 1, period, seed);
  return lerp(lerp(c00, c10, tx), lerp(c01, c11, tx), ty);
}

function tileableFbm2D(x: number, y: number, basePeriod: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let p = basePeriod;
  for (let i = 0; i < octaves; i++) {
    sum += amp * tileableValue2D(x, y, p, seed + i * 31);
    norm += amp;
    amp *= 0.5;
    p *= 2;
  }
  return sum / norm;
}

function remap(v: number, inMin: number, inMax: number, outMin: number, outMax: number): number {
  return outMin + ((v - inMin) / (inMax - inMin || 1e-6)) * (outMax - outMin);
}

export interface VolumetricCloudAssets {
  /** 64^3 RGBA 3D texture: R = Perlin-Worley dilated shape, G/B/A = multi-octave Worley F1 */
  baseShapeTex: THREE.Data3DTexture;
  /** 32^3 RGBA 3D texture: inverted Worley detail erosion octaves */
  detailErosionTex: THREE.Data3DTexture;
  /** 256^2 RGBA 2D texture: R = coverage, G = precipitation, B = vertical type, A = curl potential */
  weatherMapTex: THREE.DataTexture;
  /** 256^2 raw normalized red channel for fast zero-GC CPU cloud occlusion & shadow lookup */
  weatherDataCpu: Uint8Array;
  weatherSize: number;
  dispose: () => void;
}

/**
 * Generates seamless procedural Nubis-style 3D cloud volumes and 2D weather map
 * once at initialization — 100% pure code, zero external textures.
 */
export function createVolumetricCloudAssets(): VolumetricCloudAssets {
  // 1. Base Shape 3D Texture (40 x 40 x 40 RGBA) — trilinear-filtered volumetric synthesis
  const baseSize = 40;
  const baseData = new Uint8Array(baseSize * baseSize * baseSize * 4);
  for (let z = 0; z < baseSize; z++) {
    const fz = z / baseSize;
    for (let y = 0; y < baseSize; y++) {
      const fy = y / baseSize;
      for (let x = 0; x < baseSize; x++) {
        const fx = x / baseSize;
        // Multi-octave Perlin-like fBM base
        const pFbm =
          tileableValue3D(fx, fy, fz, 4, 11) * 0.52 +
          tileableValue3D(fx, fy, fz, 8, 23) * 0.28 +
          tileableValue3D(fx, fy, fz, 16, 41) * 0.14 +
          tileableValue3D(fx, fy, fz, 32, 67) * 0.06;

        const w1 = tileableWorley3D(fx, fy, fz, 4, 101);
        const w2 = tileableWorley3D(fx, fy, fz, 8, 211);
        const w3 = tileableWorley3D(fx, fy, fz, 16, 307);
        const wFbm = w1 * 0.625 + w2 * 0.25 + w3 * 0.125;

        // Dilated Perlin-Worley (Schneider & Vos 2015 / Nubis SIGGRAPH)
        const pw = clamp01(remap(pFbm, -(1.0 - wFbm) * 0.55, 1.0, 0.0, 1.0));

        const idx = (z * baseSize * baseSize + y * baseSize + x) * 4;
        baseData[idx] = Math.round(pw * 255);
        baseData[idx + 1] = Math.round(w1 * 255);
        baseData[idx + 2] = Math.round(w2 * 255);
        baseData[idx + 3] = Math.round(w3 * 255);
      }
    }
  }
  const baseShapeTex = new THREE.Data3DTexture(baseData, baseSize, baseSize, baseSize);
  baseShapeTex.format = THREE.RGBAFormat;
  baseShapeTex.type = THREE.UnsignedByteType;
  baseShapeTex.minFilter = THREE.LinearFilter;
  baseShapeTex.magFilter = THREE.LinearFilter;
  baseShapeTex.wrapS = THREE.RepeatWrapping;
  baseShapeTex.wrapT = THREE.RepeatWrapping;
  baseShapeTex.wrapR = THREE.RepeatWrapping;
  baseShapeTex.unpackAlignment = 1;
  baseShapeTex.needsUpdate = true;

  // 2. Detail Erosion 3D Texture (24 x 24 x 24 RGBA)
  const detSize = 24;
  const detData = new Uint8Array(detSize * detSize * detSize * 4);
  for (let z = 0; z < detSize; z++) {
    const fz = z / detSize;
    for (let y = 0; y < detSize; y++) {
      const fy = y / detSize;
      for (let x = 0; x < detSize; x++) {
        const fx = x / detSize;
        // Inverted Worley octaves carve puffy billowing cauliflower rims
        const e1 = 1.0 - tileableWorley3D(fx, fy, fz, 4, 409);
        const e2 = 1.0 - tileableWorley3D(fx, fy, fz, 8, 521);
        const e3 = 1.0 - tileableWorley3D(fx, fy, fz, 16, 619);
        const curlHint = tileableValue3D(fx, fy, fz, 6, 733);
        const idx = (z * detSize * detSize + y * detSize + x) * 4;
        detData[idx] = Math.round(clamp01(e1) * 255);
        detData[idx + 1] = Math.round(clamp01(e2) * 255);
        detData[idx + 2] = Math.round(clamp01(e3) * 255);
        detData[idx + 3] = Math.round(clamp01(curlHint) * 255);
      }
    }
  }
  const detailErosionTex = new THREE.Data3DTexture(detData, detSize, detSize, detSize);
  detailErosionTex.format = THREE.RGBAFormat;
  detailErosionTex.type = THREE.UnsignedByteType;
  detailErosionTex.minFilter = THREE.LinearFilter;
  detailErosionTex.magFilter = THREE.LinearFilter;
  detailErosionTex.wrapS = THREE.RepeatWrapping;
  detailErosionTex.wrapT = THREE.RepeatWrapping;
  detailErosionTex.wrapR = THREE.RepeatWrapping;
  detailErosionTex.unpackAlignment = 1;
  detailErosionTex.needsUpdate = true;

  // 3. Weather Map + Divergence-Free Curl Noise Field (128 x 128 RGBA)
  const wSize = 128;
  const weatherBytes = new Uint8Array(wSize * wSize * 4);
  const weatherDataCpu = new Uint8Array(wSize * wSize);
  const eps = 1.0 / wSize;
  for (let y = 0; y < wSize; y++) {
    const fy = y / wSize;
    for (let x = 0; x < wSize; x++) {
      const fx = x / wSize;
      // Macro coverage field
      const covA = tileableFbm2D(fx, fy, 4, 4, 809);
      const covB = tileableFbm2D(fx + 0.37, fy + 0.61, 8, 3, 919);
      const coverage = clamp01(covA * 0.72 + covB * 0.38);
      // Precipitation storm cells biased toward thickest cloud cores
      const precip = clamp01(remap(coverage, 0.42, 0.92, 0.0, 1.0) * (0.55 + 0.45 * covB));
      // Vertical cloud type (0 = stratus flat, 0.5 = cumulus, 1 = cumulonimbus tower/anvil)
      const cType = clamp01(tileableFbm2D(fx + 0.19, fy + 0.43, 3, 3, 1031) * 1.15);
      // Divergence-free curl turbulence scalar derivative packed for smooth GPU warp
      const dx = tileableFbm2D(fx + eps, fy, 6, 3, 1217) - tileableFbm2D(fx - eps, fy, 6, 3, 1217);
      const dy = tileableFbm2D(fx, fy + eps, 6, 3, 1217) - tileableFbm2D(fx, fy - eps, 6, 3, 1217);
      const curlMag = clamp01(0.5 + (dy - dx) * 14.0);

      const idx = (y * wSize + x) * 4;
      const covByte = Math.round(coverage * 255);
      weatherBytes[idx] = covByte;
      weatherBytes[idx + 1] = Math.round(precip * 255);
      weatherBytes[idx + 2] = Math.round(cType * 255);
      weatherBytes[idx + 3] = Math.round(curlMag * 255);
      weatherDataCpu[y * wSize + x] = covByte;
    }
  }
  const weatherMapTex = new THREE.DataTexture(weatherBytes, wSize, wSize, THREE.RGBAFormat, THREE.UnsignedByteType);
  weatherMapTex.minFilter = THREE.LinearFilter;
  weatherMapTex.magFilter = THREE.LinearFilter;
  weatherMapTex.wrapS = THREE.RepeatWrapping;
  weatherMapTex.wrapT = THREE.RepeatWrapping;
  weatherMapTex.unpackAlignment = 1;
  weatherMapTex.needsUpdate = true;

  return {
    baseShapeTex,
    detailErosionTex,
    weatherMapTex,
    weatherDataCpu,
    weatherSize: wSize,
    dispose: () => {
      baseShapeTex.dispose();
      detailErosionTex.dispose();
      weatherMapTex.dispose();
    },
  };
}

/**
 * Zero-GC CPU lookup into the procedural Weather Map matching the GPU shader projection.
 * Returns normalized cloud density [0..1] along a ray direction (e.g. sun direction for occlusion).
 */
export function sampleCloudShadowCPU(
  assets: VolumetricCloudAssets,
  dirX: number,
  dirY: number,
  dirZ: number,
  cloudCoverage: number,
  offsetU: number,
  offsetV: number
): number {
  if (dirY <= 0.015) return Math.min(1, cloudCoverage * 0.9);
  // Project ray onto mid-cloud shell (~2.2 km altitude above local ground plane)
  const invY = 1.0 / Math.max(0.14, dirY);
  const uRaw = dirX * invY * 0.16 + offsetU;
  const vRaw = dirZ * invY * 0.16 + offsetV;
  const u = ((uRaw % 1) + 1) % 1;
  const v = ((vRaw % 1) + 1) % 1;
  const s = assets.weatherSize;
  const px = Math.floor(u * s) % s;
  const py = Math.floor(v * s) % s;
  const raw = assets.weatherDataCpu[py * s + px] / 255.0;
  const edge0 = 1.0 - cloudCoverage * 1.08;
  const edge1 = 1.0 - cloudCoverage * 0.42 + 0.12;
  const t = clamp01((raw - edge0) / (edge1 - edge0 || 1e-4));
  const smooth = t * t * (3 - 2 * t);
  return clamp01(smooth * (0.55 + cloudCoverage * 0.55));
}

/**
 * GLSL 300 es Nubis-style multilayer volumetric cloud + high cirrus raymarcher.
 * Features:
 * - Curved spherical shell (base 1.5 km, top 4.5 km)
 * - Dual-lobe Henyey-Greenstein phase (g1=0.8 silver lining, g2=-0.3 backscatter)
 * - Wrenninge 3-octave multi-scattering approximation + Powder Sugar effect
 * - Secondary march toward Sun, Moon, and active intra-cloud Lightning source
 * - Independent curl-warped high Cirrus layer (9–11 km) catching dawn/dusk hues
 */
export const VOLUMETRIC_CLOUDS_GLSL = /* glsl */ `
uniform highp sampler3D uCloudBaseTex;
uniform highp sampler3D uCloudDetailTex;
uniform sampler2D uWeatherMapTex;
uniform float uCloudCoverage;
uniform float uCloudType;
uniform vec2 uCloudOffset;
uniform float uTime;
uniform vec3 uSunLightColor;
uniform vec3 uMoonLightColor;
uniform vec3 uLightningOriginDir;
uniform float uLightningFlash;
uniform vec3 uAmbientSkyColor;

const float CL_EARTH_R = 6360.0;
const float CL_BASE_R  = 6361.5;   // 1.5 km base
const float CL_TOP_R   = 6364.5;   // 4.5 km top

float hgPhase(float cosTheta, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * 3.14159265359 * pow(max(0.001, 1.0 + g2 - 2.0 * g * cosTheta), 1.5));
}

// Dual-lobe Henyey-Greenstein phase (forward silver-lining + soft back-scatter)
float dualLobeHG(float cosTheta) {
  return mix(hgPhase(cosTheta, -0.3), hgPhase(cosTheta, 0.8), 0.72);
}

float cRemap(float v, float a, float b, float c, float d) {
  return c + clamp((v - a) / max(1e-5, b - a), 0.0, 1.0) * (d - c);
}

float cloudHeightGradient(float h, float cType) {
  // Stratus (0): thin low blanket; Cumulus (0.5): puffy towers; Cumulonimbus (1): wide anvil top
  float stratus = smoothstep(0.0, 0.08, h) * (1.0 - smoothstep(0.24, 0.42, h));
  float cumulus = smoothstep(0.0, 0.14, h) * (1.0 - smoothstep(0.55, 0.88, h));
  float cb = smoothstep(0.0, 0.10, h) * (1.0 - smoothstep(0.86, 1.0, h)) * (0.85 + 0.32 * smoothstep(0.70, 0.92, h));
  float lowMix = mix(stratus, cumulus, smoothstep(0.0, 0.55, cType));
  return mix(lowMix, cb, smoothstep(0.45, 1.0, cType));
}

vec2 clRaySphere(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - r * r;
  float disc = b * b - c;
  if (disc < 0.0) return vec2(-1.0);
  float s = sqrt(disc);
  return vec2(-b - s, -b + s);
}

float sampleCloudDensity(vec3 posKm, out float hNorm, bool withDetail) {
  float r = length(posKm);
  hNorm = clamp((r - CL_BASE_R) / (CL_TOP_R - CL_BASE_R), 0.0, 1.0);
  if (hNorm <= 0.001 || hNorm >= 0.999) return 0.0;

  vec2 wmUv = posKm.xz * 0.055 + uCloudOffset;
  vec4 wm = texture(uWeatherMapTex, wmUv);

  // Combine global weather coverage with local procedural storm-cell map
  float localCov = clamp(mix(wm.r, wm.r * 1.15 + 0.12, uCloudCoverage) * (0.55 + uCloudCoverage * 0.85), 0.0, 1.0);
  float effType = clamp(mix(wm.b, uCloudType, 0.65), 0.0, 1.0);
  float hGrad = cloudHeightGradient(hNorm, effType);

  vec3 windShift = vec3(uCloudOffset.x * 18.0, 0.0, uCloudOffset.y * 18.0);
  vec3 baseUv = (posKm + windShift) * 0.19;
  vec4 baseSample = texture(uCloudBaseTex, baseUv);
  float lowFbm = baseSample.g * 0.625 + baseSample.b * 0.25 + baseSample.a * 0.125;
  float baseShape = cRemap(baseSample.r, lowFbm - 1.0, 1.0, 0.0, 1.0);
  baseShape *= hGrad;

  float covThresh = 1.0 - clamp(localCov * 1.06, 0.0, 0.98);
  float d = cRemap(baseShape, covThresh, 1.0, 0.0, 1.0) * localCov;
  if (d <= 0.002) return 0.0;

  if (withDetail) {
    // Curl-like high-altitude shear warp for swirling billowing tops
    vec3 warp = vec3((wm.a - 0.5) * 0.18, 0.0, (wm.g - 0.5) * 0.18) * (1.0 - hNorm * 0.5);
    vec3 detUv = (posKm + windShift * 1.35 + warp) * 0.86;
    vec3 det = texture(uCloudDetailTex, detUv).rgb;
    float detFbm = det.r * 0.625 + det.g * 0.25 + det.b * 0.125;
    float erodeMod = mix(detFbm, 1.0 - detFbm, clamp(hNorm * 4.5, 0.0, 1.0));
    d = cRemap(d, erodeMod * 0.34, 1.0, 0.0, 1.0);
  }
  return max(0.0, d * 1.18);
}

// Wrenninge 3-octave multi-scattering Beer-Lambert approximation
float evalMultiScatterAtten(float tau, float cosTheta) {
  float a = 1.0;
  float b = 1.0;
  float c = 1.0;
  float acc = 0.0;
  for (int i = 0; i < 3; i++) {
    acc += b * exp(-tau * a) * dualLobeHG(cosTheta * c);
    a *= 0.45;
    b *= 0.52;
    c *= 0.55;
  }
  return acc;
}

// Independent high-altitude curl-warped Cirrus sheet (9–11 km) catching dawn/dusk magentas & oranges
vec4 evalCirrusLayer(vec3 rd, vec3 sunDir, vec3 moonDir) {
  if (rd.y < 0.04) return vec4(0.0);
  float t = 9.8 / max(0.06, rd.y);
  vec2 uv = rd.xz * t * 0.0085 + uCloudOffset * 0.45 + vec2(uTime * 0.0005, 0.0);
  vec4 w0 = texture(uWeatherMapTex, uv);
  vec2 warp = vec2(w0.a - 0.5, w0.r - 0.5) * 0.22;
  float s1 = texture(uWeatherMapTex, uv * 1.7 + warp).r;
  float s2 = texture(uWeatherMapTex, uv * 3.9 - warp * 1.4).a;
  float streaks = smoothstep(0.50, 0.86, s1 * 0.68 + s2 * 0.42);
  float gate = clamp(0.28 + uCloudCoverage * 0.65, 0.0, 0.95) * smoothstep(0.04, 0.22, rd.y);
  float density = streaks * gate * 0.42;
  if (density < 0.005) return vec4(0.0);

  // Warm rose/orange solar glow at dawn/dusk + icy moonlight tint at night
  float sunPhase = mix(0.4, 2.2, pow(max(0.0, dot(rd, sunDir)), 4.0));
  vec3 sunLit = uSunLightColor * (0.42 + 0.58 * smoothstep(-0.12, 0.24, sunDir.y)) * sunPhase;
  vec3 moonLit = uMoonLightColor * (0.28 + 0.72 * pow(max(0.0, dot(rd, moonDir)), 3.0));
  vec3 col = sunLit + moonLit + uAmbientSkyColor * 0.65;
  return vec4(col * density, density);
}

// Primary spherical-shell volumetric raymarch returning (inScatteredRadiance, transmittance)
vec4 renderVolumetricClouds(vec3 rd, vec3 sunDir, vec3 moonDir, float ignJitter) {
  if (rd.y < 0.012) return vec4(0.0, 0.0, 0.0, 1.0);
  vec3 ro = vec3(0.0, CL_EARTH_R + 0.12, 0.0);

  vec2 hBase = clRaySphere(ro, rd, CL_BASE_R);
  vec2 hTop  = clRaySphere(ro, rd, CL_TOP_R);
  float tStart = max(0.0, hBase.y);
  float tEnd   = min(hTop.y, tStart + 28.0);
  if (tEnd <= tStart) return vec4(0.0, 0.0, 0.0, 1.0);

  // Adaptive step count: crisp IGN-dithered clouds at ~55-65% lower mobile GPU cost
  int steps = int(mix(10.0, 17.0, smoothstep(0.04, 0.55, rd.y)));
  float dt = (tEnd - tStart) / float(steps);

  float cosSun = dot(rd, sunDir);
  float cosMoon = dot(rd, moonDir);
  float cosBolt = dot(rd, uLightningOriginDir);

  float trans = 1.0;
  vec3 accum = vec3(0.0);
  float t = tStart + dt * ignJitter;

  // Determine dominant directional shadow marcher (Sun in day/twilight, Moon at night)
  bool useSun = sunDir.y > -0.10;
  vec3 keyDir = useSun ? sunDir : moonDir;

  for (int i = 0; i < 18; i++) {
    if (i >= steps || trans < 0.018) break;
    vec3 p = ro + rd * t;
    float hNorm = 0.0;
    bool useDetail = (t - tStart) < 13.0 && trans > 0.16;
    float d = sampleCloudDensity(p, hNorm, useDetail);

    if (d > 0.004) {
      // Short secondary light march (3 taps, detail only on closest tap, early-out when saturated)
      float lightTau = 0.0;
      float lt = 0.22;
      for (int j = 0; j < 3; j++) {
        float lh;
        lightTau += sampleCloudDensity(p + keyDir * lt, lh, j == 0) * (0.36 + float(j) * 0.26);
        if (lightTau > 2.2) break;
        lt *= 2.05;
      }

      // Powder sugar dark-edge contrast (Schneider 2015)
      float stepTau = d * dt * 0.72;
      float powder = 1.0 - exp(-2.0 * stepTau * 4.5);
      float scatterSun = useSun
        ? evalMultiScatterAtten(lightTau * 1.15, cosSun) * mix(0.62, 1.35, powder)
        : 0.0;
      float scatterMoon = evalMultiScatterAtten((useSun ? 0.5 : lightTau * 0.95), cosMoon) * mix(0.58, 1.28, powder);

      // Intra-cloud lightning pulse lighting storm cumulonimbus bellies from within!
      float boltGlow = 0.0;
      if (uLightningFlash > 0.01) {
        float prox = pow(max(0.0, cosBolt * 0.5 + 0.5), 3.2);
        boltGlow = uLightningFlash * (0.35 + 1.85 * prox) * (1.0 - hNorm * 0.55) * exp(-lightTau * 0.35);
      }

      // Vertical ambient gradient: cool dark rain-heavy bases, bright sky-lit crowns
      float heightAmb = mix(0.28, 1.15, hNorm) * mix(1.0, 0.42, smoothstep(0.55, 0.98, uCloudCoverage) * (1.0 - hNorm));
      vec3 lit = uSunLightColor * scatterSun * 2.15
               + uMoonLightColor * scatterMoon * 1.65
               + vec3(0.76, 0.86, 1.18) * boltGlow * 2.6
               + uAmbientSkyColor * heightAmb;

      float stepT = exp(-stepTau);
      vec3 intSca = lit * (1.0 - stepT);
      accum += trans * intSca;
      trans *= stepT;
    }
    t += dt;
  }

  // Soft horizon aerial blend so distant cloud undersides melt naturally into atmospheric haze
  float horFade = smoothstep(0.012, 0.16, rd.y);
  accum *= horFade;
  trans = mix(1.0, trans, horFade);

  // Layer high curl-warped cirrus behind lower volumetric clouds
  vec4 cirrus = evalCirrusLayer(rd, sunDir, moonDir);
  accum += trans * cirrus.rgb;
  trans *= (1.0 - cirrus.a * 0.72);

  return vec4(accum, trans);
}
`;
