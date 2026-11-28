import * as THREE from 'three/webgpu';
import { NORTH_GATE_CONFIG, ZONE4_LAYOUT } from '../../core/constants';
import type { IZoneModule, TimeMeltSnapshot } from '../../core/types';
import { createZone4GridFluidMaterial } from '../shaders/gridFluidNode';

export interface Zone4Callbacks {
  onSingularityReached: () => void;
}

interface ParticleSeed {
  x: number;
  z: number;
  phaseOffset: number;
  speed: number;
  maxHeight: number;
}

/**
 * Zone 4：流体へ相転移するグリッド空間（北・最深部 / GC最適化＆自由鑑賞フリーズ修正版）。
 */
export class Zone4GridFluid implements IZoneModule {
  public readonly id = 4 as const;
  public readonly group = new THREE.Group();
  public readonly anchorPosition = new THREE.Vector3(
    ZONE4_LAYOUT.ANCHOR_X,
    0,
    ZONE4_LAYOUT.ANCHOR_Z
  );

  private readonly callbacks: Zone4Callbacks;
  private readonly uPhase: { value: number };
  private singularityTriggered = false;
  private isEndingCutscene = false;
  private permanentAurora = false;
  private cutscenePhaseTarget = 0;
  private cutsceneAnimClock = 0;

  private readonly particles: THREE.InstancedMesh;
  private readonly seeds: ParticleSeed[] = [];
  private readonly dummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();

  // フレーム毎のGC負荷をゼロにするための事前確保カラー定数
  private readonly cGrid = new THREE.Color(0xbfeaff);
  private readonly cCyan = new THREE.Color(0x14b8fa);
  private readonly cMagenta = new THREE.Color(0xd938c7);
  private readonly cAmber = new THREE.Color(0xffa640);

  private readonly floatingCubes: THREE.Mesh[] = [];
  private readonly singularityGroup = new THREE.Group();
  private readonly singularityCore: THREE.Mesh;
  private readonly singularityRings: THREE.Mesh[] = [];

  constructor(isMobile: boolean, callbacks: Zone4Callbacks) {
    this.callbacks = callbacks;

    const segs = isMobile ? 80 : 160;
    const floorGeo = new THREE.PlaneGeometry(70, 70, segs, segs);
    floorGeo.rotateX(-Math.PI / 2);
    const { material: floorMat, uPhase } = createZone4GridFluidMaterial();
    this.uPhase = uPhase;
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.position.set(0, 0, -72);
    this.group.add(floorMesh);

    const particleCount = isMobile ? 900 : 1600;
    const pGeo = new THREE.OctahedronGeometry(0.085, 0);
    const pMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
    });
    this.particles = new THREE.InstancedMesh(pGeo, pMat, particleCount);

    const gridCols = Math.ceil(Math.sqrt(particleCount));
    const span = 64;
    for (let i = 0; i < particleCount; i++) {
      const gx = i % gridCols;
      const gz = Math.floor(i / gridCols);
      const x = -span * 0.5 + (gx / (gridCols - 1)) * span;
      const z = -72 - span * 0.5 + (gz / (gridCols - 1)) * span;
      const h1 = Math.abs(Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1;
      const h2 = Math.abs(Math.sin(x * 39.346 + z * 11.135) * 24634.6345) % 1;
      this.seeds.push({
        x,
        z,
        phaseOffset: h1 * Math.PI * 2,
        speed: 0.35 + h2 * 0.65,
        maxHeight: 3.5 + h1 * 11.0,
      });

      this.dummy.position.set(x, 0.05, z);
      this.dummy.scale.setScalar(0.5);
      this.dummy.updateMatrix();
      this.particles.setMatrixAt(i, this.dummy.matrix);
      this.particles.setColorAt(i, this.cGrid);
    }
    this.particles.instanceMatrix.needsUpdate = true;
    if (this.particles.instanceColor) this.particles.instanceColor.needsUpdate = true;
    this.group.add(this.particles);

    const cubeGeo = new THREE.BoxGeometry(2.4, 2.4, 2.4);
    const cubeEdges = new THREE.EdgesGeometry(cubeGeo);
    const cubeMat = new THREE.LineBasicMaterial({ color: 0xbfeaff, transparent: true, opacity: 0.45 });
    const cubeCoords: Array<[number, number, number]> = [
      [-18, 6.5, -54], [18, 7.2, -56],
      [-22, 8.5, -76], [22, 7.8, -78],
      [-14, 9.2, -96], [14, 8.6, -96],
    ];
    for (const [x, y, z] of cubeCoords) {
      const m = new THREE.Mesh(
        cubeGeo,
        new THREE.MeshBasicMaterial({ color: 0x05060a, transparent: true, opacity: 0.25 })
      );
      m.add(new THREE.LineSegments(cubeEdges, cubeMat));
      m.position.set(x, y, z);
      this.group.add(m);
      this.floatingCubes.push(m);
    }

    this.singularityGroup.position.set(ZONE4_LAYOUT.SINGULARITY_X, 2.4, ZONE4_LAYOUT.SINGULARITY_Z);
    this.singularityCore = new THREE.Mesh(
      new THREE.IcosahedronGeometry(1.05, 1),
      new THREE.MeshBasicMaterial({ color: 0xffffff })
    );
    this.singularityGroup.add(this.singularityCore);

    const ringColors = [0x14b8fa, 0xd938c7, 0xffa640];
    ringColors.forEach((hex, idx) => {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(1.7 + idx * 0.55, 0.03, 10, 64),
        new THREE.MeshBasicMaterial({ color: hex })
      );
      ring.rotation.set(0.6 * (idx + 1), 0.4 * idx, 0.2 * idx);
      this.singularityGroup.add(ring);
      this.singularityRings.push(ring);
    });
    this.group.add(this.singularityGroup);
  }

  public get phase(): number {
    return this.uPhase.value;
  }

  /** 8秒エンディング演出中のみ true にし、終了後は false に戻すことで自由鑑賞モードの静止凍結を厳守 */
  public setEndingCutsceneState(active: boolean, phaseTarget: number): void {
    this.isEndingCutscene = active;
    this.cutscenePhaseTarget = phaseTarget;
  }

  public setPermanentAurora(enabled: boolean): void {
    this.permanentAurora = enabled;
    if (enabled && !this.isEndingCutscene) {
      this.uPhase.value = 1.0;
    }
  }

  public update(dt: number, state: Readonly<TimeMeltSnapshot>): void {
    const melt4 = state.meltTimes[4];

    let targetPhase: number;
    if (this.isEndingCutscene) {
      targetPhase = this.cutscenePhaseTarget;
    } else if (this.permanentAurora) {
      targetPhase = 1.0;
    } else {
      const depthT = Math.max(0, Math.min(1, (-39 - state.playerPos.z) / 45.0));
      const meltT = Math.max(0, Math.min(1, melt4 / 10.0));
      targetPhase = Math.max(0, Math.min(1, meltT * 0.55 + depthT * 0.35 + state.flow * 0.25));
    }

    // 自由鑑賞モード中でも静止時 (v === 0) は完全凍結し、エンディング演出中のみ自動進行
    const activeAnim = state.velocity > 0 || this.isEndingCutscene;
    if (activeAnim) {
      this.uPhase.value += (targetPhase - this.uPhase.value) * Math.min(1, dt * 2.5);
    }

    const phase = this.uPhase.value;

    if (activeAnim) {
      if (this.isEndingCutscene) {
        this.cutsceneAnimClock += dt;
      }
      const spin = this.isEndingCutscene ? 1.2 : 0.4 + state.velocity * 1.4;
      this.floatingCubes.forEach((c, idx) => {
        c.rotation.x += dt * 0.25 * spin * (idx % 2 === 0 ? 1 : -1);
        c.rotation.y += dt * 0.35 * spin;
      });
      this.singularityRings.forEach((r, idx) => {
        r.rotation.x += dt * (0.5 + idx * 0.25) * spin;
        r.rotation.y -= dt * (0.4 + idx * 0.2) * spin;
      });
    }

    if ((state.zoneWeights[4] > 0.05 || this.isEndingCutscene) && activeAnim) {
      const t = state.activeTime + this.cutsceneAnimClock;

      for (let i = 0; i < this.seeds.length; i++) {
        const s = this.seeds[i];
        const cycle = (t * s.speed * 0.28 + s.phaseOffset) % 1.0;
        const lift = cycle * s.maxHeight * phase;
        const swirlAngle = s.phaseOffset + t * 0.65;
        const swirlR = phase * 2.2 * Math.sin(cycle * Math.PI);
        const px = s.x + Math.cos(swirlAngle) * swirlR;
        const pz = s.z + Math.sin(swirlAngle) * swirlR;

        this.dummy.position.set(px, 0.06 + lift, pz);
        const sc = (0.35 + phase * 1.15) * Math.sin(Math.min(1, cycle + 0.08) * Math.PI);
        this.dummy.scale.setScalar(Math.max(0.05, sc));
        this.dummy.updateMatrix();
        this.particles.setMatrixAt(i, this.dummy.matrix);

        if (phase < 0.15) {
          this.tmpColor.copy(this.cGrid);
        } else {
          const band = (s.phaseOffset / (Math.PI * 2) + cycle * 0.4) % 1.0;
          if (band < 0.33) this.tmpColor.copy(this.cCyan).lerp(this.cMagenta, band * 3);
          else if (band < 0.66) this.tmpColor.copy(this.cMagenta).lerp(this.cAmber, (band - 0.33) * 3);
          else this.tmpColor.copy(this.cAmber).lerp(this.cCyan, (band - 0.66) * 3);
          this.tmpColor.lerp(this.cGrid, Math.max(0, 1 - phase * 1.4));
        }
        this.particles.setColorAt(i, this.tmpColor);
      }
      this.particles.instanceMatrix.needsUpdate = true;
      if (this.particles.instanceColor) this.particles.instanceColor.needsUpdate = true;
    }

    if (!this.singularityTriggered && state.currentZone === 4) {
      const dist = Math.hypot(
        state.playerPos.x - ZONE4_LAYOUT.SINGULARITY_X,
        state.playerPos.z - ZONE4_LAYOUT.SINGULARITY_Z
      );
      if (dist <= ZONE4_LAYOUT.SINGULARITY_RADIUS) {
        this.singularityTriggered = true;
        this.callbacks.onSingularityReached();
      }
    }
  }

  public resolveMovement(
    _currentPos: THREE.Vector3,
    nextPos: THREE.Vector3,
    _state: Readonly<TimeMeltSnapshot>
  ): THREE.Vector3 {
    const out = nextPos.clone();
    out.x = Math.max(-ZONE4_LAYOUT.PLAYABLE_X_HALF, Math.min(ZONE4_LAYOUT.PLAYABLE_X_HALF, out.x));
    out.z = Math.max(ZONE4_LAYOUT.PLAYABLE_Z_MIN, out.z);
    if (out.z > ZONE4_LAYOUT.PLAYABLE_Z_MAX && Math.abs(out.x) > NORTH_GATE_CONFIG.X_HALF_WIDTH) {
      out.z = ZONE4_LAYOUT.PLAYABLE_Z_MAX;
    }
    return out;
  }

  public onZoneReset(): void {
    if (!this.isEndingCutscene && !this.permanentAurora) {
      this.uPhase.value = 0.0;
    }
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
