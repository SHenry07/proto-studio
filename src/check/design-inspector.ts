import type { Finding } from '../bridge/mira';

// This function runs inside each isolated instrumented viewport.
export function inspectDesign(
  host: HTMLElement, page: HTMLElement, body: HTMLElement, logicalWidth: number,
  selectorFor: (el: Element) => string,
): Finding[] {
  const findings: Finding[] = [];
  const deadline = performance.now() + 47;
  const report = (el: Element, category: string, evidence: string, problem: string, suggestion: string) => {
    if (findings.length < 30) findings.push({ selector: selectorFor(el), category, evidence, problem, suggestion });
  };
  function rgba(value: string) {
    const parts = value.match(/[\d.]+/g)?.map(Number) ?? [];
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
  }
  function composite(top: number[], bottom: number[]) {
    const alpha = top[3] + bottom[3] * (1 - top[3]);
    if (!alpha) return [0, 0, 0, 0];
    return top.slice(0, 3).map((value, i) => (value * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / alpha).concat(alpha);
  }
  function luminance(color: number[]) {
    const linear = color.slice(0, 3).map((value) => {
      const n = value / 255;
      return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
    });
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  }
  const visualScale = host.getBoundingClientRect().width / logicalWidth;
  const nodes = [body, ...body.querySelectorAll('*')];
  if (!visualScale) return findings;
  const pixels = (visual: number) => Math.round(visual / visualScale * 100) / 100;
  for (const el of nodes) {
    if (performance.now() > deadline || findings.length >= 30) break;
    if (el.closest('svg') && !el.matches('svg image[data-missing-resource]')) continue;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const width = pixels(rect.width);
    const height = pixels(rect.height);
    const css = getComputedStyle(el);
    if (css.visibility === 'hidden' || css.opacity === '0') continue;
    const actionable = el.matches('button, a[href], input:not([type=hidden]), select, textarea, [role=button]');
    const text = [...el.childNodes].some((node) => node.nodeType === 3 && node.textContent?.trim());
    const size = parseFloat(css.fontSize);
    if (el.matches('img[data-missing-resource], image[data-missing-resource]') ||
        (el instanceof HTMLImageElement && el.complete && !el.naturalWidth)) {
      report(el, '资源缺失', el.getAttribute('data-missing-resource') || '图片未加载', '图片资源无法显示', '核对工程内的相对路径与文件名。');
    }
    if (el === body && el.scrollWidth > logicalWidth + 1) {
      report(el, '横向溢出', '横向溢出 ' + el.scrollWidth + '>' + logicalWidth, '页面超出视口宽度', '缩小固定宽度或允许容器换行。');
    }
    if (actionable) {
      if (width < 36 || height < 36) {
        report(el, '触控热区', '实测高度 ' + Math.round(height) + 'px / 字号 ' + Math.round(size * 10) / 10 + 'px',
          '交互目标小于 36px', '为交互目标增加内边距或最小尺寸。');
      }
      if (el.matches('button,[role=button]') && (el.textContent?.trim().length ?? Infinity) <= 24) {
        const padding = parseFloat(css.paddingTop) + parseFloat(css.paddingBottom);
        const lineHeight = parseFloat(css.lineHeight) || size * 1.2;
        if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 ||
            (text && el.scrollHeight - padding > lineHeight * 1.55)) {
          report(el, '短按钮折行或截断', Math.round(width) + 'px', '短按钮标签无法完整单行显示', '留出标签所需宽度。');
        }
      }
    }
    if (text && size < 12) report(el, '字号过小', size + 'px', '可读文字小于 12px', '适当增加字号。');
    if (text && /^rgba?\(/.test(css.color)) {
      let bg = [0, 0, 0, 0];
      let definite = true;
      for (let node: Element | null = el; node && page.contains(node) && bg[3] < 0.999; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.backgroundImage !== 'none') { definite = false; break; }
        if (/^rgba?\(/.test(style.backgroundColor)) bg = composite(bg, rgba(style.backgroundColor));
      }
      if (definite) {
        bg = composite(bg, [255, 255, 255, 1]);
        const back = luminance(bg);
        const fore = luminance(composite(rgba(css.color), bg));
        const contrast = (Math.max(back, fore) + 0.05) / (Math.min(back, fore) + 0.05);
        if (contrast < 4.5) report(el, '文字对比度', '实测对比度 ' + contrast.toFixed(2) + ':1', '文字与背景的对比度低于 4.5:1', '加深文字或调整背景色。');
      }
    }
  }
  return findings;
}
