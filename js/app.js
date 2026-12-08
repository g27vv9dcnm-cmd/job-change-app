// 画面の切り替えと入力チェック。保存・同期は store.js、データ処理は model.js が担当する。
import * as store from './store.js';
import { readLegacyCompanies } from './legacy.js';
import { sortable } from './sortable.js';
import {
  PRESET_SITES,
  NAME_MAX,
  FIELD_TITLE_MAX,
  fieldsOf,
  sortCompanies,
  prepOf,
  copyPrepItem,
  PREP_TOPIC_MAX,
  usedFieldTitles,
  newId,
  deepOf,
  DEEP_Q_MAX,
  DEEP_LEVELS,
  TITLE_MAX,
  SESSION_TYPES,
  filterCompanies,
  usedSites,
  sessionsOf,
  sessionLabel,
  formatDate,
  todayString,
  toBackup,
  parseBackup,
  backupFileName,
  pickNewer,
  MARK_TYPES,
  normalizeMarks,
  toggleMark,
  clearMarks,
  markSegments,
  removedFields,
  trashLabel,
  trashDaysLeft,
  TRASH_DAYS,
} from './model.js';

const view = document.getElementById('view');
const titleEl = document.getElementById('title');
const backBtn = document.getElementById('back-btn');
const settingsBtn = document.getElementById('settings-btn');
const addBtn = document.getElementById('add-btn');
const toastEl = document.getElementById('toast');

const listState = { query: '', site: '' };
let signedIn = false;
/** データが同期で変わったときに今の画面を更新する関数（入力中のフォームでは null） */
let refreshView = null;
/** 同期の状態が変わったときに表示を更新する関数（設定画面のみ） */
let refreshStatus = null;
/** 画面を離れるときの後片付け（共通メモの表示を閉じるなど） */
let leaveView = null;
/** 会社の編集画面で共通メモを出しているか（端末ごとに覚える） */
const COMMON_PANEL_KEY = 'common-prep-panel';

/* ---------- 小さなDOMヘルパー（文字列は必ず textContent で入れる） ---------- */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

function setHeader(title, { back = false, settings = true, add = false } = {}) {
  titleEl.textContent = title;
  document.title = title === '転職先メモ' ? title : `${title} | 転職先メモ`;
  backBtn.hidden = !back;
  settingsBtn.hidden = !settings;
  addBtn.hidden = !add;
}

let toastTimer;
/** 'view' のボタンは画面が変わったら消す（消した行を戻すボタンなど、その画面でしか意味がないもの） */
let toastScope = null;
/**
 * 画面下に短いお知らせを出す。action を渡すとボタン（「元に戻す」など）も出す。
 * action: { label, onClick, scope: 'view' | 'global' }
 */
function toast(message, ms = 2500, action = null) {
  toastEl.replaceChildren(h('span', { class: 'toast-text' }, message));
  if (action) {
    toastEl.append(
      h(
        'button',
        {
          class: 'toast-action',
          type: 'button',
          onclick: () => {
            hideToast();
            action.onClick();
          },
        },
        action.label,
      ),
    );
  }
  toastEl.classList.toggle('has-action', Boolean(action));
  toastScope = action ? action.scope ?? 'global' : null;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, ms);
}
function hideToast() {
  toastEl.hidden = true;
  toastScope = null;
}

/** 消した直後に「元に戻す」を出す時間 */
const UNDO_MS = 6000;

/** ゴミ箱に移したものを「元に戻す」ボタンつきで知らせる */
function toastUndoTrash(message, trashId, afterRestore) {
  toast(message, UNDO_MS, {
    label: '元に戻す',
    scope: 'global',
    onClick: () => {
      try {
        const where = store.restoreTrash(trashId);
        toast('元に戻しました');
        afterRestore?.(where);
      } catch (err) {
        toast(err.message, 5000);
      }
    },
  });
}

function confirmDialog(message, okLabel = 'OK', { danger = false, cancelLabel = 'キャンセル' } = {}) {
  return new Promise((resolve) => {
    const dlg = h(
      'dialog',
      {},
      h('p', {}, message),
      h(
        'div',
        { class: 'actions' },
        h('button', { class: 'btn', type: 'button', onclick: () => dlg.close('cancel') }, cancelLabel),
        h(
          'button',
          { class: danger ? 'btn btn-primary btn-danger-fill' : 'btn btn-primary', type: 'button', onclick: () => dlg.close('ok') },
          okLabel,
        ),
      ),
    );
    dlg.addEventListener('close', () => {
      resolve(dlg.returnValue === 'ok');
      dlg.remove();
    });
    document.body.append(dlg);
    dlg.showModal();
  });
}

const lsGet = (k) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const lsSet = (k, v) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* 保存できなくても動作には影響しない */
  }
};

const enc = encodeURIComponent;
const companyHash = (id) => `#/c/${enc(id)}`;
const sessionHash = (cid, sid) => `#/c/${enc(cid)}/s/${enc(sid)}`;

function go(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

/* ---------- 編集画面の共通部品 ---------- */
/** 編集画面で「保存していない変更があるか」を調べる関数（編集画面を開いている間だけ入る） */
let hasUnsaved = null;

/** 編集画面を閉じる。保存していない変更があれば、閉じてよいか確かめる */
async function leaveForm(hash) {
  if (hasUnsaved?.()) {
    const ok = await confirmDialog('保存していない変更があります。保存せずに閉じますか？', '保存せずに閉じる', {
      danger: true,
      cancelLabel: '編集を続ける',
    });
    if (!ok) return;
  }
  hasUnsaved = null;
  go(hash);
}

/** 編集画面の一番下に固定する「閉じる」「保存」ボタン（スクロールしても常に押せる） */
function formActions(onClose) {
  return h(
    'div',
    { class: 'actions form-actions' },
    h('button', { class: 'btn', type: 'button', onclick: onClose }, '閉じる'),
    h('button', { class: 'btn btn-primary', type: 'submit' }, '保存'),
  );
}

/**
 * 入力内容が保存したときから変わったかを見張る。collect は今の入力内容を返す関数。
 * 画面を作り終えてから呼ぶ。保存できたら mark() で「今の内容が保存済み」とする。
 */
function trackUnsaved(collect) {
  let saved = JSON.stringify(collect());
  hasUnsaved = () => JSON.stringify(collect()) !== saved;
  return {
    mark: () => {
      saved = JSON.stringify(collect());
    },
  };
}

function chips(items) {
  return h('div', { class: 'chips' }, items.map((s) => h('span', { class: 'chip' }, s)));
}

function field(label, content, { required = false, forId = null, focus = null, focusSel = null } = {}) {
  return h(
    'div',
    { class: 'field', 'data-focus': focus, 'data-focus-sel': focusSel },
    forId
      ? h('label', { for: forId }, label, required ? h('span', { class: 'req' }, '必須') : null)
      : h('span', { class: 'label' }, label),
    content,
  );
}

function showErrors(errors, map) {
  let first = null;
  for (const [key, { input, error }] of Object.entries(map)) {
    error.textContent = errors[key] ?? '';
    if (errors[key]) {
      input.closest('.qa-row')?.classList.add('is-open'); // たたんでいても、まちがいのある項目は開く
      openDeepAround(input);
      input.setAttribute('aria-invalid', 'true');
      first ??= input;
    } else {
      input.removeAttribute('aria-invalid');
    }
  }
  first?.focus();
}

/** el を囲んでいる深掘り欄をすべて開く（閉じた深掘りの中の欄に移るとき用） */
function openDeepAround(el) {
  for (let box = el.closest('.deep-box'); box; box = box.parentElement?.closest('.deep-box')) box.openDeep?.();
}

/* ---------- 見ている項目から編集を開く ---------- */
/**
 * 次に開く編集画面で、自動でスクロールする場所。
 * { target: data-focus の値, focus: 入力を始めるか, offset: 画面の上からの位置（focus しないとき） }
 */
let pendingFocus = null;

function editAt(hash, target) {
  pendingFocus = { target, focus: true };
  go(hash);
}

/** 詳細画面の ✎ 用。押すとその項目の編集を開く関数（どの項目かを .target に持つ） */
const editTo = (hash, target) => Object.assign(() => editAt(hash, target), { target });

/** 詳細画面の見出しの横に置く「✎」ボタン */
function editBtn(label, onClick) {
  return h(
    'button',
    {
      class: 'edit-mini',
      type: 'button',
      'aria-label': `${label}を編集`,
      title: `${label}を編集`,
      'data-edit-target': onClick.target ?? null,
      onclick: onClick,
    },
    '✎',
  );
}

/** ヘッダーの下端（画面の上からの位置） */
const headerBottom = () => document.querySelector('.bar')?.getBoundingClientRect().bottom ?? 0;

/**
 * 詳細画面の大きな「編集」ボタン用。今画面に見えている一番上の項目の位置から、編集画面を開く。
 * 一番上を見ているときは、今まで通り編集画面の一番上から開く。
 */
function editFromView(hash) {
  const top = headerBottom();
  const seen = [...view.querySelectorAll('[data-edit-target]')].find((b) => b.getBoundingClientRect().bottom > top + 4);
  if (window.scrollY > 40 && seen) {
    // 見えていた項目が、編集画面でもだいたい同じ高さに来るようにする（入力は始めない）
    const offset = Math.max(8, seen.getBoundingClientRect().top - top);
    pendingFocus = { target: seen.dataset.editTarget, focus: false, offset };
  }
  go(hash);
}

/** 見出し＋✎ */
function labelRow(label, onEdit) {
  return h('div', { class: 'detail-label-row' }, h('span', { class: 'detail-label' }, label), editBtn(label, onEdit));
}

/* ---------- たたむ（タイトルだけ表示） ---------- */
const FOLD_FIELDS = 'fold-fields';
const FOLD_PREP = 'fold-prep';

/**
 * 詳細画面用。wrap の中の .fold-item を、たたむとタイトル（.fold-hit）だけの表示にする。
 * たたんだかどうかは key で覚えておき、編集画面と同じ状態にする。
 */
function foldToggle(key, wrap) {
  const btn = h('button', { class: 'btn btn-small fold-toggle', type: 'button' });
  const apply = (folded) => {
    wrap.classList.toggle('is-folded', folded);
    btn.textContent = folded ? '全部ひらく' : 'たたむ';
    btn.setAttribute('aria-pressed', String(folded));
    wrap.querySelectorAll('.fold-item').forEach((item) => item.classList.remove('is-open'));
    wrap.querySelectorAll('.fold-hit').forEach((hit) => {
      if (folded) {
        hit.setAttribute('role', 'button');
        hit.setAttribute('tabindex', '0');
        hit.setAttribute('aria-expanded', 'false');
      } else {
        hit.removeAttribute('role');
        hit.removeAttribute('tabindex');
        hit.removeAttribute('aria-expanded');
      }
    });
  };
  const flip = (hit) => {
    if (!wrap.classList.contains('is-folded')) return;
    const item = hit.closest('.fold-item');
    const open = item.classList.toggle('is-open');
    hit.setAttribute('aria-expanded', String(open));
  };
  wrap.addEventListener('click', (e) => {
    const hit = e.target.closest('.fold-hit');
    if (hit && wrap.contains(hit)) flip(hit);
  });
  wrap.addEventListener('keydown', (e) => {
    const hit = e.target.closest?.('.fold-hit');
    if (!hit || e.target !== hit || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    flip(hit);
  });
  btn.addEventListener('click', () => {
    const folded = !wrap.classList.contains('is-folded');
    lsSet(key, folded ? '1' : '0');
    apply(folded);
  });
  apply(lsGet(key) === '1');
  return btn;
}

function placeCaretAtEnd(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

/** 編集画面を開いた直後に、✎ を押した項目までスクロールして入力できる状態にする */
function applyPendingFocus() {
  const pending = pendingFocus;
  pendingFocus = null;
  if (!pending) return;
  const el = [...view.querySelectorAll('[data-focus]')].find((e) => e.dataset.focus === pending.target);
  if (!el) return;
  if (pending.focus) el.closest('.qa-row')?.classList.add('is-open'); // たたんでいても、その項目は開いて入力できるようにする
  if (!pending.focus) {
    requestAnimationFrame(() => {
      window.scrollTo(0, window.scrollY + el.getBoundingClientRect().top - headerBottom() - pending.offset);
    });
    return;
  }
  const pick = (sel) => (el.matches(sel) ? el : el.querySelector(sel));
  const input = el.dataset.focusSel ? pick(el.dataset.focusSel) : pick('.rich-input') || pick('textarea, input, button');
  requestAnimationFrame(() => {
    el.scrollIntoView({ block: 'center' });
    if (!input) return;
    input.focus({ preventScroll: true });
    if (input.isContentEditable) placeCaretAtEnd(input);
    else if (typeof input.setSelectionRange === 'function' && input.type !== 'date' && input.type !== 'url') {
      const n = input.value.length;
      input.setSelectionRange(n, n);
    }
  });
}

/* ---------- 色付きの文章（黄マーカー・赤文字・太字） ---------- */
const MARK_CLASS = { hl: 'm-hl', red: 'm-red', bold: 'm-bold' };
const MARK_BUTTONS = [
  { type: 'hl', label: 'マーカー', title: '黄色のマーカーを引く' },
  { type: 'red', label: '赤', title: '赤い文字にする' },
  { type: 'bold', label: '太字', title: '太字にする' },
  { type: 'clear', label: '色を消す', title: '選んだ部分の色や太字を消す' },
];

function markedNode(text, types) {
  return types.length ? h('span', { class: types.map((t) => MARK_CLASS[t]).join(' ') }, text) : text;
}

/** 表示用：色付きの文章 */
function richView(text, marks) {
  return h('div', { class: 'pre' }, markSegments(text, marks ?? []).map((seg) => markedNode(seg.text, seg.types)));
}

const BLOCK_TAGS = new Set(['DIV', 'P', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE']);
const isBlock = (el) => BLOCK_TAGS.has(el.nodeName);

/** 行の終わりに置かれただけの <br>（改行ではなく、空の行に高さを持たせるためのもの）か */
function isTrailingBr(br, root) {
  let n = br;
  for (;;) {
    let next = n.nextSibling;
    while (next && next.nodeType === Node.TEXT_NODE && next.data === '') next = next.nextSibling;
    if (next) return false;
    const p = n.parentNode;
    if (!p || p === root || isBlock(p)) return true;
    n = p;
  }
}

/** ブラウザが付けた書式（コピーや行の結合で付くもの）を、アプリの3種類に読み替える */
function stylesOf(el, inherited, colors) {
  const s = new Set(inherited);
  const cl = el.classList;
  if (cl?.contains('m-hl') || el.nodeName === 'MARK') s.add('hl');
  if (cl?.contains('m-red')) s.add('red');
  if (cl?.contains('m-bold') || el.nodeName === 'B' || el.nodeName === 'STRONG') s.add('bold');
  const st = el.style;
  if (st) {
    const fw = st.fontWeight;
    if (fw === 'bold' || fw === 'bolder' || Number(fw) >= 600) s.add('bold');
    if (st.backgroundColor && colors.hl.has(st.backgroundColor)) s.add('hl');
    if (st.color && colors.red.has(st.color)) s.add('red');
  }
  return s;
}

/** 今の画面の色（ライト・ダーク）で、マーカーと赤文字が実際に何色かを調べる */
function markColors(root) {
  const probeHl = h('span', { class: 'm-hl' });
  const probeRed = h('span', { class: 'm-red' });
  const box = h('span', { style: 'position:absolute;visibility:hidden' }, probeHl, probeRed);
  root.append(box);
  const colors = { hl: new Set([getComputedStyle(probeHl).backgroundColor]), red: new Set([getComputedStyle(probeRed).color]) };
  box.remove();
  return colors;
}

/**
 * 入力欄の中身を { text, marks } に読み取る。
 * points（[{ node, offset }]）を渡すと、その位置が文章の何文字目かを pos に入れる（選択範囲の変換用）。
 */
function readRich(root, points = []) {
  const colors = markColors(root);
  let text = '';
  const runs = [];
  let lineDirty = false;
  let closeBlock = false;
  const pending = [];
  const flush = () => {
    for (const p of pending.splice(0)) p.pos = text.length;
  };
  const newLine = () => {
    text += '\n';
    lineDirty = false;
  };
  const breakAfterBlock = () => {
    if (closeBlock) {
      newLine();
      closeBlock = false;
    }
  };
  const visit = (node, styles) => {
    const kids = [...node.childNodes];
    kids.forEach((child, i) => {
      for (const p of points) if (p.pos == null && p.node === node && p.offset === i) pending.push(p);
      if (child.nodeType === Node.TEXT_NODE) {
        const data = child.data.replace(/ /g, ' ');
        if (!data) {
          for (const p of points) if (p.pos == null && p.node === child) pending.push(p);
          return;
        }
        breakAfterBlock();
        flush();
        const start = text.length;
        for (const p of points) if (p.pos == null && p.node === child) p.pos = start + Math.min(p.offset, data.length);
        text += data;
        lineDirty = true;
        if (styles.size) runs.push({ s: start, e: text.length, types: [...styles] });
      } else if (child.nodeName === 'BR') {
        if (isTrailingBr(child, root)) return;
        breakAfterBlock();
        flush();
        newLine();
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const block = isBlock(child);
        if (block) {
          if (closeBlock) {
            newLine();
            closeBlock = false;
          } else if (lineDirty) newLine();
        }
        visit(child, stylesOf(child, styles, colors));
        if (block) {
          flush();
          closeBlock = true;
        }
      }
    });
    for (const p of points) if (p.pos == null && p.node === node && p.offset >= kids.length) pending.push(p);
  };
  visit(root, new Set());
  flush();
  for (const p of points) if (p.pos == null) p.pos = text.length;
  const marks = runs.flatMap((r) => r.types.map((t) => ({ s: r.s, e: r.e, t })));
  return { text, marks: normalizeMarks(marks, text.length) };
}

/** アプリが作る要素（行の div、br、色の span）以外が混ざったか */
function hasForeignMarkup(root) {
  for (const el of root.querySelectorAll('*')) {
    if (el.nodeName === 'BR') continue;
    if (el.nodeName === 'DIV' && el.parentNode === root && !el.attributes.length) continue;
    if (el.nodeName === 'SPAN' && !el.hasAttribute('style') && el.classList.length && [...el.classList].every((c) => c.startsWith('m-'))) continue;
    return true;
  }
  return false;
}

/** 選択範囲を覚えておく入力欄（ボタンを押すと選択が外れる端末のため） */
let activeRichEditor = null;
document.addEventListener('selectionchange', () => {
  if (activeRichEditor?.area.isConnected) activeRichEditor.saveRange();
});

/**
 * 色を付けられる入力欄。文字を選んで「マーカー」「赤」「太字」を押すと、その場で色が付く。
 * value() は { text, marks } を返す。
 */
function richEditor({ text = '', marks = [], placeholder = '', label = '', id = null } = {}) {
  const area = h('div', {
    class: 'rich-input',
    contenteditable: 'true',
    role: 'textbox',
    'aria-multiline': 'true',
    'aria-label': label || placeholder,
    'data-placeholder': placeholder,
    id,
  });
  let lines = []; // 描いた行と文字の位置（選択範囲を戻すため）
  let lastRange = null;
  let composing = false;

  const updateEmpty = () => area.classList.toggle('is-empty', !area.textContent && area.querySelectorAll('br').length <= 1 && area.querySelectorAll('div').length <= 1);

  function paint(t, ms, sel = null) {
    lines = [];
    const rows = [[]];
    for (const seg of markSegments(t, ms)) {
      seg.text.split('\n').forEach((piece, i) => {
        if (i > 0) rows.push([]);
        if (piece) rows[rows.length - 1].push({ text: piece, types: seg.types });
      });
    }
    let pos = 0;
    area.replaceChildren(
      ...rows.map((row) => {
        const div = h('div', {});
        const info = { div, start: pos, nodes: [] };
        if (!row.length) div.append(h('br'));
        for (const piece of row) {
          const tn = document.createTextNode(piece.text);
          div.append(piece.types.length ? h('span', { class: piece.types.map((x) => MARK_CLASS[x]).join(' ') }, tn) : tn);
          info.nodes.push({ node: tn, start: pos, end: pos + piece.text.length });
          pos += piece.text.length;
        }
        info.end = pos;
        lines.push(info);
        pos += 1; // 改行の分
        return div;
      }),
    );
    updateEmpty();
    if (sel) select(sel.start, sel.end);
  }

  function domPoint(pos) {
    const line = lines.find((l) => pos >= l.start && pos <= l.end) ?? lines[lines.length - 1];
    if (!line) return { node: area, offset: 0 };
    const hit = line.nodes.find((n) => pos <= n.end);
    if (!hit) return { node: line.div, offset: line.div.childNodes.length && line.div.firstChild.nodeName === 'BR' ? 0 : line.div.childNodes.length };
    return { node: hit.node, offset: Math.max(0, pos - hit.start) };
  }

  function select(start, end) {
    const a = domPoint(start);
    const b = domPoint(end);
    const range = document.createRange();
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    lastRange = range.cloneRange();
  }

  /** 今の選択範囲（入力欄の外にはみ出した分は端にそろえる） */
  function currentRange() {
    const sel = window.getSelection();
    let range = sel.rangeCount ? sel.getRangeAt(0) : null;
    if (!range || !area.contains(range.commonAncestorContainer)) {
      // ボタンを押したときに選択が外れる端末もあるので、最後に選んでいた範囲を使う
      range = lastRange && area.contains(lastRange.commonAncestorContainer) ? lastRange : null;
    }
    return range;
  }

  function applyMark(kind) {
    const range = currentRange();
    if (!range) return toast('色を付けたい文字を選んでください');
    const pts = [
      { node: range.startContainer, offset: range.startOffset },
      { node: range.endContainer, offset: range.endOffset },
    ];
    const { text: t, marks: ms } = readRich(area, pts);
    const start = Math.min(pts[0].pos, pts[1].pos);
    const end = Math.max(pts[0].pos, pts[1].pos);
    if (start === end) return toast('色を付けたい文字を選んでください');
    const next = kind === 'clear' ? clearMarks(ms, start, end, t.length) : toggleMark(ms, start, end, kind, t.length);
    paint(t, next, { start, end });
  }

  /** 書式の混ざった中身をアプリの形に描き直す（カーソルの位置は保つ） */
  function tidy() {
    if (composing || !hasForeignMarkup(area)) return;
    const sel = window.getSelection();
    const range = sel.rangeCount && area.contains(sel.getRangeAt(0).commonAncestorContainer) ? sel.getRangeAt(0) : null;
    const pts = range
      ? [
          { node: range.startContainer, offset: range.startOffset },
          { node: range.endContainer, offset: range.endOffset },
        ]
      : [];
    const { text: t, marks: ms } = readRich(area, pts);
    paint(t, ms, range ? { start: pts[0].pos, end: pts[1].pos } : null);
  }

  area.addEventListener('input', () => {
    updateEmpty();
    tidy();
  });
  area.addEventListener('compositionstart', () => (composing = true));
  area.addEventListener('compositionend', () => {
    composing = false;
    tidy();
  });
  area.addEventListener('paste', (e) => {
    // 貼り付けは文字だけにする（ほかのアプリの色や大きさを持ち込まない）
    e.preventDefault();
    const t = e.clipboardData?.getData('text/plain') ?? '';
    if (t) document.execCommand('insertText', false, t);
  });
  area.addEventListener('drop', (e) => e.preventDefault());
  area.addEventListener('beforeinput', (e) => {
    if (e.inputType === 'formatBold') {
      e.preventDefault();
      applyMark('bold');
    } else if (e.inputType.startsWith('format') || e.inputType === 'insertFromDrop') {
      e.preventDefault();
    }
  });
  const editor = {
    area,
    saveRange() {
      const sel = window.getSelection();
      if (sel.rangeCount && area.contains(sel.getRangeAt(0).commonAncestorContainer)) lastRange = sel.getRangeAt(0).cloneRange();
    },
  };
  area.addEventListener('focus', () => (activeRichEditor = editor));

  const toolbar = h(
    'div',
    { class: 'rich-toolbar', role: 'toolbar', 'aria-label': '文字の色' },
    MARK_BUTTONS.map((b) =>
      h(
        'button',
        {
          class: `rich-btn rich-btn-${b.type}`,
          type: 'button',
          title: b.title,
          'aria-label': b.title,
          // 押しても入力欄の選択が外れないようにする
          onpointerdown: (e) => e.preventDefault(),
          onmousedown: (e) => e.preventDefault(),
          onclick: () => applyMark(b.type),
        },
        b.label,
      ),
    ),
  );
  const wrap = h('div', { class: 'rich' }, toolbar, area);
  let hideTimer;
  wrap.addEventListener('focusin', () => {
    clearTimeout(hideTimer);
    wrap.classList.add('is-active');
  });
  wrap.addEventListener('focusout', () => {
    hideTimer = setTimeout(() => {
      if (!wrap.contains(document.activeElement)) wrap.classList.remove('is-active');
    }, 150);
  });

  paint(String(text ?? ''), normalizeMarks(marks, String(text ?? '').length));
  return { el: wrap, area, value: () => readRich(area) };
}

/* ---------- ログイン ---------- */
function renderLogin() {
  setHeader('転職先メモ', { settings: false });
  refreshView = null;
  refreshStatus = null;
  leaveView?.();
  leaveView = null;
  hasUnsaved = null;
  const email = h('input', { id: 'l-email', type: 'email', autocomplete: 'username', inputmode: 'email', autocapitalize: 'off' });
  const password = h('input', { id: 'l-password', type: 'password', autocomplete: 'current-password' });
  const error = h('div', { class: 'error', role: 'alert' });
  const submit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'ログイン');

  const onSubmit = async (e) => {
    e.preventDefault();
    error.textContent = '';
    submit.disabled = true;
    submit.textContent = 'ログイン中…';
    try {
      await store.signIn(email.value, password.value);
      // 画面の切り替えは onAuth が行う
    } catch (err) {
      error.textContent = store.authErrorMessage(err);
      submit.disabled = false;
      submit.textContent = 'ログイン';
    }
  };

  const onReset = async () => {
    error.textContent = '';
    if (!email.value.trim()) {
      error.textContent = '先にメールアドレスを入力してください';
      email.focus();
      return;
    }
    try {
      await store.resetPassword(email.value);
      toast('パスワード再設定のメールを送りました', 4000);
    } catch (err) {
      error.textContent = store.authErrorMessage(err);
    }
  };

  view.replaceChildren(
    h(
      'form',
      { class: 'form login', novalidate: true, onsubmit: onSubmit },
      h('p', { class: 'lead' }, 'Firebase に登録したメールアドレスとパスワードでログインしてください。スマホとパソコンで同じデータを見られます。'),
      field('メールアドレス', email, { forId: 'l-email' }),
      field('パスワード', password, { forId: 'l-password' }),
      error,
      submit,
      h('button', { class: 'link-btn', type: 'button', onclick: onReset }, 'パスワードを忘れた場合'),
    ),
  );
}

function renderSetupNeeded() {
  setHeader('転職先メモ', { settings: false });
  view.replaceChildren(
    h(
      'div',
      { class: 'empty' },
      h('strong', {}, 'Firebase の設定がまだです'),
      'js/firebase-config.js に Firebase の設定値を入れてください。',
    ),
  );
}

function renderLoading(message = '読み込み中…') {
  setHeader('転職先メモ', { settings: false });
  view.replaceChildren(h('div', { class: 'empty' }, message));
}

/* ---------- 一覧 ---------- */
function renderList() {
  setHeader('転職先メモ', { add: true });

  const listEl = h('ul', { class: 'list' });
  const countEl = h('p', { class: 'count' });
  const filtersEl = h('div', { class: 'filters' });
  const search = h('input', {
    class: 'search',
    type: 'search',
    placeholder: '会社名・メモで検索',
    'aria-label': '会社名・メモで検索',
    value: listState.query,
    oninput: (e) => {
      listState.query = e.target.value;
      update();
    },
  });
  const toolbar = h('div', { class: 'toolbar' }, search, filtersEl);
  const sortHint = h('p', { class: 'sort-hint muted small', hidden: true }, '右の ⠿ を押したまま上下に動かすと、順番を入れ替えられます');
  const commonBtn = h(
    'button',
    { class: 'btn common-prep-btn', type: 'button', onclick: () => go('#/prep') },
    `📝 共通の面接メモ（${store.getCommonPrep().length}件）`,
  );

  function update() {
    const all = store.getAll();
    if (all.length === 0) {
      view.replaceChildren(
        commonBtn,
        h('div', { class: 'empty' }, h('strong', {}, '行きたい会社を登録しましょう'), '右下の「＋」から登録できます'),
      );
      return;
    }
    commonBtn.textContent = `📝 共通の面接メモ（${store.getCommonPrep().length}件）`;
    if (!view.contains(toolbar)) view.replaceChildren(commonBtn, toolbar, countEl, sortHint, listEl);

    const sites = usedSites(all);
    if (listState.site && !sites.includes(listState.site)) listState.site = '';
    filtersEl.hidden = sites.length === 0;
    filtersEl.replaceChildren(
      ...['', ...sites].map((s) =>
        h(
          'button',
          {
            class: 'filter',
            type: 'button',
            'aria-pressed': String(listState.site === s),
            onclick: () => {
              listState.site = s;
              update();
            },
          },
          s || 'すべて',
        ),
      ),
    );

    const items = filterCompanies(all, listState);
    countEl.textContent = `${items.length}件`;
    if (items.length === 0) {
      listEl.replaceChildren(h('li', { class: 'empty' }, '条件に合う会社はありません'));
      return;
    }
    // 検索・絞り込み中は一部の会社しか見えず、どこに入れるかがあいまいになるので並べ替えない
    const canSort = !listState.query.trim() && !listState.site && items.length > 1;
    sortHint.hidden = !canSort || hintSeen();
    const allSessions = store.getAllSessions();
    // 作り直す前につまみにフォーカスがあったら、作り直したあとも同じ会社のつまみに戻す（↑↓キーで続けて動かせるように）
    const focusedId = document.activeElement?.matches?.('.drag-handle') ? document.activeElement.closest('.card-row')?.dataset.id : null;
    listEl.replaceChildren(
      ...items.map((c) => {
        const n = allSessions.filter((s) => s.companyId === c.id).length;
        return h(
          'li',
          { class: 'card-row', 'data-id': c.id },
          h(
            'button',
            { class: 'card', type: 'button', onclick: () => go(companyHash(c.id)) },
            h('div', { class: 'card-name' }, c.name),
            c.sites.length ? chips(c.sites) : null,
            c.memo ? h('div', { class: 'card-memo' }, c.memo) : null,
            n ? h('div', { class: 'card-meta' }, `面接・セミナー記録 ${n}件`) : null,
          ),
          canSort ? dragHandle(`「${c.name}」`) : null,
        );
      }),
    );
    if (focusedId) listEl.querySelector(`.card-row[data-id="${CSS.escape(focusedId)}"] .drag-handle`)?.focus({ preventScroll: true });
  }

  // つまみ（⠿）で会社の順番を入れ替える。動かした会社の並び順だけを保存する
  let pending = false; // ドラッグ中に届いた同期を、離したあとで画面に出す
  const sorter = sortable(listEl, {
    item: '.card-row',
    handle: '.drag-handle',
    insets: sortInsets,
    onEnd: () => {
      if (pending) {
        pending = false;
        update();
      }
    },
    onMove: (from, to, rowEl, how) => {
      const id = rowEl.dataset.id;
      markHintSeen();
      store.moveCompanyTo(id, to); // 保存すると画面も作り直される（つまみのフォーカスは update() が戻す）
      const handle = listEl.querySelector(`.card-row[data-id="${CSS.escape(id)}"] .drag-handle`);
      handle?.focus({ preventScroll: true });
      if (how === 'key') handle?.closest('.card-row').scrollIntoView({ block: 'nearest' });
    },
  });
  // ドラッグ中に同期で一覧が作り直されると、つかんでいる行が消えてしまうので、離すまで待つ
  const refresh = () => (sorter.isDragging() ? (pending = true) : update());

  update();
  refreshView = refresh;
}

/** 「⠿で並べ替えられます」の案内は、一度並べ替えたら出さない */
const HINT_KEY = 'sort-hint-seen';
function hintSeen() {
  try {
    return localStorage.getItem(HINT_KEY) === '1';
  } catch {
    return false;
  }
}
function markHintSeen() {
  try {
    localStorage.setItem(HINT_KEY, '1');
  } catch {
    // 保存できなくても困らない
  }
  document.querySelector('.sort-hint')?.setAttribute('hidden', '');
}

/* ---------- 会社の詳細 ---------- */
function renderDetail(id) {
  const c = store.get(id);
  if (!c) return renderNotFound('この会社は見つかりませんでした');
  setHeader(c.name, { back: true });

  const fmt = (iso) => new Date(iso).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' });
  const list = sessionsOf(store.getAllSessions(), c.id);
  const editHash = `${companyHash(c.id)}/edit`;
  const edit = (target) => editTo(editHash, target);

  view.replaceChildren(
    h(
      'div',
      { class: 'detail' },
      h('div', { class: 'detail-title-row' }, h('h2', {}, c.name), editBtn('会社名', edit('name'))),
      h('div', {}, labelRow('利用サイト', edit('sites')), c.sites.length ? chips(c.sites) : h('span', { class: 'muted' }, '未登録')),
      h(
        'div',
        {},
        labelRow('求人URL', edit('url')),
        c.url
          ? h('a', { class: 'detail-url', href: c.url, target: '_blank', rel: 'noopener noreferrer' }, c.url)
          : h('span', { class: 'muted' }, '未登録'),
      ),
      h('div', {}, labelRow('メモ', edit('memo')), c.memo ? richView(c.memo, c.memoMarks) : h('span', { class: 'muted' }, '未登録')),
      detailFields(c, edit),
      detailPrep(c, edit),
      h('div', { class: 'detail-meta' }, `登録 ${fmt(c.createdAt)}・更新 ${fmt(c.updatedAt)}`),
    ),
    h(
      'div',
      { class: 'actions', style: 'margin-top:14px' },
      h('button', { class: 'btn btn-danger', type: 'button', onclick: () => onDelete(c) }, '削除'),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => editFromView(`${companyHash(c.id)}/edit`) }, '編集'),
    ),
    h(
      'section',
      { class: 'sessions' },
      h(
        'div',
        { class: 'section-head' },
        h('h3', {}, '面接・セミナー記録'),
        h('button', { class: 'btn btn-small', type: 'button', onclick: () => go(`${companyHash(c.id)}/s/new`) }, '＋ 記録を追加'),
      ),
      list.length
        ? h(
            'ul',
            { class: 'list' },
            list.map((s) =>
              h(
                'li',
                {},
                h(
                  'button',
                  { class: 'card', type: 'button', onclick: () => go(sessionHash(c.id, s.id)) },
                  h('div', { class: 'card-meta' }, [formatDate(s.date) || '日付なし', h('span', { class: 'chip chip-sub' }, s.type)]),
                  h('div', { class: 'card-name' }, sessionLabel(s)),
                  h('div', { class: 'card-memo' }, `聞かれたこと ${s.asked.length}件・自分の質問 ${s.myQuestions.length}件`),
                ),
              ),
            ),
          )
        : h('p', { class: 'muted small' }, '面接やセミナーで聞かれたこと、自分がした質問を記録できます'),
    ),
  );
}

/** 詳細画面の「自分で作る項目」。たたむとタイトルだけになる */
function detailFields(c, edit) {
  const list = fieldsOf(c);
  if (!list.length) return null;
  const wrap = h(
    'div',
    { class: 'fold-list' },
    list.map((f) =>
      h(
        'div',
        { class: 'custom-field fold-item' },
        h('div', { class: 'detail-label-row' }, h('span', { class: 'detail-label fold-hit' }, f.title), editBtn(f.title, edit(`field:${f.id}`))),
        h('div', { class: 'fold-body' }, f.body ? richView(f.body, f.bodyMarks) : h('span', { class: 'muted' }, '未記入')),
      ),
    ),
  );
  return h(
    'div',
    { class: 'fold-section' },
    h('div', { class: 'detail-label-row' }, h('span', { class: 'detail-label' }, `自分で作る項目（${list.length}件）`), foldToggle(FOLD_FIELDS, wrap)),
    wrap,
  );
}

/** 詳細画面の「面接で話すこと」。たたむとお題だけになる */
function detailPrep(c, edit) {
  const items = prepOf(c);
  const list = prepList(items, {
    action: (p) => editBtn(`お題「${p.title}」`, edit(`prep:${p.id}`)),
    empty: '未登録（志望動機・自己PRなど、面接で言うことを準備できます）',
    fold: true,
  });
  const row = labelRow(`面接で話すこと（${items.length}件）`, edit('prep'));
  if (items.length) row.append(h('div', { class: 'label-btns' }, foldToggle(FOLD_PREP, list), row.lastChild));
  return h('div', { class: 'prep' }, row, list);
}

/** お題＋話すことの一覧。action(p) でお題の横に置くボタンを作る。fold: true でたためるようにする */
function prepList(items, { action = null, empty = '未登録', fold = false } = {}) {
  if (!items.length) return h('span', { class: 'muted' }, empty);
  return h(
    'ol',
    { class: fold ? 'qa-list fold-list' : 'qa-list' },
    items.map((p) =>
      h(
        'li',
        { class: fold ? 'qa-item fold-item' : 'qa-item' },
        h('div', { class: 'qa-q prep-topic' }, h('span', { class: fold ? 'fold-hit' : null }, p.title), action ? action(p) : null),
        h(
          'div',
          { class: 'fold-body' },
          p.body ? h('div', { class: 'qa-a' }, richView(p.body, p.bodyMarks)) : h('div', { class: 'muted small' }, '未記入'),
          deepView(deepOf(p), 1, p.title),
        ),
      ),
    ),
  );
}

/** 深掘りを読む表示。ボタンを押すと開く（開いた状態は覚えず、毎回閉じた状態から） */
function deepView(list, level = 1, name = '') {
  if (!list.length) return null;
  const panel = h(
    'ol',
    { class: 'deep-list', hidden: true },
    list.map((d) =>
      h(
        'li',
        { class: 'deep-item' },
        h('div', { class: 'deep-q' }, h('span', { class: 'deep-tag' }, deepQName(level)), h('span', {}, d.q || '（質問なし）')),
        h('span', { class: 'deep-tag' }, '答え'),
        d.a ? h('div', { class: 'qa-a deep-a' }, richView(d.a, d.aMarks)) : h('div', { class: 'muted small' }, '未記入'),
        level < DEEP_LEVELS ? deepView(deepOf(d), level + 1, d.q) : null,
      ),
    ),
  );
  const toggle = h('button', {
    class: 'btn btn-small deep-toggle',
    type: 'button',
    'aria-expanded': 'false',
    onclick: () => {
      panel.hidden = !panel.hidden;
      toggle.setAttribute('aria-expanded', String(!panel.hidden));
      box.classList.toggle('is-open', !panel.hidden);
    },
  }, deepLabel(level, list.length, name));
  const box = h('div', { class: `deep-box deep-level-${level}` }, toggle, panel);
  return box;
}

/* ---------- 共通の面接メモ ---------- */
function renderCommonPrep() {
  setHeader('共通の面接メモ', { back: true });
  const items = store.getCommonPrep();
  const editHash = '#/prep/edit';
  view.replaceChildren(
    h(
      'div',
      { class: 'detail prep' },
      h('p', { class: 'muted small' }, 'どの会社の面接でも使うメモです。会社の編集画面で横に出して、その会社のメモにコピーできます。'),
      labelRow(`お題（${items.length}件）`, editTo(editHash, 'prep')),
      prepList(items, {
        action: (p) => editBtn(`お題「${p.title}」`, editTo(editHash, `prep:${p.id}`)),
        empty: '未登録（自己紹介・自己PR・転職理由など、どの会社でも話すことを準備できます）',
      }),
    ),
    h(
      'div',
      { class: 'actions', style: 'margin-top:14px' },
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => editFromView(editHash) }, '編集'),
    ),
  );
}

function renderCommonPrepForm() {
  setHeader('共通の面接メモを編集', { back: true, settings: false });
  refreshView = null;
  let existing = store.getCommonPrep();
  const prep = fieldsEditor(existing, PREP_EDITOR);
  let unsaved = null;
  const onSubmit = (e) => {
    e.preventDefault();
    try {
      const saved = store.updateCommonPrep(prep.value());
      const trashed = removedFields(existing, saved.prep).length;
      // 保存しても編集画面のまま、スクロールの位置もそのままにする
      existing = saved.prep;
      showErrors({}, prep.errorTargets());
      unsaved.mark();
      toast(trashed ? `保存しました（消したお題${trashed}件はゴミ箱に移しました）` : '保存しました', trashed ? 4000 : 2500);
    } catch (err) {
      if (err instanceof store.ValidationError) showErrors(err.errors, prep.errorTargets());
      else toast(err.message);
    }
  };
  view.replaceChildren(
    h(
      'form',
      { class: 'form', novalidate: true, onsubmit: onSubmit },
      h('div', { class: 'field', 'data-focus': 'prep', 'data-focus-sel': '.field-title-input, .btn-add' }, h('span', { class: 'label' }, '共通の面接メモ'), prep.el),
      formActions(() => leaveForm('#/prep')),
    ),
  );
  unsaved = trackUnsaved(() => prep.value());
}

/** 横に出す表示で、どのタブを開いているか・どの会社を選んでいるか（端末ごとに覚える） */
const SIDE_TAB_KEY = 'side-panel-tab';
const SIDE_OTHER_KEY = 'side-panel-other-company';
const SIDE_TABS = [
  { key: 'common', label: '共通メモ' },
  { key: 'self', label: 'この会社のメモ' },
  { key: 'other', label: 'ほかの会社' },
];

/**
 * 会社の編集画面で、メモを横（スマホは画面の下半分）に出す部品。タブで3つを切り替える。
 * - 共通メモ：共通の面接メモ。「この会社にコピー」で面接で話すことに追加
 * - この会社のメモ：編集中のこの会社のメモ・自分で作る項目・面接で話すこと（今の入力内容）
 * - ほかの会社：選んだ会社のメモ・自分で作る項目・面接で話すこと。お題や項目はこの会社にコピーできる
 * 横に出した内容は読むだけ（文字を選んでのコピー＆貼り付けはできる）。
 */
function commonPrepPanel({ prepEditor, fieldsEditor: fieldsEd, current, companyId }) {
  let open = lsGet(COMMON_PANEL_KEY) === 'open';
  let tab = SIDE_TABS.some((t) => t.key === lsGet(SIDE_TAB_KEY)) ? lsGet(SIDE_TAB_KEY) : 'common';
  const panel = h('aside', { class: 'common-panel', 'aria-label': 'メモを横に表示' });
  const toggle = h('button', { class: 'btn btn-small common-toggle', type: 'button', onclick: () => setOpen(!open) });

  const copyBtn = (label, onClick) =>
    h('button', { class: 'btn btn-small copy-btn', type: 'button', onclick: onClick }, label);
  const copyPrep = (p) =>
    copyBtn('この会社にコピー', () => {
      prepEditor.add(copyPrepItem(p));
      toast(`「${p.title}」を面接で話すことにコピーしました`);
    });
  const copyField = (f) =>
    copyBtn('この会社にコピー', () => {
      fieldsEd.add(copyPrepItem(f));
      toast(`「${f.title}」を自分で作る項目にコピーしました`);
    });
  const section = (title, content) => h('section', { class: 'side-section' }, h('h4', { class: 'side-section-title' }, title), content);

  /** 1社分のメモ・自分で作る項目・面接で話すことを並べる */
  const companyView = (c, { copy }) =>
    h(
      'div',
      {},
      section('メモ', c.memo ? richView(c.memo, c.memoMarks) : h('span', { class: 'muted' }, '未登録')),
      fieldsOf(c).length ? section('自分で作る項目', prepList(fieldsOf(c), { action: copy ? copyField : null })) : null,
      section(`面接で話すこと（${prepOf(c).length}件）`, prepList(prepOf(c), { action: copy ? copyPrep : null, empty: '未登録' })),
    );

  const otherCompanies = () => sortCompanies(store.getAll().filter((c) => c.id !== companyId()));

  const body = () => {
    if (tab === 'common') {
      return prepList(store.getCommonPrep(), {
        action: copyPrep,
        empty: '共通の面接メモはまだありません。ホーム画面の「📝 共通の面接メモ」から書けます。',
      });
    }
    if (tab === 'self') {
      return h(
        'div',
        {},
        h(
          'p',
          { class: 'muted small side-note' },
          '今の入力内容です（保存前の内容も出ます）。',
          h('button', { class: 'link-btn', type: 'button', onclick: () => draw() }, '最新にする'),
        ),
        companyView(current(), { copy: false }),
      );
    }
    const others = otherCompanies();
    if (!others.length) return h('p', { class: 'muted' }, 'ほかの会社はまだ登録されていません。');
    let id = lsGet(SIDE_OTHER_KEY);
    if (!others.some((c) => c.id === id)) id = others[0].id;
    const select = h(
      'select',
      {
        class: 'side-company-select',
        'aria-label': '表示する会社',
        onchange: (e) => {
          lsSet(SIDE_OTHER_KEY, e.target.value);
          draw();
        },
      },
      others.map((c) => h('option', { value: c.id }, c.name)),
    );
    select.value = id;
    return h('div', {}, select, companyView(store.get(id), { copy: true }));
  };

  function draw() {
    const scroller = h('div', { class: 'common-panel-body' }, body());
    panel.replaceChildren(
      h(
        'div',
        { class: 'common-panel-head' },
        h(
          'div',
          { class: 'side-tabs', role: 'tablist' },
          SIDE_TABS.map((t) =>
            h(
              'button',
              {
                class: 'side-tab',
                type: 'button',
                role: 'tab',
                'aria-selected': String(t.key === tab),
                onclick: () => {
                  tab = t.key;
                  lsSet(SIDE_TAB_KEY, tab);
                  draw();
                },
              },
              t.label,
            ),
          ),
        ),
        h('button', { class: 'icon-mini', type: 'button', 'aria-label': '横の表示を閉じる', title: '横の表示を閉じる', onclick: () => setOpen(false) }, '×'),
      ),
      scroller,
    );
  }
  function setOpen(v) {
    open = v;
    lsSet(COMMON_PANEL_KEY, v ? 'open' : 'closed');
    toggle.textContent = open ? '横の表示を閉じる' : 'メモを横に出す';
    toggle.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    view.classList.toggle('common-panel-open', open);
    if (open) draw();
  }
  setOpen(open);
  return { toggle, panel, close: () => view.classList.remove('common-panel-open') };
}

async function onDelete(c) {
  const n = store.sessionsFor(c.id).length;
  const extra = n ? `面接・セミナー記録${n}件も一緒に削除されます。` : '';
  const msg = `「${c.name}」を削除しますか？${extra}削除したものは${TRASH_DAYS}日間ゴミ箱に残り、設定から戻せます。`;
  if (!(await confirmDialog(msg, '削除する', { danger: true }))) return;
  const trashId = store.remove(c.id);
  go('#/');
  toastUndoTrash(`「${c.name}」を削除しました`, trashId, (where) => go(companyHash(where.companyId)));
}

/* ---------- 会社の登録／編集 ---------- */
function renderForm(id) {
  let existing = null;
  if (id) {
    existing = store.get(id);
    if (!existing) return renderNotFound('この会社は見つかりませんでした');
  }
  setHeader(existing ? '編集' : '会社を登録', { back: true, settings: false });
  refreshView = null;

  const selected = new Set(existing?.sites ?? []);
  const siteChoices = [...new Set([...PRESET_SITES, ...usedSites(store.getAll()), ...selected])];

  const nameInput = h('input', { id: 'f-name', type: 'text', autocomplete: 'off', maxlength: String(NAME_MAX), value: existing?.name ?? '' });
  const urlInput = h('input', {
    id: 'f-url',
    type: 'url',
    inputmode: 'url',
    autocomplete: 'off',
    autocapitalize: 'off',
    placeholder: 'https://',
    value: existing?.url ?? '',
  });
  const memo = richEditor({ id: 'f-memo', text: existing?.memo ?? '', marks: existing?.memoMarks, placeholder: '志望動機、気になる点など', label: 'メモ' });
  const nameErr = h('div', { class: 'error', role: 'alert' });
  const urlErr = h('div', { class: 'error', role: 'alert' });
  const fields = fieldsEditor(fieldsOf(existing), { usedTitles: usedFieldTitles(store.getAll()), foldKey: FOLD_FIELDS });
  const prep = fieldsEditor(prepOf(existing), { ...PREP_EDITOR, foldKey: FOLD_PREP });
  // 横に出す表示の「この会社のメモ」は、保存前でも今の入力内容を出す
  const common = commonPrepPanel({
    prepEditor: prep,
    fieldsEditor: fields,
    current: () => {
      const { text, marks } = memo.value();
      const filled = (list) => list.filter((f) => f.title.trim() || f.body.trim());
      return { memo: text, memoMarks: marks, fields: filled(fields.value()), prep: filled(prep.value()) };
    },
    companyId: () => existing?.id ?? null,
  });
  leaveView = common.close;

  const optionsEl = h('div', { class: 'site-options', role: 'group', 'aria-label': '利用サイト' });
  const drawSites = () => {
    optionsEl.replaceChildren(
      ...siteChoices.map((s) =>
        h(
          'button',
          {
            class: 'site-option',
            type: 'button',
            'aria-pressed': String(selected.has(s)),
            onclick: (e) => {
              if (selected.has(s)) selected.delete(s);
              else selected.add(s);
              e.currentTarget.setAttribute('aria-pressed', String(selected.has(s)));
            },
          },
          s,
        ),
      ),
    );
  };
  drawSites();

  const customInput = h('input', { type: 'text', placeholder: 'その他のサイト名', 'aria-label': 'その他のサイト名', autocomplete: 'off' });
  const addCustom = () => {
    const v = customInput.value.trim();
    if (!v) return;
    if (!siteChoices.includes(v)) siteChoices.push(v);
    selected.add(v);
    customInput.value = '';
    drawSites();
  };
  customInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      addCustom();
    }
  });

  const collect = () => ({
    name: nameInput.value,
    sites: siteChoices.filter((s) => selected.has(s)),
    url: urlInput.value,
    ...(({ text, marks }) => ({ memo: text, memoMarks: marks }))(memo.value()),
    fields: fields.value(),
    prep: prep.value(),
    // 「その他のサイト名」に書いただけでまだ追加していない文字も、変更として数える
    pendingSite: customInput.value.trim(),
  });
  const errorTargets = () => ({
    name: { input: nameInput, error: nameErr },
    url: { input: urlInput, error: urlErr },
    ...fields.errorTargets(),
    ...prep.errorTargets(),
  });
  let unsaved = null;

  const onSubmit = (e) => {
    e.preventDefault();
    if (customInput.value.trim()) addCustom();
    const { pendingSite, ...input } = collect();
    try {
      const isNew = !existing;
      const saved = existing ? store.update(existing.id, input) : store.add(input);
      const trashed = existing
        ? removedFields(fieldsOf(existing), saved.fields).length + removedFields(prepOf(existing), saved.prep).length
        : 0;
      // 保存しても編集画面のまま、スクロールの位置もそのままにする。
      // 次の保存は今保存した内容との差で考える（新しく登録した会社は、次から上書き保存になる）
      existing = saved;
      if (isNew) {
        history.replaceState(null, '', `${companyHash(saved.id)}/edit`);
        setHeader('編集', { back: true, settings: false });
      }
      showErrors({}, errorTargets());
      unsaved.mark();
      toast(isNew ? '登録しました' : trashed ? `保存しました（消した項目${trashed}件はゴミ箱に移しました）` : '保存しました', trashed ? 4000 : 2500);
    } catch (err) {
      if (err instanceof store.ValidationError) {
        showErrors(err.errors, errorTargets());
      } else {
        toast(err.message);
      }
    }
  };

  view.replaceChildren(
    h(
      'form',
      { class: 'form', novalidate: true, onsubmit: onSubmit },
      field('会社名', [nameInput, nameErr], { required: true, forId: 'f-name', focus: 'name', focusSel: '#f-name' }),
      field(
        '利用サイト（複数選べます）',
        [optionsEl, h('div', { class: 'site-add' }, customInput, h('button', { class: 'btn btn-small', type: 'button', onclick: addCustom }, '追加'))],
        { focus: 'sites', focusSel: '.site-option' },
      ),
      field('求人URL', [urlInput, urlErr], { forId: 'f-url', focus: 'url', focusSel: '#f-url' }),
      h('div', { class: 'field', 'data-focus': 'memo' }, h('span', { class: 'label' }, 'メモ'), memo.el),
      h('div', { class: 'field' }, h('div', { class: 'prep-label-row' }, h('span', { class: 'label' }, '自分で作る項目'), fields.foldBtn), fields.el),
      h(
        'div',
        { class: 'field', 'data-focus': 'prep', 'data-focus-sel': '.field-title-input, .btn-add' },
        h('div', { class: 'prep-label-row' }, h('span', { class: 'label' }, '面接で話すこと'), h('div', { class: 'label-btns' }, prep.foldBtn, common.toggle)),
        prep.el,
      ),
      formActions(() => leaveForm(parentHash())),
    ),
    common.panel,
  );
  unsaved = trackUnsaved(collect);
  if (!existing) nameInput.focus();
}

/** はじめて使うときに出す項目名の候補 */
const FIELD_SUGGESTIONS = ['逆質問', '志望動機', '自己PR'];

/** 「面接で話すこと」用の設定（自分で作る項目と同じ部品を、お題＋話すことの形で使う） */
const PREP_EDITOR = {
  key: 'prep',
  titleLabel: 'お題',
  titlePlaceholder: 'お題（例：志望動機）',
  titleMax: PREP_TOPIC_MAX,
  bodyLabel: '話すこと',
  bodyPlaceholder: '面接で実際に言うこと',
  noun: 'お題',
  addLabel: '＋ お題を追加',
  suggestions: ['自己紹介', '志望動機', '自己PR', '転職理由', '学生時代に力を入れたこと', '逆質問'],
  usedTitles: [],
  deep: true,
};

/** 長い名前は途中を「…」で省く */
const shortName = (t, max = 16) => (t.length > max ? `${t.slice(0, max)}…` : t);
/** 深掘りボタンの文字。数が0なら数字は出さない。name があれば「志望動機」の深掘り のようにする */
const deepLabel = (level, n, name = '') => {
  const base = level === 1 ? '深掘り' : 'さらに深掘り';
  const nm = String(name ?? '').trim();
  return `${nm ? `「${shortName(nm)}」の${base}` : base}${n ? `（${n}）` : ''}`;
};
/** 深掘り質問の欄の名前 */
const deepQName = (level) => (level === 1 ? '深掘り質問' : 'さらに深掘り質問');

/**
 * お題の「深掘り」欄（深掘り質問と答えの組）。普段は閉じていて、ボタンで開く。
 * level 1 の組には、さらに level 2（さらに深掘り）を書ける。
 */
function deepEditor(initial, level = 1, nameOf = () => '') {
  const items = [];
  const listEl = h('div', { class: 'deep-rows' });
  const panel = h('div', { class: 'deep-panel', hidden: true });
  const toggle = h('button', {
    class: 'btn btn-small deep-toggle',
    type: 'button',
    'aria-expanded': 'false',
    onclick: () => setOpen(panel.hidden),
  });
  const box = h('div', { class: `deep-box deep-level-${level}` }, toggle, panel);
  function setOpen(v) {
    panel.hidden = !v;
    toggle.setAttribute('aria-expanded', String(v));
    box.classList.toggle('is-open', v);
    if (v) growAll(panel); // 閉じている間は高さを測れないので、開いたときに伸ばす
  }
  // まちがいのある欄や、✎で開いたときに、外から開けるようにする
  box.openDeep = () => setOpen(true);

  const redraw = () => {
    listEl.replaceChildren(...items.map((it) => it.row));
    items.forEach((it, i) => {
      it.up.disabled = i === 0;
      it.down.disabled = i === items.length - 1;
    });
    toggle.textContent = deepLabel(level, items.length, nameOf());
  };
  const move = (it, d) => {
    const i = items.indexOf(it);
    const j = i + d;
    if (j < 0 || j >= items.length) return;
    [items[i], items[j]] = [items[j], items[i]];
    redraw();
    const btn = d < 0 ? it.up : it.down;
    (btn.disabled ? (d < 0 ? it.down : it.up) : btn).focus();
  };
  const add = (d = {}, focus = false) => {
    const qLabel = level === 1 ? '深掘り質問' : 'さらに深掘り質問';
    const q = h('textarea', {
      class: 'deep-q-input',
      rows: '1',
      maxlength: String(DEEP_Q_MAX),
      placeholder: level === 1 ? '深掘り質問（例：なぜその仕事なのですか？）' : 'さらに深掘りされた質問',
      'aria-label': qLabel,
      autocomplete: 'off',
      enterkeyhint: 'next',
      value: d.q ?? '',
      onkeydown: (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          a.area.focus(); // Enter で答えの欄へ進む
        }
      },
      oninput: () => {
        if (/[\r\n]/.test(q.value)) {
          const at = q.selectionStart;
          q.value = q.value.replace(/\r\n?|\n/g, ' ');
          q.setSelectionRange(at, at);
        }
      },
    });
    const a = richEditor({ text: d.a ?? '', marks: d.aMarks, placeholder: '答え', label: '答え' });
    a.area.classList.add('deep-a-input');
    const error = h('div', { class: 'error', role: 'alert' });
    const grip = h(
      'button',
      { class: 'icon-mini deep-grip', type: 'button', 'aria-label': `${qLabel}の並べ替え（押したまま上下に動かす。↑↓キーでも動かせます）`, title: '押したまま上下に動かして並べ替え' },
      '⠿',
    );
    const up = h('button', { class: 'icon-mini', type: 'button', 'aria-label': '上へ', title: '上へ', onclick: () => move(it, -1) }, '↑');
    const down = h('button', { class: 'icon-mini', type: 'button', 'aria-label': '下へ', title: '下へ', onclick: () => move(it, 1) }, '↓');
    const del = h(
      'button',
      {
        class: 'link-btn danger',
        type: 'button',
        onclick: () => {
          const at = items.indexOf(it);
          items.splice(at, 1);
          redraw();
          toast(`${qLabel}「${q.value.trim() || '質問なし'}」を消しました`, UNDO_MS, {
            label: '元に戻す',
            scope: 'view',
            onClick: () => {
              if (items.includes(it)) return;
              items.splice(Math.min(at, items.length), 0, it);
              setOpen(true);
              redraw();
              row.scrollIntoView({ block: 'center' });
            },
          });
        },
      },
      'この深掘りを消す',
    );
    const kids = level < DEEP_LEVELS ? deepEditor(deepOf(d), level + 1, () => q.value) : null;
    if (kids) q.addEventListener('input', () => kids.refresh()); // 質問を書き換えたら、さらに深掘りのボタン名も変える
    const id = d.id || newId();
    const row = h(
      'div',
      { class: 'deep-row', 'data-focus': `deep:${id}` },
      h('div', { class: 'qa-row-head' }, h('div', { class: 'row-move' }, grip, up, down), del),
      h('span', { class: 'deep-tag' }, deepQName(level)),
      q,
      error,
      h('span', { class: 'deep-tag' }, '答え'),
      a.el,
      kids?.el,
    );
    const it = { id, row, q, a, error, up, down, kids };
    items.push(it);
    redraw();
    if (focus) {
      setOpen(true);
      q.focus();
    }
  };

  sortable(listEl, {
    item: '.deep-row',
    handle: '.deep-grip',
    insets: sortInsets,
    onMove: (from, to, rowEl, how) => {
      const [it] = items.splice(from, 1);
      items.splice(to, 0, it);
      redraw();
      if (how === 'key') rowEl.scrollIntoView({ block: 'nearest' });
      rowEl.querySelector('.deep-grip')?.focus({ preventScroll: true });
    },
  });

  panel.append(listEl, h('button', { class: 'btn btn-small btn-add deep-add', type: 'button', onclick: () => add({}, true) }, level === 1 ? '＋ 深掘りを追加' : '＋ さらに深掘りを追加'));
  initial.forEach((d) => add(d));
  redraw();
  return {
    el: box,
    refresh: () => (toggle.textContent = deepLabel(level, items.length, nameOf())),
    value: () =>
      items.map((it) => {
        const { text, marks } = it.a.value();
        return { id: it.id, q: it.q.value, a: text, aMarks: marks, deep: it.kids ? it.kids.value() : [] };
      }),
    errorTargets: () =>
      Object.assign({}, ...items.map((it) => ({ [`deep:${it.id}`]: { input: it.q, error: it.error }, ...(it.kids ? it.kids.errorTargets() : {}) }))),
  };
}

/** ドラッグで並べ替えるためのつまみ（⠿）。押したまま上下に動かす。フォーカスして ↑↓ キーでも動かせる */
function dragHandle(noun) {
  return h(
    'button',
    { class: 'icon-mini drag-handle', type: 'button', 'aria-label': `${noun}の並べ替え（押したまま上下に動かす。↑↓キーでも動かせます）`, title: '押したまま上下に動かして並べ替え' },
    '⠿',
  );
}

/** 自動スクロールのとき、上の固定ヘッダーと、スマホで下半分に出ている共通メモの分をよける */
function sortInsets() {
  const top = document.querySelector('.bar')?.getBoundingClientRect().bottom ?? 0;
  const panel = document.querySelector('.common-panel:not([hidden])');
  const pr = panel?.getBoundingClientRect();
  // 下に出ているとき（スマホ）だけよける。PCでは右側に出るので関係ない
  const bottom = pr && pr.top > window.innerHeight / 3 && pr.left < 10 ? window.innerHeight - pr.top : 0;
  return { top, bottom };
}

/**
 * 項目名と内容の組（逆質問・志望動機など）を自由に追加・削除・並べ替えできる部品。
 * opts を変えると「面接で話すこと」（お題＋話すこと）にも使える。
 */
function fieldsEditor(initial, opts = {}) {
  const {
    key = 'field',
    titleLabel = '項目名',
    titlePlaceholder = '項目名（例：逆質問）',
    titleMax = FIELD_TITLE_MAX,
    bodyLabel = '内容',
    bodyPlaceholder = '内容',
    noun = '項目',
    addLabel = '＋ 項目を追加',
    suggestions = FIELD_SUGGESTIONS,
    usedTitles = [],
    foldKey = null,
    deep = false,
  } = opts;
  const rowsEl = h('div', { class: 'qa-rows' });
  // たたむ（タイトルだけ表示）。foldKey があるときだけ使う
  let folded = Boolean(foldKey) && lsGet(foldKey) === '1';
  const foldBtn = foldKey
    ? h('button', {
        class: 'btn btn-small fold-toggle',
        type: 'button',
        onclick: () => {
          folded = !folded;
          lsSet(foldKey, folded ? '1' : '0');
          drawFold();
        },
      })
    : null;
  function drawFold() {
    if (!foldBtn) return;
    rowsEl.classList.toggle('is-folded', folded);
    foldBtn.textContent = folded ? '全部ひらく' : 'たたむ';
    foldBtn.setAttribute('aria-pressed', String(folded));
    foldBtn.hidden = rows.length === 0;
    rows.forEach((r) => {
      r.row.classList.remove('is-open');
      r.foldTitle.setAttribute('aria-expanded', 'false');
    });
  }
  const suggestEl = h('div', { class: 'field-suggest' });
  const rows = [];

  const redraw = () => {
    rowsEl.replaceChildren(...rows.map((r) => r.row));
    rows.forEach((r, i) => {
      r.up.disabled = i === 0;
      r.down.disabled = i === rows.length - 1;
    });
    if (foldBtn) foldBtn.hidden = rows.length === 0;
    drawSuggestions();
  };
  const move = (entry, d) => {
    const i = rows.indexOf(entry);
    const j = i + d;
    if (j < 0 || j >= rows.length) return;
    [rows[i], rows[j]] = [rows[j], rows[i]];
    redraw();
    // 押したボタンにフォーカスを残す（端まで来て押せなくなったら反対側のボタンへ）
    const btn = d < 0 ? entry.up : entry.down;
    (btn.disabled ? (d < 0 ? entry.down : entry.up) : btn).focus();
  };
  const addRow = (f = {}, focus = null, addOpen = false) => {
    // 長いお題も全文見えるよう、折り返して縦に伸びる欄にする（改行は入れず、1行の文章として保存する）
    const title = h('textarea', {
      class: 'field-title-input',
      rows: '1',
      maxlength: String(titleMax),
      placeholder: titlePlaceholder,
      'aria-label': titleLabel,
      autocomplete: 'off',
      enterkeyhint: 'next',
      value: f.title ?? '',
      onkeydown: (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          body.area.focus(); // Enter で「話すこと」の欄へ進む
        }
      },
      oninput: () => {
        if (/[\r\n]/.test(title.value)) {
          const at = title.selectionStart;
          title.value = title.value.replace(/\r\n?|\n/g, ' ');
          title.setSelectionRange(at, at);
        }
        drawSuggestions();
      },
    });
    const body = richEditor({ text: f.body ?? '', marks: f.bodyMarks, placeholder: bodyPlaceholder, label: bodyLabel });
    body.area.classList.add('field-body-input');
    const error = h('div', { class: 'error', role: 'alert' });
    const grip = dragHandle(noun);
    const up = h('button', { class: 'icon-mini', type: 'button', 'aria-label': '上へ', title: '上へ', onclick: () => move(entry, -1) }, '↑');
    const down = h('button', { class: 'icon-mini', type: 'button', 'aria-label': '下へ', title: '下へ', onclick: () => move(entry, 1) }, '↓');
    const del = h(
      'button',
      {
        class: 'link-btn danger',
        type: 'button',
        onclick: () => {
          const at = rows.indexOf(entry);
          rows.splice(at, 1);
          redraw();
          const name = title.value.trim() || '名前なし';
          toast(`${noun}「${name}」を消しました`, UNDO_MS, {
            label: '元に戻す',
            scope: 'view',
            onClick: () => {
              if (rows.includes(entry)) return;
              rows.splice(Math.min(at, rows.length), 0, entry);
              redraw();
              row.scrollIntoView({ block: 'center' });
            },
          });
        },
      },
      `この${noun}を消す`,
    );
    // たたんだときに出すタイトル。押すとこの項目だけ開く／閉じる
    const foldTitle = h('button', {
      class: 'fold-title',
      type: 'button',
      'aria-expanded': 'false',
      onclick: () => foldTitle.setAttribute('aria-expanded', String(row.classList.toggle('is-open'))),
    });
    const syncFoldTitle = () => (foldTitle.textContent = title.value.trim() || `（${titleLabel}なし）`);
    title.addEventListener('input', syncFoldTitle);
    syncFoldTitle();
    const dive = deep ? deepEditor(deepOf(f), 1, () => title.value) : null;
    if (dive) title.addEventListener('input', () => dive.refresh()); // お題を書き換えたら、深掘りのボタン名も変える
    const id = f.id || newId();
    const row = h(
      'div',
      { class: 'qa-row custom-field-row', 'data-focus': `${key}:${id}` },
      h('div', { class: 'qa-row-head' }, h('div', { class: 'row-move' }, grip, up, down), del),
      foldTitle,
      title,
      error,
      body.el,
      dive?.el,
    );
    const entry = { id, row, title, body, error, up, down, foldTitle, dive };
    rows.push(entry);
    redraw();
    if (focus || addOpen) row.classList.add('is-open'); // たたんでいても、新しく足した項目は開いておく
    if (focus === 'title') title.focus();
    if (focus === 'body') body.area.focus();
  };
  function drawSuggestions() {
    const have = new Set(rows.map((r) => r.title.value.trim()));
    const titles = [...new Set([...usedTitles, ...suggestions])].filter((t) => !have.has(t)).slice(0, 8);
    suggestEl.replaceChildren(
      ...(titles.length ? [h('span', { class: 'muted small' }, '候補：')] : []),
      ...titles.map((t) => h('button', { class: 'site-option', type: 'button', onclick: () => addRow({ title: t }, 'body') }, `＋ ${t}`)),
    );
  }

  // つまみ（⠿）でのドラッグ・↑↓キーでの並べ替え。画面の行の順番に rows を合わせる
  sortable(rowsEl, {
    item: '.qa-row',
    handle: '.drag-handle',
    insets: sortInsets,
    onMove: (from, to, rowEl, how) => {
      const [entry] = rows.splice(from, 1);
      rows.splice(to, 0, entry);
      redraw();
      if (how === 'key') rowEl.scrollIntoView({ block: 'nearest' });
      rowEl.querySelector('.drag-handle')?.focus({ preventScroll: true });
    },
  });

  initial.forEach((f) => addRow(f));
  redraw();
  drawFold();
  const el = h(
    'div',
    {},
    rowsEl,
    h('button', { class: 'btn btn-small btn-add', type: 'button', onclick: () => addRow({}, 'title') }, addLabel),
    suggestEl,
  );
  return {
    el,
    foldBtn,
    /** 最後に1件足して、そこまでスクロールする（共通メモからのコピーで使う） */
    add: (f) => {
      addRow(f, null, true);
      rows.at(-1).row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    },
    value: () =>
      rows.map((r) => {
        const { text, marks } = r.body.value();
        return { id: r.id, title: r.title.value, body: text, bodyMarks: marks, ...(r.dive ? { deep: r.dive.value() } : {}) };
      }),
    errorTargets: () =>
      Object.assign(
        Object.fromEntries(rows.map((r) => [`${key}:${r.id}`, { input: r.title, error: r.error }])),
        ...rows.map((r) => (r.dive ? r.dive.errorTargets() : {})),
      ),
  };
}

/* ---------- 面接・セミナー記録の詳細 ---------- */
function qaList(pairs, aLabel) {
  if (!pairs.length) return h('p', { class: 'muted' }, 'なし');
  return h(
    'ol',
    { class: 'qa-list' },
    pairs.map((p) =>
      h(
        'li',
        {},
        h('div', { class: 'qa-q' }, p.q || '（質問なし）'),
        p.a ? h('div', { class: 'qa-a' }, h('span', { class: 'qa-a-label' }, aLabel), richView(p.a, p.aMarks)) : null,
      ),
    ),
  );
}

function renderSessionDetail(cid, sid) {
  const c = store.get(cid);
  const s = store.getSession(sid);
  if (!c || !s || s.companyId !== cid) return renderNotFound('この記録は見つかりませんでした');
  setHeader(sessionLabel(s), { back: true });
  const editHash = `${sessionHash(cid, sid)}/edit`;
  const edit = (target) => editTo(editHash, target);

  view.replaceChildren(
    h(
      'div',
      { class: 'detail' },
      h('div', { class: 'card-meta' }, [formatDate(s.date) || '日付なし', h('span', { class: 'chip chip-sub' }, s.type)]),
      h('div', { class: 'detail-title-row' }, h('h2', {}, sessionLabel(s)), editBtn('名前と日付', edit('title'))),
      h('div', { class: 'muted' }, c.name),
      h('div', {}, labelRow(`聞かれたこと（${s.asked.length}件）`, edit('asked')), qaList(s.asked, '自分の答え')),
      h('div', {}, labelRow(`自分がした質問（${s.myQuestions.length}件）`, edit('mine')), qaList(s.myQuestions, '返ってきた答え')),
      h('div', {}, labelRow('感想・反省メモ', edit('memo')), s.memo ? richView(s.memo, s.memoMarks) : h('span', { class: 'muted' }, 'なし')),
    ),
    h(
      'div',
      { class: 'actions', style: 'margin-top:14px' },
      h('button', { class: 'btn btn-danger', type: 'button', onclick: () => onDeleteSession(s) }, '削除'),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => editFromView(`${sessionHash(cid, sid)}/edit`) }, '編集'),
    ),
  );
}

async function onDeleteSession(s) {
  const msg = `「${sessionLabel(s)}」の記録を削除しますか？削除した記録は${TRASH_DAYS}日間ゴミ箱に残り、設定から戻せます。`;
  if (!(await confirmDialog(msg, '削除する', { danger: true }))) return;
  const trashId = store.removeSession(s.id);
  go(companyHash(s.companyId));
  toastUndoTrash(`記録「${sessionLabel(s)}」を削除しました`, trashId, (where) => go(sessionHash(where.companyId, where.sessionId)));
}

/* ---------- 面接・セミナー記録の登録／編集 ---------- */
/** 質問と答えの組を何件でも入力できる部品 */
function qaEditor(initial, { qLabel, aLabel, addLabel, name }) {
  const rowsEl = h('div', { class: 'qa-rows' });
  const rows = [];
  const renumber = () =>
    rows.forEach((r, i) => {
      r.num.textContent = `${i + 1}`;
    });
  const addRow = (pair = { q: '', a: '' }, focus = false) => {
    const q = h('textarea', { class: 'qa-input-q', rows: '2', placeholder: qLabel, 'aria-label': qLabel });
    const a = richEditor({ text: pair.a ?? '', marks: pair.aMarks, placeholder: aLabel, label: aLabel });
    a.area.classList.add('qa-input-a');
    q.value = pair.q;
    const num = h('span', { class: 'qa-num' });
    const row = h(
      'div',
      { class: 'qa-row', 'data-name': name },
      h(
        'div',
        { class: 'qa-row-head' },
        num,
        h(
          'button',
          {
            class: 'link-btn danger',
            type: 'button',
            onclick: () => {
              const at = rows.indexOf(entry);
              rows.splice(at, 1);
              row.remove();
              renumber();
              toast(`${qLabel}の${at + 1}件目を消しました`, UNDO_MS, {
                label: '元に戻す',
                scope: 'view',
                onClick: () => {
                  if (rows.includes(entry)) return;
                  const i = Math.min(at, rows.length);
                  rowsEl.insertBefore(row, rows[i]?.row ?? null);
                  rows.splice(i, 0, entry);
                  renumber();
                  row.scrollIntoView({ block: 'center' });
                },
              });
            },
          },
          'この質問を消す',
        ),
      ),
      q,
      a.el,
    );
    const entry = { row, q, a, num };
    rows.push(entry);
    rowsEl.append(row);
    renumber();
    if (focus) q.focus();
  };
  (initial.length ? initial : [{ q: '', a: '' }]).forEach((p) => addRow(p));
  const el = h('div', {}, rowsEl, h('button', { class: 'btn btn-small btn-add', type: 'button', onclick: () => addRow(undefined, true) }, addLabel));
  return {
    el,
    value: () =>
      rows.map((r) => {
        const { text, marks } = r.a.value();
        return { q: r.q.value, a: text, aMarks: marks };
      }),
  };
}

function renderSessionForm(cid, sid) {
  const c = store.get(cid);
  if (!c) return renderNotFound('この会社は見つかりませんでした');
  let existing = null;
  if (sid) {
    existing = store.getSession(sid);
    if (!existing || existing.companyId !== cid) return renderNotFound('この記録は見つかりませんでした');
  }
  setHeader(existing ? '記録を編集' : '記録を追加', { back: true, settings: false });
  refreshView = null;

  let type = existing?.type ?? SESSION_TYPES[0];
  const typeErr = h('div', { class: 'error', role: 'alert' });
  const typeGroup = h('div', { class: 'site-options', role: 'radiogroup', 'aria-label': '種類' });
  const drawTypes = () =>
    typeGroup.replaceChildren(
      ...SESSION_TYPES.map((t) =>
        h(
          'button',
          {
            class: 'site-option',
            type: 'button',
            role: 'radio',
            'aria-checked': String(t === type),
            'aria-pressed': String(t === type),
            onclick: () => {
              type = t;
              drawTypes();
            },
          },
          t,
        ),
      ),
    );
  drawTypes();

  const dateInput = h('input', { id: 's-date', type: 'date', value: existing ? existing.date : todayString() });
  const dateErr = h('div', { class: 'error', role: 'alert' });
  const titleInput = h('input', {
    id: 's-title',
    type: 'text',
    autocomplete: 'off',
    maxlength: String(TITLE_MAX),
    placeholder: '例：一次面接、会社説明会',
    value: existing?.title ?? '',
  });
  const titleErr = h('div', { class: 'error', role: 'alert' });
  const asked = qaEditor(existing?.asked ?? [], {
    qLabel: '聞かれたこと',
    aLabel: '自分の答え',
    addLabel: '＋ 聞かれたことを追加',
    name: 'asked',
  });
  const mine = qaEditor(existing?.myQuestions ?? [], {
    qLabel: '自分がした質問',
    aLabel: '返ってきた答え',
    addLabel: '＋ 自分の質問を追加',
    name: 'mine',
  });
  const memo = richEditor({
    id: 's-memo',
    text: existing?.memo ?? '',
    marks: existing?.memoMarks,
    placeholder: '雰囲気、うまく答えられなかったこと、次に活かしたいことなど',
    label: '感想・反省メモ',
  });

  const collect = () => ({
    type,
    date: dateInput.value,
    title: titleInput.value,
    asked: asked.value(),
    myQuestions: mine.value(),
    ...(({ text, marks }) => ({ memo: text, memoMarks: marks }))(memo.value()),
  });
  const errorTargets = () => ({
    type: { input: typeGroup, error: typeErr },
    date: { input: dateInput, error: dateErr },
    title: { input: titleInput, error: titleErr },
  });
  let unsaved = null;

  const onSubmit = (e) => {
    e.preventDefault();
    try {
      const isNew = !existing;
      const saved = existing ? store.updateSessionById(existing.id, collect()) : store.addSession(cid, collect());
      // 保存しても編集画面のまま、スクロールの位置もそのままにする（新しい記録は次から上書き保存）
      existing = saved;
      if (isNew) {
        history.replaceState(null, '', `${sessionHash(cid, saved.id)}/edit`);
        setHeader('記録を編集', { back: true, settings: false });
      }
      showErrors({}, errorTargets());
      unsaved.mark();
      toast(isNew ? '記録しました' : '保存しました');
    } catch (err) {
      if (err instanceof store.ValidationError) {
        showErrors(err.errors, errorTargets());
      } else {
        toast(err.message);
      }
    }
  };

  view.replaceChildren(
    h('p', { class: 'muted form-company' }, c.name),
    h(
      'form',
      { class: 'form', novalidate: true, onsubmit: onSubmit },
      field('種類', [typeGroup, typeErr]),
      field('日付', [dateInput, dateErr], { forId: 's-date' }),
      field('名前', [titleInput, titleErr], { forId: 's-title', focus: 'title', focusSel: '#s-title' }),
      field('聞かれたこと と 自分の答え', asked.el, { focus: 'asked', focusSel: '.qa-input-q' }),
      field('自分がした質問 と 返ってきた答え', mine.el, { focus: 'mine', focusSel: '.qa-input-q' }),
      field('感想・反省メモ', memo.el, { focus: 'memo' }),
      formActions(() => leaveForm(parentHash())),
    ),
  );
  unsaved = trackUnsaved(collect);
}

/* ---------- 設定 ---------- */
const STATUS_TEXT = {
  synced: '同期済み',
  pending: '未送信の変更があります。ネットにつながると自動で送信されます',
  offline: 'オフラインです。この端末に保存されたデータを表示しています',
};

function renderSettings() {
  setHeader('設定', { back: true, settings: false });

  const fileInput = h('input', {
    type: 'file',
    accept: 'application/json,.json',
    hidden: true,
    onchange: async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (file) await onImport(file);
    },
  });
  const statusEl = h('p', { class: 'sync-status' });
  const countEl = h('p', {});
  const trashEl = h('p', {});
  const update = () => {
    const n = store.getTrash().length;
    trashEl.textContent = n
      ? `消した会社・記録・項目が${n}件入っています。${TRASH_DAYS}日たつと自動で消えます。`
      : `消した会社・記録・項目は${TRASH_DAYS}日間ここに残り、元に戻せます。今は空です。`;
    const st = store.syncStatus();
    statusEl.textContent = STATUS_TEXT[st];
    statusEl.dataset.status = st;
    countEl.textContent = `会社${store.getAll().length}件と面接・セミナー記録${store.getAllSessions().length}件をファイルに保存します。機種変更やもしもの時のための控えです。`;
  };
  update();
  refreshView = update;
  refreshStatus = update;

  view.replaceChildren(
    h(
      'section',
      { class: 'section' },
      h('h2', {}, 'アカウントと同期'),
      h('p', {}, `ログイン中：${store.currentEmail()}`),
      statusEl,
      h('p', {}, '同じアカウントでログインすれば、スマホとパソコンで同じデータを見られます。'),
      h('button', { class: 'btn', type: 'button', onclick: onSignOut }, 'ログアウト'),
    ),
    h('section', { class: 'section' }, h('h2', {}, 'ゴミ箱'), trashEl, h('button', { class: 'btn', type: 'button', onclick: () => go('#/trash') }, 'ゴミ箱を開く')),
    h('section', { class: 'section' }, h('h2', {}, 'バックアップを書き出す'), countEl, h('button', { class: 'btn btn-primary', type: 'button', onclick: onExport }, '書き出す')),
    h(
      'section',
      { class: 'section' },
      h('h2', {}, 'バックアップを読み込む'),
      h('p', {}, '書き出したファイルから戻します。同じ会社・記録は上書きされ、ないものは追加されます。'),
      h('button', { class: 'btn', type: 'button', onclick: () => fileInput.click() }, 'ファイルを選ぶ'),
      fileInput,
    ),
  );
  showLegacySection();
}

/** この端末に同期前のデータが残っていれば、クラウドに移すボタンを出す */
async function showLegacySection() {
  const anchor = view.firstChild;
  const legacy = await readLegacyCompanies().catch(() => []);
  if (!legacy.length || !anchor?.isConnected) return;
  view.insertBefore(
    h(
      'section',
      { class: 'section', 'data-legacy': '' },
      h('h2', {}, 'この端末の以前のデータ'),
      h('p', {}, `同期を入れる前にこの端末だけに保存した会社が${legacy.length}件残っています。クラウドに無いもの・クラウドより新しいものだけを移します。`),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => migrateLegacy({ fromSettings: true }) }, 'クラウドに移す'),
    ),
    anchor.nextSibling,
  );
}

async function onSignOut() {
  const pending = store.syncStatus() === 'pending';
  const msg = pending
    ? 'まだ送信されていない変更があります。いまログアウトすると、その変更は失われる可能性があります。ログアウトしますか？'
    : 'ログアウトしますか？';
  if (!(await confirmDialog(msg, 'ログアウト', { danger: pending }))) return;
  history.replaceState(null, '', '#/');
  await store.signOut();
}

async function onExport() {
  try {
    const text = store.exportBackup();
    const name = backupFileName();
    const file = new File([text], name, { type: 'application/json' });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: name });
        return;
      } catch (err) {
        if (err.name === 'AbortError') return;
        // 共有できなければダウンロードにフォールバック
      }
    }
    const url = URL.createObjectURL(file);
    const a = h('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast('書き出しました');
  } catch (err) {
    toast(`書き出せませんでした（${err.message}）`);
  }
}

async function onImport(file) {
  let preview;
  try {
    preview = store.previewImport(await file.text());
  } catch (err) {
    toast(`読み込めませんでした（${err.message}）`, 4000);
    return;
  }
  const { companies: c, sessions: s, commonPrep: n } = preview;
  const common = preview.data.notes.length ? `共通の面接メモ（お題${n}件）は今の内容と置き換わります。` : '';
  const ok = await confirmDialog(
    `会社${c.added + c.updated}件（追加${c.added}・上書き${c.updated}）と、記録${s.added + s.updated}件（追加${s.added}・上書き${s.updated}）を読み込みます。${common}よろしいですか？`,
    '読み込む',
  );
  if (!ok) return;
  go('#/');
  await saveToCloud(preview.data, '読み込みました');
}

/**
 * まとめて保存し、サーバーに届いたのを確認してから完了を知らせる。
 * 成功したら true、断られたら false。
 */
async function saveToCloud(data, doneMessage) {
  toast(navigator.onLine ? 'クラウドに保存中…' : 'オフラインです。ネットにつながると送信されます', 600000);
  try {
    await store.importData(data);
    toast(doneMessage);
    return true;
  } catch (err) {
    console.error(err);
    toast(store.saveErrorMessage(err), 8000);
    return false;
  }
}

/* ---------- ゴミ箱 ---------- */
function renderTrash() {
  setHeader('ゴミ箱', { back: true, settings: false });
  const entries = store.getTrash();
  const fmt = (iso) => new Date(iso).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' });

  const onRestore = (e) => {
    try {
      const where = store.restoreTrash(e.id);
      const hash = where.commonPrep
        ? '#/prep'
        : where.sessionId
          ? sessionHash(where.companyId, where.sessionId)
          : companyHash(where.companyId);
      toast('元に戻しました', 4000, { label: '開く', scope: 'global', onClick: () => go(hash) });
    } catch (err) {
      toast(err.message, 5000);
    }
  };
  const onDeleteForever = async (e) => {
    if (!(await confirmDialog(`${trashLabel(e)}を完全に削除しますか？もう元に戻せません。`, '完全に削除', { danger: true }))) return;
    store.deleteTrash(e.id);
    toast('完全に削除しました');
  };
  const onEmpty = async () => {
    if (!(await confirmDialog(`ゴミ箱の${entries.length}件をすべて完全に削除しますか？もう元に戻せません。`, 'すべて削除', { danger: true }))) return;
    store.deleteTrash(entries.map((e) => e.id));
    toast('ゴミ箱を空にしました');
  };

  if (!entries.length) {
    view.replaceChildren(h('div', { class: 'empty' }, h('strong', {}, 'ゴミ箱は空です'), `消した会社・記録・項目は${TRASH_DAYS}日間ここに残ります`));
    return;
  }
  view.replaceChildren(
    h('p', { class: 'count' }, `${entries.length}件・${TRASH_DAYS}日たつと自動で消えます`),
    h(
      'ul',
      { class: 'list trash-list' },
      entries.map((e) =>
        h(
          'li',
          { class: 'trash-item' },
          h('div', { class: 'trash-label' }, trashLabel(e)),
          h('div', { class: 'card-memo' }, `${fmt(e.deletedAt)}に削除・あと${trashDaysLeft(e)}日で自動で消えます`),
          h(
            'div',
            { class: 'actions' },
            h('button', { class: 'btn btn-danger', type: 'button', onclick: () => onDeleteForever(e) }, '完全に削除'),
            h('button', { class: 'btn btn-primary', type: 'button', onclick: () => onRestore(e) }, '戻す'),
          ),
        ),
      ),
    ),
    h('button', { class: 'btn btn-danger trash-empty', type: 'button', onclick: onEmpty }, 'ゴミ箱を空にする'),
  );
}

/* ---------- 以前の版（端末内保存）からの移行 ---------- */
// 以前の版は移行に成功したか確かめずに「移行済み」にしていたので、キーを変えてもう一度確認する。
const legacyKey = (uid) => `legacy-migrated-v2:${uid}`;
let migrating = false;

/** ログイン直後に、まだ移していない以前のデータがあれば移すか聞く */
async function maybeMigrateLegacy(user) {
  if (lsGet(legacyKey(user.uid))) return;
  await migrateLegacy({ fromSettings: false });
}

/**
 * 以前のデータのうちクラウドに無い・より新しいものを移す。
 * サーバーへの保存を確認できたときだけ「移行済み」と記録する。
 */
async function migrateLegacy({ fromSettings }) {
  if (migrating) return;
  migrating = true;
  try {
    const legacy = await readLegacyCompanies().catch(() => []);
    if (!legacy.length) {
      const uid = store.currentUid();
      if (!fromSettings && uid) lsSet(legacyKey(uid), 'none');
      return;
    }
    let data;
    try {
      data = parseBackup(JSON.stringify(toBackup(legacy, [])));
    } catch (err) {
      toast(`この端末の以前のデータを読み込めませんでした（${err.message}）`, 5000);
      return;
    }
    if (fromSettings && !navigator.onLine) {
      toast('オフラインです。ネットにつながってから試してください', 4000);
      return;
    }
    // 端末のキャッシュではなく、クラウドの最新の状態と比べる
    try {
      await store.waitForServer();
    } catch {
      return; // 読み込めなかったことはすでに表示している。次に開いたときにまた確かめる
    }
    const uid = store.currentUid();
    if (!uid) return;
    const toMove = pickNewer(store.getAll(), data.companies);
    if (!toMove.length) {
      lsSet(legacyKey(uid), 'done');
      if (fromSettings) toast('以前のデータはすべてクラウドに入っています');
      return;
    }
    const ok = await confirmDialog(
      `この端末に、同期を入れる前のデータが${toMove.length}社分残っています。クラウドに移して、パソコンでも見られるようにしますか？`,
      '移す',
      { cancelLabel: '今はしない' },
    );
    if (!ok || store.currentUid() !== uid) return;
    const saved = await saveToCloud({ companies: toMove, sessions: [] }, `${toMove.length}社をクラウドに移しました`);
    if (saved) lsSet(legacyKey(uid), 'done');
  } finally {
    migrating = false;
  }
}

function renderNotFound(message) {
  setHeader('見つかりません', { back: true });
  view.replaceChildren(h('div', { class: 'empty' }, h('strong', {}, message), '削除された可能性があります'));
}

/* ---------- ルーティング ---------- */
function parentHash() {
  const path = location.hash.replace(/^#/, '') || '/';
  if (path === '/trash') return '#/settings';
  if (path === '/prep/edit') return '#/prep';
  let m;
  if ((m = path.match(/^\/c\/([^/]+)\/s\/([^/]+)\/edit$/))) return `#/c/${m[1]}/s/${m[2]}`;
  if ((m = path.match(/^\/c\/([^/]+)\/(edit|s\/.+)$/))) return `#/c/${m[1]}`;
  return '#/';
}

function render({ keepScroll = false } = {}) {
  if (!signedIn) return;
  const y = window.scrollY;
  refreshView = null;
  refreshStatus = null;
  leaveView?.();
  leaveView = null;
  hasUnsaved = null;
  if (toastScope === 'view') hideToast();
  const path = location.hash.replace(/^#/, '') || '/';
  const dec = decodeURIComponent;
  let m;
  try {
    if (path === '/new') renderForm(null);
    else if (path === '/settings') renderSettings();
    else if (path === '/prep') {
      renderCommonPrep();
      refreshView = () => render({ keepScroll: true });
    } else if (path === '/prep/edit') renderCommonPrepForm();
    else if (path === '/trash') {
      renderTrash();
      refreshView = () => render({ keepScroll: true });
    }
    else if ((m = path.match(/^\/c\/([^/]+)\/s\/new$/))) renderSessionForm(dec(m[1]), null);
    else if ((m = path.match(/^\/c\/([^/]+)\/s\/([^/]+)\/edit$/))) renderSessionForm(dec(m[1]), dec(m[2]));
    else if ((m = path.match(/^\/c\/([^/]+)\/s\/([^/]+)$/))) {
      renderSessionDetail(dec(m[1]), dec(m[2]));
      refreshView = () => render({ keepScroll: true });
    } else if ((m = path.match(/^\/c\/([^/]+)\/edit$/))) renderForm(dec(m[1]));
    else if ((m = path.match(/^\/c\/([^/]+)$/))) {
      renderDetail(dec(m[1]));
      refreshView = () => render({ keepScroll: true });
    } else renderList();
  } catch (err) {
    console.error(err);
    view.replaceChildren(h('div', { class: 'empty' }, h('strong', {}, '表示できませんでした'), err.message));
  }
  window.scrollTo(0, keepScroll ? y : 0);
  applyPendingFocus();
}

backBtn.addEventListener('click', () => leaveForm(parentHash()));
settingsBtn.addEventListener('click', () => go('#/settings'));
addBtn.addEventListener('click', () => go('#/new'));
window.addEventListener('hashchange', () => render());

/* ---------- 入力欄を文章に合わせて伸ばす ---------- */
// 書いた文章が全部見えるよう、textarea の高さを中身に合わせる（CSS の min-height より小さくはならない）
function autoGrow(el) {
  if (!el.isConnected || !el.offsetParent) return;
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight + 2}px`;
}
const growAll = (root = view) => root.querySelectorAll('textarea').forEach(autoGrow);
document.addEventListener('input', (e) => {
  if (e.target instanceof HTMLTextAreaElement) autoGrow(e.target);
});
new MutationObserver((records) => {
  for (const r of records) {
    for (const n of r.addedNodes) {
      if (n instanceof HTMLTextAreaElement) autoGrow(n);
      else if (n instanceof Element) growAll(n);
    }
  }
}).observe(view, { childList: true, subtree: true });
let growTimer;
window.addEventListener('resize', () => {
  clearTimeout(growTimer);
  growTimer = setTimeout(() => growAll(), 100);
});

/* ---------- 起動 ---------- */
function start() {
  if (!store.isConfigured()) {
    renderSetupNeeded();
    return;
  }
  renderLoading();
  store.init();
  store.onData(() => refreshView?.());
  store.onStatus(() => refreshStatus?.());
  store.onError((err, kind) => toast(store.saveErrorMessage(err, kind), 6000));
  store.onAuth(async (user) => {
    if (!user) {
      signedIn = false;
      store.stopSync();
      renderLogin();
      return;
    }
    renderLoading('データを読み込み中…');
    await store.startSync(user);
    signedIn = true;
    render();
    maybeMigrateLegacy(user);
    // 30日たったゴミ箱の中身は、クラウドの最新の状態が届いてから消す
    store
      .waitForServer()
      .then(() => store.purgeExpiredTrash())
      .catch(() => {});
  });
}

start();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Service Worker 登録失敗', err));
}
