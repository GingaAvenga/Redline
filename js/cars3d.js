// Procedural 3D car builders: kart, open-wheel dispatch, stock/GT/prototype, safety car, and tow truck.
import * as THREE from 'three';
import { CAR } from './data.js';
import { setShadow, makeStdMat, makePaintMat, getSharedAssets, makeNumberDecalMaterial, buildLoftedHull, makeFacetedRing, buildWingBladeGeo, makeStrut, aimStrut, addBox, addCyl, addStandardWheels, addBrakeLights, addBoostMesh, buildDebrisGeometry, getDebrisGeometry } from './cars3d-geom.js';
import { OPEN_WHEEL_SLOTS, CAR_PART_REGISTRY, registerCarPart, createOpenWheelRig } from './cars3d-openwheel.js';

export { OPEN_WHEEL_SLOTS, CAR_PART_REGISTRY, registerCarPart, buildLoftedHull, buildWingBladeGeo, buildDebrisGeometry, getDebrisGeometry };

export const CLOSED_AERO_SLOTS = ['body', 'splitter', 'rearWing', 'diffuser', 'cockpit', 'wheels'];
export const OVAL_SLOTS = ['body', 'frontBumper', 'rearBumper', 'spoiler', 'wheels'];
export const KART_SLOTS = ['chassis', 'bumpers', 'wheels'];

function registerClassFamilyDefaults() {
  const families = [
    [['gt', 'proto', 'hyper'], CLOSED_AERO_SLOTS],
    [['stock', 'truck'], OVAL_SLOTS],
    [['kart'], KART_SLOTS],
  ];
  for (const [kinds, slots] of families) {
    for (const kind of kinds) {
      for (const slot of slots) {
        if (!CAR_PART_REGISTRY[kind]?.[slot]?.default) {
          registerCarPart(kind, slot, 'default', () => new THREE.Group());
        }
      }
    }
  }
}
registerClassFamilyDefaults();

function createSlotAnchors(group, slotNames) {
  const slots = {};
  for (const slotName of slotNames) {
    const anchor = new THREE.Group();
    anchor.name = 'slot:' + slotName;
    group.add(anchor);
    slots[slotName] = anchor;
  }
  return slots;
}

function applySlotDamageVisibility(slots, slotDmg) {
  if (!slots) return;
  for (const [slotName, anchor] of Object.entries(slots)) {
    const dmg = slotDmg?.[slotName];
    const hidden = !!(dmg && (dmg.detached === true || dmg.intact === false));
    anchor.visible = !hidden;
  }
}

/* ---------- High-Detail Procedural CIK Racing Kart ---------- */
function createKartRig(L, W, c1, c2, opts = {}) {
  const assets = getSharedAssets();
  const mats = assets.mats;
  const group = new THREE.Group();
  const slots = createSlotAnchors(group, KART_SLOTS);
  const mat1 = makePaintMat(c1);
  const mat2 = makePaintMat(c2);
  let numMat = makeNumberDecalMaterial(opts.num ?? 7, mat1.color);

  const rF = L * 0.088;
  const rR = L * 0.098;
  const wF = W * 0.145;
  const wR = W * 0.195;
  const xF = L * 0.305;
  const xR = -L * 0.305;
  const zWheel = W * 0.405;

  // 1. Watertight 5-spoke kart slicks
  const wh = addStandardWheels(slots.wheels, xF, xR, zWheel, rF, rR, wF, wR, {
    spokes: 5,
    compound: 'gray',
    nutMat: mat2,
  });
  const wheels = wh.wheels;
  const frontWheels = wh.frontWheels;

  // 2. Tubular steel frame rails, crossmembers & floor tray
  const frameY = rF * 0.62;
  const tubeR = Math.max(0.003, L * 0.011);
  for (const sgn of [-1, 1]) {
    addCyl(slots.chassis, tubeR, tubeR, L * 0.70, 8, mats.titanium, -L * 0.01, frameY, sgn * W * 0.195, 0, 0, Math.PI / 2);
    // Side nerf bars protecting sidepods
    addCyl(slots.chassis, tubeR * 0.85, tubeR * 0.85, L * 0.34, 8, mats.titanium, -L * 0.02, frameY + L * 0.025, sgn * W * 0.34, 0, 0, Math.PI / 2);
  }
  addCyl(slots.chassis, tubeR, tubeR, W * 0.52, 8, mats.titanium, xF, frameY, 0, Math.PI / 2, 0, 0);
  addCyl(slots.chassis, tubeR, tubeR, W * 0.44, 8, mats.titanium, -L * 0.18, frameY, 0, Math.PI / 2, 0, 0);
  // Dark composite floor tray + aluminum heel rest + twin pedals
  addBox(slots.chassis, L * 0.58, L * 0.014, W * 0.36, mats.carbon, L * 0.04, frameY - L * 0.008, 0);
  for (const sgn of [-1, 1]) {
    addBox(slots.chassis, L * 0.020, L * 0.048, W * 0.045, mats.titanium, L * 0.27, frameY + L * 0.032, sgn * W * 0.075, 0, 0, -0.25);
  }

  // 3. Sculpted CIK aerodynamic front nosecone fairing
  const noseStations = [
    { x: L * 0.32, pts: makeFacetedRing(rF * 0.46, rF * 1.38, W * 0.28, W * 0.24, 0, 0.70, 0.05) },
    { x: L * 0.41, pts: makeFacetedRing(rF * 0.44, rF * 1.20, W * 0.31, W * 0.26, 0, 0.70, 0.05) },
    { x: L * 0.48, pts: makeFacetedRing(rF * 0.42, rF * 0.90, W * 0.26, W * 0.20, 0, 0.65, 0.04) },
  ];
  slots.bumpers.add(setShadow(new THREE.Mesh(buildLoftedHull(noseStations), mat1)));
  addBox(slots.bumpers, L * 0.14, L * 0.005, W * 0.10, mat2, L * 0.40, rF * 1.18, 0, 0, 0, -0.24);

  // 4. Angled Nassau panel (steering column fairing) + live number decal
  const nassauStations = [
    { x: L * 0.12, pts: makeFacetedRing(rF * 1.10, rF * 2.15, W * 0.14, W * 0.11, 0, 0.72, 0.06) },
    { x: L * 0.22, pts: makeFacetedRing(rF * 0.96, rF * 1.68, W * 0.15, W * 0.12, 0, 0.72, 0.05) },
    { x: L * 0.31, pts: makeFacetedRing(rF * 0.88, rF * 1.32, W * 0.13, W * 0.10, 0, 0.70, 0.04) },
  ];
  group.add(setShadow(new THREE.Mesh(buildLoftedHull(nassauStations), mat1)));
  const numGeo = new THREE.PlaneGeometry(L * 0.115, L * 0.115);
  numGeo.rotateX(-Math.PI / 2);
  numGeo.rotateY(Math.PI / 2);
  const numPlane = new THREE.Mesh(numGeo, numMat);
  numPlane.position.set(L * 0.215, rF * 1.76, 0);
  numPlane.rotation.z = -0.39;
  numPlane.userData.numDecal = true;
  group.add(numPlane);

  // 5. Sculpted left & right CIK sidepods with livery accent stripes
  for (const sgn of [-1, 1]) {
    const podStations = [
      { x: -L * 0.19, pts: makeFacetedRing(rF * 0.44, rF * 1.36, W * 0.11, W * 0.095, sgn * W * 0.325, 0.72, 0.04) },
      { x: -L * 0.02, pts: makeFacetedRing(rF * 0.44, rF * 1.48, W * 0.125, W * 0.11, sgn * W * 0.345, 0.72, 0.04) },
      { x:  L * 0.15, pts: makeFacetedRing(rF * 0.46, rF * 1.24, W * 0.105, W * 0.09, sgn * W * 0.320, 0.70, 0.04) },
    ];
    group.add(setShadow(new THREE.Mesh(buildLoftedHull(podStations), mat1)));
    addBox(group, L * 0.24, L * 0.005, W * 0.055, mat2, -L * 0.02, rF * 1.50, sgn * W * 0.345);
  }

  // 6. Full-width CIK composite rear bumper + twin frame mounts
  addBox(slots.bumpers, L * 0.065, L * 0.075, W * 0.90, mats.carbon, -L * 0.445, rR * 0.96, 0);
  for (const sgn of [-1, 1]) {
    addBox(slots.bumpers, L * 0.12, L * 0.026, W * 0.04, mats.carbon, -L * 0.38, rR * 0.90, sgn * W * 0.21);
  }

  // 7. Exposed rear live axle, drive sprocket, rear brake rotor & red caliper
  addCyl(group, L * 0.015, L * 0.015, W * 0.74, 12, mats.titanium, xR, rR, 0, Math.PI / 2, 0, 0);
  addCyl(group, rR * 0.56, rR * 0.56, L * 0.016, 16, mats.rotor, xR, rR, W * 0.06, Math.PI / 2, 0, 0);
  addBox(group, rR * 0.38, rR * 0.46, L * 0.036, mats.caliper, xR + rR * 0.36, rR + rR * 0.10, W * 0.06);
  addCyl(group, rR * 0.48, rR * 0.48, L * 0.014, 16, mats.rim, xR, rR, -W * 0.14, Math.PI / 2, 0, 0);

  // 8. Exposed right-side 2-stroke racing engine & curved expansion-chamber exhaust
  const engX = -L * 0.13;
  const engZ = -W * 0.215;
  addBox(group, L * 0.13, L * 0.11, W * 0.12, mats.rimDark, engX, frameY + L * 0.06, engZ);
  for (let fi = 0; fi < 4; fi++) {
    addBox(group, L * 0.145, L * 0.008, W * 0.135, mats.titanium, engX, frameY + L * (0.045 + fi * 0.020), engZ);
  }
  addBox(group, L * 0.11, L * 0.026, W * 0.11, mats.rim, engX, frameY + L * 0.132, engZ);
  // Carbon airbox intake
  addCyl(group, L * 0.034, L * 0.028, L * 0.11, 10, mats.carbon, engX + L * 0.085, frameY + L * 0.10, engZ - W * 0.02, 0, 0, Math.PI / 2);
  // Swept metallic expansion-chamber exhaust
  const exhCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(engX - L * 0.04, frameY + L * 0.095, engZ),
    new THREE.Vector3(-L * 0.28, frameY + L * 0.125, engZ - W * 0.03),
    new THREE.Vector3(-L * 0.37, frameY + L * 0.105, -W * 0.06),
    new THREE.Vector3(-L * 0.37, frameY + L * 0.090, W * 0.12),
  ]);
  group.add(setShadow(new THREE.Mesh(new THREE.TubeGeometry(exhCurve, 14, L * 0.022, 8, false), mats.exhaust)));

  // 9. Contoured racing bucket seat & full driver with turning steering wheel
  addBox(group, L * 0.14, L * 0.022, W * 0.22, mats.carbon, -L * 0.04, frameY + L * 0.024, 0);
  addBox(group, L * 0.030, L * 0.16, W * 0.21, mats.carbon, -L * 0.115, frameY + L * 0.095, 0, 0, 0, 0.28);
  for (const sgn of [-1, 1]) {
    addBox(group, L * 0.13, L * 0.10, W * 0.024, mats.carbon, -L * 0.06, frameY + L * 0.072, sgn * W * 0.112);
  }

  // Driver suit torso, shoulder stripes, legs/boots, arms & helmet
  addBox(group, L * 0.11, L * 0.155, W * 0.175, mat1, -L * 0.068, frameY + L * 0.115, 0, 0, 0, 0.22);
  addBox(group, L * 0.114, L * 0.155, W * 0.055, mat2, -L * 0.068, frameY + L * 0.116, 0, 0, 0, 0.22);
  for (const sgn of [-1, 1]) {
    // Seated legs reaching forward to pedals + dark racing boots
    addBox(group, L * 0.20, L * 0.045, W * 0.062, mat1, L * 0.08, frameY + L * 0.044, sgn * W * 0.062, 0, 0, -0.06);
    addBox(group, L * 0.065, L * 0.048, W * 0.052, mats.carbon, L * 0.22, frameY + L * 0.042, sgn * W * 0.068);
    // Arms reaching forward to steering wheel
    addBox(group, L * 0.15, L * 0.036, W * 0.048, mat1, L * 0.025, frameY + L * 0.162, sgn * W * 0.092, 0, sgn * 0.18, 0.12);
  }
  const helm = setShadow(new THREE.Mesh(new THREE.SphereGeometry(L * 0.076, 16, 12), mat2));
  helm.position.set(-L * 0.055, frameY + L * 0.245, 0);
  group.add(helm);
  // Curved wrap-around dark visor
  const visorGeo = new THREE.CylinderGeometry(L * 0.079, L * 0.079, L * 0.044, 14, 1, true, -Math.PI * 0.36, Math.PI * 0.72);
  visorGeo.rotateY(Math.PI / 2);
  const visor = new THREE.Mesh(visorGeo, mats.glass);
  visor.position.set(-L * 0.052, frameY + L * 0.250, 0);
  group.add(visor);

  // Angled steering column + live turning round kart steering wheel
  addCyl(group, L * 0.008, L * 0.008, L * 0.20, 8, mats.titanium, L * 0.155, frameY + L * 0.105, 0, 0, 0, -0.68);
  const swPivot = new THREE.Group();
  swPivot.position.set(L * 0.090, frameY + L * 0.178, 0);
  swPivot.rotation.z = -0.58;
  const swRimGeo = new THREE.TorusGeometry(L * 0.056, L * 0.0085, 8, 18);
  swRimGeo.rotateY(Math.PI / 2);
  swPivot.add(new THREE.Mesh(swRimGeo, mats.carbon));
  for (let si = 0; si < 3; si++) {
    const sa = (si / 3) * Math.PI * 2 + Math.PI / 6;
    const sp = new THREE.Mesh(new THREE.BoxGeometry(L * 0.008, L * 0.052, L * 0.011), mats.titanium);
    sp.position.set(0, Math.sin(sa) * L * 0.026, Math.cos(sa) * L * 0.026);
    sp.rotation.x = -sa + Math.PI / 2;
    swPivot.add(sp);
  }
  group.add(swPivot);

  // Live front steering tie-rods
  const tieRods = [-1, 1].map(sgn => {
    const rod = makeStrut(mats.titanium, Math.max(0.0025, L * 0.0055));
    group.add(rod);
    return {
      rod,
      sgn,
      inPt: new THREE.Vector3(L * 0.23, frameY + L * 0.025, sgn * W * 0.04),
      outPt: new THREE.Vector3(xF, rF, sgn * (zWheel - wF * 0.45)),
    };
  });

  const brakeLights = addBrakeLights(group, -L * 0.48, rR * 1.02, W * 0.24, L);
  const boostMesh = addBoostMesh(group, -L * 0.49, rR * 0.92, L, W);

  const camAnchors = {
    tcam: new THREE.Object3D(),
    nose: new THREE.Object3D(),
    cockpit: new THREE.Object3D(),
    rearWing: new THREE.Object3D(),
  };
  camAnchors.tcam.position.set(-L * 0.08, frameY + L * 0.36, 0);
  camAnchors.nose.position.set(L * 0.46, rF * 1.25, 0);
  camAnchors.cockpit.position.set(-L * 0.04, frameY + L * 0.28, 0);
  camAnchors.rearWing.position.set(-L * 0.46, rR * 1.35, 0);
  for (const a of Object.values(camAnchors)) group.add(a);

  function setNumber(newNum) {
    const oldMat = numMat;
    numMat = makeNumberDecalMaterial(newNum, mat1.color);
    group.traverse(ch => {
      if (ch.userData?.numDecal) ch.material = numMat;
    });
    if (oldMat) {
      if (oldMat.map && !oldMat.map.userData?.shared) oldMat.map.dispose();
      oldMat.dispose();
    }
  }

  function updateRig(state, dt = 0.016, _scale = 1, carLMeters = 1.9) {
    const steer = state?.steer || 0;
    const steerRad = -steer * 0.42;
    const v = state?.v || 0;
    const wheelLock = state?.wheelLock;
    const wheelSpin = state?.wheelSpin;
    const cornerDmg = state?.cornerDmg;
    applySlotDamageVisibility(slots, state?.slotDmg);

    swPivot.rotation.x = steer * 1.15;
    for (let i = 0; i < frontWheels.length; i++) frontWheels[i].rotation.y = steerRad;
    for (let i = 0; i < tieRods.length; i++) {
      const tr = tieRods[i];
      const cosS = Math.cos(steerRad), sinS = Math.sin(steerRad);
      const knuckleX = L * 0.036;
      tr.outPt.set(xF - knuckleX * cosS, rF * 0.85, tr.sgn * (zWheel - wF * 0.42) + knuckleX * sinS);
      aimStrut(tr.rod, tr.inPt, tr.outPt);
    }
    for (let i = 0; i < wheels.length; i++) {
      const wa = wheels[i];
      const det = !!(cornerDmg && cornerDmg[i]?.detached);
      wa.uprightGroup.visible = !det;
      if (!det) {
        const rMeters = Math.max(0.08, carLMeters * (wa.r / L));
        let omega = v / rMeters;
        if (wheelLock && wheelLock[i]) omega = 0;
        else if (wheelSpin && wheelSpin[i]) omega = omega * 1.45 + 8;
        wa.spinAngle = (wa.spinAngle - omega * dt) % (Math.PI * 2);
        wa.spinGroup.rotation.z = wa.spinAngle;
      }
    }
  }

  updateRig({ steer: 0, v: 0 }, 0.016, 1, CAR.kart?.lm || 1.9);

  return {
    group,
    mat1,
    mat2,
    brakeLights,
    boostMesh,
    frontWheels,
    wheels: wheels.map(w => w.uprightGroup),
    camAnchors,
    slots,
    setNumber,
    updateRig,
  };
}

/* ---------- Main Car Builder (All 9 Classes + Safety + Recovery Truck) ---------- */
export function buildCarMesh(kind, L, c1, c2, opts = {}) {
  const spec = CAR[kind] || {};
  const W = L * (spec.w || 0.45);

  if (kind === 'formula' || kind === 'gp' || kind === 'indy') {
    return createOpenWheelRig(kind, L, W, c1, c2, opts);
  }
  if (kind === 'kart') {
    return createKartRig(L, W, c1, c2, opts);
  }

  const assets = getSharedAssets();
  const mats = assets.mats;
  const group = new THREE.Group();
  const slotNames = (kind === 'stock' || kind === 'truck') ? OVAL_SLOTS : CLOSED_AERO_SLOTS;
  const slots = createSlotAnchors(group, slotNames);
  const mat1 = makePaintMat(c1);
  const mat2 = makePaintMat(c2);

  const rF = L * 0.132;
  const rR = L * 0.142;
  const wF = W * 0.155;
  const wR = W * 0.185;

  let wheels = [];
  let frontWheels = [];

  if (kind === 'proto' || kind === 'hyper') {
    const isHyper = kind === 'hyper';
    const wh = addStandardWheels(slots.wheels, L * 0.32, -L * 0.32, W * 0.41, rF, rR, wF * 0.9, wR * 0.9, {
      spokes: 7,
      compound: 'white',
      nutMat: mat2,
    });
    wheels = wh.wheels;
    frontWheels = wh.frontWheels;
    addBox(slots.body, L * 0.94, L * 0.11, W * 0.94, mat1, 0, rF * 0.92, 0);
    for (const sgn of [-1, 1]) {
      addBox(slots.body, L * 0.28, L * 0.075, W * 0.27, mat2, L * 0.27, rF * 1.4, sgn * W * 0.33);
    }
    addBox(slots.cockpit, L * 0.42, L * 0.125, W * 0.44, mats.glass, 0, rF * 1.62, 0);
    addBox(slots.body, L * 0.34, L * 0.13, W * 0.045, mat2, -L * 0.27, rF * 1.72, 0);
    addBox(slots.rearWing, L * 0.11, L * 0.028, W * (isHyper ? 0.92 : 0.86), mats.carbon, -L * 0.44, rF * 2.02, 0);
    for (const sgn of [-1, 1]) {
      addBox(slots.rearWing, L * 0.11, L * 0.15, L * 0.02, mat2, -L * 0.44, rF * 1.56, sgn * W * 0.42);
    }
  } else if (kind === 'truck') {
    const wh = addStandardWheels(slots.wheels, L * 0.31, -L * 0.31, W * 0.42, rF, rR, wF * 0.9, wR * 0.9, {
      spokes: 6,
      compound: 'gray',
      nutMat: mat2,
    });
    wheels = wh.wheels;
    frontWheels = wh.frontWheels;
    addBox(slots.body, L * 0.94, L * 0.135, W * 0.92, mat1, 0, rF * 1.02, 0);
    addBox(slots.body, L * 0.36, L * 0.155, W * 0.78, mat1, L * 0.08, rF * 1.92, 0);
    addBox(slots.body, L * 0.28, L * 0.115, W * 0.75, mats.glass, L * 0.12, rF * 1.96, 0);
    addBox(slots.body, L * 0.38, L * 0.032, W * 0.84, mat2, -L * 0.27, rF * 1.55, 0);
    addBox(slots.spoiler, L * 0.06, L * 0.08, W * 0.88, mat2, -L * 0.45, rF * 1.75, 0);
  } else {
    const isGT = kind === 'gt';
    const wh = addStandardWheels(slots.wheels, L * 0.31, -L * 0.31, W * 0.42, rF, rR, wF * 0.9, wR * 0.9, {
      spokes: 6,
      compound: isGT ? 'white' : 'gray',
      nutMat: mat2,
    });
    wheels = wh.wheels;
    frontWheels = wh.frontWheels;
    addBox(slots.body, L * 0.94, L * 0.13, W * 0.92, mat1, 0, rF * 0.98, 0);
    addBox(slots.body, L * 0.92, L * 0.015, W * 0.18, mat2, 0, rF * 1.5, 0);
    const cabSlot = isGT ? slots.cockpit : slots.body;
    addBox(cabSlot, L * 0.44, L * 0.12, W * 0.74, mats.glass, -L * 0.03, rF * 1.78, 0);
    addBox(cabSlot, L * 0.26, L * 0.038, W * 0.72, mat1, -L * 0.05, rF * 2.15, 0);
    if (isGT) {
      addBox(slots.rearWing, L * 0.1, L * 0.028, W * 0.9, mats.carbon, -L * 0.44, rF * 1.98, 0);
      for (const sgn of [-1, 1]) {
        addBox(slots.rearWing, L * 0.08, L * 0.13, L * 0.02, mats.carbon, -L * 0.43, rF * 1.58, sgn * W * 0.36);
      }
    } else {
      addBox(slots.spoiler, L * 0.06, L * 0.07, W * 0.86, mat2, -L * 0.45, rF * 1.62, 0);
    }
  }

  const brakeLights = addBrakeLights(group, -L * 0.48, rF * 1.15, W * 0.3, L);
  const boostMesh = addBoostMesh(group, -L * 0.49, rF * 0.95, L, W);

  if (kind === 'gt' || kind === 'proto' || kind === 'hyper' || kind === 'stock' || kind === 'truck') {
    const hlMat = new THREE.MeshStandardMaterial({
      color: 0xfff8e2,
      emissive: 0xffe4a8,
      emissiveIntensity: 1.8,
      roughness: 0.15,
    });
    for (const sgn of [-1, 1]) {
      addBox(group, L * 0.04, L * 0.045, W * 0.16, hlMat, L * 0.46, rF * 1.05, sgn * W * 0.3);
    }
  }

  // Front splitter / bumper assembly (skews or detaches under frontAeroLoss)
  const frontBumperPivot = new THREE.Group();
  frontBumperPivot.position.set(L * 0.475, rF * 0.56, 0);
  addBox(frontBumperPivot, L * 0.075, L * 0.032, W * 0.90, mats.carbon, 0, 0, 0);
  (slots.splitter || slots.frontBumper).add(frontBumperPivot);

  // Body wear-and-tear scuff/soot overlays
  const baseColor1 = { r: mat1.color.r, g: mat1.color.g, b: mat1.color.b };
  const baseRough1 = mat1.roughness ?? 0.25;
  const makeWearMat = (hex) => new THREE.MeshStandardMaterial({
    color: hex, roughness: 0.92, metalness: 0.08,
    transparent: true, opacity: 0, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
  });
  const noseWearMat = makeWearMat(0x1b1d22);
  const sideWearMat = makeWearMat(0x202226);
  const sootWearMat = makeWearMat(0x101114);
  const wearPatches = {
    nose: new THREE.Mesh(new THREE.BoxGeometry(L * 0.14, L * 0.075, W * 0.62), noseWearMat),
    sideL: new THREE.Mesh(new THREE.BoxGeometry(L * 0.42, L * 0.065, W * 0.04), sideWearMat),
    sideR: new THREE.Mesh(new THREE.BoxGeometry(L * 0.42, L * 0.065, W * 0.04), sideWearMat),
    soot: new THREE.Mesh(new THREE.BoxGeometry(L * 0.34, L * 0.030, W * 0.56), sootWearMat),
  };
  wearPatches.nose.position.set(L * 0.43, rF * 0.96, 0);
  wearPatches.sideL.position.set(0, rF * 0.98, W * 0.465);
  wearPatches.sideR.position.set(0, rF * 0.98, -W * 0.465);
  wearPatches.soot.position.set(-L * 0.18, rF * 1.48, 0);
  for (const p of Object.values(wearPatches)) {
    p.visible = false;
    group.add(p);
  }

  function updateRig(state, dt = 0.016, _scale = 1, carLMeters = 4.6) {
    const steer = state?.steer || 0;
    const steerRad = -steer * 0.42;
    const v = state?.v || 0;
    const wheelLock = state?.wheelLock;
    const wheelSpin = state?.wheelSpin;
    const cornerDmg = state?.cornerDmg;
    applySlotDamageVisibility(slots, state?.slotDmg);
    const frontLoss = state?.frontAeroLoss || 0;
    const totalDmg = state?.damage || 0;
    const fire = state?.fire || 0;
    for (let i = 0; i < frontWheels.length; i++) frontWheels[i].rotation.y = steerRad;
    for (let i = 0; i < wheels.length; i++) {
      const wa = wheels[i];
      const det = !!(cornerDmg && cornerDmg[i]?.detached);
      wa.uprightGroup.visible = !det;
      if (!det) {
        const rMeters = Math.max(0.1, carLMeters * (wa.r / L));
        let omega = v / rMeters;
        if (wheelLock && wheelLock[i]) omega = 0;
        else if (wheelSpin && wheelSpin[i]) omega = omega * 1.45 + 8;
        wa.spinAngle = (wa.spinAngle - omega * dt) % (Math.PI * 2);
        wa.spinGroup.rotation.z = wa.spinAngle;
      }
    }
    // Progressive front splitter/bumper damage
    if (frontLoss <= 0.05) {
      frontBumperPivot.visible = true;
      frontBumperPivot.position.y = rF * 0.56;
      frontBumperPivot.rotation.set(0, 0, 0);
    } else if (frontLoss <= 0.18) {
      frontBumperPivot.visible = true;
      frontBumperPivot.position.y = rF * 0.50;
      frontBumperPivot.rotation.set(0.12, 0.08, -0.10);
    } else if (frontLoss <= 0.32) {
      frontBumperPivot.visible = true;
      frontBumperPivot.position.y = rF * 0.42;
      frontBumperPivot.rotation.set(0.24, 0.16, -0.20);
    } else {
      frontBumperPivot.visible = false;
    }
    // Body scuffs, soot grime, and paint dulling
    const cornerGripLoss = cornerDmg ? Math.max(0, 1 - Math.min(...cornerDmg.map(cd => cd?.grip ?? 1))) : 0;
    const noseWear = Math.min(1, frontLoss * 2.2 + totalDmg * 3.5);
    wearPatches.nose.visible = noseWear > 0.10;
    noseWearMat.opacity = Math.min(0.84, noseWear * 0.88);
    const sideWear = Math.min(1, totalDmg * 5.0 + cornerGripLoss * 1.4);
    wearPatches.sideL.visible = sideWear > 0.14;
    wearPatches.sideR.visible = sideWear > 0.14;
    sideWearMat.opacity = Math.min(0.76, sideWear * 0.82);
    const sootWear = Math.min(1, fire * 1.1 + Math.max(0, totalDmg - 0.06) * 5.5);
    wearPatches.soot.visible = sootWear > 0.10;
    sootWearMat.opacity = Math.min(0.80, sootWear * 0.82);
    const dull = Math.min(1, totalDmg * 4.2 + frontLoss * 0.45 + fire * 0.65);
    const dark = dull * 0.24;
    mat1.color.r = baseColor1.r * (1 - dark) + 0.08 * dark;
    mat1.color.g = baseColor1.g * (1 - dark) + 0.08 * dark;
    mat1.color.b = baseColor1.b * (1 - dark) + 0.09 * dark;
    mat1.roughness = baseRough1 + dull * 0.42;
  }

  return {
    group,
    mat1,
    mat2,
    brakeLights,
    boostMesh,
    frontWheels,
    wheels: wheels.map(w => w.uprightGroup),
    frontBumperPivot,
    slots,
    wearPatches,
    updateRig,
  };
}

export function buildSafetyCarMesh(L) {
  const built = buildCarMesh('gt', L, 0xe8edf3, 0x0f172a);
  const W = L * ((CAR.gt && CAR.gt.w) || 0.47);
  const carbonMat = makeStdMat(0x16191f, 0.42, 0.25);
  const redTrimMat = makeStdMat(0xe3261b, 0.35, 0.18);
  const ledMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, emissive: 0xe0f2fe, emissiveIntensity: 2.2, roughness: 0.15 });
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xffaa00,
    emissive: 0xff8c00,
    emissiveIntensity: 3.0,
    roughness: 0.2,
  });

  // Front carbon splitter, dive planes, and glowing LED DRL headlights
  addBox(built.group, L * 0.09, L * 0.018, W * 1.04, carbonMat, L * 0.47, L * 0.04, 0);
  addBox(built.group, L * 0.06, L * 0.014, W * 0.98, redTrimMat, L * 0.44, L * 0.056, 0);
  for (const sgn of [-1, 1]) {
    addBox(built.group, L * 0.045, L * 0.032, W * 0.19, ledMat, L * 0.44, L * 0.135, sgn * W * 0.34);
  }
  // Sculpted roof lightbar pylon + aerodynamic amber beacon bar
  addBox(built.group, L * 0.08, L * 0.035, W * 0.34, carbonMat, -L * 0.04, L * 0.295, 0);
  const beacon = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.075, L * 0.048, W * 0.56), beaconMat));
  beacon.position.set(-L * 0.04, L * 0.328, 0);
  built.group.add(beacon);
  // Swan-neck GT rear wing + red endplates
  addBox(built.group, L * 0.085, L * 0.018, W * 0.98, carbonMat, -L * 0.46, L * 0.255, 0, 0, 0, 0.12);
  for (const sgn of [-1, 1]) {
    addBox(built.group, L * 0.05, L * 0.09, L * 0.014, carbonMat, -L * 0.44, L * 0.205, sgn * W * 0.22);
    addBox(built.group, L * 0.11, L * 0.075, L * 0.014, redTrimMat, -L * 0.46, L * 0.25, sgn * W * 0.49);
  }

  return {
    group: built.group,
    beacon,
    frontWheels: built.frontWheels,
    brakeLights: built.brakeLights,
    updateRig: built.updateRig,
  };
}

export function buildTruckMesh(L) {
  const W = L * ((CAR.truck && CAR.truck.w) || 0.47);
  const group = new THREE.Group();
  const matCab = makePaintMat(0xf59e0b);
  const matStripe = makeStdMat(0x111827, 0.5, 0.2);
  const matBed = makeStdMat(0x1f2937, 0.65, 0.3);
  const matBoom = makeStdMat(0x94a3b8, 0.38, 0.62);
  const matChrome = makeStdMat(0xe2e8f0, 0.22, 0.85);
  const matGlass = makeStdMat(0x0f172a, 0.12, 0.4);
  const headLed = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff5d6, emissiveIntensity: 2.0, roughness: 0.2 });

  const r = L * 0.14;
  const wh = addStandardWheels(group, L * 0.32, -L * 0.3, W * 0.44, r, r, W * 0.17, W * 0.19, {
    spokes: 6,
    compound: 'gray',
  });
  // Sculpted recovery cab, hood, bull-bar, windshield, mirrors & exhaust stacks
  addBox(group, L * 0.16, L * 0.15, W * 0.84, matCab, L * 0.39, r * 1.25, 0);
  addBox(group, L * 0.28, L * 0.25, W * 0.86, matCab, L * 0.19, r * 1.65, 0);
  addBox(group, L * 0.06, L * 0.12, W * 0.90, matChrome, L * 0.48, r * 1.05, 0);
  addBox(group, L * 0.14, L * 0.11, W * 0.78, matGlass, L * 0.27, r * 2.08, 0, 0, 0, -0.22);
  addBox(group, L * 0.36, L * 0.035, W * 0.88, matStripe, L * 0.24, r * 1.38, 0);
  for (const sgn of [-1, 1]) {
    addBox(group, L * 0.04, L * 0.04, W * 0.16, headLed, L * 0.47, r * 1.38, sgn * W * 0.32);
    addBox(group, L * 0.03, L * 0.28, L * 0.03, matChrome, L * 0.03, r * 1.95, sgn * W * 0.45);
    addBox(group, L * 0.03, L * 0.06, L * 0.05, matStripe, L * 0.28, r * 1.95, sgn * W * 0.49);
  }
  // Flatbed + headache rack + side toolboxes
  addBox(group, L * 0.56, L * 0.08, W * 0.94, matBed, -L * 0.22, r * 1.15, 0);
  addBox(group, L * 0.05, L * 0.20, W * 0.90, matStripe, L * 0.03, r * 1.75, 0);
  for (const sgn of [-1, 1]) {
    addBox(group, L * 0.48, L * 0.07, L * 0.05, matStripe, -L * 0.22, r * 1.35, sgn * W * 0.44);
  }

  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xff9500,
    emissive: 0xff8000,
    emissiveIntensity: 3.2,
    roughness: 0.22,
  });
  const beacon = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.075, L * 0.055, W * 0.62), beaconMat));
  beacon.position.set(L * 0.14, r * 2.65, 0);
  group.add(beacon);

  // Articulated hydraulic wheel-lift tow boom / stinger + crossbar cradle (dynamic cable rendered in render.js)
  const boomPivot = new THREE.Group();
  boomPivot.position.set(-L * 0.38, r * 1.25, 0);
  addBox(boomPivot, L * 0.34, L * 0.055, W * 0.14, matBoom, -L * 0.14, 0, 0);
  addBox(boomPivot, L * 0.06, L * 0.045, W * 0.62, matCab, -L * 0.32, -L * 0.01, 0);
  group.add(boomPivot);

  // Two high-vis recovery workers who exit the cab and hook up the tow strap manually
  const workers = [];
  const vestMat = makeStdMat(0xff6b00, 0.7, 0.05);
  const pantMat = makeStdMat(0x1e242c, 0.85, 0.05);
  const helmMat = makeStdMat(0xf8fafc, 0.35, 0.1);
  for (let wi = 0; wi < 2; wi++) {
    const wg = new THREE.Group();
    const sgn = wi === 0 ? 1 : -1;
    addBox(wg, L * 0.06, L * 0.14, L * 0.07, pantMat, 0, L * 0.07, 0);
    addBox(wg, L * 0.07, L * 0.13, L * 0.09, vestMat, 0, L * 0.20, 0);
    addBox(wg, L * 0.065, L * 0.065, L * 0.065, helmMat, 0, L * 0.30, 0);
    wg.position.set(L * 0.18, 0, sgn * W * 0.62);
    wg.visible = false;
    group.add(wg);
    workers.push({ g: wg, sgn });
  }

  function updateTruck(tr, fxT) {
    if (!tr) return;
    const steerRad = -(tr.in?.str || 0) * 0.42;
    for (const fw of wh.frontWheels) fw.rotation.y = steerRad;
    const working = tr.state === 'work';
    const p = tr.crewProg || 0;
    // Hydraulic boom lowers to hitch the car during work, then lifts slightly while towing
    boomPivot.rotation.z = working ? 0.24 * Math.min(1, p * 2.2) : (tr.state === 'tow' ? 0.08 : -0.18);
    for (let wi = 0; wi < workers.length; wi++) {
      const w = workers[wi];
      w.g.visible = working;
      if (!working) continue;
      let walk = 0, kneel = 0;
      if (p < 0.30) walk = p / 0.30;
      else if (p < 0.72) { walk = 1; kneel = Math.sin(((p - 0.30) / 0.42) * Math.PI); }
      else walk = Math.max(0, 1 - (p - 0.72) / 0.28);
      const wx = L * (0.18 - walk * 0.84);
      const wz = w.sgn * W * (0.62 - walk * 0.28);
      const bob = walk > 0.02 && walk < 0.98 ? Math.abs(Math.sin(fxT * 10 + wi * 2)) * L * 0.025 : 0;
      w.g.position.set(wx, bob - kneel * L * 0.04, wz);
      w.g.rotation.z = kneel * 0.45;
    }
  }

  return { group, beacon, frontWheels: wh.frontWheels, wheels: wh.wheels, updateTruck };
}

