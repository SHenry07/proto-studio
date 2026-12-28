import './studio.css';
import { deliver, element, getHost, toast, type Finding, type Host, type Target } from './bridge/mira';
import { bindDock } from './canvas/bottom-dock';
import { Stage } from './canvas/stage';
import { ReviewRail, type Comment, type Issue, type Item } from './rail/review-rail';

type Batch = { id: string; created: number; kind: 'comments' | 'fix' | 'check'; items: string[]; screen?: Target };
type Saved = {
  comments: Comment[]; issues: Issue[]; batches: Batch[]; seen: string[];
  nextComment: number; nextIssue: number; checked: boolean;
};
type Response = {
  kind: 'issues' | 'replies'; file: string; request?: string; items: Record<string, string>[];
};
const shared = { scope: 'space' } as const;
const responsePrefix = 'proto-studio.response.';

function blank(): Saved {
  return { comments: [], issues: [], batches: [], seen: [], nextComment: 1, nextIssue: 1, checked: false };
}

async function boot() {
  const host = getHost();
  const until = Date.now() + 5000;
  while (host && !host.artifact.meta() && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  const meta = host?.artifact.meta();
  if (!host || !meta) {
    element('stage-status').textContent = '请在插件查看器中打开原型文件。';
    return;
  }
  await open(host, meta);
}

async function open(host: Host, meta: { name: string; handle: string; documentId?: string }) {
  const identity = meta.documentId ?? meta.handle;
  const stableId = /^[A-Za-z0-9._:-]{1,90}$/.test(identity)
    ? identity
    : [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity)))]
      .map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const key = 'proto-studio.review.' + stableId;
  let data = blank();
  try {
    const saved = await host.storage.get(key) as Saved | null;
    if (saved && Array.isArray(saved.comments) && Array.isArray(saved.issues) && Array.isArray(saved.batches) && Array.isArray(saved.seen)) data = saved;
  } catch {
    toast('审阅记录读取失败，本次评论仍可交办。');
  }

  const stage = new Stage(host, meta.name, (target, text) => {
    data.comments.push({ ...target, id: 'C' + data.nextComment++, comment: text, status: 'pending' });
    rail.select('comments', true);
    changed();
  });
  const rail = new ReviewRail({
    comments: () => data.comments,
    issues: () => data.issues,
    focus: (item) => { void stage.focus(item); },
    changed,
    submit: (draft) => { void submit(draft); },
    inspect: () => { void check(); },
  });
  bindDock(stage, () => { void check(); });
  rail.checked = data.checked;
  update();

  let writes = Promise.resolve();
  function update() {
    rail.render();
    stage.setPins(data.comments.filter(({ completed }) => !completed));
  }
  function changed() {
    update();
    const snapshot = structuredClone(data);
    writes = writes.then(async () => { await host.storage.set(key, snapshot); }).catch(() => {
      toast('审阅记录暂未保存，请保持当前预览以免丢失。');
    });
  }

  function newBatch(kind: Batch['kind'], items: string[], screen?: Target) {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const id = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    const batch = { id, kind, items, screen, created: Date.now() };
    data.batches.push(batch);
    return batch;
  }
  async function submit(asDraft: boolean) {
    if (rail.busy) return;
    const items = rail.pending;
    if (!items.length) return;
    const notes = rail.tab === 'comments';
    const kind = notes ? 'comments' : 'fix';
    const action = notes ? 'apply-comments' : 'fix-design-issues';
    const batch = newBatch(kind, items.map(({ id }) => id));
    const envelope = { file: meta.name, request: batch.id, action, resultTool: 'reply_batch_result' };
    const rows = items.map((item) => {
      const { id, file, screen, viewport, selector } = item;
      return 'comment' in item
        ? { id, file, screen, viewport, selector, quote: item.quote, comment: item.comment }
        : { id, file, screen, viewport, selector, problem: item.problem, suggestion: item.suggestion };
    });
    let payload = JSON.stringify({ ...envelope, items: rows });
    if (!notes && payload.length > 4000) {
      const issues = items as Issue[];
      payload = JSON.stringify({
        ...envelope,
        columns: ['id', 'file', 'screen', 'viewport', 'selector', 'category', 'evidence', 'problem'],
        items: issues.map(({ id, file, screen, viewport, selector, category, evidence, problem, role }) =>
          [id, file, screen, viewport, selector, category, evidence, role === 'AI' ? problem : '']),
      });
    }
    if (!asDraft && payload.length > 4000) {
      data.batches.pop();
      toast('整批内容超过 4000 字符。可填入输入框或复制整批，也可减少内容后重试。');
      return;
    }
    rail.busy = true;
    rail.render();
    try {
      if (await deliver(host, action, payload, asDraft)) {
        for (const item of items) if (!item.reply) item.status = 'working';
      }
    } finally {
      rail.busy = false;
      changed();
    }
  }

  function allocIssueId(preferred?: string) {
    if (preferred && !data.issues.some(({ id }) => id === preferred)) {
      const match = /^D(\d+)$/.exec(preferred);
      if (match) {
        const next = Number(match[1]) + 1;
        if (Number.isSafeInteger(next)) data.nextIssue = Math.max(data.nextIssue, next);
      }
      return preferred;
    }
    // Keep enough safe integers to skip every occupied ID and advance the counter.
    if (!Number.isSafeInteger(data.nextIssue + data.issues.length + 1)) data.nextIssue = 1;
    while (data.issues.some(({ id }) => id === 'D' + data.nextIssue)) data.nextIssue++;
    return 'D' + data.nextIssue++;
  }

  async function check() {
    if (rail.checking || !stage.active) return;
    const { file, id } = stage.active;
    const target: Target = { file, screen: id, viewport: 'phone', selector: 'body', role: '', quote: '' };
    rail.checking = true;
    rail.select('check', true);
    try {
      const missing = stage.missing;
      const state = element('state-mini-row').querySelector<HTMLElement>('[aria-pressed=true]')?.dataset.st;
      const metrics = stage.inspect();
      for (const resource of missing) {
        if (metrics.some(({ evidence }) => evidence === resource)) continue;
        metrics.push({ category: '资源缺失', evidence: resource, problem: '原型资源无法读取',
          suggestion: '核对工程内的相对路径与文件名。', selector: 'body', viewport: 'phone' });
      }
      const signature = ({ category, viewport, selector, evidence }: Finding & Pick<Target, 'viewport'>) =>
        JSON.stringify([category, viewport, selector, category === '资源缺失' ? evidence : '']);
      const local = new Set(metrics.map(signature));
      // Keep cards from other screens and the issues a user already sent or dismissed.
      data.issues = data.issues.filter((item) => item.screen !== id || item.status !== 'pending' || item.completed ||
        (item.role === '实测' && local.has(signature(item))));
      for (const metric of metrics) {
        const previous = data.issues.find((issue) => issue.screen === id && issue.role === '实测' && signature(issue) === signature(metric));
        if (previous) {
          if (previous.status === 'pending' && !previous.completed) Object.assign(previous, metric);
          continue;
        }
        data.issues.push({ ...target, ...metric, id: allocIssueId(), role: '实测', status: 'pending', checked: true });
      }
      data.checked = rail.checked = false;
      const batch = newBatch('check', [], target);
      const measurements = metrics.map(({ category, evidence, selector, viewport }) => [category, evidence, selector, viewport]);
      const selectionData = { file: meta.name, request: batch.id, screen: id, page: file, state,
        action: 'ai-design-check', resultTool: 'report_design_issues',
        columns: ['category', 'evidence', 'selector', 'viewport'], measurements, totalMeasurements: metrics.length };
      let selection = JSON.stringify(selectionData);
      while (selection.length > 4000 && measurements.length) {
        measurements.pop();
        selection = JSON.stringify(selectionData);
      }
      rail.render();
      await deliver(host, 'ai-design-check', selection);
    } finally {
      rail.checking = false;
      changed();
    }
  }

  let responseQueue = Promise.resolve();
  function onResponse() {
    responseQueue = responseQueue.then(readResponses).catch(() => { toast('读取智能体结果失败，可稍后重试。'); });
  }
  async function readResponses() {
    const keys = await host.storage.keys(shared);
    let updated = false;
    let sourceChanged = false;
    for (const responseKey of keys.filter((value) => value.startsWith(responsePrefix) && !data.seen.includes(value))) {
      const response = await host.storage.get(responseKey, shared) as Response | null;
      if (!response || response.file !== meta.name || !Array.isArray(response.items) ||
        !['issues', 'replies'].includes(response.kind)) continue;
      const matching = data.batches.filter((batch) => response.kind === 'issues' ? batch.kind === 'check' : batch.kind !== 'check');
      const batch = response.request
        ? matching.find(({ id }) => id === response.request)
        : matching.filter(({ created }) => responseKey.includes('.by-file.') && Number(responseKey.split('.').at(-2)) >= created).at(-1);
      if (!batch) continue;
      data.seen.push(responseKey);
      if (batch.kind === 'check') {
        const lastCheck = matching.at(-1);
        if (lastCheck?.id === batch.id) data.checked = rail.checked = true;
      }
      for (const result of response.items) {
        if (!result || typeof result !== 'object') continue;
        if (response.kind === 'replies' && batch.items.includes(result.id)) {
          const item: Item | undefined = [...data.comments, ...data.issues].find(({ id }) => result.id === id);
          if (item && !item.completed && result.reply) {
            item.reply = result.reply;
            item.status = 'resolved';
            sourceChanged = true;
          }
        } else if (response.kind === 'issues' && batch.screen && result.problem) {
          const activeScreen = stage.screens.find(({ id }) => id === result.screen) ?? stage.screens.find(({ file }) => file === result.file);
          const target = batch.screen;
          data.issues.push({
            ...target, id: allocIssueId(result.id), file: activeScreen?.file ?? target.file,
            screen: activeScreen?.id ?? target.screen, selector: result.selector || 'body',
            viewport: result.viewport === 'phone' ? 'phone' : 'desktop', role: 'AI',
            status: 'pending', checked: true, category: result.category || '设计体验', problem: result.problem,
            evidence: result.evidence || result.quote || '', suggestion: result.suggestion || result.fixPlan || '',
          });
        }
      }
      updated = true;
    }
    if (updated) changed();
    if (sourceChanged) await stage.refresh();
  }

  const stopChanges = host.artifact.onChange(() => { void stage.refresh(); });
  const stopResults = host.storage.watch(onResponse);
  window.addEventListener('pagehide', () => { stopChanges(); stopResults(); }, { once: true });
  await stage.refresh();
  onResponse();
}
function start() {
  void boot().catch(() => { element('stage-status').textContent = '无法打开原型设计台，请重新打开文件。'; });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
