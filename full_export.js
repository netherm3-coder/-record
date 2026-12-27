// ================================================================
//  full_export.js — «Вивантажити все» (Налаштування, лише власнику)
//  Один JSON-файл з усіма колекціями Firestore цього сайту — для перенесення
//  в додаток на телефоні. Читає лише з сервера: копія з кешу могла б бути неповною.
//
//  Формат файлу (version 1):
//    { format: "records-room-export", version, exportedAt, appVersion,
//      local: { ключ: рядок },                 налаштування з цього браузера
//      collections: { назва: { id: {…} } },
//      counts: { назва: n }, unavailable: [назва], complete: true }
//  Типи, яких немає в JSON: {"$ts": мс} — Timestamp, {"$num": "NaN"} — не число.
//  complete стоїть останнім: обірваний файл не прочитається як цілий.
// ================================================================
import {
  collection, query, orderBy, documentId, limit, startAfter,
  getDocsFromServer, waitForPendingWrites,
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";

const COLLECTIONS = [
  ["workouts", "Тренування"],
  ["goals", "Цілі"],
  ["stats", "Підсумки й рекорди на Головній"],
  ["weight", "Вага"],
  ["weight_private", "Приватні заміри"],
  ["photos", "Фото прогресу, посилання"],
  ["cans", "Банки"],
  ["can_photos", "Фото банок"],
  ["shooting_logs", "Стрільба"],
  ["shooting_specs", "Характеристики зброї та набоїв"],
  ["private_logs", "Архів"],
  ["private_settings", "Приватні налаштування"],
  ["income_logs", "Доходи"],
  ["fund_snapshots", "Стани капіталу"],
  ["fund_deposits", "Старі внески"],
  ["fund_settings", "Налаштування Фундаменту"],
  // Лишились від старих версій сайту. Правила їх можуть не відкривати — це не помилка.
  ["sleep_logs", "Старий трекер сну", true],
  ["secret", "Старий вміст Архіву", true],
];
// Одна картинка — до 650 КБ тексту, тому їх беремо малими порціями
const PAGE = { can_photos: 10 };
const PAGE_DEFAULT = 400;
const PAGE_TIMEOUT = 120000;

const LOCAL_KEYS = [
  "userHeight", "unlockedAch", "chartMetric", "pedestalHidden", "workoutTheme",
  "smLoc", "smLocHintOff", "cnSort", "cnExtraOpen", "fundIncPeriod", "fundIncSource", "fundIncCurrency",
];

class ExportError extends Error {}

function encode(v, path) {
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v : { $num: String(v) };
  if (Array.isArray(v)) return v.map((x, i) => encode(x, path + "[" + i + "]"));
  if (typeof v === "object") {
    if (typeof v.toMillis === "function") return { $ts: v.toMillis() };
    const proto = Object.getPrototypeOf(v);
    if (proto === Object.prototype || proto === null) {
      const out = {};
      for (const [k, x] of Object.entries(v)) out[k] = encode(x, path + "." + k);
      return out;
    }
  }
  // Краще зупинитись, ніж тихо загубити поле
  throw new ExportError("Невідомий тип даних у " + path);
}

function withTimeout(promise, ms, msg) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, reject) => { t = setTimeout(() => reject(new ExportError(msg)), ms); }),
  ]).finally(() => clearTimeout(t));
}

// Усі документи колекції за порядком id — без сортування за полями: запит із orderBy(поле)
// мовчки пропускає документи, у яких цього поля немає
async function readCollection(db, name, parts, onCount, alive) {
  const size = PAGE[name] || PAGE_DEFAULT;
  let last = null;
  let n = 0;
  for (;;) {
    const cons = [orderBy(documentId())];
    if (last) cons.push(startAfter(last));
    cons.push(limit(size));
    const snap = await withTimeout(
      getDocsFromServer(query(collection(db, name), ...cons)), PAGE_TIMEOUT, "Сервер не відповідає. Перевір мережу й спробуй ще раз.");
    if (!alive()) return n;
    for (const d of snap.docs) {
      parts.push((n ? ",\n" : "\n") + JSON.stringify(d.id) + ":" + JSON.stringify(encode(d.data(), name + "/" + d.id)));
      n++;
    }
    onCount(n);
    if (snap.docs.length < size) return n;
    last = snap.docs[snap.docs.length - 1];
  }
}

export async function buildExport(db, { appVersion = "", onStart = () => {}, onCount = () => {}, alive = () => true } = {}) {
  if (navigator.onLine === false) throw new ExportError("Немає мережі. Файл збирається лише з сервера.");
  // Записи, зроблені офлайн, ще можуть чекати відправки — без них файл був би неповним
  await withTimeout(waitForPendingWrites(db), 20000,
    "Є записи, які ще не відправлені в хмару. Зачекай, поки з'явиться мережа, і спробуй ще раз.");

  const local = {};
  for (const k of LOCAL_KEYS) {
    try { const v = localStorage.getItem(k); if (v !== null) local[k] = v; } catch (e) { /* noop */ }
  }
  const parts = [
    '{"format":"records-room-export","version":1,"exportedAt":' + Date.now() +
    ',"appVersion":' + JSON.stringify(appVersion) + ',"local":' + JSON.stringify(local) + ',"collections":{',
  ];
  const counts = {};
  const unavailable = [];
  let first = true;
  for (const [name, title, legacy] of COLLECTIONS) {
    if (!alive()) return null;
    onStart(name);
    const chunk = [];
    try {
      counts[name] = await readCollection(db, name, chunk, (n) => onCount(name, n), alive);
    } catch (e) {
      if (legacy && e && e.code === "permission-denied") {
        unavailable.push(name);
        onCount(name, null);
        continue;
      }
      if (e instanceof ExportError) throw e;
      console.error("full export:", name, e);
      if (e && e.code === "permission-denied") throw new ExportError("Немає доступу до розділу «" + title + "». Перевір правила Firestore для " + name + ".");
      if (e && e.code === "unavailable") throw new ExportError("Немає зв'язку з сервером. Спробуй ще раз.");
      throw new ExportError("Не вдалося прочитати розділ «" + title + "»: " + ((e && e.message) || e));
    }
    if (!alive()) return null;
    parts.push((first ? "\n" : ",\n") + JSON.stringify(name) + ":{", ...splitJoin(chunk), "}");
    first = false;
  }
  parts.push('},\n"counts":' + JSON.stringify(counts) + ',"unavailable":' + JSON.stringify(unavailable) + ',"complete":true}\n');
  return { blob: new Blob(parts, { type: "application/json" }), counts, unavailable };
}

// parts.push(...chunk) з тисячами елементів може переповнити стек — склеюємо по 200
function splitJoin(chunk) {
  const out = [];
  for (let i = 0; i < chunk.length; i += 200) out.push(new Blob(chunk.slice(i, i + 200)));
  return out;
}

const fmtSize = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1).replace(".", ",") + " МБ" : Math.max(1, Math.round(b / 1024)) + " КБ");
const pad = (n) => String(n).padStart(2, "0");
function fileName(d = new Date()) {
  return "kimnata-rekordiv-" + d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + ".json";
}

// ---- Панель ----
export function openFullExport({ db, appVersion = "" }) {
  const body = document.getElementById("entrySheetBody");
  const foot = document.getElementById("entrySheetFoot");
  const sheet = document.getElementById("entrySheet");
  if (!body || !foot || !window.openSheet) return;

  body.innerHTML =
    '<div class="fx" id="fx">' +
      '<p class="fx-info">Один файл з усіма записами сайту й фото банок. Фото прогресу — лише посилання на них. На сайті нічого не змінюється.</p>' +
      '<ul class="fx-list" id="fxList" hidden></ul>' +
      '<p class="fx-status" id="fxStatus" role="status"></p>' +
      '<p class="hint">Файл не зашифрований, у ньому доходи й Архів. Не заливай його на GitHub.</p>' +
    "</div>";
  const root = document.getElementById("fx");
  const list = document.getElementById("fxList");
  const status = document.getElementById("fxStatus");
  foot.hidden = false;
  foot.innerHTML = '<button type="button" class="btn btn-primary fx-btn" id="fxGo">Зібрати файл</button>';
  const go = document.getElementById("fxGo");

  // Панель закрили або в ній уже щось інше — зупиняємось
  const alive = () => root.isConnected && sheet.classList.contains("open");

  let ready = null;
  foot.onclick = async (e) => {
    if (!e.target.closest("#fxGo") || go.disabled) return;
    if (ready) { save(ready); return; }

    go.disabled = true;
    go.textContent = "Збираю…";
    status.textContent = "";
    status.classList.remove("fx-err");
    list.hidden = false;
    list.innerHTML = COLLECTIONS.map(([name, title]) =>
      '<li data-c="' + name + '"><span>' + title + '</span><span class="fx-n tnum"></span></li>').join("");
    const cell = (name) => list.querySelector('[data-c="' + name + '"] .fx-n');
    try {
      const res = await buildExport(db, {
        appVersion, alive,
        onStart: (name) => { cell(name).textContent = "…"; },
        onCount: (name, n) => { cell(name).textContent = n === null ? "немає доступу" : n; },
      });
      if (!res || !alive()) return;
      const total = Object.values(res.counts).reduce((s, n) => s + n, 0);
      status.textContent = "Готово, записів: " + total.toLocaleString("uk-UA") + ".";
      go.textContent = "Зберегти файл, " + fmtSize(res.blob.size);
      ready = res.blob;
    } catch (err) {
      if (!alive()) return;
      if (!(err instanceof ExportError)) console.error("full export:", err);
      status.classList.add("fx-err");
      status.textContent = err instanceof ExportError ? err.message : "Не вдалося зібрати файл: " + ((err && err.message) || err);
      go.textContent = "Спробувати ще раз";
    } finally {
      go.disabled = false;
    }
  };

  window.openSheet("entrySheet", "Вивантажити все");
}

function save(blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = fileName();
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  window.showToast?.("Файл передано в завантаження браузера");
}
