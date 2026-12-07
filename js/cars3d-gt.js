// Modular 6-slot 3D GT3/GT4 closed-aero race car part builders (smooth 24-pt hull + conformal glass/lights).
import * as THREE from 'three';
import { registerCarPart } from './cars3d-openwheel.js';
import {
  setShadow,
  buildLoftedHull,
  makeSmoothRing,
  addRoundedEnds,
  buildSurfacePatch,
  addConformalGlass,
  addConformalLight,
  buildWingBladeGeo,
  buildExtrudedPlateGeo,
  addBox,
  addCyl,
  addStandardWheels,
  addSmoothWheelWells,
} from './cars3d-geom.js';

export function registerGtParts() {
  const kind = 'gt';

  // 1. Body: smooth 24-pt sculpted GT3/GT4 unibody with rounded bumper wraps & conformal lights/grille
  registerCarPart(kind, 'body', 'default', ctx => {
    const { L, W, m, mat1, mat2, numMat, mats } = ctx;
    const g = new THREE.Group();

    const coreStations = [
      { x: -L * 0.450, pts: makeSmoothRing(L * 0.042, L * 0.156, W * 0.415, W * 0.395, 0, { power: 3.0, crown: 0.03 }) },
      { x: -L * 0.375, pts: makeSmoothRing(L * 0.032, L * 0.168, W * 0.455, W * 0.438, 0, { power: 2.8, crown: 0.04 }) },
      { x: -L * 0.305, pts: makeSmoothRing(L * 0.030, L * 0.174, W * 0.365, W * 0.460, 0, { power: 2.7, crown: 0.04, shoulder: 0.64 }) },
      { x: -L * 0.165, pts: makeSmoothRing(L * 0.026, L * 0.170, W * 0.458, W * 0.440, 0, { power: 2.8, crown: 0.04 }) },
      { x:  L * 0.040, pts: makeSmoothRing(L * 0.026, L * 0.164, W * 0.454, W * 0.435, 0, { power: 2.8, crown: 0.04 }) },
      { x:  L * 0.180, pts: makeSmoothRing(L * 0.028, L * 0.160, W * 0.452, W * 0.434, 0, { power: 2.8, crown: 0.04 }) },
      { x:  L * 0.295, pts: makeSmoothRing(L * 0.030, L * 0.156, W * 0.365, W * 0.450, 0, { power: 2.7, crown: 0.04, shoulder: 0.64 }) },
      { x:  L * 0.395, pts: makeSmoothRing(L * 0.030, L * 0.126, W * 0.432, W * 0.402, 0, { power: 2.6, crown: 0.04 }) },
      { x:  L * 0.452, pts: makeSmoothRing(L * 0.032, L * 0.086, W * 0.375, W * 0.335, 0, { power: 2.5, crown: 0.03 }) },
    ];
    const bodyStations = addRoundedEnds(coreStations, L * 0.028, L * 0.034);
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(bodyStations, { smooth: 3 }), mat1)));

    // Smooth dark recessed wheel wells tucked cleanly inside the sculpted fenders
    addSmoothWheelWells(g, m.xF, m.xR, W * 0.455, m.rF, m.rR, W * 0.085, mats.carbon);

    // Conformal curved front radiator grille + hood extractor vent
    const grilleGeo = buildSurfacePatch(bodyStations, L * 0.464, L * 0.484, -0.15, 0.15, { smooth: 3, nu: 6, nv: 10, offset: L * 0.0016 });
    g.add(new THREE.Mesh(grilleGeo, mats.carbon));
    const ventGeo = buildSurfacePatch(bodyStations, L * 0.235, L * 0.335, -0.065, 0.065, { smooth: 3, nu: 6, nv: 6, offset: L * 0.0016 });
    g.add(new THREE.Mesh(ventGeo, mats.carbon));

    // Stylized swept teardrop GT3 headlights (amber DRL boomerang + crisp white twin projectors) & wrap-around dual-blade taillights
    const gtHeadIn = t => 0.132 - 0.056 * Math.sin(t * Math.PI * 0.65);
    const gtHeadOut = t => 0.146 + 0.046 * Math.sin(t * Math.PI * 0.85);
    addConformalLight(g, bodyStations, L * 0.375, L * 0.464, gtHeadIn, gtHeadOut, L, {
      type: 'head', style: 'gt', drlColor: 0xfff3c4, drlEmissive: 0xffc845, accentColor: 0xf4f9ff, accentEmissive: 0xd8ecff, intensity: 2.6,
    });
    addConformalLight(g, bodyStations, L * 0.375, L * 0.464, t => -gtHeadOut(t), t => -gtHeadIn(t), L, {
      type: 'head', style: 'gt', drlColor: 0xfff3c4, drlEmissive: 0xffc845, accentColor: 0xf4f9ff, accentEmissive: 0xd8ecff, intensity: 2.6,
    });
    const gtTailIn = t => 0.060 + 0.030 * t;
    const gtTailOut = t => 0.185 + 0.025 * Math.sin(t * Math.PI);
    addConformalLight(g, bodyStations, -L * 0.474, -L * 0.440, gtTailIn, gtTailOut, L, { type: 'tail', style: 'tail-dual', intensity: 2.5 });
    addConformalLight(g, bodyStations, -L * 0.474, -L * 0.440, t => -gtTailOut(t), t => -gtTailIn(t), L, { type: 'tail', style: 'tail-dual', intensity: 2.5 });

    // Conformal livery accent stripes on hood & flanks
    const hoodStripe = buildSurfacePatch(bodyStations, L * 0.20, L * 0.445, -0.022, 0.022, { smooth: 3, nu: 10, nv: 4, offset: L * 0.0012 });
    g.add(new THREE.Mesh(hoodStripe, mat2));
    for (const sgn of [-1, 1]) {
      const vA = sgn > 0 ? 0.215 : -0.255;
      const vB = sgn > 0 ? 0.255 : -0.215;
      g.add(new THREE.Mesh(buildSurfacePatch(bodyStations, -L * 0.22, L * 0.20, vA, vB, { smooth: 3, nu: 10, nv: 4, offset: L * 0.0012 }), mat2));
      // Carbon side skirts flush between wheel wells
      addBox(g, L * 0.40, L * 0.014, W * 0.032, mats.carbon, -L * 0.005, L * 0.020, sgn * W * 0.456);
      // Aerodynamic GT side mirrors
      addBox(g, L * 0.012, L * 0.012, W * 0.044, mats.carbon, L * 0.110, L * 0.172, sgn * W * 0.412, 0, 0, sgn * 0.15);
      addBox(g, L * 0.028, L * 0.018, W * 0.042, mat2, L * 0.106, L * 0.180, sgn * W * 0.444);
    }

    // Hood & side door number decals
    const hoodNumGeo = new THREE.PlaneGeometry(L * 0.086, L * 0.086);
    hoodNumGeo.rotateX(-Math.PI / 2);
    hoodNumGeo.rotateY(Math.PI / 2);
    const hoodNum = new THREE.Mesh(hoodNumGeo, numMat);
    hoodNum.position.set(L * 0.355, L * 0.146, 0);
    hoodNum.rotation.z = -0.24;
    hoodNum.userData.numDecal = true;
    g.add(hoodNum);

    for (const sgn of [-1, 1]) {
      const doorNumGeo = new THREE.PlaneGeometry(L * 0.095, L * 0.075);
      if (sgn < 0) doorNumGeo.rotateY(Math.PI);
      const doorNum = new THREE.Mesh(doorNumGeo, numMat);
      doorNum.position.set(L * 0.01, L * 0.106, sgn * (W * 0.456));
      doorNum.userData.numDecal = true;
      g.add(doorNum);
    }

    return g;
  });

  // 2. Splitter: flush integrated carbon front splitter + subtle dive planes
  registerCarPart(kind, 'splitter', 'default', ctx => {
    const { L, W, m, mats } = ctx;
    const g = new THREE.Group();

    const frontBumperPivot = new THREE.Group();
    frontBumperPivot.position.set(L * 0.448, m.rF * 0.36, 0);

    const bladePts = [
      [-L * 0.042, -W * 0.440],
      [ L * 0.032, -W * 0.405],
      [ L * 0.046, -W * 0.245],
      [ L * 0.046,  W * 0.245],
      [ L * 0.032,  W * 0.405],
      [-L * 0.042,  W * 0.440],
    ];
    const bladeGeo = buildExtrudedPlateGeo(bladePts, L * 0.007, 0);
    bladeGeo.rotateX(Math.PI / 2);
    const blade = setShadow(new THREE.Mesh(bladeGeo, mats.carbon));
    blade.position.set(0, -L * 0.004, 0);
    frontBumperPivot.add(blade);

    for (const sgn of [-1, 1]) {
      addBox(frontBumperPivot, L * 0.040, L * 0.006, W * 0.042, mats.carbon, -L * 0.008, L * 0.028, sgn * W * 0.420, sgn * -0.18, sgn * -0.18, -0.15);
      addCyl(frontBumperPivot, L * 0.003, L * 0.003, L * 0.030, 6, mats.titanium, L * 0.012, L * 0.014, sgn * W * 0.19, 0, 0, -0.12);
    }

    g.userData.frontBumperPivot = frontBumperPivot;
    g.add(frontBumperPivot);
    return g;
  });

  // 3. Cockpit: ONE seamless sculpted 24-pt painted greenhouse shell + conformal curved glossy glass windows
  registerCarPart(kind, 'cockpit', 'default', ctx => {
    const { L, W, mat1, mat2 } = ctx;
    const g = new THREE.Group();

    const cabStations = [
      { x: -L * 0.375, pts: makeSmoothRing(L * 0.145, L * 0.168, W * 0.355, W * 0.320, 0, { power: 2.5, crown: 0.04 }) },
      { x: -L * 0.270, pts: makeSmoothRing(L * 0.150, L * 0.214, W * 0.392, W * 0.330, 0, { power: 2.5, crown: 0.05 }) },
      { x: -L * 0.155, pts: makeSmoothRing(L * 0.150, L * 0.246, W * 0.405, W * 0.336, 0, { power: 2.5, crown: 0.06 }) },
      { x: -L * 0.045, pts: makeSmoothRing(L * 0.148, L * 0.256, W * 0.408, W * 0.340, 0, { power: 2.5, crown: 0.06 }) },
      { x:  L * 0.055, pts: makeSmoothRing(L * 0.146, L * 0.246, W * 0.402, W * 0.332, 0, { power: 2.5, crown: 0.06 }) },
      { x:  L * 0.130, pts: makeSmoothRing(L * 0.144, L * 0.204, W * 0.392, W * 0.328, 0, { power: 2.5, crown: 0.05 }) },
      { x:  L * 0.205, pts: makeSmoothRing(L * 0.140, L * 0.158, W * 0.375, W * 0.330, 0, { power: 2.5, crown: 0.03 }) },
    ];
    // Seamless unbroken painted greenhouse (roof + A/B/C pillars are all ONE continuous sculpted mesh!)
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(cabStations, { smooth: 3 }), mat1)));

    // Conformal curved glossy windshield (leaves seamless painted A-pillars on both sides)
    addConformalGlass(g, cabStations, L * 0.058, L * 0.185, t => -(0.125 + t * 0.025), t => (0.125 + t * 0.025), L);
    // Conformal curved rear fastback glass (leaves broad sculpted painted C-pillars)
    addConformalGlass(g, cabStations, -L * 0.335, -L * 0.165, t => -(0.115 + (1 - t) * 0.015), t => (0.115 + (1 - t) * 0.015), L);
    // Conformal curved side windows (front & rear side glass leaving seamless painted B-pillar)
    addConformalGlass(g, cabStations, -L * 0.040, L * 0.125, t => 0.142 + t * 0.028, t => 0.238, L);
    addConformalGlass(g, cabStations, -L * 0.040, L * 0.125, t => -0.238, t => -(0.142 + t * 0.028), L);
    addConformalGlass(g, cabStations, -L * 0.185, -L * 0.058, t => 0.175 - t * 0.030, t => 0.236, L);
    addConformalGlass(g, cabStations, -L * 0.185, -L * 0.058, t => -0.236, t => -(0.175 - t * 0.030), L);

    // Conformal center roof accent stripe
    g.add(new THREE.Mesh(buildSurfacePatch(cabStations, -L * 0.16, L * 0.05, -0.022, 0.022, { smooth: 3, nu: 8, nv: 4, offset: L * 0.0012 }), mat2));

    return g;
  });

  // 4. Rear Wing: swan-neck carbon uprights, cambered airfoil blade, and shaped endplates
  registerCarPart(kind, 'rearWing', 'default', ctx => {
    const { L, W, mat2, mats } = ctx;
    const g = new THREE.Group();

    const wingX = -L * 0.438;
    const wingY = L * 0.232;

    const bladeGeo = buildWingBladeGeo(W * 0.88, L * 0.082, L * 0.078, L * 0.012, 0, 0.09, 0.12, 0);
    const blade = setShadow(new THREE.Mesh(bladeGeo, mats.carbon));
    blade.position.set(wingX, wingY, 0);
    g.add(blade);

    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.052, L * 0.072, W * 0.012, mats.carbon, wingX + L * 0.018, wingY - L * 0.042, sgn * W * 0.175, 0, 0, -0.14);
      addBox(g, L * 0.045, L * 0.012, W * 0.012, mats.carbon, wingX + L * 0.004, wingY + L * 0.008, sgn * W * 0.175);

      const epPts = [
        [-L * 0.055, -L * 0.028],
        [ L * 0.052, -L * 0.018],
        [ L * 0.045,  L * 0.036],
        [-L * 0.055,  L * 0.044],
      ];
      const epGeo = buildExtrudedPlateGeo(epPts, W * 0.009, 0);
      const ep = setShadow(new THREE.Mesh(epGeo, mats.carbon));
      ep.position.set(wingX, wingY - L * 0.005, sgn * W * 0.44 - (sgn > 0 ? W * 0.009 : 0));
      g.add(ep);
      addBox(g, L * 0.082, L * 0.011, W * 0.004, mat2, wingX - L * 0.004, wingY + L * 0.018, sgn * (W * 0.446));
    }

    return g;
  });

  // 5. Diffuser: sculpted rear carbon diffuser tray with vertical strakes and twin exhaust tips
  registerCarPart(kind, 'diffuser', 'default', ctx => {
    const { L, W, mats } = ctx;
    const g = new THREE.Group();

    addBox(g, L * 0.11, L * 0.032, W * 0.72, mats.carbon, -L * 0.415, L * 0.036, 0, 0, 0, 0.15);
    for (const frac of [-0.30, -0.10, 0.10, 0.30]) {
      addBox(g, L * 0.10, L * 0.034, W * 0.011, mats.carbon, -L * 0.425, L * 0.032, W * frac);
    }
    for (const sgn of [-1, 1]) {
      addCyl(g, L * 0.013, L * 0.013, L * 0.050, 10, mats.exhaust, -L * 0.455, L * 0.056, sgn * W * 0.21, 0, 0, Math.PI / 2);
    }

    return g;
  });

  // 6. Wheels: standard GT slicks
  registerCarPart(kind, 'wheels', 'default', ctx => {
    const { m, mat2 } = ctx;
    const g = new THREE.Group();
    const wh = addStandardWheels(g, m.xF, m.xR, m.zWheel, m.rF, m.rR, m.wF, m.wR, {
      spokes: 6,
      compound: 'white',
      nutMat: mat2,
    });
    g.userData.wheels = wh.wheels;
    g.userData.frontWheels = wh.frontWheels;
    return g;
  });
}
