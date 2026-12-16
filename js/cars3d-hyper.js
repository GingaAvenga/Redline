// LMH / Hypercar endurance flagship 3D modular part builders (CLOSED_AERO_SLOTS).
import * as THREE from 'three';
import { registerCarPart } from './cars3d-openwheel.js';
import {
  setShadow,
  makeStdMat,
  buildLoftedHull,
  makeSmoothRing,
  addRoundedEnds,
  addConformalLight,
  buildWingBladeGeo,
  buildExtrudedPlateGeo,
  addBox,
  addCyl,
  addStandardWheels,
  addSmoothWheelWells,
  addTaillightCluster,
} from './cars3d-geom.js';

export function registerHyperParts() {
  const kind = 'hyper';

  // 1. Body: sculpted LMH aero-bridge fenders, undercut side channels, dorsal shark fin, LED blades, livery & decals
  registerCarPart(kind, 'body', 'default', ctx => {
    const { L, W, m, mat1, mat2, numMat, mats } = ctx;
    const g = new THREE.Group();

    // Central low-slung LMH monocoque spine & rounded nose
    const spineStations = addRoundedEnds([
      { x: -L * 0.45, pts: makeSmoothRing(L * 0.025, L * 0.095, W * 0.165, W * 0.135, 0, { power: 2.5 }) },
      { x: -L * 0.30, pts: makeSmoothRing(L * 0.024, L * 0.125, W * 0.212, W * 0.175, 0, { power: 2.5 }) },
      { x: -L * 0.10, pts: makeSmoothRing(L * 0.022, L * 0.132, W * 0.205, W * 0.168, 0, { power: 2.5 }) },
      { x:  L * 0.12, pts: makeSmoothRing(L * 0.024, L * 0.120, W * 0.205, W * 0.168, 0, { power: 2.5 }) },
      { x:  L * 0.30, pts: makeSmoothRing(L * 0.028, L * 0.095, W * 0.172, W * 0.135, 0, { power: 2.4 }) },
      { x:  L * 0.43, pts: makeSmoothRing(L * 0.030, L * 0.065, W * 0.142, W * 0.105, 0, { power: 2.4 }) },
      { x:  L * 0.48, pts: makeSmoothRing(L * 0.026, L * 0.044, W * 0.105, W * 0.075, 0, { power: 2.3 }) },
    ], L * 0.015, L * 0.020);
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(spineStations, { smooth: 3 }), mat1)));

    // Sculpted smooth 24-pt aero-bridge fenders (left & right) with conformal LED light-blades
    addSmoothWheelWells(g, m.xF, m.xR, W * 0.455, m.rF, m.rR, W * 0.085, mats.carbon);
    for (const sgn of [-1, 1]) {
      const fz = sgn * W * 0.345;
      const fenderStations = addRoundedEnds([
        { x: -L * 0.44, pts: makeSmoothRing(L * 0.032, L * 0.118, W * 0.108, W * 0.088, fz, { power: 2.6 }) },
        { x: -L * 0.315, pts: makeSmoothRing(m.rR * 1.25, L * 0.145, W * 0.105, W * 0.100, fz, { power: 2.4 }) },
        { x: -L * 0.14, pts: makeSmoothRing(L * 0.030, L * 0.112, W * 0.108, W * 0.088, fz * 0.94, { power: 2.6 }) },
        { x:  L * 0.14, pts: makeSmoothRing(L * 0.028, L * 0.105, W * 0.108, W * 0.086, fz * 0.94, { power: 2.6 }) },
        { x:  L * 0.315, pts: makeSmoothRing(m.rF * 1.25, L * 0.138, W * 0.105, W * 0.100, fz, { power: 2.4 }) },
        { x:  L * 0.44, pts: makeSmoothRing(L * 0.030, L * 0.090, W * 0.108, W * 0.086, fz * 0.96, { power: 2.5 }) },
      ], L * 0.018, L * 0.024);
      g.add(setShadow(new THREE.Mesh(buildLoftedHull(fenderStations, { smooth: 3 }), mat1)));

      // Stylized aggressive LMH fang-blade LED headlights tapering along the curved fender crest
      const hIn = t => -0.02 - 0.12 * Math.sin(t * Math.PI * 0.78);
      const hOut = t => 0.04 + 0.13 * Math.sin(t * Math.PI * 0.72);
      addConformalLight(g, fenderStations, L * 0.375, L * 0.458, sgn > 0 ? hIn : t => -hOut(t), sgn > 0 ? hOut : t => -hIn(t), L, {
        type: 'head', style: 'hyper', drlColor: 0xe8f8ff, drlEmissive: 0xaee6ff, accentColor: 0xffffff, accentEmissive: 0xe6f6ff, intensity: 2.8,
      });

      // Undercut carbon sidepod floor-skirts & cooling intake recesses
      addBox(g, L * 0.36, L * 0.016, W * 0.11, mats.carbon, -L * 0.01, L * 0.022, sgn * W * 0.36);
      addBox(g, L * 0.08, L * 0.052, W * 0.075, mats.carbonDark, L * 0.08, L * 0.068, sgn * W * 0.33, 0, sgn * -0.14, 0);

      // Fender-top louver vents (carbon)
      for (let i = 0; i < 3; i++) {
        addBox(g, L * 0.022, L * 0.004, W * 0.065, mats.carbonDark, m.xF + L * (0.04 - i * 0.028), L * 0.136, fz, 0, 0, -0.14);
      }
    }

    // Aggressive LMH dorsal shark fin (extruded plate)
    const finPts = [
      [-L * 0.06, L * 0.14],
      [-L * 0.06, L * 0.22],
      [-L * 0.42, L * 0.215],
      [-L * 0.46, L * 0.115],
      [-L * 0.36, L * 0.115],
    ];
    const finGeo = buildExtrudedPlateGeo(finPts, W * 0.012, 0);
    const finMesh = setShadow(new THREE.Mesh(finGeo, mat1));
    finMesh.position.z = -W * 0.006;
    g.add(finMesh);

    // Shark fin livery accent stripe
    addBox(g, L * 0.26, L * 0.018, W * 0.014, mat2, -L * 0.24, L * 0.205, 0);

    // Livery stripes along central nose & rear deck
    addBox(g, L * 0.22, L * 0.004, W * 0.052, mat2, L * 0.36, L * 0.082, 0, 0, 0, -0.22);
    addBox(g, L * 0.18, L * 0.004, W * 0.052, mat2, -L * 0.34, L * 0.122, 0, 0, 0, 0.08);

    // Smoked glass-lensed full-width rear LED light bar
    addTaillightCluster(g, -L * 0.460, L * 0.098, 0, L * 0.018, L * 0.016, W * 0.78, 0, 0, 0, { intensity: 2.2 });

    const rain = addBox(g, L * 0.014, L * 0.021, W * 0.035,
      makeStdMat(0x891008, 0.25, 0.1, { emissive: 0xff1100 }), -L * 0.49, L * 0.069, 0);
    rain.userData.rainLight = true;

    // Nose number decal
    const noseNumGeo = new THREE.PlaneGeometry(L * 0.072, L * 0.072);
    noseNumGeo.rotateX(-Math.PI / 2);
    noseNumGeo.rotateY(Math.PI / 2);
    const noseNum = new THREE.Mesh(noseNumGeo, numMat);
    noseNum.position.set(L * 0.34, L * 0.092, 0);
    noseNum.rotation.z = -0.22;
    noseNum.userData.numDecal = true;
    g.add(noseNum);

    // Side number decals on rear fender flanks
    for (const sgn of [-1, 1]) {
      const sideNumGeo = new THREE.PlaneGeometry(L * 0.075, L * 0.055);
      if (sgn < 0) sideNumGeo.rotateY(Math.PI);
      const sideNum = new THREE.Mesh(sideNumGeo, numMat);
      sideNum.position.set(-L * 0.18, L * 0.095, sgn * W * 0.438);
      sideNum.userData.numDecal = true;
      g.add(sideNum);
    }

    return g;
  });

  // 2. Splitter: frontBumperPivot at (L*0.48, m.rF*0.28, 0) with multi-plane carbon splitter, aero flicks & Venturi strakes
  registerCarPart(kind, 'splitter', 'default', ctx => {
    const { L, W, m, mat2, mats } = ctx;
    const g = new THREE.Group();

    const frontBumperPivot = new THREE.Group();
    frontBumperPivot.position.set(L * 0.48, m.rF * 0.28, 0);

    // Main wide carbon splitter blade
    addBox(frontBumperPivot, L * 0.11, L * 0.008, W * 0.94, mats.carbon, -L * 0.01, -m.rF * 0.12, 0);
    // Secondary upper splitter plane / lip
    addBox(frontBumperPivot, L * 0.06, L * 0.006, W * 0.78, mat2, -L * 0.02, -m.rF * 0.04, 0);

    // Front aero flicks (dive planes) & endplate fences
    for (const sgn of [-1, 1]) {
      addBox(frontBumperPivot, L * 0.065, L * 0.006, W * 0.09, mats.carbon, -L * 0.02, m.rF * 0.26, sgn * W * 0.43, sgn * 0.22, 0, -0.12);
      addBox(frontBumperPivot, L * 0.095, L * 0.032, W * 0.010, mats.carbon, -L * 0.015, m.rF * 0.04, sgn * W * 0.47);
      // Under-nose Venturi strakes
      addBox(frontBumperPivot, L * 0.10, L * 0.018, W * 0.010, mats.carbonDark, -L * 0.02, -m.rF * 0.18, sgn * W * 0.16);
      addBox(frontBumperPivot, L * 0.10, L * 0.018, W * 0.010, mats.carbonDark, -L * 0.02, -m.rF * 0.18, sgn * W * 0.30);
    }

    g.userData.frontBumperPivot = frontBumperPivot;
    g.add(frontBumperPivot);
    return g;
  });

  // 3. Cockpit: fighter-jet wrap-around low canopy, sculpted roof airbox intake & carbon mirror stalks
  registerCarPart(kind, 'cockpit', 'default', ctx => {
    const { L, W, mat1, mats } = ctx;
    const g = new THREE.Group();

    const canopyStations = addRoundedEnds([
      { x: -L * 0.12, pts: makeSmoothRing(L * 0.118, L * 0.175, W * 0.155, W * 0.092, 0, { power: 2.2 }) },
      { x:  L * 0.00, pts: makeSmoothRing(L * 0.118, L * 0.198, W * 0.175, W * 0.118, 0, { power: 2.2 }) },
      { x:  L * 0.12, pts: makeSmoothRing(L * 0.115, L * 0.185, W * 0.165, W * 0.108, 0, { power: 2.2 }) },
      { x:  L * 0.22, pts: makeSmoothRing(L * 0.102, L * 0.135, W * 0.135, W * 0.088, 0, { power: 2.2 }) },
    ], L * 0.020, L * 0.020);
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(canopyStations, { smooth: 3 }), mats.glass)));

    // Sculpted roof airbox intake
    addBox(g, L * 0.14, L * 0.038, W * 0.082, mat1, -L * 0.04, L * 0.205, 0);
    addBox(g, L * 0.02, L * 0.026, W * 0.062, mats.carbonDark, L * 0.03, L * 0.205, 0);

    // Carbon mirror stalks & aero mirror pods
    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.025, L * 0.008, W * 0.095, mats.carbon, L * 0.14, L * 0.145, sgn * W * 0.22, 0, 0, 0.18 * sgn);
      addBox(g, L * 0.042, L * 0.020, W * 0.048, mats.carbon, L * 0.135, L * 0.155, sgn * W * 0.27);
    }

    return g;
  });

  // 4. Rear Wing: full-width low-drag LMH dual-element rear wing, sculpted endplates & swan-neck pylons
  registerCarPart(kind, 'rearWing', 'default', ctx => {
    const { L, W, mat1, mat2, mats } = ctx;
    const g = new THREE.Group();

    const wingX = -L * 0.455;
    const wingY = L * 0.225;
    const span = W * 0.94;

    // Main lower plane + upper DRS/flap element
    const mainGeo = buildWingBladeGeo(span, L * 0.085, L * 0.075, L * 0.011, L * 0.004, 0.09, 0.10, 0);
    const mainWing = setShadow(new THREE.Mesh(mainGeo, mats.carbon));
    mainWing.position.set(wingX, wingY, 0);
    g.add(mainWing);

    const flapGeo = buildWingBladeGeo(span * 0.98, L * 0.048, L * 0.044, L * 0.008, L * 0.004, 0.12, 0.26, 0);
    const flapWing = setShadow(new THREE.Mesh(flapGeo, mat2));
    flapWing.position.set(wingX - L * 0.042, wingY + L * 0.024, 0);
    g.add(flapWing);

    // Sculpted endplates
    const epPts = [
      [L * 0.06, -L * 0.065],
      [L * 0.06,  L * 0.045],
      [-L * 0.07, L * 0.045],
      [-L * 0.08, -L * 0.020],
      [-L * 0.03, -L * 0.065],
    ];
    const epGeo = buildExtrudedPlateGeo(epPts, W * 0.010, 0);
    for (const sgn of [-1, 1]) {
      const ep = setShadow(new THREE.Mesh(epGeo, mat1));
      ep.position.set(wingX - L * 0.01, wingY, sgn * span * 0.5 - (sgn > 0 ? W * 0.010 : 0));
      g.add(ep);
    }

    // Swan-neck pylons hanging from above the main plane
    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.075, L * 0.085, W * 0.012, mats.carbon, wingX + L * 0.035, wingY - L * 0.035, sgn * W * 0.12, 0, 0, -0.22);
      addBox(g, L * 0.055, L * 0.012, W * 0.012, mats.carbon, wingX + L * 0.010, wingY + L * 0.012, sgn * W * 0.12);
    }

    return g;
  });

  // 5. Diffuser: aggressive multi-channel carbon Venturi diffuser with twin high-mounted exhaust outlets
  registerCarPart(kind, 'diffuser', 'default', ctx => {
    const { L, W, mats } = ctx;
    const g = new THREE.Group();

    // Angled carbon diffuser tray
    addBox(g, L * 0.14, L * 0.010, W * 0.72, mats.carbon, -L * 0.43, L * 0.038, 0, 0, 0, 0.24);

    // Multi-channel vertical Venturi strakes
    for (const zFrac of [-0.30, -0.18, -0.06, 0.06, 0.18, 0.30]) {
      addBox(g, L * 0.13, L * 0.042, W * 0.010, mats.carbonDark, -L * 0.435, L * 0.036, W * zFrac, 0, 0, 0.14);
    }

    // Twin high-mounted exhaust outlets
    for (const sgn of [-1, 1]) {
      addCyl(g, L * 0.018, L * 0.020, L * 0.05, 12, mats.exhaust, -L * 0.46, L * 0.115, sgn * W * 0.095, 0, 0, Math.PI / 2);
    }

    return g;
  });

  // 6. Wheels: 7-spoke red-compound endurance wheels
  registerCarPart(kind, 'wheels', 'default', ctx => {
    const { m, mat2 } = ctx;
    const g = new THREE.Group();
    const wh = addStandardWheels(g, m.xF, m.xR, m.zWheel, m.rF, m.rR, m.wF, m.wR, {
      spokes: 7,
      compound: 'red',
      nutMat: mat2,
    });
    g.userData.wheels = wh.wheels;
    g.userData.frontWheels = wh.frontWheels;
    return g;
  });
}
