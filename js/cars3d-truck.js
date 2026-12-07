// NASCAR Craftsman Truck Series racing pickup 3D procedural part builders.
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

export function registerTruckParts() {
  const kind = 'truck';

  // 1. Body: sculpted lofted racing pickup hull, cab, recessed bed + tonneau, exhausts, skirts, grille, headlights, decals
  registerCarPart(kind, 'body', 'default', ctx => {
    const { L, W, m, mat1, mat2, numMat, mats } = ctx;
    const g = new THREE.Group();

    const bodyBot = m.rF * 0.28;
    const hoodTop = L * 0.148;
    const bedTop = L * 0.142;

    // Lower main pickup body (sculpted lofted hull from rear tailgate to nose)
    const hullStations = [
      { x: -L * 0.485, pts: makeFacetedRing(bodyBot + L * 0.015, bedTop * 0.96, W * 0.40, W * 0.39, 0, 0.78, 0.015) },
      { x: -L * 0.305, pts: makeFacetedRing(bodyBot, bedTop, W * 0.355, W * 0.435, 0, 0.78, 0.018) },
      { x: -L * 0.15,  pts: makeFacetedRing(bodyBot, bedTop * 1.02, W * 0.465, W * 0.45, 0, 0.78, 0.020) },
      { x:  L * 0.12,  pts: makeFacetedRing(bodyBot, hoodTop, W * 0.465, W * 0.445, 0, 0.76, 0.025) },
      { x:  L * 0.305, pts: makeFacetedRing(bodyBot, hoodTop * 0.96, W * 0.355, W * 0.425, 0, 0.75, 0.028) },
      { x:  L * 0.41,  pts: makeFacetedRing(bodyBot + L * 0.006, hoodTop * 0.88, W * 0.425, W * 0.395, 0, 0.72, 0.025) },
      { x:  L * 0.485, pts: makeFacetedRing(bodyBot + L * 0.018, hoodTop * 0.78, W * 0.37, W * 0.34, 0, 0.70, 0.020) },
    ];
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(hullStations), mat1)));
    addWheelArches(g, m.xF, m.xR, W * 0.465, m.rF, m.rR, W * 0.052, mat1, mats.carbon);

    // Muscular hood power bulge
    addBox(g, L * 0.22, L * 0.016, W * 0.26, mat1, L * 0.27, hoodTop * 0.94, 0, 0, 0, -0.055);
    addBox(g, L * 0.16, L * 0.008, W * 0.18, mats.carbon, L * 0.29, hoodTop * 0.985, 0, 0, 0, -0.055);

    // Upright raked pickup cab (windshield, cab roof, rear cab window)
    const cabBaseY = hoodTop * 0.97;
    const cabTopY = L * 0.242;
    const cabStations = [
      { x: -L * 0.11, pts: makeFacetedRing(cabBaseY, cabTopY * 0.99, W * 0.41, W * 0.35, 0, 0.78, 0.018) },
      { x: -L * 0.02, pts: makeFacetedRing(cabBaseY, cabTopY, W * 0.415, W * 0.355, 0, 0.78, 0.022) },
      { x:  L * 0.08, pts: makeFacetedRing(cabBaseY, cabTopY * 0.985, W * 0.41, W * 0.345, 0, 0.78, 0.020) },
      { x:  L * 0.18, pts: makeFacetedRing(cabBaseY, cabBaseY + L * 0.012, W * 0.415, W * 0.38, 0, 0.76, 0.015) },
    ];
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(cabStations), mat1)));

    // Cab roof cap
    addBox(g, L * 0.17, L * 0.012, W * 0.66, mat1, -L * 0.01, cabTopY - L * 0.002, 0);

    // Raked front windshield (mats.glass) sitting cleanly proud of cab front slope
    addBox(g, L * 0.125, L * 0.012, W * 0.68, mats.glass, L * 0.138, (cabBaseY + cabTopY) * 0.50, 0, 0, 0, -0.68);

    // Side cab windows (mats.glass)
    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.16, L * 0.062, W * 0.012, mats.glass, -L * 0.005, (cabBaseY + cabTopY) * 0.50, sgn * W * 0.372, sgn * 0.14, 0, 0);
    }

    // Rear cab window
    addBox(g, L * 0.012, L * 0.058, W * 0.62, mats.glass, -L * 0.106, (cabBaseY + cabTopY) * 0.50, 0, 0, 0, 0.12);

    // Recessed rear pickup bed with tonneau cover (mat2 / mats.carbon)
    addBox(g, L * 0.34, L * 0.012, W * 0.72, mats.carbon, -L * 0.295, bedTop * 0.965, 0);
    addBox(g, L * 0.31, L * 0.007, W * 0.64, mat2, -L * 0.295, bedTop * 0.995, 0);

    // Side skirts & side-exit exhausts
    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.44, L * 0.024, W * 0.025, mats.carbon, 0, bodyBot + L * 0.008, sgn * W * 0.468);
      // Side-exit exhaust pipe & tip ahead of rear wheel
      addCyl(g, L * 0.014, L * 0.014, L * 0.10, 12, mats.exhaust, -L * 0.13, bodyBot + L * 0.018, sgn * W * 0.468, 0, 0, Math.PI / 2);
      addCyl(g, L * 0.016, L * 0.016, L * 0.032, 12, mats.exhaust, -L * 0.18, bodyBot + L * 0.018, sgn * W * 0.478, 0, sgn * 0.35, Math.PI / 2);
    }

    // Bold front grille & LED headlights
    addBox(g, L * 0.018, L * 0.048, W * 0.54, mats.carbon, L * 0.482, bodyBot + L * 0.044, 0);
    const ledMat = makeStdMat(0xeef6ff, 0.2, 0.3, { emissive: 0xdbeafe, emissiveIntensity: 0.9 });
    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.022, L * 0.022, W * 0.14, ledMat, L * 0.472, bodyBot + L * 0.058, sgn * W * 0.31);
    }

    // Livery stripes (mat2)
    addBox(g, L * 0.22, L * 0.004, W * 0.12, mat2, L * 0.30, hoodTop * 0.955, 0, 0, 0, -0.055);
    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.56, L * 0.018, W * 0.008, mat2, -L * 0.04, bodyBot + L * 0.055, sgn * W * 0.464);
    }

    // Roof number decal
    const roofNumGeo = new THREE.PlaneGeometry(L * 0.11, L * 0.11);
    roofNumGeo.rotateX(-Math.PI / 2);
    roofNumGeo.rotateY(Math.PI / 2);
    const roofNum = new THREE.Mesh(roofNumGeo, numMat);
    roofNum.position.set(-L * 0.01, cabTopY + L * 0.006, 0);
    roofNum.userData.numDecal = true;
    g.add(roofNum);

    // Door number decals (left and right)
    for (const sgn of [-1, 1]) {
      const doorNumGeo = new THREE.PlaneGeometry(L * 0.10, L * 0.075);
      if (sgn > 0) doorNumGeo.rotateY(Math.PI);
      const doorNum = new THREE.Mesh(doorNumGeo, numMat);
      doorNum.position.set(L * 0.02, bodyBot + L * 0.068, sgn * W * 0.468);
      doorNum.userData.numDecal = true;
      g.add(doorNum);
    }

    return g;
  });

  // 2. Front bumper: pivot at (L * 0.475, m.rF * 0.36, 0) with sculpted air dam/valence, carbon splitter, mesh grille
  registerCarPart(kind, 'frontBumper', 'default', ctx => {
    const { L, W, m, mat1, mat2, mats } = ctx;
    const g = new THREE.Group();

    const frontBumperPivot = new THREE.Group();
    frontBumperPivot.position.set(L * 0.475, m.rF * 0.36, 0);

    // Sculpted racing pickup front air dam / valence
    addBox(frontBumperPivot, L * 0.042, L * 0.046, W * 0.80, mat1, 0, 0, 0);
    // Accent bumper trim
    addBox(frontBumperPivot, L * 0.045, L * 0.012, W * 0.76, mat2, L * 0.002, L * 0.016, 0);
    // Lower carbon splitter
    addBox(frontBumperPivot, L * 0.065, L * 0.009, W * 0.84, mats.carbon, L * 0.012, -L * 0.024, 0);
    // Lower mesh grille
    addBox(frontBumperPivot, L * 0.016, L * 0.026, W * 0.52, mats.carbon, L * 0.018, -L * 0.004, 0);

    g.userData.frontBumperPivot = frontBumperPivot;
    g.add(frontBumperPivot);
    return g;
  });

  // 3. Rear bumper: sculpted tailgate rear fascia and lower rear valance
  registerCarPart(kind, 'rearBumper', 'default', ctx => {
    const { L, W, m, mat1, mat2, mats } = ctx;
    const g = new THREE.Group();
    const yBase = m.rR * 0.38;

    // Sculpted tailgate rear fascia
    addBox(g, L * 0.036, L * 0.056, W * 0.80, mat1, -L * 0.488, yBase + L * 0.018, 0);
    addBox(g, L * 0.038, L * 0.012, W * 0.76, mat2, -L * 0.490, yBase + L * 0.038, 0);
    // Lower rear valance
    addBox(g, L * 0.040, L * 0.022, W * 0.78, mats.carbon, -L * 0.486, yBase - L * 0.016, 0);

    return g;
  });

  // 4. Spoiler: tall NASCAR Truck Series rear tailgate spoiler blade with vertical support braces
  registerCarPart(kind, 'spoiler', 'default', ctx => {
    const { L, W, mat1, mat2, mats } = ctx;
    const g = new THREE.Group();

    const bladeSpan = W * 0.80;
    const bladeGeo = buildWingBladeGeo(bladeSpan, L * 0.055, L * 0.052, L * 0.008, 0, 0.04, 0.55, 0);
    const blade = setShadow(new THREE.Mesh(bladeGeo, mat2));
    blade.position.set(-L * 0.486, L * 0.168, 0);
    g.add(blade);

    // Endplates
    const endGeo = buildExtrudedPlateGeo([
      [-L * 0.032, -L * 0.018],
      [ L * 0.026, -L * 0.018],
      [ L * 0.022,  L * 0.034],
      [-L * 0.028,  L * 0.034],
    ], L * 0.006, 0.001);
    for (const sgn of [-1, 1]) {
      const ep = setShadow(new THREE.Mesh(endGeo, mat1));
      ep.position.set(-L * 0.486, L * 0.162, sgn * bladeSpan * 0.5);
      g.add(ep);
    }

    // Vertical support braces
    for (const zFrac of [-0.28, 0, 0.28]) {
      addBox(g, L * 0.010, L * 0.048, W * 0.014, mats.carbon, -L * 0.478, L * 0.156, W * zFrac, 0, 0, -0.22);
    }

    return g;
  });

  // 5. Wheels: standard racing truck wheels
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
