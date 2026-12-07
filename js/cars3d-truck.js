// NASCAR Craftsman Truck Series racing pickup 3D procedural part builders (OVAL_SLOTS).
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
  addSmoothArch,
  addHeadlightCluster,
  addTaillightCluster,
} from './cars3d-geom.js';

export function registerTruckParts() {
  const kind = 'truck';

  // 1. Body: sculpted pickup hull with tight overhangs, curved cab roof, framed glass, and recessed bed
  registerCarPart(kind, 'body', 'default', ctx => {
    const { L, W, m, mat1, mat2, numMat, mats } = ctx;
    const g = new THREE.Group();

    const bodyBot = L * 0.026;
    const hoodTop = L * 0.168;
    const bedTop = L * 0.162;

    const hullStations = [
      { x: -L * 0.460, pts: makeFacetedRing(bodyBot + L * 0.012, bedTop * 0.96, W * 0.415, W * 0.400, 0, 0.78, 0.015) },
      { x: -L * 0.385, pts: makeFacetedRing(bodyBot + L * 0.004, bedTop, W * 0.452, W * 0.438, 0, 0.78, 0.018) },
      { x: -L * 0.310, pts: makeFacetedRing(bodyBot + L * 0.004, bedTop, W * 0.358, W * 0.445, 0, 0.76, 0.018) },
      { x: -L * 0.150, pts: makeFacetedRing(bodyBot, bedTop * 1.01, W * 0.462, W * 0.448, 0, 0.76, 0.020) },
      { x:  L * 0.100, pts: makeFacetedRing(bodyBot, hoodTop, W * 0.462, W * 0.445, 0, 0.76, 0.022) },
      { x:  L * 0.305, pts: makeFacetedRing(bodyBot + L * 0.004, hoodTop * 0.96, W * 0.358, W * 0.440, 0, 0.75, 0.024) },
      { x:  L * 0.405, pts: makeFacetedRing(bodyBot + L * 0.006, hoodTop * 0.88, W * 0.435, W * 0.405, 0, 0.74, 0.022) },
      { x:  L * 0.465, pts: makeFacetedRing(bodyBot + L * 0.010, hoodTop * 0.76, W * 0.390, W * 0.360, 0, 0.74, 0.018) },
    ];
    const bodyCutouts = [
      { xMin: L * 0.43, xMax: L * 0.47, yMin: bodyBot + L * 0.056, yMax: bodyBot + L * 0.088, zMin: W * 0.23, zMax: W * 0.37, mirrorZ: true },
    ];
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(hullStations, { smooth: 3, cutouts: bodyCutouts }), mat1)));
    addWheelArches(g, m.xF, m.xR, W * 0.460, m.rF, m.rR, W * 0.050, mat1, mats.carbon);

    // Subtle hood power bulge & louver
    addBox(g, L * 0.20, L * 0.010, W * 0.26, mat1, L * 0.275, hoodTop * 0.96, 0, 0, 0, -0.05);
    addBox(g, L * 0.10, L * 0.006, W * 0.20, mats.carbon, L * 0.29, hoodTop * 0.99, 0, 0, 0, -0.05);

    // Curved pickup cab greenhouse (glass core)
    const cabBaseY = hoodTop * 0.96;
    const cabTopY = L * 0.272;
    const glassStations = [
      { x: -L * 0.125, pts: makeFacetedRing(cabBaseY, cabTopY * 0.97, W * 0.402, W * 0.348, 0, 0.74, 0.024) },
      { x: -L * 0.050, pts: makeFacetedRing(cabBaseY, cabTopY, W * 0.408, W * 0.352, 0, 0.72, 0.032) },
      { x:  L * 0.045, pts: makeFacetedRing(cabBaseY, cabTopY * 0.985, W * 0.406, W * 0.348, 0, 0.72, 0.030) },
      { x:  L * 0.115, pts: makeFacetedRing(cabBaseY, cabBaseY + (cabTopY - cabBaseY) * 0.52, W * 0.400, W * 0.348, 0, 0.74, 0.020) },
      { x:  L * 0.180, pts: makeFacetedRing(cabBaseY, cabBaseY + L * 0.010, W * 0.390, W * 0.352, 0, 0.76, 0.014) },
    ];
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(glassStations, { smooth: 3 }), mats.glass)));

    // Curved body-colored cab roof shell + rear cab wall
    const roofStations = [
      { x: -L * 0.130, pts: makeFacetedRing(cabTopY * 0.955, cabTopY * 0.985, W * 0.356, W * 0.346, 0, 0.74, 0.024) },
      { x: -L * 0.050, pts: makeFacetedRing(cabTopY * 0.985, cabTopY * 1.022, W * 0.362, W * 0.350, 0, 0.72, 0.032) },
      { x:  L * 0.050, pts: makeFacetedRing(cabTopY * 0.970, cabTopY * 1.006, W * 0.358, W * 0.346, 0, 0.72, 0.028) },
    ];
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(roofStations, { smooth: 3 }), mat1)));

    // Single continuous curved cab arch: A-pillar -> roof rail -> rear cab corner pillar
    for (const sgn of [-1, 1]) {
      const a0 = [L * 0.182, cabBaseY - L * 0.008, sgn * W * 0.394];
      const a1 = [L * 0.046, cabTopY * 0.985, sgn * W * 0.348];
      const rMid = [-L * 0.045, cabTopY * 1.00, sgn * W * 0.352];
      const c1 = [-L * 0.120, cabTopY * 0.972, sgn * W * 0.348];
      const c0 = [-L * 0.120, cabBaseY - L * 0.008, sgn * W * 0.404];
      addSmoothArch(g, [a0, a1, rMid, c1, c0], L * 0.0095, mat1, 24);
    }

    // Recessed pickup bed with painted side rails and dark tonneau cover
    addBox(g, L * 0.32, L * 0.010, W * 0.70, mats.carbon, -L * 0.290, bedTop * 0.975, 0);
    addBox(g, L * 0.28, L * 0.006, W * 0.62, mat2, -L * 0.290, bedTop * 1.005, 0);

    // Side skirts, exhausts, and livery stripe
    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.42, L * 0.018, W * 0.026, mats.carbon, -L * 0.005, bodyBot + L * 0.004, sgn * W * 0.464);
      addCyl(g, L * 0.012, L * 0.012, L * 0.08, 10, mats.exhaust, -L * 0.12, bodyBot + L * 0.014, sgn * W * 0.466, 0, sgn * 0.28, Math.PI / 2);
      addBox(g, L * 0.62, L * 0.018, W * 0.010, mat2, -L * 0.01, bodyBot + L * 0.082, sgn * W * 0.456);
    }

    // Bold flush front pickup grille & glass-lensed LED headlights
    addBox(g, L * 0.016, L * 0.048, W * 0.46, mats.carbon, L * 0.464, bodyBot + L * 0.058, 0);
    for (const sgn of [-1, 1]) {
      addHeadlightCluster(g, L * 0.461, bodyBot + L * 0.072, sgn * W * 0.30, L * 0.018, L * 0.026, W * 0.132, 0, sgn * -0.10, -0.06, {
        intensity: 2.0,
      });
    }

    // Roof number decal
    const roofNumGeo = new THREE.PlaneGeometry(L * 0.115, L * 0.115);
    roofNumGeo.rotateX(-Math.PI / 2);
    roofNumGeo.rotateY(Math.PI / 2);
    const roofNum = new THREE.Mesh(roofNumGeo, numMat);
    roofNum.position.set(-L * 0.02, cabTopY * 1.03, 0);
    roofNum.userData.numDecal = true;
    g.add(roofNum);

    // Door number decals
    for (const sgn of [-1, 1]) {
      const doorNumGeo = new THREE.PlaneGeometry(L * 0.125, L * 0.085);
      if (sgn < 0) doorNumGeo.rotateY(Math.PI);
      const doorNum = new THREE.Mesh(doorNumGeo, numMat);
      doorNum.position.set(L * 0.02, bodyBot + L * 0.082, sgn * (W * 0.462));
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
    frontBumperPivot.position.set(L * 0.448, m.rF * 0.34, 0);

    const splitPts = [
      [-L * 0.032, -W * 0.430],
      [ L * 0.024, -W * 0.405],
      [ L * 0.032, -W * 0.280],
      [ L * 0.032,  W * 0.280],
      [ L * 0.024,  W * 0.405],
      [-L * 0.032,  W * 0.430],
    ];
    const splitGeo = buildExtrudedPlateGeo(splitPts, L * 0.008, 0);
    splitGeo.rotateX(Math.PI / 2);
    const splitter = setShadow(new THREE.Mesh(splitGeo, mats.carbon));
    splitter.position.set(0, -L * 0.004, 0);
    frontBumperPivot.add(splitter);

    addBox(frontBumperPivot, L * 0.016, L * 0.024, W * 0.48, mats.carbon, L * 0.016, L * 0.018, 0);

    g.userData.frontBumperPivot = frontBumperPivot;
    g.add(frontBumperPivot);
    return g;
  });

  // 3. Flush rear tailgate fascia & lower valance
  registerCarPart(kind, 'rearBumper', 'default', ctx => {
    const { L, W, mats } = ctx;
    const g = new THREE.Group();
    addBox(g, L * 0.028, L * 0.028, W * 0.78, mats.carbon, -L * 0.456, L * 0.044, 0);
    for (const sgn of [-1, 1]) {
      addTaillightCluster(g, -L * 0.461, L * 0.112, sgn * W * 0.335, L * 0.016, L * 0.040, W * 0.085);
    }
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
