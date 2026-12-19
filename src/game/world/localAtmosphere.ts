/**
 * Local micro-atmosphere system:
 * - Stratified low-lying ground fog banks clinging to swamp, cemetery hollow, and river ravine.
 * - Adaptive GPU particles: warm fireflies in swamp/clearings at dusk/night (when not raining),
 *   and drifting forest spores / dust motes beneath ancient conifer canopies.
 */

import * as THREE from 'three';
import { createMulberry32 } from './seed';
import { SWAMP_CENTER, WORLD_POI_COORDS } from './splinesAndWater';
import { getGroundHeight } from './terrainField';

function makeSoftMistTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  g.addColorStop(0.0, 'rgba(182, 198, 206, 0.28)');
  g.addColorStop(0.45, 'rgba(148, 168, 180, 0.14)');
  g.addColorStop(0.82, 'rgba(120, 140, 152, 0.04)');
  g.addColorStop(1.0, 'rgba(100, 120, 130, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function makeGlowDotTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 32;
  c.height = 32;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(16, 16, 0.5, 16, 16, 15);
  g.addColorStop(0.0, 'rgba(255, 252, 210, 1.0)');
  g.addColorStop(0.35, 'rgba(220, 255, 120, 0.55)');
  g.addColorStop(1.0, 'rgba(180, 220, 60, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 32);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class LocalAtmosphereSystem {
  public readonly group = new THREE.Group();
  private readonly fogTex: THREE.CanvasTexture;
  private readonly dotTex: THREE.CanvasTexture;
  private readonly fogSheets: Array<{ mesh: THREE.Mesh; baseX: number; baseZ: number; phase: number; speed: number }> = [];
  private readonly fogMat: THREE.MeshBasicMaterial;
  private readonly fireflyMat: THREE.ShaderMaterial;
  private readonly sporeMat: THREE.ShaderMaterial;
  private readonly fireflyPoints: THREE.Points;
  private readonly sporePoints: THREE.Points;

  constructor() {
    this.group.name = 'LocalMicroAtmosphere';
    const rng = createMulberry32(55109);

    this.fogTex = makeSoftMistTexture();
    this.dotTex = makeGlowDotTexture();

    // Stratified ground fog banks anchored over swamp, cemetery hollow, crypt ruins, and ravine
    this.fogMat = new THREE.MeshBasicMaterial({
      map: this.fogTex,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      side: THREE.DoubleSide,
      color: 0xaabbc4,
    });

    const fogAnchors: ReadonlyArray<{ x: number; z: number; count: number; spread: number; size: number; yLift: number }> = [
      { x: SWAMP_CENTER.x, z: SWAMP_CENTER.z, count: 14, spread: 64, size: 34, yLift: 0.85 },
      { x: WORLD_POI_COORDS.cemetery.x, z: WORLD_POI_COORDS.cemetery.z, count: 7, spread: 24, size: 22, yLift: 0.72 },
      { x: WORLD_POI_COORDS.crypt_ruins.x, z: WORLD_POI_COORDS.crypt_ruins.z, count: 6, spread: 26, size: 24, yLift: 0.85 },
      { x: WORLD_POI_COORDS.bridge_south.x, z: WORLD_POI_COORDS.bridge_south.z, count: 5, spread: 22, size: 18, yLift: 0.55 },
      { x: WORLD_POI_COORDS.monoliths.x, z: WORLD_POI_COORDS.monoliths.z, count: 6, spread: 28, size: 22, yLift: 0.75 },
    ];

    const planeGeo = new THREE.PlaneGeometry(1, 1);
    for (const a of fogAnchors) {
      for (let i = 0; i < a.count; i++) {
        const fx = a.x + (rng() - 0.5) * a.spread * 1.4;
        const fz = a.z + (rng() - 0.5) * a.spread * 1.4;
        const gy = getGroundHeight(fx, fz);
        const m = new THREE.Mesh(planeGeo, this.fogMat);
        m.rotation.x = -Math.PI / 2;
        m.rotation.z = rng() * Math.PI * 2;
        const sz = a.size * (0.72 + rng() * 0.6);
        m.scale.set(sz, sz, 1);
        m.position.set(fx, Math.max(gy, SWAMP_CENTER.waterY + 0.15) + a.yLift + rng() * 1.2, fz);
        m.renderOrder = 3;
        this.group.add(m);
        this.fogSheets.push({ mesh: m, baseX: fx, baseZ: fz, phase: rng() * Math.PI * 2, speed: 0.18 + rng() * 0.22 });
      }
    }

    // GPU Fireflies concentrated around swamp, camp, clearings (active dusk/night when dry)
    const ffCount = 140;
    const ffPos = new Float32Array(ffCount * 3);
    const ffPhase = new Float32Array(ffCount);
    const ffCenters = [
      SWAMP_CENTER,
      WORLD_POI_COORDS.campsite,
      WORLD_POI_COORDS.cabin_ranger,
      WORLD_POI_COORDS.north_well,
      WORLD_POI_COORDS.bridge_south,
    ];
    for (let i = 0; i < ffCount; i++) {
      const c = ffCenters[i % ffCenters.length];
      const fx = c.x + (rng() - 0.5) * 68;
      const fz = c.z + (rng() - 0.5) * 68;
      const fy = Math.max(getGroundHeight(fx, fz), SWAMP_CENTER.waterY) + 0.8 + rng() * 2.8;
      ffPos[i * 3] = fx;
      ffPos[i * 3 + 1] = fy;
      ffPos[i * 3 + 2] = fz;
      ffPhase[i] = rng() * Math.PI * 2;
    }
    const ffGeo = new THREE.BufferGeometry();
    ffGeo.setAttribute('position', new THREE.BufferAttribute(ffPos, 3));
    ffGeo.setAttribute('aPhase', new THREE.BufferAttribute(ffPhase, 1));
    this.fireflyMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0.0 },
        uTex: { value: this.dotTex },
      },
      vertexShader: /* glsl */ `
        attribute float aPhase;
        uniform float uTime;
        varying float vPulse;
        void main() {
          vec3 p = position;
          p.x += sin(uTime * 0.65 + aPhase) * 1.4;
          p.y += sin(uTime * 1.05 + aPhase * 1.7) * 0.45;
          p.z += cos(uTime * 0.58 + aPhase * 0.9) * 1.4;
          vPulse = pow(max(0.0, sin(uTime * 1.9 + aPhase * 4.2)), 2.5);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = clamp((18.0 + vPulse * 14.0) / max(-mv.z, 1.0), 1.5, 14.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uTex;
        uniform float uOpacity;
        varying float vPulse;
        void main() {
          vec4 t = texture2D(uTex, gl_PointCoord);
          float a = t.a * vPulse * uOpacity;
          if (a < 0.01) discard;
          gl_FragColor = vec4(vec3(0.88, 1.0, 0.42) * 1.4, a);
        }
      `,
    });
    this.fireflyPoints = new THREE.Points(ffGeo, this.fireflyMat);
    this.fireflyPoints.frustumCulled = false;
    this.group.add(this.fireflyPoints);

    // Subtle toroidal drifting forest spores following camera
    const spCount = 120;
    const spPos = new Float32Array(spCount * 3);
    const spPhase = new Float32Array(spCount);
    for (let i = 0; i < spCount; i++) {
      spPos[i * 3] = (rng() - 0.5) * 44;
      spPos[i * 3 + 1] = rng() * 11;
      spPos[i * 3 + 2] = (rng() - 0.5) * 44;
      spPhase[i] = rng() * 6.283;
    }
    const spGeo = new THREE.BufferGeometry();
    spGeo.setAttribute('position', new THREE.BufferAttribute(spPos, 3));
    spGeo.setAttribute('aPhase', new THREE.BufferAttribute(spPhase, 1));
    this.sporeMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uCenter: { value: new THREE.Vector3() },
        uOpacity: { value: 0.25 },
        uTex: { value: this.dotTex },
      },
      vertexShader: /* glsl */ `
        attribute float aPhase;
        uniform float uTime;
        uniform vec3 uCenter;
        varying float vFade;
        void main() {
          vec3 span = vec3(44.0, 11.0, 44.0);
          vec3 adv = position + vec3(uTime * 0.42 + sin(uTime * 0.3 + aPhase), sin(uTime * 0.4 + aPhase) * 0.8, uTime * 0.28);
          vec3 local = mod(adv - uCenter + span * 0.5, span) - span * 0.5;
          vec3 wp = uCenter + local;
          float d = length(local.xz);
          vFade = (1.0 - smoothstep(14.0, 22.0, d)) * smoothstep(1.0, 2.5, d);
          vec4 mv = modelViewMatrix * vec4(wp, 1.0);
          gl_PointSize = clamp(8.5 / max(-mv.z, 1.0), 1.0, 5.5);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uTex;
        uniform float uOpacity;
        varying float vFade;
        void main() {
          vec4 t = texture2D(uTex, gl_PointCoord);
          float a = t.a * vFade * uOpacity;
          if (a < 0.01) discard;
          gl_FragColor = vec4(vec3(0.76, 0.84, 0.72), a);
        }
      `,
    });
    this.sporePoints = new THREE.Points(spGeo, this.sporeMat);
    this.sporePoints.frustumCulled = false;
    this.group.add(this.sporePoints);
  }

  public update(
    time: number,
    playerPos: THREE.Vector3,
    dayFactor: number,
    rainIntensity: number,
    windX: number,
    windZ: number,
    fogColor: THREE.Color
  ): void {
    this.fogMat.color.copy(fogColor).lerp(new THREE.Color(0xc4d4de), 0.35);
    this.fogMat.opacity = 0.28 + (1 - dayFactor) * 0.16 + rainIntensity * 0.08;

    for (let i = 0; i < this.fogSheets.length; i++) {
      const fs = this.fogSheets[i];
      fs.mesh.position.x = fs.baseX + Math.sin(time * fs.speed + fs.phase) * 4.5 + Math.sin(time * 0.07) * windX * 0.6;
      fs.mesh.position.z = fs.baseZ + Math.cos(time * fs.speed * 0.8 + fs.phase) * 3.8 + Math.cos(time * 0.07) * windZ * 0.6;
    }

    // Fireflies shine at dusk/night in calm dry air
    const nightVis = Math.max(0, 1 - dayFactor * 1.45);
    const rainSuppress = Math.max(0, 1 - rainIntensity * 2.2);
    this.fireflyMat.uniforms.uTime.value = time;
    this.fireflyMat.uniforms.uOpacity.value = nightVis * rainSuppress * 0.88;

    this.sporeMat.uniforms.uTime.value = time;
    this.sporeMat.uniforms.uCenter.value.set(playerPos.x, playerPos.y + 2.0, playerPos.z);
    this.sporeMat.uniforms.uOpacity.value = 0.2 + (1 - rainIntensity) * 0.14;
  }

  public dispose(): void {
    this.fogTex.dispose();
    this.dotTex.dispose();
    this.fogMat.dispose();
    this.fireflyMat.dispose();
    this.sporeMat.dispose();
    this.fireflyPoints.geometry.dispose();
    this.sporePoints.geometry.dispose();
    if (this.fogSheets.length > 0) this.fogSheets[0].mesh.geometry.dispose();
  }
}
