// ================================================================
//  visitors/visitors.js — хто заходив на сайт
//  Firestore: visitor_logs — один документ на пристрій (id = "d_" + ID пристрою;
//  старі записи до переходу на ID — id = IP). Пише головна сторінка (app.js):
//  { ip, country, city, device, os, browser, browserVer, screen, referrer,
//    isAdmin, userAgent, firstVisit, lastVisit, timestamp, visitCount }
// ================================================================

import { firebaseConfig } from "../firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import {
  collection, onSnapshot, query, orderBy, limit,
  initializeFirestore, persistentLocalCache,
  getDocs, writeBatch,
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import {
  getAuth, initializeAuth, onAuthStateChanged,
  browserLocalPersistence, indexedDBLocalPersistence, browserSessionPersistence,
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";

// Власник — акаунт з ADMIN_UID (firebase-config.js); інший акаунт проєкту бачить те саме, що гість.
// Через простір імен: старий firebase-config.js без ADMIN_UID не ламає сторінку.
import * as _cfgNs from "../firebase-config.js";
const _ADMIN_UID = String(_cfgNs.ADMIN_UID || "");
const _isOwner = (u) => !!u && (!_ADMIN_UID || u.uid === _ADMIN_UID);

// УВАГА: visitor_logs може записати будь-хто з інтернету (ключ API публічний).
// Тому КОЖНЕ поле запису — недовірений текст: у HTML лише через esc(),
// числа — лише через num(). Інакше чужий скрипт виконається в сесії власника.

const app = initializeApp(firebaseConfig);
let db;
try {
  db = initializeFirestore(app, { localCache: persistentLocalCache() });
} catch (e) {
  db = initializeFirestore(app, {});
}
// Сесія входу — у localStorage, як на головній (див. app.js): інакше модуль
// переносив її в IndexedDB, а той браузер іноді чистить — і вхід зникав
let auth;
try {
  auth = initializeAuth(app, {
    persistence: [browserLocalPersistence, indexedDBLocalPersistence, browserSessionPersistence],
  });
} catch (e) {
  auth = getAuth(app);
}

const $ = (id) => document.getElementById(id);

// ================================================================
//  ТЕМА — ключ «workoutTheme» спільний з усіма сторінками
// ================================================================
const themeBtn = $("themeToggle");
const THEME_ICON = {
  sun: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/></svg>',
  moon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.6A8 8 0 1 1 9.4 4a6.4 6.4 0 0 0 10.6 10.6z"/></svg>',
};
function _applyTheme(theme) {
  const dark = theme !== "light";
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  themeBtn.innerHTML = dark ? THEME_ICON.sun : THEME_ICON.moon;
  themeBtn.setAttribute("aria-label", dark ? "Світла тема" : "Темна тема");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#000000" : "#ffffff");
}
_applyTheme(localStorage.getItem("workoutTheme") === "light" ? "light" : "dark");
themeBtn.addEventListener("click", () => {
  const next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
  localStorage.setItem("workoutTheme", next);
  _applyTheme(next);
});

// ================================================================
//  ХЕЛПЕРИ
// ================================================================
// Текст із бази → безпечний для innerHTML
function esc(s) {
  if (s === undefined || s === null || s === "") return "";
  return String(s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
// Число з бази: будь-що інше → 0
function num(x) {
  if (x && typeof x.toMillis === "function") return x.toMillis(); // Firestore Timestamp
  const n = typeof x === "number" ? x : Number(x);
  return Number.isFinite(n) ? n : 0;
}
// Рядок із бази: лише текст, без зайвих пробілів, не довше max
function str(x, max) {
  if (x === undefined || x === null) return "";
  if (typeof x !== "string" && typeof x !== "number") return "";
  return String(x).replace(/\s+/g, " ").trim().slice(0, max || 120);
}
function _plural(n, forms) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return forms[2];
  if (b === 1) return forms[0];
  if (b > 1 && b < 5) return forms[1];
  return forms[2];
}
const F_DEVICE = ["пристрій", "пристрої", "пристроїв"];
const F_NEW = ["новий", "нових", "нових"];
const F_BACK = ["повернувся", "повернулися", "повернулися"];
const F_VISIT = ["відвідування", "відвідування", "відвідувань"];
const F_RECORD = ["запис", "записи", "записів"];
const MONTHS_GEN = ["січня", "лютого", "березня", "квітня", "травня", "червня",
  "липня", "серпня", "вересня", "жовтня", "листопада", "грудня"];
const DAY = 86400000;

const lastOf = (v) => num(v.lastVisit) || num(v.timestamp);
const firstOf = (v) => num(v.firstVisit) || num(v.timestamp);
const visitsOf = (v) => Math.max(1, Math.floor(num(v.visitCount)) || 1);
const isDeviceRecord = (v) => String(v.id || "").startsWith("d_");

function _midnight(ts) { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }
function _hm(ts) {
  const d = new Date(ts);
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}
// «16 грудня» (рік — лише не поточний)
function _dayMonth(ts) {
  const d = new Date(ts);
  return d.getDate() + " " + MONTHS_GEN[d.getMonth()] + (d.getFullYear() !== new Date().getFullYear() ? " " + d.getFullYear() : "");
}
function _dayName(ts) {
  const diff = Math.round((_midnight(Date.now()) - _midnight(ts)) / DAY);
  if (diff === 0) return "Сьогодні";
  if (diff === 1) return "Вчора";
  return _dayMonth(ts);
}
// «16 грудня 2026, 09:41»
function _full(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  return d.getDate() + " " + MONTHS_GEN[d.getMonth()] + " " + d.getFullYear() + ", " + _hm(ts);
}
// Звідки прийшов: лише домен («t.me»); «direct» і порожньо — напряму
function _source(ref) {
  const r = str(ref, 300);
  if (!r || r === "direct") return "";
  try {
    const u = new URL(r);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return u.hostname.replace(/^www\./, "").slice(0, 60);
  } catch (e) {
    return "";
  }
}
function _place(v) { return [str(v.city, 80), str(v.country, 80)].filter(Boolean).join(", "); }
function _browser(v) { return [str(v.browser, 30), str(v.browserVer, 10)].filter(Boolean).join(" "); }
function _system(v) { const os = str(v.os, 30); return os && os !== "Unknown" ? os : ""; }

// ================================================================
//  РЯДОК СТАНУ
// ================================================================
const _statusEl = $("status");
let _statusLock = false;
let _loaded = false;
let _loadErr = false;
function _setStatus(text, kind) {
  _statusEl.textContent = text;
  _statusEl.className = "status" + (kind ? " status-" + kind : "");
}
function _statusIdle() {
  if (_statusLock) return;
  if (_loadErr) _setStatus("Немає доступу до журналу — перевір правила Firestore для visitor_logs", "err");
  else if (navigator.onLine === false) _setStatus("Офлайн — показано збережене", "warn");
  else if (!_loaded) _setStatus("Завантаження журналу…", "");
  else _setStatus("Синхронізовано", "ok");
}
window.addEventListener("online", () => { if (_started) _statusIdle(); });
window.addEventListener("offline", () => { if (_started) _statusIdle(); });

// ================================================================
//  СТАН
// ================================================================
let _started = false;
let _all = [];
let _period = "week";        // за замовчуванням — останні 7 днів
let _limit = 100;            // скільки рядків показано
const PERIOD_LABEL = { today: "Сьогодні", week: "За 7 днів", month: "За 30 днів", all: "За весь час" };

function _periodStart(p) {
  const today = _midnight(Date.now());
  if (p === "today") return today;
  if (p === "week") return today - 6 * DAY;     // сьогодні й шість днів перед ним
  if (p === "month") return today - 29 * DAY;
  return 0;
}

// ================================================================
//  ДОСТУП
// ================================================================
onAuthStateChanged(auth, (user) => {
  if (!_isOwner(user)) {
    _closeAll();
    $("visContent").hidden = true;
    $("vis404").hidden = false;
    _statusEl.hidden = true;
    themeBtn.hidden = true;
    return;
  }
  $("vis404").hidden = true;
  _statusEl.hidden = false;
  themeBtn.hidden = false;
  $("visContent").hidden = false;
  if (_started) return;
  _started = true;
  _bindUi();
  _statusIdle();
  _render();
  _listen();
});

function _bindUi() {
  $("visPeriods").addEventListener("click", (e) => {
    const b = e.target.closest("[data-p]");
    if (!b || b.dataset.p === _period) return;
    _period = b.dataset.p;
    _limit = 100;
    _render();
  });
  $("visList").addEventListener("click", (e) => {
    const row = e.target.closest(".row[data-id]");
    if (row) { _openDetail(row.dataset.id); return; }
    if (e.target.closest('[data-act="more"]')) { _limit += 100; _render(); }
  });
  $("visClearAll").addEventListener("click", _clearAll);
  $("visScrim").addEventListener("click", () => _closeTop());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && _sheets.length) { e.preventDefault(); _closeTop(); }
  });
  window.addEventListener("popstate", _onPop);
}

let _unsub = null;
function _listen() {
  if (_unsub) return;
  const q = query(collection(db, "visitor_logs"), orderBy("timestamp", "desc"), limit(500));
  _unsub = onSnapshot(q, (snap) => {
    _all = snap.docs.map((d) => Object.assign({}, d.data(), { id: d.id }));
    _loaded = true;
    _loadErr = false;
    _render();
    _refreshSheets();
    _statusIdle();
  }, (err) => {
    console.error("Visitor snapshot:", err);
    _loaded = true;
    _loadErr = true;
    _render();
    _statusIdle();
  });
}

// ================================================================
//  РЕНДЕР
// ================================================================
function _render() {
  document.querySelectorAll("#visPeriods [data-p]").forEach((b) => {
    const on = b.dataset.p === _period;
    b.classList.toggle("active", on);
    if (on) b.setAttribute("aria-pressed", "true");
    else b.removeAttribute("aria-pressed");
  });
  const hero = $("visHero");
  const list = $("visList");
  const clearBtn = $("visClearAll");

  if (!_loaded) {
    hero.innerHTML = "";
    list.innerHTML = '<div class="empty">Завантаження…</div>';
    clearBtn.hidden = true;
    return;
  }
  if (_loadErr) {
    hero.innerHTML = "";
    list.innerHTML = '<div class="empty">Немає доступу до журналу. Перевір правила Firestore для visitor_logs.</div>';
    clearBtn.hidden = true;
    return;
  }

  const start = _periodStart(_period);
  const items = _all.filter((v) => lastOf(v) >= start).sort((a, b) => lastOf(b) - lastOf(a));
  const fresh = items.filter((v) => firstOf(v) >= start).length;

  let sub = "";
  if (items.length && _period === "all") {
    const visits = _all.reduce((s, v) => s + visitsOf(v), 0);
    sub = visits + " " + _plural(visits, F_VISIT) + " усього";
  } else if (items.length) {
    const back = items.length - fresh;
    sub = fresh + " " + _plural(fresh, F_NEW) + " · " + back + " " + _plural(back, F_BACK);
  }
  hero.innerHTML = '<div class="hero-label">' + PERIOD_LABEL[_period] + "</div>" +
    '<div class="hero-value">' + items.length + ' <span class="hero-unit">' + _plural(items.length, F_DEVICE) + "</span></div>" +
    (sub ? '<div class="hero-sub">' + sub + "</div>" : "");

  clearBtn.hidden = !(_period === "all" && _all.length);

  if (!items.length) {
    list.innerHTML = _all.length
      ? '<div class="empty">За цей період нікого не було.</div>'
      : '<div class="empty">Журнал порожній. Тут зʼявляться гості сайту — твої власні візити не рахуються.</div>';
    return;
  }

  // Цілими днями, доки не набереться _limit рядків
  let html = "";
  let shown = 0;
  let curDay = -1;
  let dayHtml = "";
  let dayCount = 0;
  let dayLabel = "";
  const flush = () => {
    if (curDay === -1) return;
    html += '<section class="day"><div class="day-head"><span class="day-name">' + esc(dayLabel) + '</span><span class="day-count">' + dayCount +
      '</span></div><div class="rows">' + dayHtml + "</div></section>";
  };
  let truncated = false;
  for (const v of items) {
    const day = _midnight(lastOf(v));
    if (day !== curDay) {
      if (shown >= _limit) { truncated = true; break; }
      flush();
      curDay = day;
      dayLabel = _dayName(lastOf(v));
      dayHtml = "";
      dayCount = 0;
    }
    dayHtml += _rowHtml(v);
    dayCount++;
    shown++;
  }
  flush();
  if (truncated) html += '<button type="button" class="btn btn-secondary btn-block more-btn" data-act="more">Показати ще</button>';
  list.innerHTML = html;
}

function _rowHtml(v) {
  const place = _place(v);
  const src = _source(v.referrer);
  const sub = [_system(v), _browser(v), src ? "з " + src : "", isDeviceRecord(v) ? "" : "старий запис"].filter(Boolean).join(" · ");
  const n = visitsOf(v);
  const right = n === 1 ? '<span class="row-right new">новий</span>' : '<span class="row-right">×' + n + "</span>";
  return '<button type="button" class="row" data-id="' + esc(v.id) + '">' +
    '<span class="row-time">' + _hm(lastOf(v)) + "</span>" +
    '<span class="row-main"><span class="row-title' + (place ? "" : " muted") + '">' + esc(place || "Місце невідоме") + "</span>" +
      (sub ? '<span class="row-sub">' + esc(sub) + "</span>" : "") + "</span>" +
    right + "</button>";
}

// ================================================================
//  НИЖНІ ПАНЕЛІ — «Назад» на телефоні закриває панель, а не сторінку
// ================================================================
const _sheets = [];
let _histArmed = false;
let _ignorePop = 0;
const _top = () => _sheets[_sheets.length - 1] || null;
const _closeBtn = '<button type="button" class="icon-btn" data-close aria-label="Закрити"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>';

function _openSheet(opts = {}) {
  const el = document.createElement("div");
  el.className = "sheet" + (opts.tall ? " tall" : "");
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  el.tabIndex = -1;
  $("visSheets").appendChild(el);
  const rec = Object.assign({ el, mode: "view" }, opts);
  _sheets.push(rec);
  const z = 50 + _sheets.length * 2;
  el.style.zIndex = String(z);
  const scrim = $("visScrim");
  scrim.style.zIndex = String(z - 1);
  scrim.classList.add("show");
  document.body.classList.add("no-scroll");
  el.addEventListener("click", (e) => {
    if (e.target.closest("[data-close]")) { if (_top() === rec) _closeTop(); return; }
    if (rec.onClick) rec.onClick(e);
  });
  el.focus({ preventScroll: true });
  el.getBoundingClientRect();
  requestAnimationFrame(() => el.classList.add("open"));
  if (!_histArmed) {
    try { history.pushState({ visSheet: 1 }, ""); _histArmed = true; } catch (e) { _histArmed = false; }
  }
  return rec;
}
function _setSheet(rec, html) {
  rec.el.innerHTML = '<div class="sheet-handle"></div>' + html;
}
function _closeTop(fromPop) {
  const rec = _sheets.pop();
  if (!rec) return false;
  rec.el.classList.remove("open");
  setTimeout(() => rec.el.remove(), 240);
  if (rec.onClose) rec.onClose();
  const top = _top();
  const scrim = $("visScrim");
  if (top) {
    scrim.style.zIndex = String(parseInt(top.el.style.zIndex, 10) - 1);
    top.el.focus({ preventScroll: true });
  } else {
    scrim.classList.remove("show");
    document.body.classList.remove("no-scroll");
    if (fromPop === true) _histArmed = false;
    else if (_histArmed) {
      _histArmed = false;
      _ignorePop++;
      try { history.back(); } catch (e) { _ignorePop--; }
    }
  }
  return true;
}
function _closeAll() { while (_sheets.length) _closeTop(); }
function _onPop() {
  if (_ignorePop > 0) { _ignorePop--; return; }
  if (!_sheets.length) { _histArmed = false; return; }
  _closeTop(true);
  if (_sheets.length) {
    try { history.pushState({ visSheet: 1 }, ""); _histArmed = true; } catch (e) { _histArmed = false; }
  }
}
function _refreshSheets() {
  _sheets.slice().forEach((rec) => { if (rec.mode === "view" && rec.render) rec.render(); });
}

// ================================================================
//  КАРТКА ВІДВІДУВАЧА
// ================================================================
function _openDetail(id) {
  if (!_all.some((v) => v.id === id)) return;
  const rec = _openSheet({ tall: true });
  rec.render = () => {
    const v = _all.find((x) => x.id === id);
    if (!v) { if (_top() === rec) _closeTop(); return; }   // журнал очистили
    const place = _place(v);
    const device = str(v.device, 20);
    const sub = [_system(v), _browser(v), device === "Mobile" ? "телефон" : device === "Desktop" ? "компʼютер" : ""].filter(Boolean).join(" · ");
    const ip = str(v.ip, 64);
    const screen = str(v.screen, 20).replace("x", " × ");
    const src = _source(v.referrer);
    const ua = str(v.userAgent, 300);
    const row = (dt, dd) => "<div><dt>" + dt + "</dt><dd>" + dd + "</dd></div>";
    _setSheet(rec,
      '<div class="sheet-head"><span class="sheet-title">' + esc(place || "Місце невідоме") + "</span>" + _closeBtn + "</div>" +
      (sub ? '<div class="sheet-sub">' + esc(sub) + "</div>" : "") +
      '<div class="sheet-body"><dl class="meta">' +
        row("Останній візит", esc(_full(lastOf(v)))) +
        row("Перший візит", esc(_full(firstOf(v)))) +
        row("Візитів", String(visitsOf(v))) +
        row("Звідки прийшов", src ? esc(src) : "Напряму") +
        row("IP", ip && ip !== "unknown" ? '<span class="selectable">' + esc(ip) + "</span>" : "Невідома") +
        (screen ? row("Екран", esc(screen)) : "") +
        row("ID пристрою", isDeviceRecord(v) ? esc(String(v.id).slice(2, 8)) : "Старий запис — за IP") +
        (v.isAdmin === true ? row("Позначка", "Власник (старий запис)") : "") +
      "</dl>" +
      (ua ? '<div class="ua selectable"><b>Браузер повністю</b>' + esc(ua) + "</div>" : "") +
      "</div>");
  };
  rec.render();
}

// ================================================================
//  ОЧИСТИТИ ЖУРНАЛ
// ================================================================
function _confirm(title, msg, okLabel) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const rec = _openSheet();
    rec.onClose = () => finish(false);
    _setSheet(rec,
      '<div class="sheet-head"><span class="sheet-title">' + esc(title) + "</span>" + _closeBtn + "</div>" +
      '<div class="sheet-body"><div class="sheet-msg">' + esc(msg) + "</div>" +
        '<div class="choice">' +
          '<button type="button" class="btn btn-danger btn-block" data-k="ok">' + esc(okLabel) + "</button>" +
          '<button type="button" class="btn btn-ghost btn-block" data-k="cancel">Скасувати</button>' +
        "</div></div>");
    rec.onClick = (e) => {
      const b = e.target.closest("[data-k]");
      if (!b) return;
      finish(b.dataset.k === "ok");
      if (_top() === rec) _closeTop();
    };
  });
}

async function _clearAll() {
  if (!_all.length) return;
  const ok = await _confirm("Очистити журнал?",
    "Буде видалено всі записи про відвідувачів (" + _all.length + "). Цю дію не скасувати.", "Видалити все");
  if (!ok) return;
  const btn = $("visClearAll");
  btn.disabled = true;
  _statusLock = true;
  _setStatus("Видалення…", "");
  try {
    // Батчами по 400 (ліміт Firestore — 500 операцій на батч)
    const snap = await getDocs(collection(db, "visitor_logs"));
    const docs = snap.docs;
    let deleted = 0;
    for (let i = 0; i < docs.length; i += 400) {
      const batch = writeBatch(db);
      const chunk = docs.slice(i, i + 400);
      chunk.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      deleted += chunk.length;
      _setStatus("Видалено " + deleted + " з " + docs.length, "");
    }
    try { sessionStorage.removeItem("visitorLogged_" + new Date().toDateString()); } catch (e) { /* noop */ }
    _toast("Журнал очищено: " + deleted + " " + _plural(deleted, F_RECORD));
  } catch (e) {
    console.error("Clear failed:", e);
    _toast(e && e.code === "permission-denied" ? "Доступ заборонено — перевір правила Firestore" : "Помилка: " + (e && e.message ? e.message : e), "err");
  } finally {
    btn.disabled = false;
    _statusLock = false;
    _statusIdle();
  }
}

// ================================================================
//  ТОСТ
// ================================================================
let _toastEl = null;
let _toastTimer = 0;
function _toast(msg, kind) {
  if (!_toastEl) {
    _toastEl = document.createElement("div");
    _toastEl.className = "toast";
    _toastEl.setAttribute("role", "status");
    document.body.appendChild(_toastEl);
  }
  _toastEl.textContent = msg;
  _toastEl.classList.toggle("err", kind === "err");
  _toastEl.classList.remove("show");
  void _toastEl.offsetWidth;
  _toastEl.classList.add("show");
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => _toastEl.classList.remove("show"), kind === "err" ? 3400 : 2400);
}
