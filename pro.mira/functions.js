function text(value, max) {
  return typeof value === 'string' ? [...value.trim()].slice(0, max).join('') : '';
}

async function writeResult(args, ctx, kind, items) {
  const file = text(args.file, 250);
  const request = text(args.request, 64);
  if (!file || (kind === 'replies' && !items.length)) throw new Error('请提供入口文件名和有效结果。');
  if (request && !/^[0-9a-f]{32}$/.test(request)) throw new Error('请使用交办批次中的 request。');
  const key = 'proto-studio.response.' + (request || 'by-file') + '.' + Date.now() + '.' + Math.random().toString(36).slice(2);
  const result = await ctx.space.storage.set(key, { kind, file, request, items }, { scope: 'space' });
  if (result?.ok === false) throw new Error('智能体结果未能写回，请重试。');
  return { saved: items.length };
}

export async function reportDesignIssues(args, ctx) {
  if (!Array.isArray(args.issues)) throw new Error('请传入检查结果列表。');
  const items = args.issues.slice(0, 40).map((item) => ({
    id: /^D[A-Za-z0-9-]{1,40}$/.test(item?.id) ? item.id : '',
    screen: text(item?.screen, 120),
    file: text(item?.file, 250),
    viewport: item?.viewport === 'phone' ? 'phone' : 'desktop',
    selector: text(item?.selector, 700),
    category: text(item?.category, 50),
    problem: text(item?.problem, 260),
    evidence: text(item?.evidence || item?.quote, 200),
    suggestion: text(item?.suggestion || item?.fixPlan, 260),
  })).filter(({ problem }) => problem);
  return writeResult(args, ctx, 'issues', items);
}

export async function replyBatchResult(args, ctx) {
  const items = (Array.isArray(args.replies) ? args.replies : []).slice(0, 60).map((item) => ({
    id: text(item?.id, 44), reply: text(item?.reply, 28),
  })).filter(({ id, reply }) => /^[CD][A-Za-z0-9-]{1,40}$/.test(id) && reply);
  return writeResult(args, ctx, 'replies', items);
}
