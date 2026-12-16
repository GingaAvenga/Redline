// Modular 9-slot 3D open-wheel car part registry, part builders, and articulated rig.
import * as THREE from 'three';
import { CAR, CAR_SHAPES, PART_SPECS, registerPartSpec, getPartSpec } from './data.js';
import { setShadow, makePaintMat, getSharedAssets, makeNumberDecalMaterial, buildLoftedHull, makeFacetedRing, buildWingBladeGeo, buildExtrudedPlateGeo, makeStrut, aimStrut, addBox, addCyl, addStandardWheels, addBoostMesh, mergeStaticMeshes, createChassisRig, computeWheelVisualY } from './cars3d-geom.js';

export { PART_SPECS, registerPartSpec, getPartSpec };

export function attachCrumpledStub(partGroup, kind, slotName, L, W, mats) {
  if (!partGroup || slotName === 'wheels' || slotName === 'suspension') return;
  if (partGroup.userData.crumpledStub) return;
  if (partGroup.userData.brokenWingStub) {
    partGroup.userData.intactChildren = partGroup.userData.frontWingPivot ? [partGroup.userData.frontWingPivot] : [];
    partGroup.userData.crumpledStub = partGroup.userData.brokenWingStub;
    return;
  }
  partGroup.userData.intactChildren = [...partGroup.children];
  const shapes = CAR_SHAPES[kind] || [];
  const sh = shapes.find(s => s.slot === slotName);
  const halfL = L * 0.5, halfW = W * 0.5;
  const cx = sh ? sh.lx * halfL : 0;
  const cz = sh ? sh.ly * halfW : 0;
  const cy = slotName === 'rearWing' || slotName === 'spoiler' ? L * 0.16 : L * 0.04;
  const sx = Math.max(L * 0.035, sh ? sh.hl * halfL * 0.75 : L * 0.06);
  const sy = Math.max(L * 0.014, L * 0.022);
  const sz = Math.max(W * 0.12, sh ? sh.hw * halfW * 0.55 : W * 0.22);
  const stub = new THREE.Group();
  stub.name = 'stub:' + slotName;
  stub.position.set(cx, cy, cz);
  const mat = mats?.carbon || mats?.rimDark;
  addBox(stub, sx, sy, sz, mat, 0, 0, sz * 0.14, 0.18, 0.22, -0.24);
  addBox(stub, sx * 0.75, sy * 1.1, sz * 0.45, mat, -sx * 0.12, sy * 0.4, -sz * 0.22, -0.22, -0.18, 0.28);
  stub.visible = false;
  partGroup.add(stub);
  partGroup.userData.crumpledStub = stub;
}

// Permanent low-poly denting: pushes vertices near each recorded impact inward along the impulse normal.
// Applied once per new dent (dentVer); restored when the part is repaired.
function forEachDentMesh(node, fn) {
  if (!node) return;
  const ud = node.userData || {};
  if (ud.numDecal || ud.rainLight || (node.name && String(node.name).startsWith('stub:'))) return;
  if (node.geometry?.attributes?.position) fn(node);
  const kids = node.children || [];
  for (let i = 0; i < kids.length; i++) forEachDentMesh(kids[i], fn);
}

function applySlotMeshDents(anchor, dmg, L, W) {
  if (!anchor) return;
  const ud = anchor.userData || (anchor.userData = {});
  const ver = dmg?.dentVer || 0;
  const applied = ud.appliedDentVer || 0;
  if (ver === applied) return;
  if (ver === 0 || ver < applied) {
    forEachDentMesh(anchor, mesh => {
      const geo = mesh.geometry;
      const orig = geo.userData?.origPos;
      if (!orig) return;
      geo.attributes.position.array.set(orig);
      geo.attributes.position.needsUpdate = true;
      geo.computeVertexNormals?.();
      geo.userData.dentCount = 0;
    });
    ud.appliedDentVer = 0;
    if (ver === 0) return;
  }
  const dents = dmg.dents || [];
  forEachDentMesh(anchor, mesh => {
    let geo = mesh.geometry;
    if (geo.userData?.shared) {
      geo = mesh.geometry = geo.clone();
      geo.userData = { ...(geo.userData || {}), shared: false };
    }
    const pos = geo.attributes.position;
    if (!geo.userData) geo.userData = {};
    if (!geo.userData.origPos) geo.userData.origPos = new Float32Array(pos.array);
    const arr = pos.array;
    // Rebuild the bounded dent history after the oldest hit rolls off.
    // This also allows replay to jump over several impacts in either direction.
    const shifted = ver > dents.length || ver < applied;
    if (shifted) arr.set(geo.userData.origPos);
    const startIdx = shifted ? 0 : Math.min(geo.userData.dentCount || 0, dents.length);
    for (let di = startIdx; di < dents.length; di++) {
      const d = dents[di];
      const hx = d.lxNorm * L * 0.5, hy = L * 0.07, hz = d.lyNorm * W * 0.5;
      const r = Math.max(L * 0.14, d.radius * L * 0.5);
      const depth = L * 0.048 * d.strength;
      let ix = d.nlx, iy = -0.18, iz = d.nly;
      const il = Math.hypot(ix, iy, iz) || 1;
      ix /= il; iy /= il; iz /= il;
      for (let v = 0; v < arr.length; v += 3) {
        const vx = arr[v], vy = arr[v + 1], vz = arr[v + 2];
        const dist = Math.hypot(vx - hx, vy - hy, vz - hz);
        if (dist >= r) continue;
        const f = (1 - dist / r) * (1 - dist / r);
        const noise = 1 + 0.35 * Math.sin(vx * 73.1 + vy * 131.7 + vz * 97.3 + d.seed);
        const k = depth * f * noise;
        arr[v] = vx + ix * k; arr[v + 1] = vy + iy * k; arr[v + 2] = vz + iz * k;
      }
    }
    geo.userData.dentCount = dents.length;
    pos.needsUpdate = true;
    geo.computeVertexNormals?.();
  });
  ud.appliedDentVer = ver;
}

export function applySlotDamageVisuals(slots, slotDmg, kind, L = 4.8, W = 2.0, state = null) {
  if (!slots) return;
  for (const slotName in slots) {
    const anchor = slots[slotName];
    if (slotName === 'wheels' || slotName === 'suspension') continue;
    const dmg = slotDmg?.[slotName];
    const partGroup = anchor.children[0];
    applySlotMeshDents(partGroup, dmg, L, W);
    if (!dmg) {
      anchor.visible = true;
      anchor.position.set(0, 0, 0);
      anchor.rotation.set(0, 0, 0);
      if (partGroup?.userData?.crumpledStub && !partGroup.userData.brokenWingStub) {
        partGroup.userData.crumpledStub.visible = false;
        if (partGroup.userData.intactChildren) {
          for (const ch of partGroup.userData.intactChildren) ch.visible = true;
        }
      }
      continue;
    }
    const detached = !!(dmg.detached === true || dmg.intact === false || (dmg.D ?? 0) >= 1);
    if (detached) {
      anchor.visible = false;
      continue;
    }
    anchor.visible = true;
    const D = Math.max(0, Math.min(1, dmg.D ?? 0));
    // Stage 1 reads clearly crooked; Stage 2 is badly mangled
    const Dv = D >= 0.6 ? Math.min(1, D * 1.35) : (D >= 0.18 ? Math.max(D, 0.32) : D);
    const sign = dmg.biasSign || 1;
    const spec = getPartSpec(kind, slotName);
    if (D <= 0) {
      anchor.position.set(0, 0, 0);
      anchor.rotation.set(0, 0, 0);
    } else {
      const df = spec?.deform || { dx: -0.012, dy: -0.008, dz: 0.012, rx: 0.14, ry: 0.10, rz: -0.14 };
      anchor.position.set(df.dx * Dv * L, df.dy * Dv * L, df.dz * Dv * W * sign);
      anchor.rotation.set(df.rx * Dv * sign, df.ry * Dv * sign, df.rz * Dv);
      if (dmg.loose) {
        const load = Math.min(2, (state?.v || 0) ** 2 / 3600 + (state?.jolt || 0));
        const phase = (state?.time || 0) * (slotName === 'rearWing' ? 59 : 73);
        const flap = load * (D - 0.25) * (Math.sin(phase) + 0.34 * Math.sin(phase * 1.73));
        anchor.rotation.x += sign * 0.09 * flap;
        anchor.rotation.z += 0.035 * flap;
      }
    }
    if (partGroup?.userData?.crumpledStub) {
      const heavy = D >= 0.5 && !dmg.loose;
      partGroup.userData.crumpledStub.visible = heavy;
      if (spec?.detachable !== false && partGroup.userData.intactChildren) {
        for (const ch of partGroup.userData.intactChildren) ch.visible = !heavy;
      }
    }
  }
}

// Stage 1 (bent): crooked camber/toe. Stage 2 (broken): collapsed wheel, extreme camber.
export function applyCornerStageVisual(wa, cd, i) {
  const side = (i % 2 === 0) ? 1 : -1;
  const g = wa.uprightGroup;
  const ud = g.userData || (g.userData = {});
  if (!cd || !((cd.stage || 0) >= 1 || (cd.D || 0) >= 0.18)) {
    if (ud.stageBase) {
      const b = ud.stageBase;
      g.rotation.x = b.rx; g.rotation.y = b.ry; g.position.y = b.py; g.position.z = b.pz;
      ud.stageBase = null;
    }
    return;
  }
  if (!ud.stageBase) ud.stageBase = { rx: g.rotation.x, ry: g.rotation.y, py: g.position.y, pz: g.position.z };
  if ((cd.stage || 0) >= 2 || cd.collapsed) {
    g.position.y = wa.r * 0.32;
    g.position.z = -side * wa.r * 0.18;
    g.rotation.x = side * (cd.camber || 0.44);
    if (i >= 2) g.rotation.y = (cd.toe || 0.15) * 2.4;
  } else {
    g.rotation.x = side * Math.max(0.08, Math.min(0.25, cd.camber || (cd.D || 0) * 0.3));
    if (i >= 2) g.rotation.y = cd.toe || 0;
  }
}

export const OPEN_WHEEL_SLOTS = [
  'monocoque',
  'floor',
  'sidepods',
  'engineCover',
  'frontWing',
  'rearWing',
  'cockpit',
  'suspension',
  'wheels',
];

export const CAR_PART_REGISTRY = {
  formula: Object.fromEntries(OPEN_WHEEL_SLOTS.map(s => [s, {}])),
  gp: Object.fromEntries(OPEN_WHEEL_SLOTS.map(s => [s, {}])),
  indy: Object.fromEntries(OPEN_WHEEL_SLOTS.map(s => [s, {}])),
};

export function registerCarPart(kind, slot, variantId, builder, spec = null) {
  if (!CAR_PART_REGISTRY[kind]) {
    CAR_PART_REGISTRY[kind] = Object.fromEntries(OPEN_WHEEL_SLOTS.map(s => [s, {}]));
  }
  if (!CAR_PART_REGISTRY[kind][slot]) CAR_PART_REGISTRY[kind][slot] = {};
  CAR_PART_REGISTRY[kind][slot][variantId] = builder;
  if (spec) registerPartSpec(kind, slot, variantId, spec);
}


/* ---------- Open-Wheel Modular Part Builders (Default Variants) ---------- */
function openWheelMetrics(kind, L, W) {
  const isGP = kind === 'gp';
  const isIndy = kind === 'indy';
  const rF = L * 0.072;
  const rR = L * 0.076;
  const wF = W * 0.175;
  const wR = W * 0.215;
  const xF = L * 0.275;
  const xR = -L * 0.340;
  const zWheel = W * 0.415;
  return { isGP, isIndy, rF, rR, wF, wR, xF, xR, zWheel };
}

function registerDefaultOpenWheelParts() {
  for (const kind of ['formula', 'gp', 'indy']) {
    // 1. Monocoque & sloped dagger nosecone
    registerCarPart(kind, 'monocoque', 'default', ctx => {
      const { L, W, m, mat1, mat2, numMat, mats } = ctx;
      const g = new THREE.Group();
      const stations = [
        { x: -L * 0.38, pts: makeFacetedRing(L * 0.024, L * 0.080, W * 0.062, W * 0.050) },
        { x: -L * 0.22, pts: makeFacetedRing(L * 0.024, L * 0.110, W * 0.115, W * 0.098) },
        { x: -L * 0.04, pts: makeFacetedRing(L * 0.022, L * 0.112, W * 0.145, W * 0.128, 0, 0.72, 0.02) },
        { x:  L * 0.12, pts: makeFacetedRing(L * 0.025, L * 0.110, W * 0.122, W * 0.105, 0, 0.72, 0.03) },
        { x:  L * 0.27, pts: makeFacetedRing(L * 0.032, L * 0.092, W * 0.084, W * 0.068) },
        { x:  L * 0.40, pts: makeFacetedRing(L * 0.030, L * 0.062, W * 0.058, W * 0.044) },
        { x:  L * 0.50, pts: makeFacetedRing(L * 0.024, L * 0.038, W * 0.040, W * 0.028) },
      ];
      g.add(setShadow(new THREE.Mesh(buildLoftedHull(stations), mat1)));

      // Flush livery accent nose stripe (tracks exact nose upper slope)
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(L * 0.20, L * 0.0025, W * 0.044), mat2);
      stripe.position.set(L * 0.365, L * 0.0755, 0);
      stripe.rotation.z = -0.244;
      g.add(stripe);

      // Crisp nose number decal
      const numGeo = new THREE.PlaneGeometry(L * 0.058, L * 0.058);
      numGeo.rotateX(-Math.PI / 2);
      numGeo.rotateY(Math.PI / 2);
      const numPlane = new THREE.Mesh(numGeo, numMat);
      numPlane.position.set(L * 0.34, L * 0.0825, 0);
      numPlane.rotation.z = -0.244;
      numPlane.userData.numDecal = true;
      g.add(numPlane);

      // GP front nose camera fins
      if (m.isGP) {
        for (const sgn of [-1, 1]) {
          addBox(g, L * 0.032, L * 0.008, W * 0.028, mats.carbon, L * 0.36, L * 0.058, sgn * W * 0.072);
        }
      }
      return g;
    });

    // 2. Wafer-thin carbon floor, Venturi fences, diffuser & rain light
    registerCarPart(kind, 'floor', 'default', ctx => {
      const { L, W, m, mats } = ctx;
      const g = new THREE.Group();
      const floorY = L * 0.018;
      const floorW = W * (m.isGP ? 0.72 : 0.62);

      const plankPts = [
        [ L * 0.165, -floorW * 0.28],
        [ L * 0.11,  -floorW * 0.50],
        [-L * 0.23,  -floorW * 0.50],
        [-L * 0.26,  -W * 0.23],
        [-L * 0.38,  -W * 0.23],
        [-L * 0.38,   W * 0.23],
        [-L * 0.26,   W * 0.23],
        [-L * 0.23,   floorW * 0.50],
        [ L * 0.11,   floorW * 0.50],
        [ L * 0.165,  floorW * 0.28],
      ];
      const shape = new THREE.Shape();
      shape.moveTo(plankPts[0][0], plankPts[0][1]);
      for (let i = 1; i < plankPts.length; i++) shape.lineTo(plankPts[i][0], plankPts[i][1]);
      shape.closePath();
      const plankGeo = new THREE.ExtrudeGeometry(shape, { depth: L * 0.008, bevelEnabled: false });
      plankGeo.rotateX(Math.PI / 2);
      const plank = setShadow(new THREE.Mesh(plankGeo, mats.carbon));
      plank.position.y = floorY + L * 0.008;
      g.add(plank);

      // Sharp floor edge Venturi fences
      for (const sgn of [-1, 1]) {
        addBox(g, L * 0.28, L * 0.014, W * 0.012, mats.carbon, -L * 0.06, floorY + L * 0.012, sgn * floorW * 0.5, 0, 0, 0.02);
      }

      // Upswept multi-tunnel rear diffuser & strakes
      addBox(g, L * 0.11, L * 0.007, W * 0.40, mats.carbon, -L * 0.41, floorY + L * 0.022, 0, 0, 0, -0.26);
      for (const sgn of [-1, -0.45, 0.45, 1]) {
        addBox(g, L * 0.10, L * 0.028, W * 0.010, mats.carbon, -L * 0.415, floorY + L * 0.020, sgn * W * 0.18);
      }

      // Slender rear crash structure & glowing rain light
      addBox(g, L * 0.09, L * 0.024, W * 0.065, mats.carbon, -L * 0.43, L * 0.066, 0);
      const rlMat = new THREE.MeshStandardMaterial({
        color: 0xff1a10,
        emissive: 0xff1100,
        emissiveIntensity: 1.1,
        roughness: 0.25,
      });
      const rl = new THREE.Mesh(new THREE.BoxGeometry(L * 0.014, L * 0.022, W * 0.032), rlMat);
      rl.position.set(-L * 0.476, L * 0.066, 0);
      rl.userData.rainLight = true;
      g.add(rl);
      g.userData.rainLightMesh = rl;

      return g;
    });

    // 3. Faceted angular undercut sidepods (strictly clear of front & rear tires)
    registerCarPart(kind, 'sidepods', 'default', ctx => {
      const { L, W, m, mat1, mat2, mats } = ctx;
      const g = new THREE.Group();
      const hwFront = W * (m.isGP ? 0.12 : 0.10);
      const hwMid = W * (m.isGP ? 0.125 : 0.105);

      for (const sgn of [-1, 1]) {
        const stations = [
          { x: -L * 0.245, pts: makeFacetedRing(L * 0.026, L * 0.068, W * 0.045, W * 0.038, sgn * W * 0.125, 0.68, 0.04) },
          { x: -L * 0.140, pts: makeFacetedRing(L * 0.028, L * 0.090, W * 0.088, W * 0.076, sgn * W * 0.185, 0.68, 0.04) },
          { x: -L * 0.020, pts: makeFacetedRing(L * 0.032, L * 0.112, hwMid * 0.92, hwMid, sgn * W * 0.225, 0.72, 0.04) },
          { x:  L * 0.110, pts: makeFacetedRing(L * 0.048, L * 0.110, hwFront * 0.85, hwFront, sgn * W * 0.215, 0.76, 0.04) },
        ];
        g.add(setShadow(new THREE.Mesh(buildLoftedHull(stations), mat1)));

        // Recessed dark carbon radiator mouth
        const inlet = new THREE.Mesh(new THREE.BoxGeometry(L * 0.012, L * 0.038, hwFront * 1.45), mats.carbon);
        inlet.position.set(L * 0.108, L * 0.084, sgn * W * 0.215);
        inlet.rotation.z = -0.18;
        g.add(inlet);

        // Thin flush livery accent stripe along upper shoulder (matches sidepod slope)
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(L * 0.19, L * 0.003, hwMid * 0.24), mat2);
        stripe.position.set(-L * 0.045, L * 0.108, sgn * W * 0.215);
        stripe.rotation.z = 0.175;
        g.add(stripe);

        // GP cooling louver slits
        if (m.isGP) {
          for (let li = 0; li < 4; li++) {
            const louv = new THREE.Mesh(new THREE.BoxGeometry(L * 0.014, L * 0.0025, hwMid * 0.45), mats.carbon);
            louv.position.set(-L * (0.02 + li * 0.035), L * (0.106 - li * 0.005), sgn * W * 0.210);
            g.add(louv);
          }
        }
      }
      return g;
    });

    // 4. Continuous lofted roll-hoop airbox, tapered dorsal spine, shark fin, exhaust & T-cam
    registerCarPart(kind, 'engineCover', 'default', ctx => {
      const { L, W, m, mat1, mat2, mats, numMat } = ctx;
      const g = new THREE.Group();

      const stations = [
        { x: -L * 0.430, pts: makeFacetedRing(L * 0.036, L * 0.086, W * 0.048, W * 0.022, 0, 0.65, 0.08) },
        { x: -L * 0.240, pts: makeFacetedRing(L * 0.045, L * 0.132, W * 0.092, W * 0.036, 0, 0.65, 0.08) },
        { x: -L * 0.068, pts: makeFacetedRing(L * 0.058, L * 0.168, W * 0.122, W * 0.044, 0, 0.68, 0.08) },
      ];
      g.add(setShadow(new THREE.Mesh(buildLoftedHull(stations), mat1)));

      // Dark roll-hoop airbox intake recess
      const intake = new THREE.Mesh(new THREE.BoxGeometry(L * 0.012, L * 0.026, W * 0.068), mats.carbon);
      intake.position.set(-L * 0.073, L * 0.150, 0);
      g.add(intake);

      // Thin beveled dorsal shark fin
      const finPts = [
        [-L * 0.10, L * 0.158],
        [-L * 0.39, L * 0.115],
        [-L * 0.41, L * 0.086],
        [-L * 0.10, L * 0.128],
      ];
      const finGeo = buildExtrudedPlateGeo(finPts, L * 0.005, L * 0.001);
      g.add(setShadow(new THREE.Mesh(finGeo, m.isGP ? mat2 : mat1)));

      // Crisp side number decals on shark fin
      for (const sgn of [-1, 1]) {
        const dec = new THREE.Mesh(new THREE.PlaneGeometry(L * 0.050, L * 0.050), numMat);
        dec.position.set(-L * 0.23, L * 0.124, sgn * (L * 0.0042));
        if (sgn < 0) dec.rotation.y = Math.PI;
        dec.userData.numDecal = true;
        g.add(dec);
      }

      // Metallic central exhaust tailpipe
      const ex = addCyl(g, L * 0.0085, L * 0.0085, L * 0.08, 10, mats.exhaust, -L * 0.435, L * 0.075, 0, 0, 0, Math.PI / 2);
      ex.castShadow = false;

      // Slim overhead T-cam pod
      addCyl(g, L * 0.003, L * 0.004, L * 0.014, 6, mats.carbon, -L * 0.085, L * 0.174, 0);
      addBox(g, L * 0.018, L * 0.006, W * 0.13, mats.carbon, -L * 0.085, L * 0.181, 0);

      return g;
    });

    // 5. Sleek multi-element swept front wing (strictly ahead of steered tires, zero clipping)
    registerCarPart(kind, 'frontWing', 'default', ctx => {
      const { L, W, m, mat1, mat2, mats } = ctx;
      const g = new THREE.Group();
      const wingSpan = W * (m.isGP ? 0.94 : 0.86);
      const wingPivot = new THREE.Group();
      wingPivot.position.set(L * 0.472, L * 0.025, 0);
      g.add(wingPivot);

      // Swept cambered mainplane
      const mainGeo = buildWingBladeGeo(
        wingSpan,
        L * 0.058,
        L * 0.040,
        L * 0.005,
        L * 0.026,
        0.06,
        0.06,
        m.isGP ? L * 0.006 : 0
      );
      const mainMesh = setShadow(new THREE.Mesh(mainGeo, m.isIndy ? mat1 : mat2));
      wingPivot.add(mainMesh);

      // Upper flaps (2 on GP, 1 on Formula/Indy)
      const frontFlaps = [];
      const f0Geo = buildWingBladeGeo(wingSpan * 0.96, L * 0.034, L * 0.024, L * 0.004, L * 0.020, 0.07, 0.18, m.isGP ? L * 0.005 : 0);
      const f0 = setShadow(new THREE.Mesh(f0Geo, mat1));
      f0.position.set(-L * 0.024, L * 0.010, 0);
      wingPivot.add(f0);
      frontFlaps.push(f0);

      if (m.isGP) {
        const f1Geo = buildWingBladeGeo(wingSpan * 0.92, L * 0.024, L * 0.018, L * 0.0038, L * 0.014, 0.07, 0.30, L * 0.004);
        const f1 = setShadow(new THREE.Mesh(f1Geo, mats.carbon));
        f1.position.set(-L * 0.040, L * 0.020, 0);
        wingPivot.add(f1);
        frontFlaps.push(f1);
      }

      // Thin nose-to-wing mounting pylons
      for (const sgn of [-1, 1]) {
        addBox(wingPivot, L * 0.036, L * 0.018, L * 0.005, mats.carbon, -L * 0.012, L * 0.012, sgn * W * 0.034);
      }

      // Sleek curved thin endplates + diveplane
      const endplates = [];
      const epShape = [
        [ L * 0.024, -L * 0.003],
        [-L * 0.066, -L * 0.003],
        [-L * 0.068,  L * 0.052],
        [-L * 0.018,  L * 0.050],
        [ L * 0.020,  L * 0.018],
      ];
      const epGeo = buildExtrudedPlateGeo(epShape, L * 0.005, L * 0.001);
      for (const sgn of [-1, 1]) {
        const ep = setShadow(new THREE.Mesh(epGeo, mat2));
        ep.position.set(0, 0, sgn * wingSpan * 0.5);
        ep.rotation.y = sgn * 0.05;
        wingPivot.add(ep);
        endplates.push(ep);
      }

      // Snapped carbon stub & bent pylon exposed when front wing sustains heavy damage
      const brokenWingStub = new THREE.Group();
      brokenWingStub.position.set(L * 0.472, L * 0.024, 0);
      addBox(brokenWingStub, L * 0.042, L * 0.014, W * 0.20, mats.carbon, -L * 0.010, L * 0.006, W * 0.04, 0.14, 0.18, -0.22);
      addBox(brokenWingStub, L * 0.026, L * 0.020, L * 0.006, mats.carbon, -L * 0.016, L * 0.014, -W * 0.032, 0.25, -0.20, 0.30);
      brokenWingStub.visible = false;
      g.add(brokenWingStub);

      g.userData.frontWingPivot = wingPivot;
      g.userData.frontMainplane = mainMesh;
      g.userData.frontFlaps = frontFlaps;
      g.userData.frontEndplates = endplates;
      g.userData.brokenWingStub = brokenWingStub;
      return g;
    });

    // 6. Sleek narrow high-aspect rear wing with pivoting DRS / Active Aero flap
    registerCarPart(kind, 'rearWing', 'default', ctx => {
      const { L, W, m, mat1, mat2, mats } = ctx;
      const g = new THREE.Group();
      const rwSpan = W * (m.isGP ? 0.56 : m.isIndy ? 0.50 : 0.54);
      const rwX = -L * 0.468;
      const rwY = L * 0.146;

      // Thin carbon swan-neck pylon
      const pylonPts = [
        [rwX + L * 0.042, L * 0.082],
        [rwX + L * 0.010, rwY + L * 0.016],
        [rwX - L * 0.016, rwY + L * 0.016],
        [rwX + L * 0.010, L * 0.082],
      ];
      g.add(setShadow(new THREE.Mesh(buildExtrudedPlateGeo(pylonPts, W * 0.012, L * 0.001), mats.carbon)));

      // Thin lower beam wing
      const beamGeo = buildWingBladeGeo(rwSpan * 0.72, L * 0.036, L * 0.030, L * 0.0045, 0, 0.07, 0.16);
      const beam = setShadow(new THREE.Mesh(beamGeo, mats.carbon));
      beam.position.set(rwX, L * 0.095, 0);
      g.add(beam);

      // Mainplane
      const mainGeo = buildWingBladeGeo(rwSpan, L * 0.052, L * 0.046, L * 0.005, 0, 0.08, 0.16);
      const main = setShadow(new THREE.Mesh(mainGeo, m.isGP ? mats.carbon : mat2));
      main.position.set(rwX + L * 0.012, rwY, 0);
      g.add(main);

      // Pivoting DRS / Active Aero upper flap (hinged near trailing edge)
      const drsFlapPivot = new THREE.Group();
      drsFlapPivot.name = 'drsFlapPivot';
      drsFlapPivot.position.set(rwX - L * 0.020, rwY + L * 0.016, 0);
      const flapGeo = buildWingBladeGeo(rwSpan * 0.96, L * 0.036, L * 0.034, L * 0.0042, 0, 0.05, 0.38);
      const flapMesh = setShadow(new THREE.Mesh(flapGeo, mat2));
      flapMesh.position.set(L * 0.012, 0, 0);
      drsFlapPivot.add(flapMesh);
      g.add(drsFlapPivot);

      // Thin sculpted rear wing endplates
      const epShape = [
        [ L * 0.045, -L * 0.064],
        [-L * 0.035, -L * 0.064],
        [-L * 0.042,  L * 0.024],
        [ L * 0.032,  L * 0.022],
      ];
      const epGeo = buildExtrudedPlateGeo(epShape, L * 0.005, L * 0.001);
      for (const sgn of [-1, 1]) {
        const ep = setShadow(new THREE.Mesh(epGeo, m.isIndy ? mat1 : mat2));
        ep.position.set(rwX, rwY, sgn * rwSpan * 0.5);
        g.add(ep);
      }

      g.userData.drsFlapPivot = drsFlapPivot;
      return g;
    });

    // 7. Recessed cockpit, realistic-scale driver + helmet, turning wheel, mirrors, Halo / Aeroscreen
    registerCarPart(kind, 'cockpit', 'default', ctx => {
      const { L, W, m, mat1, mat2, mats } = ctx;
      const g = new THREE.Group();

      // Dark recessed cockpit tub interior (sits cleanly above monocoque deck, zero z-fighting)
      const well = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.165, L * 0.012, W * 0.140), mats.carbon));
      well.position.set(L * 0.012, L * 0.116, 0);
      g.add(well);

      // Contoured headrest padding
      const pad = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.045, L * 0.018, W * 0.132), mat2));
      pad.position.set(-L * 0.058, L * 0.130, 0);
      g.add(pad);

      // Low-tucked driver shoulders, arms, realistic helmet (r=0.031*L) & visor
      const torso = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.07, L * 0.020, W * 0.115), mat1));
      torso.position.set(-L * 0.018, L * 0.122, 0);
      g.add(torso);
      for (const sgn of [-1, 1]) {
        const arm = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.075, L * 0.011, W * 0.026), mat1));
        arm.position.set(L * 0.036, L * 0.124, sgn * W * 0.044);
        arm.rotation.y = sgn * 0.22;
        g.add(arm);
      }

      const helm = setShadow(new THREE.Mesh(new THREE.SphereGeometry(L * 0.031, 14, 10), mat2));
      helm.position.set(-L * 0.014, L * 0.138, 0);
      g.add(helm);
      const visor = new THREE.Mesh(new THREE.BoxGeometry(L * 0.028, L * 0.012, L * 0.046), mats.glass);
      visor.position.set(L * 0.006, L * 0.140, 0);
      g.add(visor);

      // Compact rectangular steering wheel on live column pivot
      const swPivot = new THREE.Group();
      swPivot.position.set(L * 0.075, L * 0.124, 0);
      swPivot.rotation.z = -0.32;
      swPivot.add(new THREE.Mesh(new THREE.BoxGeometry(L * 0.007, L * 0.016, W * 0.068), mats.carbon));
      const dash = new THREE.Mesh(new THREE.BoxGeometry(L * 0.008, L * 0.006, W * 0.034), mats.titanium);
      dash.position.set(-L * 0.002, L * 0.002, 0);
      swPivot.add(dash);
      g.add(swPivot);

      // Slim aerodynamic wing mirrors on angled stalks
      for (const sgn of [-1, 1]) {
        const stalk = new THREE.Mesh(new THREE.BoxGeometry(L * 0.008, L * 0.010, W * 0.055), mats.carbon);
        stalk.position.set(L * 0.085, L * 0.120, sgn * W * 0.155);
        g.add(stalk);
        const mirror = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.024, L * 0.010, W * 0.046), mat1));
        mirror.position.set(L * 0.085, L * 0.126, sgn * W * 0.185);
        g.add(mirror);
      }

      // Slim 3-point Halo (Formula / GP) or Aeroscreen (Indy)
      const haloMat = m.isIndy ? mats.titanium : mats.carbon;
      const haloR = Math.max(0.0024, L * 0.0052);
      const frontPillarCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(L * 0.110, L * 0.118, 0),
        new THREE.Vector3(L * 0.090, L * 0.142, 0),
        new THREE.Vector3(L * 0.052, L * 0.154, 0),
      ]);
      g.add(setShadow(new THREE.Mesh(new THREE.TubeGeometry(frontPillarCurve, 10, haloR, 6, false), haloMat)));

      for (const sgn of [-1, 1]) {
        const hoopCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(L * 0.052, L * 0.154, 0),
          new THREE.Vector3(L * 0.005, L * 0.155, sgn * W * 0.105),
          new THREE.Vector3(-L * 0.065, L * 0.132, sgn * W * 0.105),
        ]);
        g.add(setShadow(new THREE.Mesh(new THREE.TubeGeometry(hoopCurve, 12, haloR, 6, false), haloMat)));
      }

      if (m.isIndy) {
        const screenGeo = new THREE.CylinderGeometry(
          W * 0.106,
          W * 0.116,
          L * 0.034,
          16,
          1,
          true,
          -Math.PI * 0.48,
          Math.PI * 0.96
        );
        screenGeo.rotateY(Math.PI / 2);
        const screen = new THREE.Mesh(screenGeo, mats.aeroscreen);
        screen.position.set(L * 0.008, L * 0.135, 0);
        g.add(screen);
      }

      g.userData.steeringWheelPivot = swPivot;
      return g;
    });

    // 8. Full 4-corner articulated double wishbones + pushrods + tie-rods
    registerCarPart(kind, 'suspension', 'default', ctx => {
      const { L, W, m, mats } = ctx;
      const g = new THREE.Group();
      const rF = m.rF, rR = m.rR;
      const strutR = Math.max(0.0022, L * 0.0042);

      const corners = [
        // 0: FL (+Z), 1: FR (-Z)
        {
          isFront: true,
          sgn: 1,
          inTopF: new THREE.Vector3(m.xF + L * 0.038, L * 0.084, W * 0.068),
          inTopR: new THREE.Vector3(m.xF - L * 0.038, L * 0.084, W * 0.076),
          inBotF: new THREE.Vector3(m.xF + L * 0.038, L * 0.038, W * 0.062),
          inBotR: new THREE.Vector3(m.xF - L * 0.038, L * 0.038, W * 0.070),
          inPush: new THREE.Vector3(m.xF - L * 0.015, L * 0.090, W * 0.064),
          inTie:  new THREE.Vector3(m.xF + L * 0.025, L * 0.058, W * 0.066),
          outX: m.xF,
          outZ: m.zWheel - m.wF * 0.46,
          r: rF,
        },
        {
          isFront: true,
          sgn: -1,
          inTopF: new THREE.Vector3(m.xF + L * 0.038, L * 0.084, -W * 0.068),
          inTopR: new THREE.Vector3(m.xF - L * 0.038, L * 0.084, -W * 0.076),
          inBotF: new THREE.Vector3(m.xF + L * 0.038, L * 0.038, -W * 0.062),
          inBotR: new THREE.Vector3(m.xF - L * 0.038, L * 0.038, -W * 0.070),
          inPush: new THREE.Vector3(m.xF - L * 0.015, L * 0.090, -W * 0.064),
          inTie:  new THREE.Vector3(m.xF + L * 0.025, L * 0.058, -W * 0.066),
          outX: m.xF,
          outZ: -(m.zWheel - m.wF * 0.46),
          r: rF,
        },
        // 2: RL (+Z), 3: RR (-Z)
        {
          isFront: false,
          sgn: 1,
          inTopF: new THREE.Vector3(m.xR + L * 0.045, L * 0.086, W * 0.052),
          inTopR: new THREE.Vector3(m.xR - L * 0.035, L * 0.086, W * 0.045),
          inBotF: new THREE.Vector3(m.xR + L * 0.045, L * 0.036, W * 0.052),
          inBotR: new THREE.Vector3(m.xR - L * 0.035, L * 0.036, W * 0.045),
          inPush: new THREE.Vector3(m.xR + L * 0.035, L * 0.092, W * 0.048),
          outX: m.xR,
          outZ: m.zWheel - m.wR * 0.46,
          r: rR,
        },
        {
          isFront: false,
          sgn: -1,
          inTopF: new THREE.Vector3(m.xR + L * 0.045, L * 0.086, -W * 0.052),
          inTopR: new THREE.Vector3(m.xR - L * 0.035, L * 0.086, -W * 0.045),
          inBotF: new THREE.Vector3(m.xR + L * 0.045, L * 0.036, -W * 0.052),
          inBotR: new THREE.Vector3(m.xR - L * 0.035, L * 0.036, -W * 0.045),
          inPush: new THREE.Vector3(m.xR + L * 0.035, L * 0.092, -W * 0.048),
          outX: m.xR,
          outZ: -(m.zWheel - m.wR * 0.46),
          r: rR,
        },
      ];

      const useStrutInst = typeof THREE.InstancedMesh === 'function' && typeof THREE.Matrix4 === 'function';
      const strutObjs = [];
      const mkStrutNode = rMajor => {
        if (!useStrutInst) return makeStrut(mats.carbon, rMajor);
        const o = new THREE.Object3D();
        o.scale.set(rMajor, 1, rMajor);
        return o;
      };
      const cornerLinks = corners.map(c => {
        const links = {
          topF: mkStrutNode(strutR),
          topR: mkStrutNode(strutR),
          botF: mkStrutNode(strutR),
          botR: mkStrutNode(strutR),
          push: mkStrutNode(strutR * 0.9),
          tie: c.isFront ? mkStrutNode(strutR * 0.8) : null,
          cfg: c,
          outTop: new THREE.Vector3(),
          outBot: new THREE.Vector3(),
          outTie: new THREE.Vector3(),
        };
        if (useStrutInst) {
          strutObjs.push(links.topF, links.topR, links.botF, links.botR, links.push);
          if (links.tie) strutObjs.push(links.tie);
        } else {
          g.add(links.topF, links.topR, links.botF, links.botR, links.push);
          if (links.tie) g.add(links.tie);
        }
        return links;
      });
      if (useStrutInst && strutObjs.length) {
        const strutInst = setShadow(new THREE.InstancedMesh(getSharedAssets().unitStrutGeo, mats.carbon, strutObjs.length));
        g.add(strutInst);
        g.userData.strutInst = strutInst;
        g.userData.strutObjs = strutObjs;
      }

      g.userData.cornerLinks = cornerLinks;
      return g;
    });

    // 9. Rounded spoked open-wheel tires & rims
    registerCarPart(kind, 'wheels', 'default', ctx => {
      const { m, mat2 } = ctx;
      const g = new THREE.Group();
      const spokes = m.isGP ? 10 : m.isIndy ? 7 : 8;
      const compound = m.isGP ? 'red' : m.isIndy ? 'red' : 'yellow';
      const { wheels, frontWheels } = addStandardWheels(
        g,
        m.xF,
        m.xR,
        m.zWheel,
        m.rF,
        m.rR,
        m.wF,
        m.wR,
        { spokes, compound, openWheel: true, nutMat: mat2 }
      );
      g.userData.wheels = wheels;
      g.userData.frontWheels = frontWheels;
      return g;
    });
  }
}

/* ---------- Open-Wheel Rig Assembly & Animation ---------- */
export function createOpenWheelRig(kind, L, W, c1, c2, opts = {}) {
  registerDefaultOpenWheelParts();
  const assets = getSharedAssets();
  const m = openWheelMetrics(kind, L, W);

  const group = new THREE.Group();
  const chassisRig = createChassisRig(kind, L, W);
  const { chassisPivot, chassisGroup } = chassisRig;
  group.add(chassisPivot);
  const mat1 = makePaintMat(c1);
  const mat2 = makePaintMat(c2);
  let numMat = makeNumberDecalMaterial(opts.num ?? 7, c1);

  const ctx = {
    kind,
    L,
    W,
    m,
    mat1,
    mat2,
    numMat,
    mats: assets.mats,
  };

  const slots = {};
  for (const slotName of OPEN_WHEEL_SLOTS) {
    const anchor = new THREE.Group();
    anchor.name = 'slot:' + slotName;
    // Wheels and articulated suspension stay in the unsprung road frame; bodywork mounts on the sprung chassis
    (slotName === 'wheels' || slotName === 'suspension' ? group : chassisGroup).add(anchor);
    slots[slotName] = anchor;
  }

  // Camera anchors for future on-car views
  const camAnchors = {
    tcam: new THREE.Object3D(),
    nose: new THREE.Object3D(),
    cockpit: new THREE.Object3D(),
    rearWing: new THREE.Object3D(),
  };
  camAnchors.tcam.name = 'cam:tcam';
  camAnchors.tcam.position.set(-L * 0.085, L * 0.182, 0);
  camAnchors.nose.name = 'cam:nose';
  camAnchors.nose.position.set(L * 0.48, L * 0.062, 0);
  camAnchors.cockpit.name = 'cam:cockpit';
  camAnchors.cockpit.position.set(-L * 0.015, L * 0.140, 0);
  camAnchors.rearWing.name = 'cam:rearWing';
  camAnchors.rearWing.position.set(-L * 0.468, L * 0.162, 0);
  chassisGroup.add(camAnchors.tcam, camAnchors.nose, camAnchors.cockpit, camAnchors.rearWing);

  const refs = {
    wheels: [],
    frontWheels: [],
    drsFlapPivot: null,
    frontWingPivot: null,
    frontMainplane: null,
    frontFlaps: [],
    frontEndplates: [],
    brokenWingStub: null,
    steeringWheelPivot: null,
    cornerLinks: null,
    strutInst: null,
    strutObjs: null,
    rainLightMesh: null,
  };
  const zeroStrutMat = typeof THREE.Matrix4 === 'function' ? new THREE.Matrix4().makeScale(0, 0, 0) : null;

  function syncRigRefs() {
    const flSlot = slots.floor?.children[0];
    refs.rainLightMesh = flSlot?.userData?.rainLightMesh || null;
    const wSlot = slots.wheels.children[0];
    refs.wheels = wSlot?.userData?.wheels || [];
    refs.frontWheels = wSlot?.userData?.frontWheels || [];

    const rwSlot = slots.rearWing.children[0];
    refs.drsFlapPivot = rwSlot?.userData?.drsFlapPivot || null;

    const fwSlot = slots.frontWing.children[0];
    refs.frontWingPivot = fwSlot?.userData?.frontWingPivot || null;
    refs.frontMainplane = fwSlot?.userData?.frontMainplane || null;
    refs.frontFlaps = fwSlot?.userData?.frontFlaps || [];
    refs.frontEndplates = fwSlot?.userData?.frontEndplates || [];
    refs.brokenWingStub = fwSlot?.userData?.brokenWingStub || null;

    const ckSlot = slots.cockpit.children[0];
    refs.steeringWheelPivot = ckSlot?.userData?.steeringWheelPivot || null;

    const susSlot = slots.suspension.children[0];
    refs.cornerLinks = susSlot?.userData?.cornerLinks || null;
    refs.strutInst = susSlot?.userData?.strutInst || null;
    refs.strutObjs = susSlot?.userData?.strutObjs || null;
  }

  function disposeNonShared(obj) {
    obj.traverse(ch => {
      if (ch.geometry && !ch.geometry.userData?.shared) ch.geometry.dispose();
      if (ch.material) {
        const ms = Array.isArray(ch.material) ? ch.material : [ch.material];
        for (const mt of ms) {
          if (!mt || mt.userData?.shared || mt === mat1 || mt === mat2 || mt === numMat) continue;
          if (mt.map && !mt.map.userData?.shared) mt.map.dispose();
          mt.dispose();
        }
      }
    });
  }

  function setPart(slotName, variantOrObj = 'default') {
    const anchor = slots[slotName];
    if (!anchor) return false;
    while (anchor.children.length) {
      const prev = anchor.children[0];
      anchor.remove(prev);
      disposeNonShared(prev);
    }
    let child = null;
    if (typeof variantOrObj === 'string') {
      const builder = CAR_PART_REGISTRY[kind]?.[slotName]?.[variantOrObj];
      if (builder) child = builder(ctx);
    } else if (typeof variantOrObj === 'function') {
      child = variantOrObj(ctx);
    } else if (variantOrObj && variantOrObj.isObject3D) {
      child = variantOrObj;
    }
    if (child) {
      if (typeof variantOrObj === 'string' && slotName !== 'wheels' && slotName !== 'suspension') {
        const ud = child.userData || {};
        if (ud.frontWingPivot) {
          const fwSkip = new Set([ud.frontMainplane, ...(ud.frontFlaps || []), ...(ud.frontEndplates || [])].filter(Boolean));
          mergeStaticMeshes(ud.frontWingPivot, { skip: fwSkip });
        } else {
          const skip = new Set([ud.drsFlapPivot, ud.steeringWheelPivot, ud.frontWingPivot, ud.brokenWingStub, ud.rainLightMesh].filter(Boolean));
          mergeStaticMeshes(child, { skip });
        }
      }
      if (typeof variantOrObj === 'string') attachCrumpledStub(child, kind, slotName, L, W, assets.mats);
      anchor.add(child);
    }
    syncRigRefs();
    return !!child;
  }

  for (const s of OPEN_WHEEL_SLOTS) setPart(s, 'default');

  // Single center rear rain/brake light controller (no floating twin tail lights on open-wheel cars)
  const brakeLights = new THREE.Group();
  const rlGlowMat = new THREE.MeshBasicMaterial({
    color: 0xff2818,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
  });
  const rlGlow = new THREE.Mesh(new THREE.SphereGeometry(Math.max(0.02, L * 0.028), 8, 6), rlGlowMat);
  rlGlow.position.set(-L * 0.482, L * 0.066, 0);
  brakeLights.add(rlGlow);
  brakeLights.visible = false;
  chassisGroup.add(brakeLights);
  const boostMesh = addBoostMesh(chassisGroup, -L * 0.49, L * 0.068, L, W);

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

  // Wheel tether cables (one per corner, shown when wheel is detached & tethered)
  const tetherGeo = new THREE.CylinderGeometry(L * 0.004, L * 0.004, 1, 6);
  const tetherMat = new THREE.MeshStandardMaterial({ color: 0x16161a, roughness: 0.75, metalness: 0.2 });
  const tetherCables = Array.from({ length: 4 }, () => {
    const m = new THREE.Mesh(tetherGeo, tetherMat);
    m.visible = false;
    group.add(m);
    return m;
  });

  // Body wear-and-tear scuff/carbon/soot overlays (driven by damage, frontAeroLoss, cornerDmg, fire)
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
    nose: new THREE.Mesh(new THREE.BoxGeometry(L * 0.14, L * 0.022, W * 0.085), noseWearMat),
    sideL: new THREE.Mesh(new THREE.BoxGeometry(L * 0.22, L * 0.036, W * 0.030), sideWearMat),
    sideR: new THREE.Mesh(new THREE.BoxGeometry(L * 0.22, L * 0.036, W * 0.030), sideWearMat),
    soot: new THREE.Mesh(new THREE.BoxGeometry(L * 0.26, L * 0.032, W * 0.145), sootWearMat),
  };
  wearPatches.nose.position.set(L * 0.43, L * 0.050, 0);
  wearPatches.nose.rotation.z = -0.24;
  wearPatches.sideL.position.set(-L * 0.01, L * 0.088, W * 0.295);
  wearPatches.sideR.position.set(-L * 0.01, L * 0.088, -W * 0.295);
  wearPatches.soot.position.set(-L * 0.24, L * 0.118, 0);
  for (const p of Object.values(wearPatches)) {
    p.visible = false;
    chassisGroup.add(p);
  }

  let drsAngle = 0;
  let rainFlashPhase = 0;
  let tetherPhase = 0;
  const _inTopF = new THREE.Vector3();
  const _inTopR = new THREE.Vector3();
  const _inBotF = new THREE.Vector3();
  const _inBotR = new THREE.Vector3();
  const _inPush = new THREE.Vector3();
  const _inTie = new THREE.Vector3();
  const _hubPos = new THREE.Vector3();

  function updateRig(state, dt = 0.016, scale = 1, carLMeters = 4.8) {
    const steer = state?.steer || 0;
    const steerRad = -steer * 0.42;
    const v = state?.v || 0;
    const wheelLock = state?.wheelLock;
    const wheelSpin = state?.wheelSpin;
    const cornerDmg = state?.cornerDmg;

    // Visual-only sprung chassis roll/pitch/heave + kerb/grass corner jolts
    chassisRig.update(state, dt, scale);

    // 0. Center rear rain/brake light
    if (state?.braking !== undefined) brakeLights.visible = !!state.braking;
    const isBraking = !!(state?.braking || brakeLights.visible);
    if (refs.rainLightMesh?.material) {
      if (isBraking) {
        rainFlashPhase = (rainFlashPhase + dt * 24) % (Math.PI * 2);
        refs.rainLightMesh.material.emissiveIntensity = 2.6 + 1.8 * (0.5 + 0.5 * Math.sin(rainFlashPhase));
      } else {
        refs.rainLightMesh.material.emissiveIntensity = 1.1;
      }
    }

    // 1. Steering wheel & front uprights
    if (refs.steeringWheelPivot) {
      refs.steeringWheelPivot.rotation.x = steer * 1.15;
    }
    for (let i = 0; i < refs.frontWheels.length; i++) {
      refs.frontWheels[i].rotation.y = steerRad;
    }

    // 2. Wheel spin, lockups, suspension heave, articulated wishbones & tethered axle breaks
    tetherPhase = (tetherPhase + dt * (2.5 + Math.min(18, Math.abs(v) * 0.35))) % (Math.PI * 2);
    for (let i = 0; i < refs.wheels.length; i++) {
      const wa = refs.wheels[i];
      const det = !!(cornerDmg && cornerDmg[i]?.detached);
      const tethered = det && cornerDmg[i]?.tethered !== false;
      const links = refs.cornerLinks?.[i];
      const tether = tetherCables[i];

      if (det && tethered) {
        wa.uprightGroup.visible = true;
        const side = (i % 2 === 0) ? 1 : -1;
        const wob = Math.sin(tetherPhase + i * 1.7);
        const dragBack = -L * (0.04 + 0.015 * Math.sin(tetherPhase * 0.7 + i));
        wa.uprightGroup.position.set(dragBack, -wa.r * 0.20 + wob * wa.r * 0.04, side * wa.r * 0.14);
        wa.uprightGroup.rotation.set(0.32 * side + wob * 0.12, 0.22 * side, -0.42 * side + wob * 0.08);
        if (tether && links?.cfg) {
          const c = links.cfg;
          _hubPos.set(c.outX + dragBack, wa.baseY - wa.r * 0.20, c.outZ + side * wa.r * 0.14);
          aimStrut(tether, chassisRig.transformPoint(c.inTopF, _inTopF), _hubPos);
        }
      } else {
        wa.uprightGroup.visible = !det;
        wa.uprightGroup.position.x = 0;
        wa.uprightGroup.position.z = 0;
        wa.uprightGroup.rotation.x = 0;
        wa.uprightGroup.rotation.z = 0;
        if (tether) tether.visible = false;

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
        }

        // Keep each wheel planted on its track/kerb height (individual wheel vertical travel)
        wa.uprightGroup.position.y = computeWheelVisualY(wa, i, state, scale);
        // Stage 1: crooked camber/toe. Stage 2: collapsed, locked wheel with snapped upper arms.
        const cdI = cornerDmg ? cornerDmg[i] : null;
        const sideI = (i % 2 === 0) ? 1 : -1;
        if (cdI && !det && ((cdI.stage || 0) >= 1 || (cdI.D || 0) >= 0.18)) {
          const collapsedI = (cdI.stage || 0) >= 2 || cdI.collapsed;
          if (collapsedI) {
            wa.uprightGroup.position.y = wa.r * 0.32;
            wa.uprightGroup.position.z = -sideI * wa.r * 0.18;
            wa.uprightGroup.rotation.x = sideI * (cdI.camber || 0.44);
            if (i >= 2) wa.uprightGroup.rotation.y = (cdI.toe || 0.15) * 2.4;
          } else {
            wa.uprightGroup.rotation.x = sideI * Math.max(0.08, Math.min(0.25, cdI.camber || (cdI.D || 0) * 0.3));
            if (i >= 2) wa.uprightGroup.rotation.y = cdI.toe || 0;
          }
        } else if (i >= 2) {
          wa.uprightGroup.rotation.y = 0;
        }
      }

      // Articulate wishbones, pushrod & steering tie-rod to upright
      if (links) {
        const hideLinks = det;
        const stage2 = !!(cornerDmg && cornerDmg[i] && ((cornerDmg[i].stage || 0) >= 2 || cornerDmg[i].collapsed));
        const c = links.cfg;
        const uy = wa.baseY + wa.uprightGroup.position.y;
        const steerLocal = c.isFront ? steerRad : 0;
        const cosS = Math.cos(steerLocal), sinS = Math.sin(steerLocal);
        // Upright inner face offset rotated by steering on front
        const tieLocalX = L * 0.032;
        links.outTop.set(c.outX, uy + c.r * 0.34, c.outZ);
        links.outBot.set(c.outX, uy - c.r * 0.34, c.outZ);
        links.outTie.set(c.outX + tieLocalX * cosS, uy - c.r * 0.08, c.outZ - tieLocalX * sinS);

        if (hideLinks) {
          links.topF.visible = false;
          links.topR.visible = false;
          links.botF.visible = false;
          links.botR.visible = false;
          links.push.visible = false;
          if (links.tie) links.tie.visible = false;
        } else {
          aimStrut(links.topF, chassisRig.transformPoint(c.inTopF, _inTopF), links.outTop);
          aimStrut(links.topR, chassisRig.transformPoint(c.inTopR, _inTopR), links.outTop);
          if (stage2) { links.topF.visible = false; links.topR.visible = false; } else { links.topF.visible = true; links.topR.visible = true; }
          aimStrut(links.botF, chassisRig.transformPoint(c.inBotF, _inBotF), links.outBot);
          aimStrut(links.botR, chassisRig.transformPoint(c.inBotR, _inBotR), links.outBot);
          aimStrut(links.push, chassisRig.transformPoint(c.inPush, _inPush), links.outBot);
          if (links.tie) aimStrut(links.tie, chassisRig.transformPoint(c.inTie, _inTie), links.outTie);
        }
      }
    }
    if (refs.strutInst && refs.strutObjs) {
      for (let si = 0; si < refs.strutObjs.length; si++) {
        const so = refs.strutObjs[si];
        if (so.visible) {
          so.updateMatrix();
          refs.strutInst.setMatrixAt(si, so.matrix);
        } else {
          refs.strutInst.setMatrixAt(si, zeroStrutMat);
        }
      }
      refs.strutInst.instanceMatrix.needsUpdate = true;
    }

    // 3. DRS / Active Aero rear flap
    if (refs.drsFlapPivot) {
      const targetDrs = state?.drsOpen ? -0.48 : 0;
      const alpha = 1 - Math.exp(-14 * dt);
      drsAngle += (targetDrs - drsAngle) * alpha;
      refs.drsFlapPivot.rotation.z = drsAngle;
    }

    // 4. Visual front & rear wing damage + slot deformation/stubs + body wear-and-tear
    const frontLoss = state?.frontAeroLoss || 0;
    const rearLoss = state?.rearAeroLoss || 0;
    const totalDmg = state?.damage || 0;
    const fire = state?.fire || 0;
    applySlotDamageVisuals(slots, state?.slotDmg, kind, L, W, state);
    if (!state?.slotDmg?.rearWing) {
      slots.rearWing.visible = !(rearLoss > 0.35 || totalDmg > 0.78);
    }

    if (refs.frontWingPivot && !state?.slotDmg?.frontWing) {
      const f0 = refs.frontFlaps[0];
      const f1 = refs.frontFlaps[1];
      const ep0 = refs.frontEndplates[0];
      const ep1 = refs.frontEndplates[1];
      if (frontLoss <= 0.05) {
        refs.frontWingPivot.visible = true;
        refs.frontWingPivot.position.y = L * 0.025;
        refs.frontWingPivot.rotation.set(0, 0, 0);
        if (refs.frontMainplane) refs.frontMainplane.visible = true;
        if (f0) { f0.visible = true; f0.rotation.set(0, 0, 0); }
        if (f1) { f1.visible = true; f1.rotation.set(0, 0, 0); }
        if (ep0) ep0.visible = true;
        if (ep1) ep1.visible = true;
        if (refs.brokenWingStub) refs.brokenWingStub.visible = false;
      } else if (frontLoss <= 0.16) {
        refs.frontWingPivot.visible = true;
        refs.frontWingPivot.position.y = L * 0.021;
        refs.frontWingPivot.rotation.set(0.16, 0.09, -0.14);
        if (refs.frontMainplane) refs.frontMainplane.visible = true;
        if (f0) { f0.visible = true; f0.rotation.set(0.10, 0.06, -0.12); }
        if (f1) f1.visible = false;
        if (ep0) ep0.visible = false;
        if (ep1) ep1.visible = true;
        if (refs.brokenWingStub) refs.brokenWingStub.visible = false;
      } else if (frontLoss <= 0.30) {
        refs.frontWingPivot.visible = true;
        refs.frontWingPivot.position.y = L * 0.015;
        refs.frontWingPivot.rotation.set(0.28, 0.16, -0.24);
        if (refs.frontMainplane) refs.frontMainplane.visible = true;
        if (f0) f0.visible = false;
        if (f1) f1.visible = false;
        if (ep0) ep0.visible = false;
        if (ep1) ep1.visible = false;
        if (refs.brokenWingStub) refs.brokenWingStub.visible = true;
      } else {
        refs.frontWingPivot.visible = false;
        if (refs.brokenWingStub) refs.brokenWingStub.visible = true;
      }
    }

    // Body wear-and-tear: nose scrapes, sidepod scuffs, soot grime, and paint dulling
    const cornerGripLoss = cornerDmg ? Math.max(0, 1 - Math.min(...cornerDmg.map(cd => cd?.grip ?? 1))) : 0;
    const noseWear = Math.min(1, frontLoss * 2.2 + totalDmg * 3.5);
    wearPatches.nose.visible = noseWear > 0.10;
    noseWearMat.opacity = Math.min(0.86, noseWear * 0.9);
    const sideWear = Math.min(1, totalDmg * 5.0 + cornerGripLoss * 1.4);
    wearPatches.sideL.visible = sideWear > 0.14;
    wearPatches.sideR.visible = sideWear > 0.14;
    sideWearMat.opacity = Math.min(0.78, sideWear * 0.85);
    const sootWear = Math.min(1, fire * 1.1 + Math.max(0, totalDmg - 0.06) * 5.5);
    wearPatches.soot.visible = sootWear > 0.10;
    sootWearMat.opacity = Math.min(0.82, sootWear * 0.85);
    const dull = Math.min(1, totalDmg * 4.2 + frontLoss * 0.45 + fire * 0.65);
    const dark = dull * 0.24;
    mat1.color.r = baseColor1.r * (1 - dark) + 0.08 * dark;
    mat1.color.g = baseColor1.g * (1 - dark) + 0.08 * dark;
    mat1.color.b = baseColor1.b * (1 - dark) + 0.09 * dark;
    mat1.roughness = baseRough1 + dull * 0.42;
  }

  // Initial pose so suspension struts are immediately aimed even before first frame
  updateRig({ steer: 0, v: 0 }, 0.016, 1, CAR[kind]?.lm || 4.8);

  return {
    group,
    chassisPivot,
    chassisGroup,
    mat1,
    mat2,
    brakeLights,
    boostMesh,
    frontWheels: refs.frontWheels,
    wheels: refs.wheels.map(w => w.uprightGroup),
    slots,
    wearPatches,
    camAnchors,
    setPart,
    setNumber,
    updateRig,
  };
}

