// Procedural 3D trackside service vehicles: GT safety car and smooth sculpted recovery tow truck.
import * as THREE from 'three';
import { CAR } from './data.js';
import {
  setShadow,
  makeStdMat,
  makePaintMat,
  buildLoftedHull,
  makeSmoothRing,
  addRoundedEnds,
  buildSurfacePatch,
  addConformalGlass,
  addConformalLight,
  addBox,
  addCyl,
  addStandardWheels,
  addSmoothWheelWells,
  addTaillightCluster,
  mergeStaticMeshes,
} from './cars3d-geom.js';

export function buildSafetyCarRig(L, buildCarMesh) {
  const built = buildCarMesh('gt', L, 0xe8edf3, 0x0f172a, { num: 0 });
  const W = L * ((CAR.gt && CAR.gt.w) || 0.47);
  const carbonMat = makeStdMat(0x16191f, 0.42, 0.25);
  const redTrimMat = makeStdMat(0xe3261b, 0.35, 0.18);
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xffaa00,
    emissive: 0xff8c00,
    emissiveIntensity: 3.0,
    roughness: 0.2,
  });
  const greenLedMat = new THREE.MeshStandardMaterial({
    color: 0x22c55e,
    emissive: 0x16a34a,
    emissiveIntensity: 2.6,
    roughness: 0.2,
  });

  const bodyHost = built.chassisGroup || built.group;
  // Red front splitter accent lip flush with GT nose
  addBox(bodyHost, L * 0.036, L * 0.008, W * 0.84, redTrimMat, L * 0.456, L * 0.030, 0);

  // Sculpted smooth aerodynamic roof lightbar pylon + dual-zone amber/green LED beacon bar
  const pylonStations = addRoundedEnds([
    { x: -L * 0.09, pts: makeSmoothRing(L * 0.252, L * 0.276, W * 0.22, W * 0.18, 0, { power: 2.6, crown: 0.04 }) },
    { x: -L * 0.02, pts: makeSmoothRing(L * 0.256, L * 0.280, W * 0.24, W * 0.19, 0, { power: 2.6, crown: 0.04 }) },
    { x:  L * 0.03, pts: makeSmoothRing(L * 0.250, L * 0.270, W * 0.20, W * 0.15, 0, { power: 2.6, crown: 0.03 }) },
  ], L * 0.012, L * 0.012);
  bodyHost.add(setShadow(new THREE.Mesh(buildLoftedHull(pylonStations, { smooth: 2 }), carbonMat)));

  const beacon = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.052, L * 0.028, W * 0.48), beaconMat));
  beacon.position.set(-L * 0.03, L * 0.290, 0);
  bodyHost.add(beacon);

  for (const sgn of [-1, 1]) {
    addBox(bodyHost, L * 0.054, L * 0.024, W * 0.085, greenLedMat, -L * 0.03, L * 0.290, sgn * W * 0.20);
  }
  mergeStaticMeshes(bodyHost, {
    skip: new Set([
      ...Object.values(built.slots || {}),
      built.brakeLights,
      built.boostMesh,
      beacon,
      ...Object.values(built.wearPatches || {}),
      ...Object.values(built.camAnchors || {}),
    ].filter(Boolean)),
  });

  return {
    group: built.group,
    beacon,
    frontWheels: built.frontWheels,
    brakeLights: built.brakeLights,
    updateRig: built.updateRig,
  };
}

export function buildTruckMesh(L) {
  const W = L * ((CAR.truck && CAR.truck.w) || 0.47);
  const group = new THREE.Group();
  const matCab = makePaintMat(0xf59e0b);
  const matStripe = makeStdMat(0x111827, 0.5, 0.2);
  const matBed = makeStdMat(0x1f2937, 0.65, 0.3);
  const matBoom = makeStdMat(0x94a3b8, 0.38, 0.62);
  const matChrome = makeStdMat(0xe2e8f0, 0.22, 0.85);

  const r = L * 0.076;
  const xF = L * 0.305;
  const xR = -L * 0.300;
  const wh = addStandardWheels(group, xF, xR, W * 0.415, r, r, W * 0.145, W * 0.165, {
    spokes: 6,
    compound: 'gray',
  });
  addSmoothWheelWells(group, xF, xR, W * 0.455, r, r, W * 0.085, matBed);

  // Smooth 24-pt lower cab & sloped hood with rounded nose wrap
  const lowerCore = [
    { x: L * 0.045, pts: makeSmoothRing(r * 0.55, L * 0.175, W * 0.445, W * 0.428, 0, { power: 3.3, crown: 0.02 }) },
    { x: L * 0.220, pts: makeSmoothRing(r * 0.55, L * 0.172, W * 0.445, W * 0.428, 0, { power: 3.3, crown: 0.025 }) },
    { x: L * 0.305, pts: makeSmoothRing(r * 0.58, L * 0.166, W * 0.365, W * 0.435, 0, { power: 3.2, crown: 0.025, shoulder: 0.64 }) },
    { x: L * 0.415, pts: makeSmoothRing(r * 0.60, L * 0.154, W * 0.428, W * 0.402, 0, { power: 3.2, crown: 0.02 }) },
    { x: L * 0.455, pts: makeSmoothRing(r * 0.62, L * 0.136, W * 0.400, W * 0.375, 0, { power: 3.1, crown: 0.02 }) },
  ];
  const lowerStations = addRoundedEnds(lowerCore, L * 0.015, L * 0.024);
  group.add(setShadow(new THREE.Mesh(buildLoftedHull(lowerStations, { smooth: 3 }), matCab)));

  // Conformal chrome grille, conformal glass-lensed headlights, & hazard side stripes
  group.add(new THREE.Mesh(buildSurfacePatch(lowerStations, L * 0.464, L * 0.477, -0.17, 0.17, { smooth: 3, nu: 6, nv: 10, offset: L * 0.0016 }), matChrome));
  const recHeadIn = t => 0.132 - 0.040 * Math.pow(t, 0.8);
  const recHeadOut = t => 0.162 + 0.044 * Math.sin(t * Math.PI * 0.82);
  addConformalLight(group, lowerStations, L * 0.422, L * 0.474, recHeadIn, recHeadOut, L, {
    type: 'head', style: 'truck', drlColor: 0xfff5d6, drlEmissive: 0xffd166, accentColor: 0xffffff, accentEmissive: 0xf4f9ff, intensity: 2.5,
  });
  addConformalLight(group, lowerStations, L * 0.422, L * 0.474, t => -recHeadOut(t), t => -recHeadIn(t), L, {
    type: 'head', style: 'truck', drlColor: 0xfff5d6, drlEmissive: 0xffd166, accentColor: 0xffffff, accentEmissive: 0xf4f9ff, intensity: 2.5,
  });
  for (const sgn of [-1, 1]) {
    const vA = sgn > 0 ? 0.220 : -0.265;
    const vB = sgn > 0 ? 0.265 : -0.220;
    group.add(new THREE.Mesh(buildSurfacePatch(lowerStations, L * 0.06, L * 0.42, vA, vB, { smooth: 3, nu: 8, nv: 4, offset: L * 0.0014 }), matStripe));
  }

  // Seamless painted 24-pt curved cab + conformal curved glass windows (zero separate pillar sticks!)
  const cabCore = [
    { x: L * 0.048, pts: makeSmoothRing(L * 0.162, L * 0.278, W * 0.415, W * 0.365, 0, { power: 3.0, crown: 0.035 }) },
    { x: L * 0.145, pts: makeSmoothRing(L * 0.162, L * 0.284, W * 0.418, W * 0.368, 0, { power: 2.9, crown: 0.04 }) },
    { x: L * 0.220, pts: makeSmoothRing(L * 0.162, L * 0.274, W * 0.412, W * 0.360, 0, { power: 2.9, crown: 0.035 }) },
    { x: L * 0.292, pts: makeSmoothRing(L * 0.160, L * 0.178, W * 0.400, W * 0.365, 0, { power: 2.9, crown: 0.02 }) },
  ];
  const cabStations = addRoundedEnds(cabCore, L * 0.015, 0);
  group.add(setShadow(new THREE.Mesh(buildLoftedHull(cabStations, { smooth: 3 }), matCab)));

  addConformalGlass(group, cabStations, L * 0.226, L * 0.282, t => -(0.128 + t * 0.024), t => (0.128 + t * 0.024), L);
  addConformalGlass(group, cabStations, L * 0.068, L * 0.235, t => 0.140 + t * 0.024, t => 0.236, L);
  addConformalGlass(group, cabStations, L * 0.068, L * 0.235, t => -0.236, t => -(0.140 + t * 0.024), L);
  addConformalGlass(group, cabStations, L * 0.035, L * 0.046, -0.125, 0.125, L);

  // Compact chrome front bumper bar, twin vertical exhaust stacks, & side mirrors
  addBox(group, L * 0.022, L * 0.036, W * 0.78, matChrome, L * 0.480, L * 0.068, 0);
  for (const sgn of [-1, 1]) {
    addCyl(group, L * 0.011, L * 0.011, L * 0.22, 10, matChrome, L * 0.02, L * 0.215, sgn * W * 0.44);
    addBox(group, L * 0.022, L * 0.042, L * 0.028, matStripe, L * 0.24, L * 0.215, sgn * W * 0.452);
  }

  // Flatbed + headache rack + side toolboxes + smoked tail lights
  addBox(group, L * 0.50, L * 0.048, W * 0.90, matBed, -L * 0.21, L * 0.105, 0);
  addBox(group, L * 0.032, L * 0.165, W * 0.84, matStripe, L * 0.022, L * 0.195, 0);
  for (const sgn of [-1, 1]) {
    addBox(group, L * 0.44, L * 0.054, W * 0.088, matStripe, -L * 0.20, L * 0.138, sgn * W * 0.405);
    addTaillightCluster(group, -L * 0.460, L * 0.108, sgn * W * 0.34, L * 0.018, L * 0.024, W * 0.13);
  }

  // Amber roof lightbar (beacon)
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xff9500,
    emissive: 0xff8000,
    emissiveIntensity: 3.2,
    roughness: 0.22,
  });
  const beacon = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.056, L * 0.034, W * 0.54), beaconMat));
  beacon.position.set(L * 0.135, L * 0.304, 0);
  group.add(beacon);

  // Articulated hydraulic wheel-lift tow boom
  const boomPivot = new THREE.Group();
  boomPivot.position.set(-L * 0.36, L * 0.105, 0);
  addBox(boomPivot, L * 0.32, L * 0.044, W * 0.13, matBoom, -L * 0.14, 0, 0);
  addBox(boomPivot, L * 0.055, L * 0.038, W * 0.58, matCab, -L * 0.30, -L * 0.008, 0);
  group.add(boomPivot);

  // Two high-vis recovery workers
  const workers = [];
  const vestMat = makeStdMat(0xff6b00, 0.7, 0.05);
  const pantMat = makeStdMat(0x1e242c, 0.85, 0.05);
  const helmMat = makeStdMat(0xf8fafc, 0.35, 0.1);
  for (let wi = 0; wi < 2; wi++) {
    const wg = new THREE.Group();
    const sgn = wi === 0 ? 1 : -1;
    addBox(wg, L * 0.06, L * 0.14, L * 0.07, pantMat, 0, L * 0.07, 0);
    addBox(wg, L * 0.07, L * 0.13, L * 0.09, vestMat, 0, L * 0.20, 0);
    addBox(wg, L * 0.065, L * 0.065, L * 0.065, helmMat, 0, L * 0.30, 0);
    wg.position.set(L * 0.18, 0, sgn * W * 0.62);
    wg.visible = false;
    group.add(wg);
    workers.push({ g: wg, sgn });
  }
  mergeStaticMeshes(boomPivot);
  mergeStaticMeshes(group, {
    skip: new Set([...wh.wheels, beacon, boomPivot, ...workers.map(w => w.g)]),
  });

  function updateTruck(tr, fxT) {
    if (!tr) return;
    const steerRad = -(tr.in?.str || 0) * 0.42;
    for (const fw of wh.frontWheels) fw.rotation.y = steerRad;
    const working = tr.state === 'work';
    const p = tr.crewProg || 0;
    boomPivot.rotation.z = working ? 0.24 * Math.min(1, p * 2.2) : (tr.state === 'tow' ? 0.08 : -0.18);
    for (let wi = 0; wi < workers.length; wi++) {
      const w = workers[wi];
      w.g.visible = working;
      if (!working) continue;
      let walk = 0, kneel = 0;
      if (p < 0.30) walk = p / 0.30;
      else if (p < 0.72) { walk = 1; kneel = Math.sin(((p - 0.30) / 0.42) * Math.PI); }
      else walk = Math.max(0, 1 - (p - 0.72) / 0.28);
      const wx = L * (0.18 - walk * 0.84);
      const wz = w.sgn * W * (0.62 - walk * 0.28);
      const bob = walk > 0.02 && walk < 0.98 ? Math.abs(Math.sin(fxT * 10 + wi * 2)) * L * 0.025 : 0;
      w.g.position.set(wx, bob - kneel * L * 0.04, wz);
      w.g.rotation.z = kneel * 0.45;
    }
  }

  return { group, beacon, frontWheels: wh.frontWheels, wheels: wh.wheels, updateTruck };
}

// Kart-series trackside marshal post: low-poly stand with a flag-light panel that mirrors the displayed flag.
const FLAG_HEX = { green: 0x22c55e, yellow: 0xfacc15, double_yellow: 0xfacc15 };
export function buildMarshalPostMesh(u) {
  const group = new THREE.Group();
  const baseMat = makeStdMat(0x4b5563, 0.8, 0.1), hutMat = makeStdMat(0xe5e7eb, 0.7, 0.05), roofMat = makeStdMat(0xdc2626, 0.6, 0.08);
  const panelMat = new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x16a34a, emissiveIntensity: 1.6, roughness: 0.3 });
  addBox(group, 1.5 * u, 0.12 * u, 1.9 * u, baseMat, 0, 0.06 * u, 0);
  addBox(group, 0.8 * u, 1.35 * u, 0.9 * u, hutMat, -0.25 * u, 0.80 * u, 0.4 * u);
  addBox(group, 1.0 * u, 0.08 * u, 1.1 * u, roofMat, -0.25 * u, 1.52 * u, 0.4 * u);
  addBox(group, 0.06 * u, 1.6 * u, 0.06 * u, baseMat, 0.35 * u, 0.9 * u, -0.7 * u);
  const panel = new THREE.Mesh(new THREE.BoxGeometry(0.06 * u, 0.5 * u, 0.7 * u), panelMat);
  panel.position.set(0.35 * u, 1.55 * u, -0.7 * u);
  group.add(panel);
  return { group, update: flag => { const hex = FLAG_HEX[flag] || FLAG_HEX.green; panelMat.color.setHex(hex); panelMat.emissive.setHex(hex); } };
}

// Low-poly marshal in a high-vis vest with a waving flag arm; legs bob with the jog/push stride.
export function buildMarshalMesh(u) {
  const group = new THREE.Group(), body = new THREE.Group();
  const vestMat = makeStdMat(0xff6b00, 0.7, 0.05), pantMat = makeStdMat(0x1e242c, 0.85, 0.05), helmMat = makeStdMat(0xf8fafc, 0.35, 0.1), poleMat = makeStdMat(0x9ca3af, 0.5, 0.3);
  const flagMat = new THREE.MeshStandardMaterial({ color: 0x22c55e, roughness: 0.7, side: THREE.DoubleSide });
  addBox(body, 0.22 * u, 0.80 * u, 0.30 * u, pantMat, 0, 0.40 * u, 0);
  addBox(body, 0.24 * u, 0.58 * u, 0.42 * u, vestMat, 0, 1.09 * u, 0);
  addBox(body, 0.22 * u, 0.22 * u, 0.22 * u, helmMat, 0, 1.50 * u, 0);
  const arm = new THREE.Group();
  arm.position.set(0, 1.32 * u, 0.26 * u);
  addBox(arm, 0.03 * u, 0.9 * u, 0.03 * u, poleMat, 0, 0.45 * u, 0);
  const flag = new THREE.Mesh(new THREE.BoxGeometry(0.02 * u, 0.36 * u, 0.5 * u), flagMat);
  flag.position.set(0, 0.74 * u, 0.25 * u);
  arm.add(flag);
  body.add(arm);
  group.add(body);
  return {
    group,
    update: (m, fxT) => {
      const hex = FLAG_HEX[m.flag] || FLAG_HEX.green;
      flagMat.color.setHex(hex);
      const working = m.state === 'jog_out' || m.state === 'pulling' || m.state === 'jog_back';
      arm.visible = !working;
      const amp = m.flag === 'green' ? 0.25 : 0.7, rate = m.flag === 'green' ? 4 : 9;
      arm.rotation.x = Math.sin(fxT * rate + m.id * 1.7) * amp;
      arm.rotation.z = m.flag === 'double_yellow' ? -0.25 : 0;
      body.position.y = working ? Math.abs(Math.sin((m.stride || 0) * 2)) * 0.05 * u : 0;
    },
  };
}
