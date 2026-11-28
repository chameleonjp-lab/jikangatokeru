import * as THREE from 'three/webgpu';
import {
  EAST_GATE_CONFIG,
  NORTH_GATE_CONFIG,
  PHYSICS,
  SOUTH_GATE_CONFIG,
  WEST_GATE_CONFIG,
  ZONE0_LAYOUT,
  ZONE0_PILLARS,
  ZONE0_SHADOW_CONFIG,
} from '../../core/constants';
import type { IZoneModule, TimeMeltSnapshot } from '../../core/types';
import {
  createZone0FloorMaterial,
  evaluateZone0ShadowSDF,
  isPointInsideZone0Chasm,
} from '../shaders/shadowMeltNode';

export interface Zone0GoalCallbacks {
  onGoalReached: () => void;
}

/**
 * Zone 0：影が溶け出す白い広場（中央ハブ・完全版）。
 * - 西・東・南の3方向を常時開口、北門は3時間核解放（northGateOpen）後に開口し Zone 4 へ接続
 */
export class Zone0Plaza implements IZoneModule {
  public readonly id = 0 as const;
  public readonly group = new THREE.Group();
  public readonly anchorPosition = new THREE.Vector3(
    ZONE0_LAYOUT.ANCHOR_X,
    0,
    ZONE0_LAYOUT.ANCHOR_Z
  );

  private readonly goalCallbacks: Zone0GoalCallbacks;
  private goalReached = false;
  private goalRippleTime = -1;

  private readonly goalCoreMesh: THREE.Mesh;
  private readonly goalRingMesh: THREE.Mesh;
  private readonly goalRippleMesh: THREE.Mesh;
  private readonly northGateRunes: THREE.Mesh[] = [];
  private readonly northGateSealWall: THREE.Mesh;
  private northGateUnsealProgress = 0;
  private northGateOpenTarget = false;

  private readonly mercuryStreamMesh: THREE.Mesh;
  private mercuryStreamProgress = 0;
  private mercuryStreamActive = false;

  private readonly colorRibbonMesh: THREE.Mesh;
  private colorRibbonProgress = 0;
  private colorRibbonActive = false;

  private readonly mirrorPuddleMesh: THREE.Mesh;
  private mirrorPuddleProgress = 0;
  private mirrorPuddleActive = false;

  private readonly debugGroup = new THREE.Group();
  private debugShadowPoints: THREE.LineSegments | null = null;
  private lastDebugMeltTime = -1;

  private readonly pillarColliders: Array<{ x: number; z: number; radius: number }> = [];

  constructor(callbacks: Zone0GoalCallbacks) {
    this.goalCallbacks = callbacks;

    const floorGeo = new THREE.PlaneGeometry(ZONE0_LAYOUT.PLAZA_SIZE, ZONE0_LAYOUT.PLAZA_SIZE, 1, 1);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = createZone0FloorMaterial();
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.receiveShadow = true;
    this.group.add(floorMesh);

    const stoneMat = new THREE.MeshStandardNodeMaterial({
      color: 0xf2ece1,
      roughness: 0.85,
      metalness: 0.02,
    });
    const trimMat = new THREE.MeshStandardNodeMaterial({
      color: 0xe6dfd1,
      roughness: 0.88,
      metalness: 0.02,
    });

    this.buildObeliskPillars(stoneMat, trimMat);
    this.buildPerimeterArcade(stoneMat, trimMat);
    this.buildMetaphysicalProps(stoneMat, trimMat);

    this.northGateSealWall = new THREE.Mesh(new THREE.BoxGeometry(10.0, 13.0, 1.8), trimMat);
    this.northGateSealWall.position.set(0, 6.5, -30.0);
    this.northGateSealWall.castShadow = true;
    this.northGateSealWall.receiveShadow = true;
    this.group.add(this.northGateSealWall);

    const goalGroup = new THREE.Group();
    goalGroup.position.set(ZONE0_LAYOUT.GOAL_X, 0, ZONE0_LAYOUT.GOAL_Z);

    const ped = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.35, 0.28, 6), trimMat);
    ped.position.y = 0.14;
    ped.receiveShadow = true;
    goalGroup.add(ped);

    this.goalCoreMesh = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.68, 0),
      new THREE.MeshStandardNodeMaterial({
        color: 0xffffff,
        roughness: 0.15,
        metalness: 0.2,
        emissive: new THREE.Color(0xfff1d6),
        emissiveIntensity: 1.15,
        flatShading: true,
      })
    );
    this.goalCoreMesh.position.y = 1.65;
    this.goalCoreMesh.castShadow = true;
    goalGroup.add(this.goalCoreMesh);

    this.goalRingMesh = new THREE.Mesh(
      new THREE.TorusGeometry(1.15, 0.025, 10, 48),
      new THREE.MeshStandardNodeMaterial({ color: 0x0c0b10, roughness: 0.25, metalness: 0.8 })
    );
    this.goalRingMesh.position.y = 1.65;
    this.goalRingMesh.rotation.x = Math.PI * 0.35;
    goalGroup.add(this.goalRingMesh);

    const rippleGeo = new THREE.RingGeometry(0.85, 1.0, 48);
    rippleGeo.rotateX(-Math.PI / 2);
    this.goalRippleMesh = new THREE.Mesh(
      rippleGeo,
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    this.goalRippleMesh.position.y = 0.06;
    this.goalRippleMesh.visible = false;
    goalGroup.add(this.goalRippleMesh);
    this.group.add(goalGroup);

    const streamGeo = new THREE.PlaneGeometry(24, 1.9);
    streamGeo.rotateX(-Math.PI / 2);
    streamGeo.translate(12, 0, 0);
    this.mercuryStreamMesh = new THREE.Mesh(
      streamGeo,
      new THREE.MeshPhysicalNodeMaterial({
        color: 0xd4dde8,
        metalness: 1.0,
        roughness: 0.03,
        envMapIntensity: 1.6,
      })
    );
    this.mercuryStreamMesh.position.set(-30, 0.02, 0);
    this.mercuryStreamMesh.scale.set(0.001, 1, 1);
    this.mercuryStreamMesh.visible = false;
    this.group.add(this.mercuryStreamMesh);

    const ribbonGeo = new THREE.PlaneGeometry(24, 2.1);
    ribbonGeo.rotateX(-Math.PI / 2);
    ribbonGeo.translate(-12, 0, 0);
    this.colorRibbonMesh = new THREE.Mesh(
      ribbonGeo,
      new THREE.MeshStandardNodeMaterial({
        color: 0x00b87c,
        emissive: new THREE.Color(0x1b5bff),
        emissiveIntensity: 0.45,
        roughness: 0.14,
      })
    );
    this.colorRibbonMesh.position.set(30, 0.022, 0);
    this.colorRibbonMesh.scale.set(0.001, 1, 1);
    this.colorRibbonMesh.visible = false;
    this.group.add(this.colorRibbonMesh);

    const puddleGeo = new THREE.CircleGeometry(11.5, 40);
    puddleGeo.rotateX(-Math.PI / 2);
    this.mirrorPuddleMesh = new THREE.Mesh(
      puddleGeo,
      new THREE.MeshPhysicalNodeMaterial({
        color: 0x3a2648,
        emissive: new THREE.Color(0xff6b35),
        emissiveIntensity: 0.28,
        metalness: 0.95,
        roughness: 0.03,
        envMapIntensity: 1.5,
      })
    );
    this.mirrorPuddleMesh.position.set(0, 0.018, 22);
    this.mirrorPuddleMesh.scale.set(0.001, 1, 0.001);
    this.mirrorPuddleMesh.visible = false;
    this.group.add(this.mirrorPuddleMesh);

    this.buildDebugOverlay();
    this.debugGroup.visible = false;
    this.group.add(this.debugGroup);
  }

  public setCoreStreams(mercury: boolean, monolith: boolean, mirage: boolean): void {
    this.mercuryStreamActive = mercury;
    if (mercury) this.mercuryStreamMesh.visible = true;
    else {
      this.mercuryStreamProgress = 0;
      this.mercuryStreamMesh.visible = false;
      this.mercuryStreamMesh.scale.set(0.001, 1, 1);
    }

    this.colorRibbonActive = monolith;
    if (monolith) this.colorRibbonMesh.visible = true;
    else {
      this.colorRibbonProgress = 0;
      this.colorRibbonMesh.visible = false;
      this.colorRibbonMesh.scale.set(0.001, 1, 1);
    }

    this.mirrorPuddleActive = mirage;
    if (mirage) this.mirrorPuddleMesh.visible = true;
    else {
      this.mirrorPuddleProgress = 0;
      this.mirrorPuddleMesh.visible = false;
      this.mirrorPuddleMesh.scale.set(0.001, 1, 0.001);
    }
  }

  public setNorthGateOpen(open: boolean): void {
    this.northGateOpenTarget = open;
  }

  public get isNorthGatePassable(): boolean {
    return this.northGateOpenTarget;
  }

  private buildObeliskPillars(
    stoneMat: THREE.MeshStandardNodeMaterial,
    trimMat: THREE.MeshStandardNodeMaterial
  ): void {
    for (const spec of ZONE0_PILLARS) {
      const pillarGroup = new THREE.Group();
      pillarGroup.position.set(spec.originX, 0, spec.originZ);

      const baseH = 0.65;
      const baseMesh = new THREE.Mesh(
        new THREE.BoxGeometry(spec.width * 1.28, baseH, spec.width * 1.28),
        trimMat
      );
      baseMesh.position.y = baseH * 0.5;
      baseMesh.castShadow = true;
      baseMesh.receiveShadow = true;
      pillarGroup.add(baseMesh);

      const shaftH = spec.height - baseH - spec.width * 0.9;
      const shaftGeo = new THREE.CylinderGeometry(spec.width * 0.48, spec.width * 0.66, shaftH, 4);
      shaftGeo.rotateY(Math.PI / 4);
      const shaftMesh = new THREE.Mesh(shaftGeo, stoneMat);
      shaftMesh.position.y = baseH + shaftH * 0.5;
      shaftMesh.castShadow = true;
      shaftMesh.receiveShadow = true;
      pillarGroup.add(shaftMesh);

      const capH = spec.width * 0.9;
      const capGeo = new THREE.ConeGeometry(spec.width * 0.48, capH, 4);
      capGeo.rotateY(Math.PI / 4);
      const capMesh = new THREE.Mesh(capGeo, trimMat);
      capMesh.position.y = baseH + shaftH + capH * 0.5;
      capMesh.castShadow = true;
      pillarGroup.add(capMesh);

      this.group.add(pillarGroup);
      this.pillarColliders.push({ x: spec.originX, z: spec.originZ, radius: spec.width * 0.62 });
    }
  }

  private buildPerimeterArcade(
    stoneMat: THREE.MeshStandardNodeMaterial,
    trimMat: THREE.MeshStandardNodeMaterial
  ): void {
    const half = ZONE0_LAYOUT.PLAZA_SIZE * 0.5;
    const gateHalfW = 5.0;
    const wallH = 8.5;
    const wallThick = 1.8;

    const colPositions: Array<[number, number]> = [];
    for (let t = -28; t <= 28; t += 4) {
      if (Math.abs(t) > gateHalfW + 0.5) {
        colPositions.push([t, -half], [-half, t], [half, t]);
      }
      if (Math.abs(t) > SOUTH_GATE_CONFIG.ARCH_X_HALF + 0.5) {
        colPositions.push([t, half]);
      }
    }

    const colInst = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1.1, wallH, 1.1),
      stoneMat,
      colPositions.length
    );
    colInst.castShadow = true;
    colInst.receiveShadow = true;
    const dummy = new THREE.Object3D();
    colPositions.forEach(([x, z], idx) => {
      dummy.position.set(x, wallH * 0.5, z);
      dummy.updateMatrix();
      colInst.setMatrixAt(idx, dummy.matrix);
    });
    colInst.instanceMatrix.needsUpdate = true;
    this.group.add(colInst);

    const sideSegLen = half - gateHalfW;
    const segCenter = gateHalfW + sideSegLen * 0.5;
    const beamH = 2.2;
    const beamY = wallH + beamH * 0.5;

    const addBeam = (x: number, z: number, sx: number, sz: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, beamH, sz), trimMat);
      mesh.position.set(x, beamY, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    };

    addBeam(-segCenter, -half, sideSegLen, wallThick);
    addBeam(segCenter, -half, sideSegLen, wallThick);
    addBeam(-segCenter, half, sideSegLen, wallThick);
    addBeam(segCenter, half, sideSegLen, wallThick);
    addBeam(-half, -segCenter, wallThick, sideSegLen);
    addBeam(-half, segCenter, wallThick, sideSegLen);
    addBeam(half, -segCenter, wallThick, sideSegLen);
    addBeam(half, segCenter, wallThick, sideSegLen);

    const buildGate = (x: number, z: number, rotY: number, halfW: number, isNorth: boolean) => {
      const gate = new THREE.Group();
      gate.position.set(x, 0, z);
      gate.rotation.y = rotY;

      const postGeo = new THREE.BoxGeometry(2.2, 13.0, 2.4);
      const leftPost = new THREE.Mesh(postGeo, stoneMat);
      leftPost.position.set(-halfW - 1.1, 6.5, 0);
      leftPost.castShadow = true;
      leftPost.receiveShadow = true;
      gate.add(leftPost);

      const rightPost = new THREE.Mesh(postGeo, stoneMat);
      rightPost.position.set(halfW + 1.1, 6.5, 0);
      rightPost.castShadow = true;
      rightPost.receiveShadow = true;
      gate.add(rightPost);

      const lintel = new THREE.Mesh(new THREE.BoxGeometry(halfW * 2 + 4.4, 2.6, 2.6), trimMat);
      lintel.position.set(0, 14.3, 0);
      lintel.castShadow = true;
      gate.add(lintel);

      if (isNorth) {
        const runeGeo = new THREE.OctahedronGeometry(0.45, 0);
        for (let i = 0; i < 3; i++) {
          const runeMat = new THREE.MeshStandardNodeMaterial({
            color: 0x222028,
            roughness: 0.4,
            emissive: new THREE.Color(0xbfeaff),
            emissiveIntensity: 0.0,
            flatShading: true,
          });
          const rune = new THREE.Mesh(runeGeo, runeMat);
          rune.position.set((i - 1) * 2.4, 14.3, 1.38);
          gate.add(rune);
          this.northGateRunes.push(rune);
        }
      }

      this.group.add(gate);
    };

    buildGate(0, -half, 0, 5.0, true);
    buildGate(0, half, Math.PI, SOUTH_GATE_CONFIG.ARCH_X_HALF, false);
    buildGate(-half, 0, Math.PI / 2, 5.0, false);
    buildGate(half, 0, -Math.PI / 2, 5.0, false);
  }

  private buildMetaphysicalProps(
    stoneMat: THREE.MeshStandardNodeMaterial,
    trimMat: THREE.MeshStandardNodeMaterial
  ): void {
    const pedGroup = new THREE.Group();
    pedGroup.position.set(-20, 0, -19);
    const p1 = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.7, 3.2), trimMat);
    p1.position.y = 0.35;
    p1.castShadow = true;
    p1.receiveShadow = true;
    const p2 = new THREE.Mesh(new THREE.BoxGeometry(2.1, 2.4, 2.1), stoneMat);
    p2.position.y = 1.9;
    p2.castShadow = true;
    pedGroup.add(p1, p2);
    this.group.add(pedGroup);
    this.pillarColliders.push({ x: -20, z: -19, radius: 1.9 });

    const stairGroup = new THREE.Group();
    stairGroup.position.set(20, 0, -18);
    stairGroup.rotation.y = -Math.PI * 0.2;
    const steps = 10;
    const stepInst = new THREE.InstancedMesh(new THREE.BoxGeometry(2.8, 0.45, 0.75), stoneMat, steps);
    stepInst.castShadow = true;
    stepInst.receiveShadow = true;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < steps; i++) {
      dummy.position.set(0, 0.225 + i * 0.45, -i * 0.68);
      dummy.updateMatrix();
      stepInst.setMatrixAt(i, dummy.matrix);
    }
    stepInst.instanceMatrix.needsUpdate = true;
    stairGroup.add(stepInst);
    this.group.add(stairGroup);
    this.pillarColliders.push({ x: 20, z: -18, radius: 2.2 });
  }

  private buildDebugOverlay(): void {
    const w = ZONE0_SHADOW_CONFIG.CHASM_X_LIMIT * 2;
    const d = ZONE0_SHADOW_CONFIG.CHASM_Z_MAX - ZONE0_SHADOW_CONFIG.CHASM_Z_MIN;
    const cz = (ZONE0_SHADOW_CONFIG.CHASM_Z_MIN + ZONE0_SHADOW_CONFIG.CHASM_Z_MAX) * 0.5;
    const chasmFrame = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(w, 0.15, d)),
      new THREE.LineBasicMaterial({ color: 0xff3b30 })
    );
    chasmFrame.position.set(0, 0.12, cz);
    this.debugGroup.add(chasmFrame);
  }

  public setDebugOverlayVisible(visible: boolean, meltTime0: number): void {
    this.debugGroup.visible = visible;
    if (visible) this.rebuildDebugShadowContour(meltTime0);
  }

  private rebuildDebugShadowContour(meltTime0: number): void {
    if (this.debugShadowPoints) {
      this.debugGroup.remove(this.debugShadowPoints);
      this.debugShadowPoints.geometry.dispose();
      (this.debugShadowPoints.material as THREE.Material).dispose();
      this.debugShadowPoints = null;
    }
    const step = 0.5;
    const verts: number[] = [];
    for (let z = -12; z <= 14; z += step) {
      for (let x = -18; x <= 18; x += step) {
        const d00 = evaluateZone0ShadowSDF(x, z, meltTime0);
        const d10 = evaluateZone0ShadowSDF(x + step, z, meltTime0);
        const d01 = evaluateZone0ShadowSDF(x, z + step, meltTime0);
        if ((d00 <= 0) !== (d10 <= 0)) {
          const t = d00 / (d00 - d10);
          verts.push(x + step * t, 0.14, z, x + step * t, 0.14, z + step * 0.45);
        }
        if ((d00 <= 0) !== (d01 <= 0)) {
          const t = d00 / (d00 - d01);
          verts.push(x, 0.14, z + step * t, x + step * 0.45, 0.14, z + step * t);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    this.debugShadowPoints = new THREE.LineSegments(
      geo,
      new THREE.LineBasicMaterial({ color: 0x00e676 })
    );
    this.debugGroup.add(this.debugShadowPoints);
    this.lastDebugMeltTime = meltTime0;
  }

  public isStrandedInChasm(pos: THREE.Vector3, meltTime0: number): boolean {
    if (!isPointInsideZone0Chasm(pos.x, pos.z)) return false;
    return evaluateZone0ShadowSDF(pos.x, pos.z, meltTime0) > 0.0;
  }

  public update(dt: number, state: Readonly<TimeMeltSnapshot>): void {
    const melt0 = state.meltTimes[0];

    if (state.velocity > 0) {
      this.goalCoreMesh.rotation.y += dt * (0.9 + state.velocity * 1.4);
      this.goalRingMesh.rotation.z -= dt * (1.2 + state.velocity * 2.0);
    }

    if (!this.goalReached) {
      const distGoal = Math.hypot(
        state.playerPos.x - ZONE0_LAYOUT.GOAL_X,
        state.playerPos.z - ZONE0_LAYOUT.GOAL_Z
      );
      if (distGoal <= ZONE0_LAYOUT.GOAL_RADIUS) {
        this.goalReached = true;
        this.goalRippleTime = 0;
        this.goalRippleMesh.visible = true;
        this.goalCallbacks.onGoalReached();
      }
    }

    if (this.goalRippleTime >= 0) {
      this.goalRippleTime += dt;
      const t = Math.min(1.0, this.goalRippleTime / 2.2);
      const scale = 1.0 + t * 18.0;
      this.goalRippleMesh.scale.set(scale, 1, scale);
      (this.goalRippleMesh.material as THREE.MeshBasicMaterial).opacity = (1.0 - t) * 0.85;
      if (t >= 1.0) {
        this.goalRippleTime = -1;
        this.goalRippleMesh.visible = false;
      }
    }

    if (this.mercuryStreamActive && this.mercuryStreamProgress < 1.0) {
      this.mercuryStreamProgress = Math.min(1.0, this.mercuryStreamProgress + dt / 2.2);
      this.mercuryStreamMesh.scale.set(Math.max(0.001, this.mercuryStreamProgress), 1, 1);
    }
    if (this.colorRibbonActive && this.colorRibbonProgress < 1.0) {
      this.colorRibbonProgress = Math.min(1.0, this.colorRibbonProgress + dt / 2.2);
      this.colorRibbonMesh.scale.set(Math.max(0.001, this.colorRibbonProgress), 1, 1);
    }
    if (this.mirrorPuddleActive && this.mirrorPuddleProgress < 1.0) {
      this.mirrorPuddleProgress = Math.min(1.0, this.mirrorPuddleProgress + dt / 2.2);
      const s = Math.max(0.001, this.mirrorPuddleProgress);
      this.mirrorPuddleMesh.scale.set(s, 1, s);
    }

    for (let i = 0; i < this.northGateRunes.length; i++) {
      const mat = this.northGateRunes[i].material as THREE.MeshStandardNodeMaterial;
      mat.emissiveIntensity = i < state.unlockedCores ? 1.5 : 0.0;
    }

    if (this.northGateOpenTarget && this.northGateUnsealProgress < 1.0) {
      this.northGateUnsealProgress = Math.min(1.0, this.northGateUnsealProgress + dt / 3.0);
    } else if (!this.northGateOpenTarget && this.northGateUnsealProgress > 0.0) {
      this.northGateUnsealProgress = Math.max(0.0, this.northGateUnsealProgress - dt / 1.5);
    }
    const sinkRaw = Math.max(0, (this.northGateUnsealProgress - 1 / 3) / (2 / 3));
    const easeInOutCubic =
      sinkRaw < 0.5 ? 4 * sinkRaw * sinkRaw * sinkRaw : 1 - Math.pow(-2 * sinkRaw + 2, 3) / 2;
    this.northGateSealWall.position.y = 6.5 - easeInOutCubic * 13.5;

    if (this.debugGroup.visible && Math.abs(melt0 - this.lastDebugMeltTime) > 0.08) {
      this.rebuildDebugShadowContour(melt0);
    }
  }

  public resolveMovement(
    currentPos: THREE.Vector3,
    nextPos: THREE.Vector3,
    state: Readonly<TimeMeltSnapshot>
  ): THREE.Vector3 {
    const out = nextPos.clone();
    const limit = ZONE0_LAYOUT.PLAYABLE_HALF_EXTENT;

    if (out.x < -limit && Math.abs(out.z) > WEST_GATE_CONFIG.Z_HALF_WIDTH) {
      out.x = -limit;
    }
    if (out.x > limit && Math.abs(out.z) > EAST_GATE_CONFIG.Z_HALF_WIDTH) {
      out.x = limit;
    }
    if (out.z > limit && Math.abs(out.x) > SOUTH_GATE_CONFIG.X_HALF_WIDTH) {
      out.z = limit;
    }
    // 北門：northGateOpen 時のみ |x| <= 4.5 を通過可能
    if (out.z < -limit) {
      const canPassNorth = this.northGateOpenTarget && Math.abs(out.x) <= NORTH_GATE_CONFIG.X_HALF_WIDTH;
      if (!canPassNorth) {
        out.z = -limit;
      }
    }

    const playerR = PHYSICS.COLLISION_RADIUS;
    for (const col of this.pillarColliders) {
      const dx = out.x - col.x;
      const dz = out.z - col.z;
      const minDist = col.radius + playerR;
      const distSq = dx * dx + dz * dz;
      if (distSq < minDist * minDist) {
        const dist = Math.sqrt(distSq);
        if (dist > 1e-5) {
          out.x = col.x + (dx / dist) * minDist;
          out.z = col.z + (dz / dist) * minDist;
        } else {
          out.z = col.z + minDist;
        }
      }
    }

    const melt0 = state.meltTimes[0];
    const isNextWalkable = (x: number, z: number): boolean => {
      if (!isPointInsideZone0Chasm(x, z)) return true;
      return evaluateZone0ShadowSDF(x, z, melt0) <= 0.0;
    };

    if (!isNextWalkable(out.x, out.z)) {
      if (isNextWalkable(out.x, currentPos.z)) {
        out.z = currentPos.z;
      } else if (isNextWalkable(currentPos.x, out.z)) {
        out.x = currentPos.x;
      } else {
        out.x = currentPos.x;
        out.z = currentPos.z;
      }
    }

    return out;
  }

  public onZoneReset(): void {
    this.goalReached = false;
    this.goalRippleTime = -1;
    this.goalRippleMesh.visible = false;
    if (this.debugGroup.visible) this.rebuildDebugShadowContour(0.0);
  }

  public dispose(): void {
    this.group.traverse((obj) => {
      if (
        obj instanceof THREE.Mesh ||
        obj instanceof THREE.InstancedMesh ||
        obj instanceof THREE.LineSegments
      ) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
  }
}
