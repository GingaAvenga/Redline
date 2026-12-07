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
} from './cars3d-geom.js';

export function registerGtParts() {
  const kind = 'gt';

  // 1. Body: sculpted GT3/GT4 lofted hull, flared fenders, hood louvre, grille, headlights, mirrors, decals
  registerCarPart(kind, 'body', 'default', ctx => {
    const { L, W, m, mat1, mat2, numMat, mats } = ctx;
    const g = new THREE.Group();

    const bodyStations = [
      { x: -L * 0.48, pts: makeFacetedRing(L * 0.042, L * 0.165, W * 0.41, W * 0.36, 0, 0.78, 0.03) },
      { x: -L * 0.34, pts: makeFacetedRing(L * 0.028, L * 0.180, W * 0.47, W * 0.43, 0, 0.74, 0.04) },
      { x: -L * 0.12, pts: makeFacetedRing(L * 0.026, L * 0.175, W * 0.45, W * 0.41, 0, 0.74, 0.04) },
      { x:  L * 0.14, pts: makeFacetedRing(L * 0.026, L * 0.165, W * 0.45, W * 0.41, 0, 0.74, 0.04) },
      { x:  L * 0.30, pts: makeFacetedRing(L * 0.028, L * 0.155, W * 0.46, W * 0.41, 0, 0.74, 0.04) },
      { x:  L * 0.43, pts: makeFacetedRing(L * 0.032, L * 0.118, W * 0.42, W * 0.35, 0, 0.76, 0.03) },
      { x:  L * 0.49, pts: makeFacetedRing(L * 0.036, L * 0.088, W * 0.34, W * 0.27, 0, 0.78, 0.02) },
    ];
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(bodyStations), mat1)));

    // Flared front & rear wheel arch fenders
    for (const sgn of [-1, 1]) {
      const fArch = [
        { x: m.xF - L * 0.11, pts: makeFacetedRing(L * 0.035, L * 0.155, W * 0.04, W * 0.03, sgn * W * 0.43, 0.72, 0.03) },
        { x: m.xF,            pts: makeFacetedRing(L * 0.055, L * 0.178, W * 0.075, W * 0.060, sgn * W * 0.455, 0.72, 0.05) },
        { x: m.xF + L * 0.10, pts: makeFacetedRing(L * 0.035, L * 0.140, W * 0.04, W * 0.03, sgn * W * 0.425, 0.72, 0.03) },
      ];
      g.add(setShadow(new THREE.Mesh(buildLoftedHull(fArch), mat1)));

      const rArch = [
        { x: m.xR - L * 0.11, pts: makeFacetedRing(L * 0.040, L * 0.172, W * 0.045, W * 0.035, sgn * W * 0.435, 0.72, 0.03) },
        { x: m.xR,            pts: makeFacetedRing(L * 0.060, L * 0.192, W * 0.085, W * 0.070, sgn * W * 0.465, 0.72, 0.05) },
        { x: m.xR + L * 0.11, pts: makeFacetedRing(L * 0.038, L * 0.175, W * 0.045, W * 0.035, sgn * W * 0.440, 0.72, 0.03) },
      ];
      g.add(setShadow(new THREE.Mesh(buildLoftedHull(rArch), mat1)));

      // Carbon side skirts
      addBox(g, L * 0.42, L * 0.016, W * 0.045, mats.carbon, 0, L * 0.022, sgn * W * 0.465);

      // Side brake cooling ducts behind front wheels
      addBox(g, L * 0.09, L * 0.045, W * 0.025, mats.carbon, -L * 0.16, L * 0.095, sgn * W * 0.445);

      // Aerodynamic GT side mirrors
      addBox(g, L * 0.014, L * 0.014, W * 0.055, mats.carbon, L * 0.14, L * 0.185, sgn * W * 0.405, 0, 0, sgn * 0.18);
      addBox(g, L * 0.034, L * 0.022, W * 0.048, mat2, L * 0.135, L * 0.194, sgn * W * 0.442);
    }

    // Vented hood louvre
    addBox(g, L * 0.11, L * 0.008, W * 0.24, mats.carbon, L * 0.30, L * 0.153, 0, 0, 0, -0.14);
    for (let i = -1; i <= 1; i++) {
      addBox(g, L * 0.014, L * 0.009, W * 0.22, mats.carbon, L * (0.27 + i * 0.03), L * 0.158 - i * 0.004, 0, 0, 0, -0.28);
    }

    // Front radiator grille intake
    addBox(g, L * 0.024, L * 0.044, W * 0.38, mats.carbon, L * 0.486, L * 0.058, 0);

    // LED headlight housings
    const headMat = makeStdMat(0xeef6ff, 0.15, 0.2, { emissive: 0xdbeeff, emissiveIntensity: 1.6 });
    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.035, L * 0.024, W * 0.095, mats.carbon, L * 0.455, L * 0.098, sgn * W * 0.275, 0, sgn * -0.22, -0.18);
      addBox(g, L * 0.020, L * 0.012, W * 0.080, headMat, L * 0.468, L * 0.098, sgn * W * 0.278, 0, sgn * -0.22, -0.18);
    }

    // Livery accent stripes
    addBox(g, L * 0.34, L * 0.004, W * 0.075, mat2, L * 0.30, L * 0.152, 0, 0, 0, -0.14);
    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.56, L * 0.014, W * 0.012, mat2, -L * 0.04, L * 0.118, sgn * W * 0.445);
    }

    // Hood number decal
    const hoodNumGeo = new THREE.PlaneGeometry(L * 0.095, L * 0.095);
    hoodNumGeo.rotateX(-Math.PI / 2);
    hoodNumGeo.rotateY(Math.PI / 2);
    const hoodNum = new THREE.Mesh(hoodNumGeo, numMat);
    hoodNum.position.set(L * 0.38, L * 0.138, 0);
    hoodNum.rotation.z = -0.22;
    hoodNum.userData.numDecal = true;
    g.add(hoodNum);

    // Side door number decals
    for (const sgn of [-1, 1]) {
      const doorNumGeo = new THREE.PlaneGeometry(L * 0.105, L * 0.105);
      if (sgn > 0) doorNumGeo.rotateY(Math.PI);
      const doorNum = new THREE.Mesh(doorNumGeo, numMat);
      doorNum.position.set(-L * 0.02, L * 0.105, sgn * W * 0.442);
      doorNum.userData.numDecal = true;
      g.add(doorNum);
    }

    return g;
  });

  // 2. Splitter: articulated frontBumperPivot with carbon splitter blade, dive planes, and struts
  registerCarPart(kind, 'splitter', 'default', ctx => {
    const { L, W, m, mat2, mats } = ctx;
    const g = new THREE.Group();

    const frontBumperPivot = new THREE.Group();
    frontBumperPivot.position.set(L * 0.47, m.rF * 0.34, 0);

    // Sculpted carbon front splitter blade
    const bladePts = [
      [-L * 0.04, -W * 0.44],
      [ L * 0.045, -W * 0.41],
      [ L * 0.068, -W * 0.24],
      [ L * 0.072,  0],
      [ L * 0.068,  W * 0.24],
      [ L * 0.045,  W * 0.41],
      [-L * 0.04,  W * 0.44],
    ];
    const bladeGeo = buildExtrudedPlateGeo(bladePts, L * 0.008, L * 0.001);
    bladeGeo.rotateX(Math.PI / 2);
    const blade = setShadow(new THREE.Mesh(bladeGeo, mats.carbon));
    blade.position.set(0, -L * 0.006, 0);
    frontBumperPivot.add(blade);

    // Twin corner dive planes / canards + splitter support struts
    for (const sgn of [-1, 1]) {
      addBox(frontBumperPivot, L * 0.048, L * 0.006, W * 0.075, mats.carbon, L * 0.015, L * 0.028, sgn * W * 0.415, sgn * 0.18, sgn * -0.20, -0.18);
      addBox(frontBumperPivot, L * 0.008, L * 0.008, W * 0.075, mat2, L * 0.046, -L * 0.002, sgn * W * 0.35);
      addCyl(frontBumperPivot, L * 0.0035, L * 0.0035, L * 0.042, 6, mats.titanium, L * 0.040, L * 0.016, sgn * W * 0.15, 0, 0, -0.22);
    }

    g.userData.frontBumperPivot = frontBumperPivot;
    g.add(frontBumperPivot);
    return g;
  });

  // 3. Cockpit: raked lofted greenhouse canopy, painted roof cap, A/B/C pillars, rollcage & driver silhouette
  registerCarPart(kind, 'cockpit', 'default', ctx => {
    const { L, W, mat1, mats } = ctx;
    const g = new THREE.Group();

    const canopyStations = [
      { x: -L * 0.30, pts: makeFacetedRing(L * 0.162, L * 0.205, W * 0.31, W * 0.22, 0, 0.72, 0.03) },
      { x: -L * 0.14, pts: makeFacetedRing(L * 0.165, L * 0.268, W * 0.34, W * 0.25, 0, 0.72, 0.04) },
      { x:  L * 0.04, pts: makeFacetedRing(L * 0.162, L * 0.268, W * 0.34, W * 0.25, 0, 0.72, 0.04) },
      { x:  L * 0.21, pts: makeFacetedRing(L * 0.152, L * 0.178, W * 0.32, W * 0.26, 0, 0.74, 0.03) },
    ];
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(canopyStations), mats.glass)));

    // Painted roof cap
    const roofCap = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.19, L * 0.014, W * 0.44), mat1));
    roofCap.position.set(-L * 0.05, L * 0.266, 0);
    g.add(roofCap);

    // A/B/C pillars
    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.17, L * 0.016, W * 0.022, mats.carbon, L * 0.125, L * 0.218, sgn * W * 0.265, 0, 0, -0.52);
      addBox(g, L * 0.024, L * 0.095, W * 0.020, mats.carbon, -L * 0.06, L * 0.215, sgn * W * 0.285);
      addBox(g, L * 0.16, L * 0.018, W * 0.024, mats.carbon, -L * 0.22, L * 0.232, sgn * W * 0.255, 0, 0, 0.36);
    }

    // Visible interior rollcage & driver helmet silhouette
    const cageMat = mats.titanium;
    for (const sgn of [-1, 1]) {
      addCyl(g, L * 0.005, L * 0.005, L * 0.09, 6, cageMat, -L * 0.08, L * 0.21, sgn * W * 0.16);
    }
    addCyl(g, L * 0.005, L * 0.005, W * 0.32, 6, cageMat, -L * 0.08, L * 0.25, 0, Math.PI / 2, 0, 0);
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(L * 0.032, 10, 8), mats.carbon);
    helmet.position.set(-L * 0.04, L * 0.205, 0);
    g.add(helmet);

    return g;
  });

  // 4. Rear Wing: swan-neck carbon uprights, cambered airfoil blade, shaped endplates with mat2 accent
  registerCarPart(kind, 'rearWing', 'default', ctx => {
    const { L, W, mat2, mats } = ctx;
    const g = new THREE.Group();

    const wingX = -L * 0.485;
    const wingY = L * 0.285;

    // Swan-neck carbon uprights
    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.045, L * 0.135, W * 0.016, mats.carbon, -L * 0.445, L * 0.225, sgn * W * 0.155, 0, 0, 0.22);
      addBox(g, L * 0.065, L * 0.016, W * 0.016, mats.carbon, -L * 0.465, L * 0.292, sgn * W * 0.155);
    }

    // Cambered airfoil blade
    const bladeGeo = buildWingBladeGeo(W * 0.88, L * 0.095, L * 0.085, L * 0.014, 0, 0.08, 0.12, 0);
    const blade = setShadow(new THREE.Mesh(bladeGeo, mats.carbon));
    blade.position.set(wingX, wingY, 0);
    g.add(blade);

    // Shaped endplates with mat2 accent
    const epPts = [
      [-L * 0.06, -L * 0.055],
      [ L * 0.06, -L * 0.035],
      [ L * 0.06,  L * 0.032],
      [-L * 0.06,  L * 0.038],
    ];
    for (const sgn of [-1, 1]) {
      const epGeo = buildExtrudedPlateGeo(epPts, W * 0.010, 0);
      const ep = setShadow(new THREE.Mesh(epGeo, mats.carbon));
      ep.position.set(wingX, wingY - L * 0.006, sgn * W * 0.44 - (sgn > 0 ? W * 0.010 : 0));
      g.add(ep);

      addBox(g, L * 0.085, L * 0.012, W * 0.014, mat2, wingX, wingY + L * 0.016, sgn * W * 0.442);
    }

    return g;
  });

  // 5. Diffuser: sculpted rear carbon diffuser tray with vertical strakes and twin exhaust tips
  registerCarPart(kind, 'diffuser', 'default', ctx => {
    const { L, W, mats } = ctx;
    const g = new THREE.Group();

    // Diffuser tray
    addBox(g, L * 0.12, L * 0.018, W * 0.62, mats.carbon, -L * 0.445, L * 0.034, 0, 0, 0, -0.18);

    // Vertical strakes
    for (const zFrac of [-0.24, -0.12, 0, 0.12, 0.24]) {
      addBox(g, L * 0.11, L * 0.042, W * 0.012, mats.carbon, -L * 0.45, L * 0.044, W * zFrac, 0, 0, -0.12);
    }

    // Twin exhaust tips
    for (const sgn of [-1, 1]) {
      addCyl(g, L * 0.016, L * 0.016, L * 0.055, 10, mats.exhaust, -L * 0.485, L * 0.052, sgn * W * 0.145, 0, 0, Math.PI / 2);
    }

    return g;
  });

  // 6. Wheels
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
