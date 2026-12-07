// Procedural 3D LMP2/LMDh endurance prototype ('proto') part builders.
import * as THREE from 'three';
import { registerCarPart } from './cars3d-openwheel.js';
import {
  setShadow,
  makeStdMat,
  buildLoftedHull,
  makeFacetedRing,
  buildWingBladeGeo,
  buildExtrudedPlateGeo,
  addBox,
  addCyl,
  addStandardWheels,
  addWheelArches,
} from './cars3d-geom.js';

export function registerProtoParts() {
  const kind = 'proto';

  // 1. Body: sculpted lofted central tub, twin front/rear wheel-arch pontoons,
  // sidepod radiator inlets, tall shark fin, LED endurance headlights, livery stripes, and number decals.
  registerCarPart(kind, 'body', 'default', ctx => {
    const { L, W, m, mat1, mat2, numMat, mats } = ctx;
    const g = new THREE.Group();

    // Central LMP2/LMDh monocoque tub
    const tubStations = [
      { x: -L * 0.46, pts: makeFacetedRing(L * 0.025, L * 0.095, W * 0.140, W * 0.115) },
      { x: -L * 0.30, pts: makeFacetedRing(L * 0.020, L * 0.135, W * 0.195, W * 0.165) },
      { x: -L * 0.08, pts: makeFacetedRing(L * 0.018, L * 0.145, W * 0.220, W * 0.190, 0, 0.72, 0.02) },
      { x:  L * 0.12, pts: makeFacetedRing(L * 0.018, L * 0.138, W * 0.195, W * 0.165, 0, 0.72, 0.02) },
      { x:  L * 0.28, pts: makeFacetedRing(L * 0.020, L * 0.110, W * 0.145, W * 0.118) },
      { x:  L * 0.42, pts: makeFacetedRing(L * 0.022, L * 0.078, W * 0.095, W * 0.072) },
      { x:  L * 0.49, pts: makeFacetedRing(L * 0.024, L * 0.048, W * 0.062, W * 0.044) },
    ];
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(tubStations, { smooth: 3 }), mat1)));

    // Prominent twin sculpted front & rear wheel-arch pontoons (raised over wheel wells)
    const zPontoon = W * 0.345;
    addWheelArches(g, m.xF, m.xR, W * 0.455, m.rF, m.rR, W * 0.052, mat1, mats.carbon);
    for (const sgn of [-1, 1]) {
      const pontoonStations = [
        { x: -L * 0.45, pts: makeFacetedRing(L * 0.028, L * 0.125, W * 0.085, W * 0.068) },
        { x: -L * 0.32, pts: makeFacetedRing(m.rR * 1.25, L * 0.168, W * 0.095, W * 0.095, 0, 0.72, 0.03) },
        { x: -L * 0.16, pts: makeFacetedRing(L * 0.022, L * 0.138, W * 0.115, W * 0.098) },
        { x:  L * 0.02, pts: makeFacetedRing(L * 0.020, L * 0.124, W * 0.115, W * 0.095) },
        { x:  L * 0.16, pts: makeFacetedRing(L * 0.020, L * 0.132, W * 0.115, W * 0.098) },
        { x:  L * 0.32, pts: makeFacetedRing(m.rF * 1.25, L * 0.158, W * 0.095, W * 0.095, 0, 0.72, 0.03) },
        { x:  L * 0.44, pts: makeFacetedRing(L * 0.026, L * 0.105, W * 0.088, W * 0.068) },
        { x:  L * 0.49, pts: makeFacetedRing(L * 0.026, L * 0.062, W * 0.055, W * 0.038) },
      ];
      const pontoon = setShadow(new THREE.Mesh(buildLoftedHull(pontoonStations, { smooth: 3 }), mat1));
      pontoon.position.z = sgn * zPontoon;
      g.add(pontoon);

      // Sidepod radiator inlet & carbon backing
      addBox(g, L * 0.035, L * 0.055, W * 0.115, mats.carbon, L * 0.09, L * 0.072, sgn * W * 0.27);
      addBox(g, L * 0.015, L * 0.048, W * 0.102, mats.dark, L * 0.102, L * 0.072, sgn * W * 0.27);

      // Recessed LED endurance headlights on front pontoons
      const hlMat = makeStdMat(0xf5f9ff, 0.15, 0.1, {
        emissive: 0xe6f2ff,
        emissiveIntensity: 1.4,
      });
      addBox(g, L * 0.022, L * 0.018, W * 0.062, mats.dark, L * 0.448, L * 0.088, sgn * zPontoon, 0, 0, -0.35);
      addBox(g, L * 0.014, L * 0.012, W * 0.048, hlMat, L * 0.456, L * 0.089, sgn * zPontoon, 0, 0, -0.35);

      // Livery accent stripe along pontoon shoulder
      addBox(g, L * 0.62, L * 0.008, W * 0.028, mat2, -L * 0.02, L * 0.132, sgn * (zPontoon - W * 0.035));

      // Side number decal
      const sideNumGeo = new THREE.PlaneGeometry(L * 0.072, L * 0.048);
      if (sgn < 0) sideNumGeo.rotateY(Math.PI);
      const sideNum = new THREE.Mesh(sideNumGeo, numMat);
      sideNum.position.set(-L * 0.02, L * 0.082, sgn * (zPontoon + W * 0.126));
      sideNum.userData.numDecal = true;
      g.add(sideNum);
    }

    // Tall LMP2/LMDh dorsal shark fin
    const finPts = [
      [-L * 0.06, L * 0.165],
      [-L * 0.18, L * 0.235],
      [-L * 0.39, L * 0.220],
      [-L * 0.44, L * 0.125],
      [-L * 0.06, L * 0.125],
    ];
    const finGeo = buildExtrudedPlateGeo(finPts, W * 0.014);
    const fin = setShadow(new THREE.Mesh(finGeo, mat1));
    g.add(fin);
    addBox(g, L * 0.24, L * 0.014, W * 0.018, mat2, -L * 0.24, L * 0.222, 0);

    // Center nose livery accent stripe & nose number decal
    addBox(g, L * 0.24, L * 0.004, W * 0.055, mat2, L * 0.33, L * 0.098, 0, 0, 0, -0.22);
    const noseNumGeo = new THREE.PlaneGeometry(L * 0.068, L * 0.068);
    noseNumGeo.rotateX(-Math.PI / 2);
    noseNumGeo.rotateY(Math.PI / 2);
    const noseNum = new THREE.Mesh(noseNumGeo, numMat);
    noseNum.position.set(L * 0.31, L * 0.106, 0);
    noseNum.rotation.z = -0.22;
    noseNum.userData.numDecal = true;
    g.add(noseNum);

    return g;
  });

  // 2. Splitter: frontBumperPivot at (L * 0.475, m.rF * 0.30, 0) with sculpted LMP carbon front splitter,
  // raised center nose keel, and twin dive planes.
  registerCarPart(kind, 'splitter', 'default', ctx => {
    const { L, W, m, mats } = ctx;
    const g = new THREE.Group();

    const frontBumperPivot = new THREE.Group();
    frontBumperPivot.position.set(L * 0.475, m.rF * 0.30, 0);

    // Wide carbon front splitter lip
    addBox(frontBumperPivot, L * 0.085, L * 0.010, W * 0.94, mats.carbon, -L * 0.01, -L * 0.006, 0);
    // Raised center nose keel
    addBox(frontBumperPivot, L * 0.070, L * 0.026, W * 0.16, mats.carbon, -L * 0.015, L * 0.012, 0, 0, 0, -0.15);

    // Twin front dive planes (canards)
    for (const sgn of [-1, 1]) {
      addBox(frontBumperPivot, L * 0.055, L * 0.006, W * 0.14, mats.carbon, -L * 0.01, L * 0.028, sgn * W * 0.42, sgn * 0.12, 0, -0.22);
    }

    g.userData.frontBumperPivot = frontBumperPivot;
    g.add(frontBumperPivot);
    return g;
  });

  // 3. Cockpit: low teardrop endurance bubble canopy with narrow roof scoop and dark interior tub.
  registerCarPart(kind, 'cockpit', 'default', ctx => {
    const { L, W, mat1, mat2, mats } = ctx;
    const g = new THREE.Group();

    // Dark interior tub base
    addBox(g, L * 0.24, L * 0.045, W * 0.24, mats.dark, L * 0.01, L * 0.125, 0);

    // Faceted low-drag endurance teardrop canopy (matches open-wheel/LMH faceted style)
    const canopyStations = [
      { x: -L * 0.16, pts: makeFacetedRing(L * 0.132, L * 0.168, W * 0.135, W * 0.085, 0, 0.72, 0.02) },
      { x: -L * 0.04, pts: makeFacetedRing(L * 0.132, L * 0.208, W * 0.175, W * 0.120, 0, 0.72, 0.03) },
      { x:  L * 0.07, pts: makeFacetedRing(L * 0.132, L * 0.198, W * 0.170, W * 0.115, 0, 0.72, 0.03) },
      { x:  L * 0.18, pts: makeFacetedRing(L * 0.128, L * 0.142, W * 0.130, W * 0.095, 0, 0.74, 0.02) },
    ];
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(canopyStations, { smooth: 3 }), mats.glass)));

    // Narrow roof scoop / airbox
    addBox(g, L * 0.12, L * 0.026, W * 0.062, mat1, -L * 0.04, L * 0.205, 0);
    addBox(g, L * 0.02, L * 0.018, W * 0.046, mats.dark, L * 0.022, L * 0.205, 0);
    addBox(g, L * 0.10, L * 0.006, W * 0.036, mat2, -L * 0.04, L * 0.220, 0);

    return g;
  });

  // 4. Rear Wing: swan-neck carbon mounts, wide cambered airfoil blade, and tall LMP endplates.
  registerCarPart(kind, 'rearWing', 'default', ctx => {
    const { L, W, mat2, mats } = ctx;
    const g = new THREE.Group();

    const wingX = -L * 0.435;
    const wingY = L * 0.225;
    const span = W * 0.92;

    // Wide cambered airfoil blade
    const bladeGeo = buildWingBladeGeo(span, L * 0.105, L * 0.016, 0.12);
    const blade = setShadow(new THREE.Mesh(bladeGeo, mats.carbon));
    blade.position.set(wingX, wingY, 0);
    g.add(blade);

    // Accent trailing flap
    addBox(g, L * 0.022, L * 0.007, span * 0.98, mat2, wingX - L * 0.044, wingY + L * 0.010, 0, 0, 0, 0.24);

    // Swan-neck carbon mounts
    for (const sgn of [-1, 1]) {
      const zMount = sgn * W * 0.14;
      addBox(g, L * 0.018, L * 0.105, W * 0.014, mats.carbon, wingX + L * 0.032, wingY - L * 0.045, zMount, 0, 0, -0.18);
      addBox(g, L * 0.055, L * 0.014, W * 0.014, mats.carbon, wingX + L * 0.010, wingY + L * 0.012, zMount);
    }

    // Tall LMP endplates
    const epPts = [
      [wingX + L * 0.065, wingY + L * 0.032],
      [wingX - L * 0.065, wingY + L * 0.032],
      [wingX - L * 0.075, wingY - L * 0.095],
      [wingX + L * 0.035, wingY - L * 0.095],
    ];
    const epGeo = buildExtrudedPlateGeo(epPts, W * 0.010);
    for (const sgn of [-1, 1]) {
      const ep = setShadow(new THREE.Mesh(epGeo, mats.carbon));
      ep.position.z = sgn * (span * 0.5 + W * 0.005);
      g.add(ep);
    }

    return g;
  });

  // 5. Diffuser: deep rear carbon Venturi diffuser with strakes, center rain light, and rear exhaust outlets.
  registerCarPart(kind, 'diffuser', 'default', ctx => {
    const { L, W, mats } = ctx;
    const g = new THREE.Group();

    // Deep rear Venturi diffuser ramp
    addBox(g, L * 0.125, L * 0.010, W * 0.56, mats.carbon, -L * 0.435, L * 0.038, 0, 0, 0, -0.28);

    // Vertical diffuser strakes
    for (const sgn of [-1, -0.5, 0, 0.5, 1]) {
      addBox(g, L * 0.115, L * 0.038, W * 0.010, mats.carbon, -L * 0.44, L * 0.036, sgn * W * 0.24);
    }

    // Center glowing rain light
    const rlMat = makeStdMat(0xff1a10, 0.25, 0.1, {
      emissive: 0xff1100,
      emissiveIntensity: 1.2,
    });
    const rl = new THREE.Mesh(new THREE.BoxGeometry(L * 0.014, L * 0.024, W * 0.034), rlMat);
    rl.position.set(-L * 0.492, L * 0.068, 0);
    rl.userData.rainLight = true;
    g.add(rl);
    g.userData.rainLightMesh = rl;

    // Rear exhaust outlets
    for (const sgn of [-1, 1]) {
      const ex = addCyl(g, L * 0.016, L * 0.018, L * 0.045, mats.exhaust, -L * 0.475, L * 0.064, sgn * W * 0.075, 0, 0, Math.PI / 2);
      ex.userData.exhaust = true;
    }

    return g;
  });

  // 6. Wheels: standard 7-spoke white-compound endurance wheels
  registerCarPart(kind, 'wheels', 'default', ctx => {
    const { m, mat2 } = ctx;
    const g = new THREE.Group();
    const wh = addStandardWheels(g, m.xF, m.xR, m.zWheel, m.rF, m.rR, m.wF, m.wR, {
      spokes: 7,
      compound: 'white',
      nutMat: mat2,
    });
    g.userData.wheels = wh.wheels;
    g.userData.frontWheels = wh.frontWheels;
    return g;
  });
}
