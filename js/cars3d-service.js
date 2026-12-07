// Procedural 3D service vehicles: GT safety car and trackside recovery tow truck.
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
} from './cars3d-geom.js';

export function buildSafetyCarRig(L, buildCarMesh) {
  const built = buildCarMesh('gt', L, 0xe8edf3, 0x0f172a, { num: 0 });
  const W = L * ((CAR.gt && CAR.gt.w) || 0.47);
  const rF = L * 0.088;
  const carbonMat = makeStdMat(0x16191f, 0.42, 0.25);
  const redTrimMat = makeStdMat(0xe3261b, 0.35, 0.18);
  const slateTrimMat = makeStdMat(0x0f172a, 0.38, 0.22);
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
  const strobeRedMat = new THREE.MeshStandardMaterial({
    color: 0xff2a2a,
    emissive: 0xef4444,
    emissiveIntensity: 2.4,
    roughness: 0.2,
  });

  // Front carbon splitter trim & red accent lip aligned to lower GT proportions (rF = L * 0.088)
  addBox(built.group, L * 0.085, L * 0.014, W * 1.04, carbonMat, L * 0.475, rF * 0.42, 0);
  addBox(built.group, L * 0.055, L * 0.011, W * 0.98, redTrimMat, L * 0.445, rF * 0.56, 0);
  for (const sgn of [-1, 1]) {
    // Bright LED DRL headlights
    addBox(built.group, L * 0.042, L * 0.024, W * 0.18, ledMat, L * 0.44, rF * 1.38, sgn * W * 0.33);
    // Front dive planes
    addBox(built.group, L * 0.055, L * 0.01, W * 0.11, carbonMat, L * 0.43, rF * 0.85, sgn * W * 0.47, 0, sgn * 0.18, 0);
  }

  // Livery roof & hood trim
  addBox(built.group, L * 0.24, L * 0.008, W * 0.16, slateTrimMat, L * 0.26, rF * 1.72, 0);
  addBox(built.group, L * 0.22, L * 0.009, W * 0.04, redTrimMat, L * 0.26, rF * 1.725, 0);
  addBox(built.group, L * 0.18, L * 0.008, W * 0.22, slateTrimMat, -L * 0.03, rF * 2.86, 0);

  // Sculpted aerodynamic roof lightbar pylon + dual-zone amber/green LED beacon bar
  addBox(built.group, L * 0.075, L * 0.028, W * 0.32, carbonMat, -L * 0.04, rF * 3.04, 0);
  const beacon = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.07, L * 0.04, W * 0.54), beaconMat));
  beacon.position.set(-L * 0.04, rF * 3.34, 0);
  built.group.add(beacon);
  for (const sgn of [-1, 1]) {
    addBox(built.group, L * 0.068, L * 0.038, W * 0.12, greenLedMat, -L * 0.04, rF * 3.34, sgn * W * 0.22);
    addBox(built.group, L * 0.074, L * 0.042, W * 0.03, carbonMat, -L * 0.04, rF * 3.34, sgn * W * 0.28);
  }

  // Rear safety-car strobes & red wing endplate accents
  for (const sgn of [-1, 1]) {
    addBox(built.group, L * 0.024, L * 0.022, W * 0.12, strobeRedMat, -L * 0.485, rF * 1.45, sgn * W * 0.28);
    addBox(built.group, L * 0.022, L * 0.018, W * 0.08, beaconMat, -L * 0.485, rF * 1.45, sgn * W * 0.16);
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

  const r = L * 0.082;
  const wh = addStandardWheels(group, L * 0.32, -L * 0.30, W * 0.42, r, r, W * 0.15, W * 0.17, {
    spokes: 6,
    compound: 'gray',
  });

  // Lofted cab and sloped hood
  const cabStations = [
    { x: L * 0.05, pts: makeFacetedRing(r * 0.85, r * 2.55, W * 0.43, W * 0.39, 0, 0.78, 0.04) },
    { x: L * 0.22, pts: makeFacetedRing(r * 0.85, r * 2.55, W * 0.44, W * 0.39, 0, 0.78, 0.04) },
    { x: L * 0.28, pts: makeFacetedRing(r * 0.85, r * 2.42, W * 0.44, W * 0.38, 0, 0.76, 0.04) },
    { x: L * 0.32, pts: makeFacetedRing(r * 0.85, r * 1.88, W * 0.43, W * 0.38, 0, 0.76, 0.03) },
    { x: L * 0.47, pts: makeFacetedRing(r * 0.88, r * 1.66, W * 0.41, W * 0.36, 0, 0.74, 0.03) },
  ];
  const cabGeo = buildLoftedHull(cabStations, { capFront: true, capRear: true });
  const cabMesh = setShadow(new THREE.Mesh(cabGeo, matCab));
  group.add(cabMesh);

  // Dark rocker stripe along cab & hood
  addBox(group, L * 0.42, L * 0.03, W * 0.89, matStripe, L * 0.26, r * 1.18, 0);

  // Chrome front grille, bumper, and bull-bar
  addBox(group, L * 0.025, L * 0.068, W * 0.62, matChrome, L * 0.475, r * 1.32, 0);
  addBox(group, L * 0.05, L * 0.045, W * 0.90, matChrome, L * 0.485, r * 0.92, 0);
  addBox(group, L * 0.03, L * 0.08, W * 0.68, matChrome, L * 0.505, r * 1.16, 0);

  // Raked windshield & side windows
  addBox(group, L * 0.09, L * 0.085, W * 0.74, matGlass, L * 0.29, r * 2.15, 0, 0, 0, -0.32);
  for (const sgn of [-1, 1]) {
    addBox(group, L * 0.14, L * 0.075, W * 0.02, matGlass, L * 0.16, r * 2.12, sgn * W * 0.405);
    // LED headlights
    addBox(group, L * 0.03, L * 0.032, W * 0.15, headLed, L * 0.475, r * 1.32, sgn * W * 0.33);
    // Side mirrors
    addBox(group, L * 0.025, L * 0.055, L * 0.04, matStripe, L * 0.26, r * 2.02, sgn * W * 0.49);
    addBox(group, L * 0.015, L * 0.015, W * 0.08, matChrome, L * 0.26, r * 1.98, sgn * W * 0.45);
    // Twin chrome vertical exhaust stacks
    addCyl(group, L * 0.016, L * 0.016, L * 0.26, 8, matChrome, L * 0.04, r * 2.1, sgn * W * 0.44);
  }

  // Detailed flatbed + headache rack + side toolboxes + rear taillights
  addBox(group, L * 0.55, L * 0.065, W * 0.94, matBed, -L * 0.22, r * 1.08, 0);
  addBox(group, L * 0.04, L * 0.17, W * 0.88, matStripe, L * 0.03, r * 1.85, 0);
  addBox(group, L * 0.025, L * 0.025, W * 0.86, matChrome, L * 0.03, r * 2.45, 0);
  for (const sgn of [-1, 1]) {
    addBox(group, L * 0.46, L * 0.06, L * 0.05, matStripe, -L * 0.22, r * 1.24, sgn * W * 0.44);
    addBox(group, L * 0.02, L * 0.03, W * 0.14, tailRed, -L * 0.495, r * 1.08, sgn * W * 0.34);
  }

  // Amber roof lightbar
  addBox(group, L * 0.075, L * 0.02, W * 0.64, matStripe, L * 0.14, r * 2.58, 0);
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xff9500,
    emissive: 0xff8000,
    emissiveIntensity: 3.2,
    roughness: 0.22,
  });
  const beacon = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.07, L * 0.048, W * 0.60), beaconMat));
  beacon.position.set(L * 0.14, r * 2.74, 0);
  group.add(beacon);

  // Articulated hydraulic wheel-lift tow boom / stinger + crossbar cradle
  const boomPivot = new THREE.Group();
  boomPivot.position.set(-L * 0.38, r * 1.25, 0);
  addBox(boomPivot, L * 0.34, L * 0.055, W * 0.14, matBoom, -L * 0.14, 0, 0);
  addBox(boomPivot, L * 0.06, L * 0.045, W * 0.62, matCab, -L * 0.32, -L * 0.01, 0);
  group.add(boomPivot);

  // Two high-vis recovery workers who exit the cab and hook up the tow strap manually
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
    // Hydraulic boom lowers to hitch the car during work, then lifts slightly while towing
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
