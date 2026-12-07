// Procedural 3D trackside service vehicles: GT safety car and recovery tow truck.
import * as THREE from 'three';
import { CAR } from './data.js';
import {
  setShadow,
  makeStdMat,
  makePaintMat,
  buildLoftedHull,
  makeFacetedRing,
  addBox,
  addCyl,
  addStandardWheels,
  addWheelArches,
  addPillar,
} from './cars3d-geom.js';

export function buildSafetyCarRig(L, buildCarMesh) {
  const built = buildCarMesh('gt', L, 0xe8edf3, 0x0f172a, { num: 0 });
  const W = L * ((CAR.gt && CAR.gt.w) || 0.47);
  const carbonMat = makeStdMat(0x16191f, 0.42, 0.25);
  const redTrimMat = makeStdMat(0xe3261b, 0.35, 0.18);
  const ledMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    emissive: 0xe0f2fe,
    emissiveIntensity: 2.2,
    roughness: 0.15,
  });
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

  // Red front splitter accent lip flush with GT nose
  addBox(built.group, L * 0.036, L * 0.008, W * 0.86, redTrimMat, L * 0.456, L * 0.030, 0);

  // Brighter LED DRL headlight bars
  for (const sgn of [-1, 1]) {
    addBox(built.group, L * 0.038, L * 0.012, W * 0.095, ledMat, L * 0.426, L * 0.105, sgn * W * 0.288, 0, sgn * -0.24, -0.26);
  }

  // Sculpted aerodynamic roof lightbar pylon + dual-zone amber/green LED beacon bar flush on curved GT roof
  const pylonStations = [
    { x: -L * 0.09, pts: makeFacetedRing(L * 0.254, L * 0.278, W * 0.22, W * 0.18, 0, 0.72, 0.03) },
    { x: -L * 0.02, pts: makeFacetedRing(L * 0.258, L * 0.282, W * 0.24, W * 0.19, 0, 0.72, 0.03) },
    { x:  L * 0.03, pts: makeFacetedRing(L * 0.252, L * 0.272, W * 0.20, W * 0.15, 0, 0.72, 0.02) },
  ];
  built.group.add(setShadow(new THREE.Mesh(buildLoftedHull(pylonStations), carbonMat)));

  const beacon = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.056, L * 0.030, W * 0.50), beaconMat));
  beacon.position.set(-L * 0.03, L * 0.292, 0);
  built.group.add(beacon);

  for (const sgn of [-1, 1]) {
    addBox(built.group, L * 0.058, L * 0.026, W * 0.09, greenLedMat, -L * 0.03, L * 0.292, sgn * W * 0.21);
    addBox(built.group, L * 0.018, L * 0.014, W * 0.075, beaconMat, -L * 0.458, L * 0.118, sgn * W * 0.18);
  }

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
  const matGlass = makeStdMat(0x0f172a, 0.12, 0.4);
  const headLed = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xfff5d6,
    emissiveIntensity: 2.0,
    roughness: 0.2,
  });
  const tailRed = new THREE.MeshStandardMaterial({
    color: 0xdc2626,
    emissive: 0xef4444,
    emissiveIntensity: 1.4,
    roughness: 0.25,
  });

  const r = L * 0.076;
  const xF = L * 0.305;
  const xR = -L * 0.300;
  const wh = addStandardWheels(group, xF, xR, W * 0.415, r, r, W * 0.145, W * 0.165, {
    spokes: 6,
    compound: 'gray',
  });
  addWheelArches(group, xF, xR, W * 0.455, r, r, W * 0.048, matStripe, matBed);

  // Sculpted lower cab & sloped hood (tight front overhang)
  const lowerStations = [
    { x: L * 0.04, pts: makeFacetedRing(r * 0.55, L * 0.175, W * 0.44, W * 0.42, 0, 0.78, 0.02) },
    { x: L * 0.22, pts: makeFacetedRing(r * 0.55, L * 0.172, W * 0.44, W * 0.42, 0, 0.78, 0.02) },
    { x: L * 0.305, pts: makeFacetedRing(r * 0.58, L * 0.165, W * 0.36, W * 0.42, 0, 0.76, 0.02) },
    { x: L * 0.42, pts: makeFacetedRing(r * 0.60, L * 0.152, W * 0.42, W * 0.39, 0, 0.76, 0.02) },
    { x: L * 0.465, pts: makeFacetedRing(r * 0.62, L * 0.132, W * 0.39, W * 0.36, 0, 0.76, 0.015) },
  ];
  group.add(setShadow(new THREE.Mesh(buildLoftedHull(lowerStations), matCab)));

  // Curved upper cab greenhouse + painted roof & pillars
  const cabGlassStations = [
    { x: L * 0.045, pts: makeFacetedRing(L * 0.170, L * 0.268, W * 0.405, W * 0.360, 0, 0.76, 0.020) },
    { x: L * 0.145, pts: makeFacetedRing(L * 0.170, L * 0.276, W * 0.410, W * 0.362, 0, 0.74, 0.028) },
    { x: L * 0.220, pts: makeFacetedRing(L * 0.170, L * 0.268, W * 0.405, W * 0.356, 0, 0.74, 0.024) },
    { x: L * 0.285, pts: makeFacetedRing(L * 0.168, L * 0.178, W * 0.395, W * 0.362, 0, 0.76, 0.015) },
  ];
  group.add(setShadow(new THREE.Mesh(buildLoftedHull(cabGlassStations), matGlass)));

  const cabRoofStations = [
    { x: L * 0.040, pts: makeFacetedRing(L * 0.265, L * 0.280, W * 0.368, W * 0.356, 0, 0.76, 0.020) },
    { x: L * 0.145, pts: makeFacetedRing(L * 0.274, L * 0.288, W * 0.372, W * 0.358, 0, 0.74, 0.028) },
    { x: L * 0.222, pts: makeFacetedRing(L * 0.266, L * 0.278, W * 0.364, W * 0.352, 0, 0.74, 0.022) },
  ];
  group.add(setShadow(new THREE.Mesh(buildLoftedHull(cabRoofStations), matCab)));

  // Seamless cab arch: A-pillar -> roof rail -> rear cab pillar
  for (const sgn of [-1, 1]) {
    const a0 = [L * 0.282, L * 0.168, sgn * W * 0.395];
    const a1 = [L * 0.218, L * 0.268, sgn * W * 0.354];
    const rMid = [L * 0.145, L * 0.276, sgn * W * 0.360];
    const c1 = [L * 0.048, L * 0.268, sgn * W * 0.358];
    const c0 = [L * 0.048, L * 0.168, sgn * W * 0.406];
    addPillar(group, ...a0, ...a1, L * 0.0090, matCab, 0.08);
    addPillar(group, ...a1, ...rMid, L * 0.0090, matCab, 0.06);
    addPillar(group, ...rMid, ...c1, L * 0.0090, matCab, 0.06);
    addPillar(group, ...c0, ...c1, L * 0.0105, matCab, 0.08);
  }

  // Dark hazard stripe along cab sides
  addBox(group, L * 0.40, L * 0.022, W * 0.88, matStripe, L * 0.24, L * 0.115, 0);

  // Compact chrome grille + bull-bar + LED headlights
  addBox(group, L * 0.016, L * 0.058, W * 0.52, matChrome, L * 0.466, L * 0.105, 0);
  addBox(group, L * 0.024, L * 0.040, W * 0.80, matChrome, L * 0.478, L * 0.072, 0);
  for (const sgn of [-1, 1]) {
    addBox(group, L * 0.024, L * 0.026, W * 0.13, headLed, L * 0.464, L * 0.112, sgn * W * 0.31);
    addCyl(group, L * 0.011, L * 0.011, L * 0.22, 8, matChrome, L * 0.02, L * 0.215, sgn * W * 0.44);
    addBox(group, L * 0.024, L * 0.044, L * 0.032, matStripe, L * 0.24, L * 0.215, sgn * W * 0.455);
  }

  // Flatbed + headache rack + side toolboxes + tail lights
  addBox(group, L * 0.50, L * 0.048, W * 0.90, matBed, -L * 0.21, L * 0.105, 0);
  addBox(group, L * 0.034, L * 0.165, W * 0.84, matStripe, L * 0.025, L * 0.195, 0);
  for (const sgn of [-1, 1]) {
    addBox(group, L * 0.44, L * 0.055, W * 0.09, matStripe, -L * 0.20, L * 0.138, sgn * W * 0.405);
    addBox(group, L * 0.020, L * 0.026, W * 0.12, tailRed, -L * 0.462, L * 0.108, sgn * W * 0.34);
  }

  // Amber roof lightbar (beacon)
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xff9500,
    emissive: 0xff8000,
    emissiveIntensity: 3.2,
    roughness: 0.22,
  });
  const beacon = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.058, L * 0.036, W * 0.56), beaconMat));
  beacon.position.set(L * 0.135, L * 0.306, 0);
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
