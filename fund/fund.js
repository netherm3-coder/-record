// ================================================================
//  fund/fund.js — Фундамент: капітал («що маю зараз») і доходи — сухий журнал
//  Firestore — усе лише для адміна (див. firestore.rules):
//    fund_snapshots/{YYYY-MM-DD} { date, accounts:[{name, currency, amount}],
//                                   totalUSD, totalUAH, rates, createdAt, updatedAt }
//    fund_settings/main          { inflationRate, updatedAt }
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

function loadPref(key, def) { try { return localStorage.getItem(key) || def; } catch (e) { return def; } }
function savePref(key, v) { try { localStorage.setItem(key, v); } catch (e) {} }

// ================= ЗНАЧКИ =================
const svg = (d) => '<svg viewBox="0 0 24 24" aria-hidden="true">' + d + "</svg>";
const ICON = {
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/>'),
  moon: svg('<path d="M20 14.6A8 8 0 1 1 9.4 4a6.4 6.4 0 0 0 10.6 10.6z"/>'),
  pencil: svg('<path d="M4 20h4L18.5 9.5a2.8 2.8 0 0 0-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>'),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
  clock: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
  check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  chevron: svg('<path d="M6 9l6 6 6-6"/>'),
  download: svg('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
};
const PENDING = '<span class="pending">' + ICON.clock + "не в хмарі</span>";

// ================= ЦІЛЬ =================
const BASE_GOAL_USD = 200000;
const GOAL_START = new Date(2025, 3, 12); // 12.04.2025 — коли поставив ціль
const DEFAULT_INFLATION = 0.03;           // фактична інфляція долара у 2026 — ~2,4–3,5%
let inflationRate = DEFAULT_INFLATION;    // з fund_settings/main

function adjustedTarget() {
  const years = Math.max(0, (Date.now() - GOAL_START.getTime()) / (365.25 * 864e5));
  return BASE_GOAL_USD * Math.pow(1 + inflationRate, years);
}

// ================= КУРСИ (для капіталу) =================
let rates = {
  usdUah: parseFloat(loadPref("fund_usdUah", "")) || 41.5,
  eurUah: parseFloat(loadPref("fund_eurUah", "")) || 45.0,
  btcUsd: parseFloat(loadPref("fund_btcUsd", "")) || 65000,
  goldPerGram: parseFloat(loadPref("fund_goldGram", "")) || 95,
};

// Валюти рахунків у «Що маю»
const CAP_CURRENCIES = [
  ["UAH", "₴"], ["USD", "$"], ["EUR", "€"], ["USDT", "USDT"], ["BTC", "BTC"], ["XAU", "Золото, г"],
];

function toUSD(amount, cur, r = rates) {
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
    if (d?.[0]?.rate) { rates.usdUah = d[0].rate; savePref("fund_usdUah", rates.usdUah); }
  } catch (e) {}
  try {
    const d = await fetchJSON("https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?valcode=EUR&json");
    if (d?.[0]?.rate) { rates.eurUah = d[0].rate; savePref("fund_eurUah", rates.eurUah); }
  } catch (e) {}
  try {
    const d = await fetchJSON("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd");
    if (d?.bitcoin?.usd) { rates.btcUsd = d.bitcoin.usd; savePref("fund_btcUsd", rates.btcUsd); }
  } catch (e) {}
  try {
    const d = await fetchJSON("https://data-asg.goldprice.org/dbXRates/USD");
    if (d?.items?.[0]?.xauPrice > 0) {
      rates.goldPerGram = Math.round((d.items[0].xauPrice / 31.1035) * 100) / 100;
      savePref("fund_goldGram", rates.goldPerGram);
    }
  } catch (e) {}

  renderRates();
  renderCapital(false);
  if (!$("capEditor").hidden) updateEditorTotal();
}

function renderRates() {
  $("fundRates").innerHTML =
    rateRow("USD/UAH", fmtDec(rates.usdUah, 4) + " ₴") +
    rateRow("EUR/UAH", fmtDec(rates.eurUah, 4) + " ₴") +
    rateRow("BTC/USD", "$" + fmtInt(rates.btcUsd)) +
    rateRow("Золото, 1 г", "$" + fmtDec(rates.goldPerGram, 2));
  const now = new Date();
  $("fundRatesTime").textContent = "Оновлено о " + pad2(now.getHours()) + ":" + pad2(now.getMinutes());
}
function rateRow(pair, val) {
  return '<div class="rate-row"><span class="rate-pair">' + pair + '</span><span class="rate-val">' + val + "</span></div>";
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
const themeBtn = $("themeToggle");
function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  const dark = theme !== "light";
  themeBtn.innerHTML = dark ? ICON.sun : ICON.moon;
  themeBtn.setAttribute("aria-label", dark ? "Світла тема" : "Темна тема");
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#000000" : "#ffffff");
}
applyTheme(loadPref("workoutTheme", "dark") === "light" ? "light" : "dark");
themeBtn.addEventListener("click", () => {
  const next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
  savePref("workoutTheme", next);
  applyTheme(next);
  renderCapChart(true);
});

// ================= ДОСТУП =================
// Фундамент бачить лише власник: гостям — заглушка, жодних запитів до бази.
// Слухач входу підключається в самому кінці файлу (див. СТАРТ), коли все вже оголошено.

function onAuth(user) {
  isAdmin = !!user;
  $("fundLocked").hidden = isAdmin;
  $("fundApp").hidden = !isAdmin;
  if (isAdmin) start();
  else { stop(); closeSheet(); setStatus("Лише для власника"); }
}

function start() {
  if (unsubs.length) return;
  listenFailed = false;
  setStatus("Підключення…");
  renderRates();
  renderCapital();
  renderIncome();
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
    const r = d.exists() ? num(d.data().inflationRate) : DEFAULT_INFLATION;
    inflationRate = r >= 0 && r < 1 ? r : DEFAULT_INFLATION;
    renderCapital();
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
  const pct = target > 0 ? (totalUSD / target) * 100 : 0;

  // Ціль: база в цінах квітня 2025 + скільки це сьогодні
  $("fundGoalBase").textContent = "$" + fmtInt(BASE_GOAL_USD);
  $("fundGoalSub").innerHTML = "у цінах квітня 2025, сьогодні це <b>$" + fmtInt(target) + "</b>";
  $("inflText").textContent = "Інфляція долара " + fmtUpTo(inflationRate * 100, 2) + "% на рік";

  $("fundBarFill").style.width = Math.min(pct, 100) + "%";
  $("fundPercent").textContent = pct > 0 && pct < 0.01 ? "< 0,01%" : fmtDec(pct, 2) + "%";
  $("capUSD").textContent = fmtUSD(totalUSD);
  $("capUAH").textContent = fmtInt(totalUSD * rates.usdUah) + " ₴";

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

  const remain = Math.max(target - totalUSD, 0);
  $("fundRemaining").innerHTML = "Залишилось <b>$" + fmtInt(remain) + "</b>";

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
        '<div class="acc-side"><div class="acc-amt">' + fmtAmount(a.amount, a.currency) + "</div>" +
          (a.currency === "USD" || a.currency === "USDT" ? "" : '<div class="acc-usd">≈ ' + fmtUSD(a.usd) + "</div>") +
        "</div>" +
      "</div>";
    }).join("");
  }

  renderCapHistory();
  if (withChart) renderCapChart();
}

function renderCapHistory() {
  const wrap = $("capHistoryWrap");
  wrap.hidden = snapshots.length === 0;
  $("capHistorySummary").textContent = "Усі стани (" + snapshots.length + ")";
  $("capHistory").innerHTML = snapshots.map((s) =>
    '<div class="snap">' +
      '<div class="snap-main">' +
        '<div class="snap-date">' + fmtDate(s.date) + (s._pending ? PENDING : "") + "</div>" +
        '<div class="snap-sum">' + fmtUSD(num(s.totalUSD)) + "<span>" + fmtInt(s.totalUAH) + " ₴</span></div>" +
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
    if (!confirm("Видалити стан на " + fmtDate(id) + "?")) return;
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

// ---------- Інфляція ----------
$("inflToggle").addEventListener("click", () => {
  const ed = $("inflEditor");
  ed.hidden = !ed.hidden;
  $("inflToggle").setAttribute("aria-expanded", ed.hidden ? "false" : "true");
  $("inflToggle").textContent = ed.hidden ? "Змінити" : "Сховати";
  if (!ed.hidden) $("inflRate").value = fmtUpTo(inflationRate * 100, 2).replace(",", ".");
});
$("inflSave").addEventListener("click", async () => {
  const v = parseFloat(String($("inflRate").value).replace(",", "."));
  if (!Number.isFinite(v) || v < 0 || v > 30) { toast("Вкажи від 0 до 30%", true); return; }
  inflationRate = v / 100;
  renderCapital();
  $("inflEditor").hidden = true;
  $("inflToggle").setAttribute("aria-expanded", "false");
  $("inflToggle").textContent = "Змінити";
  try {
    const res = await commit(setDoc(doc(db, "fund_settings", "main"), { inflationRate, updatedAt: Date.now() }, { merge: true }));
    toast("Інфляцію збережено: " + fmtUpTo(v, 2) + "%" + (res === "slow" ? OFFLINE_NOTE : ""));
  } catch (e) { toastErr(e); }
});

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
  $("capEditorTotal").textContent = "Разом " + fmtUSD(usd) + ", " + fmtInt(usd * rates.usdUah) + " ₴ за поточними курсами";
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
    totalUAH: Math.round(totalUSD * rates.usdUah * 100) / 100,
    rates: { ...rates },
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
  renderChips();
  renderPeriods();
  renderSourceBtn();
  renderJournal();
  updateNav();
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
      '<div class="month-head"><span class="month-name">' + monthName(k) + '</span><span class="month-total">' + amountsHTML(totalsByCurrency(rows)) + "</span></div>" +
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
    '<span class="row-amt">' + fmtAmount(e.amount, e.currency || "UAH") + (e._pending ? PENDING : "") + "</span>" +
  "</button>";
}

// «Як минулого разу»: найчастіші джерела з останньою сумою
function renderChips() {
  const srcs = sourcesByFrequency();
  $("incSourceList").innerHTML = srcs.map((s) => '<option value="' + esc(s.name) + '"></option>').join("");
  const chips = srcs.slice(0, 6);
  $("incChipsWrap").hidden = chips.length === 0;
  $("incChips").innerHTML = chips.map((s, i) =>
    '<button type="button" class="chip" data-chip="' + i + '">' + esc(s.name) +
    "<span>" + fmtAmount(s.last.amount, s.last.currency || "UAH") + "</span></button>").join("");
  $("incChips").querySelectorAll("[data-chip]").forEach((b) => b.addEventListener("click", () => {
    const s = chips[Number(b.dataset.chip)];
    $("incSource").value = s.name;
    $("incAmount").value = s.last.amount;
    $("incCurrency").value = s.last.currency || "UAH";
    toast("Підставлено як минулого разу — перевір суму");
  }));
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
function openSheet(title, html, opener) {
  sheetSeq++;
  if ($("sheet").hidden) sheetOpener = opener || document.activeElement;
  $("sheetTitle").textContent = title;
  $("sheetBody").innerHTML = html;
  $("sheetBody").scrollTop = 0;
  $("sheet").hidden = false;
  $("sheetScrim").classList.add("show");
  document.body.classList.add("no-scroll");
  requestAnimationFrame(() => $("sheet").classList.add("open"));
  // Фокус — на саму панель: читач екрана оголосить її, а рамка фокуса не з'являється від дотику
  $("sheet").focus({ preventScroll: true });
}
function closeSheet() {
  if ($("sheet").hidden) return;
  const seq = ++sheetSeq;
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
}
$("sheetClose").addEventListener("click", closeSheet);
$("sheetScrim").addEventListener("click", closeSheet);

// ---------- Налаштування журналу ----------
$("incSettingsBtn").addEventListener("click", (e) => openSettings(e.currentTarget));
$("incSourceBtn").addEventListener("click", (e) => openSettings(e.currentTarget));

function openSettings(opener) {
  const srcs = sourcesByFrequency();
  const opt = (value, label, count, editable) =>
    '<div class="opt-row">' +
      '<button type="button" class="opt' + (value === incSource ? " active" : "") + '" data-src="' + esc(value) + '" role="radio" aria-checked="' + (value === incSource) + '">' +
        '<span class="opt-name">' + esc(label) + '</span><span class="opt-count">' + count + '</span><span class="opt-check">' + ICON.check + "</span>" +
      "</button>" +
      (editable ? '<button type="button" class="icon-btn icon-btn-sm opt-edit" data-rename="' + esc(value) + '" aria-label="Перейменувати чи об\'єднати «' + esc(label) + '»">' + ICON.pencil + "</button>" : "") +
    "</div>";
  const html =
    '<div class="sheet-section">' +
      '<div class="sheet-label">Джерело</div>' +
      '<div class="opts" role="radiogroup" aria-label="Джерело">' +
        opt("", "Усі джерела", incomes.length, false) +
        srcs.map((s) => opt(s.name, s.name, s.n, true)).join("") +
      "</div>" +
      (srcs.length ? '<p class="hint" style="margin-top:8px">Олівець — перейменувати джерело або об\'єднати з іншим.</p>' : "") +
    "</div>" +
    '<div class="sheet-section">' +
      '<div class="sheet-label">Валюта нового запису</div>' +
      '<div class="seg" role="radiogroup" aria-label="Валюта нового запису">' +
        CUR_ORDER.map((c) => '<button type="button" data-cur="' + c + '" role="radio" aria-checked="' + (c === incCurrency) + '"' + (c === incCurrency ? ' class="active"' : "") + ">" + CUR_SHORT[c] + "</button>").join("") +
      "</div>" +
    "</div>" +
    '<div class="sheet-section">' +
      '<button type="button" class="btn btn-secondary btn-block" id="incExport">' + ICON.download + "Вивантажити всі записи в CSV</button>" +
      '<p class="hint" style="margin-top:8px">Файл відкривається в Excel чи Google Таблицях.</p>' +
    "</div>";
  openSheet("Налаштування журналу", html, opener);

  const body = $("sheetBody");
  body.querySelectorAll("[data-src]").forEach((b) => b.addEventListener("click", () => {
    incSource = b.dataset.src;
    savePref("fundIncSource", incSource);
    renderIncome();
    closeSheet();
  }));
  body.querySelectorAll("[data-rename]").forEach((b) => b.addEventListener("click", () => openRename(b.dataset.rename)));
  body.querySelectorAll("[data-cur]").forEach((b) => b.addEventListener("click", () => {
    incCurrency = b.dataset.cur;
    savePref("fundIncCurrency", incCurrency);
    if (!editingIncomeId) $("incCurrency").value = incCurrency;
    body.querySelectorAll("[data-cur]").forEach((x) => {
      const on = x === b;
      x.classList.toggle("active", on);
      x.setAttribute("aria-checked", on ? "true" : "false");
    });
  }));
  $("incExport").addEventListener("click", exportCSV);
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
  $("renameBack").addEventListener("click", () => openSettings());
  $("renameSave").addEventListener("click", async () => {
    const to = canonicalSource(input.value, from);
    if (!to) { toast("Назва не може бути порожньою", true); return; }
    if (to === from) { openSettings(); return; }
    const list = incomes.filter((e) => srcName(e) === from);
    const merge = sourceNames().includes(to);
    if (!confirm((merge ? "Об'єднати «" + from + "» з «" + to + "»?" : "Перейменувати «" + from + "» на «" + to + "»?") +
      "\nЗаписів: " + list.length + ".")) return;
    const btn = $("renameSave");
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
    '<div class="rec-amt">' + fmtAmount(e.amount, e.currency || "UAH") + "</div>" +
    '<div class="rec-src">' + esc(e.source) + "</div>" +
    '<dl class="rec-meta">' +
      "<div><dt>Дата</dt><dd>" + when + "</dd></div>" +
      (e.note ? "<div><dt>Нотатка</dt><dd>" + esc(e.note) + "</dd></div>" : "") +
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
  if (!e || !confirm("Видалити «" + e.source + "», " + fmtAmount(e.amount, e.currency || "UAH") +
    (e.date ? " за " + fmtDate(e.date) : "") + "?")) return;
  try {
    const res = await commit(deleteDoc(doc(db, "income_logs", id)));
    if (editingIncomeId === id) resetIncomeForm();
    closeSheet();
    toast("Видалено" + (res === "slow" ? OFFLINE_NOTE : ""));
  } catch (err) { toastErr(err); }
}

// ---------- Вивантаження ----------
// Усі записи одним CSV (Excel/Таблиці відкривають; ; — роздільник для української локалі)
function csvCell(v) {
  const t = String(v === undefined || v === null ? "" : v);
  return /[";\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
}
function exportCSV() {
  if (!incomes.length) { toast("Ще немає що вивантажувати", true); return; }
  const rows = incomes.slice().sort((a, b) => (incomeSortKey(a) < incomeSortKey(b) ? -1 : 1));
  const head = ["Дата", "Місяць", "Джерело", "Сума", "Валюта", "Нотатка"];
  const lines = [head.join(";")].concat(rows.map((e) => [
    e.date || "", incomeMonth(e) || "", e.source || "", String(num(e.amount)).replace(".", ","), e.currency || "UAH", e.note || "",
  ].map(csvCell).join(";")));
  const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "dohody_" + todayISO() + ".csv";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  toast("Вивантажено: " + rows.length + " " + plural(rows.length, "запис", "записи", "записів"));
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
  if (date > todayISO() && !confirm(fmtDate(date) + " ще не настало. Все одно записати?")) return;
  // Та сама сума в тій самій валюті за той самий день — найімовірніше подвійне натискання
  const dup = incomes.find((x) => x.id !== editingIncomeId && x.date === date &&
    (x.currency || "UAH") === currency && Math.abs(num(x.amount) - amount) < 0.005);
  if (dup && !confirm("За " + fmtDate(date) + " уже є " + fmtAmount(amount, currency) + " — «" + dup.source + "». " +
    (editingIncomeId ? "Зберегти зміни все одно?" : "Записати ще один такий самий?"))) return;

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

// ================= БІЧНЕ МЕНЮ =================
{
  const trigger = $("fundMenuTrigger");
  const menu = $("fundSideMenu");
  const overlay = $("fundMenuOverlay");
  const openMenu = () => {
    menu.classList.add("open");
    menu.setAttribute("aria-hidden", "false");
    overlay.classList.add("show");
    trigger.setAttribute("aria-expanded", "true");
    document.body.classList.add("no-scroll");
    menu.focus({ preventScroll: true });
  };
  const closeMenu = () => {
    if (!menu.classList.contains("open")) return;
    menu.classList.remove("open");
    menu.setAttribute("aria-hidden", "true");
    overlay.classList.remove("show");
    trigger.setAttribute("aria-expanded", "false");
    document.body.classList.remove("no-scroll");
    trigger.focus({ preventScroll: true });
  };
  trigger.addEventListener("click", () => (menu.classList.contains("open") ? closeMenu() : openMenu()));
  $("fundCloseMenu").addEventListener("click", closeMenu);
  overlay.addEventListener("click", closeMenu);
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!$("sheet").hidden) closeSheet();
    else closeMenu();
  });
}

// ================= СТАРТ =================
setTab(loadPref("fundTab", "capital"));
onAuthStateChanged(auth, onAuth);
