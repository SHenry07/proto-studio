import { element } from '../bridge/mira';

export class PanZoom {
  x = 0;
  y = 0;
  zoom = 1;
  fitted = true;
  private drag?: { x: number; y: number; panX: number; panY: number; active: boolean };
  private world = element('stage-world');

  constructor(readonly stage: HTMLElement, private onMove: () => void) {}

  draw() {
    this.world.style.transform = 'translate3d(' + this.x + 'px,' + this.y + 'px,0) scale(' + this.zoom + ')';
    this.stage.style.backgroundPosition = Math.round(this.x) + 'px ' + Math.round(this.y) + 'px';
    const step = 28 * this.zoom;
    this.stage.style.backgroundSize = step + 'px ' + step + 'px';
    element('btn-zoom-reset').textContent = Math.round(this.zoom * 100) + '%';
    this.onMove();
  }

  fit() {
    const w = this.world.offsetWidth;
    const h = this.world.offsetHeight;
    if (!w || !h) return;
    this.zoom = Math.max(0.3, Math.min(1, (this.stage.clientWidth - 48) / w, (this.stage.clientHeight - 130) / h));
    this.x = (this.stage.clientWidth - w * this.zoom) / 2;
    this.y = Math.max(57, (this.stage.clientHeight - h * this.zoom) / 2 - 8);
    this.fitted = true;
    this.draw();
  }

  scale(factor: number, x = this.stage.clientWidth / 2, y = this.stage.clientHeight / 2) {
    const next = Math.max(0.3, Math.min(1.8, this.zoom * factor));
    this.x = x - (x - this.x) * (next / this.zoom);
    this.y = y - (y - this.y) * (next / this.zoom);
    this.zoom = next;
    this.fitted = false;
    this.draw();
  }

  focus(x: number, y: number) {
    this.x += this.stage.clientWidth / 2 - x;
    this.y += this.stage.clientHeight / 2 - y;
    this.fitted = false;
    this.draw();
  }

  pointer(phase: 'start' | 'move' | 'end', x: number, y: number) {
    if (phase === 'start') this.drag = { x, y, panX: this.x, panY: this.y, active: false };
    if (phase === 'move' && this.drag && (this.drag.active || Math.hypot(x - this.drag.x, y - this.drag.y) >= 5)) {
      this.drag.active = true;
      this.x = this.drag.panX + x - this.drag.x;
      this.y = this.drag.panY + y - this.drag.y;
      this.fitted = false;
      this.stage.classList.add('is-dragging');
      this.draw();
    }
    if (phase === 'end') {
      this.drag = undefined;
      this.stage.classList.remove('is-dragging');
    }
  }
}
