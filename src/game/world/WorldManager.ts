/**
 * Orchestrator for the expanded procedural open world of "Umbra: Terror en el bosque".
 * Manages chunk streaming, horizon mountain ring, optical water, expanded POIs,
 * smart nearest-N lantern PointLight pool, local micro-atmosphere, spatial collision,
 * and typed window.__UMBRA_WORLD__ QA inspection API.
 */

import * as THREE from 'three';
import { batchStaticMeshes, type StaticBatchResult } from '../utils/staticBatch';
import type { TextureLibrary } from '../textures';
import type { WeatherSurfaceUniforms } from '../atmosphere/surfaceWetness';
import type { BiomeId } from './biomes';
import { getWorldZoneName } from './biomes';
import { getWorldSeed, setWorldSeed } from './seed';
import { WORLD_POI_COORDS } from './splinesAndWater';
import { PLAYABLE_RADIUS, getGroundHeight, sampleTerrain } from './terrainField';
import { buildExpandedLandmarks, type LandmarkBuildBundle } from './landmarks';
import {
  WorldChunkStreamer,
  type TerrainFootprintUniforms,
} from './chunkStreamer';
import { LocalAtmosphereSystem } from './localAtmosphere';
import { getGlobalWorldCollision, type WorldCollisionIndex } from './worldCollision';

export interface WorldPoiInfo {
  id: string;
  name: string;
  x: number;
  y: number;
  z: number;
  biome: BiomeId;
}

export interface UmbraWorldApi {
  getPOIs: () => WorldPoiInfo[];
  teleportToPOI: (id: string) => boolean;
  getPlayerWorldInfo: () => {
    x: number;
    y: number;
    z: number;
    groundY: number;
    biome: BiomeId;
    zoneName: string;
    canopyDensity: number;
    surfaceType: string;
    seed: number;
  };
  getChunkStats: () => {
    loadedChunks: number;
    pendingChunks: number;
    totalTrees: number;
    totalUnderstory: number;
    playableRadius: number;
    activeLanternLights: number;
    totalLanterns: number;
    colliders: ReturnType<WorldCollisionIndex['getStats']>;
  };
  setSeed: (seed: number) => number;
  toggleDebugBounds: () => boolean;
}

const MAX_ACTIVE_LANTERN_LIGHTS = 3;

const POI_CATALOG: ReadonlyArray<{ id: string; name: string; x: number; z: number }> = [
  { id: 'spawn', name: 'Entrada / Sendero Sur', x: WORLD_POI_COORDS.spawn.x, z: WORLD_POI_COORDS.spawn.z },
  { id: 'gate', name: 'Puerta de Hierro', x: WORLD_POI_COORDS.gate.x, z: WORLD_POI_COORDS.gate.z },
  { id: 'crossroads', name: 'Cruce del Valle', x: WORLD_POI_COORDS.crossroads.x, z: WORLD_POI_COORDS.crossroads.z },
  { id: 'chapel', name: 'Capilla en Ruinas', x: WORLD_POI_COORDS.chapel.x, z: WORLD_POI_COORDS.chapel.z },
  { id: 'cemetery', name: 'Cementerio Antiguo', x: WORLD_POI_COORDS.cemetery.x, z: WORLD_POI_COORDS.cemetery.z },
  { id: 'cabin_ranger', name: 'Cabaña del Guardabosques', x: WORLD_POI_COORDS.cabin_ranger.x, z: WORLD_POI_COORDS.cabin_ranger.z },
  { id: 'cabin_lumber', name: 'Cabaña de los Leñadores', x: WORLD_POI_COORDS.cabin_lumber.x, z: WORLD_POI_COORDS.cabin_lumber.z },
  { id: 'cabin_hunter', name: 'Refugio del Lago Seco', x: WORLD_POI_COORDS.cabin_hunter.x, z: WORLD_POI_COORDS.cabin_hunter.z },
  { id: 'cabin_infirmary', name: 'Cabaña del Médico', x: WORLD_POI_COORDS.cabin_infirmary.x, z: WORLD_POI_COORDS.cabin_infirmary.z },
  { id: 'generator', name: 'Torre de Radio', x: WORLD_POI_COORDS.generator.x, z: WORLD_POI_COORDS.generator.z },
  { id: 'shrine', name: 'Pozo del Eco', x: WORLD_POI_COORDS.shrine.x, z: WORLD_POI_COORDS.shrine.z },
  { id: 'bridge_south', name: 'Puente del Arroyo', x: WORLD_POI_COORDS.bridge_south.x, z: WORLD_POI_COORDS.bridge_south.z },
  { id: 'bridge_west', name: 'Puente del Barranco', x: WORLD_POI_COORDS.bridge_west.x, z: WORLD_POI_COORDS.bridge_west.z },
  { id: 'sawmill', name: 'Aserradero Abandonado', x: WORLD_POI_COORDS.sawmill.x, z: WORLD_POI_COORDS.sawmill.z },
  { id: 'fire_lookout', name: 'Torre de Vigilancia', x: WORLD_POI_COORDS.fire_lookout.x, z: WORLD_POI_COORDS.fire_lookout.z },
  { id: 'swamp_boardwalk', name: 'Pasarela de la Ciénaga', x: WORLD_POI_COORDS.swamp_boardwalk.x, z: WORLD_POI_COORDS.swamp_boardwalk.z },
  { id: 'campsite', name: 'Campamento Abandonado', x: WORLD_POI_COORDS.campsite.x, z: WORLD_POI_COORDS.campsite.z },
  { id: 'crypt_ruins', name: 'Ruinas de la Cripta', x: WORLD_POI_COORDS.crypt_ruins.x, z: WORLD_POI_COORDS.crypt_ruins.z },
  { id: 'monoliths', name: 'Círculo de Monolitos', x: WORLD_POI_COORDS.monoliths.x, z: WORLD_POI_COORDS.monoliths.z },
  { id: 'overlook', name: 'Mirador de la Cresta', x: WORLD_POI_COORDS.overlook.x, z: WORLD_POI_COORDS.overlook.z },
  { id: 'north_well', name: 'Pozo Musgoso', x: WORLD_POI_COORDS.north_well.x, z: WORLD_POI_COORDS.north_well.z },
];

export interface WorldManagerCallbacks {
  getPlayerPos: () => THREE.Vector3;
  teleportPlayer: (x: number, y: number, z: number) => void;
}

export class WorldManager {
  public readonly root = new THREE.Group();
  public readonly collision: WorldCollisionIndex;
  public readonly landmarks: LandmarkBuildBundle;
  public readonly streamer: WorldChunkStreamer;
  public readonly atmosphere: LocalAtmosphereSystem;
  private readonly lightPool: THREE.PointLight[] = [];
  private readonly debugGroup = new THREE.Group();
  private debugVisible = false;
  private readonly callbacks: WorldManagerCallbacks;
  private readonly landmarkBatch: StaticBatchResult;
  private activeLightsCount = 0;

  // Scratch sorted indices for zero-GC light pool selection
  private readonly _distList: Array<{ idx: number; d2: number }> = [];
  private _heroLanternIdx = -1;
  private _lastHeroShadowX = 1e9;
  private _lastHeroShadowY = 1e9;
  private _lastHeroShadowZ = 1e9;
  private _lastHeroShadowPX = 1e9;
  private _lastHeroShadowPZ = 1e9;
  private _lastHeroShadowTime = -1;

  constructor(
    textures: TextureLibrary,
    weatherUniforms: WeatherSurfaceUniforms,
    footUniforms: TerrainFootprintUniforms,
    callbacks: WorldManagerCallbacks,
    isSoftwareGl = false
  ) {
    this.root.name = 'UmbraOpenWorld';
    this.callbacks = callbacks;
    this.collision = getGlobalWorldCollision();

    // 1. Build expanded POIs, bridges, boardwalk, lookout tower, crypt, sawmill, monoliths, lanterns
    this.landmarks = buildExpandedLandmarks(textures, weatherUniforms);
    const skipLanterns = new Set<THREE.Object3D>();
    for (const l of this.landmarks.lanterns) {
      skipLanterns.add(l.pivotGroup);
    }
    this.landmarkBatch = batchStaticMeshes(this.landmarks.group, {
      skipObjects: skipLanterns,
      freeSourceGeometries: true,
    });
    this.root.add(this.landmarks.group);

    for (const c of this.landmarks.circles) this.collision.addStaticCircle(c);
    for (const o of this.landmarks.obbs) this.collision.addStaticObb(o);
    for (const d of this.landmarks.decks) this.collision.addDeck(d);

    // 2. Initialize smart lantern PointLight pool (only nearest hero lantern casts shadows on GPU)
    for (let i = 0; i < MAX_ACTIVE_LANTERN_LIGHTS; i++) {
      const pl = new THREE.PointLight(0xffa64a, 0, 22, 1.7);
      const isHero = i === 0 && !isSoftwareGl;
      pl.castShadow = isHero;
      if (isHero) {
        pl.shadow.mapSize.set(512, 512);
        pl.shadow.camera.near = 0.28;
        pl.shadow.camera.far = 22;
        pl.shadow.bias = -0.002;
        pl.shadow.normalBias = 0.04;
        pl.shadow.autoUpdate = false;
        pl.shadow.needsUpdate = true;
      }
      this.lightPool.push(pl);
      this.root.add(pl);
    }

    // 3. Initialize chunk streamer + 3.9 km horizon ring + optical water
    this.streamer = new WorldChunkStreamer(
      textures,
      weatherUniforms,
      footUniforms,
      this.collision,
      this.landmarks.exclusionZones
    );
    this.root.add(this.streamer.horizonGroup);
    this.root.add(this.streamer.terrainGroup);
    this.root.add(this.streamer.waterGroup);
    this.root.add(this.streamer.vegetationGroup);

    // 4. Local micro-atmosphere (stratified fog banks, dusk fireflies, drifting forest spores)
    this.atmosphere = new LocalAtmosphereSystem();
    this.root.add(this.atmosphere.group);

    // 5. Debug perimeter & POI marker group (hidden by default)
    this.debugGroup.visible = false;
    this.buildDebugBounds();
    this.root.add(this.debugGroup);

    // Pre-populate spawn area immediately so initial frame renders fully detailed
    const p = callbacks.getPlayerPos();
    this.streamer.warmUpAround(p.x, p.z);

    for (let i = 0; i < this.landmarks.lanterns.length; i++) {
      this._distList.push({ idx: i, d2: 0 });
    }

    this.registerGlobalApi();
  }

  private buildDebugBounds(): void {
    const ringGeo = new THREE.RingGeometry(PLAYABLE_RADIUS - 3, PLAYABLE_RADIUS + 3, 96);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xff4444, side: THREE.DoubleSide, transparent: true, opacity: 0.45 });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.y = 8;
    this.debugGroup.add(ring);

    const beamGeo = new THREE.CylinderGeometry(0.4, 0.4, 48, 6);
    const beamMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.45 });
    for (const p of POI_CATALOG) {
      const b = new THREE.Mesh(beamGeo, beamMat);
      b.position.set(p.x, getGroundHeight(p.x, p.z) + 24, p.z);
      this.debugGroup.add(b);
    }
  }

  public update(
    time: number,
    playerPos: THREE.Vector3,
    dayFactor: number,
    rainIntensity: number,
    windX: number,
    windZ: number,
    gustTurb: number,
    fogColor: THREE.Color
  ): void {
    // 1. Time-sliced chunk streaming around player
    this.streamer.update(playerPos.x, playerPos.z, 1);

    // 2. Update lantern flames + wind-coupled pendulum sway
    const lanterns = this.landmarks.lanterns;
    const swayAmp = 0.04 + gustTurb * 0.14;
    for (let i = 0; i < lanterns.length; i++) {
      const l = lanterns[i];
      const dx = l.x - playerPos.x;
      const dz = l.z - playerPos.z;
      const d2 = dx * dx + dz * dz;
      this._distList[i].idx = i;
      this._distList[i].d2 = d2;

      const swayX = Math.sin(time * 1.9 + l.phase) * swayAmp * l.swayScale + windX * 0.008 * l.swayScale;
      const swayZ = Math.cos(time * 1.55 + l.phase * 1.3) * swayAmp * l.swayScale + windZ * 0.008 * l.swayScale;
      l.pivotGroup.rotation.z = swayX;
      l.pivotGroup.rotation.x = swayZ;

      const flicker = 0.88 + Math.sin(time * 8.4 + l.phase) * 0.08 + Math.cos(time * 15.1 + l.phase * 2) * 0.04;
      if (d2 < 85 * 85) {
        l.flame.update(time, swayX * 1.4, swayZ * 1.4, flicker);
      }
      // Subtle night halo prominence
      const nightBoost = 0.52 + (1 - dayFactor) * 0.45;
      (l.haloSprite.material as THREE.SpriteMaterial).opacity = Math.min(0.95, flicker * nightBoost);
    }

    // 3. Assign nearest N PointLights smoothly (zero-GC selection sort for small N)
    this._distList.sort((a, b) => a.d2 - b.d2);
    let active = 0;
    const maxRange2 = 92 * 92;
    for (let i = 0; i < MAX_ACTIVE_LANTERN_LIGHTS; i++) {
      const pl = this.lightPool[i];
      if (i >= this._distList.length || this._distList[i].d2 > maxRange2) {
        pl.intensity = 0;
        if (i === 0) this._heroLanternIdx = -1;
        continue;
      }
      const entry = this._distList[i];
      const l = lanterns[entry.idx];
      const dist = Math.sqrt(entry.d2);
      const fade = Math.max(0, Math.min(1, (92 - dist) / 28));
      const flicker = 0.86 + Math.sin(time * 9.1 + l.phase) * 0.1 + Math.cos(time * 17.3 + l.phase) * 0.05;
      pl.position.set(l.x, l.y, l.z);
      pl.color.setHex(l.color);
      pl.distance = l.distance;
      pl.intensity = l.intensity * fade * flicker * (0.55 + (1 - dayFactor) * 0.65);
      // On-demand cubemap shadow refresh for the hero lantern (zero passes when out of range or idle)
      if (i === 0 && pl.castShadow) {
        if (entry.d2 <= 26 * 26 && pl.intensity > 0.01) {
          const movedLantern =
            entry.idx !== this._heroLanternIdx ||
            Math.abs(l.x - this._lastHeroShadowX) > 0.12 ||
            Math.abs(l.y - this._lastHeroShadowY) > 0.12 ||
            Math.abs(l.z - this._lastHeroShadowZ) > 0.12;
          const movedPlayer =
            Math.abs(playerPos.x - this._lastHeroShadowPX) > 0.65 ||
            Math.abs(playerPos.z - this._lastHeroShadowPZ) > 0.65;
          if (movedLantern || movedPlayer || time - this._lastHeroShadowTime >= 0.25) {
            pl.shadow.needsUpdate = true;
            this._heroLanternIdx = entry.idx;
            this._lastHeroShadowX = l.x;
            this._lastHeroShadowY = l.y;
            this._lastHeroShadowZ = l.z;
            this._lastHeroShadowPX = playerPos.x;
            this._lastHeroShadowPZ = playerPos.z;
            this._lastHeroShadowTime = time;
          }
        } else {
          this._heroLanternIdx = -1;
        }
      }
      active++;
    }
    this.activeLightsCount = active;

    // 4. Local micro-atmosphere (swamp fog, fireflies, spores)
    this.atmosphere.update(time, playerPos, dayFactor, rainIntensity, windX, windZ, fogColor);
  }

  public getApi(): UmbraWorldApi {
    return {
      getPOIs: () =>
        POI_CATALOG.map((p) => {
          const s = sampleTerrain(p.x, p.z);
          return {
            id: p.id,
            name: p.name,
            x: p.x,
            y: s.height,
            z: p.z,
            biome: s.biomes.dominant,
          };
        }),
      teleportToPOI: (id: string) => {
        const hit = POI_CATALOG.find((p) => p.id === id);
        if (!hit) return false;
        let tx = hit.x;
        let tz = hit.z;
        // Place player on clear approach spot just outside tower/crypt/monolith center
        if (id === 'fire_lookout') {
          tz += 16.2;
        } else if (id === 'crypt_ruins') {
          tz += 15;
        } else if (id === 'monoliths') {
          tz += 6;
        } else if (id === 'north_well') {
          tx += 4.5;
          tz += 4.5;
        } else if (id === 'swamp_boardwalk') {
          tx += 0;
          tz += 0;
        }
        const deckY = this.collision.sampleDeckAt(tx, tz)?.y;
        const gy = getGroundHeight(tx, tz);
        const targetY = deckY !== undefined && deckY > gy ? deckY : gy;
        this.streamer.warmUpAround(tx, tz);
        this.callbacks.teleportPlayer(tx, targetY, tz);
        return true;
      },
      getPlayerWorldInfo: () => {
        const p = this.callbacks.getPlayerPos();
        const s = sampleTerrain(p.x, p.z);
        return {
          x: p.x,
          y: p.y,
          z: p.z,
          groundY: s.height,
          biome: s.biomes.dominant,
          zoneName: getWorldZoneName(p.x, p.z, s.biomes.dominant),
          canopyDensity: s.biomes.canopyDensity,
          surfaceType: this.collision.getSurfaceTypeAt(p.x, p.z, p.y),
          seed: getWorldSeed(),
        };
      },
      getChunkStats: () => ({
        ...this.streamer.getStats(),
        activeLanternLights: this.activeLightsCount,
        totalLanterns: this.landmarks.lanterns.length,
        colliders: this.collision.getStats(),
      }),
      setSeed: (seed: number) => {
        const s = setWorldSeed(seed);
        const p = this.callbacks.getPlayerPos();
        this.streamer.rebuildForSeed(p.x, p.z);
        return s;
      },
      toggleDebugBounds: () => {
        this.debugVisible = !this.debugVisible;
        this.debugGroup.visible = this.debugVisible;
        return this.debugVisible;
      },
    };
  }

  private registerGlobalApi(): void {
    if (typeof window !== 'undefined') {
      window.__UMBRA_WORLD__ = this.getApi();
    }
  }

  public dispose(): void {
    if (typeof window !== 'undefined' && window.__UMBRA_WORLD__) {
      delete window.__UMBRA_WORLD__;
    }
    this.landmarkBatch.dispose();
    this.landmarks.dispose();
    this.streamer.dispose();
    this.atmosphere.dispose();
    for (const pl of this.lightPool) {
      pl.shadow.map?.dispose();
    }
    this.debugGroup.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      }
    });
  }
}
