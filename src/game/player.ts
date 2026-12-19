import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { TextureLibrary } from './textures';
import type { MaterialBank } from './models';
import { solveGaitPose, strideRadPerMeter, BASE_PELVIS_Y } from './gait';
import { buildRealisticFlareMesh, createFlareLabelTexture } from './vfx';

export interface PlayerAnimationState {
  vx: number;
  vz: number;
  yaw: number;
  pitch: number;
  crouching: boolean;
  sprinting: boolean;
  bobDist: number;
  time: number;
  dt: number;
  flashlightOn: boolean;
  hurtFlash: number;
  slopeX: number;
  slopeZ: number;
  groundY: number;
  posX: number;
  posZ: number;
  flareThrowTimer: number; // 0 = idle, 1 -> 0 active overhand throw arc
  flashlightFlickTimer: number; // 0 = idle, 1 -> 0 button click wrist motion
  flaresLeft: number;
  battery: number;
}

export interface ProtagonistRig {
  root: THREE.Group;
  bodyPivot: THREE.Group;
  pelvis: THREE.Group;
  spine: THREE.Group;
  chest: THREE.Group;
  clavicleL: THREE.Group;
  clavicleR: THREE.Group;
  neck: THREE.Group;
  head: THREE.Group;
  coatHemL: THREE.Group;
  coatHemR: THREE.Group;
  coatBackL: THREE.Group;
  coatBackR: THREE.Group;
  scarfTailA: THREE.Group;
  scarfTailB: THREE.Group;
  pack: THREE.Group;
  shoulderL: THREE.Group;
  elbowL: THREE.Group;
  handL: THREE.Group;
  shoulderR: THREE.Group;
  elbowR: THREE.Group;
  handR: THREE.Group;
  hipL: THREE.Group;
  kneeL: THREE.Group;
  ankleL: THREE.Group;
  hipR: THREE.Group;
  kneeR: THREE.Group;
  ankleR: THREE.Group;
  flashlightAnchor: THREE.Group;
  flareHandProp: THREE.Group;
  beltFlares: THREE.Group[];
  batteryLed: THREE.Mesh;
  packLanternLight: THREE.Mesh;
  shadowDisc: THREE.Mesh;
  // Persistent kinematic state for continuous smooth damping (ZERO phase teleport!)
  bodyYaw: number;
  gaitPhase: number;
  crouchBlend: number;
  sprintBlend: number;
  moveBlend: number;
  prevSpeed: number;
  smoothSpeed: number;
  smoothPelvisY: number;
  smoothPelvisX: number;
  smoothPelvisRotY: number;
  smoothPelvisRotZ: number;
  strideDir: number;
  leanPitch: number;
  leanRoll: number;
  coatSwing: number;
  coatVel: number;
  scarfSwing: number;
  scarfVel: number;
  headScanPhase: number;
  dispose: () => void;
}

function latheLimb(points: Array<[number, number]>, segs = 16): THREE.LatheGeometry {
  const vecs = points.map(([r, y]) => new THREE.Vector2(Math.max(0.002, r), y));
  const geo = new THREE.LatheGeometry(vecs, segs);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Applies vertical Ambient Occlusion, crease shading & subtle lower-mud/rain-top gradient via vertex colors.
 * Prevents flat uniform primitive appearance under dynamic moonlight and lanterns.
 */
function applyVertexGradient(
  geo: THREE.BufferGeometry,
  yMin: number,
  yMax: number,
  shadeFn: (t: number, x: number, y: number, z: number) => [number, number, number]
): void {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const col = new Float32Array(pos.count * 3);
  const span = Math.max(0.001, yMax - yMin);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const t = Math.max(0, Math.min(1, (y - yMin) / span));
    const [r, g, b] = shadeFn(t, x, y, z);
    col[i * 3] = Math.max(0.18, Math.min(1.0, r));
    col[i * 3 + 1] = Math.max(0.18, Math.min(1.0, g));
    col[i * 3 + 2] = Math.max(0.18, Math.min(1.0, b));
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
}

function buildBootGeometry(
  matLeather: THREE.Material,
  matSole: THREE.Material,
  matBrass: THREE.Material,
  matLace: THREE.Material
): THREE.Group {
  const boot = new THREE.Group();

  // Thick lugged rubber outsole with distinct hiking heel block
  const sole = new THREE.Mesh(new RoundedBoxGeometry(0.118, 0.036, 0.275, 2, 0.01), matSole);
  sole.position.set(0, 0.018, -0.055);
  sole.castShadow = true;
  boot.add(sole);

  const heelBlock = new THREE.Mesh(new RoundedBoxGeometry(0.112, 0.022, 0.088, 2, 0.008), matSole);
  heelBlock.position.set(0, 0.011, 0.042);
  boot.add(heelBlock);

  // Sculpted oiled-leather vamp & reinforced toe cap
  const vamp = new THREE.Mesh(new RoundedBoxGeometry(0.108, 0.078, 0.215, 3, 0.024), matLeather);
  vamp.position.set(0, 0.068, -0.046);
  vamp.castShadow = true;
  boot.add(vamp);

  // High lace-up ankle shaft + padded leather collar
  const shaftGeo = latheLimb(
    [
      [0.058, 0.02],
      [0.064, 0.095],
      [0.062, 0.175],
      [0.072, 0.22],
    ],
    14
  );
  // Subtle mud darkening toward lower sole
  applyVertexGradient(shaftGeo, 0.02, 0.22, (t) => {
    const s = 0.65 + t * 0.35;
    return [s * 0.96, s * 0.92, s * 0.88];
  });
  const shaft = new THREE.Mesh(shaftGeo, matLeather);
  shaft.position.set(0, 0.02, 0.012);
  shaft.castShadow = true;
  boot.add(shaft);

  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.065, 0.015, 8, 16), matSole);
  collar.rotation.x = Math.PI / 2;
  collar.position.set(0, 0.22, 0.012);
  boot.add(collar);

  // Crossed boot laces & brass speed-lace hooks along tongue
  for (let i = 0; i < 4; i++) {
    const ly = 0.105 + i * 0.028;
    const lace = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.006, 0.008), matLace);
    lace.position.set(0, ly, -0.05);
    lace.rotation.z = (i % 2 === 0 ? 1 : -1) * 0.18;
    boot.add(lace);
    for (const sx of [-0.03, 0.03]) {
      const hook = new THREE.Mesh(new THREE.BoxGeometry(0.009, 0.009, 0.01), matBrass);
      hook.position.set(sx, ly, -0.045);
      boot.add(hook);
    }
  }

  return boot;
}

/**
 * Builds detailed gloved hand with articulated curled finger bank & opposable thumb.
 */
function buildGlovedHand(side: -1 | 1, gloveMat: THREE.Material, grippingFlashlight: boolean): THREE.Group {
  const hand = new THREE.Group();

  const palm = new THREE.Mesh(new RoundedBoxGeometry(0.074, 0.088, 0.044, 2, 0.014), gloveMat);
  palm.position.set(0, -0.038, 0);
  hand.add(palm);

  // Knuckle ridge protection pad
  const knuckle = new THREE.Mesh(new RoundedBoxGeometry(0.072, 0.022, 0.018, 2, 0.006), gloveMat);
  knuckle.position.set(0, -0.072, 0.018);
  hand.add(knuckle);

  // 4 individual gloved fingers curled naturally around flashlight or relaxed open grip
  const curl = grippingFlashlight ? 1.15 : 0.42;
  for (let f = 0; f < 4; f++) {
    const fx = -0.025 + f * 0.0165;
    const fLen = f === 1 ? 0.052 : f === 2 ? 0.048 : f === 0 ? 0.046 : 0.038;
    const fp = new THREE.Group();
    fp.position.set(fx, -0.078, -0.004);
    fp.rotation.x = curl; // curl inward toward -Z palm face
    const seg1 = new THREE.Mesh(new RoundedBoxGeometry(0.014, fLen * 0.56, 0.014, 2, 0.004), gloveMat);
    seg1.position.y = -fLen * 0.28;
    fp.add(seg1);
    const seg2 = new THREE.Group();
    seg2.position.y = -fLen * 0.54;
    seg2.rotation.x = curl * 0.72;
    const tip = new THREE.Mesh(new RoundedBoxGeometry(0.012, fLen * 0.48, 0.012, 2, 0.004), gloveMat);
    tip.position.y = -fLen * 0.22;
    seg2.add(tip);
    fp.add(seg2);
    hand.add(fp);
  }

  // Opposable gloved thumb
  const thumb = new THREE.Mesh(new RoundedBoxGeometry(0.022, 0.052, 0.022, 2, 0.007), gloveMat);
  thumb.position.set(-side * 0.038, -0.038, -0.022);
  thumb.rotation.set(grippingFlashlight ? 0.65 : 0.25, 0, side * 0.42);
  hand.add(thumb);

  return hand;
}

/**
 * Film-grade articulated third-person survival-horror protagonist ("El Guardabosques" v2):
 * - Anatomically sculpted ~1.80m human figure with articulated clavicles, quads, calves & curled gloved fingers
 * - Vertex-AO + rain-darkened wet waxed storm parka with rear hood seam, cinch toggle, storm brim & cords
 * - Chunky ribbed burgundy wool knit scarf with dual swaying fringed tails
 * - Rounded duck-canvas expedition backpack with hip stabilizer wings, forged camp hatchet, wire-caged brass
 *   mini-lantern, hemp climbing rope & carabiner, steel canteen, wool sleeping mat & recessed battery gauge
 * - Driven by pure biomechanically calibrated gait solver (`gait.ts`) with continuous phase integration
 *   and exact foot-to-ground pelvis height placement (zero skating, zero floating, zero phase snaps!)
 */
export function buildProtagonistModel(tex: TextureLibrary, matBank: MaterialBank): ProtagonistRig {
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(res: T): T => {
    disposables.push(res);
    return res;
  };

  // === ADVANCED TACTILE PBR MATERIALS ===
  const parkaMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0xf4f7f2,
      map: tex.parkaFabric.map,
      normalMap: tex.parkaFabric.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: tex.parkaFabric.roughnessMap,
      roughness: 0.80,
      metalness: 0.02,
      clearcoat: 0.20,
      clearcoatRoughness: 0.45,
      sheen: 0.52,
      sheenColor: new THREE.Color(0x95ac98),
      sheenRoughness: 0.68,
      vertexColors: true,
    })
  );

  const parkaTrimMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0xc2cfc3,
      map: tex.parkaFabric.map,
      normalMap: tex.parkaFabric.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: tex.parkaFabric.roughnessMap,
      roughness: 0.86,
      metalness: 0.01,
      clearcoat: 0.11,
      clearcoatRoughness: 0.58,
      sheen: 0.66,
      sheenColor: new THREE.Color(0x95ac98),
      sheenRoughness: 0.78,
      side: THREE.DoubleSide,
      vertexColors: true,
    })
  );

  const hoodLiningMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x3b2f24,
      roughness: 0.94,
      metalness: 0.0,
      side: THREE.DoubleSide,
    })
  );

  const leatherMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0xbf9874,
      map: tex.leather.map,
      normalMap: tex.leather.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: tex.leather.roughnessMap,
      roughness: 0.54,
      metalness: 0.05,
      clearcoat: 0.24,
      clearcoatRoughness: 0.38,
      vertexColors: true,
    })
  );

  const darkLeatherMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x624a38,
      map: tex.leather.map,
      normalMap: tex.leather.normalMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughness: 0.60,
      metalness: 0.04,
      clearcoat: 0.2,
      clearcoatRoughness: 0.44,
    })
  );

  const bootSoleMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x1d1916,
      roughness: 0.94,
      metalness: 0.02,
    })
  );

  const laceMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x5c4c3a,
      roughness: 0.92,
      metalness: 0.0,
    })
  );

  const cargoMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0xd0d9e3,
      map: tex.cargoFabric.map,
      normalMap: tex.cargoFabric.normalMap,
      normalScale: new THREE.Vector2(0.52, 0.52),
      roughnessMap: tex.cargoFabric.roughnessMap,
      roughness: 0.85,
      metalness: 0.02,
      clearcoat: 0.12,
      clearcoatRoughness: 0.54,
      vertexColors: true,
    })
  );

  const canvasPackMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0xe6ddd0,
      map: tex.canvasPack.map,
      normalMap: tex.canvasPack.normalMap,
      normalScale: new THREE.Vector2(0.62, 0.62),
      roughnessMap: tex.canvasPack.roughnessMap,
      roughness: 0.86,
      metalness: 0.02,
      clearcoat: 0.12,
      clearcoatRoughness: 0.52,
      sheen: 0.30,
      sheenColor: new THREE.Color(0xc2ac8c),
      sheenRoughness: 0.78,
      vertexColors: true,
    })
  );

  const canvasPackDarkMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xb0a18c,
      map: tex.canvasPack.map,
      normalMap: tex.canvasPack.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughness: 0.88,
      metalness: 0.02,
    })
  );

  const bedrollMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x556852,
      normalMap: tex.parkaFabric.normalMap,
      normalScale: new THREE.Vector2(0.4, 0.4),
      roughness: 0.92,
      metalness: 0.0,
    })
  );

  const woodHandleMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x8d6744,
      map: tex.wood.map,
      normalMap: tex.wood.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughness: 0.76,
      metalness: 0.02,
    })
  );

  const steelHeadMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x596068,
      roughness: 0.42,
      metalness: 0.84,
    })
  );

  const ropeMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x99866a,
      roughness: 0.95,
      metalness: 0.0,
    })
  );

  const scarfMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0xeeeded,
      map: tex.woolKnit.map,
      normalMap: tex.woolKnit.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: tex.woolKnit.roughnessMap,
      roughness: 0.95,
      metalness: 0.0,
      sheen: 0.55,
      sheenColor: new THREE.Color(0xa64a42),
      sheenRoughness: 0.82,
    })
  );

  const skinMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0xc89a7d,
      roughness: 0.56,
      metalness: 0.02,
      clearcoat: 0.14,
      clearcoatRoughness: 0.5,
      sheen: 0.16,
      sheenColor: new THREE.Color(0xe0a58b),
    })
  );

  const hairMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x241c16,
      roughness: 0.52,
      metalness: 0.04,
      clearcoat: 0.22,
      clearcoatRoughness: 0.42,
    })
  );

  const gloveMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x2b2520,
      normalMap: tex.leather.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughness: 0.64,
      metalness: 0.04,
      clearcoat: 0.18,
      clearcoatRoughness: 0.44,
    })
  );

  const cordMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x282924,
      roughness: 0.9,
      metalness: 0.0,
    })
  );

  const packLanternMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xffd08d,
      emissive: 0xe6842c,
      emissiveIntensity: 1.0,
      roughness: 0.24,
      metalness: 0.08,
    })
  );

  const batteryLedMat = track(new THREE.MeshBasicMaterial({ color: 0x7ef0c8 }));
  const brassMat = matBank.brass;
  const ironMat = matBank.rustIron;
  const blackBandMat = track(new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.85 }));

  const root = new THREE.Group();
  const bodyPivot = new THREE.Group();
  root.add(bodyPivot);

  // Soft grounding contact shadow beneath boots
  const shadowDisc = new THREE.Mesh(new THREE.PlaneGeometry(1.28, 1.28), matBank.contactShadow);
  shadowDisc.rotation.x = -Math.PI / 2;
  shadowDisc.position.y = 0.024;
  root.add(shadowDisc);

  // === PELVIS (origin BASE_PELVIS_Y = 0.94) ===
  const pelvis = new THREE.Group();
  pelvis.position.set(0, BASE_PELVIS_Y, 0);
  bodyPivot.add(pelvis);

  const hipGeo = track(
    latheLimb(
      [
        [0.16, -0.095],
        [0.186, -0.01],
        [0.182, 0.08],
        [0.17, 0.145],
      ],
      18
    )
  );
  applyVertexGradient(hipGeo, -0.095, 0.145, (t) => {
    const s = 0.72 + t * 0.28;
    return [s, s, s];
  });
  const hipBlock = new THREE.Mesh(hipGeo, cargoMat);
  hipBlock.scale.set(1.06, 1.0, 0.82);
  hipBlock.castShadow = true;
  pelvis.add(hipBlock);

  // Tailored curved split fishtail parka coat-tails with cloth fold ripples & brass vent snaps
  const makeCurvedSkirtPanel = (
    thetaStart: number,
    thetaLen: number,
    height: number,
    topR: number,
    botR: number,
    pivotPos: [number, number, number],
    addSnaps = false
  ): THREE.Group => {
    const piv = new THREE.Group();
    piv.position.set(...pivotPos);
    const geo = track(new THREE.CylinderGeometry(topR, botR, height, 12, 5, true, thetaStart, thetaLen));
    geo.translate(0, -height * 0.5, 0);
    const gp = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < gp.count; i++) {
      const x = gp.getX(i);
      const y = gp.getY(i);
      const z = gp.getZ(i);
      const t = Math.max(0, Math.min(1, -y / height));
      const ang = Math.atan2(x, z);
      const fold = Math.sin(ang * 11.0 + 0.3) * 0.012 * t + Math.cos(ang * 6.0) * 0.008 * t;
      const scaleXZ = 1 + fold;
      gp.setXYZ(i, x * scaleXZ * 1.08, y, z * scaleXZ * 0.85);
    }
    applyVertexGradient(geo, -height, 0, (t) => {
      // Darker near bottom wet hem, richer under belt shadow
      const s = 0.7 + t * 0.28 - (t > 0.82 ? 0.14 : 0);
      return [s, s * 1.02, s];
    });
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, parkaTrimMat);
    mesh.castShadow = true;
    piv.add(mesh);

    if (addSnaps) {
      for (const frac of [0.22, 0.58, 0.86]) {
        const snap = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.012, 8), brassMat);
        snap.rotation.x = Math.PI / 2;
        snap.position.set(
          Math.sin(thetaStart + (thetaStart > 0 ? 0.08 : thetaLen - 0.08)) * topR * 1.09,
          -height * frac,
          Math.cos(thetaStart + (thetaStart > 0 ? 0.08 : thetaLen - 0.08)) * (topR + (botR - topR) * frac) * 0.86
        );
        piv.add(snap);
      }
    }
    return piv;
  };

  const coatBackL = makeCurvedSkirtPanel(0.06, 0.72, 0.31, 0.19, 0.232, [0, 0.065, 0], true);
  const coatBackR = makeCurvedSkirtPanel(-0.78, 0.72, 0.31, 0.19, 0.232, [0, 0.065, 0], true);
  const coatHemL = makeCurvedSkirtPanel(-1.95, 1.05, 0.29, 0.188, 0.224, [0, 0.065, 0]);
  const coatHemR = makeCurvedSkirtPanel(0.90, 1.05, 0.29, 0.188, 0.224, [0, 0.065, 0]);
  pelvis.add(coatBackL, coatBackR, coatHemL, coatHemR);

  // Heavy oiled leather tactical belt wrapping OUTSIDE the parka waist cinch
  const belt = new THREE.Mesh(new THREE.TorusGeometry(0.197, 0.025, 10, 28), darkLeatherMat);
  belt.rotation.x = Math.PI / 2;
  belt.scale.set(1.09, 0.87, 1.0);
  belt.position.y = 0.095;
  pelvis.add(belt);

  // Stitched belt keeper loops around waist
  for (const ang of [-2.4, -1.2, -0.45, 0.45, 1.2, 2.4]) {
    const loop = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.06, 0.016), darkLeatherMat);
    loop.position.set(Math.sin(ang) * 0.214, 0.095, Math.cos(ang) * 0.172);
    loop.rotation.y = ang;
    pelvis.add(loop);
  }

  const buckle = new THREE.Mesh(new RoundedBoxGeometry(0.074, 0.054, 0.024, 2, 0.005), brassMat);
  buckle.position.set(0, 0.095, -0.172);
  pelvis.add(buckle);

  // Rear waist cinch cord toggles dangling slightly down center vent
  for (const sx of [-0.032, 0.032]) {
    const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.07, 6), cordMat);
    cord.position.set(sx, 0.038, 0.178);
    cord.rotation.z = sx * -2.2;
    pelvis.add(cord);
    const knot = new THREE.Mesh(new THREE.SphereGeometry(0.01, 8, 8), darkLeatherMat);
    knot.position.set(sx * 1.15, 0.005, 0.18);
    pelvis.add(knot);
  }

  // Right hip rounded leather utility pouch with flap & brass snap
  const pouch = new THREE.Mesh(new RoundedBoxGeometry(0.096, 0.132, 0.076, 3, 0.016), leatherMat);
  pouch.position.set(0.226, 0.038, 0.015);
  pouch.rotation.z = -0.08;
  pelvis.add(pouch);
  const pouchSnap = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.01, 8), brassMat);
  pouchSnap.rotation.z = Math.PI / 2;
  pouchSnap.position.set(0.268, 0.055, 0.015);
  pelvis.add(pouchSnap);

  // Left hip tactical field radio + volume knob + rubber antenna + coiled mic cord!
  const radio = new THREE.Mesh(new RoundedBoxGeometry(0.068, 0.135, 0.052, 2, 0.012), ironMat);
  radio.position.set(-0.22, 0.044, 0.02);
  pelvis.add(radio);
  const rKnob = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.018, 8), brassMat);
  rKnob.position.set(-0.205, 0.118, 0.02);
  pelvis.add(rKnob);
  const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.006, 0.22, 6), bootSoleMat);
  antenna.position.set(-0.232, 0.185, 0.025);
  antenna.rotation.z = 0.12;
  pelvis.add(antenna);

  // Dedicated rear-left leather flare holster pouch with 2 detailed road flares (striker caps + grip bands!)
  const flareHolster = new THREE.Mesh(new RoundedBoxGeometry(0.10, 0.098, 0.052, 2, 0.014), darkLeatherMat);
  flareHolster.position.set(-0.145, 0.052, 0.175);
  flareHolster.rotation.y = -0.42;
  pelvis.add(flareHolster);

  const flareLabelTex = track(createFlareLabelTexture(2));
  const beltFlares: THREE.Group[] = [];
  for (let i = 0; i < 2; i++) {
    const fg = buildRealisticFlareMesh(flareLabelTex, { ignited: false, scale: 0.62 }).group;
    fg.position.set(-0.162 + i * 0.036, 0.092, 0.19 + i * 0.01);
    fg.rotation.set(0.08, 0.25, Math.PI * 0.5 - 0.14 + i * 0.06);
    pelvis.add(fg);
    beltFlares.push(fg);
  }

  // === SPINE & CHEST (sculpted V-taper + vertex rain wetness/AO!) ===
  const spine = new THREE.Group();
  spine.position.set(0, 0.115, 0);
  pelvis.add(spine);

  const abdomenGeo = track(
    latheLimb(
      [
        [0.176, -0.02],
        [0.188, 0.085],
        [0.21, 0.215],
      ],
      20
    )
  );
  applyVertexGradient(abdomenGeo, -0.02, 0.215, (t) => {
    const s = 0.72 + t * 0.26;
    return [s, s * 1.01, s];
  });
  const abdomen = new THREE.Mesh(abdomenGeo, parkaMat);
  abdomen.scale.set(1.08, 1.0, 0.8);
  abdomen.castShadow = true;
  spine.add(abdomen);

  const chest = new THREE.Group();
  chest.position.set(0, 0.195, 0);
  spine.add(chest);

  const torsoGeo = track(
    latheLimb(
      [
        [0.205, -0.02],
        [0.236, 0.095],
        [0.266, 0.22],
        [0.246, 0.315],
        [0.132, 0.365],
      ],
      22
    )
  );
  applyVertexGradient(torsoGeo, -0.02, 0.365, (t, x, _y, z) => {
    const rainTop = t > 0.65 ? 0.90 - (t - 0.65) * 0.24 : 0.78 + t * 0.18;
    const armCrease = Math.abs(x) > 0.21 && t < 0.62 ? 0.82 : 1.0;
    const backAO = z > 0.12 && t < 0.68 ? 0.74 : 1.0;
    const s = rainTop * armCrease * backAO;
    return [s, s * 1.02, s];
  });
  const torso = new THREE.Mesh(torsoGeo, parkaMat);
  torso.scale.set(1.13, 1.0, 0.74);
  torso.castShadow = true;
  chest.add(torso);

  // Seamless rain storm-yoke capelet with folded drip edge & rain-darkened crown
  const yokeGeo = track(
    latheLimb(
      [
        [0.274, 0.16],
        [0.278, 0.235],
        [0.252, 0.315],
        [0.138, 0.362],
      ],
      22
    )
  );
  applyVertexGradient(yokeGeo, 0.16, 0.362, (t) => {
    const s = 0.86 + (1 - t) * 0.14;
    return [s, s * 1.02, s];
  });
  const yoke = new THREE.Mesh(yokeGeo, parkaTrimMat);
  yoke.scale.set(1.14, 1.0, 0.79);
  chest.add(yoke);

  // Front storm zipper flap & brass snap buttons
  const stormFlap = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.46, 0.026), parkaTrimMat);
  stormFlap.position.set(0, 0.09, -0.18);
  chest.add(stormFlap);
  for (let i = 0; i < 4; i++) {
    const snap = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.012, 8), brassMat);
    snap.rotation.x = Math.PI / 2;
    snap.position.set(0, -0.04 + i * 0.1, -0.194);
    chest.add(snap);
  }

  // Chunky ribbed burgundy wool knit scarf wrapping warmly around neckline
  const scarfCollar = new THREE.Mesh(new THREE.TorusGeometry(0.136, 0.054, 14, 28), scarfMat);
  scarfCollar.rotation.x = Math.PI / 2 + 0.06;
  scarfCollar.position.set(0, 0.324, 0.014);
  chest.add(scarfCollar);

  // Dual staggered fringed burgundy knit scarf tails swaying over left upper back/shoulder
  const makeScarfTail = (w: number, len: number, x: number, y: number, z: number, rz: number): THREE.Group => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    const body = new THREE.Mesh(new RoundedBoxGeometry(w, len, 0.022, 2, 0.008), scarfMat);
    body.position.y = -len * 0.5;
    body.rotation.set(0.26, -0.14, rz);
    g.add(body);
    // Knit fringe tassels along bottom tip
    for (let i = 0; i < 4; i++) {
      const fx = -w * 0.36 + (i / 3) * w * 0.72;
      const tassel = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.003, 0.032, 5), scarfMat);
      tassel.position.set(fx, -len - 0.012, len * 0.25);
      tassel.rotation.x = 0.26;
      g.add(tassel);
    }
    return g;
  };
  const scarfTailA = makeScarfTail(0.068, 0.24, -0.115, 0.322, 0.165, 0.18);
  const scarfTailB = makeScarfTail(0.056, 0.175, -0.072, 0.312, 0.172, 0.30);
  chest.add(scarfTailA, scarfTailB);

  // Heavy leather shoulder harness straps curving cleanly over torso
  for (const sx of [-0.132, 0.132]) {
    const pCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(sx, 0.32, 0.15),
      new THREE.Vector3(sx * 1.12, 0.30, -0.06),
      new THREE.Vector3(sx * 0.98, 0.08, -0.19),
      new THREE.Vector3(sx * 1.18, -0.06, 0.12),
    ]);
    chest.add(new THREE.Mesh(new THREE.TubeGeometry(pCurve, 14, 0.02, 8, false), darkLeatherMat));
  }

  // Coiled black field-radio cable curving from left hip up shoulder strap
  const micCable = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.20, -0.05, 0.08),
    new THREE.Vector3(-0.21, 0.14, 0.06),
    new THREE.Vector3(-0.16, 0.28, 0.08),
    new THREE.Vector3(-0.14, 0.25, -0.12),
  ]);
  chest.add(new THREE.Mesh(new THREE.TubeGeometry(micCable, 14, 0.006, 6, false), cordMat));

  // === FILM-GRADE EXPEDITION BACKPACK ===
  const pack = new THREE.Group();
  pack.position.set(0, 0.105, 0.228);
  chest.add(pack);

  const packBodyGeo = track(new RoundedBoxGeometry(0.31, 0.38, 0.165, 5, 0.044));
  applyVertexGradient(packBodyGeo, -0.19, 0.19, (t) => {
    const s = 0.72 + t * 0.26;
    return [s, s * 0.98, s * 0.95];
  });
  const packBody = new THREE.Mesh(packBodyGeo, canvasPackMat);
  packBody.castShadow = true;
  pack.add(packBody);

  // Hip stabilizer wing fins wrapping smoothly around lower waist sides into belt
  for (const sx of [-1, 1]) {
    const wing = new THREE.Mesh(new RoundedBoxGeometry(0.05, 0.095, 0.18, 2, 0.015), canvasPackDarkMat);
    wing.position.set(sx * 0.175, -0.145, -0.075);
    wing.rotation.y = sx * -0.35;
    pack.add(wing);
  }

  // Rounded twin side canvas bellows pockets + leather cap flaps
  for (const sx of [-0.168, 0.168]) {
    const sidePocket = new THREE.Mesh(
      new RoundedBoxGeometry(0.064, 0.215, 0.118, 3, 0.022),
      canvasPackDarkMat
    );
    sidePocket.position.set(sx, -0.045, -0.005);
    pack.add(sidePocket);
    const sFlap = new THREE.Mesh(new RoundedBoxGeometry(0.07, 0.054, 0.125, 2, 0.015), leatherMat);
    sFlap.position.set(sx, 0.052, -0.005);
    pack.add(sFlap);
  }

  // Lower gusseted utility pocket (cleanly UNDER compression straps)
  const rearPocket = new THREE.Mesh(
    new RoundedBoxGeometry(0.22, 0.148, 0.058, 3, 0.022),
    canvasPackDarkMat
  );
  rearPocket.position.set(0, -0.088, 0.084);
  pack.add(rearPocket);

  // Oiled leather storm top lid curving smoothly down over upper back
  const lidGeo = track(new RoundedBoxGeometry(0.328, 0.148, 0.194, 4, 0.05));
  applyVertexGradient(lidGeo, -0.074, 0.074, (t) => {
    const s = 0.78 + t * 0.20;
    return [s, s * 0.96, s * 0.92];
  });
  const packLid = new THREE.Mesh(lidGeo, leatherMat);
  packLid.position.set(0, 0.135, 0.01);
  packLid.castShadow = true;
  pack.add(packLid);

  // Vertical twin oiled-leather compression straps curving OVER lid & pocket with brass buckles
  for (const sx of [-0.092, 0.092]) {
    const sCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(sx, 0.195, -0.055),
      new THREE.Vector3(sx, 0.192, 0.098),
      new THREE.Vector3(sx, 0.065, 0.122),
      new THREE.Vector3(sx, -0.155, 0.122),
      new THREE.Vector3(sx, -0.192, 0.05),
    ]);
    pack.add(new THREE.Mesh(new THREE.TubeGeometry(sCurve, 14, 0.014, 6, false), darkLeatherMat));
    const pBuckle = new THREE.Mesh(new RoundedBoxGeometry(0.038, 0.034, 0.018, 2, 0.004), brassMat);
    pBuckle.position.set(sx, 0.01, 0.128);
    pack.add(pBuckle);
  }

  // Camp hatchet / survival axe tucked diagonally behind right pack compression strap!
  const axeGroup = new THREE.Group();
  axeGroup.position.set(0.215, 0.025, 0.055);
  axeGroup.rotation.set(0.06, 0.24, -0.34);
  const axeHandle = new THREE.Mesh(
    latheLimb(
      [
        [0.014, -0.24],
        [0.011, -0.12],
        [0.013, 0.06],
        [0.017, 0.18],
      ],
      10
    ),
    woodHandleMat
  );
  axeHandle.scale.set(0.7, 1.0, 1.25);
  axeGroup.add(axeHandle);
  const axeHead = new THREE.Mesh(new RoundedBoxGeometry(0.022, 0.085, 0.115, 2, 0.006), steelHeadMat);
  axeHead.position.set(0, 0.165, 0.035);
  axeGroup.add(axeHead);
  pack.add(axeGroup);

  // Rolled wool sleeping mat strapped across top of pack with spiral rolled ends
  const bedroll = new THREE.Mesh(new THREE.CylinderGeometry(0.063, 0.063, 0.38, 18), bedrollMat);
  bedroll.rotation.z = Math.PI / 2;
  bedroll.position.set(0, 0.252, 0.005);
  bedroll.castShadow = true;
  pack.add(bedroll);
  for (const sx of [-0.191, 0.191]) {
    const endSwirl = new THREE.Mesh(new THREE.RingGeometry(0.022, 0.048, 14), parkaTrimMat);
    endSwirl.rotation.y = sx > 0 ? Math.PI / 2 : -Math.PI / 2;
    endSwirl.position.set(sx, 0.252, 0.005);
    pack.add(endSwirl);
  }
  for (const sx of [-0.118, 0.118]) {
    const tie = new THREE.Mesh(new THREE.TorusGeometry(0.066, 0.011, 8, 18), darkLeatherMat);
    tie.rotation.y = Math.PI / 2;
    tie.position.set(sx, 0.252, 0.005);
    pack.add(tie);
  }

  // Coiled hemp climbing rope + metallic carabiner clip on bottom right D-ring
  const ropeCoil = new THREE.Mesh(new THREE.TorusGeometry(0.048, 0.014, 10, 20), ropeMat);
  ropeCoil.position.set(0.105, -0.195, 0.08);
  ropeCoil.rotation.set(0.28, 0, 0.16);
  pack.add(ropeCoil);
  const carabiner = new THREE.Mesh(new THREE.TorusGeometry(0.018, 0.004, 6, 12), steelHeadMat);
  carabiner.position.set(0.095, -0.15, 0.115);
  carabiner.rotation.y = 0.4;
  pack.add(carabiner);

  // Canvas-wrapped steel ranger canteen on left side pocket
  const canteen = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.14, 14), ironMat);
  canteen.position.set(-0.208, -0.055, 0.005);
  pack.add(canteen);
  const canteenNeck = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.02, 0.028, 10), brassMat);
  canteenNeck.position.set(-0.208, 0.028, 0.005);
  pack.add(canteenNeck);

  // Wire-caged warm brass oil mini-lantern clipped cleanly onto right strap loop
  const miniLampCap = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.026, 0.022, 10), brassMat);
  miniLampCap.position.set(0.165, 0.125, 0.105);
  pack.add(miniLampCap);
  const packLanternLight = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.042, 10), packLanternMat);
  packLanternLight.position.set(0.165, 0.095, 0.105);
  pack.add(packLanternLight);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.4;
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.002, 0.002, 0.046, 5), brassMat);
    bar.position.set(0.165 + Math.cos(a) * 0.021, 0.095, 0.105 + Math.sin(a) * 0.021);
    pack.add(bar);
  }
  const miniLampBase = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.022, 0.016, 10), brassMat);
  miniLampBase.position.set(0.165, 0.068, 0.105);
  pack.add(miniLampBase);

  // Subtle recessed diegetic flashlight battery micro-LED clipped flush inside left compression strap
  const ledHousing = new THREE.Mesh(new RoundedBoxGeometry(0.036, 0.022, 0.018, 2, 0.004), ironMat);
  ledHousing.position.set(-0.092, 0.058, 0.122);
  pack.add(ledHousing);
  const batteryLed = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.009, 0.008), batteryLedMat);
  batteryLed.position.set(-0.092, 0.058, 0.132);
  pack.add(batteryLed);

  // === NECK, HEAD & MULTI-FOLD SCULPTED HOOD ===
  const neck = new THREE.Group();
  neck.position.set(0, 0.355, -0.01);
  chest.add(neck);

  const neckMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.074, 0.115, 12), skinMat);
  neckMesh.position.y = 0.04;
  neck.add(neckMesh);

  const head = new THREE.Group();
  head.position.set(0, 0.095, -0.005);
  neck.add(head);

  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.114, 18, 16), skinMat);
  skull.scale.set(0.88, 1.06, 0.96);
  skull.position.y = 0.102;
  skull.castShadow = true;
  head.add(skull);

  const jaw = new THREE.Mesh(new RoundedBoxGeometry(0.12, 0.082, 0.1, 2, 0.02), skinMat);
  jaw.position.set(0, 0.036, -0.034);
  head.add(jaw);

  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.046, 6), skinMat);
  nose.rotation.x = -Math.PI * 0.42;
  nose.position.set(0, 0.09, -0.11);
  head.add(nose);

  const hair = new THREE.Mesh(
    new THREE.SphereGeometry(0.118, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.58),
    hairMat
  );
  hair.scale.set(0.92, 1.06, 1.01);
  hair.position.set(0, 0.106, 0.016);
  head.add(hair);

  const eyeWhiteMat = track(new THREE.MeshBasicMaterial({ color: 0xe6ebef }));
  const irisMat = track(new THREE.MeshBasicMaterial({ color: 0x221d18 }));
  for (const sx of [-0.038, 0.038]) {
    const ew = new THREE.Mesh(new THREE.SphereGeometry(0.013, 8, 8), eyeWhiteMat);
    ew.position.set(sx, 0.11, -0.095);
    head.add(ew);
    const ir = new THREE.Mesh(new THREE.SphereGeometry(0.007, 6, 6), irisMat);
    ir.position.set(sx, 0.11, -0.105);
    head.add(ir);
  }

  // Sculpted draped storm parka hood (conical peaked crown, gravity folds, shoulder flare & flat-felled seam welt)
  const hoodGeo = track(new THREE.SphereGeometry(0.15, 32, 26, 0, Math.PI * 2, 0, Math.PI * 0.92));
  const hp = hoodGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < hp.count; i++) {
    let x = hp.getX(i);
    let y = hp.getY(i);
    let z = hp.getZ(i);
    const hNorm = Math.max(0, Math.min(1, (y + 0.15) / 0.30));
    const backT = Math.max(0, z / 0.15);

    // Flatten front face opening
    if (z < -0.055 && y > -0.05) {
      z = -0.055 + (z + 0.055) * 0.32;
    }

    // Authentic peaked cloth silhouette: subtly pinched top-back crown instead of bowling-ball sphere
    const peakPinch = backT * Math.pow(hNorm, 1.35);
    x *= 1.04 - peakPinch * 0.24;
    z += peakPinch * 0.044;
    y += Math.pow(hNorm, 1.8) * (0.016 - backT * 0.024);

    // Deep organic draped cloth folds converging toward the nape/shoulders
    const sideAng = Math.atan2(x, Math.max(0.01, Math.abs(z)));
    const mainFolds =
      Math.sin(sideAng * 5.2 + y * 9.0) * 0.016 * (0.35 + (1 - hNorm) * 0.65) +
      Math.cos(y * 30.0 - Math.abs(x) * 14.0) * 0.010 +
      Math.sin(x * 26.0 + z * 19.0) * 0.005;
    x *= 1.0 + mainFolds * 3.1;
    z += mainFolds * 1.15;

    // Raised flat-felled center-back tailor seam welt
    const seamWelt = z > 0.03 ? Math.exp(-x * x * 1400) * 0.017 * (0.65 + 0.35 * (1 - hNorm)) : 0;
    z = z * 1.12 + seamWelt;

    // Wide draped flare sitting loosely over the neck & collar yoke
    if (y < 0.015) {
      const flare = Math.max(0, Math.min(1, (0.015 - y) / 0.165));
      const flareEase = flare * flare * (3 - 2 * flare);
      x *= 1.0 + flareEase * 0.36;
      z += backT * flareEase * 0.056;
    }
    hp.setXYZ(i, x, y, z);
  }
  applyVertexGradient(hoodGeo, -0.15, 0.17, (t, x, _y, z) => {
    const rainCrown = t > 0.72 ? 0.78 : 0.90;
    const foldShade = 0.88 + 0.12 * Math.cos(Math.atan2(x, Math.max(0.01, Math.abs(z))) * 5.2 + t * 2.8);
    const napeAO = t < 0.30 ? 0.62 + t * 0.95 : 1.0;
    const seamAO = z > 0.03 ? 1 - Math.exp(-x * x * 820) * 0.22 : 1.0;
    const s = rainCrown * foldShade * napeAO * seamAO;
    return [s, s * 1.02, s];
  });
  hoodGeo.computeVertexNormals();
  const hoodOuter = new THREE.Mesh(hoodGeo, parkaTrimMat);
  hoodOuter.position.set(0, 0.098, 0.028);
  hoodOuter.castShadow = true;
  head.add(hoodOuter);

  // Subtle tailored storm-yoke collar cuff framing hood-to-backpack junction
  const collarCuff = new THREE.Mesh(
    new THREE.TorusGeometry(0.148, 0.024, 9, 24),
    parkaTrimMat
  );
  collarCuff.rotation.x = Math.PI * 0.48;
  collarCuff.scale.set(1.06, 1.12, 0.88);
  collarCuff.position.set(0, -0.022, 0.018);
  head.add(collarCuff);

  // External rear hood volume cinch tab, leather patch, double brass toggle & bungee loop
  const hoodTab = new THREE.Mesh(new RoundedBoxGeometry(0.056, 0.032, 0.022, 2, 0.005), darkLeatherMat);
  hoodTab.position.set(0, 0.072, 0.214);
  hoodTab.rotation.x = -0.22;
  head.add(hoodTab);
  const hoodToggle = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.032, 10), brassMat);
  hoodToggle.rotation.z = Math.PI / 2;
  hoodToggle.position.set(0, 0.072, 0.228);
  head.add(hoodToggle);
  for (const sx of [-0.016, 0.016]) {
    const rivet = new THREE.Mesh(new THREE.SphereGeometry(0.005, 6, 6), brassMat);
    rivet.position.set(sx, 0.072, 0.226);
    head.add(rivet);
  }
  const rearCord = new THREE.Mesh(
    new THREE.TorusGeometry(0.019, 0.004, 6, 12, Math.PI * 1.15),
    cordMat
  );
  rearCord.position.set(0, 0.052, 0.224);
  rearCord.rotation.set(0.28, 0, Math.PI * 0.92);
  head.add(rearCord);

  // Forward storm peak brow visor rim + dark fleece lining edge
  const hoodRim = new THREE.Mesh(
    new THREE.TorusGeometry(0.134, 0.024, 10, 24, Math.PI * 1.24),
    hoodLiningMat
  );
  hoodRim.rotation.z = -Math.PI * 0.12;
  hoodRim.position.set(0, 0.102, -0.052);
  head.add(hoodRim);

  // Dangling hood drawstrings along collar front
  for (const sx of [-0.075, 0.075]) {
    const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.13, 6), cordMat);
    cord.position.set(sx, -0.01, -0.105);
    cord.rotation.x = 0.25;
    head.add(cord);
    const lock = new THREE.Mesh(new THREE.SphereGeometry(0.009, 7, 7), brassMat);
    lock.position.set(sx, -0.068, -0.12);
    head.add(lock);
  }

  // === ARTICULATED CLAVICLES + ANATOMICAL SLEEVES & CURLED GLOVED HANDS ===
  const upperArmGeo = track(
    latheLimb(
      [
        [0.068, -0.295],
        [0.082, -0.18],
        [0.092, -0.11], // bicep/tricep fullness
        [0.096, -0.03],
        [0.082, 0.045],
      ],
      16
    )
  );
  applyVertexGradient(upperArmGeo, -0.295, 0.045, (t) => {
    const s = 0.8 + t * 0.18;
    return [s, s * 1.02, s];
  });

  const forearmGeo = track(
    latheLimb(
      [
        [0.052, -0.265],
        [0.064, -0.15],
        [0.076, -0.055], // forearm flexor swell
        [0.07, 0.025],
      ],
      16
    )
  );
  applyVertexGradient(forearmGeo, -0.265, 0.025, (t) => {
    const s = 0.78 + t * 0.18;
    return [s, s * 1.02, s];
  });

  const buildArm = (side: -1 | 1, isFlashlightHand: boolean) => {
    // Independent clavicle pivot lets shoulders roll/shrug naturally during stride & breathing!
    const clavicle = new THREE.Group();
    clavicle.position.set(side * 0.10, 0.265, 0);
    chest.add(clavicle);

    const shoulder = new THREE.Group();
    shoulder.position.set(side * 0.156, -0.004, 0);
    clavicle.add(shoulder);

    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.094, 16, 14), parkaMat);
    cap.scale.set(0.84, 1.0, 0.9);
    shoulder.add(cap);

    const upper = new THREE.Mesh(upperArmGeo, parkaMat);
    upper.castShadow = true;
    shoulder.add(upper);

    const elbow = new THREE.Group();
    elbow.position.set(0, -0.285, 0);
    shoulder.add(elbow);

    const elbowPad = new THREE.Mesh(new THREE.SphereGeometry(0.072, 12, 10), parkaTrimMat);
    elbow.add(elbowPad);

    const forearm = new THREE.Mesh(forearmGeo, parkaMat);
    forearm.castShadow = true;
    elbow.add(forearm);

    // Storm cuff with leather Velcro adjuster tab & brass snap
    const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.057, 0.055, 0.044, 14), darkLeatherMat);
    cuff.position.set(0, -0.24, 0);
    elbow.add(cuff);
    const cuffSnap = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.014, 0.014), brassMat);
    cuffSnap.position.set(side * 0.056, -0.24, 0.01);
    elbow.add(cuffSnap);

    const hand = buildGlovedHand(side, gloveMat, isFlashlightHand);
    hand.position.set(0, -0.268, 0);
    elbow.add(hand);

    return { clavicle, shoulder, elbow, hand };
  };

  const leftArm = buildArm(-1, false);
  const rightArm = buildArm(1, true);

  // Heavy tactical brass-bezel flashlight firmly gripped in curled gloved right hand
  const flashlightAnchor = new THREE.Group();
  flashlightAnchor.position.set(0, -0.055, -0.032);
  flashlightAnchor.rotation.x = -Math.PI * 0.42;
  rightArm.hand.add(flashlightAnchor);

  const flBody = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.023, 0.24, 14), ironMat);
  flBody.rotation.x = Math.PI / 2;
  flashlightAnchor.add(flBody);
  const flGrip = new THREE.Mesh(new THREE.CylinderGeometry(0.029, 0.029, 0.1, 12), gloveMat);
  flGrip.rotation.x = Math.PI / 2;
  flGrip.position.z = 0.03;
  flashlightAnchor.add(flGrip);
  const flBezel = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.03, 0.072, 16), brassMat);
  flBezel.rotation.x = Math.PI / 2;
  flBezel.position.z = -0.132;
  flashlightAnchor.add(flBezel);
  const flLens = new THREE.Mesh(
    new THREE.CircleGeometry(0.038, 12),
    track(new THREE.MeshBasicMaterial({ color: 0xfff3d4 }))
  );
  flLens.position.z = -0.169;
  flLens.rotation.y = Math.PI;
  flashlightAnchor.add(flLens);

  // Hidden flare prop shown in left hand during overhand throw windup
  const flareHandProp = buildRealisticFlareMesh(flareLabelTex, { ignited: false, scale: 0.78 }).group;
  flareHandProp.visible = false;
  flareHandProp.position.set(0, -0.055, -0.025);
  flareHandProp.rotation.y = Math.PI * 0.5;
  leftArm.hand.add(flareHandProp);

  // === ANATOMICAL CARGO LEGS (quads + gastrocnemius calves + mud-splattered lower vertex AO!) ===
  const thighGeo = track(
    latheLimb(
      [
        [0.094, -0.43],
        [0.106, -0.32],
        [0.118, -0.18], // quad sweep
        [0.126, -0.05],
        [0.11, 0.045],
      ],
      18
    )
  );
  applyVertexGradient(thighGeo, -0.43, 0.045, (t) => {
    const s = 0.72 + t * 0.24;
    return [s, s * 1.0, s * 1.02];
  });

  const shinGeo = track(
    latheLimb(
      [
        [0.068, -0.37],
        [0.078, -0.22],
        [0.098, -0.11], // calf gastrocnemius muscle flare!
        [0.094, -0.03],
        [0.084, 0.03],
      ],
      18
    )
  );
  applyVertexGradient(shinGeo, -0.37, 0.03, (t) => {
    // Mud-splattered dark dampness rising up lower calf from forest puddles
    const mud = 0.56 + Math.pow(t, 0.7) * 0.4;
    return [mud * 1.02, mud * 0.96, mud * 0.90];
  });

  const buildLeg = (side: -1 | 1) => {
    const hip = new THREE.Group();
    hip.position.set(side * 0.124, -0.04, 0);
    pelvis.add(hip);

    const thigh = new THREE.Mesh(thighGeo, cargoMat);
    thigh.castShadow = true;
    hip.add(thigh);

    // Pleated cargo thigh pocket with leather flap snap
    const cPocket = new THREE.Mesh(new RoundedBoxGeometry(0.036, 0.148, 0.126, 2, 0.01), parkaTrimMat);
    cPocket.position.set(side * 0.114, -0.18, 0);
    hip.add(cPocket);

    const knee = new THREE.Group();
    knee.position.set(0, -0.43, 0);
    hip.add(knee);

    // Reinforced articulated knee guard pad
    const kneeCap = new THREE.Mesh(new THREE.SphereGeometry(0.09, 14, 12), cargoMat);
    kneeCap.scale.set(0.95, 1.08, 0.96);
    kneeCap.position.set(0, 0, -0.016);
    knee.add(kneeCap);

    const shin = new THREE.Mesh(shinGeo, cargoMat);
    shin.castShadow = true;
    knee.add(shin);

    const ankle = new THREE.Group();
    ankle.position.set(0, -0.42, 0);
    knee.add(ankle);

    const boot = buildBootGeometry(leatherMat, bootSoleMat, brassMat, laceMat);
    boot.position.set(0, -0.06, 0.015);
    ankle.add(boot);

    return { hip, knee, ankle };
  };

  const legL = buildLeg(-1);
  const legR = buildLeg(1);

  return {
    root,
    bodyPivot,
    pelvis,
    spine,
    chest,
    clavicleL: leftArm.clavicle,
    clavicleR: rightArm.clavicle,
    neck,
    head,
    coatHemL,
    coatHemR,
    coatBackL,
    coatBackR,
    scarfTailA,
    scarfTailB,
    pack,
    shoulderL: leftArm.shoulder,
    elbowL: leftArm.elbow,
    handL: leftArm.hand,
    shoulderR: rightArm.shoulder,
    elbowR: rightArm.elbow,
    handR: rightArm.hand,
    hipL: legL.hip,
    kneeL: legL.knee,
    ankleL: legL.ankle,
    hipR: legR.hip,
    kneeR: legR.knee,
    ankleR: legR.ankle,
    flashlightAnchor,
    flareHandProp,
    beltFlares,
    batteryLed,
    packLanternLight,
    shadowDisc,
    bodyYaw: 0,
    gaitPhase: 0,
    crouchBlend: 0,
    sprintBlend: 0,
    moveBlend: 0,
    prevSpeed: 0,
    smoothSpeed: 0,
    smoothPelvisY: BASE_PELVIS_Y,
    smoothPelvisX: 0,
    smoothPelvisRotY: 0,
    smoothPelvisRotZ: 0,
    strideDir: 1,
    leanPitch: 0,
    leanRoll: 0,
    coatSwing: 0,
    coatVel: 0,
    scarfSwing: 0,
    scarfVel: 0,
    headScanPhase: 0,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}

function shortestAngleDiff(from: number, to: number): number {
  let d = ((to - from + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Biomechanically driven third-person protagonist animator.
 * Integrates continuous `rig.gaitPhase` directly from world velocity (ZERO phase snaps on sprint/crouch!)
 * and queries `solveGaitPose()` for real asymmetric walk/sprint/crouch motion & exact foot-to-ground height.
 */
export function updateProtagonistAnimation(rig: ProtagonistRig, st: PlayerAnimationState): void {
  const { dt, time } = st;
  const speed = Math.hypot(st.vx, st.vz);
  const targetMove = Math.min(1, speed / 4.2);
  const targetSprint = st.sprinting ? Math.min(1, speed / 5.8) : 0;
  const targetCrouch = st.crouching ? 1 : 0;

  const dampSlow = 1 - Math.exp(-8.5 * dt);
  const dampMed = 1 - Math.exp(-12 * dt);

  rig.moveBlend += (targetMove - rig.moveBlend) * dampMed;
  rig.sprintBlend += (targetSprint - rig.sprintBlend) * dampSlow;
  rig.crouchBlend += (targetCrouch - rig.crouchBlend) * dampSlow;

  // Continuous monotonic stride phase advance (never snaps when switching walk <-> sprint <-> crouch!)
  const radPerM = strideRadPerMeter(rig.sprintBlend, rig.crouchBlend);
  rig.gaitPhase += speed * dt * radPerM;

  // Lower-body facing smoothly aligns with travel vector or gently tracks aim yaw
  let desiredBodyYaw = st.yaw;
  if (speed > 0.35) {
    const moveYaw = Math.atan2(-st.vx, -st.vz);
    const rel = shortestAngleDiff(st.yaw, moveYaw);
    if (Math.abs(rel) < Math.PI * 0.62) {
      desiredBodyYaw = st.yaw + rel * 0.56;
    }
  }
  rig.bodyYaw += shortestAngleDiff(rig.bodyYaw, desiredBodyYaw) * (1 - Math.exp(-(speed > 0.35 ? 10 : 5) * dt));

  rig.root.position.set(st.posX, st.groundY, st.posZ);
  rig.bodyPivot.rotation.y = rig.bodyYaw;

  const moveFwdDot =
    speed > 0.25 ? (-Math.sin(rig.bodyYaw) * st.vx - Math.cos(rig.bodyYaw) * st.vz) / speed : rig.strideDir;
  // Hysteresis band prevents rapid forward/backward flips when strafing diagonally
  if (moveFwdDot < -0.38) rig.strideDir = -1;
  else if (moveFwdDot > -0.08) rig.strideDir = 1;

  // Compute complete biomechanic pose (pelvis height pinned cleanly to planted stance boot!)
  const gait = solveGaitPose(rig.gaitPhase, rig.strideDir, {
    move: rig.moveBlend,
    sprint: rig.sprintBlend,
    crouch: rig.crouchBlend,
  });

  // Low-pass filter speed before computing acceleration so dt jitter or wall slides never twitch torso pitch
  rig.smoothSpeed += (speed - rig.smoothSpeed) * (1 - Math.exp(-9 * dt));
  const rawAccel = (rig.smoothSpeed - rig.prevSpeed) / Math.max(dt, 0.012);
  rig.prevSpeed = rig.smoothSpeed;
  const accelLean = Math.max(-0.08, Math.min(0.12, rawAccel * 0.011)) * rig.moveBlend;
  const targetLeanPitch = gait.spineRotX - accelLean;
  const turnVel = shortestAngleDiff(rig.bodyYaw, st.yaw);
  const targetLeanRoll = Math.max(-0.11, Math.min(0.11, -turnVel * 0.13 * rig.moveBlend));
  rig.leanPitch += (targetLeanPitch - rig.leanPitch) * (1 - Math.exp(-7 * dt));
  rig.leanRoll += (targetLeanRoll - rig.leanRoll) * (1 - Math.exp(-7 * dt));

  const breathFreq = 1.65 + rig.sprintBlend * 2.2;
  const breath = Math.sin(time * breathFreq);
  rig.headScanPhase += dt * 0.45;

  // Smooth pelvis height, lateral shift & rotations to remove high-frequency foot-handoff vibration
  const idleShiftY = breath * 0.005 * (1 - rig.moveBlend);
  const targetPelvisX = gait.pelvisX + Math.sin(time * 0.65) * 0.006 * (1 - rig.moveBlend);
  const targetPelvisY = gait.pelvisY + idleShiftY;
  const dampPelvisPos = 1 - Math.exp(-16 * dt);
  const dampPelvisRot = 1 - Math.exp(-14 * dt);
  rig.smoothPelvisX += (targetPelvisX - rig.smoothPelvisX) * dampPelvisPos;
  rig.smoothPelvisY += (targetPelvisY - rig.smoothPelvisY) * dampPelvisPos;
  rig.smoothPelvisRotY += (gait.pelvisRotY - rig.smoothPelvisRotY) * dampPelvisRot;
  rig.smoothPelvisRotZ += (gait.pelvisRotZ - rig.smoothPelvisRotZ) * dampPelvisRot;

  rig.pelvis.position.set(rig.smoothPelvisX, rig.smoothPelvisY, 0);
  rig.pelvis.rotation.set(
    gait.pelvisRotX + st.hurtFlash * 0.2,
    rig.smoothPelvisRotY,
    rig.smoothPelvisRotZ
  );

  // Upper spine counter-rotates smoothly toward camera aim & opposes pelvic twist
  const aimYawLocal = Math.max(-0.92, Math.min(0.92, shortestAngleDiff(rig.bodyYaw, st.yaw)));
  const aimPitch = Math.max(-0.72, Math.min(0.72, st.pitch));
  rig.spine.rotation.set(
    rig.leanPitch + breath * 0.02 + st.hurtFlash * 0.22,
    aimYawLocal * 0.46 + gait.spineRotY,
    rig.leanRoll + gait.spineRotZ
  );
  rig.chest.rotation.set(
    rig.crouchBlend * 0.06 + breath * 0.022 + aimPitch * 0.14,
    aimYawLocal * 0.34,
    0
  );

  // Articulated clavicles roll organically with stride & heavy panting breath
  rig.clavicleL.rotation.set(0, gait.clavicleLRotY, gait.clavicleLRotZ + breath * 0.015);
  rig.clavicleR.rotation.set(0, gait.clavicleRRotY, gait.clavicleRRotZ - breath * 0.015);

  const idleScan =
    Math.sin(rig.headScanPhase) * 0.1 * (1 - rig.moveBlend) * (1 - Math.min(1, Math.abs(aimYawLocal) * 2));
  rig.neck.rotation.set(aimPitch * 0.36 - rig.leanPitch * 0.48, aimYawLocal * 0.16 + idleScan, 0);
  rig.head.rotation.set(aimPitch * 0.38 + breath * 0.014, idleScan * 0.45, -rig.leanRoll * 0.32);

  // === LEGS & FEET (exact biomechanic heel-strike / shock flex / swing kick / toe-off!) ===
  rig.hipL.rotation.set(gait.leftLeg.hipX, 0, gait.leftLeg.hipZ);
  rig.kneeL.rotation.x = gait.leftLeg.kneeX;
  rig.ankleL.rotation.x = gait.leftLeg.ankleX;

  rig.hipR.rotation.set(gait.rightLeg.hipX, 0, gait.rightLeg.hipZ);
  rig.kneeR.rotation.x = gait.rightLeg.kneeX;
  rig.ankleR.rotation.x = gait.rightLeg.ankleX;

  // === LEFT ARM (athletic runner elbow pump OR overhand flare-throw arc!) ===
  if (st.flareThrowTimer > 0) {
    rig.flareHandProp.visible = st.flareThrowTimer > 0.38;
    const t = 1 - st.flareThrowTimer;
    if (t < 0.42) {
      const w = t / 0.42;
      rig.shoulderL.rotation.set(-0.95 * w, 0.18, -0.32 * w);
      rig.elbowL.rotation.x = 1.15 * w;
    } else {
      const f = (t - 0.42) / 0.58;
      rig.shoulderL.rotation.set(THREE.MathUtils.lerp(-1.3, 1.55, Math.min(1, f * 1.4)), 0, -0.18);
      rig.elbowL.rotation.x = THREE.MathUtils.lerp(0.95, 0.28, f);
    }
  } else {
    rig.flareHandProp.visible = false;
    rig.shoulderL.rotation.set(gait.leftArmX + breath * 0.018, gait.leftArmY, gait.leftArmZ);
    rig.elbowL.rotation.x = gait.leftElbowX;
  }

  // === RIGHT ARM (stabilized tactical flashlight aim + rhythmic sprint bounce + lean compensation!) ===
  const flick = Math.sin(st.flashlightFlickTimer * Math.PI) * 0.18;
  const aimRaise = st.flashlightOn ? 1.0 : 0.25;
  const leanComp = -rig.leanPitch * 0.72;
  rig.shoulderR.rotation.set(
    THREE.MathUtils.lerp(0.14, 1.04 + aimPitch * 0.6 + leanComp + gait.rightArmOffsetX, aimRaise) + flick,
    THREE.MathUtils.lerp(0.0, -0.1 + gait.rightArmOffsetY, aimRaise),
    0.15
  );
  rig.elbowR.rotation.x =
    THREE.MathUtils.lerp(0.22, 0.38 + aimPitch * 0.15 + gait.rightElbowOffsetX, aimRaise) - flick * 0.5;
  rig.handR.rotation.set(0, 0, -0.05);

  const lensMesh = rig.flashlightAnchor.children[3] as THREE.Mesh | undefined;
  if (lensMesh) {
    (lensMesh.material as THREE.MeshBasicMaterial).color.setHex(
      st.flashlightOn ? 0xfff3d4 : 0x2c3238
    );
  }

  for (let i = 0; i < rig.beltFlares.length; i++) {
    rig.beltFlares[i].visible = i < st.flaresLeft;
  }

  const ledMat = rig.batteryLed.material as THREE.MeshBasicMaterial;
  if (st.battery > 45) ledMat.color.setHex(0x72ebca);
  else if (st.battery > 20) ledMat.color.setHex(0xffb84d);
  else ledMat.color.setHex(0xff4a3a);

  // Second-order spring sway on split fishtail parka panels (calm wind, no jittery high-freq flutter)
  const targetCoat =
    rig.sprintBlend * 0.36 +
    rig.moveBlend * 0.12 +
    Math.sin(time * 2.8 + st.posX * 0.4) * 0.025;
  rig.coatVel += ((targetCoat - rig.coatSwing) * 28 - rig.coatVel * 8.5) * dt;
  rig.coatSwing += rig.coatVel * dt;

  const swingBackL = Math.max(0, -gait.leftLeg.hipX);
  const swingBackR = Math.max(0, -gait.rightLeg.hipX);
  rig.coatBackL.rotation.x = rig.coatSwing + rig.crouchBlend * 0.26 + swingBackL * 0.38;
  rig.coatBackR.rotation.x = rig.coatSwing + rig.crouchBlend * 0.26 + swingBackR * 0.38;
  rig.coatHemL.rotation.z = -Math.max(0.05, Math.abs(gait.leftLeg.hipX) * 0.2 + 0.09 * rig.crouchBlend);
  rig.coatHemR.rotation.z = Math.max(0.05, Math.abs(gait.rightLeg.hipX) * 0.2 + 0.09 * rig.crouchBlend);

  // Lagged spring physics on dual burgundy knit scarf tails
  const targetScarf = rig.sprintBlend * 0.4 + rig.moveBlend * 0.14 + Math.sin(time * 3.4) * 0.06;
  rig.scarfVel += ((targetScarf - rig.scarfSwing) * 22 - rig.scarfVel * 6.2) * dt;
  rig.scarfSwing += rig.scarfVel * dt;
  rig.scarfTailA.rotation.x = 0.08 + rig.scarfSwing;
  rig.scarfTailA.rotation.z = Math.sin(time * 2.6) * 0.05 - rig.leanRoll * 0.45;
  rig.scarfTailB.rotation.x = 0.12 + rig.scarfSwing * 0.78 + Math.sin(time * 3.1 + 0.8) * 0.04;
  rig.scarfTailB.rotation.z = Math.sin(time * 2.9 + 1.1) * 0.05;

  // Expedition backpack inertia calmed to match natural stride weight
  const dblWave = Math.sin(rig.gaitPhase * 2 - 0.6);
  rig.pack.position.y = 0.105 + dblWave * (0.005 + rig.sprintBlend * 0.011) * rig.moveBlend;
  rig.pack.rotation.x = -rig.moveBlend * 0.02 + Math.cos(rig.gaitPhase * 2) * (0.008 + rig.sprintBlend * 0.014) * rig.moveBlend;

  rig.shadowDisc.scale.setScalar(1 + rig.crouchBlend * 0.18 - gait.flightLift * 2.2);
}
