// ================================================================
//  fund/fund.js — Фундамент: капітал («що маю зараз») і доходи по місяцях
//  Firestore — усе лише для адміна (див. firestore.rules):
//    fund_snapshots/{YYYY-MM-DD} { date, accounts:[{name, currency, amount}],
//                                   totalUSD, totalUAH, rates, createdAt, updatedAt }
//    fund_settings/main          { inflationRate, updatedAt }
//    income_logs/{auto}          { date:"YYYY-MM-DD", month:"YYYY-MM" (з дати — за ним звіти),
//                                   source, amount, currency, rateUSD, rateEUR, amountUAH,
//                                   amountUSD, note, createdAt, updatedAt }
//                                   Ранні записи мають лише month, без date.
//    fund_deposits/{auto}        старий журнал внесків — тепер лише архів для перегляду
// ================================================================

import { firebaseConfig } from "../firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import {
  collection, addDoc, updateDoc, setDoc, deleteDoc, doc, onSnapshot, query, orderBy, limit,
  writeBatch, initializeFirestore, persistentLocalCache,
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
let incomeChart = null;
let editingIncomeId = null;
let chartCur = "UAH";      // валюта графіка доходів
// Перегляд доходів (запам'ятовується на пристрої):
// період "12m" — останні 12 місяців, "all" — увесь час, "2025" — рік; джерело "" — усі
let incPeriod = (() => { try { return localStorage.getItem("fundIncPeriod") || "12m"; } catch (e) { return "12m"; } })();
let incSource = (() => { try { return localStorage.getItem("fundIncSource") || ""; } catch (e) { return ""; } })();
let incomesLoaded = false; // поки дані не прийшли, збережений фільтр не перевіряємо
const monthOpen = new Map(); // місяць → розгорнутий чи ні, як залишив; без запису — розгорнутий лише найновіший
// Синхронізація: { cache, pending } по колекціях — для рядка статусу
const sync = {};
let listenFailed = false;  // помилку доступу в статусі не перетираємо
let offlineTimer = null;

// ================= ЦІЛЬ =================
const BASE_GOAL_USD = 200000;
const GOAL_START = new Date(2025, 3, 12); // 12.04.2025 — коли поставив ціль
const DEFAULT_INFLATION = 0.03;           // фактична інфляція долара у 2026 — ~2,4–3,5%
let inflationRate = DEFAULT_INFLATION;    // з fund_settings/main

function adjustedTarget() {
  const years = Math.max(0, (Date.now() - GOAL_START.getTime()) / (365.25 * 864e5));
  return BASE_GOAL_USD * Math.pow(1 + inflationRate, years);
}

// ================= КУРСИ =================
let rates = {
  usdUah: parseFloat(localStorage.getItem("fund_usdUah")) || 41.5,
  eurUah: parseFloat(localStorage.getItem("fund_eurUah")) || 45.0,
  btcUsd: parseFloat(localStorage.getItem("fund_btcUsd")) || 65000,
  goldPerGram: parseFloat(localStorage.getItem("fund_goldGram")) || 95,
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

// Курс НБУ на сьогодні — одразу в кеш курсів на дату: запис сьогоднішнього доходу
// тоді не чекає ще одного запиту (на поганому зв'язку це секунди)
function cacheNbuToday(valcode, item) {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(item && item.exchangedate || "");
  if (m && item.rate > 0) localStorage.setItem("fund_nbu_" + valcode + "_" + m[3] + m[2] + m[1], item.rate);
}

async function fetchRates() {
  try {
    const d = await fetchJSON("https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?valcode=USD&json");
    if (d?.[0]?.rate) { rates.usdUah = d[0].rate; localStorage.setItem("fund_usdUah", rates.usdUah); cacheNbuToday("USD", d[0]); }
  } catch (e) {}
  try {
    const d = await fetchJSON("https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?valcode=EUR&json");
    if (d?.[0]?.rate) { rates.eurUah = d[0].rate; localStorage.setItem("fund_eurUah", rates.eurUah); cacheNbuToday("EUR", d[0]); }
  } catch (e) {}
  try {
    const d = await fetchJSON("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd");
    if (d?.bitcoin?.usd) { rates.btcUsd = d.bitcoin.usd; localStorage.setItem("fund_btcUsd", rates.btcUsd); }
  } catch (e) {}
  try {
    const d = await fetchJSON("https://data-asg.goldprice.org/dbXRates/USD");
    if (d?.items?.[0]?.xauPrice > 0) {
      rates.goldPerGram = Math.round((d.items[0].xauPrice / 31.1035) * 100) / 100;
      localStorage.setItem("fund_goldGram", rates.goldPerGram);
    }
  } catch (e) {}

  renderRates();
  renderCapital(false);
  if (!$("capEditor").hidden) updateEditorTotal();
}

function renderRates() {
  $("fundRates").innerHTML =
    rateItem("USD / UAH", fmtDec(rates.usdUah, 4) + " ₴") +
    rateItem("EUR / UAH", fmtDec(rates.eurUah, 4) + " ₴") +
    rateItem("BTC / USD", "$" + fmtInt(rates.btcUsd)) +
    rateItem("Au / USD", "$" + fmtDec(rates.goldPerGram, 2) + " / г");
  const now = new Date();
  $("fundRatesTime").textContent = "Оновлено: " + pad2(now.getHours()) + ":" + pad2(now.getMinutes()) + ":" + pad2(now.getSeconds());
}
function rateItem(pair, val) {
  return '<div class="fund-rate-item"><div class="fund-rate-pair">' + pair + '</div><div class="fund-rate-val">' + val + "</div></div>";
}

// Курс НБУ на дату (YYYYMMDD) — для доходів минулих місяців. Кешується.
async function nbuRate(valcode, ymd) {
  const key = "fund_nbu_" + valcode + "_" + ymd;
  const cached = parseFloat(localStorage.getItem(key));
  if (cached > 0) return cached;
  try {
    const d = await fetchJSON("https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?valcode=" + valcode + "&date=" + ymd + "&json", 5000);
    const r = d?.[0]?.rate;
    if (r > 0) { localStorage.setItem(key, r); return r; }
  } catch (e) {}
  return null;
}

// Курс НБУ на дату доходу (майбутня дата — сьогоднішній курс)
async function ratesForDate(iso, currency) {
  const day = iso < todayISO() ? iso : todayISO();
  const ymd = day.replace(/-/g, "");
  // Обидва запити разом: без зв'язку кожен чекає до 5 с
  const [usd, eur] = await Promise.all([nbuRate("USD", ymd), currency === "EUR" ? nbuRate("EUR", ymd) : null]);
  return { usdUah: usd || rates.usdUah, eurUah: eur || rates.eurUah };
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

const MONTHS = ["Січень", "Лютий", "Березень", "Квітень", "Травень", "Червень", "Липень", "Серпень", "Вересень", "Жовтень", "Листопад", "Грудень"];
const MONTHS_GEN = ["січня", "лютого", "березня", "квітня", "травня", "червня", "липня", "серпня", "вересня", "жовтня", "листопада", "грудня"];
const MONTHS_SHORT = ["січ", "лют", "бер", "кві", "тра", "чер", "лип", "сер", "вер", "жов", "лис", "гру"];
function monthName(k) { const [y, m] = k.split("-").map(Number); return MONTHS[m - 1] + " " + y; }
function monthGen(k) { const [, m] = k.split("-").map(Number); return MONTHS_GEN[m - 1]; }
function monthShort(k, withYear) { const [y, m] = k.split("-").map(Number); return MONTHS_SHORT[m - 1] + (withYear ? " " + String(y).slice(2) : ""); }
function monthLower(k) { const [, m] = k.split("-").map(Number); return MONTHS[m - 1].toLowerCase(); }
function daysInMonth(k) { const [y, m] = k.split("-").map(Number); return new Date(y, m, 0).getDate(); }
// «05.12», а з іншого року — «05.12.25»
function shortDate(iso) {
  const f = fmtDate(iso);
  return String(iso).slice(0, 4) === String(new Date().getFullYear()) ? f.slice(0, 5) : f.slice(0, 6) + f.slice(8);
}

// Сума у своїй валюті: «12 000 ₴», «$450», «0,0123 BTC», «10 г золота»
function fmtAmount(amount, cur) {
  switch (cur) {
    case "UAH": return fmtUpTo(amount, 2) + " ₴";
    case "USD": return "$" + fmtUpTo(amount, 2);
    case "EUR": return fmtUpTo(amount, 2) + " €";
    case "USDT": return fmtUpTo(amount, 2) + " USDT";
    case "BTC": return fmtUpTo(amount, 8) + " BTC";
    case "XAU": return fmtUpTo(amount, 2) + " г золота";
    default: return fmtUpTo(amount, 2);
  }
}
function fmtUSD(n) { return "$" + (Math.abs(n) < 100 ? fmtUpTo(n, 2) : fmtInt(n)); }

// kind: "" — звичайний, "warn" — офлайн/не в хмарі, "err" — помилка
function setStatus(text, kind = "") {
  const el = $("status");
  el.textContent = text;
  el.className = "status-bar" + (kind ? " " + kind : "");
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
const OFFLINE_NOTE = " · офлайн, синхронізується пізніше";
async function commit(promise) {
  const res = await Promise.race([
    promise.then(() => "ok"),
    new Promise((r) => setTimeout(() => r("slow"), 2500)),
  ]);
  if (res === "slow") promise.catch(toastErr);
  return res;
}

// ================= ТЕМА =================
const themeBtn = $("themeToggle");
const savedTheme = localStorage.getItem("workoutTheme") || "dark";
document.documentElement.setAttribute("data-theme", savedTheme);
themeBtn.innerText = savedTheme === "dark" ? "☀️" : "🌙";
themeBtn.addEventListener("click", () => {
  const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem("workoutTheme", next);
  themeBtn.innerText = next === "dark" ? "☀️" : "🌙";
  renderCapChart(true);
  renderIncomeChart(true);
});

// ================= ДОСТУП =================
// Фундамент бачить лише власник: гостям — заглушка, жодних запитів до бази

onAuthStateChanged(auth, (user) => {
  isAdmin = !!user;
  $("fundLocked").hidden = isAdmin;
  $("fundApp").hidden = !isAdmin;
  if (isAdmin) start();
  else { stop(); setStatus("Лише для власника"); }
});

function start() {
  if (unsubs.length) return;
  listenFailed = false;
  setStatus("Підключення...");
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

  unsubs.push(onSnapshot(query(collection(db, "income_logs"), orderBy("month", "desc"), limit(2000)), { includeMetadataChanges: true }, (snap) => {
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
    setStatus("⏳ Не в хмарі" + (n ? ": " + n : "") + " — відправиться, коли буде зв'язок", "warn");
  } else if (s.some((x) => x.cache)) {
    // Перша відповідь завжди з кешу, сервер — за мить: «офлайн» лише якщо його довго немає
    offlineTimer = setTimeout(() => setStatus("Офлайн — показано збережене на телефоні", "warn"), 2500);
  } else {
    setStatus("Хмара синхронізована");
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
      n.className = "card fund-rules-notice";
      n.innerHTML = "Firestore не пускає до даних фундаменту. Онови правила: рядки " +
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
  try { localStorage.setItem("fundTab", tab); } catch (e) {}
  // Графіки малюємо, коли вкладка видима — інакше Chart.js рахує розмір 0×0
  if (tab === "income") renderIncomeChart(true); else renderCapChart(true);
}
document.querySelectorAll(".fund-tab").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));

// ================= КАПІТАЛ =================

function snapLiveUSD(s) {
  return (s.accounts || []).reduce((t, a) => t + toUSD(a.amount, a.currency), 0);
}

function daysAgoText(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const days = Math.round((new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate()) - new Date(y, m - 1, d)) / 864e5);
  if (days <= 0) return "сьогодні";
  if (days === 1) return "вчора";
  return days + " дн. тому";
}

function renderCapital(withChart = true) {
  const s = snapshots[0] || null;
  const target = adjustedTarget();
  const totalUSD = s ? snapLiveUSD(s) : 0;
  const pct = target > 0 ? (totalUSD / target) * 100 : 0;

  // Ціль: база в цінах квітня 2025 + скільки це сьогодні
  $("fundGoalBase").textContent = "$" + fmtInt(BASE_GOAL_USD);
  $("fundGoalSub").innerHTML = "у цінах квітня 2025 · сьогодні ≈ <b>$" + fmtInt(target) + "</b>";
  $("inflToggle").textContent = "Інфляція долара: " + fmtUpTo(inflationRate * 100, 2) + "% на рік ✎";

  $("fundBarFill").style.width = Math.min(pct, 100) + "%";
  $("fundPercent").textContent = pct > 0 && pct < 0.01 ? "< 0,01%" : fmtDec(pct, 2) + "%";
  $("capUSD").textContent = fmtUSD(totalUSD);
  $("capUAH").innerHTML = fmtInt(totalUSD * rates.usdUah) + " <span>₴</span>";

  // Зміна між двома останніми станами; від якої дати — підписано (підказка title на телефоні не видна)
  const dEl = $("capDelta");
  if (snapshots.length >= 2) {
    const d = num(snapshots[0].totalUSD) - num(snapshots[1].totalUSD);
    dEl.textContent = fmtSigned(d, fmtUSD);
    dEl.className = "fund-cur-value " + (d >= 0 ? "fund-pnl-positive" : "fund-pnl-negative");
    $("capDeltaRef").textContent = "від " + shortDate(snapshots[1].date);
  } else {
    dEl.textContent = "—";
    dEl.className = "fund-cur-value";
    $("capDeltaRef").textContent = "";
  }

  const remain = Math.max(target - totalUSD, 0);
  $("fundRemaining").innerHTML = "Залишилось: <b>$" + fmtInt(remain) + "</b> (~" + fmtInt(remain * rates.usdUah) + " ₴)";

  // Рахунки
  if (!s) {
    $("capAsOf").textContent = "Ще не записано. Натисни «Оновити стан» і впиши, що маєш.";
    $("capAccounts").innerHTML = "";
  } else {
    $("capAsOf").textContent = "Стан на " + fmtDate(s.date) + " (" + daysAgoText(s.date) + ") · суми в $ — за сьогоднішнім курсом" +
      (s._pending ? " · ⏳ ще не в хмарі" : "");
    const rows = (s.accounts || []).map((a) => ({ ...a, usd: toUSD(a.amount, a.currency) }))
      .sort((x, y) => y.usd - x.usd);
    $("capAccounts").innerHTML = rows.map((a) => {
      const share = totalUSD > 0 ? Math.round((a.usd / totalUSD) * 100) : 0;
      return '<div class="fund-acc">' +
        '<div class="fund-acc-name">' + esc(a.name) + "</div>" +
        '<div class="fund-acc-amt">' + fmtAmount(a.amount, a.currency) + "</div>" +
        '<div class="fund-acc-usd">' + (a.currency === "USD" || a.currency === "USDT" ? "" : "≈ " + fmtUSD(a.usd) + " · ") + share + "%</div>" +
      "</div>";
    }).join("");
  }

  renderCapHistory();
  if (withChart) renderCapChart();
}

function renderCapHistory() {
  const wrap = $("capHistoryWrap");
  wrap.hidden = snapshots.length === 0;
  $("capHistorySummary").textContent = "Усі записи стану (" + snapshots.length + ")";
  $("capHistory").innerHTML = snapshots.map((s) =>
    '<div class="fund-snap">' +
      '<div class="fund-snap-main">' +
        '<div class="fund-snap-date">' + fmtDate(s.date) + (s._pending ? ' <span class="fund-pending">⏳ ще не в хмарі</span>' : "") + "</div>" +
        '<div class="fund-snap-sum">' + fmtUSD(num(s.totalUSD)) + " · " + fmtInt(s.totalUAH) + " ₴</div>" +
        '<div class="fund-snap-acc">' + (s.accounts || []).map((a) => esc(a.name)).join(", ") + "</div>" +
      "</div>" +
      '<div class="fund-snap-actions">' +
        '<button type="button" class="btn-edit" data-edit-snap="' + esc(s.id) + '" aria-label="Виправити стан на ' + fmtDate(s.date) + '">✎</button>' +
        '<button type="button" class="btn-del" data-del-snap="' + esc(s.id) + '" aria-label="Видалити стан на ' + fmtDate(s.date) + '">✖</button>' +
      "</div>" +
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
  return getComputedStyle(document.body).getPropertyValue(name).trim() || fallback;
}

// Chart.js з CDN; без інтернету при відкритті сторінки він не завантажиться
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
  const text = cssVar("--text-muted", "#94a3b8");
  const grid = cssVar("--border", "rgba(255,255,255,0.1)");
  const line = cssVar("--highlight", "#f59e0b");
  const surface = cssVar("--bg-color", "#0f172a");
  capChart = new Chart($("capChart"), {
    type: "line",
    data: {
      labels: pts.map((s) => fmtDate(s.date).slice(0, 6) + fmtDate(s.date).slice(8)),
      datasets: [{
        data: pts.map((s) => Math.round(num(s.totalUSD) * 100) / 100),
        borderColor: line,
        backgroundColor: line,
        borderWidth: 2,
        pointRadius: 4,
        pointHoverRadius: 6,
        pointBorderColor: surface,
        pointBorderWidth: 2,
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
          callbacks: {
            title: (items) => "Стан на " + fmtDate(pts[items[0].dataIndex].date),
            label: (c) => fmtUSD(c.parsed.y) + " · " + fmtInt(pts[c.dataIndex].totalUAH) + " ₴",
          },
        },
      },
      scales: {
        x: { ticks: { color: text, font: { family: "Nunito" }, maxRotation: 0, autoSkip: true }, grid: { display: false } },
        y: { beginAtZero: true, ticks: { color: text, font: { family: "Nunito" }, callback: (v) => "$" + fmtInt(v) }, grid: { color: grid } },
      },
    },
  });
}

// ---------- Інфляція ----------
$("inflToggle").addEventListener("click", () => {
  const ed = $("inflEditor");
  ed.hidden = !ed.hidden;
  if (!ed.hidden) $("inflRate").value = fmtUpTo(inflationRate * 100, 2).replace(",", ".");
});
$("inflSave").addEventListener("click", async () => {
  const v = parseFloat(String($("inflRate").value).replace(",", "."));
  if (!Number.isFinite(v) || v < 0 || v > 30) { toast("Вкажи від 0 до 30%", true); return; }
  inflationRate = v / 100;
  renderCapital();
  $("inflEditor").hidden = true;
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
  row.className = "fund-row";
  row.innerHTML =
    '<input type="text" class="fund-row-name" placeholder="Назва, напр. Моно" autocomplete="off" value="' + esc(a.name || "") + '" />' +
    '<div class="fund-row-line">' +
      '<input type="number" class="fund-row-amount" placeholder="Сума" min="0" step="any" inputmode="decimal" value="' + (a.amount !== undefined ? esc(a.amount) : "") + '" />' +
      '<select class="fund-row-cur">' + currencyOptions(a.currency || "UAH") + "</select>" +
      '<button type="button" class="fund-row-del" aria-label="Прибрати рахунок">✕</button>' +
    "</div>";
  row.querySelector(".fund-row-del").addEventListener("click", () => { row.remove(); updateEditorTotal(); });
  row.querySelectorAll("input, select").forEach((el) => el.addEventListener("input", updateEditorTotal));
  $("capRows").appendChild(row);
  return row;
}

function readRows() {
  return [...$("capRows").querySelectorAll(".fund-row")].map((r) => ({
    name: r.querySelector(".fund-row-name").value.trim(),
    amountRaw: r.querySelector(".fund-row-amount").value.trim(),
    currency: r.querySelector(".fund-row-cur").value,
  }));
}

function updateEditorTotal() {
  const usd = readRows().reduce((t, r) => t + toUSD(num(r.amountRaw), r.currency), 0);
  $("capEditorTotal").textContent = "Разом: " + fmtUSD(usd) + " · " + fmtInt(usd * rates.usdUah) + " ₴ (за поточними курсами)";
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
  if (fix) $("capEditor").scrollIntoView({ behavior: "smooth", block: "start" });
}
function closeEditor() {
  $("capEditor").hidden = true;
  $("capEditBtn").hidden = false;
  $("capAccounts").hidden = false;
}
$("capEditBtn").addEventListener("click", () => openEditor());
$("capCancel").addEventListener("click", closeEditor);
$("capAddRow").addEventListener("click", () => { addRow().querySelector(".fund-row-name").focus(); });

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
  btn.textContent = "Збереження...";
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
    return '<div class="fund-dep">' +
      '<span class="fund-dep-amt">+' + fmtAmount(amount, cur) + "</span>" +
      '<span class="fund-dep-date">' + fmtDate(d.date) + "</span>" +
      (d.note ? '<div class="fund-dep-note">' + esc(d.note) + "</div>" : "") +
    "</div>";
  }).join("");
}

// ================= ДОХОДИ =================

// Категоріальна палітра (dataviz: перевірена на дальтонізм, порядок фіксований).
// 7 кольорів для джерел + сірий для «Інше».
const SERIES = {
  dark: ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef"],
  light: ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2"],
};
const OTHER_COLOR = { dark: "#64748b", light: "#94a3b8" };

// Місяць звіту: з поля month, а для запису без нього — з дати
function incomeMonth(e) {
  if (e.month) return e.month;
  return e.date ? String(e.date).slice(0, 7) : null;
}
// Ключ сортування записів усередині місяця: дата (у ранніх записів її немає)
function incomeSortKey(e) {
  return (e.date || (incomeMonth(e) || "") + "-00") + "|" + String(num(e.createdAt)).padStart(15, "0");
}

function srcName(e) { return (e.source || "Без джерела").trim(); }
// День місяця запису; ранні записи без дня рахуємо 1-м числом
function entryDay(e) { return e.date ? Number(String(e.date).slice(8, 10)) || 1 : 1; }

function addTo(acc, e) {
  const uah = num(e.amountUAH), usd = num(e.amountUSD), src = srcName(e);
  acc.uah += uah;
  acc.usd += usd;
  if (!acc.bySource[src]) acc.bySource[src] = { uah: 0, usd: 0 };
  acc.bySource[src].uah += uah;
  acc.bySource[src].usd += usd;
}

function groupByMonth(onlySource = null) {
  const g = {};
  for (const e of incomes) {
    const mk = incomeMonth(e);
    if (!mk) continue;
    if (onlySource && srcName(e) !== onlySource) continue;
    if (!g[mk]) g[mk] = { uah: 0, usd: 0, entries: [], bySource: {} };
    g[mk].entries.push(e);
    addTo(g[mk], e);
  }
  return g;
}

// Місяць з 1-го по day-те число: { uah, usd, bySource }
function partOfMonth(g, day) {
  const out = { uah: 0, usd: 0, bySource: {} };
  if (g) for (const e of g.entries) if (entryDay(e) <= day) addTo(out, e);
  return out;
}

// З чим порівнювати місяць k. Минулі — з усім попереднім місяцем. Поточний ще йде,
// тож — з тими самими днями попереднього (1–12 листопада): проти всього листопада
// на початку місяця завжди був би «мінус». whole — увесь попередній, part — для порівняння.
function samePeriodPrev(groups, k) {
  const prevK = shiftMonth(k, -1);
  const whole = groups[prevK];
  if (!whole) return null;
  const cut = Math.min(new Date().getDate(), daysInMonth(prevK));
  if (k !== monthKey() || cut >= daysInMonth(prevK)) return { k: prevK, whole, part: whole, label: monthGen(prevK), partial: false };
  return { k: prevK, whole, part: partOfMonth(whole, cut), label: "1–" + cut + " " + monthGen(prevK), partial: true };
}

// Джерела за частотою — для підказок і швидких кнопок
function sourcesByFrequency() {
  const f = {};
  for (const e of incomes) {
    const s = (e.source || "").trim();
    if (!s) continue;
    if (!f[s]) f[s] = { n: 0, last: e };
    f[s].n++;
    if (num(e.createdAt) > num(f[s].last.createdAt)) f[s].last = e;
  }
  return Object.entries(f).sort((a, b) => b[1].n - a[1].n).map(([name, v]) => ({ name, last: v.last }));
}

// ---------- Перегляд: період і джерело ----------
function loadPref(key, def) { try { return localStorage.getItem(key) || def; } catch (e) { return def; } }
function savePref(key, v) { try { localStorage.setItem(key, v); } catch (e) {} }

function incomeYears() {
  const ys = new Set();
  for (const e of incomes) { const k = incomeMonth(e); if (k) ys.add(k.slice(0, 4)); }
  return [...ys].sort().reverse();
}

// Джерела за сумою за весь час: на цьому ж порядку тримаються кольори графіка,
// тож колір джерела не змінюється від періоду чи фільтра
function sourcesByTotal() {
  const t = {};
  for (const e of incomes) { const s = srcName(e); t[s] = (t[s] || 0) + num(e.amountUAH); }
  return Object.keys(t).sort((a, b) => t[b] - t[a]);
}

function renderFilters() {
  const years = incomeYears();
  const srcs = sourcesByTotal();
  if (incomesLoaded) {
    // Року чи джерела вже немає (усе видалено) — показуємо загальне
    if (incPeriod !== "12m" && incPeriod !== "all" && !years.includes(incPeriod)) incPeriod = "12m";
    if (incSource && !srcs.includes(incSource)) incSource = "";
  } else {
    if (incPeriod !== "12m" && incPeriod !== "all") years.push(incPeriod);
    if (incSource) srcs.push(incSource);
  }
  $("incPeriod").innerHTML =
    '<option value="12m">Останні 12 міс.</option><option value="all">Увесь час</option>' +
    years.map((y) => '<option value="' + y + '">' + y + " рік</option>").join("");
  $("incPeriod").value = incPeriod;
  $("incSourceFilter").innerHTML = '<option value="">Усі джерела</option>' +
    srcs.map((n) => '<option value="' + esc(n) + '">' + esc(n) + "</option>").join("");
  $("incSourceFilter").value = incSource;
  $("incRenameSrc").hidden = !incSource || !incomesLoaded;
  $("incRenameSrc").textContent = "✎ Перейменувати чи об'єднати «" + incSource + "»";
}
$("incPeriod").addEventListener("change", () => { incPeriod = $("incPeriod").value; savePref("fundIncPeriod", incPeriod); renderIncome(true); });
$("incSourceFilter").addEventListener("change", () => { incSource = $("incSourceFilter").value; savePref("fundIncSource", incSource); renderIncome(true); });

// ---------- Джерела: одна назва — одне джерело ----------
// «стипендія», «Стипендія  » — під уже наявною назвою, інакше статистика
// по джерелу розпадеться на кілька. except — джерело, яке зараз перейменовуємо.
function canonicalSource(raw, except = null) {
  const clean = String(raw || "").replace(/\s+/g, " ").trim();
  const low = clean.toLocaleLowerCase("uk-UA");
  return sourcesByTotal().find((n) => n !== except && n.toLocaleLowerCase("uk-UA") === low) || clean;
}

// Перейменувати джерело в усіх його записах; назва іншого джерела — об'єднати з ним
$("incRenameSrc").addEventListener("click", async () => {
  const from = incSource;
  if (!from) return;
  const raw = prompt("Нова назва для «" + from + "».\nЯкщо вписати назву іншого джерела — записи об'єднаються.", from);
  if (raw === null) return;
  const to = canonicalSource(raw, from);
  if (!to) { toast("Назва не може бути порожньою", true); return; }
  if (to === from) return;
  const list = incomes.filter((e) => srcName(e) === from);
  const merge = sourcesByTotal().includes(to);
  if (!confirm((merge ? "Об'єднати «" + from + "» з «" + to + "»?" : "Перейменувати «" + from + "» на «" + to + "»?") +
    "\nЗаписів: " + list.length + ".")) return;
  const btn = $("incRenameSrc");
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
    // Свіжий знімок бази може прийти трохи пізніше — нова назва потрібна вже зараз,
    // інакше фільтр не знайде джерело й скинеться на «Усі джерела»
    list.forEach((e) => { e.source = to; });
    incSource = to;
    savePref("fundIncSource", to);
    if ($("incSource").value.trim() === from) $("incSource").value = to;
    renderIncome(true);
    toast((merge ? "Об'єднано" : "Перейменовано") + ": " + list.length + " зап." + (slow ? OFFLINE_NOTE : ""));
  } catch (e) {
    toastErr(e);
  } finally {
    btn.disabled = false;
  }
});

// Місяці, які охоплює період (від старих до нових)
function periodMonths(groups) {
  const cur = monthKey();
  const keys = Object.keys(groups).sort();
  const last = keys.length && keys[keys.length - 1] > cur ? keys[keys.length - 1] : cur;
  const out = [];
  if (incPeriod === "12m") {
    for (let i = 11; i >= 0; i--) out.push(shiftMonth(last, -i));
    while (out.length > 1 && !groups[out[0]]) out.shift();
  } else if (incPeriod === "all") {
    let k = keys.length ? keys[0] : cur;
    while (k <= last) { out.push(k); k = shiftMonth(k, 1); }
  } else {
    for (let m = 1; m <= 12; m++) {
      const k = incPeriod + "-" + pad2(m);
      if (k > last) break;
      out.push(k);
    }
  }
  return out;
}

function sumOf(groups, keys) {
  const with_ = keys.filter((k) => groups[k]);
  return {
    uah: with_.reduce((t, k) => t + groups[k].uah, 0),
    usd: with_.reduce((t, k) => t + groups[k].usd, 0),
    months: with_.length,
    entries: with_.reduce((t, k) => t + groups[k].entries.length, 0),
  };
}

function bestOf(groups, keys) {
  let best = null;
  for (const k of keys) if (groups[k] && (!best || groups[k].uah > best.uah)) best = { k, uah: groups[k].uah, usd: groups[k].usd };
  return best;
}

// Середнє за місяць: місяці із записами, поточний (ще не закінчений) — лише якщо інших немає
function avgOf(groups, keys) {
  const cur = monthKey();
  let ks = keys.filter((k) => groups[k] && k < cur);
  if (!ks.length) ks = keys.filter((k) => groups[k]);
  if (!ks.length) return null;
  const s = sumOf(groups, ks);
  return { uah: s.uah / ks.length, usd: s.usd / ks.length, count: ks.length, partial: ks.includes(cur) };
}

// animate — коли перемикаєш період/джерело сам; від оновлень даних графік не анімується
function renderIncome(animate = false) {
  renderFilters();
  renderChips();
  const all = groupByMonth();                    // усі джерела
  const groups = groupByMonth(incSource || null); // з урахуванням фільтра
  const months = periodMonths(all);               // межі періоду — за всіма джерелами
  renderTiles(groups, all, months);
  renderMonths(groups, months);
  renderIncomeChart(animate);
}

function deltaHTML(cur, prev, unit) {
  const d = cur - prev;
  if (Math.round(d) === 0) return '<span class="fund-delta">= без змін</span>';
  const pct = prev > 0 ? " (" + (d > 0 ? "+" : "−") + Math.round(Math.abs(d) / prev * 100) + "%)" : "";
  return '<span class="fund-delta ' + (d > 0 ? "up" : "down") + '">' + (d > 0 ? "▲ " : "▼ ") +
    fmtSigned(d, fmtInt) + (unit ? " " + unit : "") + pct + "</span>";
}

function avgOver(groups, cur, n) {
  // Повні місяці перед поточним, у яких є записи
  const keys = [];
  for (let i = 1; i <= n; i++) { const k = shiftMonth(cur, -i); if (groups[k]) keys.push(k); }
  if (!keys.length) return null;
  return {
    uah: keys.reduce((t, k) => t + groups[k].uah, 0) / keys.length,
    usd: keys.reduce((t, k) => t + groups[k].usd, 0) / keys.length,
    count: keys.length,
  };
}

// subs — рядок або кілька рядків під числом
function tileHTML(label, value, subs, cls) {
  const lines = (Array.isArray(subs) ? subs : [subs]).filter((s) => s !== "" && s !== null && s !== undefined);
  return '<div class="fund-tile' + (cls ? " " + cls : "") + '"><div class="fund-tile-label">' + label +
    '</div><div class="fund-tile-value">' + value + "</div>" +
    lines.map((s) => '<div class="fund-tile-sub">' + s + "</div>").join("") + "</div>";
}

function renderTiles(groups, all, months) {
  const cur = monthKey();
  const tiles = [];
  const avgSub = (a, n) => a ? "≈ " + fmtUSD(a.usd) + (n && a.count < n ? " · з " + a.count + " міс." : a.partial ? " · поточний місяць" : !n ? " · з " + a.count + " міс." : "") : "ще немає повних місяців";
  const total = sumOf(groups, months);

  if (incPeriod === "12m") {
    const prevK = shiftMonth(cur, -1);
    const c = groups[cur];
    const ps = samePeriodPrev(groups, cur);
    const subs = [c ? "≈ " + fmtUSD(c.usd) : "ще немає записів"];
    if (c && ps) subs.push(deltaHTML(c.uah, ps.part.uah, "₴") + " проти " + ps.label);
    else if (c) subs.push(monthName(prevK) + " — без записів");
    if (ps && (ps.partial || !c)) subs.push("За весь " + monthLower(ps.k) + ": " + fmtInt(ps.whole.uah) + " ₴");
    tiles.push(tileHTML(MONTHS[Number(cur.slice(5)) - 1] + " · цей місяць", fmtInt(c ? c.uah : 0) + " ₴", subs, "fund-tile-main"));
    const a3 = avgOver(groups, cur, 3), a12 = avgOver(groups, cur, 12);
    tiles.push(tileHTML("Середнє, 3 міс.", a3 ? fmtInt(a3.uah) + " ₴" : "—", a3 ? avgSub(a3, 3) : "без поточного місяця"));
    tiles.push(tileHTML("Середнє, 12 міс.", a12 ? fmtInt(a12.uah) + " ₴" : "—", a12 ? avgSub(a12, 12) : "без поточного місяця"));
    const best = bestOf(groups, months);
    tiles.push(tileHTML("Найкращий місяць", best ? fmtInt(best.uah) + " ₴" : "—", best ? monthName(best.k) : "ще немає"));
    const year = cur.slice(0, 4);
    const yKeys = Object.keys(groups).filter((k) => k.startsWith(year));
    const y = sumOf(groups, yKeys);
    tiles.push(tileHTML("За " + year + " рік", fmtInt(y.uah) + " ₴", y.months ? "≈ " + fmtUSD(y.usd) + " · " + y.months + " міс." : "ще немає"));
  } else {
    // Рік або весь час
    const isYear = incPeriod !== "all";
    let sub2 = "";
    if (isYear) {
      const prevY = String(Number(incPeriod) - 1);
      const isCurYear = incPeriod === cur.slice(0, 4);
      // Поточний рік — проти того ж періоду минулого: ті самі місяці,
      // а поточний місяць — по сьогоднішнє число
      let pvUAH = 0, pvMonths = 0;
      months.forEach((k) => {
        const pk = prevY + k.slice(4);
        if (!groups[pk]) return;
        pvUAH += isCurYear && k === cur ? partOfMonth(groups[pk], Math.min(new Date().getDate(), daysInMonth(pk))).uah : groups[pk].uah;
        pvMonths++;
      });
      if (pvMonths) sub2 = deltaHTML(total.uah, pvUAH, "₴") + " проти " + (isCurYear ? "того ж періоду " + prevY : prevY);
      else sub2 = prevY + " — без записів";
    } else {
      const first = months.find((k) => groups[k]);
      sub2 = first ? "з " + monthGen(first) + " " + first.slice(0, 4) + " · " + total.months + " міс. із записами" : "";
    }
    tiles.push(tileHTML(isYear ? "За " + incPeriod + " рік" : "За весь час", fmtInt(total.uah) + " ₴",
      [total.months ? "≈ " + fmtUSD(total.usd) : "записів немає", sub2], "fund-tile-main"));
    const avg = avgOf(groups, months);
    tiles.push(tileHTML("Середнє за місяць", avg ? fmtInt(avg.uah) + " ₴" : "—", avg ? avgSub(avg, 0) : "ще немає"));
    const best = bestOf(groups, months);
    tiles.push(tileHTML("Найкращий місяць", best ? fmtInt(best.uah) + " ₴" : "—", best ? monthName(best.k) : "ще немає"));
    if (isYear) {
      tiles.push(tileHTML("Записів", String(total.entries), total.months ? "за " + total.months + " міс." : "—"));
    } else {
      // Найкращий рік
      const byYear = {};
      Object.keys(groups).forEach((k) => { const y = k.slice(0, 4); byYear[y] = (byYear[y] || 0) + groups[k].uah; });
      const by = Object.entries(byYear).sort((a, b) => b[1] - a[1])[0];
      tiles.push(tileHTML("Найкращий рік", by ? fmtInt(by[1]) + " ₴" : "—", by ? by[0] + " рік" : "ще немає"));
    }
  }

  // Джерело: частка в усіх доходах за період; без фільтра — головне джерело
  const allTotal = sumOf(all, months);
  if (incSource) {
    const share = allTotal.uah > 0 ? Math.round((total.uah / allTotal.uah) * 100) : 0;
    tiles.push(tileHTML("Частка в доходах", share + "%", esc(incSource) + " · з " + fmtInt(allTotal.uah) + " ₴ за період"));
  } else if (incPeriod !== "12m") {
    const t = {};
    months.forEach((k) => { const g = all[k]; if (g) for (const [n, v] of Object.entries(g.bySource)) t[n] = (t[n] || 0) + v.uah; });
    const top = Object.entries(t).sort((a, b) => b[1] - a[1])[0];
    tiles.push(tileHTML("Головне джерело", top ? Math.round((top[1] / allTotal.uah) * 100) + "%" : "—", top ? esc(top[0]) + " · " + fmtInt(top[1]) + " ₴" : "ще немає"));
  }
  // Непарна кількість малих плиток — остання на всю ширину
  const small = tiles.length - 1;
  if (small % 2 === 1) tiles[tiles.length - 1] = tiles[tiles.length - 1].replace('class="fund-tile"', 'class="fund-tile fund-tile-wide"');
  $("incTiles").innerHTML = tiles.join("");
}

function renderChips() {
  const srcs = sourcesByFrequency();
  $("incSourceList").innerHTML = srcs.map((s) => '<option value="' + esc(s.name) + '"></option>').join("");
  const chips = srcs.slice(0, 6);
  $("incChips").hidden = chips.length === 0;
  $("incChips").innerHTML = chips.length
    ? '<div class="fund-chips-label">Як минулого разу:</div>' + chips.map((s, i) =>
      '<button type="button" class="fund-chip" data-chip="' + i + '">' + esc(s.name) +
      ' <span>' + fmtAmount(s.last.amount, s.last.currency) + "</span></button>").join("")
    : "";
  $("incChips").querySelectorAll("[data-chip]").forEach((b) => b.addEventListener("click", () => {
    const s = chips[Number(b.dataset.chip)];
    $("incSource").value = s.name;
    $("incAmount").value = s.last.amount;
    $("incCurrency").value = s.last.currency || "UAH";
    toast("Підставлено як минулого разу — перевір суму");
  }));
}

function renderMonths(groups, months) {
  const keys = months.filter((k) => groups[k]).reverse();
  $("incEmpty").hidden = keys.length > 0;
  $("incEmpty").textContent = incomes.length
    ? "За цей період" + (incSource ? " у «" + incSource + "»" : "") + " записів немає."
    : "Ще немає доходів. Додай перший запис вище.";
  const multiYear = keys.length && keys[0].slice(0, 4) !== keys[keys.length - 1].slice(0, 4);
  let lastYear = null;
  $("incMonths").innerHTML = keys.map((k, idx) => {
    let head = "";
    if (multiYear && k.slice(0, 4) !== lastYear) {
      lastYear = k.slice(0, 4);
      const ys = sumOf(groups, keys.filter((x) => x.startsWith(lastYear)));
      head = '<div class="fund-year-head"><span>' + lastYear + "</span><span>" + fmtInt(ys.uah) + " ₴</span></div>";
    }
    const g = groups[k];
    const ps = samePeriodPrev(groups, k); // поточний місяць — проти тих самих днів попереднього
    const sub = "≈ " + fmtUSD(g.usd) + (ps ? " · " + deltaHTML(g.uah, ps.part.uah, "₴") + " проти " + ps.label : "");

    // Розбивка за джерелами — лише коли показано всі джерела
    let srcRows = "";
    if (!incSource) {
      const names = Object.keys(g.bySource).sort((a, b) => g.bySource[b].uah - g.bySource[a].uah);
      if (ps) Object.keys(ps.whole.bySource).forEach((n) => { if (!g.bySource[n]) names.push(n); });
      srcRows = names.map((n) => {
        const curV = g.bySource[n] ? g.bySource[n].uah : 0;
        const wasV = ps && ps.whole.bySource[n] ? ps.whole.bySource[n].uah : 0;  // за весь попередній місяць
        const prevV = ps && ps.part.bySource[n] ? ps.part.bySource[n].uah : 0;   // для порівняння
        let d = "";
        if (ps) {
          if (wasV === 0) d = '<span class="fund-delta new">нове</span>';
          else if (curV === 0 && k === monthKey()) d = '<span class="fund-delta pending">ще немає</span>';
          else d = deltaHTML(curV, prevV, "");
        }
        return '<div class="fund-src' + (curV === 0 ? " gone" : "") + '"><span class="fund-src-name">' + esc(n) +
          '</span><span class="fund-src-val">' + fmtInt(curV) + " ₴</span>" + d + "</div>";
      }).join("");
    }

    const entries = g.entries.slice().sort((a, b) => (incomeSortKey(a) < incomeSortKey(b) ? 1 : -1)).map((e) =>
      '<div class="fund-entry">' +
        '<div class="fund-entry-main"><span class="fund-entry-src">' +
          (e.date ? '<span class="fund-entry-day">' + esc(fmtDate(e.date).slice(0, 5)) + "</span>" : "") +
          esc(e.source) + "</span>" +
          '<span class="fund-entry-amt">' + fmtAmount(e.amount, e.currency) +
          (e.currency !== "UAH" ? ' <span class="fund-entry-conv">≈ ' + fmtInt(e.amountUAH) + " ₴</span>" : "") + "</span></div>" +
        (e.note ? '<div class="fund-entry-note">' + esc(e.note) + "</div>" : "") +
        '<div class="fund-entry-actions">' +
          (e._pending ? '<span class="fund-pending">⏳ ще не в хмарі</span>' : "") +
          '<button type="button" class="btn-edit" data-edit-inc="' + esc(e.id) + '">✎ Редаг.</button>' +
          '<button type="button" class="btn-del" data-del-inc="' + esc(e.id) + '" aria-label="Видалити запис">✖</button>' +
        "</div>" +
      "</div>"
    ).join("");

    // Розгорнуте лишається розгорнутим і після оновлення даних (редагування, синхронізація)
    const isOpen = monthOpen.has(k) ? monthOpen.get(k) : idx === 0;
    return head + '<details class="card fund-month" data-month="' + k + '"' + (isOpen ? " open" : "") + ">" +
      '<summary><span class="fund-month-name">' + monthName(k) + '</span><span class="fund-month-total">' + fmtInt(g.uah) + " ₴</span></summary>" +
      '<div class="fund-month-sub">' + sub + "</div>" +
      (srcRows ? '<div class="fund-srcs">' + srcRows + "</div>" : "") +
      '<div class="fund-entries-title">Записи (' + g.entries.length + ")</div>" +
      '<div class="fund-entries">' + entries + "</div>" +
    "</details>";
  }).join("");

  $("incMonths").querySelectorAll("[data-edit-inc]").forEach((b) => b.addEventListener("click", () => editIncome(b.dataset.editInc)));
  $("incMonths").querySelectorAll("[data-del-inc]").forEach((b) => b.addEventListener("click", () => deleteIncome(b.dataset.delInc)));
  // Запам'ятовуємо лише те, що розгорнув чи згорнув сам (клік по заголовку;
  // стан зміниться після кліку, тому — протилежний поточному)
  $("incMonths").querySelectorAll("details.fund-month > summary").forEach((s) => s.addEventListener("click", () => {
    const d = s.parentElement;
    monthOpen.set(d.dataset.month, !d.open);
  }));
}

function renderIncomeChart(animate = false) {
  const groups = groupByMonth(incSource || null);
  const months = periodMonths(groupByMonth());
  const has = months.some((k) => groups[k]);
  const canDraw = has && !!window.Chart;
  $("incChartBox").hidden = !canDraw;
  $("incChartEmpty").hidden = canDraw;
  $("incChartEmpty").textContent = has ? CHART_MISSING
    : incomes.length ? "За цей період записів немає." : "Тут будуть стовпчики по місяцях, розбиті за джерелами.";
  const had = !!incomeChart;
  if (incomeChart) { incomeChart.destroy(); incomeChart = null; }
  if (!canDraw || $("tabIncome").hidden) return;

  // Довгий «весь час» (понад 2 роки) — стовпчики по роках
  const byYear = incPeriod === "all" && months.length > 24;
  const buckets = byYear ? [...new Set(months.map((k) => k.slice(0, 4)))] : months;
  const inBucket = (b) => (byYear ? months.filter((k) => k.startsWith(b)) : [b]);
  const field = chartCur === "USD" ? "usd" : "uah";
  const valueOf = (b, src) => inBucket(b).reduce((t, k) => t + (groups[k] && groups[k].bySource[src] ? groups[k].bySource[src][field] : 0), 0);

  // Кольори — за порядком джерел за весь час (стабільні); понад 7 джерел — «Інше»
  const order = sourcesByTotal();
  const present = order.filter((s) => buckets.some((b) => valueOf(b, s) > 0));
  const colored = present.filter((s) => order.indexOf(s) < 7);
  const rest = present.filter((s) => order.indexOf(s) >= 7);

  const theme = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
  const surface = cssVar("--bg-color", theme === "light" ? "#f1f5f9" : "#0f172a");
  const datasets = colored.map((s) => ({
    label: s,
    data: buckets.map((b) => Math.round(valueOf(b, s) * 100) / 100),
    backgroundColor: SERIES[theme][order.indexOf(s)],
  }));
  if (rest.length) {
    datasets.push({
      label: "Інше",
      data: buckets.map((b) => Math.round(rest.reduce((t, s) => t + valueOf(b, s), 0) * 100) / 100),
      backgroundColor: OTHER_COLOR[theme],
    });
  }
  // Тонкий проміжок кольору фону між сегментами, заокруглена лише верхівка стовпчика
  datasets.forEach((ds) => {
    ds.borderColor = surface;
    ds.borderWidth = { top: 2, right: 0, bottom: 0, left: 0 };
    ds.borderSkipped = false;
    ds.maxBarThickness = 36;
    ds.borderRadius = (ctx) => {
      const di = ctx.datasetIndex, i = ctx.dataIndex, sets = ctx.chart.data.datasets;
      for (let k = sets.length - 1; k > di; k--) if ((sets[k].data[i] || 0) > 0 && ctx.chart.isDatasetVisible(k)) return 0;
      return { topLeft: 4, topRight: 4, bottomLeft: 0, bottomRight: 0 };
    };
  });

  const unit = chartCur === "USD" ? "$" : "₴";
  const fmtV = (v) => (chartCur === "USD" ? "$" + fmtInt(v) : fmtInt(v) + " ₴");
  const text = cssVar("--text-muted", "#94a3b8");
  const grid = cssVar("--border", "rgba(255,255,255,0.1)");
  const multiYear = !byYear && months[0].slice(0, 4) !== months[months.length - 1].slice(0, 4);

  incomeChart = new Chart($("incChart"), {
    type: "bar",
    data: { labels: buckets.map((b) => (byYear ? b : monthShort(b, multiYear))), datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: had && !animate ? false : undefined,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          display: datasets.length > 1,
          position: "bottom",
          labels: { color: text, boxWidth: 10, boxHeight: 10, font: { family: "Nunito", weight: "bold" } },
        },
        tooltip: {
          filter: (item) => item.parsed.y > 0,
          callbacks: {
            title: (items) => (byYear ? buckets[items[0].dataIndex] + " рік" : monthName(buckets[items[0].dataIndex])),
            label: (c) => c.dataset.label + ": " + fmtV(c.parsed.y),
            footer: (items) => (items.length > 1 ? "Разом: " + fmtV(items.reduce((t, it) => t + it.parsed.y, 0)) : ""),
          },
        },
      },
      scales: {
        x: { stacked: true, ticks: { color: text, font: { family: "Nunito" }, maxRotation: 0, autoSkip: true }, grid: { display: false } },
        y: {
          stacked: true,
          beginAtZero: true,
          ticks: { color: text, font: { family: "Nunito" }, callback: (v) => (unit === "$" ? "$" + fmtInt(v) : fmtInt(v)) },
          grid: { color: grid },
        },
      },
    },
  });
}

document.querySelectorAll(".fund-seg button").forEach((b) => b.addEventListener("click", () => {
  chartCur = b.dataset.cur;
  document.querySelectorAll(".fund-seg button").forEach((x) => {
    const on = x === b;
    x.classList.toggle("active", on);
    x.setAttribute("aria-pressed", on ? "true" : "false");
  });
  renderIncomeChart(true);
}));

// ---------- Експорт ----------
// Усі доходи одним CSV (Excel/Таблиці відкривають; ; — роздільник для української локалі)
function csvCell(v) {
  const t = String(v === undefined || v === null ? "" : v);
  return /[";\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
}
$("incExport").addEventListener("click", () => {
  if (!incomes.length) { toast("Ще немає що завантажувати", true); return; }
  const rows = incomes.slice().sort((a, b) => (incomeSortKey(a) < incomeSortKey(b) ? -1 : 1));
  const head = ["Дата", "Місяць", "Джерело", "Сума", "Валюта", "Сума ₴", "Сума $", "Курс USD", "Нотатка"];
  const lines = [head.join(";")].concat(rows.map((e) => [
    e.date || "", incomeMonth(e) || "", e.source || "", String(num(e.amount)).replace(".", ","), e.currency || "UAH",
    String(num(e.amountUAH)).replace(".", ","), String(num(e.amountUSD)).replace(".", ","),
    e.rateUSD ? String(e.rateUSD).replace(".", ",") : "", e.note || "",
  ].map(csvCell).join(";")));
  const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "dohody_" + todayISO() + ".csv";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  toast("Завантажено: " + rows.length + " записів");
});

// ---------- Форма доходу ----------
// День вписується будь-який, а у звіт запис іде за місяцем цієї дати
function updateIncDateHint() {
  const v = $("incDate").value;
  $("incDateHint").textContent = /^\d{4}-\d{2}-\d{2}$/.test(v) ? "Піде у звіт: " + monthName(v.slice(0, 7)) : "";
}
$("incDate").addEventListener("input", updateIncDateHint);
$("incDate").value = todayISO();
updateIncDateHint();

function resetIncomeForm() {
  editingIncomeId = null;
  $("incSource").value = "";
  $("incAmount").value = "";
  $("incNote").value = "";
  $("incFormTitle").textContent = "Додати дохід";
  $("incSave").textContent = "Записати";
  $("incCancel").hidden = true;
}
$("incCancel").addEventListener("click", () => { resetIncomeForm(); $("incDate").value = todayISO(); updateIncDateHint(); });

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
  const month = date.slice(0, 7);
  if (!source) { toast("Вкажи джерело", true); $("incSource").focus(); return; }
  if (!Number.isFinite(amount) || amount <= 0) { toast("Вкажи суму", true); $("incAmount").focus(); return; }
  if (date > todayISO() && !confirm(fmtDate(date) + " ще не настало. Все одно записати?")) return;
  // Та сама сума в тій самій валюті за той самий день — найімовірніше подвійне натискання
  const dup = incomes.find((x) => x.id !== editingIncomeId && x.date === date &&
    (x.currency || "UAH") === currency && Math.abs(num(x.amount) - amount) < 0.005);
  if (dup && !confirm("За " + fmtDate(date) + " уже є " + fmtAmount(amount, currency) + " — «" + dup.source + "». " +
    (editingIncomeId ? "Зберегти зміни все одно?" : "Записати ще один такий самий?"))) return;

  const btn = $("incSave");
  btn.disabled = true;
  btn.textContent = "Збереження...";
  try {
    const r = await ratesForDate(date, currency);
    let amountUAH, amountUSD;
    if (currency === "UAH") { amountUAH = amount; amountUSD = amount / r.usdUah; }
    else if (currency === "EUR") { amountUAH = amount * r.eurUah; amountUSD = amountUAH / r.usdUah; }
    else { amountUSD = amount; amountUAH = amount * r.usdUah; } // USD, USDT
    const data = {
      date, month, source, amount, currency, note,
      rateUSD: r.usdUah,
      rateEUR: currency === "EUR" ? r.eurUah : null,
      amountUAH: Math.round(amountUAH * 100) / 100,
      amountUSD: Math.round(amountUSD * 100) / 100,
      updatedAt: Date.now(),
    };
    let res;
    if (editingIncomeId) {
      res = await commit(updateDoc(doc(db, "income_logs", editingIncomeId), data));
      toast("Запис оновлено" + (res === "slow" ? OFFLINE_NOTE : ""));
    } else {
      data.createdAt = Date.now();
      res = await commit(addDoc(collection(db, "income_logs"), data));
      toast("Записано: " + source + " — " + fmtAmount(amount, currency) + (res === "slow" ? OFFLINE_NOTE : ""));
    }
    resetIncomeForm();
  } catch (e) {
    toastErr(e);
  } finally {
    btn.disabled = false;
    btn.textContent = editingIncomeId ? "Оновити запис" : "Записати";
  }
});

function editIncome(id) {
  const e = incomes.find((x) => x.id === id);
  if (!e) return;
  editingIncomeId = id;
  // У ранніх записів дня немає — підставляємо 1-ше число їхнього місяця
  $("incDate").value = e.date || (incomeMonth(e) + "-01");
  updateIncDateHint();
  $("incSource").value = e.source || "";
  $("incAmount").value = e.amount;
  $("incCurrency").value = e.currency || "UAH";
  $("incNote").value = e.note || "";
  $("incFormTitle").textContent = "Редагування доходу";
  $("incSave").textContent = "Оновити запис";
  $("incCancel").hidden = false;
  $("incFormTitle").scrollIntoView({ behavior: "smooth", block: "center" });
}

async function deleteIncome(id) {
  const e = incomes.find((x) => x.id === id);
  if (!e || !confirm("Видалити «" + e.source + " — " + fmtAmount(e.amount, e.currency) + "»" +
    (e.date ? " за " + fmtDate(e.date) : "") + "?")) return;
  try {
    const res = await commit(deleteDoc(doc(db, "income_logs", id)));
    if (editingIncomeId === id) resetIncomeForm();
    toast("Видалено" + (res === "slow" ? OFFLINE_NOTE : ""));
  } catch (err) { toastErr(err); }
}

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
  const closeBtn = $("fundCloseMenu");
  const overlay = $("fundMenuOverlay");

  if (trigger && menu && closeBtn && overlay) {
    const openMenu = () => {
      menu.classList.add("open");
      overlay.classList.add("active");
      trigger.classList.add("active");
      document.body.style.overflow = "hidden";
    };
    const closeMenu = () => {
      menu.classList.remove("open");
      overlay.classList.remove("active");
      trigger.classList.remove("active");
      document.body.style.overflow = "";
    };
    trigger.addEventListener("click", () => (menu.classList.contains("open") ? closeMenu() : openMenu()));
    closeBtn.addEventListener("click", closeMenu);
    overlay.addEventListener("click", closeMenu);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && menu.classList.contains("open")) closeMenu();
    });
  }
}

// ================= СТАРТ =================
setTab((() => { try { return localStorage.getItem("fundTab"); } catch (e) { return null; } })());
