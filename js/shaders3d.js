// Lightweight procedural world-space shaders for trackside shell grass, ragged skirts,
// asphalt/runoff wear, modular concrete barriers, ridged kerbs, and faceted distant hills.
import * as THREE from 'three';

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

const GRASS_WEAR_SAMPLE_GLSL = /* glsl */ `
float rlSampleGrassWear(vec2 meterPos) {
  if (uGrassWearInvSpan.x <= 0.0 || uGrassWearInvSpan.y <= 0.0) return 0.0;
  vec2 wuv = meterPos * uGrassWearInvSpan + 0.5;
  if (wuv.x < 0.0 || wuv.x > 1.0 || wuv.y < 0.0 || wuv.y > 1.0) return 0.0;
  return texture2D(uGrassWearMap, wuv).r;
}
`;

export function createGrassSharedUniforms(scale) {
  const safeScale = Math.max(1e-4, scale || 1);
  const wearFmt = THREE.RedFormat ?? THREE.RGBAFormat;
  const emptyData = wearFmt === THREE.RedFormat ? new Uint8Array(1) : new Uint8Array([0, 0, 0, 255]);
  const emptyWearTex = new THREE.DataTexture(emptyData, 1, 1, wearFmt);
  emptyWearTex.magFilter = THREE.LinearFilter;
  emptyWearTex.minFilter = THREE.LinearFilter;
  emptyWearTex.wrapS = THREE.ClampToEdgeWrapping;
  emptyWearTex.wrapT = THREE.ClampToEdgeWrapping;
  emptyWearTex.unpackAlignment = 1;
  emptyWearTex.flipY = false;
  emptyWearTex.needsUpdate = true;
  return {
    uTime: { value: 0 },
    uScale: { value: safeScale },
    uInvScale: { value: 1 / safeScale },
    // xy = ortho focus XZ, z = 1 if ortho (iso/top) else 0 (ground persp), w = ortho effective distance in meters
    uGrassCam: { value: new THREE.Vector4(0, 0, 0, 0) },
    uGrassWearMap: { value: emptyWearTex },
    uGrassWearInvSpan: { value: new THREE.Vector2(0, 0) },
    _emptyWearTex: emptyWearTex,
    _wearTex: null,
    _wearDataRef: null,
    _wearVer: -1,
    _shellMeshes: [],
    dispose() {
      emptyWearTex.dispose();
      if (this._wearTex) {
        this._wearTex.dispose();
        this._wearTex = null;
      }
      this._wearDataRef = null;
      this._wearVer = -1;
    },
  };
}

export function syncGrassWearUniforms(uniforms, grassWear) {
  if (!uniforms || !uniforms.uGrassWearMap || !uniforms.uGrassWearInvSpan) return false;
  if (!grassWear || !grassWear.data) {
    if (uniforms.uGrassWearInvSpan.value.x !== 0 || uniforms.uGrassWearInvSpan.value.y !== 0) {
      uniforms.uGrassWearInvSpan.value.set(0, 0);
      uniforms.uGrassWearMap.value = uniforms._emptyWearTex;
      uniforms._wearDataRef = null;
      uniforms._wearVer = -1;
    }
    return false;
  }
  uniforms.uGrassWearInvSpan.value.set(grassWear.invSpanX, grassWear.invSpanY);
  const wearFmt = THREE.RedFormat ?? THREE.RGBAFormat;
  if (!uniforms._wearTex || (uniforms._wearTex.width ?? uniforms._wearTex.image?.width) !== grassWear.size) {
    if (uniforms._wearTex) uniforms._wearTex.dispose();
    const tex = new THREE.DataTexture(grassWear.data, grassWear.size, grassWear.size, wearFmt);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.unpackAlignment = 1;
    tex.flipY = false;
    tex.needsUpdate = true;
    uniforms._wearTex = tex;
    uniforms.uGrassWearMap.value = tex;
    uniforms._wearDataRef = grassWear.data;
    uniforms._wearVer = grassWear.ver;
    return true;
  }
  if (uniforms._wearDataRef !== grassWear.data) {
    if (uniforms._wearTex.image) uniforms._wearTex.image.data = grassWear.data;
    else uniforms._wearTex.data = grassWear.data;
    uniforms._wearDataRef = grassWear.data;
    uniforms._wearTex.needsUpdate = true;
    uniforms._wearVer = grassWear.ver;
    return true;
  }
  if (uniforms._wearVer !== grassWear.ver) {
    uniforms._wearTex.needsUpdate = true;
    uniforms._wearVer = grassWear.ver;
    return true;
  }
  return false;
}

export function updateGrassSharedUniforms(uniforms, timeSec, camInfo, scale, grassWear) {
  if (!uniforms) return;
  uniforms.uTime.value = Number.isFinite(timeSec) ? timeSec : 0;
  if (grassWear !== undefined) syncGrassWearUniforms(uniforms, grassWear);
  if (!camInfo) return;
  const invScale = 1 / Math.max(1e-4, scale || uniforms.uScale.value || 1);
  let shellsVisible = true;
  if (camInfo.mode === 'ground') {
    uniforms.uGrassCam.value.set(0, 0, 0, 0);
  } else {
    // Orthographic camera: map visible viewport half-height to effective viewing distance in meters
    // so full-circuit overview collapses upper shells cleanly while close zoom shows fuzzy turf.
    const effDistM = (camInfo.halfH || 0) * 1.15 * invScale;
    uniforms.uGrassCam.value.set(camInfo.targetX || 0, camInfo.targetZ || 0, 1, effDistM);
    shellsVisible = effDistM < 95;
  }
  const shells = uniforms._shellMeshes;
  if (shells) {
    for (let i = 0; i < shells.length; i++) shells[i].visible = shellsVisible;
  }
}

function patchGrassShellMaterial(mat, sharedUniforms, shellHeight, shellTotalH, isBase, useEdgeAttr) {
  const key = isBase
    ? (useEdgeAttr ? 'redline-grass-base-edge-v1' : 'redline-grass-base-v1')
    : (useEdgeAttr ? 'redline-grass-shell-edge-v1' : 'redline-grass-shell-v1');
  mat.customProgramCacheKey = () => key;
  mat.onBeforeCompile = shader => {
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uScale = sharedUniforms.uScale;
    shader.uniforms.uInvScale = sharedUniforms.uInvScale;
    shader.uniforms.uGrassCam = sharedUniforms.uGrassCam;
    shader.uniforms.uGrassWearMap = sharedUniforms.uGrassWearMap;
    shader.uniforms.uGrassWearInvSpan = sharedUniforms.uGrassWearInvSpan;
    shader.uniforms.uShellHeight = { value: shellHeight };
    shader.uniforms.uShellTotalH = { value: shellTotalH };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform float uScale;
        uniform float uInvScale;
        uniform sampler2D uGrassWearMap;
        uniform vec2 uGrassWearInvSpan;
        uniform float uShellHeight;
        uniform float uShellTotalH;
        ${useEdgeAttr ? 'attribute float aEdgeTaper;' : ''}
        varying vec3 vGrassWorldPos;
        varying float vGrassEdgeTaper;
        ${WORLD_NOISE_GLSL}
        ${GRASS_WEAR_SAMPLE_GLSL}`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec3 grassWp0 = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vec2 grassMeter0 = grassWp0.xz * uInvScale;
        float gEdge = ${useEdgeAttr ? 'clamp(aEdgeTaper, 0.0, 1.0)' : '1.0'};
        float gMacroV = rlFbm2(grassMeter0 * 0.14);
        float gHeightVar = mix(0.72, 1.28, gMacroV);
        ${isBase ? '' : `
        float gWearV = rlSampleGrassWear(grassMeter0);
        float gWearScale = clamp(1.0 - smoothstep(0.45, 0.90, gWearV), 0.0, 1.0);
        float gLift = uShellHeight * uShellTotalH * gHeightVar * gEdge * gWearScale;
        transformed.y += gLift;
        float gSway = sin(uTime + grassMeter0.x * 0.5 + grassMeter0.y * 0.22) * uShellHeight * uShellHeight * 0.032 * uScale * gEdge * gWearScale;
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
        uniform sampler2D uGrassWearMap;
        uniform vec2 uGrassWearInvSpan;
        uniform float uShellHeight;
        varying vec3 vGrassWorldPos;
        varying float vGrassEdgeTaper;
        ${WORLD_NOISE_GLSL}
        ${GRASS_WEAR_SAMPLE_GLSL}`
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `vec2 gMeter = vGrassWorldPos.xz * uInvScale;
        float gDistM = uGrassCam.z > 0.5
          ? max(uGrassCam.w, length(vGrassWorldPos.xz - uGrassCam.xy) * uInvScale)
          : distance(cameraPosition, vGrassWorldPos) * uInvScale;
        float gDistFade = 1.0 - smoothstep(65.0, 95.0, gDistM);
        float gWear = rlSampleGrassWear(gMeter);
        ${isBase ? '' : 'float gTearN = rlNoise2(gMeter * 3.8 + vec2(4.1, 9.7)); if (gDistFade < 0.02 || vGrassEdgeTaper < 0.03 || gWear > (0.62 + gTearN * 0.26)) discard;'}
        float gMacro = rlFbm2(gMeter * 0.14);
        float gClump = rlFbm2(gMeter * 0.85 + vec2(5.2, 11.8));
        ${isBase ? '' : `
        // Domain-warped, two-angle rotated organic tuft noise (no axis-aligned grid lines)
        vec2 gWarp = vec2(
          rlNoise2(gMeter * 0.90 + vec2(3.1, 7.4)),
          rlNoise2(gMeter * 0.90 + vec2(19.7, 11.2))
        ) - 0.5;
        vec2 gPos = gMeter + gWarp * 0.18 - gWarp * (0.05 * uShellHeight * uShellHeight);
        vec2 gRot1 = mat2(0.9205, -0.3907, 0.3907, 0.9205) * (gPos / 0.072);
        vec2 gRot2 = mat2(0.4848, -0.8746, 0.8746, 0.4848) * (gPos / 0.041) + vec2(13.7, 29.3);
        float gTuft = smoothstep(0.16, 0.90, rlNoise2(gRot1) * 0.62 + rlNoise2(gRot2) * 0.38);
        float gWearH = clamp(1.0 - smoothstep(0.45, 0.90, gWear + (gTearN - 0.5) * 0.22), 0.0, 1.0);
        float gLocalHeight = clamp(mix(0.68, 1.28, gMacro * 0.60 + gClump * 0.40) * vGrassEdgeTaper * gDistFade * gWearH, 0.001, 1.32);
        float gThresh = (pow(uShellHeight, 0.80) * 0.92) / gLocalHeight;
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
          ? (useEdgeAttr ? 'mix(mix(0.92, 0.40, gDistFade * vGrassEdgeTaper), 1.0, smoothstep(0.25, 0.75, gWear))' : '0.92')
          : 'mix(0.40, 1.12, pow(uShellHeight, 0.82))'};
        diffuseColor.rgb *= gAo;
        ${isBase ? `
        // Low-res wear map only subtly darkens the inner rut core; crisp 3D mud ruts are rendered by render-fx
        float gMudMix = smoothstep(0.62, 0.96, gWear) * 0.30;
        vec3 gMudCol = mix(vec3(0.085, 0.052, 0.024), vec3(0.135, 0.084, 0.038), gClump);
        diffuseColor.rgb = mix(diffuseColor.rgb, gMudCol, gMudMix);
        ` : `
        vec3 gTipTint = mix(vec3(0.88, 0.94, 0.80), vec3(1.15, 1.11, 0.74), pow(uShellHeight, 1.25));
        diffuseColor.rgb *= gTipTint * mix(0.92, 1.08, gClump);
        `}`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float gBaseRough = mix(0.93, 0.98, gMacro);
        roughnessFactor = gBaseRough;`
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
  return patchGrassShellMaterial(mat, sharedUniforms, 0.0, 0.0, true, false);
}

// Create opaque depth-writing base grass mesh plus N stacked shell layers sharing one BufferGeometry.
export function addGrassShellMeshes(group, geometry, baseMat, sharedUniforms, shellTotalH, baseRenderOrder = 2, useEdgeAttr = true) {
  if (!geometry || !baseMat) return [];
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
    patchGrassShellMaterial(shellMat, sharedUniforms, hNorm, shellTotalH, false, useEdgeAttr);
    const shellMesh = new THREE.Mesh(geometry, shellMat);
    shellMesh.receiveShadow = true;
    shellMesh.castShadow = false;
    shellMesh.renderOrder = baseRenderOrder + (GRASS_SHELL_LAYERS - i) * 0.025;
    shellMesh.userData.grassLayer = i;
    group.add(shellMesh);
    meshes.push(shellMesh);
    if (sharedUniforms?._shellMeshes) sharedUniforms._shellMeshes.push(shellMesh);
  }

  // Layer 0: opaque, depth-writing base layer (uShellHeight = 0.0) fills underneath all blade gaps.
  baseMat.transparent = false;
  baseMat.depthWrite = true;
  baseMat.roughness = 0.95;
  baseMat.metalness = 0.0;
  patchGrassShellMaterial(baseMat, sharedUniforms, 0.0, shellTotalH, true, useEdgeAttr);
  const baseMesh = new THREE.Mesh(geometry, baseMat);
  baseMesh.receiveShadow = true;
  baseMesh.castShadow = false;
  baseMesh.renderOrder = baseRenderOrder + GRASS_SHELL_LAYERS * 0.025 + 0.015;
  baseMesh.userData.grassLayer = 0;
  group.add(baseMesh);
  meshes.push(baseMesh);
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

// Track asphalt: 5-10m world-space roughness (0.60-0.90) & albedo (±4%) variation + rubbered racing line sheen.
export function enhanceAsphaltMaterial(mat, scale) {
  const invScale = 1 / Math.max(1e-4, scale || 1);
  mat.customProgramCacheKey = () => 'redline-asphalt-v1';
  mat.onBeforeCompile = shader => {
    shader.uniforms.uInvScale = { value: invScale };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aRubber;
        varying float vRubber;
        varying vec3 vAsphWorldPos;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vRubber = aRubber;
        vAsphWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uInvScale;
        varying float vRubber;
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
        diffuseColor.rgb *= aAlbedoVar * mix(1.0, 0.86, aRub);`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float aBaseRough = mix(0.60, 0.90, clamp(aMacro * 0.65 + aPatch * 0.35, 0.0, 1.0));
        roughnessFactor = mix(aBaseRough, 0.44, aRub * 0.68);`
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
