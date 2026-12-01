// 純粋なデータ処理（ブラウザ・Node 両方で動く）。保存処理は store.js が担当する。

export const PRESET_SITES = [
  'リクナビNEXT',
  'doda',
  'ビズリーチ',
  'マイナビ転職',
  'en転職',
  'Green',
  '公式サイト',
];

export const NAME_MAX = 100;
/** 自分で作る項目（逆質問・志望動機など）の項目名の長さの上限 */
export const FIELD_TITLE_MAX = 50;
/** 「面接で話すこと」のお題の長さの上限 */
export const PREP_TOPIC_MAX = 100;
/** 深掘り質問の長さの上限 */
export const DEEP_Q_MAX = 200;
/** 深掘りは2段目まで（お題 → 深掘り → さらに深掘り） */
export const DEEP_LEVELS = 2;
export const BACKUP_FORMAT = 'job-change-app-backup';
export const BACKUP_VERSION = 2;

/** 面接・セミナー記録の種類 */
export const SESSION_TYPES = ['面接', 'セミナー・説明会', 'カジュアル面談', 'その他'];
export const TITLE_MAX = 100;

/** 入力値を整形する（前後の空白除去、サイトの重複除去） */
export function normalizeInput(input) {
  const sites = Array.isArray(input.sites) ? input.sites : [];
  const seen = new Set();
  const cleanSites = [];
  for (const s of sites) {
    const v = String(s ?? '').trim();
    if (v && !seen.has(v)) {
      seen.add(v);
      cleanSites.push(v);
    }
  }
  return {
    name: String(input.name ?? '').trim(),
    sites: cleanSites,
    url: String(input.url ?? '').trim(),
    ...richPair('memo', cleanRich(input.memo, input.memoMarks)),
    fields: normalizeFields(input.fields),
    // 面接で話すこと。形は自分で作る項目と同じ [{ id, title: お題, body: 話すこと, bodyMarks }]
    // 各お題に deep（深掘り）が付くことがある
    prep: normalizeFields(input.prep, { deep: true }),
  };
}

/** { text, marks } を { memo, memoMarks } のような形にする */
function richPair(key, { text, marks }) {
  return { [key]: text, [`${key}Marks`]: marks };
}

/**
 * 自分で作る項目を整形する（項目名も内容も空の項目は捨てる。id が無ければ振る）。
 * deep: true のとき（面接で話すこと）は、お題ごとの深掘りも整形して残す。
 */
export function normalizeFields(fields, { deep = false } = {}) {
  if (!Array.isArray(fields)) return [];
  const seen = new Set();
  const uid = (v) => {
    const id = typeof v === 'string' && v && !seen.has(v) ? v : newId();
    seen.add(id);
    return id;
  };
  const out = [];
  for (const f of fields) {
    const title = String(f?.title ?? '').trim();
    const body = cleanRich(f?.body, f?.bodyMarks, { dropLeadingBlankLines: true });
    const dives = deep ? normalizeDeep(f?.deep, 1, uid) : [];
    if (!title && !body.text.trim() && !dives.length) continue;
    out.push({ id: uid(f?.id), title, ...richPair('body', body), ...(dives.length ? { deep: dives } : {}) });
  }
  return out;
}

/**
 * 深掘り（質問と答えの組）を整形する。[{ id, q: 深掘り質問, a: 答え, aMarks, deep?: 2段目 }]
 * 質問も答えも2段目も空の組は捨てる。3段目以降は持たない。深掘りが無いお題には deep を付けない（古いデータと同じ形）。
 */
function normalizeDeep(list, level, uid) {
  if (!Array.isArray(list) || level > DEEP_LEVELS) return [];
  const out = [];
  for (const d of list) {
    const q = String(d?.q ?? '').trim();
    const a = cleanRich(d?.a, d?.aMarks, { dropLeadingBlankLines: true });
    const kids = normalizeDeep(d?.deep, level + 1, uid);
    if (!q && !a.text.trim() && !kids.length) continue;
    out.push({ id: uid(d?.id), q, ...richPair('a', a), ...(kids.length ? { deep: kids } : {}) });
  }
  return out;
}

/** お題の深掘り一覧（無ければ空） */
export const deepOf = (p) => (Array.isArray(p?.deep) ? p.deep : []);

/** お題と、その深掘り（2段目まで）の文章をすべて並べる（検索用） */
const prepTexts = (p) => [p.title, p.body, ...deepOf(p).flatMap((d) => [d.q, d.a, ...deepOf(d).flatMap((e) => [e.q, e.a])])];

/** 会社の項目一覧（古いデータには fields が無いので空にする） */
export const fieldsOf = (c) => (Array.isArray(c?.fields) ? c.fields : []);

/** 会社の「面接で話すこと」一覧（古いデータには prep が無いので空にする） */
export const prepOf = (c) => (Array.isArray(c?.prep) ? c.prep : []);

/** 入力チェック。問題があれば { 項目名: メッセージ } を返す。問題なしなら空オブジェクト */
export function validate(input) {
  const errors = {};
  if (!input.name) {
    errors.name = '会社名を入力してください';
  } else if (input.name.length > NAME_MAX) {
    errors.name = `会社名は${NAME_MAX}文字以内にしてください`;
  }
  if (input.url && !isHttpUrl(input.url)) {
    errors.url = 'http:// または https:// で始まるURLを入力してください';
  }
  // 項目のエラーは `field:{項目のid}` に入れる（画面の行と対応させるため）
  for (const f of input.fields ?? []) {
    if (!f.title) errors[`field:${f.id}`] = '項目名を入力してください';
    else if (f.title.length > FIELD_TITLE_MAX) errors[`field:${f.id}`] = `項目名は${FIELD_TITLE_MAX}文字以内にしてください`;
  }
  Object.assign(errors, validatePrep(input.prep));
  return errors;
}

/** 面接で話すことの入力チェック。エラーは `prep:{id}` に入れる（画面の行と対応させるため） */
export function validatePrep(prep) {
  const errors = {};
  for (const p of prep ?? []) {
    if (!p.title) errors[`prep:${p.id}`] = 'お題を入力してください';
    else if (p.title.length > PREP_TOPIC_MAX) errors[`prep:${p.id}`] = `お題は${PREP_TOPIC_MAX}文字以内にしてください`;
    validateDeep(deepOf(p), errors);
  }
  return errors;
}

/** 深掘りの入力チェック。エラーは `deep:{id}` に入れる */
function validateDeep(list, errors) {
  for (const d of list) {
    if (!d.q) errors[`deep:${d.id}`] = '深掘り質問を入力してください';
    else if (d.q.length > DEEP_Q_MAX) errors[`deep:${d.id}`] = `深掘り質問は${DEEP_Q_MAX}文字以内にしてください`;
    validateDeep(deepOf(d), errors);
  }
}

/* ---------- 共通の面接メモ ---------- */
// どの会社の面接でも使うメモ。users/{uid}/notes/common の1件に、会社ごとの prep と同じ形で保存する。

export const COMMON_NOTE_ID = 'common';

/** 共通メモを作る／更新する。prep は normalizeFields 済みで validatePrep を通っている前提 */
export function makeCommonNote(existing, prep, now = new Date()) {
  const t = now.toISOString();
  return { id: COMMON_NOTE_ID, prep, createdAt: existing?.createdAt ?? t, updatedAt: t };
}

/** 共通メモのお題を、会社ごとのメモにコピーする形にする（id は新しく振る。深掘りも一緒にコピーする） */
export function copyPrepItem(item) {
  const marks = (ms) => (Array.isArray(ms) ? ms.map((m) => ({ ...m })) : []);
  const copyDeep = (list) => deepOf({ deep: list }).map((d) => ({ q: d.q ?? '', a: d.a ?? '', aMarks: marks(d.aMarks), deep: copyDeep(d.deep) }));
  const dives = copyDeep(item?.deep);
  return { title: item?.title ?? '', body: item?.body ?? '', bodyMarks: marks(item?.bodyMarks), ...(dives.length ? { deep: dives } : {}) };
}

export function isHttpUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function newId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
}

/**
 * 新規作成。入力は normalizeInput 済みで validate を通っている前提。
 * others（今ある会社）を渡すと、ホームの一番上に入る並び順を付ける。
 */
export function createCompany(input, now = new Date(), others = []) {
  const t = now.toISOString();
  return { id: newId(), ...input, order: topOrder(others, now), createdAt: t, updatedAt: t };
}

export function updateCompany(existing, input, now = new Date()) {
  // 並び順は編集前のまま固定する（編集しても一番上に飛ばないように）
  return { ...existing, ...input, id: existing.id, order: orderKey(existing), createdAt: existing.createdAt, updatedAt: now.toISOString() };
}

/* ---------- ホームの並び順 ---------- */
// 会社ごとに order（数字。小さいほど上）を持たせ、ドラッグで動かした会社の order だけを書き換える。
// order が無い古いデータは「更新が新しいほど上」（今までの並び）になるよう、更新日時から仮の値を作る。
// 仮の値も本物の値も「-ミリ秒の時刻」と同じ目盛りなので、混ざっていても自然に並ぶ。

/** 一番上・一番下に動かしたときに、となりとあける間隔（1分ぶん） */
export const ORDER_STEP = 60_000;

/** 並び順の値（order が無ければ更新日時から作る） */
export function orderKey(c) {
  if (Number.isFinite(c?.order)) return c.order;
  for (const t of [c?.updatedAt, c?.createdAt]) {
    const ms = Date.parse(t ?? '');
    if (Number.isFinite(ms)) return -ms;
  }
  return 0;
}

/** ホームの並び順に並べる（同じ値のときは id 順で、端末によって順番が変わらないようにする） */
export function sortCompanies(companies) {
  return [...companies].sort((a, b) => orderKey(a) - orderKey(b) || String(a.id).localeCompare(String(b.id)));
}

/** 新しく登録する会社が一番上に来る並び順の値 */
export function topOrder(companies, now = new Date()) {
  return Math.min(-now.getTime(), ...companies.map((c) => orderKey(c) - ORDER_STEP));
}

/**
 * 会社 id を、ほかの会社だけを並べたときの toIndex 番目（0 が一番上）へ動かす。
 * 書き換える必要がある [{ id, order }] を返す（ふつうは動かした1件だけ。
 * 間に入れる隙間がもう無いときだけ、全部を等間隔に振り直す）。動かなければ空。
 */
export function moveCompany(companies, id, toIndex) {
  const sorted = sortCompanies(companies);
  const from = sorted.findIndex((c) => c.id === id);
  if (from < 0) return [];
  const rest = sorted.filter((c) => c.id !== id);
  const to = Math.max(0, Math.min(rest.length, Math.trunc(toIndex)));
  if (to === from || rest.length === 0) return [];
  const prev = rest[to - 1];
  const next = rest[to];
  const order = !prev ? orderKey(next) - ORDER_STEP : !next ? orderKey(prev) + ORDER_STEP : (orderKey(prev) + orderKey(next)) / 2;
  if ((!prev || order > orderKey(prev)) && (!next || order < orderKey(next))) return [{ id, order }];
  // 隙間が無い（同じ場所に何十回も入れた、同じ時刻のデータ同士など）ので振り直す
  rest.splice(to, 0, sorted[from]);
  const base = orderKey(sorted[0]);
  return rest.map((c, i) => ({ id: c.id, order: base + i * ORDER_STEP })).filter((x, i) => rest[i].order !== x.order);
}

/** 検索語（会社名・メモ・自分で作った項目・面接で話すこと）とサイトで絞り込み、ホームの並び順に並べる */
export function filterCompanies(companies, { query = '', site = '' } = {}) {
  const q = query.trim().toLowerCase();
  const hit = (c) =>
    [c.name, c.memo, ...fieldsOf(c).flatMap((f) => [f.title, f.body]), ...prepOf(c).flatMap(prepTexts)].some((t) => String(t ?? '').toLowerCase().includes(q));
  return sortCompanies(companies.filter((c) => (!site || c.sites.includes(site)) && (!q || hit(c))));
}

/** 登録済みの会社で使われているサイト一覧（プリセット順 → それ以外は名前順） */
export function usedSites(companies) {
  const used = new Set(companies.flatMap((c) => c.sites));
  const preset = PRESET_SITES.filter((s) => used.has(s));
  const others = [...used].filter((s) => !PRESET_SITES.includes(s)).sort((a, b) => a.localeCompare(b, 'ja'));
  return [...preset, ...others];
}

/** これまでに使った項目名（よく使う順 → 同数なら名前順）。他の会社で追加するときの候補にする */
export function usedFieldTitles(companies) {
  const count = new Map();
  for (const c of companies) {
    for (const t of new Set(fieldsOf(c).map((f) => f.title).filter(Boolean))) count.set(t, (count.get(t) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja')).map(([t]) => t);
}

/* ---------- 面接・セミナー記録 ---------- */

function normalizePairs(pairs) {
  if (!Array.isArray(pairs)) return [];
  return pairs
    .map((p) => ({
      q: String(p?.q ?? '').trim(),
      ...richPair('a', cleanRich(p?.a, p?.aMarks, { dropLeadingBlankLines: true })),
    }))
    .filter((p) => p.q || p.a.trim());
}

/** 記録の入力値を整形する（空の質問行は捨てる） */
export function normalizeSessionInput(input) {
  return {
    type: String(input.type ?? '').trim(),
    date: String(input.date ?? '').trim(),
    title: String(input.title ?? '').trim(),
    asked: normalizePairs(input.asked),
    myQuestions: normalizePairs(input.myQuestions),
    ...richPair('memo', cleanRich(input.memo, input.memoMarks)),
  };
}

export function isValidDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]);
}

export function validateSession(input) {
  const errors = {};
  if (!SESSION_TYPES.includes(input.type)) errors.type = '種類を選んでください';
  if (input.date && !isValidDate(input.date)) errors.date = '日付が正しくありません';
  if (input.title.length > TITLE_MAX) errors.title = `名前は${TITLE_MAX}文字以内にしてください`;
  return errors;
}

export function createSession(companyId, input, now = new Date()) {
  const t = now.toISOString();
  return { id: newId(), companyId, ...input, createdAt: t, updatedAt: t };
}

export function updateSession(existing, input, now = new Date()) {
  return {
    ...existing,
    ...input,
    id: existing.id,
    companyId: existing.companyId,
    createdAt: existing.createdAt,
    updatedAt: now.toISOString(),
  };
}

/** 記録の表示名（名前がなければ種類） */
export function sessionLabel(s) {
  return s.title || s.type;
}

/** 日付の新しい順（日付なしは最後）、同じ日付なら作成が新しい順 */
export function sortSessions(sessions) {
  return [...sessions].sort((a, b) => {
    if (a.date !== b.date) {
      if (!a.date) return 1;
      if (!b.date) return -1;
      return a.date < b.date ? 1 : -1;
    }
    return a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0;
  });
}

export function sessionsOf(sessions, companyId) {
  return sortSessions(sessions.filter((s) => s.companyId === companyId));
}

/** 'YYYY-MM-DD' を「2026/11/03（火）」の形にする */
export function formatDate(value) {
  if (!isValidDate(value)) return '';
  const [y, m, d] = value.split('-').map(Number);
  const w = '日月火水木金土'[new Date(y, m - 1, d).getDay()];
  return `${y}/${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}（${w}）`;
}

export function todayString(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/* ---------- バックアップ ---------- */

export function toBackup(companies, sessions = [], now = new Date(), notes = []) {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    companies,
    sessions,
    // 共通の面接メモ（古いバックアップには無い）
    ...(notes.length ? { notes } : {}),
  };
}

export function backupFileName(now = new Date()) {
  return `job-change-backup-${todayString(now)}.json`;
}

function timestamps(raw) {
  const now = new Date().toISOString();
  return {
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : now,
  };
}

function hasId(raw) {
  return raw && typeof raw === 'object' && typeof raw.id === 'string' && raw.id && !raw.id.includes('/');
}

/**
 * バックアップ文字列を読み取る。壊れていれば例外を投げる（既存データには触らない）。
 * 古い形式（会社だけ）にも対応する。戻り値は { companies, sessions, notes }。
 */
export function parseBackup(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('ファイルの形式が正しくありません');
  }
  if (!data || data.format !== BACKUP_FORMAT || !Array.isArray(data.companies)) {
    throw new Error('このアプリのバックアップファイルではありません');
  }
  if (data.sessions !== undefined && !Array.isArray(data.sessions)) {
    throw new Error('面接・セミナー記録のデータが壊れています');
  }
  const companies = data.companies.map((raw, i) => {
    if (!hasId(raw)) throw new Error(`会社の${i + 1}件目のデータが壊れています`);
    const input = normalizeInput(raw);
    if (Object.keys(validate(input)).length) throw new Error(`会社の${i + 1}件目のデータが壊れています`);
    return { id: raw.id, ...input, ...(Number.isFinite(raw.order) ? { order: raw.order } : {}), ...timestamps(raw) };
  });
  const companyIds = new Set(companies.map((c) => c.id));
  const sessions = (data.sessions ?? []).map((raw, i) => {
    if (!hasId(raw) || !companyIds.has(raw.companyId)) {
      throw new Error(`面接・セミナー記録の${i + 1}件目のデータが壊れています`);
    }
    const input = normalizeSessionInput(raw);
    if (Object.keys(validateSession(input)).length) {
      throw new Error(`面接・セミナー記録の${i + 1}件目のデータが壊れています`);
    }
    return { id: raw.id, companyId: raw.companyId, ...input, ...timestamps(raw) };
  });
  if (data.notes !== undefined && !Array.isArray(data.notes)) throw new Error('共通の面接メモのデータが壊れています');
  const notes = (data.notes ?? []).map((raw) => {
    if (raw?.id !== COMMON_NOTE_ID) throw new Error('共通の面接メモのデータが壊れています');
    const prep = normalizeFields(raw.prep, { deep: true });
    if (Object.keys(validatePrep(prep)).length) throw new Error('共通の面接メモのデータが壊れています');
    return { id: COMMON_NOTE_ID, prep, ...timestamps(raw) };
  });
  return { companies, sessions, notes };
}

/** 読み込み結果の件数を数える（同じIDは上書き、それ以外は追加） */
export function countImport(existing, incoming) {
  const ids = new Set(existing.map((c) => c.id));
  let updated = 0;
  let added = 0;
  for (const c of incoming) {
    if (ids.has(c.id)) updated++;
    else added++;
  }
  return { added, updated };
}

/**
 * incoming のうち、existing に無いもの・existing より新しいもの（updatedAt が後）だけを返す。
 * 端末に残った古いデータでクラウドの新しいデータを上書きしないために使う。
 */
export function pickNewer(existing, incoming) {
  const byId = new Map(existing.map((x) => [x.id, x]));
  return incoming.filter((x) => {
    const cur = byId.get(x.id);
    return !cur || String(x.updatedAt ?? '') > String(cur.updatedAt ?? '');
  });
}


/* ---------- 文字の色付け（黄マーカー・赤文字・太字） ---------- */
// 文章そのものは今まで通りの文字列のまま保存し、色を付けた範囲だけを別に持つ。
// 範囲は [{ s: 開始位置, e: 終了位置（含まない）, t: 種類 }]。検索や古いデータはそのまま使える。

export const MARK_TYPES = ['hl', 'red', 'bold'];

/** 範囲を整える（壊れた値・範囲外を捨て、同じ種類の重なりや隣り合いを1つにまとめる） */
export function normalizeMarks(marks, textLength) {
  if (!Array.isArray(marks)) return [];
  const out = [];
  for (const t of MARK_TYPES) {
    const ranges = marks
      .filter((m) => m && m.t === t && Number.isInteger(m.s) && Number.isInteger(m.e))
      .map((m) => [Math.max(0, m.s), Math.min(textLength, m.e)])
      .filter(([a, b]) => b > a)
      .sort((x, y) => x[0] - y[0]);
    let cur = null;
    for (const [a, b] of ranges) {
      if (cur && a <= cur[1]) cur[1] = Math.max(cur[1], b);
      else {
        if (cur) out.push({ s: cur[0], e: cur[1], t });
        cur = [a, b];
      }
    }
    if (cur) out.push({ s: cur[0], e: cur[1], t });
  }
  return out.sort((x, y) => x.s - y.s || MARK_TYPES.indexOf(x.t) - MARK_TYPES.indexOf(y.t));
}

/** 文章の前後の空白を整え、それに合わせて色の範囲もずらす */
export function cleanRich(rawText, rawMarks, { dropLeadingBlankLines = false } = {}) {
  let text = String(rawText ?? '');
  let shift = 0;
  if (dropLeadingBlankLines) {
    const m = /^\s*\n/.exec(text);
    if (m) {
      shift = m[0].length;
      text = text.slice(shift);
    }
  }
  text = text.replace(/\s+$/, '');
  const moved = Array.isArray(rawMarks)
    ? rawMarks.filter((m) => m && typeof m === 'object').map((m) => ({ s: m.s - shift, e: m.e - shift, t: m.t }))
    : [];
  return { text, marks: normalizeMarks(moved, text.length) };
}

function subtractMarks(marks, s, e, types) {
  const out = [];
  for (const m of marks) {
    if (!types.includes(m.t) || m.e <= s || m.s >= e) {
      out.push(m);
      continue;
    }
    if (m.s < s) out.push({ s: m.s, e: s, t: m.t });
    if (m.e > e) out.push({ s: e, e: m.e, t: m.t });
  }
  return out;
}

/** [s, e) がすべて種類 t の色になっているか */
export function isMarked(marks, s, e, t) {
  let pos = s;
  for (const m of normalizeMarks(marks, Infinity)) {
    if (m.t !== t) continue;
    if (m.s <= pos && m.e > pos) pos = m.e;
    if (pos >= e) return true;
  }
  return pos >= e;
}

/** 選んだ範囲の色を切り替える（全部その色なら外し、そうでなければ付ける） */
export function toggleMark(marks, s, e, t, textLength) {
  const ms = normalizeMarks(marks, textLength);
  if (e <= s || !MARK_TYPES.includes(t)) return ms;
  if (isMarked(ms, s, e, t)) return normalizeMarks(subtractMarks(ms, s, e, [t]), textLength);
  return normalizeMarks([...ms, { s, e, t }], textLength);
}

/** 選んだ範囲の色をすべて外す */
export function clearMarks(marks, s, e, textLength) {
  return normalizeMarks(subtractMarks(normalizeMarks(marks, textLength), s, e, MARK_TYPES), textLength);
}

/** 表示用に、色の切れ目で文章を区切る → [{ text, types }] */
export function markSegments(text, marks) {
  const ms = normalizeMarks(marks, text.length);
  const cuts = new Set([0, text.length]);
  for (const m of ms) {
    cuts.add(m.s);
    cuts.add(m.e);
  }
  const pts = [...cuts].sort((a, b) => a - b);
  const segs = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [a, b] = [pts[i], pts[i + 1]];
    if (b <= a) continue;
    segs.push({ text: text.slice(a, b), types: MARK_TYPES.filter((t) => ms.some((m) => m.t === t && m.s <= a && m.e >= b)) });
  }
  return segs;
}

/* ---------- ゴミ箱 ---------- */
// 消した会社・記録・項目を30日間とっておく。users/{uid}/trash/{id} に1件ずつ保存する。

export const TRASH_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** ゴミ箱に入れる1件を作る。kind: 'company' | 'session' | 'field' | 'prep' | 'commonPrep' */
export function createTrashEntry(kind, data, now = new Date()) {
  return { id: newId(), kind, deletedAt: now.toISOString(), ...data };
}

/** 自動で消えるまでの残り日数（0 なら期限切れ） */
export function trashDaysLeft(entry, now = new Date()) {
  const t = Date.parse(entry?.deletedAt);
  if (Number.isNaN(t)) return 0;
  return Math.max(0, Math.ceil((t + TRASH_DAYS * DAY_MS - now.getTime()) / DAY_MS));
}

/** ゴミ箱での表示名 */
export function trashLabel(entry) {
  switch (entry?.kind) {
    case 'company': {
      const n = Array.isArray(entry.sessions) ? entry.sessions.length : 0;
      return `会社「${entry.company?.name ?? ''}」${n ? `（面接・セミナー記録${n}件も含む）` : ''}`;
    }
    case 'session':
      return `「${entry.companyName ?? ''}」の記録「${entry.session ? sessionLabel(entry.session) : ''}」`;
    case 'field':
      return `「${entry.companyName ?? ''}」の項目「${entry.field?.title ?? ''}」`;
    case 'prep':
      return `「${entry.companyName ?? ''}」の面接で話すこと「${entry.field?.title ?? ''}」`;
    case 'commonPrep':
      return `共通の面接メモ「${entry.field?.title ?? ''}」`;
    default:
      return '不明なデータ';
  }
}

/** 新しいものが上に来るよう並べる */
export function sortTrash(entries) {
  return [...entries].sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : a.deletedAt > b.deletedAt ? -1 : 0));
}

/** 編集で消えた項目（id がなくなったもの）を、元の位置つきで返す */
export function removedFields(before, after) {
  const keep = new Set((Array.isArray(after) ? after : []).map((f) => f.id));
  return (Array.isArray(before) ? before : []).map((field, index) => ({ field, index })).filter(({ field }) => !keep.has(field.id));
}

/** 項目を元の位置（なければ最後）に戻した一覧を返す。同じ id がすでにあれば何もしない */
export function insertField(fields, field, index) {
  const list = Array.isArray(fields) ? [...fields] : [];
  if (list.some((f) => f.id === field.id)) return list;
  const at = Number.isInteger(index) ? Math.min(Math.max(0, index), list.length) : list.length;
  list.splice(at, 0, field);
  return list;
}
