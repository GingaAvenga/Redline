// Lightweight procedural world-space shaders for trackside shell grass, ragged skirts,
// asphalt/runoff wear, modular concrete barriers, ridged kerbs, and faceted distant hills.
import * as THREE from 'three';
import { getSurfaceProfile } from './tracks.js';

export const GRASS_SHELL_LAYERS = 6; // 6 stacked shell layers above base layer on near-track verges (7 meshes total)
export const GRASS_SHELL_HEIGHT_M = 0.22; // ~22cm tall shaggy turf

// Shared fast 2D world-space hash, value noise, and 2-octave fBm (zero texture memory, zero UV tiling).
const WORLD_NOISE_GLSL = /* glsl */ `
float rlHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float rlNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(rlHash21(i), rlHash21(i + vec2(1.0, 0.0)), u.x),
    mix(rlHash21(i + vec2(0.0, 1.0)), rlHash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
float rlFbm2(vec2 p) {
  float a = rlNoise2(p) * 0.65;
  float b = rlNoise2(p * 2.13 + vec2(17.1, 31.7)) * 0.35;
  return a + b;
}
`;

const SURFACE_SAMPLE_GLSL = /* glsl */ `
vec4 rlSampleSurface(vec2 sd) {
  if (uSurfaceActive < 0.5 || sd.y < 0.0 || sd.y > 1.0) return vec4(0.0);
  return texture2D(uSurfaceMap, sd);
}
float rlSurfaceHeight(vec4 s) {
  return s.g * uSurfaceBermM - s.r * uSurfaceDepthM;
}
`;

const GRASS_MASK_SAMPLE_GLSL = /* glsl */ `
float rlSampleGrassMask(vec2 meterPos) {
  if (uGrassMaskInvSpan.x <= 0.0 || uGrassMaskInvSpan.y <= 0.0) return 1.0;
  vec2 muv = meterPos * uGrassMaskInvSpan + 0.5;
  if (muv.x < 0.0 || muv.x > 1.0 || muv.y < 0.0 || muv.y > 1.0) return 1.0;
  return texture2D(uGrassMask, muv).r;
}
`;

export function applySurfaceProfileUniforms(uniforms, profileOrName) {
  if (!uniforms) return null;
  const prof = (profileOrName && typeof profileOrName === 'object' && profileOrName.maxDepthM !== undefined)
    ? profileOrName
    : getSurfaceProfile(profileOrName);
  if (uniforms.uSurfaceDepthM) uniforms.uSurfaceDepthM.value = prof.maxDepthM;
  if (uniforms.uSurfaceBermM) uniforms.uSurfaceBermM.value = prof.maxBermM;
  if (uniforms.uSurfaceTroughCol) uniforms.uSurfaceTroughCol.value.set(prof.troughColor[0], prof.troughColor[1], prof.troughColor[2]);
  if (uniforms.uSurfaceBermCol) uniforms.uSurfaceBermCol.value.set(prof.bermColor[0], prof.bermColor[1], prof.bermColor[2]);
  if (uniforms.uSurfaceRoughness) uniforms.uSurfaceRoughness.value.set(prof.troughRoughness, prof.bermRoughness);
  uniforms._surfaceProfile = prof.id || 'grass';
  return prof;
}

export function createGrassSharedUniforms(scale, profileName = 'grass') {
  const safeScale = Math.max(1e-4, scale || 1);
  const prof = getSurfaceProfile(profileName);
  const emptySurfaceTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
  emptySurfaceTex.magFilter = THREE.LinearFilter;
  emptySurfaceTex.minFilter = THREE.LinearFilter;
  emptySurfaceTex.wrapS = THREE.ClampToEdgeWrapping;
  emptySurfaceTex.wrapT = THREE.ClampToEdgeWrapping;
  emptySurfaceTex.unpackAlignment = 1;
  emptySurfaceTex.flipY = false;
  emptySurfaceTex.needsUpdate = true;

  const maskFmt = THREE.RedFormat ?? THREE.RGBAFormat;
  const emptyMaskData = maskFmt === THREE.RedFormat ? new Uint8Array([255]) : new Uint8Array([255, 255, 255, 255]);
  const emptyMaskTex = new THREE.DataTexture(emptyMaskData, 1, 1, maskFmt);
  emptyMaskTex.magFilter = THREE.LinearFilter;
  emptyMaskTex.minFilter = THREE.LinearFilter;
  emptyMaskTex.wrapS = THREE.ClampToEdgeWrapping;
  emptyMaskTex.wrapT = THREE.ClampToEdgeWrapping;
  emptyMaskTex.unpackAlignment = 1;
  emptyMaskTex.flipY = false;
  emptyMaskTex.needsUpdate = true;

  return {
    uTime: { value: 0 },
    uScale: { value: safeScale },
    uInvScale: { value: 1 / safeScale },
    // xy = ortho focus XZ, z = 1 if ortho (iso/top) else 0 (ground persp), w = ortho effective distance in meters
    uGrassCam: { value: new THREE.Vector4(0, 0, 0, 0) },
    uSurfaceMap: { value: emptySurfaceTex },
    uSurfaceTexelSize: { value: new THREE.Vector2(0, 0) },
    uSurfaceWorldSize: { value: new THREE.Vector2(1, 1) },
    uSurfaceActive: { value: 0.0 },
    uSurfaceDepthM: { value: prof.maxDepthM },
    uSurfaceBermM: { value: prof.maxBermM },
    uSurfaceTroughCol: { value: new THREE.Vector3(prof.troughColor[0], prof.troughColor[1], prof.troughColor[2]) },
    uSurfaceBermCol: { value: new THREE.Vector3(prof.bermColor[0], prof.bermColor[1], prof.bermColor[2]) },
    uSurfaceRoughness: { value: new THREE.Vector2(prof.troughRoughness, prof.bermRoughness) },
    uGrassMask: { value: emptyMaskTex },
    uGrassMaskInvSpan: { value: new THREE.Vector2(0, 0) },
    _emptySurfaceTex: emptySurfaceTex,
    _surfaceTex: null,
    _surfaceDataRef: null,
    _surfaceVer: -1,
    _surfaceIsLoop: true,
    _surfaceProfile: prof.id,
    _emptyMaskTex: emptyMaskTex,
    _maskTex: null,
    _shellMeshes: [],
    dispose() {
      emptySurfaceTex.dispose();
      emptyMaskTex.dispose();
      if (this._surfaceTex) {
        this._surfaceTex.dispose();
        this._surfaceTex = null;
      }
      if (this._maskTex) {
        this._maskTex.dispose();
        this._maskTex = null;
      }
      this._surfaceDataRef = null;
      this._surfaceVer = -1;
    },
  };
}

export function setGrassMask(uniforms, maskData, size, spanX, spanY) {
  if (!uniforms || !uniforms.uGrassMask || !uniforms.uGrassMaskInvSpan) return false;
  if (!maskData || !size || !spanX || !spanY) {
    uniforms.uGrassMaskInvSpan.value.set(0, 0);
    uniforms.uGrassMask.value = uniforms._emptyMaskTex;
    return false;
  }
  const maskFmt = THREE.RedFormat ?? THREE.RGBAFormat;
  let uploadData = maskData;
  if (maskFmt !== THREE.RedFormat && maskData.length === size * size) {
    uploadData = new Uint8Array(size * size * 4);
    for (let i = 0; i < maskData.length; i++) {
      const v = maskData[i];
      uploadData[i * 4] = v;
      uploadData[i * 4 + 1] = v;
      uploadData[i * 4 + 2] = v;
      uploadData[i * 4 + 3] = 255;
    }
  }
  if (uniforms._maskTex) uniforms._maskTex.dispose();
  const tex = new THREE.DataTexture(uploadData, size, size, maskFmt);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.unpackAlignment = 1;
  tex.flipY = false;
  tex.needsUpdate = true;
  uniforms._maskTex = tex;
  uniforms.uGrassMask.value = tex;
  uniforms.uGrassMaskInvSpan.value.set(1 / spanX, 1 / spanY);
  return true;
}

export function syncSurfaceDeformUniforms(uniforms, surfaceDeform) {
  if (!uniforms || !uniforms.uSurfaceMap || !uniforms.uSurfaceTexelSize || !uniforms.uSurfaceActive) return false;
  if (!surfaceDeform || !surfaceDeform.data) {
    if (uniforms.uSurfaceActive.value !== 0) {
      uniforms.uSurfaceActive.value = 0;
      uniforms.uSurfaceTexelSize.value.set(0, 0);
      if (uniforms.uSurfaceWorldSize) uniforms.uSurfaceWorldSize.value.set(1, 1);
      uniforms.uSurfaceMap.value = uniforms._emptySurfaceTex;
      uniforms._surfaceDataRef = null;
      uniforms._surfaceVer = -1;
    }
    return false;
  }
  const w = surfaceDeform.width;
  const h = surfaceDeform.height;
  const wantWrapS = surfaceDeform.isLoop ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  if (surfaceDeform.profile && uniforms._surfaceProfile !== surfaceDeform.profile) {
    applySurfaceProfileUniforms(uniforms, surfaceDeform.profile);
  }
  uniforms.uSurfaceActive.value = 1.0;
  uniforms.uSurfaceTexelSize.value.set(1 / Math.max(1, w), 1 / Math.max(1, h));
  if (uniforms.uSurfaceWorldSize) {
    const worldS = Math.max(1, Number.isFinite(surfaceDeform.L) ? surfaceDeform.L : w * 0.5);
    const worldD = Math.max(1, Number.isFinite(surfaceDeform.dMax) ? surfaceDeform.dMax * 2 : h * 0.25);
    uniforms.uSurfaceWorldSize.value.set(worldS, worldD);
  }

  const curW = uniforms._surfaceTex ? (uniforms._surfaceTex.width ?? uniforms._surfaceTex.image?.width) : 0;
  const curH = uniforms._surfaceTex ? (uniforms._surfaceTex.height ?? uniforms._surfaceTex.image?.height) : 0;
  if (!uniforms._surfaceTex || curW !== w || curH !== h) {
    if (uniforms._surfaceTex) uniforms._surfaceTex.dispose();
    const tex = new THREE.DataTexture(surfaceDeform.data, w, h, THREE.RGBAFormat);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = wantWrapS;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.unpackAlignment = 1;
    tex.flipY = false;
    tex.needsUpdate = true;
    uniforms._surfaceTex = tex;
    uniforms.uSurfaceMap.value = tex;
    uniforms._surfaceDataRef = surfaceDeform.data;
    uniforms._surfaceVer = surfaceDeform.ver;
    uniforms._surfaceIsLoop = !!surfaceDeform.isLoop;
    return true;
  }
  if (uniforms._surfaceTex.wrapS !== wantWrapS) {
    uniforms._surfaceTex.wrapS = wantWrapS;
    uniforms._surfaceTex.needsUpdate = true;
    uniforms._surfaceIsLoop = !!surfaceDeform.isLoop;
  }
  if (uniforms._surfaceDataRef !== surfaceDeform.data) {
    if (uniforms._surfaceTex.image) uniforms._surfaceTex.image.data = surfaceDeform.data;
    else uniforms._surfaceTex.data = surfaceDeform.data;
    uniforms._surfaceDataRef = surfaceDeform.data;
    uniforms._surfaceTex.needsUpdate = true;
    uniforms._surfaceVer = surfaceDeform.ver;
    return true;
  }
  if (uniforms._surfaceVer !== surfaceDeform.ver) {
    uniforms._surfaceTex.needsUpdate = true;
    uniforms._surfaceVer = surfaceDeform.ver;
    return true;
  }
  return false;
}

export function updateGrassSharedUniforms(uniforms, timeSec, camInfo, scale, surfaceDeform) {
  if (!uniforms) return;
  uniforms.uTime.value = Number.isFinite(timeSec) ? timeSec : 0;
  if (surfaceDeform !== undefined) syncSurfaceDeformUniforms(uniforms, surfaceDeform);
  if (!camInfo) return;
  const invScale = 1 / Math.max(1e-4, scale || uniforms.uScale.value || 1);
  let shellsVisible = true;
  if (camInfo.mode === 'ground') {
    uniforms.uGrassCam.value.set(0, 0, 0, 0);
  } else {
    // Orthographic camera: keep upper shells active across all iso zoom levels and tilt angles;
    // hide stacked shells only in flat 2D top-down mode.
    const effDistM = (camInfo.halfH || 0) * 1.15 * invScale;
    uniforms.uGrassCam.value.set(camInfo.targetX || 0, camInfo.targetZ || 0, 1, effDistM);
    shellsVisible = camInfo.mode !== 'top';
  }
  const shells = uniforms._shellMeshes;
  if (shells) {
    for (let i = 0; i < shells.length; i++) shells[i].visible = shellsVisible;
  }
}

function patchGrassShellMaterial(mat, sharedUniforms, shellHeight, shellTotalH, isBase, useEdgeAttr, useTrackSD = false, useGrassMask = false) {
  const key = `redline-grass-${isBase ? 'base' : 'shell'}${useEdgeAttr ? '-edge' : ''}${useTrackSD ? '-sd' : ''}${useGrassMask ? '-mask' : ''}-v2`;
  mat.customProgramCacheKey = () => key;
  mat.onBeforeCompile = shader => {
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uScale = sharedUniforms.uScale;
    shader.uniforms.uInvScale = sharedUniforms.uInvScale;
    shader.uniforms.uGrassCam = sharedUniforms.uGrassCam;
    shader.uniforms.uSurfaceMap = sharedUniforms.uSurfaceMap;
    shader.uniforms.uSurfaceTexelSize = sharedUniforms.uSurfaceTexelSize;
    shader.uniforms.uSurfaceWorldSize = sharedUniforms.uSurfaceWorldSize;
    shader.uniforms.uSurfaceActive = sharedUniforms.uSurfaceActive;
    shader.uniforms.uSurfaceDepthM = sharedUniforms.uSurfaceDepthM;
    shader.uniforms.uSurfaceBermM = sharedUniforms.uSurfaceBermM;
    shader.uniforms.uSurfaceTroughCol = sharedUniforms.uSurfaceTroughCol;
    shader.uniforms.uSurfaceBermCol = sharedUniforms.uSurfaceBermCol;
    shader.uniforms.uSurfaceRoughness = sharedUniforms.uSurfaceRoughness;
    shader.uniforms.uGrassMask = sharedUniforms.uGrassMask;
    shader.uniforms.uGrassMaskInvSpan = sharedUniforms.uGrassMaskInvSpan;
    shader.uniforms.uShellHeight = { value: shellHeight };
    shader.uniforms.uShellTotalH = { value: shellTotalH };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform float uScale;
        uniform float uInvScale;
        uniform sampler2D uSurfaceMap;
        uniform vec2 uSurfaceTexelSize;
        uniform float uSurfaceActive;
        uniform float uSurfaceDepthM;
        uniform float uSurfaceBermM;
        uniform sampler2D uGrassMask;
        uniform vec2 uGrassMaskInvSpan;
        uniform float uShellHeight;
        uniform float uShellTotalH;
        ${useEdgeAttr ? 'attribute float aEdgeTaper;' : ''}
        ${useTrackSD ? 'attribute vec2 aTrackSD;\n        varying vec2 vTrackSD;' : ''}
        varying vec3 vGrassWorldPos;
        varying float vGrassEdgeTaper;
        ${WORLD_NOISE_GLSL}
        ${SURFACE_SAMPLE_GLSL}
        ${GRASS_MASK_SAMPLE_GLSL}`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec3 grassWp0 = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vec2 grassMeter0 = grassWp0.xz * uInvScale;
        float gEdge = ${useEdgeAttr ? 'clamp(aEdgeTaper, 0.0, 1.0)' : '1.0'};
        ${useTrackSD ? `
        vTrackSD = aTrackSD;
        vec4 gSurfV = rlSampleSurface(aTrackSD);
        float gDispY = rlSurfaceHeight(gSurfV) * uScale * gEdge;
        transformed.y += gDispY;
        ` : ''}
        float gMacroV = rlFbm2(grassMeter0 * 0.14);
        float gHeightVar = mix(0.84, 1.24, gMacroV);
        ${isBase ? '' : `
        float gMaskV = ${useGrassMask ? 'rlSampleGrassMask(grassMeter0)' : '1.0'};
        float gDeformScale = 1.0;
        ${useTrackSD ? `
        float gTearV = max(gSurfV.r, gSurfV.b);
        gDeformScale = clamp(1.0 - smoothstep(0.16, 0.50, gTearV), 0.0, 1.0);
        ` : ''}
        float gLiftMask = gEdge * gMaskV * gDeformScale;
        float gLift = uShellHeight * uShellTotalH * gHeightVar * gLiftMask;
        transformed.y += gLift;
        float gSway = sin(uTime + grassMeter0.x * 0.5 + grassMeter0.y * 0.22) * uShellHeight * uShellHeight * 0.032 * uScale * gLiftMask;
        transformed.x += gSway;
        transformed.z += gSway * 0.6;
        `}
        vGrassWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vGrassEdgeTaper = gEdge;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uInvScale;
        uniform vec4 uGrassCam;
        uniform sampler2D uSurfaceMap;
        uniform vec2 uSurfaceTexelSize;
        uniform vec2 uSurfaceWorldSize;
        uniform float uSurfaceActive;
        uniform float uSurfaceDepthM;
        uniform float uSurfaceBermM;
        uniform vec3 uSurfaceTroughCol;
        uniform vec3 uSurfaceBermCol;
        uniform vec2 uSurfaceRoughness;
        uniform sampler2D uGrassMask;
        uniform vec2 uGrassMaskInvSpan;
        uniform float uShellHeight;
        varying vec3 vGrassWorldPos;
        varying float vGrassEdgeTaper;
        ${useTrackSD ? 'varying vec2 vTrackSD;' : ''}
        ${WORLD_NOISE_GLSL}
        ${SURFACE_SAMPLE_GLSL}
        ${GRASS_MASK_SAMPLE_GLSL}`
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `vec2 gMeter = vGrassWorldPos.xz * uInvScale;
        float gDistW = uGrassCam.z > 0.5 ? 0.0 : distance(cameraPosition, vGrassWorldPos);
        float gDistFade = 1.0 - smoothstep(1000.0, 1800.0, gDistW);
        ${useTrackSD ? 'vec4 gSurf = rlSampleSurface(vTrackSD);' : 'vec4 gSurf = vec4(0.0);'}
        float gTearDrive = max(gSurf.r, gSurf.b);
        float gMaskF = ${useGrassMask ? 'rlSampleGrassMask(gMeter)' : '1.0'};
        float gEdgeF = vGrassEdgeTaper * gMaskF;
        ${isBase ? '' : `
        float gTearN = rlFbm2(gMeter * 2.8 + vec2(4.1, 9.7)) * 0.65 + rlNoise2(gMeter * 10.5 + vec2(17.3, 6.2)) * 0.35;
        if (gDistFade < 0.02 || gEdgeF < 0.04 || gTearDrive > (0.28 + (gTearN - 0.5) * 0.28)) discard;
        `}
        float gMacro = rlFbm2(gMeter * 0.14);
        float gClump = rlFbm2(gMeter * 0.85 + vec2(5.2, 11.8));
        ${isBase ? '' : `
        // Non-repeating 3-octave incommensurate-angle domain-warped blade density with fwidth anti-aliasing
        float gAa = length(fwidth(gMeter));
        float gWFine = 1.0 - smoothstep(0.03, 0.14, gAa);
        float gWMid = 1.0 - smoothstep(0.08, 0.32, gAa);
        float gWCoarse = 1.0 - smoothstep(0.22, 0.75, gAa);
        float gWClump = 1.0 - smoothstep(0.50, 1.80, gAa);
        gClump = mix(0.5, gClump, gWClump);
        vec2 gWarp = vec2(
          rlNoise2(gMeter * 1.15 + vec2(3.1, 7.4)) + 0.45 * rlNoise2(gMeter * 2.90 + vec2(11.2, 5.8)),
          rlNoise2(gMeter * 1.15 + vec2(19.7, 11.2)) + 0.45 * rlNoise2(gMeter * 2.90 + vec2(27.4, 15.3))
        ) - 0.725;
        vec2 gPos = gMeter + gWarp * 0.24 - gWarp * (0.045 * uShellHeight * uShellHeight);
        vec2 gO1 = mat2(0.9205, -0.3907, 0.3907, 0.9205) * (gPos * 4.3);
        vec2 gO2 = mat2(0.0523, -0.9986, 0.9986, 0.0523) * (gPos * 9.1) + vec2(13.7, 29.3);
        vec2 gO3 = mat2(-0.8572, -0.5150, 0.5150, -0.8572) * (gPos * 17.7) + vec2(41.2, 17.9);
        float gN1 = mix(0.55, rlNoise2(gO1), gWCoarse);
        float gN2 = mix(0.55, rlNoise2(gO2), gWMid);
        float gN3 = mix(0.55, rlNoise2(gO3), gWFine);
        float gTuft = smoothstep(0.10, 0.88, gN1 * 0.45 + gN2 * 0.35 + gN3 * 0.20);
        float gWearH = clamp(1.0 - smoothstep(0.16, 0.46, gTearDrive + (gTearN - 0.5) * 0.22), 0.0, 1.0);
        float gLocalHeight = clamp(mix(0.88, 1.24, gMacro * 0.55 + gClump * 0.45) * gEdgeF * gDistFade * gWearH, 0.001, 1.32);
        float gThresh = (pow(uShellHeight, 0.85) * 0.86) / gLocalHeight;
        if (gTuft < gThresh) discard;
        `}
        #include <clipping_planes_fragment>`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // Macro sun-baked yellow-green vs cooler dark green shift + fake shell AO
        vec3 gWarm = vec3(1.13, 1.07, 0.80);
        vec3 gCool = vec3(0.84, 0.94, 0.86);
        diffuseColor.rgb *= mix(gCool, gWarm, gMacro);
        float gAo = ${isBase
          ? (useEdgeAttr ? 'mix(mix(0.92, 0.44, gDistFade * vGrassEdgeTaper), 1.0, smoothstep(0.14, 0.48, max(gTearDrive, gSurf.g)))' : '0.92')
          : 'mix(0.92, mix(0.40, 1.12, pow(uShellHeight, 0.82)), gDistFade)'};
        diffuseColor.rgb *= gAo;
        ${isBase && useTrackSD ? `
        // Rich damp brown earth modulated by isotropic world-space fBm (deep wet trough -> subtle disturbed soil lip)
        float gMudDrive = max(gTearDrive, gSurf.g * 0.35);
        float gMudEdgeN = rlFbm2(gMeter * 2.8 + vec2(4.1, 9.7)) * 0.65 + rlNoise2(gMeter * 10.5 + vec2(17.3, 6.2)) * 0.35;
        float gMudNoiseAmp = smoothstep(0.015, 0.14, gMudDrive);
        float gMudMix = smoothstep(0.18, 0.44, gMudDrive + (gMudEdgeN - 0.5) * 0.36 * gMudNoiseAmp);
        float gDeepWet = smoothstep(0.42, 0.92, gSurf.r);
        if (gMudMix > 0.005) {
          float gDirtClump = rlFbm2(gMeter * 4.2 + vec2(2.3, 7.1));
          float gDirtGrain = rlNoise2(gMeter * 18.0 + vec2(13.7, 4.9));
          float gDirtTex = mix(0.82, 1.18, gDirtClump * 0.60 + gDirtGrain * 0.40);
          float gBermFrac = clamp(gSurf.g / max(0.05, gSurf.r + gSurf.g), 0.0, 1.0);
          vec3 gTroughCol = uSurfaceTroughCol;
          vec3 gBermCol = uSurfaceBermCol;
          vec3 gMudCol = mix(gTroughCol, gBermCol, gBermFrac) * mix(1.0, 0.68, gDeepWet) * gDirtTex;
          diffuseColor.rgb = mix(diffuseColor.rgb, gMudCol, gMudMix);
        }
        ` : !isBase ? `
        vec3 gTipTint = mix(vec3(1.0), mix(vec3(0.88, 0.94, 0.80), vec3(1.15, 1.11, 0.74), pow(uShellHeight, 1.25)), gDistFade);
        diffuseColor.rgb *= gTipTint * mix(1.0, mix(0.92, 1.08, gClump), gDistFade);
        ` : ''}`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float gBaseRough = mix(0.93, 0.98, gMacro);
        ${isBase && useTrackSD ? `
        float gTroughRough = mix(uSurfaceRoughness.x, max(0.20, uSurfaceRoughness.x - 0.14), gDeepWet);
        float gSoilRough = mix(gTroughRough, uSurfaceRoughness.y, clamp(gSurf.g / max(0.05, gSurf.r + gSurf.g), 0.0, 1.0));
        roughnessFactor = mix(gBaseRough, gSoilRough, gMudMix);
        ` : `
        roughnessFactor = gBaseRough;
        `}`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        ${isBase && useTrackSD ? `
        if (uSurfaceActive > 0.5 && max(gSurf.r, gSurf.g) > 0.02 && vTrackSD.y >= 0.0 && vTrackSD.y <= 1.0) {
          vec2 texelM = uSurfaceTexelSize * uSurfaceWorldSize;
          float stepU_m = max(texelM.x, 1e-3);
          float stepV_m = max(texelM.y, min(texelM.x * 0.75, texelM.y * 2.0));
          float du = stepU_m / max(uSurfaceWorldSize.x, 1e-3);
          float dv = stepV_m / max(uSurfaceWorldSize.y, 1e-3);
          float hMM = rlSurfaceHeight(texture2D(uSurfaceMap, vTrackSD + vec2(-du, -dv)));
          float hPM = rlSurfaceHeight(texture2D(uSurfaceMap, vTrackSD + vec2( du, -dv)));
          float hMP = rlSurfaceHeight(texture2D(uSurfaceMap, vTrackSD + vec2(-du,  dv)));
          float hPP = rlSurfaceHeight(texture2D(uSurfaceMap, vTrackSD + vec2( du,  dv)));
          float dhds = ((hPP + hPM) - (hMP + hMM)) / (4.0 * stepU_m);
          float dhdd = ((hPP + hMP) - (hPM + hMM)) / (4.0 * stepV_m);
          vec3 dPdx = dFdx(vGrassWorldPos);
          vec3 dPdy = dFdy(vGrassWorldPos);
          vec2 dUVdx = dFdx(vTrackSD);
          vec2 dUVdy = dFdy(vTrackSD);
          float det = dUVdx.x * dUVdy.y - dUVdx.y * dUVdy.x;
          if (abs(det) > 1e-10) {
            vec3 tU = normalize((dPdx * dUVdy.y - dPdy * dUVdx.y) / det);
            vec3 tV = normalize((-dPdx * dUVdy.x + dPdy * dUVdx.x) / det);
            const float rutRelief = 6.5;
            vec3 rutWorldN = normalize(vec3(0.0, 1.0, 0.0) - tU * (dhds * rutRelief) - tV * (dhdd * rutRelief));
            vec3 rutViewN = normalize((viewMatrix * vec4(rutWorldN, 0.0)).xyz);
            float rutNWeight = smoothstep(0.03, 0.22, max(gSurf.r, gSurf.g * 0.45));
            normal = normalize(mix(normal, rutViewN, rutNWeight));
          }
        }
        ` : ''}`
      );
  };
  return mat;
}

// Single-pass procedural base grass (no upper discard shells) for distant ground plane and background OSM grass.
export function enhanceBaseGrassMaterial(mat, sharedUniforms) {
  mat.transparent = false;
  mat.depthWrite = true;
  mat.roughness = 0.95;
  mat.metalness = 0.0;
  return patchGrassShellMaterial(mat, sharedUniforms, 0.0, 0.0, true, false, false, false);
}

// Create opaque depth-writing base grass mesh plus N stacked shell layers sharing one BufferGeometry.
export function addGrassShellMeshes(group, geometry, baseMat, sharedUniforms, shellTotalH, baseRenderOrder = 2, useEdgeAttr = true, opts = null) {
  if (!geometry || !baseMat) return [];
  const useTrackSD = opts && opts.useTrackSD !== undefined
    ? !!opts.useTrackSD
    : !!(useEdgeAttr && geometry.getAttribute && geometry.getAttribute('aTrackSD'));
  const useGrassMask = !!(opts && opts.useGrassMask);
  const skipBase = !!(opts && opts.skipBase);
  const meshes = [];

  // Stacked shell layers N..1 rendered top-down with depthWrite=true (early-Z cuts lower-shell fill-rate
  // and lets stray border tufts naturally occlude the transparent crumbled asphalt/runoff skirt).
  for (let i = GRASS_SHELL_LAYERS; i >= 1; i--) {
    const hNorm = i / GRASS_SHELL_LAYERS;
    const shellMat = new THREE.MeshStandardMaterial({
      color: baseMat.color ? baseMat.color.clone() : 0xffffff,
      map: baseMat.map || null,
      roughness: 0.95,
      metalness: 0.0,
      transparent: false,
      depthWrite: true,
    });
    patchGrassShellMaterial(shellMat, sharedUniforms, hNorm, shellTotalH, false, useEdgeAttr, useTrackSD, useGrassMask);
    const shellMesh = new THREE.Mesh(geometry, shellMat);
    shellMesh.receiveShadow = true;
    shellMesh.castShadow = false;
    shellMesh.renderOrder = baseRenderOrder + (GRASS_SHELL_LAYERS - i) * 0.025;
    shellMesh.userData.grassLayer = i;
    group.add(shellMesh);
    meshes.push(shellMesh);
    if (sharedUniforms?._shellMeshes) sharedUniforms._shellMeshes.push(shellMesh);
  }

  if (!skipBase) {
    // Layer 0: opaque, depth-writing base layer (uShellHeight = 0.0) fills underneath all blade gaps.
    baseMat.transparent = false;
    baseMat.depthWrite = true;
    baseMat.roughness = 0.95;
    baseMat.metalness = 0.0;
    patchGrassShellMaterial(baseMat, sharedUniforms, 0.0, shellTotalH, true, useEdgeAttr, useTrackSD, useGrassMask);
    const baseMesh = new THREE.Mesh(geometry, baseMat);
    baseMesh.receiveShadow = true;
    baseMesh.castShadow = false;
    baseMesh.renderOrder = baseRenderOrder + GRASS_SHELL_LAYERS * 0.025 + 0.015;
    baseMesh.userData.grassLayer = 0;
    group.add(baseMesh);
    meshes.push(baseMesh);
  }
  return meshes;
}

// Ragged asphalt-to-grass and runoff-to-grass transition skirt with crumbled noise border and dusty ochre verge.
export function createTransitionSkirtMaterial(map, bumpMap, tintHex, scale, opts = null) {
  const safeScale = Math.max(1e-4, scale || 1);
  const invScale = 1 / safeScale;
  const mat = new THREE.MeshStandardMaterial({
    map: map || null,
    bumpMap: bumpMap || null,
    bumpScale: opts?.bumpScale ?? 0.02,
    color: tintHex ?? 0x9aa0a8,
    roughness: 0.95,
    metalness: 0.02,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -0.4,
    polygonOffsetUnits: -1,
  });
  mat.customProgramCacheKey = () => 'redline-skirt-v1';
  mat.onBeforeCompile = shader => {
    shader.uniforms.uInvScale = { value: invScale };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aAlpha;
        varying float vAlpha;
        varying vec3 vSkirtWorldPos;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vAlpha = aAlpha;
        vSkirtWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uInvScale;
        varying float vAlpha;
        varying vec3 vSkirtWorldPos;
        ${WORLD_NOISE_GLSL}`
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `vec2 skMeter = vSkirtWorldPos.xz * uInvScale;
        float skNoise = rlFbm2(skMeter * 2.6) * 0.65 + rlNoise2(skMeter * 10.5 + vec2(4.2, 9.1)) * 0.35;
        float skEdge = smoothstep(0.0, 1.0, vAlpha + (skNoise - 0.5) * 0.6);
        float skAlpha = smoothstep(0.18, 0.72, skEdge);
        if (skAlpha < 0.02) discard;
        #include <clipping_planes_fragment>`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // Dusty brown/ochre dirt and dead-grass verge along the outer crumbled strip
        float dirtMix = smoothstep(0.88, 0.14, vAlpha);
        float dryPatch = rlFbm2(skMeter * 0.55 + vec2(19.4, 3.7));
        vec3 dustyDirt = mix(vec3(0.30, 0.25, 0.17), vec3(0.42, 0.36, 0.22), dryPatch);
        diffuseColor.rgb = mix(diffuseColor.rgb, dustyDirt, dirtMix * (0.62 + 0.28 * skNoise));
        diffuseColor.a *= skAlpha;`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(0.84, 0.97, clamp(smoothstep(0.85, 0.15, vAlpha) * 0.8 + skNoise * 0.25, 0.0, 1.0));`
      );
  };
  return mat;
}

// Evaluate the field at vertices so the cost stays independent of screen resolution.
export function createHeadlights() {
  const beams = new Float32Array(16 * 4), heights = new Float32Array(16);
  const uniforms = {
    uBeams: { value: beams }, uBeamY: { value: heights }, uBeamCount: { value: 0 },
    uBeamScale: { value: 1 }, uLampPower: { value: 0 },
  };
  const vertex = `
    uniform vec4 uBeams[16];
    uniform float uBeamY[16], uBeamScale, uLampPower;
    uniform int uBeamCount;
    varying float vBeam;
    float beamAt(vec3 world, vec3 facing) {
      float sum = 0.0;
      for (int i = 0; i < 16; i++) {
        if (i >= uBeamCount) break;
        vec4 b = uBeams[i];
        vec2 d = (world.xz - b.xy) * uBeamScale;
        float f = dot(d, b.zw);
        if (f <= 0.0 || f >= 46.0) continue;
        float side = abs(dot(d, vec2(-b.w, b.z)));
        float width = 1.45 + f * 0.19;
        float y = abs(world.y - uBeamY[i]) * uBeamScale;
        float falloff = smoothstep(0.0, 3.5, f) * (1.0 - smoothstep(5.0, 46.0, f));
        float incidence = max(0.0, -dot(facing.xz, b.zw)) + max(0.0, facing.y) * 0.42;
        sum += incidence * falloff * (1.0 - smoothstep(width * 0.46, width, side))
          * (1.0 - smoothstep(1.25, 2.2 + f * 0.12, y));
      }
      return min(1.6, sum) * uLampPower;
    }`;
  function receive(mat, body = false) {
    const compile = mat.onBeforeCompile;
    const key = mat.customProgramCacheKey?.() || '';
    mat.customProgramCacheKey = () => key + (body ? '-body-light' : '-road-light');
    mat.onBeforeCompile = (shader, renderer) => {
      compile?.call(mat, shader, renderer);
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = vertex + '\n' + shader.vertexShader.replace('#include <project_vertex>',
        `#include <project_vertex>
        vBeam = beamAt((modelMatrix * vec4(transformed, 1.0)).xyz, ${body ? 'normalize(mat3(modelMatrix) * normal)' : 'vec3(0.0, 1.0, 0.0)'});`);
      shader.fragmentShader = 'varying float vBeam;\n' + shader.fragmentShader.replace('#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        reflectedLight.directDiffuse += vBeam * vec3(0.84, 0.93, 1.0)
          * ${body ? '(diffuseColor.rgb * 0.46 + vec3(0.012))' : '(diffuseColor.rgb * 1.35 + vec3(0.015 + 0.09 * (1.0 - roughnessFactor)))'};`);
    };
  }
  return {
    uniforms, vertex, receive,
    reset(scale, power) {
      uniforms.uBeamCount.value = 0;
      uniforms.uBeamScale.value = 1 / scale;
      uniforms.uLampPower.value = power;
    },
    add(pos, angle, nose) {
      const i = uniforms.uBeamCount.value;
      if (!uniforms.uLampPower.value || i >= heights.length) return;
      const dx = Math.cos(angle), dz = Math.sin(angle);
      beams[4*i] = pos.x + nose * dx;
      beams[4*i+1] = pos.z + nose * dz;
      beams[4*i+2] = dx;
      beams[4*i+3] = dz;
      heights[i] = pos.y;
      uniforms.uBeamCount.value++;
    },
  };
}

// Track asphalt with live rubber, loose marbles and contamination.
export function enhanceAsphaltMaterial(mat, scale, flood = { value: 0 }) {
  const invScale = 1 / Math.max(1e-4, scale || 1);
  mat.customProgramCacheKey = () => 'redline-asphalt-v3';
  mat.onBeforeCompile = shader => {
    shader.uniforms.uInvScale = { value: invScale };
    shader.uniforms.uFlood = flood;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aPool;
        varying float vPool;
        attribute float aRubber;
        attribute float aMarbles;
        attribute vec2 aContamination;
        varying vec2 vContamination;
        varying float vRubber;
        varying float vMarbles;
        varying vec3 vAsphWorldPos;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vPool = aPool;
        vRubber = aRubber;
        vMarbles = aMarbles;
        vContamination = aContamination;
        vAsphWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uInvScale, uFlood;
        varying float vPool;
        varying float vRubber;
        varying float vMarbles;
        varying vec2 vContamination;
        varying vec3 vAsphWorldPos;
        ${WORLD_NOISE_GLSL}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec2 aMeter = vAsphWorldPos.xz * uInvScale;
        float aMacro = rlFbm2(aMeter * 0.14);
        float aPatch = smoothstep(0.30, 0.72, rlNoise2(aMeter * 0.095 + vec2(11.7, 5.3)));
        float aAlbedoVar = 1.0 + (aMacro - 0.5) * 0.07 + (aPatch - 0.5) * 0.03;
        float aRub = clamp(vRubber * (0.82 + 0.36 * aMacro), 0.0, 1.0);
        float flecks = smoothstep(0.64, 0.81, rlNoise2(aMeter * 19.0));
        float closeView = 1.0 - smoothstep(0.04, 0.15, length(fwidth(aMeter)));
        diffuseColor.rgb *= aAlbedoVar * mix(1.0, 0.67, aRub)
          * (1.0 - vMarbles * (0.13 + closeView * flecks * 0.77));
        vec2 deposit = clamp(vContamination * (1.4 + aPatch + closeView * flecks), 0.0, 1.0);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.095, 0.047, 0.019) * (0.7 + aMacro), deposit.x);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.32, 0.24, 0.15) * (0.65 + flecks * closeView), deposit.y);`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float aBaseRough = mix(0.60, 0.90, clamp(aMacro * 0.65 + aPatch * 0.35, 0.0, 1.0));
        float loose = clamp(vMarbles * 1.6 + deposit.x + deposit.y, 0.0, 1.0);
        roughnessFactor = mix(mix(aBaseRough, 0.31, aRub), 0.98, loose);`
      )
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        reflectedLight.directDiffuse += diffuseColor.rgb * vec3(0.77, 0.89, 1.0) * uFlood * (0.13 + vPool * 0.62);`
      );
  };
  return mat;
}

// Runoff, pit lane, service road, paddock tarmac: low-frequency 5-10m world-space patch & roughness wear.
export function enhanceRunoffMaterial(mat, scale) {
  const invScale = 1 / Math.max(1e-4, scale || 1);
  mat.customProgramCacheKey = () => 'redline-runoff-v1';
  mat.onBeforeCompile = shader => {
    shader.uniforms.uInvScale = { value: invScale };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vRunWorldPos;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vRunWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uInvScale;
        varying vec3 vRunWorldPos;
        ${WORLD_NOISE_GLSL}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec2 rMeter = vRunWorldPos.xz * uInvScale;
        float rMacro = rlFbm2(rMeter * 0.14);
        float rPatch = smoothstep(0.28, 0.74, rlNoise2(rMeter * 0.11 + vec2(7.3, 19.1)));
        diffuseColor.rgb *= 1.0 + (rMacro - 0.5) * 0.08 + (rPatch - 0.5) * 0.03;`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(0.64, 0.92, clamp(rMacro * 0.65 + rPatch * 0.35, 0.0, 1.0));`
      );
  };
  return mat;
}

// Concrete barrier walls: 3.5m panel seams, ±3.5% slab brightness, bottom 15-20% grime AO,
// wheel-height (0.3-0.5m) rubber scuff band, and high matte blotchy roughness (0.85-0.95).
export function enhanceBarrierMaterial(mat, scale, wallHeightM = 1.15) {
  const invScale = 1 / Math.max(1e-4, scale || 1);
  mat.roughness = 0.90;
  mat.metalness = 0.02;
  mat.customProgramCacheKey = () => 'redline-barrier-v1';
  mat.onBeforeCompile = shader => {
    shader.uniforms.uInvScale = { value: invScale };
    shader.uniforms.uWallH_M = { value: Math.max(0.5, wallHeightM) };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aScuff;
        varying vec2 vWallUv;
        varying float vWallScuff;
        varying vec3 vWallWorldPos;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vWallUv = uv;
        vWallScuff = aScuff;
        vWallWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uInvScale;
        uniform float uWallH_M;
        varying vec2 vWallUv;
        varying float vWallScuff;
        varying vec3 vWallWorldPos;
        ${WORLD_NOISE_GLSL}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // Repeating 3.5m modular concrete slabs with vertical seams and ±3.5% brightness shift
        float panelLen = 3.5;
        float panelId = floor(vWallUv.x / panelLen);
        float panelF = fract(vWallUv.x / panelLen);
        float seamDistM = min(panelF, 1.0 - panelF) * panelLen;
        float seamMask = 1.0 - smoothstep(0.015, 0.055, seamDistM);
        float slabTone = 1.0 + (rlHash21(vec2(panelId, 17.3)) - 0.5) * 0.07;
        float wBlotch = rlFbm2(vec2(vWallUv.x * 0.45, vWallUv.y * 2.2) + vWallWorldPos.xz * uInvScale * 0.06);
        diffuseColor.rgb *= slabTone * mix(1.0, 0.62, seamMask) * (0.975 + 0.05 * wBlotch);

        // Side faces only (vWallUv.y <= 1.05; top face encodes v = 1.5)
        if (vWallUv.y <= 1.05) {
          float hFrac = clamp(vWallUv.y, 0.0, 1.0);
          // Dark vertical grime / fake ground AO in bottom 15-20%
          float grimeTop = 0.16 + 0.045 * rlNoise2(vec2(vWallUv.x * 0.65, 3.1));
          float grime = 1.0 - smoothstep(0.0, grimeTop, hFrac);
          diffuseColor.rgb *= mix(1.0, 0.50, grime * 0.85);

          // Horizontal rubber scuff noise band at wheel height (~0.3-0.5m off ground), stronger on corner outsides
          float hMeters = hFrac * uWallH_M;
          float wheelBand = smoothstep(0.20, 0.32, hMeters) * (1.0 - smoothstep(0.48, 0.62, hMeters));
          float scuffStreak = rlFbm2(vec2(vWallUv.x * 0.35, hMeters * 9.0)) * 0.65
            + rlNoise2(vec2(vWallUv.x * 2.1, hMeters * 18.0)) * 0.35;
          float scuffAmt = wheelBand * smoothstep(0.32, 0.76, scuffStreak) * clamp(vWallScuff, 0.15, 1.0);
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.30, scuffAmt * 0.75);
        }`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(0.85, 0.95, wBlotch);`
      );
  };
  return mat;
}

// Red & white curbs: procedural rumble-ridge normal shading aligned with stripes + inner apex tire-scuff wear.
export function enhanceKerbMaterial(mat, scale) {
  const invScale = 1 / Math.max(1e-4, scale || 1);
  mat.roughness = 0.78;
  mat.metalness = 0.03;
  mat.customProgramCacheKey = () => 'redline-kerb-v1';
  mat.onBeforeCompile = shader => {
    shader.uniforms.uInvScale = { value: invScale };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec3 aAlong;
        varying vec2 vKerbUv;
        varying vec3 vKerbAlongV;
        varying vec3 vKerbWorldPos;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vKerbUv = uv;
        vKerbAlongV = normalize(normalMatrix * aAlong);
        vKerbWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uInvScale;
        varying vec2 vKerbUv;
        varying vec3 vKerbAlongV;
        varying vec3 vKerbWorldPos;
        ${WORLD_NOISE_GLSL}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float kStripeU = fract(vKerbUv.x);
        float kSeam = 1.0 - smoothstep(0.0, 0.06, min(kStripeU, 1.0 - kStripeU));
        vec2 kMeter = vKerbWorldPos.xz * uInvScale;
        float kGrit = rlFbm2(kMeter * 1.8);
        diffuseColor.rgb *= mix(1.0, 0.80, kSeam * 0.7) * (0.95 + 0.10 * kGrit);

        // Noisy dark tire-scuff wear along the inner apex edge (vKerbUv.y near 0)
        float apexBand = 1.0 - smoothstep(0.04, 0.56, clamp(vKerbUv.y, 0.0, 1.0));
        float apexNoise = rlFbm2(vec2(vKerbUv.x * 0.42, vKerbUv.y * 2.4) + kMeter * 0.35) * 0.65
          + rlNoise2(kMeter * 3.8) * 0.35;
        float kScuff = apexBand * smoothstep(0.28, 0.76, apexNoise) * 0.68;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.08, 0.085, 0.095), kScuff);`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(mix(0.76, 0.90, kGrit), 0.60, kScuff * 0.65);`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        // Procedural rumble ridge normal tilt aligned to each red/white stripe leading and trailing bevel
        float kRise = smoothstep(0.0, 0.12, kStripeU) * (1.0 - smoothstep(0.12, 0.26, kStripeU));
        float kFall = smoothstep(0.74, 0.88, kStripeU) * (1.0 - smoothstep(0.88, 1.0, kStripeU));
        float kLatFade = sin(clamp(vKerbUv.y, 0.0, 1.0) * 3.14159265);
        float kSlope = (kRise - kFall) * kLatFade * 0.42;
        normal = normalize(normal - normalize(vKerbAlongV) * kSlope);`
      );
  };
  return mat;
}

// Distant background hills: single solid mesh (no shells), subtle flat faceting + low-freq world color/roughness variation.
export function enhanceHillMaterial(mat, scale) {
  const invScale = 1 / Math.max(1e-4, scale || 1);
  mat.flatShading = true;
  mat.roughness = 0.95;
  mat.metalness = 0.0;
  mat.customProgramCacheKey = () => 'redline-hills-v1';
  mat.onBeforeCompile = shader => {
    shader.uniforms.uInvScale = { value: invScale };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vHillWorldPos;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vHillWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uInvScale;
        varying vec3 vHillWorldPos;
        ${WORLD_NOISE_GLSL}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec2 hMeter = vHillWorldPos.xz * uInvScale;
        float hMacro = rlFbm2(hMeter * 0.018);
        float hDetail = rlNoise2(hMeter * 0.055 + vec2(13.2, 7.9));
        vec3 hWarm = vec3(1.08, 1.04, 0.88);
        vec3 hCool = vec3(0.88, 0.96, 0.92);
        diffuseColor.rgb *= mix(hCool, hWarm, hMacro) * (0.94 + 0.12 * hDetail);`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(0.92, 0.99, clamp(hMacro * 0.6 + hDetail * 0.4, 0.0, 1.0));`
      );
  };
  return mat;
}
