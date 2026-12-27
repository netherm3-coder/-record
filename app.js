import { firebaseConfig } from "./firebase-config.js";
// Через простір імен: старий firebase-config.js без ADMIN_UID не ламає застосунок
import * as _cfg from "./firebase-config.js";
import { getThemeMode, setThemeMode } from "./theme.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import {
  getFirestore,
  collection,
  addDoc,
  onSnapshot,
  query,
  orderBy,
  deleteDoc,
  doc,
  initializeFirestore,
  persistentLocalCache,
  setDoc,
  getDoc,
  updateDoc,
  increment,
  limit,
  getDocs,
  writeBatch,
  deleteField,
  where,
  getDocsFromServer,
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import {
  getAuth,
  initializeAuth,
  signInWithEmailAndPassword,
  onAuthStateChanged,
  signOut,
  browserLocalPersistence,
  indexedDBLocalPersistence,
  browserSessionPersistence,
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";

// === ПЕРЕМИКАННЯ ВКЛАДОК ===
// Одна функція і для нижньої панелі, і для бічного меню: частина вкладок
// (досягнення, фото) відкривається лише з меню, і кнопки в панелі в них немає.
window.openTab = (tabId) => {
  const tab = document.getElementById(tabId);
  if (!tab) return;

  window.closeAddMenu?.();
  document.querySelectorAll(".tab-content").forEach((t) => t.classList.remove("active"));
  tab.classList.add("active");

  // Підсвічуємо кнопку панелі, якщо вона в цієї вкладки є
  document.querySelectorAll(".nav-btn").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-tab") === tabId);
  });

  window.scrollTo(0, 0);

  if (tabId === "tab-settings") _showAppVersion();

  // Досягнення рахуються з усієї історії — вантажимо її при відкритті вкладки
  if (tabId === "tab-achievements" && window.renderAchievementsTab) {
    listenToAllWorkouts();
    window.renderAchievementsTab();
  }
};

document.querySelectorAll(".nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const tabId = btn.getAttribute("data-tab");
    if (tabId) window.openTab(tabId);
  });
});

document.querySelectorAll("[data-open-tab]").forEach((btn) => {
  btn.addEventListener("click", () => window.openTab(btn.getAttribute("data-open-tab")));
});

const app = initializeApp(firebaseConfig);

// Вмикаємо офлайн-пам'ять для бази даних (з fallback для інкогніто)
let db;
try {
  db = initializeFirestore(app, { localCache: persistentLocalCache() });
} catch (e) {
  // Інкогніто або заблокований IndexedDB — використовуємо пам'ять
  db = initializeFirestore(app, {});
}

// Сесія входу — у localStorage на ВСІХ сторінках (так само в банках, стрільбі,
// фонді, відвідувачах). Раніше головна тримала її в localStorage, а модулі
// переносили в IndexedDB — і коли браузер чистив IndexedDB, вхід зникав.
// Сесію, що лежить в IndexedDB, Firebase сам перенесе в localStorage.
let auth;
try {
  auth = initializeAuth(app, {
    persistence: [browserLocalPersistence, indexedDBLocalPersistence, browserSessionPersistence],
  });
} catch (e) {
  auth = getAuth(app);
}
const colRef = collection(db, "workouts");

let isAdmin = false; // Глобальна змінна для перевірки власника

// === ТЕМА ===
// Спільна для всіх сторінок (theme.js): темна, світла або як у телефоні; вибір — у Налаштуваннях.
// Кольори графіків беруться з теми при побудові — перебудовуємо, коли тема змінилась
window.addEventListener("themechange", () => {
  if (weightChartInstance) {
    weightChartInstance.destroy();
    weightChartInstance = null;
    updateWeightChart();
  }
  if (myChartInstance) window.renderUI?.();
});

// === РЯДОК СТАНУ ===
// Текст і кольорова крапка, як у Фундаменті: ok — зелена, warn — помаранчева,
// err — червона, без стану — сіра (дія триває).
const _statusEl = document.getElementById("status");
let _statusTimer = 0;   // поки показується результат дії
let _statusBusy = false; // поки дія триває («Збереження…»)
function setStatus(text, kind = "") {
  if (!_statusEl) return;
  clearTimeout(_statusTimer);
  _statusTimer = 0;
  // Без стану (сіра крапка) — дія ще триває
  _statusBusy = !kind;
  _statusEl.textContent = text;
  _statusEl.className = "status" + (kind ? " status-" + kind : "");
}
// Звичайний стан: хмара доступна або телефон без мережі
function setStatusIdle() {
  if (navigator.onLine === false) setStatus("Офлайн — синхронізується, коли буде мережа", "warn");
  else setStatus("Хмара синхронізована", "ok");
}
// Нові дані з бази: звичайний стан, але не перебиваючи дію чи її результат
function statusFromSnapshot() {
  if (!_statusTimer && !_statusBusy) setStatusIdle();
}
// Повідомлення на кілька секунд, потім звичайний стан
function flashStatus(text, kind = "ok", ms = 3000) {
  setStatus(text, kind);
  _statusTimer = setTimeout(setStatusIdle, ms);
}
window.addEventListener("online", setStatusIdle);
window.addEventListener("offline", setStatusIdle);

document.getElementById("workoutDate").valueAsDate = new Date();

// === СИСТЕМА АВТОРИЗАЦІЇ ===

// === НАЛАШТУВАННЯ: вхід, тема, рекорди на Головній, експорт, оновлення ===
{
  const loginSection = document.getElementById("loginSection");
  document.getElementById("setLoginRow")?.addEventListener("click", async () => {
    // Збережений у браузері вхід — одним дотиком, без введення пароля
    if (await _loginWithSavedCredential("optional")) return;
    loginSection.style.display = "block";
    setTimeout(() => {
      loginSection.scrollIntoView({ behavior: "smooth", block: "center" });
      document.getElementById("loginEmail")?.focus();
    }, 100);
  });

  // Тема: темна, світла або як у телефоні — для всіх сторінок
  const themeSeg = document.getElementById("setTheme");
  const syncThemeSeg = () => {
    const mode = getThemeMode();
    themeSeg?.querySelectorAll("[data-theme-mode]").forEach((b) => {
      const on = b.dataset.themeMode === mode;
      b.classList.toggle("active", on);
      b.setAttribute("aria-checked", on ? "true" : "false");
    });
  };
  themeSeg?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-theme-mode]");
    if (!b) return;
    setThemeMode(b.dataset.themeMode);
    syncThemeSeg();
  });
  window.addEventListener("storage", (e) => { if (e.key === "workoutTheme") syncThemeSeg(); });
  syncThemeSeg();

  document.getElementById("setPedestalRow")?.addEventListener("click", () => window.openPedestalSettings?.());

  // Дати відліку: прозоре поле дати лежить на всьому рядку — на телефоні вибір дати відкривається сам,
  // з мишею — відкриваємо явно. Зберігаємо одразу після вибору.
  ["setTrainingSince", "setSoberAlcohol", "setSoberSmoking"].forEach((id) => {
    const input = document.getElementById(id);
    if (!input) return;
    input.addEventListener("click", () => {
      if (window.matchMedia && window.matchMedia("(pointer: fine)").matches) {
        try { input.showPicker(); } catch (e) { /* уже відкрито або браузер не вміє */ }
      }
    });
    input.addEventListener("change", () => _saveProfileDate(input));
  });
  document.getElementById("setSoberPublic")?.addEventListener("change", (e) => _saveSoberPublic(e.target.checked));
  document.getElementById("setExportRow")?.addEventListener("click", () => window.showExportModal?.());
  // Усі дані сайту одним файлом (грудень 2026: перенесення в додаток) — модуль вантажимо лише за потреби
  document.getElementById("setFullExportRow")?.addEventListener("click", async () => {
    if (!isAdmin) return;
    try {
      const [m, appVersion] = await Promise.all([import("./full_export.js"), _appVersionName()]);
      m.openFullExport({ db, appVersion });
    } catch (e) {
      console.error("full_export:", e);
      showToast("Не вдалося відкрити вивантаження — перевір мережу", "err");
    }
  });
  document.getElementById("setUpdateRow")?.addEventListener("click", _updateApp);
}

// Хто увійшов — у картці «Акаунт» Налаштувань. UID іншого акаунта — щоб одразу побачити,
// якщо в firebase-config.js вписано не той; помічнику — що йому відкрито.
function _renderAccount(user, owner, helper) {
  const role = document.getElementById("setRole");
  if (!role) return;
  const email = document.getElementById("setEmail");
  const note = document.getElementById("setNote");
  role.textContent = !user ? "Гість" : owner ? "Власник" : helper ? "Помічник" : "Інший акаунт";
  email.textContent = !user ? "Лише перегляд" : user.email || "Без email";
  note.hidden = !user || owner;
  if (user && helper) note.textContent = "Відкриті лише Банки, решта — перегляд";
  else if (user && !owner) note.innerHTML = 'Лише перегляд. UID: <span class="selectable" id="setUid"></span>';
  const uidEl = document.getElementById("setUid");
  if (uidEl) uidEl.textContent = user && !owner && !helper ? user.uid : "";
  document.getElementById("setLoginRow").hidden = !!user;
  document.getElementById("setLogoutRow").hidden = !user;
  if (user) document.getElementById("loginSection").style.display = "none";
  const home = document.getElementById("setHomeCard");
  if (home) home.hidden = !owner;
  const ped = document.getElementById("setPedestalRow");
  if (ped) ped.hidden = !owner;
  const full = document.getElementById("setFullExportRow");
  if (full) full.hidden = !owner;
}

// Версія — назва кешу в sw.js (records-room-vN), її підвищують з кожним оновленням сайту
async function _appVersionName() {
  try {
    const sw = navigator.serviceWorker && navigator.serviceWorker.controller;
    if (sw) {
      const name = await new Promise((resolve) => {
        const ch = new MessageChannel();
        const t = setTimeout(() => resolve(""), 1200);
        ch.port1.onmessage = (e) => { clearTimeout(t); resolve(String(e.data || "")); };
        sw.postMessage({ type: "VERSION" }, [ch.port2]);
      });
      if (name) return name;
    }
    if (window.caches) {
      const keys = await caches.keys();
      return keys.find((k) => /^records-room-v\d+$/.test(k)) || "";
    }
  } catch (e) { /* noop */ }
  return "";
}
async function _showAppVersion() {
  const el = document.getElementById("setVersion");
  if (!el || document.getElementById("setUpdateRow")?.disabled) return;
  const m = /v(\d+)$/.exec(await _appVersionName());
  el.textContent = m ? "Версія " + m[1] : "Версія невідома";
}

// «Оновити додаток»: свіжі копії сторінок, скриптів і стилів повз кеш браузера,
// чистий кеш офлайн-режиму, перезавантаження. Кеш GitHub Pages (до 10 хв після заливки) не обійти.
async function _updateApp() {
  const row = document.getElementById("setUpdateRow");
  const el = document.getElementById("setVersion");
  if (!row || row.disabled) return;
  if (navigator.onLine === false) {
    showToast("Немає мережі — оновити не вийде", "err");
    return;
  }
  row.disabled = true;
  if (el) el.textContent = "Оновлення…";
  try {
    const reg = navigator.serviceWorker ? await navigator.serviceWorker.getRegistration() : null;
    if (reg) await reg.update().catch(() => {});
    if (window.caches) {
      const keys = await caches.keys();
      const urls = new Set([location.href.split("#")[0]]);
      for (const k of keys) {
        const cache = await caches.open(k);
        for (const req of await cache.keys()) {
          const u = new URL(req.url);
          if (u.origin === location.origin && (/\.(html|js|css|json)$/.test(u.pathname) || u.pathname.endsWith("/"))) urls.add(u.href);
        }
      }
      await Promise.all([...urls].map((u) => fetch(u, { cache: "reload" }).catch(() => null)));
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch (e) {
    console.warn("Оновлення:", e);
  }
  location.reload();
}

// Власник — акаунт з ADMIN_UID (firebase-config.js). Порожній ADMIN_UID — як раніше:
// будь-який акаунт, що увійшов. В одному проєкті Firebase реєструються й акаунти
// WorkoutTitan, тож «увійшов» ≠ «власник»: інший акаунт бачить сайт як гість.
const _ADMIN_UID = String(_cfg.ADMIN_UID || "");
const _isOwner = (u) => !!u && (!_ADMIN_UID || u.uid === _ADMIN_UID);
// Помічники — CANS_EDITORS { UID: "Ім'я" } у firebase-config.js: їм відкрито лише Банки,
// решту сайту вони бачать як гість. Захищають дані правила Firestore, а не цей список.
const _CANS_EDITORS = (() => {
  const e = _cfg.CANS_EDITORS;
  if (Array.isArray(e)) return Object.fromEntries(e.map((uid) => [String(uid), ""]));
  return e && typeof e === "object" ? e : {};
})();
const _isCansEditor = (u) => !!u && !!_ADMIN_UID && !_isOwner(u) && Object.prototype.hasOwnProperty.call(_CANS_EDITORS, u.uid);

onAuthStateChanged(auth, (user) => {
  const drawerPhotos = document.getElementById("drawerPhotos");
  const weightPanel = document.getElementById("weightAdminPanel");
  const adminSecretBtn = document.getElementById("adminSecretBtn");
  const owner = _isOwner(user);
  const cansEditor = _isCansEditor(user);
  window.__isAdmin = owner; // для досягнень: гостям приватні категорії не показуємо

  // Сесія зникла, а на цьому телефоні входив адмін — входимо зі збереженого в браузері
  if (!user) _trySilentLogin();

  _renderAccount(user, owner, cansEditor);

  if (owner) {
    isAdmin = true;
    // Просимо браузер не стирати дані сайту при нестачі місця на телефоні:
    // разом із ними зникає й сесія входу, і доводиться знову вводити пароль
    try {
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persisted().then((p) => (p ? true : navigator.storage.persist())).catch(() => {});
      }
    } catch (e) { /* noop */ }
    document.getElementById("adminPanel").style.display = "block";
    if (weightPanel) weightPanel.style.display = "block";
    if (drawerPhotos) drawerPhotos.style.display = "flex";
    window.setAddAvailable?.(true);

  if (adminSecretBtn) adminSecretBtn.style.display = "flex";
  const adminVisitorsBtn = document.getElementById("adminVisitorsBtn");
  if (adminVisitorsBtn) adminVisitorsBtn.style.display = "flex";
  const shootingBtnShow = document.getElementById("shootingBtn");
  if (shootingBtnShow) shootingBtnShow.style.display = "flex";
  // Фундамент — лише власнику (решта бачить «404», як в інших приватних модулях)
  const fundBtnShow = document.getElementById("fundBtn");
  if (fundBtnShow) fundBtnShow.style.display = "flex";
  const cansBtnShow = document.getElementById("cansBtn");
  if (cansBtnShow) cansBtnShow.style.display = "flex";
  const vybirkoviBtnShow = document.getElementById("vybirkoviBtn");
  if (vybirkoviBtnShow) vybirkoviBtnShow.style.display = "flex";
  } else {
    isAdmin = false;
    localStorage.removeItem("isAdmin"); // старий прапор Архіву — прибираємо
    document.getElementById("adminPanel").style.display = "none";
    if (weightPanel) weightPanel.style.display = "none";

  if (adminSecretBtn) adminSecretBtn.style.display = "none";
  const adminVisitorsBtnHide = document.getElementById("adminVisitorsBtn");
  if (adminVisitorsBtnHide) adminVisitorsBtnHide.style.display = "none";
  const shootingBtnHide = document.getElementById("shootingBtn");
  if (shootingBtnHide) shootingBtnHide.style.display = "none";
  const fundBtnHide = document.getElementById("fundBtn");
  if (fundBtnHide) fundBtnHide.style.display = "none";
  const cansBtnHide = document.getElementById("cansBtn");
  if (cansBtnHide) cansBtnHide.style.display = cansEditor ? "flex" : "none";
  const vybirkoviBtnHide = document.getElementById("vybirkoviBtn");
  if (vybirkoviBtnHide) vybirkoviBtnHide.style.display = "none";

    // ХОВАЄМО ФОТО (у панелі й у меню) ТА ВИКИДАЄМО З ВКЛАДКИ, ЯКЩО ГІСТЬ
    if (drawerPhotos) drawerPhotos.style.display = "none";
    window.setAddAvailable?.(false);
    if (document.getElementById("tab-photos").classList.contains("active")) {
      window.openTab("tab-dashboard");
    }
  }

  renderUI();
  listenToWorkouts();
  listenToMeta();
  // Досягнення рахуються з УСІЄЇ історії (журнал вантажить лише 50 останніх).
  // Власнику — одразу (щоб «Розблоковано!» було чесним), гостям — коли відкриють вкладку.
  if (owner) listenToAllWorkouts();
  if (window.renderAchievementsTab && document.getElementById("tab-achievements")?.classList.contains("active")) {
    window.renderAchievementsTab();
  }
  if (window.listenToWeight) window.listenToWeight();
  if (window.listenToPrivateWeight) window.listenToPrivateWeight();
  if (window.listenToPhotos) window.listenToPhotos();
  if (window.renderPhotos) window.renderPhotos();
  if (typeof renderBodyMap === "function") renderBodyMap();
  // Дати відліку: власнику — ще й приватні (тверезість, навіть схована від гостей)
  _listenProfilePrivate(owner);
  _onProfileChange();
  _syncDrawerGroups();
});

// Група меню, у якій для цього акаунта не лишилось жодного пункту (у гостя — усі приватні модулі),
// ховається цілком — інакше лишалась би зайва лінія-роздільник
function _syncDrawerGroups() {
  document.querySelectorAll("#sideMenu .drawer-group").forEach((g) => {
    g.hidden = ![...g.children].some((el) => el.style.display !== "none" && !el.hidden);
  });
}
{
  const adminSecretBtnEl = document.getElementById("adminSecretBtn");
  if (adminSecretBtnEl) {
    adminSecretBtnEl.addEventListener("click", () => {
      import("./secret_module/secret.js")
        .then((m) => m.openSecretModule())
        .catch(() => {});
    });
  }
}

// === ВХІД БЕЗ ВВЕДЕННЯ ПАРОЛЯ ===
// Пароль зберігає менеджер паролів браузера (зашифровано), а не сайт.
// Якщо сесія Firebase колись зникне, на цьому телефоні застосунок увійде
// сам («тихий» вхід), а кнопка «Увійти» покаже збережений акаунт —
// один дотик замість email і пароля.
const AUTO_LOGIN_KEY = "adminAutoLogin";
const _credApi = () =>
  typeof window.PasswordCredential === "function" && navigator.credentials && navigator.credentials.get;

async function _rememberLogin(email, pass) {
  try { localStorage.setItem(AUTO_LOGIN_KEY, "1"); } catch (e) { /* noop */ }
  if (!_credApi()) return;
  try {
    await navigator.credentials.store(new window.PasswordCredential({ id: email, password: pass, name: "Кімната Рекордів — адмін" }));
  } catch (e) { /* браузер відмовився — лишається автозаповнення форми */ }
}

// mediation: "silent" — без жодного вікна; "optional" — вибір збереженого акаунта
async function _loginWithSavedCredential(mediation) {
  if (!_credApi() || auth.currentUser) return false;
  try {
    const cred = await navigator.credentials.get({ password: true, mediation });
    if (!cred || !cred.id || !cred.password || auth.currentUser) return false;
    await signInWithEmailAndPassword(auth, cred.id, cred.password);
    try { localStorage.setItem(AUTO_LOGIN_KEY, "1"); } catch (e) { /* noop */ }
    return true;
  } catch (e) {
    console.warn("Вхід зі збереженого акаунта не вдався:", e && (e.code || e.message));
    return false;
  }
}

let _silentLoginTried = false;
function _trySilentLogin() {
  if (_silentLoginTried) return;
  _silentLoginTried = true;
  let allowed = false;
  try { allowed = localStorage.getItem(AUTO_LOGIN_KEY) === "1"; } catch (e) { /* noop */ }
  if (allowed) _loginWithSavedCredential("silent");
}

// Кнопка Увійти (форма — щоб менеджер паролів запропонував зберегти й підставляв)
document.getElementById("loginSection").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const email = document.getElementById("loginEmail").value.trim();
  const pass = document.getElementById("loginPass").value;
  const loginBtn = document.getElementById("loginBtn");
  const errorMsg = document.getElementById("loginError");
  if (loginBtn.disabled) return;
  loginBtn.disabled = true;

  loginBtn.innerText = "Завантаження...";
  errorMsg.innerText = "";

  try {
    await signInWithEmailAndPassword(auth, email, pass);
    _rememberLogin(email, pass);
  } catch (error) {
    console.error("Помилка авторизації Firebase:", error.code, error.message);

    let userMessage = "Невірний логін або пароль!";

    if (error.code === "auth/network-request-failed") {
      userMessage = "Відсутнє з'єднання з інтернетом. Перевірте мережу.";
    } else if (error.code === "auth/too-many-requests") {
      userMessage =
        "Забагато спроб входу. Ваш акаунт тимчасово заблоковано, спробуйте пізніше.";
    } else if (error.code === "auth/invalid-email") {
      userMessage = "Введено некоректний формат email.";
    }

    errorMsg.innerText = userMessage;
  } finally {
    loginBtn.innerText = "Увійти";
    loginBtn.disabled = false;
  }
});

// === Прибирання старого автологіну ===
// Раніше пароль лежав у localStorage (base64 = відкритий текст) і його міг
// прочитати будь-який скрипт на сторінці. Сесію й так тримає Firebase.
try {
  localStorage.removeItem("adminPass");
  localStorage.removeItem("adminEmail");
} catch (e) { /* noop */ }

// === Вийти (Налаштування → Акаунт) ===
const logoutBtn = document.getElementById("setLogoutRow");
if (logoutBtn) {
  logoutBtn.addEventListener("click", async () => {
    try {
      localStorage.removeItem("adminEmail");
      localStorage.removeItem("adminPass");
      localStorage.removeItem("isAdmin"); // Знімаємо прапор секретного модуля
      // Вийшов сам — не входимо назад автоматично
      localStorage.removeItem(AUTO_LOGIN_KEY);
      try { if (navigator.credentials && navigator.credentials.preventSilentAccess) await navigator.credentials.preventSilentAccess(); } catch (e) { /* noop */ }
      await signOut(auth);
      location.reload();
    } catch (error) {
      console.error("Помилка при виході:", error);
    }
  });
}
// === СЛОВНИК ВПРАВ (Єдине джерело правди) ===
const EX = {
  PULLUPS: "Підтягування",
  PUSHUPS: "Відтискання",
  DIPS: "Бруси",
  RUN: "Біг",
  SPRINT: "Спринт",
  SHUTTLE: "Човниковий біг",
  CUSTOM: "custom",
};

let allWorkouts = [];
let myChartInstance = null;
let allGoals = {};
let pedestalData = {};

// === КЕШУВАННЯ DOM-ЕЛЕМЕНТІВ (Для продуктивності) ===
const DOM = {
  workoutDate: document.getElementById("workoutDate"),
  workoutCount: document.getElementById("workoutCount"),
  addWeight: document.getElementById("addWeight"),
  exMin: document.getElementById("exMin"),
  exSec: document.getElementById("exSec"),
  runDistance: document.getElementById("runDistance"),
  runMin: document.getElementById("runMin"),
  runSec: document.getElementById("runSec"),
  sprintDistance: document.getElementById("sprintDistance"),
  sprintSec: document.getElementById("sprintSec"),
  shuttleScheme: document.getElementById("shuttleScheme"),
  shuttleMin: document.getElementById("shuttleMin"),
  shuttleSecVal: document.getElementById("shuttleSecVal"),
  shuttleMs: document.getElementById("shuttleMs"),
  customEx: document.getElementById("customEx"),
  customResultStr: document.getElementById("customResultStr"),
  customMin: document.getElementById("customMin"),
  customSec: document.getElementById("customSec"),
  workoutNote: document.getElementById("workoutNote"),
  workoutVideoUrl: document.getElementById("workoutVideoUrl"),
  saveBtn: document.getElementById("saveBtn"),
  cancelEditBtn: document.getElementById("cancelEditBtn"),
  oneRmContainer: document.getElementById("oneRmContainer"),
};

// Тепер статистика бере ключі зі словника
let globalStats = {
  [EX.PULLUPS]: 0,
  [EX.PUSHUPS]: 0,
  [EX.DIPS]: 0,
  [EX.RUN]: 0,
  otherSets: 0,
};

// === ЧОВНИКОВИЙ БІГ: ініціалізація UI ===
let _shuttleUIInit = false;
function _initShuttleUI() {
  if (_shuttleUIInit) return;
  _shuttleUIInit = true;

  ["shuttleMin", "shuttleSecVal", "shuttleMs", "shuttleScheme"].forEach(id => {
    document.getElementById(id)?.addEventListener("input", _updateShuttlePreview);
  });

  // Схема: пробіл (або x / х / *) одразу після числа → «×».
  // «6 100м» → «6×100м» — на телефоні не треба шукати символ.
  // Якщо після «×» іде літера («10 м»), це був звичайний пробіл перед одиницею.
  const schemeEl = document.getElementById("shuttleScheme");
  schemeEl?.addEventListener("input", () => {
    const v = schemeEl.value;
    const fixed = v
      .replace(/(\d)[ xхXХ*]/g, "$1×")
      .replace(/\s*×[\s×]*/g, "×")        // «6 × 100», «6××» → «6×»
      .replace(/×(?=[^\d×])/g, " ");      // «10×м» → «10 м»
    if (fixed === v) return;
    const pos = Math.max(0, (schemeEl.selectionStart ?? v.length) - (v.length - fixed.length));
    schemeEl.value = fixed;
    try { schemeEl.setSelectionRange(pos, pos); } catch (e) {}
    _updateShuttlePreview();
  });

  // Автоперехід між полями + обмеження значень
  const secEl = document.getElementById("shuttleSecVal");
  const msEl  = document.getElementById("shuttleMs");
  const minEl = document.getElementById("shuttleMin");

  secEl?.addEventListener("input", () => {
    let v = parseInt(secEl.value);
    if (!isNaN(v) && v > 59) { secEl.value = 59; }
    if (!isNaN(v) && secEl.value.length >= 2) msEl?.focus();
  });
  minEl?.addEventListener("input", () => {
    let v = parseInt(minEl.value);
    if (!isNaN(v) && v > 60) minEl.value = 60;
    if (!isNaN(v) && minEl.value.length >= 2) secEl?.focus();
  });
  msEl?.addEventListener("input", () => {
    let v = parseInt(msEl.value);
    if (!isNaN(v) && v > 99) msEl.value = 99;
  });
}

function _updateShuttlePreview() {
  const preview = document.getElementById("shuttlePreview");
  if (!preview) return;
  const scheme = _getShuttleScheme();
  const time = _getShuttleTimeStr();
  preview.textContent = (scheme && time) ? `⏱ ${time} — ${scheme}` : "";
}

function _getShuttleScheme() {
  return document.getElementById("shuttleScheme")?.value.trim() || "";
}

function _getShuttleTimeStr() {
  const min = parseInt(document.getElementById("shuttleMin")?.value || "0") || 0;
  const sec = parseInt(document.getElementById("shuttleSecVal")?.value || "0") || 0;
  const ms  = parseInt(document.getElementById("shuttleMs")?.value  || "0") || 0;
  if (min === 0 && sec === 0 && ms === 0) return "";
  return `${min}:${String(sec).padStart(2, "0")}.${String(ms).padStart(2, "0")}`;
}

function _getShuttleTotalSec() {
  const min = parseInt(document.getElementById("shuttleMin")?.value || "0") || 0;
  const sec = parseInt(document.getElementById("shuttleSecVal")?.value || "0") || 0;
  const ms  = parseInt(document.getElementById("shuttleMs")?.value  || "0") || 0;
  return min * 60 + sec + ms / 100;
}

window.uiLogic = () => {
  const select = _exPick;
  const customBox = document.getElementById("customExBox");
  const countBox = document.getElementById("countContainer");
  const timeBox = document.getElementById("timeContainer");
  const customResBox = document.getElementById("customResultContainer");
  const sprintBox = document.getElementById("sprintContainer");
  const shuttleBox = document.getElementById("shuttleContainer");

  if (customBox) customBox.hidden = select !== "custom";
  if (sprintBox) sprintBox.style.display = "none";
  if (shuttleBox) shuttleBox.style.display = "none";

  if (select === "Біг") {
    countBox.style.display = "none";
    timeBox.style.display = "block";
    customResBox.style.display = "none";
  } else if (select === "Спринт") {
    countBox.style.display = "none";
    timeBox.style.display = "none";
    customResBox.style.display = "none";
    if (sprintBox) sprintBox.style.display = "block";
  } else if (select === "Човниковий біг") {
    countBox.style.display = "none";
    timeBox.style.display = "none";
    customResBox.style.display = "none";
    if (shuttleBox) shuttleBox.style.display = "block";
    _initShuttleUI();
  } else if (select === "custom") {
    countBox.style.display = "none";
    timeBox.style.display = "none";
    customResBox.style.display = "block";
  } else {
    countBox.style.display = "block";
    timeBox.style.display = "none";
    customResBox.style.display = "none";
  }
  // Раніше записані дистанції — швидкий вибір під полем
  if (select === EX.RUN) _renderQuick("runQuick");
  else if (select === EX.SPRINT) _renderQuick("sprintQuick");
  else if (select === EX.SHUTTLE) _renderQuick("shuttleQuick");
  if (typeof update1RM === "function") update1RM();
};

window.updateDropdowns = () => {
  // Форма рекорду: вправи пігулками. Поки вправу не вибирали —
  // за замовчуванням найчастіша (порядок з'являється лише з даними)
  if (!_exPickTouched && !editingId) {
    _exPick = _exPickChip = _defaultExercise();
    uiLogic();
  }
  _renderExChips();
  _renderCustomSuggest();
  // Фільтр журналу: вправи — пігулки, дистанції — другий ряд
  _renderExerciseFilter();
};

// === ВИБІР ВПРАВИ У ФОРМІ (пігулки замість списку, що випадає) ===
const BASE_EX = [EX.PULLUPS, EX.PUSHUPS, EX.DIPS, EX.RUN, EX.SPRINT, EX.SHUTTLE];
const CUSTOM_CHIPS_MAX = 4; // своїх вправ пігулками; решта — через «Інше…» з підказками
// Що записуємо: базова вправа, своя вправа з лічильною формою (повтори, вага, час) або "custom"
let _exPick = EX.PULLUPS;
// Яка пігулка підсвічена: своя вправа з нестандартним результатом іде через форму «Інше»,
// але підсвічується саме вона
let _exPickChip = EX.PULLUPS;
let _exPickTouched = false; // вправу вибрали вручну — дані з бази її не перебивають

const _isBaseExercise = (ex) => BASE_EX.some((b) => ex === b || ex.startsWith(b + " "));

// Свої вправи з історії — найчастіші першими
function _customExercises() {
  const freq = {};
  allWorkouts.forEach((w) => {
    const ex = w.exercise;
    if (!ex || _isBaseExercise(ex)) return;
    freq[ex] = (freq[ex] || 0) + 1;
  });
  return Object.keys(freq).sort((a, b) => freq[b] - freq[a] || a.localeCompare(b, "uk"));
}

// Базові — за частотою, при рівності — у звичному порядку
function _baseByFrequency() {
  const freq = {};
  allWorkouts.forEach((w) => {
    const g = _baseType(w.exercise || "");
    freq[g] = (freq[g] || 0) + 1;
  });
  return [...BASE_EX].sort((a, b) => (freq[b] || 0) - (freq[a] || 0) || BASE_EX.indexOf(a) - BASE_EX.indexOf(b));
}

function _renderExChips() {
  const box = document.getElementById("exChips");
  if (!box) return;
  let customs = _customExercises().slice(0, CUSTOM_CHIPS_MAX);
  // Вибрана своя вправа (з підказки чи при редагуванні) — завжди на виду
  if (!BASE_EX.includes(_exPickChip) && _exPickChip !== EX.CUSTOM && !customs.includes(_exPickChip)) {
    customs = [...customs, _exPickChip];
  }
  box.innerHTML = [..._baseByFrequency(), ...customs, EX.CUSTOM].map((ex) => {
    const on = ex === _exPickChip;
    return `<button type="button" class="ex-chip${on ? " active" : ""}" role="radio" aria-checked="${on}" data-ex="${escapeHTML(ex)}">${ex === EX.CUSTOM ? "Інше…" : escapeHTML(ex)}</button>`;
  }).join("");
  // Вибрана пігулка в кінці ряду (своя вправа, «Інше…») — прокручуємо до неї
  requestAnimationFrame(() => _revealPill(box));
}

// Яку форму показати для своєї вправи — за її останнім записом.
// Раніше будь-яка своя вправа зі списку відкривала лічильну форму,
// тож «190 см» при редагуванні ставало «190», а одиниця губилась.
function _guessCustom(exercise, count) {
  const s = String(count ?? "").trim();
  const t = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (t) {
    const hms = t[3] !== undefined ? { h: t[1], m: t[2], s: t[3] } : { h: "", m: t[1], s: t[2] };
    // «Марш-кидок 30 км» → назва + дистанція
    const d = exercise.match(/^(.*\S)\s+([\d.,]+)\s*(км|м)$/);
    if (d) return { type: "dist_time", name: d[1], dist: d[2].replace(",", "."), unit: d[3], ...hms };
    return { type: "time", name: exercise, ...hms };
  }
  // «48», «12 (+16 кг)», «50 (1:30)» — повтори з необов'язковими вагою і часом
  if (!s || /^[\d.,]+(\s*\(\s*\+?[\d.,]+\s*кг\s*\))?(\s*\(\d+:\d{2}\))?$/.test(s)) {
    return { type: "count", name: exercise };
  }
  const u = s.match(/^([\d.,]+)\s+([^()\d][^()]*)$/);
  if (u) return { type: "number", name: exercise, val: u[1].replace(",", "."), unit: u[2].trim() };
  const tx = s.match(/^(.*?)\s*\((\d+):(\d{2})\)$/);
  return { type: "text", name: exercise, str: tx ? tx[1] : s, min: tx ? tx[2] : "", sec: tx ? tx[3] : "" };
}

// Форма «Інше»: назва, тип результату й одиниці; withValues — ще й сам результат (редагування)
function _applyCustomGuess(g, withValues) {
  const set = (id, v) => {
    const el = document.getElementById(id);
    if (el) el.value = v ?? "";
  };
  set("customEx", g.name);
  _setResType(g.type);
  ["customNumVal", "customH", "customM", "customS", "customDH", "customDM", "customDS",
   "customResultStr", "customMin", "customSec"].forEach((id) => set(id, ""));
  set("customNumUnit", g.type === "number" ? g.unit : "");
  set("customDist", g.type === "dist_time" ? g.dist : "");
  set("customDistUnit", g.type === "dist_time" ? g.unit : "");
  if (withValues) {
    if (g.type === "number") set("customNumVal", g.val);
    if (g.type === "time") { set("customH", g.h); set("customM", g.m); set("customS", g.s); }
    if (g.type === "dist_time") { set("customDH", g.h); set("customDM", g.m); set("customDS", g.s); }
    if (g.type === "text") { set("customResultStr", g.str); set("customMin", g.min); set("customSec", g.sec); }
  }
  _syncQuickRows();
  _updateCustomPreview();
}

function _pickExercise(ex) {
  _exPickTouched = true;
  if (ex === EX.CUSTOM) {
    // Нова вправа: порожня назва, тип «Число»
    _exPick = EX.CUSTOM;
    _exPickChip = EX.CUSTOM;
    _applyCustomGuess({ type: "number", name: "", unit: "" }, false);
  } else if (BASE_EX.includes(ex)) {
    _exPick = ex;
    _exPickChip = ex;
  } else {
    const last = allWorkouts.find((w) => w.exercise === ex);
    const g = _guessCustom(ex, last?.count);
    _exPickChip = ex;
    if (g.type === "count") {
      _exPick = ex;
    } else {
      _exPick = EX.CUSTOM;
      _applyCustomGuess(g, false);
    }
  }
  _renderExChips();
  uiLogic();
}

document.getElementById("exChips")?.addEventListener("click", (e) => {
  const b = e.target.closest("[data-ex]");
  if (!b) return;
  const wasCustom = _exPickChip === EX.CUSTOM;
  _pickExercise(b.dataset.ex);
  // «Інше…» — одразу в поле назви
  if (b.dataset.ex === EX.CUSTOM && !wasCustom) document.getElementById("customEx")?.focus();
});

// Вправа за замовчуванням для нового запису — найчастіша
function _defaultExercise() {
  return _baseByFrequency()[0];
}

// --- Підказки назви у «Інше…» (свій список: datalist у Brave не показується) ---
function _renderCustomSuggest() {
  const box = document.getElementById("customExSuggest");
  const input = document.getElementById("customEx");
  if (!box || !input) return;
  const q = input.value.replace(/\s+/g, " ").trim().toLocaleLowerCase("uk-UA");
  let list = document.activeElement === input ? _customExercises() : [];
  if (q) list = list.filter((n) => n.toLocaleLowerCase("uk-UA").includes(q));
  // Уже вписано саме цю вправу — список не потрібен
  if (list.length === 1 && list[0].toLocaleLowerCase("uk-UA") === q) list = [];
  list = list.slice(0, 6);
  box.hidden = list.length === 0;
  input.setAttribute("aria-expanded", String(!box.hidden));
  box.innerHTML = list.map((n) =>
    `<button type="button" class="suggest-item" role="option" tabindex="-1" data-ex="${escapeHTML(n)}">${escapeHTML(n)}</button>`
  ).join("");
}
{
  const input = document.getElementById("customEx");
  const box = document.getElementById("customExSuggest");
  input?.addEventListener("focus", _renderCustomSuggest);
  input?.addEventListener("input", _renderCustomSuggest);
  input?.addEventListener("blur", () => setTimeout(_renderCustomSuggest, 120));
  // pointerdown без фокуса: поле не втрачає фокус, клавіатура не стрибає
  box?.addEventListener("pointerdown", (e) => e.preventDefault());
  box?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-ex]");
    if (!b) return;
    _pickExercise(b.dataset.ex);
    input.blur();
  });
}

// --- Швидкий вибір під полем: раніше записані дистанції, одиниці ---
const QUICK_FROM_HISTORY = {
  runQuick: { pick: (ex) => (ex.match(/^Біг ([\d.]+) км$/) || [])[1], label: (v) => v + " км", numeric: true },
  sprintQuick: { pick: (ex) => (ex.match(/^Спринт ([\d.]+) м$/) || [])[1], label: (v) => v + " м", numeric: true },
  shuttleQuick: { pick: (ex) => (ex.match(/^Човниковий біг (.+)$/) || [])[1], label: (v) => v },
};
function _renderQuick(id) {
  const box = document.getElementById(id);
  const q = QUICK_FROM_HISTORY[id];
  if (!box || !q) return;
  const freq = {};
  allWorkouts.forEach((w) => {
    const v = q.pick(w.exercise || "");
    if (v) freq[v] = (freq[v] || 0) + 1;
  });
  let vals = Object.keys(freq).sort((a, b) => freq[b] - freq[a]).slice(0, 5);
  if (q.numeric) vals.sort((a, b) => parseFloat(a) - parseFloat(b));
  box.hidden = vals.length === 0;
  box.innerHTML = vals.map((v) =>
    `<button type="button" class="quick-chip" data-v="${escapeHTML(v)}">${escapeHTML(q.label(v))}</button>`
  ).join("");
  _syncQuickRows();
}
// Підсвітити пігулку, що збігається з полем
function _syncQuickRows() {
  document.querySelectorAll("#recordSheet .quick-row").forEach((row) => {
    const v = (document.getElementById(row.dataset.for)?.value || "").trim();
    row.querySelectorAll(".quick-chip").forEach((c) => {
      const on = c.dataset.v === v;
      c.classList.toggle("active", on);
      c.setAttribute("aria-pressed", String(on));
    });
  });
}
{
  const sheet = document.getElementById("recordSheet");
  sheet?.addEventListener("click", (e) => {
    const chip = e.target.closest(".quick-chip");
    if (!chip) return;
    const input = document.getElementById(chip.closest(".quick-row").dataset.for);
    if (!input) return;
    input.value = chip.dataset.v;
    // Прев'ю човника, підсумок «Інше» тощо слухають input
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  sheet?.addEventListener("input", (e) => {
    if (e.target.matches("input") && sheet.querySelector(`.quick-row[data-for="${e.target.id}"]`)) _syncQuickRows();
  });
}
// 1ПМ — при зміні повторів чи ваги (раніше — oninput у розмітці)
["workoutCount", "addWeight"].forEach((id) => {
  document.getElementById(id)?.addEventListener("input", () => update1RM());
});

// === ФІЛЬТР ЖУРНАЛУ (пігулки) ===
// Стан фільтра. Раніше це були два <select>, тепер — пігулки, як у Фундаменті.
let _fType = ""; // група: "Підтягування", "Біг"…; "" — усі вправи
let _fSub = "";  // конкретна вправа групи: "Біг 3 км"; "" — уся група

// "Біг 3 км" → "Біг"; інші вправи — самі собі група
function _baseType(ex) {
  if (ex.startsWith("Біг ")) return "Біг";
  if (ex.startsWith("Спринт ")) return "Спринт";
  if (ex.startsWith("Човниковий біг ")) return "Човниковий біг";
  return ex;
}

// Групи з завантажених записів: { "Біг": ["Біг 3 км", "Біг 5 км"], … }
function _exerciseGroups() {
  const groups = {};
  allWorkouts.forEach((w) => {
    if (!w.exercise) return;
    const bt = _baseType(w.exercise);
    if (!groups[bt]) groups[bt] = [];
    if (!groups[bt].includes(w.exercise)) groups[bt].push(w.exercise);
  });
  return groups;
}

// Скорочена назва для дистанції: "Біг 5 км" → "5 км"; "Човниковий біг 4×9м" → "4×9м"
function _subLabel(ex, base) {
  const trimmed = ex.replace(base, "").trim();
  if (trimmed) return trimmed;
  if (base === "Човниковий біг") return "10×10м (старі)"; // старі записи без схеми
  return ex;
}

function _renderExerciseFilter() {
  const box = document.getElementById("exPills");
  if (!box) return;
  const groups = _exerciseGroups();
  const freq = {};
  allWorkouts.forEach((w) => {
    const g = _baseType(w.exercise || "");
    freq[g] = (freq[g] || 0) + 1;
  });
  // Найчастіші — першими
  const sorted = Object.keys(groups).sort((a, b) => freq[b] - freq[a] || a.localeCompare(b, "uk"));
  if (_fType && !groups[_fType]) { _fType = ""; _fSub = ""; }

  box.innerHTML = ["", ...sorted].map((g) =>
    `<button type="button" class="pill${g === _fType ? " active" : ""}" data-type="${escapeHTML(g)}" aria-pressed="${g === _fType}">${g ? escapeHTML(g) : "Усі"}</button>`
  ).join("");
  _renderSubFilter(groups);
}

function _renderSubFilter(groups) {
  const box = document.getElementById("subPills");
  if (!box) return;
  const subs = (_fType && groups[_fType]) || [];
  // Одна дистанція або звичайна вправа — другий ряд не потрібен
  if (subs.length <= 1) {
    _fSub = "";
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  const num = (s) => parseFloat(s.replace(/[^\d.]/g, "")) || 0;
  const sorted = [...subs].sort((a, b) => num(a) - num(b));
  if (!subs.includes(_fSub)) _fSub = sorted[0];
  box.innerHTML = sorted.map((s) =>
    `<button type="button" class="pill-sub${s === _fSub ? " active" : ""}" data-sub="${escapeHTML(s)}" aria-pressed="${s === _fSub}">${escapeHTML(_subLabel(s, _fType))}</button>`
  ).join("");
  box.hidden = false;
}

// Вибрана пігулка має бути видна (довгий ряд прокручується вбік)
function _revealPill(box) {
  const el = box?.querySelector(".active");
  if (!el) return;
  const l = el.offsetLeft - box.offsetLeft;
  if (l < box.scrollLeft || l + el.offsetWidth > box.scrollLeft + box.clientWidth) {
    box.scrollTo({ left: Math.max(0, l - 16), behavior: "smooth" });
  }
}

document.getElementById("exPills")?.addEventListener("click", (e) => {
  const b = e.target.closest("[data-type]");
  if (!b || b.dataset.type === _fType) return;
  _fType = b.dataset.type;
  _fSub = "";
  _renderExerciseFilter();
  _revealPill(document.getElementById("exPills"));
  renderUI();
});

document.getElementById("subPills")?.addEventListener("click", (e) => {
  const b = e.target.closest("[data-sub]");
  if (!b || b.dataset.sub === _fSub) return;
  _fSub = b.dataset.sub;
  _renderSubFilter(_exerciseGroups());
  _revealPill(document.getElementById("subPills"));
  renderUI();
});
// Допоміжна функція для отримання числа з рядка (напр. "15 (2:00)" -> 15, "5.5 км" -> 5.5)
function parseValue(valStr) {
  if (!valStr) return 0;
  const cleanStr = String(valStr).replace(/,/g, "."); // Рятуємо від ком
  const num = parseFloat(cleanStr);
  return isNaN(num) ? 0 : num;
}
// НОВА ФУНКЦІЯ: Захист від XSS (шкідливого коду)
window.escapeHTML = (str) => {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
};
// === ХЕЛПЕРИ ДЛЯ БІГОВИХ ДИСЦИПЛІН ===
// Визначає, чи це бігова/спринтерська дисципліна
function isRunningExercise(exerciseName) {
  return /^(Біг|Спринт|Човниковий біг)(\s|$)/.test(exerciseName);
}

// Витягує час у секундах з будь-якого формату count
function parseTimeFromCount(countStr) {
  let s = String(countStr).replace(/,/g, ".");

  // Новий shuttle формат: "0:24.50 (4×9м)" → хв:сс.мс
  let shuttleNew = s.match(/^(\d+):(\d+)\.(\d+)\s*\(/);
  if (shuttleNew) {
    let min = parseInt(shuttleNew[1]);
    let sec = parseInt(shuttleNew[2]);
    let ms = parseInt(shuttleNew[3].padEnd(2, "0").slice(0, 2));
    return min * 60 + sec + ms / 100;
  }

  // Старий shuttle: "24.5 с (10х10 м)"
  let oldShuttle = s.match(/^([\d.]+)\s*с\s*\(/);
  if (oldShuttle) return parseFloat(oldShuttle[1]);

  // mm:ss або h:mm:ss (де завгодно у рядку)
  let timeMatch = s.match(/(\d+):(\d+)(?::(\d+))?/);
  if (timeMatch) {
    if (timeMatch[3] !== undefined) {
      return parseInt(timeMatch[1]) * 3600 + parseInt(timeMatch[2]) * 60 + parseInt(timeMatch[3]);
    }
    return parseInt(timeMatch[1]) * 60 + parseInt(timeMatch[2]);
  }

  // "12.5 с" або "12.5с"
  let secMatch = s.match(/([\d.]+)\s*с/);
  if (secMatch) return parseFloat(secMatch[1]);
  return 0;
}

// Форматує секунди у хв:сс.мс для человиного бігу
function formatShuttleTime(totalSec) {
  if (totalSec <= 0) return "0:00.00";
  const min = Math.floor(totalSec / 60);
  const sec = Math.floor(totalSec % 60);
  const ms = Math.round((totalSec - Math.floor(totalSec)) * 100);
  return `${min}:${String(sec).padStart(2, "0")}.${String(ms).padStart(2, "0")}`;
}

// Витягує дистанцію (км) з count (для Залу Слави)
function parseDistFromCount(countStr) {
  let match = String(countStr).match(/([\d.]+)\s*км/);
  return match ? parseFloat(match[1]) : 0;
}

// Повертає правильне значення для графіка/diff: час (сек) для бігових, вага для силових з вагою, число для решти
function getChartValue(countStr, exerciseName) {
  if (isRunningExercise(exerciseName) || _looksLikeTime(countStr)) return parseTimeFromCount(countStr);
  // "50 (0:41.2)" — якщо для цієї вправи обрано метрику «час»
  if (_hasDualMetric(countStr) && _metricFor(exerciseName) === "time") return _parenTime(countStr);
  // Для записів з додатковою вагою (напр. "5 (+90 кг)") беремо вагу
  const weightMatch = String(countStr).match(/\(\s*\+?\s*([\d.]+)\s*кг\s*\)/i);
  if (weightMatch) return parseFloat(weightMatch[1]);
  return parseValue(countStr);
}

// Чи це запис з додатковою вагою?
function hasAddedWeight(countStr) {
  return /\(\s*\+?\s*[\d.]+\s*кг\s*\)/i.test(String(countStr));
}

// Форматує секунди для осі Y — залежно від типу вправи
function formatChartTime(totalSec, isShuttle) {
  if (isShuttle) return formatShuttleTime(totalSec);
  // Секунди з десятими (плавання 0:41.2) — показуємо хв:сс.д
  if (totalSec > 0 && totalSec % 1 !== 0 && totalSec >= 60) {
    const m = Math.floor(totalSec / 60);
    const sec = (totalSec % 60).toFixed(1).padStart(4, "0");
    return m + ":" + sec;
  }
  // Спринт і біг < 60 с: показуємо "13.50 с"
  if (totalSec < 60) {
    const rounded = Math.round(totalSec * 100) / 100;
    return rounded % 1 === 0 ? rounded + " с" : rounded.toFixed(2) + " с";
  }
  // >= 60 с: хв:сс
  return formatSecondsToTime(totalSec);
}

// Форматує секунди у хв:сс або г:хв:сс
function formatSecondsToTime(totalSec) {
  if (totalSec <= 0) return "0:00";
  let hours = Math.floor(totalSec / 3600);
  let min = Math.floor((totalSec % 3600) / 60);
  let sec = Math.round(totalSec % 60);
  if (hours > 0) return `${hours}:${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  return `${min}:${String(sec).padStart(2, "0")}`;
}

// Форматує різницю часу для diff-бейджів
function formatTimeDiff(diffSec) {
  let abs = Math.abs(diffSec);
  let sign = diffSec > 0 ? "+" : "-";
  if (abs < 60) return `${sign}${Math.round(abs * 10) / 10} с`;
  let min = Math.floor(abs / 60);
  let sec = Math.round(abs % 60);
  return `${sign}${min}:${String(sec).padStart(2, "0")}`;
}

// Міграція старих записів (exercise: "Біг" → "Біг 5 км") БЕЗ зміни Firebase
function migrateWorkout(w) {
  let m = { ...w };
  let countStr = String(w.count || "");

  if (w.exercise === EX.RUN) {
    let match = countStr.match(/([\d.]+)\s*км/);
    if (match) m.exercise = `Біг ${match[1]} км`;
  } else if (w.exercise === EX.SPRINT) {
    let match = countStr.match(/([\d.]+)\s*м/);
    if (match) m.exercise = `Спринт ${match[1]} м`;
  } else if (w.exercise === EX.SHUTTLE) {
    // Витягує "10х10" або "4х9" з "10х10 м (24.5 с)" або "24.5 с (10х10 м)"
    let match = countStr.match(/([\dхxХX]+[хxХX][\dхxХX]+)/i);
    if (match) m.exercise = `Човниковий біг ${match[1]}`;
  }

  return m;
}
// НОВА ФУНКЦІЯ: Отримання ваги користувача на конкретну дату
function getWeightAtDate(targetDate) {
  if (typeof allWeights === "undefined" || allWeights.length === 0) return 75;
  if (!targetDate) return allWeights[0].weight;

  // Шукаємо найсвіжіше зважування, яке було ДО або В ДЕНЬ тренування
  let weightRecord = allWeights.find((w) => w.date <= targetDate);

  if (weightRecord) return weightRecord.weight;
  // Якщо тренування старіше за найперше зважування, беремо найстарішу відому вагу
  return allWeights[allWeights.length - 1].weight;
}
// Допоміжна функція для визначення лічильника
function getStatUpdateData(exercise, finalResultStr) {
  let baseEx = [EX.PULLUPS, EX.PUSHUPS, EX.DIPS];
  if (baseEx.includes(exercise)) {
    return { key: exercise, val: parseValue(finalResultStr) };
  }
  // Бігові: "Біг 5 км" → ключ "Біг", значення = дистанція в км.
  // Дистанція — з результату «12:30 (3 км)», а в старих записах «12:40» її там немає —
  // тоді з назви. Раніше такі записи давали 0 км, і в «Пробіг» вони не потрапляли.
  if (exercise.startsWith("Біг ")) {
    const fromName = exercise.match(/^Біг ([\d.]+) км$/);
    return { key: EX.RUN, val: parseDistFromCount(finalResultStr) || (fromName ? parseFloat(fromName[1]) : 0) };
  }
  // Старий формат без дистанції в назві
  if (exercise === EX.RUN) {
    return { key: EX.RUN, val: parseDistFromCount(finalResultStr) };
  }
  // Спринт/Човниковий — не рахуються в Залі Слави
  if (exercise === EX.SPRINT || exercise === EX.SHUTTLE ||
      exercise.startsWith("Спринт ") || exercise.startsWith("Човниковий біг ")) {
    return { key: EX.SPRINT, val: 0 };
  }
  return { key: "otherSets", val: 1 };
}
// НОВА ФУНКЦІЯ: Силовий та Швидкісний індекс
function calculateIndex(valStr, dateStr, exerciseName) {
  if (!valStr) return 0;
  const cleanStr = String(valStr).replace(/,/g, ".");

  // Якщо передано назву бігової дисципліни — індекс = 1/час (менше часу = вищий індекс)
  if ((exerciseName && isRunningExercise(exerciseName)) || _looksLikeTime(cleanStr)) {
    let timeSec = parseTimeFromCount(cleanStr);
    return timeSec > 0 ? (1 / timeSec) * 10000 : 0;
  }

  // Автодетект для старих записів без exerciseName:
  // Спринт (старий): "100 м (12.5 с)"
  let sprintMatch = cleanStr.match(/([\d.]+)\s*м\s*\(\s*([\d.]+)\s*с?\s*\)/i);
  if (sprintMatch) {
    let timeSec = parseFloat(sprintMatch[2]);
    return timeSec > 0 ? (1 / timeSec) * 10000 : 0;
  }

  // Човниковий (старий): "10х10 м (24.5 с)"
  let shuttleMatch = cleanStr.match(
    /([\dхxХX\s.]+)\s*м\s*\(\s*([\d.]+)\s*с?\s*\)/i,
  );
  if (shuttleMatch) {
    let timeSec = parseFloat(shuttleMatch[2]);
    return timeSec > 0 ? (1 / timeSec) * 10000 : 0;
  }

  // Біг (старий): "5 км (25:00)"
  let runMatch = cleanStr.match(
    /([\d.]+)\s*к?м?\s*\(\s*(?:(\d+):)?(\d+):(\d+)\s*\)/i,
  );
  if (runMatch) {
    let hours = runMatch[2] ? parseInt(runMatch[2]) : 0;
    let min = parseInt(runMatch[3]);
    let sec = parseInt(runMatch[4]);
    let totalSec = hours * 3600 + min * 60 + sec;
    return totalSec > 0 ? (1 / totalSec) * 10000 : 0;
  }

  // Новий формат бігу: "25:00 (5 км)" або "12.5 с (100 м)"
  let newRunMatch = cleanStr.match(/^(\d+):(\d+)(?::(\d+))?\s*\(/);
  if (newRunMatch) {
    let totalSec = newRunMatch[3] !== undefined
      ? parseInt(newRunMatch[1]) * 3600 + parseInt(newRunMatch[2]) * 60 + parseInt(newRunMatch[3])
      : parseInt(newRunMatch[1]) * 60 + parseInt(newRunMatch[2]);
    return totalSec > 0 ? (1 / totalSec) * 10000 : 0;
  }
  let newSprintMatch = cleanStr.match(/^([\d.]+)\s*с\s*\(/);
  if (newSprintMatch) {
    let timeSec = parseFloat(newSprintMatch[1]);
    return timeSec > 0 ? (1 / timeSec) * 10000 : 0;
  }

  // Силові вправи: формула Еплі (без змін)
  let reps = parseFloat(cleanStr) || 0;
  let weightMatch = cleanStr.match(/\(\s*\+?\s*([\d.]+)\s*к?г?\s*\)/i);
  let addedWeight = weightMatch ? parseFloat(weightMatch[1]) : 0;

  let bodyWeight = getWeightAtDate(dateStr);
  let totalWeight = bodyWeight + addedWeight;
  return reps <= 1 ? totalWeight : totalWeight * (1 + reps / 30);
}

// Оцінка 1ПМ (Еплі): понад 10 повторів рахуються як 10 — на великій
// кількості повторів формула сильно завищує (15 без ваги ≠ +50% ваги тіла).
// Порядок рекордів (calculateIndex) це НЕ змінює: 20 разів і далі б'є 15.
const RM_REPS_CAP = 10;
function rmFactor(reps) {
  const r = Math.min(reps, RM_REPS_CAP);
  return r <= 1 ? 1 : 1 + r / 30;
}

// Розрахунок 1ПМ для історії та рекордів
function calculate1RM(valStr, dateStr) {
  if (!valStr) return 0;
  const cleanStr = String(valStr).replace(/,/g, ".");

  let reps = parseFloat(cleanStr) || 0;
  if (reps <= 0) return 0;

  let weightMatch = cleanStr.match(/\(\s*\+?\s*([\d.]+)\s*к?г?\s*\)/i);
  let addedW = weightMatch ? parseFloat(weightMatch[1]) : 0;

  let bodyWeight = getWeightAtDate(dateStr);
  let totalWeight = bodyWeight + addedW;

  let oneRmTotal = totalWeight * rmFactor(reps);
  let predictedAddedW = oneRmTotal - bodyWeight;

  return predictedAddedW > 0 ? Math.round(predictedAddedW * 10) / 10 : 0;
}

// === ПРОГНОЗУВАННЯ 1ПМ (Формула Еплі) ===
window.update1RM = () => {
  const select = _exPick;
  const oneRmContainer = document.getElementById("oneRmContainer");
  if (!oneRmContainer) return;

  // Рахуємо 1ПМ ТІЛЬКИ для базових силових вправ
  const allowedExercises = [EX.PULLUPS, EX.PUSHUPS, EX.DIPS];
  if (!allowedExercises.includes(select)) {
    oneRmContainer.style.display = "none";
    return;
  }

  const reps = parseFloat(document.getElementById("workoutCount").value) || 0;
  const addedW = parseFloat(document.getElementById("addWeight").value) || 0;

  if (reps > 0) {
    // Беремо вагу тіла на обрану дату (або поточну)
    let currentDate = document.getElementById("workoutDate").value;
    let bodyWeight = getWeightAtDate(currentDate);
    let totalWeight = bodyWeight + addedW;

    // Формула Еплі: 1RM = Weight * (1 + Reps/30), повтори понад 10 — як 10
    let oneRmTotal = totalWeight * rmFactor(reps);

    // Вираховуємо саме ДОДАТКОВУ вагу для 1ПМ
    let predictedAddedW = oneRmTotal - bodyWeight;
    if (predictedAddedW < 0) predictedAddedW = 0;

    document.getElementById("oneRmValue").innerText =
      "+" + Math.round(predictedAddedW * 10) / 10;
    oneRmContainer.style.display = "block";
  } else {
    oneRmContainer.style.display = "none";
  }
};

// Допоміжна функція: YYYY-MM-DD -> DD.MM.YYYY
window.formatDate = (dateStr) => {
  if (!dateStr) return "";
  const parts = dateStr.split("-");
  return parts.length === 3 ? `${parts[2]}.${parts[1]}.${parts[0]}` : dateStr;
};
// НОВЕ: Функції для підрахунку "Життя рекорду"
window.getDaysAgo = (dateStr) => {
  if (!dateStr) return 0;
  const parts = dateStr.split("-");
  const past = new Date(parts[0], parts[1] - 1, parts[2]);
  const today = new Date();
  past.setHours(0, 0, 0, 0);
  today.setHours(0, 0, 0, 0);
  const diff = today - past;
  return Math.max(0, Math.floor(diff / (1000 * 60 * 60 * 24)));
};

window.formatDaysStanding = (days) => {
  if (days === 0) return "Встановлено сьогодні!";
  let n = Math.abs(days) % 100;
  let n1 = n % 10;
  if (n > 10 && n < 20) return `Тримається ${days} днів`;
  if (n1 > 1 && n1 < 5) return `Тримається ${days} дні`;
  if (n1 === 1) return `Тримається ${days} день`;
  return `Тримається ${days} днів`;
};

// Допоміжна функція: відкрити/закрити нотатку
window.toggleNote = (id) => {
  const el = document.getElementById("note-" + id);
  if (el) el.style.display = el.style.display === "block" ? "none" : "block";
};

// === ЛОГІКА ВІКНА ЦІЛЕЙ ===
let currentGoalExercise = ""; // Пам'ятаємо, для якої вправи ставимо ціль
const goalInput = document.getElementById("goalInput");

// Відкриття вікна
window.setGoal = (exercise) => {
  if (!isAdmin) {
    alert("Тільки власник може змінювати цілі!");
    return;
  }
  currentGoalExercise = exercise;
  goalInput.value = allGoals[exercise] || ""; // Підставляємо поточну ціль, якщо є
  // Для бігу ціль зберігається в секундах (як і раніше)
  const lbl = document.getElementById("goalInputLabel");
  if (lbl) lbl.textContent = isRunningExercise(exercise) ? "Бажаний час, секунд (20:00 = 1200)" : "Бажаний результат";
  window.openSheet?.("goalSheet", `Ціль: ${exercise}`);
  setTimeout(() => goalInput.focus(), 250); // Автоматично ставимо курсор
};

// Збереження цілі у Firebase
document.getElementById("saveGoalBtn")?.addEventListener("click", async () => {
  const newGoal = goalInput.value.trim();

  try {
    if (newGoal === "") {
      // Якщо поле порожнє — видаляємо ціль
      await deleteDoc(doc(db, "goals", currentGoalExercise));
    } else {
      const numGoal = parseFloat(newGoal);

      // 🛡️ Броньована перевірка: число > 0, але не більше 1 000 000 (захист від Infinity та аномалій)
      if (!isNaN(numGoal) && numGoal > 0 && numGoal <= 1000000) {
        // Зберігаємо нову ціль
        await setDoc(doc(db, "goals", currentGoalExercise), { value: numGoal });
      } else {
        alert("Будь ласка, введіть реалістичне число (від 0.1 до 1 000 000).");
        return;
      }
    }
    window.closeSheet?.();
  } catch (error) {
    alert("Помилка збереження: " + error.message);
  }
});
// === АБСОЛЮТНІ РЕКОРДИ (П'єдестал) ===
// stats/pedestal       — найкращий запис кожної вправи за Силовим індексом, порахований
//                        з усієї історії (гостям не треба вантажити весь журнал).
// stats/pedestalConfig — які вправи сховані. Раніше це жило в localStorage одного
//                        телефона, і гості бачили все.
let _pedestalLoaded = false;
let _pedestalUnsub = null;
let _pedestalCfgUnsub = null;
let _pedestalHidden = null;      // Set назв; null — налаштування ще не прийшли
let _pedestalCfgExists = null;   // null — невідомо
let _pedestalCfgMigrating = false;
const PEDESTAL_HIDDEN_LS = "pedestalHidden";
const STRENGTH_1RM_EX = [EX.PULLUPS, EX.PUSHUPS, EX.DIPS];

function _localPedestalHidden() {
  try {
    const a = JSON.parse(localStorage.getItem(PEDESTAL_HIDDEN_LS) || "[]");
    return Array.isArray(a) ? a.map(String) : [];
  } catch (e) {
    return [];
  }
}

function listenToPedestal() {
  if (_pedestalUnsub) return;
  _pedestalUnsub = onSnapshot(
    doc(db, "stats", "pedestal"),
    (snap) => {
      pedestalData = snap.exists() ? snap.data() || {} : {};
      _pedestalLoaded = true;
      renderPedestal();
    },
    (err) => console.warn("П'єдестал:", err),
  );
  _pedestalCfgUnsub = onSnapshot(
    doc(db, "stats", "pedestalConfig"),
    (snap) => {
      const data = snap.exists() ? snap.data() : null;
      _pedestalCfgExists = !!data;
      _pedestalHidden = new Set(data && Array.isArray(data.hidden) ? data.hidden.map(String) : _localPedestalHidden());
      renderPedestal();
    },
    (err) => console.warn("П'єдестал (налаштування):", err),
  );
}

function _savePedestalHidden() {
  const hidden = [...(_pedestalHidden || [])];
  try { localStorage.setItem(PEDESTAL_HIDDEN_LS, JSON.stringify(hidden)); } catch (e) { /* noop */ }
  return setDoc(doc(db, "stats", "pedestalConfig"), { hidden, updatedAt: Date.now() }).catch((e) => {
    console.warn("pedestalConfig:", e);
    showToast("Не вдалося зберегти налаштування рекордів", "err");
  });
}

// Іконки дисциплін у списку рекордів
const REC_ICON = {
  pullups: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16"/><path d="M12 20V8.5M7.5 13L12 8.5l4.5 4.5"/></svg>',
  strength: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 6.5v11M17.5 6.5v11M3.5 9v6M20.5 9v6M6.5 12h11"/></svg>',
  speed: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13" r="7.5"/><path d="M12 9v4l2.5 2M10 2.5h4"/></svg>',
  other: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="9" r="6"/><path d="M8.6 13.9L7 21.5l5-2.8 5 2.8-1.6-7.6"/></svg>',
};
function _recIcon(ex) {
  if (ex === EX.PULLUPS) return REC_ICON.pullups;
  if (ex === EX.PUSHUPS || ex === EX.DIPS) return REC_ICON.strength;
  if (ex.startsWith("Біг") || ex.startsWith("Спринт") || ex.startsWith("Човниковий")) return REC_ICON.speed;
  return REC_ICON.other;
}

function _pedestalCardsInit(container) {
  if (container._pedInit) return;
  container._pedInit = true;

  // Ціль (рядок рекорду)
  container.addEventListener("click", (e) => {
    const goalBtn = e.target.closest("[data-goal-ex]");
    if (goalBtn) window.setGoal(goalBtn.dataset.goalEx);
  });

  // ⚙ у заголовку → панель «які рекорди показувати» (те саме — рядок у Налаштуваннях)
  document.getElementById("pedestalSettingsBtn")?.addEventListener("click", () => window.openPedestalSettings());

  document.getElementById("pedestalSheetList")?.addEventListener("change", (e) => {
    const sw = e.target.closest("input[data-ex]");
    if (!sw || !isAdmin) return;
    const ex = sw.dataset.ex;
    if (!_pedestalHidden) _pedestalHidden = new Set(_localPedestalHidden());
    if (sw.checked) _pedestalHidden.delete(ex);
    else _pedestalHidden.add(ex);
    renderPedestal();
    _savePedestalHidden();
  });

  document.getElementById("pedestalRecalcBtn")?.addEventListener("click", () => {
    if (!isAdmin) return;
    window.closeSheet?.();
    syncGlobalStats();
  });
}

// Вправи, що потрапляють на п'єдестал (старі записи човникового без схеми — ні, як і раніше)
function _pedestalExercises() {
  return Object.keys(pedestalData || {}).filter(
    (ex) => ex !== EX.SHUTTLE && pedestalData[ex] && typeof pedestalData[ex] === "object",
  );
}

window.openPedestalSettings = () => {
  if (!isAdmin) return;
  _renderPedestalToggles();
  window.openSheet?.("pedestalSheet");
};

// Налаштування → «Рекорди на Головній»: скільки показано
function _updatePedestalRowSub() {
  const sub = document.getElementById("setPedestalSub");
  if (!sub) return;
  if (!_pedestalLoaded) { sub.textContent = ""; return; }
  const exercises = _pedestalExercises();
  const hiddenSet = _pedestalHidden || new Set(_localPedestalHidden());
  const shown = exercises.filter((ex) => !hiddenSet.has(ex)).length;
  sub.textContent = exercises.length ? "Показано " + shown + " з " + exercises.length : "Рекордів ще немає";
}

function _renderPedestalToggles() {
  const list = document.getElementById("pedestalSheetList");
  if (!list) return;
  const hiddenSet = _pedestalHidden || new Set(_localPedestalHidden());
  const exercises = _pedestalExercises();
  list.innerHTML = exercises.length
    ? exercises.map((ex) => {
        const safe = escapeHTML(ex);
        return `<label class="toggle-row">
          <span class="toggle-name">${safe}</span>
          <input type="checkbox" class="switch" role="switch" data-ex="${safe}" ${hiddenSet.has(ex) ? "" : "checked"} />
        </label>`;
      }).join("")
    : '<div class="empty">Ще немає жодного рекорду.</div>';
}

function renderPedestal() {
  const container = document.getElementById("pedestalContainer");
  if (!container) return;
  _pedestalCardsInit(container);

  const settingsBtn = document.getElementById("pedestalSettingsBtn");
  if (settingsBtn) settingsBtn.hidden = !isAdmin;

  // Старі налаштування з цього телефона — один раз переносимо в базу (лише власник)
  if (isAdmin && _pedestalCfgExists === false && !_pedestalCfgMigrating && _localPedestalHidden().length) {
    _pedestalCfgMigrating = true;
    _pedestalHidden = new Set(_localPedestalHidden());
    _savePedestalHidden();
  }

  const exercises = _pedestalExercises();
  const hiddenSet = _pedestalHidden || new Set(_localPedestalHidden());
  _updatePedestalRowSub();

  // Відкрита панель налаштувань — оновлюємо й її
  if (!document.getElementById("pedestalSheet")?.hidden) _renderPedestalToggles();

  if (exercises.length === 0) {
    container.innerHTML = _pedestalLoaded
      ? '<div class="empty">Ще немає жодного рекорду. Час тренуватись!</div>'
      : "";
    return;
  }

  let html = "";
  exercises.forEach((ex) => {
    if (hiddenSet.has(ex)) return;
    const maxW = pedestalData[ex];
    const safeEx = escapeHTML(ex);

    // 1ПМ рахуємо тут, а не беремо збережений: так він завжди за тією ж формулою,
    // що й статус та історія (повтори понад 10 = 10). Лише для силових з вагою тіла.
    const rm = STRENGTH_1RM_EX.includes(ex) ? calculate1RM(maxW.count, maxW.date) : 0;
    const days = getDaysAgo(maxW.date);
    const standing = days === 0 ? "встановлено сьогодні" : formatDaysStanding(days).toLowerCase();

    // Ціль
    const goal = allGoals[ex];
    let goalHTML = "";
    if (goal) {
      const goalNum = parseFloat(goal);
      let percent;
      let goalLabel;
      if (isRunningExercise(ex)) {
        const actualTime = parseTimeFromCount(maxW.count);
        percent = actualTime > 0 ? Math.round((goalNum / actualTime) * 100) : 0;
        goalLabel = `Ціль ${formatSecondsToTime(goalNum)}`;
      } else {
        percent = goalNum > 0 ? Math.round(((parseFloat(maxW.absoluteMaxReps) || 0) / goalNum) * 100) : 0;
        goalLabel = `Ціль ${escapeHTML(String(goalNum))}`;
      }
      percent = Math.max(0, Math.min(100, percent));
      goalHTML = `
        <div class="rec-goal">
          <div class="goal-bar" role="presentation"><div class="goal-bar-fill" style="width:${percent}%"></div></div>
          <div class="rec-goal-row">
            <span class="tnum">${goalLabel} · ${percent}%</span>
            ${isAdmin ? `<button type="button" class="link-btn" data-goal-ex="${safeEx}">Змінити</button>` : ""}
          </div>
        </div>`;
    } else if (isAdmin) {
      goalHTML = `
        <div class="rec-goal rec-goal-empty">
          <button type="button" class="link-btn" data-goal-ex="${safeEx}">Задати ціль</button>
        </div>`;
    }

    html += `
      <div class="rec-item">
        <div class="rec-row">
          <span class="rec-ico">${_recIcon(ex)}</span>
          <div class="rec-main">
            <div class="rec-name">${safeEx}</div>
            <div class="rec-meta tnum">${escapeHTML(formatDate(maxW.date))} · ${standing}</div>
          </div>
          <div class="rec-side">
            <div class="rec-val tnum">${escapeHTML(maxW.count)}</div>
            ${rm > 0 ? `<div class="rec-sub tnum">1ПМ +${rm} кг</div>` : ""}
          </div>
        </div>
        ${goalHTML}
      </div>`;
  });

  if (!html) {
    html = isAdmin
      ? '<div class="empty">Усі рекорди сховані. Кнопка над списком — вибрати, що показувати.</div>'
      : '<div class="empty">Рекорди приховані.</div>';
  }
  container.innerHTML = html;
}

// Зал слави: сумарні повтори й кілометри
function renderGlobalStats() {
  const container = document.getElementById("globalStatsContainer");
  if (!container) return;

  const fmt = (num) => num.toLocaleString("uk-UA");
  const cell = (label, value, unit) => `
    <div class="fame-cell">
      <div class="stat-label">${label}</div>
      <div class="fame-value tnum">${value}</div>
      <div class="fame-sub">${unit}</div>
    </div>`;

  let html = "";
  if (globalStats[EX.PULLUPS] > 0) html += cell("Підтягування", fmt(globalStats[EX.PULLUPS]), "разів");
  if (globalStats[EX.PUSHUPS] > 0) html += cell("Відтискання", fmt(globalStats[EX.PUSHUPS]), "разів");
  if (globalStats[EX.DIPS] > 0) html += cell("Бруси", fmt(globalStats[EX.DIPS]), "разів");
  if (globalStats[EX.RUN] > 0) html += cell("Пробіг", fmt(Math.round(globalStats[EX.RUN] * 10) / 10), "км");

  container.innerHTML = html || '<div class="empty fame-empty">Ще немає даних для статистики</div>';
}

// --- ФУНКЦІЯ: СПОРТИВНИЙ СТАТУС ---
// Відносна сила в підтягуваннях за останні 90 днів: найкращий підхід,
// 1ПМ (Еплі, повтори понад 10 = 10) / вага тіла на дату підходу.
// Перестав тренуватись — звання падає; рекорд за весь час — у «Абсолютних рекордах».
const STATUS_DAYS = 90;
const STATUS_LEVELS = [
  { name: "Рекрут", from: 1.0, to: 1.2, color: "var(--text-2)" },
  { name: "Атлет", from: 1.2, to: 1.5, color: "var(--up)" },
  { name: "КМС", from: 1.5, to: 1.8, color: "var(--warn)" },
  { name: "Еліта", from: 1.8, to: Infinity, color: "var(--down)" },
];
let _statusWorkouts = null; // усі записи за 90 днів (null — ще не завантажено)
let _statusUnsub = null;

function _statusSince() {
  const d = new Date();
  d.setDate(d.getDate() - STATUS_DAYS);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

// Окремий запит на 90 днів: журнал вантажить лише 50 останніх записів,
// і найкращий підхід міг би туди не потрапити
function listenToStatusWindow() {
  if (_statusUnsub) return;
  _statusUnsub = onSnapshot(
    query(colRef, where("date", ">=", _statusSince())),
    (snap) => {
      _statusWorkouts = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderSportStatus();
    },
    (err) => console.warn("Статус (90 днів):", err),
  );
}

function _pluralRaz(n) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return "разів";
  if (b === 1) return "раз";
  if (b > 1 && b < 5) return "рази";
  return "разів";
}

function renderSportStatus() {
  const card = document.getElementById("sportStatusCard");
  if (!card) return;
  const elLevel = document.getElementById("statusLevelName");
  const elCoef = document.getElementById("statusCoefValue");
  const elFill = document.getElementById("statusBarFill");
  const elHint = document.getElementById("statusHint");
  const elBest = document.getElementById("statusBest");

  const hasWeight = typeof allWeights !== "undefined" && allWeights.length > 0;
  const since = _statusSince();
  // Поки запит на 90 днів не відповів — рахуємо з того, що вже є в журналі
  const source = _statusWorkouts || allWorkouts;
  const sets = source.filter(
    (w) => w.exercise === EX.PULLUPS && w.date >= since && parseValue(w.count) > 0,
  );

  if (!hasWeight || sets.length === 0) {
    // Гостям порожню картку не показуємо; власнику — підказку, що робити
    if (!isAdmin) {
      card.style.display = "none";
      return;
    }
    elLevel.innerText = "—";
    elLevel.style.color = "var(--text-2)";
    elCoef.innerText = "—";
    elFill.style.width = "0%";
    elHint.innerText = !hasWeight
      ? "Додай вагу (кнопка «+» → Вага) — без неї коефіцієнт не порахувати."
      : `За ${STATUS_DAYS} днів немає підтягувань — запиши підхід, і звання оновиться.`;
    if (elBest) elBest.innerText = "";
    card.style.display = "block";
    return;
  }

  // Найкращий підхід за відносною силою: (вага тіла + обтяження) × Еплі / вага тіла
  let best = null;
  sets.forEach((w) => {
    const str = String(w.count).replace(/,/g, ".");
    const reps = parseValue(str);
    const m = str.match(/\(\s*\+?\s*([\d.]+)\s*к?г?\s*\)/i);
    const added = m ? parseFloat(m[1]) || 0 : 0;
    const bw = getWeightAtDate(w.date);
    if (!(bw > 0)) return;
    const rel = ((bw + added) * rmFactor(reps)) / bw;
    if (!best || rel > best.rel) best = { rel, reps, added, date: w.date };
  });
  if (!best) {
    card.style.display = "none";
    return;
  }

  const coef = Math.round(best.rel * 100) / 100;
  let li = STATUS_LEVELS.findIndex((l) => coef < l.to);
  if (li < 0) li = STATUS_LEVELS.length - 1;
  const lvl = STATUS_LEVELS[li];
  const next = STATUS_LEVELS[li + 1];
  let percent = next ? ((coef - lvl.from) / (lvl.to - lvl.from)) * 100 : 100;
  percent = Math.max(0, Math.min(100, percent));

  elLevel.innerText = lvl.name;
  elLevel.style.color = lvl.color;
  elCoef.innerText = coef.toFixed(2);
  elFill.style.width = `${percent}%`;
  elFill.style.background = lvl.color;

  const bwNow = allWeights[0].weight;
  if (next) {
    const kg = Math.max(1, Math.ceil((next.from - coef) * bwNow));
    elHint.innerText = `До «${next.name}»: +${kg} кг до 1ПМ`;
  } else {
    elHint.innerText = `Найвище звання. Рахується за ${STATUS_DAYS} днів — тримай форму.`;
  }

  if (elBest) {
    const what = best.added > 0
      ? `${best.reps} × +${best.added} кг`
      : `${best.reps} ${_pluralRaz(best.reps)}`;
    const capNote = best.reps > RM_REPS_CAP ? ` (рахується як ${RM_REPS_CAP})` : "";
    elBest.innerText = `Найкращий підхід за ${STATUS_DAYS} днів: ${what}${capNote} · ${formatDate(best.date)}`;
  }

  card.style.display = "block";
}
// === ПОБУДОВА ГРАФІКА ТРЕНУВАНЬ ===
// Кольори графіків — з токенів design.css (тема перемикається без перезавантаження)
function _chartTheme() {
  const st = getComputedStyle(document.documentElement);
  const v = (name, fb) => st.getPropertyValue(name).trim() || fb;
  return {
    textColor: v("--text-2", "#8a8d93"),
    gridColor: v("--line", "#232429"),
    accent: v("--accent", "#fe9c2d"),
    surface: v("--surface", "#131416"),
    up: v("--up", "#22af6b"),
    tooltipBg: v("--toast-bg", "#2a2b31"),
    font: "Inter, system-ui, sans-serif",
  };
}
function updateChart(workouts, filterValue) {
  const canvas = document.getElementById("progressChart");
  const ctx = canvas.getContext("2d");
  const chartCard = canvas.closest(".chart-card");

  // Усі вправи або порожньо — графіка немає взагалі (раніше тут була порожня картка-підказка)
  if (workouts.length === 0 || !filterValue || filterValue === "none") {
    if (myChartInstance) {
      myChartInstance.destroy();
      myChartInstance = null;
    }
    chartCard.hidden = true;
    return;
  }
  chartCard.hidden = false;

  // Запис і з числом, і з часом у дужках ("50 (0:41.2)"). Оголошено ДО перемикача:
  // раніше const стояв нижче, перемикач звертався до нього завчасно
  // (ReferenceError) — і графік не з'являвся для жодної вправи.
  const dualMetric = _hasDualMetric(workouts[0].count);

  // Перемикач метрики для записів виду "50 (0:41.2)"
  {
    let sw = document.getElementById("metricSwitch");
    if (dualMetric) {
      if (!sw) {
        sw = document.createElement("div");
        sw.id = "metricSwitch";
        sw.className = "metric-switch";
        chartCard.insertBefore(sw, chartCard.firstChild);
      }
      const cur = _metricFor(workouts[0].exercise);
      sw.innerHTML =
        '<button class="metric-btn ' + (cur === "value" ? "active" : "") + '" data-m="value">Результат</button>' +
        '<button class="metric-btn ' + (cur === "time" ? "active" : "") + '" data-m="time">Час</button>';
      sw.style.display = "flex";
      sw.querySelectorAll(".metric-btn").forEach((b) => {
        b.addEventListener("click", () => {
          _setMetricFor(workouts[0].exercise, b.dataset.m);
          renderUI();
        });
      });
    } else if (sw) {
      sw.style.display = "none";
    }
  }
  const chartData = [...workouts].reverse();
  const labels = chartData.map((w) => formatDate(w.date));
  const metricIsTime = dualMetric && _metricFor(workouts[0].exercise) === "time";
  const isRunning = workouts.length > 0 &&
    (isRunningExercise(workouts[0].exercise) || _looksLikeTime(workouts[0].count) || metricIsTime);
  const isShuttle = workouts.length > 0 && workouts[0].exercise.startsWith("Човниковий біг");
  // Якщо більшість записів цієї вправи мають додаткову вагу — це вправа з вагою
  const isWeighted = !isRunning && workouts.length > 0
    && workouts.filter(w => hasAddedWeight(w.count)).length > workouts.length / 2;
  // Одна вісь — одна величина. Раніше «12 (+16 кг)» малювалось як 16 поруч із «15» повторами.
  // Вправа з вагою: лише вага, записи без ваги — розрив лінії.
  // Звичайна вправа: лише повтори, і в записах з вагою теж.
  const dataPoints = chartData.map((w) => {
    if (isRunning) return getChartValue(w.count, w.exercise);
    const weighted = hasAddedWeight(w.count);
    if (isWeighted) return weighted ? getChartValue(w.count, w.exercise) : null;
    return weighted ? parseValue(w.count) : getChartValue(w.count, w.exercise);
  });

  // Знищуємо старий графік при зміні типу (бігові ↔ силові мають різні осі)
  if (myChartInstance) {
    myChartInstance.destroy();
    myChartInstance = null;
  }

  // Одна точка — не динаміка: картку не показуємо, результат і так у журналі
  if (dataPoints.filter((v) => v !== null && !isNaN(v)).length < 2) {
    chartCard.hidden = true;
    return;
  }

  const { textColor, gridColor, accent, surface, tooltipBg, font } = _chartTheme();
  const highlightColor = accent;

  myChartInstance = new Chart(ctx, {
    type: "line",
    data: {
      labels: labels,
      datasets: [
        {
          label: (() => {
            // Красива назва: для "Човниковий біг 6×100м" → "6×100м"
            let prettyName = filterValue;
            if (filterValue && filterValue.startsWith("Човниковий біг ")) {
              prettyName = filterValue.replace("Човниковий біг ", "");
            }
            return isRunning ? `Час: ${prettyName}` : `Динаміка: ${prettyName}`;
          })(),
          data: dataPoints,
          // Лише лінія: без заливки, без згладжування (згладжена крива вигадувала піки між точками)
          borderColor: highlightColor,
          borderWidth: 2,
          pointBackgroundColor: highlightColor,
          pointBorderColor: surface,
          pointBorderWidth: 2,
          pointRadius: dataPoints.length > 30 ? 0 : 4,
          pointHoverRadius: 6,
          pointHoverBorderColor: surface,
          tension: 0,
          fill: false,
          spanGaps: true,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: tooltipBg,
          titleColor: "#ffffff",
          bodyColor: "#ffffff",
          titleFont: { family: font, size: 13, weight: "600" },
          bodyFont: { family: font, size: 13 },
          padding: 10,
          cornerRadius: 10,
          displayColors: false,
          callbacks: isRunning ? {
            label: (ctx) => {
              const t = formatChartTime(ctx.parsed.y, isShuttle);
              return `Час: ${t}`;
            }
          } : {
            // Запис як є: «12 (+16 кг)», «15»
            label: (ctx) => String(chartData[ctx.dataIndex]?.count ?? ctx.parsed.y),
          },
        },
      },
      scales: {
        x: {
          ticks: {
            color: textColor,
            font: { family: font, size: 11 },
            maxRotation: 0,
            autoSkipPadding: 16,
            // На осі — день і місяць, повна дата — у підказці
            callback: (v, i) => String(labels[i] || "").slice(0, 5),
          },
          grid: { display: false },
          border: { display: false },
        },
        y: {
          position: "right",
          border: { display: false },
          ticks: {
            color: textColor,
            font: { family: font, size: 11 },
            maxTicksLimit: 6,
            callback: isRunning
              ? (val) => formatChartTime(val, isShuttle)
              : (isWeighted ? (val) => val + " кг" : undefined),
          },
          grid: { color: gridColor },
          beginAtZero: !isRunning,
          reverse: isShuttle, // менший час = вище на графіку
        },
      },
    },
  });
}
window.renderUI = () => {
  renderPedestal();
  renderGlobalStats();
  renderSportStatus();

  const typeVal = _fType;
  const subVal = _fSub;

  let filterValue = "";
  if (typeVal) {
    filterValue = subVal || typeVal;
  }

  const container = document.getElementById("timelineContainer");
  if (!container) return;

  const filteredWorkouts = filterValue
    ? allWorkouts.filter(w => w.exercise === filterValue ||
        (!subVal && w.exercise.startsWith(filterValue + " ")))
    : [...allWorkouts].slice(0, 50);

  if (filteredWorkouts.length === 0) {
    requestAnimationFrame(() => {
      container.innerHTML = '<div class="empty">Записів не знайдено</div>';
      updateChart([], filterValue || "none");
    });
    return;
  }

  // Розраховуємо, які тренування були особистими рекордами на свій час
  const pbSet = new Set();
  const maxAtTime = {};
  const reversedAll = [...allWorkouts].reverse();
  reversedAll.forEach((w) => {
    let wIndex = calculateIndex(w.count, w.date, w.exercise);
    if (!maxAtTime[w.exercise] || wIndex > maxAtTime[w.exercise]) {
      maxAtTime[w.exercise] = wIndex;
      pbSet.add(w.id);
    }
  });
  _pbSet = pbSet;

  // Журнал по місяцях: день · вправа й деталі · результат. Дотик — панель запису.
  const filtered = filterValue && filterValue !== "none";
  const months = new Map();
  filteredWorkouts.forEach((w, index) => {
    const key = (w.date || "").slice(0, 7);
    if (!months.has(key)) months.set(key, []);

    // Зміна від попереднього — лише коли вибрано одну вправу.
    // Попередній — того ж виду: з вагою порівнюється з вагою, без ваги — без ваги.
    const diff = filtered
      ? _diffInfo(w, filteredWorkouts.slice(index + 1).find((x) => _sameKind(w, x)))
      : null;

    const notes = [];
    if (diff) notes.push(`<span class="${diff.kind ? "text-" + diff.kind : ""}">${escapeHTML(diff.text)}</span>`);
    const rm = STRENGTH_1RM_EX.includes(w.exercise) ? calculate1RM(w.count, w.date) : 0;
    if (rm > 0) notes.push(`1ПМ +${rm} кг`);
    if (w.note) notes.push(escapeHTML(w.note));
    if ((w.videoUrl && isAdmin) || w.resultUrl) notes.push(_LINK_ICON);

    const [, , dd] = (w.date || "").split("-");
    const wd = _weekdayShort(w.date);

    months.get(key).push(`
      <button type="button" class="row" data-entry="${w.id}">
        <span class="row-day"><b>${dd ? parseInt(dd, 10) : "—"}</b><small>${wd}</small></span>
        <span class="row-main">
          <span class="row-src">${escapeHTML(w.exercise)}</span>
          ${notes.length ? `<span class="row-note">${notes.join(" · ")}</span>` : ""}
        </span>
        <span class="row-amt">
          <span class="tnum">${escapeHTML(w.count)}</span>
          ${pbSet.has(w.id) ? '<span class="row-pb">рекорд</span>' : ""}
        </span>
      </button>`);
  });

  let timelineHTML = "";
  months.forEach((rows, key) => {
    timelineHTML += `
      <section class="month">
        <div class="month-head">
          <span class="month-name">${_monthTitle(key)}</span>
          <span class="month-count">${rows.length} ${_pluralRecords(rows.length)}</span>
        </div>
        <div class="month-rows">${rows.join("")}</div>
      </section>`;
  });

  // 🚀 Відкладаємо важкий рендер DOM і графіків до наступного кадру
  requestAnimationFrame(() => {
    container.innerHTML = timelineHTML;
    updateChart(filteredWorkouts, filterValue || "none");
  });
};

// ---- Журнал: допоміжне ----
let _pbSet = new Set();
const _LINK_ICON = '<svg class="row-link" viewBox="0 0 24 24" aria-label="є посилання"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>';
const _MONTHS = ["Січень", "Лютий", "Березень", "Квітень", "Травень", "Червень", "Липень", "Серпень", "Вересень", "Жовтень", "Листопад", "Грудень"];
const _WD = ["нд", "пн", "вт", "ср", "чт", "пт", "сб"];

function _monthTitle(key) {
  const [y, m] = key.split("-").map(Number);
  if (!y || !m) return "Без дати";
  return y === new Date().getFullYear() ? _MONTHS[m - 1] : `${_MONTHS[m - 1]} ${y}`;
}
function _weekdayShort(dateStr) {
  const p = (dateStr || "").split("-").map(Number);
  if (p.length !== 3 || !p[0]) return "";
  return _WD[new Date(p[0], p[1] - 1, p[2]).getDay()];
}
function _pluralRecords(n) {
  const m = n % 100, m1 = n % 10;
  if (m > 10 && m < 20) return "записів";
  if (m1 === 1) return "запис";
  if (m1 > 1 && m1 < 5) return "записи";
  return "записів";
}

// Той самий вид запису: та ж вправа і та ж форма (з додатковою вагою або без)
function _sameKind(a, b) {
  return a.exercise === b.exercise && hasAddedWeight(a.count) === hasAddedWeight(b.count);
}

// Зміна відносно попереднього запису: для бігових менше часу — краще
function _diffInfo(w, prevW) {
  if (!prevW) return null;
  const running = isRunningExercise(w.exercise) || _looksLikeTime(w.count);
  // Підхід з вагою і без — різні величини, різниці немає.
  // Раніше «15» після «12 (+16 кг)» давало «−1» (15 повторів мінус 16 кг).
  const wa = !running && hasAddedWeight(w.count);
  const wb = !running && hasAddedWeight(prevW.count);
  if (wa !== wb) return null;
  if (wa && wb) {
    const kg = Math.round((getChartValue(w.count, w.exercise) - getChartValue(prevW.count, prevW.exercise)) * 100) / 100;
    if (kg > 0) return { text: `+${kg} кг`, kind: "up" };
    if (kg < 0) return { text: `${kg} кг`, kind: "down" };
    // Вага та сама — порівнюємо повтори
    const reps = parseValue(w.count) - parseValue(prevW.count);
    if (reps > 0) return { text: "+" + reps, kind: "up" };
    if (reps < 0) return { text: String(reps), kind: "down" };
    return { text: "без змін", kind: "" };
  }
  const diff = Math.round((getChartValue(w.count, w.exercise) - getChartValue(prevW.count, prevW.exercise)) * 100) / 100;
  if (isRunningExercise(w.exercise)) {
    if (diff < 0) return { text: formatTimeDiff(diff), kind: "up" };
    if (diff > 0) return { text: formatTimeDiff(diff), kind: "down" };
    return { text: "без змін", kind: "" };
  }
  if (diff > 0) return { text: "+" + diff, kind: "up" };
  if (diff < 0) return { text: String(diff), kind: "down" };
  return { text: "без змін", kind: "" };
}

// Безпечне посилання: лише http(s)
function _safeUrl(u) {
  try {
    const url = new URL(String(u));
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
  } catch (e) {
    return "";
  }
}

// Панель запису: деталі, а власнику — «Редагувати» і «Видалити»
function openWorkoutSheet(id) {
  const w = allWorkouts.find((x) => x.id === id);
  if (!w) return;
  // Попередній запис тієї ж вправи (журнал відсортований від нових)
  const i = allWorkouts.indexOf(w);
  const prev = allWorkouts.slice(i + 1).find((x) => _sameKind(w, x));
  const diff = _diffInfo(w, prev);
  const rm = STRENGTH_1RM_EX.includes(w.exercise) ? calculate1RM(w.count, w.date) : 0;
  const video = isAdmin ? _safeUrl(w.videoUrl) : "";
  const result = _safeUrl(w.resultUrl);

  const rows = [
    ["Дата", escapeHTML(formatDate(w.date)) + (_weekdayShort(w.date) ? ", " + _weekdayShort(w.date) : "")],
    _pbSet.has(w.id) ? ["Особистий рекорд", "так, на свій час"] : null,
    diff && prev ? ["Від попереднього", `<span class="${diff.kind ? "text-" + diff.kind : ""}">${escapeHTML(diff.text)}</span> <span class="muted">(${escapeHTML(prev.count)}, ${escapeHTML(formatDate(prev.date))})</span>`] : null,
    rm > 0 ? ["Теоретичний 1ПМ", `+${rm} кг`] : null,
    w.note ? ["Нотатка", escapeHTML(w.note)] : null,
    video ? ["Відео", `<a href="${escapeHTML(video)}" target="_blank" rel="noopener" class="link-btn">Відкрити</a>`] : null,
    result ? ["Результат", `<a href="${escapeHTML(result)}" target="_blank" rel="noopener" class="link-btn">Відкрити</a>`] : null,
  ].filter(Boolean);

  document.getElementById("entrySheetBody").innerHTML = `
    <div class="ent-val tnum">${escapeHTML(w.count)}</div>
    <dl class="ent-meta">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>`;

  const foot = document.getElementById("entrySheetFoot");
  foot.hidden = !isAdmin;
  foot.innerHTML = isAdmin
    ? `<button type="button" class="btn btn-danger" data-act="del">Видалити</button>
       <button type="button" class="btn btn-secondary" data-act="edit">Редагувати</button>`
    : "";
  foot.onclick = (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "edit") window.editEntry(id); // відкриє панель редагування замість цієї
    if (act === "del") {
      window.closeSheet?.();
      window.deleteEntry(id);
    }
  };

  window.openSheet?.("entrySheet", w.exercise);
}

document.getElementById("timelineContainer")?.addEventListener("click", (e) => {
  const row = e.target.closest("[data-entry]");
  if (row) openWorkoutSheet(row.dataset.entry);
});

// === РОЗУМНЕ ЗАВАНТАЖЕННЯ (ПАГІНАЦІЯ) ===
let workoutLimit = 50; // Скільки записів вантажимо за раз
let unsubscribeWorkouts = null;

window.listenToWorkouts = () => {
  // Якщо вже є активний слухач - відписуємось, щоб не дублювати дані
  if (unsubscribeWorkouts) unsubscribeWorkouts();

  const q = query(colRef, orderBy("date", "desc"), limit(workoutLimit));

  unsubscribeWorkouts = onSnapshot(q, (snapshot) => {
    allWorkouts = snapshot.docs.map((d) => migrateWorkout({ id: d.id, ...d.data() }));
    window.allWorkouts = allWorkouts;
    _achCheck();
    if (window.renderAchievementsTab && document.getElementById("tab-achievements")?.classList.contains("active")) {
      window.renderAchievementsTab();
    }

    updateDropdowns();
    renderUI();

    // Логіка показу кнопки "Завантажити ще"
    const loadMoreBtn = document.getElementById("loadMoreBtn");
    if (loadMoreBtn) {
      if (allWorkouts.length === workoutLimit) {
        loadMoreBtn.style.display = "block";
      } else {
        loadMoreBtn.style.display = "none";
      }
    }
    // П'єдестал і вікно статусу — окремі підписки, створюються один раз
    listenToPedestal();
    listenToStatusWindow();

    statusFromSnapshot();
  });
};

// === УСЯ ІСТОРІЯ — ДЛЯ ДОСЯГНЕНЬ ===
// «Архіватор», «Історик», «Одіссея», серії тощо рахуються з усіх записів,
// а не з 50 останніх, що вантажить журнал. Інакше досягнення з'являлись
// і зникали залежно від того, скільки записів підвантажено.
let _allWorkoutsUnsub = null;
window.allWorkoutsFull = null;
function listenToAllWorkouts() {
  if (_allWorkoutsUnsub) return;
  _allWorkoutsUnsub = onSnapshot(
    colRef,
    (snap) => {
      window.allWorkoutsFull = snap.docs.map((d) => migrateWorkout({ id: d.id, ...d.data() }));
      _achCheck();
      if (window.renderAchievementsTab && document.getElementById("tab-achievements")?.classList.contains("active")) {
        window.renderAchievementsTab();
      }
    },
    (err) => console.warn("Досягнення (уся історія):", err),
  );
}
window.listenToAllWorkouts = listenToAllWorkouts;

// «Розблоковано!» — лише власнику і лише коли прийшли ВСІ дані (історія,
// банки, стрільба, архів). З неповними даними старі досягнення вискакували
// як нові.
const _achLoaded = { cans: false, shooting: false, logs: false };
function _achCheck() {
  if (!isAdmin || !window.allWorkoutsFull || !window.checkNewAchievements) return;
  if (!_achLoaded.cans || !_achLoaded.shooting || !_achLoaded.logs) return;
  window.checkNewAchievements(window.allWorkoutsFull);
}

window.loadMoreWorkouts = () => {
  workoutLimit += 50;
  listenToWorkouts();
};

listenToWorkouts();

// === ТРЕКЕР ВІДВІДУВАЧІВ ===
// Один запис = один пристрій: випадковий ID у localStorage. IP — лише поле.
// Раніше ключем був IP: оператор дає одну IP багатьом людям і міняє її одній
// людині, а без відповіді ipapi.co всі гості зливались в один запис «unknown».
{
  const sessionKey = "visitorLogged_" + new Date().toDateString();
  const OWNER_KEY = "visitorOwner"; // пристрій, на якому входив адмін або помічник, — не рахуємо
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* noop */ } };

  // Перший виклик onAuthStateChanged приходить, коли Firebase уже відновив сесію,
  // тож адміна не сплутаємо з гостем навіть на повільному телефоні.
  let firstAuth = true;
  onAuthStateChanged(auth, (user) => {
    const owner = _isOwner(user) || _isCansEditor(user);
    if (owner) lsSet(OWNER_KEY, "1");
    if (!firstAuth) return;
    firstAuth = false;
    if (owner || lsGet(OWNER_KEY) === "1") return;
    if (sessionStorage.getItem(sessionKey)) return;
    logVisit();
  });

  function deviceId() {
    let id = lsGet("visitorId");
    if (!id) {
      id = (window.crypto && crypto.randomUUID)
        ? crypto.randomUUID()
        : Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
      lsSet("visitorId", id);
    }
    return String(id).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 60) || "x" + Date.now().toString(36);
  }

  async function logVisit() {
    try {
      const vid = deviceId();
      let first = Number(lsGet("visitorFirstVisit")) || 0;
      if (!first) { first = Date.now(); lsSet("visitorFirstVisit", String(first)); }

      // IP і місто — додатково: якщо ipapi.co не відповів за 4 с, пишемо без них
      let ip = "unknown", country = "", city = "";
      try {
        const ctl = typeof AbortController === "function" ? new AbortController() : null;
        const tm = setTimeout(() => { if (ctl) ctl.abort(); }, 4000);
        const res = await fetch("https://ipapi.co/json/", ctl ? { signal: ctl.signal } : {});
        clearTimeout(tm);
        if (res.ok) {
          const d = await res.json();
          ip = String(d.ip || "unknown").slice(0, 64);
          country = String(d.country_name || "").slice(0, 80);
          city = String(d.city || "").slice(0, 80);
        }
      } catch (e) { /* без IP */ }

      const ua = navigator.userAgent;
      let device = "Desktop", os = "Unknown", browser = "Unknown";

      if (/Android/i.test(ua)) { os = "Android"; device = "Mobile"; }
      else if (/iPhone|iPad|iPod/i.test(ua)) { os = "iOS"; device = "Mobile"; }
      else if (/Windows/i.test(ua)) os = "Windows";
      else if (/Mac OS/i.test(ua)) os = "macOS";
      else if (/Linux/i.test(ua)) os = "Linux";

      if (/Edg/i.test(ua)) browser = "Edge";
      else if (/OPR|Opera/i.test(ua)) browser = "Opera";
      else if (/Brave/i.test(ua)) browser = "Brave";
      else if (/Chrome/i.test(ua)) browser = "Chrome";
      else if (/Firefox/i.test(ua)) browser = "Firefox";
      else if (/Safari/i.test(ua)) browser = "Safari";

      const verMatch = ua.match(/(Chrome|Firefox|Safari|Edg|Opera|OPR)\/(\d+)/);
      const browserVer = verMatch ? verMatch[2] : "";

      const ref = doc(db, "visitor_logs", "d_" + vid);
      const now = Date.now();

      // Без читання документа: гостям правила НЕ дають читати visitor_logs.
      // merge + increment сам створює запис (visitCount = 1) або додає +1.
      // firstVisit береться з localStorage — однаковий щоразу, тож перезапис безпечний.
      await setDoc(ref, {
        ip, country, city,
        device, os, browser, browserVer,
        screen: window.screen.width + "x" + window.screen.height,
        referrer: (document.referrer || "direct").substring(0, 200),
        isAdmin: false,
        userAgent: ua.substring(0, 250),
        lastVisit: now,
        timestamp: now, // для сортування
        firstVisit: first,
        visitCount: increment(1),
      }, { merge: true });

      sessionStorage.setItem(sessionKey, "1");
    } catch (err) {
      console.warn("Visitor log failed:", err);
    }
  }
}

// Завантаження цілей та глобальної статистики
var _goalsUnsub = null;
var _globalUnsub = null;
var _privateLogsUnsub = null;
var _shootingUnsub = null;
var _cansUnsub = null;

function listenToMeta() {
  // Знімаємо старі слухачі щоб не дублювати
  if (_goalsUnsub) _goalsUnsub();
  if (_globalUnsub) _globalUnsub();
  if (_privateLogsUnsub) _privateLogsUnsub();
  if (_shootingUnsub) _shootingUnsub();
  if (_cansUnsub) { _cansUnsub(); _cansUnsub = null; }

  // Колекція банок — для досягнень. Лише метадані, без фото.
  if (_isOwner(auth.currentUser)) {
    try {
      _cansUnsub = onSnapshot(
        collection(db, "cans"),
        (snap) => {
          window.allCans = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          _achLoaded.cans = true;
          _achCheck();
          if (window.renderAchievementsTab &&
              document.getElementById("tab-achievements")?.classList.contains("active")) {
            window.renderAchievementsTab();
          }
        },
        () => { _achLoaded.cans = true; _achCheck(); },
      );
    } catch (e) { _achLoaded.cans = true; }
  } else {
    window.allCans = [];
  }

  _goalsUnsub = onSnapshot(collection(db, "goals"), (snapshot) => {
    allGoals = {};
    snapshot.docs.forEach((d) => {
      allGoals[d.id] = d.data().value;
    });
    renderUI();
  });

  _globalUnsub = onSnapshot(doc(db, "stats", "global"), (docSnapshot) => {
    if (docSnapshot.exists()) {
      globalStats = docSnapshot.data();
      renderGlobalStats();
    }
  });

  // Стрільба — для досягнень
  if (_isOwner(auth.currentUser)) {
    try {
      const uidS = auth.currentUser.uid;
      _shootingUnsub = onSnapshot(
        query(collection(db, "shooting_logs"), orderBy("timestamp", "desc"), limit(3000)),
        (snap) => {
          window.allShootingLogs = snap.docs
            .map((d) => ({ id: d.id, ...d.data() }))
            .filter((x) => x.userId === uidS);
          _achLoaded.shooting = true;
          _achCheck();
          if (window.renderAchievementsTab &&
              document.getElementById("tab-achievements")?.classList.contains("active")) {
            window.renderAchievementsTab();
          }
        },
        () => { _achLoaded.shooting = true; _achCheck(); },
      );
    } catch (e) { _achLoaded.shooting = true; }
  }

  // Архів — для досягнень. Доступний лише власнику.
  if (_isOwner(auth.currentUser)) {
    try {
      const uid = auth.currentUser.uid;
      _privateLogsUnsub = onSnapshot(
        query(collection(db, "private_logs"), orderBy("timestamp", "desc"), limit(500)),
        (snap) => {
          window.allPrivateLogs = snap.docs
            .map(d => ({ id: d.id, ...d.data() }))
            .filter(l => l.userId === uid);
          _achLoaded.logs = true;
          _achCheck();
          if (window.renderAchievementsTab && document.getElementById("tab-achievements")?.classList.contains("active")) {
            window.renderAchievementsTab();
          }
        },
        (err) => {
          console.error("❌ private_logs listener error:", err);
          _achLoaded.logs = true;
          _achCheck();
        }
      );
    } catch (e) {
      console.error("❌ private_logs setup failed:", e);
      _achLoaded.logs = true;
    }
  } else {
    console.log("⚠️ Not authenticated, skipping private_logs listener");
  }
}
listenToMeta();
let editingId = null; // Змінна, яка пам'ятає, чи ми щось редагуємо

// Функція для очищення форми (Оптимізована)
function clearForm() {
  DOM.workoutCount.value = "";
  DOM.exMin.value = "";
  DOM.exSec.value = "";
  DOM.runDistance.value = "";
  DOM.runMin.value = "";
  DOM.runSec.value = "";
  if (DOM.sprintDistance) DOM.sprintDistance.value = "";
  if (DOM.sprintSec) DOM.sprintSec.value = "";
  DOM.customEx.value = "";
  DOM.customResultStr.value = "";
  DOM.customMin.value = "";
  DOM.customSec.value = "";
  ["customNumVal","customNumUnit","customH","customM","customS",
   "customDist","customDH","customDM","customDS"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });
  const cp = document.getElementById("customPreview");
  if (cp) cp.textContent = "";
  DOM.workoutNote.value = "";
  DOM.workoutVideoUrl.value = "";
  const resultUrlEl = document.getElementById("workoutResultUrl");
  if (resultUrlEl) resultUrlEl.value = "";
  DOM.workoutDate.valueAsDate = new Date();
  // Човниковий
  if (DOM.shuttleMin) DOM.shuttleMin.value = "";
  if (DOM.shuttleSecVal) DOM.shuttleSecVal.value = "";
  if (DOM.shuttleMs) DOM.shuttleMs.value = "";
  const shuttlePreview = document.getElementById("shuttlePreview");
  if (shuttlePreview) shuttlePreview.textContent = "";
  _shuttleUIInit = false; // дозволяємо реінітиалізацію для нового запису

  // Нова форма — найчастіша вправа
  _exPickTouched = false;
  _exPick = _exPickChip = _defaultExercise();
  _renderExChips();
  uiLogic();

  if (DOM.oneRmContainer) DOM.oneRmContainer.style.display = "none";
}

// Скасувати редагування: форма знову для нового запису (панель лишається відкритою —
// її закриває той, хто викликав, якщо треба)
function cancelRecordEdit() {
  editingId = null;
  DOM.saveBtn.innerText = "Зберегти рекорд";
  DOM.cancelEditBtn.style.display = "none";
  const title = document.getElementById("recordSheetTitle");
  if (title) title.textContent = "Новий рекорд";
  clearForm();
}
DOM.cancelEditBtn?.addEventListener("click", () => {
  cancelRecordEdit();
  window.closeSheet?.();
});

// НОВА ФУНКЦІЯ РЕДАГУВАННЯ (Оптимізована)
window.editEntry = (id) => {
  if (!isAdmin) return;
  const workout = allWorkouts.find((w) => w.id === id);
  if (!workout) return;

  editingId = id;
  DOM.workoutDate.value = workout.date;
  DOM.workoutNote.value = workout.note || "";
  DOM.workoutVideoUrl.value = workout.videoUrl || "";
  const resultEl = document.getElementById("workoutResultUrl");
  if (resultEl) resultEl.value = workout.resultUrl || "";

  // Визначаємо базовий тип для мігрованих бігових назв
  let baseType = workout.exercise;
  if (workout.exercise.startsWith("Біг ")) baseType = EX.RUN;
  else if (workout.exercise.startsWith("Спринт ")) baseType = EX.SPRINT;
  else if (workout.exercise.startsWith("Човниковий біг ")) baseType = EX.SHUTTLE;

  if (BASE_EX.includes(baseType)) {
    _exPick = _exPickChip = baseType;
    DOM.customEx.value = "";
  } else {
    // Своя вправа: лічильна форма або «Інше» з типом і результатом з запису
    const g = _guessCustom(workout.exercise, workout.count);
    _exPickChip = workout.exercise;
    if (g.type === "count") {
      _exPick = workout.exercise;
      DOM.customEx.value = "";
    } else {
      _exPick = EX.CUSTOM;
      _applyCustomGuess(g, true);
    }
  }
  _renderExChips();

  // Витягуємо дані
  let countStr = String(workout.count).replace(/,/g, ".");
  let weightMatch = countStr.match(/\(\s*\+?\s*([\d.]+)\s*к?г?\s*\)/i);
  DOM.addWeight.value = weightMatch ? weightMatch[1] : "";

  let tempStr = countStr.replace(/\(\s*\+?\s*[\d.]+\s*к?г?\s*\)/i, "").trim();
  let timeMatch = tempStr.match(/\((.*?)\)/);
  let timeStr = timeMatch ? timeMatch[1] : "";
  let min = "",
    sec = "";

  if (timeStr.includes(":")) {
    let parts = timeStr.split(":");
    if (parts.length === 3) {
      min = String(parseInt(parts[0]) * 60 + parseInt(parts[1]));
      sec = parts[2];
    } else {
      min = parts[0];
      sec = parts[1];
    }
  }
  let valStr = parseFloat(countStr) || "";

  uiLogic();

  if (baseType === EX.RUN) {
    // Підтримка обох форматів: "5 км (25:00)" та "25:00 (5 км)"
    // Дистанція — з результату, а якщо там її немає (старі записи «24:10») — з назви «Біг 5 км»
    let distMatch = countStr.match(/([\d.]+)\s*км/) || workout.exercise.match(/^Біг ([\d.]+) км$/);
    DOM.runDistance.value = distMatch ? distMatch[1] : "";
    // Витягуємо час mm:ss
    let tMatch = countStr.match(/(\d+):(\d+)/);
    if (tMatch) {
      DOM.runMin.value = tMatch[1];
      DOM.runSec.value = tMatch[2];
    }
  } else if (baseType === EX.SPRINT) {
    // "100 м (12.5 с)" або "12.5 с (100 м)"
    let distMatch = countStr.match(/([\d.]+)\s*м/) || workout.exercise.match(/^Спринт ([\d.]+) м$/);
    let secMatch = countStr.match(/([\d.]+)\s*с/);
    if (distMatch) DOM.sprintDistance.value = distMatch[1];
    if (secMatch) DOM.sprintSec.value = secMatch[1];
  } else if (baseType === EX.SHUTTLE) {
    const schemeFromExercise = workout.exercise.replace("Човниковий біг ", "").trim();
    DOM.shuttleScheme.value = schemeFromExercise;
    const newFmt = countStr.match(/^(\d+):(\d+)\.(\d+)/);
    if (newFmt) {
      document.getElementById("shuttleMin").value    = newFmt[1];
      document.getElementById("shuttleSecVal").value = newFmt[2];
      document.getElementById("shuttleMs").value     = newFmt[3];
    } else {
      const oldSec = countStr.match(/([\d.]+)\s*с/);
      if (oldSec) {
        const tot = parseFloat(oldSec[1]);
        document.getElementById("shuttleMin").value    = Math.floor(tot / 60);
        document.getElementById("shuttleSecVal").value = Math.floor(tot % 60);
        document.getElementById("shuttleMs").value     = Math.round((tot % 1) * 100);
      }
    }
    _updateShuttlePreview();
  } else if (_exPick === EX.CUSTOM) {
    // Уже заповнено в _applyCustomGuess
  } else {
    DOM.workoutCount.value = parseFloat(valStr) || "";
    DOM.exMin.value = min;
    DOM.exSec.value = sec;
  }

  DOM.saveBtn.innerText = "Оновити запис";
  DOM.cancelEditBtn.style.display = "flex";
  window.openSheet?.("recordSheet", "Редагування рекорду");

  update1RM();
};

// «+» → Рекорд: завжди чиста форма нового запису
window.openRecordSheet = () => {
  if (editingId) cancelRecordEdit();
  window.openSheet?.("recordSheet", "Новий рекорд");
};

// === 1. THE BUILDER: Валідація та збір даних з форми ===
function buildWorkoutResult(selectType) {
  let exerciseName =
    selectType === "custom"
      ? document.getElementById("customEx").value.trim()
      : selectType;
  let finalResult = "";

  if (selectType === "Біг") {
    const dist = document.getElementById("runDistance").value;
    const minVal = document.getElementById("runMin").value;
    const secVal = document.getElementById("runSec").value;
    if (!dist || (!minVal && !secVal))
      throw new Error("Вкажи відстань та час бігу!");
    // Час первинний, дистанція контекстна
    finalResult = `${minVal || "0"}:${(secVal || "0").padStart(2, "0")} (${dist} км)`;
    exerciseName = `Біг ${dist} км`;
  } else if (selectType === "Спринт") {
    const dist = document.getElementById("sprintDistance").value;
    const sec = document.getElementById("sprintSec").value;
    if (!dist || !sec) throw new Error("Вкажи дистанцію та час!");
    finalResult = `${sec} с (${dist} м)`;
    exerciseName = `Спринт ${dist} м`;
  } else if (selectType === "Човниковий біг") {
    const scheme = _getShuttleScheme();
    const timeStr = _getShuttleTimeStr();
    const totalSec = _getShuttleTotalSec();
    if (!scheme) throw new Error("Вибери схему відрізків!");
    if (totalSec <= 0) throw new Error("Вкажи час (хв:сек.мс)!");
    // Формат: "0:24.50 (4×9м)" — exerciseName: "Човниковий біг 4×9м"
    finalResult = `${timeStr} (${scheme})`;
    exerciseName = `Човниковий біг ${scheme}`;
  } else if (selectType === "custom") {
    const rtype = _currentResType();
    const pad = (v) => String(parseInt(v) || 0).padStart(2, "0");

    if (rtype === "number") {
      const val = document.getElementById("customNumVal").value.trim();
      const unit = document.getElementById("customNumUnit").value.trim();
      if (!val) throw new Error("Вкажи числовий результат!");
      finalResult = unit ? `${val} ${unit}` : val;

    } else if (rtype === "time") {
      const h = parseInt(document.getElementById("customH").value) || 0;
      const m = parseInt(document.getElementById("customM").value) || 0;
      const sc = parseInt(document.getElementById("customS").value) || 0;
      if (h + m + sc === 0) throw new Error("Вкажи час!");
      finalResult = h > 0 ? `${h}:${pad(m)}:${pad(sc)}` : `${m}:${pad(sc)}`;

    } else if (rtype === "dist_time") {
      const dist = document.getElementById("customDist").value.trim();
      const dUnit = document.getElementById("customDistUnit").value.trim() || "км";
      const h = parseInt(document.getElementById("customDH").value) || 0;
      const m = parseInt(document.getElementById("customDM").value) || 0;
      const sc = parseInt(document.getElementById("customDS").value) || 0;
      if (!dist) throw new Error("Вкажи дистанцію!");
      if (h + m + sc === 0) throw new Error("Вкажи час!");
      // Дистанція йде в назву вправи (як у Бігу), результат — чистий час
      finalResult = h > 0 ? `${h}:${pad(m)}:${pad(sc)}` : `${m}:${pad(sc)}`;
      exerciseName = `${exerciseName} ${dist} ${dUnit}`;

    } else {
      const customRes = document.getElementById("customResultStr").value.trim();
      const customMin = document.getElementById("customMin").value;
      const customSec = document.getElementById("customSec").value;
      if (!customRes) throw new Error("Вкажи результат!");
      finalResult =
        customMin || customSec
          ? `${customRes} (${customMin || "0"}:${(customSec || "0").padStart(2, "0")})`
          : customRes;
    }
  } else {
    const count = document.getElementById("workoutCount").value;
    const addW = document.getElementById("addWeight").value;
    const exMin = document.getElementById("exMin").value;
    const exSec = document.getElementById("exSec").value;
    if (!count) throw new Error("Вкажи кількість повторень!");
    if (parseFloat(count) < 0 || parseFloat(addW) < 0)
      throw new Error("Результат не може бути від'ємним!");
    let weightStr = addW ? ` (+${addW} кг)` : "";
    let timeStr =
      exMin || exSec
        ? ` (${exMin || "0"}:${(exSec || "0").padStart(2, "0")})`
        : "";
    finalResult = `${count}${weightStr}${timeStr}`;
  }

  if (selectType === "custom" && exerciseName) {
    // Та сама вправа іншим регістром чи з зайвими пробілами — пишемо як у попередніх записах,
    // щоб «марш-кидок» і «Марш-кидок» не стали двома різними вправами
    exerciseName = exerciseName.replace(/\s+/g, " ").trim();
    const lc = exerciseName.toLocaleLowerCase("uk-UA");
    const same = allWorkouts.find((w) => (w.exercise || "").toLocaleLowerCase("uk-UA") === lc);
    if (same) exerciseName = same.exercise;
  }
  if (!exerciseName) throw new Error("Введіть назву вправи!");

  return { exerciseName, finalResult };
}

// ================================================================
//  НЕСТАНДАРТНІ РЕЗУЛЬТАТИ + ДОПОМІЖНЕ ДЛЯ ФОРМИ
// ================================================================

// Час у дужках: "50 (0:41.2)" -> 41.2 сек; "12 (1:30)" -> 90 сек.
// Не чіпає ваги "5 (+90 кг)" і човниковий "0:24.50 (10×10м)".
function _parenTime(str) {
  const m = String(str || "").match(/^\s*[\d.]+\s*\(\s*(\d+):(\d+(?:\.\d+)?)\s*\)\s*$/);
  if (!m) return 0;
  return parseInt(m[1]) * 60 + parseFloat(m[2]);
}

// Чи має запис і число, і час у дужках — тоді даємо вибір метрики
function _hasDualMetric(countStr) {
  return _parenTime(countStr) > 0;
}

// Яку метрику показувати для вправи: "value" (за замовчуванням) або "time"
function _metricFor(exerciseName) {
  try {
    const saved = JSON.parse(localStorage.getItem("chartMetric") || "{}");
    return saved[exerciseName] || "value";
  } catch (e) { return "value"; }
}
function _setMetricFor(exerciseName, metric) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem("chartMetric") || "{}"); } catch (e) {}
  saved[exerciseName] = metric;
  localStorage.setItem("chartMetric", JSON.stringify(saved));
}

// Чи результат — чистий час ("2:15:50" / "12:30")
function _looksLikeTime(str) {
  return /^\s*\d{1,2}:\d{2}(:\d{2})?\s*$/.test(String(str || ""));
}

let _resType = "number";
function _currentResType() { return _resType; }
function _setResType(type) {
  _resType = type;
  document.querySelectorAll("#resTypeRow .res-type").forEach((b) => b.classList.toggle("active", b.dataset.rtype === type));
  _showResPane();
}

function _initResTypes() {
  const row = document.getElementById("resTypeRow");
  if (!row) return;
  row.querySelectorAll(".res-type").forEach((btn) => {
    btn.addEventListener("click", () => {
      _setResType(btn.dataset.rtype);
      _updateCustomPreview();
    });
  });
  ["customNumVal","customNumUnit","customH","customM","customS",
   "customDist","customDistUnit","customDH","customDM","customDS",
   "customResultStr","customEx"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", _updateCustomPreview);
  });
  _showResPane();
}

function _showResPane() {
  const map = { number: "rtNumber", time: "rtTime", dist_time: "rtDistTime", text: "rtText" };
  Object.values(map).forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = "none";
  });
  const active = document.getElementById(map[_resType]);
  if (active) active.style.display = "block";
}

// Живий підсумок: "Марш-кидок 30 км — 2:15:50"
function _updateCustomPreview() {
  const box = document.getElementById("customPreview");
  if (!box) return;
  const name = (document.getElementById("customEx")?.value || "").trim();
  const pad = (v) => String(parseInt(v) || 0).padStart(2, "0");
  let res = "", suffix = "";

  if (_resType === "number") {
    const v = document.getElementById("customNumVal")?.value.trim();
    const u = document.getElementById("customNumUnit")?.value.trim();
    if (v) res = u ? v + " " + u : v;
  } else if (_resType === "time") {
    const h = parseInt(document.getElementById("customH")?.value) || 0;
    const m = parseInt(document.getElementById("customM")?.value) || 0;
    const sc = parseInt(document.getElementById("customS")?.value) || 0;
    if (h + m + sc > 0) res = h > 0 ? h + ":" + pad(m) + ":" + pad(sc) : m + ":" + pad(sc);
  } else if (_resType === "dist_time") {
    const d = document.getElementById("customDist")?.value.trim();
    const du = document.getElementById("customDistUnit")?.value.trim() || "км";
    const h = parseInt(document.getElementById("customDH")?.value) || 0;
    const m = parseInt(document.getElementById("customDM")?.value) || 0;
    const sc = parseInt(document.getElementById("customDS")?.value) || 0;
    if (d) suffix = " " + d + " " + du;
    if (h + m + sc > 0) res = h > 0 ? h + ":" + pad(m) + ":" + pad(sc) : m + ":" + pad(sc);
  } else {
    res = (document.getElementById("customResultStr")?.value || "").trim();
  }

  box.textContent = (name || res) ? ((name + suffix).trim() + (res ? " — " + res : "")) : "";
}

// Toast замість alert
function showToast(msg, kind) {
  const old = document.getElementById("appToast");
  if (old) old.remove();
  const t = document.createElement("div");
  t.id = "appToast";
  t.className = "app-toast" + (kind === "err" ? " app-toast-err" : "");
  t.textContent = msg;
  document.body.appendChild(t);
  requestAnimationFrame(() => t.classList.add("show"));
  setTimeout(() => {
    t.classList.remove("show");
    setTimeout(() => t.remove(), 300);
  }, 2600);
}
window.showToast = showToast;

// Швидкі кнопки дати
function _initDateChips() {
  document.querySelectorAll(".date-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const d = new Date();
      d.setDate(d.getDate() - (parseInt(btn.dataset.days) || 0));
      const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
      DOM.workoutDate.value = local.toISOString().slice(0, 10);
    });
  });
}

document.addEventListener("DOMContentLoaded", () => {
  _initResTypes();
  _initDateChips();
});

// === 2. THE SAVER: Збереження в базу та оновлення статистики (Атомарна транзакція) ===
async function processWorkoutDB(workoutData, currentEditId) {
  const { exerciseName, date, finalResult, noteValue, videoValue, resultValue } =
    workoutData;

  let isRunning = isRunningExercise(exerciseName) || _looksLikeTime(finalResult);
  let newIndex = calculateIndex(finalResult, date, exerciseName);
  let newValueReps = isRunning ? parseTimeFromCount(finalResult) : parseValue(finalResult);
  let new1RM = isRunning ? 0 : calculate1RM(finalResult, date);

  let currentRecord = pedestalData[exerciseName] || {
    index: 0,
    absoluteMaxReps: 0,
  };
  let isRecord = newIndex > currentRecord.index;
  const goalVal = allGoals[exerciseName];
  let isGoalReached;
  if (isRunning) {
    // Ціль = цільовий час (сек). Досягнута, коли фактичний час <= цілі
    isGoalReached = goalVal && newValueReps > 0 && newValueReps <= parseFloat(goalVal) &&
      (currentRecord.absoluteMaxReps === 0 || currentRecord.absoluteMaxReps > parseFloat(goalVal));
  } else {
    isGoalReached = goalVal &&
      newValueReps >= parseFloat(goalVal) &&
      currentRecord.absoluteMaxReps < parseFloat(goalVal);
  }

  const dataToSave = {
    exercise: exerciseName,
    date,
    count: finalResult,
    note: noteValue,
    videoUrl: videoValue,
    resultUrl: resultValue,
    createdAt: Date.now(), // час створення — для нічних досягнень
  };

  // 🚀 Відкриваємо пакетну транзакцію
  const batch = writeBatch(db);

  // 1. Оновлюємо П'єдестал (додаємо в пакет)
  let shouldUpdatePedestal = isRecord;
  if (!isRecord && !isRunning && newValueReps > currentRecord.absoluteMaxReps) {
    shouldUpdatePedestal = true; // Силові: більше повторень, хоча індекс нижчий
  }

  if (shouldUpdatePedestal && !currentEditId && _pedestalLoaded) {
    const pedestalRef = doc(db, "stats", "pedestal");
    batch.set(
      pedestalRef,
      {
        [exerciseName]: {
          count: isRecord ? finalResult : currentRecord.count,
          date: isRecord ? date : currentRecord.date,
          index: isRecord ? newIndex : currentRecord.index,
          absoluteMaxReps: isRunning
            ? (isRecord ? newValueReps : currentRecord.absoluteMaxReps)
            : Math.max(newValueReps, currentRecord.absoluteMaxReps),
          max1RM: isRecord ? new1RM : currentRecord.max1RM || 0,
        },
      },
      { merge: true },
    );
  }

  const newStat = getStatUpdateData(exerciseName, finalResult);
  const globalStatRef = doc(db, "stats", "global");

  // 2. Редагування старого або створення нового запису
  if (currentEditId) {
    const workoutRef = doc(db, "workouts", currentEditId);
    const oldWorkout = allWorkouts.find((w) => w.id === currentEditId);
    const oldStat = getStatUpdateData(oldWorkout.exercise, oldWorkout.count);

    batch.update(workoutRef, dataToSave); // Оновлюємо тренування

    // Перераховуємо глобальну статистику
    if (oldStat.key === newStat.key) {
      let diff = newStat.val - oldStat.val;
      if (diff !== 0)
        batch.set(
          globalStatRef,
          { [newStat.key]: increment(diff) },
          { merge: true },
        );
    } else {
      batch.set(
        globalStatRef,
        {
          [oldStat.key]: increment(-oldStat.val),
          [newStat.key]: increment(newStat.val),
        },
        { merge: true },
      );
    }
  } else {
    // Створюємо нове посилання з унікальним ID (замість прямого addDoc)
    const newWorkoutRef = doc(colRef);
    dataToSave.createdAt = Date.now();

    batch.set(newWorkoutRef, dataToSave); // Зберігаємо тренування
    batch.set(
      globalStatRef,
      { [newStat.key]: increment(newStat.val) },
      { merge: true },
    ); // Збільшуємо статистику

  }

  // 3. Відправляємо весь пакет ОДНИМ запитом. Без мережі commit чекає сервер
  //    нескінченно, хоча запис уже в локальному кеші й піде сам, — тож форму
  //    тримаємо не довше 2,5 с.
  const res = await _commitFast(batch);

  // Конфеті — лише після збереження і лише якщо бібліотека завантажилась
  // (без мережі її немає, і раніше через це новий рекорд не зберігався взагалі)
  if (!currentEditId && (isRecord || isGoalReached) && typeof window.confetti === "function") {
    try {
      window.confetti({ particleCount: 150, spread: 80, origin: { y: 0.6 }, zIndex: 9999 });
    } catch (e) { /* не критично */ }
  }

  // Редагування може зменшити рекорд або перенести запис в іншу вправу —
  // перераховуємо зачеплені вправи точно, з бази. Новий запис рахується вище
  // інкрементально; перерахунок потрібен, лише якщо п'єдестал ще не завантажився.
  if (currentEditId) {
    const oldW = allWorkouts.find((w) => w.id === currentEditId);
    _recomputePedestal([exerciseName, oldW && oldW.exercise]);
  } else if (!_pedestalLoaded) {
    _recomputePedestal([exerciseName]);
  }
  return res;
}

// "ok" — сервер прийняв; "slow" — немає мережі: запис у кеші, синхронізується сам
async function _commitFast(batch) {
  const p = batch.commit();
  const res = await Promise.race([
    p.then(() => "ok"),
    new Promise((r) => setTimeout(() => r("slow"), 2500)),
  ]);
  if (res === "slow") {
    p.catch((e) => showToast("База не прийняла запис: " + (e.code || e.message), "err"));
  }
  return res;
}

// === 3. THE CONTROLLER: Логіка кліку на кнопку збереження ===
document.getElementById("saveBtn").addEventListener("click", async () => {
  if (!isAdmin) return;

  const date = document.getElementById("workoutDate").value;
  if (!date) {
    alert("Обов'язково вкажіть дату тренування!");
    return;
  }

  try {
    // 1. Делегуємо збір даних
    const { exerciseName, finalResult } = buildWorkoutResult(_exPick);
    const noteValue = document.getElementById("workoutNote").value.trim();
    const videoValue = document.getElementById("workoutVideoUrl").value.trim();
    const resultValue = document.getElementById("workoutResultUrl")?.value.trim() || "";

    // 2. Перевірка дати
    const todayStr = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
      .toISOString().slice(0, 10);
    if (date > todayStr) {
      if (!confirm("Дата " + formatDate(date) + " ще не настала. Все одно зберегти?")) {
        document.getElementById("saveBtn").disabled = false;
        return;
      }
    }

    // 3. Захист від дубля — той самий запис за ту саму дату
    if (!editingId) {
      const dup = allWorkouts.find(
        (w) => w.exercise === exerciseName && w.date === date,
      );
      if (dup) {
        const ok = confirm(
          "За " + formatDate(date) + " вже є запис:\n" +
          exerciseName + " — " + dup.count + "\n\nДодати ще один?",
        );
        if (!ok) {
          document.getElementById("saveBtn").disabled = false;
          return;
        }
      }
    }

    // 4. Блокуємо UI
    document.getElementById("saveBtn").disabled = true;
    setStatus("Збереження…");

    // 5. Делегуємо роботу з базою даних
    const commitRes = await processWorkoutDB(
      { exerciseName, date, finalResult, noteValue, videoValue, resultValue },
      editingId,
    );

    // 6. Очищуємо UI і закриваємо панель
    if (editingId) cancelRecordEdit();
    else clearForm();
    window.closeSheet?.();

    if (commitRes === "slow") flashStatus("Рекорд збережено на телефоні", "warn");
    else flashStatus("Рекорд збережено");
    showToast("Збережено: " + exerciseName + " — " + finalResult +
      (commitRes === "slow" ? " · офлайн: синхронізується, коли буде мережа" : ""));
  } catch (err) {
    if (err.message && !err.code) {
      // Помилки валідації з нашого Builder'а (генеруються через throw new Error)
      showToast(err.message, "err");
    } else if (err.code === "permission-denied") {
      showToast("Доступ заборонено — база відхилила запит", "err");
    } else {
      showToast("Помилка: " + err.message, "err");
    }
    setStatusIdle();
  } finally {
    document.getElementById("saveBtn").disabled = false;
  }
});

// Резервна копія CSV — у бічному меню: «Експорт рекордів» (showExportModal)

// === БЕЗПЕЧНЕ ВИДАЛЕННЯ (Атомарна транзакція) ===
window.deleteEntry = async (id) => {
  if (!isAdmin || !confirm("Видалити цей рекорд?")) return;
  const workout = allWorkouts.find((x) => x.id === id);
  if (workout) {
    try {
      setStatus("Видалення…");

      const batch = writeBatch(db); // Відкриваємо пакетну транзакцію

      const stat = getStatUpdateData(workout.exercise, workout.count);
      const statRef = doc(db, "stats", "global");
      const workoutRef = doc(db, "workouts", id);

      // Додаємо інструкції в пакет (вони ще НЕ відправляються на сервер)
      batch.set(statRef, { [stat.key]: increment(-stat.val) }, { merge: true });
      batch.delete(workoutRef);

      // Виконуємо пакет одним махом (без мережі — не чекаємо сервер довше 2,5 с)
      const res = await _commitFast(batch);

      // Видалений запис міг бути рекордом — перераховуємо цю вправу
      _recomputePedestal([workout.exercise]);

      if (res === "slow") flashStatus("Видалено на телефоні", "warn", 2000);
      else flashStatus("Видалено", "ok", 2000);
    } catch (e) {
      if (e.code === "permission-denied") {
        alert("🛡️ Доступ заборонено! База захищена правилами безпеки.");
      } else {
        alert("Помилка при видаленні: " + e.message);
      }
      flashStatus("Помилка видалення", "err", 4000);
    }
  }
};

// === П'ЄДЕСТАЛ: ТОЧНИЙ ПЕРЕРАХУНОК ===
// Найкращий запис за Силовим індексом + максимум повторів (для силових) або
// найкращий час (для бігових) — незалежно від порядку записів.
function _pedestalEntryFrom(list, exerciseName) {
  const isRunning = isRunningExercise(exerciseName);
  let best = null;
  let maxReps = 0;
  list.forEach((w) => {
    const idx = calculateIndex(w.count, w.date, w.exercise);
    const val = isRunning ? parseTimeFromCount(w.count) : parseValue(w.count);
    if (!isRunning && val > maxReps) maxReps = val;
    if (!best || idx > best.index) best = { w, index: idx, val };
  });
  if (!best) return null;
  return {
    count: best.w.count,
    date: best.w.date,
    index: best.index,
    absoluteMaxReps: isRunning ? best.val : maxReps,
    max1RM: isRunning ? 0 : calculate1RM(best.w.count, best.w.date),
  };
}

// Старі бігові записи лежать у базі як «Біг» / «Спринт» / «Човниковий біг»,
// а в застосунку стають «Біг 5 км» тощо (migrateWorkout)
function _legacyNameFor(name) {
  if (/^Біг /.test(name)) return EX.RUN;
  if (/^Спринт /.test(name)) return EX.SPRINT;
  if (/^Човниковий біг /.test(name)) return EX.SHUTTLE;
  return null;
}

const PEDESTAL_DIRTY_LS = "pedestalDirty";
function _pedestalDirty() {
  try {
    const a = JSON.parse(localStorage.getItem(PEDESTAL_DIRTY_LS) || "[]");
    return Array.isArray(a) ? a : [];
  } catch (e) {
    return [];
  }
}
function _setPedestalDirty(list) {
  try {
    if (list.length) localStorage.setItem(PEDESTAL_DIRTY_LS, JSON.stringify(list));
    else localStorage.removeItem(PEDESTAL_DIRTY_LS);
  } catch (e) { /* noop */ }
}

// Перерахунок лише названих вправ — читає з сервера тільки їхні записи.
// Без мережі не рахуємо з кешу (там лише частина історії й можна зіпсувати
// рекорд) — запам'ятовуємо й доробляємо при наступному відкритті з мережею.
let _pedestalRecalcBusy = null;
async function _recomputePedestal(names) {
  const want = [...new Set([...(names || []), ..._pedestalDirty()].filter(Boolean))];
  if (!want.length || !isAdmin) return;
  if (_pedestalRecalcBusy) {
    await _pedestalRecalcBusy.catch(() => {});
  }
  _pedestalRecalcBusy = (async () => {
    try {
      const update = {};
      for (const name of want) {
        const legacy = _legacyNameFor(name);
        const q = legacy
          ? query(colRef, where("exercise", "in", [name, legacy]))
          : query(colRef, where("exercise", "==", name));
        const snap = await getDocsFromServer(q);
        const list = snap.docs
          .map((d) => migrateWorkout({ id: d.id, ...d.data() }))
          .filter((w) => w.exercise === name);
        update[name] = _pedestalEntryFrom(list, name) || deleteField();
      }
      await setDoc(doc(db, "stats", "pedestal"), update, { merge: true });
      _setPedestalDirty(_pedestalDirty().filter((n) => !want.includes(n)));
    } catch (e) {
      console.warn("Перерахунок п'єдесталу відкладено:", e);
      _setPedestalDirty([...new Set([..._pedestalDirty(), ...want])]);
    }
  })();
  return _pedestalRecalcBusy;
}

// Відкладений перерахунок: власник відкрив сайт або з'явилась мережа
onAuthStateChanged(auth, (user) => {
  if (user && _pedestalDirty().length) setTimeout(() => _recomputePedestal([]), 1500);
});
window.addEventListener("online", () => {
  if (isAdmin && _pedestalDirty().length) _recomputePedestal([]);
});

// === ПОВНИЙ ПЕРЕРАХУНОК (кнопка в ⚙️ «Налаштувати») ===
// Зал Слави + П'єдестал з усієї історії. Без alert і без перезавантаження.
window.syncGlobalStats = async () => {
  if (!isAdmin) return;
  try {
    setStatus("Перерахунок усієї історії…");
    const querySnapshot = await getDocsFromServer(collection(db, "workouts"));
    const allW = querySnapshot.docs.map((d) => migrateWorkout({ id: d.id, ...d.data() }));

    const totals = { Підтягування: 0, Відтискання: 0, Бруси: 0, Біг: 0, otherSets: 0 };
    const byEx = {};
    allW.forEach((w) => {
      const st = getStatUpdateData(w.exercise, w.count);
      totals[st.key] = (totals[st.key] || 0) + st.val;
      (byEx[w.exercise] = byEx[w.exercise] || []).push(w);
    });
    const newPedestal = {};
    Object.keys(byEx).forEach((ex) => {
      const entry = _pedestalEntryFrom(byEx[ex], ex);
      if (entry) newPedestal[ex] = entry;
    });

    await setDoc(doc(db, "stats", "global"), totals, { merge: true });
    await setDoc(doc(db, "stats", "pedestal"), newPedestal);
    _setPedestalDirty([]);
    setStatusIdle();
    showToast("Рекорди перераховано: " + allW.length + " записів");
  } catch (e) {
    console.error("Перерахунок:", e);
    setStatusIdle();
    showToast(e && e.code === "unavailable" ? "Потрібна мережа для перерахунку" : "Помилка перерахунку: " + (e.code || e.message), "err");
  }
};
// SERVICE WORKER
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("./sw.js")
      .then((reg) => {
        console.log("[SW] Registered, scope:", reg.scope);
        reg.update();
      })
      .catch((err) => console.error("[SW] Registration failed:", err));
  });
}

// === PWA INSTALL PROMPT ===
let _deferredInstall = null;

// Перевіряємо чи встановлено (standalone) — одразу ховаємо кнопку
function _isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches
    || window.navigator.standalone === true
    || document.referrer.includes("android-app://");
}

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  _deferredInstall = e;
  console.log("[PWA] Install prompt ready");
});

window.addEventListener("appinstalled", () => {
  console.log("[PWA] Installed");
  _deferredInstall = null;
  const row = document.getElementById("setInstallRow");
  if (row) row.hidden = true;
});

// Браузер не дає кнопку встановлення сам — інструкція в нижній панелі
const INSTALL_STEPS = {
  ios: ["Натисни «Поділитися» внизу екрана.", "Вибери «На екран „Додому“».", "Підтверди «Додати»."],
  android: ["Відкрий меню браузера — три крапки вгорі праворуч.", "Вибери «Встановити додаток» або «Додати на головний екран».", "Підтверди встановлення."],
  other: ["Відкрий меню браузера.", "Вибери «Встановити додаток» або «Додати на головний екран»."],
};
function _showInstallHelp() {
  const ua = navigator.userAgent;
  const kind = /iPhone|iPad|iPod/.test(ua) ? "ios" : /Android/.test(ua) ? "android" : "other";
  const list = document.getElementById("installSteps");
  if (list) {
    list.innerHTML = "";
    INSTALL_STEPS[kind].forEach((t) => {
      const li = document.createElement("li");
      li.textContent = t;
      list.appendChild(li);
    });
  }
  const hint = document.getElementById("installHint");
  if (hint) {
    hint.hidden = kind !== "android";
    hint.textContent = "Немає такого пункту — онови сторінку й спробуй ще раз за кілька секунд.";
  }
  window.openSheet?.("installSheet");
}

document.addEventListener("DOMContentLoaded", () => {
  const row = document.getElementById("setInstallRow");
  if (!row) return;

  // Запущено як встановлений додаток — рядок не потрібен
  if (_isStandalone()) {
    row.hidden = true;
    return;
  }

  row.addEventListener("click", async () => {
    if (!_deferredInstall) {
      _showInstallHelp();
      return;
    }
    // Нативне вікно встановлення Chrome / Edge / Brave
    _deferredInstall.prompt();
    const { outcome } = await _deferredInstall.userChoice;
    console.log("[PWA] User choice:", outcome);
    if (outcome === "accepted") {
      _deferredInstall = null;
      row.hidden = true;
    }
  });
});
function calculateSobriety(sober) {
  const alcoholStart = _dayToDate(sober.alcohol);
  const smokingStart = _dayToDate(sober.smoking);

  function getDiff(startDate) {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const diffTime = today.getTime() - startDate.getTime();
    const totalDays = Math.round(diffTime / (1000 * 60 * 60 * 24));

    let years = today.getFullYear() - startDate.getFullYear();
    let months = today.getMonth() - startDate.getMonth();
    let days = today.getDate() - startDate.getDate();

    if (days < 0) {
      months--;
      const prevMonth = new Date(today.getFullYear(), today.getMonth(), 0);
      days += prevMonth.getDate();
    }
    if (months < 0) {
      years--;
      months += 12;
    }

    // Допоміжна функція для слів (рік/роки/років)
    function getWord(num, w1, w2, w5) {
      let n = Math.abs(num) % 100;
      let n1 = n % 10;
      if (n > 10 && n < 20) return w5;
      if (n1 > 1 && n1 < 5) return w2;
      if (n1 === 1) return w1;
      return w5;
    }

    let text = "";
    if (years > 0) text += `${years}${getWord(years, "р", "р", "р")} `;
    if (months > 0) text += `${months}${getWord(months, "м", "м", "м")} `;
    text += `${days}${getWord(days, "д", "д", "д")}`;

    return { detailed: text.trim(), total: totalDays };
  }

  const alc = getDiff(alcoholStart);
  const smk = getDiff(smokingStart);

  const days = (n) => {
    const m = Math.abs(n) % 100, m1 = m % 10;
    const w = m > 10 && m < 20 ? "днів" : m1 > 1 && m1 < 5 ? "дні" : m1 === 1 ? "день" : "днів";
    return `${n.toLocaleString("uk-UA")} ${w}`;
  };

  document.getElementById("soberAlcohol").innerText = alc.detailed;
  document.getElementById("soberAlcoholDays").innerText = days(alc.total);

  document.getElementById("soberSmoking").innerText = smk.detailed;
  document.getElementById("soberSmokingDays").innerText = days(smk.total);
}

// === ДАТИ ВІДЛІКУ: «Тренуюсь з», «Без алкоголю з», «Без куріння з» ===
// Бачать усі: stats/profile { trainingSince, sober: { alcohol, smoking } | null — «Чистий» сховано від гостей }.
// Лише власнику: private_settings/profile { soberAlcohol, soberSmoking, soberPublic } — дати тверезості
// живуть тут, а в загальнодоступний документ копіюються, лише поки «Чистий» відкритий гостям.
// Документів ще немає — дати, що раніше були вписані в код.
const PROFILE_DEFAULTS = { trainingSince: "2023-01-21", soberAlcohol: "2023-08-24", soberSmoking: "2024-08-24" };
let _profilePub = null;
let _profilePubLoaded = false;
let _profilePriv = null;
let _profilePrivUnsub = null;

function _validDay(v) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d && y >= 1950 ? v : null;
}
function _dayToDate(v) {
  const [y, m, d] = String(v).split("-").map(Number);
  return new Date(y, m - 1, d);
}
function _dayLabel(v) {
  const [y, m, d] = String(v).split("-");
  return d + "." + m + "." + y;
}
function _todayDay() {
  const n = new Date();
  return n.getFullYear() + "-" + String(n.getMonth() + 1).padStart(2, "0") + "-" + String(n.getDate()).padStart(2, "0");
}

// Що показувати: власнику — усе (тверезість з приватного документа), гостям — лише загальнодоступне
function _profile() {
  const pub = _profilePub || {};
  const priv = (isAdmin && _profilePriv) || {};
  const pubSober = pub.sober && typeof pub.sober === "object" ? pub.sober : null;
  const soberPublic = isAdmin && typeof priv.soberPublic === "boolean" ? priv.soberPublic : pub.sober !== null;
  const sober = isAdmin || pub.sober !== null
    ? {
        alcohol: _validDay(priv.soberAlcohol) || _validDay(pubSober && pubSober.alcohol) || PROFILE_DEFAULTS.soberAlcohol,
        smoking: _validDay(priv.soberSmoking) || _validDay(pubSober && pubSober.smoking) || PROFILE_DEFAULTS.soberSmoking,
      }
    : null;
  return { trainingSince: _validDay(pub.trainingSince) || PROFILE_DEFAULTS.trainingSince, sober, soberPublic };
}

// Поки дати не прийшли з бази — «…» і без «Чистий»: інакше на мить блиснули б старі дати
// або розділ, схований від гостей
function _renderCounters() {
  const p = _profile();
  const ready = _profilePubLoaded;
  if (ready) calculateExperience(p.trainingSince);
  const show = ready && !!p.sober;
  const head = document.getElementById("soberHead");
  const card = document.getElementById("soberCard");
  if (head) head.hidden = !show;
  if (card) card.hidden = !show;
  const note = document.getElementById("soberNote");
  if (note) note.hidden = !(show && isAdmin && !p.soberPublic);
  if (show) calculateSobriety(p.sober);
}

// Налаштування → Головна (лише власнику)
function _renderHomeSettings() {
  const card = document.getElementById("setHomeCard");
  if (!card || card.hidden) return;
  const p = _profile();
  const today = _todayDay();
  const put = (id, v) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.min = "1950-01-01";
    el.max = today;
    if (document.activeElement !== el) el.value = v || "";
    _showDateVal(el);
  };
  put("setTrainingSince", p.trainingSince);
  put("setSoberAlcohol", p.sober && p.sober.alcohol);
  put("setSoberSmoking", p.sober && p.sober.smoking);
  const sw = document.getElementById("setSoberPublic");
  if (sw) sw.checked = p.soberPublic;
  const sub = document.getElementById("setSoberSub");
  if (sub) sub.textContent = p.soberPublic ? "Бачать усі" : "Бачиш лише ти";
}

function _onProfileChange() {
  _renderCounters();
  _renderHomeSettings();
  // Досягнення тверезості рахуються від тієї ж дати; сховано від гостей — і їх гостям не видно
  const p = _profile();
  window.__soberSince = p.sober ? p.sober.alcohol : null;
  window.__soberHidden = !p.sober;
  if (window.renderAchievementsTab && document.getElementById("tab-achievements")?.classList.contains("active")) {
    window.renderAchievementsTab();
  }
}

onSnapshot(
  doc(db, "stats", "profile"),
  (snap) => {
    _profilePub = snap.exists() ? snap.data() || {} : null;
    _profilePubLoaded = true;
    _onProfileChange();
  },
  (err) => {
    console.warn("Дати відліку:", err);
    _profilePubLoaded = true;
    _onProfileChange();
  },
);
// Без мережі й без кешу документ може не прийти — тоді за 2,5 с показуємо те, що є
setTimeout(() => {
  if (!_profilePubLoaded) {
    _profilePubLoaded = true;
    _onProfileChange();
  }
}, 2500);
_renderCounters();

function _listenProfilePrivate(on) {
  if (on && !_profilePrivUnsub) {
    _profilePrivUnsub = onSnapshot(
      doc(db, "private_settings", "profile"),
      (snap) => {
        _profilePriv = snap.exists() ? snap.data() || {} : null;
        _onProfileChange();
      },
      (err) => console.warn("Дати тверезості (лише власнику):", err),
    );
  } else if (!on && _profilePrivUnsub) {
    _profilePrivUnsub();
    _profilePrivUnsub = null;
    _profilePriv = null;
  }
}

async function _saveProfileBatch(batch) {
  try {
    const res = await _commitFast(batch);
    showToast(res === "slow" ? "Збережено на телефоні — дійде, щойно з'явиться мережа" : "Збережено");
  } catch (e) {
    console.warn("Дати відліку:", e);
    showToast(e && e.code === "permission-denied" ? "Немає доступу — онови правила Firestore" : "Не вдалося зберегти: " + (e.code || e.message), "err");
    _renderHomeSettings();
  }
}

// Видиме значення рядка дати — «дд.мм.рррр» незалежно від мови браузера
function _showDateVal(input) {
  const out = document.getElementById(input.id + "Val");
  if (out) out.textContent = _validDay(input.value) ? _dayLabel(input.value) : "—";
}

// Поле назад до збереженого значення (навіть якщо воно ще у фокусі)
function _revertProfileInput(input) {
  const p = _profile();
  const field = input.dataset.field;
  input.value = field === "trainingSince" ? p.trainingSince : p.sober ? p.sober[field === "soberAlcohol" ? "alcohol" : "smoking"] : "";
  _showDateVal(input);
}

async function _saveProfileDate(input) {
  if (!isAdmin) return;
  const v = _validDay(input.value);
  if (!v) {
    showToast("Вибери дату", "err");
    _revertProfileInput(input);
    return;
  }
  if (v > _todayDay()) {
    showToast("Дата не може бути в майбутньому", "err");
    _revertProfileInput(input);
    return;
  }
  _showDateVal(input);
  const p = _profile();
  const now = Date.now();
  const batch = writeBatch(db);
  if (input.dataset.field === "trainingSince") {
    batch.set(doc(db, "stats", "profile"), { trainingSince: v, updatedAt: now }, { merge: true });
  } else {
    const sober = Object.assign({}, p.sober, input.dataset.field === "soberAlcohol" ? { alcohol: v } : { smoking: v });
    batch.set(doc(db, "private_settings", "profile"),
      { soberAlcohol: sober.alcohol, soberSmoking: sober.smoking, soberPublic: p.soberPublic, updatedAt: now }, { merge: true });
    if (p.soberPublic) batch.set(doc(db, "stats", "profile"), { sober, updatedAt: now }, { merge: true });
  }
  await _saveProfileBatch(batch);
}

async function _saveSoberPublic(on) {
  if (!isAdmin) return;
  const p = _profile();
  const now = Date.now();
  const batch = writeBatch(db);
  batch.set(doc(db, "private_settings", "profile"),
    { soberAlcohol: p.sober.alcohol, soberSmoking: p.sober.smoking, soberPublic: on, updatedAt: now }, { merge: true });
  batch.set(doc(db, "stats", "profile"), { sober: on ? p.sober : null, updatedAt: now }, { merge: true });
  await _saveProfileBatch(batch);
}

// === СИСТЕМА ВІДСТЕЖЕННЯ ВАГИ (ВКЛАДКА 3) ===
const weightColRef = collection(db, "weight");
let allWeights = [];
let weightChartInstance = null;

// Встановлюємо сьогоднішню дату у формі ваги за замовчуванням
const weightDateInput = document.getElementById("weightDate");
if (weightDateInput) weightDateInput.valueAsDate = new Date();
// --- АВТОЗБЕРЕЖЕННЯ ЗРОСТУ ЯК СТАЛОЇ ---
const heightInput = document.getElementById("userHeight");
if (heightInput) {
  // 1. При завантаженні дістаємо зріст із пам'яті браузера
  const savedHeight = localStorage.getItem("userHeight");
  if (savedHeight) heightInput.value = savedHeight;

  // 2. Зберігаємо миттєво, щойно ти змінюєш цифру
  heightInput.addEventListener("input", (e) => {
    localStorage.setItem("userHeight", e.target.value);
    // Одразу перераховуємо ІМТ без необхідності тиснути "Зберегти"
    renderWeightUI();
  });
}

// Значення заміру: новий формат — плоский, старий — вкладений у measurements
const BODY_KEYS = ["neck", "shoulders", "chest", "waist", "bicep", "thigh", "calf", "forearm"];
function _measVal(w, key) {
  if (!w) return 0;
  if (w[key] !== undefined && parseFloat(w[key]) > 0) return parseFloat(w[key]);
  if (w.measurements && parseFloat(w.measurements[key]) > 0) return parseFloat(w.measurements[key]);
  return 0;
}

// === ПРИВАТНІ ЗАМІРИ ===
// Лежать ОКРЕМО в колекції weight_private (правило: лише авторизований).
// Колекцію weight читають усі відвідувачі, тому там цих полів бути не повинно.
const PRIVATE_WEIGHT_KEYS = ["penisLength", "penisGirth"];
let _privWeights = {};        // id запису ваги -> { penisLength, penisGirth, date }
let _privWeightUnsub = null;
let _privMigrationDone = false;
let _privRulesWarned = false;

// Старі записи, ще не перенесені: поле прямо в документі або у вкладеному measurements
function _legacyPrivVal(w, key) {
  if (!w) return 0;
  if (parseFloat(w[key]) > 0) return parseFloat(w[key]);
  if (w.measurements && parseFloat(w.measurements[key]) > 0) return parseFloat(w.measurements[key]);
  return 0;
}
function _privValFor(id, w, key) {
  const p = _privWeights[id];
  if (p && parseFloat(p[key]) > 0) return parseFloat(p[key]);
  return _legacyPrivVal(w, key);
}
// Найсвіжіші відомі приватні заміри
function _latestPrivVals() {
  const res = {};
  PRIVATE_WEIGHT_KEYS.forEach((k) => {
    let best = null;
    Object.values(_privWeights).forEach((p) => {
      const v = parseFloat(p && p[k]);
      const d = String((p && p.date) || "");
      if (v > 0 && (!best || d > best.date)) best = { v, date: d };
    });
    allWeights.forEach((w) => {
      const v = _legacyPrivVal(w, k);
      const d = String(w.date || "");
      if (v > 0 && (!best || d > best.date)) best = { v, date: d };
    });
    if (best) res[k] = best.v;
  });
  return res;
}

function _warnPrivRules() {
  if (_privRulesWarned) return;
  _privRulesWarned = true;
  setStatus("Додай правило weight_private у Firestore", "err");
  if (window.showToast) window.showToast("Немає доступу до weight_private — додай правило у Firestore", "err");
}

window.listenToPrivateWeight = () => {
  if (_privWeightUnsub) { _privWeightUnsub(); _privWeightUnsub = null; }
  _privWeights = {};
  if (!_isOwner(auth.currentUser)) return;
  _privWeightUnsub = onSnapshot(
    collection(db, "weight_private"),
    (snap) => {
      const map = {};
      snap.docs.forEach((d) => { map[d.id] = d.data(); });
      _privWeights = map;
      if (window.autofillWeightForm) window.autofillWeightForm();
    },
    (err) => {
      console.warn("weight_private:", err && err.code);
      if (err && err.code === "permission-denied") _warnPrivRules();
    },
  );
  _migratePrivateWeight();
};

// Одноразовий перенос приватних полів зі старих публічних записів у weight_private.
// Запис у weight_private і видалення з weight — в одному батчі: або обидва, або нічого.
const PRIV_CHECK_KEY = "privWeightCheckedAt";
async function _migratePrivateWeight() {
  if (_privMigrationDone || !_isOwner(auth.currentUser)) return;
  _privMigrationDone = true;
  // Повна перевірка раз на 7 днів — щоб не читати всю колекцію ваги при кожному вході
  const lastCheck = parseInt(localStorage.getItem(PRIV_CHECK_KEY) || "0");
  if (Date.now() - lastCheck < 7 * 86400000) return;
  try {
    const snap = await getDocs(weightColRef);
    const jobs = [];
    snap.docs.forEach((d) => {
      const data = d.data();
      const nested = data.measurements || {};
      const priv = {};
      const del = {};
      PRIVATE_WEIGHT_KEYS.forEach((k) => {
        if (data[k] !== undefined) {
          if (parseFloat(data[k]) > 0) priv[k] = parseFloat(data[k]);
          del[k] = deleteField();
        }
        if (nested[k] !== undefined) {
          if (parseFloat(nested[k]) > 0 && !(k in priv)) priv[k] = parseFloat(nested[k]);
          del["measurements." + k] = deleteField();
        }
      });
      if (Object.keys(del).length) jobs.push({ ref: d.ref, id: d.id, date: data.date || "", priv, del });
    });
    if (!jobs.length) {
      localStorage.setItem(PRIV_CHECK_KEY, String(Date.now()));
      return;
    }

    for (let i = 0; i < jobs.length; i += 200) {
      const batch = writeBatch(db);
      jobs.slice(i, i + 200).forEach((j) => {
        if (Object.keys(j.priv).length) {
          batch.set(doc(db, "weight_private", j.id),
            { ...j.priv, date: j.date, migratedAt: Date.now() }, { merge: true });
        }
        batch.update(j.ref, j.del);
      });
      await batch.commit();
    }
    localStorage.setItem(PRIV_CHECK_KEY, String(Date.now()));
    const moved = jobs.filter((j) => Object.keys(j.priv).length).length;
    console.log("🔒 weight -> weight_private: очищено", jobs.length, "записів, перенесено", moved);
    if (moved && window.showToast) window.showToast("Приватні заміри перенесено в захищену колекцію (" + moved + ")");
  } catch (e) {
    _privMigrationDone = false;
    console.warn("Private weight migration:", e);
    if (e && e.code === "permission-denied") _warnPrivRules();
  }
}

// --- АВТОЗАПОВНЕННЯ ФОРМИ З ОСТАННЬОГО ЗВАЖУВАННЯ ---
window.autofillWeightForm = (force) => {
  if (!allWeights || allWeights.length === 0) return;
  // У режимі редагування форма показує сам запис — не чіпаємо
  if (_editingWeightId) return;

  // Нова вага й заміри: останні значення — лише сірою підказкою в полі.
  // Раніше вони підставлялись значенням і зберігались у новий запис як сьогоднішні,
  // тож карта пропорцій порівнювала копію з копією.
  // force — відкриття форми для нового запису: очищаємо введене раніше.
  const hint = (el, v) => {
    if (!el) return;
    el.placeholder = v > 0 ? String(v) : "—";
    if (force) el.value = "";
  };

  Object.entries(WEIGHT_FIELD_MAP).forEach(([id, key]) => {
    // Для кожного заміру — найсвіжіший запис, де він є
    const rec = allWeights.find((w) => _measVal(w, key) > 0);
    hint(document.getElementById(id), rec ? _measVal(rec, key) : 0);
  });

  // Приватні — тільки адміну, з weight_private
  if (isAdmin) {
    const priv = _latestPrivVals();
    [["mPenisLength", "penisLength"], ["mPenisGirth", "penisGirth"]].forEach(([id, key]) => {
      hint(document.getElementById(id), priv[key] || 0);
    });
  }

  // Вага — теж підказкою: без введеної ваги запис не збережеться, випадкового дубля не буде
  const wRec = allWeights.find((w) => parseFloat(w.weight) > 0);
  hint(document.getElementById("weightValue"), wRec ? parseFloat(wRec.weight) : 0);

  // Зріст майже не змінюється і потрібен для ІМТ — лишається значенням
  const heightEl = document.getElementById("userHeight");
  const hRec = allWeights.find((w) => parseFloat(w.height) > 0);
  if (heightEl && (force || !heightEl.value) && hRec) {
    heightEl.value = parseFloat(hRec.height);
    localStorage.setItem("userHeight", hRec.height);
  }
};

// Поле форми → ключ заміру
const WEIGHT_FIELD_MAP = {
  mNeck: "neck", mShoulders: "shoulders", mChest: "chest", mWaist: "waist",
  mBicep: "bicep", mThigh: "thigh", mCalf: "calf", mForearm: "forearm",
};

// Збереження нової ваги
const saveWeightBtn = document.getElementById("saveWeightBtn");
if (saveWeightBtn) {
  saveWeightBtn.addEventListener("click", async () => {
    if (!isAdmin) return;

    const date = document.getElementById("weightDate").value;
    const weight = parseFloat(document.getElementById("weightValue").value);
    const heightVal = document.getElementById("userHeight").value;

    // Число з поля або 0, якщо порожньо
    const num = (id) => {
      const v = parseFloat(String(document.getElementById(id)?.value || "").replace(",", "."));
      return v > 0 ? v : 0;
    };
    // Заміри тіла. У документ потрапляють лише заповнені поля:
    // раніше порожні писались нулями (height: 0, neck: 0…) у кожен запис.
    const measurements = {
      neck: num("mNeck"),
      shoulders: num("mShoulders"),
      chest: num("mChest"),
      waist: num("mWaist"),
      bicep: num("mBicep"),
      thigh: num("mThigh"),
      calf: num("mCalf"),
      forearm: num("mForearm"),
      height: num("userHeight"),
    };
    // Приватні — НЕ в публічний документ
    const priv = {
      penisLength: num("mPenisLength"),
      penisGirth: num("mPenisGirth"),
    };
    // Новий запис: лише заповнене. Редагування: очищене поле видаляється з документа.
    const pick = (obj, editing) => {
      const out = {};
      Object.entries(obj).forEach(([k, v]) => {
        if (v > 0) out[k] = v;
        else if (editing) out[k] = deleteField();
      });
      return out;
    };

    if (heightVal) localStorage.setItem("userHeight", heightVal);

    if (!date || isNaN(weight) || weight <= 0) {
      alert("Вкажіть правильну дату та вагу (більше 0)!");
      return;
    }

    try {
      setStatus("Збереження даних тіла…");

      const editing = !!_editingWeightId;
      const dataToWrite = {
        date: date,
        weight: weight,
        ...pick(measurements, editing),
        updatedAt: Date.now(),
      };

      let savedId;
      if (editing) {
        // Режим редагування — оновлюємо існуючий запис.
        // Форма заповнена з плоских полів або старого вкладеного measurements —
        // тепер усе плоско, тож вкладений об'єкт прибираємо (інакше очищене поле поверталось би з нього).
        // Заодно прибираємо приватні поля, якщо вони лишились у старому документі.
        savedId = _editingWeightId;
        await setDoc(doc(db, "weight", savedId), {
          ...dataToWrite,
          measurements: deleteField(),
          penisLength: deleteField(),
          penisGirth: deleteField(),
        }, { merge: true });
        _editingWeightId = null;
        const saveBtn2 = document.getElementById("saveWeightBtn");
        if (saveBtn2) saveBtn2.textContent = "Зберегти дані тіла";
        document.getElementById("cancelWeightEditBtn")?.remove();
        const wTitle = document.getElementById("weightSheetTitle");
        if (wTitle) wTitle.textContent = "Вага й заміри";
      } else {
        // Новий запис
        const ref = await addDoc(weightColRef, { ...dataToWrite, createdAt: Date.now() });
        savedId = ref.id;
      }

      // Приватні заміри — окремо, у захищену колекцію з тим самим id
      if (priv.penisLength > 0 || priv.penisGirth > 0 || _privWeights[savedId]) {
        try {
          await setDoc(doc(db, "weight_private", savedId),
            { ...pick(priv, !!_privWeights[savedId]), date: date, updatedAt: Date.now() }, { merge: true });
        } catch (e) {
          console.warn("weight_private save:", e);
          if (e && e.code === "permission-denied") {
            _privRulesWarned = false;
            _warnPrivRules();
            alert("Вагу збережено, а приватні заміри — ні: немає доступу до weight_private. Додай правило у Firestore і збережи ще раз.");
          } else {
            alert("Вагу збережено, а приватні заміри — ні: " + (e && e.message ? e.message : e));
          }
        }
      }

      document.getElementById("weightValue").value = "";
      // Очищення полів замірів
      [
        "mNeck",
        "mShoulders",
        "mChest",
        "mWaist",
        "mBicep",
        "mThigh",
        "mCalf",
        "mForearm",
      ].forEach((id) => {
        document.getElementById(id).value = "";
      });

      window.closeSheet?.();
      flashStatus("Дані тіла оновлено");
    } catch (err) {
      setStatusIdle();
      alert("Помилка: " + err.message);
    }
  });
}

// Функція видалення запису ваги
window.deleteWeightEntry = async (id) => {
  if (!isAdmin) return;
  if (confirm("Точно видалити цей запис ваги?")) {
    try {
      await deleteDoc(doc(db, "weight", id));
      // Приватна частина запису (якщо є)
      try { await deleteDoc(doc(db, "weight_private", id)); } catch (e) { /* немає доступу або документа */ }
    } catch (err) {
      if (err.code === "permission-denied") {
        alert("🛡️ Доступ заборонено! База захищена правилами безпеки.");
      } else {
        alert("Помилка при видаленні: " + err.message);
      }
    }
  }
};

// Редагування запису ваги — заповнює форму та прокручує до неї
let _editingWeightId = null;
window.editWeightEntry = (id) => {
  if (!isAdmin) return;
  const entry = allWeights.find(w => w.id === id);
  if (!entry) return;

  _editingWeightId = id;

  // Заповнюємо форму
  const weightDateEl = document.getElementById("weightDate");
  if (weightDateEl) weightDateEl.value = entry.date;

  const weightValueEl = document.getElementById("weightValue");
  if (weightValueEl) weightValueEl.value = entry.weight || "";

  const heightEl = document.getElementById("userHeight");
  if (heightEl && entry.height) heightEl.value = entry.height;

  // Порожнє поле в редагуванні — заміру в цьому записі немає (без підказок з інших записів)
  if (weightValueEl) weightValueEl.placeholder = "—";
  Object.entries(WEIGHT_FIELD_MAP).forEach(([elId, key]) => {
    const el = document.getElementById(elId);
    const v = _measVal(entry, key);
    if (el) {
      el.value = v > 0 ? v : "";
      el.placeholder = "—";
    }
  });
  // Приватні — з weight_private
  [["mPenisLength", "penisLength"], ["mPenisGirth", "penisGirth"]].forEach(([elId, key]) => {
    const el = document.getElementById(elId);
    const v = _privValFor(id, entry, key);
    if (el) {
      el.value = v > 0 ? v : "";
      el.placeholder = "—";
    }
  });

  // Показуємо кнопку "Скасувати" і міняємо текст кнопки збереження
  const saveBtn = document.getElementById("saveWeightBtn");
  if (saveBtn) saveBtn.textContent = "Оновити запис";

  let cancelBtn = document.getElementById("cancelWeightEditBtn");
  if (!cancelBtn) {
    cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.id = "cancelWeightEditBtn";
    cancelBtn.className = "btn btn-secondary btn-block";
    cancelBtn.textContent = "Скасувати редагування";
    cancelBtn.addEventListener("click", () => {
      cancelWeightEdit();
      window.closeSheet?.();
    });
    saveBtn?.parentNode?.insertBefore(cancelBtn, saveBtn.nextSibling);
  }

  window.openSheet?.("weightSheet", "Редагування заміру");
};

// Вийти з редагування ваги: форма знову для нового запису з останніми замірами
function cancelWeightEdit() {
  _editingWeightId = null;
  const saveBtn = document.getElementById("saveWeightBtn");
  if (saveBtn) saveBtn.textContent = "Зберегти дані тіла";
  document.getElementById("cancelWeightEditBtn")?.remove();
  if (window.autofillWeightForm) window.autofillWeightForm(true);
}

// «+» → Вага: нова вага, поля замірів — з останнього запису
window.openWeightSheet = () => {
  if (_editingWeightId) cancelWeightEdit();
  else if (window.autofillWeightForm) window.autofillWeightForm(true);
  window.openSheet?.("weightSheet", "Вага й заміри");
};

// === РОЗУМНЕ ЗАВАНТАЖЕННЯ ВАГИ (ПАГІНАЦІЯ) ===
let weightLimit = 30; // Вантажимо по 30 записів ваги
let unsubscribeWeight = null;

window.listenToWeight = () => {
  if (unsubscribeWeight) unsubscribeWeight();

  const q = query(weightColRef, orderBy("date", "desc"), limit(weightLimit));

  unsubscribeWeight = onSnapshot(q, (snapshot) => {
    allWeights = snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));

    renderWeightUI();
    if (window.autofillWeightForm) window.autofillWeightForm();
    // Статус і 1ПМ на п'єдесталі залежать від ваги тіла
    renderSportStatus();
    renderPedestal();

    // Логіка показу кнопки "Завантажити ще"
    const loadMoreBtn = document.getElementById("loadMoreWeightBtn");
    if (loadMoreBtn) {
      if (allWeights.length === weightLimit) {
        loadMoreBtn.style.display = "block";
      } else {
        loadMoreBtn.style.display = "none";
      }
    }
  });
};

window.loadMoreWeight = () => {
  weightLimit += 30;
  listenToWeight();
};

listenToWeight();
let weightHTML = "";

// Рендер історії ваги та графіка
function renderWeightUI() {
  const container = document.getElementById("weightTimelineContainer");
  if (!container) return;

  _renderWeightSummary();

  if (allWeights.length === 0) {
    container.innerHTML = '<div class="empty">Ще немає записів ваги. Час зважитися!</div>';
    updateWeightChart();
    return;
  }

  // Журнал по місяцях: день · заміри · вага й зміна
  const months = new Map();
  allWeights.forEach((w, index) => {
    const key = (w.date || "").slice(0, 7);
    if (!months.has(key)) months.set(key, []);
    const d = _weightDiff(w, allWeights[index + 1]);
    const meas = _measSummary(w);
    const [, , dd] = (w.date || "").split("-");
    months.get(key).push(`
      <button type="button" class="row" data-weight="${w.id}">
        <span class="row-day"><b>${dd ? parseInt(dd, 10) : "—"}</b><small>${_weekdayShort(w.date)}</small></span>
        <span class="row-main">
          <span class="row-src">Зважування</span>
          ${meas ? `<span class="row-note">${meas}</span>` : ""}
        </span>
        <span class="row-amt">
          <span class="tnum">${_kg(w.weight)} кг</span>
          ${d ? `<span class="row-diff tnum ${d.cls}">${d.text}</span>` : ""}
        </span>
      </button>`);
  });

  let html = "";
  months.forEach((rows, key) => {
    html += `
      <section class="month">
        <div class="month-head">
          <span class="month-name">${_monthTitle(key)}</span>
          <span class="month-count">${rows.length} ${_pluralRecords(rows.length)}</span>
        </div>
        <div class="month-rows">${rows.join("")}</div>
      </section>`;
  });
  container.innerHTML = html;

  // Викликаємо оновлення залежних елементів
  renderUI();
  renderBodyMap();
  updateWeightChart();
}

// ---- Вага: допоміжне ----
const MEAS_LABELS = {
  neck: "Шия", shoulders: "Плечі", chest: "Груди", waist: "Талія",
  bicep: "Біцепс", thigh: "Стегно", calf: "Гомілка", forearm: "Передпліччя",
};
const _kg = (v) => (Math.round((parseFloat(v) || 0) * 10) / 10).toLocaleString("uk-UA");

// Зміна ваги: набір — червоним, скидання — зеленим (як і раніше)
function _weightDiff(w, prevW) {
  if (!prevW) return null;
  const diff = Math.round((w.weight - prevW.weight) * 10) / 10;
  if (diff > 0) return { text: `+${_kg(diff)} кг`, cls: "text-down", diff };
  if (diff < 0) return { text: `−${_kg(-diff)} кг`, cls: "text-up", diff };
  return { text: "без змін", cls: "muted", diff };
}

// «талія 84 · груди 100 · +2» — перші заміри в рядку журналу
function _measSummary(w) {
  const parts = BODY_KEYS
    .map((k) => [k, _measVal(w, k)])
    .filter(([, v]) => v > 0);
  if (!parts.length) return "";
  const shown = parts.slice(0, 2).map(([k, v]) => `${MEAS_LABELS[k].toLowerCase()} ${v}`);
  if (parts.length > 2) shown.push(`ще ${parts.length - 2}`);
  return shown.join(" · ");
}

function _renderWeightSummary() {
  const now = document.getElementById("weightNow");
  const sub = document.getElementById("weightNowSub");
  const box = document.getElementById("bmiContainer");
  if (!now || !sub || !box) return;

  if (allWeights.length === 0) {
    now.textContent = "—";
    sub.textContent = isAdmin ? "Додай першу вагу: кнопка «+» → Вага" : "";
    box.hidden = true;
    return;
  }

  const latest = allWeights[0];
  const d = _weightDiff(latest, allWeights[1]);
  now.textContent = `${_kg(latest.weight)} кг`;
  sub.innerHTML = (d ? `<span class="${d.cls}">${d.text}</span> від ${escapeHTML(formatDate(allWeights[1].date))} · ` : "") +
    escapeHTML(formatDate(latest.date));

  // ІМТ і межі за завантажені записи
  const heightCm = parseFloat(localStorage.getItem("userHeight"));
  let bmiCell;
  if (!isNaN(heightCm) && heightCm >= 30 && heightCm <= 300 && latest.weight > 0) {
    const bmi = latest.weight / Math.pow(heightCm / 100, 2);
    const [cat, cls] =
      bmi < 18.5 ? ["Недостатня вага", "text-warn"]
      : bmi < 25 ? ["Норма", "text-up"]
      : bmi < 30 ? ["Зайва вага", "text-warn"]
      : ["Ожиріння", "text-down"];
    bmiCell = `<div class="stat-value tnum">${bmi.toFixed(1).replace(".", ",")}</div><div class="stat-sub ${cls}">${cat}</div>`;
    const h = document.getElementById("userHeight");
    if (h && !h.value) h.value = heightCm;
  } else {
    bmiCell = `<div class="stat-value">—</div><div class="stat-sub">вкажи зріст</div>`;
  }
  let min = allWeights[0], max = allWeights[0];
  allWeights.forEach((w) => {
    if (w.weight < min.weight) min = w;
    if (w.weight > max.weight) max = w;
  });
  box.hidden = false;
  box.innerHTML = `
    <div class="stat"><div class="stat-label">ІМТ</div>${bmiCell}</div>
    <div class="stat"><div class="stat-label">Мінімум</div><div class="stat-value tnum">${_kg(min.weight)}</div><div class="stat-sub tnum">${escapeHTML(formatDate(min.date))}</div></div>
    <div class="stat"><div class="stat-label">Максимум</div><div class="stat-value tnum">${_kg(max.weight)}</div><div class="stat-sub tnum">${escapeHTML(formatDate(max.date))}</div></div>`;
}

// Панель зважування: вага, зміна, зріст і заміри; власнику — редагувати/видалити
function openWeightEntrySheet(id) {
  const i = allWeights.findIndex((x) => x.id === id);
  if (i < 0) return;
  const w = allWeights[i];
  const d = _weightDiff(w, allWeights[i + 1]);
  const rows = [
    ["Дата", escapeHTML(formatDate(w.date)) + (_weekdayShort(w.date) ? ", " + _weekdayShort(w.date) : "")],
    d ? ["Від попереднього", `<span class="${d.cls}">${d.text}</span>`] : null,
    w.height > 0 ? ["Зріст", `${w.height} см`] : null,
    ...BODY_KEYS.filter((k) => _measVal(w, k) > 0).map((k) => [MEAS_LABELS[k], `${_measVal(w, k)} см`]),
  ].filter(Boolean);

  document.getElementById("entrySheetBody").innerHTML = `
    <div class="ent-val tnum">${_kg(w.weight)} кг</div>
    <dl class="ent-meta">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>`;

  const foot = document.getElementById("entrySheetFoot");
  foot.hidden = !isAdmin;
  foot.innerHTML = isAdmin
    ? `<button type="button" class="btn btn-danger" data-act="del">Видалити</button>
       <button type="button" class="btn btn-secondary" data-act="edit">Редагувати</button>`
    : "";
  foot.onclick = (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "edit") window.editWeightEntry(id); // відкриє форму замість цієї панелі
    if (act === "del") {
      window.closeSheet?.();
      window.deleteWeightEntry(id);
    }
  };
  window.openSheet?.("entrySheet", "Зважування");
}

document.getElementById("weightTimelineContainer")?.addEventListener("click", (e) => {
  const row = e.target.closest("[data-weight]");
  if (row) openWeightEntrySheet(row.dataset.weight);
});

// Побудова графіка маси тіла
function updateWeightChart() {
  const canvas = document.getElementById("weightChart");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  canvas.closest(".chart-card")?.toggleAttribute("hidden", allWeights.length < 2);

  const chartData = [...allWeights].reverse();
  const labels = chartData.map((w) => formatDate(w.date));
  const dataPoints = chartData.map((w) => w.weight);

  // Оновлюємо дані, якщо графік вже є
  if (weightChartInstance) {
    weightChartInstance.data.labels = labels;
    weightChartInstance.data.datasets[0].data = dataPoints;
    weightChartInstance.update();
    return;
  }

  const { textColor, gridColor, accent, surface, tooltipBg, font } = _chartTheme();

  weightChartInstance = new Chart(ctx, {
    type: "line",
    data: {
      labels: labels,
      datasets: [
        {
          label: "Вага, кг",
          data: dataPoints,
          borderColor: accent,
          borderWidth: 2,
          pointBackgroundColor: accent,
          pointBorderColor: surface,
          pointBorderWidth: 2,
          pointRadius: dataPoints.length > 30 ? 0 : 4,
          pointHoverRadius: 6,
          pointHoverBorderColor: surface,
          tension: 0,
          fill: false,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: tooltipBg,
          titleColor: "#ffffff",
          bodyColor: "#ffffff",
          titleFont: { family: font, size: 13, weight: "600" },
          bodyFont: { family: font, size: 13 },
          padding: 10,
          cornerRadius: 10,
          displayColors: false,
          callbacks: { label: (c) => `${_kg(c.parsed.y)} кг` },
        },
      },
      scales: {
        x: {
          ticks: {
            color: textColor,
            font: { family: font, size: 11 },
            maxRotation: 0,
            autoSkipPadding: 16,
            callback: (v, i) => String(weightChartInstance?.data.labels[i] ?? labels[i] ?? "").slice(0, 5),
          },
          grid: { display: false },
          border: { display: false },
        },
        y: {
          position: "right",
          ticks: { color: textColor, font: { family: font, size: 11 }, maxTicksLimit: 6 },
          grid: { color: gridColor },
          border: { display: false },
          beginAtZero: false,
        },
      },
    },
  });
}

function calculateExperience(startDay) {
  // Дата початку — з Налаштувань (stats/profile), інакше та, що була в коді
  const startDate = _dayToDate(startDay);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  const diffTime = today.getTime() - startDate.getTime();
  const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24));

  let years = today.getFullYear() - startDate.getFullYear();
  let months = today.getMonth() - startDate.getMonth();
  let days = today.getDate() - startDate.getDate();

  if (days < 0) {
    months--;
    const prevMonth = new Date(today.getFullYear(), today.getMonth(), 0);
    days += prevMonth.getDate();
  }
  if (months < 0) {
    years--;
    months += 12;
  }

  function getWordForm(num, word1, word2, word5) {
    let n = Math.abs(num) % 100;
    let n1 = n % 10;
    if (n > 10 && n < 20) return word5;
    if (n1 > 1 && n1 < 5) return word2;
    if (n1 === 1) return word1;
    return word5;
  }

  let detailedText = "";
  if (years > 0)
    detailedText += `${years} ${getWordForm(years, "рік", "роки", "років")} `;
  if (months > 0)
    detailedText += `${months} ${getWordForm(months, "місяць", "місяці", "місяців")} `;
  if (days > 0 || detailedText === "")
    detailedText += `${days} ${getWordForm(days, "день", "дні", "днів")}`;

  // Велике число — дні, під ним — роки/місяці/дні і дата початку
  const expDetailedEl = document.getElementById("expDetailed");
  const expTotalEl = document.getElementById("expTotalDays");

  if (expDetailedEl && expTotalEl) {
    expDetailedEl.innerText = `${diffDays.toLocaleString("uk-UA")} ${getWordForm(diffDays, "день", "дні", "днів")}`;
    expTotalEl.innerText = `${detailedText.trim()} · з ${_dayLabel(startDay)}`;
  }
}
// ==========================================
// === СИСТЕМА ФОТО-ПРОГРЕСУ (ГАЛЕРЕЯ) ===
// ==========================================
let allPhotos = [];

// Магія: витягуємо ID та генеруємо безвідмовне посилання на картинку
function getDriveDirectLink(url) {
  if (!url) return "";

  // Шукаємо ID файлу в будь-яких форматах посилань Google Диску
  let match =
    url.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) ||
    url.match(/\/d\/([a-zA-Z0-9_-]+)/) ||
    url.match(/id=([a-zA-Z0-9_-]+)/);

  if (match && match[1]) {
    let fileId = match[1];
    // Використовуємо офіційний сервер мініатюр Google (обходить блокування і вантажить швидше)
    return `https://drive.google.com/thumbnail?id=${fileId}&sz=w1000`;
  }

  return url; // якщо це посилання на інший сайт (не Диск), залишаємо як є
}
if (document.getElementById("photoDate")) {
  document.getElementById("photoDate").valueAsDate = new Date();
}

if (document.getElementById("savePhotoBtn")) {
  document
    .getElementById("savePhotoBtn")
    .addEventListener("click", async () => {
      if (!isAdmin) return;

      const date = document.getElementById("photoDate").value;
      const url = document.getElementById("photoUrl").value;

      if (!date || !url) {
        alert("Вкажіть дату та вставте посилання з Google Диску!");
        return;
      }

      try {
        setStatus("Збереження фото…");
        await addDoc(collection(db, "photos"), {
          date: date,
          url: url,
          createdAt: Date.now(),
        });
        document.getElementById("photoUrl").value = "";
        window.closeSheet?.();
        flashStatus("Фото додано");
      } catch (err) {
        setStatusIdle();
        if (err.code === "permission-denied") {
          alert(
            "🛡️ Доступ заборонено! Тільки власник може додавати фотографії.",
          );
        } else {
          alert("Помилка: " + err.message);
        }
      }
    });
}

// === РОЗУМНЕ ЗАВАНТАЖЕННЯ ФОТО (ПАГІНАЦІЯ) ===
let photoLimit = 15; // Вантажимо по 15 фото (вони "важчі" для рендеру)
let unsubscribePhotos = null;

window.listenToPhotos = () => {
  if (unsubscribePhotos) { unsubscribePhotos(); unsubscribePhotos = null; }

  // Фото прогресу — лише власнику (у правилах photos читає тільки адмін)
  if (!_isOwner(auth.currentUser)) {
    allPhotos = [];
    return;
  }

  const q = query(
    collection(db, "photos"),
    orderBy("date", "desc"),
    limit(photoLimit),
  );

  unsubscribePhotos = onSnapshot(q, (snapshot) => {
    allPhotos = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    if (typeof renderPhotos === "function") renderPhotos();

    // Логіка показу кнопки "Завантажити ще"
    const loadMoreBtn = document.getElementById("loadMorePhotosBtn");
    if (loadMoreBtn) {
      if (allPhotos.length === photoLimit) {
        loadMoreBtn.style.display = "block";
      } else {
        loadMoreBtn.style.display = "none";
      }
    }
  }, (err) => console.warn("photos:", err && err.code));
};

window.loadMorePhotos = () => {
  photoLimit += 15;
  listenToPhotos();
};

listenToPhotos();

// Видалення
window.deletePhoto = async (id) => {
  if (!isAdmin || !confirm("Точно видалити це фото з галереї?")) return;
  try {
    await deleteDoc(doc(db, "photos", id));
  } catch (err) {
    if (err.code === "permission-denied") {
      alert("🛡️ Доступ заборонено! База захищена правилами безпеки.");
    } else {
      alert("Помилка при видаленні: " + err.message);
    }
  }
};

// Відмальовування галереї (Групування по датах)
window.renderPhotos = () => {
  const container = document.getElementById("photoGalleryContainer");
  if (!container) return;

  // ЖОРСТКА ПЕРЕВІРКА ПРИВАТНОСТІ: Гості бачать лише порожнечу
  if (!isAdmin) {
    container.innerHTML = "";
    return;
  }

  if (allPhotos.length === 0) {
    container.innerHTML = '<div class="empty">Ще немає жодного фото. Додай перше: кнопка «+» → Фото.</div>';
    return;
  }

  // Групуємо за датою (фото вже відсортовані від найновіших)
  const byDate = new Map();
  allPhotos.forEach((p) => {
    if (!byDate.has(p.date)) byDate.set(p.date, []);
    byDate.get(p.date).push(p);
  });

  let html = "";
  byDate.forEach((photos, dateStr) => {
    html += `
      <section class="photo-day">
        <div class="month-head">
          <span class="month-name">${escapeHTML(formatDate(dateStr))}</span>
          <span class="month-count">${photos.length} фото</span>
        </div>
        <div class="photo-grid3">
          ${photos.map((p) => {
            const thumb = _safeUrl(getDriveDirectLink(p.url));
            return `
            <div class="photo-tile">
              <button type="button" class="photo-open" data-photo-url="${escapeHTML(_safeUrl(p.url))}" aria-label="Відкрити оригінал на Диску">
                ${thumb ? `<img src="${escapeHTML(thumb)}" alt="" loading="lazy" />` : ""}
              </button>
              <button type="button" class="photo-del" data-photo-del="${escapeHTML(p.id)}" aria-label="Видалити фото">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
              </button>
            </div>`;
          }).join("")}
        </div>
      </section>`;
  });
  container.innerHTML = html;
};

document.getElementById("photoGalleryContainer")?.addEventListener("click", (e) => {
  const del = e.target.closest("[data-photo-del]");
  if (del) {
    window.deletePhoto(del.dataset.photoDel);
    return;
  }
  const open = e.target.closest("[data-photo-url]");
  if (open && open.dataset.photoUrl) window.open(open.dataset.photoUrl, "_blank", "noopener");
});

function renderBodyMap() {
  const container = document.getElementById("bodyMarkersContainer");
  const mapBox = document.getElementById("bodyMapCard");

  if (!container || allWeights.length === 0 || !isAdmin) {
    if (mapBox) mapBox.style.display = "none";
    return;
  }

  // Останні два записи, де є заміри (плоский або старий вкладений формат)
  const withMeas = allWeights.filter((w) => BODY_KEYS.some((k) => _measVal(w, k) > 0));
  if (withMeas.length === 0) {
    if (mapBox) mapBox.style.display = "none";
    return;
  }
  const latest = {};
  const prev = withMeas[1] ? {} : null;
  BODY_KEYS.forEach((k) => {
    latest[k] = _measVal(withMeas[0], k);
    if (prev) prev[k] = _measVal(withMeas[1], k);
  });

  if (mapBox) mapBox.style.display = "block";
  container.innerHTML = "";
  const points = [
    { key: "neck", label: "Шия", x: 50, y: 12 },
    { key: "shoulders", label: "Плечі", x: 25, y: 18 },
    { key: "chest", label: "Груди", x: 50, y: 26 },
    { key: "bicep", label: "Біцепс", x: 22, y: 34 },
    { key: "waist", label: "Талія", x: 50, y: 45 },
    { key: "forearm", label: "Передпліччя", x: 17, y: 46 },
    { key: "thigh", label: "Стегно", x: 38, y: 64 },
    { key: "calf", label: "Гомілка", x: 37, y: 82 },
  ];

  points.forEach((p) => {
    const val = latest[p.key];
    if (val > 0) {
      let diffHTML = "";
      if (prev && prev[p.key] > 0) {
        const diff = (val - prev[p.key]).toFixed(1);
        if (diff > 0)
          diffHTML = `<span class="marker-diff marker-up">▲${diff}</span>`;
        else if (diff < 0)
          diffHTML = `<span class="marker-diff marker-down">▼${Math.abs(diff)}</span>`;
      }

      const el = document.createElement("div");
      el.className = "body-marker";
      el.style.left = p.x + "%";
      el.style.top = p.y + "%";
      el.style.transform = "translate(-50%, -50%)";
      el.setAttribute("data-label", p.label + ": " + val + " см");
      el.innerHTML = `<span>${val}</span>${diffHTML}`;
      container.appendChild(el);
    }
  });
}
// === ДОДАВАННЯ: кнопка «+», її меню й нижні панелі з формами ===
{
  const fab = document.getElementById("addFab");
  const menu = document.getElementById("addMenu");
  const addScrim = document.getElementById("addScrim");
  const sheetScrim = document.getElementById("sheetScrim");
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ---- Меню «+» ----
  let menuTimer = null;
  function setAddMenu(open) {
    if (!fab || !menu) return;
    clearTimeout(menuTimer);
    fab.classList.toggle("open", open);
    fab.setAttribute("aria-expanded", String(open));
    fab.setAttribute("aria-label", open ? "Закрити" : "Додати запис");
    addScrim?.classList.toggle("show", open);
    if (open) {
      menu.hidden = false;
      requestAnimationFrame(() => menu.classList.add("show"));
    } else {
      menu.classList.remove("show");
      menuTimer = setTimeout(() => { menu.hidden = true; }, reduceMotion ? 0 : 160);
    }
  }
  window.closeAddMenu = () => setAddMenu(false);

  fab?.addEventListener("click", () => setAddMenu(!fab.classList.contains("open")));
  addScrim?.addEventListener("click", () => setAddMenu(false));

  const OPEN_FORM = {
    record: () => window.openRecordSheet?.(),
    weight: () => window.openWeightSheet?.(),
    photo: () => {
      const d = document.getElementById("photoDate");
      if (d && !d.value) d.valueAsDate = new Date();
      window.openSheet("photoSheet");
    },
  };
  menu?.querySelectorAll("[data-add]").forEach((item) => {
    item.addEventListener("click", () => {
      if (!isAdmin) return;
      setAddMenu(false);
      OPEN_FORM[item.dataset.add]?.();
    });
  });

  // ---- Нижні панелі ----
  let openEl = null;
  let opener = null;
  let seq = 0;

  window.openSheet = (id, title) => {
    const el = document.getElementById(id);
    if (!el) return;
    seq++;
    if (openEl && openEl !== el) {
      openEl.classList.remove("open");
      openEl.hidden = true;
    }
    if (!openEl) opener = document.activeElement;
    if (title) {
      const t = el.querySelector(".sheet-title");
      if (t) t.textContent = title;
    }
    openEl = el;
    el.hidden = false;
    const body = el.querySelector(".sheet-body");
    if (body) body.scrollTop = 0;
    sheetScrim?.classList.add("show");
    document.body.classList.add("no-scroll");
    requestAnimationFrame(() => el.classList.add("open"));
    el.focus({ preventScroll: true });
  };

  window.closeSheet = () => {
    if (!openEl) return;
    const el = openEl;
    const mySeq = ++seq;
    openEl = null;
    el.classList.remove("open");
    sheetScrim?.classList.remove("show");
    document.body.classList.remove("no-scroll");
    setTimeout(() => {
      if (mySeq === seq) el.hidden = true; // не встигли відкрити знову
    }, reduceMotion ? 0 : 230);
    if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    opener = null;
  };

  document.querySelectorAll("[data-sheet-close]").forEach((b) => b.addEventListener("click", () => window.closeSheet()));
  sheetScrim?.addEventListener("click", () => window.closeSheet());

  // Свайп униз за ручку чи заголовок — закрити
  document.querySelectorAll(".sheet").forEach((el) => {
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
        if (dy > 90) window.closeSheet();
        y0 = null;
        dy = 0;
      });
    });
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (openEl) window.closeSheet();
    else if (fab?.classList.contains("open")) setAddMenu(false);
  });

  // Кнопку «+» бачить лише власник
  window.setAddAvailable = (on) => {
    if (fab) fab.hidden = !on;
    document.body.classList.toggle("can-add", !!on);
    if (!on) {
      setAddMenu(false);
      window.closeSheet();
    }
  };
  window.setAddAvailable(isAdmin);
}

// === ЛОГІКА БІЧНОГО МЕНЮ ===
{
  const menuTrigger = document.getElementById("menuTrigger");
  const sideMenu = document.getElementById("sideMenu");
  const closeMenuBtn = document.getElementById("closeMenu");
  const menuOverlay = document.getElementById("menuOverlay");

  // Затемнення під меню — клас «active» (його ж знімають кнопки входу, експорту й встановлення)
  if (menuTrigger && sideMenu && closeMenuBtn && menuOverlay) {
    function openMenu() {
      sideMenu.classList.add("open");
      sideMenu.setAttribute("aria-hidden", "false");
      menuOverlay.classList.add("active");
      menuTrigger.classList.add("active");
      menuTrigger.setAttribute("aria-expanded", "true");
      document.body.style.overflow = "hidden";
    }

    function closeMenu() {
      sideMenu.classList.remove("open");
      sideMenu.setAttribute("aria-hidden", "true");
      menuOverlay.classList.remove("active");
      menuTrigger.classList.remove("active");
      menuTrigger.setAttribute("aria-expanded", "false");
      document.body.style.overflow = "";
    }

    menuTrigger.addEventListener("click", () =>
      sideMenu.classList.contains("open") ? closeMenu() : openMenu()
    );
    closeMenuBtn.addEventListener("click", closeMenu);
    menuOverlay.addEventListener("click", closeMenu);

    sideMenu.querySelectorAll(".drawer-row").forEach((item) => {
      item.addEventListener("click", closeMenu);
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && sideMenu.classList.contains("open")) closeMenu();
    });
  }
}
