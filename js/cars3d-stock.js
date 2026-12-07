// Procedural 3D NASCAR Cup / Late Model stock car parts (OVAL_SLOTS).
import * as THREE from 'three';
import { registerCarPart } from './cars3d-openwheel.js';
import {
  setShadow,
  makeStdMat,
  buildLoftedHull,
  makeFacetedRing,
  buildExtrudedPlateGeo,
  addBox,
  addCyl,
  addStandardWheels,
  addWheelArches,
  addPillar,
  addSmoothArch,
  addHeadlightCluster,
  addTaillightCluster,
} from './cars3d-geom.js';

export function registerStockParts() {
  const kind = 'stock';

  // 1. Sculpted Next-Gen fastback stock-car body with curved roof, pillars, and tight overhangs
  registerCarPart(kind, 'body', 'default', ctx => {
    const { L, W, m, mat1, mat2, numMat, mats } = ctx;
    const g = new THREE.Group();

    const stations = [
      { x: -L * 0.460, pts: makeFacetedRing(L * 0.040, L * 0.172, W * 0.420, W * 0.395, 0, 0.78, 0.022) },
      { x: -L * 0.385, pts: makeFacetedRing(L * 0.032, L * 0.180, W * 0.452, W * 0.432, 0, 0.76, 0.025) },
      { x: -L * 0.305, pts: makeFacetedRing(L * 0.032, L * 0.182, W * 0.358, W * 0.450, 0, 0.75, 0.028) },
      { x: -L * 0.140, pts: makeFacetedRing(L * 0.028, L * 0.178, W * 0.460, W * 0.440, 0, 0.75, 0.028) },
      { x:  L * 0.050, pts: makeFacetedRing(L * 0.028, L * 0.174, W * 0.460, W * 0.438, 0, 0.75, 0.026) },
      { x:  L * 0.185, pts: makeFacetedRing(L * 0.030, L * 0.168, W * 0.458, W * 0.435, 0, 0.75, 0.026) },
      { x:  L * 0.295, pts: makeFacetedRing(L * 0.032, L * 0.162, W * 0.358, W * 0.442, 0, 0.75, 0.028) },
      { x:  L * 0.400, pts: makeFacetedRing(L * 0.034, L * 0.134, W * 0.435, W * 0.398, 0, 0.76, 0.022) },
      { x:  L * 0.465, pts: makeFacetedRing(L * 0.036, L * 0.095, W * 0.385, W * 0.345, 0, 0.78, 0.018) },
    ];
    const bodyCutouts = [
      { xMin: L * 0.42, xMax: L * 0.47, yMin: L * 0.082, yMax: L * 0.116, zMin: W * 0.22, zMax: W * 0.35, mirrorZ: true },
    ];
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(stations, { smooth: 3, cutouts: bodyCutouts }), mat1)));
    addWheelArches(g, m.xF, m.xR, W * 0.460, m.rF, m.rR, W * 0.050, mat1, mats.carbon);

    // Lower rocker skirts & side-exit exhausts
    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.42, L * 0.018, W * 0.030, mats.carbon, -L * 0.005, L * 0.024, sgn * W * 0.462);
      addCyl(g, L * 0.010, L * 0.010, L * 0.07, 8, mats.exhaust, -L * 0.07, L * 0.034, sgn * W * 0.468, 0, sgn * 0.25, Math.PI / 2);
      addBox(g, L * 0.56, L * 0.018, W * 0.010, mat2, -L * 0.01, L * 0.098, sgn * W * 0.456);
    }

    // Smooth 7-station curved fastback greenhouse
    const glassStations = [
      { x: -L * 0.365, pts: makeFacetedRing(L * 0.172, L * 0.184, W * 0.365, W * 0.335, 0, 0.72, 0.020) },
      { x: -L * 0.260, pts: makeFacetedRing(L * 0.174, L * 0.232, W * 0.395, W * 0.340, 0, 0.70, 0.032) },
      { x: -L * 0.145, pts: makeFacetedRing(L * 0.174, L * 0.264, W * 0.405, W * 0.348, 0, 0.70, 0.042) },
      { x: -L * 0.025, pts: makeFacetedRing(L * 0.172, L * 0.270, W * 0.406, W * 0.350, 0, 0.70, 0.044) },
      { x:  L * 0.075, pts: makeFacetedRing(L * 0.170, L * 0.258, W * 0.400, W * 0.342, 0, 0.70, 0.038) },
      { x:  L * 0.145, pts: makeFacetedRing(L * 0.166, L * 0.218, W * 0.392, W * 0.336, 0, 0.72, 0.028) },
      { x:  L * 0.210, pts: makeFacetedRing(L * 0.162, L * 0.172, W * 0.380, W * 0.340, 0, 0.74, 0.018) },
    ];
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(glassStations, { smooth: 3 }), mats.glass)));

    // Curved body-colored roof shell over the greenhouse
    const roofStations = [
      { x: -L * 0.210, pts: makeFacetedRing(L * 0.240, L * 0.249, W * 0.346, W * 0.336, 0, 0.72, 0.028) },
      { x: -L * 0.125, pts: makeFacetedRing(L * 0.264, L * 0.273, W * 0.354, W * 0.342, 0, 0.72, 0.038) },
      { x: -L * 0.020, pts: makeFacetedRing(L * 0.269, L * 0.278, W * 0.356, W * 0.344, 0, 0.72, 0.042) },
      { x:  L * 0.075, pts: makeFacetedRing(L * 0.258, L * 0.267, W * 0.348, W * 0.336, 0, 0.72, 0.036) },
    ];
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(roofStations, { smooth: 3 }), mat1)));

    // Single continuous curved roof-rail arch (A-pillar -> roof rail -> fastback C-pillar) + flush B-pillar
    for (const sgn of [-1, 1]) {
      const a0 = [L * 0.212, L * 0.156, sgn * W * 0.386];
      const a1 = [L * 0.072, L * 0.260, sgn * W * 0.340];
      const rMid = [-L * 0.025, L * 0.270, sgn * W * 0.348];
      const c1 = [-L * 0.195, L * 0.246, sgn * W * 0.340];
      const c0 = [-L * 0.362, L * 0.168, sgn * W * 0.370];
      addSmoothArch(g, [a0, a1, rMid, c1, c0], L * 0.0095, mat1, 28);
      addPillar(g, -L * 0.045, L * 0.170, sgn * W * 0.402, -L * 0.045, L * 0.268, sgn * W * 0.348, L * 0.0070, mats.carbon, 0.06);
      // NASCAR roof flaps
      addBox(g, L * 0.055, L * 0.005, W * 0.11, mats.carbon, -L * 0.09, L * 0.281, sgn * W * 0.12);
    }

    // Hood louver
    addBox(g, L * 0.085, L * 0.006, W * 0.24, mats.carbon, L * 0.29, L * 0.162, 0, 0, 0, -0.14);

    // Flush glass-lensed headlight clusters & upper radiator grille
    addBox(g, L * 0.016, L * 0.032, W * 0.40, mats.carbon, L * 0.464, L * 0.078, 0);
    for (const sgn of [-1, 1]) {
      addHeadlightCluster(g, L * 0.456, L * 0.098, sgn * W * 0.285, L * 0.020, L * 0.022, W * 0.120, 0, sgn * -0.16, -0.14, {
        intensity: 1.9,
      });
    }

    // Roof number decal
    const roofNumGeo = new THREE.PlaneGeometry(L * 0.13, L * 0.13);
    roofNumGeo.rotateX(-Math.PI / 2);
    roofNumGeo.rotateY(Math.PI / 2);
    const roofNum = new THREE.Mesh(roofNumGeo, numMat);
    roofNum.position.set(-L * 0.01, L * 0.285, 0);
    roofNum.userData.numDecal = true;
    g.add(roofNum);

    // Door number decals
    for (const sgn of [-1, 1]) {
      const doorNumGeo = new THREE.PlaneGeometry(L * 0.135, L * 0.088);
      if (sgn < 0) doorNumGeo.rotateY(Math.PI);
      const doorNum = new THREE.Mesh(doorNumGeo, numMat);
      doorNum.position.set(-L * 0.02, L * 0.115, sgn * (W * 0.462));
      doorNum.userData.numDecal = true;
      g.add(doorNum);
    }

    return g;
  });

  // 2. Flush integrated front bumper & lower splitter lip (no sticking-out shelf)
  registerCarPart(kind, 'frontBumper', 'default', ctx => {
    const { L, W, m, mats } = ctx;
    const g = new THREE.Group();

    const frontBumperPivot = new THREE.Group();
    frontBumperPivot.position.set(L * 0.448, m.rF * 0.36, 0);

    const splitPts = [
      [-L * 0.035, -W * 0.435],
      [ L * 0.024, -W * 0.405],
      [ L * 0.032, -W * 0.280],
      [ L * 0.032,  W * 0.280],
      [ L * 0.024,  W * 0.405],
      [-L * 0.035,  W * 0.435],
    ];
    const splitGeo = buildExtrudedPlateGeo(splitPts, L * 0.008, 0);
    splitGeo.rotateX(Math.PI / 2);
    const splitter = setShadow(new THREE.Mesh(splitGeo, mats.carbon));
    splitter.position.set(0, -L * 0.004, 0);
    frontBumperPivot.add(splitter);

    // Lower radiator intake bezel
    addBox(frontBumperPivot, L * 0.016, L * 0.024, W * 0.48, mats.carbon, L * 0.016, L * 0.018, 0);

    g.userData.frontBumperPivot = frontBumperPivot;
    g.add(frontBumperPivot);
    return g;
  });

  // 3. Flush rear bumper fascia, diffuser valance & tail-light trim
  registerCarPart(kind, 'rearBumper', 'default', ctx => {
    const { L, W, mats } = ctx;
    const g = new THREE.Group();

    addBox(g, L * 0.032, L * 0.028, W * 0.72, mats.carbon, -L * 0.456, L * 0.042, 0);
    for (let i = -2; i <= 2; i++) {
      addBox(g, L * 0.036, L * 0.026, W * 0.012, mats.carbon, -L * 0.458, L * 0.042, i * W * 0.14);
    }
    for (const sgn of [-1, 1]) {
      addTaillightCluster(g, -L * 0.462, L * 0.124, sgn * W * 0.27, L * 0.016, L * 0.024, W * 0.148, 0, sgn * 0.06, 0);
    }
    return g;
  });

  // 4. Classic angled NASCAR rear blade spoiler
  registerCarPart(kind, 'spoiler', 'default', ctx => {
    const { L, W, mat2, mats } = ctx;
    const g = new THREE.Group();

    addBox(g, L * 0.010, L * 0.048, W * 0.80, mat2, -L * 0.456, L * 0.194, 0, 0, 0, -0.34);
    addBox(g, L * 0.008, L * 0.012, W * 0.80, mats.carbon, -L * 0.464, L * 0.214, 0, 0, 0, -0.34);
    for (const frac of [-0.30, 0, 0.30]) {
      addBox(g, L * 0.034, L * 0.008, W * 0.012, mats.titanium, -L * 0.438, L * 0.186, W * frac, 0, 0, 0.55);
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
