// ================================================================
//  shooting_module/shooting.js — Стрільба: журнал набоїв і гранат,
//  статистика, довідник вогневої підготовки
//  Firestore (структура та сама, що й раніше):
//    shooting_logs  { date, weapon, caliber, ammo_type, count, timestamp, userId,
//                     createdAt, updatedAt?, kind? }  kind: "grenade" — гранати
//                     (weapon = назва гранати, ammo_type = тип, caliber порожній);
//                     без kind — набої
//    shooting_specs { type: 'weapon'|'ammo'|'grenade', key, userId, updatedAt, ...поля ТТХ }
// ================================================================

import { firebaseConfig } from "../firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import {
  collection, doc, setDoc, updateDoc, deleteDoc, onSnapshot,
  query, orderBy, limit, deleteField,
  initializeFirestore, persistentLocalCache,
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
//  РЯДОК СТАНУ під шапкою
// ================================================================
const _statusEl = $("status");
let _pending = false;     // є записи, які ще не дійшли до хмари
function _setStatus(text, kind) {
  _statusEl.textContent = text;
  _statusEl.className = "status" + (kind ? " status-" + kind : "");
}
function _statusIdle() {
  if (_loadErr) _setStatus("Немає доступу до журналу — перевір правила Firestore", "err");
  else if (navigator.onLine === false) _setStatus("Офлайн — синхронізується, коли буде мережа", "warn");
  else if (!_loaded) _setStatus("Завантаження журналу…", "");
  else if (_pending) _setStatus("Синхронізація…", "");
  else _setStatus("Синхронізовано", "ok");
}
window.addEventListener("online", () => { if (_started) _statusIdle(); });
window.addEventListener("offline", () => { if (_started) _statusIdle(); });

// ================================================================
//  ПОЛЯ ТТХ — структура; значення вводиш сам або береш із довідника
// ================================================================
const WEAPON_TTX_FIELDS = [
  ["caliber_mm", "Калібр, мм"],
  ["sight_range_m", "Прицільна дальність, м"],
  ["direct_shot_range_m", "Дальність прямого пострілу, м"],
  ["rate_of_fire", "Темп стрільби, постр/хв"],
  ["combat_rate", "Бойова швидкострільність, постр/хв"],
  ["muzzle_velocity", "Початкова швидкість кулі, м/с"],
  ["lethal_range_m", "Дальність убійної дії кулі, м"],
  ["max_range_m", "Максимальна дальність польоту кулі, м"],
  ["weight_kg", "Вага, кг"],
];
const AMMO_TTX_FIELDS = [
  ["bullet_diameter_mm", "Діаметр кулі, мм"],
  ["cartridge_mass_g", "Маса патрона, г"],
  ["bullet_mass_g", "Маса кулі, г"],
  ["powder_mass_g", "Маса порохового заряду, г"],
  ["v0_ms", "Початкова швидкість, м/с"],
  ["e0_j", "Дульна енергія, Дж"],
];
const GRENADE_TTX_FIELDS = [
  ["mass_g", "Маса гранати, г"],
  ["explosive_g", "Маса вибухової речовини, г"],
  ["lethal_radius_m", "Радіус убійної дії, м"],
  ["throw_range_m", "Дальність кидка, м"],
  ["fuse_delay_s", "Час горіння запалу, с"],
];
function _ttxFields(kind) {
  if (kind === "weapon") return WEAPON_TTX_FIELDS;
  if (kind === "grenade") return GRENADE_TTX_FIELDS;
  return AMMO_TTX_FIELDS;
}
// «Темп стрільби, постр/хв» → ["Темп стрільби", "постр/хв"]
function _splitLabel(label) {
  const i = label.lastIndexOf(", ");
  return i > 0 ? [label.slice(0, i), label.slice(i + 2)] : [label, ""];
}

// ================================================================
//  ХЕЛПЕРИ
// ================================================================
function _norm(s) { return String(s || "").trim().toLowerCase(); }
function _esc(s) {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
// Калібр для групування: «5.45x39» і «5,45×39» — один калібр
function _calKey(c) {
  return String(c || "").toLowerCase().replace(/\s+/g, "").replace(/[xх*]/g, "×").replace(/\./g, ",");
}
const _n = (s) => parseInt(s && s.count, 10) || 0;
function _sumCount(list) { return list.reduce((a, x) => a + _n(x), 0); }
// 1 234 — тонкий нерозривний пробіл між тисячами
function _nf(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " "); }
// Число з ТТХ: 5.45 → «5,45»
function _numText(v) { return String(v).replace(".", ","); }
// 1 граната, 2 гранати, 5 гранат
function _plural(n, forms) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return forms[2];
  if (b === 1) return forms[0];
  if (b > 1 && b < 5) return forms[1];
  return forms[2];
}
const F_ROUND = ["набій", "набої", "набоїв"];
const F_GREN = ["граната", "гранати", "гранат"];
const F_SHOOT = ["стрільба", "стрільби", "стрільб"];
const F_THROW = ["метання", "метання", "метань"];
const _cnt = (n, forms) => _nf(n) + " " + _plural(n, forms);

function _todayLocal() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function _shiftIso(iso, days) {
  const d = new Date(iso + "T12:00:00");
  d.setDate(d.getDate() + days);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
const _validIso = (iso) => /^\d{4}-\d{2}-\d{2}$/.test(String(iso || ""));
const MONTHS = ["Січень", "Лютий", "Березень", "Квітень", "Травень", "Червень", "Липень", "Серпень", "Вересень", "Жовтень", "Листопад", "Грудень"];
const MONTHS_GEN = ["січня", "лютого", "березня", "квітня", "травня", "червня", "липня", "серпня", "вересня", "жовтня", "листопада", "грудня"];
const WD = ["нд", "пн", "вт", "ср", "чт", "пт", "сб"];
const WD_FULL = ["неділя", "понеділок", "вівторок", "середа", "четвер", "пʼятниця", "субота"];
const _thisYear = () => new Date().getFullYear();
// «12 грудня» (рік — лише не поточний)
function _dayMonth(iso) {
  if (!_validIso(iso)) return String(iso || "—");
  const [y, m, d] = iso.split("-").map(Number);
  return d + " " + MONTHS_GEN[m - 1] + (y !== _thisYear() ? " " + y : "");
}
// «12 грудня, субота»
function _dayTitle(iso) {
  if (!_validIso(iso)) return "Без дати";
  return _dayMonth(iso) + ", " + WD_FULL[new Date(iso + "T12:00:00").getDay()];
}
function _specDocId(type, key) {
  const clean = String(key).trim().toLowerCase()
    .replace(/[×x]/g, "x")
    .replace(/[^a-zа-яёіїєґ0-9]+/gi, "_")
    .replace(/^_+|_+$/g, "");
  return type + "__" + clean;
}
// Запис про гранати (решта — набої, зокрема всі старі записи без kind)
function _isG(s) { return !!s && s.kind === "grenade"; }
function _kindOf(s) { return _isG(s) ? "grenade" : "rounds"; }
// Найчастіше написання серед записів (для назви групи)
function _mostCommon(values) {
  const m = new Map();
  values.forEach((v) => { if (v) m.set(v, (m.get(v) || 0) + 1); });
  let best = "", bestN = 0;
  m.forEach((n, v) => { if (n > bestN) { best = v; bestN = n; } });
  return best;
}
const ICONS = {
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
};
const _closeBtn = '<button type="button" class="icon-btn" data-close aria-label="Закрити">' + ICONS.close + "</button>";

// ================================================================
//  СИЛУЕТИ ЗБРОЇ ЗА КЛЮЧОВИМИ СЛОВАМИ
//  Порядок важливий: більш специфічні ключі — раніше.
//  Файли: assets/weapons/<name>.png. Невідома назва — без силуету.
//  Ключі з 1–2 літер шукаються лише на початку слова, щоб «ак»
//  не знаходився всередині «Макаров».
// ================================================================
const WEAPON_ICON_RULES = [
  // Пістолети-кулемети
  [["kriss", "vector", "вектор", "крісс", "крис"], "vector"],
  [["p90", "п90", "п-90"], "p90"],
  [["uzi", "узі", "узи"], "uzi"],
  [["mp5", "мп5", "мп-5", "мп 5"], "mp5"],
  [["mp40", "мп40", "мп-40", "mp-40", "мп 40"], "mp40"],
  [["thompson", "томпсон", "томмі", "tommy"], "thompson"],
  // Гранатомети — усі на одну іконку РПГ
  [["rpg", "рпг", "гранатомет", "підствол", "подствол", "гп-25", "гп25",
    "at4", "нлав", "джавелін", "javelin", "муха", "ргд"], "rpg"],
  // Кулемети
  [["fn mag", "fnmag", "мag", "m240", "м240", "m249", "м249", "мінімі", "minimi",
    "пкм", "пкт", "пкп", "рпк", "pkm", "rpk", "кулемет", "браунінг", "browning",
    "дшк", "утьос", "утес", "нсв"], "mg"],
  [["m60", "м60", "м-60"], "m60"],
  // Снайперські / марксманські
  [["barrett", "барретт", "барет", "m82", "м82"], "barrett"],
  [["свд", "svd", "драгунов", "тigr", "тигр", "марксман"], "carbine"],
  [["awm", "awp", "снайп", "sniper", "l96", "мосін", "мосин", "mosin"], "sniper"],
  // Bullpup / особливі
  [["tavor", "тавор", "тар-21", "tar-21", "tar21"], "tavor"],
  [["aug", "ауг", "штайр", "steyr"], "aug"],
  [["famas", "фамас"], "famas"],
  [["g36", "г36", "г-36"], "g36"],
  [["scar", "скар"], "scar"],
  // АК-родина
  [["аксу", "акс-74у", "aksu", "аксу-74"], "aks"],
  [["ак-74", "ак74", "ak-74", "ak74", "ак-12", "ак12", "акс"], "ak"],
  [["ак-47", "ак47", "ak-47", "ak47", "акм", "akm", "ак"], "ak"],
  // AR-родина
  [["mk556", "мк556", "мк-556", "mk-556", "mk 556", "мк 556",
    "zbroyar", "збройяр", "збро'яр", "z-15", "z15", "форт-221", "форт221",
    "uar", "уар-15", "wac47", "wac-47", "вак47", "вак-47"], "m4"],
  [["m4", "м4", "м-4", "hk416", "хк416"], "m4"],
  [["m16", "м16", "м-16", "ar-15", "ar15", "ар-15"], "m16"],
  [["fal", "фал", "g3", "г3", "г-3", "фн фал"], "carbine"],
  // Рушниці
  [["обріз", "обрез", "sawed", "sawn"], "sawed_off"],
  [["помпова", "помпа", "pump", "remington", "ремінгтон", "870", "mossberg", "мосберг"], "shotgun_pump"],
  [["рушниц", "дробовик", "shotgun", "12 калібр", "12/76", "гладкоств"], "shotgun"],
  // Гвинтівки болтові / старі
  [["enfield", "енфілд", "lee", "лі-енфілд"], "rifle_bolt"],
  [["мушкет", "musket", "кремн", "flint"], "musket_flint"],
  [["карабін", "карабин", "carbine"], "ar_carbine"],
  [["гвинтівк", "винтовк", "болт", "bolt", "rifle"], "rifle_bolt"],
  // Пістолети / револьвери
  [["glock", "глок", "глок-17", "глок17"], "glock"],
  [["револьвер", "revolver", "colt", "кольт", "python", "магнум", "magnum", "наган"], "revolver"],
  [["пістолет", "пистолет", "pistol", "пм", "тт", "beretta", "берета", "m9", "форт"], "pistol"],
  // ПП загальний
  [["пп", "smg", "автомат"], "smg"],
];

function _weaponIcon(weaponName) {
  const n = _norm(weaponName);
  if (!n) return "";
  for (const [keys, icon] of WEAPON_ICON_RULES) {
    for (const raw of keys) {
      const k = raw.trim();
      if (k.length <= 2) {
        const i = n.indexOf(k);
        if (i === -1) continue;
        // лише з початку слова: перед ключем — початок рядка або не літера/цифра
        let at = i, hit = false;
        while (at !== -1) {
          if (at === 0 || !/[\p{L}\d]/u.test(n[at - 1])) { hit = true; break; }
          at = n.indexOf(k, at + 1);
        }
        if (hit) return icon;
      } else if (n.includes(k)) {
        return icon;
      }
    }
  }
  return "";
}
const GRENADE_ICON = "../assets/gear/grenade.png";
function _silUrl(name, grenade) {
  if (grenade) return GRENADE_ICON;
  const icon = _weaponIcon(name);
  return icon ? "../assets/weapons/" + icon + ".png" : "";
}
function _silStyle(url) {
  return url ? "-webkit-mask-image:url(" + url + ");mask-image:url(" + url + ")" : "";
}
function _silHtml(name, grenade) {
  const url = _silUrl(name, grenade);
  return url
    ? '<span class="sil' + (grenade ? " sil-g" : "") + '" style="' + _silStyle(url) + '" aria-hidden="true"></span>'
    : '<span class="sil sil-none" aria-hidden="true"></span>';
}

// ================================================================
//  СТАН
// ================================================================
let _uid = "";
let _started = false;
let _all = [];               // записи журналу, новіші перші
let _loaded = false;
let _loadErr = false;
let _specs = { weapon: {}, ammo: {}, grenade: {} };
let _tab = "journal";
let _jLimit = 60;            // скільки рядків журналу показано
let _flashId = "";           // щойно записаний рядок — підсвітити
let _statsDirty = true;

// Довідник (вантажиться з reference.js у фоні й при першому відкритті вкладки)
let _ref = null;             // [{ id, section, title, subtitle, blocks }]
let _ammoLoad = {};          // назва зброї -> боєкомплект
let _refLoading = null;
let _rv = { doc: null, query: "", focus: -1 };
let _refBuilt = false;
let _weaponIndex = [];       // зразки зброї з таблиць довідника
let _grenadeIndex = [];      // ручні гранати з таблиці довідника
let _calibers = [];          // калібри з документів

// ================================================================
//  ДОСТУП
// ================================================================
onAuthStateChanged(auth, (user) => {
  if (!_isOwner(user)) {
    _closeAllSheets();
    $("shContent").hidden = true;
    $("shFoot").hidden = true;
    $("sh404").hidden = false;
    _statusEl.hidden = true;
    themeBtn.hidden = true;
    return;
  }
  $("sh404").hidden = true;
  _statusEl.hidden = false;
  themeBtn.hidden = false;
  $("shContent").hidden = false;
  _syncFoot();
  if (_started) return;
  _started = true;
  _uid = user.uid;
  _statusIdle();
  _bindUi();
  _renderJournal();
  _listenLogs();
  _listenSpecs();
  // Довідник у фоні: з нього беруться підказки назв зброї й калібрів і боєкомплект
  setTimeout(() => {
    _loadRef().then(() => {
      _rebuildDatalists();
      _statsDirty = true;
      if (_tab === "stats") _renderStats();
    }).catch(() => {});
  }, 800);
});

function _bindUi() {
  document.querySelectorAll(".tabs .tab").forEach((b) => b.addEventListener("click", () => _switchTab(b.dataset.tab)));
  $("shAddBtn").addEventListener("click", () => _openForm(null));
  $("panelJournal").addEventListener("click", _onJournalClick);
  $("panelStats").addEventListener("click", _onStatsClick);
  $("shScrim").addEventListener("click", () => _closeSheet());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && _sheets.length) { e.preventDefault(); _closeSheet(); }
  });
  window.addEventListener("popstate", _onPop);
}

// ================================================================
//  ВКЛАДКИ
// ================================================================
function _switchTab(tab) {
  if (tab === _tab) return;
  _tab = tab;
  document.querySelectorAll(".tabs .tab").forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  });
  $("panelJournal").hidden = tab !== "journal";
  $("panelStats").hidden = tab !== "stats";
  $("panelRef").hidden = tab !== "ref";
  _syncFoot();
  window.scrollTo(0, 0);
  if (tab === "stats") {
    if (_statsDirty) _renderStats();
    if (!_ref) _loadRef().then(() => { _statsDirty = true; if (_tab === "stats") _renderStats(); }).catch(() => {});
  }
  if (tab === "ref") _openRefTab();
}

// «Записати» — на журналі й статистиці; у довіднику лише заважає
function _syncFoot() {
  const show = !$("shContent").hidden && _tab !== "ref";
  $("shFoot").hidden = !show;
  document.body.classList.toggle("sh-has-foot", show);
}

// ================================================================
//  FIRESTORE: ПІДПИСКИ
// ================================================================
function _listenLogs() {
  const q = query(collection(db, "shooting_logs"), orderBy("timestamp", "desc"), limit(3000));
  onSnapshot(q, { includeMetadataChanges: true }, (snap) => {
    _pending = !!(snap.metadata && snap.metadata.hasPendingWrites);
    _all = snap.docs
      .map((d) => Object.assign({ id: d.id }, d.data()))
      .filter((s) => s.userId === _uid);
    _loaded = true;
    _loadErr = false;
    _renderJournal();
    _statsDirty = true;
    if (_tab === "stats") _renderStats();
    _rebuildDatalists();
    _refreshSheets();
    _statusIdle();
  }, () => {
    _loaded = true;
    _loadErr = true;
    _renderJournal();
    _statsDirty = true;
    if (_tab === "stats") _renderStats();
    _statusIdle();
  });
}

function _listenSpecs() {
  const q = query(collection(db, "shooting_specs"));
  onSnapshot(q, (snap) => {
    const cache = { weapon: {}, ammo: {}, grenade: {} };
    snap.docs.forEach((d) => {
      const data = d.data();
      if (data.userId !== _uid || !cache[data.type]) return;
      const fields = Object.assign({}, data);
      delete fields.type; delete fields.key; delete fields.userId; delete fields.updatedAt;
      cache[data.type][_norm(data.key)] = fields;
    });
    _specs = cache;
    _refreshSheets();
  }, () => {});
}

// ================================================================
//  ЖУРНАЛ: підсумок і записи по місяцях, новіші зверху
// ================================================================
function _renderJournal() {
  const box = $("panelJournal");
  if (!_loaded) { box.innerHTML = '<div class="empty">Завантаження…</div>'; return; }
  if (_loadErr) {
    box.innerHTML = '<div class="empty">Немає доступу до журналу. Перевір правила Firestore для shooting_logs.</div>';
    return;
  }
  if (!_all.length) {
    box.innerHTML = '<div class="empty">Записів ще немає. Після стрільби натисни «Записати».</div>';
    return;
  }

  let html = _heroHtml();

  // День → записи (у межах дня — у порядку запису)
  const days = new Map();
  _all.forEach((s) => {
    const d = _validIso(s.date) ? s.date : "0000-00-00";
    if (!days.has(d)) days.set(d, []);
    days.get(d).push(s);
  });
  const dayKeys = [...days.keys()].sort((a, b) => b.localeCompare(a));

  // Обмеження: цілими днями, доки не набереться _jLimit рядків
  const shown = [];
  let rows = 0;
  for (const d of dayKeys) {
    if (rows >= _jLimit) break;
    shown.push(d);
    rows += days.get(d).length;
  }

  // Суми місяців рахуємо з усіх записів, не лише показаних
  const monthSum = new Map();
  _all.forEach((s) => {
    const mk = _validIso(s.date) ? s.date.slice(0, 7) : "0000-00";
    if (!monthSum.has(mk)) monthSum.set(mk, { r: 0, g: 0 });
    monthSum.get(mk)[_isG(s) ? "g" : "r"] += _n(s);
  });

  let curMonth = "";
  shown.forEach((d) => {
    const mk = d.slice(0, 7);
    if (mk !== curMonth) {
      if (curMonth) html += "</div></section>";
      curMonth = mk;
      const sum = monthSum.get(mk) || { r: 0, g: 0 };
      const parts = [];
      if (sum.r) parts.push(_cnt(sum.r, F_ROUND));
      if (sum.g) parts.push(_cnt(sum.g, F_GREN));
      let name = "Без дати";
      if (mk !== "0000-00") {
        const [y, m] = mk.split("-").map(Number);
        name = MONTHS[m - 1] + (y !== _thisYear() ? " " + y : "");
      }
      html += '<section class="month"><div class="month-head"><span class="month-name">' + name +
        '</span><span class="month-sum">' + parts.join(" · ") + '</span></div><div class="month-rows">';
    }
    const items = days.get(d).slice().sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    items.forEach((s, i) => { html += _rowHtml(s, d, i > 0); });
  });
  if (curMonth) html += "</div></section>";

  if (shown.length < dayKeys.length) {
    html += '<button type="button" class="btn btn-secondary btn-block more-btn" data-act="more">Показати ще</button>';
  }
  box.innerHTML = html;

  if (_flashId) {
    const row = box.querySelector('.row[data-id="' + CSS.escape(_flashId) + '"]');
    _flashId = "";
    if (row) {
      row.classList.add("flash");
      const r = row.getBoundingClientRect();
      if (r.top < 0 || r.bottom > window.innerHeight - 90) row.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }
}

function _heroHtml() {
  const rounds = _all.filter((s) => !_isG(s));
  const grens = _all.filter(_isG);
  const rTotal = _sumCount(rounds);
  const gTotal = _sumCount(grens);
  if (rTotal > 0 || !gTotal) {
    const dates = rounds.map((s) => s.date).filter(_validIso).sort();
    const parts = [_cnt(new Set(rounds.map((s) => s.date)).size, F_SHOOT)];
    if (gTotal) parts.push(_cnt(gTotal, F_GREN));
    if (dates.length) parts.push("остання " + _dayMonth(dates[dates.length - 1]));
    return '<div class="hero"><div class="hero-label">Настріляно</div>' +
      '<div class="hero-value tnum">' + _nf(rTotal) + ' <span class="hero-unit">' + _plural(rTotal, F_ROUND) + "</span></div>" +
      '<div class="hero-sub">' + parts.join(" · ") + "</div></div>";
  }
  const dates = grens.map((s) => s.date).filter(_validIso).sort();
  const parts = [_cnt(new Set(grens.map((s) => s.date)).size, F_THROW)];
  if (dates.length) parts.push("останнє " + _dayMonth(dates[dates.length - 1]));
  return '<div class="hero"><div class="hero-label">Кинуто</div>' +
    '<div class="hero-value tnum">' + _nf(gTotal) + ' <span class="hero-unit">' + _plural(gTotal, F_GREN) + "</span></div>" +
    '<div class="hero-sub">' + parts.join(" · ") + "</div></div>";
}

function _entrySub(s) {
  if (_isG(s)) return "граната" + (s.ammo_type ? " · " + s.ammo_type : "");
  return [s.caliber, s.ammo_type].filter((x) => x && String(x).trim()).join(" · ") || "—";
}

function _rowHtml(s, day, cont) {
  let dayHtml = "";
  if (!cont && day !== "0000-00-00") {
    const dt = new Date(day + "T12:00:00");
    dayHtml = "<b>" + dt.getDate() + "</b><small>" + WD[dt.getDay()] + "</small>";
  }
  return '<button type="button" class="row' + (cont ? " cont" : "") + '" data-id="' + _esc(s.id) + '">' +
    '<span class="row-day">' + dayHtml + "</span>" +
    '<span class="row-main"><span class="row-title">' + _esc(s.weapon || "—") + "</span>" +
    '<span class="row-sub">' + _esc(_entrySub(s)) + "</span></span>" +
    '<span class="row-val">' + _nf(_n(s)) + "</span></button>";
}

function _onJournalClick(e) {
  const row = e.target.closest(".row[data-id]");
  if (row) { _openEntry(row.dataset.id); return; }
  if (e.target.closest('[data-act="more"]')) {
    _jLimit += 60;
    _renderJournal();
  }
}

// ================================================================
//  СТАТИСТИКА
//  Стрільба — день, коли були набої; метання — день із гранатами.
// ================================================================
function _weaponGroups(rounds) {
  const map = new Map();
  rounds.forEach((s) => {
    const k = _norm(s.weapon);
    if (!map.has(k)) map.set(k, { name: s.weapon, list: [] });
    map.get(k).list.push(s);
  });
  return [...map.values()].map((w) => ({
    name: w.name,           // найсвіжіше написання (записи йдуть від нових)
    list: w.list,
    total: _sumCount(w.list),
    days: new Set(w.list.map((s) => s.date)).size,
    last: w.list.map((s) => s.date).filter(_validIso).sort().pop() || "",
    caliber: _mostCommon(w.list.map((s) => String(s.caliber || "").trim())),
  }));
}

function _renderStats() {
  _statsDirty = false;
  const box = $("panelStats");
  if (!_loaded) { box.innerHTML = '<div class="empty">Завантаження…</div>'; return; }
  if (_loadErr) { box.innerHTML = '<div class="empty">Немає доступу до журналу. Перевір правила Firestore для shooting_logs.</div>'; return; }
  if (!_all.length) { box.innerHTML = '<div class="empty">Статистика зʼявиться після першого запису.</div>'; return; }

  const rounds = _all.filter((s) => !_isG(s));
  const grens = _all.filter(_isG);
  const rTotal = _sumCount(rounds);
  let html = '<div class="card stats3">' +
    '<div><div class="stat-label">Набоїв</div><div class="stat-value">' + _nf(rTotal) + "</div></div>" +
    '<div><div class="stat-label">Стрільб</div><div class="stat-value">' + _nf(new Set(rounds.map((s) => s.date)).size) + "</div></div>" +
    '<div><div class="stat-label">Гранат</div><div class="stat-value">' + _nf(_sumCount(grens)) + "</div></div></div>";

  if (rounds.length && rTotal > 0) {
    // Калібри: однакові з різним написанням — разом
    const cal = new Map();
    rounds.forEach((s) => {
      const k = _calKey(s.caliber) || "—";
      if (!cal.has(k)) cal.set(k, { names: [], n: 0 });
      const c = cal.get(k);
      c.names.push(String(s.caliber || "").trim());
      c.n += _n(s);
    });
    const cals = [...cal.values()].filter((c) => c.n > 0).sort((a, b) => b.n - a.n);
    const max = cals.length ? cals[0].n : 1;
    html += '<div class="card"><div class="card-title">Калібри</div><div class="bars">' + cals.map((c) => {
      const pct = c.n / rTotal * 100;
      const pctText = pct < 1 ? "<1%" : Math.round(pct) + "%";
      return '<div><div class="bar-top"><span class="bar-name">' + _esc(_mostCommon(c.names) || "Без калібру") + "</span>" +
        '<span class="bar-val">' + _nf(c.n) + " <span>· " + pctText + "</span></span></div>" +
        '<div class="bar-track"><div class="bar-fill" style="width:' + (c.n / max * 100).toFixed(1) + '%"></div></div></div>';
    }).join("") + "</div></div>";

    const weapons = _weaponGroups(rounds).sort((a, b) => b.total - a.total || b.last.localeCompare(a.last));
    html += '<h2 class="section-title sh-section">Зброя</h2><div class="list">' + weapons.map((w) => {
      const bk = _bkText(w.name, w.total);
      const sub = [w.caliber, _cnt(w.days, F_SHOOT)].filter(Boolean).join(" · ");
      return '<button type="button" class="wrow" data-weapon="' + _esc(w.name) + '" data-kind="weapon">' + _silHtml(w.name, false) +
        '<span class="row-main"><span class="row-title">' + _esc(w.name || "—") + '</span><span class="row-sub">' + _esc(sub) + "</span></span>" +
        '<span class="wrow-val">' + _nf(w.total) + (bk ? "<small>" + bk + "</small>" : "") + "</span></button>";
    }).join("") + "</div>";
  }

  if (grens.length) {
    const groups = _weaponGroups(grens).sort((a, b) => b.total - a.total || b.last.localeCompare(a.last));
    html += '<h2 class="section-title sh-section">Гранати</h2><div class="list">' + groups.map((g) => {
      const types = new Map();
      g.list.forEach((s) => {
        const t = String(s.ammo_type || "").trim();
        if (t) types.set(t, (types.get(t) || 0) + _n(s));
      });
      const tList = [...types.entries()].sort((a, b) => b[1] - a[1]);
      let sub;
      if (tList.length > 1) sub = tList.map((t) => t[0] + " " + t[1]).join(" · ");
      else sub = [tList.length ? tList[0][0] : "", _cnt(g.days, F_THROW)].filter(Boolean).join(" · ");
      return '<button type="button" class="wrow" data-weapon="' + _esc(g.name) + '" data-kind="grenade">' + _silHtml(g.name, true) +
        '<span class="row-main"><span class="row-title">' + _esc(g.name || "—") + '</span><span class="row-sub">' + _esc(sub) + "</span></span>" +
        '<span class="wrow-val">' + _nf(g.total) + "</span></button>";
    }).join("") + "</div>";
  }
  box.innerHTML = html;
}

function _onStatsClick(e) {
  const w = e.target.closest(".wrow[data-weapon]");
  if (w) _openWeapon(w.dataset.weapon, w.dataset.kind === "grenade" ? "grenade" : "weapon");
}

// ================================================================
//  НИЖНІ ПАНЕЛІ — стек: картка набою відкривається над карткою зброї.
//  «Назад» на телефоні закриває верхню панель, а не сторінку.
// ================================================================
const _sheets = [];          // [{ el, mode, render?, onClick?, onClose? }]
let _histArmed = false;
let _ignorePop = 0;
const _top = () => _sheets[_sheets.length - 1] || null;

function _openSheet(opts = {}) {
  const el = document.createElement("div");
  el.className = "sheet" + (opts.tall ? " tall" : "");
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  el.tabIndex = -1;
  $("shSheets").appendChild(el);
  const rec = Object.assign({ el, mode: "view" }, opts);
  _sheets.push(rec);
  const z = 50 + _sheets.length * 2;
  el.style.zIndex = String(z);
  const scrim = $("shScrim");
  scrim.style.zIndex = String(z - 1);
  scrim.classList.add("show");
  document.body.classList.add("no-scroll");
  el.addEventListener("click", (e) => {
    if (e.target.closest("[data-close]")) { if (_top() === rec) _closeSheet(); return; }
    if (rec.onClick) rec.onClick(e);
  });
  el.focus({ preventScroll: true });
  el.getBoundingClientRect();     // щоб перехід спрацював
  requestAnimationFrame(() => el.classList.add("open"));
  if (!_histArmed) {
    try { history.pushState({ shSheet: 1 }, ""); _histArmed = true; } catch (e) { _histArmed = false; }
  }
  return rec;
}

function _setSheet(rec, html) {
  rec.el.innerHTML = '<div class="sheet-handle"></div>' + html;
  const body = rec.el.querySelector(".sheet-body");
  if (body) body.scrollTop = 0;
}

// false — відкритих панелей немає
function _closeSheet(fromPop) {
  const rec = _sheets.pop();
  if (!rec) return false;
  rec.el.classList.remove("open");
  setTimeout(() => rec.el.remove(), 240);
  if (rec.onClose) rec.onClose();
  const top = _top();
  const scrim = $("shScrim");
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
function _closeAllSheets() { while (_sheets.length) _closeSheet(); }

function _onPop() {
  if (_ignorePop > 0) { _ignorePop--; return; }
  if (!_sheets.length) { _histArmed = false; return; }
  _closeSheet(true);
  if (_sheets.length) {
    try { history.pushState({ shSheet: 1 }, ""); _histArmed = true; } catch (e) { _histArmed = false; }
  }
}

// Дані змінилися — оновлюємо відкриті картки (форми не чіпаємо)
function _refreshSheets() {
  _sheets.slice().forEach((rec) => { if (rec.mode === "view" && rec.render) rec.render(); });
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
function _toastErr(err) {
  console.error(err);
  if (err && err.code === "permission-denied") _toast("Доступ заборонено — перевір правила Firestore", "err");
  else _toast("Помилка: " + (err && err.message ? err.message : err), "err");
}

// Запис у базу: сервер чекаємо не довше 2,5 с. Без мережі (полігон) запис
// уже лежить у кеші телефона й сам піде в хмару, коли з'явиться зв'язок, —
// форма не висить на «Збереження…». "ok" — сервер прийняв, "slow" — офлайн.
const OFFLINE_NOTE = " · офлайн, синхронізується пізніше";
async function _commit(promise) {
  const res = await Promise.race([
    promise.then(() => "ok"),
    new Promise((r) => setTimeout(() => r("slow"), 2500)),
  ]);
  if (res === "slow") promise.catch(_toastErr);
  return res;
}

// ================================================================
//  ФОРМА ЗАПИСУ (нова або зміна наявного)
// ================================================================
let _form = null;   // { rec, id, kind, autoCal }

const KIND_UI = {
  rounds: {
    weapon: "Зброя", weaponPh: "Напр. АК-74", weaponList: "dlWeapon",
    type: "Тип набою", typePh: "ПС", typeList: "dlAmmo",
  },
  grenade: {
    weapon: "Граната", weaponPh: "Напр. РГД-5", weaponList: "dlGrenade",
    type: "Тип гранати", typePh: "Бойова / навчальна", typeList: "dlGrenadeType",
  },
};

function _openForm(entry, rec) {
  if (!rec) rec = _openSheet({ tall: true });
  rec.el.classList.add("tall");
  rec.mode = "form";
  rec.render = null;
  _form = { rec, id: entry ? entry.id : null, kind: entry ? _kindOf(entry) : "rounds", autoCal: "" };
  rec.onClose = () => { if (_form && _form.rec === rec) _form = null; };
  const today = _todayLocal();
  _setSheet(rec,
    '<div class="sheet-head"><span class="sheet-title">' + (entry ? "Змінити запис" : "Новий запис") + "</span>" + _closeBtn + "</div>" +
    '<div class="sheet-body">' +
      '<div class="seg" role="group" aria-label="Що записуємо">' +
        '<button type="button" data-kind="rounds">Набої</button>' +
        '<button type="button" data-kind="grenade">Гранати</button>' +
      "</div>" +
      '<div class="field" id="fQuickWrap"><span class="field-label">Як минулого разу</span><div class="quick" id="fQuick"></div></div>' +
      '<label class="field"><span class="field-label">Дата</span><input type="date" id="fDate" max="' + today + '" /></label>' +
      '<div class="days3" id="fDays">' +
        '<button type="button" data-shift="0">Сьогодні</button>' +
        '<button type="button" data-shift="-1">Вчора</button>' +
        '<button type="button" data-shift="-2">Позавчора</button>' +
      "</div>" +
      '<label class="field"><span class="field-label" id="fWeaponLabel">Зброя</span>' +
        '<span class="adorn"><input type="text" id="fWeapon" autocomplete="off" autocapitalize="characters" enterkeyhint="next" />' +
        '<span class="sil sil-none" id="fSil" aria-hidden="true"></span></span></label>' +
      '<div class="field-row" id="fRow2">' +
        '<label class="field" id="fCalWrap"><span class="field-label">Калібр</span>' +
          '<input type="text" id="fCal" list="dlCaliber" autocomplete="off" placeholder="5,45×39" enterkeyhint="next" /></label>' +
        '<label class="field"><span class="field-label" id="fTypeLabel">Тип набою</span>' +
          '<input type="text" id="fType" autocomplete="off" enterkeyhint="next" /></label>' +
      "</div>" +
      '<label class="field"><span class="field-label">Кількість</span>' +
        '<input type="number" id="fCount" inputmode="numeric" min="1" step="1" placeholder="0" enterkeyhint="done" /></label>' +
    "</div>" +
    '<div class="sheet-foot"><button type="button" class="btn btn-primary btn-block" id="fSave">' + (entry ? "Зберегти" : "Записати") + "</button></div>");

  const el = rec.el;
  const q = (id) => el.querySelector("#" + id);
  q("fDate").value = entry && _validIso(entry.date) ? entry.date : today;
  if (entry) {
    q("fWeapon").value = entry.weapon || "";
    q("fCal").value = entry.caliber || "";
    q("fType").value = entry.ammo_type || "";
    q("fCount").value = _n(entry) || "";
  }
  _setFormKind(_form.kind);
  _syncDays();

  q("fDate").addEventListener("input", _syncDays);
  q("fDate").addEventListener("change", _syncDays);
  q("fWeapon").addEventListener("input", _onWeaponInput);
  q("fWeapon").addEventListener("change", _onWeaponInput);
  q("fCal").addEventListener("input", () => { if (_form) _form.autoCal = ""; _clearChip(); });
  q("fType").addEventListener("input", _clearChip);
  q("fCount").addEventListener("input", _clearChip);

  // Enter веде до наступного поля, в останньому — зберігає. У гранат калібру немає.
  ["fWeapon", "fCal", "fType", "fCount"].forEach((id) => {
    q(id).addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || !_form) return;
      e.preventDefault();
      const chain = _form.kind === "grenade" ? ["fWeapon", "fType", "fCount"] : ["fWeapon", "fCal", "fType", "fCount"];
      const i = chain.indexOf(id);
      if (i === -1 || i === chain.length - 1) _saveForm();
      else q(chain[i + 1]).focus();
    });
  });

  rec.onClick = (e) => {
    const kindBtn = e.target.closest(".seg [data-kind]");
    if (kindBtn) { if (kindBtn.dataset.kind !== _form.kind) _setFormKind(kindBtn.dataset.kind); return; }
    const dayBtn = e.target.closest("#fDays [data-shift]");
    if (dayBtn) {
      q("fDate").value = _shiftIso(_todayLocal(), parseInt(dayBtn.dataset.shift, 10));
      _syncDays();
      return;
    }
    const chip = e.target.closest(".chip[data-i]");
    if (chip) { _applyChip(chip); return; }
    if (e.target.closest("#fSave")) _saveForm();
  };
}

function _setFormKind(kind) {
  if (!_form) return;
  _form.kind = kind === "grenade" ? "grenade" : "rounds";
  const el = _form.rec.el;
  const ui = KIND_UI[_form.kind];
  const grenade = _form.kind === "grenade";
  el.querySelectorAll(".seg [data-kind]").forEach((b) => {
    const on = b.dataset.kind === _form.kind;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", on ? "true" : "false");
  });
  el.querySelector("#fWeaponLabel").textContent = ui.weapon;
  el.querySelector("#fTypeLabel").textContent = ui.type;
  const w = el.querySelector("#fWeapon");
  w.placeholder = ui.weaponPh;
  w.setAttribute("list", ui.weaponList);
  const t = el.querySelector("#fType");
  t.placeholder = ui.typePh;
  t.setAttribute("list", ui.typeList);
  el.querySelector("#fCalWrap").hidden = grenade;
  el.querySelector("#fRow2").classList.toggle("single", grenade);
  _renderQuick();
  _updateSil();
}

// «Як минулого разу»: останні різні поєднання зброї, калібру й типу
function _quickCombos(kind) {
  const seen = new Set();
  const out = [];
  for (const s of _all) {
    if (_kindOf(s) !== kind || !s.weapon) continue;
    const key = _norm(s.weapon) + "|" + _calKey(s.caliber) + "|" + _norm(s.ammo_type);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= 8) break;
  }
  return out;
}
function _renderQuick() {
  if (!_form) return;
  const el = _form.rec.el;
  const wrap = el.querySelector("#fQuickWrap");
  // У зміні запису підказки не потрібні: випадковий тап затре дані
  const combos = _form.id ? [] : _quickCombos(_form.kind);
  _form.combos = combos;
  wrap.hidden = !combos.length;
  el.querySelector("#fQuick").innerHTML = combos.map((s, i) => {
    const tail = s.ammo_type ? s.ammo_type : (_isG(s) ? "" : s.caliber);
    return '<button type="button" class="chip" data-i="' + i + '">' + _esc(s.weapon + (tail ? " · " + tail : "")) +
      " <small>" + _nf(_n(s)) + "</small></button>";
  }).join("");
}
function _applyChip(chip) {
  const s = _form && _form.combos && _form.combos[parseInt(chip.dataset.i, 10)];
  if (!s) return;
  const el = _form.rec.el;
  el.querySelector("#fWeapon").value = s.weapon || "";
  el.querySelector("#fCal").value = _form.kind === "grenade" ? "" : (s.caliber || "");
  el.querySelector("#fType").value = s.ammo_type || "";
  el.querySelector("#fCount").value = _n(s) || "";
  _form.autoCal = "";
  _updateSil();
  el.querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === chip));
}
function _clearChip() {
  if (_form) _form.rec.el.querySelectorAll(".chip.active").forEach((c) => c.classList.remove("active"));
}

function _syncDays() {
  if (!_form) return;
  const el = _form.rec.el;
  const v = el.querySelector("#fDate").value;
  const today = _todayLocal();
  el.querySelectorAll("#fDays [data-shift]").forEach((b) => {
    b.classList.toggle("active", v === _shiftIso(today, parseInt(b.dataset.shift, 10)));
  });
}

function _onWeaponInput() {
  if (!_form) return;
  const el = _form.rec.el;
  _clearChip();
  if (_form.kind !== "grenade") {
    // Калібр — з твоїх попередніх записів цієї зброї; введений вручну не перезаписуємо
    const cal = el.querySelector("#fCal");
    const sug = _suggestCaliber(el.querySelector("#fWeapon").value);
    if (sug && (!cal.value.trim() || cal.value === _form.autoCal)) {
      cal.value = sug;
      _form.autoCal = sug;
    }
  }
  _updateSil();
}

function _updateSil() {
  if (!_form) return;
  const el = _form.rec.el;
  const url = _silUrl(el.querySelector("#fWeapon").value, _form.kind === "grenade");
  const sil = el.querySelector("#fSil");
  sil.className = "sil" + (url ? (_form.kind === "grenade" ? " sil-g" : "") : " sil-none");
  sil.setAttribute("style", _silStyle(url));
}

function _suggestCaliber(weaponName) {
  const norm = _norm(weaponName);
  if (!norm) return "";
  const hit = _all.find((s) => !_isG(s) && _norm(s.weapon) === norm && s.caliber);
  return hit ? hit.caliber : "";
}

async function _saveForm() {
  if (!_form || _form.saving) return;
  const f = _form;
  const el = f.rec.el;
  const dateEl = el.querySelector("#fDate");
  const weaponEl = el.querySelector("#fWeapon");
  const calEl = el.querySelector("#fCal");
  const typeEl = el.querySelector("#fType");
  const countEl = el.querySelector("#fCount");
  const grenade = f.kind === "grenade";
  const today = _todayLocal();
  const date = dateEl.value || today;
  const weapon = weaponEl.value.trim();
  const caliber = grenade ? "" : calEl.value.trim();
  const ammo_type = typeEl.value.trim();
  const count = parseInt(countEl.value, 10);

  if (!weapon) { _toast(grenade ? "Вкажи гранату" : "Вкажи зброю", "err"); weaponEl.focus(); return; }
  if (!grenade && !caliber) { _toast("Вкажи калібр", "err"); calEl.focus(); return; }
  if (!count || count <= 0) { _toast(grenade ? "Вкажи кількість гранат" : "Вкажи кількість набоїв", "err"); countEl.focus(); return; }
  if (count > (grenade ? 1000 : 100000)) { _toast("Забагато — перевір кількість", "err"); countEl.focus(); return; }
  if (!_validIso(date)) { _toast("Перевір дату", "err"); dateEl.focus(); return; }
  if (date > today) { _toast("Дата не може бути в майбутньому", "err"); dateEl.focus(); return; }

  const btn = el.querySelector("#fSave");
  f.saving = true;
  btn.disabled = true;
  btn.textContent = "Збереження…";
  try {
    let res;
    if (f.id) {
      // Тип можна змінити й у старому записі (набої → гранати і навпаки)
      res = await _commit(updateDoc(doc(db, "shooting_logs", f.id), {
        date, weapon, caliber, ammo_type, count, updatedAt: Date.now(),
        kind: grenade ? "grenade" : deleteField(),
      }));
      _toast("Запис змінено" + (res === "slow" ? OFFLINE_NOTE : ""));
    } else {
      const ref = doc(collection(db, "shooting_logs"));
      const data = { date, weapon, caliber, ammo_type, count, timestamp: Date.now(), userId: _uid, createdAt: Date.now() };
      if (grenade) data.kind = "grenade";
      _flashId = ref.id;
      try {
        res = await _commit(setDoc(ref, data));
      } catch (err) {
        _flashId = "";
        throw err;
      }
      _toast("Записано: " + weapon + " — " + _nf(count) + (res === "slow" ? OFFLINE_NOTE : ""));
    }
    if (_form === f && _top() === f.rec) _closeSheet();
    else f.saving = false;
  } catch (err) {
    _toastErr(err);
    f.saving = false;
    btn.disabled = false;
    btn.textContent = f.id ? "Зберегти" : "Записати";
  }
}

// ================================================================
//  КАРТКА ЗАПИСУ: подробиці, «Змінити», «Видалити»
// ================================================================
function _openEntry(id) {
  const rec = _openSheet();
  let delArmed = 0;
  const disarm = () => {
    clearTimeout(delArmed);
    delArmed = 0;
    const b = rec.el.querySelector('[data-act="del"]');
    if (b) { b.textContent = "Видалити"; b.classList.remove("armed"); }
  };
  rec.onClose = () => clearTimeout(delArmed);
  rec.render = () => {
    const s = _all.find((x) => x.id === id);
    if (!s) {
      // Видалили тут або з іншого пристрою
      if (_sheets.includes(rec) && _top() === rec) _closeSheet();
      return;
    }
    const g = _isG(s);
    const sameDay = _all.filter((x) => x.date === s.date);
    let dayRow = "";
    if (sameDay.length > 1) {
      const r = _sumCount(sameDay.filter((x) => !_isG(x)));
      const gr = _sumCount(sameDay.filter(_isG));
      const parts = [];
      if (r) parts.push(_cnt(r, F_ROUND));
      if (gr) parts.push(_cnt(gr, F_GREN));
      dayRow = "<div><dt>Того дня</dt><dd>" + parts.join(" · ") + "</dd></div>";
    }
    const typeDd = s.ammo_type
      ? (g ? _esc(s.ammo_type) : '<button type="button" class="link" data-act="ammo">' + _esc(s.ammo_type) + "</button>")
      : "—";
    _setSheet(rec,
      '<div class="sheet-head"><span class="sheet-title">' + _esc(_dayTitle(s.date)) + "</span>" + _closeBtn + "</div>" +
      '<div class="sheet-body">' +
        '<div class="ent-val">' + _nf(_n(s)) + " <span>" + _plural(_n(s), g ? F_GREN : F_ROUND) + "</span></div>" +
        '<dl class="meta">' +
          "<div><dt>" + (g ? "Граната" : "Зброя") + '</dt><dd><button type="button" class="link" data-act="weapon">' + _esc(s.weapon || "—") + "</button></dd></div>" +
          (g ? "" : "<div><dt>Калібр</dt><dd>" + _esc(s.caliber || "—") + "</dd></div>") +
          "<div><dt>" + (g ? "Тип" : "Тип набою") + "</dt><dd>" + typeDd + "</dd></div>" +
          dayRow +
        "</dl>" +
        '<div class="sheet-actions">' +
          '<button type="button" class="btn btn-danger" data-act="del">Видалити</button>' +
          '<button type="button" class="btn btn-secondary" data-act="edit">Змінити</button>' +
        "</div>" +
      "</div>");
    delArmed = 0;
  };
  rec.onClick = async (e) => {
    const s = _all.find((x) => x.id === id);
    if (!s) return;
    const act = e.target.closest("[data-act]");
    if (!act) return;
    const a = act.dataset.act;
    if (a === "weapon") { _openWeapon(s.weapon, _isG(s) ? "grenade" : "weapon"); return; }
    if (a === "ammo") { _openAmmo(s.ammo_type, s.caliber); return; }
    if (a === "edit") { disarm(); _openForm(s, rec); return; }
    if (a === "del") {
      if (!delArmed) {
        act.textContent = "Точно видалити?";
        act.classList.add("armed");
        delArmed = setTimeout(disarm, 3500);
        return;
      }
      disarm();
      act.disabled = true;
      try {
        const res = await _commit(deleteDoc(doc(db, "shooting_logs", id)));
        if (_sheets.includes(rec) && _top() === rec) _closeSheet();
        _toast("Запис видалено" + (res === "slow" ? OFFLINE_NOTE : ""));
      } catch (err) {
        act.disabled = false;
        _toastErr(err);
      }
    }
  };
  rec.render();
}

// ================================================================
//  КАРТКА ЗБРОЇ / ГРАНАТИ: скільки, за типом, ТТХ
// ================================================================
function _openWeapon(name, kind) {
  const grenade = kind === "grenade";
  const rec = _openSheet({ tall: true });
  const key = _norm(name);
  const entries = () => _all.filter((s) => _isG(s) === grenade && _norm(s.weapon) === key);
  const display = () => { const l = entries(); return (l[0] && l[0].weapon) || name; };

  rec.render = () => {
    rec.mode = "view";
    const list = entries();
    const nameNow = display();
    const total = _sumCount(list);
    const days = new Set(list.map((s) => s.date)).size;
    const last = list.map((s) => s.date).filter(_validIso).sort().pop();
    const sub = [];
    if (list.length) {
      sub.push(_cnt(days, grenade ? F_THROW : F_SHOOT));
      if (!grenade) { const bk = _bkText(nameNow, total); if (bk) sub.push(bk); }
      if (last) sub.push((grenade ? "останнє " : "остання ") + _dayMonth(last));
    }
    let breakdown = "";
    if (list.length) {
      // За типом набою (у набоїв — разом із калібром, якщо їх кілька)
      const cals = new Set(list.map((s) => _calKey(s.caliber)));
      const multiCal = !grenade && cals.size > 1;
      const groups = new Map();
      list.forEach((s) => {
        const k = (grenade ? "" : _calKey(s.caliber)) + "|" + _norm(s.ammo_type);
        if (!groups.has(k)) groups.set(k, { type: String(s.ammo_type || "").trim(), cal: String(s.caliber || "").trim(), n: 0 });
        groups.get(k).n += _n(s);
      });
      const rows = [...groups.values()].sort((a, b) => b.n - a.n);
      const singleCal = !grenade && !multiCal ? _mostCommon(list.map((s) => String(s.caliber || "").trim())) : "";
      breakdown = '<div class="sheet-label">' + (grenade ? "За типом" : "За типом набою" + (singleCal ? " · " + _esc(singleCal) : "")) + "</div>" +
        '<div class="meta-list">' + rows.map((r, i) => {
          const label = (multiCal ? r.cal + " · " : "") + (r.type || "без типу");
          if (grenade || !r.type) {
            return '<div class="meta-btn" style="cursor:default"><span class="mb-name">' + _esc(label) + '</span><span class="mb-val">' + _nf(r.n) + "</span></div>";
          }
          return '<button type="button" class="meta-btn" data-ammo="' + i + '"><span class="mb-name">' + _esc(label) + "</span>" +
            '<span class="mb-val">' + _nf(r.n) + ICONS.chev + "</span></button>";
        }).join("") + "</div>";
      rec.ammoRows = rows;
    }
    const spec = _getSpec(grenade ? "grenade" : "weapon", nameNow);
    _setSheet(rec,
      '<div class="sheet-head"><span class="sheet-title">' + _esc(nameNow) + "</span>" + _closeBtn + "</div>" +
      '<div class="sheet-body">' +
        (list.length
          ? '<div class="ent-val">' + _nf(total) + " <span>" + _plural(total, grenade ? F_GREN : F_ROUND) + "</span></div>" +
            '<div class="sheet-sub">' + sub.join(" · ") + "</div>"
          : "") +
        breakdown +
        '<div class="sheet-label">ТТХ</div>' + _ttxViewHtml(grenade ? "grenade" : "weapon", spec) +
      "</div>" +
      '<div class="sheet-foot"><div class="sheet-actions">' +
        '<button type="button" class="btn btn-secondary" data-act="ref">У довіднику</button>' +
        '<button type="button" class="btn btn-secondary" data-act="ttx">' + (spec ? "Змінити ТТХ" : "Заповнити ТТХ") + "</button>" +
      "</div></div>");
  };
  rec.onClick = (e) => {
    const ammoBtn = e.target.closest("[data-ammo]");
    if (ammoBtn && rec.ammoRows) {
      const r = rec.ammoRows[parseInt(ammoBtn.dataset.ammo, 10)];
      if (r) _openAmmo(r.type, r.cal);
      return;
    }
    const act = e.target.closest("[data-act]");
    if (!act) return;
    if (act.dataset.act === "ref") { _refFind(display()); return; }
    if (act.dataset.act === "ttx") _renderTtxEdit(rec, grenade ? "grenade" : "weapon", display(), "", display());
  };
  rec.render();
}

// ================================================================
//  КАРТКА НАБОЮ: скільки цього типу і ТТХ
//  Ключ ТТХ = «калібр · тип», інакше «ПС» для 7,62×39 і 5,45×39 злиплися б
// ================================================================
function _openAmmo(type, caliber) {
  const at = String(type || "").trim();
  const cal = String(caliber || "").trim();
  const key = at ? cal + " · " + at : cal;
  const rec = _openSheet({ tall: true });
  rec.render = () => {
    rec.mode = "view";
    const list = _all.filter((s) => !_isG(s) && _calKey(s.caliber) === _calKey(cal) && (!at || _norm(s.ammo_type) === _norm(at)));
    const total = _sumCount(list);
    const sub = [];
    if (at && cal) sub.push(cal);
    if (list.length) sub.push(_cnt(new Set(list.map((s) => s.date)).size, F_SHOOT));
    const spec = _getSpec("ammo", key, cal);
    _setSheet(rec,
      '<div class="sheet-head"><span class="sheet-title">' + _esc(at || cal || "Набій") + "</span>" + _closeBtn + "</div>" +
      '<div class="sheet-body">' +
        (list.length ? '<div class="ent-val">' + _nf(total) + " <span>" + _plural(total, F_ROUND) + "</span></div>" : "") +
        (sub.length ? '<div class="sheet-sub">' + _esc(sub.join(" · ")) + "</div>" : "") +
        '<div class="sheet-label">ТТХ</div>' + _ttxViewHtml("ammo", spec) +
      "</div>" +
      '<div class="sheet-foot"><div class="sheet-actions">' +
        '<button type="button" class="btn btn-secondary" data-act="ref">У довіднику</button>' +
        '<button type="button" class="btn btn-secondary" data-act="ttx">' + (spec ? "Змінити ТТХ" : "Заповнити ТТХ") + "</button>" +
      "</div></div>");
  };
  rec.onClick = (e) => {
    const act = e.target.closest("[data-act]");
    if (!act) return;
    if (act.dataset.act === "ref") { _refFind(cal || at); return; }
    if (act.dataset.act === "ttx") _renderTtxEdit(rec, "ammo", key, cal, at || cal);
  };
  rec.render();
}

// ================================================================
//  ТТХ: перегляд, редагування, збереження
// ================================================================
function _getSpec(kind, key, fallbackCaliber) {
  const k = _norm(key);
  if (_specs[kind] && _specs[kind][k]) return _specs[kind][k];
  if (kind === "ammo" && fallbackCaliber) {
    const c = _norm(fallbackCaliber);
    if (_specs.ammo && _specs.ammo[c]) return _specs.ammo[c];
  }
  return null;
}

function _ttxViewHtml(kind, data) {
  if (!data) return '<div class="ttx-note">Ще не заповнені. Можна вписати самому або взяти з довідника.</div>';
  const rows = _ttxFields(kind).map(([field, label]) => {
    const [name, unit] = _splitLabel(label);
    let val = data[field];
    let note = "";
    // Дульна енергія: якщо не вписана — рахуємо з маси кулі й швидкості
    if (kind === "ammo" && field === "e0_j" && (val === undefined || val === null || val === "") && data.bullet_mass_g && data.v0_ms) {
      val = Math.round(0.5 * (parseFloat(data.bullet_mass_g) / 1000) * Math.pow(parseFloat(data.v0_ms), 2));
      note = "<small>розраховано</small>";
    }
    if (val === undefined || val === null || val === "") return "";
    return "<div><dt>" + _esc(name) + "</dt><dd>" + _esc(_numText(val)) + (unit ? " " + _esc(unit) : "") + note + "</dd></div>";
  }).join("");
  return rows ? '<dl class="meta first-flat">' + rows + "</dl>" : '<div class="ttx-note">Ще не заповнені.</div>';
}

function _renderTtxEdit(rec, kind, key, fallbackCaliber, title) {
  rec.mode = "edit";
  const data = _getSpec(kind, key, fallbackCaliber) || {};
  _setSheet(rec,
    '<div class="sheet-head"><span class="sheet-title">' + _esc(title) + "</span>" + _closeBtn + "</div>" +
    '<div class="sheet-sub">ТТХ — заповни те, що знаєш</div>' +
    '<div class="sheet-body">' +
      '<button type="button" class="btn btn-secondary btn-block btn-af" data-act="af">Узяти з довідника</button>' +
      '<div class="ttx-fields">' + _ttxFields(kind).map(([field, label]) => {
        const v = data[field];
        return '<label class="field"><span class="field-label">' + _esc(label) + "</span>" +
          '<input type="text" class="ttx-in" data-field="' + field + '" inputmode="decimal" autocomplete="off" value="' +
          _esc(v === undefined || v === null ? "" : _numText(v)) + '" /></label>';
      }).join("") + "</div>" +
    "</div>" +
    '<div class="sheet-foot"><div class="sheet-actions">' +
      '<button type="button" class="btn btn-secondary" data-act="cancel">Скасувати</button>' +
      '<button type="button" class="btn btn-primary" data-act="save">Зберегти</button>' +
    "</div></div>");
  const viewClick = rec.onClick;
  const viewRender = rec.render;
  rec.render = null;          // поки редагуємо — оновлення даних форму не затирають
  rec.onClick = async (e) => {
    const act = e.target.closest("[data-act]");
    if (!act) return;
    if (act.dataset.act === "af") { _openAutofill(kind, key, fallbackCaliber, rec); return; }
    if (act.dataset.act === "cancel") { back(); return; }
    if (act.dataset.act === "save") {
      const ok = await _saveTtx(rec, kind, key, act);
      if (ok) back();
    }
  };
  function back() {
    rec.onClick = viewClick;
    rec.render = viewRender;
    rec.mode = "view";
    if (rec.render) rec.render();
  }
}

async function _saveTtx(rec, kind, key, btn) {
  const values = {};
  for (const inp of rec.el.querySelectorAll(".ttx-in")) {
    const raw = inp.value.trim().replace(/\s/g, "").replace(",", ".");
    if (raw === "") continue;
    if (!/^\d+(\.\d+)?$|^\.\d+$/.test(raw)) {
      const label = _splitLabel(_ttxFields(kind).find((f) => f[0] === inp.dataset.field)[1])[0];
      _toast("«" + label + "» — потрібне число", "err");
      inp.focus();
      return false;
    }
    values[inp.dataset.field] = parseFloat(raw);
  }
  btn.disabled = true;
  btn.textContent = "Збереження…";
  try {
    const payload = Object.assign({ type: kind, key, userId: _uid, updatedAt: Date.now() }, values);
    const res = await _commit(setDoc(doc(db, "shooting_specs", _specDocId(kind, key)), payload));
    if (!_specs[kind]) _specs[kind] = {};
    _specs[kind][_norm(key)] = values;
    _toast("ТТХ збережено" + (res === "slow" ? OFFLINE_NOTE : ""));
    return true;
  } catch (err) {
    _toastErr(err);
    btn.disabled = false;
    btn.textContent = "Зберегти";
    return false;
  }
}

// ================================================================
//  ДОВІДНИК
//  Дані — у reference.js (ТТХ зброї, боєприпаси, приціли, техніка,
//  конспект з вогневої підготовки). Файл вантажиться один раз.
// ================================================================
function _loadRef() {
  if (_ref) return Promise.resolve(_ref);
  if (_refLoading) return _refLoading;
  _refLoading = import("./reference.js").then((mod) => {
    _ref = mod.REFERENCE || [];
    _ammoLoad = mod.AMMO_LOAD || {};
    _weaponIndex = mod.WEAPON_INDEX || [];
    _grenadeIndex = _buildGrenadeIndex(_ref);
    _calibers = mod.CALIBERS || [];
    _refLoading = null;
    return _ref;
  }).catch((e) => {
    _refLoading = null;
    console.error("reference.js:", e);
    throw e;
  });
  return _refLoading;
}

// Ручні гранати з таблиці довідника: колонки «ТТХ ручних гранат · РГД-5» тощо
function _buildGrenadeIndex(ref) {
  const out = [];
  (ref || []).forEach((d) => d.blocks.forEach((b, bi) => {
    if (b.t !== "table") return;
    if (!/ручн\S*\s+гранат/i.test((b.caption || "") + " " + (b.header[0] || ""))) return;
    b.header.forEach((h, col) => {
      if (col === 0) return;
      const name = String(h).split("·").pop().trim();
      if (!name || out.some((x) => _refKey(x.name) === _refKey(name))) return;
      out.push({ name, doc: d.id, bi, col });
    });
  }));
  return out;
}

function _openRefTab() {
  const panel = $("panelRef");
  if (!_ref) {
    panel.innerHTML = '<div class="empty">Завантаження довідника…</div>';
    _refBuilt = false;
    _loadRef().then(() => { if (_tab === "ref") _renderRef(); }).catch(() => {
      if (_tab === "ref") panel.innerHTML = '<div class="empty">Довідник не завантажився. Перевір мережу й онови сторінку.</div>';
    });
    return;
  }
  _renderRef();
}

// Каркас будуємо один раз, далі оновлюємо лише тіло — поле пошуку не втрачає фокус
function _renderRef() {
  const panel = $("panelRef");
  if (!_refBuilt) {
    panel.innerHTML =
      '<label class="search">' + ICONS.search +
        '<input type="search" id="refSearch" class="input" placeholder="Пошук: АК-74, темп стрільби" autocomplete="off" enterkeyhint="search" aria-label="Пошук у довіднику" />' +
      "</label>" +
      '<div id="refBody"></div>';
    _refBuilt = true;
    let t = 0;
    const input = $("refSearch");
    input.addEventListener("input", () => {
      clearTimeout(t);
      t = setTimeout(() => {
        _rv.query = input.value;
        _rv.focus = -1;
        if (_norm(_rv.query).length >= 2) _rv.doc = null;
        _renderRefBody();
      }, 160);
    });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") input.blur(); });
    $("refBody").addEventListener("click", _onRefClick);
  }
  const inp = $("refSearch");
  if (inp.value !== _rv.query) inp.value = _rv.query;
  _renderRefBody();
}

function _renderRefBody() {
  const body = $("refBody");
  if (!body) return;
  const q = _norm(_rv.query);
  if (_rv.doc) {
    body.innerHTML = _refDocHtml(_rv.doc, q.length >= 2);
    if (_rv.focus >= 0) {
      const el = body.querySelector('[data-bi="' + _rv.focus + '"]');
      if (el) {
        el.classList.add("hit");
        requestAnimationFrame(() => el.scrollIntoView({ behavior: "smooth", block: "center" }));
      }
    }
    return;
  }
  body.innerHTML = q.length >= 2 ? _refSearchHtml(q) : _refHomeHtml();
}

function _refHomeHtml() {
  const sections = [];
  _ref.forEach((d) => {
    let s = sections.find((x) => x.name === d.section);
    if (!s) { s = { name: d.section, docs: [] }; sections.push(s); }
    s.docs.push(d);
  });
  return sections.map((s) =>
    '<div class="ref-group"><div class="ref-group-name">' + _esc(s.name) + '</div><div class="list">' +
    s.docs.map((d) =>
      '<button type="button" class="ref-item" data-doc="' + _esc(d.id) + '"><span class="ref-main">' +
        '<span class="ref-title">' + _esc(d.title) + "</span>" +
        (d.subtitle ? '<span class="ref-sub">' + _esc(d.subtitle) + "</span>" : "") +
      "</span>" + ICONS.chev + "</button>").join("") +
    "</div></div>").join("");
}

function _refSearchHtml(q) {
  const words = q.split(" ").filter(Boolean);
  const hits = [];
  _ref.forEach((d) => {
    d.blocks.forEach((b, bi) => {
      if (b.t === "table") {
        const rows = [];
        const headHit = words.every((w) => _norm(b.header.join(" ") + " " + (b.caption || "")).includes(w));
        b.rows.forEach((r) => {
          if (words.every((w) => _norm(r.join(" ")).includes(w))) rows.push(r);
        });
        if (rows.length || headHit) {
          hits.push({ doc: d, bi,
            title: b.caption || "Таблиця",
            snippet: rows.slice(0, 3).map((r) => r.filter(Boolean).slice(0, 4).join(" · ").replace(/\n/g, " ")).join(" | ") ||
              b.header.filter(Boolean).slice(0, 5).join(" · ").replace(/\n/g, " ") });
        }
      } else if (words.every((w) => _norm(b.v).includes(w))) {
        hits.push({ doc: d, bi, title: b.t === "h" ? b.v : "", snippet: b.t === "h" ? "" : b.v.slice(0, 180) });
      }
    });
  });
  if (!hits.length) return '<div class="empty">Нічого не знайдено. Спробуй іншу назву або частину слова.</div>';
  return '<div class="ref-found">Знайдено: ' + hits.length + (hits.length > 60 ? " — показано перші 60, уточни запит" : "") + "</div>" +
    '<div class="list">' + hits.slice(0, 60).map((h) =>
      '<button type="button" class="ref-item" data-doc="' + _esc(h.doc.id) + '" data-bi="' + h.bi + '"><span class="ref-main">' +
        '<span class="ref-doc">' + _esc(h.doc.title) + "</span>" +
        (h.title ? '<span class="ref-title">' + _esc(h.title) + "</span>" : "") +
        (h.snippet ? '<span class="ref-sub">' + _esc(h.snippet) + "</span>" : "") +
      "</span>" + ICONS.chev + "</button>").join("") + "</div>";
}

function _refDocHtml(docId, fromSearch) {
  const d = _ref.find((x) => x.id === docId);
  if (!d) return '<div class="empty">Розділ не знайдено.</div>';
  let firstTable = true;
  return '<button type="button" class="doc-back" data-act="back">' + ICONS.back + (fromSearch ? "Результати пошуку" : "Розділи") + "</button>" +
    '<h2 class="doc-title">' + _esc(d.title) + "</h2>" +
    (d.subtitle ? '<div class="doc-sub">' + _esc(d.subtitle) + "</div>" : "") +
    d.blocks.map((b, bi) => {
      if (b.t === "h") return '<h3 class="doc-h" data-bi="' + bi + '">' + _esc(b.v) + "</h3>";
      if (b.t === "p") return '<p class="doc-p selectable" data-bi="' + bi + '">' + _esc(b.v) + "</p>";
      const html = _refTableHtml(b, bi, firstTable);
      firstTable = false;
      return html;
    }).join("");
}

function _refTableHtml(tbl, bi, withHint) {
  const head = "<thead><tr>" + tbl.header.map((h, i) => '<th class="' + (i === 0 ? "first" : "") + '">' + _esc(h) + "</th>").join("") + "</tr></thead>";
  const rows = "<tbody>" + tbl.rows.map((r, ri) =>
    '<tr data-row="' + ri + '">' + r.map((c, i) => '<td class="' + (i === 0 ? "first" : "") + '">' + _esc(c) + "</td>").join("") + "</tr>").join("") + "</tbody>";
  const colBtn = tbl.header.length >= 3 ? '<button type="button" class="rt-btn" data-act="col" data-bi="' + bi + '">Один зразок</button>' : "";
  const cap = tbl.caption ? '<span class="rt-caption">' + _esc(tbl.caption) + "</span>" : "";
  return '<div class="rt-block" data-bi="' + bi + '">' +
    (cap || colBtn ? '<div class="rt-head">' + cap + colBtn + "</div>" : "") +
    '<div class="rt-scroll"><table class="rt">' + head + rows + "</table></div>" +
    (withHint ? '<div class="rt-hint">Торкнись рядка — він відкриється окремо</div>' : "") +
    "</div>";
}

function _onRefClick(e) {
  const item = e.target.closest(".ref-item[data-doc]");
  if (item) {
    _rv.doc = item.dataset.doc;
    _rv.focus = item.dataset.bi !== undefined ? parseInt(item.dataset.bi, 10) : -1;
    _renderRefBody();
    if (_rv.focus < 0) window.scrollTo(0, 0);
    return;
  }
  const act = e.target.closest("[data-act]");
  if (act && act.dataset.act === "back") {
    _rv.doc = null;
    _rv.focus = -1;
    _renderRefBody();
    window.scrollTo(0, 0);
    return;
  }
  if (act && act.dataset.act === "col") { _openRefColPicker(parseInt(act.dataset.bi, 10)); return; }
  const tr = e.target.closest(".rt tr[data-row]");
  if (tr) _openRefRow(parseInt(tr.closest(".rt-block").dataset.bi, 10), parseInt(tr.dataset.row, 10));
}

function _refTable(bi) {
  const d = _ref && _ref.find((x) => x.id === _rv.doc);
  const b = d && d.blocks[bi];
  return b && b.t === "table" ? b : null;
}

function _pairsHtml(pairs) {
  const rows = pairs.filter((p) => String(p[1]).trim() !== "").map((p) =>
    '<div><dt class="pre">' + _esc(p[0]) + '</dt><dd class="pre">' + _esc(p[1]) + "</dd></div>").join("");
  return rows ? '<dl class="meta first-flat pairs">' + rows + "</dl>" : '<div class="empty">Порожньо.</div>';
}

function _openRefRow(bi, ri) {
  const tbl = _refTable(bi);
  const row = tbl && tbl.rows[ri];
  if (!row) return;
  const title = String(row[0] || tbl.caption || "Рядок").replace(/\n/g, " · ");
  const rec = _openSheet({ tall: true });
  _setSheet(rec, '<div class="sheet-head"><span class="sheet-title">' + _esc(title) + "</span>" + _closeBtn + "</div>" +
    '<div class="sheet-body">' + _pairsHtml(row.map((c, i) => [tbl.header[i] || "", c]).slice(1)) + "</div>");
}

function _openRefColPicker(bi) {
  const tbl = _refTable(bi);
  if (!tbl) return;
  const items = tbl.header.map((h, i) => ({ h, i })).slice(1).filter((x) => String(x.h).trim());
  const rec = _openSheet({ tall: true });
  _setSheet(rec, '<div class="sheet-head"><span class="sheet-title">Обери зразок</span>' + _closeBtn + "</div>" +
    '<div class="sheet-body"><div class="opts">' + items.map((x) =>
      '<button type="button" class="opt" data-col="' + x.i + '"><span class="opt-name">' + _esc(String(x.h).replace(/\n/g, " · ")) + "</span>" + ICONS.chev + "</button>").join("") +
    "</div></div>");
  rec.onClick = (e) => {
    const b = e.target.closest("[data-col]");
    if (!b) return;
    const col = parseInt(b.dataset.col, 10);
    _setSheet(rec, '<div class="sheet-head"><span class="sheet-title">' + _esc(String(tbl.header[col] || "").replace(/\n/g, " · ")) + "</span>" + _closeBtn + "</div>" +
      '<div class="sheet-body">' + _pairsHtml(tbl.rows.map((r) => [r[0] || "", r[col] || ""])) + "</div>");
    rec.onClick = null;
  };
}

// З картки зброї чи набою — у довідник із пошуком за назвою
function _refFind(queryText) {
  _closeAllSheets();
  _rv = { doc: null, query: String(queryText || "").trim(), focus: -1 };
  if (_tab !== "ref") _switchTab("ref");
  else _openRefTab();
}

// ================================================================
//  БОЄКОМПЛЕКТ: скільки це БК (з таблиці БК довідника)
// ================================================================
function _bkFor(weaponName) {
  const n = _norm(weaponName).replace(/[\s"'«»]/g, "");
  if (!n) return null;
  let best = null;
  Object.keys(_ammoLoad || {}).forEach((k) => {
    const kn = _norm(k).replace(/[\s"'«»]/g, "");
    if (!kn) return;
    if (n === kn || n.startsWith(kn) || kn.startsWith(n)) {
      if (!best || kn.length > best.kn.length) best = { kn, name: k, data: _ammoLoad[k] };
    }
  });
  return best && best.data && best.data.at > 0 ? best : null;
}
function _bkText(weaponName, rounds) {
  const bk = _bkFor(weaponName);
  if (!bk || !rounds) return "";
  const n = rounds / bk.data.at;
  return "≈ " + (n >= 10 ? Math.round(n) : _numText(Math.round(n * 10) / 10)) + " БК";
}

// ================================================================
//  ПІДКАЗКИ ДЛЯ ПОЛІВ: спершу з твого журналу, далі — зразки з довідника
// ================================================================
function _rebuildDatalists() {
  const weaponFreq = {}, ammoFreq = {}, grenadeFreq = {}, grenadeTypeFreq = {};
  const calibers = new Set();
  const bump = (m, k) => { m[k] = (m[k] || 0) + 1; };
  _all.forEach((s) => {
    if (_isG(s)) {
      if (s.weapon) bump(grenadeFreq, s.weapon);
      if (s.ammo_type) bump(grenadeTypeFreq, s.ammo_type);
      return;
    }
    if (s.weapon) bump(weaponFreq, s.weapon);
    if (s.caliber) calibers.add(s.caliber);
    if (s.ammo_type) bump(ammoFreq, s.ammo_type);
  });
  const byFreq = (m) => Object.keys(m).sort((a, b) => m[b] - m[a]);
  const withRef = (own, ref) => own.concat(ref.filter((n) => !own.some((w) => _refKey(w) === _refKey(n))));
  _fill("dlWeapon", withRef(byFreq(weaponFreq), _weaponIndex.map((w) => w.name)));
  _fill("dlCaliber", withRef([...calibers].sort(), _calibers));
  _fill("dlAmmo", byFreq(ammoFreq));
  _fill("dlGrenade", withRef(byFreq(grenadeFreq), _grenadeIndex.map((g) => g.name)));
  _fill("dlGrenadeType", withRef(byFreq(grenadeTypeFreq), ["бойова", "навчальна", "імітаційна"]));
}
function _fill(id, values) {
  const dl = $(id);
  if (dl) dl.innerHTML = values.map((v) => '<option value="' + _esc(v) + '"></option>').join("");
}

// ================================================================
//  АВТОЗАПОВНЕННЯ ТТХ ІЗ ДОВІДНИКА
//  Значення в документах часто складені («440/460», «3.3/5.0»),
//  тому нічого не підставляється мовчки: спершу показуємо, що саме
//  візьмемо і з якого рядка таблиці, і лише після підтвердження
//  вставляємо у форму. Зберігаєш ТТХ, як і раніше, ти сам.
// ================================================================
function _refKey(s) {
  return String(s == null ? "" : s).toLowerCase()
    .replace(/[–—]/g, "-")
    .replace(/[\s«»"“”'’()]/g, "");
}

const TTX_MAP_WEAPON = [
  [/вбив|убійн/i, "lethal_range_m"],
  [/макс.{0,6}дальн.{0,6}польоту|мах\.?\s*дальн/i, "max_range_m"],
  [/калібр/i, "caliber_mm"],
  [/прицільн.{0,25}дальн/i, "sight_range_m"],
  [/прям.{0,6}постріл|пр\s*постр/i, "direct_shot_range_m"],
  [/темп\s*стрільби/i, "rate_of_fire"],
  [/бойова\s*швидкострільн|скорострільн|б[.\\/]?\s*шв/i, "combat_rate"],
  [/поч.{0,6}швидк|початкова\s*швидк/i, "muzzle_velocity"],
  [/^вага|^маса(?!\s*кулі)/i, "weight_kg"],
];

const TTX_MAP_AMMO = [
  [/^калібр\s*d/i, "bullet_diameter_mm"],
  [/вага\s*патрону/i, "cartridge_mass_g"],
  [/вага\s*кулі/i, "bullet_mass_g"],
  [/вага\s*пороху/i, "powder_mass_g"],
  [/початкова\s*швидкість/i, "v0_ms"],
  [/енергія/i, "e0_j"],
];

// Таблиця «Ручні гранати»: «Маса ящика з гранатами» сюди не потрапляє
const TTX_MAP_GRENADE = [
  [/маса\s*заряджен|^маса\s*гранат/i, "mass_g"],
  [/вибухов/i, "explosive_g"],
  [/радіус/i, "lethal_radius_m"],
  [/дальність\s*кидка/i, "throw_range_m"],
  [/час\s*горіння|сповільн/i, "fuse_delay_s"],
];

// Перше число з клітинки. Мінус не беремо: від'ємних ТТХ немає, а «До-25»
// чи «3,2-4,2» — це діапазони, не знак.
function _firstNumber(text) {
  const m = String(text).replace(/ /g, " ").match(/\d+(?:[.,]\d+)?/);
  if (!m) return null;
  const v = parseFloat(m[0].replace(",", "."));
  return isFinite(v) ? v : null;
}

function _fieldName(kind, field) {
  const hit = _ttxFields(kind).find((f) => f[0] === field);
  return hit ? _splitLabel(hit[1])[0] : field;
}

function _refTableAt(docId, bi) {
  const d = _ref && _ref.find((x) => x.id === docId);
  const b = d && d.blocks[bi];
  return b && b.t === "table" ? { doc: d, table: b } : null;
}

// Зброя / граната: шукаємо колонку зразка в таблицях довідника
function _refIndexMatch(index, name) {
  const n = _refKey(name);
  if (!n || !index.length) return null;
  let exact = null;
  let partial = null;
  index.forEach((w) => {
    const k = _refKey(w.name);
    if (k === n) { if (!exact) exact = w; return; }
    if (!partial && n.length >= 3 && k.length >= 3 && (k.startsWith(n) || n.startsWith(k))) partial = w;
  });
  return exact || partial;
}

// Значення з колонки зразка: рядки таблиці → поля ТТХ за картою map
function _autofillColumn(kind, hit, map) {
  if (!hit) return null;
  const at = _refTableAt(hit.doc, hit.bi);
  if (!at) return null;
  const used = {};
  const items = [];
  at.table.rows.forEach((r) => {
    const label = String(r[0] || "").replace(/\n/g, " ");
    const raw = String(r[hit.col] || "").trim();
    if (!raw || raw === "-" || raw === "—") return;
    const rule = map.find((m) => m[0].test(label));
    if (!rule || used[rule[1]]) return;
    const value = _firstNumber(raw);
    if (value === null) return;
    used[rule[1]] = true;
    items.push({ field: rule[1], label: _fieldName(kind, rule[1]), value, raw, srcLabel: label });
  });
  return items.length ? { source: at.doc.title + " · " + hit.name, items } : null;
}

// Набої: таблиця «Характеристики патронів»
function _ammoTable() {
  const d = _ref && _ref.find((x) => x.id === "ammo");
  if (!d) return null;
  const tables = d.blocks.map((b, bi) => ({ b, bi })).filter((x) => x.b.t === "table");
  const hit = tables.find((x) => /характеристики патронів/i.test(x.b.caption || "")) || tables[1];
  return hit ? { doc: d, table: hit.b } : null;
}

function _ammoCandidates(caliberText) {
  const at = _ammoTable();
  if (!at) return [];
  const digits = String(caliberText).replace(/\D/g, "");
  const base = (String(caliberText).match(/\d{1,2}[.,]\d{1,2}/) || [""])[0].replace(".", ",");
  const calCol = at.table.header.findIndex((h) => /^калібр/i.test(h));
  const exact = [];
  const loose = [];
  at.table.rows.forEach((r, ri) => {
    const nameDigits = (String(r[0]).match(/^[\d.,]+/) || [""])[0].replace(/\D/g, "");
    if (digits && nameDigits && (nameDigits === digits || nameDigits.startsWith(digits) || digits.startsWith(nameDigits))) {
      exact.push(ri);
      return;
    }
    if (base && calCol > 0 && String(r[calCol]).replace(".", ",").trim() === base) loose.push(ri);
  });
  return exact.length ? exact : loose;
}

function _autofillAmmo(ri) {
  const at = _ammoTable();
  const row = at && at.table.rows[ri];
  if (!row) return null;
  const used = {};
  const items = [];
  at.table.header.forEach((h, ci) => {
    if (ci === 0) return;
    const label = String(h || "").replace(/\n/g, " ");
    const raw = String(row[ci] || "").trim();
    if (!raw || raw === "-" || raw === "—") return;
    const rule = TTX_MAP_AMMO.find((m) => m[0].test(label));
    if (!rule || used[rule[1]]) return;
    const value = _firstNumber(raw);
    if (value === null) return;
    used[rule[1]] = true;
    items.push({ field: rule[1], label: _fieldName("ammo", rule[1]), value, raw, srcLabel: label });
  });
  return items.length ? { source: "Характеристики патронів · " + String(row[0]).replace(/\n/g, " "), items } : null;
}

function _openAutofill(kind, key, fallbackCaliber, formRec) {
  if (!_ref) {
    _toast("Довідник ще завантажується…");
    _loadRef().then(() => { if (_sheets.includes(formRec)) _openAutofill(kind, key, fallbackCaliber, formRec); })
      .catch(() => _toast("Довідник не завантажився", "err"));
    return;
  }
  if (kind === "weapon" || kind === "grenade") {
    const res = kind === "weapon"
      ? _autofillColumn("weapon", _refIndexMatch(_weaponIndex, key), TTX_MAP_WEAPON)
      : _autofillColumn("grenade", _refIndexMatch(_grenadeIndex, key), TTX_MAP_GRENADE);
    if (!res) { _toast("У довіднику немає такого зразка", "err"); return; }
    _showAutofill(kind, res, formRec);
    return;
  }
  const cands = _ammoCandidates(fallbackCaliber || key);
  if (!cands.length) { _toast("У довіднику немає такого калібру", "err"); return; }
  if (cands.length === 1) {
    const res = _autofillAmmo(cands[0]);
    if (!res) { _toast("У рядку немає числових даних", "err"); return; }
    _showAutofill(kind, res, formRec);
    return;
  }
  const at = _ammoTable();
  const rec = _openSheet({ tall: true });
  _setSheet(rec, '<div class="sheet-head"><span class="sheet-title">Який патрон?</span>' + _closeBtn + "</div>" +
    '<div class="sheet-sub">Цього калібру в довіднику кілька</div>' +
    '<div class="sheet-body"><div class="opts" style="margin-top:8px">' + cands.map((ri) =>
      '<button type="button" class="opt" data-ri="' + ri + '"><span class="opt-name">' + _esc(String(at.table.rows[ri][0]).replace(/\n/g, " ")) + "</span>" + ICONS.chev + "</button>").join("") +
    "</div></div>");
  rec.onClick = (e) => {
    const b = e.target.closest("[data-ri]");
    if (!b) return;
    const res = _autofillAmmo(parseInt(b.dataset.ri, 10));
    if (!res) { _toast("У рядку немає числових даних", "err"); return; }
    _showAutofill(kind, res, formRec, rec);
  };
}

function _showAutofill(kind, res, formRec, rec) {
  if (!rec) rec = _openSheet({ tall: true });
  _setSheet(rec, '<div class="sheet-head"><span class="sheet-title">Узяти з довідника</span>' + _closeBtn + "</div>" +
    '<div class="af-src">' + _esc(res.source) + "</div>" +
    '<div class="sheet-body">' + res.items.map((it) =>
      '<label class="af-row"><input type="checkbox" checked data-field="' + _esc(it.field) + '" data-value="' + _esc(it.value) + '" />' +
        '<span class="af-main"><span class="af-name">' + _esc(it.label) + '</span><span class="af-raw">' + _esc(it.srcLabel) + ": «" + _esc(it.raw) + "»</span></span>" +
        '<span class="af-val">' + _esc(_numText(it.value)) + "</span></label>").join("") +
      '<div class="af-note">Береться перше число з клітинки. Якщо в документі «440/460», у поле піде 440 — решту впиши сам.</div>' +
    "</div>" +
    '<div class="sheet-foot"><button type="button" class="btn btn-primary btn-block" data-act="apply">Вставити у форму</button></div>');
  rec.onClick = (e) => {
    if (!e.target.closest('[data-act="apply"]')) return;
    let n = 0;
    rec.el.querySelectorAll(".af-row input:checked").forEach((b) => {
      const input = formRec.el.querySelector('.ttx-in[data-field="' + b.dataset.field + '"]');
      if (!input) return;
      input.value = _numText(b.dataset.value);
      n++;
    });
    // Закриваємо вибір (і список патронів під ним) — лишається форма ТТХ
    while (_top() && _top() !== formRec) _closeSheet();
    _toast(n ? "Підставлено: " + n + " — перевір і натисни «Зберегти»" : "Нічого не вибрано");
  };
}
