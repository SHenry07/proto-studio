import type { Host, Screen } from '../bridge/mira';

const blockedTags = [
  'base', 'iframe', 'frame', 'frameset', 'object', 'embed', 'noscript',
  'template', 'portal', 'fencedframe', 'applet',
];

export function stripUnsafe(root: ParentNode) {
  for (const el of root.querySelectorAll([...blockedTags, 'meta[http-equiv]'].join(','))) el.remove();
  for (const el of root.querySelectorAll('*')) {
    if (el.localName.includes('-') || el.hasAttribute('is')) {
      el.remove();
      continue;
    }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.localName.toLowerCase();
      const value = attr.value.replace(/[\u0000-\u0020\u007f]/g, '').toLowerCase();
      if (name.startsWith('on') || value.startsWith('javascript:') ||
          ['action', 'formaction', 'ping', 'srcdoc', 'autofocus', 'srcobject'].includes(name)) {
        el.removeAttributeNode(attr);
      }
    }
  }
}

const MEDIA_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf',
};
const missingImage = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48" viewBox="0 0 64 48"><rect width="64" height="48" fill="#e5e9ef"/><path d="M12 38l13-15 9 10 8-7 10 12" fill="none" stroke="#8a95a7" stroke-width="2"/></svg>',
);

export function relativePath(from: string, ref: string) {
  if (!ref.trim() || /^(?:[a-z][\w+.-]*:|[\\/#])/i.test(ref.trim())) return null;
  let target: string;
  try { target = decodeURIComponent(ref.trim().split(/[?#]/, 1)[0]); } catch { return null; }
  if (!target || /^[\\/]/.test(target) || /[\\:\u0000]/.test(target)) return null;
  const parts = from.split('/').slice(0, -1);
  for (const part of target.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join('/') || null;
}

export async function readScreens(host: Host, name: string): Promise<Screen[]> {
  if (/\.proto\.html$/i.test(name)) return [{ id: 'page', file: name, title: name.replace(/\.proto\.html$/i, '') }];
  if (!/\.proto\.json$/i.test(name)) throw new Error('请选择原型工程或单页原型。');
  const [{ text }] = await Promise.all([host.artifact.text(), host.artifact.list()]);
  const config = JSON.parse(text);
  if (!Array.isArray(config?.screens) || !config.screens.length) throw new Error('工程清单缺少 screens 页面列表。');
  const ids = new Set<string>();
  return config.screens.map(({ id, file, title }: Screen) => {
    const path = typeof file === 'string' && relativePath('', file);
    if (!id || typeof id !== 'string' || ids.has(id) || !path || !/\.html?$/i.test(path)) {
      throw new Error('工程清单中有重复页面或无效的 HTML 路径。');
    }
    ids.add(id);
    return { id, file: path, title: typeof title === 'string' && title.trim() ? title : path };
  });
}

export async function packScreen(host: Host, folder: boolean, screen: Screen, state: string) {
  const source = folder ? host.artifact.at(screen.file) : host.artifact;
  const { text } = await source.text();
  const parsed = new DOMParser().parseFromString(text, 'text/html');
  stripUnsafe(parsed);
  const missing = new Set<string>();
  const loaded = new Map<string, Promise<string>>();

  async function dataUrl(file: string) {
    const type = MEDIA_TYPES[file.split('.').at(-1)!.toLowerCase()];
    if (!folder || !type) throw new Error('不支持的资源');
    const reader = host.artifact.at(file);
    const { size } = await reader.info();
    if (size <= 0 || size > 12 * 1024 * 1024) throw new Error('资源超出读取限制');
    const chunks = [];
    // 384 KiB is divisible by three, so only the final Base64 chunk can need padding.
    for (let offset = 0; offset < size; offset += 384 * 1024) {
      const len = Math.min(384 * 1024, size - offset);
      const part = await reader.read(offset, len);
      const padding = (part.base64.match(/=+$/)?.[0].length ?? 0);
      if (part.base64.length * 3 / 4 - padding !== len) throw new Error('资源读取不完整');
      chunks.push(part.base64);
    }
    return 'data:' + type + ';base64,' + chunks.join('');
  }

  async function resource(from: string, url: string, image = false) {
    if (/^data:(?:image|font)\//i.test(url) || url.startsWith('#')) return url;
    const file = relativePath(from, url);
    if (!file) return image ? missingImage : '';
    try {
      let promise = loaded.get(file);
      if (!promise) {
        promise = dataUrl(file);
        loaded.set(file, promise);
      }
      return await promise;
    } catch {
      missing.add(file);
      return image ? missingImage : '';
    }
  }

  async function cssText(from: string, text: string, ancestors: string[] = []) {
    let result = '';
    let last = 0;
    const references = /@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^\s;'")]+))\s*\)?([^;]*);|url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi;
    for (const match of text.matchAll(references)) {
      const i = match.index!;
      result += text.slice(last, i);
      last = i + match[0].length;
      if (match[0].startsWith('@')) {
        const file = relativePath(from, match[1] ?? match[2] ?? match[3]);
        if (!file || !folder || ancestors.includes(file) || ancestors.length >= 12) continue;
        try {
          const imported = await cssText(file, (await host.artifact.at(file).text()).text, [...ancestors, file]);
          const media = match[4].trim();
          result += media ? '@media ' + media + ' {\n' + imported + '\n}' : imported;
        } catch { missing.add(file); }
      } else {
        const url = (match[5] ?? match[6] ?? match[7]).trim();
        result += 'url(' + JSON.stringify(await resource(from, url)) + ')';
      }
    }
    return result + text.slice(last);
  }

  const styles: Array<{ text: string; media: string }> = [];
  for (const node of parsed.querySelectorAll<HTMLStyleElement | HTMLLinkElement>('style, link')) {
    if (node instanceof HTMLStyleElement) {
      styles.push({ text: await cssText(screen.file, node.textContent ?? ''), media: node.media });
    } else {
      const file = relativePath(screen.file, node.getAttribute('href') ?? '');
      if (folder && file && node.relList.contains('stylesheet')) {
        try {
          const { text } = await host.artifact.at(file).text();
          styles.push({ text: await cssText(file, text, [file]), media: node.media });
        } catch { missing.add(file); }
      }
    }
    node.remove();
  }
  for (const el of parsed.querySelectorAll('[style]')) el.setAttribute('style', await cssText(screen.file, el.getAttribute('style') ?? ''));
  for (const img of parsed.querySelectorAll('img, input[type=image], video[poster], svg image')) {
    const attr = img.matches('video') ? 'poster' : img.matches('image') ? (img.hasAttribute('href') ? 'href' : 'xlink:href') : 'src';
    const url = img.getAttribute(attr);
    if (!url) continue;
    const resolved = await resource(screen.file, url, true);
    img.setAttribute(attr, resolved);
    if (resolved === missingImage) img.setAttribute('data-missing-resource', url.slice(0, 240));
  }
  for (const el of parsed.querySelectorAll('[srcset]')) {
    const set = el.getAttribute('srcset') ?? '';
    if (/^\s*data:/i.test(set)) continue;
    const candidates = await Promise.all(set.split(',').map(async (candidate) => {
      const [url, size = ''] = candidate.trim().split(/\s+/);
      return url ? (await resource(screen.file, url, true)) + ' ' + size : '';
    }));
    el.setAttribute('srcset', candidates.filter(Boolean).join(', '));
  }
  const scripts: Array<{ text: string; deferred: boolean }> = [];
  for (const script of parsed.querySelectorAll<HTMLScriptElement>('script')) {
    const src = script.getAttribute('src');
    if (!script.type || /^(?:text|application)\/(?:java|ecma)script$/i.test(script.type.trim())) {
      if (src === null) scripts.push({ text: script.textContent ?? '', deferred: false });
      else {
        const file = relativePath(screen.file, src);
        if (folder && file) {
          try {
            const { text } = await host.artifact.at(file).text();
            scripts.push({ text, deferred: script.defer });
          } catch { missing.add(file); }
        }
      }
    }
    script.remove();
  }
  for (const node of parsed.querySelectorAll('[src], [href], [xlink\\:href], [background], [poster], [data]')) {
    for (const attr of Array.from(node.attributes)) {
      if (!['src', 'href', 'background', 'poster', 'data'].includes(attr.localName)) continue;
      if (attr.value.startsWith('#') || /^data:(?:image|font)\//i.test(attr.value) && !node.matches('a, area')) continue;
      node.removeAttributeNode(attr);
    }
  }
  for (const node of parsed.querySelectorAll('meta, title')) node.remove();
  return { root: parsed.documentElement, body: parsed.body, styles, scripts, missing: [...missing], state };
}

export type PackedScreen = Awaited<ReturnType<typeof packScreen>>;
