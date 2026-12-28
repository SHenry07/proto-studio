import { element, toast, type Finding, type Host, type Screen, type Target, type Viewport } from '../bridge/mira';
import { packScreen, readScreens, type PackedScreen } from '../bundler/pack';
import { runPrototype } from '../bundler/sandbox';
import { scopeStyles } from '../bundler/scope-css';
import { inspectDesign } from '../check/design-inspector';
import { installPicker, type Picker } from '../picker/shadow-picker';
import { PanZoom } from './pan-zoom';

const devices = ['phone', 'desktop'] as const;
const dimensions = { phone: { width: 390, height: 752 }, desktop: { width: 1280, height: 800 } };
const viewportStyle = `
:host { all: initial; display: block; color-scheme: light; background: #ffffff; color: #111827; }
.proto-html { position: relative; width: 100%; height: 100%; overflow: auto; overscroll-behavior: contain; background: #ffffff; font: 16px serif; }
.proto-body { display: flow-root; margin: 8px; }
.proto-pin-layer { pointer-events: none; position: absolute; inset: 0; z-index: 2147483646; }
.proto-pin-layer span {
  position: absolute; transform: translate(-35%, -75%); padding: 3px 6px; border-radius: 8px;
  background: #235bc6; border: 1px solid #fff8; color: white; font: 700 12px system-ui;
  box-shadow: 0 2px 5px #0005;
}
`;

type Frame = { el: HTMLElement; page: HTMLElement; body: HTMLElement; viewport: Viewport; picker: Picker; dispose: () => void };
type Pick = { frame: Frame; node: Element };
type Metrics = Finding & { viewport: Viewport };

export class Stage {
  readonly canvas = element('canvas-stage');
  readonly pan = new PanZoom(this.canvas, () => this.layoutOverlays());
  screens: Screen[] = [];
  active?: Screen;
  missing: string[] = [];
  private state = 'default';
  private mode = 'annotate';
  private viewport: Viewport | 'dual' = 'dual';
  private frames: Frame[] = [];
  private generation = 0;
  private refreshRequest = 0;
  private revision = 0;
  private pick?: Pick;
  private hover?: Pick;
  private located?: Pick;
  private spaceHeld = false;
  private pinTargets: Array<Target & { id: string }> = [];

  constructor(private host: Host, readonly name: string, private addComment: (target: Target, text: string) => void) {
    element('active-file-tab').textContent = name;
    const canvas = this.canvas;
    if (matchMedia('(max-width: 600px)').matches) this.setViewport('phone');
    const list = element('entry-popover');
    const entry = element('btn-entry-pill');
    const showEntry = (show: boolean) => {
      list.hidden = !show;
      entry.setAttribute('aria-expanded', String(show));
    };
    entry.onclick = () => showEntry(list.hidden);
    element('entry-screen-list').onclick = (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-pick-screen]');
      const screen = this.screens.find(({ id }) => id === button?.dataset.pickScreen);
      if (screen) void this.show(screen).finally(() => showEntry(false));
    };
    for (const button of element('state-mini-row').querySelectorAll<HTMLButtonElement>('button')) {
      button.onclick = () => {
        this.state = button.dataset.st ?? 'default';
        if (this.active) void this.show(this.active, true).finally(() => showEntry(false));
      };
    }
    element('btn-pick-close').onclick = () => this.closePick();
    element('btn-drill').onclick = () => {
      const pick = this.pick;
      if (pick?.node.parentElement && pick.frame.body.contains(pick.node.parentElement)) {
        this.openPick({ frame: pick.frame, node: pick.node.parentElement });
      }
    };
    element<HTMLFormElement>('pick-form').onsubmit = (event) => {
      event.preventDefault();
      const input = element<HTMLInputElement>('pick-input');
      const text = input.value.trim();
      if (!text || !this.pick || !this.active) {
        element('pick-err').hidden = false;
        input.focus();
        return;
      }
      const { node, frame } = this.pick;
      const box = frame.picker.describe(node);
      const { file, id } = this.active;
      this.addComment({ file, screen: id, viewport: frame.viewport, selector: box.selector, role: box.role, quote: box.quote }, text);
      this.closePick();
    };
    canvas.addEventListener('wheel', (event) => {
      const target = event.target as HTMLElement;
      if (target.closest('.popover')) return;
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      this.pan.scale(Math.exp(-0.0018 * event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1)),
        event.clientX - rect.left, event.clientY - rect.top);
    }, { passive: false });

    let topPointer: number | null = null;
    canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || (event.target as HTMLElement).closest('button, input, .popover, .proto-viewport')) return;
      topPointer = event.pointerId;
      canvas.setPointerCapture(event.pointerId);
      showEntry(false);
      this.closePick();
      this.pan.pointer('start', event.clientX, event.clientY);
    });
    for (const name of ['pointermove', 'pointerup', 'pointercancel'] as const) {
      canvas.addEventListener(name, (event) => {
        if (topPointer !== event.pointerId) return;
        const moving = name === 'pointermove';
        this.pan.pointer(moving ? 'move' : 'end', event.clientX, event.clientY);
        if (!moving) topPointer = null;
      });
    }
    function isTyping(event: KeyboardEvent) {
      return event.composedPath().some((part) =>
        part instanceof Element && part.matches('input, textarea, select, button, [contenteditable]'));
    }
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { this.closePick(); showEntry(false); }
      if (event.code === 'Space' && !isTyping(event)) {
        event.preventDefault();
        this.setSpace(true);
      }
    });
    window.addEventListener('keyup', (event) => { if (event.code === 'Space') this.setSpace(false); });
    window.addEventListener('blur', () => this.setSpace(false));
    window.addEventListener('pagehide', () => this.frames.forEach((frame) => frame.dispose()), { once: true });
    new ResizeObserver(() => {
      if (this.pan.fitted) this.pan.fit();
      else this.layoutOverlays();
    }).observe(canvas);
  }

  async refresh() {
    const request = ++this.refreshRequest;
    try {
      const screens = await readScreens(this.host, this.name);
      if (request !== this.refreshRequest) return;
      this.screens = screens;
      const desired = screens.find(({ id }) => id === this.active?.id) ?? screens[0];
      await this.show(desired, !!this.active);
    } catch (error) {
      if (request === this.refreshRequest) this.failure(error);
    }
  }

  private failure(error: unknown) {
    const raw = error instanceof Error ? error.message : '无法读取此原型。';
    if (this.frames.length) toast('更新失败，已保留当前预览。' + raw);
    else {
      const status = element('stage-status');
      status.textContent = raw;
      status.hidden = false;
    }
  }

  async show(screen: Screen, keepState = false) {
    if (!keepState) this.state = 'default';
    const gen = ++this.generation;
    const state = this.state;
    try {
      const packed = await packScreen(this.host, /\.proto\.json$/i.test(this.name), screen, state);
      if (gen !== this.generation) return false;
      const replacements = devices.map((viewport) => this.prepareFrame(viewport, packed));
      const initial = !this.frames.length;
      this.closePick();
      for (const frame of this.frames) frame.dispose();
      this.frames = replacements.map(({ frame }) => frame);
      this.active = screen;
      this.missing = packed.missing;
      for (const { frame, start } of replacements) {
        element('artboard-' + frame.viewport).replaceChildren(frame.el);
        start();
      }
      this.syncPins();
      if (initial) this.pan.fit();
      element('stage-status').hidden = true;
      element('rev-num').textContent = String(++this.revision);
      this.updateEntry();
      return true;
    } catch (error) {
      if (gen === this.generation) this.failure(error);
      return false;
    }
  }

  private prepareFrame(viewport: Viewport, packed: PackedScreen) {
    const size = dimensions[viewport];
    const el = document.createElement('div');
    el.className = 'proto-viewport';
    const shadow = el.attachShadow({ mode: 'open' });
    const css = document.createElement('style');
    css.textContent = viewportStyle + packed.styles.map(({ text, media }) =>
      scopeStyles(media && media !== 'all' ? '@media ' + media + ' {\n' + text + '\n}' : text, size)).join('\n');
    const page = document.createElement('div');
    const body = document.createElement('div');
    for (const [target, source, className] of [[page, packed.root, 'proto-html'], [body, packed.body, 'proto-body']] as const) {
      for (const { name, value } of Array.from(source.attributes)) target.setAttribute(name, value);
      target.classList.add(className);
      target.dataset.dshState = target.dataset.state = packed.state;
    }
    body.append(...Array.from(packed.body.childNodes, (node) => document.importNode(node, true)));
    page.append(body);
    const pins = document.createElement('div');
    pins.className = 'proto-pin-layer';
    shadow.append(css, page, pins);
    let stopScripts: (() => void) | undefined;
    const picker = installPicker(shadow, page, body, pins, {
      annotate: () => this.mode === 'annotate',
      spaceHeld: () => this.spaceHeld,
      hover: (node) => {
        this.hover = node ? { frame, node } : undefined;
        this.layoutOverlays();
      },
      pick: (node) => this.openPick({ frame, node }),
      pointer: (phase, x, y) => {
        if (phase === 'start') this.closePick();
        this.pan.pointer(phase, x, y);
      },
    });
    const frame: Frame = { el, viewport, page, body, picker, dispose: () => { picker.dispose(); stopScripts?.(); } };
    return { frame, start: () => { stopScripts = runPrototype(el, page, body, size, packed); } };
  }

  private updateEntry() {
    if (!this.active) return;
    element('entry-pill-title').textContent = this.active.file;
    const index = this.screens.findIndex(({ id }) => id === this.active?.id);
    element('entry-pill-sub').textContent = (index + 1) + ' / ' + this.screens.length + ' ▾';
    const list = element('entry-screen-list');
    list.replaceChildren();
    for (const screen of this.screens) {
      const button = document.createElement('button');
      button.className = 'menu-item';
      button.textContent = screen.title;
      button.title = screen.file;
      button.dataset.pickScreen = screen.id;
      button.setAttribute('aria-pressed', String(screen.id === this.active.id));
      list.append(button);
    }
    for (const button of element('state-mini-row').querySelectorAll<HTMLButtonElement>('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.st === this.state));
    }
  }

  setMode(mode: 'annotate' | 'play') {
    this.mode = mode;
    this.canvas.dataset.mode = mode;
    element('btn-mode-annotate').setAttribute('aria-pressed', String(mode === 'annotate'));
    element('btn-mode-play').setAttribute('aria-pressed', String(mode === 'play'));
    this.closePick();
  }

  setViewport(viewport: Viewport | 'dual') {
    this.viewport = viewport;
    for (const device of devices) element('col-' + device).classList.toggle('off-canvas', viewport !== 'dual' && viewport !== device);
    this.closePick();
    this.pan.fit();
  }

  setPins(items: Array<Target & { id: string }>) {
    this.pinTargets = items;
    this.syncPins();
  }

  private syncPins() {
    for (const frame of this.frames) {
      frame.picker.setPins(this.pinTargets.filter((pin) => pin.screen === this.active?.id && pin.viewport === frame.viewport));
    }
  }

  private setSpace(active: boolean) {
    this.spaceHeld = active;
  }

  async focus(target: Target) {
    const screen = this.screens.find(({ id }) => id === target.screen) ?? this.screens.find(({ file }) => file === target.file);
    if (!screen) { toast('找不到标记对应的页面。'); return; }
    if (this.active?.id !== screen.id && !await this.show(screen)) return;
    if (this.viewport !== 'dual' && this.viewport !== target.viewport) this.setViewport(target.viewport);
    const frame = this.frames.find(({ viewport }) => viewport === target.viewport);
    const node = frame?.picker.find(target.selector || 'body');
    if (!frame || !node) { toast('未找到目标元素，已打开对应页面。'); return; }
    node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    this.closePick();
    this.located = { frame, node };
    const rect = this.bounds(node);
    this.pan.focus(rect.x + rect.width / 2, rect.y + rect.height / 2);
  }

  inspect(): Metrics[] {
    return this.frames.flatMap(({ el, page, body, viewport, picker }) =>
      inspectDesign(el, page, body, dimensions[viewport].width, picker.selectorFor)
        .map((finding) => ({ ...finding, viewport })));
  }

  private bounds(node: Element) {
    const canvas = this.canvas.getBoundingClientRect();
    const { left, top, width, height } = node.getBoundingClientRect();
    return { x: left - canvas.left, y: top - canvas.top, width, height };
  }

  private layoutOverlays() {
    const draw = (id: string, item?: Pick) => {
      const outline = element(id);
      outline.hidden = !item?.node.isConnected;
      if (!item?.node.isConnected) return undefined;
      const { x, y, width, height } = this.bounds(item.node);
      Object.assign(outline.style, { left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' });
      return { x, y, width, height };
    };
    draw('hover-outline', this.pick || this.located ? undefined : this.hover);
    element('hover-badge').textContent = this.hover ? this.hover.frame.picker.describe(this.hover.node).role.slice(0, 48) : '';
    const bounds = draw('selected-outline', this.pick ?? this.located);
    if (bounds && this.pick) {
      const card = element('pick-card');
      const width = this.canvas.clientWidth;
      const height = this.canvas.clientHeight;
      const below = bounds.y + bounds.height + 9;
      const top = below + card.offsetHeight <= height - 56 ? below : bounds.y - card.offsetHeight - 9;
      card.style.left = Math.max(8, Math.min(width - card.offsetWidth - 8, bounds.x + bounds.width + 7)) + 'px';
      card.style.top = Math.max(8, Math.min(height - card.offsetHeight - 8, top)) + 'px';
    }
  }

  private openPick(pick: Pick) {
    const previous = this.pick;
    this.pick = pick;
    this.located = undefined;
    const { role, quote, canDrill } = pick.frame.picker.describe(pick.node);
    const label = role.slice(0, 40) + ' · ' + quote.slice(0, 110);
    const tag = element('pick-target-tag');
    tag.textContent = label;
    tag.title = label;
    element('drill-group').hidden = !canDrill;
    element('pick-card').hidden = false;
    const input = element<HTMLInputElement>('pick-input');
    if (!previous) input.value = '';
    element('pick-err').hidden = true;
    this.layoutOverlays();
    input.focus({ preventScroll: true });
  }

  private closePick() {
    this.pick = this.hover = this.located = undefined;
    element('pick-card').hidden = true;
    this.layoutOverlays();
  }
}
