import { nextBox, isMastered, scoreExam, progressStats, wrongQuestionIds, toMarkdown, reviewPriority, guessLevel, nextExam, latestExam, shouldShowPostExamThanks, awaitingResults, MASTER_BOX } from './core.js';
// 考後感謝卡的開關。預設關著;文案作者看過才打開。網址加 ?thanks=preview 可以強制預覽。
const POST_EXAM_THANKS_ENABLED = true;
// 考前衝刺包「準備中」入口的開關。預設關著;亞澤點頭才改成 true。網址加 ?sprint=preview 可以強制預覽。
// 入口只量人數、不收款、不收信箱:按下去只顯示「準備中」並指向 LINE 社群當通知管道。
const SPRINT_ENTRY_ENABLED = false;

const STORE_KEY = 'ipas_quiz_progress';
// 部署 Cloudflare Worker 後填入，例如 'https://ipas-quiz-sync.你的帳號.workers.dev'。留空=只用本機。
const SYNC_URL = 'https://ipas-quiz-sync.yazelinj303.workers.dev';
const VAPID_PUBLIC = 'BNn4Lwq818aHx8cb0LrcQ6IpRgHb9B3P_BOqusct-uFyJPQ4hlDrIOirliHoNdbbg5tg8zWfzBg5SZ0yBhRq7zA';
// 考後感謝卡計數:用 k-rider 的 /hit 計四個數字,站名 ipas-ai-quiz-thanks-seen / -coffee / -line / -close。
// 只在正式站記,預覽與本機不記;計數失敗不影響頁面。
const countThanks = (what) => {
  try {
    if (location.hostname !== 'yazelin.github.io' || !navigator.sendBeacon) return;
    navigator.sendBeacon(`https://k-rider-api.yazelinj303.workers.dev/hit?s=ipas-ai-quiz-thanks-${what}`);
  } catch (e) { /* 計數失敗不影響頁面 */ }
};
// 衝刺包入口計數:站名 ipas-ai-quiz-sprint-seen / -click。規則同 countThanks:只在正式站記、失敗不影響頁面。
const countSprint = (what) => {
  try {
    if (location.hostname !== 'yazelin.github.io' || !navigator.sendBeacon) return;
    navigator.sendBeacon(`https://k-rider-api.yazelinj303.workers.dev/hit?s=ipas-ai-quiz-sprint-${what}`);
  } catch (e) { /* 計數失敗不影響頁面 */ }
};
const sprintEntryVisible = () => SPRINT_ENTRY_ENABLED || new URLSearchParams(location.search).get('sprint') === 'preview';
const sprintEntryCard = () => `<section id="sprint-entry" class="card sprint-card" aria-labelledby="sprint-title">
    <h2 id="sprint-title">考前衝刺包（準備中）</h2>
    <p>針對你還沒掌握的範圍整理弱點題組，每題附完整詳解。還在準備，想知道什麼時候好，按下面的按鈕。</p>
    <div class="sprint-actions"><button class="primary" id="sprint-go" type="button">我想要</button></div>
    <p id="sprint-after" class="muted" hidden>收到了，謝謝。目前還沒開賣，也不會收款；好了會公告在 <a href="https://line.me/ti/g2/xshYqZH3DLsqO8XNipmG3abL_KM6DORU7da5Lw?utm_source=invitation&amp;utm_medium=link_copy&amp;utm_campaign=ipas-sprint" target="_blank" rel="noopener noreferrer">LINE 社群</a>。</p>
  </section>`;
const $ = (sel) => document.querySelector(sel);
const view = $('#view');

let DATA = { meta: {}, questions: [] };
let CONCEPTS = [];
let EXAMINFO = null;
let store = load();
let pushTimer = null;
let dirty = false; // 有未上傳的本機變動才寫 KV(localStorage 才是本機真相,KV 只跨裝置)

// PWA 安裝：接管 beforeinstallprompt，顯示自家「安裝」按鈕（Android/桌面 Chrome）
// 用單機旗標記住「已關掉/已安裝」就別再顯示（install 狀態每台不同，故不進同步 store）
let deferredInstall = null;
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const installBarOff = () => localStorage.getItem('ipas_installbar_off') === '1';
const dismissInstallBar = () => { localStorage.setItem('ipas_installbar_off', '1'); const b = document.getElementById('installbar'); if (b) b.hidden = true; deferredInstall = null; };
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstall = e;
  const bar = document.getElementById('installbar');
  if (bar && !isStandalone() && !installBarOff()) bar.hidden = false;
});
window.addEventListener('appinstalled', dismissInstallBar);

// ---- localStorage ----
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s && s.q) return s;
  } catch {}
  return { v: 1, syncCode: makeCode(), codeFresh: true, q: {}, recent: [], updatedAt: 0 };
}
// 記一筆最近作答結果(1/0)，保留最近 50 筆，供「近期正確率」
function logRecent(correct) {
  (store.recent ||= []).push(correct ? 1 : 0);
  if (store.recent.length > 50) store.recent = store.recent.slice(-50);
}

// ---- 推播提醒(Web Push)----
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
function urlB64ToBytes(s) {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}
async function pushIsOn() {
  if (!pushSupported() || !SYNC_URL) return false;
  const reg = await navigator.serviceWorker.ready;
  return !!(await reg.pushManager.getSubscription());
}
async function enablePush(localHour) {
  if (Notification.permission !== 'granted') {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return { ok: false, reason: '未允許通知權限' };
  }
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription()
    || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToBytes(VAPID_PUBLIC) });
  const offsetMin = new Date().getTimezoneOffset();
  let utcMin = (localHour * 60 + offsetMin) % 1440; if (utcMin < 0) utcMin += 1440;
  const r = await fetch(`${SYNC_URL}/push/subscribe`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: store.syncCode, subscription: sub.toJSON(), hourUtc: Math.floor(utcMin / 60), offsetMin }),
  });
  return { ok: r.ok };
}
async function disablePush() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) await sub.unsubscribe();
  await fetch(`${SYNC_URL}/push/unsubscribe`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: store.syncCode }),
  }).catch(() => {});
}

// ---- 每日目標 / 連續打卡 / 考前倒數 ----
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => ymd(new Date());
const yesterday = () => { const d = new Date(); d.setDate(d.getDate() - 1); return ymd(d); };
const dailyGoal = () => (store.settings && store.settings.dailyGoal) || 20;
const todayCount = () => (store.daily && store.daily.date === today() ? store.daily.count : 0);
// 顯示用的連續天數：最後達標日是今天或昨天才還活著，否則歸 0
function liveStreak() {
  const s = store.streak; if (!s || !s.lastDate) return 0;
  return (s.lastDate === today() || s.lastDate === yesterday()) ? s.count : 0;
}
// 倒數要對準哪一場。自己在設定裡填過的一律優先;沒填就自動判:
// 看他練過的題是初級還是中級(id 裡的 -b-/-m-),挑那一級還沒到的最近一場。
// 為什麼要自動:實測 2,137 個使用者只有 131 個(6%)走進設定頁設過日期,
// 而考前那兩天湧進 267 個人,設日期的只多了 5 個。功能一直都在,只是沒人找得到。
// 自己設的日期過了就不再用它(11 月有 144 人設了 11/07,考完會一直看到「考試已過」),改回自動判。
function examTarget() {
  const set = store.settings && store.settings.examDate;
  if (set && set >= today()) return { date: set, level: null };
  if (!EXAMINFO) return null;
  return nextExam(EXAMINFO.exams, today(), guessLevel(store.q || {}));
}
// 日期表載到了、卻找不到下一場 = 官方還沒公布下一梯次。回傳要顯示的級別('' = 不分級)。
function examPendingLevel() {
  if (!EXAMINFO || examTarget()) return null;
  return guessLevel(store.q || {}) || '';
}
const localDateTime = () => {
  const d = new Date();
  return `${ymd(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
function postExamThanksState() {
  const preview = new URLSearchParams(location.search).get('thanks') === 'preview';
  if (!preview && !POST_EXAM_THANKS_ENABLED) return null;

  const nowLocal = localDateTime();
  const todayStr = nowLocal.slice(0, 10);
  const level = guessLevel(store.q || {});
  const date = (store.settings && store.settings.examDate)
    || latestExam(EXAMINFO && EXAMINFO.exams, todayStr, level)?.date
    || (preview && (examTarget()?.date || todayStr));
  if (!date) return null;

  const dismissKey = `ipas_post_exam_thanks_${preview ? 'preview_' : ''}${date}`;
  const dismissed = localStorage.getItem(dismissKey) === '1';
  const visible = shouldShowPostExamThanks({
    examDate: date,
    nowLocal,
    totalAttempts: Object.values(store.q || {}).reduce((sum, p) => sum + (Number.isFinite(p && p.attempts) ? Math.max(0, p.attempts) : 0), 0),
    dismissed,
    enabled: POST_EXAM_THANKS_ENABLED,
    preview,
  });
  const a = EXAMINFO && EXAMINFO.after && EXAMINFO.after[date];
  return visible ? { date, dismissKey, result: a ? { score: a.score, cert: a.cert } : null } : null;
}
// 成績與證書日期:抄自官方簡章(exam-dates.json 的 after),官方註明以網站最新公告為準,所以一律附簡章連結。
const slashDate = (d) => d.replace(/^(\d{4})-0?(\d+)-0?(\d+)$/, '$1/$2/$3');
const brochureLink = () => EXAMINFO && EXAMINFO.brochure
  ? `<a href="${esc(EXAMINFO.brochure)}" target="_blank" rel="noopener">官方簡章 ↗</a>` : '';
function resultLine(r) {
  const parts = [];
  if (r.score) parts.push(`成績 ${slashDate(r.score)} ${r.score > today() ? '公告' : '已公告'}`);
  if (r.cert) parts.push(`證書 ${slashDate(r.cert)} 起陸續寄出`);
  return parts.join('，');
}
function postExamThanksCard(state) {
  return `<section id="post-exam-thanks" class="card thanks-card" aria-labelledby="thanks-title">
    <h2 id="thanks-title">考完了，辛苦了</h2>
    <p>這個站是我一個人加 AI 做的，沒有廣告，也不收費。它有幫到你的話，可以請我喝杯咖啡。之後有新題或新的證照題庫，會先在 LINE 社群講。</p>
    ${state && state.result ? `<p class="thanks-result">${resultLine(state.result)}。查成績要到 iPAS 網站登入；還沒收到證書前，可以先在官網列印「授證資格臨時證明」。${brochureLink()}</p>` : ''}
    <div class="thanks-actions">
      <a class="thanks-primary" data-thanks-dismiss data-thanks-kind="coffee" href="https://buymeacoffee.com/yazelin" target="_blank" rel="noopener noreferrer">請喝咖啡</a>
      <a class="thanks-secondary" data-thanks-dismiss data-thanks-kind="line" href="https://line.me/ti/g2/xshYqZH3DLsqO8XNipmG3abL_KM6DORU7da5Lw?utm_source=invitation&amp;utm_medium=link_copy&amp;utm_campaign=ipas-post-exam" target="_blank" rel="noopener noreferrer">加入 LINE 社群</a>
      <button class="thanks-secondary" data-thanks-dismiss data-thanks-kind="close" type="button" aria-label="不用了，關閉考後感謝卡">不用了</button>
    </div>
  </section>`;
}
function daysUntilExam() {
  const t = examTarget(); if (!t) return null;
  return Math.ceil((new Date(t.date + 'T00:00:00') - new Date(today() + 'T00:00:00')) / 86400000);
}
// 每答一題呼叫：累加今日題數、記每日歷史、達標當下更新打卡
function bumpDaily(correct) {
  const t = today();
  store.settings ||= { dailyGoal: 20, examDate: '' };
  if (!store.daily || store.daily.date !== t) store.daily = { date: t, count: 0 };
  store.daily.count++;
  // 每日歷史（答題數/答對數），保留最近 30 天
  store.history ||= {};
  const h = (store.history[t] ||= { a: 0, c: 0 });
  h.a++; if (correct) h.c++;
  const days = Object.keys(store.history).sort();
  if (days.length > 30) delete store.history[days[0]];
  store.streak ||= { count: 0, lastDate: '' };
  if (store.daily.count === dailyGoal() && store.streak.lastDate !== t) {
    store.streak = { count: (store.streak.lastDate === yesterday() ? store.streak.count : 0) + 1, lastDate: t };
  }
}
function save() {
  store.updatedAt = Date.now();
  localStorage.setItem(STORE_KEY, JSON.stringify(store));
  dirty = true;
  schedulePush();
}

// ---- 雲端同步（同步碼，免帳號） ----
// 寫入策略:checkpoint(交卷/練習完成/切走關頁)立即 flush;持續作答只在停頓 30s 後補寫一次。
// dirty gating = 沒變動就絕不寫,省 KV 寫入額度。
function schedulePush() {
  if (!SYNC_URL) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(pushSync, 30000); // ponytail: debounce 30s 只當長 session 的保底;真正的寫在 checkpoint
}
async function pushSync(opts = {}) {
  clearTimeout(pushTimer); pushTimer = null;
  if (!SYNC_URL || !store.syncCode) return false;
  if (!dirty) return true; // 沒有未上傳的變動就不寫 KV
  try {
    const r = await fetch(`${SYNC_URL}/sync/${encodeURIComponent(store.syncCode)}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(store),
      keepalive: opts.keepalive || false, // 關頁/切走時讓請求活過頁面卸載
    });
    if (r.ok) dirty = false;
    return r.ok;
  } catch { return false; }
}
async function pullSync() {
  if (!SYNC_URL || !store.syncCode) return false;
  try {
    const r = await fetch(`${SYNC_URL}/sync/${encodeURIComponent(store.syncCode)}`);
    if (!r.ok) return false;
    const remote = await r.json();
    if (remote && remote.q && (remote.updatedAt || 0) > (store.updatedAt || 0)) {
      store = remote;
      localStorage.setItem(STORE_KEY, JSON.stringify(store));
      return true;
    }
  } catch {}
  return false;
}
function qp(id) {
  return (store.q[id] ||= { box: 1, attempts: 0, correct: 0, wrong: 0, note: '', starred: false });
}
// 碼空間 40×40×9000 = 1,440 萬(舊版 10×10×90=9,000,估計已撞出上百對共用碼)
function makeCode() {
  const a = ['fox', 'owl', 'koi', 'elm', 'jade', 'mint', 'sage', 'wren', 'lark', 'reef',
    'ash', 'birch', 'cedar', 'crane', 'deer', 'dove', 'fern', 'finch', 'gull', 'hare',
    'hawk', 'ibis', 'iris', 'kelp', 'kiwi', 'lily', 'lotus', 'lynx', 'mole', 'moss',
    'moth', 'newt', 'orca', 'pine', 'plum', 'quail', 'seal', 'swan', 'teal', 'wolf'];
  const b = ['river', 'cloud', 'stone', 'ember', 'tide', 'grove', 'dune', 'frost', 'maple', 'comet',
    'breeze', 'brook', 'canyon', 'cave', 'cliff', 'coast', 'coral', 'creek', 'delta', 'fjord',
    'gale', 'glade', 'gorge', 'harbor', 'inlet', 'lagoon', 'ledge', 'marsh', 'mesa', 'mist',
    'oasis', 'peak', 'pond', 'rain', 'ridge', 'shore', 'sky', 'snow', 'storm', 'vale'];
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  return `${pick(a)}-${pick(b)}-${Math.floor(1000 + Math.random() * 9000)}`;
}
// 自動產生的新碼先跟雲端查重再定案(雙保險):只碰 codeFresh 的全新 store,
// 手動輸入的碼與既有使用者一律不動。離線或伺服器出錯就放行,不擋使用者。
async function ensureFreshCode() {
  if (!store.codeFresh) return;
  if (SYNC_URL && !store.updatedAt && !Object.keys(store.q || {}).length) {
    for (let i = 0; i < 3; i++) {
      try {
        const r = await fetch(`${SYNC_URL}/sync/${encodeURIComponent(store.syncCode)}`);
        if (!r.ok) break; // 404 = 沒人用,定案;5xx 也放行
        store.syncCode = makeCode(); // 被占用 → 重抽再查
      } catch { break; }
    }
  }
  delete store.codeFresh;
  localStorage.setItem(STORE_KEY, JSON.stringify(store)); // 只落地碼,不動 updatedAt
}

// ---- helpers ----
const subjects = () => [...new Set(DATA.questions.map((q) => q.subject))];
const papers = () => [...new Set(DATA.questions.map((q) => `${q.level}｜${q.round}｜${q.subject}`))];
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
// 解析顯示用:在「。/；後面的 (A)-(D) 選項分析」與「記憶點」前斷行並加粗,把長段落變條列(不動資料)
function formatExp(text) {
  return esc(text)
    .replace(/([。；])\s*([(（][A-DＡ-Ｄ][)）])/g, '$1<br>$2')
    .replace(/([。；])\s*(核心記憶點|記憶點)/g, '$1<br>$2')
    .replace(/(^|<br>)\s*(正解\s*[(（][A-DＡ-Ｄ][)）]|[(（][A-DＡ-Ｄ][)）]|核心記憶點|記憶點)/g, '$1<strong>$2</strong>');
}
// 教材對應：指到該題所屬科目的學習指引章節 + 開啟官方 PDF
function guideLine(q) {
  const url = DATA.meta && DATA.meta.guides && DATA.meta.guides[q.subject];
  if (!url && !q.chapter) return '';
  const ch = q.chapter ? `—『${esc(q.chapter)}』章` : '';
  const link = url ? ` <a href="${esc(url)}" target="_blank" rel="noopener">開啟學習指引 ↗</a>` : '';
  return `<p class="guide">教材對應：${esc(q.subject)} ${ch}${link}</p>`;
}
// 回報這題：開 GitHub issue form,自動帶入題號與科目
function reportLink(q) {
  const url = `https://github.com/yazelin/ipas-ai-quiz/issues/new?template=question-report.yml`
    + `&qid=${encodeURIComponent(q.id)}&subject=${encodeURIComponent(q.subject)}`;
  return `<p class="report-line"><a href="${url}" target="_blank" rel="noopener">這題有誤？回報給作者</a></p>`;
}
// 今日挑戰：用日期當種子，固定挑 3 題（每天不同、當天穩定）
function dailyChallenge() {
  const qs = DATA.questions; if (!qs.length) return [];
  let seed = 0; for (const ch of today()) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const picks = [];
  for (let n = 0; n < 3 && n < qs.length; n++) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    let i = seed % qs.length;
    while (picks.includes(i)) i = (i + 1) % qs.length;
    picks.push(i);
  }
  return picks.map((i) => qs[i]);
}
// 今日觀念卡：優先挑「你還沒掌握的章節」(錯題 + 練過未掌握)，逐日輪過；沒練過則全站輪播
function todayConcept() {
  if (!CONCEPTS.length) return null;
  const dayNum = Math.floor(new Date(today() + 'T00:00:00').getTime() / 86400000);
  const byCh = {};
  for (const q of DATA.questions) {
    const p = store.q[q.id]; if (!p) continue;
    const c = (byCh[q.chapter || q.subject] ||= { attempted: 0, mastered: 0, wrongNow: 0 });
    if (p.attempts > 0) c.attempted++;
    if (isMastered(p.box)) c.mastered++;
    else if (p.wrong > 0) c.wrongNow++;
  }
  const weak = Object.entries(byCh)
    .map(([ch, c]) => ({ ch, score: c.attempted ? c.wrongNow * 2 + (c.attempted - c.mastered) : 0 }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (weak.length) {
    const chosen = weak[dayNum % weak.length].ch;
    const pool = CONCEPTS.filter((c) => c.chapter === chosen);
    if (pool.length) return { ...pool[dayNum % pool.length], weak: true };
  }
  return CONCEPTS[((dayNum % CONCEPTS.length) + CONCEPTS.length) % CONCEPTS.length];
}
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function download(name, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

// ---- views ----
function setNav(active) {
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.v === active));
}

// 範圍 = 章節（若題目尚未分類則退回科目），供「選擇練習範圍」用
const rangeKey = (q) => q.chapter || q.subject;
const srcOf = (q) => q.source || '歷屆';
function rangeGroups() {
  const m = new Map();
  for (const q of DATA.questions) {
    const k = rangeKey(q);
    const g = m.get(k) || { key: k, level: q.level, count: 0 };
    g.count++; m.set(k, g);
  }
  return [...m.values()];
}

function home() {
  setNav('home');
  const groups = rangeGroups();
  const byLevel = {};
  groups.forEach((g) => (byLevel[g.level] ||= []).push(g));
  const ranges = Object.entries(byLevel).map(([lv, gs]) =>
    `<div class="range-group"><div class="range-lv">${esc(lv)}</div>${gs.map((g) =>
      `<label class="range-item"><input type="checkbox" class="rng" value="${esc(g.key)}" checked><span>${esc(g.key)}</span><b>${g.count}</b></label>`).join('')}</div>`).join('');
  const g = dailyGoal(), dc = todayCount(), strk = liveStreak(), du = daysUntilExam();
  const et = examTarget(), pendLv = examPendingLevel();
  const goalHit = dc >= g;
  // 開啟提醒的入口本來只在設定頁最底下,2,137 個人裡只有 17 個找到它。
  // 放在倒數旁邊:看到「還有幾天」的那一刻,才是他真的想要被提醒的時候。
  // 預設隱藏,渲染完非同步查到「還沒訂閱」才顯示,免得已訂閱的人看到重複的邀請。
  const remindCta = du != null && du >= 0 && et && pushSupported() && SYNC_URL
    ? `<div id="remind-cta" hidden><button id="remind-on">考前提醒我</button>
         <span class="muted" id="remind-msg">${et.date}${et.level ? `・${esc(et.level)}` : ''}，每天提醒你刷幾題</span></div>`
    : '';
  const dailyStrip = `
    <section class="card daily-card">
      <div class="daily">
        <div><b class="${goalHit ? 'hit' : ''}">${dc}/${g}</b><span>今日題數${goalHit ? ' ✓' : ''}</span></div>
        <div><b>${strk}</b><span>連續天數</span></div>
        ${du != null ? `<div><b>${du < 0 ? '—' : du}</b><span>${du < 0 ? '考試已過' : `距${et && et.level ? esc(et.level) : ''}考試（天）`}</span></div>`
          : pendLv != null ? `<div><b class="pending">尚未公布</b><span>下次${esc(pendLv)}考試日期</span></div>` : ''}
      </div>
      ${remindCta}
      <button id="share">分享進度</button>
    </section>`;
  const chDone = store.challengeDone === today();
  const challengeCard = `
    <section class="card">
      <div class="row"><h3 style="margin:0">今日挑戰 ${chDone ? '✓ 已完成' : '3 題'}</h3>
        <button class="primary" id="challenge" style="margin:0;padding:8px 14px">${chDone ? '再做一次' : '開始'}</button></div>
      <p class="muted" style="margin:6px 0 0">每天 3 題，養成每日刷題的習慣。</p>
    </section>`;
  const cc = todayConcept();
  const conceptCard = cc ? `
    <section class="card concept-card">
      <div class="ck">今日 AI 觀念${cc.chapter ? ' · ' + esc(cc.chapter) : ''}${cc.weak ? ' · 針對你還沒掌握的範圍' : ''}</div>
      <h3>${esc(cc.title)}</h3>
      <p>${esc(cc.body)}</p>
    </section>` : '';
  const thanksState = postExamThanksState();
  const thanksCard = thanksState ? postExamThanksCard(thanksState) : '';
  const sprintCard = sprintEntryVisible() ? sprintEntryCard() : '';
  view.innerHTML = `${thanksCard}${sprintCard}${dailyStrip}${challengeCard}${conceptCard}
    <section class="card">
      <h2>練習模式</h2>
      <p class="muted">即時看答案與解析。勾選要練的範圍，預設全選。</p>
      <div class="row range-head"><span class="muted" id="range-sum"></span>
        <span><button id="sel-all">全選</button><button id="sel-none">清除</button></span></div>
      <div id="ranges">${ranges}</div>
      <label>關鍵字（選填）
        <input id="pr-kw" placeholder="例如 RAG、特徵工程、Transformer">
      </label>
      <label>出題方式
        <select id="pr-mode">
          <option value="smart">智慧複習（優先錯題與沒做過的）</option>
          <option value="random">隨機</option>
        </select>
      </label>
      <label>題數
        <select id="pr-count"><option value="10">10</option><option value="20">20</option><option value="0">全部（選取範圍）</option></select>
      </label>
      <label>來源
        <select id="pr-source">
          <option value="">全部（歷屆 + 學習指引）</option>
          <option value="歷屆">只練歷屆考古題</option>
          <option value="學習指引">只練學習指引範例</option>
        </select>
      </label>
      <button class="primary" id="pr-start">開始練習</button>
      <button class="primary alt" id="pr-images">只練看圖題（${DATA.questions.filter((q) => q.image).length} 題,全中級）</button>
    </section>`;
  if (thanksState) {
    const card = $('#post-exam-thanks');
    // 「看到」每個瀏覽分頁、每個考試日只記一次,不然每次切回首頁都會再算
    const seenKey = `ipas_thanks_seen_${thanksState.date}`;
    if (!sessionStorage.getItem(seenKey)) {
      sessionStorage.setItem(seenKey, '1');
      countThanks('seen');
    }
    card.querySelectorAll('[data-thanks-dismiss]').forEach((action) => {
      action.addEventListener('click', () => {
        countThanks(action.dataset.thanksKind);
        localStorage.setItem(thanksState.dismissKey, '1');
        card.remove();
      });
    });
  }
  if (sprintCard) {
    const seenKey = 'ipas_sprint_seen';
    if (!sessionStorage.getItem(seenKey)) { sessionStorage.setItem(seenKey, '1'); countSprint('seen'); }
    $('#sprint-go').addEventListener('click', () => {
      if (!localStorage.getItem('ipas_sprint_clicked')) { localStorage.setItem('ipas_sprint_clicked', '1'); countSprint('click'); }
      $('#sprint-after').hidden = false;
      $('#sprint-go').disabled = true;
    });
  }
  const selectedKeys = () => new Set([...view.querySelectorAll('.rng:checked')].map((c) => c.value));
  const kw = () => $('#pr-kw').value.trim().toLowerCase();
  const matchKw = (q) => {
    const k = kw();
    if (!k) return true;
    return `${q.question}${q.topic || ''}${q.chapter || ''}${q.options.join(' ')}`.toLowerCase().includes(k);
  };
  const pickPool = () => {
    const keys = selectedKeys();
    const src = $('#pr-source') ? $('#pr-source').value : '';
    return DATA.questions.filter((q) => keys.has(rangeKey(q)) && matchKw(q) && (!src || srcOf(q) === src));
  };
  const updateSum = () => {
    const keys = selectedKeys();
    $('#range-sum').textContent = `已選 ${keys.size} 範圍，共 ${pickPool().length} 題`;
  };
  view.querySelectorAll('.rng').forEach((c) => (c.onchange = updateSum));
  $('#pr-kw').oninput = updateSum;
  $('#pr-source').onchange = updateSum;
  $('#sel-all').onclick = () => { view.querySelectorAll('.rng').forEach((c) => (c.checked = true)); updateSum(); };
  $('#sel-none').onclick = () => { view.querySelectorAll('.rng').forEach((c) => (c.checked = false)); updateSum(); };
  $('#pr-start').onclick = () => {
    const count = +$('#pr-count').value;
    let pool = pickPool();
    if ($('#pr-mode').value === 'smart') {
      // 依優先序排（錯題→沒做過→做過未掌握→已掌握），同級隨機
      pool = pool.map((q) => ({ q, pr: reviewPriority(store.q[q.id]), r: Math.random() }))
        .sort((a, b) => a.pr - b.pr || a.r - b.r).map((x) => x.q);
    } else {
      pool = shuffle(pool);
    }
    if (count) pool = pool.slice(0, count);
    runPractice(pool);
  };
  $('#pr-images').onclick = () => runPractice(shuffle(DATA.questions.filter((q) => q.image)));
  $('#challenge').onclick = () => { store.challengeDone = today(); save(); runPractice(dailyChallenge()); };
  if ($('#remind-cta')) {
    pushIsOn().then((on) => { if (!on) $('#remind-cta').hidden = false; }).catch(() => {});
    $('#remind-on').onclick = async () => {
      const btn = $('#remind-on'); btn.disabled = true; btn.textContent = '設定中…';
      const r = await enablePush((store.settings && store.settings.reminderHour) || 20).catch(() => ({ ok: false }));
      btn.textContent = r.ok ? '已開啟提醒' : '開啟失敗';
      // 失敗多半是使用者按了「封鎖通知」,或 iPhone 沒把本站加到主畫面。指路到設定頁,那裡有完整說明。
      $('#remind-msg').textContent = r.ok
        ? '每天 20:00 提醒，時間可到設定頁改'
        : (r.reason || '這台裝置開不起來，設定頁有說明');
      btn.disabled = !r.ok;
      if (r.ok) btn.disabled = true;
    };
  }
  $('#share').onclick = async () => {
    const cd = (du != null && du >= 0) ? `、距考試 ${du} 天` : '';
    const txt = `我在 iPAS AI 應用規劃師模擬考刷題：連續打卡 ${strk} 天、今日 ${dc}/${g} 題${cd}。一起來練官方試題！`;
    const url = location.origin + location.pathname;
    if (navigator.share) { try { await navigator.share({ title: 'iPAS 模考練習', text: txt, url }); } catch {} }
    else { try { await navigator.clipboard.writeText(`${txt} ${url}`); $('#share').textContent = '已複製連結'; } catch {} }
  };
  updateSum();
}

function runPractice(pool, opts = {}) {
  let i = 0;
  let right = 0, wrong = 0;
  const sessionWrong = [];
  if (!pool.length) {
    view.innerHTML = `<section class="card"><p>沒有符合的題目。</p></section>`;
    return;
  }
  const render = () => {
    const q = pool[i];
    const p = qp(q.id);
    view.innerHTML = `
      <section class="card">
        <div class="row"><span class="muted">${i + 1} / ${pool.length}</span>
          <button class="star ${p.starred ? 'on' : ''}" id="star">${p.starred ? '★ 已標' : '☆ 標記'}</button></div>
        <p class="qmeta muted">${esc(q.subject)}${q.topic ? '・' + esc(q.topic) : ''}${q.source === '學習指引' ? ' <span class="src-tag">學習指引範例</span>' : ''}</p>
        <h3>${esc(q.question)}</h3>
        ${q.image ? `<img class="qfig" src="${esc(q.image)}" alt="題目附圖" loading="lazy">` : ''}
        <div id="opts">${q.options.map((o, k) => `<button class="opt" data-k="${k}">${esc(o)}</button>`).join('')}</div>
        <div id="fb"></div>
      </section>`;
    $('#star').onclick = () => { p.starred = !p.starred; save(); render(); };
    view.querySelectorAll('.opt').forEach((btn) =>
      (btn.onclick = () => answer(q, +btn.dataset.k)));
  };
  const answer = (q, k) => {
    const p = qp(q.id);
    const correct = k === q.answer;
    p.attempts++;
    if (correct) { p.correct++; right++; } else { p.wrong++; wrong++; sessionWrong.push(q); }
    p.box = nextBox(p.box, correct);
    logRecent(correct);
    bumpDaily(correct);
    save();
    view.querySelectorAll('.opt').forEach((b, idx) => {
      b.disabled = true;
      if (idx === q.answer) b.classList.add('correct');
      if (idx === k && !correct) b.classList.add('wrong');
    });
    $('#fb').innerHTML = `
      <p class="${correct ? 'ok' : 'bad'}">${correct ? '答對' : '答錯'}（正解：${esc(q.options[q.answer])}）</p>
      ${q.explanation ? `<p class="exp">${formatExp(q.explanation)}</p>` : ''}
      ${guideLine(q)}
      ${reportLink(q)}
      <label class="note">筆記<textarea id="note" rows="2" placeholder="寫下你的理解或記憶點…">${esc(p.note || '')}</textarea></label>
      <button class="primary" id="next">${i + 1 < pool.length ? '下一題' : '完成'}</button>`;
    $('#note').oninput = (e) => { p.note = e.target.value; save(); };
    $('#next').onclick = () => { i++; i < pool.length ? render() : finish(); };
  };
  const finish = () => {
    pushSync(); // checkpoint:練習完成立即上傳
    const total = right + wrong;
    const pct = total ? Math.round((right / total) * 1000) / 10 : 0;
    view.innerHTML = `
      <section class="card">
        <h2>練習完成</h2>
        <p class="score">${pct}％</p>
        <p>這組 ${total} 題,答對 ${right}、答錯 ${wrong}</p>
        ${sessionWrong.length ? '<button class="primary" id="redo-wrong">只練這次錯的</button>' : '<p class="muted">這組全對,讚!</p>'}
        <button id="again">再練一次</button>
        <button id="back">回首頁</button>
      </section>`;
    if (sessionWrong.length) $('#redo-wrong').onclick = () => runPractice(sessionWrong.slice());
    $('#again').onclick = () => runPractice(shuffle(pool.slice()));
    $('#back').onclick = home;
  };
  render();
}

function mockSetup() {
  setNav('mock');
  const opts = papers().map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join('');
  const lim = DATA.meta.defaultTimeLimitMin || 60;
  view.innerHTML = `
    <section class="card">
      <h2>模擬考模式</h2>
      <p class="muted">整份計時作答，交卷前不顯示答案。練臨場與時間分配。</p>
      <label>試卷<select id="mk-paper">${opts}</select></label>
      <label>時間（分鐘）<input id="mk-min" type="number" value="${lim}" min="1"></label>
      <button class="primary" id="mk-start">開始模擬考</button>
    </section>`;
  $('#mk-start').onclick = () => {
    const paper = $('#mk-paper').value;
    const mins = +$('#mk-min').value || lim;
    const pool = DATA.questions.filter((q) => `${q.level}｜${q.round}｜${q.subject}` === paper);
    runMock(pool, mins);
  };
}

function runMock(pool, mins) {
  const answers = new Array(pool.length).fill(null);
  let i = 0;
  let remaining = mins * 60;
  const fmt = () => `${String((remaining / 60) | 0).padStart(2, '0')}:${String(remaining % 60).padStart(2, '0')}`;
  const timer = setInterval(() => {
    remaining--;
    const t = $('#timer');
    if (t) t.textContent = fmt();
    if (remaining <= 0) { clearInterval(timer); submit(); }
  }, 1000);

  const render = () => {
    const q = pool[i];
    view.innerHTML = `
      <section class="card">
        <div class="row"><span class="muted">${i + 1} / ${pool.length}</span><span id="timer" class="timer">${fmt()}</span></div>
        <p class="qmeta muted">${esc(q.subject)}</p>
        <h3>${esc(q.question)}</h3>
        ${q.image ? `<img class="qfig" src="${esc(q.image)}" alt="題目附圖" loading="lazy">` : ''}
        <div id="opts">${q.options.map((o, k) =>
          `<button class="opt ${answers[i] === k ? 'picked' : ''}" data-k="${k}">${esc(o)}</button>`).join('')}</div>
        <div class="row">
          <button id="prev" ${i === 0 ? 'disabled' : ''}>上一題</button>
          ${i + 1 < pool.length ? '<button id="next">下一題</button>' : '<button class="primary" id="submit">交卷</button>'}
        </div>
      </section>`;
    // 點選項只切換 picked class,不整卡重 render(否則 #timer 被重建會閃 --:--)
    view.querySelectorAll('.opt').forEach((b) => (b.onclick = () => {
      answers[i] = +b.dataset.k;
      view.querySelectorAll('.opt').forEach((x) => x.classList.toggle('picked', +x.dataset.k === answers[i]));
    }));
    if ($('#prev')) $('#prev').onclick = () => { i--; render(); };
    if ($('#next')) $('#next').onclick = () => { i++; render(); };
    if ($('#submit')) $('#submit').onclick = submit;
  };
  function submit() {
    clearInterval(timer);
    // 計入進度（模擬考也更新 Leitner / 統計）
    pool.forEach((q, idx) => {
      const p = qp(q.id);
      const correct = answers[idx] === q.answer;
      p.attempts++;
      if (correct) p.correct++; else p.wrong++;
      p.box = nextBox(p.box, correct);
      logRecent(correct);
      bumpDaily(correct);
    });
    save();
    pushSync(); // checkpoint:交卷立即上傳
    const r = scoreExam(pool, answers);
    view.innerHTML = `
      <section class="card">
        <h2>結果</h2>
        <p class="score">${r.percent}％</p>
        <p>答對 ${r.correct} / ${r.total}，答錯 ${r.wrong}</p>
        <button class="primary" id="review">檢討錯題</button>
        <button id="back">回首頁</button>
      </section>`;
    $('#back').onclick = home;
    $('#review').onclick = () => runPractice(pool.filter((q) => r.wrongIds.includes(q.id)));
  }
  render();
}

function wrongbook() {
  setNav('wrong');
  const ids = wrongQuestionIds(DATA.questions, store.q);
  const list = ids.map((id) => DATA.questions.find((q) => q.id === id));
  view.innerHTML = `
    <section class="card">
      <h2>錯題本</h2>
      <p class="muted">答錯過、還沒掌握的題會留在這。同一題之後「連續答對 ${MASTER_BOX - 1} 次」就算掌握、自動移出。</p>
      ${ids.length ? `<button class="primary" id="drill">只練這些錯題</button>` : '<p>目前沒有錯題，繼續加油。</p>'}
      <ul class="wrong">${list.map((q) => `<li>${esc(q.question)} <span class="muted">（${esc(q.subject)}・再連對 ${Math.max(1, MASTER_BOX - (qp(q.id).box || 1))} 次就掌握）</span></li>`).join('')}</ul>
    </section>`;
  if (ids.length) $('#drill').onclick = () => runPractice(shuffle(list));
}

function notes() {
  setNav('notes');
  const items = DATA.questions.filter((q) => { const p = store.q[q.id]; return p && (p.note || p.starred); });
  view.innerHTML = `
    <section class="card">
      <h2>我的筆記</h2>
      <p class="muted">有寫筆記、或加星 ⭐ 的題目都在這。筆記可直接在下面改,會自動存。</p>
      ${items.length
        ? '<button id="exp-notes">匯出筆記（Markdown）</button>'
        : '<p>還沒有筆記或星標題。練習時在題目下方寫筆記、或點 ☆ 加星,就會出現在這。</p>'}
      ${items.map((q) => {
        const p = qp(q.id);
        return `<div class="note-item">
          <div class="row"><span class="muted">${p.starred ? '⭐ ' : ''}${esc(q.subject)}</span>
            <button class="goto" data-id="${esc(q.id)}">前往該題</button></div>
          <p class="qn">${esc(q.question)}</p>
          <textarea class="note-edit" data-id="${esc(q.id)}" rows="2" placeholder="寫下你的理解或記憶點…">${esc(p.note || '')}</textarea>
        </div>`;
      }).join('')}
    </section>`;
  view.querySelectorAll('.note-edit').forEach((t) => (t.oninput = (e) => { qp(e.target.dataset.id).note = e.target.value; save(); }));
  view.querySelectorAll('.goto').forEach((b) => (b.onclick = () => { const q = DATA.questions.find((x) => x.id === b.dataset.id); if (q) runPractice([q]); }));
  if (items.length) $('#exp-notes').onclick = () => download('ipas-notes.md', toMarkdown(DATA.questions, store.q), 'text/markdown');
}

function stats() {
  setNav('stats');
  const s = progressStats(DATA.questions, store.q);
  const cover = s.total ? Math.round((s.practiced / s.total) * 1000) / 10 : 0;
  const rec = store.recent || [];
  const recAcc = rec.length ? Math.round((rec.reduce((a, b) => a + b, 0) / rec.length) * 1000) / 10 : null;
  // 各章節（範圍）正確率與掌握度
  const byCh = new Map();
  for (const q of DATA.questions) {
    const k = rangeKey(q);
    const p = store.q[q.id] || {};
    const c = byCh.get(k) || { key: k, total: 0, attempts: 0, correct: 0, mastered: 0 };
    c.total++; c.attempts += p.attempts || 0; c.correct += p.correct || 0;
    if (isMastered(p.box)) c.mastered++;
    byCh.set(k, c);
  }
  const chRows = [...byCh.values()].map((x) =>
    `<tr><td>${esc(x.key)}</td><td>${x.attempts ? Math.round((x.correct / x.attempts) * 1000) / 10 + '％' : '—'}</td><td>${x.mastered}/${x.total}</td></tr>`).join('');
  // 成就徽章
  const strk = liveStreak();
  const badges = [
    { on: s.practiced >= 50, t: '練習 50 題' },
    { on: s.practiced >= 200, t: '練習 200 題' },
    { on: s.practiced >= s.total, t: '全部練過' },
    { on: strk >= 3, t: '連續 3 天' },
    { on: strk >= 7, t: '連續 7 天' },
    { on: strk >= 30, t: '連續 30 天' },
    { on: recAcc != null && recAcc >= 80, t: '近期 80% 命中' },
    { on: [...byCh.values()].some((c) => c.total > 0 && c.mastered === c.total), t: '某範圍全掌握' },
  ];
  const badgeHtml = badges.map((b) => `<span class="badge ${b.on ? '' : 'lock'}">${b.on ? '✓ ' : ''}${b.t}</span>`).join('');
  // 最近 14 天題數趨勢
  const days14 = [];
  for (let i = 13; i >= 0; i--) { const d = new Date(today() + 'T00:00:00'); d.setDate(d.getDate() - i); days14.push(ymd(d)); }
  const hist = store.history || {};
  const maxA = Math.max(1, ...days14.map((d) => (hist[d] && hist[d].a) || 0));
  const bars = days14.map((d) => {
    const a = (hist[d] && hist[d].a) || 0;
    const h = a ? Math.max(3, Math.round((a / maxA) * 56)) : 0;
    return `<div class="tcol" title="${d}：${a} 題"><span class="tnum">${a || ''}</span><div class="bar" style="height:${h}px"></div></div>`;
  }).join('');
  view.innerHTML = `
    <section class="card">
      <h2>學習統計</h2>
      <div class="grid">
        <div><b>${cover}％</b><span>涵蓋率（練過 ${s.practiced}/${s.total}）</span></div>
        <div><b>${recAcc == null ? '—' : recAcc + '％'}</b><span>近期正確率（最近 ${rec.length}）</span></div>
        <div><b>${s.wrongNow}</b><span>目前錯題</span></div>
        <div><b>${s.mastered}</b><span>已掌握</span></div>
      </div>
      <p class="muted" style="font-size:13px">「掌握」= 同一題連續答對 2 次。用「智慧複習」會優先讓你重做沒掌握與答錯的題，掌握數才會往上跑。</p>
      <h3>成就</h3>
      <div class="badges">${badgeHtml}</div>
      <h3>最近 14 天題數</h3>
      <div class="trend">${bars}</div>
      <div class="trend-lab"><span>${days14[0].slice(5)}</span><span>今天</span></div>
      <h3>各範圍弱點</h3>
      <table>
        <tr><th>範圍</th><th>正確率</th><th>掌握</th></tr>
        ${chRows}
      </table>
    </section>`;
}

// 官方考試資訊小區塊:及格標準(穩定)+ 各級下次考試日期一鍵填入(非強制,初級中級日期不同)
function examInfoHtml() {
  if (!EXAMINFO) return '';
  const t = today();
  const next = (arr) => (arr || []).filter((d) => d >= t).sort()[0];
  const picks = Object.entries(EXAMINFO.exams || {})
    .map(([lv, arr]) => { const d = next(arr); return d ? `<button class="exam-pick" data-d="${d}">下次${esc(lv)} ${d}</button>` : ''; })
    .join('');
  const waiting = awaitingResults(EXAMINFO.exams, EXAMINFO.after, t);
  return `<div class="guide" style="white-space:normal">
    ${EXAMINFO.pass ? `<p style="margin:0 0 6px">${esc(EXAMINFO.pass)}</p>` : ''}
    ${picks ? `<div style="margin-bottom:6px">一鍵設為倒數日期(初級/中級日期不同,自己選):<br>${picks}</div>`
      : '<div style="margin-bottom:6px">官方尚未公布下一場考試日期，公布後首頁倒數會自動對上。</div>'}
    ${waiting.length ? `<div style="margin-bottom:6px">${waiting.map((r) => `${esc(slashDate(r.date))} ${esc(r.level)}：${resultLine(r)}`).join('<br>')}<br>
      <span class="muted">查成績要到 iPAS 網站登入；還沒收到證書前，可以先在官網列印「授證資格臨時證明」。日期抄自官方簡章，以官網最新公告為準。</span></div>` : ''}
    <a href="https://ipd.nat.gov.tw/ipas/certification/AIAP/exam-info" target="_blank" rel="noopener">官方考試資訊 ↗</a>
    ${brochureLink()}
  </div>`;
}

function settings() {
  setNav('settings');
  if (SYNC_URL) pushSync(); // 打開設定頁就把最新進度上傳，確保拿碼去別台時雲端已是最新
  const remHour = (store.settings && store.settings.reminderHour) || 20;
  view.innerHTML = `
    <section class="card">
      <h2>設定</h2>
      <h3>安裝成 App</h3>
      <p class="muted">裝起來有 App icon、可全螢幕、離線也能刷。</p>
      <button id="set-install">安裝</button>
      <span id="set-install-msg" class="muted"></span>

      <h3>學習目標</h3>
      <label>每日目標題數
        <input id="set-goal" type="number" min="1" max="790" value="${dailyGoal()}">
      </label>
      <label>考試日期（首頁倒數用）
        <input id="set-exam" type="date" value="${(store.settings && store.settings.examDate) || ''}">
      </label>
      ${examInfoHtml()}

      <h3>每日提醒（推播）</h3>
      <p class="muted">到設定時間若今天還沒練，會推播提醒你刷題。iPhone 需先把本站「加到主畫面」，並從安裝後的 App 開啟才收得到。</p>
      <label>提醒時間
        <select id="rem-hour">${Array.from({ length: 24 }, (_, h) => `<option value="${h}" ${h === remHour ? 'selected' : ''}>${String(h).padStart(2, '0')}:00</option>`).join('')}</select>
      </label>
      <button id="rem-toggle">${pushSupported() ? '載入中…' : '此瀏覽器不支援推播'}</button>
      <button id="rem-test">傳測試通知</button>
      <span id="rem-msg" class="muted"></span>

      <h3>同步碼</h3>
      <p class="muted">${SYNC_URL
        ? '平常背景自動同步（每隔幾秒、切走 App 時、打開本頁時都會上傳）。換新裝置時：先在舊裝置打開這頁（會上傳），再到新裝置輸入這組碼。'
        : '雲端同步尚未啟用（需在 app.js 填入 Worker 網址）。目前可用下方「匯出/匯入」轉移。'}</p>
      <p class="code" id="code">${esc(store.syncCode)}</p>
      <label>在新裝置輸入既有同步碼
        <input id="code-in" placeholder="例如 fox-river-82">
      </label>
      <button id="code-set">套用此碼</button>
      ${SYNC_URL ? '<button id="sync-now">立即同步</button>' : ''}
      <span id="sync-msg" class="muted"></span>

      <h3>備份 / 轉移</h3>
      <button id="exp">匯出進度（JSON）</button>
      <button id="imp-btn">匯入進度（JSON）</button>
      <input id="imp" type="file" accept="application/json" hidden>
      <button id="exp-md">匯出筆記（Markdown）</button>

      <h3>重設統計</h3>
      <p class="muted" style="font-size:13px">把作答統計歸零、重新練到 100%,但<strong>保留你的筆記與星標</strong>。</p>
      <button id="reset-stats">重設統計(保留筆記與星標)</button>

      <h3 class="danger">重設</h3>
      <button class="danger" id="reset">清除本機所有進度</button>
    </section>`;
  const insBtn = $('#set-install'), insMsg = $('#set-install-msg');
  if (insBtn) {
    if (isStandalone()) { insBtn.textContent = '已安裝 ✓'; insBtn.disabled = true; }
    else if (deferredInstall) {
      insBtn.onclick = async () => {
        deferredInstall.prompt();
        const c = await deferredInstall.userChoice.catch(() => ({}));
        if (c && c.outcome === 'accepted') { insBtn.textContent = '已安裝 ✓'; insBtn.disabled = true; dismissInstallBar(); }
        deferredInstall = null;
      };
    } else {
      insBtn.disabled = true;
      insBtn.textContent = '由瀏覽器選單安裝';
      insMsg.textContent = /iphone|ipad|ipod/i.test(navigator.userAgent)
        ? '（iPhone:Safari 分享鈕 → 加入主畫面）'
        : '（Chrome ⋮ 選單 → 安裝應用程式 / 加到主畫面）';
    }
  }
  $('#set-goal').onchange = (e) => { store.settings ||= {}; store.settings.dailyGoal = Math.max(1, +e.target.value || 20); save(); };
  $('#set-exam').onchange = (e) => { store.settings ||= {}; store.settings.examDate = e.target.value; save(); };
  view.querySelectorAll('.exam-pick').forEach((b) => (b.onclick = () => {
    store.settings ||= {}; store.settings.examDate = b.dataset.d; save();
    $('#set-exam').value = b.dataset.d;
  }));
  if ($('#rem-hour')) $('#rem-hour').onchange = async (e) => {
    store.settings ||= {}; store.settings.reminderHour = +e.target.value; save();
    if (await pushIsOn()) { await enablePush(+e.target.value); $('#rem-msg').textContent = '提醒時間已更新'; }
  };
  if (pushSupported() && $('#rem-toggle')) {
    const btn = $('#rem-toggle');
    pushIsOn().then((on) => { btn.textContent = on ? '關閉提醒' : '開啟提醒'; });
    btn.onclick = async () => {
      btn.disabled = true; $('#rem-msg').textContent = '處理中…';
      try {
        if (await pushIsOn()) { await disablePush(); btn.textContent = '開啟提醒'; $('#rem-msg').textContent = '已關閉提醒'; }
        else {
          const r = await enablePush((store.settings && store.settings.reminderHour) || 20);
          if (r.ok) { btn.textContent = '關閉提醒'; $('#rem-msg').textContent = '已開啟，每天到點提醒'; }
          else { $('#rem-msg').textContent = '開啟失敗：' + (r.reason || '請稍後再試'); }
        }
      } catch { $('#rem-msg').textContent = '發生錯誤，請稍後再試'; }
      btn.disabled = false;
    };
  }
  if ($('#rem-test')) $('#rem-test').onclick = async () => {
    $('#rem-msg').textContent = '傳送測試中…';
    try {
      const r = await fetch(`${SYNC_URL}/push/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: store.syncCode }) });
      const j = await r.json().catch(() => ({}));
      $('#rem-msg').textContent = r.ok ? '已傳送，看通知有沒有跳出' : (j.error === 'not_subscribed' ? '請先「開啟提醒」' : '失敗：' + (j.error || r.status));
    } catch { $('#rem-msg').textContent = '傳送失敗'; }
  };
  $('#code-set').onclick = async () => {
    const v = $('#code-in').value.trim();
    if (!v) return;
    store.syncCode = v;
    store.updatedAt = 0; // 讓開啟時的 pull 一定採用雲端那份
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
    if (SYNC_URL) await pullSync();
    settings();
  };
  if ($('#sync-now')) $('#sync-now').onclick = async () => {
    $('#sync-msg').textContent = '同步中…';
    const pulled = await pullSync();
    const pushed = await pushSync();
    $('#sync-msg').textContent = pushed || pulled ? '已同步' : '同步失敗（檢查網路或同步碼）';
    if (pulled) setTimeout(settings, 600);
  };
  $('#exp').onclick = () => download('ipas-progress.json', JSON.stringify(store, null, 2), 'application/json');
  $('#exp-md').onclick = () => download('ipas-notes.md', toMarkdown(DATA.questions, store.q), 'text/markdown');
  $('#imp-btn').onclick = () => $('#imp').click();
  $('#imp').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const s = JSON.parse(await f.text());
      if (s && s.q) { store = s; save(); alert('已匯入。'); home(); }
      else alert('檔案格式不符。');
    } catch { alert('讀取失敗。'); }
  };
  $('#reset').onclick = async () => {
    if (!confirm('確定清除本機所有作答進度與筆記？')) return;
    store = { v: 1, syncCode: makeCode(), codeFresh: true, q: {} };
    await ensureFreshCode(); // 新碼先查重,再 save(save 會標 dirty 上傳)
    save(); settings();
  };
  $('#reset-stats').onclick = () => {
    if (!confirm('重設統計?掌握度、正確率、錯題本、打卡、趨勢都歸零;保留筆記、星標與設定。')) return;
    for (const id in store.q) {
      const p = store.q[id];
      if (p.note || p.starred) store.q[id] = { box: 1, attempts: 0, correct: 0, wrong: 0, note: p.note || '', starred: !!p.starred };
      else delete store.q[id];
    }
    store.recent = []; store.history = {}; store.streak = { count: 0, lastDate: '' }; store.daily = null;
    save(); settings();
  };
}

// 從 UA 粗略判斷裝置/瀏覽器,給「意見回饋」表單預填(僅 OS + 瀏覽器名,不含版本)
function deviceLabel() {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows' : /Macintosh|Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '其他';
  const br = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet'
    : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox'
    : /Version\/[\d.]+.*Safari/.test(ua) ? 'Safari' : '瀏覽器';
  return `${os} · ${br}`;
}

const ROUTES = { home, mock: mockSetup, wrong: wrongbook, notes, stats, settings };

// ---- boot ----
async function boot() {
  document.querySelectorAll('nav button').forEach((b) => (b.onclick = () => ROUTES[b.dataset.v]()));
  // 「意見回饋」連結自動帶入裝置/瀏覽器(GitHub issue form 以 &env= 預填同名欄位)
  const fbLink = document.getElementById('fb-link');
  if (fbLink) fbLink.href += `&env=${encodeURIComponent(deviceLabel())}`;
  if (isStandalone() || installBarOff()) { const b = document.getElementById('installbar'); if (b) b.hidden = true; }
  const ib = document.getElementById('install-btn');
  if (ib) ib.onclick = async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    await deferredInstall.userChoice.catch(() => {});
    dismissInstallBar();
  };
  const ix = document.getElementById('install-x');
  if (ix) ix.onclick = dismissInstallBar;
  try {
    DATA = await (await fetch('questions.json')).json();
  } catch {
    view.innerHTML = `<section class="card"><p class="bad">載入 questions.json 失敗。請用本機伺服器開啟（例如 <code>python3 -m http.server</code>）。</p></section>`;
    return;
  }
  try { CONCEPTS = ((await (await fetch('concepts.json')).json()).cards) || []; } catch { CONCEPTS = []; }
  try { EXAMINFO = await (await fetch('exam-dates.json')).json(); } catch { EXAMINFO = null; }
  if (DATA.meta?.title) $('#title').textContent = DATA.meta.title;
  if (DATA.meta?.note) { const n = $('#banner'); n.textContent = DATA.meta.note; n.hidden = false; }
  localStorage.setItem(STORE_KEY, JSON.stringify(store)); // 落地可能新生成的 syncCode(不動 updatedAt)
  await ensureFreshCode(); // 全新自動碼先查重(要在 pull 之前,否則撞碼會拉到陌生人的進度)
  if (SYNC_URL) await pullSync(); // 開啟先拉雲端，單人多裝置就不會互蓋
  document.addEventListener('visibilitychange', () => { if (document.hidden) pushSync({ keepalive: true }); }); // checkpoint:切走/關頁前 flush
  home();
}
boot();
