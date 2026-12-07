// Procedural 3D NASCAR Cup / Late Model stock car parts (OVAL_SLOTS).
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

function makePlateGeo(len, wid, thick) {
  const hl = len * 0.5;
  const hw = wid * 0.5;
  const geo = buildExtrudedPlateGeo([[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw]], thick, 0);
  geo.rotateX(Math.PI / 2);
  return geo;
}

export function registerStockParts() {
  const kind = 'stock';

  // 1. Sculpted fastback stock-car body
  registerCarPart(kind, 'body', 'default', ctx => {
    const { L, W, m, mat1, mat2, numMat, mats } = ctx;
    const g = new THREE.Group();

    // Main lofted lower-to-beltline stock-car body with muscular fender bulges
    const stations = [
      { x: -L * 0.485, pts: makeFacetedRing(L * 0.045, L * 0.210, W * 0.435, W * 0.420) },
      { x: -L * 0.420, pts: makeFacetedRing(L * 0.040, L * 0.222, W * 0.468, W * 0.452) },
      { x: -L * 0.300, pts: makeFacetedRing(L * 0.042, L * 0.228, W * 0.355, W * 0.458, 0, 0.72, 0.01) },
      { x: -L * 0.140, pts: makeFacetedRing(L * 0.036, L * 0.224, W * 0.468, W * 0.452) },
      { x:  L * 0.040, pts: makeFacetedRing(L * 0.036, L * 0.220, W * 0.468, W * 0.452) },
      { x:  L * 0.175, pts: makeFacetedRing(L * 0.040, L * 0.214, W * 0.465, W * 0.452) },
      { x:  L * 0.300, pts: makeFacetedRing(L * 0.042, L * 0.198, W * 0.355, W * 0.452, 0, 0.72, 0.01) },
      { x:  L * 0.415, pts: makeFacetedRing(L * 0.046, L * 0.168, W * 0.455, W * 0.430) },
      { x:  L * 0.485, pts: makeFacetedRing(L * 0.052, L * 0.132, W * 0.422, W * 0.390) },
    ];
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(stations), mat1)));
    addWheelArches(g, m.xF, m.xR, W * 0.465, m.rF, m.rR, W * 0.052, mat1, mats.carbon);

    // Lower rocker skirts (carbon)
    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.43, L * 0.022, W * 0.032, mats.carbon, 0, L * 0.036, sgn * W * 0.472);
    }

    // Fastback greenhouse (glass)
    const glassStations = [
      { x: -L * 0.340, pts: makeFacetedRing(L * 0.208, L * 0.226, W * 0.382, W * 0.340) },
      { x: -L * 0.200, pts: makeFacetedRing(L * 0.216, L * 0.292, W * 0.402, W * 0.332) },
      { x: -L * 0.070, pts: makeFacetedRing(L * 0.218, L * 0.312, W * 0.404, W * 0.330) },
      { x:  L * 0.055, pts: makeFacetedRing(L * 0.216, L * 0.306, W * 0.398, W * 0.326) },
      { x:  L * 0.175, pts: makeFacetedRing(L * 0.204, L * 0.218, W * 0.386, W * 0.348) },
    ];
    g.add(setShadow(new THREE.Mesh(buildLoftedHull(glassStations), mats.glass)));

    // Painted roof cap & A/C pillar trim
    const roofCap = setShadow(new THREE.Mesh(
      makePlateGeo(L * 0.165, W * 0.630, L * 0.012),
      mat1
    ));
    roofCap.position.set(-L * 0.012, L * 0.309, 0);
    g.add(roofCap);

    // Roof flaps (recessed safety flaps)
    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.052, L * 0.004, W * 0.145, mats.carbon, -L * 0.055, L * 0.316, sgn * W * 0.155);
    }

    // Hood louver / heat extractor vent
    addBox(g, L * 0.115, L * 0.008, W * 0.280, mats.carbon, L * 0.275, L * 0.204, 0, 0, 0, -0.14);
    for (let i = 0; i < 4; i++) {
      addBox(g, L * 0.010, L * 0.010, W * 0.260, mats.darkMetal, L * (0.235 + i * 0.025), L * 0.208, 0, 0, 0, -0.14);
    }

    // Side-exit exhaust pipes (passenger/right side + symmetric under-rocker)
    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.075, L * 0.016, W * 0.028, mats.darkMetal, -L * 0.04, L * 0.036, sgn * W * 0.486);
      addCyl(g, L * 0.010, L * 0.010, L * 0.042, 10, mats.exhaust, -L * 0.04, L * 0.036, sgn * W * 0.494, Math.PI / 2, 0, 0);
    }

    // Painted headlight decals on front fenders
    const headlightMat = makeStdMat(0xeef5ff, 0.18, 0.25, { emissive: 0x334466, emissiveIntensity: 0.35 });
    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.024, L * 0.032, W * 0.135, headlightMat, L * 0.476, L * 0.114, sgn * W * 0.310, 0, sgn * 0.18, -0.18);
    }

    // Livery accent stripes (mat2) along hood and side flanks
    addBox(g, L * 0.240, L * 0.004, W * 0.110, mat2, L * 0.320, L * 0.194, 0, 0, 0, -0.16);
    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.560, L * 0.024, W * 0.014, mat2, -L * 0.020, L * 0.115, sgn * W * 0.474);
    }

    // Roof number decal
    const roofNumGeo = new THREE.PlaneGeometry(L * 0.125, L * 0.125);
    roofNumGeo.rotateX(-Math.PI / 2);
    roofNumGeo.rotateY(Math.PI / 2);
    const roofNum = new THREE.Mesh(roofNumGeo, numMat);
    roofNum.position.set(L * 0.008, L * 0.317, 0);
    roofNum.userData.numDecal = true;
    g.add(roofNum);

    // Door number decals (left & right)
    for (const sgn of [-1, 1]) {
      const doorNumGeo = new THREE.PlaneGeometry(L * 0.135, L * 0.105);
      if (sgn < 0) doorNumGeo.rotateY(Math.PI);
      const doorNum = new THREE.Mesh(doorNumGeo, numMat);
      doorNum.position.set(-L * 0.025, L * 0.155, sgn * W * 0.478);
      doorNum.userData.numDecal = true;
      g.add(doorNum);
    }

    return g;
  });

  // 2. Front bumper & splitter assembly (articulated pivot)
  registerCarPart(kind, 'frontBumper', 'default', ctx => {
    const { L, W, m, mat1, mat2, mats } = ctx;
    const g = new THREE.Group();

    const frontBumperPivot = new THREE.Group();
    frontBumperPivot.position.set(L * 0.475, m.rF * 0.36, 0);

    // Sculpted stock-car front valence
    const valence = setShadow(new THREE.Mesh(
      makePlateGeo(L * 0.068, W * 0.840, L * 0.064),
      mat1
    ));
    valence.position.set(0, L * 0.026, 0);
    frontBumperPivot.add(valence);

    // Lower carbon splitter lip
    const splitter = setShadow(new THREE.Mesh(
      makePlateGeo(L * 0.088, W * 0.880, L * 0.010),
      mats.carbon
    ));
    splitter.position.set(L * 0.014, -L * 0.008, 0);
    frontBumperPivot.add(splitter);

    // Splitter support rods
    for (const sgn of [-1, 1]) {
      addCyl(frontBumperPivot, L * 0.004, L * 0.004, L * 0.036, 6, mats.darkMetal, L * 0.032, L * 0.010, sgn * W * 0.210, 0, 0, 0.22);
    }

    // Upper & lower radiator grille mesh
    addBox(frontBumperPivot, L * 0.014, L * 0.026, W * 0.440, mats.carbon, L * 0.034, L * 0.044, 0);
    addBox(frontBumperPivot, L * 0.014, L * 0.022, W * 0.520, mats.darkMetal, L * 0.035, L * 0.012, 0);

    // Accent bumper strip
    addBox(frontBumperPivot, L * 0.016, L * 0.010, W * 0.780, mat2, L * 0.034, L * 0.062, 0);

    g.userData.frontBumperPivot = frontBumperPivot;
    g.add(frontBumperPivot);
    return g;
  });

  // 3. Rear bumper, diffuser valance & tail-light trim
  registerCarPart(kind, 'rearBumper', 'default', ctx => {
    const { L, W, mat1, mats } = ctx;
    const g = new THREE.Group();

    // Sculpted rear fascia panel
    const fascia = setShadow(new THREE.Mesh(
      makePlateGeo(L * 0.056, W * 0.850, L * 0.086),
      mat1
    ));
    fascia.position.set(-L * 0.472, L * 0.118, 0);
    g.add(fascia);

    // Rear diffuser valance (carbon)
    const diffuser = setShadow(new THREE.Mesh(
      makePlateGeo(L * 0.065, W * 0.780, L * 0.028),
      mats.carbon
    ));
    diffuser.position.set(-L * 0.476, L * 0.048, 0);
    g.add(diffuser);

    // Diffuser strakes
    for (const zOff of [-0.26, -0.13, 0, 0.13, 0.26]) {
      addBox(g, L * 0.062, L * 0.028, W * 0.014, mats.darkMetal, -L * 0.478, L * 0.046, W * zOff);
    }

    // Tail-light housing trim
    const tailMat = makeStdMat(0xd91b24, 0.22, 0.15, { emissive: 0x88080e, emissiveIntensity: 0.45 });
    for (const sgn of [-1, 1]) {
      addBox(g, L * 0.014, L * 0.028, W * 0.165, mats.carbon, -L * 0.494, L * 0.158, sgn * W * 0.295);
      addBox(g, L * 0.016, L * 0.020, W * 0.145, tailMat, -L * 0.496, L * 0.158, sgn * W * 0.295);
    }

    return g;
  });

  // 4. Classic angled NASCAR rear blade spoiler
  registerCarPart(kind, 'spoiler', 'default', ctx => {
    const { L, W, mat1, mats } = ctx;
    const g = new THREE.Group();

    // Main angled blade spoiler
    const blade = setShadow(new THREE.Mesh(
      buildWingBladeGeo(W * 0.840, L * 0.068, L * 0.010, 0.02),
      mat1
    ));
    blade.position.set(-L * 0.466, L * 0.236, 0);
    blade.rotation.z = 0.72;
    g.add(blade);

    // Clear/carbon upper Gurney lip
    const upperLip = setShadow(new THREE.Mesh(
      makePlateGeo(L * 0.016, W * 0.830, L * 0.008),
      mats.carbon
    ));
    upperLip.position.set(-L * 0.484, L * 0.258, 0);
    upperLip.rotation.z = 0.72;
    g.add(upperLip);

    // Rear support struts
    for (const zOff of [-0.30, -0.10, 0.10, 0.30]) {
      addBox(g, L * 0.026, L * 0.038, W * 0.012, mats.darkMetal, -L * 0.478, L * 0.226, W * zOff, 0, 0, -0.35);
    }

    return g;
  });

  // 5. Stock-car wheels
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
