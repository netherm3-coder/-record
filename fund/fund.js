// ================================================================
//  fund/fund.js — Фундамент: капітал («що маю зараз») і доходи — сухий журнал
//  Firestore — усе лише для адміна (див. firestore.rules):
//    fund_snapshots/{YYYY-MM-DD} { date, accounts:[{name, currency, amount}],
//                                   totalUSD, totalUAH, rates, createdAt, updatedAt }
//    fund_settings/main          { inflationRate, goalAmount, goalCurrency ("USD"|"UAH"), goalStart:"YYYY-MM-DD",
//                                   manualRates:{usdUah, eurUah, btcUsd, goldPerGram} (null — авто),
//                                   hiddenSources:[назви, яких не пропонувати при записі], updatedAt }
//    income_logs/{auto}          { date:"YYYY-MM-DD", month:"YYYY-MM" (з дати — за ним журнал),
//                                   source, amount, currency, note, createdAt, updatedAt }
//                                   Старіші записи мають ще amountUAH/amountUSD/rateUSD/rateEUR —
//                                   журнал їх не читає, а при редагуванні запису вони прибираються.
//                                   Найперші записи мають лише month, без date.
//    fund_deposits/{auto}        старий журнал внесків — лише архів для перегляду
// ================================================================

import { firebaseConfig } from "../firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import {
  collection, addDoc, updateDoc, setDoc, deleteDoc, doc, onSnapshot, query, orderBy, limit,
  writeBatch, deleteField, initializeFirestore, persistentLocalCache,
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import {
  getAuth, initializeAuth, onAuthStateChanged,
  browserLocalPersistence, indexedDBLocalPersistence, browserSessionPersistence,
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";

// Власник — акаунт з ADMIN_UID (firebase-config.js); інший акаунт проєкту бачить те саме, що гість.
// Через простір імен: старий firebase-config.js без ADMIN_UID не ламає сторінку.
import * as _cfgNs from "../firebase-config.js";
import "../theme.js";
const _ADMIN_UID = String(_cfgNs.ADMIN_UID || "");
const _isOwner = (u) => !!u && (!_ADMIN_UID || u.uid === _ADMIN_UID);

const app = initializeApp(firebaseConfig);
// Офлайн-пам'ять бази; інкогніто чи заблокований IndexedDB — без неї (як в app.js)
let db;
try {
  db = initializeFirestore(app, { localCache: persistentLocalCache() });
} catch (e) {
  db = initializeFirestore(app, {});
}
// Сесія входу — у localStorage, як на головній (див. app.js)
let auth;
try {
  auth = initializeAuth(app, {
    persistence: [browserLocalPersistence, indexedDBLocalPersistence, browserSessionPersistence],
  });
} catch (e) {
  auth = getAuth(app);
}

const $ = (id) => document.getElementById(id);
const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// ================= СТАН =================
// Оголошено до будь-яких викликів рендеру: інакше звернення до let до його
// рядка — ReferenceError (саме так ламався графік тренувань у app.js)
let isAdmin = false;
let unsubs = [];
let rateTimer = null;
let rulesWarned = false;
let snapshots = [];        // fund_snapshots, від нових до старих
let deposits = [];         // старі fund_deposits (архів)
let incomes = [];          // income_logs
let capChart = null;
let editingIncomeId = null;
// Журнал (запам'ятовується на телефоні): період "12m" — останні 12 місяців,
// "all" — увесь час, "2025" — рік; джерело "" — усі; валюта нового запису
let incPeriod = loadPref("fundIncPeriod", "12m");
let incSource = loadPref("fundIncSource", "");
let incCurrency = loadPref("fundIncCurrency", "UAH");
let incomesLoaded = false; // поки дані не прийшли, збережений фільтр не перевіряємо
// Синхронізація: { cache, pending } по колекціях — для рядка статусу
const sync = {};
let listenFailed = false;  // помилку доступу в статусі не перетираємо
let offlineTimer = null;
let sheetOpener = null;    // куди повернути фокус після панелі
let sheetSeq = 0;
let sheetKind = null;     // яка панель відкрита — щоб оновити її, коли прийдуть курси
let revealTimer = null;

function loadPref(key, def) { try { return localStorage.getItem(key) || def; } catch (e) { return def; } }
function savePref(key, v) { try { localStorage.setItem(key, v); } catch (e) {} }

// ================= ЗНАЧКИ =================
const svg = (d) => '<svg viewBox="0 0 24 24" aria-hidden="true">' + d + "</svg>";
const ICON = {
  pencil: svg('<path d="M4 20h4L18.5 9.5a2.8 2.8 0 0 0-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>'),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
  clock: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
  check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  chevron: svg('<path d="M6 9l6 6 6-6"/>'),
  download: svg('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>'),
  upload: svg('<path d="M12 16V5M7 10l5-5 5 5M5 20h14"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
};
const PENDING = '<span class="pending">' + ICON.clock + "не в хмарі</span>";

// ================= НАЛАШТУВАННЯ (fund_settings/main) =================
// Ціль, інфляція, курси вручну, сховані джерела — спільні для всіх пристроїв
const DEFAULTS = {
  inflationRate: 0.03,        // фактична інфляція долара у 2026 — ~2,4–3,5%
  goalAmount: 200000,
  goalCurrency: "USD",
  goalStart: "2025-04-12",    // коли поставив ціль
  manualRates: {},
  hiddenSources: [],
  // Розподіл доходу (Налаштування → «Розподіл доходу»); вимкнено, доки не ввімкнеш
  planOn: false,
  planNeeds: 50,              // % доходу місяця: базові витрати
  planWants: 30,              //                  вільні витрати
  planSave: 20,               //                  відкласти
  planCushionMonths: 6,       // подушка — місяців витрат
  planCapitalMult: 300,       // капітал без роботи — × місячних витрат (правило 4%: 25 річних)
  planExpenseMode: "income",  // "income" — базовий % від середнього доходу; "own" — свої витрати
  planExpenses: 0,            // свої витрати на місяць, ₴
};
const settings = { ...DEFAULTS };

function applySettings(d) {
  const r = num(d.inflationRate);
  settings.inflationRate = d.inflationRate !== undefined && r >= 0 && r < 1 ? r : DEFAULTS.inflationRate;
  settings.goalAmount = num(d.goalAmount) > 0 ? num(d.goalAmount) : DEFAULTS.goalAmount;
  settings.goalCurrency = d.goalCurrency === "UAH" ? "UAH" : "USD";
  settings.goalStart = /^\d{4}-\d{2}-\d{2}$/.test(d.goalStart || "") ? d.goalStart : DEFAULTS.goalStart;
  settings.manualRates = d.manualRates && typeof d.manualRates === "object" ? d.manualRates : {};
  settings.hiddenSources = Array.isArray(d.hiddenSources) ? d.hiddenSources : [];
  settings.planOn = d.planOn === true;
  const pct = (v, def) => (v !== undefined && num(v) >= 0 && num(v) <= 100 ? num(v) : def);
  settings.planNeeds = pct(d.planNeeds, DEFAULTS.planNeeds);
  settings.planWants = pct(d.planWants, DEFAULTS.planWants);
  settings.planSave = pct(d.planSave, DEFAULTS.planSave);
  if (Math.abs(settings.planNeeds + settings.planWants + settings.planSave - 100) > 0.01) {
    settings.planNeeds = DEFAULTS.planNeeds; settings.planWants = DEFAULTS.planWants; settings.planSave = DEFAULTS.planSave;
  }
  const m = num(d.planCushionMonths), k = num(d.planCapitalMult);
  settings.planCushionMonths = m >= 1 && m <= 24 ? m : DEFAULTS.planCushionMonths;
  settings.planCapitalMult = k >= 1 && k <= 1000 ? k : DEFAULTS.planCapitalMult;
  settings.planExpenseMode = d.planExpenseMode === "own" ? "own" : "income";
  settings.planExpenses = num(d.planExpenses) > 0 ? num(d.planExpenses) : 0;
}

async function saveSettings(patch, okText) {
  Object.assign(settings, patch);
  renderCapital();
  renderMenuValues();
  try {
    const res = await commit(setDoc(doc(db, "fund_settings", "main"), { ...patch, updatedAt: Date.now() }, { merge: true }));
    if (okText) toast(okText + (res === "slow" ? OFFLINE_NOTE : ""));
  } catch (e) { toastErr(e); }
}

// ================= ЦІЛЬ =================
// Ціль у своїй валюті, зростає на інфляцію від дати старту
function adjustedTarget() {
  const years = Math.max(0, (Date.now() - isoToDate(settings.goalStart).getTime()) / (365.25 * 864e5));
  return settings.goalAmount * Math.pow(1 + settings.inflationRate, years);
}
function fmtGoal(v) { return settings.goalCurrency === "UAH" ? fmtInt(v) + " ₴" : "$" + fmtInt(v); }

// ================= КУРСИ =================
// Автоматичні — з НБУ, CoinGecko, goldprice; свій курс у налаштуваннях їх перекриває
const RATE_DEFS = [
  { key: "usdUah", label: "USD/UAH", fmt: (v) => fmtDec(v, 4) + " ₴", src: "НБУ" },
  { key: "eurUah", label: "EUR/UAH", fmt: (v) => fmtDec(v, 4) + " ₴", src: "НБУ" },
  { key: "btcUsd", label: "BTC/USD", fmt: (v) => "$" + fmtInt(v), src: "CoinGecko" },
  { key: "goldPerGram", label: "Золото, 1 г", fmt: (v) => "$" + fmtDec(v, 2), src: "goldprice.org" },
];
let autoRates = {
  usdUah: parseFloat(loadPref("fund_usdUah", "")) || 41.5,
  eurUah: parseFloat(loadPref("fund_eurUah", "")) || 45.0,
  btcUsd: parseFloat(loadPref("fund_btcUsd", "")) || 65000,
  goldPerGram: parseFloat(loadPref("fund_goldGram", "")) || 95,
};
let ratesUpdatedAt = null;
function isManual(k) { return num(settings.manualRates && settings.manualRates[k]) > 0; }
function rate(k) { return isManual(k) ? num(settings.manualRates[k]) : autoRates[k]; }
function effRates() { return { usdUah: rate("usdUah"), eurUah: rate("eurUah"), btcUsd: rate("btcUsd"), goldPerGram: rate("goldPerGram") }; }

// Валюти рахунків у «Що маю»
const CAP_CURRENCIES = [
  ["UAH", "₴"], ["USD", "$"], ["EUR", "€"], ["USDT", "USDT"], ["BTC", "BTC"], ["XAU", "Золото, г"],
];

function toUSD(amount, cur, r = effRates()) {
  const a = num(amount);
  switch (cur) {
    case "USD": case "USDT": return a;
    case "UAH": return a / r.usdUah;
    case "EUR": return (a * r.eurUah) / r.usdUah;
    case "BTC": return a * r.btcUsd;
    case "XAU": return a * r.goldPerGram;
    default: return a / r.usdUah;
  }
}

async function fetchJSON(url, ms = 6000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

async function fetchRates() {
  try {
    const d = await fetchJSON("https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?valcode=USD&json");
    if (d?.[0]?.rate) { autoRates.usdUah = d[0].rate; savePref("fund_usdUah", d[0].rate); }
  } catch (e) {}
  try {
    const d = await fetchJSON("https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?valcode=EUR&json");
    if (d?.[0]?.rate) { autoRates.eurUah = d[0].rate; savePref("fund_eurUah", d[0].rate); }
  } catch (e) {}
  try {
    const d = await fetchJSON("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd");
    if (d?.bitcoin?.usd) { autoRates.btcUsd = d.bitcoin.usd; savePref("fund_btcUsd", d.bitcoin.usd); }
  } catch (e) {}
  try {
    const d = await fetchJSON("https://data-asg.goldprice.org/dbXRates/USD");
    if (d?.items?.[0]?.xauPrice > 0) {
      autoRates.goldPerGram = Math.round((d.items[0].xauPrice / 31.1035) * 100) / 100;
      savePref("fund_goldGram", autoRates.goldPerGram);
    }
  } catch (e) {}

  ratesUpdatedAt = new Date();
  renderCapital(false);
  renderMenuValues();
  if (!$("capEditor").hidden) updateEditorTotal();
  if (sheetKind === "rates") refreshRatesSheet();
}

// ================= ХЕЛПЕРИ =================
function num(x) { const n = typeof x === "number" ? x : parseFloat(x); return Number.isFinite(n) ? n : 0; }
function pad2(n) { return String(n).padStart(2, "0"); }
function fmtInt(n) { return Math.round(num(n)).toLocaleString("uk-UA"); }
function fmtDec(n, d) { return num(n).toLocaleString("uk-UA", { minimumFractionDigits: d, maximumFractionDigits: d }); }
function fmtUpTo(n, d) { return num(n).toLocaleString("uk-UA", { minimumFractionDigits: 0, maximumFractionDigits: d }); }
function fmtSigned(n, fmt) { const v = num(n); return (v > 0 ? "+" : v < 0 ? "−" : "") + fmt(Math.abs(v)); }
function fmtDate(s) { if (!s) return ""; const p = String(s).split("-"); return p.length === 3 ? p[2] + "." + p[1] + "." + p[0] : s; }
function esc(s) {
  if (s === undefined || s === null) return "";
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function todayISO() { const d = new Date(); return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
function monthKey(d = new Date()) { return d.getFullYear() + "-" + pad2(d.getMonth() + 1); }
function shiftMonth(k, delta) { const [y, m] = k.split("-").map(Number); return monthKey(new Date(y, m - 1 + delta, 1)); }
// 1 запис, 2 записи, 5 записів
function plural(n, one, few, many) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (b === 1 && a !== 11) return one;
  if (b >= 2 && b <= 4 && (a < 12 || a > 14)) return few;
  return many;
}

const MONTHS = ["Січень", "Лютий", "Березень", "Квітень", "Травень", "Червень", "Липень", "Серпень", "Вересень", "Жовтень", "Листопад", "Грудень"];
const MONTHS_GEN = ["січня", "лютого", "березня", "квітня", "травня", "червня", "липня", "серпня", "вересня", "жовтня", "листопада", "грудня"];
const WEEKDAYS = ["нд", "пн", "вт", "ср", "чт", "пт", "сб"];
const WEEKDAYS_FULL = ["неділя", "понеділок", "вівторок", "середа", "четвер", "пʼятниця", "субота"];
function monthName(k) { const [y, m] = k.split("-").map(Number); return MONTHS[m - 1] + " " + y; }
// «05.12», а з іншого року — «05.12.25»
function shortDate(iso) {
  const f = fmtDate(iso);
  return String(iso).slice(0, 4) === String(new Date().getFullYear()) ? f.slice(0, 5) : f.slice(0, 6) + f.slice(8);
}
function isoToDate(iso) { const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d); }

// Сума у своїй валюті: «12 000 ₴», «$450», «0,0123 BTC», «10 г золота»
function fmtAmount(amount, cur) {
  switch (cur) {
    case "UAH": return fmtUpTo(amount, 2) + " ₴";
    case "USD": return "$" + fmtUpTo(amount, 2);
    case "EUR": return fmtUpTo(amount, 2) + " €";
    case "USDT": return fmtUpTo(amount, 2) + " USDT";
    case "BTC": return fmtUpTo(amount, 8) + " BTC";
    case "XAU": return fmtUpTo(amount, 2) + " г золота";
    default: return fmtUpTo(amount, 2) + (cur ? " " + cur : "");
  }
}
function fmtUSD(n) { return "$" + (Math.abs(n) < 100 ? fmtUpTo(n, 2) : fmtInt(n)); }

// kind: "" — нейтральний, "ok", "warn" — офлайн/не в хмарі, "err" — помилка
function setStatus(text, kind = "") {
  const el = $("status");
  el.textContent = text;
  el.className = "status" + (kind ? " status-" + kind : "");
}

let toastTimer = null;
function toast(text, isErr) {
  const t = $("fundToast");
  t.textContent = text;
  t.classList.toggle("err", !!isErr);
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
}

function toastErr(err) {
  console.error(err);
  if (err && err.code === "permission-denied") toast("Немає доступу — онови правила Firestore", true);
  else toast("Помилка: " + (err && err.message ? err.message : err), true);
}

// Запис у базу: сервер чекаємо не довше 2,5 с. Без мережі запис уже лежить
// у кеші телефона й сам піде в хмару, коли з'явиться зв'язок.
const OFFLINE_NOTE = ". Офлайн — піде в хмару, коли буде зв'язок";
async function commit(promise) {
  const res = await Promise.race([
    promise.then(() => "ok"),
    new Promise((r) => setTimeout(() => r("slow"), 2500)),
  ]);
  if (res === "slow") promise.catch(toastErr);
  return res;
}

function scrollToEl(el) { el.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" }); }

// ================= ТЕМА =================
// Спільна для всіх сторінок (../theme.js): темна, світла або як у телефоні; вибір — у Налаштуваннях
// на головній. Кольори графіка капіталу беруться з теми — перебудовуємо, коли вона змінилась.
window.addEventListener("themechange", () => renderCapChart(true));

// ================= ДОСТУП =================
// Фундамент бачить лише власник; решті — «404», як в інших приватних модулях, і жодних запитів до бази.
// Слухач входу підключається в самому кінці файлу (див. СТАРТ), коли все вже оголошено.

function onAuth(user) {
  isAdmin = _isOwner(user);
  $("fund404").hidden = isAdmin;
  $("fundApp").hidden = !isAdmin;
  $("fundSettingsBtn").hidden = !isAdmin;
  $("status").hidden = !isAdmin;
  if (isAdmin) start();
  else { stop(); closeSheet(); }
}

function start() {
  if (unsubs.length) return;
  listenFailed = false;
  setStatus("Підключення…");
  renderCapital();
  renderIncome();
  renderMenuValues();
  fetchRates();
  rateTimer = setInterval(fetchRates, 5 * 60 * 1000);

  // includeMetadataChanges: знати, що прийшло з кешу телефона і що ще не дійшло до хмари
  unsubs.push(onSnapshot(query(collection(db, "fund_snapshots"), orderBy("date", "desc"), limit(400)), { includeMetadataChanges: true }, (snap) => {
    snapshots = snap.docs.map((d) => ({ id: d.id, ...d.data(), _pending: d.metadata.hasPendingWrites }));
    sync.snapshots = { cache: snap.metadata.fromCache, pending: snap.metadata.hasPendingWrites };
    renderCapital();
    updateSync();
  }, onListenError));

  unsubs.push(onSnapshot(doc(db, "fund_settings", "main"), (d) => {
    applySettings(d.exists() ? d.data() : {});
    renderCapital();
    renderIncome();
    renderMenuValues();
  }, onListenError));

  unsubs.push(onSnapshot(query(collection(db, "income_logs"), orderBy("month", "desc"), limit(3000)), { includeMetadataChanges: true }, (snap) => {
    incomes = snap.docs.map((d) => ({ id: d.id, ...d.data(), _pending: d.metadata.hasPendingWrites }));
    incomesLoaded = true;
    sync.incomes = { cache: snap.metadata.fromCache, pending: snap.metadata.hasPendingWrites };
    renderIncome();
    updateSync();
  }, onListenError));

  unsubs.push(onSnapshot(query(collection(db, "fund_deposits"), orderBy("date", "desc"), limit(300)), (snap) => {
    deposits = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderArchive();
  }, () => {}));
}

function stop() {
  unsubs.forEach((u) => u());
  unsubs = [];
  clearInterval(rateTimer);
  clearTimeout(offlineTimer);
  Object.keys(sync).forEach((k) => delete sync[k]);
}

// Рядок статусу: що не дійшло до хмари, чи це дані з кешу телефона
function updateSync() {
  if (listenFailed) return;
  const s = Object.values(sync);
  if (!s.length) return;
  clearTimeout(offlineTimer);
  if (s.some((x) => x.pending)) {
    const n = snapshots.filter((x) => x._pending).length + incomes.filter((x) => x._pending).length;
    setStatus("Не в хмарі" + (n ? ": " + n : "") + " — відправиться, коли буде зв'язок", "warn");
  } else if (s.some((x) => x.cache)) {
    // Перша відповідь завжди з кешу, сервер — за мить: «офлайн» лише якщо його довго немає
    offlineTimer = setTimeout(() => setStatus("Офлайн — показано збережене на телефоні", "warn"), 2500);
  } else {
    setStatus("Синхронізовано", "ok");
  }
}

function onListenError(err) {
  console.error("Fund listener:", err);
  listenFailed = true;
  clearTimeout(offlineTimer);
  if (err && err.code === "permission-denied") {
    setStatus("Немає доступу — онови правила Firestore", "err");
    if (!rulesWarned) {
      rulesWarned = true;
      const n = document.createElement("div");
      n.className = "notice";
      n.innerHTML = "Firestore не пускає до даних фундаменту. Онови правила: колекції " +
        "<b>fund_snapshots</b>, <b>fund_settings</b>, <b>income_logs</b> — лише для адміна.";
      $("fundApp").prepend(n);
    }
  } else {
    setStatus("Помилка зв'язку з базою", "err");
  }
}

// ================= ВКЛАДКИ =================
function setTab(name) {
  const tab = name === "income" ? "income" : "capital";
  document.querySelectorAll(".fund-tab").forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  });
  $("tabCapital").hidden = tab !== "capital";
  $("tabIncome").hidden = tab !== "income";
  savePref("fundTab", tab);
  // Графік малюємо, коли вкладка видима — інакше Chart.js рахує розмір 0×0
  if (tab === "capital") renderCapChart(true);
  else updateNav();
}
document.querySelectorAll(".fund-tab").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));

// ================= КАПІТАЛ =================

function snapLiveUSD(s) {
  return (s.accounts || []).reduce((t, a) => t + toUSD(a.amount, a.currency), 0);
}

function daysAgoText(iso) {
  const now = new Date();
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - isoToDate(iso)) / 864e5);
  if (days <= 0) return "сьогодні";
  if (days === 1) return "вчора";
  return days + " " + plural(days, "день", "дні", "днів") + " тому";
}

function renderCapital(withChart = true) {
  const s = snapshots[0] || null;
  const target = adjustedTarget();
  const totalUSD = s ? snapLiveUSD(s) : 0;
  const have = settings.goalCurrency === "UAH" ? totalUSD * rate("usdUah") : totalUSD; // у валюті цілі
  const pct = target > 0 ? (have / target) * 100 : 0;

  // Ціль: сума в цінах місяця старту + скільки це сьогодні з інфляцією
  const st = isoToDate(settings.goalStart);
  $("fundGoalBase").textContent = fmtGoal(settings.goalAmount);
  $("fundGoalSub").innerHTML = settings.inflationRate > 0
    ? "у цінах " + MONTHS_GEN[st.getMonth()] + " " + st.getFullYear() + ", сьогодні це <b>" + fmtGoal(target) + "</b>"
    : "без поправки на інфляцію";

  $("fundBarFill").style.width = Math.min(pct, 100) + "%";
  $("fundPercent").textContent = pct > 0 && pct < 0.01 ? "< 0,01%" : fmtDec(pct, 2) + "%";
  $("capUSD").textContent = fmtUSD(totalUSD);
  $("capUAH").textContent = fmtInt(totalUSD * rate("usdUah")) + " ₴";

  // Зміна між двома останніми станами; від якої дати — підписано
  const dEl = $("capDelta");
  if (snapshots.length >= 2) {
    const d = num(snapshots[0].totalUSD) - num(snapshots[1].totalUSD);
    dEl.textContent = fmtSigned(d, fmtUSD);
    dEl.className = "stat-value " + (d > 0 ? "text-up" : d < 0 ? "text-down" : "");
    $("capDeltaRef").textContent = "від " + shortDate(snapshots[1].date);
  } else {
    dEl.textContent = "—";
    dEl.className = "stat-value";
    $("capDeltaRef").textContent = "";
  }

  $("fundRemaining").innerHTML = "Залишилось <b>" + fmtGoal(Math.max(target - have, 0)) + "</b>";

  // Рахунки
  if (!s) {
    $("capAsOf").textContent = "Ще не записано. Натисни «Оновити стан» і впиши, що маєш.";
    $("capAccounts").innerHTML = "";
  } else {
    $("capAsOf").innerHTML = "Стан на " + fmtDate(s.date) + ", " + daysAgoText(s.date) +
      ". Долари — за сьогоднішнім курсом." + (s._pending ? " " + PENDING : "");
    const rows = (s.accounts || []).map((a) => ({ ...a, usd: toUSD(a.amount, a.currency) }))
      .sort((x, y) => y.usd - x.usd);
    $("capAccounts").innerHTML = rows.map((a) => {
      const share = totalUSD > 0 ? Math.round((a.usd / totalUSD) * 100) : 0;
      return '<div class="acc">' +
        '<div class="acc-main"><div class="acc-name">' + esc(a.name) + '</div><div class="acc-share">' + share + "%</div></div>" +
        '<div class="acc-side sens"><div class="acc-amt">' + fmtAmount(a.amount, a.currency) + "</div>" +
          (a.currency === "USD" || a.currency === "USDT" ? "" : '<div class="acc-usd">≈ ' + fmtUSD(a.usd) + "</div>") +
        "</div>" +
      "</div>";
    }).join("");
  }

  renderCapHistory();
  if (withChart) renderCapChart();
  renderPlan();
}

function renderCapHistory() {
  const wrap = $("capHistoryWrap");
  wrap.hidden = snapshots.length === 0;
  $("capHistorySummary").textContent = "Усі стани (" + snapshots.length + ")";
  $("capHistory").innerHTML = snapshots.map((s) =>
    '<div class="snap">' +
      '<div class="snap-main">' +
        '<div class="snap-date">' + fmtDate(s.date) + (s._pending ? PENDING : "") + "</div>" +
        '<div class="snap-sum sens">' + fmtUSD(num(s.totalUSD)) + "<span>" + fmtInt(s.totalUAH) + " ₴</span></div>" +
        '<div class="snap-acc">' + (s.accounts || []).map((a) => esc(a.name)).join(", ") + "</div>" +
      "</div>" +
      '<button type="button" class="icon-btn icon-btn-sm" data-edit-snap="' + esc(s.id) + '" aria-label="Виправити стан на ' + fmtDate(s.date) + '">' + ICON.pencil + "</button>" +
      '<button type="button" class="icon-btn icon-btn-sm danger" data-del-snap="' + esc(s.id) + '" aria-label="Видалити стан на ' + fmtDate(s.date) + '">' + ICON.trash + "</button>" +
    "</div>"
  ).join("");
  $("capHistory").querySelectorAll("[data-edit-snap]").forEach((b) => b.addEventListener("click", () => {
    const s = snapshots.find((x) => x.id === b.dataset.editSnap);
    if (s) openEditor(s);
  }));
  $("capHistory").querySelectorAll("[data-del-snap]").forEach((b) => b.addEventListener("click", async () => {
    const id = b.dataset.delSnap;
    if (!armButton(b, "Точно?")) return;
    try {
      const res = await commit(deleteDoc(doc(db, "fund_snapshots", id)));
      toast("Видалено" + (res === "slow" ? OFFLINE_NOTE : ""));
    } catch (e) { toastErr(e); }
  }));
}

function cssVar(name, fallback) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

// Chart.js з CDN; без інтернету при відкритті сторінки він може не завантажитись
const CHART_MISSING = "Графік не завантажився — немає інтернету. Онови сторінку, коли з'явиться зв'язок.";

// animate — лише коли графік з'являється чи його перемикаєш сам; оновлення даних
// (свій запис, підтвердження хмари) перемальовують без анімації, щоб не смикався
function renderCapChart(animate = false) {
  const box = $("capChartBox");
  const enough = snapshots.length >= 2;
  const canDraw = enough && !!window.Chart;
  box.hidden = !canDraw;
  $("capChartEmpty").hidden = canDraw;
  $("capChartEmpty").textContent = enough ? CHART_MISSING : "Графік з'явиться після другого збереженого стану.";
  const had = !!capChart;
  if (capChart) { capChart.destroy(); capChart = null; }
  if (!canDraw || $("tabCapital").hidden) return;

  const pts = snapshots.slice().reverse();
  const tick = cssVar("--text-2", "#8a8d93");
  const grid = cssVar("--line", "#232429");
  const line = cssVar("--accent", "#fe9c2d");
  const surface = cssVar("--surface", "#131416");
  const font = { family: "Inter, system-ui, sans-serif", size: 12 };
  capChart = new Chart($("capChart"), {
    type: "line",
    data: {
      labels: pts.map((s) => shortDate(s.date)),
      datasets: [{
        data: pts.map((s) => Math.round(num(s.totalUSD) * 100) / 100),
        borderColor: line,
        backgroundColor: line,
        borderWidth: 2,
        pointRadius: 3,
        pointHoverRadius: 6,
        pointBorderColor: surface,
        pointBorderWidth: 2,
        pointHitRadius: 16,
        tension: 0.25,
        fill: false,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: had && !animate ? false : undefined,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          displayColors: false,
          titleFont: { ...font, weight: "600" },
          bodyFont: font,
          callbacks: {
            title: (items) => "Стан на " + fmtDate(pts[items[0].dataIndex].date),
            label: (c) => fmtUSD(c.parsed.y) + ", " + fmtInt(pts[c.dataIndex].totalUAH) + " ₴",
          },
        },
      },
      scales: {
        x: { ticks: { color: tick, font, maxRotation: 0, autoSkip: true }, grid: { display: false }, border: { display: false } },
        y: { beginAtZero: true, ticks: { color: tick, font, maxTicksLimit: 5, callback: (v) => "$" + fmtInt(v) }, grid: { color: grid }, border: { display: false } },
      },
    },
  });
}

// ---------- Розподіл доходу ----------
// Правило 50/30/20 від доходу місяця (того, що отримав на руки), подушка — місяці витрат,
// капітал без роботи — × місячних витрат (300 — правило 4%: 25 річних витрат).
// Витрати — свої або базовий % від середнього доходу за останні 6 повних місяців:
// один великий місяць не перекручує подушку й капітал. Подушку з капіталом не порівнюємо.
function toUAH(amount, cur, r = effRates()) { return cur === "UAH" ? num(amount) : toUSD(amount, cur, r) * r.usdUah; }
function monthIncomeUAH(k, r) {
  return incomes.filter((e) => incomeMonth(e) === k).reduce((sum, e) => sum + toUAH(e.amount, e.currency || "UAH", r), 0);
}
// Середній дохід за повні місяці (до 6), починаючи з місяця першого запису
function avgIncomeUAH(r) {
  const first = incomes.reduce((m, e) => { const k = incomeMonth(e); return k && (!m || k < m) ? k : m; }, "");
  const cur = monthKey();
  const months = [];
  for (let i = 1; i <= 6; i++) {
    const k = shiftMonth(cur, -i);
    if (first && k >= first) months.push(k);
  }
  if (!months.length) return { avg: 0, n: 0 };
  return { avg: months.reduce((sum, k) => sum + monthIncomeUAH(k, r), 0) / months.length, n: months.length };
}
function renderPlan() {
  const card = $("planCard");
  if (!card) return;
  card.hidden = !isAdmin || !settings.planOn;
  if (card.hidden) { card.innerHTML = ""; return; }
  const r = effRates();
  const k = monthKey();
  const income = monthIncomeUAH(k, r);
  const own = settings.planExpenseMode === "own" && settings.planExpenses > 0;
  const { avg, n } = avgIncomeUAH(r);
  const base = n ? avg : income; // повних місяців ще немає — від поточного
  const expenses = own ? settings.planExpenses : (base * settings.planNeeds) / 100;
  const uah = (v) => fmtInt(v) + " ₴";
  const pctTxt = (v) => fmtUpTo(v, 1) + "%";
  const row = (label, sub, value, cls = "") =>
    '<div class="plan-row' + (cls ? " " + cls : "") + '"><span>' + label + (sub ? "<small>" + sub + "</small>" : "") + "</span>" +
    '<b class="sens">' + value + "</b></div>";

  let html = '<div class="plan-head"><h2 class="card-title">Розподіл доходу</h2><span class="plan-month">' + monthName(k) + "</span></div>";
  if (income > 0) {
    html +=
      '<div class="plan-income"><span>Отримано за місяць</span><b class="sens">' + uah(income) + "</b></div>" +
      '<div class="plan-rows">' +
        row("Базові витрати", pctTxt(settings.planNeeds), "до " + uah((income * settings.planNeeds) / 100)) +
        row("Вільні витрати", pctTxt(settings.planWants), "до " + uah((income * settings.planWants) / 100)) +
        row("Відкласти", pctTxt(settings.planSave), uah((income * settings.planSave) / 100), "plan-save") +
      "</div>";
  } else {
    html += '<p class="hint plan-empty">Цього місяця доходів ще не записано — розподіл зʼявиться з першим записом.</p>';
  }
  if (expenses > 0) {
    const capital = expenses * settings.planCapitalMult;
    html +=
      '<div class="plan-block">' + row("Подушка", "×" + fmtUpTo(settings.planCushionMonths, 1), uah(expenses * settings.planCushionMonths)) + "</div>" +
      '<div class="plan-block">' + row("Капітал без роботи", "×" + fmtUpTo(settings.planCapitalMult, 0), uah(capital)) +
        '<div class="plan-note sens">≈ ' + fmtUSD(capital / r.usdUah) + ". Ціль Фундаменту зараз — " + fmtGoal(adjustedTarget()) + ".</div>" +
      "</div>" +
      '<div class="plan-note plan-basis">Витрати — <span class="sens">' + uah(expenses) + "</span> на місяць" +
        (own ? ", свої" : ": " + pctTxt(settings.planNeeds) + " середнього доходу " +
          (n ? "за " + n + " " + plural(n, "місяць", "місяці", "місяців") : "цього місяця")) + ".</div>";
  } else {
    html += '<p class="hint">Подушка й капітал зʼявляться з першими доходами — або впиши свої витрати в налаштуваннях.</p>';
  }
  card.innerHTML = html;
}

// ---------- Редактор «Що маю зараз» ----------
function currencyOptions(sel) {
  return CAP_CURRENCIES.map(([v, l]) => '<option value="' + v + '"' + (v === sel ? " selected" : "") + ">" + l + "</option>").join("");
}

function addRow(a = {}) {
  const row = document.createElement("div");
  row.className = "edit-row";
  row.innerHTML =
    '<input type="text" class="input row-name" placeholder="Назва, напр. Моно" autocomplete="off" aria-label="Назва рахунку" value="' + esc(a.name || "") + '" />' +
    '<div class="edit-line">' +
      '<input type="number" class="input row-amount" placeholder="Сума" min="0" step="any" inputmode="decimal" aria-label="Сума" value="' + (a.amount !== undefined ? esc(a.amount) : "") + '" />' +
      '<select class="input row-cur" aria-label="Валюта">' + currencyOptions(a.currency || "UAH") + "</select>" +
      '<button type="button" class="icon-btn icon-btn-sm row-del" aria-label="Прибрати рахунок">' + ICON.close + "</button>" +
    "</div>";
  row.querySelector(".row-del").addEventListener("click", () => { row.remove(); updateEditorTotal(); });
  row.querySelectorAll("input, select").forEach((el) => el.addEventListener("input", updateEditorTotal));
  $("capRows").appendChild(row);
  return row;
}

function readRows() {
  return [...$("capRows").querySelectorAll(".edit-row")].map((r) => ({
    name: r.querySelector(".row-name").value.trim(),
    amountRaw: r.querySelector(".row-amount").value.trim(),
    currency: r.querySelector(".row-cur").value,
  }));
}

function updateEditorTotal() {
  const usd = readRows().reduce((t, r) => t + toUSD(num(r.amountRaw), r.currency), 0);
  $("capEditorTotal").textContent = "Разом " + fmtUSD(usd) + ", " + fmtInt(usd * rate("usdUah")) + " ₴ за поточними курсами";
}

function updateDateHint() {
  const d = $("capDate").value;
  $("capDateHint").textContent = snapshots.some((s) => s.id === d) ? "За цю дату вже є стан — його буде замінено." : "";
}
$("capDate").addEventListener("input", updateDateHint);

// Без аргументу — новий стан на сьогодні з рахунками останнього;
// зі станом з історії — виправити саме його (та сама дата, ті самі рахунки)
function openEditor(fix = null) {
  $("capRows").innerHTML = "";
  const s = fix || snapshots[0];
  if (s && s.accounts && s.accounts.length) s.accounts.forEach((a) => addRow(a));
  else addRow();
  $("capDate").value = fix ? fix.date : todayISO();
  updateDateHint();
  updateEditorTotal();
  $("capEditor").hidden = false;
  $("capEditBtn").hidden = true;
  $("capAccounts").hidden = true;
  if (fix) scrollToEl($("capEditor"));
}
function closeEditor() {
  $("capEditor").hidden = true;
  $("capEditBtn").hidden = false;
  $("capAccounts").hidden = false;
}
$("capEditBtn").addEventListener("click", () => openEditor());
$("capCancel").addEventListener("click", closeEditor);
$("capAddRow").addEventListener("click", () => { addRow().querySelector(".row-name").focus(); });

$("capSave").addEventListener("click", async () => {
  const date = $("capDate").value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { toast("Вкажи дату", true); return; }
  if (date > todayISO()) { toast("Дата ще не настала", true); return; }

  const accounts = [];
  for (const r of readRows()) {
    if (!r.name && !r.amountRaw) continue; // порожній рядок
    if (!r.name) { toast("Дай назву рахунку з сумою " + r.amountRaw, true); return; }
    const amount = r.amountRaw === "" ? 0 : parseFloat(r.amountRaw);
    if (!Number.isFinite(amount) || amount < 0) { toast("Неправильна сума: " + r.name, true); return; }
    accounts.push({ name: r.name, currency: r.currency, amount });
  }
  if (!accounts.length) { toast("Додай хоча б один рахунок", true); return; }

  const totalUSD = accounts.reduce((t, a) => t + toUSD(a.amount, a.currency), 0);
  const prev = snapshots.find((s) => s.id === date);
  const data = {
    date,
    accounts,
    totalUSD: Math.round(totalUSD * 100) / 100,
    totalUAH: Math.round(totalUSD * rate("usdUah") * 100) / 100,
    rates: effRates(),
    createdAt: prev && prev.createdAt ? prev.createdAt : Date.now(),
    updatedAt: Date.now(),
  };

  const btn = $("capSave");
  btn.disabled = true;
  btn.textContent = "Збереження…";
  try {
    const res = await commit(setDoc(doc(db, "fund_snapshots", date), data));
    closeEditor();
    toast("Стан на " + fmtDate(date) + " збережено" + (res === "slow" ? OFFLINE_NOTE : ""));
  } catch (e) {
    toastErr(e);
  } finally {
    btn.disabled = false;
    btn.textContent = "Зберегти стан";
  }
});

// ---------- Архів старих внесків ----------
function renderArchive() {
  const wrap = $("depArchive");
  wrap.hidden = deposits.length === 0;
  $("depSummary").textContent = "Архів внесків (" + deposits.length + ")";
  $("depList").innerHTML = deposits.map((d) => {
    const cur = d.currency || "UAH";
    const amount = d.originalAmount || d.amountUAH || 0;
    return '<div class="dep">' +
      '<span class="dep-amt">+' + fmtAmount(amount, cur) + "</span>" +
      '<span class="dep-date">' + fmtDate(d.date) + "</span>" +
      (d.note ? '<div class="dep-note">' + esc(d.note) + "</div>" : "") +
    "</div>";
  }).join("");
}

// ================= ДОХОДИ: СУХИЙ ЖУРНАЛ =================
// Лише те, що отримав: дата, джерело, сума у своїй валюті, нотатка.
// Жодних курсів і перерахунків — підсумки окремо по кожній валюті.

const CUR_ORDER = ["UAH", "USD", "EUR", "USDT"];
const CUR_SHORT = { UAH: "₴", USD: "$", EUR: "€", USDT: "USDT" };

// Місяць запису: з поля month, а для запису без нього — з дати
function incomeMonth(e) {
  if (e.month) return e.month;
  return e.date ? String(e.date).slice(0, 7) : null;
}
// Сортування: дата (у найперших записів її немає), потім коли записано
function incomeSortKey(e) {
  return (e.date || (incomeMonth(e) || "") + "-00") + "|" + String(num(e.createdAt)).padStart(15, "0");
}
function srcName(e) { return (e.source || "Без джерела").trim(); }

// Підсумок по валютах: [["UAH", 12500], ["USD", 200]]
function totalsByCurrency(list) {
  const t = {};
  for (const e of list) { const c = e.currency || "UAH"; t[c] = (t[c] || 0) + num(e.amount); }
  const extra = Object.keys(t).filter((c) => !CUR_ORDER.includes(c)).sort();
  return CUR_ORDER.filter((c) => t[c]).concat(extra).map((c) => [c, Math.round(t[c] * 100) / 100]);
}

// Джерела за частотою: для швидких кнопок, підказок і списку в налаштуваннях
function sourcesByFrequency() {
  const f = {};
  for (const e of incomes) {
    const s = (e.source || "").trim();
    if (!s) continue;
    if (!f[s]) f[s] = { n: 0, last: e };
    f[s].n++;
    if (num(e.createdAt) > num(f[s].last.createdAt)) f[s].last = e;
  }
  return Object.entries(f)
    .sort((a, b) => b[1].n - a[1].n || num(b[1].last.createdAt) - num(a[1].last.createdAt))
    .map(([name, v]) => ({ name, n: v.n, last: v.last }));
}
function sourceNames() { return sourcesByFrequency().map((s) => s.name); }

// «стипендія», «Стипендія  » — під уже наявною назвою, інакше одне джерело
// розпадеться на кілька. except — джерело, яке зараз перейменовуємо.
function canonicalSource(raw, except = null) {
  const clean = String(raw || "").replace(/\s+/g, " ").trim();
  const low = clean.toLocaleLowerCase("uk-UA");
  return sourceNames().find((n) => n !== except && n.toLocaleLowerCase("uk-UA") === low) || clean;
}

function incomeYears() {
  const ys = new Set();
  for (const e of incomes) { const k = incomeMonth(e); if (k) ys.add(k.slice(0, 4)); }
  return [...ys].sort().reverse();
}

// Чи потрапляє місяць у вибраний період
function inPeriod(k) {
  if (!k) return false;
  if (incPeriod === "all") return true;
  if (incPeriod === "12m") return k >= shiftMonth(monthKey(), -11);
  return k.startsWith(incPeriod + "-");
}
function periodLabel() {
  if (incPeriod === "all") return "Отримано за весь час";
  if (incPeriod === "12m") return "Отримано за останні 12 місяців";
  return "Отримано у " + incPeriod + " році";
}

function renderIncome() {
  // Збереженого року чи джерела вже немає (усе видалено) — показуємо загальне
  if (incomesLoaded) {
    if (incPeriod !== "12m" && incPeriod !== "all" && !incomeYears().includes(incPeriod)) incPeriod = "12m";
    if (incSource && !sourceNames().includes(incSource)) incSource = "";
  }
  renderSuggest();
  renderPeriods();
  renderSourceBtn();
  renderJournal();
  updateNav();
  renderPlan();
}

function renderPeriods() {
  const years = incomeYears();
  if (!incomesLoaded && incPeriod !== "12m" && incPeriod !== "all" && !years.includes(incPeriod)) years.push(incPeriod);
  const items = [["12m", "12 міс"]].concat(years.map((y) => [y, y]), [["all", "Увесь час"]]);
  $("incPeriods").innerHTML = items.map(([v, l]) =>
    '<button type="button" class="pill' + (v === incPeriod ? " active" : "") + '" data-period="' + v + '" aria-pressed="' + (v === incPeriod) + '">' + l + "</button>"
  ).join("");
  $("incPeriods").querySelectorAll("[data-period]").forEach((b) => b.addEventListener("click", () => {
    incPeriod = b.dataset.period;
    savePref("fundIncPeriod", incPeriod);
    renderIncome();
  }));
}

function renderSourceBtn() {
  const b = $("incSourceBtn");
  b.innerHTML = '<span class="opt-name">' + esc(incSource || "Усі джерела") + "</span>" + ICON.chevron;
  b.classList.toggle("active", !!incSource);
  b.setAttribute("aria-label", "Джерело: " + (incSource || "усі") + ". Змінити");
}

function amountsHTML(totals) {
  return totals.map(([c, v]) => "<span>" + fmtAmount(v, c) + "</span>").join("");
}

function renderJournal() {
  const list = incomes.filter((e) => inPeriod(incomeMonth(e)) && (!incSource || srcName(e) === incSource));

  // Підсумок за період: головна валюта великим, решта — під нею
  const totals = totalsByCurrency(list);
  $("incSumLabel").textContent = periodLabel();
  $("incSumValue").textContent = totals.length ? fmtAmount(totals[0][1], totals[0][0]) : "0 ₴";
  $("incSumExtra").innerHTML = amountsHTML(totals.slice(1));
  $("incSumMeta").textContent = list.length + " " + plural(list.length, "запис", "записи", "записів");

  // Місяці від нових до старих, у місяці — записи від нових до старих
  const byMonth = {};
  for (const e of list) (byMonth[incomeMonth(e)] = byMonth[incomeMonth(e)] || []).push(e);
  const keys = Object.keys(byMonth).sort().reverse();
  $("incList").innerHTML = keys.map((k) => {
    const rows = byMonth[k].slice().sort((a, b) => (incomeSortKey(a) < incomeSortKey(b) ? 1 : -1));
    return '<div class="month" data-month="' + k + '">' +
      '<div class="month-head"><span class="month-name">' + monthName(k) + '</span><span class="month-total sens">' + amountsHTML(totalsByCurrency(rows)) + "</span></div>" +
      '<div class="month-rows">' + rows.map(rowHTML).join("") + "</div>" +
    "</div>";
  }).join("");
  $("incList").querySelectorAll("[data-rec]").forEach((b) => b.addEventListener("click", () => openRecord(b.dataset.rec, b)));

  // Порожньо: або ще нічого немає, або фільтр нічого не знайшов
  const empty = $("incEmpty");
  empty.hidden = keys.length > 0;
  if (!incomes.length) {
    empty.innerHTML = "Записів ще немає. Перший додай у формі вище.";
  } else if (!keys.length) {
    empty.innerHTML = "За цей період" + (incSource ? " у «" + esc(incSource) + "»" : "") + " записів немає." +
      (incSource ? '<br><button type="button" class="btn btn-secondary" id="incShowAll">Показати всі джерела</button>' : "");
    const all = $("incShowAll");
    if (all) all.addEventListener("click", () => { incSource = ""; savePref("fundIncSource", ""); renderIncome(); });
  }
}

function rowHTML(e) {
  let day = "<b>—</b><small></small>";
  if (e.date) {
    const d = isoToDate(e.date);
    day = "<b>" + d.getDate() + "</b><small>" + WEEKDAYS[d.getDay()] + "</small>";
  }
  return '<button type="button" class="row" data-rec="' + esc(e.id) + '">' +
    '<span class="row-day">' + day + "</span>" +
    '<span class="row-main"><span class="row-src">' + esc(e.source) + "</span>" +
      (e.note ? '<span class="row-note">' + esc(e.note) + "</span>" : "") + "</span>" +
    '<span class="row-amt sens">' + fmtAmount(e.amount, e.currency || "UAH") + (e._pending ? PENDING : "") + "</span>" +
  "</button>";
}

// ---------- Список джерел під полем ----------
// Вбудований <datalist> у Brave/Android не показується, тому список свій:
// на дотик — усі джерела від найчастішого, під час набору — ті, що містять набране
const SUGGEST_MAX = 8;
function renderSuggest() {
  const box = $("incSourceSuggest");
  const input = $("incSource");
  const open = document.activeElement === input;
  const q = input.value.replace(/\s+/g, " ").trim().toLocaleLowerCase("uk-UA");
  // Сховані в налаштуваннях джерела не пропонуємо
  let list = sourcesByFrequency().filter((s) => !settings.hiddenSources.includes(s.name));
  if (q) list = list.filter((s) => s.name.toLocaleLowerCase("uk-UA").includes(q));
  // Уже вписано саме це джерело — список не потрібен
  if (list.length === 1 && list[0].name.toLocaleLowerCase("uk-UA") === q) list = [];
  list = list.slice(0, SUGGEST_MAX);
  const show = open && list.length > 0;
  box.hidden = !show;
  input.setAttribute("aria-expanded", show ? "true" : "false");
  if (!show) { box.innerHTML = ""; return; }
  box.innerHTML = list.map((s) =>
    '<button type="button" class="suggest-item" role="option" data-name="' + esc(s.name) + '" tabindex="-1">' +
      '<span class="opt-name">' + esc(s.name) + '</span><span class="opt-count">' + s.n + "</span></button>").join("");
  box.querySelectorAll(".suggest-item").forEach((b) => {
    // pointerdown без фокуса: поле не втрачає фокус, клавіатура не ховається
    b.addEventListener("pointerdown", (e) => e.preventDefault());
    b.addEventListener("click", () => {
      input.value = b.dataset.name;
      box.hidden = true;
      input.setAttribute("aria-expanded", "false");
      $("incAmount").focus();
    });
  });
}
{
  const input = $("incSource");
  input.addEventListener("focus", () => {
    renderSuggest();
    // Поле — під верх екрана, щоб список не ховався під клавіатурою
    setTimeout(() => {
      if (document.activeElement !== input || $("incSourceSuggest").hidden) return;
      const r = input.getBoundingClientRect();
      if (r.bottom > window.innerHeight * 0.4) window.scrollBy({ top: r.top - 72, behavior: reduceMotion ? "auto" : "smooth" });
    }, 250);
  });
  input.addEventListener("input", renderSuggest);
  input.addEventListener("blur", () => setTimeout(renderSuggest, 120));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("incSourceSuggest").hidden) { e.stopPropagation(); $("incSourceSuggest").hidden = true; input.setAttribute("aria-expanded", "false"); }
  });
}

// ---------- Перехід «Записати / Журнал» ----------
document.querySelectorAll("#incNav [data-jump]").forEach((b) => b.addEventListener("click", () => scrollToEl($(b.dataset.jump))));
function updateNav() {
  // Поки сторінка схована (до входу), розміри нульові — не рахуємо
  if ($("fundApp").hidden || $("tabIncome").hidden) return;
  const inJournal = $("incJournal").getBoundingClientRect().top < window.innerHeight * 0.45;
  document.querySelectorAll("#incNav [data-jump]").forEach((b) => {
    const on = (b.dataset.jump === "incJournal") === inJournal;
    b.classList.toggle("active", on);
    if (on) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current");
  });
}
window.addEventListener("scroll", updateNav, { passive: true });
window.addEventListener("resize", updateNav);

// ================= НИЖНЯ ПАНЕЛЬ =================
// Рівні: openChild відкриває панель на рівень нижче (Налаштування → Ціль → …); «←» у заголовку
// і кнопка «Назад» телефона повертають на рівень вище, з верхнього — закривають панель.
// Кожен рівень — запис в історії браузера, тож «Назад» не викидає зі сторінки.
let sheetOpen = false;
let sheetParents = [];   // як знову відкрити рівні вище
let sheetOnClose = null; // підтвердження: закрили без відповіді — «ні»
let histDepth = 0;       // скільки записів історії тримає відкрита панель
let ignorePop = 0;

function histPush() {
  try {
    history.pushState({ fundSheet: histDepth + 1 }, "");
    histDepth++;
  } catch (e) { /* без історії — «Назад» просто закриє сторінку */ }
}
function dropOnClose() {
  const fn = sheetOnClose;
  sheetOnClose = null;
  if (fn) fn();
}

function openSheet(title, html, opener, kind = null) {
  if (!sheetOpen) {
    sheetOpen = true;
    sheetParents = [];
    sheetOpener = opener || document.activeElement;
    histPush();
  }
  dropOnClose();
  sheetSeq++;
  sheetKind = kind;
  $("sheetTitle").textContent = title;
  $("sheetBody").innerHTML = html;
  $("sheetBody").scrollTop = 0;
  $("sheetBack").hidden = sheetParents.length === 0;
  $("sheet").hidden = false;
  $("sheetScrim").classList.add("show");
  document.body.classList.add("no-scroll");
  requestAnimationFrame(() => $("sheet").classList.add("open"));
  // Фокус — на саму панель: читач екрана оголосить її, а рамка фокуса не з'являється від дотику
  $("sheet").focus({ preventScroll: true });
}
// Панель на рівень нижче: reopenParent знову відкриває поточну
function openChild(reopenParent, openFn) {
  sheetParents.push(reopenParent);
  histPush();
  openFn();
}
function sheetUp() {
  if (histDepth > 0) history.back();
  else if (sheetParents.length) sheetParents.pop()();
  else closeSheet();
}
function closeSheet(fromPop = false) {
  if (!sheetOpen) return;
  sheetOpen = false;
  dropOnClose();
  const seq = ++sheetSeq;
  sheetKind = null;
  sheetParents = [];
  $("sheet").classList.remove("open");
  $("sheetScrim").classList.remove("show");
  document.body.classList.remove("no-scroll");
  setTimeout(() => {
    if (seq !== sheetSeq) return; // встигли відкрити знову
    $("sheet").hidden = true;
    $("sheetBody").innerHTML = "";
  }, reduceMotion ? 0 : 230);
  if (sheetOpener && document.contains(sheetOpener)) sheetOpener.focus({ preventScroll: true });
  sheetOpener = null;
  // Закрили кнопкою — прибираємо записи історії, які тримала панель
  if (fromPop !== true && histDepth > 0) {
    const n = histDepth;
    histDepth = 0;
    ignorePop++;
    try { history.go(-n); } catch (e) { ignorePop--; }
  }
}
window.addEventListener("popstate", () => {
  if (ignorePop > 0) { ignorePop--; return; }
  if (histDepth > 0) histDepth--;
  if (!sheetOpen) return;
  if (sheetParents.length) sheetParents.pop()();
  else closeSheet(true);
});
$("sheetClose").addEventListener("click", () => closeSheet());
$("sheetScrim").addEventListener("click", () => closeSheet());
$("sheetBack").addEventListener("click", sheetUp);

// Підтвердження в панелі замість вікна браузера: true — погодився; закрив чи «Скасувати» — false
function confirmSheet(title, message, okLabel) {
  return new Promise((resolve) => {
    openSheet(title,
      '<p class="sheet-msg">' + esc(message) + "</p>" +
      '<div class="actions">' +
        '<button type="button" class="btn btn-primary btn-block" id="cfOk">' + esc(okLabel) + "</button>" +
        '<button type="button" class="btn btn-secondary btn-block" id="cfCancel">Скасувати</button>' +
      "</div>", document.activeElement, "confirm");
    sheetOnClose = () => resolve(false);
    $("cfOk").addEventListener("click", () => {
      sheetOnClose = null;
      closeSheet();
      resolve(true);
    });
    $("cfCancel").addEventListener("click", () => closeSheet());
  });
}

// Видалення другим дотиком: перший — кнопка червоніє й питає, за 3,5 с повертається як була
function armButton(btn, armedHTML) {
  if (btn.classList.contains("armed")) return true;
  const was = btn.innerHTML;
  const wasLabel = btn.getAttribute("aria-label");
  btn.classList.add("armed");
  btn.innerHTML = armedHTML;
  if (wasLabel) btn.setAttribute("aria-label", btn.textContent.trim());
  setTimeout(() => {
    if (!document.contains(btn)) return;
    btn.classList.remove("armed");
    btn.innerHTML = was;
    if (wasLabel) btn.setAttribute("aria-label", wasLabel);
  }, 3500);
  return false;
}

// ---------- Джерело журналу ----------
$("incSourceBtn").addEventListener("click", (e) => openSourceSheet(e.currentTarget));

function openSourceSheet(opener) {
  const srcs = sourcesByFrequency();
  const opt = (value, label, count, editable) =>
    '<div class="opt-row">' +
      '<button type="button" class="opt' + (value === incSource ? " active" : "") + '" data-src="' + esc(value) + '" role="radio" aria-checked="' + (value === incSource) + '">' +
        '<span class="opt-name">' + esc(label) + '</span><span class="opt-count">' + count + '</span><span class="opt-check">' + ICON.check + "</span>" +
      "</button>" +
      (editable ? '<button type="button" class="icon-btn icon-btn-sm opt-edit" data-rename="' + esc(value) + '" aria-label="Перейменувати чи об\'єднати «' + esc(label) + '»">' + ICON.pencil + "</button>" : "") +
    "</div>";
  const html =
    '<div class="opts" role="radiogroup" aria-label="Джерело">' +
      opt("", "Усі джерела", incomes.length, false) +
      srcs.map((s) => opt(s.name, s.name, s.n, true)).join("") +
    "</div>" +
    (srcs.length ? '<p class="hint" style="margin-top:8px">Олівець — перейменувати джерело або об\'єднати з іншим.</p>' : "");
  openSheet("Джерело", html, opener);

  const body = $("sheetBody");
  body.querySelectorAll("[data-src]").forEach((b) => b.addEventListener("click", () => {
    incSource = b.dataset.src;
    savePref("fundIncSource", incSource);
    renderIncome();
    closeSheet();
  }));
  body.querySelectorAll("[data-rename]").forEach((b) => b.addEventListener("click", () =>
    openChild(() => openSourceSheet(), () => openRename(b.dataset.rename))));
}

// Перейменувати джерело в усіх його записах; назва іншого джерела — об'єднати з ним
function openRename(from) {
  const n = incomes.filter((e) => srcName(e) === from).length;
  const html =
    '<p class="hint">Записів: ' + n + ". Нова назва застосується до всіх.</p>" +
    '<label class="field"><span class="field-label">Нова назва</span>' +
      '<input type="text" id="renameInput" autocomplete="off" enterkeyhint="done" value="' + esc(from) + '" /></label>' +
    '<p class="hint" style="margin-top:8px">Якщо вписати назву іншого джерела, записи об\'єднаються.</p>' +
    '<div class="sheet-actions">' +
      '<button type="button" class="btn btn-secondary" id="renameBack">Назад</button>' +
      '<button type="button" class="btn btn-primary" id="renameSave">Зберегти</button>' +
    "</div>";
  openSheet("Джерело «" + from + "»", html);
  const input = $("renameInput");
  input.focus();
  input.select();
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); $("renameSave").click(); } });
  $("renameBack").addEventListener("click", sheetUp);
  // Назва змінилась — «Зберегти» перепитує, що саме станеться
  input.addEventListener("input", () => {
    const b = $("renameSave");
    if (b.classList.contains("armed")) { b.classList.remove("armed"); b.textContent = "Зберегти"; }
  });
  $("renameSave").addEventListener("click", async () => {
    const to = canonicalSource(input.value, from);
    if (!to) { toast("Назва не може бути порожньою", true); return; }
    if (to === from) { sheetUp(); return; }
    const list = incomes.filter((e) => srcName(e) === from);
    const merge = sourceNames().includes(to);
    const btn = $("renameSave");
    if (!btn.classList.contains("armed")) {
      btn.classList.add("armed");
      btn.textContent = (merge ? "Об'єднати з «" + to + "»" : "Перейменувати") + ": " + list.length + " " + plural(list.length, "запис", "записи", "записів") + "?";
      return;
    }
    btn.disabled = true;
    try {
      let slow = false;
      // Пачками до 400 (ліміт Firestore — 500 змін за раз)
      for (let i = 0; i < list.length; i += 400) {
        const batch = writeBatch(db);
        const now = Date.now();
        list.slice(i, i + 400).forEach((e) => batch.update(doc(db, "income_logs", e.id), { source: to, updatedAt: now }));
        if ((await commit(batch.commit())) === "slow") slow = true;
      }
      // Свіжий знімок бази може прийти трохи пізніше — нова назва потрібна вже зараз
      list.forEach((e) => { e.source = to; });
      if (incSource === from) { incSource = to; savePref("fundIncSource", to); }
      // Сховане джерело лишається схованим і під новою назвою
      if (settings.hiddenSources.includes(from)) {
        const h = settings.hiddenSources.filter((x) => x !== from);
        if (!merge) h.push(to);
        saveSettings({ hiddenSources: h });
      }
      if ($("incSource").value.trim() === from) $("incSource").value = to;
      renderIncome();
      closeSheet();
      toast((merge ? "Об'єднано" : "Перейменовано") + ": " + list.length + " " + plural(list.length, "запис", "записи", "записів") + (slow ? OFFLINE_NOTE : ""));
    } catch (e) {
      toastErr(e);
      btn.disabled = false;
    }
  });
}

// ---------- Запис: деталі, редагування, видалення ----------
function openRecord(id, opener) {
  const e = incomes.find((x) => x.id === id);
  if (!e) return;
  let when = "—";
  if (e.date) {
    const d = isoToDate(e.date);
    when = d.getDate() + " " + MONTHS_GEN[d.getMonth()] + " " + d.getFullYear() + ", " + WEEKDAYS_FULL[d.getDay()];
  } else if (incomeMonth(e)) {
    when = monthName(incomeMonth(e)) + ", без дня";
  }
  const html =
    '<div class="rec-amt sens">' + fmtAmount(e.amount, e.currency || "UAH") + "</div>" +
    '<div class="rec-src">' + esc(e.source) + "</div>" +
    '<dl class="rec-meta">' +
      "<div><dt>Дата</dt><dd>" + when + "</dd></div>" +
      (e.note ? '<div><dt>Нотатка</dt><dd class="selectable">' + esc(e.note) + "</dd></div>" : "") +
      (e._pending ? '<div><dt>Хмара</dt><dd class="text-warn">Ще не відправлено — піде, коли буде зв\'язок</dd></div>' : "") +
    "</dl>" +
    '<div class="sheet-actions">' +
      '<button type="button" class="btn btn-danger" id="recDelete">' + ICON.trash + "Видалити</button>" +
      '<button type="button" class="btn btn-secondary" id="recEdit">' + ICON.pencil + "Редагувати</button>" +
    "</div>";
  openSheet("Запис", html, opener);
  $("recEdit").addEventListener("click", () => { closeSheet(); editIncome(id); });
  $("recDelete").addEventListener("click", () => deleteIncome(id));
}

function editIncome(id) {
  const e = incomes.find((x) => x.id === id);
  if (!e) return;
  editingIncomeId = id;
  // У найперших записів дня немає — підставляємо 1-ше число їхнього місяця
  $("incDate").value = e.date || (incomeMonth(e) + "-01");
  updateIncDateHint();
  $("incSource").value = e.source || "";
  $("incAmount").value = e.amount;
  $("incCurrency").value = e.currency || "UAH";
  $("incNote").value = e.note || "";
  $("incFormTitle").textContent = "Редагування запису";
  $("incSave").textContent = "Зберегти зміни";
  $("incCancel").hidden = false;
  scrollToEl($("incFormCard"));
}

async function deleteIncome(id) {
  const e = incomes.find((x) => x.id === id);
  if (!e || !armButton($("recDelete"), ICON.trash + "Точно видалити?")) return;
  try {
    const res = await commit(deleteDoc(doc(db, "income_logs", id)));
    if (editingIncomeId === id) resetIncomeForm();
    closeSheet();
    toast("Видалено" + (res === "slow" ? OFFLINE_NOTE : ""));
  } catch (err) { toastErr(err); }
}

// ---------- Вивантаження й завантаження CSV ----------
// ; — роздільник для української локалі Excel; BOM — щоб кирилиця відкрилась правильно
function csvCell(v) {
  const t = String(v === undefined || v === null ? "" : v);
  return /[";\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
}
function csvNum(n) { return String(Math.round(num(n) * 100) / 100).replace(".", ","); }
function downloadCSV(name, rows) {
  const blob = new Blob(["﻿" + rows.map((r) => r.map(csvCell).join(";")).join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

function exportIncomeCSV() {
  if (!incomes.length) { toast("Ще немає записів доходів", true); return; }
  const list = incomes.slice().sort((a, b) => (incomeSortKey(a) < incomeSortKey(b) ? -1 : 1));
  downloadCSV("dohody_" + todayISO() + ".csv", [["Дата", "Місяць", "Джерело", "Сума", "Валюта", "Нотатка"]].concat(list.map((e) =>
    [e.date || "", incomeMonth(e) || "", e.source || "", String(num(e.amount)).replace(".", ","), e.currency || "UAH", e.note || ""])));
  toast("Вивантажено доходів: " + list.length);
}

// Стани капіталу: рядок на кожен рахунок, щоб у таблиці можна було фільтрувати
function exportCapitalCSV() {
  if (!snapshots.length) { toast("Ще немає збережених станів", true); return; }
  const rows = [["Дата", "Рахунок", "Сума", "Валюта", "Разом у стані, $", "Разом у стані, ₴"]];
  snapshots.slice().reverse().forEach((s) => (s.accounts || []).forEach((a) =>
    rows.push([s.date, a.name, String(num(a.amount)).replace(".", ","), a.currency, csvNum(s.totalUSD), csvNum(s.totalUAH)])));
  downloadCSV("kapital_" + todayISO() + ".csv", rows);
  toast("Вивантажено станів: " + snapshots.length);
}

// Розбір CSV з лапками; роздільник — той, якого найбільше в першому рядку
function parseCSV(text) {
  const first = text.split(/\r?\n/, 1)[0] || "";
  const count = (ch) => first.split(ch).length - 1;
  const sep = [";", ",", "\t"].sort((a, b) => count(b) - count(a))[0];
  const rows = [];
  let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// «2026-12-13», «13.12.2026», «13/12/2026» → «2026-12-13»
function parseDateCell(v) {
  const t = String(v || "").trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (m) return m[1] + "-" + pad2(m[2]) + "-" + pad2(m[3]);
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(t);
  if (m) return m[3] + "-" + pad2(m[2]) + "-" + pad2(m[1]);
  return null;
}
function validISO(iso) { const d = isoToDate(iso); return d.getFullYear() === +iso.slice(0, 4) && d.getMonth() + 1 === +iso.slice(5, 7) && d.getDate() === +iso.slice(8, 10); }
const CUR_ALIASES = { UAH: "UAH", "₴": "UAH", "ГРН": "UAH", USD: "USD", "$": "USD", EUR: "EUR", "€": "EUR", USDT: "USDT" };
const incomeKey = (e) => (e.date || incomeMonth(e)) + "|" + Math.round(num(e.amount) * 100) + "|" + (e.currency || "UAH") + "|" + srcName(e).toLocaleLowerCase("uk-UA");

function parseImport(text) {
  const rows = parseCSV(String(text).replace(/^﻿/, ""));
  if (!rows.length) return { error: "Файл порожній." };
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (...names) => head.findIndex((h) => names.includes(h));
  const iDate = col("дата", "date"), iMonth = col("місяць", "month"), iSrc = col("джерело", "source");
  const iAmt = col("сума", "amount"), iCur = col("валюта", "currency"), iNote = col("нотатка", "note", "коментар");
  if (iSrc < 0 || iAmt < 0 || (iDate < 0 && iMonth < 0)) {
    return { error: "У першому рядку мають бути назви колонок: Дата, Джерело, Сума (Валюта й Нотатка — за бажанням)." };
  }
  const existing = new Set(incomes.map(incomeKey));
  const ok = [], errors = [];
  let dups = 0, total = 0;
  rows.slice(1).forEach((r, i) => {
    if (r.every((c) => !String(c).trim())) return;
    total++;
    const line = i + 2;
    const date = iDate >= 0 ? parseDateCell(r[iDate]) : null;
    const monthRaw = iMonth >= 0 ? String(r[iMonth] || "").trim() : "";
    const month = date ? date.slice(0, 7) : (/^\d{4}-\d{2}$/.test(monthRaw) ? monthRaw : null);
    if (iDate >= 0 && String(r[iDate] || "").trim() && !date) { errors.push("Рядок " + line + ": дата «" + String(r[iDate]).trim() + "» не розпізнана"); return; }
    if (date && !validISO(date)) { errors.push("Рядок " + line + ": такої дати немає"); return; }
    if (!month) { errors.push("Рядок " + line + ": немає дати"); return; }
    if (date && date > todayISO()) { errors.push("Рядок " + line + ": дата ще не настала"); return; }
    const source = canonicalSource(r[iSrc]);
    if (!source) { errors.push("Рядок " + line + ": немає джерела"); return; }
    const amount = parseFloat(String(r[iAmt] || "").replace(/[\s  ₴$€]/g, "").replace(",", "."));
    if (!Number.isFinite(amount) || amount <= 0) { errors.push("Рядок " + line + ": сума «" + String(r[iAmt] || "").trim() + "» не число"); return; }
    const curRaw = iCur >= 0 ? String(r[iCur] || "").trim().toUpperCase() : "";
    const currency = curRaw ? CUR_ALIASES[curRaw] : "UAH";
    if (!currency) { errors.push("Рядок " + line + ": невідома валюта «" + curRaw + "»"); return; }
    const e = { month, source, amount: Math.round(amount * 100) / 100, currency, note: iNote >= 0 ? String(r[iNote] || "").trim() : "" };
    if (date) e.date = date;
    if (existing.has(incomeKey(e))) { dups++; return; }
    ok.push(e);
  });
  return { total, ok, dups, errors };
}

$("csvFile").addEventListener("change", async () => {
  const f = $("csvFile").files[0];
  $("csvFile").value = "";
  if (!f) return;
  let text;
  try { text = await f.text(); } catch (e) { toast("Не вдалося прочитати файл", true); return; }
  const res = parseImport(text);
  // Вибрали файл із панелі «Дані» — перегляд на рівень нижче, «Назад» повертає до «Дані»
  if (sheetOpen && sheetKind === "data") openChild(() => openMenuSheet("data"), () => openImportPreview(res));
  else openImportPreview(res);
});

function openImportPreview(res) {
  if (res.error) {
    openSheet("Завантаження з CSV", '<p class="hint">' + esc(res.error) + '</p><div class="actions"><button type="button" class="btn btn-secondary btn-block" id="impBack">Назад</button></div>', null, "import");
    $("impBack").addEventListener("click", sheetUp);
    return;
  }
  const n = res.ok.length;
  const html =
    '<div class="imp-stats">' +
      "<div><span>Рядків у файлі</span><b>" + res.total + "</b></div>" +
      "<div><span>Буде записано</span><b>" + n + "</b></div>" +
      (res.dups ? "<div><span>Уже є в журналі — пропущу</span><b>" + res.dups + "</b></div>" : "") +
      (res.errors.length ? '<div><span>З помилками — пропущу</span><b class="text-down">' + res.errors.length + "</b></div>" : "") +
    "</div>" +
    (res.errors.length ? '<ul class="imp-errors">' + res.errors.slice(0, 6).map((x) => "<li>" + esc(x) + "</li>").join("") +
      (res.errors.length > 6 ? "<li>…і ще " + (res.errors.length - 6) + "</li>" : "") + "</ul>" : "") +
    '<div class="sheet-actions">' +
      '<button type="button" class="btn btn-secondary" id="impCancel">Скасувати</button>' +
      '<button type="button" class="btn btn-primary" id="impSave"' + (n ? "" : " disabled") + ">Записати " + n + "</button>" +
    "</div>";
  openSheet("Завантаження з CSV", html, null, "import");
  $("impCancel").addEventListener("click", closeSheet);
  $("impSave").addEventListener("click", async () => {
    const btn = $("impSave");
    btn.disabled = true;
    btn.textContent = "Запис…";
    try {
      let slow = false;
      const base = Date.now();
      for (let i = 0; i < n; i += 400) {
        const batch = writeBatch(db);
        res.ok.slice(i, i + 400).forEach((e, j) => batch.set(doc(collection(db, "income_logs")), { ...e, createdAt: base + i + j, updatedAt: base }));
        if ((await commit(batch.commit())) === "slow") slow = true;
      }
      closeSheet();
      toast("Завантажено: " + n + " " + plural(n, "запис", "записи", "записів") + (slow ? OFFLINE_NOTE : ""));
    } catch (e) {
      toastErr(e);
      btn.disabled = false;
      btn.textContent = "Записати " + n;
    }
  });
}

// ---------- Форма ----------
// День вписується будь-який; запис іде в журнал за місяцем цієї дати
function updateIncDateHint() {
  const v = $("incDate").value;
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(v);
  $("incDateHint").textContent = ok && v.slice(0, 7) !== monthKey() ? "Піде в журнал за " + monthName(v.slice(0, 7)).toLowerCase() : "";
}
$("incDate").addEventListener("input", updateIncDateHint);
$("incDate").value = todayISO();
$("incCurrency").value = CUR_ORDER.includes(incCurrency) ? incCurrency : "UAH";
updateIncDateHint();

function resetIncomeForm() {
  editingIncomeId = null;
  $("incSource").value = "";
  $("incAmount").value = "";
  $("incNote").value = "";
  $("incFormTitle").textContent = "Новий запис";
  $("incSave").textContent = "Записати";
  $("incCancel").hidden = true;
}
$("incCancel").addEventListener("click", () => {
  resetIncomeForm();
  $("incDate").value = todayISO();
  $("incCurrency").value = incCurrency;
  updateIncDateHint();
});

// Клавіша «Далі/Готово» на клавіатурі телефона: джерело → сума → нотатка → записати
const enterTo = (id, next) => $(id).addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.isComposing) return;
  e.preventDefault();
  next();
});
enterTo("incSource", () => $("incAmount").focus());
enterTo("incAmount", () => $("incNote").focus());
enterTo("incNote", () => { $("incNote").blur(); $("incSave").click(); });

$("incSave").addEventListener("click", async () => {
  const date = $("incDate").value;
  const source = canonicalSource($("incSource").value);
  const amount = parseFloat(String($("incAmount").value).replace(",", "."));
  const currency = $("incCurrency").value;
  const note = $("incNote").value.trim();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { toast("Вкажи дату", true); return; }
  if (!source) { toast("Вкажи джерело", true); $("incSource").focus(); return; }
  if (!Number.isFinite(amount) || amount <= 0) { toast("Вкажи суму", true); $("incAmount").focus(); return; }
  if (date > todayISO() && !(await confirmSheet("Дата ще не настала", fmtDate(date) + " ще не настало. Все одно записати?", "Записати"))) return;
  // Та сама сума в тій самій валюті за той самий день — найімовірніше подвійне натискання
  const dup = incomes.find((x) => x.id !== editingIncomeId && x.date === date &&
    (x.currency || "UAH") === currency && Math.abs(num(x.amount) - amount) < 0.005);
  if (dup && !(await confirmSheet("Схожий запис уже є",
    "За " + fmtDate(date) + " уже є " + fmtAmount(amount, currency) + " — «" + dup.source + "». " +
      (editingIncomeId ? "Зберегти зміни все одно?" : "Записати ще один такий самий?"),
    editingIncomeId ? "Зберегти" : "Записати ще один"))) return;

  const data = { date, month: date.slice(0, 7), source, amount, currency, note, updatedAt: Date.now() };
  const btn = $("incSave");
  btn.disabled = true;
  btn.textContent = "Збереження…";
  try {
    let res;
    if (editingIncomeId) {
      // Старі перераховані суми й курси журнал не використовує — прибираємо, щоб не брехали
      Object.assign(data, { amountUAH: deleteField(), amountUSD: deleteField(), rateUSD: deleteField(), rateEUR: deleteField() });
      res = await commit(updateDoc(doc(db, "income_logs", editingIncomeId), data));
      toast("Зміни збережено" + (res === "slow" ? OFFLINE_NOTE : ""));
    } else {
      data.createdAt = Date.now();
      res = await commit(addDoc(collection(db, "income_logs"), data));
      toast("Записано: " + source + ", " + fmtAmount(amount, currency) + (res === "slow" ? OFFLINE_NOTE : ""));
    }
    resetIncomeForm();
    updateIncDateHint();
  } catch (e) {
    toastErr(e);
  } finally {
    btn.disabled = false;
    btn.textContent = editingIncomeId ? "Зберегти зміни" : "Записати";
  }
});

// ================= SERVICE WORKER =================
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("../sw.js", { scope: "../" })
      .then((reg) => console.log("[SW] Registered (fund), scope:", reg && reg.scope))
      .catch((err) => console.error("[SW] Registration failed:", err));
  });
}

// ================= МЕНЮ І НАЛАШТУВАННЯ =================
const START_LABELS = { last: "Остання вкладка", capital: "Капітал", income: "Доходи" };
let startTab = loadPref("fundStartTab", "last");
if (!START_LABELS[startTab]) startTab = "last";

function menuValues() {
  const own = RATE_DEFS.filter((d) => isManual(d.key)).length;
  const hidden = settings.hiddenSources.length;
  return {
    goal: fmtGoal(settings.goalAmount),
    rates: own ? "свої: " + own : "USD " + fmtDec(rate("usdUah"), 2) + " ₴",
    income: "запис у " + CUR_SHORT[incCurrency] + (hidden ? ", сховано " + hidden : ""),
    plan: settings.planOn ? [settings.planNeeds, settings.planWants, settings.planSave].map((v) => fmtUpTo(v, 1)).join(" / ") : "вимкнено",
    data: "CSV",
    start: startTab === "last" ? "Остання" : START_LABELS[startTab],
  };
}
// Відкрита панель «Налаштування» — оновлюємо значення в її рядках
function renderMenuValues() {
  if (sheetKind !== "settings") return;
  const v = menuValues();
  $("sheetBody").querySelectorAll("[data-val]").forEach((el) => { el.textContent = v[el.dataset.val] || ""; });
}

const CHEV = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>';
function openSettingsSheet(opener) {
  const v = menuValues();
  const row = (kind, title) =>
    '<button type="button" class="drawer-row" data-open="' + kind + '"><span class="drawer-row-title">' + title + "</span>" +
    '<span class="drawer-row-val" data-val="' + kind + '">' + esc(v[kind]) + "</span>" + CHEV + "</button>";
  const html =
    '<div class="set-list">' +
      '<label class="drawer-row" for="hideSums">' +
        '<span class="drawer-row-text"><span class="drawer-row-title">Приховати суми</span><span class="drawer-row-sub">Розмиті, доки не торкнешся</span></span>' +
        '<input type="checkbox" id="hideSums" class="switch" role="switch"' + (document.body.classList.contains("hide-sums") ? " checked" : "") + " />" +
      "</label>" +
      row("goal", "Ціль") + row("rates", "Курси") + row("income", "Доходи") + row("plan", "Розподіл доходу") + row("data", "Дані") + row("start", "При відкритті") +
    "</div>";
  openSheet("Налаштування", html, opener, "settings");
  $("hideSums").addEventListener("change", () => {
    savePref("fundHideSums", $("hideSums").checked ? "1" : "");
    applyHideSums($("hideSums").checked);
  });
  $("sheetBody").querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", () =>
    openChild(() => openSettingsSheet(), () => openMenuSheet(b.dataset.open))));
}
$("fundSettingsBtn").addEventListener("click", (e) => openSettingsSheet(e.currentTarget));

function segHTML(name, items, current, label) {
  return '<div class="seg" role="radiogroup" aria-label="' + label + '">' + items.map(([v, l]) =>
    '<button type="button" data-' + name + '="' + v + '" role="radio" aria-checked="' + (v === current) + '"' + (v === current ? ' class="active"' : "") + ">" + l + "</button>").join("") + "</div>";
}
function wireSeg(name, onPick) {
  const all = $("sheetBody").querySelectorAll("[data-" + name + "]");
  all.forEach((b) => b.addEventListener("click", () => {
    all.forEach((x) => { const on = x === b; x.classList.toggle("active", on); x.setAttribute("aria-checked", on ? "true" : "false"); });
    onPick(b.getAttribute("data-" + name));
  }));
}

function openMenuSheet(kind) {
  const opener = $("fundSettingsBtn");
  if (kind === "goal") openGoalSheet(opener);
  else if (kind === "rates") openRatesSheet(opener);
  else if (kind === "income") openIncomeSheet(opener);
  else if (kind === "plan") openPlanSheet(opener);
  else if (kind === "data") openDataSheet(opener);
  else if (kind === "start") openStartSheet(opener);
}

// ---------- Ціль ----------
function openGoalSheet(opener) {
  let cur = settings.goalCurrency;
  const html =
    '<div class="goal-form">' +
      '<div class="field-row">' +
        '<label class="field"><span class="field-label">Сума цілі</span><input type="number" id="gAmount" min="1" step="any" inputmode="decimal" value="' + settings.goalAmount + '" /></label>' +
        '<div class="field"><span class="field-label">Валюта</span>' + segHTML("gcur", [["USD", "$"], ["UAH", "₴"]], cur, "Валюта цілі") + "</div>" +
      "</div>" +
      '<label class="field"><span class="field-label">Сума — у цінах на дату</span><input type="date" id="gStart" value="' + settings.goalStart + '" /></label>' +
      '<label class="field"><span class="field-label">Інфляція, % на рік</span><input type="number" id="gInfl" min="0" max="50" step="0.1" inputmode="decimal" value="' + Math.round(settings.inflationRate * 10000) / 100 + '" /></label>' +
      '<p class="hint" style="margin-top:8px" id="gHint"></p>' +
      '<div class="actions"><button type="button" class="btn btn-primary btn-block" id="gSave">Зберегти ціль</button></div>' +
    "</div>";
  openSheet("Ціль", html, opener, "goal");
  const read = () => ({
    amount: parseFloat(String($("gAmount").value).replace(",", ".")),
    start: $("gStart").value,
    infl: parseFloat(String($("gInfl").value).replace(",", ".")),
  });
  // Що вийде сьогодні — одразу під полями
  const preview = () => {
    const v = read();
    const okA = v.amount > 0, okD = /^\d{4}-\d{2}-\d{2}$/.test(v.start) && v.start <= todayISO(), okI = v.infl >= 0 && v.infl <= 50;
    let t = cur === "USD" ? "Для цілі в $ — інфляція долара: у 2026 приблизно 2,4–3,5%." : "Для цілі в ₴ — інфляція гривні.";
    if (okA && okD && okI) {
      const years = Math.max(0, (Date.now() - isoToDate(v.start).getTime()) / (365.25 * 864e5));
      const today = v.amount * Math.pow(1 + v.infl / 100, years);
      t = "Сьогодні це " + (cur === "UAH" ? fmtInt(today) + " ₴" : "$" + fmtInt(today)) + ". " + t;
    }
    $("gHint").textContent = t;
  };
  ["gAmount", "gStart", "gInfl"].forEach((id) => $(id).addEventListener("input", preview));
  wireSeg("gcur", (v) => { cur = v; preview(); });
  preview();
  $("gSave").addEventListener("click", () => {
    const v = read();
    if (!(v.amount > 0)) { toast("Вкажи суму цілі", true); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v.start) || v.start > todayISO()) { toast("Дата — не пізніше сьогодні", true); return; }
    if (!(v.infl >= 0 && v.infl <= 50)) { toast("Інфляція — від 0 до 50%", true); return; }
    closeSheet();
    saveSettings({ goalAmount: Math.round(v.amount * 100) / 100, goalCurrency: cur, goalStart: v.start, inflationRate: v.infl / 100 }, "Ціль збережено");
  });
}

// ---------- Курси ----------
function openRatesSheet(opener) {
  const html =
    '<p class="hint">Порожнє поле — курс оновлюється сам. Свій курс діє, доки його не зітреш.</p>' +
    RATE_DEFS.map((d) =>
      '<div class="rate-edit">' +
        '<div class="rate-edit-head"><span class="rate-pair">' + d.label + '<span class="tag" data-tag="' + d.key + '"' + (isManual(d.key) ? "" : " hidden") + ">свій</span></span>" +
          '<span class="rate-val" data-val="' + d.key + '"></span></div>' +
        '<div class="rate-edit-auto" data-auto="' + d.key + '"></div>' +
        '<input type="number" class="input" data-rate="' + d.key + '" min="0" step="any" inputmode="decimal" placeholder="Свій курс" aria-label="Свій курс ' + d.label + '" value="' + (isManual(d.key) ? num(settings.manualRates[d.key]) : "") + '" />' +
      "</div>").join("") +
    '<p class="hint" style="margin-top:8px" id="ratesTime"></p>' +
    '<div class="actions"><button type="button" class="btn btn-primary btn-block" id="ratesSave">Зберегти курси</button></div>';
  openSheet("Курси", html, opener, "rates");
  refreshRatesSheet();
  $("ratesSave").addEventListener("click", () => {
    const manualRates = {};
    for (const d of RATE_DEFS) {
      const raw = String($("sheetBody").querySelector('[data-rate="' + d.key + '"]').value).replace(",", ".").trim();
      const v = parseFloat(raw);
      if (raw && !(v > 0)) { toast("Неправильний курс: " + d.label, true); return; }
      manualRates[d.key] = raw ? v : null;
    }
    closeSheet();
    saveSettings({ manualRates }, "Курси збережено");
  });
}
// Оновлює числа, не чіпаючи того, що вписуєш
function refreshRatesSheet() {
  const body = $("sheetBody");
  RATE_DEFS.forEach((d) => {
    const v = body.querySelector('[data-val="' + d.key + '"]');
    if (!v) return;
    v.textContent = d.fmt(rate(d.key));
    body.querySelector('[data-auto="' + d.key + '"]').textContent = d.src + ": " + d.fmt(autoRates[d.key]);
    body.querySelector('[data-tag="' + d.key + '"]').hidden = !isManual(d.key);
  });
  const t = $("ratesTime");
  if (t) t.textContent = ratesUpdatedAt ? "Автоматичні курси оновлено о " + pad2(ratesUpdatedAt.getHours()) + ":" + pad2(ratesUpdatedAt.getMinutes()) : "Автоматичні курси оновлюються…";
}

// ---------- Доходи ----------
function openIncomeSheet(opener) {
  const srcs = sourcesByFrequency();
  const html =
    '<div class="sheet-section">' +
      '<div class="sheet-label">Валюта нового запису</div>' +
      segHTML("cur", CUR_ORDER.map((c) => [c, CUR_SHORT[c]]), incCurrency, "Валюта нового запису") +
    "</div>" +
    '<div class="sheet-section">' +
      '<div class="sheet-label">Джерела у списку під полем</div>' +
      (srcs.length ? srcs.map((s) => {
        const on = !settings.hiddenSources.includes(s.name);
        return '<label class="src-row' + (on ? "" : " off") + '"><span class="opt-name">' + esc(s.name) + '</span><span class="opt-count">' + s.n + "</span>" +
          '<input type="checkbox" class="switch" role="switch" data-hide="' + esc(s.name) + '"' + (on ? " checked" : "") + ' aria-label="Пропонувати «' + esc(s.name) + '»" /></label>';
      }).join("") : '<p class="hint">Джерела з\'являться після першого запису.</p>') +
      (srcs.length ? '<p class="hint" style="margin-top:8px">Вимкнене джерело не пропонується при записі. Його записи лишаються в журналі.</p>' : "") +
    "</div>";
  openSheet("Доходи", html, opener, "income");
  wireSeg("cur", (c) => {
    incCurrency = c;
    savePref("fundIncCurrency", c);
    if (!editingIncomeId) $("incCurrency").value = c;
    renderMenuValues();
  });
  $("sheetBody").querySelectorAll("[data-hide]").forEach((sw) => sw.addEventListener("change", () => {
    const name = sw.dataset.hide;
    const h = settings.hiddenSources.filter((x) => x !== name);
    if (!sw.checked) h.push(name);
    sw.closest(".src-row").classList.toggle("off", !sw.checked);
    saveSettings({ hiddenSources: h });
  }));
}

// ---------- Розподіл доходу ----------
function openPlanSheet(opener) {
  let mode = settings.planExpenseMode;
  const inp = (id, label, value, attrs) =>
    '<label class="field"><span class="field-label">' + label + '</span><input type="number" id="' + id + '" inputmode="decimal" ' + attrs + ' value="' + value + '" /></label>';
  const html =
    '<label class="drawer-row plan-switch" for="pOn">' +
      '<span class="drawer-row-text"><span class="drawer-row-title">Показувати на вкладці «Капітал»</span></span>' +
      '<input type="checkbox" id="pOn" class="switch" role="switch"' + (settings.planOn ? " checked" : "") + " />" +
    "</label>" +
    '<div class="plan-f3">' +
      inp("pNeeds", "Базові, %", settings.planNeeds, 'min="0" max="100" step="any"') +
      inp("pWants", "Вільні, %", settings.planWants, 'min="0" max="100" step="any"') +
      inp("pSave", "Відкласти, %", settings.planSave, 'min="0" max="100" step="any"') +
    "</div>" +
    '<p class="hint" id="pSum"></p>' +
    '<div class="plan-f2">' +
      inp("pCushion", "Подушка, місяців", settings.planCushionMonths, 'min="1" max="24" step="1"') +
      inp("pCap", "Капітал, × витрат", settings.planCapitalMult, 'min="1" max="1000" step="1"') +
    "</div>" +
    '<div class="field"><span class="field-label">Місячні витрати</span>' +
      segHTML("pexp", [["income", "Базові від доходу"], ["own", "Свої"]], mode, "Місячні витрати") + "</div>" +
    '<label class="field" id="pExpField"' + (mode === "own" ? "" : " hidden") + '><span class="field-label">Свої витрати на місяць, ₴</span>' +
      '<input type="number" id="pExp" min="0" step="any" inputmode="decimal" value="' + (settings.planExpenses || "") + '" /></label>' +
    '<p class="hint" style="margin-top:8px">×300 — правило 4%: 25 річних витрат. Без своїх витрат беру базовий % від середнього доходу ' +
      "за останні 6 повних місяців. Картка — лише на вкладці «Капітал», журнал доходів не змінюється.</p>" +
    '<div class="actions"><button type="button" class="btn btn-primary btn-block" id="pSaveBtn">Зберегти</button></div>';
  openSheet("Розподіл доходу", html, opener, "plan");
  const val = (id) => parseFloat(String($(id).value).replace(",", "."));
  const sumHint = () => {
    const t = val("pNeeds") + val("pWants") + val("pSave");
    const ok = Number.isFinite(t) && Math.abs(t - 100) <= 0.01;
    $("pSum").textContent = Number.isFinite(t) ? "Разом " + fmtUpTo(t, 1) + "%" + (ok ? "" : " — має бути 100") : "Впиши три відсотки";
    $("pSum").classList.toggle("hint-warn", !ok);
  };
  ["pNeeds", "pWants", "pSave"].forEach((id) => $(id).addEventListener("input", sumHint));
  sumHint();
  // Перемикач діє одразу; числа — кнопкою «Зберегти»
  $("pOn").addEventListener("change", () => {
    const on = $("pOn").checked;
    saveSettings({ planOn: on }, on ? "Розподіл доходу ввімкнено" : "Розподіл доходу вимкнено");
  });
  wireSeg("pexp", (v) => {
    mode = v;
    $("pExpField").hidden = v !== "own";
    if (v === "own") $("pExp").focus();
  });
  $("pSaveBtn").addEventListener("click", () => {
    const needs = val("pNeeds"), wants = val("pWants"), save = val("pSave");
    const months = val("pCushion"), mult = val("pCap"), exp = val("pExp");
    if (![needs, wants, save].every((v) => Number.isFinite(v) && v >= 0 && v <= 100)) { toast("Відсотки — від 0 до 100", true); return; }
    if (Math.abs(needs + wants + save - 100) > 0.01) { toast("Відсотки мають давати разом 100", true); return; }
    if (!(months >= 1 && months <= 24)) { toast("Подушка — від 1 до 24 місяців", true); return; }
    if (!(mult >= 1 && mult <= 1000)) { toast("Множник капіталу — від 1 до 1000", true); return; }
    if (mode === "own" && !(exp > 0)) { toast("Впиши свої витрати на місяць", true); $("pExp").focus(); return; }
    closeSheet();
    saveSettings({
      planNeeds: needs, planWants: wants, planSave: save,
      planCushionMonths: months, planCapitalMult: mult,
      planExpenseMode: mode, planExpenses: mode === "own" ? Math.round(exp * 100) / 100 : settings.planExpenses,
    }, "Розподіл доходу збережено");
  });
}

// ---------- Дані ----------
function openDataSheet(opener) {
  const html =
    '<div class="data-actions">' +
      '<button type="button" class="btn btn-secondary btn-block" id="expIncome">' + ICON.download + "Вивантажити доходи (CSV)</button>" +
      '<button type="button" class="btn btn-secondary btn-block" id="expCapital">' + ICON.download + "Вивантажити стани капіталу (CSV)</button>" +
      '<button type="button" class="btn btn-secondary btn-block" id="impIncome">' + ICON.upload + "Завантажити доходи з CSV</button>" +
    "</div>" +
    '<p class="hint" style="margin-top:12px">Файли відкриваються в Excel чи Google Таблицях. Для завантаження — колонки як у вивантаженні: ' +
    "Дата, Джерело, Сума, Валюта, Нотатка. Дата — 2026-12-13 або 13.12.2026. Записи, що вже є в журналі, не задвоюються.</p>";
  openSheet("Дані", html, opener, "data");
  $("expIncome").addEventListener("click", exportIncomeCSV);
  $("expCapital").addEventListener("click", exportCapitalCSV);
  $("impIncome").addEventListener("click", () => $("csvFile").click());
}

// ---------- При відкритті ----------
function openStartSheet(opener) {
  const html = '<div class="opts" role="radiogroup" aria-label="Вкладка при відкритті">' +
    Object.entries(START_LABELS).map(([v, l]) =>
      '<div class="opt-row"><button type="button" class="opt' + (v === startTab ? " active" : "") + '" data-start="' + v + '" role="radio" aria-checked="' + (v === startTab) + '">' +
      '<span class="opt-name">' + l + '</span><span class="opt-check">' + ICON.check + "</span></button></div>").join("") + "</div>";
  openSheet("При відкритті", html, opener, "start");
  $("sheetBody").querySelectorAll("[data-start]").forEach((b) => b.addEventListener("click", () => {
    startTab = b.dataset.start;
    savePref("fundStartTab", startTab);
    renderMenuValues();
    closeSheet();
  }));
}

// ---------- Приховати суми ----------
// Суми розмиті; дотик відкриває одну на 10 секунд (і не спрацьовує як натискання рядка)
function applyHideSums(on) {
  document.body.classList.toggle("hide-sums", on);
  const sw = document.getElementById("hideSums");
  if (sw) sw.checked = on;
}
applyHideSums(loadPref("fundHideSums", "") === "1");
document.addEventListener("click", (e) => {
  if (!document.body.classList.contains("hide-sums")) return;
  const el = e.target.closest && e.target.closest(".sens:not(.shown)");
  if (!el) return;
  e.preventDefault();
  e.stopPropagation();
  el.classList.add("shown");
  setTimeout(() => el.classList.remove("shown"), 10000);
}, true);

// ---------- Клавіатура ----------
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && sheetOpen) closeSheet();
});

// ================= СТАРТ =================
setTab(startTab === "last" ? loadPref("fundTab", "capital") : startTab);
renderMenuValues();
onAuthStateChanged(auth, onAuth);
