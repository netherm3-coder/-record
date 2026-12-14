// ================================================================
//  secret_module/secret.js — Архів
//  Дані: private_logs { timestamp, type: "reset", note, is_hardcore, is_s, userId,
//                       country?, country_code?, city? } — країна лише для закордонних.
//  Вигляд: secret.css на токенах design.css; журнал, панелі й поля — компоненти головної (home.css).
//  Відкривається вікном поверх головної з бічного меню; «Назад» закриває спершу панель, потім Архів.
// ================================================================

import { getApps, getApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";
import {
  getFirestore, collection, onSnapshot, query, orderBy, deleteDoc, doc, limit,
  setDoc, updateDoc, deleteField,
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
// Через простір імен: якщо в старому firebase-config.js немає ADMIN_UID, модуль не падає
import * as cfg from "../firebase-config.js";

// Акаунт власника. Порожньо — Архів відкривається будь-якому акаунту, що увійшов.
const ADMIN_UID = String(cfg.ADMIN_UID || "");

// ================================================================
//  МЕДІА
// ================================================================
const MEDIA_FILES = [
  "assets/redvid_io_violating_that_throatpussy_of_hers.gif",
  "assets/RDT_20260421_2301107487583688953369648.jpg",
  "assets/RDT_20260421_2304236334329579471223536.jpg",
  "assets/hrer.gif",
  "assets/rapidsave.com_CMAF_1080.mp4",
  "assets/rapidsave.com_wpfwxrtq7npg1.gif",
  "assets/Final1.mp4",
  "assets/final2.mp4",
];
const MEDIA_PASS = "555"; // код на вкладку «Медіа»
// Код питаємо раз за сесію: закрив і знову відкрив Архів — не питає.
// Закриєш застосунок (вкладку) повністю — спитає знову.
const MEDIA_OK_KEY = "smMediaOk";
const MEDIA_MUTE_AFTER = 34000; // звук сам вимикається після 34 с без дотиків

// ================================================================
//  СТАН
// ================================================================
const DAY = 86400000;
const HEAT_WEEKS = 36; // теплокарта й вікно коефіцієнтів — 36 тижнів (252 дні)
const PAGE = 30;       // записів журналу за раз

let _root = null;      // #smOverlay
let _db = null;
let _uid = "";
let _unsub = null;
let _logs = [];        // записи власника, від нових
let _loaded = false;
let _loadError = false;
let _tab = "overview";
let _shown = PAGE;
let _byDay = {};       // "YYYY-MM-DD" → записи дня (без S) — для теплокарти
let _hmSel = "";       // вибраний день теплокарти
let _sheets = [];      // відкриті панелі, верхня — остання
let _opener = null;
let _form = null;      // { id: null|string, loc }
let _logId = "";       // запис у панелі деталей
let _delArmed = 0;     // таймер підтвердження видалення
let _pick = null;      // { sel, onPick }
let _media = null;     // { stop() } після першого відкриття вкладки
let _mediaUnlocked = false;
let _histPushed = false;
let _ignorePop = 0;
let _popBound = false;

// ================================================================
//  ВХІД
// ================================================================
export async function openSecretModule() {
  if (_root) return; // уже відкрито
  const user = getApps().length ? getAuth(getApp()).currentUser : null;
  if (!user || (ADMIN_UID && user.uid !== ADMIN_UID)) {
    await _ensureStyles();
    _show404();
    return;
  }
  await _ensureStyles();
  _open(user);
}

// Стилі — окремим файлом поруч із модулем; чекаємо, щоб вікно не блимнуло без них
function _ensureStyles() {
  if (document.getElementById("smStyles")) return Promise.resolve();
  return new Promise((resolve) => {
    const link = document.createElement("link");
    link.id = "smStyles";
    link.rel = "stylesheet";
    link.href = new URL("./secret.css", import.meta.url).href;
    link.onload = () => resolve();
    link.onerror = () => resolve();
    document.head.appendChild(link);
    setTimeout(resolve, 2500);
  });
}

// ================================================================
//  ДОПОМІЖНЕ
// ================================================================
const _pad = (n) => String(n).padStart(2, "0");

function _esc(s) {
  return s == null ? "" : String(s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function _plural(n, one, few, many) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}
const _pluralLogs = (n) => _plural(n, "запис", "записи", "записів");
const _pluralDays = (n) => _plural(n, "день", "дні", "днів");

const MONTHS = ["Січень", "Лютий", "Березень", "Квітень", "Травень", "Червень", "Липень", "Серпень", "Вересень", "Жовтень", "Листопад", "Грудень"];
const MONTHS_GEN = ["січня", "лютого", "березня", "квітня", "травня", "червня", "липня", "серпня", "вересня", "жовтня", "листопада", "грудня"];
const MONTHS_SHORT = ["січ", "лют", "бер", "кві", "тра", "чер", "лип", "сер", "вер", "жов", "лис", "гру"];
const WD = ["нд", "пн", "вт", "ср", "чт", "пт", "сб"];

const _dayStart = (ts) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };
const _dayKey = (ts) => { const d = new Date(ts); return d.getFullYear() + "-" + _pad(d.getMonth() + 1) + "-" + _pad(d.getDate()); };
const _keyDate = (key) => { const [y, m, d] = key.split("-").map(Number); return new Date(y, m - 1, d); };
const _time = (ts) => { const d = new Date(ts); return _pad(d.getHours()) + ":" + _pad(d.getMinutes()); };
const _dateShort = (ts) => { const d = new Date(ts); return _pad(d.getDate()) + "." + _pad(d.getMonth() + 1) + "." + d.getFullYear(); };
const _dateTime = (ts) => _dateShort(ts) + ", " + _time(ts);
const _dateLong = (d) => d.getDate() + " " + MONTHS_GEN[d.getMonth()] + (d.getFullYear() !== new Date().getFullYear() ? " " + d.getFullYear() : "");

// Значення для <input type="datetime-local">
const _localInput = (ts) => { const d = new Date(ts); return d.getFullYear() + "-" + _pad(d.getMonth() + 1) + "-" + _pad(d.getDate()) + "T" + _time(ts); };

// Зараз, округлено вниз до 10 хвилин (як раніше кнопка «Зараз»)
const _nowRounded = () => { const d = new Date(); d.setMinutes(d.getMinutes() - (d.getMinutes() % 10), 0, 0); return d.getTime(); };

// Число для показу: «0,23», мінус — справжній
const _num2 = (v) => v.toLocaleString("uk-UA", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace("-", "−");

function _toast(msg, kind) {
  if (window.showToast) window.showToast(msg, kind);
  else console.log(msg);
}

// Запис у базу без очікування сервера понад 2,5 с: без мережі запис уже
// лежить у кеші телефона й піде сам, щойно з'явиться зв'язок.
function _fastWrite(promise) {
  return Promise.race([
    promise.then(() => "ok"),
    new Promise((r) => setTimeout(() => r("slow"), 2500)),
  ]).then((res) => {
    if (res === "slow") promise.catch((e) => _toast("Помилка синхронізації: " + (e.code || e.message), "err"));
    return res;
  });
}

// ================================================================
//  ЗАПИСИ Й КОЕФІЦІЄНТИ
// ================================================================
// «+» — нове поле is_hardcore або старий формат: «+» у нотатці
const _isHC = (l) => l.is_hardcore === true || (!!l.note && l.note.indexOf("+") !== -1);
const _isS = (l) => l.is_s === true;
const _noteText = (l) => (l.note ? String(l.note).replace(/^\+\s*/, "") : "");
const _normal = () => _logs.filter((l) => !_isS(l)); // без S — у всіх формулах і теплокарті

// Одна формула для екрана, панелі «i» і тексту для ШІ. Більше — краще.
//   S     — календарних днів від останнього запису без «+» і S
//   D     — дні без жодного запису (з «+» теж) за останні D_total днів, D_total ≤ 252
//   R₇    — записів без «+» за 7 днів
//   S_avg — середній проміжок між записами без «+», днів
//   K_ns  = (D/D_total)² · √S · 10 − R₇ · 15
//   R_dop = ln(S + 1) · (D/D_total) / 1,5 − R₇ / (S_avg + 1) · 10
// Раніше обидва множились на −1 (довший стрік давав червоне від'ємне), R_dop у підказці
// й у тексті для ШІ рахувався іншими формулами, а D рахував дні з записами за весь час,
// а не за вікно 252 дні — з довшою історією D падав до нуля.
function _metrics(now = Date.now()) {
  const normal = _normal();
  const counted = normal.filter((l) => !_isHC(l));

  let S = 0;
  let lastTs = null;
  if (counted.length) {
    lastTs = Math.max(...counted.map((l) => l.timestamp));
    S = Math.max(0, Math.round((_dayStart(now) - _dayStart(lastTs)) / DAY));
  } else if (_logs.length) {
    S = HEAT_WEEKS * 7; // записи є, але всі з «+» чи S — як і раніше, максимум вікна
  }

  let D_total = 1;
  let D_clean = 0;
  if (normal.length) {
    const firstTs = Math.min(...normal.map((l) => l.timestamp));
    D_total = Math.min(HEAT_WEEKS * 7, Math.ceil((now - firstTs) / DAY) + 1);
    const from = _dayStart(now) - (D_total - 1) * DAY;
    const days = new Set(normal.filter((l) => l.timestamp >= from).map((l) => _dayKey(l.timestamp)));
    D_clean = Math.max(0, D_total - days.size);
  }
  const D_ratio = D_total > 0 ? D_clean / D_total : 0;

  const R7 = counted.filter((l) => l.timestamp >= now - 7 * DAY).length;

  const asc = counted.map((l) => l.timestamp).sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < asc.length; i++) {
    const g = Math.floor((asc[i] - asc[i - 1]) / DAY);
    if (g > 0) gaps.push(g);
  }
  const S_avg = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : S;

  const round2 = (v) => Math.round(v * 100) / 100;
  const K_ns = round2(D_ratio * D_ratio * Math.sqrt(S) * 10 - R7 * 15);
  const R_dop = round2(Math.log(S + 1) * (D_ratio / 1.5) - (R7 / (S_avg + 1)) * 10);
  return { S, lastTs, D_total, D_clean, D_ratio, R7, S_avg, K_ns, R_dop };
}

const _signClass = (v) => (v > 0 ? "text-up" : v < 0 ? "text-down" : "");

// ================================================================
//  КРАЇНА ЗАПИСУ
//  Раніше країну визначав ipapi.co за IP. З українською SIM у роумінгу
//  інтернет іде через Україну, тож закордон записувався як дім (а Brave
//  ще й блокує цей сервіс). «Де я зараз» ставиш сам — пам'ятається на телефоні;
//  часовий пояс телефона лише підказує, якщо забув перемкнути.
//  Країна зберігається ЛИШЕ для закордонних записів: домашні = всього мінус закордонні.
// ================================================================
const HOME_CC = "UA";
const LOC_KEY = "smLoc";
const LOC_HINT_OFF_KEY = "smLocHintOff";

const COUNTRY_LIST = [
  ["UA", "Україна"], ["PL", "Польща"], ["DE", "Німеччина"], ["CZ", "Чехія"], ["SK", "Словаччина"],
  ["HU", "Угорщина"], ["RO", "Румунія"], ["MD", "Молдова"], ["AT", "Австрія"], ["CH", "Швейцарія"],
  ["NL", "Нідерланди"], ["BE", "Бельгія"], ["LU", "Люксембург"], ["FR", "Франція"], ["IT", "Італія"],
  ["ES", "Іспанія"], ["PT", "Португалія"], ["GB", "Велика Британія"], ["IE", "Ірландія"], ["DK", "Данія"],
  ["NO", "Норвегія"], ["SE", "Швеція"], ["FI", "Фінляндія"], ["EE", "Естонія"], ["LV", "Латвія"],
  ["LT", "Литва"], ["BG", "Болгарія"], ["GR", "Греція"], ["HR", "Хорватія"], ["SI", "Словенія"],
  ["RS", "Сербія"], ["BA", "Боснія і Герцеговина"], ["ME", "Чорногорія"], ["MK", "Північна Македонія"],
  ["AL", "Албанія"], ["MT", "Мальта"], ["CY", "Кіпр"], ["IS", "Ісландія"], ["TR", "Туреччина"],
  ["GE", "Грузія"], ["AM", "Вірменія"], ["AZ", "Азербайджан"], ["KZ", "Казахстан"], ["IL", "Ізраїль"],
  ["AE", "ОАЕ"], ["QA", "Катар"], ["SA", "Саудівська Аравія"], ["EG", "Єгипет"], ["MA", "Марокко"],
  ["TN", "Туніс"], ["TH", "Таїланд"], ["VN", "В'єтнам"], ["ID", "Індонезія"], ["IN", "Індія"],
  ["CN", "Китай"], ["JP", "Японія"], ["KR", "Південна Корея"], ["SG", "Сінгапур"], ["AU", "Австралія"],
  ["NZ", "Нова Зеландія"], ["US", "США"], ["CA", "Канада"], ["MX", "Мексика"], ["BR", "Бразилія"],
  ["AR", "Аргентина"], ["ZA", "ПАР"],
];

// Часовий пояс телефона → країна (лише для підказки; мережа не потрібна)
const TZ_CC = {
  "Europe/Kyiv": "UA", "Europe/Kiev": "UA", "Europe/Uzhgorod": "UA", "Europe/Zaporozhye": "UA", "Europe/Simferopol": "UA",
  "Europe/Warsaw": "PL", "Europe/Berlin": "DE", "Europe/Busingen": "DE", "Europe/Prague": "CZ", "Europe/Bratislava": "SK",
  "Europe/Budapest": "HU", "Europe/Bucharest": "RO", "Europe/Chisinau": "MD", "Europe/Vienna": "AT", "Europe/Zurich": "CH",
  "Europe/Amsterdam": "NL", "Europe/Brussels": "BE", "Europe/Luxembourg": "LU", "Europe/Paris": "FR", "Europe/Rome": "IT",
  "Europe/Madrid": "ES", "Europe/Lisbon": "PT", "Europe/London": "GB", "Europe/Dublin": "IE", "Europe/Copenhagen": "DK",
  "Europe/Oslo": "NO", "Europe/Stockholm": "SE", "Europe/Helsinki": "FI", "Europe/Tallinn": "EE", "Europe/Riga": "LV",
  "Europe/Vilnius": "LT", "Europe/Sofia": "BG", "Europe/Athens": "GR", "Europe/Zagreb": "HR", "Europe/Ljubljana": "SI",
  "Europe/Belgrade": "RS", "Europe/Sarajevo": "BA", "Europe/Podgorica": "ME", "Europe/Skopje": "MK", "Europe/Tirane": "AL",
  "Europe/Malta": "MT", "Asia/Nicosia": "CY", "Europe/Nicosia": "CY", "Atlantic/Reykjavik": "IS", "Europe/Istanbul": "TR",
  "Asia/Tbilisi": "GE", "Asia/Yerevan": "AM", "Asia/Baku": "AZ", "Asia/Jerusalem": "IL", "Asia/Dubai": "AE",
  "Asia/Qatar": "QA", "Africa/Cairo": "EG", "Asia/Bangkok": "TH", "Asia/Tokyo": "JP", "Asia/Seoul": "KR",
  "Asia/Singapore": "SG", "America/New_York": "US", "America/Chicago": "US", "America/Denver": "US",
  "America/Los_Angeles": "US", "America/Toronto": "CA", "America/Vancouver": "CA",
};

function _countryName(cc) {
  const c = COUNTRY_LIST.find((x) => x[0] === cc);
  return c ? c[1] : cc;
}
const _homeLoc = () => ({ cc: HOME_CC, name: _countryName(HOME_CC), city: "" });

function _normLoc(v) {
  if (!v || !/^[A-Z]{2}$/.test(String(v.cc || ""))) return _homeLoc();
  return { cc: v.cc, name: String(v.name || _countryName(v.cc)).slice(0, 60), city: String(v.city || "").slice(0, 60) };
}
function _getLoc() {
  try { return _normLoc(JSON.parse(localStorage.getItem(LOC_KEY) || "null")); } catch (e) { return _homeLoc(); }
}
function _setLoc(loc) {
  try { localStorage.setItem(LOC_KEY, JSON.stringify(_normLoc(loc))); } catch (e) { /* noop */ }
}
// Поля для запису: {} — вдома
function _locFields(loc) {
  loc = _normLoc(loc);
  if (loc.cc === HOME_CC) return {};
  return { country: loc.name, country_code: loc.cc, city: loc.city || "" };
}
function _locOfLog(l) {
  if (!l || !l.country_code) return _homeLoc();
  return _normLoc({ cc: String(l.country_code).toUpperCase(), name: l.country, city: l.city });
}
function _locLabel(loc) {
  loc = _normLoc(loc);
  return _flag(loc.cc) + " " + loc.name + (loc.cc !== HOME_CC && loc.city ? " · " + loc.city : "");
}
function _tzName() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) { return ""; }
}
// Часовий пояс телефона каже одне, «Де я зараз» — інше
function _locHint() {
  const tz = _tzName();
  const cc = TZ_CC[tz];
  const loc = _getLoc();
  if (!cc || cc === loc.cc) return null;
  const key = tz + "|" + loc.cc;
  try { if (localStorage.getItem(LOC_HINT_OFF_KEY) === key) return null; } catch (e) { /* noop */ }
  return { cc, key };
}
// ISO-код → прапорець (дані, а не прикраса: так країну впізнати найшвидше)
function _flag(cc) {
  if (!cc || cc.length !== 2) return "";
  return String.fromCodePoint(
    0x1f1e6 + cc.toUpperCase().charCodeAt(0) - 65,
    0x1f1e6 + cc.toUpperCase().charCodeAt(1) - 65
  );
}

// ================================================================
//  ІКОНКИ (лінійні, як у бічному меню)
// ================================================================
const ICON = {
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
  check: '<svg class="opt-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  soundOff: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5L6 9H3v6h3l5 4z"/><path d="M22 9l-6 6M16 9l6 6"/></svg>',
  soundOn: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5L6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>',
};

// ================================================================
//  КАРКАС
// ================================================================
const SHEET_HEAD = (id, title) =>
  '<div class="sheet-handle"></div>' +
  '<div class="sheet-head">' +
    '<h3 class="sheet-title" id="' + id + 'Title">' + title + "</h3>" +
    '<button type="button" class="icon-btn" data-sheet-close aria-label="Закрити">' + ICON.close + "</button>" +
  "</div>";

const SHELL =
  '<div class="sm-top">' +
    '<header class="sm-bar">' +
      '<h2 class="sm-bar-title" id="smTitle">Архів</h2>' +
      '<button type="button" class="icon-btn" data-sm-close aria-label="Закрити Архів">' + ICON.close + "</button>" +
    "</header>" +
    '<nav class="pills sm-tabs" role="tablist" aria-label="Розділи Архіву">' +
      '<button type="button" class="pill active" role="tab" aria-selected="true" aria-controls="smOverview" data-tab="overview">Огляд</button>' +
      '<button type="button" class="pill" role="tab" aria-selected="false" aria-controls="smCountries" data-tab="countries">Країни</button>' +
      '<button type="button" class="pill" role="tab" aria-selected="false" aria-controls="smMedia" data-tab="media">Медіа</button>' +
    "</nav>" +
  "</div>" +
  '<main class="sm-main">' +
    '<section class="sm-panel" id="smOverview" role="tabpanel" aria-label="Огляд"></section>' +
    '<section class="sm-panel" id="smCountries" role="tabpanel" aria-label="Країни" hidden></section>' +
    '<section class="sm-panel" id="smMedia" role="tabpanel" aria-label="Медіа" hidden></section>' +
  "</main>" +
  '<div class="sm-foot" id="smFoot">' +
    '<button type="button" class="btn btn-primary btn-block" data-add>Записати</button>' +
  "</div>" +
  '<div class="sm-scrim" id="smScrim"></div>' +

  // Запис: новий і редагування
  '<section class="sheet sheet-tall sm-sheet" id="smFormSheet" role="dialog" aria-modal="true" aria-labelledby="smFormSheetTitle" tabindex="-1" hidden>' +
    SHEET_HEAD("smFormSheet", "Новий запис") +
    '<div class="sheet-body sheet-form">' +
      '<label for="smWhen">Час</label>' +
      '<input type="datetime-local" id="smWhen" />' +
      '<div class="form-label" id="smMarksLabel">Позначки</div>' +
      '<div class="sm-marks" role="group" aria-labelledby="smMarksLabel">' +
        '<button type="button" class="sm-mark" data-mark="plus" aria-pressed="false" aria-label="Позначка «+»">+</button>' +
        '<button type="button" class="sm-mark sm-mark-s" data-mark="s" aria-pressed="false" aria-label="Позначка S">S</button>' +
      "</div>" +
      '<label for="smNote">Нотатка</label>' +
      '<input type="text" id="smNote" maxlength="200" placeholder="Необов\'язково" autocomplete="off" enterkeyhint="done" />' +
      '<div class="form-label">Країна</div>' +
      '<div id="smFormTz"></div>' +
      '<button type="button" class="sm-loc-row" id="smFormLoc"></button>' +
    "</div>" +
    '<div class="sheet-foot">' +
      '<button type="button" class="btn btn-primary btn-block" id="smFormSave">Записати</button>' +
    "</div>" +
  "</section>" +

  // Деталі запису
  '<section class="sheet sm-sheet" id="smLogSheet" role="dialog" aria-modal="true" aria-labelledby="smLogSheetTitle" tabindex="-1" hidden>' +
    SHEET_HEAD("smLogSheet", "Запис") +
    '<div class="sheet-body" id="smLogBody"></div>' +
    '<div class="sheet-foot sheet-actions-2">' +
      '<button type="button" class="btn btn-danger" id="smLogDel">Видалити</button>' +
      '<button type="button" class="btn btn-secondary" id="smLogEdit">Змінити</button>' +
    "</div>" +
  "</section>" +

  // Вибір країни
  '<section class="sheet sheet-tall sm-sheet" id="smPickSheet" role="dialog" aria-modal="true" aria-labelledby="smPickSheetTitle" tabindex="-1" hidden>' +
    SHEET_HEAD("smPickSheet", "Країна") +
    '<div class="sheet-body">' +
      '<input type="search" id="smPickSearch" placeholder="Пошук країни" autocomplete="off" aria-label="Пошук країни" />' +
      '<div class="opts sm-pick-list" id="smPickList" role="listbox" aria-label="Країни"></div>' +
    "</div>" +
    '<div class="sheet-foot">' +
      '<input type="text" id="smPickCity" maxlength="60" placeholder="Місто (необов\'язково)" autocomplete="off" aria-label="Місто" />' +
      '<button type="button" class="btn btn-primary btn-block" id="smPickOk">Готово</button>' +
    "</div>" +
  "</section>" +

  // Як рахуються коефіцієнти
  '<section class="sheet sm-sheet" id="smInfoSheet" role="dialog" aria-modal="true" aria-labelledby="smInfoSheetTitle" tabindex="-1" hidden>' +
    SHEET_HEAD("smInfoSheet", "Як рахуються коефіцієнти") +
    '<div class="sheet-body" id="smInfoBody"></div>' +
  "</section>" +

  // Код до медіа
  '<section class="sheet sm-sheet" id="smCodeSheet" role="dialog" aria-modal="true" aria-labelledby="smCodeSheetTitle" tabindex="-1" hidden>' +
    SHEET_HEAD("smCodeSheet", "Код до медіа") +
    '<div class="sheet-body">' +
      '<input type="password" id="smCode" class="sm-code" inputmode="numeric" autocomplete="off" maxlength="12" aria-label="Код" aria-describedby="smCodeErr" />' +
      '<p class="sm-code-err" id="smCodeErr" role="alert"></p>' +
    "</div>" +
    '<div class="sheet-foot">' +
      '<button type="button" class="btn btn-primary btn-block" id="smCodeOk">Відкрити</button>' +
    "</div>" +
  "</section>";

function _open(user) {
  _removeNow();
  _db = getFirestore(getApp());
  _uid = user.uid;
  _logs = [];
  _loaded = false;
  _loadError = false;
  _tab = "overview";
  _shown = PAGE;
  _hmSel = "";
  _opener = document.activeElement;

  const root = document.createElement("div");
  root.id = "smOverlay";
  root.className = "sm";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-labelledby", "smTitle");
  root.tabIndex = -1;
  root.innerHTML = SHELL;
  document.body.appendChild(root);
  _root = root;
  document.body.classList.add("sm-open");

  _bind();
  _renderOverview();
  _renderCountries();

  requestAnimationFrame(() => root.classList.add("show"));
  root.focus({ preventScroll: true });
  document.addEventListener("keydown", _onKey, true);

  // «Назад» на телефоні закриває Архів (і панелі в ньому), а не весь застосунок
  if (!_popBound) { _popBound = true; window.addEventListener("popstate", _onPop); }
  try { history.pushState({ smArchive: 1 }, ""); _histPushed = true; } catch (e) { _histPushed = false; }

  _listen();
}

function _listen() {
  const q = query(collection(_db, "private_logs"), orderBy("timestamp", "desc"), limit(500));
  _unsub = onSnapshot(q, (snap) => {
    _logs = snap.docs
      .map((d) => Object.assign({ id: d.id }, d.data()))
      .filter((l) => l.userId === _uid);
    _loaded = true;
    _loadError = false;
    _renderOverview();
    _renderCountries();
    // Відкритий запис видалили (тут чи з іншого пристрою) — панель деталей закриваємо
    if (_logId && _topSheet() && _topSheet().id === "smLogSheet") {
      if (!_logs.some((l) => l.id === _logId)) _closeSheet();
      else _fillLogSheet();
    }
  }, () => {
    _loaded = true;
    _loadError = true;
    _renderOverview();
    _renderCountries();
  });
}

// ================================================================
//  ПОДІЇ
// ================================================================
function _bind() {
  const root = _root;

  root.addEventListener("click", (e) => {
    const t = e.target;
    if (t.closest("[data-sm-close]")) { _close(); return; }
    if (t.closest("[data-sheet-close]")) { _closeSheet(); return; }
    const tab = t.closest("[data-tab]");
    if (tab) { _setTab(tab.dataset.tab); return; }
    if (t.closest("[data-add]")) { _openForm(null); return; }
    const row = t.closest("[data-log]");
    if (row) { _openLog(row.dataset.log); return; }
    if (t.closest("[data-more]")) { _shown += PAGE; _renderOverview(); return; }
    if (t.closest("[data-ai]")) { _copyAi(); return; }
    if (t.closest("[data-info]")) { _openInfo(); return; }
    const hm = t.closest(".sm-hm");
    if (hm) { _pickDay(hm, e); return; }
    if (t.closest("[data-loc-current]")) {
      _openPicker("Де я зараз", _getLoc(), (loc) => {
        _setLoc(loc);
        _renderCountries();
        _toast("Де я зараз: " + _locLabel(loc));
      });
      return;
    }
    const yes = t.closest("[data-tz-yes]");
    if (yes) {
      const loc = { cc: yes.dataset.tzYes, name: _countryName(yes.dataset.tzYes), city: "" };
      _setLoc(loc);
      if (_form && !_form.id) _form.loc = _normLoc(loc);
      _renderCountries();
      _fillFormLoc();
      _toast("Де я зараз: " + _locLabel(loc));
      return;
    }
    const no = t.closest("[data-tz-no]");
    if (no) {
      try { localStorage.setItem(LOC_HINT_OFF_KEY, no.dataset.tzNo); } catch (err) { /* noop */ }
      _renderCountries();
      _fillFormLoc();
    }
  });

  // Позначки «+» і S — перемикачі
  root.querySelectorAll(".sm-mark").forEach((b) => {
    b.addEventListener("click", () => b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true")));
  });
  root.querySelector("#smFormLoc").addEventListener("click", () => {
    if (!_form) return;
    _openPicker("Країна запису", _form.loc, (loc) => {
      _form.loc = loc;
      _fillFormLoc();
    });
  });
  root.querySelector("#smFormSave").addEventListener("click", _saveForm);
  root.querySelector("#smNote").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); _saveForm(); }
  });

  root.querySelector("#smLogEdit").addEventListener("click", () => {
    const id = _logId;
    _closeSheet();
    _openForm(id);
  });
  root.querySelector("#smLogDel").addEventListener("click", _deleteLog);

  // Вибір країни
  root.querySelector("#smPickList").addEventListener("click", (e) => {
    const b = e.target.closest("[data-cc]");
    if (!b || !_pick) return;
    if (b.dataset.cc !== _pick.sel.cc) root.querySelector("#smPickCity").value = "";
    _pick.sel = { cc: b.dataset.cc, name: b.dataset.name, city: "" };
    root.querySelectorAll("#smPickList .opt").forEach((x) => {
      const on = x === b;
      x.classList.toggle("active", on);
      x.setAttribute("aria-selected", String(on));
    });
    _syncPickCity();
  });
  root.querySelector("#smPickSearch").addEventListener("input", (e) => {
    const q = e.target.value.trim().toLocaleLowerCase("uk-UA");
    root.querySelectorAll("#smPickList .opt").forEach((x) => {
      x.hidden = !!q && x.dataset.name.toLocaleLowerCase("uk-UA").indexOf(q) === -1 && x.dataset.cc.toLowerCase() !== q;
    });
    root.querySelectorAll("#smPickList .sm-pick-sep").forEach((x) => { x.hidden = !!q; });
  });
  root.querySelector("#smPickOk").addEventListener("click", () => {
    if (!_pick) return;
    const city = root.querySelector("#smPickCity").value.trim();
    const loc = _normLoc({ cc: _pick.sel.cc, name: _pick.sel.name, city: _pick.sel.cc === HOME_CC ? "" : city });
    const cb = _pick.onPick;
    _pick = null;
    _closeSheet();
    cb(loc);
  });

  // Код до медіа
  root.querySelector("#smCodeOk").addEventListener("click", _submitCode);
  root.querySelector("#smCode").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); _submitCode(); }
  });

  root.querySelector("#smScrim").addEventListener("click", () => _closeSheet());

  // Свайп униз за ручку чи заголовок — закрити панель
  root.querySelectorAll(".sm-sheet").forEach((el) => {
    let y0 = null;
    let dy = 0;
    el.querySelectorAll(".sheet-handle, .sheet-head").forEach((h) => {
      h.addEventListener("touchstart", (e) => { y0 = e.touches[0].clientY; dy = 0; }, { passive: true });
      h.addEventListener("touchmove", (e) => {
        if (y0 === null) return;
        dy = Math.max(0, e.touches[0].clientY - y0);
        el.style.transform = dy ? "translateY(" + dy + "px)" : "";
      }, { passive: true });
      h.addEventListener("touchend", () => {
        el.style.transform = "";
        if (dy > 90 && _topSheet() === el) _closeSheet();
        y0 = null;
        dy = 0;
      });
    });
  });
}

function _onKey(e) {
  if (e.key !== "Escape" || !_root) return;
  e.stopPropagation();
  if (!_closeSheet()) _close();
}

function _setTab(id) {
  if (id === _tab) return;
  if (id === "media" && !_isMediaUnlocked()) {
    _openCode();
    return;
  }
  _showTab(id);
}

function _showTab(id) {
  _tab = id;
  _root.querySelectorAll(".sm-tabs [data-tab]").forEach((b) => {
    const on = b.dataset.tab === id;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
  });
  _root.querySelector("#smOverview").hidden = id !== "overview";
  _root.querySelector("#smCountries").hidden = id !== "countries";
  _root.querySelector("#smMedia").hidden = id !== "media";
  _root.querySelector("#smFoot").hidden = id === "media";
  if (id === "media") _initMedia();
  else if (_media) _media.stop();
  _root.scrollTop = 0;
}

// ================================================================
//  ПАНЕЛІ (стек: вибір країни відкривається над панеллю запису)
// ================================================================
const _topSheet = () => _sheets[_sheets.length - 1] || null;

function _openSheet(id) {
  const el = _root.querySelector("#" + id);
  if (!el || _sheets.includes(el)) return;
  _sheets.push(el);
  const z = 20 + _sheets.length * 2;
  el.style.zIndex = String(z);
  const scrim = _root.querySelector("#smScrim");
  scrim.style.zIndex = String(z - 1);
  scrim.classList.add("show");
  el.hidden = false;
  const body = el.querySelector(".sheet-body");
  if (body) body.scrollTop = 0;
  requestAnimationFrame(() => el.classList.add("open"));
  el.focus({ preventScroll: true });
}

// false — відкритих панелей немає
function _closeSheet() {
  const el = _sheets.pop();
  if (!el) return false;
  el.classList.remove("open");
  setTimeout(() => { if (!_sheets.includes(el)) el.hidden = true; }, 230);
  const scrim = _root.querySelector("#smScrim");
  const top = _topSheet();
  if (top) {
    scrim.style.zIndex = String(parseInt(top.style.zIndex, 10) - 1);
    top.focus({ preventScroll: true });
  } else {
    scrim.classList.remove("show");
    _root.focus({ preventScroll: true });
  }
  if (el.id === "smFormSheet") _form = null;
  if (el.id === "smLogSheet") { _logId = ""; _disarmDelete(); }
  if (el.id === "smPickSheet") _pick = null;
  return true;
}

// ================================================================
//  ОГЛЯД
// ================================================================
function _renderOverview() {
  const box = _root && _root.querySelector("#smOverview");
  if (!box) return;
  if (!_loaded) { box.innerHTML = '<div class="empty">Завантаження…</div>'; return; }
  if (_loadError) {
    box.innerHTML = '<div class="empty">Немає доступу до записів. Перевір правила Firestore для private_logs.</div>';
    return;
  }

  const normal = _normal();
  const hcCount = normal.filter(_isHC).length;
  const sCount = _logs.length - normal.length;
  const m = _metrics();

  // Стрік
  let sub = "записів ще немає";
  if (m.lastTs) sub = "від " + _dateTime(m.lastTs);
  else if (_logs.length) sub = "записів без «+» і S ще немає";
  const hero =
    '<section class="hero sm-hero">' +
      '<div class="hero-label">Стрік</div>' +
      '<div class="hero-value"><span class="tnum">' + m.S + '</span> <span class="sm-hero-unit">' + _pluralDays(m.S) + "</span></div>" +
      '<div class="hero-sub tnum">' + _esc(sub) + "</div>" +
    "</section>";

  const stat = (label, value) =>
    '<div class="stat"><div class="stat-label">' + label + '</div><div class="stat-value tnum">' + value + "</div></div>";
  const stats =
    '<div class="card sm-stats' + (sCount ? "" : " sm-stats-2") + '">' +
      stat("Усього", normal.length) +
      stat("З «+»", hcCount) +
      (sCount ? stat("S", sCount) : "") +
    "</div>";

  box.innerHTML = hero + stats + _heatmapHtml(normal) + _coefHtml(m) + _journalHtml();
}

// --- Теплокарта: 36 тижнів, тиждень з понеділка, один колір різної насиченості ---
function _heatmapHtml(normal) {
  _byDay = {};
  normal.forEach((l) => {
    const k = _dayKey(l.timestamp);
    (_byDay[k] = _byDay[k] || []).push(l);
  });

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const dow = (today.getDay() + 6) % 7; // пн = 0
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - dow - (HEAT_WEEKS - 1) * 7);

  let cells = "";
  let months = "";
  for (let c = 0; c < HEAT_WEEKS; c++) {
    for (let r = 0; r < 7; r++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + c * 7 + r);
      // Місяць підписуємо над тижнем, де його перше число
      if (d.getDate() === 1 && d <= today) {
        months += '<span style="grid-column:' + (c + 1) + " / span " + Math.min(4, HEAT_WEEKS - c) + '">' + MONTHS_SHORT[d.getMonth()] + "</span>";
      }
      if (d > today) { cells += '<i class="sm-hm-c sm-hm-future"></i>'; continue; }
      const key = _dayKey(d.getTime());
      const n = (_byDay[key] || []).length;
      const lvl = Math.min(n, 4);
      cells += '<i class="sm-hm-c l' + lvl + (key === _hmSel ? " sel" : "") + '" data-d="' + key + '"></i>';
    }
  }
  const legend = [0, 1, 2, 3, 4].map((l) => '<i class="sm-hm-c l' + l + '"></i>').join("");

  return '<section class="card sm-hm-card">' +
    '<div class="sm-card-head">' +
      '<h3 class="card-title">Активність</h3>' +
      '<span class="sm-hm-legend" aria-hidden="true">0 ' + legend + " 4+</span>" +
    "</div>" +
    '<div class="sm-hm-months" aria-hidden="true">' + months + "</div>" +
    '<div class="sm-hm" role="img" aria-label="Записи по днях за ' + HEAT_WEEKS + ' тижнів">' + cells + "</div>" +
    '<p class="sm-hm-day" id="smHmDay" aria-live="polite">' + (_hmSel ? _esc(_hmDetail(_hmSel)) : "Натисни на день, щоб побачити записи") + "</p>" +
  "</section>";
}

function _hmDetail(key) {
  const d = _keyDate(key);
  const label = WD[d.getDay()] + ", " + _dateLong(d);
  const list = _byDay[key] || [];
  if (!list.length) return label + " — без записів";
  const hc = list.filter(_isHC).length;
  const notes = list.map(_noteText).filter(Boolean);
  return label + " — " + list.length + " " + _pluralLogs(list.length) +
    (hc ? ", з «+» " + hc : "") +
    (notes.length ? " · " + notes.join("; ") : "");
}

// Тап по теплокарті: клітинка за координатами, тож влучати в 7-піксельний квадрат не треба
function _pickDay(grid, e) {
  const r = grid.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const col = Math.min(HEAT_WEEKS - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * HEAT_WEEKS)));
  const row = Math.min(6, Math.max(0, Math.floor(((e.clientY - r.top) / r.height) * 7)));
  const cell = grid.children[col * 7 + row];
  if (!cell || !cell.dataset.d) return;
  _hmSel = cell.dataset.d;
  grid.querySelectorAll(".sel").forEach((x) => x.classList.remove("sel"));
  cell.classList.add("sel");
  const out = _root.querySelector("#smHmDay");
  if (out) out.textContent = _hmDetail(_hmSel);
}

// --- Коефіцієнти ---
function _coefHtml(m) {
  const coef = (name, desc, v) =>
    '<div class="sm-coef">' +
      '<div class="sm-coef-name">' + name + "</div>" +
      '<div class="sm-coef-val tnum ' + _signClass(v) + '">' + _num2(v) + "</div>" +
      '<div class="sm-coef-desc">' + desc + "</div>" +
    "</div>";
  return '<section class="card sm-coef-card">' +
    '<div class="sm-card-head">' +
      '<h3 class="card-title">Коефіцієнти</h3>' +
      '<button type="button" class="icon-btn icon-btn-sm" data-info aria-label="Як рахуються коефіцієнти">' + ICON.info + "</button>" +
    "</div>" +
    '<div class="sm-coefs">' +
      coef("K<sub>ns</sub>", "Нейронна стабільність", m.K_ns) +
      coef("R<sub>dop</sub>", "Дофамінова резистентність", m.R_dop) +
    "</div>" +
    '<button type="button" class="link-btn sm-ai" data-ai>Скопіювати дані для ШІ</button>' +
  "</section>";
}

function _openInfo() {
  const m = _metrics();
  const row = (k, v) => "<div><dt>" + k + '</dt><dd class="tnum">' + v + "</dd></div>";
  _root.querySelector("#smInfoBody").innerHTML =
    '<dl class="ent-meta sm-info-vals">' +
      row("S — днів від останнього запису без «+» і S", m.S) +
      row("D — днів без жодного запису", m.D_clean + " з " + m.D_total) +
      row("R₇ — записів без «+» за 7 днів", m.R7) +
      row("S<sub>avg</sub> — середній проміжок, днів", _num2(m.S_avg)) +
    "</dl>" +
    '<div class="sm-formula">K<sub>ns</sub> = (D / D<sub>total</sub>)² · √S · 10 − R₇ · 15' +
      ' = <b class="' + _signClass(m.K_ns) + '">' + _num2(m.K_ns) + "</b></div>" +
    '<div class="sm-formula">R<sub>dop</sub> = ln(S + 1) · (D / D<sub>total</sub>) / 1,5 − R₇ / (S<sub>avg</sub> + 1) · 10' +
      ' = <b class="' + _signClass(m.R_dop) + '">' + _num2(m.R_dop) + "</b></div>" +
    '<p class="hint sm-info-note">Більше — краще. D рахується за останні ' + m.D_total + " " + _pluralDays(m.D_total) +
      " (не більше 252); у D входять і записи з «+», у S, R₇ і S<sub>avg</sub> — ні. Записи S у розрахунок не входять.</p>";
  _openSheet("smInfoSheet");
}

// Текст для ШІ — з тими самими числами, що на екрані
function _copyAi() {
  const m = _metrics();
  const normal = _normal();
  const hc = normal.filter(_isHC).length;
  const sCount = _logs.length - normal.length;
  const last10 = normal.slice(0, 10).map((l) => {
    const d = new Date(l.timestamp);
    return _pad(d.getDate()) + "." + _pad(d.getMonth() + 1) + " " + _time(l.timestamp) + (_isHC(l) ? " [+]" : "");
  }).join("\n");
  const f = (v) => _num2(v).replace("−", "-");

  const text = "Дій як нейробіолог. Проаналізуй мої дані.\n" +
    "Метрики: K_ns=" + f(m.K_ns) + ", R_dop=" + f(m.R_dop) + " (більше — краще), " +
    "Всього записів " + normal.length + ", з них з обтяженням (+) " + hc +
    (sCount ? ", окремих S-записів: " + sCount : "") + ".\n" +
    "Як рахуються: S — днів від останнього запису без (+); D — днів без жодного запису з " + m.D_total +
    " (тут " + m.D_clean + "); R7 — записів без (+) за 7 днів (" + m.R7 + "); S_avg — середній проміжок між записами без (+), днів (" + f(m.S_avg) + ").\n" +
    "K_ns = (D/D_total)^2 · √S · 10 − R7 · 15; R_dop = ln(S+1) · (D/D_total)/1,5 − R7/(S_avg+1) · 10.\n" +
    "Стрік (днів без зривів): " + m.S + "\n" +
    "Останні 10 записів:\n" + (last10 || "—") + "\n\n" +
    "Завдання: Дай коротку критичну, суху оцінку мого стану. Вкажи на слабкість, якщо динаміка негативна. Без дипломатії.";

  const done = () => _toast("Скопійовано — встав у чат з ШІ");
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => _fallbackCopy(text, done));
  } else {
    _fallbackCopy(text, done);
  }
}

function _fallbackCopy(text, done) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
  document.body.removeChild(ta);
  if (ok) done();
  else _toast("Не вдалось скопіювати", "err");
}

// --- Журнал по місяцях, як у Тренуваннях ---
function _journalHtml() {
  if (!_logs.length) {
    return '<section class="sm-journal"><h3 class="section-title">Записи</h3>' +
      '<div class="card empty">Записів ще немає. Перший — кнопкою «Записати» внизу.</div></section>';
  }
  const list = _logs.slice(0, _shown);
  const months = new Map();
  list.forEach((l) => {
    const d = new Date(l.timestamp);
    const key = d.getFullYear() + "-" + _pad(d.getMonth() + 1);
    if (!months.has(key)) months.set(key, []);
    const loc = _locOfLog(l);
    const abroad = loc.cc !== HOME_CC;
    const badges =
      (_isS(l) ? '<span class="sm-badge sm-badge-s">S</span>' : "") +
      (_isHC(l) ? '<span class="sm-badge sm-badge-plus">+</span>' : "");
    const note = _noteText(l);
    months.get(key).push(
      '<button type="button" class="row sm-row" data-log="' + _esc(l.id) + '">' +
        '<span class="row-day"><b>' + d.getDate() + "</b><small>" + WD[d.getDay()] + "</small></span>" +
        '<span class="row-main">' +
          '<span class="row-src"><span class="tnum">' + _time(l.timestamp) + "</span>" + badges + "</span>" +
          (note ? '<span class="row-note">' + _esc(note) + "</span>" : "") +
        "</span>" +
        '<span class="row-amt">' + (abroad ? '<span class="sm-flag" title="' + _esc(loc.name) + '">' + _flag(loc.cc) + "</span>" : "") + "</span>" +
      "</button>"
    );
  });

  // Кількість у заголовку місяця — за весь місяць, а не лише показану частину
  const perMonth = {};
  _logs.forEach((l) => {
    const d = new Date(l.timestamp);
    const key = d.getFullYear() + "-" + _pad(d.getMonth() + 1);
    perMonth[key] = (perMonth[key] || 0) + 1;
  });

  let html = "";
  months.forEach((rows, key) => {
    const [y, mo] = key.split("-").map(Number);
    const title = MONTHS[mo - 1] + (y !== new Date().getFullYear() ? " " + y : "");
    html += '<section class="month">' +
      '<div class="month-head"><span class="month-name">' + title + '</span><span class="month-count">' +
        perMonth[key] + " " + _pluralLogs(perMonth[key]) + "</span></div>" +
      '<div class="month-rows">' + rows.join("") + "</div>" +
    "</section>";
  });
  const rest = _logs.length - list.length;
  const more = rest > 0
    ? '<button type="button" class="btn btn-secondary btn-block load-more-btn" data-more>Показати ще ' + Math.min(rest, PAGE) + "</button>"
    : "";
  return '<section class="sm-journal"><h3 class="section-title">Записи</h3><div class="journal-list">' + html + "</div>" + more + "</section>";
}

// ================================================================
//  ДЕТАЛІ ЗАПИСУ
// ================================================================
function _openLog(id) {
  if (!_logs.some((l) => l.id === id)) return;
  _logId = id;
  _disarmDelete();
  _fillLogSheet();
  _openSheet("smLogSheet");
}

function _fillLogSheet() {
  const l = _logs.find((x) => x.id === _logId);
  if (!l) return;
  const d = new Date(l.timestamp);
  const marks = [_isHC(l) ? "+" : "", _isS(l) ? "S" : ""].filter(Boolean).join(", ") || "немає";
  const loc = _locOfLog(l);
  const rows = [
    ["Дата", _esc(_dateLong(d) + ", " + WD[d.getDay()])],
    ["Позначки", _esc(marks)],
    _noteText(l) ? ["Нотатка", _esc(_noteText(l))] : null,
    ["Країна", _esc(_locLabel(loc)) + (loc.cc === HOME_CC ? ' <span class="muted">вдома</span>' : "")],
  ].filter(Boolean);
  _root.querySelector("#smLogSheetTitle").textContent = "Запис";
  _root.querySelector("#smLogBody").innerHTML =
    '<div class="ent-val tnum">' + _time(l.timestamp) + "</div>" +
    '<dl class="ent-meta">' + rows.map((r) => "<div><dt>" + r[0] + "</dt><dd>" + r[1] + "</dd></div>").join("") + "</dl>";
}

// Видалення — другим дотиком протягом 4 с, без системного вікна
function _deleteLog() {
  const btn = _root.querySelector("#smLogDel");
  if (!_delArmed) {
    btn.textContent = "Точно видалити?";
    btn.classList.add("sm-armed");
    _delArmed = setTimeout(_disarmDelete, 4000);
    return;
  }
  const id = _logId;
  _disarmDelete();
  _closeSheet();
  _fastWrite(deleteDoc(doc(_db, "private_logs", id)))
    .then((res) => _toast("Видалено" + (res === "slow" ? " · офлайн, синхронізується пізніше" : "")))
    .catch((e) => _toast("Помилка видалення: " + (e.code || e.message), "err"));
}

function _disarmDelete() {
  clearTimeout(_delArmed);
  _delArmed = 0;
  const btn = _root && _root.querySelector("#smLogDel");
  if (btn) {
    btn.textContent = "Видалити";
    btn.classList.remove("sm-armed");
  }
}

// ================================================================
//  ПАНЕЛЬ ЗАПИСУ (новий і редагування — одна форма замість «Зараз» і «Вручну»)
// ================================================================
function _openForm(id) {
  const l = id ? _logs.find((x) => x.id === id) : null;
  if (id && !l) return;
  const ts0 = l ? l.timestamp : _nowRounded();
  // when0/ts0: час не чіпали — при збереженні лишається точний час запису (з секундами)
  _form = { id: l ? l.id : null, loc: l ? _locOfLog(l) : _getLoc(), when0: _localInput(ts0), ts0 };
  const root = _root;
  root.querySelector("#smFormSheetTitle").textContent = l ? "Зміна запису" : "Новий запис";
  root.querySelector("#smFormSave").textContent = l ? "Зберегти" : "Записати";
  root.querySelector("#smWhen").value = _form.when0;
  root.querySelector("#smNote").value = l ? _noteText(l) : "";
  root.querySelector('[data-mark="plus"]').setAttribute("aria-pressed", String(l ? _isHC(l) : false));
  root.querySelector('[data-mark="s"]').setAttribute("aria-pressed", String(l ? _isS(l) : false));
  _fillFormLoc();
  _openSheet("smFormSheet");
}

function _fillFormLoc() {
  if (!_root || !_form) return;
  const loc = _normLoc(_form.loc);
  _root.querySelector("#smFormLoc").innerHTML =
    '<span class="sm-loc-flag">' + _flag(loc.cc) + "</span>" +
    '<span class="sm-loc-name">' + _esc(loc.name) + (loc.cc !== HOME_CC && loc.city ? " · " + _esc(loc.city) : "") +
      (loc.cc === HOME_CC ? ' <span class="muted">вдома</span>' : "") + "</span>" +
    ICON.chev;
  // Підказка з часовим поясом — лише для нового запису: при редагуванні країна вже відома
  const hint = !_form.id ? _locHint() : null;
  _root.querySelector("#smFormTz").innerHTML = hint ? _tzHintHtml(hint) : "";
}

function _tzHintHtml(hint) {
  return '<div class="sm-tz">' +
    '<span class="sm-tz-text">Часовий пояс телефона — ' + _flag(hint.cc) + " " + _esc(_countryName(hint.cc)) + ". " +
      (hint.cc === HOME_CC ? "Ти вже вдома?" : "Ти зараз там?") + "</span>" +
    '<span class="sm-tz-btns">' +
      '<button type="button" class="btn btn-secondary sm-tz-btn" data-tz-yes="' + hint.cc + '">Так</button>' +
      '<button type="button" class="btn btn-ghost sm-tz-btn" data-tz-no="' + _esc(hint.key) + '">Ні</button>' +
    "</span>" +
  "</div>";
}

async function _saveForm() {
  if (!_form) return;
  const root = _root;
  const btn = root.querySelector("#smFormSave");
  if (btn.disabled) return;
  const when = root.querySelector("#smWhen").value;
  const ts = when === _form.when0 ? _form.ts0 : (when ? new Date(when).getTime() : NaN);
  if (!Number.isFinite(ts)) {
    _toast("Вкажи дату й час", "err");
    root.querySelector("#smWhen").focus();
    return;
  }
  const plus = root.querySelector('[data-mark="plus"]').getAttribute("aria-pressed") === "true";
  const isS = root.querySelector('[data-mark="s"]').getAttribute("aria-pressed") === "true";
  const note = root.querySelector("#smNote").value.trim();
  const loc = _normLoc(_form.loc);
  const id = _form.id;

  btn.disabled = true;
  try {
    let res;
    if (id) {
      const upd = { timestamp: ts, note, is_hardcore: plus, is_s: isS };
      Object.assign(upd, loc.cc === HOME_CC
        ? { country: deleteField(), country_code: deleteField(), city: deleteField() }
        : _locFields(loc));
      res = await _fastWrite(updateDoc(doc(_db, "private_logs", id), upd));
    } else {
      res = await _fastWrite(setDoc(doc(collection(_db, "private_logs")), Object.assign({
        timestamp: ts, type: "reset", note, is_hardcore: plus, is_s: isS, userId: _uid,
      }, _locFields(loc))));
    }
    _closeSheet();
    _toast((id ? "Збережено" : "Записано") +
      (loc.cc !== HOME_CC ? " · " + _locLabel(loc) : "") +
      (res === "slow" ? " · офлайн, синхронізується пізніше" : ""));
  } catch (e) {
    _toast("Помилка: " + (e.code || e.message), "err");
  } finally {
    btn.disabled = false;
  }
}

// ================================================================
//  ВИБІР КРАЇНИ
// ================================================================
function _openPicker(title, initial, onPick) {
  const sel = _normLoc(initial);
  _pick = { sel, onPick };
  const root = _root;
  root.querySelector("#smPickSheetTitle").textContent = title;

  // Угорі — дім і нещодавні країни із записів
  const recent = [];
  _logs.forEach((l) => {
    const cc = l.country_code ? String(l.country_code).toUpperCase() : "";
    if (cc && cc !== HOME_CC && recent.indexOf(cc) === -1 && recent.length < 5) recent.push(cc);
  });
  const cur = _getLoc().cc;
  if (cur !== HOME_CC && recent.indexOf(cur) === -1) recent.unshift(cur);
  if (sel.cc !== HOME_CC && recent.indexOf(sel.cc) === -1) recent.unshift(sel.cc);
  const top = [HOME_CC].concat(recent);
  const rest = COUNTRY_LIST.filter((c) => top.indexOf(c[0]) === -1)
    .sort((a, b) => a[1].localeCompare(b[1], "uk"));

  const opt = (cc, name) => {
    const on = cc === sel.cc;
    return '<button type="button" class="opt' + (on ? " active" : "") + '" role="option" aria-selected="' + on + '" data-cc="' + cc + '" data-name="' + _esc(name) + '">' +
      '<span class="sm-pick-flag">' + _flag(cc) + '</span><span class="opt-name">' + _esc(name) + "</span>" + ICON.check + "</button>";
  };
  root.querySelector("#smPickList").innerHTML =
    top.map((cc) => opt(cc, _countryName(cc))).join("") +
    '<div class="sm-pick-sep" role="presentation"></div>' +
    rest.map((c) => opt(c[0], c[1])).join("");
  root.querySelector("#smPickSearch").value = "";
  root.querySelector("#smPickCity").value = sel.cc !== HOME_CC ? sel.city : "";
  _syncPickCity();
  _openSheet("smPickSheet");
  const act = root.querySelector("#smPickList .opt.active");
  if (act) setTimeout(() => act.scrollIntoView({ block: "nearest" }), 260);
}

function _syncPickCity() {
  if (!_pick) return;
  _root.querySelector("#smPickCity").hidden = _pick.sel.cc === HOME_CC;
}

// ================================================================
//  КРАЇНИ
// ================================================================
function _renderCountries() {
  const box = _root && _root.querySelector("#smCountries");
  if (!box) return;
  const loc = _getLoc();
  const hint = _locHint();
  const here =
    '<button type="button" class="card sm-here" data-loc-current>' +
      '<span class="sm-here-flag">' + _flag(loc.cc) + "</span>" +
      '<span class="sm-here-main">' +
        '<span class="stat-label">Де я зараз</span>' +
        '<span class="sm-here-name">' + _esc(loc.name) + (loc.cc !== HOME_CC && loc.city ? " · " + _esc(loc.city) : "") +
          (loc.cc === HOME_CC ? ' <span class="muted">вдома</span>' : "") + "</span>" +
      "</span>" +
      ICON.chev +
    "</button>" +
    (hint ? _tzHintHtml(hint) : "");

  if (!_loaded) { box.innerHTML = here + '<div class="empty">Завантаження…</div>'; return; }
  if (_loadError) { box.innerHTML = here + '<div class="empty">Немає доступу до записів.</div>'; return; }

  const total = _logs.length;
  const abroad = _logs.filter((l) => l.country_code && String(l.country_code).toUpperCase() !== HOME_CC);
  if (!abroad.length) {
    box.innerHTML = here +
      '<div class="card empty sm-cn-empty">' +
        '<div class="sm-cn-empty-title">Поки лише вдома</div>' +
        "<p>Країну новому запису ставить «Де я зараз». Країну вже зробленого запису можна змінити в його панелі." +
        (total ? " Усі " + total + " " + _pluralLogs(total) + " — домашні." : "") + "</p>" +
      "</div>";
    return;
  }

  const byCc = {};
  abroad.forEach((l) => {
    const cc = String(l.country_code).toUpperCase();
    const g = byCc[cc] || (byCc[cc] = { cc, name: l.country || _countryName(cc), count: 0, first: l.timestamp, last: l.timestamp, cities: {} });
    g.count++;
    if (l.timestamp < g.first) g.first = l.timestamp;
    if (l.timestamp > g.last) g.last = l.timestamp;
    if (l.city) g.cities[l.city] = (g.cities[l.city] || 0) + 1;
  });
  const list = Object.values(byCc).sort((a, b) => b.count - a.count);
  const max = list[0].count;
  const home = total - abroad.length;
  const pct = total ? Math.round((abroad.length / total) * 100) : 0;
  const stat = (label, value) =>
    '<div class="stat"><div class="stat-label">' + label + '</div><div class="stat-value tnum">' + value + "</div></div>";

  const rows = list.map((g) => {
    const share = total ? Math.round((g.count / total) * 100) : 0;
    const cities = Object.keys(g.cities).sort((a, b) => g.cities[b] - g.cities[a]).slice(0, 3).join(", ");
    const fmt = (ts) => { const d = new Date(ts); return _pad(d.getDate()) + "." + _pad(d.getMonth() + 1) + "." + String(d.getFullYear()).slice(2); };
    return '<div class="sm-cn-row">' +
      '<div class="sm-cn-top">' +
        '<span class="sm-cn-flag">' + _flag(g.cc) + "</span>" +
        '<span class="sm-cn-name">' + _esc(g.name) + "</span>" +
        '<span class="sm-cn-count tnum">' + g.count + " " + _pluralLogs(g.count) + "</span>" +
      "</div>" +
      '<div class="sm-cn-bar"><div class="sm-cn-fill" style="width:' + Math.max(2, Math.round((g.count / max) * 100)) + '%"></div></div>' +
      '<div class="sm-cn-meta tnum">' +
        fmt(g.first) + (g.last !== g.first ? " — " + fmt(g.last) : "") + " · " + share + "% від усіх" +
        (cities ? " · " + _esc(cities) : "") +
      "</div>" +
    "</div>";
  }).join("");

  box.innerHTML = here +
    '<div class="card sm-stats">' +
      stat("Країн", list.length) + stat("За кордоном", abroad.length) + stat("Від усіх", pct + "%") +
    "</div>" +
    '<p class="hint sm-cn-home">Удома — ' + home + " " + _pluralLogs(home) + "</p>" +
    '<div class="card sm-cn-list">' + rows + "</div>";
}

// ================================================================
//  МЕДІА
// ================================================================
function _isMediaUnlocked() {
  if (_mediaUnlocked) return true;
  try { return sessionStorage.getItem(MEDIA_OK_KEY) === "1"; } catch (e) { return false; }
}
function _rememberMediaUnlock() {
  _mediaUnlocked = true;
  try { sessionStorage.setItem(MEDIA_OK_KEY, "1"); } catch (e) { /* noop */ }
}

function _openCode() {
  const input = _root.querySelector("#smCode");
  input.value = "";
  _root.querySelector("#smCodeErr").textContent = "";
  _openSheet("smCodeSheet");
  setTimeout(() => input.focus(), 240);
}

function _submitCode() {
  const input = _root.querySelector("#smCode");
  if (input.value.trim() === MEDIA_PASS) {
    _rememberMediaUnlock();
    _closeSheet();
    _showTab("media");
    return;
  }
  _root.querySelector("#smCodeErr").textContent = "Невірний код";
  input.value = "";
  input.focus();
}

// Гортання: свайп, дотик по краях, крапки. Відео вантажаться лише при показі.
// Звук вимкнений за замовчуванням і сам вимикається після 34 с без дотиків.
function _initMedia() {
  const box = _root.querySelector("#smMedia");
  if (_media) { _media.resume(); return; }

  const isVideo = (u) => /\.(mp4|webm|mov|m4v)(\?.*)?$/i.test(u);
  const hasVideo = MEDIA_FILES.some(isVideo);
  const frame = (u, i) => isVideo(u)
    ? '<div class="sm-frame' + (i === 0 ? " active" : "") + '" data-src="' + _esc(u) + '"><div class="sm-spinner"></div>' +
        '<video class="sm-img" loop muted playsinline preload="none"></video></div>'
    : '<div class="sm-frame' + (i === 0 ? " active" : "") + '" data-img="' + _esc(u) + '"><div class="sm-spinner"></div>' +
        '<img class="sm-img" alt="" draggable="false" /></div>';

  box.innerHTML =
    '<div class="sm-track" id="smTrack">' + MEDIA_FILES.map(frame).join("") + "</div>" +
    '<div class="sm-media-bar">' +
      '<div class="sm-dots">' + MEDIA_FILES.map((_, i) =>
        '<button type="button" class="sm-dot' + (i === 0 ? " active" : "") + '" data-i="' + i + '" aria-label="' + (i + 1) + " з " + MEDIA_FILES.length + '"></button>').join("") +
      "</div>" +
      (hasVideo ? '<button type="button" class="icon-btn icon-btn-sm sm-sound" id="smSound" aria-pressed="false" aria-label="Звук">' + ICON.soundOff + "</button>" : "") +
    "</div>";

  const track = box.querySelector("#smTrack");
  const frames = Array.from(box.querySelectorAll(".sm-frame"));
  const dots = Array.from(box.querySelectorAll(".sm-dot"));
  const sound = box.querySelector("#smSound");
  let current = 0;
  let muted = true;
  let muteTimer = 0;
  let x0 = 0;
  let dx = 0;
  let dragging = false;

  frames.forEach((f) => {
    const el = f.querySelector(".sm-img");
    el.addEventListener(el.tagName === "VIDEO" ? "canplay" : "load", () => f.classList.add("loaded"));
    el.addEventListener("error", () => f.classList.add("error"));
  });

  // Картинка чи відео — лише коли кадр показують (і сусідній наперед)
  const load = (i) => {
    const f = frames[i];
    if (!f) return;
    const v = f.querySelector("video");
    if (v && !v.getAttribute("src") && f.dataset.src) v.src = f.dataset.src;
    const img = f.querySelector("img");
    if (img && !img.getAttribute("src") && f.dataset.img) img.src = f.dataset.img;
  };
  const applyMute = () => {
    frames.forEach((f) => { const v = f.querySelector("video"); if (v) v.muted = muted; });
    if (sound) {
      sound.innerHTML = muted ? ICON.soundOff : ICON.soundOn;
      sound.setAttribute("aria-pressed", String(!muted));
      sound.setAttribute("aria-label", muted ? "Увімкнути звук" : "Вимкнути звук");
      sound.classList.toggle("on", !muted);
    }
  };
  const touch = () => {
    clearTimeout(muteTimer);
    if (!muted) muteTimer = setTimeout(() => { muted = true; applyMute(); }, MEDIA_MUTE_AFTER);
  };
  const play = () => {
    const v = frames[current].querySelector("video");
    if (!v) return;
    v.muted = muted;
    v.currentTime = 0;
    v.play().catch(() => {});
  };
  const goTo = (i) => {
    const n = frames.length;
    i = (i + n) % n;
    const pv = frames[current].querySelector("video");
    if (pv) { pv.pause(); pv.currentTime = 0; }
    frames[current].classList.remove("active");
    dots[current].classList.remove("active");
    current = i;
    frames[current].classList.add("active");
    dots[current].classList.add("active");
    load(current);
    load((current + 1) % n);
    play();
    touch();
  };

  if (sound) {
    sound.addEventListener("click", (e) => {
      e.stopPropagation();
      muted = !muted;
      applyMute();
      touch();
    });
  }
  track.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; dx = 0; dragging = true; touch(); }, { passive: true });
  track.addEventListener("touchmove", (e) => { if (dragging) dx = e.touches[0].clientX - x0; }, { passive: true });
  track.addEventListener("touchend", () => {
    if (!dragging) return;
    dragging = false;
    if (Math.abs(dx) > 45) goTo(current + (dx < 0 ? 1 : -1));
  }, { passive: true });
  track.addEventListener("click", (e) => {
    if (Math.abs(dx) > 8) { dx = 0; return; }
    const r = track.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    if (x < 0.3) goTo(current - 1);
    else if (x > 0.7) goTo(current + 1);
    touch();
  });
  track.addEventListener("contextmenu", (e) => e.preventDefault());
  dots.forEach((d) => d.addEventListener("click", () => goTo(parseInt(d.dataset.i, 10))));

  load(0);
  load(1);
  play();

  _media = {
    stop() {
      clearTimeout(muteTimer);
      muted = true;
      applyMute();
      frames.forEach((f) => { const v = f.querySelector("video"); if (v) { v.pause(); v.currentTime = 0; } });
    },
    resume() { play(); },
  };
}

// ================================================================
//  ЗАКРИТТЯ, «НАЗАД», 404
// ================================================================
function _onPop() {
  if (_ignorePop > 0) { _ignorePop--; return; }
  if (!_root || !_histPushed) return;
  // Спершу закриваємо панель усередині — Архів лишається
  if (_sheets.length) {
    _closeSheet();
    try { history.pushState({ smArchive: 1 }, ""); } catch (e) { _histPushed = false; }
    return;
  }
  _histPushed = false;
  _close(true);
}

function _close(fromPop) {
  const el = _root;
  if (!el) return;
  if (fromPop !== true && _histPushed) {
    _histPushed = false;
    _ignorePop++;
    try { history.back(); } catch (e) { _ignorePop--; }
  }
  if (_media) _media.stop();
  _media = null;
  if (_unsub) { _unsub(); _unsub = null; }
  clearTimeout(_delArmed);
  _delArmed = 0;
  document.removeEventListener("keydown", _onKey, true);
  document.body.classList.remove("sm-open");
  _root = null;
  _sheets = [];
  _form = null;
  _pick = null;
  _logId = "";
  el.classList.remove("show");
  setTimeout(() => el.remove(), 220);
  // Кнопка в уже закритому бічному меню — фокус туди не повертаємо
  if (_opener && document.contains(_opener) && !_opener.closest("#sideMenu")) _opener.focus({ preventScroll: true });
  _opener = null;
}

// Повторне відкриття, поки старе вікно ще згасає
function _removeNow() {
  const old = document.getElementById("smOverlay");
  if (old) old.remove();
}

function _show404() {
  _removeNow();
  const o = document.createElement("div");
  o.id = "smOverlay";
  o.className = "sm sm-404";
  o.innerHTML = '<p class="sm-404-code">404</p><p class="sm-404-msg">Not Found</p>';
  const close = () => { o.classList.remove("show"); setTimeout(() => o.remove(), 220); };
  o.addEventListener("click", close);
  document.body.appendChild(o);
  requestAnimationFrame(() => o.classList.add("show"));
  setTimeout(close, 2500);
}
