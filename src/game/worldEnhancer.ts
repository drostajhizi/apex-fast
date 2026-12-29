import * as THREE from 'three';
import { TrackId } from './types';

export interface WorldSampleLike {
  pos: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  curvature: number;
}

export interface WorldSpectacleHandle {
  group: THREE.Group;
  update: (dt: number, elapsed: number) => void;
  dispose: () => void;
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Adds living Disney Speedstorm spectacle to every circuit:
 * - Floating sky islands with inverted crystal bases & glowing rings
 * - Giant animated Ferris wheel with colorful gondolas
 * - Circling festival blimp with glowing side fins
 * - Trackside grandstands with cheering bobbing crowds
 * - Glowing corner-telegraph chevron signs along sharp bends
 * - Floating crystal spires, speed tunnel arches & rising sky lanterns
 */
export function buildWorldSpectacle(
  trackId: TrackId,
  samples: WorldSampleLike[],
  roadWidth: number,
  centerX: number,
  centerZ: number,
  openWorld = false,
): WorldSpectacleHandle {
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];
  const rand = seededRand(
    trackId === 'alpine' ? 7711 : trackId === 'coastal' ? 8822 : trackId === 'canyon' ? 9933 : 4455
  );
  const halfW = roadWidth * 0.5;
  const SAMPLES = samples.length;

  // Palette per biome
  const accentHex =
    trackId === 'midnight' ? '#ff4dd2' :
    trackId === 'canyon' ? '#ffd000' :
    trackId === 'coastal' ? '#00f5d4' : '#38bdf8';
  const secondaryHex =
    trackId === 'midnight' ? '#00e5ff' :
    trackId === 'canyon' ? '#ff52a8' :
    trackId === 'coastal' ? '#ff6b6b' : '#fde047';
  const grassHex =
    trackId === 'canyon' ? '#fb923c' :
    trackId === 'midnight' ? '#581c87' :
    trackId === 'coastal' ? '#10d97d' : '#22c55e';

  // Shared animation time uniform for vertex wind-sway flags & holographic scanlines
  const spectacleTimeUniform = { value: 0 };

  // --- 1. Floating Disney Speedstorm Sky Islands ---
  const floatingIslands: Array<{ obj: THREE.Group; baseY: number; phase: number; speed: number }> = [];
  const islandTopGeo = new THREE.CylinderGeometry(24, 19, 6.5, 9);
  const rawIslandRock = new THREE.CylinderGeometry(18.5, 3.2, 28, 9, 6, false);
  const irPos = rawIslandRock.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < irPos.count; i++) {
    const vx = irPos.getX(i);
    const vy = irPos.getY(i);
    const vz = irPos.getZ(i);
    const hN = THREE.MathUtils.clamp((vy + 14) / 28, 0, 1);
    const ang = Math.atan2(vz, vx);
    const tier = 1.0 + Math.sin(hN * Math.PI * 5.0) * 0.14;
    const facet = 1.0 + Math.cos(ang * 3.0 + hN * 2.1) * 0.18 + Math.sin(ang * 5.0) * 0.08;
    irPos.setXYZ(i, vx * tier * facet, vy, vz * tier * facet);
  }
  const islandRockGeo = rawIslandRock.toNonIndexed();
  rawIslandRock.dispose();
  islandRockGeo.computeVertexNormals();
  const irNPos = islandRockGeo.attributes.position as THREE.BufferAttribute;
  const irColors = new Float32Array(irNPos.count * 3);
  const irLow = new THREE.Color(trackId === 'midnight' ? '#251a4f' : '#582e5c');
  const irMid = new THREE.Color(trackId === 'midnight' ? '#4c2670' : '#b8503c');
  const irTop = new THREE.Color(trackId === 'midnight' ? '#38bdf8' : '#ebb563');
  const irTmp = new THREE.Color();
  for (let i = 0; i < irNPos.count; i += 3) {
    const avgY = (irNPos.getY(i) + irNPos.getY(i + 1) + irNPos.getY(i + 2)) / 3;
    const hN = THREE.MathUtils.clamp((avgY + 14) / 28, 0, 1);
    irTmp.copy(irLow).lerp(irMid, THREE.MathUtils.smoothstep(hN, 0.08, 0.62)).lerp(irTop, THREE.MathUtils.smoothstep(hN, 0.68, 0.98));
    for (let k = 0; k < 3; k++) {
      irColors[(i + k) * 3] = irTmp.r;
      irColors[(i + k) * 3 + 1] = irTmp.g;
      irColors[(i + k) * 3 + 2] = irTmp.b;
    }
  }
  islandRockGeo.setAttribute('color', new THREE.BufferAttribute(irColors, 3));

  const islandRingGeo = new THREE.TorusGeometry(26, 0.85, 8, 32);
  islandRingGeo.rotateX(Math.PI / 2);
  const miniTreeGeo = new THREE.IcosahedronGeometry(4.2, 1);
  const miniTrunkGeo = new THREE.CylinderGeometry(0.6, 0.9, 5.2, 6);

  const islandGrassMat = new THREE.MeshStandardMaterial({ color: grassHex, roughness: 0.72, flatShading: true });
  const islandRockMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.82,
    flatShading: true,
  });
  const islandRingMat = new THREE.MeshBasicMaterial({ color: accentHex, transparent: true, opacity: 0.72 });
  const islandTreeMat = new THREE.MeshStandardMaterial({
    color: trackId === 'alpine' ? '#ff70b8' : trackId === 'canyon' ? '#fde047' : '#34d399',
    roughness: 0.68,
    flatShading: true,
  });
  const miniTrunkMat = new THREE.MeshStandardMaterial({ color: '#78350f', roughness: 0.9 });
  disposables.push(
    islandTopGeo, islandRockGeo, islandRingGeo, miniTreeGeo, miniTrunkGeo,
    islandGrassMat, islandRockMat, islandRingMat, islandTreeMat, miniTrunkMat
  );

  for (let i = 0; i < 6; i++) {
    const ang = (i / 6) * Math.PI * 2 + 0.35;
    const dist = 260 + rand() * 140;
    const isl = new THREE.Group();
    const top = new THREE.Mesh(islandTopGeo, islandGrassMat);
    const rock = new THREE.Mesh(islandRockGeo, islandRockMat);
    rock.position.y = -17.2;
    const ring = new THREE.Mesh(islandRingGeo, islandRingMat);
    ring.position.y = -1.5;
    isl.add(top, rock, ring);

    for (let t = 0; t < 3; t++) {
      const ta = (t / 3) * Math.PI * 2 + rand() * 0.4;
      const tr = 8 + rand() * 7;
      const trunk = new THREE.Mesh(miniTrunkGeo, miniTrunkMat);
      trunk.position.set(Math.cos(ta) * tr, 5.8, Math.sin(ta) * tr);
      const crown = new THREE.Mesh(miniTreeGeo, islandTreeMat);
      crown.position.set(trunk.position.x, 10.6, trunk.position.z);
      crown.scale.set(1.0 + rand() * 0.3, 0.9 + rand() * 0.25, 1.0 + rand() * 0.3);
      isl.add(trunk, crown);
    }

    const baseY = 68 + rand() * 44;
    const sc = 0.8 + rand() * 0.55;
    isl.position.set(centerX + Math.cos(ang) * dist, baseY, centerZ + Math.sin(ang) * dist);
    isl.scale.setScalar(sc);
    group.add(isl);
    floatingIslands.push({ obj: isl, baseY, phase: rand() * Math.PI * 2, speed: 0.45 + rand() * 0.35 });
  }

  // --- 2. Giant Animated Festival Ferris Wheel ---
  const ferrisGroup = new THREE.Group();
  const ferrisRimGroup = new THREE.Group();
  const wheelOuterGeo = new THREE.TorusGeometry(32, 0.95, 10, 32);
  const wheelInnerGeo = new THREE.TorusGeometry(22, 0.55, 8, 24);
  const spokeGeo = new THREE.BoxGeometry(0.65, 64, 0.65);
  const gondolaGeo = new THREE.BoxGeometry(4.2, 4.4, 3.6);
  const legGeo = new THREE.BoxGeometry(1.8, 48, 1.8);
  const hubGeo = new THREE.CylinderGeometry(3.2, 3.2, 4.2, 16);
  hubGeo.rotateX(Math.PI / 2);

  const whiteSteelMat = new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.28, metalness: 0.65 });
  const wheelGlowMat = new THREE.MeshBasicMaterial({ color: accentHex });
  const gondolaColors = ['#ff2e63', '#00e5ff', '#ffd000', '#00d68f', '#c084fc', '#fb923c'];
  disposables.push(wheelOuterGeo, wheelInnerGeo, spokeGeo, gondolaGeo, legGeo, hubGeo, whiteSteelMat, wheelGlowMat);

  const rimMesh = new THREE.Mesh(wheelOuterGeo, wheelGlowMat);
  const innerMesh = new THREE.Mesh(wheelInnerGeo, whiteSteelMat);
  const hub = new THREE.Mesh(hubGeo, whiteSteelMat);
  ferrisRimGroup.add(rimMesh, innerMesh, hub);

  const gondolaPivots: THREE.Object3D[] = [];
  for (let i = 0; i < 6; i++) {
    const spoke = new THREE.Mesh(spokeGeo, whiteSteelMat);
    spoke.rotation.z = (i / 6) * Math.PI;
    ferrisRimGroup.add(spoke);
  }
  for (let i = 0; i < 12; i++) {
    const ga = (i / 12) * Math.PI * 2;
    const gMat = new THREE.MeshStandardMaterial({
      color: gondolaColors[i % gondolaColors.length],
      emissive: gondolaColors[i % gondolaColors.length],
      emissiveIntensity: trackId === 'midnight' ? 0.55 : 0.18,
      roughness: 0.3,
    });
    disposables.push(gMat);
    const pivot = new THREE.Object3D();
    pivot.position.set(Math.cos(ga) * 32, Math.sin(ga) * 32, 0);
    const pod = new THREE.Mesh(gondolaGeo, gMat);
    pod.position.y = -2.2;
    pivot.add(pod);
    ferrisRimGroup.add(pivot);
    gondolaPivots.push(pivot);
  }
  ferrisRimGroup.position.y = 40;
  ferrisGroup.add(ferrisRimGroup);

  for (const s of [-1, 1]) {
    const leg = new THREE.Mesh(legGeo, whiteSteelMat);
    leg.position.set(s * 12, 20, 4);
    leg.rotation.z = s * 0.28;
    const legBack = new THREE.Mesh(legGeo, whiteSteelMat);
    legBack.position.set(s * 12, 20, -4);
    legBack.rotation.z = s * 0.28;
    ferrisGroup.add(leg, legBack);
  }
  const fSample = samples[Math.floor(SAMPLES * 0.08)] ?? samples[0];
  ferrisGroup.position.set(
    fSample.pos.x + fSample.right.x * (halfW + 68),
    fSample.pos.y - 2,
    fSample.pos.z + fSample.right.z * (halfW + 68)
  );
  ferrisGroup.rotation.y = Math.atan2(fSample.tangent.x, fSample.tangent.z) + Math.PI * 0.45;
  group.add(ferrisGroup);

  // --- 3. Circling Festival Blimp / Airship ---
  const blimp = new THREE.Group();
  const hullGeo = new THREE.SphereGeometry(9, 20, 16);
  hullGeo.scale(1.0, 0.88, 2.75);
  const hullMat = new THREE.MeshStandardMaterial({
    color: trackId === 'midnight' ? '#6d28d9' : '#0ea5e9',
    roughness: 0.26,
    metalness: 0.35,
    emissive: accentHex,
    emissiveIntensity: trackId === 'midnight' ? 0.35 : 0.12,
  });
  const stripeRingGeo = new THREE.TorusGeometry(8.8, 0.72, 8, 28);
  const stripeRingMat = new THREE.MeshBasicMaterial({ color: secondaryHex });
  const finGeo = new THREE.BoxGeometry(0.9, 6.8, 8.2);
  const cabinGeo = new THREE.BoxGeometry(4.2, 3.2, 8.6);
  const cabinMat = new THREE.MeshStandardMaterial({ color: '#fef9c3', emissive: '#fde047', emissiveIntensity: 0.35 });
  disposables.push(hullGeo, hullMat, stripeRingGeo, stripeRingMat, finGeo, cabinGeo, cabinMat);
  blimp.add(new THREE.Mesh(hullGeo, hullMat));
  for (const sz of [-7, 7]) {
    const band = new THREE.Mesh(stripeRingGeo, stripeRingMat);
    band.position.z = sz;
    band.scale.setScalar(sz < 0 ? 0.88 : 0.88);
    blimp.add(band);
  }
  const tailFinV = new THREE.Mesh(finGeo, stripeRingMat);
  tailFinV.position.set(0, 6.5, -18);
  const tailFinH = new THREE.Mesh(finGeo, stripeRingMat);
  tailFinH.position.set(0, 0, -18);
  tailFinH.rotation.z = Math.PI / 2;
  const cabin = new THREE.Mesh(cabinGeo, cabinMat);
  cabin.position.set(0, -8.5, 0);
  blimp.add(tailFinV, tailFinH, cabin);
  group.add(blimp);

  // --- 4. Upgraded Championship Grandstands with Neon Fascia & Cheering Spectators ---
  const standBaseGeo = new THREE.BoxGeometry(36, 9.8, 12);
  const standRoofGeo = new THREE.BoxGeometry(38.5, 1.35, 15.2);
  const standTrimGeo = new THREE.BoxGeometry(38.8, 0.55, 0.55);
  const standPillarGeo = new THREE.BoxGeometry(0.9, 11.4, 0.9);
  const standBaseMat = new THREE.MeshStandardMaterial({
    color: trackId === 'midnight' ? '#1e1b4b' : '#f1f5f9',
    roughness: 0.48,
    metalness: 0.12,
  });
  const standRoofMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    emissive: accentHex,
    emissiveIntensity: trackId === 'midnight' ? 0.55 : 0.18,
    roughness: 0.30,
    metalness: 0.4,
  });
  const standTrimMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(secondaryHex).multiplyScalar(trackId === 'midnight' ? 1.8 : 1.25),
  });
  const crowdGeo = new THREE.BoxGeometry(1.1, 1.7, 1.1);
  const crowdMat = new THREE.MeshStandardMaterial({ roughness: 0.65 });
  const crowdPalette = ['#ff2e63', '#00e5ff', '#ffd000', '#00d68f', '#f472b6', '#ffffff', '#fb923c'];
  disposables.push(
    standBaseGeo, standRoofGeo, standTrimGeo, standPillarGeo,
    standBaseMat, standRoofMat, standTrimMat, crowdGeo, crowdMat
  );

  // Placed right around start/finish (0.02, 0.965) and major jumps (0.19, 0.44, 0.74)
  const standFractions = [0.02, 0.185, 0.435, 0.60, 0.735, 0.965];
  const crowdData: Array<{ baseMatrix: THREE.Matrix4; pos: THREE.Vector3; phase: number; scale: number }> = [];
  const totalCrowd = openWorld ? 0 : standFractions.length * 2 * 16;
  const crowdMesh = new THREE.InstancedMesh(crowdGeo, crowdMat, Math.max(1, totalCrowd));
  const dummy = new THREE.Object3D();
  const cColor = new THREE.Color();
  let cIdx = 0;

  if (!openWorld) for (const frac of standFractions) {
    const s = samples[Math.floor(frac * SAMPLES) % SAMPLES];
    const yaw = Math.atan2(s.tangent.x, s.tangent.z);
    for (const side of [-1, 1]) {
      const stand = new THREE.Group();
      const base = new THREE.Mesh(standBaseGeo, standBaseMat);
      base.position.y = 4.9;
      const roof = new THREE.Mesh(standRoofGeo, standRoofMat);
      roof.position.y = 12.1;
      roof.rotation.x = 0.08;
      const trim = new THREE.Mesh(standTrimGeo, standTrimMat);
      trim.position.set(0, 11.4, -7.6);
      const pillL = new THREE.Mesh(standPillarGeo, whiteSteelMat);
      pillL.position.set(-16.5, 5.7, -5.8);
      const pillR = new THREE.Mesh(standPillarGeo, whiteSteelMat);
      pillR.position.set(16.5, 5.7, -5.8);
      stand.add(base, roof, trim, pillL, pillR);
      stand.position.set(
        s.pos.x + s.right.x * side * (halfW + 15.5),
        s.pos.y - 0.5,
        s.pos.z + s.right.z * side * (halfW + 15.5)
      );
      stand.rotation.y = yaw + (side === 1 ? Math.PI / 2 : -Math.PI / 2);
      group.add(stand);

      for (let k = 0; k < 16; k++) {
        const row = k % 2;
        const along = ((k - 7.5) / 15) * 30;
        const cx = stand.position.x - s.tangent.x * along + s.right.x * side * (row * 2.2 - 1.2);
        const cy = stand.position.y + 6.4 + row * 1.4;
        const cz = stand.position.z - s.tangent.z * along + s.right.z * side * (row * 2.2 - 1.2);
        dummy.position.set(cx, cy, cz);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        crowdMesh.setMatrixAt(cIdx, dummy.matrix);
        cColor.set(crowdPalette[(k + cIdx) % crowdPalette.length]);
        crowdMesh.setColorAt(cIdx, cColor);
        crowdData.push({
          baseMatrix: dummy.matrix.clone(),
          pos: new THREE.Vector3(cx, cy, cz),
          phase: rand() * Math.PI * 2,
          scale: 0.9 + rand() * 0.25,
        });
        cIdx++;
      }
    }
  }
  crowdMesh.count = cIdx;
  crowdMesh.instanceMatrix.needsUpdate = true;
  if (crowdMesh.instanceColor) crowdMesh.instanceColor.needsUpdate = true;
  if (!openWorld) group.add(crowdMesh);

  // --- 5. Glowing Roadside Corner-Telegraph Chevron Signs ---
  const chevPostGeo = new THREE.BoxGeometry(0.28, 3.2, 0.28);
  const chevBoardGeo = new THREE.BoxGeometry(2.6, 1.5, 0.24);
  const chevPostMat = new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.5 });
  const chevMat = new THREE.MeshBasicMaterial({ color: secondaryHex });
  disposables.push(chevPostGeo, chevBoardGeo, chevPostMat, chevMat);
  const chevMaterials: THREE.MeshBasicMaterial[] = [];

  for (let i = 0; i < SAMPLES; i += 4) {
    const s = samples[i];
    if (Math.abs(s.curvature) < 0.022) continue;
    const outerSide = s.curvature > 0 ? -1 : 1;
    const signGrp = new THREE.Group();
    const post = new THREE.Mesh(chevPostGeo, chevPostMat);
    post.position.y = 1.6;
    const bMat = new THREE.MeshBasicMaterial({ color: secondaryHex });
    chevMaterials.push(bMat);
    disposables.push(bMat);
    const board = new THREE.Mesh(chevBoardGeo, bMat);
    board.position.y = 2.85;
    signGrp.add(post, board);
    signGrp.position.set(
      s.pos.x + s.right.x * outerSide * (halfW + 3.2),
      s.pos.y,
      s.pos.z + s.right.z * outerSide * (halfW + 3.2)
    );
    signGrp.rotation.y = Math.atan2(s.tangent.x, s.tangent.z);
    group.add(signGrp);
  }

  // --- 6. Dense Glowing Stylized Crystal Clusters (InstancedMesh) ---
  const crystalMainGeo = new THREE.OctahedronGeometry(1.0, 0);
  crystalMainGeo.scale(0.58, 2.35, 0.58);
  crystalMainGeo.translate(0, 1.85, 0);
  const crystalSideGeo = new THREE.OctahedronGeometry(0.72, 0);
  crystalSideGeo.scale(0.52, 1.75, 0.52);
  crystalSideGeo.rotateZ(0.42);
  crystalSideGeo.translate(0.78, 1.05, 0.25);

  const crystalMat = new THREE.MeshPhysicalMaterial({
    color: '#ffffff',
    emissive: trackId === 'canyon' ? '#fb923c' : trackId === 'midnight' ? '#c084fc' : '#22d3ee',
    emissiveIntensity: trackId === 'midnight' ? 1.15 : 0.62,
    roughness: 0.14,
    metalness: 0.22,
    clearcoat: 1.0,
    flatShading: true,
    transparent: true,
    opacity: 0.92,
  });
  disposables.push(crystalMainGeo, crystalSideGeo, crystalMat);

  const crystalCount = 92;
  const crystalMainInst = new THREE.InstancedMesh(crystalMainGeo, crystalMat, crystalCount);
  const crystalSideInst = new THREE.InstancedMesh(crystalSideGeo, crystalMat, crystalCount);
  const crystalPalette = trackId === 'canyon'
    ? ['#ffd000', '#ff6b35', '#ff2e97', '#38bdf8']
    : trackId === 'midnight'
      ? ['#00e5ff', '#ff2ec4', '#a855f7', '#34d399']
      : ['#00e5ff', '#34f5c5', '#38bdf8', '#f472b6'];
  let crPlaced = 0;
  for (let i = 0; i < crystalCount; i++) {
    const s = samples[Math.floor((i / crystalCount) * SAMPLES)];
    const side = i % 2 === 0 ? 1 : -1;
    const dist = halfW + 5.8 + rand() * 34;
    const sc = 0.72 + rand() * 1.45;
    dummy.position.set(
      s.pos.x + s.right.x * side * dist + (rand() - 0.5) * 4,
      s.pos.y - 0.5,
      s.pos.z + s.right.z * side * dist + (rand() - 0.5) * 4
    );
    dummy.rotation.set((rand() - 0.5) * 0.22, rand() * Math.PI * 2, (rand() - 0.5) * 0.22);
    dummy.scale.setScalar(sc);
    dummy.updateMatrix();
    crystalMainInst.setMatrixAt(crPlaced, dummy.matrix);
    crystalSideInst.setMatrixAt(crPlaced, dummy.matrix);
    cColor.set(crystalPalette[i % crystalPalette.length]);
    crystalMainInst.setColorAt(crPlaced, cColor);
    cColor.offsetHSL(0.05, 0.05, 0.08);
    crystalSideInst.setColorAt(crPlaced, cColor);
    crPlaced++;
  }
  crystalMainInst.count = crystalSideInst.count = crPlaced;
  crystalMainInst.instanceMatrix.needsUpdate = true;
  crystalSideInst.instanceMatrix.needsUpdate = true;
  if (crystalMainInst.instanceColor) crystalMainInst.instanceColor.needsUpdate = true;
  if (crystalSideInst.instanceColor) crystalSideInst.instanceColor.needsUpdate = true;
  crystalMainInst.computeBoundingSphere();
  crystalSideInst.computeBoundingSphere();
  group.add(crystalMainInst, crystalSideInst);

  // Subtle floating giant hero crystal beacons overlooking turns
  const heroCrystalGeo = new THREE.OctahedronGeometry(4.6, 0);
  heroCrystalGeo.scale(0.68, 2.25, 0.68);
  disposables.push(heroCrystalGeo);
  const crystals: Array<{ mesh: THREE.Mesh; baseY: number; phase: number }> = [];
  for (let i = 0; i < 10; i++) {
    const s = samples[Math.floor((i / 10) * SAMPLES)];
    const side = i % 2 === 0 ? 1 : -1;
    const dist = halfW + 32 + rand() * 32;
    const mesh = new THREE.Mesh(heroCrystalGeo, crystalMat);
    const baseY = s.pos.y + 11 + rand() * 14;
    mesh.position.set(s.pos.x + s.right.x * side * dist, baseY, s.pos.z + s.right.z * side * dist);
    mesh.scale.setScalar(0.7 + rand() * 0.65);
    group.add(mesh);
    crystals.push({ mesh, baseY, phase: rand() * Math.PI * 2 });
  }

  // --- 6b. Colorful Wind-Swaying Roadside Feather Banners & Flags (InstancedMesh) ---
  const flagPoleGeo = new THREE.CylinderGeometry(0.07, 0.11, 6.2, 6);
  flagPoleGeo.translate(0, 3.1, 0);
  const flagBannerGeo = new THREE.PlaneGeometry(1.65, 3.85, 4, 8);
  // Shift flag right edge so left edge sits anchored directly on the pole
  flagBannerGeo.translate(0.84, 3.9, 0);

  const flagPoleMat = new THREE.MeshStandardMaterial({ color: '#cbd5e1', metalness: 0.78, roughness: 0.25 });
  const flagMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    emissive: trackId === 'midnight' ? '#38bdf8' : '#111827',
    emissiveIntensity: trackId === 'midnight' ? 0.35 : 0.08,
    roughness: 0.45,
    side: THREE.DoubleSide,
  });
  flagMat.onBeforeCompile = (shader) => {
    shader.uniforms.uFlagTime = spectacleTimeUniform;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nuniform float uFlagTime;`)
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float pinWeight = smoothstep(0.04, 1.55, position.x);
        float flagPhase = uFlagTime * 5.8 + instanceMatrix[3][0] * 0.18 + instanceMatrix[3][2] * 0.14;
        float ripple = sin(flagPhase - position.x * 2.8 + position.y * 0.9) * 0.38;
        float flutter = cos(flagPhase * 1.65 - position.y * 1.4) * 0.14;
        transformed.z += (ripple + flutter) * pinWeight;
        transformed.x += sin(flagPhase * 0.85) * 0.06 * pinWeight;`
      );
  };
  flagMat.customProgramCacheKey = () => 'roadside_flag_wind_v1';
  disposables.push(flagPoleGeo, flagBannerGeo, flagPoleMat, flagMat);

  const flagCount = 128;
  const flagPoles = new THREE.InstancedMesh(flagPoleGeo, flagPoleMat, flagCount);
  const flagCloth = new THREE.InstancedMesh(flagBannerGeo, flagMat, flagCount);
  const flagPalette = ['#00e5ff', '#ff2e63', '#ffd000', '#10d97d', '#ff4dd2', '#fb923c'];
  let flIdx = 0;
  for (let i = 0; i < flagCount; i++) {
    const s = samples[Math.floor((i / flagCount) * SAMPLES)];
    const side = i % 2 === 0 ? 1 : -1;
    const yaw = Math.atan2(s.tangent.x, s.tangent.z);
    dummy.position.set(
      s.pos.x + s.right.x * side * (halfW + 3.2),
      s.pos.y - 0.1,
      s.pos.z + s.right.z * side * (halfW + 3.2)
    );
    dummy.rotation.set(0, yaw + (side === 1 ? -0.35 : Math.PI + 0.35), 0);
    dummy.scale.setScalar(0.9 + (i % 3) * 0.12);
    dummy.updateMatrix();
    flagPoles.setMatrixAt(flIdx, dummy.matrix);
    flagCloth.setMatrixAt(flIdx, dummy.matrix);
    cColor.set(flagPalette[i % flagPalette.length]);
    flagCloth.setColorAt(flIdx, cColor);
    flIdx++;
  }
  flagPoles.count = flagCloth.count = flIdx;
  flagPoles.instanceMatrix.needsUpdate = true;
  flagCloth.instanceMatrix.needsUpdate = true;
  if (flagCloth.instanceColor) flagCloth.instanceColor.needsUpdate = true;
  flagPoles.computeBoundingSphere();
  flagCloth.computeBoundingSphere();
  group.add(flagPoles, flagCloth);

  // --- 6c. Glowing Holographic City / Championship Billboards ---
  const holoLabels = openWorld
    ? ['TOKYO BAY', 'EXPRESSWAY', 'METRO DRIVE', 'OPEN ROAD', 'CITY LOOP']
    : ['APEX GP', 'SPEEDSTORM', 'TURBO ZONE', 'AIR BOOST', 'FULL NITRO'];
  const holoMats: THREE.ShaderMaterial[] = [];
  const holoBoardGeo = new THREE.PlaneGeometry(14.5, 5.2);
  const holoPylonGeo = new THREE.BoxGeometry(0.65, 9.5, 0.65);
  const holoPylonMat = new THREE.MeshStandardMaterial({ color: '#1e293b', metalness: 0.85, roughness: 0.25 });
  disposables.push(holoBoardGeo, holoPylonGeo, holoPylonMat);

  const createHoloBillboardTex = (text: string, colA: string, colB: string): THREE.CanvasTexture => {
    const bc = document.createElement('canvas');
    bc.width = 512;
    bc.height = 192;
    const bctx = bc.getContext('2d')!;
    const bg = bctx.createLinearGradient(0, 0, 512, 192);
    bg.addColorStop(0, 'rgba(6, 18, 42, 0.72)');
    bg.addColorStop(0.5, 'rgba(18, 22, 62, 0.62)');
    bg.addColorStop(1, 'rgba(6, 18, 42, 0.72)');
    bctx.fillStyle = bg;
    bctx.fillRect(0, 0, 512, 192);

    bctx.strokeStyle = colA;
    bctx.lineWidth = 10;
    bctx.strokeRect(8, 8, 496, 176);

    bctx.fillStyle = colB;
    bctx.fillRect(24, 24, 96, 8);
    bctx.fillRect(392, 160, 96, 8);

    bctx.fillStyle = '#ffffff';
    bctx.font = 'bold 62px "Chakra Petch", sans-serif';
    bctx.textAlign = 'center';
    bctx.textBaseline = 'middle';
    bctx.shadowColor = colA;
    bctx.shadowBlur = 16;
    bctx.fillText(text, 256, 98);

    const tex = new THREE.CanvasTexture(bc);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  };

  for (let li = 0; li < holoLabels.length; li++) {
    const tex = createHoloBillboardTex(
      holoLabels[li],
      li % 2 === 0 ? accentHex : secondaryHex,
      li % 2 === 0 ? secondaryHex : accentHex
    );
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: tex },
        uTime: spectacleTimeUniform,
        uGlow: { value: trackId === 'midnight' ? 1.45 : 1.05 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D uMap;
        uniform float uTime;
        uniform float uGlow;
        varying vec2 vUv;
        void main() {
          vec4 texel = texture2D(uMap, vUv);
          float scan = 0.82 + 0.18 * sin(vUv.y * 92.0 - uTime * 8.0);
          float sweep = smoothstep(0.92, 1.0, sin(vUv.x * 3.14 - uTime * 1.4));
          vec3 col = texel.rgb * (uGlow * scan + sweep * 0.45);
          gl_FragColor = vec4(col, texel.a * (0.78 + 0.14 * scan));
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    holoMats.push(mat);
    disposables.push(tex, mat);
  }

  const billboardFractions: Array<[number, number, number]> = [
    [0.012, -1, 0], [0.038, 1, 1], [0.96, -1, 4],
    [0.175, 1, 3], [0.21, -1, 2],
    [0.425, -1, 3], [0.46, 1, 1],
    [0.725, 1, 3], [0.76, -1, 4],
    [0.31, -1, 2], [0.61, 1, 0], [0.85, -1, 1],
  ];
  for (const [frac, side, labelIdx] of billboardFractions) {
    const s = samples[Math.floor(frac * SAMPLES) % SAMPLES];
    const bGrp = new THREE.Group();
    const board = new THREE.Mesh(holoBoardGeo, holoMats[labelIdx % holoMats.length]);
    board.position.y = 8.4;
    const pL = new THREE.Mesh(holoPylonGeo, holoPylonMat);
    pL.position.set(-5.8, 4.75, -0.35);
    const pR = new THREE.Mesh(holoPylonGeo, holoPylonMat);
    pR.position.set(5.8, 4.75, -0.35);
    bGrp.add(board, pL, pR);
    bGrp.position.set(
      s.pos.x + s.right.x * side * (halfW + 7.2),
      s.pos.y - 0.3,
      s.pos.z + s.right.z * side * (halfW + 7.2)
    );
    const yaw = Math.atan2(s.tangent.x, s.tangent.z);
    // Angle billboards facing approaching racers
    bGrp.rotation.y = yaw + Math.PI + side * 0.28;
    group.add(bGrp);
  }

  // --- 7. Championship Multi-Part Overhead Light Arches (Start/Finish & Major Jumps) ---
  const gateGeo = new THREE.TorusGeometry(halfW + 3.4, 0.56, 10, 32, Math.PI);
  const gateInnerGeo = new THREE.TorusGeometry(halfW + 2.8, 0.26, 8, 32, Math.PI);
  const gateBaseGeo = new THREE.BoxGeometry(1.5, 2.8, 1.5);
  const gateBulbGeo = new THREE.SphereGeometry(0.32, 8, 6);
  const gateSteelMat = new THREE.MeshStandardMaterial({ color: '#1f2937', metalness: 0.85, roughness: 0.25 });
  const gateColors = ['#00e5ff', '#ff4dd2', '#ffd000', '#00f5d4'];
  const gates: THREE.Mesh[] = [];
  const gateBulbMats: THREE.MeshBasicMaterial[] = [];
  disposables.push(gateGeo, gateInnerGeo, gateBaseGeo, gateBulbGeo, gateSteelMat);

  // Aligned with start/finish straight and major jump ramps (skipped in Open-World Traffic mode)
  const archFractions = openWorld ? [] : [0.03, 0.19, 0.32, 0.44, 0.60, 0.74, 0.86, 0.965];
  for (let g = 0; g < archFractions.length; g++) {
    const s = samples[Math.floor(archFractions[g] * SAMPLES) % SAMPLES];
    const archGrp = new THREE.Group();
    const outerArch = new THREE.Mesh(gateGeo, gateSteelMat);
    const gMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(gateColors[g % gateColors.length]).multiplyScalar(trackId === 'midnight' ? 1.85 : 1.25),
      transparent: true,
      opacity: 0.85,
    });
    disposables.push(gMat);
    const innerArch = new THREE.Mesh(gateInnerGeo, gMat);
    archGrp.add(outerArch, innerArch);
    gates.push(innerArch);

    // Pylon anchor blocks
    for (const bs of [-1, 1]) {
      const base = new THREE.Mesh(gateBaseGeo, gateSteelMat);
      base.position.set(bs * (halfW + 3.4), 1.4, 0);
      archGrp.add(base);
    }

    // Sequenced overhead racing light bulbs along inner arc
    const bulbMat = new THREE.MeshBasicMaterial({ color: '#ffffff' });
    gateBulbMats.push(bulbMat);
    disposables.push(bulbMat);
    for (let bi = 0; bi < 7; bi++) {
      const ba = (0.16 + (bi / 6) * 0.68) * Math.PI;
      const bulb = new THREE.Mesh(gateBulbGeo, bulbMat);
      bulb.position.set(Math.cos(ba) * (halfW + 2.45), Math.sin(ba) * (halfW + 2.45), 0);
      archGrp.add(bulb);
    }

    archGrp.position.copy(s.pos).addScaledVector(s.up, 0.0);
    archGrp.rotation.y = Math.atan2(s.tangent.x, s.tangent.z);
    group.add(archGrp);
  }

  // --- 8. Rising Pastel Sky Lanterns / Starlight Confetti Particles ---
  const lanternCount = 160;
  const lPos = new Float32Array(lanternCount * 3);
  const lCol = new Float32Array(lanternCount * 3);
  const lSpeed = new Float32Array(lanternCount);
  const lColor = new THREE.Color();
  const lPalette = ['#fde047', '#38bdf8', '#ff70b8', '#34d399', '#ffffff'];
  for (let i = 0; i < lanternCount; i++) {
    lPos[i * 3] = centerX + (rand() - 0.5) * 680;
    lPos[i * 3 + 1] = 6 + rand() * 140;
    lPos[i * 3 + 2] = centerZ + (rand() - 0.5) * 680;
    lSpeed[i] = 2.8 + rand() * 4.5;
    lColor.set(lPalette[i % lPalette.length]);
    lCol[i * 3] = lColor.r;
    lCol[i * 3 + 1] = lColor.g;
    lCol[i * 3 + 2] = lColor.b;
  }
  const lanternGeo = new THREE.BufferGeometry();
  lanternGeo.setAttribute('position', new THREE.BufferAttribute(lPos, 3));
  lanternGeo.setAttribute('color', new THREE.BufferAttribute(lCol, 3));
  const lanternMat = new THREE.PointsMaterial({
    size: 3.4,
    vertexColors: true,
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const lanterns = new THREE.Points(lanternGeo, lanternMat);
  group.add(lanterns);
  disposables.push(lanternGeo, lanternMat);

  let blimpAngle = 0;
  return {
    group,
    update: (dt: number, elapsed: number) => {
      spectacleTimeUniform.value = elapsed;

      // Bobbing sky islands
      for (const fi of floatingIslands) {
        fi.obj.position.y = fi.baseY + Math.sin(elapsed * fi.speed + fi.phase) * 4.2;
        fi.obj.rotation.y += dt * 0.05;
      }

      // Rotating Ferris wheel with upright gondolas
      ferrisRimGroup.rotation.z += dt * 0.24;
      for (const gp of gondolaPivots) {
        gp.rotation.z = -ferrisRimGroup.rotation.z;
      }

      // Circling festival blimp
      blimpAngle += dt * 0.07;
      const bx = centerX + Math.cos(blimpAngle) * 210;
      const bz = centerZ + Math.sin(blimpAngle) * 180;
      blimp.position.set(bx, 94 + Math.sin(elapsed * 0.9) * 5.0, bz);
      blimp.rotation.y = -blimpAngle;

      // Cheering bobbing spectators in grandstands (skipped in open world, throttled to ~5Hz)
      if (!openWorld && crowdData.length > 0 && Math.floor(elapsed * 10) % 2 === 0) {
        const posArr = crowdMesh.instanceMatrix.array as Float32Array;
        for (let i = 0; i < crowdData.length; i++) {
          const cd = crowdData[i];
          const hop = Math.abs(Math.sin(elapsed * 5.2 + cd.phase)) * 0.65;
          posArr[i * 16 + 13] = cd.pos.y + hop;
        }
        crowdMesh.instanceMatrix.needsUpdate = true;
      }

      // Sequentially pulsing corner-telegraph chevrons
      const pulseIdx = Math.floor(elapsed * 7.5);
      for (let i = 0; i < chevMaterials.length; i++) {
        const lit = (i + pulseIdx) % 3 === 0;
        chevMaterials[i].color.set(lit ? '#ffffff' : secondaryHex);
      }

      // Rotating glowing crystal spires
      for (const cr of crystals) {
        cr.mesh.position.y = cr.baseY + Math.sin(elapsed * 1.4 + cr.phase) * 2.4;
        cr.mesh.rotation.y += dt * 0.65;
      }

      // Pulsing overhead championship light arches & light pods
      for (let i = 0; i < gates.length; i++) {
        const gm = gates[i].material as THREE.MeshBasicMaterial;
        const wave = 0.5 + 0.5 * Math.sin(elapsed * 4.2 - i * 0.9);
        gm.opacity = 0.62 + 0.34 * wave;
        if (gateBulbMats[i]) {
          gateBulbMats[i].color.set(gateColors[i % gateColors.length]).multiplyScalar(0.9 + wave * 1.4);
        }
      }

      // Rising sky lanterns / starlight confetti (throttled GPU upload ~15Hz)
      const lp = lanternGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < lanternCount; i++) {
        let ny = lp.getY(i) + lSpeed[i] * dt;
        if (ny > 150) ny = 6;
        lp.setY(i, ny);
      }
      if (Math.floor(elapsed * 30) % 2 === 0) {
        lp.needsUpdate = true;
      }
    },
    dispose: () => {
      disposables.forEach((d) => d.dispose());
    },
  };
}
