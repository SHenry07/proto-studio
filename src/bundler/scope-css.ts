export function scopeSelector(selector: string) {
  return selector.replace(
    /\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\[(?:\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\]"'\\])*\]|:root(?![\w-])|(^|[\s>+~,(])(html|body)(?![\w-])/gi,
    (token, prefix: string | undefined, tag: string | undefined) =>
      tag ? prefix + '.proto-' + tag.toLowerCase() : token.toLowerCase() === ':root' ? '.proto-html' : token,
  );
}

type Size = { width: number; height: number };

export function matchesMedia(query: string, size: Size) {
  const applicable = (value: boolean) => value ? '(width >= 0px)' : '(width < 0px)';
  const length = (value: string, unit: string) => Number(value) * (unit === 'px' ? 1 : 16);
  const compare = (left: number, op: string, right: number) =>
    op === '=' ? left === right : op === '<' ? left < right : op === '<=' ? left <= right : op === '>' ? left > right : left >= right;

  const virtual = query.toLowerCase()
    .replace(/\(\s*orientation\s*:\s*(portrait|landscape)\s*\)/g, (_, orientation: string) =>
      applicable((size.width > size.height ? 'landscape' : 'portrait') === orientation))
    .replace(/\(\s*(?:(min|max)-)?(width|height)\s*:\s*(\d*\.?\d+)\s*(px|em|rem)\s*\)/g,
      (_, limit: string, dimension: keyof Size, value: string, unit: string) =>
        applicable(compare(size[dimension], limit === 'min' ? '>=' : limit === 'max' ? '<=' : '=', length(value, unit))))
    .replace(/\(\s*(?:(\d*\.?\d+)\s*(px|em|rem)\s*([<>]=?|=)\s*)?(width|height)(?:\s*([<>]=?|=)\s*(\d*\.?\d+)\s*(px|em|rem))?\s*\)/g,
      (_, start: string, startUnit: string, before: string, dimension: keyof Size, after: string, end: string, endUnit: string) =>
        applicable((!start || compare(length(start, startUnit), before, size[dimension])) &&
          (!end || compare(size[dimension], after, length(end, endUnit)))));
  return matchMedia(virtual).matches;
}

export function scopeStyles(text: string, size: Size) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(text);
  function serialize(rules: CSSRuleList): string {
    return Array.from(rules, (rule) => {
      if (rule instanceof CSSMediaRule) return matchesMedia(rule.conditionText, size) ? serialize(rule.cssRules) : '';
      if (rule instanceof CSSStyleRule) {
        // Prototype rules can style their page only. The viewer owns the host and pins.
        if (/:host(?:-context)?\b|::slotted\b|\.proto-pin-layer\b/i.test(rule.selectorText)) return '';
        return scopeSelector(rule.selectorText) + ' {\n' + rule.style.cssText + '\n' + serialize(rule.cssRules) + '\n}';
      }
      if (rule instanceof CSSGroupingRule) {
        return rule.cssText.slice(0, rule.cssText.indexOf('{') + 1) + '\n' + serialize(rule.cssRules) + '\n}';
      }
      return rule.cssText;
    }).join('\n');
  }
  return serialize(sheet.cssRules);
}
