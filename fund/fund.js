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
  initializeFirestore, persistentLocalCache,
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import {
  getAuth, initializeAuth, onAuthStateChanged,
  browserLocalPersistence, indexedDBLocalPersistence, browserSessionPersistence,
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";

const app = initializeApp(firebaseConfig);
const db = initializeFirestore(app, { localCache: persistentLocalCache() });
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

async function fetchRates() {
  try {
    const d = await fetchJSON("https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?valcode=USD&json");
    if (d?.[0]?.rate) { rates.usdUah = d[0].rate; localStorage.setItem("fund_usdUah", rates.usdUah); }
  } catch (e) {}
  try {
    const d = await fetchJSON("https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?valcode=EUR&json");
    if (d?.[0]?.rate) { rates.eurUah = d[0].rate; localStorage.setItem("fund_eurUah", rates.eurUah); }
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
  const usd = await nbuRate("USD", ymd);
  const eur = currency === "EUR" ? await nbuRate("EUR", ymd) : null;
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

function setStatus(text) { $("status").textContent = text; }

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
  renderCapChart();
  renderIncomeChart();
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
  setStatus("Підключення...");
  renderRates();
  renderCapital();
  renderIncome();
  fetchRates();
  rateTimer = setInterval(fetchRates, 5 * 60 * 1000);

  unsubs.push(onSnapshot(query(collection(db, "fund_snapshots"), orderBy("date", "desc"), limit(400)), (snap) => {
    snapshots = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderCapital();
    setStatus("Хмара синхронізована");
  }, onListenError));

  unsubs.push(onSnapshot(doc(db, "fund_settings", "main"), (d) => {
    const r = d.exists() ? num(d.data().inflationRate) : DEFAULT_INFLATION;
    inflationRate = r >= 0 && r < 1 ? r : DEFAULT_INFLATION;
    renderCapital();
  }, onListenError));

  unsubs.push(onSnapshot(query(collection(db, "income_logs"), orderBy("month", "desc"), limit(2000)), (snap) => {
    incomes = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderIncome();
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
}

function onListenError(err) {
  console.error("Fund listener:", err);
  if (err && err.code === "permission-denied") {
    setStatus("Немає доступу — онови правила Firestore");
    if (!rulesWarned) {
      rulesWarned = true;
      const n = document.createElement("div");
      n.className = "card fund-rules-notice";
      n.innerHTML = "Firestore не пускає до даних фундаменту. Онови правила: рядки " +
        "<b>fund_snapshots</b>, <b>fund_settings</b>, <b>income_logs</b> — лише для адміна.";
      $("fundApp").prepend(n);
    }
  } else {
    setStatus("Помилка зв'язку з базою");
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
  if (tab === "income") renderIncomeChart(); else renderCapChart();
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

  const dEl = $("capDelta");
  if (snapshots.length >= 2) {
    const d = num(snapshots[0].totalUSD) - num(snapshots[1].totalUSD);
    dEl.textContent = fmtSigned(d, fmtUSD);
    dEl.className = "fund-cur-value " + (d >= 0 ? "fund-pnl-positive" : "fund-pnl-negative");
    dEl.title = "Від стану на " + fmtDate(snapshots[1].date);
  } else {
    dEl.textContent = "—";
    dEl.className = "fund-cur-value";
    dEl.title = "";
  }

  const remain = Math.max(target - totalUSD, 0);
  $("fundRemaining").innerHTML = "Залишилось: <b>$" + fmtInt(remain) + "</b> (~" + fmtInt(remain * rates.usdUah) + " ₴)";

  // Рахунки
  if (!s) {
    $("capAsOf").textContent = "Ще не записано. Натисни «Оновити стан» і впиши, що маєш.";
    $("capAccounts").innerHTML = "";
  } else {
    $("capAsOf").textContent = "Стан на " + fmtDate(s.date) + " (" + daysAgoText(s.date) + ") · суми в $ — за сьогоднішнім курсом";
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
        '<div class="fund-snap-date">' + fmtDate(s.date) + "</div>" +
        '<div class="fund-snap-sum">' + fmtUSD(num(s.totalUSD)) + " · " + fmtInt(s.totalUAH) + " ₴</div>" +
        '<div class="fund-snap-acc">' + (s.accounts || []).map((a) => esc(a.name)).join(", ") + "</div>" +
      "</div>" +
      '<button type="button" class="btn-del" data-del-snap="' + esc(s.id) + '" aria-label="Видалити запис">✖</button>' +
    "</div>"
  ).join("");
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

function renderCapChart() {
  const box = $("capChartBox");
  const enough = snapshots.length >= 2;
  box.hidden = !enough;
  $("capChartEmpty").hidden = enough;
  if (capChart) { capChart.destroy(); capChart = null; }
  if (!enough || $("tabCapital").hidden || !window.Chart) return;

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

function openEditor() {
  $("capRows").innerHTML = "";
  const s = snapshots[0];
  if (s && s.accounts && s.accounts.length) s.accounts.forEach((a) => addRow(a));
  else addRow();
  $("capDate").value = todayISO();
  updateDateHint();
  updateEditorTotal();
  $("capEditor").hidden = false;
  $("capEditBtn").hidden = true;
  $("capAccounts").hidden = true;
}
function closeEditor() {
  $("capEditor").hidden = true;
  $("capEditBtn").hidden = false;
  $("capAccounts").hidden = false;
}
$("capEditBtn").addEventListener("click", openEditor);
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

function groupByMonth() {
  const g = {};
  for (const e of incomes) {
    const mk = incomeMonth(e);
    if (!mk) continue;
    if (!g[mk]) g[mk] = { uah: 0, usd: 0, entries: [], bySource: {} };
    const m = g[mk];
    const uah = num(e.amountUAH), usd = num(e.amountUSD);
    m.uah += uah;
    m.usd += usd;
    m.entries.push(e);
    const src = (e.source || "Без джерела").trim();
    if (!m.bySource[src]) m.bySource[src] = { uah: 0, usd: 0 };
    m.bySource[src].uah += uah;
    m.bySource[src].usd += usd;
  }
  return g;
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

function renderIncome() {
  const groups = groupByMonth();
  renderTiles(groups);
  renderChips();
  renderMonths(groups);
  renderIncomeChart();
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

function renderTiles(groups) {
  const cur = monthKey();
  const prevK = shiftMonth(cur, -1);
  const c = groups[cur];
  const p = groups[prevK];

  let main = '<div class="fund-tile fund-tile-main">' +
    '<div class="fund-tile-label">' + MONTHS[Number(cur.slice(5)) - 1] + " · цей місяць</div>" +
    '<div class="fund-tile-value">' + fmtInt(c ? c.uah : 0) + " ₴</div>" +
    '<div class="fund-tile-sub">' + (c ? "≈ " + fmtUSD(c.usd) : "ще немає записів") + "</div>";
  if (c && p) main += '<div class="fund-tile-sub">' + deltaHTML(c.uah, p.uah, "₴") + " проти " + monthGen(prevK) + "</div>";
  else if (c) main += '<div class="fund-tile-sub">' + monthName(prevK) + " — без записів</div>";
  main += "</div>";

  const a3 = avgOver(groups, cur, 3);
  const a12 = avgOver(groups, cur, 12);
  const tile = (label, value, sub) => '<div class="fund-tile"><div class="fund-tile-label">' + label +
    '</div><div class="fund-tile-value">' + value + '</div><div class="fund-tile-sub">' + sub + "</div></div>";
  const avgSub = (a, n) => a ? "≈ " + fmtUSD(a.usd) + (a.count < n ? " · з " + a.count + " міс." : "") : "без поточного місяця";

  let best = null;
  for (const [k, g] of Object.entries(groups)) if (!best || g.uah > best.uah) best = { k, ...g };
  const year = cur.slice(0, 4);
  const yearKeys = Object.keys(groups).filter((k) => k.startsWith(year));
  const yUah = yearKeys.reduce((t, k) => t + groups[k].uah, 0);
  const yUsd = yearKeys.reduce((t, k) => t + groups[k].usd, 0);

  $("incTiles").innerHTML = main +
    tile("Середнє, 3 міс.", a3 ? fmtInt(a3.uah) + " ₴" : "—", avgSub(a3, 3)) +
    tile("Середнє, 12 міс.", a12 ? fmtInt(a12.uah) + " ₴" : "—", avgSub(a12, 12)) +
    tile("Найкращий місяць", best ? fmtInt(best.uah) + " ₴" : "—", best ? monthName(best.k) : "ще немає") +
    tile("За " + year + " рік", fmtInt(yUah) + " ₴", yearKeys.length ? "≈ " + fmtUSD(yUsd) + " · " + yearKeys.length + " міс." : "ще немає");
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

function renderMonths(groups) {
  const keys = Object.keys(groups).sort().reverse();
  $("incEmpty").hidden = keys.length > 0;
  $("incMonths").innerHTML = keys.map((k, idx) => {
    const g = groups[k];
    const prevK = shiftMonth(k, -1);
    const p = groups[prevK];
    const sub = "≈ " + fmtUSD(g.usd) + (p ? " · " + deltaHTML(g.uah, p.uah, "₴") + " проти " + monthGen(prevK) : "");

    // Джерела цього місяця + ті, що були минулого, а цього — ні
    const names = Object.keys(g.bySource).sort((a, b) => g.bySource[b].uah - g.bySource[a].uah);
    if (p) Object.keys(p.bySource).forEach((n) => { if (!g.bySource[n]) names.push(n); });
    const srcRows = names.map((n) => {
      const curV = g.bySource[n] ? g.bySource[n].uah : 0;
      const prevV = p && p.bySource[n] ? p.bySource[n].uah : 0;
      let d = "";
      if (p) {
        if (prevV === 0) d = '<span class="fund-delta new">нове</span>';
        else if (curV === 0 && k === monthKey()) d = '<span class="fund-delta pending">ще немає</span>';
        else d = deltaHTML(curV, prevV, "");
      }
      return '<div class="fund-src' + (curV === 0 ? " gone" : "") + '"><span class="fund-src-name">' + esc(n) +
        '</span><span class="fund-src-val">' + fmtInt(curV) + " ₴</span>" + d + "</div>";
    }).join("");

    const entries = g.entries.slice().sort((a, b) => (incomeSortKey(a) < incomeSortKey(b) ? 1 : -1)).map((e) =>
      '<div class="fund-entry">' +
        '<div class="fund-entry-main"><span class="fund-entry-src">' +
          (e.date ? '<span class="fund-entry-day">' + esc(fmtDate(e.date).slice(0, 5)) + "</span>" : "") +
          esc(e.source) + "</span>" +
          '<span class="fund-entry-amt">' + fmtAmount(e.amount, e.currency) +
          (e.currency !== "UAH" ? ' <span class="fund-entry-conv">≈ ' + fmtInt(e.amountUAH) + " ₴</span>" : "") + "</span></div>" +
        (e.note ? '<div class="fund-entry-note">' + esc(e.note) + "</div>" : "") +
        '<div class="fund-entry-actions">' +
          '<button type="button" class="btn-edit" data-edit-inc="' + esc(e.id) + '">✎ Редаг.</button>' +
          '<button type="button" class="btn-del" data-del-inc="' + esc(e.id) + '">✖</button>' +
        "</div>" +
      "</div>"
    ).join("");

    return '<details class="card fund-month"' + (idx === 0 ? " open" : "") + ">" +
      '<summary><span class="fund-month-name">' + monthName(k) + '</span><span class="fund-month-total">' + fmtInt(g.uah) + " ₴</span></summary>" +
      '<div class="fund-month-sub">' + sub + "</div>" +
      '<div class="fund-srcs">' + srcRows + "</div>" +
      '<div class="fund-entries-title">Записи (' + g.entries.length + ")</div>" +
      '<div class="fund-entries">' + entries + "</div>" +
    "</details>";
  }).join("");

  $("incMonths").querySelectorAll("[data-edit-inc]").forEach((b) => b.addEventListener("click", () => editIncome(b.dataset.editInc)));
  $("incMonths").querySelectorAll("[data-del-inc]").forEach((b) => b.addEventListener("click", () => deleteIncome(b.dataset.delInc)));
}

function renderIncomeChart() {
  const groups = groupByMonth();
  const all = Object.keys(groups).sort();
  const cur = monthKey();
  const box = $("incChartBox");
  const has = all.length > 0;
  box.hidden = !has;
  $("incChartEmpty").hidden = has;
  if (incomeChart) { incomeChart.destroy(); incomeChart = null; }
  if (!has || $("tabIncome").hidden || !window.Chart) return;

  // Останні 12 місяців до поточного, від першого місяця із записами
  const end = all[all.length - 1] > cur ? all[all.length - 1] : cur;
  const months = [];
  for (let i = 11; i >= 0; i--) months.push(shiftMonth(end, -i));
  while (months.length > 1 && !groups[months[0]]) months.shift();

  const field = chartCur === "USD" ? "usd" : "uah";
  const totals = {};
  months.forEach((k) => { const g = groups[k]; if (g) for (const [s, v] of Object.entries(g.bySource)) totals[s] = (totals[s] || 0) + v[field]; });
  const ranked = Object.keys(totals).sort((a, b) => totals[b] - totals[a]);
  const main = ranked.length > 8 ? ranked.slice(0, 7) : ranked;
  const rest = ranked.length > 8 ? ranked.slice(7) : [];

  const theme = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
  const surface = cssVar("--bg-color", theme === "light" ? "#f1f5f9" : "#0f172a");
  const datasets = main.map((s, i) => ({
    label: s,
    data: months.map((k) => (groups[k] && groups[k].bySource[s] ? Math.round(groups[k].bySource[s][field] * 100) / 100 : 0)),
    backgroundColor: SERIES[theme][i],
  }));
  if (rest.length) {
    datasets.push({
      label: "Інше",
      data: months.map((k) => rest.reduce((t, s) => t + (groups[k] && groups[k].bySource[s] ? groups[k].bySource[s][field] : 0), 0)),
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
      const di = ctx.datasetIndex, i = ctx.dataIndex, all = ctx.chart.data.datasets;
      for (let k = all.length - 1; k > di; k--) if ((all[k].data[i] || 0) > 0 && ctx.chart.isDatasetVisible(k)) return 0;
      return { topLeft: 4, topRight: 4, bottomLeft: 0, bottomRight: 0 };
    };
  });

  const unit = chartCur === "USD" ? "$" : "₴";
  const fmtV = (v) => (chartCur === "USD" ? "$" + fmtInt(v) : fmtInt(v) + " ₴");
  const text = cssVar("--text-muted", "#94a3b8");
  const grid = cssVar("--border", "rgba(255,255,255,0.1)");
  const multiYear = months[0].slice(0, 4) !== months[months.length - 1].slice(0, 4);

  incomeChart = new Chart($("incChart"), {
    type: "bar",
    data: { labels: months.map((k) => monthShort(k, multiYear)), datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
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
            title: (items) => monthName(months[items[0].dataIndex]),
            label: (c) => c.dataset.label + ": " + fmtV(c.parsed.y),
            footer: (items) => "Разом: " + fmtV(items.reduce((t, it) => t + it.parsed.y, 0)),
          },
        },
      },
      scales: {
        x: { stacked: true, ticks: { color: text, font: { family: "Nunito" } }, grid: { display: false } },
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
  renderIncomeChart();
}));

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

$("incSave").addEventListener("click", async () => {
  const date = $("incDate").value;
  const source = $("incSource").value.trim();
  const amount = parseFloat(String($("incAmount").value).replace(",", "."));
  const currency = $("incCurrency").value;
  const note = $("incNote").value.trim();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { toast("Вкажи дату", true); return; }
  const month = date.slice(0, 7);
  if (!source) { toast("Вкажи джерело", true); $("incSource").focus(); return; }
  if (!Number.isFinite(amount) || amount <= 0) { toast("Вкажи суму", true); $("incAmount").focus(); return; }
  if (date > todayISO() && !confirm(fmtDate(date) + " ще не настало. Все одно записати?")) return;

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
  if (!e || !confirm("Видалити «" + e.source + " — " + fmtAmount(e.amount, e.currency) + "»?")) return;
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
