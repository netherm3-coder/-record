// ================================================================
//  cans/cans.js — Колекція банок енергетиків
//
//  Firestore:
//    cans       { status: "have" | "want" | "tasted",
//                 brand, name, volume, series, edition, country, year, barcode,
//                 condition, qty, acquiredDate, place, price, giftFrom,
//                 rating, caffeine, sugar, priority, whereToFind, note,
//                 hasPhoto, fromWish, userId, addedBy, createdAt, updatedAt }
//    can_photos { kind: "t" | "f", canId, data (JPEG dataURL), userId, updatedAt }
//               userId — власник колекції (ADMIN_UID), addedBy — акаунт, що вніс банку
//               id = <canId>_t — мініатюра (~10 КБ) для сітки
//               id = <canId>_f — фото (~100 КБ), вантажиться лише в картці
//
//  Фото стискаються на телефоні й лежать у Firestore:
//  Firebase Storage тепер вимагає тарифу Blaze.
// ================================================================

import { firebaseConfig } from "../firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import {
  collection, doc, getDoc, getDocs, onSnapshot, query, where,
  writeBatch, updateDoc, increment,
  initializeFirestore, persistentLocalCache,
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import {
  getAuth, initializeAuth, onAuthStateChanged,
  browserLocalPersistence, indexedDBLocalPersistence, browserSessionPersistence,
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";

// Власник — акаунт з ADMIN_UID (firebase-config.js).
// Помічники — CANS_EDITORS { UID: "Ім'я" }: їм відкрито лише Банки. Вони вносять банки
// у колекцію власника і змінюють будь-які, а видаляють лише додані ними; резервної копії не бачать.
// Будь-який інший акаунт проєкту бачить те саме, що гість (404).
// Справжній захист — правила Firestore (там ті самі UID); тут лише інтерфейс.
// Через простір імен: старий firebase-config.js без ADMIN_UID чи CANS_EDITORS не ламає сторінку.
import * as _cfgNs from "../firebase-config.js";
const _ADMIN_UID = String(_cfgNs.ADMIN_UID || "");
const _isOwner = (u) => !!u && (!_ADMIN_UID || u.uid === _ADMIN_UID);
const _EDITORS = (() => {
  const e = _cfgNs.CANS_EDITORS;
  if (Array.isArray(e)) return Object.fromEntries(e.map((uid) => [String(uid), ""]));
  return e && typeof e === "object" ? Object.assign({}, e) : {};
})();
const _isEditor = (u) => !!u && !!_ADMIN_UID && !_isOwner(u) && Object.prototype.hasOwnProperty.call(_EDITORS, u.uid);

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
//  ДОВІДНИКИ — лише підписи полів. Жодних готових банок:
//  підказки у формі беруться тільки з твоєї власної колекції.
// ================================================================
const STATUS_LABEL = { have: "В колекції", want: "Хочу", tasted: "Куштував" };
const EDITION_LABEL = { regular: "Звичайна", limited: "Лімітка", collab: "Колаб", seasonal: "Сезонна", regional: "Регіональна" };
const EDITION_BADGE = { limited: "Лімітка", collab: "Колаб", seasonal: "Сезон", regional: "Регіон" };
const CONDITION_LABEL = { full: "Повна", empty: "Порожня", bottom: "Відкрита знизу", damaged: "Пошкоджена" };
const SUGAR_LABEL = { sugar: "З цукром", zero: "Без цукру" };
const PRIO_LABEL = { 1: "Дуже хочу", 2: "Хочу", 3: "Колись" };
const STD_VOLUMES = [250, 330, 355, 473, 500];
const MONTHS = ["січ", "лют", "бер", "кві", "тра", "чер", "лип", "сер", "вер", "жов", "лис", "гру"];
const MONTHS_FULL = ["Січень", "Лютий", "Березень", "Квітень", "Травень", "Червень",
  "Липень", "Серпень", "Вересень", "Жовтень", "Листопад", "Грудень"];
const MONTHS_GEN = ["січня", "лютого", "березня", "квітня", "травня", "червня",
  "липня", "серпня", "вересня", "жовтня", "листопада", "грудня"];

// Назва країни -> ISO-код (для прапорця). Можна вписати й сам код: PL, DE…
const COUNTRIES = {
  "Україна": "UA", "Польща": "PL", "Німеччина": "DE", "Угорщина": "HU", "Чехія": "CZ",
  "Словаччина": "SK", "Австрія": "AT", "Нідерланди": "NL", "Бельгія": "BE", "Франція": "FR",
  "Італія": "IT", "Іспанія": "ES", "Португалія": "PT", "Велика Британія": "GB", "Ірландія": "IE",
  "США": "US", "Канада": "CA", "Румунія": "RO", "Молдова": "MD", "Болгарія": "BG",
  "Хорватія": "HR", "Сербія": "RS", "Словенія": "SI", "Литва": "LT", "Латвія": "LV",
  "Естонія": "EE", "Фінляндія": "FI", "Швеція": "SE", "Норвегія": "NO", "Данія": "DK",
  "Греція": "GR", "Туреччина": "TR", "Грузія": "GE", "Казахстан": "KZ", "Японія": "JP",
  "Китай": "CN", "Південна Корея": "KR", "ОАЕ": "AE", "Ізраїль": "IL", "Швейцарія": "CH",
  "Австралія": "AU", "Чорногорія": "ME", "Боснія і Герцеговина": "BA", "Албанія": "AL",
  "Північна Македонія": "MK", "Кіпр": "CY", "Мальта": "MT", "Люксембург": "LU",
};

const ICONS = {
  can: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5.5c0-1 2.2-1.8 5-1.8s5 .8 5 1.8v13c0 1-2.2 1.8-5 1.8s-5-.8-5-1.8z"/><path d="M7 5.5c0 1 2.2 1.8 5 1.8s5-.8 5-1.8M7 9h10M7 15h10"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  check: '<svg class="opt-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  scan: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7.5 8v8M10.5 8v8M14 8v8M16.5 8v8"/></svg>',
};
const _closeBtn = '<button type="button" class="icon-btn" data-close aria-label="Закрити">' + ICONS.close + "</button>";

// ================================================================
//  ХЕЛПЕРИ
// ================================================================
function _norm(s) { return String(s == null ? "" : s).trim().toLowerCase().replace(/\s+/g, " "); }
function _esc(s) {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function _todayLocal() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function _fmtDate(iso) {
  const p = String(iso || "").split("-");
  return p.length === 3 ? p[2] + "." + p[1] + "." + p[0] : String(iso || "");
}
// «6 жовтня 2026»
function _dateLong(iso) {
  const p = String(iso || "").split("-").map(Number);
  if (p.length !== 3 || !p[0] || !p[1] || !p[2]) return String(iso || "");
  return p[2] + " " + MONTHS_GEN[p[1] - 1] + " " + p[0];
}
function _num(n) { return (Math.round(n * 100) / 100).toLocaleString("uk-UA"); }
function _money(n) {
  const v = Math.round((parseFloat(n) || 0) * 100) / 100;
  const s = v % 1
    ? v.toLocaleString("uk-UA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : v.toLocaleString("uk-UA");
  return s + " ₴";
}
// 1 банка, 2 банки, 5 банок
function _plural(n, forms) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return forms[2];
  if (b === 1) return forms[0];
  if (b > 1 && b < 5) return forms[1];
  return forms[2];
}
const F_CAN = ["банка", "банки", "банок"];
const F_DUP = ["дубль", "дублі", "дублів"];
const F_RATE = ["оцінка", "оцінки", "оцінок"];
function _countryCode(name) {
  const n = String(name || "").trim();
  if (/^[A-Za-z]{2}$/.test(n)) return n.toUpperCase();
  const key = Object.keys(COUNTRIES).find((k) => k.toLowerCase() === n.toLowerCase());
  return key ? COUNTRIES[key] : "";
}
function _flag(name) {
  const cc = _countryCode(name);
  if (!cc) return "";
  return String.fromCodePoint(...[...cc].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}
function _qty(c) { return Math.max(1, parseInt(c.qty) || 1); }
function _vol(c) { return parseInt(c.volume) || 0; }
function _title(c) { return ((c.brand || "") + " " + (c.name || "")).trim(); }
function _dateOf(c) {
  if (c.acquiredDate) return c.acquiredDate;
  if (c.createdAt) {
    const d = new Date(c.createdAt);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }
  return "";
}
function _isSpecial(c) { return !!EDITION_BADGE[c.edition]; }

// Штрихкоди. UPC-A (США, 12 цифр) — це той самий EAN-13 з нулем попереду,
// тож порівнюємо за «ключем»: 012345678905 і 0012345678905 — одна банка.
function _bcDigits(s) { return String(s == null ? "" : s).replace(/\D+/g, ""); }
function _bcKey(s) {
  const d = _bcDigits(s);
  return d.length === 12 ? "0" + d : d;
}
// Контрольна цифра EAN-8 / UPC-A / EAN-13: ваги 3,1,3,1… від правого краю
function _bcValid(code) {
  const d = _bcDigits(code);
  if (d.length !== 8 && d.length !== 12 && d.length !== 13) return false;
  let sum = 0;
  for (let i = 0; i < d.length - 1; i++) sum += (+d[i]) * ((d.length - 1 - i) % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === +d[d.length - 1];
}
function _sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function _download(filename, blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}

// ================================================================
//  СТАН
// ================================================================
let _uid = null;           // хто увійшов
let _ownerUid = null;      // чия колекція (власник — і для помічника)
let _editor = false;       // увійшов помічник
let _authUid;              // перший стан входу; зміна акаунта — перезавантаження сторінки
let _cans = [];
let _loaded = false;
let _loadErr = false;
let _pending = false;      // є зміни, які ще не дійшли до хмари
let _thumbs = {};          // canId -> dataURL мініатюри
const _fullCache = {};     // canId -> dataURL повного фото
let _tab = "have";
const _f = {
  sub: "have",
  brand: "",
  q: "",
  sort: localStorage.getItem("cnSort") || "new",
  trade: false,
  wantBrand: "",
};
let _form = null;          // відкрита форма: { rec, mode, id, status, volume, rating, prio, photo, photoRemoved, hasPhoto, photoBusy, saving }
let _inited = false;
let _statsDirty = true;
let _monthSel = -1;
let _unsubCans = null;
let _unsubThumbs = null;

// ================================================================
//  РЯДОК СТАНУ під шапкою
// ================================================================
const _statusEl = $("status");
let _statusLock = false;   // поки йде відновлення з копії — показуємо прогрес
function _setStatus(text, kind) {
  _statusEl.textContent = text;
  _statusEl.className = "status" + (kind ? " status-" + kind : "");
}
function _statusIdle() {
  if (_statusLock) return;
  if (_loadErr) _setStatus("Немає доступу до колекції — перевір правила Firestore", "err");
  else if (navigator.onLine === false) _setStatus("Офлайн — синхронізується, коли буде мережа", "warn");
  else if (!_loaded) _setStatus("Завантаження колекції…", "");
  else if (_pending) _setStatus("Синхронізація…", "");
  else _setStatus("Синхронізовано", "ok");
}
window.addEventListener("online", () => { if (_inited) _statusIdle(); });
window.addEventListener("offline", () => { if (_inited) _statusIdle(); });

// ================================================================
//  ДОСТУП
// ================================================================
onAuthStateChanged(auth, (user) => {
  // Інший акаунт у цій самій вкладці (вийшов або увійшов деінде) — починаємо з нуля:
  // інакше лишилися б права й підписка попереднього
  const uid = user ? user.uid : null;
  if (_authUid !== undefined && _authUid !== uid) { location.reload(); return; }
  _authUid = uid;
  const owner = _isOwner(user);
  if (!owner && !_isEditor(user)) {
    _closeAll();
    $("cnContent").hidden = true;
    $("cnFoot").hidden = true;
    $("cn404").hidden = false;
    _statusEl.hidden = true;
    themeBtn.hidden = true;
    return;
  }
  _uid = user.uid;
  _editor = !owner;
  _ownerUid = _ADMIN_UID || user.uid;
  $("cn404").hidden = true;
  _statusEl.hidden = false;
  themeBtn.hidden = false;
  $("cnContent").hidden = false;
  if (!_inited) {
    _inited = true;
    _initUI();
  }
  _syncFoot();
  _statusIdle();
  _listen();
});

// ================================================================
//  FIRESTORE
// ================================================================
function _listen() {
  if (_unsubCans) return;

  _unsubCans = onSnapshot(collection(db, "cans"), { includeMetadataChanges: true }, (snap) => {
    _pending = !!(snap.metadata && snap.metadata.hasPendingWrites);
    _cans = snap.docs
      .map((d) => Object.assign({ id: d.id }, d.data()))
      .filter((c) => !c.userId || c.userId === _ownerUid);
    _loaded = true;
    _loadErr = false;
    _statsDirty = true;
    _renderAll();
    _statusIdle();
  }, (err) => {
    console.error("cans:", err);
    _loaded = true;
    _loadErr = true;
    $("cnGrid").innerHTML = '<div class="empty">Немає доступу до колекції. Додай у правила Firestore доступ до cans і can_photos.</div>';
    _statusIdle();
  });

  _unsubThumbs = onSnapshot(query(collection(db, "can_photos"), where("kind", "==", "t")), (snap) => {
    const map = {};
    snap.docs.forEach((d) => {
      const x = d.data();
      if (x && x.canId && x.data) map[x.canId] = x.data;
    });
    _thumbs = map;
    _renderHave();
    _renderWant();
    _refreshSheets();
  }, (err) => console.warn("can_photos:", err));
}

// Запис батчу: не чекаємо сервер довше 2,5 с — офлайн запис уже лежить у кеші
// й піде в хмару, коли з'явиться мережа. Повертає "ok" або "slow".
const SLOW_NOTE = " · офлайн, синхронізується пізніше";
async function _commit(batch) {
  const p = batch.commit();
  const res = await Promise.race([
    p.then(() => "ok"),
    _sleep(2500).then(() => "slow"),
  ]);
  if (res === "slow") p.catch((err) => _toastErr(err));
  return res;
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
  _toastTimer = setTimeout(() => _toastEl.classList.remove("show"), kind === "err" ? 3800 : 2400);
}
function _toastErr(err) {
  console.error(err);
  if (err && err.code === "permission-denied") {
    _toast("Доступ заборонено — перевір правила Firestore для cans і can_photos", "err");
  } else {
    _toast("Помилка: " + (err && err.message ? err.message : err), "err");
  }
}

// ================================================================
//  ШАРИ: нижні панелі, сканер і фото на весь екран — один стек.
//  «Назад» на телефоні закриває верхній шар, а не сторінку.
// ================================================================
const _layers = [];        // [{ el, kind: "sheet" | "full", mode, render?, onClick?, onClose? }]
let _histArmed = false;
let _ignorePop = 0;
const _top = () => _layers[_layers.length - 1] || null;

function _pushLayer(rec) {
  _layers.push(rec);
  rec.el.style.zIndex = String(50 + _layers.length * 2);
  _syncScrim();
  document.body.classList.add("no-scroll");
  if (!_histArmed) {
    try { history.pushState({ cnLayer: 1 }, ""); _histArmed = true; } catch (e) { _histArmed = false; }
  }
}

function _openSheet(opts = {}) {
  const el = document.createElement("div");
  el.className = "sheet" + (opts.tall ? " tall" : "");
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  el.tabIndex = -1;
  $("cnSheets").appendChild(el);
  const rec = Object.assign({ el, kind: "sheet", mode: "view" }, opts);
  _pushLayer(rec);
  el.addEventListener("click", (e) => {
    if (e.target.closest("[data-close]")) { _closeLayer(rec); return; }
    if (rec.onClick) rec.onClick(e);
  });
  el.focus({ preventScroll: true });
  el.getBoundingClientRect();     // щоб перехід спрацював
  requestAnimationFrame(() => el.classList.add("open"));
  return rec;
}

function _openFull(el, opts = {}) {
  const rec = Object.assign({ el, kind: "full" }, opts);
  _pushLayer(rec);
  el.classList.add("visible");
  el.setAttribute("aria-hidden", "false");
  return rec;
}

function _setSheet(rec, html) {
  rec.el.innerHTML = '<div class="sheet-handle"></div>' + html;
  const body = rec.el.querySelector(".sheet-body");
  if (body) body.scrollTop = 0;
}

// Затемнення — під найвищою нижньою панеллю
function _syncScrim() {
  const scrim = $("cnScrim");
  const sheet = _layers.slice().reverse().find((r) => r.kind === "sheet");
  if (sheet) {
    scrim.style.zIndex = String(parseInt(sheet.el.style.zIndex, 10) - 1);
    scrim.classList.add("show");
  } else {
    scrim.classList.remove("show");
  }
}

// false — відкритих шарів немає
function _closeTop(fromPop) {
  const rec = _layers.pop();
  if (!rec) return false;
  if (rec.kind === "sheet") {
    rec.el.classList.remove("open");
    setTimeout(() => rec.el.remove(), 240);
  } else {
    rec.el.classList.remove("visible");
    rec.el.setAttribute("aria-hidden", "true");
  }
  if (rec.onClose) rec.onClose();
  _syncScrim();
  const top = _top();
  if (top) {
    top.el.focus({ preventScroll: true });
  } else {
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
function _closeLayer(rec) { if (rec && _top() === rec) _closeTop(); }
function _closeAll() { while (_layers.length) _closeTop(); }

function _onPop() {
  if (_ignorePop > 0) { _ignorePop--; return; }
  if (!_layers.length) { _histArmed = false; return; }
  _closeTop(true);
  if (_layers.length) {
    try { history.pushState({ cnLayer: 1 }, ""); _histArmed = true; } catch (e) { _histArmed = false; }
  }
}

// Дані змінилися — оновлюємо відкриті картки (форми не чіпаємо)
function _refreshSheets() {
  _layers.slice().forEach((rec) => { if (rec.kind === "sheet" && rec.mode === "view" && rec.render) rec.render(); });
}

// Вибір із кількох варіантів — панеллю знизу. Закрили панель — "cancel".
// options: [[ключ, підпис, "primary" | "danger" | ""], …]
function _choice(title, msg, options) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (k) => { if (!done) { done = true; resolve(k); } };
    const rec = _openSheet();
    rec.onClose = () => finish("cancel");
    _setSheet(rec,
      '<div class="sheet-head"><span class="sheet-title">' + _esc(title) + "</span>" + _closeBtn + "</div>" +
      '<div class="sheet-body">' + (msg ? '<div class="sheet-msg">' + _esc(msg) + "</div>" : "") +
      '<div class="choice">' + options.map((o, i) => {
        const cls = o[0] === "cancel" ? "btn-ghost" : (o[2] === "danger" ? "btn-danger" : (i === 0 ? "btn-primary" : "btn-secondary"));
        return '<button type="button" class="btn btn-block ' + cls + '" data-k="' + _esc(o[0]) + '">' + _esc(o[1]) + "</button>";
      }).join("") + "</div></div>");
    rec.onClick = (e) => {
      const b = e.target.closest("[data-k]");
      if (!b) return;
      finish(b.dataset.k);
      _closeLayer(rec);
    };
  });
}

// ================================================================
//  ІНІЦІАЛІЗАЦІЯ UI
// ================================================================
function _initUI() {
  document.querySelectorAll(".tabs .tab").forEach((b) => b.addEventListener("click", () => _switchTab(b.dataset.tab)));

  let searchTimer = null;
  $("cnSearch").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { _f.q = $("cnSearch").value; _renderHave(); }, 120);
  });
  $("cnSearch").addEventListener("keydown", (e) => { if (e.key === "Enter") e.target.blur(); });
  $("cnSubPills").addEventListener("click", (e) => {
    const b = e.target.closest("[data-sub]");
    if (!b || b.dataset.sub === _f.sub) return;
    _f.sub = b.dataset.sub;
    _f.brand = "";
    _renderHave();
  });
  $("cnSortBtn").addEventListener("click", _openSort);
  $("cnBrandChips").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-brand]");
    if (!chip) return;
    _f.brand = chip.dataset.brand === _f.brand ? "" : chip.dataset.brand;
    _renderHave();
  });
  $("cnWantBrandChips").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-brand]");
    if (!chip) return;
    _f.wantBrand = chip.dataset.brand === _f.wantBrand ? "" : chip.dataset.brand;
    _renderWant();
  });

  $("cnGrid").addEventListener("click", (e) => {
    const tile = e.target.closest(".tile[data-id]");
    if (tile) _openDetail(tile.dataset.id);
  });
  $("cnWantList").addEventListener("click", (e) => {
    const buy = e.target.closest("[data-buy]");
    if (buy) { _openForm({ mode: "buy", id: buy.dataset.buy }); return; }
    const item = e.target.closest("[data-open]");
    if (item) _openDetail(item.dataset.open);
  });
  $("cnCheck").addEventListener("click", (e) => {
    const add = e.target.closest("[data-add-barcode]");
    if (add) { _openForm({ mode: "new", status: "have", barcode: add.dataset.addBarcode }); return; }
    const open = e.target.closest("[data-open]");
    if (open) _openDetail(open.dataset.open);
  });
  $("cnPanelStats").addEventListener("click", _onStatsClick);

  $("cnAddBtn").addEventListener("click", () => {
    const st = _tab === "want" ? "want" : (_f.sub === "tasted" ? "tasted" : "have");
    _openForm({ mode: "new", status: st });
  });

  $("cnScrim").addEventListener("click", () => { if (_top() && _top().kind === "sheet") _closeTop(); });
  $("cnLightbox").addEventListener("click", () => { const t = _top(); if (t && t.el === $("cnLightbox")) _closeTop(); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && _layers.length) { e.preventDefault(); _closeTop(); }
  });
  window.addEventListener("popstate", _onPop);

  // Фото для форми
  $("cnFileCam").addEventListener("change", (e) => _onPhotoPicked(e.target));
  $("cnFileGal").addEventListener("change", (e) => _onPhotoPicked(e.target));
  $("cnFileImport").addEventListener("change", () => {
    const file = $("cnFileImport");
    const f = file.files && file.files[0];
    file.value = "";
    if (f) _importJSON(f);
  });

  _initScanner();
  _switchTab("have", true);
}

function _switchTab(tab, force) {
  if (tab === _tab && !force) return;
  _tab = tab;
  document.querySelectorAll(".tabs .tab").forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  });
  $("cnPanelHave").hidden = tab !== "have";
  $("cnPanelWant").hidden = tab !== "want";
  $("cnPanelStats").hidden = tab !== "stats";
  _syncFoot();
  if (!force) window.scrollTo(0, 0);
  if (tab === "stats" && _statsDirty) _renderStats();
}

// «Додати банку» — на колекції й «Хочу»; у статистиці не потрібна
function _syncFoot() {
  const show = !$("cnContent").hidden && _tab !== "stats";
  $("cnFoot").hidden = !show;
  document.body.classList.toggle("cn-has-foot", show);
}

// ================================================================
//  РЕНДЕР
// ================================================================
function _renderAll() {
  const have = _cans.filter((c) => c.status === "have").length;
  const want = _cans.filter((c) => c.status === "want").length;
  const tasted = _cans.filter((c) => c.status === "tasted").length;
  $("cnCntHave").textContent = have ? have : "";
  $("cnCntWant").textContent = want ? want : "";
  $("cnCntHave2").textContent = have ? have : "";
  $("cnCntTasted").textContent = tasted ? tasted : "";
  _renderHave();
  _renderWant();
  if (_tab === "stats") _renderStats();
  _refreshSheets();
  _rebuildDatalists();
}

function _imgHtml(c) {
  const t = _thumbs[c.id];
  if (t) return '<img src="' + t + '" alt="" decoding="async" />';
  if (c.hasPhoto) return '<span class="ph-loading"></span>';
  return '<span class="ph">' + ICONS.can + "</span>";
}

function _brandCounts(list) {
  const map = {};
  list.forEach((c) => {
    const k = _norm(c.brand);
    if (!k) return;
    if (!map[k]) map[k] = { key: k, label: String(c.brand).trim(), n: 0 };
    map[k].n++;
  });
  return Object.values(map).sort((a, b) => b.n - a.n || a.label.localeCompare(b.label, "uk"));
}

function _chipsHtml(list, active) {
  const brands = _brandCounts(list);
  if (brands.length < 2 && !active) return "";
  return '<button type="button" class="pill-sub' + (active ? "" : " active") + '" data-brand="">Усі<small>' + list.length + "</small></button>" +
    brands.map((b) =>
      '<button type="button" class="pill-sub' + (active === b.key ? " active" : "") + '" data-brand="' + _esc(b.key) + '">' +
        _esc(b.label) + "<small>" + b.n + "</small></button>").join("");
}

function _matches(c, q) {
  const bc = c.barcode ? c.barcode + " " + _bcKey(c.barcode) : "";
  const hay = _norm([c.brand, c.name, c.series, bc, c.country, c.place, c.note, c.giftFrom, EDITION_LABEL[c.edition]].join(" "));
  return q.split(" ").every((w) => hay.includes(w));
}

function _sorted(list, mode) {
  const arr = list.slice();
  const byName = (a, b) => _norm(a.brand).localeCompare(_norm(b.brand), "uk") || _norm(a.name).localeCompare(_norm(b.name), "uk") || _vol(a) - _vol(b);
  if (mode === "brand") arr.sort(byName);
  else if (mode === "rating") arr.sort((a, b) => (parseFloat(b.rating) || 0) - (parseFloat(a.rating) || 0) || (b.createdAt || 0) - (a.createdAt || 0));
  else if (mode === "volume") arr.sort((a, b) => _vol(a) - _vol(b) || byName(a, b));
  else arr.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return arr;
}

// ---------- КОЛЕКЦІЯ ----------
function _renderHave() {
  const grid = $("cnGrid");
  if (!grid) return;
  document.querySelectorAll("#cnSubPills [data-sub]").forEach((b) => b.classList.toggle("active", b.dataset.sub === _f.sub));
  if (_f.sub !== "have") _f.trade = false;
  $("cnSortBtn").classList.toggle("on", _f.trade);
  $("cnSortBtn").setAttribute("aria-label", _f.trade ? "Сортування (лише дублі)" : "Сортування");

  const base = _cans.filter((c) => c.status === _f.sub);
  if (_f.brand && !base.some((c) => _norm(c.brand) === _f.brand)) _f.brand = "";
  $("cnBrandChips").innerHTML = _chipsHtml(base, _f.brand);

  let list = base;
  if (_f.brand) list = list.filter((c) => _norm(c.brand) === _f.brand);
  if (_f.trade) list = list.filter((c) => _qty(c) > 1);
  const q = _norm(_f.q);
  if (q) list = list.filter((c) => _matches(c, q));
  list = _sorted(list, _f.sort);

  _renderCheck(q);

  if (!_loaded) { grid.innerHTML = '<div class="empty">Завантаження…</div>'; return; }
  if (_loadErr) return;
  if (!_cans.length) {
    grid.innerHTML = '<div class="empty">Колекція порожня. Натисни «Додати банку» внизу.</div>';
    return;
  }
  if (!list.length) {
    // Штрихкоду немає — це вже сказала картка перевірки вище
    if (!$("cnCheck").hidden) { grid.innerHTML = ""; return; }
    const msg = q ? "Нічого не знайдено." :
      (_f.trade ? "Дублів на обмін поки немає." :
        (_f.sub === "tasted" ? "Тут будуть енергетики, які куштував, але банку не залишив." : "У колекції поки порожньо."));
    grid.innerHTML = '<div class="empty">' + msg + "</div>";
    return;
  }

  grid.innerHTML = list.map((c) => {
    const left = c.status === "have" && _qty(c) > 1 ? '<span class="tag tag-l">×' + _qty(c) + "</span>" : "";
    let right = "";
    if (_isSpecial(c)) right = '<span class="tag tag-r">' + EDITION_BADGE[c.edition] + "</span>";
    else if (parseFloat(c.rating) > 0) right = '<span class="tag tag-r">★ ' + _num(parseFloat(c.rating)) + "</span>";
    const sub = [c.brand, _vol(c) ? _vol(c) : ""].filter(Boolean).join(" · ");
    // Прапорець — лише для імпорту: українське маркування не підсвічуємо
    const cc = _countryCode(c.country);
    const flag = cc && cc !== "UA" ? '<span class="tile-flag" title="' + _esc(c.country) + '">' + _flag(c.country) + "</span>" : "";
    return '<button type="button" class="tile" data-id="' + _esc(c.id) + '" aria-label="' + _esc(_title(c) + (_vol(c) ? ", " + _vol(c) + " мл" : "")) + '">' +
      '<span class="tile-img">' + _imgHtml(c) + left + right + flag + "</span>" +
      '<span class="tile-name">' + _esc(c.name || c.brand || "—") + "</span>" +
      '<span class="tile-sub">' + _esc(sub) + "</span>" +
    "</button>";
  }).join("");
}

// Перевірка штрихкоду в магазині: цифри в пошуку або сканер
function _renderCheck(q) {
  const box = $("cnCheck");
  const code = String(q || "").replace(/\s+/g, "");
  if (!/^\d{8,14}$/.test(code)) { box.hidden = true; box.innerHTML = ""; return; }
  const key = _bcKey(code);
  const hits = _cans.filter((c) => c.barcode && _bcKey(c.barcode) === key);
  box.hidden = false;
  const head = '<div class="check-code">Штрихкод ' + _esc(code) + "</div>";
  if (!hits.length) {
    box.innerHTML = head + '<div class="check-title">Немає в колекції</div>' +
      '<button type="button" class="btn btn-secondary btn-block" data-add-barcode="' + _esc(code) + '">Додати банку з цим штрихкодом</button>';
    return;
  }
  const have = hits.filter((c) => c.status === "have");
  const want = hits.filter((c) => c.status === "want");
  const tasted = hits.filter((c) => c.status === "tasted");
  let title, cls;
  if (have.length) { title = "Уже є в колекції"; cls = "ok"; }
  else if (want.length) { title = "Є у «Хочу» — бери"; cls = "warn"; }
  else { title = "Уже куштував"; cls = ""; }
  const row = (c, right) => '<button type="button" class="check-row" data-open="' + _esc(c.id) + '"><span>' +
    _esc(_title(c) + (_vol(c) ? " · " + _vol(c) + " мл" : "")) + "</span><span>" + right + "</span></button>";
  box.innerHTML = head + '<div class="check-title ' + cls + '">' + title + "</div>" +
    '<div class="check-rows">' +
      have.map((c) => row(c, "×" + _qty(c))).join("") +
      want.map((c) => row(c, "у «Хочу»")).join("") +
      tasted.map((c) => row(c, parseFloat(c.rating) > 0 ? "★ " + _num(parseFloat(c.rating)) : "куштував")).join("") +
    "</div>" +
    '<div class="check-note">Лімітований дизайн може мати той самий штрихкод, що й звичайна банка.</div>';
}

// Сортування й «лише дублі» — у панелі
function _openSort() {
  const rec = _openSheet();
  const SORTS = [["new", "Спочатку нові"], ["brand", "За брендом"], ["rating", "За оцінкою"], ["volume", "За обʼємом"]];
  rec.render = () => {
    _setSheet(rec,
      '<div class="sheet-head"><span class="sheet-title">Сортування</span>' + _closeBtn + "</div>" +
      '<div class="sheet-body"><div class="opts">' + SORTS.map(([k, label]) =>
        '<button type="button" class="opt' + (_f.sort === k ? " active" : "") + '" data-sort="' + k + '"><span class="opt-name">' + label + "</span>" + ICONS.check + "</button>").join("") +
      "</div>" +
      (_f.sub === "have"
        ? '<label class="switch-row"><span>Лише дублі на обмін<small>Банки, яких у тебе більше однієї</small></span>' +
          '<input type="checkbox" class="switch" id="cnTrade" role="switch"' + (_f.trade ? " checked" : "") + " /></label>"
        : "") +
      "</div>");
    const sw = rec.el.querySelector("#cnTrade");
    if (sw) sw.addEventListener("change", () => { _f.trade = sw.checked; _renderHave(); });
  };
  rec.onClick = (e) => {
    const o = e.target.closest("[data-sort]");
    if (!o) return;
    _f.sort = o.dataset.sort;
    localStorage.setItem("cnSort", _f.sort);
    _renderHave();
    _closeLayer(rec);
  };
  rec.render();
  rec.mode = "static";
}

// ---------- ХОЧУ ----------
function _renderWant() {
  const listEl = $("cnWantList");
  if (!listEl) return;
  const all = _cans.filter((c) => c.status === "want");
  if (_f.wantBrand && !all.some((c) => _norm(c.brand) === _f.wantBrand)) _f.wantBrand = "";
  $("cnWantBrandChips").innerHTML = _chipsHtml(all, _f.wantBrand);

  if (!_loaded) { listEl.innerHTML = '<div class="empty">Завантаження…</div>'; return; }
  if (!all.length) {
    listEl.innerHTML = '<div class="empty">Список бажаного порожній. Додай банки, які хочеш знайти, — кнопка внизу.</div>';
    return;
  }
  const list = (_f.wantBrand ? all.filter((c) => _norm(c.brand) === _f.wantBrand) : all)
    .slice()
    .sort((a, b) => (parseInt(a.priority) || 2) - (parseInt(b.priority) || 2) ||
      _norm(a.brand).localeCompare(_norm(b.brand), "uk") || _norm(a.name).localeCompare(_norm(b.name), "uk"));

  let html = "";
  [1, 2, 3].forEach((p) => {
    const group = list.filter((c) => (parseInt(c.priority) || 2) === p || (p === 2 && !PRIO_LABEL[parseInt(c.priority)]));
    if (!group.length) return;
    html += '<section class="group"><div class="group-head"><b>' + PRIO_LABEL[p] + "</b><span>" + group.length + '</span></div><div class="list">' +
      group.map((c) => {
        const sub = [_vol(c) ? _vol(c) + " мл" : "", c.series, _isSpecial(c) ? EDITION_LABEL[c.edition] : "",
          c.country ? (_flag(c.country) ? _flag(c.country) + " " : "") + c.country : ""].filter(Boolean).join(" · ");
        return '<div class="wrow"><button type="button" class="wrow-main" data-open="' + _esc(c.id) + '">' +
          '<span class="thumb">' + _imgHtml(c) + "</span>" +
          '<span class="wtext"><span class="wname">' + _esc(_title(c)) + "</span>" +
            (sub ? '<span class="wsub">' + _esc(sub) + "</span>" : "") +
            (c.whereToFind ? '<span class="wsub">Де шукати: ' + _esc(c.whereToFind) + "</span>" : "") +
          "</span></button>" +
          '<button type="button" class="btn btn-secondary btn-sm" data-buy="' + _esc(c.id) + '">Купив</button></div>';
      }).join("") + "</div></section>";
  });
  listEl.innerHTML = html;
}

// ================================================================
//  КАРТКА БАНКИ
// ================================================================
function _openDetail(id) {
  if (!_cans.some((c) => c.id === id)) return;
  const rec = _openSheet({ tall: true });
  rec.canId = id;
  let delArmed = 0;
  const disarm = () => {
    clearTimeout(delArmed);
    delArmed = 0;
    const b = rec.el.querySelector('[data-act="del"]');
    if (b) { b.textContent = "Видалити"; b.classList.remove("armed"); }
  };
  rec.onClose = () => clearTimeout(delArmed);
  rec.render = () => {
    const c = _cans.find((x) => x.id === id);
    if (!c) { _closeLayer(rec); return; }
    rec.mode = "view";
    delArmed = 0;
    _setSheet(rec, _detailHtml(c));
    if (c.hasPhoto && !_fullCache[c.id]) _loadFullPhoto(c.id);
  };
  rec.onClick = async (e) => {
    const c = _cans.find((x) => x.id === id);
    if (!c) return;
    if (e.target.closest(".d-photo img")) {
      const img = rec.el.querySelector(".d-photo img");
      if (img && img.src) {
        $("cnLightboxImg").src = img.src;
        _openFull($("cnLightbox"));
      }
      return;
    }
    const act = e.target.closest("[data-act]");
    if (!act) return;
    const a = act.dataset.act;
    if (a === "minus") { _changeQty(c.id, -1); return; }
    if (a === "plus") { _changeQty(c.id, 1); return; }
    if (a === "edit") { disarm(); _openForm({ mode: "edit", id: c.id }, rec); return; }
    if (a === "buy") { disarm(); _openForm({ mode: "buy", id: c.id }, rec); return; }
    if (a === "promote") { disarm(); _openForm({ mode: "promote", id: c.id }, rec); return; }
    if (a === "del") {
      if (!_canDelete(c)) return;
      if (!delArmed) {
        act.textContent = "Точно видалити?";
        act.classList.add("armed");
        delArmed = setTimeout(disarm, 3500);
        return;
      }
      disarm();
      _deleteCan(c.id, rec);
    }
  };
  rec.render();
}

// Помічник видаляє лише те, що вніс сам; власник — усе
const _canDelete = (c) => !_editor || (!!c.addedBy && c.addedBy === _uid);
// «Хто додав» — лише для банок, внесених не власником
function _addedByLabel(c) {
  const by = typeof c.addedBy === "string" ? c.addedBy : "";
  if (!by || by === _ownerUid) return "";
  if (by === _uid) return "Ти";
  const name = _EDITORS[by];
  return name ? _esc(String(name)) : "Інший акаунт";
}

function _drow(label, value) {
  if (value === "" || value == null) return "";
  return "<div><dt>" + label + "</dt><dd>" + value + "</dd></div>";
}

function _detailHtml(c) {
  const sub = [_vol(c) ? _vol(c) + " мл" : "", c.series, c.country ? (_flag(c.country) ? _flag(c.country) + " " : "") + c.country : ""]
    .filter(Boolean).join(" · ");
  const thumb = _thumbs[c.id];
  const full = _fullCache[c.id];
  const photo = (c.hasPhoto || thumb)
    ? '<div class="d-photo">' + (full || thumb ? '<img src="' + (full || thumb) + '" alt="Фото банки" />' : '<span class="ph-loading"></span>') + "</div>"
    : "";
  const tags = [
    '<span class="d-tag on">' + STATUS_LABEL[c.status] + "</span>",
    _isSpecial(c) ? '<span class="d-tag">' + EDITION_LABEL[c.edition] + "</span>" : "",
    parseInt(c.year) ? '<span class="d-tag">' + parseInt(c.year) + "</span>" : "",
    SUGAR_LABEL[c.sugar] ? '<span class="d-tag">' + SUGAR_LABEL[c.sugar] + "</span>" : "",
  ].join("");

  const price = parseFloat(c.price) || 0;
  const rating = parseFloat(c.rating) || 0;
  let rows = "";
  if (c.status === "have") {
    const q = _qty(c);
    rows += '<div><dt>Кількість</dt><dd><span class="stepper">' +
      '<button type="button" data-act="minus" aria-label="Мінус один"' + (q <= 1 ? " disabled" : "") + ">−</button>" +
      "<span>" + q + (q > 1 ? "<small>" + (q - 1) + " " + _plural(q - 1, F_DUP) + "</small>" : "") + "</span>" +
      '<button type="button" data-act="plus" aria-label="Плюс один">+</button></span></dd></div>';
    rows += _drow("Стан", CONDITION_LABEL[c.condition] || "");
    rows += _drow("Придбано", c.acquiredDate ? _dateLong(c.acquiredDate) : "");
    rows += _drow("Де", _esc(c.place || ""));
    rows += _drow("Ціна", price ? _money(price) + (q > 1 ? " × " + q : "") : "");
    rows += _drow("Подарунок від", _esc(c.giftFrom || ""));
  } else if (c.status === "want") {
    rows += _drow("Пріоритет", PRIO_LABEL[parseInt(c.priority) || 2]);
    rows += _drow("Де шукати", _esc(c.whereToFind || ""));
  } else {
    rows += _drow("Куштував", c.acquiredDate ? _dateLong(c.acquiredDate) : "");
    rows += _drow("Де", _esc(c.place || ""));
    rows += _drow("Ціна", price ? _money(price) : "");
  }
  if (c.status !== "want") rows += _drow("Оцінка смаку", rating ? _num(rating) + " з 10" : "");
  rows += _drow("Кофеїн", parseFloat(c.caffeine) ? _num(parseFloat(c.caffeine)) + " мг/100 мл" : "");
  rows += _drow("Штрихкод", c.barcode ? '<span class="selectable">' + _esc(c.barcode) + "</span>" : "");
  if (c.fromWish) rows += _drow("Звідки", "Закрито з «Хочу»");
  rows += _drow("Хто додав", _addedByLabel(c));

  let main = "";
  if (c.status === "want") main = '<button type="button" class="btn btn-primary btn-block" data-act="buy">Купив — у колекцію</button>';
  if (c.status === "tasted") main = '<button type="button" class="btn btn-primary btn-block" data-act="promote">Є банка — у колекцію</button>';

  return '<div class="sheet-head"><span class="sheet-title">' + _esc(_title(c)) + "</span>" + _closeBtn + "</div>" +
    (sub ? '<div class="sheet-sub">' + _esc(sub) + "</div>" : "") +
    '<div class="sheet-body">' + photo +
      '<div class="d-tags">' + tags + "</div>" +
      '<dl class="meta">' + rows + "</dl>" +
      (c.note ? '<div class="note selectable">' + _esc(c.note) + "</div>" : "") +
    "</div>" +
    '<div class="sheet-foot">' + main +
      '<div class="sheet-actions' + (_canDelete(c) ? "" : " one") + '">' +
        (_canDelete(c) ? '<button type="button" class="btn btn-danger" data-act="del">Видалити</button>' : "") +
        '<button type="button" class="btn btn-secondary" data-act="edit">Змінити</button>' +
      "</div>" +
    "</div>";
}

async function _loadFullPhoto(id) {
  if (_loadFullPhoto.busy && _loadFullPhoto.busy[id]) return;
  _loadFullPhoto.busy = _loadFullPhoto.busy || {};
  _loadFullPhoto.busy[id] = true;
  try {
    const snap = await getDoc(doc(db, "can_photos", id + "_f"));
    if (!snap.exists()) return;
    const data = snap.data().data;
    if (!data) return;
    _fullCache[id] = data;
    _layers.forEach((rec) => {
      if (rec.canId !== id || rec.mode !== "view") return;
      const box = rec.el.querySelector(".d-photo");
      if (!box) return;
      const img = box.querySelector("img");
      if (img) img.src = data;
      else box.innerHTML = '<img src="' + data + '" alt="Фото банки" />';
    });
  } catch (e) {
    console.warn("full photo:", e);
  } finally {
    delete _loadFullPhoto.busy[id];
  }
}

function _changeQty(id, delta) {
  const c = _cans.find((x) => x.id === id);
  if (!c) return;
  if (delta < 0 && _qty(c) <= 1) return;
  updateDoc(doc(db, "cans", id), { qty: increment(delta), updatedAt: Date.now() }).catch(_toastErr);
}

async function _deleteCan(id, rec) {
  const c = _cans.find((x) => x.id === id);
  if (!c) return;
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, "cans", id));
    batch.delete(doc(db, "can_photos", id + "_t"));
    batch.delete(doc(db, "can_photos", id + "_f"));
    delete _fullCache[id];
    _closeLayer(rec);
    const r = await _commit(batch);
    _toast("Видалено: " + _title(c) + (r === "slow" ? SLOW_NOTE : ""));
  } catch (err) {
    _toastErr(err);
  }
}

// ================================================================
//  ФОРМА: нова банка, зміна, «Купив», «Є банка»
// ================================================================
const _q = (id) => (_form ? _form.rec.el.querySelector("#" + id) : null);

function _formHtml(title, saveLabel, withNext) {
  const vols = STD_VOLUMES.map((v) => '<button type="button" data-vol="' + v + '">' + v + "</button>").join("") +
    '<button type="button" data-vol="other">Інший</button>';
  const rating = Array.from({ length: 10 }, (_, i) => '<button type="button" data-r="' + (i + 1) + '">' + (i + 1) + "</button>").join("");
  const sel = (id, map, withEmpty) => '<select id="' + id + '">' + (withEmpty ? '<option value="">—</option>' : "") +
    Object.keys(map).map((k) => '<option value="' + k + '">' + map[k] + "</option>").join("") + "</select>";
  return '<div class="sheet-head"><span class="sheet-title">' + _esc(title) + "</span>" + _closeBtn + "</div>" +
    '<div class="sheet-body">' +
      '<div class="seg" id="fStatus" role="group" aria-label="Статус">' +
        '<button type="button" data-status="have">В колекції</button>' +
        '<button type="button" data-status="want">Хочу</button>' +
        '<button type="button" data-status="tasted">Куштував</button>' +
      "</div>" +
      '<label class="field"><span class="field-label">Бренд</span>' +
        '<input type="text" id="fBrand" list="cnBrandList" placeholder="Напр. Monster" autocomplete="off" autocapitalize="words" enterkeyhint="next" /></label>' +
      '<div class="quick" id="fBrandQuick"></div>' +
      '<label class="field"><span class="field-label">Назва або смак</span>' +
        '<input type="text" id="fName" list="cnNameList" placeholder="Напр. Ultra White" autocomplete="off" enterkeyhint="done" /></label>' +
      '<div class="field"><span class="field-label">Обʼєм, мл</span><div class="vols" id="fVols">' + vols + "</div>" +
        '<input type="number" id="fVolOther" class="input vol-other" placeholder="мл" min="1" max="5000" step="1" inputmode="numeric" hidden /></div>' +
      '<div class="field"><span class="field-label">Фото</span><div class="photo-row">' +
        '<span class="photo-prev" id="fPhoto"></span>' +
        '<span class="photo-btns">' +
          '<button type="button" class="btn btn-secondary" data-act="cam">Камера</button>' +
          '<button type="button" class="btn btn-secondary" data-act="gal">Галерея</button>' +
          '<button type="button" class="link-btn" data-act="photo-remove" id="fPhotoRemove" hidden>Прибрати фото</button>' +
        "</span></div></div>" +
      // «Хочу»: пріоритет і де шукати — одразу на виду
      '<div data-for="want">' +
        '<div class="field"><span class="field-label">Пріоритет</span><div class="seg" id="fPrio" role="group" aria-label="Пріоритет">' +
          '<button type="button" data-prio="1">Дуже хочу</button><button type="button" data-prio="2">Хочу</button><button type="button" data-prio="3">Колись</button>' +
        "</div></div>" +
        '<label class="field"><span class="field-label">Де шукати</span><input type="text" id="fWhere" placeholder="Імпорт, OLX, поїздка до Польщі…" autocomplete="off" /></label>' +
      "</div>" +
      // «Куштував»: оцінка — одразу на виду (для колекції вона в «Додатково»)
      '<div id="fRatingMain"></div>' +
      '<details class="more" id="fExtra"><summary>Додатково</summary><div class="more-body">' +
        '<div class="field-row">' +
          '<label class="field"><span class="field-label">Серія / лінійка</span><input type="text" id="fSeries" list="cnSeriesList" placeholder="Ultra, Juiced…" autocomplete="off" /></label>' +
          '<label class="field"><span class="field-label">Тип випуску</span>' + sel("fEdition", EDITION_LABEL) + "</label>" +
        "</div>" +
        '<div class="field-row">' +
          '<label class="field"><span class="field-label">Країна маркування</span><input type="text" id="fCountry" list="cnCountryList" placeholder="Україна" autocomplete="off" /></label>' +
          '<label class="field"><span class="field-label">Рік випуску</span><input type="number" id="fYear" placeholder="2026" min="1980" max="2100" step="1" inputmode="numeric" /></label>' +
        "</div>" +
        '<div class="field"><span class="field-label">Штрихкод</span><div class="inline-scan">' +
          '<input type="text" id="fBarcode" class="input" placeholder="4820…" inputmode="numeric" autocomplete="off" maxlength="14" />' +
          '<button type="button" class="icon-btn" data-act="scan" aria-label="Сканувати штрихкод">' + ICONS.scan + "</button>" +
        '</div><div class="hint hint-warn" id="fBarcodeHint"></div></div>' +
        '<div class="field-row" data-for="have">' +
          '<label class="field"><span class="field-label">Стан</span>' + sel("fCondition", CONDITION_LABEL) + "</label>" +
          '<label class="field"><span class="field-label">Кількість</span><input type="number" id="fQty" value="1" min="1" max="999" step="1" inputmode="numeric" /></label>' +
        "</div>" +
        '<div class="field-row" data-for="have tasted">' +
          '<label class="field"><span class="field-label" id="fDateLabel">Дата придбання</span><input type="date" id="fDate" /></label>' +
          '<label class="field"><span class="field-label">Ціна, ₴</span><input type="text" id="fPrice" placeholder="0" inputmode="decimal" autocomplete="off" /></label>' +
        "</div>" +
        '<label class="field" data-for="have tasted"><span class="field-label">Де</span><input type="text" id="fPlace" list="cnPlaceList" placeholder="Магазин, місто" autocomplete="off" /></label>' +
        '<label class="field" data-for="have"><span class="field-label">Подарунок від</span><input type="text" id="fGift" list="cnGiftList" placeholder="Імʼя" autocomplete="off" /></label>' +
        '<div id="fRatingExtra"></div>' +
        '<div class="field-row">' +
          '<label class="field"><span class="field-label">Кофеїн, мг/100 мл</span><input type="text" id="fCaffeine" placeholder="32" inputmode="decimal" autocomplete="off" /></label>' +
          '<label class="field"><span class="field-label">Цукор</span>' + sel("fSugar", SUGAR_LABEL, true) + "</label>" +
        "</div>" +
        '<label class="field"><span class="field-label">Нотатка</span><textarea id="fNote" rows="2" placeholder="Дизайн, особливості, історія банки…"></textarea></label>' +
      "</div></details>" +
      // Оцінка — один блок, переїжджає між «Куштував» і «Додатково»
      '<div class="field" id="fRatingWrap"><span class="field-label">Оцінка смаку<b id="fRatingVal"></b></span><div class="rating" id="fRating">' + rating + "</div></div>" +
    "</div>" +
    '<div class="sheet-foot">' +
      '<button type="button" class="btn btn-primary btn-block" id="fSave">' + _esc(saveLabel) + "</button>" +
      (withNext ? '<button type="button" class="link-btn" id="fSaveNext">Зберегти й додати ще одну</button>' : "") +
    "</div>";
}

// opts: { mode: new|edit|buy|promote, id, status, barcode }; rec — замінити вміст цієї панелі
function _openForm(opts, rec) {
  const mode = opts.mode || "new";
  const c = opts.id ? _cans.find((x) => x.id === opts.id) : null;
  if (mode !== "new" && !c) return;
  if (!rec) rec = _openSheet({ tall: true });
  rec.el.classList.add("tall");
  rec.mode = "form";
  rec.render = null;
  _form = { rec, mode, id: c ? c.id : null, status: "have", volume: 0, rating: 0, prio: 2, photo: null, photoRemoved: false, hasPhoto: false, photoBusy: false, saving: false };
  rec.onClose = () => { if (_form && _form.rec === rec) _form = null; };

  let title = "Нова банка";
  let saveLabel = "Зберегти";
  if (mode === "edit") title = "Змінити банку";
  if (mode === "buy") { title = "Купив: " + _title(c); saveLabel = "У колекцію"; }
  if (mode === "promote") { title = "У колекцію: " + _title(c); saveLabel = "У колекцію"; }
  _setSheet(rec, _formHtml(title, saveLabel, mode === "new"));

  const extra = _q("fExtra");
  try { if (localStorage.getItem("cnExtraOpen") === "1") extra.open = true; } catch (e) { /* noop */ }
  extra.addEventListener("toggle", () => {
    try { localStorage.setItem("cnExtraOpen", extra.open ? "1" : "0"); } catch (e) { /* noop */ }
  });

  if (mode === "new") {
    _resetFields(false);
    _setFormStatus(opts.status || "have");
    if (opts.barcode) {
      _q("fBarcode").value = opts.barcode;
      extra.open = true;
    }
  } else {
    _fillFields(c);
    if (mode === "buy" || mode === "promote") {
      _setFormStatus("have");
      _q("fDate").value = _todayLocal();
      _q("fQty").value = 1;
      if (mode === "buy") _q("fPrice").value = "";
    } else {
      _setFormStatus(c.status || "have");
    }
    _form.hasPhoto = !!c.hasPhoto;
    _renderPhotoPreview(_fullCache[c.id] || _thumbs[c.id] || null);
  }
  _renderBrandQuick();
  _checkBarcodeHint();

  _q("fBrand").addEventListener("input", () => { _refreshBrandLists(); _renderBrandQuick(); });
  _q("fBrand").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); _q("fName").focus(); } });
  _q("fName").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); e.target.blur(); } });
  _q("fBarcode").addEventListener("input", _checkBarcodeHint);

  rec.onClick = (e) => {
    if (!_form || _form.rec !== rec) return;
    const st = e.target.closest("#fStatus [data-status]");
    if (st) { _setFormStatus(st.dataset.status); return; }
    const chip = e.target.closest("#fBrandQuick [data-brand]");
    if (chip) {
      _q("fBrand").value = chip.dataset.brand;
      _refreshBrandLists();
      _renderBrandQuick();
      _q("fName").focus();
      return;
    }
    const vol = e.target.closest("#fVols [data-vol]");
    if (vol) {
      _setVolume(vol.dataset.vol === "other" ? -1 : parseInt(vol.dataset.vol, 10));
      if (vol.dataset.vol === "other") _q("fVolOther").focus();
      return;
    }
    const prio = e.target.closest("#fPrio [data-prio]");
    if (prio) { _setPrio(parseInt(prio.dataset.prio, 10)); return; }
    const r = e.target.closest("#fRating [data-r]");
    if (r) {
      const v = parseInt(r.dataset.r, 10);
      _setRating(_form.rating === v ? 0 : v);   // повторне натискання — скинути
      return;
    }
    const act = e.target.closest("[data-act]");
    if (act) {
      const a = act.dataset.act;
      if (a === "cam") $("cnFileCam").click();
      else if (a === "gal") $("cnFileGal").click();
      else if (a === "photo-remove") {
        _form.photo = null;
        _form.photoRemoved = true;
        _renderPhotoPreview(null);
      } else if (a === "scan") _scanOpen("form");
      return;
    }
    if (e.target.closest("#fSave")) { _saveForm(false); return; }
    if (e.target.closest("#fSaveNext")) _saveForm(true);
  };

  if (mode === "new" && !opts.barcode) {
    setTimeout(() => { if (_form && _form.rec === rec) (_q("fBrand").value ? _q("fName") : _q("fBrand")).focus({ preventScroll: true }); }, 320);
  }
}

function _setFormStatus(st) {
  if (!_form) return;
  _form.status = st;
  const el = _form.rec.el;
  el.querySelectorAll("#fStatus [data-status]").forEach((b) => {
    const on = b.dataset.status === st;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", on ? "true" : "false");
  });
  el.querySelectorAll("[data-for]").forEach((x) => { x.hidden = !x.dataset.for.split(" ").includes(st); });
  _q("fDateLabel").textContent = st === "tasted" ? "Коли куштував" : "Дата придбання";
  // Оцінка: для «Куштував» — головне поле, для колекції — у «Додатково», для «Хочу» — немає
  const wrap = _q("fRatingWrap");
  wrap.hidden = st === "want";
  (st === "tasted" ? _q("fRatingMain") : _q("fRatingExtra")).appendChild(wrap);
  _checkBarcodeHint();
}

function _setVolume(v) {
  _form.volume = v;
  _form.rec.el.querySelectorAll("#fVols [data-vol]").forEach((b) => {
    const bv = b.dataset.vol === "other" ? -1 : parseInt(b.dataset.vol, 10);
    b.classList.toggle("active", bv === v);
  });
  _q("fVolOther").hidden = v !== -1;
}

function _setPrio(p) {
  _form.prio = p;
  _form.rec.el.querySelectorAll("#fPrio [data-prio]").forEach((b) => b.classList.toggle("active", parseInt(b.dataset.prio, 10) === p));
}

function _setRating(r) {
  _form.rating = r;
  _form.rec.el.querySelectorAll("#fRating [data-r]").forEach((b) => {
    const v = parseInt(b.dataset.r, 10);
    b.classList.toggle("sel", v === r);
    b.classList.toggle("on", r > 0 && v < r);
  });
  _q("fRatingVal").textContent = r ? r + " з 10" : "";
}

function _fillDatalist(id, values) {
  const dl = $(id);
  if (dl) dl.innerHTML = values.map((v) => '<option value="' + _esc(v) + '"></option>').join("");
}

function _uniqueByFreq(values) {
  const map = {};
  values.forEach((v) => {
    const s = String(v || "").trim();
    if (!s) return;
    const k = _norm(s);
    if (!map[k]) map[k] = { v: s, n: 0 };
    map[k].n++;
  });
  return Object.values(map).sort((a, b) => b.n - a.n).map((x) => x.v);
}

function _rebuildDatalists() {
  _fillDatalist("cnBrandList", _uniqueByFreq(_cans.map((c) => c.brand)));
  _fillDatalist("cnPlaceList", _uniqueByFreq(_cans.map((c) => c.place)));
  _fillDatalist("cnGiftList", _uniqueByFreq(_cans.map((c) => c.giftFrom)));
  const countries = _uniqueByFreq(_cans.map((c) => c.country));
  Object.keys(COUNTRIES).forEach((k) => { if (!countries.some((x) => _norm(x) === _norm(k))) countries.push(k); });
  _fillDatalist("cnCountryList", countries);
  if (_form) { _refreshBrandLists(); _renderBrandQuick(); }
}

// Швидкий вибір бренду: шість найчастіших у твоїй колекції
function _renderBrandQuick() {
  const box = _q("fBrandQuick");
  if (!box) return;
  const cur = _norm(_q("fBrand").value);
  box.innerHTML = _uniqueByFreq(_cans.map((c) => c.brand)).slice(0, 6).map((b) =>
    '<button type="button" class="chip' + (_norm(b) === cur ? " active" : "") + '" data-brand="' + _esc(b) + '">' + _esc(b) + "</button>").join("");
}

// Бренд → підказки назв і серій саме цього бренду
function _refreshBrandLists() {
  const b = _form ? _norm(_q("fBrand").value) : "";
  const same = b ? _cans.filter((c) => _norm(c.brand) === b) : _cans;
  _fillDatalist("cnNameList", _uniqueByFreq(same.map((c) => c.name)));
  _fillDatalist("cnSeriesList", _uniqueByFreq(same.map((c) => c.series)));
}

function _checkBarcodeHint() {
  const hint = _q("fBarcodeHint");
  if (!hint) return;
  const code = _q("fBarcode").value.replace(/\s+/g, "");
  if (code.length < 8) { hint.textContent = ""; return; }
  const key = _bcKey(code);
  const hits = _cans.filter((c) => c.id !== _form.id && c.barcode && _bcKey(c.barcode) === key);
  hint.textContent = hits.length
    ? "Такий штрихкод уже є: " + hits.map((c) => _title(c) + " (" + STATUS_LABEL[c.status] + (c.status === "have" ? " ×" + _qty(c) : "") + ")").join(", ")
    : "";
}

function _resetFields(keepBatch) {
  // keepBatch = серійне внесення: лишаємо бренд, серію, обʼєм, країну, дату, місце, стан
  if (!keepBatch) {
    _q("fBrand").value = "";
    _q("fSeries").value = "";
    _q("fEdition").value = "regular";
    _q("fCountry").value = "";
    _q("fDate").value = _todayLocal();
    _q("fPlace").value = "";
    _q("fCondition").value = "full";
    _q("fSugar").value = "";
    _setVolume(0);
    _q("fVolOther").value = "";
    _setPrio(2);
    _q("fWhere").value = "";
  }
  _q("fName").value = "";
  _q("fYear").value = "";
  _q("fBarcode").value = "";
  _q("fQty").value = 1;
  _q("fPrice").value = "";
  _q("fGift").value = "";
  _q("fCaffeine").value = "";
  _q("fNote").value = "";
  _setRating(0);
  _form.photo = null;
  _form.photoRemoved = false;
  _form.hasPhoto = false;
  _renderPhotoPreview(null);
  _refreshBrandLists();
  _checkBarcodeHint();
}

function _fillFields(c) {
  _q("fBrand").value = c.brand || "";
  _q("fName").value = c.name || "";
  const v = _vol(c);
  if (!v) { _setVolume(0); _q("fVolOther").value = ""; }
  else if (STD_VOLUMES.includes(v)) { _setVolume(v); _q("fVolOther").value = ""; }
  else { _setVolume(-1); _q("fVolOther").value = v; }
  _q("fSeries").value = c.series || "";
  _q("fEdition").value = EDITION_LABEL[c.edition] ? c.edition : "regular";
  _q("fCountry").value = c.country || "";
  _q("fYear").value = parseInt(c.year) || "";
  _q("fBarcode").value = c.barcode || "";
  _q("fCondition").value = CONDITION_LABEL[c.condition] ? c.condition : "full";
  _q("fQty").value = _qty(c);
  _q("fDate").value = c.acquiredDate || "";
  _q("fPlace").value = c.place || "";
  _q("fPrice").value = parseFloat(c.price) ? String(parseFloat(c.price)).replace(".", ",") : "";
  _q("fGift").value = c.giftFrom || "";
  _setRating(Math.round(parseFloat(c.rating) || 0));
  _q("fCaffeine").value = parseFloat(c.caffeine) ? String(parseFloat(c.caffeine)).replace(".", ",") : "";
  _q("fSugar").value = SUGAR_LABEL[c.sugar] ? c.sugar : "";
  _setPrio(parseInt(c.priority) || 2);
  _q("fWhere").value = c.whereToFind || "";
  _q("fNote").value = c.note || "";
  _refreshBrandLists();
}

function _readForm() {
  const vol = _form.volume === -1 ? (parseInt(_q("fVolOther").value) || 0) : _form.volume;
  const dec = (id) => Math.max(0, parseFloat(String(_q(id).value).replace(/\s/g, "").replace(",", ".")) || 0);
  return {
    status: _form.status,
    brand: _q("fBrand").value.trim(),
    name: _q("fName").value.trim(),
    volume: vol,
    series: _q("fSeries").value.trim(),
    edition: _q("fEdition").value || "regular",
    country: _q("fCountry").value.trim(),
    year: parseInt(_q("fYear").value) || 0,
    barcode: _q("fBarcode").value.replace(/\s+/g, ""),
    condition: _q("fCondition").value || "full",
    qty: Math.min(999, Math.max(1, parseInt(_q("fQty").value) || 1)),
    acquiredDate: _q("fDate").value || "",
    place: _q("fPlace").value.trim(),
    price: dec("fPrice"),
    giftFrom: _q("fGift").value.trim(),
    rating: _form.rating,
    caffeine: dec("fCaffeine"),
    sugar: _q("fSugar").value || "",
    priority: _form.prio,
    whereToFind: _q("fWhere").value.trim(),
    note: _q("fNote").value.trim(),
  };
}

// ---------- Фото: стиснення на телефоні ----------
async function _onPhotoPicked(input) {
  const file = input.files && input.files[0];
  input.value = "";
  if (!file || !_form) return;
  if (!/^image\//.test(file.type || "image/")) { _toast("Це не фото", "err"); return; }
  const f = _form;
  f.photoBusy = true;
  const prev = _q("fPhoto");
  prev.innerHTML = "Стискаю…";
  try {
    const img = await _decodeImage(file);
    const full = _encode(img, 900, 0.72);
    const thumb = _encode(img, 240, 0.7);
    if (img.close) img.close();
    if (_form !== f) return;
    f.photo = { full, thumb };
    f.photoRemoved = false;
    _renderPhotoPreview(thumb);
  } catch (e) {
    console.error(e);
    _toast("Не вдалося обробити фото", "err");
    if (_form === f) _renderPhotoPreview(null);
  } finally {
    f.photoBusy = false;
  }
}

async function _decodeImage(file) {
  if (window.createImageBitmap) {
    try { return await createImageBitmap(file, { imageOrientation: "from-image" }); } catch (e) { /* fallback нижче */ }
  }
  return await new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("decode")); };
    img.src = url;
  });
}

// Зменшення з кількох кроків (по половині) — менше «драбинки» на дрібному тексті банки
function _encode(src, maxSide, quality) {
  const w0 = src.width || src.naturalWidth;
  const h0 = src.height || src.naturalHeight;
  const scale = Math.min(1, maxSide / Math.max(w0, h0));
  const tw = Math.max(1, Math.round(w0 * scale));
  const th = Math.max(1, Math.round(h0 * scale));

  let cur = src;
  let cw = w0;
  let ch = h0;
  // Перший крок — одразу до ≤2048 px, щоб не впертися в ліміт canvas на телефоні
  if (Math.max(cw, ch) > 2048 && Math.max(cw, ch) / 2048 > 1) {
    const k = 2048 / Math.max(cw, ch);
    if (cw * k > tw * 2) {
      const c = document.createElement("canvas");
      c.width = Math.round(cw * k);
      c.height = Math.round(ch * k);
      const ctx = c.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(cur, 0, 0, c.width, c.height);
      cur = c; cw = c.width; ch = c.height;
    }
  }
  while (cw / 2 >= tw * 1.5) {
    const c = document.createElement("canvas");
    c.width = Math.round(cw / 2);
    c.height = Math.round(ch / 2);
    const ctx = c.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(cur, 0, 0, c.width, c.height);
    cur = c; cw = c.width; ch = c.height;
  }
  const out = document.createElement("canvas");
  out.width = tw;
  out.height = th;
  const octx = out.getContext("2d");
  octx.fillStyle = "#ffffff";
  octx.fillRect(0, 0, tw, th);
  octx.imageSmoothingQuality = "high";
  octx.drawImage(cur, 0, 0, tw, th);

  let q = quality;
  let url = out.toDataURL("image/jpeg", q);
  while (url.length > 650000 && q > 0.35) {
    q -= 0.1;
    url = out.toDataURL("image/jpeg", q);
  }
  return url;
}

function _renderPhotoPreview(src) {
  const prev = _q("fPhoto");
  if (!prev) return;
  const has = !!src || (_form.hasPhoto && !_form.photoRemoved);
  if (src) prev.innerHTML = '<img src="' + src + '" alt="" />';
  else if (has) prev.innerHTML = '<span class="ph-loading"></span>';
  else prev.innerHTML = '<span class="ph">' + ICONS.can + "</span>";
  _q("fPhotoRemove").hidden = !has;
}

// ---------- Дублі / перенос з «Хочу» ----------
function _sameCan(a, b) {
  return _norm(a.brand) === _norm(b.brand) &&
    _norm(a.name) === _norm(b.name) &&
    _vol(a) === _vol(b) &&
    (!a.country || !b.country || _norm(a.country) === _norm(b.country));
}

// Повертає: null — зберегти як новий; "cancel"; { action: "inc" | "transfer", id }
async function _dupCheck(d) {
  const matches = _cans.filter((c) => _sameCan(c, d));
  if (!matches.length) return null;
  const have = matches.find((c) => c.status === "have");
  const want = matches.find((c) => c.status === "want");
  const tasted = matches.find((c) => c.status === "tasted");
  const label = (d.brand + " " + d.name).trim() + " · " + d.volume + " мл";

  if (d.status === "have") {
    if (have) {
      const ch = await _choice("Уже є в колекції", label + " — у тебе ×" + _qty(have) + ".", [
        ["inc", "+" + d.qty + " до наявної"],
        ["new", "Окремий запис (інший дизайн)"],
        ["cancel", "Скасувати"],
      ]);
      if (ch === "inc") return { action: "inc", id: have.id };
      return ch === "new" ? null : "cancel";
    }
    if (want) {
      const ch = await _choice("Є у «Хочу»", label + " є у списку бажаного. Перенести в колекцію?", [
        ["transfer", "Перенести з «Хочу»"],
        ["new", "Окремий запис"],
        ["cancel", "Скасувати"],
      ]);
      if (ch === "transfer") return { action: "transfer", id: want.id, fromWish: true };
      return ch === "new" ? null : "cancel";
    }
    if (tasted) {
      const ch = await _choice("Уже куштував", "Ти вже куштував " + label + ". Перетворити той запис на банку в колекції?", [
        ["transfer", "Так, у колекцію"],
        ["new", "Окремий запис"],
        ["cancel", "Скасувати"],
      ]);
      if (ch === "transfer") return { action: "transfer", id: tasted.id };
      return ch === "new" ? null : "cancel";
    }
  }
  if (d.status === "want") {
    const other = want || have;
    if (other) {
      const ch = await _choice(want ? "Уже є у «Хочу»" : "Уже є в колекції", label + ". Все одно додати в «Хочу»?", [
        ["new", "Додати"],
        ["cancel", "Скасувати"],
      ]);
      return ch === "new" ? null : "cancel";
    }
  }
  if (d.status === "tasted") {
    const other = tasted || have;
    if (other) {
      const ch = await _choice("Такий запис уже є", label + " (" + STATUS_LABEL[other.status] + "). Додати ще один?", [
        ["new", "Додати"],
        ["cancel", "Скасувати"],
      ]);
      return ch === "new" ? null : "cancel";
    }
  }
  return null;
}

// ---------- Збереження ----------
async function _saveForm(next) {
  const f = _form;
  if (!f || f.saving) return;
  if (f.photoBusy) { _toast("Зачекай — фото ще стискається"); return; }

  const d = _readForm();
  if (!d.brand) { _toast("Вкажи бренд", "err"); _q("fBrand").focus(); return; }
  if (!d.name) { _toast("Вкажи назву або смак", "err"); _q("fName").focus(); return; }
  if (!d.volume) { _toast("Вкажи обʼєм", "err"); return; }
  if (d.volume > 5000) { _toast("Перевір обʼєм", "err"); return; }
  if (d.barcode && !/^\d{6,14}$/.test(d.barcode)) {
    _toast("Штрихкод — лише цифри", "err");
    _q("fExtra").open = true;
    _q("fBarcode").focus();
    return;
  }
  if (d.year && (d.year < 1980 || d.year > 2100)) { _toast("Перевір рік випуску", "err"); _q("fExtra").open = true; return; }
  if (d.status !== "want" && d.acquiredDate && d.acquiredDate > _todayLocal()) {
    _toast("Дата не може бути в майбутньому", "err");
    _q("fExtra").open = true;
    _q("fDate").focus();
    return;
  }

  f.saving = true;
  const saveBtn = _q("fSave");
  const nextBtn = _q("fSaveNext");
  saveBtn.disabled = true;
  if (nextBtn) nextBtn.disabled = true;

  try {
    let targetId = f.id;
    let fromWish = f.mode === "buy";
    let transferring = false;
    const now = Date.now();

    if (f.mode === "new") {
      const res = await _dupCheck(d);
      if (_form !== f) return;            // форму закрили, поки питали
      if (res === "cancel") return;
      if (res && res.action === "inc") {
        const batch = writeBatch(db);
        batch.update(doc(db, "cans", res.id), { qty: increment(d.qty), updatedAt: now });
        const r = await _commit(batch);
        _toast("+" + d.qty + " до наявної: " + (d.brand + " " + d.name).trim() + (r === "slow" ? SLOW_NOTE : ""));
        _afterSave(f, next);
        return;
      }
      if (res && res.action === "transfer") {
        targetId = res.id;
        transferring = true;
        if (res.fromWish) fromWish = true;
      }
    }

    const ref = targetId ? doc(db, "cans", targetId) : doc(collection(db, "cans"));
    let payload = Object.assign({}, d, { updatedAt: now });
    if (fromWish) payload.fromWish = true;
    if (transferring) {
      // Не затираємо заповнене раніше порожніми полями форми
      Object.keys(payload).forEach((k) => {
        if (k === "status" || k === "qty") return;
        const v = payload[k];
        if (v === "" || v === 0) delete payload[k];
      });
    }

    const batch = writeBatch(db);
    if (f.photo) {
      payload.hasPhoto = true;
      batch.set(doc(db, "can_photos", ref.id + "_t"), { kind: "t", canId: ref.id, data: f.photo.thumb, userId: _ownerUid, updatedAt: now });
      batch.set(doc(db, "can_photos", ref.id + "_f"), { kind: "f", canId: ref.id, data: f.photo.full, userId: _ownerUid, updatedAt: now });
      _fullCache[ref.id] = f.photo.full;
      _thumbs[ref.id] = f.photo.thumb;
    } else if (f.photoRemoved && targetId && f.mode !== "new") {
      payload.hasPhoto = false;
      batch.delete(doc(db, "can_photos", ref.id + "_t"));
      batch.delete(doc(db, "can_photos", ref.id + "_f"));
      delete _fullCache[ref.id];
      delete _thumbs[ref.id];
    }

    if (targetId) {
      batch.set(ref, payload, { merge: true });
    } else {
      payload = Object.assign(payload, { hasPhoto: !!f.photo, userId: _ownerUid, addedBy: _uid, createdAt: now });
      batch.set(ref, payload);
    }

    const r = await _commit(batch);

    const name = (d.brand + " " + d.name).trim();
    const tail = r === "slow" ? SLOW_NOTE : "";
    if (f.mode === "buy" || f.mode === "promote" || transferring) _toast("У колекції: " + name + tail);
    else if (targetId) _toast("Оновлено: " + name + tail);
    else _toast((d.status === "want" ? "У «Хочу»: " : d.status === "tasted" ? "Куштував: " : "Додано: ") + name + tail);

    _afterSave(f, next);
  } catch (err) {
    _toastErr(err);
  } finally {
    f.saving = false;
    if (saveBtn.isConnected) saveBtn.disabled = false;
    if (nextBtn && nextBtn.isConnected) nextBtn.disabled = false;
  }
}

function _afterSave(f, next) {
  if (_form !== f) return;
  if (next && f.mode === "new") {
    _resetFields(true);
    f.id = null;
    _renderBrandQuick();
    _q("fName").focus();
    return;
  }
  _closeLayer(f.rec);
}

// ================================================================
//  СКАНЕР ШТРИХКОДІВ
//  Камера → вбудований BarcodeDetector (Chrome на Android). Якщо його немає,
//  він ламається або 6 с нічого не бачить — додається ZXing (WebAssembly)
//  з jsDelivr: ~0,5 МБ при першому скануванні, далі з кешу, тож і без мережі.
// ================================================================
const BC_FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e"];
const BC_POLYFILL = "https://cdn.jsdelivr.net/npm/barcode-detector@3.2.2/dist/es/ponyfill.js";
const BC_FALLBACK_MS = 6000;
let _nativeP = null;
let _nativeBroken = false;
let _polyP = null;
let _polyTry = 0;
let _scanRec = null;
const _scan = {
  active: false, paused: false, target: "search", gen: 0,
  stream: null, track: null,
  dets: [], tick: 0, nativeErr: 0, fallbackTimer: 0,
  timer: 0, busy: false, last: "", lastT: 0,
  torch: false, zoom: 1, zoomMin: 1, zoomMax: 1,
  canvas: null, warned: "",
};

function _getNative() {
  if (_nativeBroken) return Promise.resolve(null);
  if (!_nativeP) {
    _nativeP = (async () => {
      if (!("BarcodeDetector" in window)) return null;
      try {
        const sup = await window.BarcodeDetector.getSupportedFormats();
        const f = BC_FORMATS.filter((x) => sup.includes(x));
        return f.includes("ean_13") ? new window.BarcodeDetector({ formats: f }) : null;
      } catch (e) { return null; }
    })();
  }
  return _nativeP;
}

function _getPoly() {
  if (!_polyP) {
    _polyP = (async () => {
      // ?r= — щоб після невдалої спроби (немає мережі) браузер справді завантажив модуль знову
      const m = await import(BC_POLYFILL + (_polyTry++ ? "?r=" + _polyTry : ""));
      await m.prepareZXingModule({
        overrides: {
          locateFile: (path, prefix) => path.endsWith(".wasm")
            ? "https://cdn.jsdelivr.net/npm/zxing-wasm@" + m.ZXING_WASM_VERSION + "/dist/reader/" + path
            : prefix + path,
        },
        fireImmediately: true,
      });
      const d = new m.BarcodeDetector({ formats: BC_FORMATS });
      d._cnPoly = true;
      return d;
    })();
    _polyP.catch(() => { _polyP = null; });
  }
  return _polyP;
}

// Перший придатний код із результатів: EAN/UPC лише з правильною контрольною цифрою.
// UPC-A ZXing віддає як EAN-13 з нулем попереду, а Android — як 12 цифр;
// зберігаємо однаково — 12 цифр, як надруковано під штрихкодом американської банки.
function _bcPick(results) {
  for (const r of results || []) {
    let v = _bcDigits(r && r.rawValue);
    if (!v) continue;
    if (v.length === 13 && v[0] === "0") v = v.slice(1);
    if (r.format === "upc_e" && v.length >= 6 && v.length <= 8) return v;
    if (_bcValid(v)) return v;
  }
  return "";
}

function _scanMsg(text, isErr) {
  const el = $("cnScanMsg");
  el.textContent = text || "";
  el.classList.toggle("err", !!isErr);
}

function _camErrText(err) {
  const n = err && err.name;
  if (n === "NotAllowedError" || n === "SecurityError") {
    return "Немає дозволу на камеру. Дозволь камеру для цього сайту в налаштуваннях браузера або введи цифри вручну.";
  }
  if (n === "NotFoundError" || n === "OverconstrainedError") return "Камеру не знайдено. Введи цифри вручну або візьми фото.";
  if (n === "NotReadableError" || n === "AbortError") return "Камера зайнята іншою програмою. Закрий її й відкрий сканер знову.";
  if (n === "NoMedia") return "Браузер не дає камеру на цій сторінці. Введи цифри вручну або візьми фото.";
  return "Камера не запустилася" + (err && err.message ? ": " + err.message : "") + ".";
}

function _initScanner() {
  $("cnScanSearch").addEventListener("click", () => _scanOpen("search"));
  $("cnScanClose").addEventListener("click", () => _closeLayer(_scanRec));
  $("cnScanTorch").addEventListener("click", _scanToggleTorch);
  $("cnScanZoom").addEventListener("click", _scanToggleZoom);
  $("cnScanPhoto").addEventListener("click", () => $("cnFileScan").click());
  $("cnFileScan").addEventListener("change", (e) => _scanFromFile(e.target));
  $("cnScanType").addEventListener("click", () => _scanShowManual(true));
  $("cnScanInputOk").addEventListener("click", _scanManualOk);
  $("cnScanInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); _scanManualOk(); }
  });
  $("cnScanInput").addEventListener("input", () => {
    _scan.warned = "";
    $("cnScanManualHint").textContent = "";
  });
  document.addEventListener("visibilitychange", _scanOnVisibility);
}

// target: "search" — перевірити в колекції; "form" — підставити в поле форми
function _scanOpen(target) {
  if (_scanRec && _layers.includes(_scanRec)) return;
  _scan.target = target === "form" ? "form" : "search";
  _scan.active = true;
  _scan.paused = false;
  _scan.last = "";
  _scan.lastT = 0;
  _scan.warned = "";
  $("cnScanManual").hidden = true;
  $("cnScanInput").value = "";
  $("cnScanManualHint").textContent = "";
  _scanTools(null);
  _scanRec = _openFull($("cnScan"), { onClose: _scanStop });
  _scanRun(++_scan.gen);
}

async function _scanRun(gen) {
  _scanMsg("Запуск камери…");
  clearTimeout(_scan.fallbackTimer);
  _scan.dets = [];
  _scan.tick = 0;
  _scan.nativeErr = 0;
  const natP = _getNative();
  if (!(await _scanCamera(gen))) return;
  const nat = await natP;
  if (gen !== _scan.gen || !_scan.active) return;

  if (nat) {
    _scan.dets = [nat];
    // Вбудований детектор є, але на деяких телефонах нічого не бачить — підстрахуємось ZXing
    _scan.fallbackTimer = setTimeout(() => {
      if (gen === _scan.gen && _scan.active) _scanAddPoly(gen);
    }, BC_FALLBACK_MS);
  } else {
    _scanMsg("Завантажую сканер…");
    try {
      _scan.dets = [await _getPoly()];
    } catch (err) {
      if (gen !== _scan.gen || !_scan.active) return;
      console.error("scanner:", err);
      _scanStopCamera();
      _scanMsg("Сканер не завантажився: перший запуск потребує інтернету. Введи цифри вручну.", true);
      _scanShowManual(false);
      return;
    }
    if (gen !== _scan.gen || !_scan.active) return;
  }
  _scanMsg("Штрихкод — у рамку, банку тримай рівно");
  _scanLoop(gen);
}

function _scanAddPoly(gen) {
  if (_scan.dets.some((d) => d._cnPoly)) return;
  _getPoly().then((d) => {
    if (gen === _scan.gen && _scan.active && !_scan.dets.includes(d)) _scan.dets.push(d);
  }).catch((e) => console.warn("zxing:", e));
}

// true — камера працює; false — помилка (вже показано) або сканер закрили
async function _scanCamera(gen) {
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const e = new Error("mediaDevices"); e.name = "NoMedia"; throw e;
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
    if (gen !== _scan.gen || !_scan.active) {
      stream.getTracks().forEach((t) => t.stop());
      return false;
    }
    _scan.stream = stream;
    _scan.track = stream.getVideoTracks()[0] || null;
    const v = $("cnScanVideo");
    v.srcObject = stream;
    try { await v.play(); } catch (e) { /* muted + playsinline — зазвичай грає саме */ }
    if (gen !== _scan.gen || !_scan.active) return false;
    _scanSetupTrack();
    $("cnScan").classList.add("cn-scan-live");
    return true;
  } catch (err) {
    if (gen !== _scan.gen || !_scan.active) return false;
    console.warn("camera:", err);
    _scanMsg(_camErrText(err), true);
    _scanShowManual(false);
    return false;
  }
}

function _scanSetupTrack() {
  const tr = _scan.track;
  let caps = {};
  try { caps = tr && tr.getCapabilities ? tr.getCapabilities() || {} : {}; } catch (e) { caps = {}; }
  if (tr && Array.isArray(caps.focusMode) && caps.focusMode.includes("continuous")) {
    tr.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {});
  }
  _scan.torch = false;
  _scan.zoomMin = caps.zoom && caps.zoom.min > 0 ? caps.zoom.min : 1;
  _scan.zoomMax = caps.zoom && caps.zoom.max > 0 ? caps.zoom.max : 1;
  _scan.zoom = _scan.zoomMin;
  _scanTools(caps);
}

function _scanTools(caps) {
  const torch = $("cnScanTorch");
  const zoom = $("cnScanZoom");
  torch.hidden = !(caps && caps.torch);
  zoom.hidden = !(caps && caps.zoom && _scan.zoomMax >= _scan.zoomMin * 1.5);
  [torch, zoom].forEach((b) => { b.classList.remove("on"); b.setAttribute("aria-pressed", "false"); });
}

async function _scanToggleTorch() {
  const tr = _scan.track;
  if (!tr) return;
  const on = !_scan.torch;
  try {
    await tr.applyConstraints({ advanced: [{ torch: on }] });
    _scan.torch = on;
    const b = $("cnScanTorch");
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  } catch (e) {
    $("cnScanTorch").hidden = true;
    _toast("Ліхтарик на цьому телефоні недоступний", "err");
  }
}

async function _scanToggleZoom() {
  const tr = _scan.track;
  if (!tr) return;
  const target = _scan.zoom > _scan.zoomMin ? _scan.zoomMin : Math.min(_scan.zoomMax, _scan.zoomMin * 2);
  try {
    await tr.applyConstraints({ advanced: [{ zoom: target }] });
    _scan.zoom = target;
    const on = target > _scan.zoomMin;
    const b = $("cnScanZoom");
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  } catch (e) {
    $("cnScanZoom").hidden = true;
  }
}

// Кадр: центральна частина, де рамка; не більше 1280 px — швидше для ZXing
function _scanGrab(v) {
  const vw = v.videoWidth;
  const vh = v.videoHeight;
  const cw = Math.round(vw * 0.86);
  const ch = Math.round(vh * 0.6);
  const k = Math.min(1, 1280 / Math.max(cw, ch));
  const c = _scan.canvas || (_scan.canvas = document.createElement("canvas"));
  c.width = Math.max(1, Math.round(cw * k));
  c.height = Math.max(1, Math.round(ch * k));
  c.getContext("2d", { willReadFrequently: true })
    .drawImage(v, (vw - cw) / 2, (vh - ch) / 2, cw, ch, 0, 0, c.width, c.height);
  return c;
}

function _scanLoop(gen) {
  if (gen !== _scan.gen || !_scan.active) return;
  const v = $("cnScanVideo");
  if (!_scan.busy && _scan.dets.length && !document.hidden && v.readyState >= 2 && v.videoWidth) {
    const det = _scan.dets[_scan.tick++ % _scan.dets.length];
    _scan.busy = true;
    Promise.resolve()
      .then(() => det.detect(_scanGrab(v)))
      .then((res) => {
        if (!det._cnPoly) _scan.nativeErr = 0;
        const code = _bcPick(res);
        if (gen !== _scan.gen || !_scan.active || !code) return;
        const now = Date.now();
        // Два однакові зчитування поспіль — захист від випадкової помилки
        if (code === _scan.last && now - _scan.lastT < 1500) _scanDone(code);
        else { _scan.last = code; _scan.lastT = now; }
      })
      .catch((e) => {
        console.warn("scan:", e);
        // Вбудований детектор падає (буває без Google-сервісів) — переходимо на ZXing
        if (!det._cnPoly && ++_scan.nativeErr >= 3) {
          _nativeBroken = true;
          _scan.dets = _scan.dets.filter((d) => d !== det);
          _scanAddPoly(gen);
        }
      })
      .finally(() => { _scan.busy = false; });
  }
  _scan.timer = setTimeout(() => _scanLoop(gen), 120);
}

function _scanStopCamera() {
  clearTimeout(_scan.timer);
  clearTimeout(_scan.fallbackTimer);
  if (_scan.stream) _scan.stream.getTracks().forEach((t) => { try { t.stop(); } catch (e) { /* noop */ } });
  _scan.stream = null;
  _scan.track = null;
  const v = $("cnScanVideo");
  if (v) {
    try { v.pause(); } catch (e) { /* noop */ }
    v.srcObject = null;
  }
  $("cnScan").classList.remove("cn-scan-live");
}

// Будь-яке закриття сканера (×, «Назад», результат) гасить камеру
function _scanStop() {
  _scan.active = false;
  _scan.paused = false;
  _scan.gen++;
  _scanStopCamera();
}

// Згорнув браузер / відкрив галерею — камеру віддаємо, повернувся — вмикаємо знову
function _scanOnVisibility() {
  if (!_scan.active) return;
  if (document.hidden) {
    if (_scan.stream) {
      _scan.paused = true;
      _scan.gen++;
      _scanStopCamera();
    }
  } else if (_scan.paused) {
    _scan.paused = false;
    _scanRun(++_scan.gen);
  }
}

function _scanDone(code) {
  if (!_scan.active) return;
  const target = _scan.target;
  try { if (navigator.vibrate) navigator.vibrate(60); } catch (e) { /* noop */ }
  _closeLayer(_scanRec);
  if (target === "form") {
    if (_form) {
      _q("fBarcode").value = code;
      _q("fExtra").open = true;
      _checkBarcodeHint();
    }
    _toast("Штрихкод: " + code);
    return;
  }
  _closeAll();
  _switchTab("have");
  _f.sub = "have";
  $("cnSearch").value = code;
  _f.q = code;
  _renderHave();
  const box = $("cnCheck");
  if (!box.hidden) box.scrollIntoView({ block: "center", behavior: "smooth" });
}

function _scanShowManual(focus) {
  $("cnScanManual").hidden = false;
  if (focus) setTimeout(() => $("cnScanInput").focus(), 30);
}

function _scanManualOk() {
  const code = _bcDigits($("cnScanInput").value);
  const hint = $("cnScanManualHint");
  if (code.length < 6 || code.length > 14) {
    hint.textContent = "Штрихкод — від 6 до 14 цифр";
    return;
  }
  if ((code.length === 8 || code.length === 12 || code.length === 13) && !_bcValid(code) && _scan.warned !== code) {
    _scan.warned = code;
    hint.textContent = "Остання (контрольна) цифра не сходиться — перевір. Якщо все так, натисни «Готово» ще раз.";
    return;
  }
  _scanDone(code);
}

// З фото: телефонна камера фокусується краще за потік — рятує дрібні й тьмяні коди
async function _scanFromFile(input) {
  const file = input.files && input.files[0];
  input.value = "";
  if (!file || !_scan.active) return;
  if (!/^image\//.test(file.type || "image/")) { _scanMsg("Це не фото", true); return; }
  _scanMsg("Шукаю штрихкод на фото…");
  let img = null;
  try {
    img = await _decodeImage(file);
    let code = "";
    const nat = await _getNative();
    if (nat) code = await _bcFromImage(nat, img).catch(() => "");
    if (!code) {
      let poly = null;
      try { poly = await _getPoly(); } catch (e) {
        if (!nat) throw Object.assign(new Error("zxing"), { scannerLoad: true });
      }
      if (poly) code = await _bcFromImage(poly, img);
    }
    if (!_scan.active) return;
    if (code) { _scanDone(code); return; }
    _scanMsg("На фото штрихкод не знайдено. Зніми ближче, рівно й без відблиску.", true);
  } catch (e) {
    console.error("scan photo:", e);
    if (_scan.active) {
      _scanMsg(e && e.scannerLoad
        ? "Сканер не завантажився: перший запуск потребує інтернету."
        : "Не вдалося прочитати фото", true);
    }
  } finally {
    if (img && img.close) img.close();
  }
}

async function _bcFromImage(det, img) {
  const w0 = img.width || img.naturalWidth;
  const h0 = img.height || img.naturalHeight;
  for (const side of [1600, 900]) {
    const k = Math.min(1, side / Math.max(w0, h0));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w0 * k));
    c.height = Math.max(1, Math.round(h0 * k));
    c.getContext("2d", { willReadFrequently: true }).drawImage(img, 0, 0, c.width, c.height);
    const code = _bcPick(await det.detect(c));
    if (code) return code;
    if (k === 1) break; // фото й так маленьке — вдруге те саме
  }
  return "";
}

// ================================================================
//  СТАТИСТИКА
// ================================================================
function _bar(name, valHtml, pct) {
  return '<div><div class="bar-top"><span class="bar-name">' + _esc(name) + '</span><span class="bar-val">' + valHtml + "</span></div>" +
    '<div class="bar-track"><div class="bar-fill" style="width:' + Math.max(0, Math.min(100, pct)).toFixed(1) + '%"></div></div></div>';
}

function _renderStats() {
  _statsDirty = false;
  const panel = $("cnPanelStats");
  if (!panel) return;
  if (!_loaded) { panel.innerHTML = '<div class="empty">Завантаження…</div>'; return; }
  if (!_cans.length) {
    panel.innerHTML = '<div class="empty">Статистика зʼявиться, щойно додаси першу банку.</div>' + _backupHtml();
    return;
  }

  const have = _cans.filter((c) => c.status === "have");
  const want = _cans.filter((c) => c.status === "want");
  const tasted = _cans.filter((c) => c.status === "tasted");
  const physical = have.reduce((s, c) => s + _qty(c), 0);
  const dupes = have.reduce((s, c) => s + (_qty(c) - 1), 0);
  const rated = _cans.filter((c) => c.status !== "want" && parseFloat(c.rating) > 0);
  const spent = have.reduce((s, c) => s + (parseFloat(c.price) || 0) * _qty(c), 0) +
    tasted.reduce((s, c) => s + (parseFloat(c.price) || 0), 0);

  let html = '<div class="hero"><div class="hero-label">У колекції</div>' +
    '<div class="hero-value">' + have.length + ' <span class="hero-unit">' + _plural(have.length, F_CAN) + "</span></div>" +
    '<div class="hero-sub">' + physical + " фізично · " + dupes + " " + _plural(dupes, F_DUP) + " на обмін</div></div>" +
    '<div class="card stats3">' +
      '<div><div class="stat-label">У «Хочу»</div><div class="stat-value">' + want.length + "</div></div>" +
      '<div><div class="stat-label">Оцінено</div><div class="stat-value">' + rated.length + "</div></div>" +
      '<div><div class="stat-label">Витрачено</div><div class="stat-value">' +
        (spent ? Math.round(spent).toLocaleString("uk-UA") + " <small>₴</small>" : "—") + "</div></div>" +
    "</div>";

  // Бренди в колекції
  const brands = _brandCounts(have);
  if (brands.length) {
    const max = brands[0].n;
    html += '<div class="card"><div class="card-title">Бренди</div><div class="bars">' +
      brands.map((b) => _bar(b.label, b.n + " <span>· " + Math.round((b.n / have.length) * 100) + "%</span>", b.n / max * 100)).join("") +
      "</div></div>";
  }

  // Повнота за брендами: є / (є + у «Хочу»)
  const series = {};
  _cans.forEach((c) => {
    if (c.status !== "have" && c.status !== "want") return;
    const k = _norm(c.brand);
    if (!series[k]) series[k] = { label: String(c.brand || "").trim(), have: 0, want: 0, fromWish: 0 };
    series[k][c.status]++;
    if (c.status === "have" && c.fromWish) series[k].fromWish++;
  });
  const withWant = Object.values(series).filter((s) => s.want > 0 || s.fromWish > 0)
    .sort((a, b) => (b.have / (b.have + b.want)) - (a.have / (a.have + a.want)) || b.have - a.have);
  html += '<div class="card"><div class="card-title">Повнота за брендами</div>';
  if (withWant.length) {
    html += '<div class="card-note">Скільки вже є з усіх відомих банок бренду: є + у «Хочу»</div><div class="bars">' +
      withWant.map((s) => _bar(s.label, s.have + " <span>з " + (s.have + s.want) + "</span>", s.have / (s.have + s.want) * 100)).join("") +
      "</div>";
  } else {
    html += '<div class="card-note" style="margin:0">Додай банки в «Хочу» — тут зʼявиться, скільки лишилось до повної колекції кожного бренду.</div>';
  }
  html += "</div>";

  // Поповнення за 12 місяців
  html += _monthsHtml(have);

  // Країни маркування
  const byCountry = {};
  have.forEach((c) => {
    const k = _norm(c.country);
    if (!k) return;
    if (!byCountry[k]) byCountry[k] = { label: String(c.country).trim(), n: 0 };
    byCountry[k].n++;
  });
  const countries = Object.values(byCountry).sort((a, b) => b.n - a.n);
  const noCountry = have.filter((c) => !_norm(c.country)).length;
  if (countries.length) {
    html += '<div class="card"><div class="card-title">Країни маркування</div><div class="rows">' +
      countries.map((x) => "<div><span>" + (_flag(x.label) ? _flag(x.label) + " " : "") + _esc(x.label) + "</span><span>" + x.n + "</span></div>").join("") +
      (noCountry ? '<div><span class="muted">Не вказано</span><span>' + noCountry + "</span></div>" : "") +
      "</div></div>";
  }

  // Смак
  if (rated.length) {
    const top = rated.slice().sort((a, b) => parseFloat(b.rating) - parseFloat(a.rating) || (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 5);
    html += '<div class="card"><div class="card-title">Смак</div><div class="rows">' +
      top.map((c) => "<div><span>" + _esc(_title(c)) + "</span><span>★ " + _num(parseFloat(c.rating)) + "</span></div>").join("") + "</div>";
    const byBrand = {};
    rated.forEach((c) => {
      const k = _norm(c.brand);
      if (!byBrand[k]) byBrand[k] = { label: String(c.brand || "").trim(), sum: 0, n: 0 };
      byBrand[k].sum += parseFloat(c.rating);
      byBrand[k].n++;
    });
    const avg = Object.values(byBrand).filter((b) => b.n >= 2).sort((a, b) => b.sum / b.n - a.sum / a.n);
    if (avg.length) {
      html += '<div class="sub-title">Середня оцінка бренду</div><div class="rows">' +
        avg.map((b) => "<div><span>" + _esc(b.label) + "</span><span>★ " + (b.sum / b.n).toFixed(1).replace(".", ",") + " · " +
          b.n + " " + _plural(b.n, F_RATE) + "</span></div>").join("") + "</div>";
    }
    html += "</div>";
  }

  // Кофеїн
  const caf = _cans.filter((c) => parseFloat(c.caffeine) > 0);
  if (caf.length) {
    const strongest = caf.slice().sort((a, b) => parseFloat(b.caffeine) - parseFloat(a.caffeine))[0];
    const avgCaf = caf.reduce((s, c) => s + parseFloat(c.caffeine), 0) / caf.length;
    html += '<div class="card"><div class="card-title">Кофеїн</div><div class="rows">' +
      "<div><span>Найміцніша: " + _esc(_title(strongest)) + "</span><span>" + _num(parseFloat(strongest.caffeine)) + " мг/100 мл</span></div>" +
      "<div><span>Середнє по " + caf.length + " " + _plural(caf.length, F_CAN) + "</span><span>" + avgCaf.toFixed(1).replace(".", ",") + " мг/100 мл</span></div>" +
      "</div></div>";
  }

  // Обʼєми й тип випуску
  const byVol = {};
  have.forEach((c) => { const v = _vol(c); if (v) byVol[v] = (byVol[v] || 0) + 1; });
  const byEdition = {};
  have.forEach((c) => { const e = EDITION_LABEL[c.edition] ? c.edition : "regular"; byEdition[e] = (byEdition[e] || 0) + 1; });
  const vols = Object.keys(byVol).map(Number).sort((a, b) => a - b);
  const eds = Object.keys(EDITION_LABEL).filter((k) => byEdition[k]);
  if (vols.length || eds.length) {
    html += '<div class="card"><div class="card-title">Обʼєми й тип випуску</div>' +
      (vols.length ? '<div class="rows">' + vols.map((v) => "<div><span>" + v + " мл</span><span>" + byVol[v] + "</span></div>").join("") + "</div>" : "") +
      (eds.length ? '<div class="sub-title">Тип випуску</div><div class="rows">' + eds.map((k) => "<div><span>" + EDITION_LABEL[k] + "</span><span>" + byEdition[k] + "</span></div>").join("") + "</div>" : "") +
      "</div>";
  }

  html += _backupHtml();
  panel.innerHTML = html;
}

function _monthBuckets(have) {
  const now = new Date();
  const buckets = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    buckets.push({ y: d.getFullYear(), m: d.getMonth(), key: d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"), n: 0 });
  }
  have.forEach((c) => {
    const key = String(_dateOf(c)).slice(0, 7);
    const b = buckets.find((x) => x.key === key);
    if (b) b.n++;
  });
  return buckets;
}

function _monthsHtml(have) {
  const buckets = _monthBuckets(have);
  const total = buckets.reduce((s, b) => s + b.n, 0);
  const max = Math.max(1, ...buckets.map((b) => b.n));
  const cols = buckets.map((b, i) => {
    const h = b.n ? Math.max(4, Math.round((b.n / max) * 100)) : 0;
    return '<button type="button" class="col' + (b.n ? "" : " zero") + (i === _monthSel ? " sel" : "") + '" data-i="' + i +
      '" aria-label="' + MONTHS_FULL[b.m] + " " + b.y + ": " + b.n + '"><span class="col-bar" style="height:' + h + '%"></span></button>';
  }).join("");
  const labels = buckets.map((b) => "<span>" + MONTHS[b.m] + "</span>").join("");
  return '<div class="card"><div class="card-title">Поповнення за 12 місяців</div>' +
    '<div class="readout" id="cnMonthReadout">' + _monthReadout(buckets, _monthSel, total) + "</div>" +
    '<div class="cols">' + cols + '</div><div class="col-labels">' + labels + "</div></div>";
}

function _monthReadout(buckets, i, total) {
  if (i >= 0 && buckets[i]) {
    const b = buckets[i];
    return MONTHS_FULL[b.m] + " " + b.y + ": " + b.n + " <span>" + (b.n === 1 ? "нова банка" : (b.n > 1 && b.n < 5 ? "нові банки" : "нових банок")) + "</span>";
  }
  return total + " " + (total % 10 === 1 && total % 100 !== 11 ? "нова банка" : (total % 10 > 1 && total % 10 < 5 && (total % 100 < 10 || total % 100 > 20) ? "нові банки" : "нових банок")) +
    " <span>· натисни на стовпчик</span>";
}

function _onStatsClick(e) {
  const col = e.target.closest(".col[data-i]");
  if (col) {
    const i = parseInt(col.dataset.i, 10);
    _monthSel = _monthSel === i ? -1 : i;
    const have = _cans.filter((c) => c.status === "have");
    const buckets = _monthBuckets(have);
    const total = buckets.reduce((s, b) => s + b.n, 0);
    document.querySelectorAll("#cnPanelStats .col").forEach((x) => x.classList.toggle("sel", parseInt(x.dataset.i, 10) === _monthSel));
    $("cnMonthReadout").innerHTML = _monthReadout(buckets, _monthSel, total);
    return;
  }
  const act = e.target.closest("[data-backup]");
  if (!act || _editor) return;
  if (act.dataset.backup === "csv") _exportCSV();
  else if (act.dataset.backup === "json") _exportJSON(act);
  else if (act.dataset.backup === "restore") $("cnFileImport").click();
}

// ================================================================
//  РЕЗЕРВНА КОПІЯ: CSV (таблиця) і JSON (усе, з фото) + відновлення
// ================================================================
function _backupHtml() {
  if (_editor) return "";
  const row = (k, title, sub) => '<button type="button" class="drawer-row" data-backup="' + k + '">' +
    '<span class="drawer-row-text"><span class="drawer-row-title">' + title + '</span><span class="drawer-row-sub">' + sub + "</span></span>" + ICONS.chev + "</button>";
  return '<h2 class="section-title cn-section">Резервна копія</h2><div class="list backup">' +
    row("csv", "Таблиця CSV", "Відкривається в Excel і Google Таблицях") +
    row("json", "Повна копія JSON", "Усі банки разом із фото") +
    row("restore", "Відновити з JSON", "Повертає банки з файлу копії") +
    "</div>";
}

function _exportCSV() {
  if (!_cans.length) { _toast("Колекція порожня"); return; }
  const headers = ["Статус", "Бренд", "Назва", "Обʼєм, мл", "Серія", "Тип випуску", "Країна", "Рік", "Штрихкод",
    "Стан", "Кількість", "Дата", "Де", "Ціна, ₴", "Подарунок від", "Оцінка", "Кофеїн, мг/100 мл", "Цукор",
    "Пріоритет", "Де шукати", "Нотатка"];
  const order = { have: 0, want: 1, tasted: 2 };
  const rows = _cans.slice().sort((a, b) => (order[a.status] - order[b.status]) ||
    _norm(a.brand).localeCompare(_norm(b.brand), "uk") || _norm(a.name).localeCompare(_norm(b.name), "uk"))
    .map((c) => [
      STATUS_LABEL[c.status] || c.status, c.brand, c.name, _vol(c) || "", c.series, EDITION_LABEL[c.edition] || "",
      c.country, parseInt(c.year) || "", c.barcode, c.status === "have" ? (CONDITION_LABEL[c.condition] || "") : "",
      c.status === "have" ? _qty(c) : "", c.acquiredDate, c.place, parseFloat(c.price) || "", c.giftFrom,
      parseFloat(c.rating) || "", parseFloat(c.caffeine) || "", SUGAR_LABEL[c.sugar] || "",
      c.status === "want" ? PRIO_LABEL[parseInt(c.priority) || 2] : "", c.whereToFind, String(c.note || "").replace(/[\r\n]+/g, " "),
    ]);
  const csv = [headers].concat(rows).map((r) => r.map((v) => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"').join(",")).join("\n");
  _download("cans_" + _todayLocal() + ".csv", new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" }));
  _toast("Таблицю збережено");
}

async function _exportJSON(btn) {
  if (!_cans.length) { _toast("Колекція порожня"); return; }
  if (btn) btn.disabled = true;
  _toast("Збираю фото…");
  try {
    const snap = await getDocs(collection(db, "can_photos"));
    const photos = {};
    snap.docs.forEach((d) => {
      const x = d.data();
      if (!x || !x.canId || !x.data) return;
      if (!photos[x.canId]) photos[x.canId] = {};
      photos[x.canId][x.kind === "f" ? "f" : "t"] = x.data;
    });
    const payload = {
      app: "records-room/cans",
      version: 1,
      exportedAt: new Date().toISOString(),
      cans: _cans.map((c) => Object.assign({}, c)),
      photos,
    };
    _download("cans_backup_" + _todayLocal() + ".json", new Blob([JSON.stringify(payload)], { type: "application/json" }));
    _toast("Копію збережено: " + _cans.length + " " + _plural(_cans.length, F_CAN));
  } catch (err) {
    _toastErr(err);
  } finally {
    if (btn && btn.isConnected) btn.disabled = false;
  }
}

async function _importJSON(file) {
  if (_editor) return;
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch (e) {
    _toast("Файл не читається як JSON", "err");
    return;
  }
  if (!data || data.app !== "records-room/cans" || !Array.isArray(data.cans)) {
    _toast("Це не резервна копія банок", "err");
    return;
  }
  const items = data.cans.filter((c) => c && typeof c.id === "string" && c.id && !/[\/]/.test(c.id) && c.brand);
  if (!items.length) { _toast("У файлі немає банок", "err"); return; }
  const ch = await _choice("Відновити з копії?",
    items.length + " " + _plural(items.length, F_CAN) + " з файлу від " + _fmtDate(String(data.exportedAt || "").slice(0, 10)) +
    ". Записи з тими самими ID буде перезаписано, решта колекції не зміниться.",
    [["ok", "Відновити"], ["cancel", "Скасувати"]]);
  if (ch !== "ok") return;

  const photos = data.photos || {};
  let batch = writeBatch(db);
  let ops = 0;
  let bytes = 0;
  let done = 0;
  _statusLock = true;
  try {
    for (const c of items) {
      const rest = Object.assign({}, c);
      delete rest.id;
      rest.userId = _ownerUid;
      const ph = photos[c.id] || {};
      rest.hasPhoto = !!(ph.t || ph.f);
      batch.set(doc(db, "cans", c.id), rest);
      ops++; bytes += 2000;
      if (typeof ph.t === "string" && ph.t.startsWith("data:image/")) {
        batch.set(doc(db, "can_photos", c.id + "_t"), { kind: "t", canId: c.id, data: ph.t, userId: _ownerUid, updatedAt: Date.now() });
        ops++; bytes += ph.t.length;
      }
      if (typeof ph.f === "string" && ph.f.startsWith("data:image/")) {
        batch.set(doc(db, "can_photos", c.id + "_f"), { kind: "f", canId: c.id, data: ph.f, userId: _ownerUid, updatedAt: Date.now() });
        ops++; bytes += ph.f.length;
      }
      done++;
      if (ops >= 400 || bytes > 3500000) {
        await batch.commit();
        batch = writeBatch(db);
        ops = 0; bytes = 0;
        _setStatus("Відновлено " + done + " з " + items.length, "");
      }
    }
    if (ops) await batch.commit();
    _toast("Відновлено: " + done + " " + _plural(done, F_CAN));
  } catch (err) {
    _toastErr(err);
  } finally {
    _statusLock = false;
    _statusIdle();
  }
}
