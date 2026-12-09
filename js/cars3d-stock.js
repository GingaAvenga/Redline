// Procedural 3D NASCAR Cup / Late Model stock car parts (smooth 24-pt hull + conformal glass/lights).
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
  buildExtrudedPlateGeo,
  addBox,
  addCyl,
  addStandardWheels,
  addSmoothWheelWells,
} from './cars3d-geom.js';

export function registerStockParts() {
  const kind = 'stock';

  // 1. Sculpted Next-Gen fastback stock car with smooth 24-pt body, seamless painted greenhouse, & conformal lights
  registerCarPart(kind, 'body', 'default', ctx => {
    const { L, W, m, mat1, mat2, numMat, mats } = ctx;
    const g = new THREE.Group();

    const coreStations = [
      { x: -L * 0.450, pts: makeSmoothRing(L * 0.040, L * 0.170, W * 0.425, W * 0.405, 0, { power: 3.1, crown: 0.03 }) },
      { x: -L * 0.375, pts: makeSmoothRing(L * 0.032, L * 0.180, W * 0.456, W * 0.440, 0, { power: 2.9, crown: 0.035 }) },
      { x: -L * 0.305, pts: makeSmoothRing(L * 0.032, L * 0.184, W * 0.365, W * 0.458, 0, { power: 2.8, crown: 0.04, shoulder: 0.64 }) },
      { x: -L * 0.145, pts: makeSmoothRing(L * 0.028, L * 0.180, W * 0.462, W * 0.446, 0, { power: 2.9, crown: 0.04 }) },
      { x:  L * 0.050, pts: makeSmoothRing(L * 0.028, L * 0.175, W * 0.462, W * 0.444, 0, { power: 2.9, crown: 0.04 }) },
      { x:  L * 0.185, pts: makeSmoothRing(L * 0.030, L * 0.170, W * 0.460, W * 0.442, 0, { power: 2.9, crown: 0.04 }) },
      { x:  L * 0.295, pts: makeSmoothRing(L * 0.032, L * 0.164, W * 0.365, W * 0.452, 0, { power: 2.8, crown: 0.04, shoulder: 0.64 }) },
      { x:  L * 0.395, pts: makeSmoothRing(L * 0.034, L * 0.138, W * 0.438, W * 0.408, 0, { power: 2.8, crown: 0.035 }) },
      { x:  L * 0.452, pts: makeSmoothRing(L * 0.036, L * 0.104, W * 0.395, W * 0.362, 0, { power: 2.7, crown: 0.03 }) },
    ];
    const bodyStations = addRoundedEnds(coreStations, L * 0.026, L * 0.030);
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(bodyStations, { smooth: 3 }), mat1)));

    addSmoothWheelWells(g, m.xF, m.xR, W * 0.458, m.rF, m.rR, W * 0.085, mats.carbon);

    // Conformal front radiator grille, hood louver, & glass-lensed headlights (zero clipping!)
    g.add(new THREE.Mesh(buildSurfacePatch(bodyStations, L * 0.462, L * 0.480, -0.16, 0.16, { smooth: 3, nu: 6, nv: 10, offset: L * 0.0016 }), mats.carbon));
    g.add(new THREE.Mesh(buildSurfacePatch(bodyStations, L * 0.245, L * 0.335, -0.068, 0.068, { smooth: 3, nu: 6, nv: 6, offset: L * 0.0016 }), mats.carbon));
    // Stylized angry Next-Gen Cup squint-brow headlamps & wrap-around dual-stripe taillights
    const stHeadIn = t => 0.135 - 0.055 * Math.pow(t, 0.75);
    const stHeadOut = t => 0.155 + 0.048 * Math.sin(t * Math.PI * 0.80);
    addConformalLight(g, bodyStations, L * 0.400, L * 0.470, stHeadIn, stHeadOut, L, {
      type: 'head', style: 'stock', drlColor: 0xf4f9ff, drlEmissive: 0xdbeeff, accentColor: 0xffffff, accentEmissive: 0xeef6ff, intensity: 2.3,
    });
    addConformalLight(g, bodyStations, L * 0.400, L * 0.470, t => -stHeadOut(t), t => -stHeadIn(t), L, {
      type: 'head', style: 'stock', drlColor: 0xf4f9ff, drlEmissive: 0xdbeeff, accentColor: 0xffffff, accentEmissive: 0xeef6ff, intensity: 2.3,
    });
    const stTailIn = t => 0.062 + 0.032 * t;
    const stTailOut = t => 0.195 + 0.025 * Math.sin(t * Math.PI);
    addConformalLight(g, bodyStations, -L * 0.472, -L * 0.440, stTailIn, stTailOut, L, { type: 'tail', style: 'tail-dual', intensity: 2.4 });
    addConformalLight(g, bodyStations, -L * 0.472, -L * 0.440, t => -stTailOut(t), t => -stTailIn(t), L, { type: 'tail', style: 'tail-dual', intensity: 2.4 });

    // Seamless painted 24-pt fastback greenhouse + conformal curved glass windows (zero separate pillar sticks!)
    const cabStations = [
      { x: -L * 0.385, pts: makeSmoothRing(L * 0.158, L * 0.182, W * 0.375, W * 0.340, 0, { power: 2.5, crown: 0.04 }) },
      { x: -L * 0.275, pts: makeSmoothRing(L * 0.162, L * 0.232, W * 0.405, W * 0.348, 0, { power: 2.5, crown: 0.05 }) },
      { x: -L * 0.150, pts: makeSmoothRing(L * 0.162, L * 0.266, W * 0.415, W * 0.354, 0, { power: 2.5, crown: 0.06 }) },
      { x: -L * 0.025, pts: makeSmoothRing(L * 0.160, L * 0.274, W * 0.416, W * 0.356, 0, { power: 2.5, crown: 0.06 }) },
      { x:  L * 0.075, pts: makeSmoothRing(L * 0.158, L * 0.262, W * 0.410, W * 0.348, 0, { power: 2.5, crown: 0.055 }) },
      { x:  L * 0.150, pts: makeSmoothRing(L * 0.154, L * 0.218, W * 0.400, W * 0.342, 0, { power: 2.5, crown: 0.045 }) },
      { x:  L * 0.225, pts: makeSmoothRing(L * 0.150, L * 0.170, W * 0.385, W * 0.344, 0, { power: 2.5, crown: 0.03 }) },
    ];
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(cabStations, { smooth: 3 }), mat1)));

    // Conformal curved windshield, rear window, and side windows leaving seamless painted A/B/C pillars
    addConformalGlass(g, cabStations, L * 0.080, L * 0.205, t => -(0.125 + t * 0.025), t => (0.125 + t * 0.025), L);
    addConformalGlass(g, cabStations, -L * 0.350, -L * 0.175, t => -(0.115 + (1 - t) * 0.015), t => (0.115 + (1 - t) * 0.015), L);
    addConformalGlass(g, cabStations, -L * 0.030, L * 0.145, t => 0.142 + t * 0.028, t => 0.238, L);
    addConformalGlass(g, cabStations, -L * 0.030, L * 0.145, t => -0.238, t => -(0.142 + t * 0.028), L);
    addConformalGlass(g, cabStations, -L * 0.195, -L * 0.050, t => 0.175 - t * 0.030, t => 0.236, L);
    addConformalGlass(g, cabStations, -L * 0.195, -L * 0.050, t => -0.236, t => -(0.175 - t * 0.030), L);

    // Conformal side stripes, rocker skirts, exhausts, & NASCAR roof flaps
    for (const sgn of [-1, 1]) {
      const vA = sgn > 0 ? 0.220 : -0.265;
      const vB = sgn > 0 ? 0.265 : -0.220;
      g.add(new THREE.Mesh(buildSurfacePatch(bodyStations, -L * 0.25, L * 0.22, vA, vB, { smooth: 3, nu: 10, nv: 4, offset: L * 0.0012 }), mat2));
      addBox(g, L * 0.41, L * 0.016, W * 0.028, mats.carbon, -L * 0.005, L * 0.024, sgn * W * 0.460);
      addCyl(g, L * 0.010, L * 0.010, L * 0.07, 8, mats.exhaust, -L * 0.07, L * 0.034, sgn * W * 0.466, 0, sgn * 0.25, Math.PI / 2);
      addBox(g, L * 0.055, L * 0.004, W * 0.10, mats.carbon, -L * 0.085, L * 0.281, sgn * W * 0.115);
    }

    // Roof & door number decals
    const roofNumGeo = new THREE.PlaneGeometry(L * 0.125, L * 0.125);
    roofNumGeo.rotateX(-Math.PI / 2);
    roofNumGeo.rotateY(Math.PI / 2);
    const roofNum = new THREE.Mesh(roofNumGeo, numMat);
    roofNum.position.set(-L * 0.01, L * 0.285, 0);
    roofNum.userData.numDecal = true;
    g.add(roofNum);

    for (const sgn of [-1, 1]) {
      const doorNumGeo = new THREE.PlaneGeometry(L * 0.130, L * 0.084);
      if (sgn < 0) doorNumGeo.rotateY(Math.PI);
      const doorNum = new THREE.Mesh(doorNumGeo, numMat);
      doorNum.position.set(-L * 0.02, L * 0.116, sgn * (W * 0.464));
      doorNum.userData.numDecal = true;
      g.add(doorNum);
    }

    return g;
  });

  // 2. Flush integrated front bumper splitter lip
  registerCarPart(kind, 'frontBumper', 'default', ctx => {
    const { L, W, m, mats } = ctx;
    const g = new THREE.Group();

    const frontBumperPivot = new THREE.Group();
    frontBumperPivot.position.set(L * 0.452, m.rF * 0.36, 0);

    const splitPts = [
      [-L * 0.038, -W * 0.435],
      [ L * 0.024, -W * 0.395],
      [ L * 0.034, -W * 0.265],
      [ L * 0.034,  W * 0.265],
      [ L * 0.024,  W * 0.395],
      [-L * 0.038,  W * 0.435],
    ];
    const splitGeo = buildExtrudedPlateGeo(splitPts, L * 0.008, 0);
    splitGeo.rotateX(Math.PI / 2);
    const splitter = setShadow(new THREE.Mesh(splitGeo, mats.carbon));
    splitter.position.set(0, -L * 0.004, 0);
    frontBumperPivot.add(splitter);

    g.userData.frontBumperPivot = frontBumperPivot;
    g.add(frontBumperPivot);
    return g;
  });

  // 3. Flush rear bumper diffuser valance
  registerCarPart(kind, 'rearBumper', 'default', ctx => {
    const { L, W, mats } = ctx;
    const g = new THREE.Group();
    addBox(g, L * 0.032, L * 0.026, W * 0.72, mats.carbon, -L * 0.456, L * 0.040, 0);
    for (let i = -2; i <= 2; i++) {
      addBox(g, L * 0.036, L * 0.024, W * 0.011, mats.carbon, -L * 0.458, L * 0.040, i * W * 0.14);
    }
    return g;
  });

  // 4. Classic angled NASCAR rear blade spoiler
  registerCarPart(kind, 'spoiler', 'default', ctx => {
    const { L, W, mat2, mats } = ctx;
    const g = new THREE.Group();
    addBox(g, L * 0.010, L * 0.048, W * 0.80, mat2, -L * 0.456, L * 0.190, 0, 0, 0, -0.34);
    addBox(g, L * 0.008, L * 0.012, W * 0.80, mats.carbon, -L * 0.464, L * 0.210, 0, 0, 0, -0.34);
    for (const frac of [-0.30, 0, 0.30]) {
      addBox(g, L * 0.034, L * 0.008, W * 0.012, mats.titanium, -L * 0.438, L * 0.182, W * frac, 0, 0, 0.55);
    }
    return g;
  });

  // 5. Stock-car racing slicks
  registerCarPart(kind, 'wheels', 'default', ctx => {
    const { m, mat2 } = ctx;
    const g = new THREE.Group();
    const wh = addStandardWheels(g, m.xF, m.xR, m.zWheel, m.rF, m.rR, m.wF, m.wR, {
      spokes: 5,
      compound: 'yellow',
      nutMat: mat2,
    });
    g.userData.wheels = wh.wheels;
    g.userData.frontWheels = wh.frontWheels;
    return g;
  });
}
