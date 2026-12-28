import { scopeSelector } from '../bundler/scope-css';

export type Box = { selector: string; role: string; quote: string; canDrill: boolean };
export type Pin = { id: string; selector: string };
export type Picker = ReturnType<typeof installPicker>;

export function installPicker(
  shadow: ShadowRoot, page: HTMLElement, body: HTMLElement, pinLayer: HTMLElement,
  callbacks: {
    annotate: () => boolean;
    spaceHeld: () => boolean;
    hover: (node: Element | null) => void;
    pick: (node: Element) => void;
    pointer: (phase: 'start' | 'move' | 'end', x: number, y: number) => void;
  },
) {
  const lifetime = new AbortController();
  const capture = { capture: true, signal: lifetime.signal };
  const host = shadow.host as HTMLElement;
  let pins: Pin[] = [];
  let pointer: { id: number; x: number; y: number; node: Element; panOnly: boolean; dragged: boolean } | undefined;

  function selectorFor(node: Element): string {
    if (node === body) return 'body';
    if (node === page) return 'html';
    if (node.id) {
      const selector = '#' + CSS.escape(node.id);
      if (page.querySelectorAll(selector).length === 1) return selector;
    }
    const parent = node.parentElement;
    if (!parent || !page.contains(parent)) return 'body';
    const index = Array.from(parent.children).indexOf(node) + 1;
    return selectorFor(parent) + ' > ' + CSS.escape(node.localName) + ':nth-child(' + index + ')';
  }

  function find(selector: string) {
    if (!selector || selector.length > 700) return null;
    try {
      const scoped = scopeSelector(selector);
      return page.matches(scoped) ? page : page.querySelector(scoped);
    } catch { return null; }
  }

  function describe(node: Element): Box {
    const quote = (node.getAttribute('aria-label') || node.textContent?.trim() || node.getAttribute('alt') || node.localName)
      .replace(/\s+/g, ' ').slice(0, 110);
    let role = node.getAttribute('role') || node.localName;
    if (node.matches('strong, b, [data-metric]') && /^[\d\s.%¥+,-]+$/.test(quote)) role = '指标数值';
    else if (node.matches('button, [role=button]')) role = '按钮';
    else if (node.matches('td, th')) role = '单元格';
    else if (node.matches('p, li')) role = '文本';
    return { selector: selectorFor(node), role, quote, canDrill: !!node.parentElement && body.contains(node.parentElement) };
  }

  function hit(event: PointerEvent) {
    const inside = event.composedPath().filter((part): part is Element => part instanceof Element && body.contains(part));
    return inside.find((node) => node.matches('button, a[href], input, select, textarea, [role=button]')) ??
      inside.find((node) => node instanceof SVGSVGElement) ?? inside[0] ?? null;
  }

  function drawPins() {
    const bounds = host.getBoundingClientRect();
    const scale = bounds.width / host.offsetWidth;
    if (!scale) return;
    const badges = pins.flatMap(({ id, selector }) => {
      const rect = find(selector)?.getBoundingClientRect();
      if (!rect?.width || !rect.height || rect.bottom < bounds.top || rect.top > bounds.bottom ||
          rect.right < bounds.left || rect.left > bounds.right) return [];
      const badge = document.createElement('span');
      badge.setAttribute('aria-label', '评论 ' + id);
      badge.textContent = id;
      badge.style.left = Math.max(8, (rect.left - bounds.left) / scale) + 'px';
      badge.style.top = Math.max(13, (rect.top - bounds.top) / scale) + 'px';
      return [badge];
    });
    pinLayer.replaceChildren(...badges);
  }

  function intercept(event: Event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  shadow.addEventListener('pointerdown', (event) => {
    const down = event as PointerEvent;
    if (down.button !== 0 || !down.isPrimary || (!callbacks.annotate() && !callbacks.spaceHeld())) return;
    const node = hit(down);
    if (!node) return;
    pointer = { id: down.pointerId, x: down.clientX, y: down.clientY, node, panOnly: callbacks.spaceHeld(), dragged: false };
    host.setPointerCapture(down.pointerId);
    intercept(down);
    callbacks.pointer('start', down.clientX, down.clientY);
  }, capture);
  // Captured events target the host once a drag leaves the painted content.
  host.addEventListener('pointermove', (event) => {
    if (pointer?.id === event.pointerId) {
      pointer.dragged ||= Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) >= 5;
      if (pointer.dragged) callbacks.pointer('move', event.clientX, event.clientY);
      intercept(event);
    } else if (callbacks.annotate()) callbacks.hover(hit(event));
  }, capture);
  host.addEventListener('pointerleave', () => callbacks.hover(null), capture);
  const end = (event: PointerEvent) => {
    if (pointer?.id !== event.pointerId) return;
    const { dragged, node, panOnly, x, y } = pointer;
    pointer = undefined;
    intercept(event);
    const distance = Math.hypot(event.clientX - x, event.clientY - y);
    if (distance >= 5) callbacks.pointer('move', event.clientX, event.clientY);
    callbacks.pointer('end', event.clientX, event.clientY);
    if (event.type === 'pointerup' && !dragged && !panOnly && distance < 5) callbacks.pick(node);
  };
  host.addEventListener('pointerup', end, capture);
  host.addEventListener('pointercancel', end, capture);
  host.addEventListener('lostpointercapture', end, capture);
  shadow.addEventListener('click', (event) => {
    if (callbacks.annotate() || callbacks.spaceHeld()) {
      intercept(event);
      return;
    }
    const link = event.composedPath().find((node): node is Element => node instanceof Element && node.matches('a[href],area[href]'));
    if (link) event.preventDefault();
  }, capture);
  shadow.addEventListener('click', (event) => {
    if (!event.defaultPrevented) return;
    const link = event.composedPath().find((node): node is Element => node instanceof Element && node.matches('a[href^="#"]'));
    const href = link?.getAttribute('href')?.slice(1);
    if (href) find('#' + CSS.escape(href))?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, { signal: lifetime.signal });
  shadow.addEventListener('submit', (event) => {
    if (callbacks.annotate()) intercept(event);
    else event.preventDefault();
  }, capture);
  shadow.addEventListener('scroll', drawPins, capture);
  shadow.addEventListener('input', drawPins, { signal: lifetime.signal });
  const resize = new ResizeObserver(drawPins);
  resize.observe(body);

  return {
    describe, find, selectorFor,
    setPins(next: Pin[]) { pins = next; drawPins(); },
    dispose() { lifetime.abort(); resize.disconnect(); },
  };
}
