import { ZONE_ANCHORS } from '../core/constants';
import type { TimeMeltState } from '../core/TimeMeltState';
import type { ZoneId } from '../core/types';

export interface DebugPanelCallbacks {
  onWarpZone: (zone: ZoneId, x: number, z: number) => void;
  onToggleCollisionOverlay: (visible: boolean) => void;
}

/**
 * 開発・検証用デバッグパネル（?debug=1 時のみDOM生成・双方向ステート同期版）。
 */
export class DebugPanel {
  private readonly root: HTMLDivElement;
  private readonly state: TimeMeltState;
  private readonly callbacks: DebugPanelCallbacks;

  private readonly fpsVal: HTMLSpanElement;
  private readonly backendVal: HTMLSpanElement;
  private readonly drawsVal: HTMLSpanElement;
  private readonly posVal: HTMLSpanElement;
  private readonly zoneVal: HTMLSpanElement;
  private readonly velVal: HTMLSpanElement;
  private readonly flowVal: HTMLSpanElement;
  private readonly meltVals: HTMLSpanElement;
  private readonly meltSlider: HTMLInputElement;
  private readonly meltSliderLabel: HTMLSpanElement;

  private readonly core1Check: HTMLInputElement;
  private readonly core2Check: HTMLInputElement;
  private readonly core3Check: HTMLInputElement;
  private readonly northGateCheck: HTMLInputElement;
  private readonly endingCheck: HTMLInputElement;

  private fpsAccum = 0;
  private fpsFrames = 0;
  private currentFps = 0;
  private sliderDragging = false;

  constructor(
    state: TimeMeltState,
    backendLabel: string,
    callbacks: DebugPanelCallbacks
  ) {
    this.state = state;
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.className = 'debug-panel';
    this.root.innerHTML = `
      <h2>DEBUG MONITOR (?debug=1)</h2>
      <div class="debug-row"><span>Backend</span><span data-id="backend">${backendLabel}</span></div>
      <div class="debug-row"><span>FPS / Draws</span><span><span data-id="fps">60</span> / <span data-id="draws">0</span></span></div>
      <div class="debug-row"><span>Pos (x, z)</span><span data-id="pos">0.0, 22.0</span></div>
      <div class="debug-row"><span>Zone / Vel / Flow</span><span>Z<span data-id="zone">0</span> | <span data-id="vel">0.00</span> | <span data-id="flow">0.00</span></span></div>
      <div class="debug-row"><span>Melt[0..4]</span><span data-id="melts">0.0, 0.0, 0.0, 0.0, 0.0</span></div>

      <div class="debug-section">
        <div class="debug-row"><span>uMeltTime (Manual)</span><span data-id="slider-val">0.00</span></div>
        <input data-id="melt-slider" type="range" min="0" max="16" step="0.05" value="0" />
        <label class="debug-check"><input data-id="lock-melt" type="checkbox" /> Lock auto-melt</label>
      </div>

      <div class="debug-section">
        <div>Zone Anchor Warp</div>
        <div class="debug-btn-grid">
          <button type="button" data-warp="0">Zone 0</button>
          <button type="button" data-warp="1">Zone 1</button>
          <button type="button" data-warp="2">Zone 2</button>
          <button type="button" data-warp="3">Zone 3</button>
          <button type="button" data-warp="4">Zone 4</button>
        </div>
      </div>

      <div class="debug-section">
        <div>Progression Flags</div>
        <label class="debug-check"><input data-core="1" type="checkbox" /> Core 1 (Mercury)</label>
        <label class="debug-check"><input data-core="2" type="checkbox" /> Core 2 (Monolith)</label>
        <label class="debug-check"><input data-core="3" type="checkbox" /> Core 3 (Mirage)</label>
        <label class="debug-check"><input data-id="north-gate" type="checkbox" /> North Gate Open</label>
        <label class="debug-check"><input data-id="ending" type="checkbox" /> Ending / Free Roam</label>
      </div>

      <div class="debug-section">
        <label class="debug-check"><input data-id="wireframe" type="checkbox" /> Show SDF Collision (d &lt;= 0)</label>
      </div>
    `;

    document.body.appendChild(this.root);

    this.fpsVal = this.root.querySelector('[data-id="fps"]')!;
    this.backendVal = this.root.querySelector('[data-id="backend"]')!;
    this.drawsVal = this.root.querySelector('[data-id="draws"]')!;
    this.posVal = this.root.querySelector('[data-id="pos"]')!;
    this.zoneVal = this.root.querySelector('[data-id="zone"]')!;
    this.velVal = this.root.querySelector('[data-id="vel"]')!;
    this.flowVal = this.root.querySelector('[data-id="flow"]')!;
    this.meltVals = this.root.querySelector('[data-id="melts"]')!;
    this.meltSlider = this.root.querySelector('[data-id="melt-slider"]')!;
    this.meltSliderLabel = this.root.querySelector('[data-id="slider-val"]')!;

    this.core1Check = this.root.querySelector('[data-core="1"]') as HTMLInputElement;
    this.core2Check = this.root.querySelector('[data-core="2"]') as HTMLInputElement;
    this.core3Check = this.root.querySelector('[data-core="3"]') as HTMLInputElement;
    this.northGateCheck = this.root.querySelector('[data-id="north-gate"]') as HTMLInputElement;
    this.endingCheck = this.root.querySelector('[data-id="ending"]') as HTMLInputElement;

    this.bindControls();
  }

  private bindControls(): void {
    this.meltSlider.addEventListener('pointerdown', () => {
      this.sliderDragging = true;
    });
    window.addEventListener('pointerup', () => {
      this.sliderDragging = false;
    });
    this.meltSlider.addEventListener('input', () => {
      const val = parseFloat(this.meltSlider.value);
      this.state.setZoneMeltTime(this.state.snapshot.currentZone, val);
      this.meltSliderLabel.textContent = val.toFixed(2);
    });

    const lockCheckbox = this.root.querySelector('[data-id="lock-melt"]') as HTMLInputElement;
    lockCheckbox.addEventListener('change', () => {
      this.state.setMeltTimeOverrideLock(lockCheckbox.checked);
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-warp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const z = Number(btn.dataset.warp) as ZoneId;
        const [ax, az] = ZONE_ANCHORS[z];
        this.callbacks.onWarpZone(z, ax, az);
      });
    });

    const syncCores = () => {
      this.state.progression.coresUnlocked.zone1Mercury = this.core1Check.checked;
      this.state.progression.coresUnlocked.zone2Monolith = this.core2Check.checked;
      this.state.progression.coresUnlocked.zone3Mirage = this.core3Check.checked;
      this.state.syncProgression();
      this.northGateCheck.checked = this.state.progression.northGateOpen;
    };
    this.core1Check.addEventListener('change', syncCores);
    this.core2Check.addEventListener('change', syncCores);
    this.core3Check.addEventListener('change', syncCores);

    this.northGateCheck.addEventListener('change', () => {
      this.state.progression.northGateOpen = this.northGateCheck.checked;
    });
    this.endingCheck.addEventListener('change', () => {
      this.state.progression.endingReached = this.endingCheck.checked;
    });

    const wireCheck = this.root.querySelector('[data-id="wireframe"]') as HTMLInputElement;
    wireCheck.addEventListener('change', () => {
      this.callbacks.onToggleCollisionOverlay(wireCheck.checked);
    });
  }

  public setBackendLabel(label: string): void {
    this.backendVal.textContent = label;
  }

  public update(dt: number, drawCalls: number): void {
    this.fpsAccum += dt;
    this.fpsFrames++;
    if (this.fpsAccum >= 0.25) {
      this.currentFps = Math.round(this.fpsFrames / this.fpsAccum);
      this.fpsAccum = 0;
      this.fpsFrames = 0;
    }

    const snap = this.state.snapshot;
    this.fpsVal.textContent = String(this.currentFps);
    this.drawsVal.textContent = String(drawCalls);
    this.posVal.textContent = `${snap.playerPos.x.toFixed(1)}, ${snap.playerPos.z.toFixed(1)}`;
    this.zoneVal.textContent = String(snap.currentZone);
    this.velVal.textContent = snap.velocity.toFixed(2);
    this.flowVal.textContent = snap.flow.toFixed(2);
    this.meltVals.textContent = snap.meltTimes.map((m) => m.toFixed(1)).join(', ');

    const curMelt = snap.meltTimes[snap.currentZone];
    if (!this.sliderDragging) {
      this.meltSlider.value = Math.min(16, curMelt).toFixed(2);
    }
    this.meltSliderLabel.textContent = curMelt.toFixed(2);

    // インゲーム解放・進行変化をデバッグUIへ双方向同期
    const p = this.state.progression;
    this.core1Check.checked = p.coresUnlocked.zone1Mercury;
    this.core2Check.checked = p.coresUnlocked.zone2Monolith;
    this.core3Check.checked = p.coresUnlocked.zone3Mirage;
    this.northGateCheck.checked = p.northGateOpen;
    this.endingCheck.checked = p.endingReached;
  }

  public dispose(): void {
    this.root.remove();
  }
}
