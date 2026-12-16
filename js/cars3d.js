// Procedural 3D car builders: kart, open-wheel dispatch, stock/GT/prototype, safety car, and tow truck.
import * as THREE from 'three';
import { CAR, CAR_SHAPES } from './data.js';
import { getPooledMat } from './cars3d-geom.js';
import { setShadow, makeStdMat, makePaintMat, getSharedAssets, makeNumberDecalMaterial, buildLoftedHull, makeFacetedRing, buildWingBladeGeo, makeStrut, aimStrut, addBox, addCyl, addStandardWheels, addBrakeLights, addBoostMesh, buildDebrisGeometry, getDebrisGeometry, mergeStaticMeshes, SUSPENSION_VIS, computeRigidTumbleBlend, computeWheelVisualY, createDriver, createChassisRig } from './cars3d-geom.js';
import { OPEN_WHEEL_SLOTS, CAR_PART_REGISTRY, PART_SPECS, registerPartSpec, getPartSpec, registerCarPart, createOpenWheelRig, attachCrumpledStub, applySlotDamageVisuals, applyCornerStageVisual } from './cars3d-openwheel.js';
import { registerGtParts } from './cars3d-gt.js';
import { registerProtoParts } from './cars3d-proto.js';
import { registerHyperParts } from './cars3d-hyper.js';
import { registerStockParts } from './cars3d-stock.js';
import { registerTruckParts } from './cars3d-truck.js';
import { buildSafetyCarRig, buildTruckMesh, buildMarshalPostMesh, buildMarshalMesh } from './cars3d-service.js';

export { OPEN_WHEEL_SLOTS, CAR_PART_REGISTRY, PART_SPECS, registerPartSpec, getPartSpec, registerCarPart, applySlotDamageVisuals, buildLoftedHull, buildWingBladeGeo, buildDebrisGeometry, getDebrisGeometry, buildTruckMesh, buildMarshalPostMesh, buildMarshalMesh, mergeStaticMeshes, SUSPENSION_VIS, computeRigidTumbleBlend };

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
registerGtParts();
registerProtoParts();
registerHyperParts();
registerStockParts();
registerTruckParts();
registerClassFamilyDefaults();

function createSlotAnchors(group, slotNames, chassisGroup = group) {
  const slots = {};
  for (const slotName of slotNames) {
    const anchor = new THREE.Group();
    anchor.name = 'slot:' + slotName;
    (slotName === 'wheels' ? group : chassisGroup).add(anchor);
    slots[slotName] = anchor;
  }
  return slots;
}

/* ---------- High-Detail Procedural CIK Racing Kart ---------- */
function createKartRig(L, W, c1, c2, opts = {}) {
  const assets = getSharedAssets();
  const mats = assets.mats;
  const group = new THREE.Group();
  const chassisRig = createChassisRig('kart', L, W);
  const { chassisPivot, chassisGroup } = chassisRig;
  group.add(chassisPivot);
  const slots = createSlotAnchors(group, KART_SLOTS, chassisGroup);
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
  chassisGroup.add(setShadow(new THREE.Mesh(buildLoftedHull(nassauStations), mat1)));
  const numGeo = new THREE.PlaneGeometry(L * 0.115, L * 0.115);
  numGeo.rotateX(-Math.PI / 2);
  numGeo.rotateY(Math.PI / 2);
  const numPlane = new THREE.Mesh(numGeo, numMat);
  numPlane.position.set(L * 0.215, rF * 1.76, 0);
  numPlane.rotation.z = -0.39;
  numPlane.userData.numDecal = true;
  chassisGroup.add(numPlane);

  // 5. Sculpted left & right CIK sidepods with livery accent stripes
  for (const sgn of [-1, 1]) {
    const podStations = [
      { x: -L * 0.19, pts: makeFacetedRing(rF * 0.44, rF * 1.36, W * 0.11, W * 0.095, sgn * W * 0.325, 0.72, 0.04) },
      { x: -L * 0.02, pts: makeFacetedRing(rF * 0.44, rF * 1.48, W * 0.125, W * 0.11, sgn * W * 0.345, 0.72, 0.04) },
      { x:  L * 0.15, pts: makeFacetedRing(rF * 0.46, rF * 1.24, W * 0.105, W * 0.09, sgn * W * 0.320, 0.70, 0.04) },
    ];
    chassisGroup.add(setShadow(new THREE.Mesh(buildLoftedHull(podStations), mat1)));
    addBox(chassisGroup, L * 0.24, L * 0.005, W * 0.055, mat2, -L * 0.02, rF * 1.50, sgn * W * 0.345);
  }

  // 6. Full-width CIK composite rear bumper + twin frame mounts
  addBox(slots.bumpers, L * 0.065, L * 0.075, W * 0.90, mats.carbon, -L * 0.445, rR * 0.96, 0);
  for (const sgn of [-1, 1]) {
    addBox(slots.bumpers, L * 0.12, L * 0.026, W * 0.04, mats.carbon, -L * 0.38, rR * 0.90, sgn * W * 0.21);
  }

  // 7. Exposed rear live axle, drive sprocket, rear brake rotor & red caliper
  addCyl(chassisGroup, L * 0.015, L * 0.015, W * 0.74, 12, mats.titanium, xR, rR, 0, Math.PI / 2, 0, 0);
  addCyl(chassisGroup, rR * 0.56, rR * 0.56, L * 0.016, 16, mats.rotor, xR, rR, W * 0.06, Math.PI / 2, 0, 0);
  addBox(chassisGroup, rR * 0.38, rR * 0.46, L * 0.036, mats.caliper, xR + rR * 0.36, rR + rR * 0.10, W * 0.06);
  addCyl(chassisGroup, rR * 0.48, rR * 0.48, L * 0.014, 16, mats.rim, xR, rR, -W * 0.14, Math.PI / 2, 0, 0);

  // 8. Exposed right-side 2-stroke racing engine & curved expansion-chamber exhaust
  const engX = -L * 0.13;
  const engZ = -W * 0.215;
  addBox(chassisGroup, L * 0.13, L * 0.11, W * 0.12, mats.rimDark, engX, frameY + L * 0.06, engZ);
  for (let fi = 0; fi < 4; fi++) {
    addBox(chassisGroup, L * 0.145, L * 0.008, W * 0.135, mats.titanium, engX, frameY + L * (0.045 + fi * 0.020), engZ);
  }
  addBox(chassisGroup, L * 0.11, L * 0.026, W * 0.11, mats.rim, engX, frameY + L * 0.132, engZ);
  // Carbon airbox intake
  addCyl(chassisGroup, L * 0.034, L * 0.028, L * 0.11, 10, mats.carbon, engX + L * 0.085, frameY + L * 0.10, engZ - W * 0.02, 0, 0, Math.PI / 2);
  // Swept metallic expansion-chamber exhaust
  const exhCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(engX - L * 0.04, frameY + L * 0.095, engZ),
    new THREE.Vector3(-L * 0.28, frameY + L * 0.125, engZ - W * 0.03),
    new THREE.Vector3(-L * 0.37, frameY + L * 0.105, -W * 0.06),
    new THREE.Vector3(-L * 0.37, frameY + L * 0.090, W * 0.12),
  ]);
  chassisGroup.add(setShadow(new THREE.Mesh(new THREE.TubeGeometry(exhCurve, 14, L * 0.022, 8, false), mats.exhaust)));

  addCyl(chassisGroup, L * 0.018, L * 0.018, L * 0.08, 8, mats.exhaust, -L * 0.40, frameY + L * 0.090, W * 0.12, 0, 0, Math.PI / 2);

  // 9. Contoured racing bucket seat & full driver with turning steering wheel
  addBox(chassisGroup, L * 0.14, L * 0.022, W * 0.22, mats.carbon, -L * 0.04, frameY + L * 0.024, 0);
  addBox(chassisGroup, L * 0.030, L * 0.16, W * 0.21, mats.carbon, -L * 0.115, frameY + L * 0.095, 0, 0, 0, 0.28);
  for (const sgn of [-1, 1]) {
    addBox(chassisGroup, L * 0.13, L * 0.10, W * 0.024, mats.carbon, -L * 0.06, frameY + L * 0.072, sgn * W * 0.112);
  }

  for (const sgn of [-1, 1]) {
    // Seated legs reaching forward to pedals + dark racing boots
    addBox(chassisGroup, L * 0.20, L * 0.045, W * 0.062, mat1, L * 0.08, frameY + L * 0.044, sgn * W * 0.062, 0, 0, -0.06);
    addBox(chassisGroup, L * 0.065, L * 0.048, W * 0.052, mats.carbon, L * 0.22, frameY + L * 0.042, sgn * W * 0.068);
  }

  // Angled steering column + live turning round kart steering wheel
  addCyl(chassisGroup, L * 0.008, L * 0.008, L * 0.20, 8, mats.titanium, L * 0.155, frameY + L * 0.105, 0, 0, 0, 0.72);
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
  mergeStaticMeshes(swPivot);
  chassisGroup.add(swPivot);
  chassisGroup.userData.driver = createDriver(chassisGroup, swPivot, L, mat1, mat2, true);

  // Live front steering tie-rods
  const tieRods = [-1, 1].map(sgn => {
    const rod = makeStrut(mats.titanium, Math.max(0.0025, L * 0.0055));
    group.add(rod);
    return {
      rod,
      sgn,
      inPt: new THREE.Vector3(L * 0.23, frameY + L * 0.025, sgn * W * 0.04),
      inWorld: new THREE.Vector3(),
      outPt: new THREE.Vector3(xF, rF, sgn * (zWheel - wF * 0.45)),
    };
  });

  const brakeLights = addBrakeLights(chassisGroup, -L * 0.48, rR * 1.02, W * 0.24, L);
  const boostMesh = addBoostMesh(chassisGroup, -L * 0.49, rR * 0.92, L, W);

  mergeStaticMeshes(slots.chassis);
  mergeStaticMeshes(slots.bumpers);
  mergeStaticMeshes(chassisGroup, {
    skip: new Set([slots.chassis, slots.bumpers, swPivot, brakeLights, boostMesh]),
  });

  const camAnchors = {
    tcam: new THREE.Object3D(),
    nose: new THREE.Object3D(),
    cockpit: new THREE.Object3D(),
    rearWing: new THREE.Object3D(),
  };
  camAnchors.tcam.position.set(-L * 0.007, frameY + L * 0.376, L * 0.038);
  camAnchors.nose.position.set(L * 0.46, rF * 1.25, 0);
  camAnchors.cockpit.position.set(-L * 0.04, frameY + L * 0.28, 0);
  camAnchors.rearWing.position.set(-L * 0.46, rR * 1.35, 0);
  for (const a of Object.values(camAnchors)) chassisGroup.add(a);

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

  function updateRig(state, dt = 0.016, scale = 1, carLMeters = 1.9) {
    const steer = state?.steer || 0;
    const steerRad = -steer * 0.42;
    const v = state?.v || 0;
    const wheelLock = state?.wheelLock;
    const wheelSpin = state?.wheelSpin;
    const cornerDmg = state?.cornerDmg;
    applySlotDamageVisuals(slots, state?.slotDmg, 'kart', L, W, state);
    chassisRig.update(state, dt, scale);

    if (!state?.skipDriver) {
      swPivot.rotation.x = steer * 1.15;
      chassisGroup.userData.driver.update(state);
    }
    for (let i = 0; i < frontWheels.length; i++) frontWheels[i].rotation.y = steerRad;
    for (let i = 0; i < wheels.length; i++) {
      const wa = wheels[i];
      const det = !!(cornerDmg && cornerDmg[i]?.detached);
      wa.uprightGroup.visible = !det;
      if (!det) {
        const physOm = state?.wheelOmega && Number.isFinite(state.wheelOmega[i]) ? state.wheelOmega[i] : null;
        let omega;
        if (physOm !== null) {
          omega = physOm;
        } else {
          const rMeters = Math.max(0.08, carLMeters * (wa.r / L));
          omega = v / rMeters;
          if (wheelLock && wheelLock[i]) omega = 0;
          else if (wheelSpin && wheelSpin[i]) omega = omega * 1.45 + 8;
        }
        wa.spinAngle = (wa.spinAngle - omega * dt) % (Math.PI * 2);
        wa.spinGroup.rotation.z = wa.spinAngle;
        wa.uprightGroup.position.y = computeWheelVisualY(wa, i, state, scale);
      }
      applyCornerStageVisual(wa, cornerDmg ? cornerDmg[i] : null, i);
    }
    for (let i = 0; i < tieRods.length; i++) {
      const tr = tieRods[i];
      const cosS = Math.cos(steerRad), sinS = Math.sin(steerRad);
      const knuckleX = L * 0.036;
      const wi = tr.sgn > 0 ? 0 : 1;
      const wy = wheels[wi] ? wheels[wi].uprightGroup.position.y : 0;
      tr.outPt.set(xF - knuckleX * cosS, rF * 0.85 + wy, tr.sgn * (zWheel - wF * 0.42) + knuckleX * sinS);
      aimStrut(tr.rod, chassisRig.transformPoint(tr.inPt, tr.inWorld), tr.outPt);
    }
  }

  updateRig({ steer: 0, v: 0 }, 0.016, 1, CAR.kart?.lm || 1.9);

  return {
    group,
    chassisPivot,
    chassisGroup,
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
// Heat lives on the render rig. A replay seek must not carry heat or a pop back in time.
export function createVehicleLights(rig) {
  const tips = [], discs = rig.wheels.map(w => w.userData.disc);
  let rain, lastTime, lastShift, lastEnergy, hot = 0, flash = 0;
  rig.group.traverse(o => {
    if (o.material?.userData?.hotTip) tips.push(o.material);
    if (o.userData.rainLight) rain = o.material;
  });
  const heat = new Float32Array(discs.length);
  return (car, time, night) => {
    const drive = car.drivetrain;
    const dt = time - lastTime;
    const reset = !(dt >= 0 && dt <= 1);
    const h = reset ? 0 : dt;
    if (reset) { heat.fill(0); hot = flash = 0; }
    const speed = Math.abs(car.v || 0);
    const braking = car.out ? 0 : car.in?.brk ?? (car.braking ? 1 : 0);
    for (let i = 0; i < discs.length; i++) {
      const power = car.cornerDmg?.[i]?.detached || car.wheelLock?.[i] ? 0 : braking * speed * (i < 2 ? 0.016 : 0.011);
      heat[i] = Math.min(1, (heat[i] + power * h) * Math.exp(-h * (0.25 + speed * 0.006)));
      discs[i].emissiveIntensity = Math.max(0, heat[i] - 0.22) ** 2 * 6;
    }
    const load = car.out ? 0 : car.in?.thr ?? drive?.load ?? 0;
    hot += (load * load - hot) * (1 - Math.exp(-h * (load > hot ? 1.3 : 0.5 + speed * 0.006)));
    flash = Math.max(0, flash - h * 12);
    if (!reset && load > 0.55 && drive?.lastShiftDir === 1 && drive.shiftCount === lastShift + 1) flash = 1;
    for (const tip of tips) tip.emissiveIntensity = hot * hot * 2.2 + flash * 9;
    if (rain) {
      const pulse = (night > 0.2 || car.energy > lastEnergy || braking > 0.1) && time * 4 % 1 < 0.46;
      rain.emissiveIntensity = pulse ? 6 : braking > 0.1 ? 2.5 : 0.45;
    }
    lastTime = time;
    lastShift = drive?.shiftCount;
    lastEnergy = car.energy;
  };
}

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
  const chassisRig = createChassisRig(kind, L, W);
  const { chassisPivot, chassisGroup } = chassisRig;
  group.add(chassisPivot);
  const slotNames = (kind === 'stock' || kind === 'truck') ? OVAL_SLOTS : CLOSED_AERO_SLOTS;
  const slots = createSlotAnchors(group, slotNames, chassisGroup);
  const mat1 = makePaintMat(c1);
  const mat2 = makePaintMat(c2);
  let numMat = makeNumberDecalMaterial(opts.num ?? 7, mat1.color);

  const METRICS = {
    gt:    { rF: L * 0.068, rR: L * 0.070, wF: W * 0.135, wR: W * 0.155, xF: L * 0.295, xR: -L * 0.305, zWheel: W * 0.415 },
    proto: { rF: L * 0.068, rR: L * 0.072, wF: W * 0.145, wR: W * 0.165, xF: L * 0.315, xR: -L * 0.315, zWheel: W * 0.410 },
    hyper: { rF: L * 0.068, rR: L * 0.072, wF: W * 0.145, wR: W * 0.165, xF: L * 0.315, xR: -L * 0.315, zWheel: W * 0.410 },
    stock: { rF: L * 0.070, rR: L * 0.072, wF: W * 0.140, wR: W * 0.150, xF: L * 0.295, xR: -L * 0.305, zWheel: W * 0.415 },
    truck: { rF: L * 0.072, rR: L * 0.074, wF: W * 0.145, wR: W * 0.155, xF: L * 0.305, xR: -L * 0.310, zWheel: W * 0.415 },
  };
  const m = METRICS[kind] || METRICS.gt;
  const rF = m.rF;
  const ctx = { kind, L, W, m, mat1, mat2, numMat, mats };

  let wheels = [];
  let frontWheels = [];
  let frontBumperPivot = null;
  let frontBumperBaseY = rF * 0.34;

  function setPart(slotName, variantOrObj) {
    const anchor = slots[slotName];
    if (!anchor) return false;
    let built = null;
    if (variantOrObj && variantOrObj.isObject3D) {
      built = variantOrObj;
    } else {
      const builder = CAR_PART_REGISTRY[kind]?.[slotName]?.[variantOrObj]
        || CAR_PART_REGISTRY[kind]?.[slotName]?.default;
      if (!builder) return false;
      ctx.numMat = numMat;
      built = builder(ctx);
      if (slotName !== 'wheels') {
        const ud = built.userData || {};
        if (ud.frontBumperPivot) mergeStaticMeshes(ud.frontBumperPivot);
        const skip = new Set([ud.frontBumperPivot, ud.rainLightMesh].filter(Boolean));
        mergeStaticMeshes(built, { skip });
      }
      attachCrumpledStub(built, kind, slotName, L, W, mats);
    }
    while (anchor.children.length) anchor.remove(anchor.children[0]);
    anchor.add(built);
    if (slotName === 'wheels' && built.userData?.wheels) {
      wheels = built.userData.wheels;
      frontWheels = built.userData.frontWheels || [];
    }
    if ((slotName === 'splitter' || slotName === 'frontBumper') && built.userData?.frontBumperPivot) {
      frontBumperPivot = built.userData.frontBumperPivot;
      frontBumperBaseY = frontBumperPivot.position.y;
    }
    return true;
  }

  for (const slotName of slotNames) {
    setPart(slotName, opts.parts?.[slotName] ?? 'default');
  }

  if (!frontBumperPivot) {
    frontBumperPivot = new THREE.Group();
    frontBumperPivot.position.set(L * 0.475, rF * 0.36, 0);
    frontBumperBaseY = frontBumperPivot.position.y;
    (slots.splitter || slots.frontBumper).add(frontBumperPivot);
  }

  const brakeLights = addBrakeLights(chassisGroup, -L * 0.485, rF * 1.18, W * 0.30, L);
  const boostMesh = addBoostMesh(chassisGroup, -L * 0.495, rF * 0.85, L, W);

  const camAnchors = {
    tcam: new THREE.Object3D(),
    nose: new THREE.Object3D(),
    cockpit: new THREE.Object3D(),
    rearWing: new THREE.Object3D(),
  };
  const roofH = kind === 'truck' ? L * 0.28 : (kind === 'proto' || kind === 'hyper' ? L * 0.21 : L * 0.25);
  camAnchors.tcam.position.set(L * 0.045, roofH + L * 0.045, 0);
  camAnchors.nose.position.set(L * 0.46, rF * 1.15, 0);
  camAnchors.cockpit.position.set(0, roofH - L * 0.04, 0);
  camAnchors.rearWing.position.set(-L * 0.46, roofH, 0);
  for (const a of Object.values(camAnchors)) chassisGroup.add(a);

  function setNumber(newNum) {
    const oldMat = numMat;
    numMat = makeNumberDecalMaterial(newNum, mat1.color);
    ctx.numMat = numMat;
    group.traverse(ch => {
      if (ch.userData?.numDecal) ch.material = numMat;
    });
    if (oldMat) {
      if (oldMat.map && !oldMat.map.userData?.shared) oldMat.map.dispose();
      oldMat.dispose();
    }
  }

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
    nose: new THREE.Mesh(new THREE.BoxGeometry(L * 0.14, L * 0.065, W * 0.58), noseWearMat),
    sideL: new THREE.Mesh(new THREE.BoxGeometry(L * 0.42, L * 0.055, W * 0.035), sideWearMat),
    sideR: new THREE.Mesh(new THREE.BoxGeometry(L * 0.42, L * 0.055, W * 0.035), sideWearMat),
    soot: new THREE.Mesh(new THREE.BoxGeometry(L * 0.34, L * 0.025, W * 0.52), sootWearMat),
  };
  wearPatches.nose.position.set(L * 0.43, rF * 0.92, 0);
  wearPatches.sideL.position.set(0, rF * 0.95, W * 0.465);
  wearPatches.sideR.position.set(0, rF * 0.95, -W * 0.465);
  wearPatches.soot.position.set(-L * 0.18, rF * 1.42, 0);
  for (const p of Object.values(wearPatches)) {
    p.visible = false;
    chassisGroup.add(p);
  }

  function updateRig(state, dt = 0.016, scale = 1, carLMeters = 4.6) {
    const steer = state?.steer || 0;
    const steerRad = -steer * 0.42;
    const v = state?.v || 0;
    const wheelLock = state?.wheelLock;
    const wheelSpin = state?.wheelSpin;
    const cornerDmg = state?.cornerDmg;
    applySlotDamageVisuals(slots, state?.slotDmg, kind, L, W, state);
    chassisRig.update(state, dt, scale);
    const frontLoss = state?.frontAeroLoss || 0;
    const totalDmg = state?.damage || 0;
    const fire = state?.fire || 0;
    for (let i = 0; i < frontWheels.length; i++) frontWheels[i].rotation.y = steerRad;
    for (let i = 0; i < wheels.length; i++) {
      const wa = wheels[i];
      const det = !!(cornerDmg && cornerDmg[i]?.detached);
      wa.uprightGroup.visible = !det;
      if (!det) {
        const physOm = state?.wheelOmega && Number.isFinite(state.wheelOmega[i]) ? state.wheelOmega[i] : null;
        let omega;
        if (physOm !== null) {
          omega = physOm;
        } else {
          const rMeters = Math.max(0.1, carLMeters * (wa.r / L));
          omega = v / rMeters;
          if (wheelLock && wheelLock[i]) omega = 0;
          else if (wheelSpin && wheelSpin[i]) omega = omega * 1.45 + 8;
        }
        wa.spinAngle = (wa.spinAngle - omega * dt) % (Math.PI * 2);
        wa.spinGroup.rotation.z = wa.spinAngle;
        wa.uprightGroup.position.y = computeWheelVisualY(wa, i, state, scale);
      }
      applyCornerStageVisual(wa, cornerDmg ? cornerDmg[i] : null, i);
    }
    // Progressive front splitter/bumper damage (legacy fallback when slotDmg has no front entry)
    if (!state?.slotDmg?.splitter && !state?.slotDmg?.frontBumper) {
      if (frontLoss <= 0.05) {
        frontBumperPivot.visible = true;
        frontBumperPivot.position.y = frontBumperBaseY;
        frontBumperPivot.rotation.set(0, 0, 0);
      } else if (frontLoss <= 0.18) {
        frontBumperPivot.visible = true;
        frontBumperPivot.position.y = frontBumperBaseY - rF * 0.06;
        frontBumperPivot.rotation.set(0.12, 0.08, -0.10);
      } else if (frontLoss <= 0.32) {
        frontBumperPivot.visible = true;
        frontBumperPivot.position.y = frontBumperBaseY - rF * 0.14;
        frontBumperPivot.rotation.set(0.24, 0.16, -0.20);
      } else {
        frontBumperPivot.visible = false;
      }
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
    chassisPivot,
    chassisGroup,
    mat1,
    mat2,
    brakeLights,
    boostMesh,
    frontWheels,
    wheels: wheels.map(w => w.uprightGroup),
    frontBumperPivot,
    slots,
    wearPatches,
    camAnchors,
    setPart,
    setNumber,
    updateRig,
  };
}

export function buildDebrisPartMesh(carKind, slot, variantId, L, c1, c2, fallbackKind = 'carbon', shattered = false) {
  const assets = getSharedAssets();
  const mats = assets.mats;
  const spec = CAR[carKind] || { lm: 4.8, w: 0.45 };
  const W = L * (spec.w || 0.45);
  if (!shattered && slot === 'wheels') {
    const g = new THREE.Group();
    const r = L * 0.072, w = W * 0.18;
    const wh = addStandardWheels(g, 0, 0, 0, r, r, w, w, { spokes: 6, compound: 'red', openWheel: true });
    while (g.children.length > 1) g.remove(g.children[g.children.length - 1]);
    if (wh.wheels[0]?.cornerAnchor) wh.wheels[0].cornerAnchor.position.set(0, 0, 0);
    return g;
  }
  const builder = !shattered && (CAR_PART_REGISTRY[carKind]?.[slot]?.[variantId] || CAR_PART_REGISTRY[carKind]?.[slot]?.default);
  if (builder && slot !== 'wheels') {
    const mat1 = getPooledMat('debris_' + c1, () => makePaintMat(c1 || '#d03030'));
    const mat2 = getPooledMat('debris_' + c2, () => makePaintMat(c2 || '#ffffff'));
    const numMat = mat2;
    const m = {
      isGP: carKind === 'gp',
      isIndy: carKind === 'indy',
      rF: L * 0.070,
      rR: L * 0.072,
      wF: W * 0.15,
      wR: W * 0.17,
      xF: L * 0.295,
      xR: -L * 0.310,
      zWheel: W * 0.415,
    };
    const part = builder({ kind: carKind, L, W, m, mat1, mat2, numMat, mats });
    if (part) {
      const shapes = CAR_SHAPES[carKind] || [];
      const sh = shapes.find(s => s.slot === slot);
      if (sh) {
        const cy = slot === 'rearWing' || slot === 'spoiler' ? L * 0.15 : L * 0.03;
        part.position.set(-sh.lx * L * 0.5, -cy, -sh.ly * W * 0.5);
      }
      const wrapper = new THREE.Group();
      wrapper.add(part);
      return wrapper;
    }
  }
  const col = fallbackKind === 'wheel' || fallbackKind === 'rubber' ? '#141414'
    : (fallbackKind === 'body' || fallbackKind === 'wing' || fallbackKind === 'endplate') ? (c1 || '#1a1d22')
    : '#1a1d22';
  const mat = getPooledMat('shard_' + col, () => makeStdMat(col, 0.48, 0.28));
  const mesh = new THREE.Mesh(getDebrisGeometry(fallbackKind), mat);
  const sz = W * (shattered ? 0.14 : 0.24);
  mesh.scale.set(sz, sz, sz);
  mesh.castShadow = true;
  return mesh;
}

export function buildSafetyCarMesh(L) {
  return buildSafetyCarRig(L, buildCarMesh);
}

