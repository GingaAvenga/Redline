import * as THREE from 'three';
import { CAR } from './data.js';

function makeStdMat(color, roughness = 0.55, metalness = 0.15) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

function setShadow(obj) {
  obj.castShadow = true;
  obj.receiveShadow = true;
  return obj;
}

function addBox(group, w, h, d, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const m = setShadow(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat));
  m.position.set(x, y, z);
  if (rx || ry || rz) m.rotation.set(rx, ry, rz);
  group.add(m);
  return m;
}

function addCyl(group, rt, rb, h, seg, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const m = setShadow(new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat));
  m.position.set(x, y, z);
  if (rx || ry || rz) m.rotation.set(rx, ry, rz);
  group.add(m);
  return m;
}

function addWheels(group, xF, xR, zOff, r, w, matTire, matRim) {
  const pts = [
    [xF, r, -zOff],
    [xF, r, zOff],
    [xR, r, -zOff],
    [xR, r, zOff],
  ];
  for (const [x, y, z] of pts) {
    addCyl(group, r, r, w, 12, matTire, x, y, z, Math.PI / 2, 0, 0);
    addCyl(group, r * 0.56, r * 0.56, w + 0.01, 10, matRim, x, y, z, Math.PI / 2, 0, 0);
  }
}

function addBrakeLights(group, xRear, y, zOff, L) {
  const blGroup = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    color: 0xff1111,
    emissive: 0xff0000,
    emissiveIntensity: 2.2,
    roughness: 0.3,
  });
  const s = Math.max(0.03, L * 0.045);
  for (const sgn of [-1, 1]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(s * 0.6, s * 0.7, s * 1.4), mat);
    m.position.set(xRear, y, sgn * zOff);
    blGroup.add(m);
  }
  blGroup.visible = false;
  group.add(blGroup);
  return blGroup;
}

function addBoostMesh(group, xRear, y, L, W) {
  const geo = new THREE.ConeGeometry(W * 0.14, L * 0.65, 8);
  geo.rotateZ(Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.78,
  });
  const m = new THREE.Mesh(geo, mat);
  m.position.set(xRear - L * 0.34, y, 0);
  m.visible = false;
  group.add(m);
  return m;
}

export function buildCarMesh(kind, L, c1, c2) {
  const spec = CAR[kind] || {};
  const W = L * (spec.w || 0.45);
  const group = new THREE.Group();

  const mat1 = makeStdMat(c1, 0.38, 0.15);
  const mat2 = makeStdMat(c2, 0.38, 0.15);
  const matDark = makeStdMat(0x181c24, 0.62, 0.15);
  const matTire = makeStdMat(0x151518, 0.85, 0.05);
  const matRim = makeStdMat(0xcbd5e1, 0.45, 0.55);
  const matGlass = makeStdMat(0x0f172a, 0.12, 0.4);

  const rWheel = kind === 'kart' ? L * 0.11 : L * 0.135;
  const wWheel = kind === 'kart' ? W * 0.18 : W * 0.16;

  if (kind === 'kart') {
    addWheels(group, L * 0.32, -L * 0.32, W * 0.44, rWheel, wWheel, matTire, matRim);
    addBox(group, L * 0.82, L * 0.05, W * 0.42, matDark, 0, rWheel * 0.7, 0);
    addBox(group, L * 0.46, L * 0.09, W * 0.22, mat1, L * 0.18, rWheel * 1.15, 0);
    addBox(group, L * 0.34, L * 0.08, W * 0.68, mat1, 0, rWheel * 1.1, 0);
    addBox(group, L * 0.22, L * 0.08, W * 0.48, mat2, L * 0.38, rWheel * 1.05, 0);
    addBox(group, L * 0.16, L * 0.11, W * 0.24, matDark, -L * 0.28, rWheel * 1.4, 0);
    addCyl(group, L * 0.07, L * 0.07, L * 0.12, 10, mat2, -L * 0.04, rWheel * 2.1, 0);
  } else if (kind === 'formula' || kind === 'gp' || kind === 'indy') {
    const isGP = kind === 'gp';
    const isIndy = kind === 'indy';
    addWheels(group, L * 0.33, -L * 0.33, W * 0.44, rWheel, wWheel, matTire, matRim);
    // Monocoque & nose
    addBox(group, L * 0.78, L * 0.11, W * 0.28, mat1, L * 0.04, rWheel * 1.05, 0);
    addBox(group, L * 0.24, L * 0.07, W * 0.16, mat2, L * 0.38, rWheel * 0.9, 0);
    // Sidepods
    addBox(group, L * 0.38, L * 0.11, W * (isGP ? 0.56 : 0.48), mat1, -L * 0.04, rWheel * 1.05, 0);
    addBox(group, L * 0.22, L * 0.04, W * 0.52, mat2, -L * 0.04, rWheel * 1.38, 0);
    // Front wing
    addBox(group, L * 0.12, L * 0.03, W * (isGP ? 0.96 : 0.88), mat2, L * 0.46, rWheel * 0.55, 0);
    // Rear wing
    addBox(group, L * 0.11, L * 0.03, W * (isGP ? 0.78 : 0.72), mat2, -L * 0.44, rWheel * 2.15, 0);
    addBox(group, L * 0.08, L * 0.16, W * 0.06, matDark, -L * 0.43, rWheel * 1.55, -W * 0.32);
    addBox(group, L * 0.08, L * 0.16, W * 0.06, matDark, -L * 0.43, rWheel * 1.55, W * 0.32);
    // Cockpit & roll hoop / shark fin
    addCyl(group, L * 0.06, L * 0.06, L * 0.1, 10, mat2, -L * 0.02, rWheel * 1.75, 0);
    addBox(group, L * (isGP ? 0.26 : 0.16), L * 0.12, W * 0.08, mat1, -L * 0.2, rWheel * 1.7, 0);
    if (isIndy) {
      addBox(group, L * 0.18, L * 0.07, W * 0.22, matGlass, L * 0.05, rWheel * 1.65, 0);
    }
  } else if (kind === 'proto' || kind === 'hyper') {
    const isHyper = kind === 'hyper';
    addWheels(group, L * 0.32, -L * 0.32, W * 0.4, rWheel, wWheel * 0.9, matTire, matRim);
    // Low sculpted body
    addBox(group, L * 0.92, L * 0.11, W * 0.94, mat1, 0, rWheel * 0.95, 0);
    // Wheel arch pods
    addBox(group, L * 0.24, L * 0.07, W * 0.26, mat2, L * 0.28, rWheel * 1.45, -W * 0.34);
    addBox(group, L * 0.24, L * 0.07, W * 0.26, mat2, L * 0.28, rWheel * 1.45, W * 0.34);
    // Teardrop canopy
    addBox(group, L * 0.42, L * 0.13, W * 0.44, matGlass, -L * 0.02, rWheel * 1.65, 0);
    // Shark fin + rear wing
    addBox(group, L * 0.32, L * 0.13, W * 0.05, mat2, -L * 0.28, rWheel * 1.75, 0);
    addBox(group, L * 0.12, L * 0.03, W * (isHyper ? 0.92 : 0.86), mat2, -L * 0.44, rWheel * 2.05, 0);
    addBox(group, L * 0.08, L * 0.15, W * 0.05, matDark, -L * 0.43, rWheel * 1.55, -W * 0.36);
    addBox(group, L * 0.08, L * 0.15, W * 0.05, matDark, -L * 0.43, rWheel * 1.55, W * 0.36);
  } else if (kind === 'truck') {
    addWheels(group, L * 0.31, -L * 0.31, W * 0.42, rWheel, wWheel * 0.9, matTire, matRim);
    // Lower chassis
    addBox(group, L * 0.94, L * 0.13, W * 0.92, mat1, 0, rWheel * 1.05, 0);
    // Cab
    addBox(group, L * 0.36, L * 0.15, W * 0.78, mat1, L * 0.08, rWheel * 1.95, 0);
    addBox(group, L * 0.28, L * 0.12, W * 0.74, matGlass, L * 0.11, rWheel * 1.98, 0);
    // Bed cover & tailgate spoiler
    addBox(group, L * 0.36, L * 0.03, W * 0.84, mat2, -L * 0.28, rWheel * 1.55, 0);
    addBox(group, L * 0.06, L * 0.08, W * 0.88, mat2, -L * 0.45, rWheel * 1.75, 0);
  } else {
    // gt & stock
    const isGT = kind === 'gt';
    addWheels(group, L * 0.31, -L * 0.31, W * 0.42, rWheel, wWheel * 0.9, matTire, matRim);
    addBox(group, L * 0.94, L * 0.13, W * 0.92, mat1, 0, rWheel * 1.0, 0);
    addBox(group, L * 0.44, L * 0.12, W * 0.74, matGlass, -L * 0.03, rWheel * 1.82, 0);
    addBox(group, L * 0.22, L * 0.04, W * 0.72, mat2, -L * 0.04, rWheel * 2.18, 0);
    if (isGT) {
      addBox(group, L * 0.1, L * 0.03, W * 0.88, mat2, -L * 0.44, rWheel * 1.95, 0);
      addBox(group, L * 0.06, L * 0.13, W * 0.05, matDark, -L * 0.43, rWheel * 1.55, -W * 0.32);
      addBox(group, L * 0.06, L * 0.13, W * 0.05, matDark, -L * 0.43, rWheel * 1.55, W * 0.32);
    } else {
      addBox(group, L * 0.06, L * 0.07, W * 0.86, mat2, -L * 0.45, rWheel * 1.62, 0);
    }
  }

  const brakeLights = addBrakeLights(group, -L * 0.47, rWheel * 1.15, W * 0.3, L);
  const boostMesh = addBoostMesh(group, -L * 0.48, rWheel * 0.95, L, W);

  if (kind === 'gt' || kind === 'proto' || kind === 'hyper' || kind === 'stock' || kind === 'truck') {
    const hlMat = new THREE.MeshStandardMaterial({
      color: 0xfff3d6,
      emissive: 0xffdf9e,
      emissiveIntensity: 1.4,
      roughness: 0.2,
    });
    for (const sgn of [-1, 1]) {
      addBox(group, L * 0.04, L * 0.04, W * 0.14, hlMat, L * 0.46, rWheel * 1.05, sgn * W * 0.3);
    }
  }

  return { group, mat1, mat2, brakeLights, boostMesh };
}

export function buildSafetyCarMesh(L) {
  const { group } = buildCarMesh('gt', L, 0xe8ecf0, 0x1e293b);
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xff9500,
    emissive: 0xff8000,
    emissiveIntensity: 2.0,
    roughness: 0.35,
  });
  const W = L * ((CAR.gt && CAR.gt.w) || 0.47);
  const beacon = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.09, L * 0.06, W * 0.48), beaconMat));
  beacon.position.set(-L * 0.04, L * 0.135 * 2.35, 0);
  group.add(beacon);
  return { group, beacon };
}

export function buildTruckMesh(L) {
  const W = L * ((CAR.truck && CAR.truck.w) || 0.47);
  const group = new THREE.Group();
  const matCab = makeStdMat(0xf59e0b, 0.5, 0.2);
  const matBed = makeStdMat(0x1f2937, 0.6, 0.25);
  const matBoom = makeStdMat(0x94a3b8, 0.45, 0.5);
  const matTire = makeStdMat(0x151518, 0.65, 0.05);
  const matRim = makeStdMat(0xcbd5e1, 0.45, 0.55);
  const matGlass = makeStdMat(0x0f172a, 0.45, 0.4);

  const rWheel = L * 0.14;
  addWheels(group, L * 0.32, -L * 0.3, W * 0.43, rWheel, W * 0.16, matTire, matRim);
  // Cab
  addBox(group, L * 0.36, L * 0.22, W * 0.86, matCab, L * 0.24, rWheel * 1.5, 0);
  addBox(group, L * 0.2, L * 0.11, W * 0.78, matGlass, L * 0.28, rWheel * 1.9, 0);
  // Flatbed
  addBox(group, L * 0.58, L * 0.08, W * 0.92, matBed, -L * 0.22, rWheel * 1.15, 0);
  addBox(group, L * 0.14, L * 0.1, W * 0.18, matBoom, -L * 0.38, rWheel * 1.45, 0);

  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xff9500,
    emissive: 0xff8000,
    emissiveIntensity: 2.2,
    roughness: 0.35,
  });
  const beacon = setShadow(new THREE.Mesh(new THREE.BoxGeometry(L * 0.08, L * 0.06, W * 0.42), beaconMat));
  beacon.position.set(L * 0.22, rWheel * 2.45, 0);
  group.add(beacon);
  return { group, beacon };
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createGroundTexture(isStreet) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d');
  if (isStreet) {
    ctx.fillStyle = '#2b303a';
    ctx.fillRect(0, 0, 512, 512);
    ctx.strokeStyle = '#363d4a';
    ctx.lineWidth = 2;
    for (let i = 0; i <= 512; i += 32) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 512);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(512, i);
      ctx.stroke();
    }
  } else {
    ctx.fillStyle = '#2e4f38';
    ctx.fillRect(0, 0, 512, 512);
    ctx.fillStyle = '#355a40';
    for (let i = -512; i < 1024; i += 64) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i + 32, 0);
      ctx.lineTo(i + 544, 512);
      ctx.lineTo(i + 512, 512);
      ctx.closePath();
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 8);
  return tex;
}

function buildRibbon(ptsLeft, ptsRight, yFn, mat, closed = true) {
  const n = ptsLeft.length;
  const pos = [];
  const idx = [];
  for (let i = 0; i < n; i++) {
    const y = yFn(i);
    pos.push(ptsLeft[i].x, y, ptsLeft[i].z);
    pos.push(ptsRight[i].x, y, ptsRight[i].z);
  }
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = i * 2;
    const b = i * 2 + 1;
    const c = ((i + 1) % n) * 2;
    const d = ((i + 1) % n) * 2 + 1;
    idx.push(a, c, b, b, c, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, mat);
  m.receiveShadow = true;
  return m;
}

export function buildTrackScene(G, T, toWorld, scale) {
  const group = new THREE.Group();
  const N = G.N;
  const hw = G.hw * scale;

  // Detect Suzuka figure-8 overpass center
  let overIdx = -1;
  if (T.id === 'suzuka') {
    let bestD2 = Infinity;
    for (let i = 0; i < N; i++) {
      for (let j = i + Math.floor(N * 0.15); j < N; j++) {
        if (N - (j - i) < Math.floor(N * 0.15)) continue;
        const dx = G.cx[i] - G.cx[j];
        const dy = G.cy[i] - G.cy[j];
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) {
          bestD2 = d2;
          overIdx = i;
        }
      }
    }
  }

  const elevAt = (s) => {
    if (T.id !== 'suzuka' || overIdx < 0) return 0;
    const u = s > 1.5 ? ((s / G.L) % 1 + 1) % 1 : ((s % 1) + 1) % 1;
    const center = overIdx / N;
    let d = Math.abs(u - center);
    if (d > 0.5) d = 1 - d;
    const halfSpan = 0.085;
    if (d >= halfSpan) return 0;
    return 1.6 * (1 + Math.cos((Math.PI * d) / halfSpan));
  };

  // Ground plane
  const groundMat = new THREE.MeshStandardMaterial({
    map: createGroundTexture(T.type === 'street'),
    roughness: 0.9,
    metalness: 0.05,
  });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.02;
  ground.receiveShadow = true;
  group.add(ground);

  const leftPts = [];
  const rightPts = [];
  const centerPts = [];
  const lineL = [];
  const lineR = [];
  const edgeL1 = [];
  const edgeL2 = [];
  const edgeR1 = [];
  const edgeR2 = [];

  for (let i = 0; i < N; i++) {
    const cx = G.cx[i];
    const cy = G.cy[i];
    const nx = G.nx[i];
    const ny = G.ny[i];
    const wC = toWorld(cx, cy);
    centerPts.push(wC);

    const pL = toWorld(cx - nx * G.hw, cy - ny * G.hw);
    const pR = toWorld(cx + nx * G.hw, cy + ny * G.hw);
    leftPts.push(pL);
    rightPts.push(pR);

    const ld = G.line[i] || 0;
    lineL.push(toWorld(cx + nx * (ld - G.hw * 0.06), cy + ny * (ld - G.hw * 0.06)));
    lineR.push(toWorld(cx + nx * (ld + G.hw * 0.06), cy + ny * (ld + G.hw * 0.06)));

    const ew = G.hw * 0.06;
    edgeL1.push(pL);
    edgeL2.push(toWorld(cx - nx * (G.hw - ew), cy - ny * (G.hw - ew)));
    edgeR1.push(toWorld(cx + nx * (G.hw - ew), cy + ny * (G.hw - ew)));
    edgeR2.push(pR);
  }

  const yTrack = (i) => 0.08 + elevAt(i / N);
  const yLine = (i) => 0.1 + elevAt(i / N);
  const yEdge = (i) => 0.105 + elevAt(i / N);

  const asphaltMat = new THREE.MeshStandardMaterial({ color: 0x343840, roughness: 0.85, side: THREE.DoubleSide });
  group.add(buildRibbon(leftPts, rightPts, yTrack, asphaltMat, true));

  const racingLineMat = new THREE.MeshBasicMaterial({ color: 0x454b57, transparent: true, opacity: 0.45, side: THREE.DoubleSide });
  group.add(buildRibbon(lineL, lineR, yLine, racingLineMat, true));

  const whiteMat = new THREE.MeshBasicMaterial({ color: 0xf4f1e8, side: THREE.DoubleSide });
  group.add(buildRibbon(edgeL1, edgeL2, yEdge, whiteMat, true));
  group.add(buildRibbon(edgeR1, edgeR2, yEdge, whiteMat, true));

  // Suzuka bridge support piers
  if (T.id === 'suzuka' && overIdx >= 0) {
    const pierMat = makeStdMat(0x64748b, 0.7, 0.1);
    for (const off of [-Math.floor(N * 0.045), Math.floor(N * 0.045)]) {
      const idx = (overIdx + off + N) % N;
      const el = elevAt(idx / N);
      if (el > 0.4) {
        const p = centerPts[idx];
        const pier = setShadow(new THREE.Mesh(new THREE.BoxGeometry(hw * 0.5, el, hw * 0.5), pierMat));
        pier.position.set(p.x, el / 2, p.z);
        group.add(pier);
      }
    }
  }

  // Start/finish checkered strip & 3D gantry
  const sf0 = toWorld(G.cx[0], G.cy[0]);
  const sf1 = toWorld(G.cx[1], G.cy[1]);
  const sfAng = Math.atan2(sf1.z - sf0.z, sf1.x - sf0.x);
  const sfMat = makeStdMat(0xf8fafc, 0.6, 0.1);
  const sfStrip = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.02, hw * 1.95), sfMat);
  sfStrip.position.set(sf0.x, 0.11 + elevAt(0), sf0.z);
  sfStrip.rotation.y = -sfAng;
  group.add(sfStrip);

  const gantryGroup = new THREE.Group();
  const gMat = makeStdMat(0x334155, 0.5, 0.4);
  const gBar = setShadow(new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.45, hw * 2.5), gMat));
  gBar.position.set(0, 3.6, 0);
  gantryGroup.add(gBar);
  for (const sgn of [-1, 1]) {
    const post = setShadow(new THREE.Mesh(new THREE.BoxGeometry(0.45, 3.6, 0.45), gMat));
    post.position.set(0, 1.8, sgn * hw * 1.2);
    gantryGroup.add(post);
  }
  gantryGroup.position.set(sf0.x, elevAt(0), sf0.z);
  gantryGroup.rotation.y = -sfAng;
  group.add(gantryGroup);

  // Pit lane & pit garage
  const pitD = G.pitSide * G.hw * 2.2;
  const pitL = [];
  const pitR = [];
  const pitCenters = [];
  for (let j = -14; j <= 14; j++) {
    const idx = ((j % N) + N) % N;
    const cx = G.cx[idx];
    const cy = G.cy[idx];
    const nx = G.nx[idx];
    const ny = G.ny[idx];
    pitCenters.push(toWorld(cx + nx * pitD, cy + ny * pitD));
    pitL.push(toWorld(cx + nx * (pitD - G.hw * 0.45), cy + ny * (pitD - G.hw * 0.45)));
    pitR.push(toWorld(cx + nx * (pitD + G.hw * 0.45), cy + ny * (pitD + G.hw * 0.45)));
  }
  group.add(buildRibbon(pitL, pitR, () => 0.075, asphaltMat, false));

  const garPos = toWorld(G.cx[0] + G.nx[0] * G.pitSide * G.hw * 3.6, G.cy[0] + G.ny[0] * G.pitSide * G.hw * 3.6);
  const garMat = makeStdMat(0x475569, 0.65, 0.2);
  const garage = setShadow(new THREE.Mesh(new THREE.BoxGeometry(hw * 3.2, 2.2, hw * 1.1), garMat));
  garage.position.set(garPos.x, 1.1, garPos.z);
  garage.rotation.y = -sfAng;
  group.add(garage);

  const bayGlowMat = new THREE.MeshStandardMaterial({
    color: 0xffe0a3,
    emissive: 0xffe0a3,
    emissiveIntensity: 1.3,
    roughness: 0.4,
  });
  const bayStrip = new THREE.Mesh(new THREE.BoxGeometry(hw * 2.8, 0.35, 0.15), bayGlowMat);
  bayStrip.position.set(garPos.x, 0.55, garPos.z);
  bayStrip.rotation.y = -sfAng;
  group.add(bayStrip);

  // Raised 3D kerbs (non-oval, G.cn[i] >= 0.62)
  if (T.type !== 'oval') {
    const kerbRed = makeStdMat(0xe84538, 0.6, 0.1);
    const kerbWhite = makeStdMat(0xf7f4ec, 0.6, 0.1);
    for (let i = 0; i < N; i += 2) {
      if ((G.cn[i] || 0) >= 0.62) {
        const y = 0.12 + elevAt(i / N);
        const kMat = (i / 2) % 2 === 0 ? kerbRed : kerbWhite;
        for (const sgn of [-1, 1]) {
          const kp = toWorld(G.cx[i] + sgn * G.nx[i] * (G.hw * 1.04), G.cy[i] + sgn * G.ny[i] * (G.hw * 1.04));
          const kMesh = setShadow(new THREE.Mesh(new THREE.BoxGeometry(hw * 0.25, 0.1, hw * 0.18), kMat));
          kMesh.position.set(kp.x, y, kp.z);
          group.add(kMesh);
        }
      }
    }
  }

  // 3D walls / barriers
  const wallMat = makeStdMat(0x94a3b8, 0.75, 0.1);
  for (let i = 0; i < N; i += 3) {
    const y = 0.45 + elevAt(i / N);
    const next = (i + 3) % N;
    const p0 = centerPts[i];
    const p1 = centerPts[next];
    const segLen = Math.hypot(p1.x - p0.x, p1.z - p0.z) * 1.05;
    const ang = Math.atan2(p1.z - p0.z, p1.x - p0.x);

    const placeWall = (sgn) => {
      const wp = toWorld(G.cx[i] + sgn * G.nx[i] * (G.hw * 1.22), G.cy[i] + sgn * G.ny[i] * (G.hw * 1.22));
      const wMesh = setShadow(new THREE.Mesh(new THREE.BoxGeometry(segLen, 0.9, 0.25), wallMat));
      wMesh.position.set(wp.x, y, wp.z);
      wMesh.rotation.y = -ang;
      group.add(wMesh);
    };

    if (T.type === 'oval') {
      placeWall(-G.pitSide);
    } else if (T.type === 'street') {
      placeWall(-1);
      placeWall(1);
    } else if ((G.cn[i] || 0) >= 0.55) {
      placeWall(1);
    }
  }

  // Trackside scenery (InstancedMesh)
  const rng = mulberry32(hashStr(T.id || 'track'));
  const isClear = (wx, wz, minD) => {
    for (let i = 0; i < N; i += 2) {
      const dx = wx - centerPts[i].x;
      const dz = wz - centerPts[i].z;
      if (dx * dx + dz * dz < minD * minD) return false;
    }
    for (let i = 0; i < pitCenters.length; i += 2) {
      const dx = wx - pitCenters[i].x;
      const dz = wz - pitCenters[i].z;
      if (dx * dx + dz * dz < minD * minD) return false;
    }
    return true;
  };

  if (T.type === 'street') {
    const bCount = 48;
    const bGeo = new THREE.BoxGeometry(1, 1, 1);
    const bMat = makeStdMat(0x334155, 0.7, 0.2);
    const bMesh = new THREE.InstancedMesh(bGeo, bMat, bCount);
    bMesh.castShadow = true;
    bMesh.receiveShadow = true;
    const winMat = new THREE.MeshStandardMaterial({
      color: 0xffdf9e,
      emissive: 0xffdf9e,
      emissiveIntensity: 1.2,
      roughness: 0.4,
    });
    const winMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1.03, 0.18, 1.03), winMat, bCount);
    const dummy = new THREE.Object3D();
    let placed = 0;
    for (let t = 0; t < 400 && placed < bCount; t++) {
      const wx = (rng() - 0.5) * 180;
      const wz = (rng() - 0.5) * 180;
      if (!isClear(wx, wz, hw * 2.2 + 4)) continue;
      const h = 4 + rng() * 14;
      const sx = 4 + rng() * 5;
      const sz = 4 + rng() * 5;
      const ry = rng() * Math.PI;
      dummy.position.set(wx, h / 2, wz);
      dummy.scale.set(sx, h, sz);
      dummy.rotation.y = ry;
      dummy.updateMatrix();
      bMesh.setMatrixAt(placed, dummy.matrix);

      dummy.position.set(wx, h * 0.65, wz);
      dummy.scale.set(sx, 1, sz);
      dummy.updateMatrix();
      winMesh.setMatrixAt(placed, dummy.matrix);
      placed++;
    }
    bMesh.count = placed;
    winMesh.count = placed;
    group.add(bMesh);
    group.add(winMesh);
  } else {
    const tCount = 70;
    const tGeo = new THREE.ConeGeometry(1.4, 4.2, 6);
    const tMat = makeStdMat(0xffffff, 0.85, 0.05);
    const tMesh = new THREE.InstancedMesh(tGeo, tMat, tCount);
    tMesh.castShadow = true;
    tMesh.receiveShadow = true;
    const shades = [
      new THREE.Color(0x2d5a3c),
      new THREE.Color(0x3a6b48),
      new THREE.Color(0x4b7744),
      new THREE.Color(0x264b34),
    ];
    const dummy = new THREE.Object3D();
    let placed = 0;
    for (let t = 0; t < 500 && placed < tCount; t++) {
      const wx = (rng() - 0.5) * 190;
      const wz = (rng() - 0.5) * 190;
      if (!isClear(wx, wz, hw * 2.0 + 3.5)) continue;
      const s = 0.8 + rng() * 0.9;
      dummy.position.set(wx, 2.1 * s, wz);
      dummy.scale.set(s, s, s);
      dummy.rotation.y = rng() * Math.PI * 2;
      dummy.updateMatrix();
      tMesh.setMatrixAt(placed, dummy.matrix);
      tMesh.setColorAt(placed, shades[placed % shades.length]);
      placed++;
    }
    tMesh.count = placed;
    if (tMesh.instanceColor) tMesh.instanceColor.needsUpdate = true;
    group.add(tMesh);

    // Grandstands with tiered seating and awning roof
    const gsPos = toWorld(G.cx[0] - G.nx[0] * G.pitSide * G.hw * 3.8, G.cy[0] - G.ny[0] * G.pitSide * G.hw * 3.8);
    const gsMat = makeStdMat(0x64748b, 0.7, 0.15);
    const roofMat = makeStdMat(0xf4f1e8, 0.6, 0.1);
    const gsGroup = new THREE.Group();
    gsGroup.add(setShadow(new THREE.Mesh(new THREE.BoxGeometry(hw * 3.0, 1.2, hw * 0.9), gsMat)));
    const roof = setShadow(new THREE.Mesh(new THREE.BoxGeometry(hw * 3.1, 0.18, hw * 1.1), roofMat));
    roof.position.y = 1.6;
    gsGroup.add(roof);
    gsGroup.position.set(gsPos.x, 0.6, gsPos.z);
    gsGroup.rotation.y = -sfAng;
    group.add(gsGroup);
  }

  return { group, elevAt };
}
