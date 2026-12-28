import { element, type Target } from '../bridge/mira';

export type Item = Target & {
  id: string;
  status: 'pending' | 'working' | 'resolved';
  reply?: string;
  completed?: boolean;
};
export type Comment = Item & { comment: string };
export type Issue = Item & { category: string; evidence: string; problem: string; suggestion: string; checked: boolean };

function create<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

type Options = {
  comments: () => Comment[];
  issues: () => Issue[];
  focus: (item: Item) => void;
  changed: () => void;
  submit: (asDraft: boolean) => void;
  inspect: () => void;
};

export class ReviewRail {
  tab: 'comments' | 'check' = 'comments';
  busy = false;
  checking = false;
  checked = false;
  private collapsed = matchMedia('(max-width: 750px)').matches;
  private focused = '';
  private editing = '';

  constructor(private opts: Options) {
    element('tab-comments').onclick = () => this.select('comments');
    element('tab-check').onclick = () => this.select('check');
    element('btn-collapse-rail').onclick = () => this.collapse(true);
    element('btn-reopen-rail').onclick = () => this.collapse(false);
    element('btn-handoff-agent').onclick = () => opts.submit(false);
    element('btn-stage-composer').onclick = () => opts.submit(true);
    element('btn-rerun-ai-check').onclick = opts.inspect;
    element('btn-complete-all').onclick = () => {
      for (const item of this.active) if (item.reply) item.completed = true;
      opts.changed();
    };
    this.collapse(this.collapsed);
  }

  private collapse(collapsed: boolean) {
    this.collapsed = collapsed;
    element('review-rail').hidden = collapsed;
    element('btn-reopen-rail').hidden = !collapsed;
  }

  select(tab: 'comments' | 'check', open = false) {
    if (this.tab !== tab) this.editing = '';
    this.tab = tab;
    if (open) this.collapse(false);
    this.render();
  }

  private get active() {
    const items = this.tab === 'comments' ? this.opts.comments() : this.opts.issues();
    return items.filter((item) => !item.completed);
  }

  get pending() {
    return this.active.filter((item) => item.status === 'pending' && (!('checked' in item) || item.checked));
  }

  render() {
    const active = this.active;
    const review = this.tab === 'check';
    const countComments = this.opts.comments().filter((item) => !item.completed).length;
    const countIssues = this.opts.issues().filter((item) => !item.completed).length;
    const clean = this.checked && countIssues === 0 && !this.checking;
    const badge = element('dock-check-badge');
    badge.textContent = clean ? '✓' : String(countIssues);
    badge.classList.toggle('is-clean', clean);
    element('reopen-count').textContent = String(countIssues + countComments);
    element('tab-comments-count').textContent = String(countComments);
    element('tab-check-count').textContent = String(countIssues);
    element('tab-comments').setAttribute('aria-selected', String(!review));
    element('tab-check').setAttribute('aria-selected', String(review));
    element('btn-complete-all').hidden = active.filter((item) => !!item.reply).length < 2;
    element<HTMLButtonElement>('btn-rerun-ai-check').disabled = this.checking;
    element('btn-rerun-ai-check').hidden = !review;
    element<HTMLButtonElement>('btn-dock-check').disabled = this.checking;
    element('rail-subbar-text').textContent = review
      ? (this.checking ? '正在检查页面…' : '设计问题 · ' + countIssues)
      : '标注评论 · ' + countComments;
    element('btn-handoff-label').textContent = review
      ? '交给智能体修复（已选 ' + this.pending.length + ' 项）'
      : '交给智能体（' + this.pending.length + ' 条评论）';
    const disabled = this.busy || !this.pending.length;
    element<HTMLButtonElement>('btn-handoff-agent').disabled = disabled;
    element<HTMLButtonElement>('btn-stage-composer').disabled = disabled;
    const list = element('rail-list');
    list.setAttribute('aria-labelledby', review ? 'tab-check' : 'tab-comments');
    const cards = active.map((item) => this.card(item));
    list.replaceChildren(...(cards.length ? cards : [create('p', 'rail-empty', review
      ? (this.checking ? '正在量测手机和桌面版式。' : (clean ? '当前没有待处理的设计问题。' : '点击「检查」查看版式和交互问题。'))
      : '点击画布中的元素添加评论。')]));
  }

  private card(item: Comment | Issue) {
    const issue = 'problem' in item ? item : null;
    const note = 'comment' in item ? item : null;
    const card = create('article', 'note-card' + (issue ? ' is-issue-card' : ''));
    card.dataset[issue ? 'focusIssue' : 'focusComment'] = item.id;
    card.classList.toggle('is-focused', item.id === this.focused);
    card.tabIndex = 0;
    const focus = () => {
      this.focused = item.id;
      for (const el of element('rail-list').querySelectorAll('.is-focused')) el.classList.remove('is-focused');
      card.classList.add('is-focused');
      this.opts.focus(item);
    };
    card.addEventListener('click', (event) => { if (!(event.target as Element).closest('button, input, label')) focus(); });
    card.addEventListener('keydown', (event) => {
      if (event.target === card && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); focus(); }
    });
    const header = create('div', 'note-head');
    if (issue && item.status === 'pending') {
      const box = create('input', '');
      box.type = 'checkbox';
      box.checked = issue.checked;
      box.dataset.toggleIssue = item.id;
      box.setAttribute('aria-label', '勾选问题 ' + item.id);
      box.onchange = () => {
        issue.checked = box.checked;
        this.opts.changed();
        element('rail-list').querySelector<HTMLInputElement>('[data-toggle-issue="' + CSS.escape(item.id) + '"]')?.focus({ preventScroll: true });
      };
      header.append(box);
    }
    header.append(create('span', 'note-pin-tag', item.id));
    const status = item.status === 'working' ? '处理中…' : item.status === 'resolved' ? '已回复' : '待交办';
    header.append(create('span', 'note-status', issue ? issue.category + ' · ' + status : status));
    card.append(header, create('p', 'note-loc', item.file + ' · ' + (item.viewport === 'phone' ? '手机' : '桌面')));
    card.append(create('p', 'note-quote', issue ? issue.evidence : item.role + ' ·「' + item.quote + '」'));
    card.append(create('p', 'note-body', issue?.problem ?? note?.comment));
    if (issue) card.append(create('p', 'note-suggestion', '建议：' + issue.suggestion));

    const actions = create('div', 'note-actions');
    if (item.reply) {
      const reply = create('div', 'agent-reply');
      reply.append(create('span', 'agent-reply-author', '↳ 智能体回复'), create('span', 'agent-reply-text', item.reply));
      const done = create('button', '', '✓ 完成');
      done.dataset[issue ? 'completeIssue' : 'completeComment'] = item.id;
      done.onclick = () => { item.completed = true; this.opts.changed(); };
      reply.append(done);
      card.append(reply);
    } else if (item.status === 'pending' && note) {
      if (this.editing === item.id) {
        const form = create('form', 'note-actions');
        const input = create('input', '');
        input.type = 'text';
        input.value = note.comment;
        input.maxLength = 1000;
        input.required = true;
        input.setAttribute('aria-label', '编辑评论');
        const save = create('button', '', '保存');
        const cancel = create('button', '', '取消');
        cancel.type = 'button';
        cancel.onclick = () => { this.editing = ''; this.render(); };
        form.append(input, save, cancel);
        form.onsubmit = (event) => {
          event.preventDefault();
          const value = input.value.trim();
          if (!value) { input.setCustomValidity('评论不能为空'); input.reportValidity(); return; }
          note.comment = value;
          this.editing = '';
          this.opts.changed();
        };
        input.oninput = () => input.setCustomValidity('');
        card.append(form);
      } else {
        const edit = create('button', '', '编辑');
        edit.dataset.editComment = item.id;
        edit.onclick = () => {
          this.editing = item.id;
          this.render();
          element('rail-list').querySelector<HTMLInputElement>('.note-card input[type=text]')?.focus();
        };
        const remove = create('button', '', '移除');
        remove.dataset.delComment = item.id;
        remove.onclick = () => { item.completed = true; this.opts.changed(); };
        actions.append(edit, remove);
      }
    } else if (item.status === 'pending' && issue) {
      const ignore = create('button', '', '忽略');
      ignore.dataset.ignoreIssue = item.id;
      ignore.onclick = () => { item.completed = true; this.opts.changed(); };
      actions.append(ignore);
    }
    if (actions.childElementCount) card.append(actions);
    return card;
  }
}
