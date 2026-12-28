import 'ses';
import { stripUnsafe } from './pack';
import { matchesMedia, scopeSelector } from './scope-css';

const nodeFields = new Set([
  'id', 'className', 'textContent', 'innerText', 'value', 'checked', 'disabled', 'hidden',
  'selected', 'selectedIndex', 'tabIndex', 'title', 'type', 'name', 'placeholder',
  'scrollLeft', 'scrollTop', 'open', 'currentTime',
]);
const nodeReads = new Set([
  'localName', 'tagName', 'nodeName', 'nodeType', 'childElementCount', 'isConnected',
  'scrollWidth', 'scrollHeight', 'clientWidth', 'clientHeight', 'offsetWidth', 'offsetHeight',
]);
const nodeLinks = new Set([
  'parentNode', 'parentElement', 'firstChild', 'lastChild', 'firstElementChild', 'lastElementChild',
  'previousSibling', 'nextSibling', 'previousElementSibling', 'nextElementSibling',
]);
type Handle = object;
const contentTags = new Set(['style', 'script', 'link', 'meta']);
const eventFields = new Set([
  'type', 'key', 'code', 'button', 'buttons', 'pointerId', 'pointerType', 'altKey', 'ctrlKey',
  'shiftKey', 'metaKey', 'repeat', 'bubbles', 'cancelable', 'defaultPrevented', 'inputType', 'data',
]);

let secured = false;

export function runPrototype(
  host: HTMLElement, root: HTMLElement, body: HTMLElement,
  size: { width: number; height: number },
  page: { state: string; scripts: Array<{ text: string; deferred: boolean }> },
) {
  const lifetime = new AbortController();
  const timers = new Map<number, (id: number) => void>();
  const owners = new WeakSet<Node>();
  const handles = new WeakMap<Node, object>();
  const nodes = new WeakMap<Handle, Node>();
  const rawEvents = new WeakMap<Handle, Event>();
  const callbacks = new WeakMap<Function, WeakMap<EventTarget, EventListener>>();
  const onerror = () => console.warn('原型脚本执行失败，静态预览仍可使用。');
  const blocked = () => { throw new Error('画框禁止外部访问。'); };
  const allowed = (node: Node | null): node is Node => !!node && (root.contains(node) || owners.has(node));
  const makeOwned = (node: Node) => {
    owners.add(node);
    return node;
  };
  let ready = 'loading';
  let win: Record<string, unknown>;
  let doc: Record<string, unknown>;

  function run(callback: Function, self: unknown, args: unknown[]) {
    if (lifetime.signal.aborted) return;
    try { Reflect.apply(callback, self, args); } catch { onerror(); }
  }

  function listener(target: EventTarget, callback: Function, self: unknown) {
    let targets = callbacks.get(callback);
    if (!targets) callbacks.set(callback, targets = new WeakMap());
    let wrapped = targets.get(target);
    if (!wrapped) targets.set(target, wrapped = (event) => run(callback, self, [eventFacade(event)]));
    return wrapped;
  }

  function add(target: EventTarget, self: unknown, type: string, callback: unknown, options?: boolean | AddEventListenerOptions) {
    if (typeof callback !== 'function' || lifetime.signal.aborted) return;
    const opts = typeof options === 'object' && options ? options : { capture: options };
    target.addEventListener(type, listener(target, callback, self), {
      capture: !!opts.capture, once: !!opts.once, passive: opts.passive, signal: lifetime.signal,
    });
  }

  function remove(target: EventTarget, type: string, callback: unknown, options?: boolean | EventListenerOptions) {
    if (typeof callback !== 'function') return;
    const wrapped = callbacks.get(callback)?.get(target);
    if (wrapped) target.removeEventListener(type, wrapped, typeof options === 'object' ? !!options?.capture : !!options);
  }

  function relativeRect(el: Element) {
    const bounds = host.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    const scale = bounds.width / size.width || 1;
    const x = (rect.left - bounds.left) / scale;
    const y = (rect.top - bounds.top) / scale;
    const width = rect.width / scale;
    const height = rect.height / scale;
    return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height };
  }

  function eventFacade(event: Event) {
    const data: Record<string, unknown> = Object.create(null);
    const fields = event as unknown as Record<string, unknown>;
    for (const key of eventFields) {
      const value = fields[key];
      if (value == null || ['number', 'boolean', 'string'].includes(typeof value)) data[key] = value;
    }
    data.target = handle(event.target as Node);
    data.currentTarget = handle(event.currentTarget as Node);
    data.relatedTarget = handle(fields.relatedTarget as Node);
    data.composedPath = () => event.composedPath().filter((node): node is Node => node instanceof Node && allowed(node)).map(handle);
    data.preventDefault = () => event.preventDefault();
    data.stopPropagation = () => event.stopPropagation();
    data.stopImmediatePropagation = () => event.stopImmediatePropagation();
    if (event instanceof MouseEvent) {
      const rect = host.getBoundingClientRect();
      const scale = rect.width / size.width || 1;
      data.clientX = (event.clientX - rect.left) / scale;
      data.clientY = (event.clientY - rect.top) / scale;
    }
    return data;
  }

  function safeMarkup(markup: string) {
    const parsed = new DOMParser().parseFromString('<template>' + markup + '</template>', 'text/html');
    const content = parsed.querySelector('template')!.content;
    stripUnsafe(content);
    for (const el of content.querySelectorAll([...contentTags, 'svg use'].join(','))) el.remove();
    for (const el of content.querySelectorAll('*')) {
      for (const { name, value } of Array.from(el.attributes)) {
        if (!safeAttribute(name, value)) el.removeAttribute(name);
      }
    }
    const imported = root.ownerDocument.importNode(content, true);
    imported.querySelectorAll('*').forEach(makeOwned);
    return imported;
  }

  function safeAttribute(name: string, value: string) {
    const key = name.toLowerCase();
    if (/^(?:on|xmlns)|^(?:is|srcdoc|autofocus|action|formaction|ping|srcset|http-equiv)$/.test(key)) return false;
    if (/^javascript:/i.test(value.replace(/[\u0000-\u0020\u007f]/g, ''))) return false;
    return !/^(?:src|href|xlink:href|poster|background|data)$/.test(key) || /^(?:#|data:image\/)/i.test(value);
  }

  function safeStyle(style: CSSStyleDeclaration, writable: boolean) {
    return new Proxy(Object.create(null), {
      get(_, key) {
        if (key === 'getPropertyValue') return (name: string) => style.getPropertyValue(name);
        if (writable && key === 'setProperty') return (name: string, value: string, priority?: string) => style.setProperty(name, value, priority);
        if (writable && key === 'removeProperty') return (name: string) => style.removeProperty(name);
        const value = Reflect.get(style, key);
        return typeof value === 'string' || typeof value === 'number' ? value : undefined;
      },
      set(_, key, value) {
        return writable && typeof key === 'string' && typeof value === 'string' && Reflect.set(style, key, value);
      },
    });
  }

  function collection(items: ArrayLike<Node>) {
    const list = Array.from(items, handle);
    return Object.assign(list, { item: (index: number) => list[index] ?? null });
  }

  function handle(node: Node | null) {
    if (!(node instanceof Node) || !allowed(node)) return null;
    const existing = handles.get(node);
    if (existing) return existing;
    const fields = node as unknown as Record<string, unknown>;
    const el = node instanceof Element ? node : null;
    const children = (items: unknown[]) => items.flatMap<Node | string>((item) => {
      if (item && typeof item === 'object') {
        const child = nodes.get(item);
        return child && child !== root && child !== body && allowed(child) ? [child] : [];
      }
      return [String(item)];
    });
    function mutate(key: string, items: unknown[]) {
      const values = children(items);
      switch (key) {
        case 'append': el?.append(...values); break;
        case 'prepend': el?.prepend(...values); break;
        case 'replaceChildren': if (node !== root) el?.replaceChildren(...values); break;
        case 'before': if (node !== root && node !== body) el?.before(...values); break;
        case 'after': if (node !== root && node !== body) el?.after(...values); break;
        case 'replaceWith': if (node !== root && node !== body) el?.replaceWith(...values); break;
      }
    }
    const events = new Map<string, Function>();
    const proxy = new Proxy(Object.create(null), {
      get(_, key) {
        if (typeof key !== 'string') return undefined;
        if (nodeFields.has(key) || nodeReads.has(key)) {
          const value = fields[key];
          return value == null || ['string', 'number', 'boolean'].includes(typeof value) ? value : undefined;
        }
        if (nodeLinks.has(key)) return node === root ? null : handle(fields[key] as Node);
        if (key.startsWith('on')) return events.get(key) ?? null;
        switch (key) {
          case 'ownerDocument': return doc;
          case 'getRootNode': return () => doc;
          case 'children': return collection(el?.children ?? []);
          case 'childNodes': return collection(node.childNodes);
          case 'querySelector': return (selector: string) => handle(el?.querySelector(scopeSelector(selector)) ?? null);
          case 'querySelectorAll': return (selector: string) => collection(el?.querySelectorAll(scopeSelector(selector)) ?? []);
          case 'closest': return (selector: string) => handle(el?.closest(scopeSelector(selector)) ?? null);
          case 'matches': return (selector: string) => el?.matches(scopeSelector(selector)) ?? false;
          case 'contains': return (item: object) => node.contains(nodes.get(item) ?? null);
          case 'getAttribute': return (name: string) => el?.getAttribute(name) ?? null;
          case 'hasAttribute': return (name: string) => el?.hasAttribute(name) ?? false;
          case 'setAttribute': return (name: string, value: string) => { if (safeAttribute(name, String(value))) el?.setAttribute(name, value); };
          case 'removeAttribute': return (name: string) => el?.removeAttribute(name);
          case 'toggleAttribute': return (name: string, force?: boolean) =>
            safeAttribute(name, '') && (force === undefined ? el?.toggleAttribute(name) : el?.toggleAttribute(name, force));
          case 'innerHTML': return el?.innerHTML;
          case 'outerHTML': return el?.outerHTML;
          case 'style': return el && 'style' in el ? safeStyle((el as HTMLElement).style, true) : undefined;
          case 'dataset': return new Proxy(Object.create(null), {
            get: (_, prop) => typeof prop === 'string' ? el?.getAttribute('data-' + dataKey(prop)) ?? undefined : undefined,
            set: (_, prop, value) => { if (typeof prop === 'string') el?.setAttribute('data-' + dataKey(prop), String(value)); return true; },
            deleteProperty: (_, prop) => { if (typeof prop === 'string') el?.removeAttribute('data-' + dataKey(prop)); return true; },
          });
          case 'classList': return {
            add: (...tokens: string[]) => el?.classList.add(...tokens),
            remove: (...tokens: string[]) => el?.classList.remove(...tokens),
            contains: (token: string) => el?.classList.contains(token) ?? false,
            toggle: (token: string, force?: boolean) => force === undefined ? el?.classList.toggle(token) : el?.classList.toggle(token, force),
            replace: (from: string, to: string) => el?.classList.replace(from, to),
          };
          case 'getBoundingClientRect': return () => el ? relativeRect(el) : null;
          case 'append': case 'prepend': case 'replaceChildren': case 'before': case 'after': case 'replaceWith':
            return (...items: unknown[]) => mutate(key, items);
          case 'appendChild': return (item: object) => { mutate('append', [item]); return item; };
          case 'remove': return () => { if (node !== root && node !== body) el?.remove(); };
          case 'removeChild': return (item: object) => {
            const child = nodes.get(item);
            if (child && child !== body && child.parentNode === node) node.removeChild(child);
            return item;
          };
          case 'cloneNode': return (deep?: boolean) => {
            const clone = makeOwned(node.cloneNode(deep));
            if (clone instanceof Element) clone.querySelectorAll('*').forEach(makeOwned);
            return handle(clone);
          };
          case 'click': return () => { if (el instanceof HTMLElement) el.click(); };
          case 'focus': return () => { if (el instanceof HTMLElement) el.focus({ preventScroll: true }); };
          case 'blur': return () => { if (el instanceof HTMLElement) el.blur(); };
          case 'scrollIntoView': return () => el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          case 'addEventListener': return (type: string, callback: unknown, opts?: AddEventListenerOptions) => add(node, proxy, type, callback, opts);
          case 'removeEventListener': return (type: string, callback: unknown, opts?: EventListenerOptions) => remove(node, type, callback, opts);
          case 'dispatchEvent': return (item: object) => { const event = rawEvents.get(item); return event ? node.dispatchEvent(event) : false; };
          default: return undefined;
        }
      },
      set(_, key, value) {
        if (typeof key !== 'string') return false;
        if (key.startsWith('on')) {
          remove(node, key.slice(2), events.get(key));
          if (typeof value === 'function') {
            events.set(key, value);
            add(node, proxy, key.slice(2), value);
          } else events.delete(key);
        } else if (node !== root && key === 'innerHTML') {
          el?.replaceChildren(safeMarkup(String(value)));
        } else if (node !== root && nodeFields.has(key) && ['string', 'number', 'boolean'].includes(typeof value)) {
          fields[key] = value;
        }
        return true;
      },
    });
    handles.set(node, proxy);
    nodes.set(proxy, node);
    return proxy;
  }

  function dataKey(property: string) {
    return property.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase());
  }

  function schedule(callback: unknown, delay: number, repeat: boolean, args: unknown[]) {
    if (typeof callback !== 'function' || lifetime.signal.aborted) return 0;
    const invoke = () => {
      if (!repeat) timers.delete(id);
      run(callback, win, args);
    };
    const id = repeat ? window.setInterval(invoke, delay) : window.setTimeout(invoke, delay);
    timers.set(id, repeat ? (id) => window.clearInterval(id) : (id) => window.clearTimeout(id));
    return id;
  }

  function cancel(id: number) {
    timers.get(id)?.(id);
    timers.delete(id);
  }

  const dispose = () => {
    lifetime.abort();
    for (const id of timers.keys()) cancel(id);
  };
  if (!page.scripts.length) return dispose;

  try {
    if (!secured) {
      // Keep the host's evaluators. Prototype compartments receive their own evaluators.
      lockdown({ reporting: 'none', evalTaming: 'unsafe-eval' });
      secured = true;
    }
    const virtualLocation = Object.freeze({
      href: 'about:blank', origin: 'null', protocol: 'about:', host: '', hostname: '',
      port: '', pathname: 'blank', search: '', hash: '', assign: blocked, replace: blocked, reload: blocked,
      toString: () => 'about:blank',
    });
    doc = new Proxy(Object.assign(Object.create(null), {
      documentElement: handle(root), body: handle(body), location: virtualLocation, URL: virtualLocation.href, referrer: '',
      getElementById: (id: string) => handle(root.id === id ? root : root.querySelector('#' + CSS.escape(id))),
      querySelector: (selector: string) => {
        const scoped = scopeSelector(selector);
        return handle(root.matches(scoped) ? root : root.querySelector(scoped));
      },
      querySelectorAll: (selector: string) => {
        const scoped = scopeSelector(selector);
        return collection([...(root.matches(scoped) ? [root] : []), ...root.querySelectorAll(scoped)]);
      },
      getElementsByClassName: (names: string) => collection(root.getElementsByClassName(names)),
      getElementsByTagName: (name: string) => collection(name === 'body' ? [body] : name === 'html' ? [root] : root.getElementsByTagName(name)),
      createElement: (tag: string) => {
        if (!/^[a-z][a-z0-9]*$/i.test(tag) || contentTags.has(tag.toLowerCase())) return blocked();
        const node = root.ownerDocument.createElement(tag);
        const probe = root.ownerDocument.createDocumentFragment();
        probe.append(node);
        stripUnsafe(probe);
        if (node.parentNode !== probe) return blocked();
        return handle(makeOwned(node));
      },
      createTextNode: (value: string) => handle(makeOwned(root.ownerDocument.createTextNode(value))),
      addEventListener: (type: string, callback: unknown, opts?: AddEventListenerOptions) => add(root, doc, type, callback, opts),
      removeEventListener: (type: string, callback: unknown, opts?: EventListenerOptions) => remove(root, type, callback, opts),
    }), {
      get: (target, key) => key === 'defaultView' ? win : key === 'readyState' ? ready :
        key === 'activeElement' ? handle(host.shadowRoot?.activeElement ?? null) : Reflect.get(target, key),
    });

    function prototypeEvent(type: string, options?: EventInit) {
      const event = new Event(type, { bubbles: !!options?.bubbles, cancelable: !!options?.cancelable });
      const facade = eventFacade(event);
      rawEvents.set(facade, event);
      return facade;
    }

    const globals = {
      document: doc, location: virtualLocation, dshState: page.state,
      innerWidth: size.width, innerHeight: size.height, devicePixelRatio: 1,
      matchMedia: (query: string) => Object.freeze({ media: query, matches: matchesMedia(query, size) }),
      fetch: blocked, XMLHttpRequest: blocked, WebSocket: blocked,
      setTimeout: (cb: unknown, delay: number, ...args: unknown[]) => schedule(cb, delay, false, args),
      setInterval: (cb: unknown, delay: number, ...args: unknown[]) => schedule(cb, delay, true, args),
      clearTimeout: cancel, clearInterval: cancel, cancelAnimationFrame: cancel,
      requestAnimationFrame: (callback: Function) => schedule(() => run(callback, win, [performance.now()]), 16, false, []),
      getComputedStyle: (item: object) => {
        const node = nodes.get(item);
        return node instanceof Element ? safeStyle(window.getComputedStyle(node), false) : undefined;
      },
      addEventListener: (type: string, callback: unknown, opts?: AddEventListenerOptions) => add(root, win, type, callback, opts),
      removeEventListener: (type: string, callback: unknown, opts?: EventListenerOptions) => remove(root, type, callback, opts),
      Event: prototypeEvent, CustomEvent: prototypeEvent,
    };
    const compartment = new Compartment();
    const compile = compartment.evaluate('(Function) => (...source) => new Function(...source)')(compartment.globalThis.Function);
    Object.assign(compartment.globalThis, globals);
    win = new Proxy(compartment.globalThis, {
      get: (target, key) => Reflect.get(target, key),
      set: (target, key, value) => Reflect.set(target, key, value),
    });
    for (const key of ['window', 'self', 'parent', 'top', 'globalThis']) {
      Object.defineProperty(compartment.globalThis, key, { value: win });
    }
    Object.defineProperty(compartment.globalThis, 'space', { value: undefined });
    // A dynamic function gets the same virtual receiver as a classic script.
    Object.defineProperty(compartment.globalThis, 'Function', {
      value: function (...source: string[]) {
        const fn = compile(...source);
        return (...args: unknown[]) => Reflect.apply(fn, win, args);
      },
    });
    const source = [...page.scripts.filter(({ deferred }) => !deferred), ...page.scripts.filter(({ deferred }) => deferred)]
      .map(({ text }) => text).join('\n;\n');
    try { run(compile(source), win, []); } catch { onerror(); }
    ready = 'interactive';
    root.dispatchEvent(new Event('DOMContentLoaded'));
    ready = 'complete';
    root.dispatchEvent(new Event('load'));
  } catch { onerror(); }

  return dispose;
}
