// Modular 6-slot 3D GT3/GT4 closed-aero race car part builders.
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
  addPillar,
  addSmoothArch,
  addHeadlightCluster,
  addTaillightCluster,
} from './cars3d-geom.js';

export function registerGtParts() {
  const kind = 'gt';

  // 1. Body: sculpted 9-station GT3/GT4 hull, tight overhangs, hood louvre, grille, headlights, mirrors, decals
  registerCarPart(kind, 'body', 'default', ctx => {
    const { L, W, m, mat1, mat2, numMat, mats } = ctx;
    const g = new THREE.Group();

    const bodyStations = [
      { x: -L * 0.455, pts: makeFacetedRing(L * 0.044, L * 0.156, W * 0.405, W * 0.365, 0, 0.78, 0.025) },
      { x: -L * 0.385, pts: makeFacetedRing(L * 0.032, L * 0.166, W * 0.445, W * 0.415, 0, 0.76, 0.030) },
      { x: -L * 0.305, pts: makeFacetedRing(L * 0.030, L * 0.170, W * 0.355, W * 0.445, 0, 0.74, 0.035) },
      { x: -L * 0.160, pts: makeFacetedRing(L * 0.026, L * 0.168, W * 0.455, W * 0.425, 0, 0.74, 0.032) },
      { x:  L * 0.040, pts: makeFacetedRing(L * 0.026, L * 0.162, W * 0.452, W * 0.422, 0, 0.74, 0.030) },
      { x:  L * 0.180, pts: makeFacetedRing(L * 0.028, L * 0.158, W * 0.452, W * 0.422, 0, 0.74, 0.032) },
      { x:  L * 0.295, pts: makeFacetedRing(L * 0.030, L * 0.154, W * 0.355, W * 0.435, 0, 0.74, 0.035) },
      { x:  L * 0.395, pts: makeFacetedRing(L * 0.030, L * 0.122, W * 0.425, W * 0.375, 0, 0.75, 0.028) },
      { x:  L * 0.465, pts: makeFacetedRing(L * 0.032, L * 0.078, W * 0.355, W * 0.295, 0, 0.76, 0.020) },
    ];
    const bodyCutouts = [
      { xMin: L * 0.40, xMax: L * 0.46, yMin: L * 0.082, yMax: L * 0.118, zMin: W * 0.22, zMax: W * 0.35, mirrorZ: true },
    ];
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(bodyStations, { smooth: 3, cutouts: bodyCutouts }), mat1)));

    // Subtle low-profile wheel arches + dark recessed wheel-well liners
    addWheelArches(g, m.xF, m.xR, W * 0.455, m.rF, m.rR, W * 0.050, mat1, mats.carbon);

    for (const sgn of [-1, 1]) {
      // Carbon side skirts flush between wheel wells
      addBox(g, L * 0.41, L * 0.014, W * 0.036, mats.carbon, -L * 0.005, L * 0.020, sgn * W * 0.458);
      // Side brake/radiator duct
      addBox(g, L * 0.085, L * 0.042, W * 0.020, mats.carbon, -L * 0.145, L * 0.092, sgn * W * 0.448);
      // Aerodynamic GT side mirrors on door shoulder
      addBox(g, L * 0.012, L * 0.012, W * 0.048, mats.carbon, L * 0.115, L * 0.172, sgn * W * 0.415, 0, 0, sgn * 0.15);
      addBox(g, L * 0.030, L * 0.018, W * 0.044, mat2, L * 0.110, L * 0.180, sgn * W * 0.448);
      // Crisp lower body livery accent stripe
      addBox(g, L * 0.46, L * 0.012, W * 0.010, mat2, -L * 0.01, L * 0.112, sgn * W * 0.448);
    }

    // Vented hood louvre recessed into hood slope
    addBox(g, L * 0.095, L * 0.006, W * 0.24, mats.carbon, L * 0.285, L * 0.152, 0, 0, 0, -0.14);
    for (let i = -1; i <= 1; i++) {
      addBox(g, L * 0.012, L * 0.007, W * 0.22, mats.carbon, L * (0.26 + i * 0.026), L * 0.155 - i * 0.0035, 0, 0, 0, -0.26);
    }

    // Flush front radiator grille intake
    addBox(g, L * 0.020, L * 0.036, W * 0.42, mats.carbon, L * 0.460, L * 0.052, 0);

    // Flush recessed glass-lensed GT3 LED headlights & smoked rear LED taillights
    for (const sgn of [-1, 1]) {
      addHeadlightCluster(g, L * 0.432, L * 0.098, sgn * W * 0.285, L * 0.024, L * 0.022, W * 0.112, 0, sgn * -0.24, -0.32, {
        drlColor: 0xfff3c4,
        drlEmissive: 0xffd86b,
        intensity: 2.3,
      });
      addTaillightCluster(g, -L * 0.456, L * 0.116, sgn * W * 0.255, L * 0.018, L * 0.020, W * 0.152, 0, sgn * 0.08, 0);
    }

    // Center hood accent stripe
    addBox(g, L * 0.26, L * 0.004, W * 0.072, mat2, L * 0.30, L * 0.150, 0, 0, 0, -0.15);

    // Hood number decal
    const hoodNumGeo = new THREE.PlaneGeometry(L * 0.088, L * 0.088);
    hoodNumGeo.rotateX(-Math.PI / 2);
    hoodNumGeo.rotateY(Math.PI / 2);
    const hoodNum = new THREE.Mesh(hoodNumGeo, numMat);
    hoodNum.position.set(L * 0.355, L * 0.136, 0);
    hoodNum.rotation.z = -0.26;
    hoodNum.userData.numDecal = true;
    g.add(hoodNum);

    // Side door number decals
    for (const sgn of [-1, 1]) {
      const doorNumGeo = new THREE.PlaneGeometry(L * 0.095, L * 0.078);
      if (sgn < 0) doorNumGeo.rotateY(Math.PI);
      const doorNum = new THREE.Mesh(doorNumGeo, numMat);
      doorNum.position.set(L * 0.01, L * 0.105, sgn * (W * 0.452));
      doorNum.userData.numDecal = true;
      g.add(doorNum);
    }

    return g;
  });

  // 2. Splitter: flush integrated carbon front splitter + subtle dive planes (skews/detaches under frontAeroLoss)
  registerCarPart(kind, 'splitter', 'default', ctx => {
    const { L, W, m, mats } = ctx;
    const g = new THREE.Group();

    const frontBumperPivot = new THREE.Group();
    frontBumperPivot.position.set(L * 0.445, m.rF * 0.36, 0);

    const bladePts = [
      [-L * 0.040, -W * 0.445],
      [ L * 0.032, -W * 0.420],
      [ L * 0.044, -W * 0.260],
      [ L * 0.044,  W * 0.260],
      [ L * 0.032,  W * 0.420],
      [-L * 0.040,  W * 0.445],
    ];
    const bladeGeo = buildExtrudedPlateGeo(bladePts, L * 0.007, 0);
    bladeGeo.rotateX(Math.PI / 2);
    const blade = setShadow(new THREE.Mesh(bladeGeo, mats.carbon));
    blade.position.set(0, -L * 0.004, 0);
    frontBumperPivot.add(blade);

    for (const sgn of [-1, 1]) {
      addBox(frontBumperPivot, L * 0.042, L * 0.006, W * 0.045, mats.carbon, -L * 0.005, L * 0.030, sgn * W * 0.425, sgn * -0.18, sgn * -0.18, -0.15);
      addCyl(frontBumperPivot, L * 0.003, L * 0.003, L * 0.032, 6, mats.titanium, L * 0.014, L * 0.014, sgn * W * 0.20, 0, 0, -0.12);
    }

    g.userData.frontBumperPivot = frontBumperPivot;
    g.add(frontBumperPivot);
    return g;
  });

  // 3. Cockpit: smooth 7-station curved fastback greenhouse + sculpted painted roof shell & A/C pillars
  registerCarPart(kind, 'cockpit', 'default', ctx => {
    const { L, W, mat1, mat2, mats } = ctx;
    const g = new THREE.Group();

    // Smooth curved fastback glass canopy (7 stations, gentle tumblehome, no sharp trapezoid corners)
    const canopyStations = [
      { x: -L * 0.350, pts: makeFacetedRing(L * 0.160, L * 0.172, W * 0.345, W * 0.310, 0, 0.72, 0.020) },
      { x: -L * 0.255, pts: makeFacetedRing(L * 0.162, L * 0.214, W * 0.382, W * 0.320, 0, 0.70, 0.032) },
      { x: -L * 0.155, pts: makeFacetedRing(L * 0.162, L * 0.242, W * 0.395, W * 0.328, 0, 0.70, 0.042) },
      { x: -L * 0.045, pts: makeFacetedRing(L * 0.160, L * 0.252, W * 0.398, W * 0.332, 0, 0.70, 0.045) },
      { x:  L * 0.050, pts: makeFacetedRing(L * 0.158, L * 0.244, W * 0.395, W * 0.326, 0, 0.70, 0.042) },
      { x:  L * 0.120, pts: makeFacetedRing(L * 0.156, L * 0.208, W * 0.388, W * 0.320, 0, 0.72, 0.030) },
      { x:  L * 0.190, pts: makeFacetedRing(L * 0.154, L * 0.162, W * 0.372, W * 0.328, 0, 0.74, 0.018) },
    ];
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(canopyStations, { smooth: 3 }), mats.glass)));

    // Sculpted curved body-colored roof shell sitting flush over the glass top
    const roofStations = [
      { x: -L * 0.220, pts: makeFacetedRing(L * 0.218, L * 0.226, W * 0.325, W * 0.315, 0, 0.72, 0.025) },
      { x: -L * 0.140, pts: makeFacetedRing(L * 0.241, L * 0.250, W * 0.334, W * 0.322, 0, 0.72, 0.038) },
      { x: -L * 0.040, pts: makeFacetedRing(L * 0.250, L * 0.259, W * 0.338, W * 0.325, 0, 0.72, 0.042) },
      { x:  L * 0.055, pts: makeFacetedRing(L * 0.242, L * 0.251, W * 0.332, W * 0.320, 0, 0.72, 0.036) },
    ];
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(roofStations, { smooth: 3 }), mat1)));

    // Single continuous curved roof-rail arch (A-pillar -> roof rail -> fastback C-pillar) + flush B-pillar
    for (const sgn of [-1, 1]) {
      const a0 = [L * 0.192, L * 0.148, sgn * W * 0.375];
      const a1 = [L * 0.050, L * 0.244, sgn * W * 0.324];
      const rMid = [-L * 0.045, L * 0.252, sgn * W * 0.330];
      const c1 = [-L * 0.195, L * 0.226, sgn * W * 0.320];
      const c0 = [-L * 0.352, L * 0.156, sgn * W * 0.350];
      addSmoothArch(g, [a0, a1, rMid, c1, c0], L * 0.0090, mat1, 28);
      addPillar(g, -L * 0.055, L * 0.160, sgn * W * 0.394, -L * 0.055, L * 0.250, sgn * W * 0.330, L * 0.0065, mats.carbon, 0.06);
    }

    // Center roof accent stripe
    addBox(g, L * 0.22, L * 0.004, W * 0.068, mat2, -L * 0.06, L * 0.264, 0);

    return g;
  });

  // 4. Rear Wing: swan-neck carbon uprights, cambered airfoil blade, and shaped endplates
  registerCarPart(kind, 'rearWing', 'default', ctx => {
    const { L, W, mat2, mats } = ctx;
    const g = new THREE.Group();

    const wingX = -L * 0.435;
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
