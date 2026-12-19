/**
 * Lightweight HDR post-processing pipeline for UMBRA:
 * Half-float EffectComposer -> RenderPass -> GTAOPass (opaque-only contact occlusion!)
 * -> half-res selective UnrealBloomPass
 * -> single-pass film finish (lens vignette, ultra-fine film grain, cool/warm split tint)
 * -> OutputPass (unified AgX tone mapping + sRGB encoding across sky & world).
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';

/**
 * GTAOPass extension that hides transparent meshes (fog sheets, volumetric flashlight cone,
 * optical water ribbons, rain volume, sky dome, sprites) during the normal/depth G-buffer
 * render so ambient occlusion never stamps ghost silhouettes in mid-air.
 */
class OpaqueOnlyGTAOPass extends GTAOPass {
  private readonly _aoHidden: THREE.Object3D[] = [];
  private readonly _aoSkipCache: THREE.Object3D[] = [];
  private _cacheValid = false;

  public invalidateCache(): void {
    this._cacheValid = false;
  }

  private rebuildSkipCache(): void {
    const cache = this._aoSkipCache;
    cache.length = 0;
    this.scene.traverse((obj) => {
      if ((obj as THREE.Sprite).isSprite) {
        cache.push(obj);
        return;
      }
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
        if (mesh.userData?.skipAO) {
          cache.push(obj);
          return;
        }
        const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (!mat || Array.isArray(mat)) return;
        const isCutout = (mat as THREE.MeshStandardMaterial).alphaTest > 0;
        const isTransparent = mat.transparent && !isCutout;
        const isSky = mat.side === THREE.BackSide && !mat.depthWrite;
        if (isTransparent || !mat.depthWrite || isSky) {
          cache.push(obj);
        }
      }
    });
    this._cacheValid = true;
  }

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    deltaTime = 0,
    maskActive = false
  ): void {
    if (!this._cacheValid) {
      this.rebuildSkipCache();
    }
    const cache = this._aoSkipCache;
    const hidden = this._aoHidden;
    hidden.length = 0;
    for (let i = 0; i < cache.length; i++) {
      const obj = cache[i];
      if (!obj.visible) continue;
      obj.visible = false;
      hidden.push(obj);
    }
    try {
      super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
    } finally {
      for (let i = 0; i < hidden.length; i++) {
        hidden[i].visible = true;
      }
      hidden.length = 0;
    }
  }
}

const CinematicFinishShader = {
  name: 'UmbraCinematicFinish',
  uniforms: {
    tDiffuse: { value: null },
    toneMappingExposure: { value: 1.0 },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uTime: { value: 0.0 },
    uLightningLift: { value: 0.0 },
    uVignetteStrength: { value: 0.34 },
    uGrainStrength: { value: 0.022 },
    uHalationStrength: { value: 0.22 },
    uSharpenStrength: { value: 0.12 },
  },
  vertexShader: /* glsl */ `
    precision highp float;
    uniform mat4 modelViewMatrix;
    uniform mat4 projectionMatrix;
    attribute vec3 position;
    attribute vec2 uv;
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;
    uniform sampler2D tDiffuse;
    uniform vec2 uResolution;
    uniform float uTime;
    uniform float uLightningLift;
    uniform float uVignetteStrength;
    uniform float uGrainStrength;
    uniform float uHalationStrength;
    uniform float uSharpenStrength;
    #include <tonemapping_pars_fragment>
    #include <colorspace_pars_fragment>
    varying vec2 vUv;

    float filmHash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    vec3 halationTap(vec2 uv) {
      vec3 c = max(texture2D(tDiffuse, uv).rgb, vec3(0.0));
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      float mask = smoothstep(1.02, 2.25, l);
      return c * mask;
    }

    void main() {
      vec2 texelStep = 1.0 / max(uResolution, vec2(2.0));
      vec4 texel = texture2D(tDiffuse, vUv);
      vec3 col = max(texel.rgb, vec3(0.0));

      // Gentle optical micro-sharpen countering AO/bloom softness on brick mortar & bark grain
      if (uSharpenStrength > 0.005) {
        vec3 n = max(texture2D(tDiffuse, vUv + vec2(0.0, texelStep.y)).rgb, vec3(0.0));
        vec3 s = max(texture2D(tDiffuse, vUv - vec2(0.0, texelStep.y)).rgb, vec3(0.0));
        vec3 e = max(texture2D(tDiffuse, vUv + vec2(texelStep.x, 0.0)).rgb, vec3(0.0));
        vec3 w = max(texture2D(tDiffuse, vUv - vec2(texelStep.x, 0.0)).rgb, vec3(0.0));
        vec3 blur = (n + s + e + w) * 0.25;
        vec3 detail = clamp(col - blur, vec3(-0.22), vec3(0.22));
        col = max(col + detail * uSharpenStrength, vec3(0.0));
      }

      // Authentic celluloid warm halation bleed strictly around intense HDR flames, flares & lanterns
      if (uHalationStrength > 0.005) {
        vec2 hr = texelStep * 4.5;
        vec3 hSum =
          halationTap(vUv + vec2( hr.x,  hr.y)) +
          halationTap(vUv + vec2(-hr.x,  hr.y)) +
          halationTap(vUv + vec2( hr.x, -hr.y)) +
          halationTap(vUv + vec2(-hr.x, -hr.y));
        col += (hSum * 0.25) * vec3(1.0, 0.34, 0.14) * uHalationStrength;
      }

      // Delicate filmic split-toning in linear HDR: cool slate-blue shadows, warm amber highlights
      float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      float shadowMask = 1.0 - smoothstep(0.02, 0.28, lum);
      float highlightMask = smoothstep(0.55, 1.85, lum);
      col *= mix(vec3(1.0), vec3(0.95, 0.985, 1.06), shadowMask * 0.35);
      col *= mix(vec3(1.0), vec3(1.045, 1.01, 0.96), highlightMask * 0.26);

      // Subtle atmospheric lift during lightning strikes (never blows out highlights)
      col += vec3(0.012, 0.018, 0.032) * clamp(uLightningLift, 0.0, 1.0);

      // Soft optical lens vignette framing the forest horizon without darkening gameplay readability
      vec2 centered = vUv - 0.5;
      float distSq = dot(centered * vec2(1.08, 0.96), centered * vec2(1.08, 0.96));
      float vig = 1.0 - smoothstep(0.18, 0.76, distSq) * uVignetteStrength;
      col *= vig;

      // Ultra-fine animated analog grain (stronger subtly in deep shadows, near-zero on bright sky)
      float g = filmHash(gl_FragCoord.xy + fract(uTime * 13.37) * 197.0) - 0.5;
      float gMask = mix(1.0, 0.35, smoothstep(0.08, 0.65, lum));
      col += g * uGrainStrength * gMask * (0.04 + lum * 0.14);

      gl_FragColor = vec4(max(col, vec3(0.0)), texel.a);
      #ifdef LINEAR_TONE_MAPPING
        gl_FragColor.rgb = LinearToneMapping(gl_FragColor.rgb);
      #elif defined(REINHARD_TONE_MAPPING)
        gl_FragColor.rgb = ReinhardToneMapping(gl_FragColor.rgb);
      #elif defined(CINEON_TONE_MAPPING)
        gl_FragColor.rgb = CineonToneMapping(gl_FragColor.rgb);
      #elif defined(ACES_FILMIC_TONE_MAPPING)
        gl_FragColor.rgb = ACESFilmicToneMapping(gl_FragColor.rgb);
      #elif defined(AGX_TONE_MAPPING)
        gl_FragColor.rgb = AgXToneMapping(gl_FragColor.rgb);
      #elif defined(NEUTRAL_TONE_MAPPING)
        gl_FragColor.rgb = NeutralToneMapping(gl_FragColor.rgb);
      #elif defined(CUSTOM_TONE_MAPPING)
        gl_FragColor.rgb = CustomToneMapping(gl_FragColor.rgb);
      #endif
      #ifdef SRGB_TRANSFER
        gl_FragColor = sRGBTransferOETF(gl_FragColor);
      #endif
    }
  `,
};

export class UmbraPostPipeline {
  public readonly composer: EffectComposer;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly renderTarget: THREE.WebGLRenderTarget;
  private readonly gtaoPass: OpaqueOnlyGTAOPass;
  private readonly bloomPass: UnrealBloomPass;
  private readonly finishPass: ShaderPass;
  private readonly smaaPass: SMAAPass;
  private _outputColorSpace: string | null = null;
  private _toneMapping: THREE.ToneMapping | null = null;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    width: number,
    height: number,
    highQuality: boolean
  ) {
    this.renderer = renderer;
    const w = Math.max(2, width);
    const h = Math.max(2, height);
    const pr = renderer.getPixelRatio();

    // Perceptual SMAAPass already smooths edges across the full frame, avoiding a heavy HalfFloat MSAA resolve
    this.renderTarget = new THREE.WebGLRenderTarget(
      Math.max(2, Math.floor(w * pr)),
      Math.max(2, Math.floor(h * pr)),
      {
        type: THREE.HalfFloatType,
        samples: 0,
      }
    );

    this.composer = new EffectComposer(renderer, this.renderTarget);
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);

    const renderPass = new RenderPass(scene, camera);
    this.composer.addPass(renderPass);

    // Subtle opaque-only contact ambient occlusion grounding trunks, boulders, gate plinths, bridges & boots
    const aoW = Math.max(2, Math.floor(w * 0.5));
    const aoH = Math.max(2, Math.floor(h * 0.5));
    this.gtaoPass = new OpaqueOnlyGTAOPass(scene, camera, aoW, aoH);
    this.gtaoPass.output = GTAOPass.OUTPUT.Default;
    this.gtaoPass.blendIntensity = highQuality ? 0.68 : 0.52;
    this.gtaoPass.updateGtaoMaterial({
      radius: 0.62,
      distanceExponent: 1.5,
      thickness: 1.2,
      scale: 1.0,
      samples: highQuality ? 10 : 8,
      distanceFallOff: 1.0,
    });
    this.gtaoPass.updatePdMaterial({
      lumaPhi: 10.0,
      depthPhi: 2.0,
      normalPhi: 3.0,
      radius: 4.0,
      radiusExponent: 1.0,
      rings: highQuality ? 2.0 : 1.0,
      samples: highQuality ? 8 : 6,
    });
    this.composer.addPass(this.gtaoPass);

    // Half-resolution selective HDR bloom: only true emissives (lantern flames, flares, beacons, moon/sun) glow!
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(2, Math.floor(w * 0.5)), Math.max(2, Math.floor(h * 0.5))),
      highQuality ? 0.26 : 0.2,
      0.48,
      1.12
    );
    this.composer.addPass(this.bloomPass);

    const finishMat = new THREE.RawShaderMaterial({
      name: CinematicFinishShader.name,
      uniforms: THREE.UniformsUtils.clone(CinematicFinishShader.uniforms),
      vertexShader: CinematicFinishShader.vertexShader,
      fragmentShader: CinematicFinishShader.fragmentShader,
    });
    this.finishPass = new ShaderPass(finishMat);
    this.finishPass.uniforms.uResolution.value.set(Math.max(2, Math.floor(w * pr)), Math.max(2, Math.floor(h * pr)));
    this.finishPass.uniforms.uSharpenStrength.value = highQuality ? 0.12 : 0.0;
    this.syncFinishOutputDefines();
    this.composer.addPass(this.finishPass);

    // Perceptual-space SMAA anti-aliasing smoothing iron-gate railings, rain streaks & foliage cutouts
    this.smaaPass = new SMAAPass();
    this.smaaPass.setSize(Math.max(2, Math.floor(w * pr)), Math.max(2, Math.floor(h * pr)));
    this.composer.addPass(this.smaaPass);
  }

  private syncFinishOutputDefines(): void {
    const mat = this.finishPass.material as THREE.ShaderMaterial;
    this.finishPass.uniforms.toneMappingExposure.value = this.renderer.toneMappingExposure;
    if (this._outputColorSpace === this.renderer.outputColorSpace && this._toneMapping === this.renderer.toneMapping) {
      return;
    }
    this._outputColorSpace = this.renderer.outputColorSpace;
    this._toneMapping = this.renderer.toneMapping;
    const defines: Record<string, string> = {};
    if (THREE.ColorManagement.getTransfer(this.renderer.outputColorSpace as THREE.ColorSpace) === THREE.SRGBTransfer) {
      defines.SRGB_TRANSFER = '';
    }
    if (this._toneMapping === THREE.LinearToneMapping) defines.LINEAR_TONE_MAPPING = '';
    else if (this._toneMapping === THREE.ReinhardToneMapping) defines.REINHARD_TONE_MAPPING = '';
    else if (this._toneMapping === THREE.CineonToneMapping) defines.CINEON_TONE_MAPPING = '';
    else if (this._toneMapping === THREE.ACESFilmicToneMapping) defines.ACES_FILMIC_TONE_MAPPING = '';
    else if (this._toneMapping === THREE.AgXToneMapping) defines.AGX_TONE_MAPPING = '';
    else if (this._toneMapping === THREE.NeutralToneMapping) defines.NEUTRAL_TONE_MAPPING = '';
    else if (this._toneMapping === THREE.CustomToneMapping) defines.CUSTOM_TONE_MAPPING = '';
    mat.defines = defines;
    mat.needsUpdate = true;
  }

  public invalidateAOCache(): void {
    this.gtaoPass.invalidateCache();
  }

  public update(time: number, lightningFlash: number): void {
    this.finishPass.uniforms.uTime.value = time;
    this.finishPass.uniforms.uLightningLift.value = lightningFlash;
  }

  public setSize(width: number, height: number, pixelRatio: number): void {
    const w = Math.max(2, width);
    const h = Math.max(2, height);
    const pw = Math.max(2, Math.floor(w * pixelRatio));
    const ph = Math.max(2, Math.floor(h * pixelRatio));
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(w, h);
    this.gtaoPass.setSize(Math.max(2, Math.floor(w * 0.5)), Math.max(2, Math.floor(h * 0.5)));
    this.bloomPass.resolution.set(Math.max(2, Math.floor(w * 0.5)), Math.max(2, Math.floor(h * 0.5)));
    this.finishPass.uniforms.uResolution.value.set(pw, ph);
    this.smaaPass.setSize(pw, ph);
  }

  public setQuality(highQuality: boolean): void {
    this.bloomPass.strength = highQuality ? 0.26 : 0.2;
    this.gtaoPass.blendIntensity = highQuality ? 0.68 : 0.52;
    this.gtaoPass.updateGtaoMaterial({ samples: highQuality ? 10 : 8 });
    this.gtaoPass.updatePdMaterial({ rings: highQuality ? 2.0 : 1.0, samples: highQuality ? 8 : 6 });
    this.finishPass.uniforms.uSharpenStrength.value = highQuality ? 0.12 : 0.0;
    this.finishPass.uniforms.uHalationStrength.value = highQuality ? 0.22 : 0.14;
  }

  public render(): void {
    this.syncFinishOutputDefines();
    this.composer.render();
  }

  public dispose(): void {
    // Stock GTAOPass.dispose() omits gtaoMaterial & blendMaterial in r187
    this.gtaoPass.gtaoMaterial?.dispose();
    this.gtaoPass.blendMaterial?.dispose();
    this.gtaoPass.dispose();
    this.bloomPass.dispose();
    this.smaaPass.dispose();
    this.finishPass.material.dispose();
    this.renderTarget.dispose();
    this.composer.dispose();
  }
}
