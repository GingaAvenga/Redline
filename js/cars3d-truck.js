// NASCAR Craftsman Truck Series racing pickup 3D procedural part builders (smooth 24-pt hull + conformal glass/lights).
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

export function registerTruckParts() {
  const kind = 'truck';

  // 1. Body: smooth 24-pt sculpted racing pickup with rounded nose/tail, seamless painted cab, & conformal lights
  registerCarPart(kind, 'body', 'default', ctx => {
    const { L, W, m, mat1, mat2, numMat, mats } = ctx;
    const g = new THREE.Group();

    const bodyBot = L * 0.026;
    const hoodTop = L * 0.168;
    const bedTop = L * 0.162;

    const coreStations = [
      { x: -L * 0.450, pts: makeSmoothRing(bodyBot + L * 0.010, bedTop * 0.96, W * 0.420, W * 0.405, 0, { power: 3.4, crown: 0.02 }) },
      { x: -L * 0.375, pts: makeSmoothRing(bodyBot + L * 0.004, bedTop, W * 0.455, W * 0.440, 0, { power: 3.2, crown: 0.02 }) },
      { x: -L * 0.310, pts: makeSmoothRing(bodyBot + L * 0.004, bedTop, W * 0.365, W * 0.455, 0, { power: 3.1, crown: 0.025, shoulder: 0.64 }) },
      { x: -L * 0.150, pts: makeSmoothRing(bodyBot, bedTop * 1.01, W * 0.462, W * 0.448, 0, { power: 3.2, crown: 0.025 }) },
      { x:  L * 0.100, pts: makeSmoothRing(bodyBot, hoodTop, W * 0.462, W * 0.448, 0, { power: 3.2, crown: 0.03 }) },
      { x:  L * 0.305, pts: makeSmoothRing(bodyBot + L * 0.004, hoodTop * 0.96, W * 0.365, W * 0.450, 0, { power: 3.1, crown: 0.03, shoulder: 0.64 }) },
      { x:  L * 0.400, pts: makeSmoothRing(bodyBot + L * 0.006, hoodTop * 0.89, W * 0.438, W * 0.412, 0, { power: 3.1, crown: 0.025 }) },
      { x:  L * 0.452, pts: makeSmoothRing(bodyBot + L * 0.010, hoodTop * 0.78, W * 0.398, W * 0.370, 0, { power: 3.0, crown: 0.02 }) },
    ];
    const bodyStations = addRoundedEnds(coreStations, L * 0.024, L * 0.028);
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(bodyStations, { smooth: 3 }), mat1)));

    addSmoothWheelWells(g, m.xF, m.xR, W * 0.458, m.rF, m.rR, W * 0.085, mats.carbon);

    // Conformal front pickup grille, hood vent, glass-lensed headlights, & smoked rear taillights
    g.add(new THREE.Mesh(buildSurfacePatch(bodyStations, L * 0.462, L * 0.478, -0.17, 0.17, { smooth: 3, nu: 6, nv: 10, offset: L * 0.0016 }), mats.carbon));
    g.add(new THREE.Mesh(buildSurfacePatch(bodyStations, L * 0.245, L * 0.345, -0.068, 0.068, { smooth: 3, nu: 6, nv: 6, offset: L * 0.0016 }), mats.carbon));
    // Stylized C-clamp pickup LED headlamps & C-bracket rear taillights wrapping cleanly around corners
    const trHeadIn = t => 0.130 - 0.042 * Math.pow(t, 0.8);
    const trHeadOut = t => 0.158 + 0.046 * Math.sin(t * Math.PI * 0.82);
    addConformalLight(g, bodyStations, L * 0.412, L * 0.472, trHeadIn, trHeadOut, L, {
      type: 'head', style: 'truck', drlColor: 0xf4f9ff, drlEmissive: 0xdbeeff, accentColor: 0xffffff, accentEmissive: 0xfff3d4, intensity: 2.4,
    });
    addConformalLight(g, bodyStations, L * 0.412, L * 0.472, t => -trHeadOut(t), t => -trHeadIn(t), L, {
      type: 'head', style: 'truck', drlColor: 0xf4f9ff, drlEmissive: 0xdbeeff, accentColor: 0xffffff, accentEmissive: 0xfff3d4, intensity: 2.4,
    });
    const trTailIn = t => 0.110 + 0.025 * t;
    const trTailOut = t => 0.218 + 0.020 * Math.sin(t * Math.PI);
    addConformalLight(g, bodyStations, -L * 0.470, -L * 0.440, trTailIn, trTailOut, L, { type: 'tail', style: 'tail-c', intensity: 2.4 });
    addConformalLight(g, bodyStations, -L * 0.470, -L * 0.440, t => -trTailOut(t), t => -trTailIn(t), L, { type: 'tail', style: 'tail-c', intensity: 2.4 });

    // Seamless painted 24-pt pickup cab + conformal curved windshield, side windows, & rear window
    const cabBaseY = hoodTop * 0.90;
    const cabTopY = L * 0.276;
    const cabCore = [
      { x: -L * 0.125, pts: makeSmoothRing(cabBaseY, cabTopY * 0.985, W * 0.415, W * 0.358, 0, { power: 2.9, crown: 0.04 }) },
      { x: -L * 0.045, pts: makeSmoothRing(cabBaseY, cabTopY, W * 0.418, W * 0.362, 0, { power: 2.8, crown: 0.045 }) },
      { x:  L * 0.050, pts: makeSmoothRing(cabBaseY, cabTopY * 0.985, W * 0.415, W * 0.356, 0, { power: 2.8, crown: 0.04 }) },
      { x:  L * 0.125, pts: makeSmoothRing(cabBaseY, cabBaseY + (cabTopY - cabBaseY) * 0.50, W * 0.408, W * 0.355, 0, { power: 2.8, crown: 0.03 }) },
      { x:  L * 0.195, pts: makeSmoothRing(cabBaseY, cabBaseY + L * 0.018, W * 0.398, W * 0.360, 0, { power: 2.8, crown: 0.02 }) },
    ];
    const cabStations = addRoundedEnds(cabCore, L * 0.018, 0);
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(cabStations, { smooth: 3 }), mat1)));

    // Conformal curved windshield, side glass, & rear cab window (leaves smooth unbroken painted pillars!)
    addConformalGlass(g, cabStations, L * 0.062, L * 0.175, t => -(0.128 + t * 0.024), t => (0.128 + t * 0.024), L);
    addConformalGlass(g, cabStations, -L * 0.105, L * 0.100, t => 0.140 + t * 0.028, t => 0.236, L);
    addConformalGlass(g, cabStations, -L * 0.105, L * 0.100, t => -0.236, t => -(0.140 + t * 0.028), L);
    addConformalGlass(g, cabStations, -L * 0.140, -L * 0.124, -0.125, 0.125, L);

    // Recessed pickup bed tonneau cover
    addBox(g, L * 0.31, L * 0.008, W * 0.70, mats.carbon, -L * 0.285, bedTop * 0.99, 0);
    addBox(g, L * 0.27, L * 0.005, W * 0.62, mat2, -L * 0.285, bedTop * 1.015, 0);

    // Conformal livery side stripes, side skirts, & side-exit exhausts
    for (const sgn of [-1, 1]) {
      const vA = sgn > 0 ? 0.220 : -0.265;
      const vB = sgn > 0 ? 0.265 : -0.220;
      g.add(new THREE.Mesh(buildSurfacePatch(bodyStations, -L * 0.26, L * 0.22, vA, vB, { smooth: 3, nu: 10, nv: 4, offset: L * 0.0012 }), mat2));
      addBox(g, L * 0.41, L * 0.016, W * 0.026, mats.carbon, -L * 0.005, bodyBot + L * 0.004, sgn * W * 0.462);
      addCyl(g, L * 0.012, L * 0.012, L * 0.08, 10, mats.exhaust, -L * 0.12, bodyBot + L * 0.014, sgn * W * 0.466, 0, sgn * 0.28, Math.PI / 2);
    }

    // Roof & door number decals
    const roofNumGeo = new THREE.PlaneGeometry(L * 0.115, L * 0.115);
    roofNumGeo.rotateX(-Math.PI / 2);
    roofNumGeo.rotateY(Math.PI / 2);
    const roofNum = new THREE.Mesh(roofNumGeo, numMat);
    roofNum.position.set(-L * 0.02, cabTopY * 1.032, 0);
    roofNum.userData.numDecal = true;
    g.add(roofNum);

    for (const sgn of [-1, 1]) {
      const doorNumGeo = new THREE.PlaneGeometry(L * 0.125, L * 0.084);
      if (sgn < 0) doorNumGeo.rotateY(Math.PI);
      const doorNum = new THREE.Mesh(doorNumGeo, numMat);
      doorNum.position.set(L * 0.02, bodyBot + L * 0.082, sgn * (W * 0.464));
      doorNum.userData.numDecal = true;
      g.add(doorNum);
    }

    return g;
  });

  // 2. Flush integrated racing pickup front air dam / splitter
  registerCarPart(kind, 'frontBumper', 'default', ctx => {
    const { L, W, m, mats } = ctx;
    const g = new THREE.Group();

    const frontBumperPivot = new THREE.Group();
    frontBumperPivot.position.set(L * 0.452, m.rF * 0.34, 0);

    const splitPts = [
      [-L * 0.036, -W * 0.430],
      [ L * 0.022, -W * 0.398],
      [ L * 0.032, -W * 0.270],
      [ L * 0.032,  W * 0.270],
      [ L * 0.022,  W * 0.398],
      [-L * 0.036,  W * 0.430],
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

  // 3. Flush rear tailgate valance
  registerCarPart(kind, 'rearBumper', 'default', ctx => {
    const { L, W, mats } = ctx;
    const g = new THREE.Group();
    addBox(g, L * 0.028, L * 0.026, W * 0.76, mats.carbon, -L * 0.454, L * 0.042, 0);
    return g;
  });

  // 4. NASCAR Truck Series rear tailgate spoiler blade
  registerCarPart(kind, 'spoiler', 'default', ctx => {
    const { L, W, mat2, mats } = ctx;
    const g = new THREE.Group();
    addBox(g, L * 0.010, L * 0.052, W * 0.80, mat2, -L * 0.456, L * 0.184, 0, 0, 0, -0.22);
    addBox(g, L * 0.008, L * 0.012, W * 0.80, mats.carbon, -L * 0.462, L * 0.208, 0, 0, 0, -0.22);
    for (const frac of [-0.30, 0, 0.30]) {
      addBox(g, L * 0.030, L * 0.008, W * 0.012, mats.titanium, -L * 0.438, L * 0.178, W * frac, 0, 0, 0.55);
    }
    return g;
  });

  // 5. Racing truck slicks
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
