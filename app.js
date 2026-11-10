import { firebaseConfig } from "./firebase-config.js";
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

// === ЛОГІКА ПЕРЕМИКАННЯ ВКЛАДОК (Сучасний підхід) ===
document.querySelectorAll(".nav-btn").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    // Отримуємо ID вкладки з data-атрибута кнопки
    const tabId = btn.getAttribute("data-tab");
    if (!tabId) return;

    // 1. Ховаємо всі вкладки
    document.querySelectorAll(".tab-content").forEach((tab) => {
      tab.classList.remove("active");
    });

    // 2. Знімаємо підсвітку з усіх кнопок меню
    document.querySelectorAll(".nav-btn").forEach((b) => {
      b.classList.remove("active");
    });

    // 3. Показуємо потрібну вкладку
    document.getElementById(tabId).classList.add("active");

    // 4. Підсвічуємо натиснуту кнопку
    btn.classList.add("active");

    // 5. Рендеримо вкладку Досягнень при її відкритті
    if (tabId === "tab-achievements" && window.renderAchievementsTab) {
      listenToAllWorkouts();
      window.renderAchievementsTab();
    }
  });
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

// === ЛОГІКА ТЕМ ===
const themeBtn = document.getElementById("themeToggle");
const themeIcon = document.getElementById("themeIcon");
const savedTheme = localStorage.getItem("workoutTheme") || "dark";
document.documentElement.setAttribute("data-theme", savedTheme);
if (themeIcon) themeIcon.src = savedTheme === "dark" ? "assets/icons/sun.svg" : "assets/icons/moon.svg";

themeBtn.addEventListener("click", () => {
  const currentTheme = document.documentElement.getAttribute("data-theme");
  const newTheme = currentTheme === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", newTheme);
  localStorage.setItem("workoutTheme", newTheme);
  if (themeIcon) themeIcon.src = newTheme === "dark" ? "assets/icons/sun.svg" : "assets/icons/moon.svg";
  // renderUI() removed — theme change is purely CSS, no DOM rebuild needed
});
// === ЛОГІКА ВІКНА "ФУНКЦІОНАЛ" ===
const infoBtn = document.getElementById("infoBtn");
const infoModal = document.getElementById("infoModal");
const closeInfoBtn = document.getElementById("closeInfoBtn");

if (infoBtn && infoModal && closeInfoBtn) {
  infoBtn.addEventListener("click", () => {
    infoModal.classList.add("show");
  });

  closeInfoBtn.addEventListener("click", () => {
    infoModal.classList.remove("show");
  });

  infoModal.addEventListener("click", (e) => {
    if (e.target === infoModal) {
      infoModal.classList.remove("show");
    }
  });
}
document.getElementById("workoutDate").valueAsDate = new Date();

// === СИСТЕМА АВТОРИЗАЦІЇ ===

// Кнопка "Увійти як адмін" у бургер-меню
{
  const loginSection = document.getElementById("loginSection");
  const adminLoginBtn = document.getElementById("adminLoginBtn");
  if (adminLoginBtn && loginSection) {
    adminLoginBtn.addEventListener("click", async () => {
      // Закриваємо меню
      document.getElementById("sideMenu")?.classList.remove("open");
      document.getElementById("menuOverlay")?.classList.remove("active");
      document.getElementById("menuTrigger")?.classList.remove("active");
      document.body.style.overflow = "";
      // Збережений у браузері вхід — одним дотиком, без введення пароля
      if (await _loginWithSavedCredential("optional")) return;
      // Показуємо форму
      loginSection.style.display = "block";
      setTimeout(() => {
        loginSection.scrollIntoView({ behavior: "smooth", block: "center" });
        document.getElementById("loginEmail")?.focus();
      }, 100);
    });
  }

  // Кнопка експорту
  const exportBtn = document.getElementById("exportRecordsBtn");
  if (exportBtn) {
    exportBtn.addEventListener("click", () => {
      document.getElementById("sideMenu")?.classList.remove("open");
      document.getElementById("menuOverlay")?.classList.remove("active");
      document.getElementById("menuTrigger")?.classList.remove("active");
      document.body.style.overflow = "";
      if (window.showExportModal) window.showExportModal();
    });
  }
}

onAuthStateChanged(auth, (user) => {
  const navPhotos = document.getElementById("nav-photos");
  const weightPanel = document.getElementById("weightAdminPanel");
  const adminSecretBtn = document.getElementById("adminSecretBtn");
  window.__isAdmin = !!user; // для досягнень: гостям приватні категорії не показуємо

  // Сесія зникла, а на цьому телефоні входив адмін — входимо зі збереженого в браузері
  if (!user) _trySilentLogin();

  if (user) {
    isAdmin = true;
    localStorage.setItem("isAdmin", "true"); // Прапор для секретного модуля
    // Просимо браузер не стирати дані сайту при нестачі місця на телефоні:
    // разом із ними зникає й сесія входу, і доводиться знову вводити пароль
    try {
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persisted().then((p) => (p ? true : navigator.storage.persist())).catch(() => {});
      }
    } catch (e) { /* noop */ }
    document.getElementById("adminPanel").style.display = "block";
    document.getElementById("logoutBtn").style.display = "block";
    document.getElementById("loginSection").style.display = "none";
    if (weightPanel) weightPanel.style.display = "block";
    if (navPhotos) navPhotos.style.display = "flex";

  if (adminSecretBtn && localStorage.getItem("isAdmin") === "true") adminSecretBtn.style.display = "flex";
  const adminVisitorsBtn = document.getElementById("adminVisitorsBtn");
  if (adminVisitorsBtn) adminVisitorsBtn.style.display = "flex";
  const adminLoginBtnHide = document.getElementById("adminLoginBtn");
  if (adminLoginBtnHide) adminLoginBtnHide.style.display = "none";
  const shootingBtnShow = document.getElementById("shootingBtn");
  if (shootingBtnShow) shootingBtnShow.style.display = "flex";
  const cansBtnShow = document.getElementById("cansBtn");
  if (cansBtnShow) cansBtnShow.style.display = "flex";
  } else {
    isAdmin = false;
    localStorage.removeItem("isAdmin"); // Знімаємо прапор при виході
    document.getElementById("adminPanel").style.display = "none";
    document.getElementById("logoutBtn").style.display = "none";
    if (weightPanel) weightPanel.style.display = "none";

  if (adminSecretBtn) adminSecretBtn.style.display = "none";
  const adminVisitorsBtnHide = document.getElementById("adminVisitorsBtn");
  if (adminVisitorsBtnHide) adminVisitorsBtnHide.style.display = "none";
  const adminLoginBtnShow = document.getElementById("adminLoginBtn");
  if (adminLoginBtnShow) adminLoginBtnShow.style.display = "flex";
  const shootingBtnHide = document.getElementById("shootingBtn");
  if (shootingBtnHide) shootingBtnHide.style.display = "none";
  const cansBtnHide = document.getElementById("cansBtn");
  if (cansBtnHide) cansBtnHide.style.display = "none";

    // ХОВАЄМО ВКЛАДКУ ФОТО ТА ВИКИДАЄМО З НЕЇ, ЯКЩО ГІСТЬ
    if (navPhotos) {
      navPhotos.style.display = "none";
      if (document.getElementById("tab-photos").classList.contains("active")) {
        document.querySelector('[data-tab="tab-dashboard"]').click();
      }
    }
  }

  renderUI();
  listenToWorkouts();
  listenToMeta();
  // Досягнення рахуються з УСІЄЇ історії (журнал вантажить лише 50 останніх).
  // Власнику — одразу (щоб «Розблоковано!» було чесним), гостям — коли відкриють вкладку.
  if (user) listenToAllWorkouts();
  if (window.renderAchievementsTab && document.getElementById("tab-achievements")?.classList.contains("active")) {
    window.renderAchievementsTab();
  }
  if (window.listenToWeight) window.listenToWeight();
  if (window.listenToPrivateWeight) window.listenToPrivateWeight();
  if (window.listenToPhotos) window.listenToPhotos();
  if (window.renderPhotos) window.renderPhotos();
  if (typeof renderBodyMap === "function") renderBodyMap();
});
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

// === Кнопка Вийти ===
const logoutBtn = document.getElementById("logoutBtn");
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

// Іконки для динамічно згенерованого HTML (img-теги з themed-icon)
const ICONS = {
  cal:      `<img src="assets/icons/calendar.svg"    class="themed-icon js-icon" alt="">`,
  edit:     `<img src="assets/icons/edit.svg"         class="themed-icon js-icon" alt="">`,
  note:     `<img src="assets/icons/note.svg"         class="themed-icon js-icon" alt="">`,
  video:    `<img src="assets/icons/video.svg"        class="themed-icon js-icon" alt="">`,
  crown:    `<img src="assets/icons/crown.svg"        class="themed-icon js-icon" alt="">`,
  bulb:     `<img src="assets/icons/lightbulb.svg"   class="themed-icon js-icon" alt="">`,
  medal:    `<img src="assets/gear/dogtags.png"       class="themed-icon js-icon" alt="">`,
  fire:     `<img src="assets/icons/fire.svg"         class="themed-icon js-icon" alt="">`,
  bolt:     `<img src="assets/icons/bolt.svg"         class="themed-icon js-icon" alt="">`,
  trophy:   `🏆`,
  shield:   `<img src="assets/gear/vest.png"          class="themed-icon js-icon" alt="">`,
  target:   `<img src="assets/icons/target.svg"       class="themed-icon js-icon" alt="">`,
    // Кольорові inline SVG — не потребують themed-icon фільтру
      muscle: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#10b981" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle"><rect x="2" y="10" width="3" height="4" rx="1"/><rect x="19" y="10" width="3" height="4" rx="1"/><rect x="5" y="8" width="3" height="8" rx="1"/><rect x="16" y="8" width="3" height="8" rx="1"/><line x1="8" y1="12" x2="16" y2="12"/></svg>`,
      
        timer: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#6366f1" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle"><circle cx="12" cy="13" r="7"/><polyline points="12 10 12 13 14 15"/><line x1="10" y1="2" x2="14" y2="2"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="19" y1="5" x2="17" y2="7"/></svg>`,
        
          location: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#f43f5e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>`,
          
            chart: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#f59e0b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/><polyline points="4 16 8 12 14 8 18 10 22 7"/><polyline points="19 7 22 7 22 10"/></svg>`,
};
// === КЕШУВАННЯ DOM-ЕЛЕМЕНТІВ (Для продуктивності) ===
const DOM = {
  exSelect: document.getElementById("exSelect"),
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
  statusMsg: document.getElementById("status"),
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
  const select = document.getElementById("exSelect").value;
  const custom = document.getElementById("customEx");
  const countBox = document.getElementById("countContainer");
  const timeBox = document.getElementById("timeContainer");
  const customResBox = document.getElementById("customResultContainer");
  const sprintBox = document.getElementById("sprintContainer");
  const shuttleBox = document.getElementById("shuttleContainer");

  if (custom) custom.style.display = select === "custom" ? "block" : "none";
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
  if (typeof update1RM === "function") update1RM();
};

window.updateDropdowns = () => {
  const dbExercises = [...new Set(allWorkouts.map((w) => w.exercise))];

  // Для додавання: базові типи + кастомні (без бігових варіантів з дистанцією)
  const baseForAdd = [EX.PULLUPS, EX.PUSHUPS, EX.DIPS, EX.RUN, EX.SPRINT, EX.SHUTTLE];
  const customFromDB = dbExercises.filter((ex) => !baseForAdd.includes(ex) && !isRunningExercise(ex));
  const addList = [...baseForAdd, ...customFromDB];

  const labelMap = { [EX.RUN]: "Біг (км)", [EX.SPRINT]: "Спринт (м)", [EX.SHUTTLE]: "Човниковий біг" };

  const exSelect = document.getElementById("exSelect");
  const currentEx = exSelect.value;
  exSelect.innerHTML =
    addList.map((ex) => `<option value="${ex}">${labelMap[ex] || ex}</option>`).join("") +
    `<option value="custom">Інше...</option>`;
  if (addList.includes(currentEx) || currentEx === "custom")
    exSelect.value = currentEx;

  // === ДВОРІВНЕВИЙ ФІЛЬТР ===
  const freq = {};
  allWorkouts.forEach(w => { freq[w.exercise] = (freq[w.exercise] || 0) + 1; });

  function _baseType(ex) {
    if (ex.startsWith("Біг ")) return "Біг";
    if (ex.startsWith("Спринт ")) return "Спринт";
    if (ex.startsWith("Човниковий біг ")) return "Човниковий біг";
    return ex;
  }

  const groups = {};
  dbExercises.forEach(ex => {
    const bt = _baseType(ex);
    if (!groups[bt]) groups[bt] = [];
    groups[bt].push(ex);
  });

  const groupFreq = {};
  Object.keys(groups).forEach(g => {
    groupFreq[g] = groups[g].reduce((s, ex) => s + (freq[ex] || 0), 0);
  });
  const sortedGroups = Object.keys(groups).sort((a, b) => groupFreq[b] - groupFreq[a]);

  const filterType = document.getElementById("filterType");
  const filterSub  = document.getElementById("filterSub");
  if (!filterType || !filterSub) return; // HTML не оновлений — пропускаємо фільтр

  const prevType = filterType.value;
  const prevSub  = filterSub.value;

  filterType.innerHTML = `<option value="">— Вправа —</option>` +
    sortedGroups.map(g => `<option value="${g}">${g}</option>`).join("");

  if (sortedGroups.includes(prevType)) filterType.value = prevType;

  _rebuildSubFilter(groups, prevType, prevSub);
};

// Повторна побудова sub-фільтра
function _rebuildSubFilter(groups, typeVal, prevSub) {
  const filterSub = document.getElementById("filterSub");
  if (!filterSub) return;

  if (!typeVal || !groups) {
    filterSub.style.display = "none";
    return;
  }

  const subs = groups[typeVal] || [];

  // Якщо у цього типу тільки один варіант — субфільтр не потрібен
  if (subs.length <= 1) {
    filterSub.style.display = "none";
    return;
  }

  // Сортуємо дистанції розумно (числа — числово, текст — алфавітно)
  const freq = {};
  allWorkouts.forEach(w => { freq[w.exercise] = (freq[w.exercise] || 0) + 1; });
  const sorted = [...subs].sort((a, b) => {
    const na = parseFloat(a.replace(/[^\d.]/g, "")) || 0;
    const nb = parseFloat(b.replace(/[^\d.]/g, "")) || 0;
    return na - nb;
  });

  filterSub.innerHTML = sorted.map(s =>
    `<option value="${s}">${_subLabel(s, typeVal)}</option>`
  ).join("");
  filterSub.style.display = "block";

  if (subs.includes(prevSub)) filterSub.value = prevSub;
  else filterSub.value = sorted[0];
}

// Скорочена назва для sub: "Біг 5 км" → "5 км"; "Спринт 100 м" → "100 м"; "Човниковий біг 4×9м" → "4×9м"
function _subLabel(ex, base) {
  const trimmed = ex.replace(base, "").trim();
  if (trimmed) return trimmed;
  // Старі записи без схеми
  if (base === "Човниковий біг") return "10×10м (старі)";
  return ex;
}

// Обробник зміни першого рівня фільтра
window.onFilterTypeChange = () => {
  const filterType = document.getElementById("filterType");
  const typeVal = filterType.value;

  function _baseType(ex) {
    if (ex.startsWith("Біг ")) return "Біг";
    if (ex.startsWith("Спринт ")) return "Спринт";
    if (ex.startsWith("Човниковий біг ")) return "Човниковий біг";
    return ex;
  }
  const groups = {};
  allWorkouts.forEach(w => {
    const bt = _baseType(w.exercise);
    if (!groups[bt]) groups[bt] = [];
    if (!groups[bt].includes(w.exercise)) groups[bt].push(w.exercise);
  });

  _rebuildSubFilter(groups, typeVal, "");
  renderUI();
};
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
  // Бігові: "Біг 5 км" → ключ "Біг", значення = дистанція в км
  if (exercise.startsWith("Біг ")) {
    return { key: EX.RUN, val: parseDistFromCount(finalResultStr) };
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
  const select = document.getElementById("exSelect").value;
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
const goalModal = document.getElementById("goalModal");
const goalInput = document.getElementById("goalInput");

// Відкриття вікна
window.setGoal = (exercise) => {
  if (!isAdmin) {
    alert("Тільки власник може змінювати цілі!");
    return;
  }
  currentGoalExercise = exercise;
  document.getElementById("goalModalTitle").innerText = `🎯 Ціль: ${exercise}`;
  goalInput.value = allGoals[exercise] || ""; // Підставляємо поточну ціль, якщо є
  goalModal.classList.add("show");
  setTimeout(() => goalInput.focus(), 100); // Автоматично ставимо курсор
};

// Закриття вікна
document.getElementById("closeGoalBtn")?.addEventListener("click", () => {
  goalModal.classList.remove("show");
});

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
    goalModal.classList.remove("show");
  } catch (error) {
    alert("Помилка збереження: " + error.message);
  }
});

// Закриття при кліку поза вікном
if (goalModal) {
  goalModal.addEventListener("click", (e) => {
    if (e.target === goalModal) goalModal.classList.remove("show");
  });
}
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
let _pedestalPanelOpen = false;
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

function _pedestalCardsInit(container) {
  if (container._pedInit) return;
  container._pedInit = true;
  container.addEventListener("click", (e) => {
    const goalBtn = e.target.closest("[data-goal-ex]");
    if (goalBtn) { window.setGoal(goalBtn.dataset.goalEx); return; }
    if (!isAdmin) return;
    if (e.target.closest("#pedestalSettingsBtn")) {
      _pedestalPanelOpen = !_pedestalPanelOpen;
      renderPedestal();
      return;
    }
    const tgl = e.target.closest(".pedestal-toggle-btn");
    if (tgl) {
      const ex = tgl.dataset.ex;
      if (!_pedestalHidden) _pedestalHidden = new Set(_localPedestalHidden());
      if (_pedestalHidden.has(ex)) _pedestalHidden.delete(ex);
      else _pedestalHidden.add(ex);
      renderPedestal();
      _savePedestalHidden();
      return;
    }
    if (e.target.closest("#pedestalRecalcBtn")) syncGlobalStats();
  });
}

function renderPedestal() {
  const container = document.getElementById("pedestalContainer");
  if (!container) return;
  _pedestalCardsInit(container);

  // Старі налаштування з цього телефона — один раз переносимо в базу (лише власник)
  if (isAdmin && _pedestalCfgExists === false && !_pedestalCfgMigrating && _localPedestalHidden().length) {
    _pedestalCfgMigrating = true;
    _pedestalHidden = new Set(_localPedestalHidden());
    _savePedestalHidden();
  }

  // Старі записи човникового бігу без схеми не показуємо (як і раніше)
  const exercises = Object.keys(pedestalData || {}).filter(
    (ex) => ex !== EX.SHUTTLE && pedestalData[ex] && typeof pedestalData[ex] === "object",
  );

  const hiddenSet = _pedestalHidden || new Set(_localPedestalHidden());

  // Керування (лише власнику)
  let controlHtml = "";
  if (isAdmin) {
    const btnList = exercises.map((ex) => {
      const hidden = hiddenSet.has(ex);
      const safe = escapeHTML(ex);
      const shortLabel = safe.replace("Човниковий біг ", "Ч.б. ");
      return `<button type="button" class="pedestal-toggle-btn ${hidden ? "" : "active"}" data-ex="${safe}">${shortLabel}</button>`;
    }).join("");
    controlHtml = `
    <div class="pedestal-header-row">
      <button type="button" class="pedestal-settings-btn" id="pedestalSettingsBtn">⚙️ Налаштувати</button>
    </div>
    <div class="pedestal-controls" id="pedestalControls" style="display:${_pedestalPanelOpen ? "block" : "none"}">
      <div class="pedestal-controls-title">Відображати рекорди (бачать усі):</div>
      <div class="pedestal-controls-list">${btnList}</div>
      <div style="margin-top: 12px; display: flex; justify-content: flex-end;">
        <button type="button" class="pedestal-settings-btn" id="pedestalRecalcBtn">🔄 Перерахувати з усієї історії</button>
      </div>
    </div>`;
  }

  // Порожньо: власнику все одно лишаємо ⚙️ з кнопкою перерахунку
  if (exercises.length === 0) {
    container.innerHTML = _pedestalLoaded
      ? controlHtml + '<div class="empty-state" style="grid-column: 1 / -1;">Ще немає жодного рекорду. Час тренуватись!</div>'
      : "";
    return;
  }

  let html = "";
  exercises.forEach((ex) => {
    if (hiddenSet.has(ex)) return;
    const maxW = pedestalData[ex];
    const safeEx = escapeHTML(ex);

    // Ціль
    const goal = allGoals[ex];
    let goalHTML = `<button type="button" class="goal-btn" data-goal-ex="${safeEx}">+ Задати ціль</button>`;
    if (goal) {
      const goalNum = parseFloat(goal);
      let percent;
      let goalLabel;
      if (isRunningExercise(ex)) {
        const actualTime = parseTimeFromCount(maxW.count);
        percent = actualTime > 0 ? Math.round((goalNum / actualTime) * 100) : 0;
        goalLabel = `Ціль: ${formatSecondsToTime(goalNum)}`;
      } else {
        percent = goalNum > 0 ? Math.round(((parseFloat(maxW.absoluteMaxReps) || 0) / goalNum) * 100) : 0;
        goalLabel = `Ціль: ${escapeHTML(String(goalNum))}`;
      }
      percent = Math.max(0, Math.min(100, percent));
      goalHTML = `
                <div class="goal-header">
                    <span>${goalLabel}</span>
                    <span>${percent}%</span>
                </div>
                <div class="progress-bg">
                    <div class="progress-fill" style="width: ${percent}%;"></div>
                </div>
                <div style="text-align:right; margin-top:5px;">
                    <button type="button" class="goal-btn" style="padding:2px 5px; font-size: 0.65rem;" data-goal-ex="${safeEx}">Змінити</button>
                </div>
            `;
    }

    let icon = ICONS.medal;
    if (ex.startsWith("Біг") || ex.startsWith("Спринт") || ex.startsWith("Човниковий")) icon = ICONS.bolt;
    if (ex === EX.PULLUPS) icon = ICONS.trophy;
    if (ex === EX.PUSHUPS) icon = ICONS.fire;

    // 1ПМ рахуємо тут, а не беремо збережений: так він завжди за тією ж формулою,
    // що й статус та історія (повтори понад 10 = 10). Лише для силових з вагою тіла.
    const rm = STRENGTH_1RM_EX.includes(ex) ? calculate1RM(maxW.count, maxW.date) : 0;
    const rmBadge = rm > 0
      ? `<div style="font-size: 0.95rem; color: var(--success); font-weight: 800; margin-top: -5px; margin-bottom: 8px; text-shadow: 0 0 10px rgba(16, 185, 129, 0.3);">${ICONS.bulb} 1ПМ: +${rm} кг</div>`
      : "";

    const daysStanding = getDaysAgo(maxW.date);
    const daysBadge = `<div style="font-size: 0.85rem; color: var(--highlight); font-weight: 800; margin-top: 5px; margin-bottom: 10px; background: rgba(245, 158, 11, 0.15); border: 1px dashed var(--highlight); padding: 4px 8px; border-radius: 12px; display: inline-block; box-shadow: 0 4px 10px rgba(245, 158, 11, 0.1);">
            ${formatDaysStanding(daysStanding)}
        </div>`;

    html += `
            <div class="record-card">
                <div class="record-icon">${icon}</div>
                <div class="record-title">${safeEx}</div>
                <div class="record-value">${escapeHTML(maxW.count)}</div>
                ${rmBadge}
                ${daysBadge}
                <div class="record-date">${escapeHTML(formatDate(maxW.date))}</div>
                <div class="goal-container">${goalHTML}</div>
            </div>
        `;
  });

  if (!html) {
    html = isAdmin
      ? '<div class="empty-state" style="grid-column: 1 / -1;">Усі рекорди сховані. ⚙️ «Налаштувати» — вибрати, що показувати.</div>'
      : '<div class="empty-state" style="grid-column: 1 / -1;">Рекорди приховані.</div>';
  }
  container.innerHTML = controlHtml + html;
}

// Функція рендеру Глобальної Статистики
// Оновлена функція рендеру Глобальної Статистики (Агрегація)
function renderGlobalStats() {
  const container = document.getElementById("globalStatsContainer");
  if (!container) return;

  // Допоміжна функція для красивого форматування чисел (10000 -> 10 000)
  const fmt = (num) => num.toLocaleString("uk-UA");
  let html = "";

  if (globalStats["Підтягування"] > 0) {
    html += `<div class="stat-card">
                    <div class="stat-title">${ICONS.trophy} Підтягування</div>
                    <div class="stat-value">${fmt(globalStats["Підтягування"])} <span>разів</span></div>
                 </div>`;
  }
  if (globalStats["Відтискання"] > 0) {
    html += `<div class="stat-card">
                    <div class="stat-title">${ICONS.fire} Відтискання</div>
                    <div class="stat-value">${fmt(globalStats["Відтискання"])} <span>разів</span></div>
                 </div>`;
  }
  if (globalStats["Бруси"] > 0) {
    html += `<div class="stat-card">
                    <div class="stat-title">${ICONS.bolt} Бруси</div>
                    <div class="stat-value">${fmt(globalStats["Бруси"])} <span>разів</span></div>
                 </div>`;
  }
  if (globalStats["Біг"] > 0) {
    let runDist = Math.round(globalStats["Біг"] * 10) / 10;
    html += `<div class="stat-card">
                    <div class="stat-title">${ICONS.bolt} Пробіг</div>
                    <div class="stat-value">${fmt(runDist)} <span>км</span></div>
                 </div>`;
  }

  if (html === "") {
    container.innerHTML =
      '<div style="grid-column: span 2; text-align: center; color: var(--text-muted);">Ще немає даних для статистики</div>';
  } else {
    container.innerHTML = html;
  }
}

// --- ФУНКЦІЯ: СПОРТИВНИЙ СТАТУС ---
// Відносна сила в підтягуваннях за останні 90 днів: найкращий підхід,
// 1ПМ (Еплі, повтори понад 10 = 10) / вага тіла на дату підходу.
// Перестав тренуватись — звання падає; рекорд за весь час — у «Абсолютних рекордах».
const STATUS_DAYS = 90;
const STATUS_LEVELS = [
  { name: "Рекрут", from: 1.0, to: 1.2, color: "var(--text-muted)" },
  { name: "Атлет", from: 1.2, to: 1.5, color: "var(--success)" },
  { name: "КМС", from: 1.5, to: 1.8, color: "var(--highlight)" },
  { name: "Еліта", from: 1.8, to: Infinity, color: "var(--danger)" },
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
    elLevel.style.color = "var(--text-muted)";
    elCoef.innerText = "Коефіцієнт відносної сили: —";
    elFill.style.width = "0%";
    elHint.innerText = !hasWeight
      ? "Додай вагу у вкладці «Вага» — без неї коефіцієнт не порахувати."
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
  elCoef.innerText = `Коефіцієнт відносної сили: ${coef.toFixed(2)}`;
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
// Вправа для прикладу в підказці: підтягування, а якщо їх ще немає — найчастіша
// (список у фільтрі вже відсортований за частотою)
function _chartHintExample() {
  const ft = document.getElementById("filterType");
  if (!ft) return null;
  const values = [...ft.options].map((o) => o.value).filter(Boolean);
  if (values.includes("Підтягування")) return "Підтягування";
  return values[0] || null;
}

// Тап по прикладу в підказці — одразу графік цієї вправи
window.pickChartExercise = (ex) => {
  const ft = document.getElementById("filterType");
  if (!ex || !ft || ![...ft.options].some((o) => o.value === ex)) return;
  ft.value = ex;
  window.onFilterTypeChange();
};

function updateChart(workouts, filterValue) {
  const canvas = document.getElementById("progressChart");
  const ctx = canvas.getContext("2d");
  const chartCard = canvas.parentElement.parentElement;
  const container = canvas.parentElement;

  // Створюємо преміальну текстову підказку
  let hint = document.getElementById("chartHint");
  if (!hint) {
    hint = document.createElement("div");
    hint.id = "chartHint";
    hint.style.cssText = `position: absolute; top: 0; left: 0; width: 100%; height: 100%; box-sizing: border-box; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 15px; background: linear-gradient(135deg, rgba(99, 102, 241, 0.05), rgba(16, 185, 129, 0.05)); border: 2px dashed rgba(99, 102, 241, 0.3); border-radius: 20px; pointer-events: none; user-select: none; -webkit-user-select: none; display: none;`;

    // Підказка «прозора» для дотиків (pointer-events: none), а кнопка-приклад — ні
    hint.innerHTML = `<div style="font-size: 3rem; filter: drop-shadow(0 10px 15px rgba(99,102,241,0.3)); margin-bottom: 10px;">📊</div><div style="color: var(--text-main); font-size: 1.1rem; font-weight: 900; letter-spacing: 0.5px; margin-bottom: 10px;">Загальний графік відпочиває</div><div style="color: var(--text-muted); font-size: 0.9rem; line-height: 1.5; max-width: 100%;">Обери щось одне<span id="chartHintEx"> (наприклад, <button type="button" id="chartHintBtn" style="display: inline-block; color: var(--highlight); font: inherit; font-weight: 800; line-height: inherit; background: rgba(245, 158, 11, 0.15); padding: 2px 8px; border-radius: 8px; border: 1px solid rgba(245, 158, 11, 0.3); margin: 0 4px; cursor: pointer; pointer-events: auto; -webkit-tap-highlight-color: transparent;">🦍 Підтягування</button>)</span>, щоб побачити динаміку!</div>`;

    hint.querySelector("#chartHintBtn").addEventListener("click", (e) => {
      window.pickChartExercise(e.currentTarget.dataset.ex);
    });

    container.appendChild(hint);
  }

  // Якщо вибрано "Усі рекорди" або немає тренувань
  if (workouts.length === 0 || !filterValue || filterValue === "none") {
    const ex = _chartHintExample();
    const btn = hint.querySelector("#chartHintBtn");
    hint.querySelector("#chartHintEx").hidden = !ex;
    if (ex) {
      btn.dataset.ex = ex;
      btn.textContent = (ex === "Підтягування" ? "🦍 " : "") + ex;
    }
    chartCard.style.display = "block";
    canvas.style.display = "none";
    hint.style.display = "flex";
    return;
  }

  chartCard.style.display = "block";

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
  canvas.style.display = "block";
  hint.style.display = "none";

  const chartData = [...workouts].reverse();
  const labels = chartData.map((w) => formatDate(w.date));
  const metricIsTime = dualMetric && _metricFor(workouts[0].exercise) === "time";
  const isRunning = workouts.length > 0 &&
    (isRunningExercise(workouts[0].exercise) || _looksLikeTime(workouts[0].count) || metricIsTime);
  const isShuttle = workouts.length > 0 && workouts[0].exercise.startsWith("Човниковий біг");
  // Якщо більшість записів цієї вправи мають додаткову вагу — це вправа з вагою
  const isWeighted = !isRunning && workouts.length > 0
    && workouts.filter(w => hasAddedWeight(w.count)).length > workouts.length / 2;
  const dataPoints = chartData.map((w) => getChartValue(w.count, w.exercise));

  // Знищуємо старий графік при зміні типу (бігові ↔ силові мають різні осі)
  if (myChartInstance) {
    myChartInstance.destroy();
    myChartInstance = null;
  }

  const style = getComputedStyle(document.body);
  const textColor = style.getPropertyValue("--text-muted").trim() || "#888";
  const gridColor = style.getPropertyValue("--border").trim() || "rgba(255,255,255,0.1)";
  const highlightColor = style.getPropertyValue("--accent").trim() || "#6366f1";

  let gradient = ctx.createLinearGradient(0, 0, 0, 400);
  gradient.addColorStop(0, "rgba(99, 102, 241, 0.5)");
  gradient.addColorStop(1, "rgba(99, 102, 241, 0.0)");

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
          borderColor: highlightColor,
          backgroundColor: gradient,
          borderWidth: 4,
          pointBackgroundColor: "#fff",
          pointBorderColor: highlightColor,
          pointBorderWidth: 2,
          pointRadius: 5,
          pointHoverRadius: 7,
          tension: 0.4,
          // Вісь часу човника перевернута (менший час — вище), тож заливка
          // до «origin» ішла від лінії ВГОРУ. "start" — до нижнього краю (найбільший час).
          fill: isShuttle ? "start" : true,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          labels: {
            color: textColor,
            font: { family: "Nunito", weight: "bold" },
          },
        },
        tooltip: {
          backgroundColor: "rgba(15, 23, 42, 0.9)",
          titleFont: { family: "Nunito", size: 14 },
          bodyFont: { family: "Nunito", size: 14 },
          padding: 12,
          cornerRadius: 12,
          callbacks: isRunning ? {
            label: (ctx) => {
              const t = formatChartTime(ctx.parsed.y, isShuttle);
              return `Час: ${t}`;
            }
          } : (isWeighted ? {
            label: (ctx) => `Вага: ${ctx.parsed.y} кг`
          } : undefined),
        },
      },
      scales: {
        x: {
          ticks: { color: textColor, font: { family: "Nunito" } },
          grid: { color: gridColor, drawBorder: false },
        },
        y: {
          ticks: {
            color: textColor,
            font: { family: "Nunito" },
            callback: isRunning
              ? (val) => formatChartTime(val, isShuttle)
              : (isWeighted ? (val) => val + " кг" : undefined),
          },
          grid: { color: gridColor, drawBorder: false, borderDash: [5, 5] },
          beginAtZero: !isRunning,
          reverse: isShuttle, // менший час = вище на графіку
          title: isRunning
            ? { display: true, text: isShuttle ? "Час (хв:сс.мс)" : "Час", color: textColor, font: { family: "Nunito", weight: "bold" } }
            : (isWeighted
                ? { display: true, text: "Вага (кг)", color: textColor, font: { family: "Nunito", weight: "bold" } }
                : undefined),
        },
      },
    },
  });
}
window.renderUI = () => {
  renderPedestal();
  renderGlobalStats();
  renderSportStatus();

  const filterType = document.getElementById("filterType");
  const filterSub  = document.getElementById("filterSub");

  const typeVal = filterType?.value || "";
  const subVal  = (filterSub && filterSub.style.display !== "none") ? filterSub.value : "";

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
      container.innerHTML = '<div class="empty-state">Записів не знайдено</div>';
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

  let timelineHTML = "";

  // Рендер Таймлайну
  filteredWorkouts.forEach((w, index) => {
    let diffHTML = "";

    if (filterValue && filterValue !== "none" && index < filteredWorkouts.length - 1) {
      let prevW = filteredWorkouts[index + 1];
      let currentVal = getChartValue(w.count, w.exercise);
      let prevVal = getChartValue(prevW.count, prevW.exercise);
      let diff = Math.round((currentVal - prevVal) * 100) / 100;

      if (isRunningExercise(w.exercise)) {
        // Бігові: менше часу = краще = зелений
        if (diff < 0) diffHTML = `<span class="diff-badge">${formatTimeDiff(diff)}</span>`;
        else if (diff > 0) diffHTML = `<span class="diff-badge negative">${formatTimeDiff(diff)}</span>`;
        else diffHTML = `<span class="diff-badge" style="background:var(--border); color:var(--text-muted);">Без змін</span>`;
      } else {
        if (diff > 0) diffHTML = `<span class="diff-badge">+${diff}</span>`;
        else if (diff < 0) diffHTML = `<span class="diff-badge negative">${diff}</span>`;
        else diffHTML = `<span class="diff-badge" style="background:var(--border); color:var(--text-muted);">Без змін</span>`;
      }
    }

    const safeEx = escapeHTML(w.exercise);
    const safeCount = escapeHTML(w.count);

    const exLabel =
      filterValue && filterValue !== "none" ? `` : `<div class="timeline-ex">${safeEx}</div>`;

    let pbCrown = "";
    if (pbSet.has(w.id)) {
      let daysAgo = getDaysAgo(w.date);
      let daysText = daysAgo === 0 ? "Сьогодні!" : `${daysAgo} дн. тому`;
      pbCrown = `<div style="display: flex; flex-direction: column; align-items: center; justify-content: center; transform: translateY(-5px);">
                           <span class="pb-crown" title="Особистий рекорд!" style="margin: 0;">${ICONS.crown}</span>
                           <span style="font-size: 0.7rem; color: var(--highlight); font-weight: 900; margin-top: 2px; text-shadow: none; letter-spacing: 0.5px;">${daysText}</span>
                       </div>`;
    }

    let noteIcon = w.note
      ? `<span class="note-toggle" onclick="toggleNote('${w.id}')" title="Відкрити нотатку">${ICONS.note}</span>`
      : "";
    let safeNote = escapeHTML(w.note);
    let noteHTML = w.note
      ? `<div id="note-${w.id}" class="note-content">${safeNote}</div>`
      : "";

    let videoBtn =
      w.videoUrl && isAdmin
        ? `<a href="${w.videoUrl}" target="_blank" class="video-link-btn" title="Дивитися відео">${ICONS.video} Відео</a>`
        : "";

    let resultBtn =
      w.resultUrl
        ? `<a href="${w.resultUrl}" target="_blank" class="result-link-btn" title="Сторінка з результатом">${ICONS.bolt} Результат</a>`
        : "";

    const displayDate = formatDate(w.date);

    let rmVal = calculate1RM(w.count, w.date);
    let allowedEx = ["Підтягування", "Відтискання", "Бруси"];
    let rmBadgeTimeline =
      allowedEx.includes(w.exercise) && rmVal > 0
        ? `<span style="font-size: 0.8rem; color: var(--success); margin-left: 8px; font-weight: 800; border: 1px dashed var(--success); padding: 2px 6px; border-radius: 8px; background: rgba(16, 185, 129, 0.1);" title="Теоретичний 1ПМ">${ICONS.bulb} +${rmVal} кг</span>`
        : "";

    timelineHTML += `
            <div class="timeline-item">
                <div class="timeline-dot"></div>
                <div class="timeline-header">
                    <span class="timeline-date">${ICONS.cal} ${displayDate}</span>
                    ${
                      isAdmin
                        ? `
                        <div>
                            <button class="btn-edit" onclick="editEntry('${w.id}')">${ICONS.edit} Редаг.</button>
                            <button class="btn-del" onclick="deleteEntry('${w.id}')">Видалити</button>
                        </div>
                    `
                        : ""
                    }
                </div>
                ${exLabel}
                <div class="timeline-content" style="flex-wrap: wrap;">
                    <div style="display: flex; justify-content: space-between; align-items: center; width: 100%;">
                        <div style="display: flex; align-items: center; flex-wrap: wrap; gap: 4px;">
                            <span class="timeline-val">${safeCount}</span>
                            ${rmBadgeTimeline}
                            ${diffHTML}
                            ${videoBtn}  ${resultBtn}  ${noteIcon}
                        </div>
                        <div style="font-size: 1.5rem;">${pbCrown}</div>
                    </div>
                    ${noteHTML}
                </div>
            </div>`;
  });

  // 🚀 МАГІЯ ОПТИМІЗАЦІЇ: Відкладаємо важкий рендер DOM і графіків до наступного кадру
  requestAnimationFrame(() => {
    container.innerHTML = timelineHTML;
    updateChart(filteredWorkouts, filterValue || "none");
  });
};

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
    _refreshCustomExList();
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

    document.getElementById("status").innerText = "Хмара синхронізована ✅";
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
  const OWNER_KEY = "visitorOwner"; // пристрій, на якому входив адмін, — не рахуємо
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* noop */ } };

  // Перший виклик onAuthStateChanged приходить, коли Firebase уже відновив сесію,
  // тож адміна не сплутаємо з гостем навіть на повільному телефоні.
  let firstAuth = true;
  onAuthStateChanged(auth, (user) => {
    if (user) lsSet(OWNER_KEY, "1");
    if (!firstAuth) return;
    firstAuth = false;
    if (user || lsGet(OWNER_KEY) === "1") return;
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
  if (auth.currentUser) {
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
  if (auth.currentUser) {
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

  // Архів — для досягнень. Доступний лише адміну.
  if (auth.currentUser) {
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

  if (DOM.exSelect) {
    DOM.exSelect.selectedIndex = 0;
    uiLogic();
  }

  if (DOM.oneRmContainer) DOM.oneRmContainer.style.display = "none";
}

// Кнопка скасування редагування
DOM.cancelEditBtn?.addEventListener("click", () => {
  editingId = null;
  DOM.saveBtn.innerText = "Зберегти трофей";
  DOM.cancelEditBtn.style.display = "none";
  clearForm();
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

  if ([...DOM.exSelect.options].some((opt) => opt.value === baseType)) {
    DOM.exSelect.value = baseType;
    DOM.customEx.value = "";
  } else {
    DOM.exSelect.value = "custom";
    DOM.customEx.value = workout.exercise;
  }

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
    let distMatch = countStr.match(/([\d.]+)\s*км/);
    DOM.runDistance.value = distMatch ? distMatch[1] : "";
    // Витягуємо час mm:ss
    let tMatch = countStr.match(/(\d+):(\d+)/);
    if (tMatch) {
      DOM.runMin.value = tMatch[1];
      DOM.runSec.value = tMatch[2];
    }
  } else if (baseType === EX.SPRINT) {
    // "100 м (12.5 с)" або "12.5 с (100 м)"
    let distMatch = countStr.match(/([\d.]+)\s*м/);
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
  } else if (DOM.exSelect.value === EX.CUSTOM) {
    DOM.customResultStr.value = valStr;
    DOM.customMin.value = min;
    DOM.customSec.value = sec;
  } else {
    DOM.workoutCount.value = parseFloat(valStr) || "";
    DOM.exMin.value = min;
    DOM.exSec.value = sec;
  }

  DOM.saveBtn.innerText = "Оновити запис";
  DOM.cancelEditBtn.style.display = "block";
  window.scrollTo({ top: 0, behavior: "smooth" });

  update1RM();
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

function _initResTypes() {
  const row = document.getElementById("resTypeRow");
  if (!row) return;
  row.querySelectorAll(".res-type").forEach((btn) => {
    btn.addEventListener("click", () => {
      _resType = btn.dataset.rtype;
      row.querySelectorAll(".res-type").forEach((b) => b.classList.toggle("active", b === btn));
      _showResPane();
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

// Список раніше введених нестандартних вправ
function _refreshCustomExList() {
  const dl = document.getElementById("customExList");
  if (!dl || !window.allWorkouts) return;
  const base = ["Підтягування", "Відтискання", "Бруси", "Біг", "Спринт", "Човниковий біг"];
  const freq = {};
  allWorkouts.forEach((w) => {
    const ex = w.exercise;
    if (!ex) return;
    if (base.some((b) => ex === b || ex.startsWith(b + " "))) return;
    freq[ex] = (freq[ex] || 0) + 1;
  });
  const names = Object.keys(freq).sort((a, b) => freq[b] - freq[a]);
  dl.innerHTML = names.map((n) => '<option value="' + escapeHTML(n) + '"></option>').join("");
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
    const select = document.getElementById("exSelect").value;
    const { exerciseName, finalResult } = buildWorkoutResult(select);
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
    document.getElementById("status").innerText = "Збереження...";

    // 5. Делегуємо роботу з базою даних
    const commitRes = await processWorkoutDB(
      { exerciseName, date, finalResult, noteValue, videoValue, resultValue },
      editingId,
    );

    // 4. Очищуємо UI
    if (editingId) {
      editingId = null;
      document.getElementById("saveBtn").innerText = "Зберегти трофей";
      document.getElementById("cancelEditBtn").style.display = "none";
    }
    clearForm();

    document.getElementById("status").innerText = "Рекорд збережено 🏆";
    showToast("Збережено: " + exerciseName + " — " + finalResult +
      (commitRes === "slow" ? " · офлайн: синхронізується, коли буде мережа" : ""));
    setTimeout(() => {
      document.getElementById("status").innerText = "Хмара синхронізована ✅";
    }, 3000);
  } catch (err) {
    if (err.message && !err.code) {
      // Помилки валідації з нашого Builder'а (генеруються через throw new Error)
      showToast(err.message, "err");
    } else if (err.code === "permission-denied") {
      showToast("Доступ заборонено — база відхилила запит", "err");
    } else {
      showToast("Помилка: " + err.message, "err");
    }
    document.getElementById("status").innerText = "Хмара синхронізована ✅";
  } finally {
    document.getElementById("saveBtn").disabled = false;
  }
});

// ЕКСПОРТ
document.getElementById("exportBtn").addEventListener("click", () => {
  if (!isAdmin || allWorkouts.length === 0) return;
  let csvContent = "Дата,Вправа,Результат\n";
  allWorkouts.forEach((w) => {
    csvContent += `"${w.date}","${w.exercise}","${w.count}"\n`;
  });
  const blob = new Blob(["\uFEFF" + csvContent], {
    type: "text/csv;charset=utf-8;",
  });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `Рекорди_${new Date().toISOString().split("T")[0]}.csv`;
  link.click();
});

// === БЕЗПЕЧНЕ ВИДАЛЕННЯ (Атомарна транзакція) ===
window.deleteEntry = async (id) => {
  if (!isAdmin || !confirm("Видалити цей рекорд?")) return;
  const workout = allWorkouts.find((x) => x.id === id);
  if (workout) {
    try {
      document.getElementById("status").innerText = "Видалення...";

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

      document.getElementById("status").innerText = res === "slow" ? "Видалено (офлайн) 🗑️" : "Видалено 🗑️";
      setTimeout(() => {
        document.getElementById("status").innerText = "Хмара синхронізована ✅";
      }, 2000);
    } catch (e) {
      if (e.code === "permission-denied") {
        alert("🛡️ Доступ заборонено! База захищена правилами безпеки.");
      } else {
        alert("Помилка при видаленні: " + e.message);
      }
      document.getElementById("status").innerText = "Помилка видалення ❌";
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
  const statusEl = document.getElementById("status");
  try {
    statusEl.innerText = "Перерахунок усієї історії…";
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
    statusEl.innerText = "Хмара синхронізована ✅";
    showToast("Рекорди перераховано: " + allW.length + " записів");
  } catch (e) {
    console.error("Перерахунок:", e);
    statusEl.innerText = "Хмара синхронізована ✅";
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
  const btn = document.getElementById("installPwaBtn");
  if (btn) btn.style.display = "none";
});

document.addEventListener("DOMContentLoaded", () => {
  const btn = document.getElementById("installPwaBtn");
  if (!btn) return;

  // Якщо запущено як встановлений додаток — кнопку не показуємо
  if (_isStandalone()) {
    btn.style.display = "none";
    return;
  }

  btn.addEventListener("click", async () => {
    // Закриваємо меню
    document.getElementById("sideMenu")?.classList.remove("open");
    document.getElementById("menuOverlay")?.classList.remove("active");
    document.getElementById("menuTrigger")?.classList.remove("active");
    document.body.style.overflow = "";

    if (_deferredInstall) {
      // Нативний промпт від Chrome/Edge/Brave
      _deferredInstall.prompt();
      const { outcome } = await _deferredInstall.userChoice;
      console.log("[PWA] User choice:", outcome);
      if (outcome === "accepted") {
        _deferredInstall = null;
        btn.style.display = "none";
      }
    } else {
      // Браузер не дає програмний промпт — показуємо інструкцію
      const ua = navigator.userAgent;
      let msg = "";
      if (/iPhone|iPad|iPod/.test(ua)) {
        msg = "На iPhone (Safari):\n\n1. Натисни кнопку «Поділитись» внизу екрану ⬆️\n2. Вибери «На екран Домівки»\n3. Підтверди «Додати»";
      } else if (/Android/.test(ua)) {
        msg = "На Android:\n\n1. Натисни ⋮ (три крапки) у меню браузера зверху справа\n2. Вибери «Встановити додаток» або «Додати на головний екран»\n3. Підтверди «Встановити»\n\nЯкщо такої опції немає — оновіть сторінку і спробуйте знову через 5 секунд.";
      } else {
        msg = "Натисни на меню браузера (⋮ або ☰) → «Встановити додаток» або «Додати на головний екран»";
      }
      alert(msg);
    }
  });
});
function calculateSobriety() {
  const alcoholStart = new Date(2023, 7, 24); // 24.08.2023 (місяці починаються з 0, тому 7 = серпень)
  const smokingStart = new Date(2024, 7, 24); // 24.08.2024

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

  document.getElementById("soberAlcohol").innerText = alc.detailed;
  document.getElementById("soberAlcoholDays").innerText =
    `(Всього: ${alc.total} дн)`;

  document.getElementById("soberSmoking").innerText = smk.detailed;
  document.getElementById("soberSmokingDays").innerText =
    `(Всього: ${smk.total} дн)`;
}

calculateExperience();
calculateSobriety();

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
  const st = document.getElementById("status");
  if (st) st.innerText = "⚠️ Додай правило weight_private у Firestore";
  if (window.showToast) window.showToast("🔒 Немає доступу до weight_private — додай правило у Firestore", "err");
}

window.listenToPrivateWeight = () => {
  if (_privWeightUnsub) { _privWeightUnsub(); _privWeightUnsub = null; }
  _privWeights = {};
  if (!auth.currentUser) return;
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
  if (_privMigrationDone || !auth.currentUser) return;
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
    if (moved && window.showToast) window.showToast("🔒 Приватні заміри перенесено в захищену колекцію (" + moved + ")");
  } catch (e) {
    _privMigrationDone = false;
    console.warn("Private weight migration:", e);
    if (e && e.code === "permission-denied") _warnPrivRules();
  }
}

// --- АВТОЗАПОВНЕННЯ ФОРМИ З ОСТАННЬОГО ЗВАЖУВАННЯ ---
window.autofillWeightForm = (force) => {
  if (!allWeights || allWeights.length === 0) return;

  const last = allWeights.find((w) => BODY_KEYS.some((k) => _measVal(w, k) > 0)) || allWeights[0];

  const fieldMap = {
    mNeck:        "neck",
    mShoulders:   "shoulders",
    mChest:       "chest",
    mWaist:       "waist",
    mBicep:       "bicep",
    mThigh:       "thigh",
    mCalf:        "calf",
    mForearm:     "forearm",
  };

  Object.entries(fieldMap).forEach(([id, key]) => {
    const el = document.getElementById(id);
    if (!el) return;
    const val = _measVal(last, key);
    if ((force || !el.value) && val > 0) el.value = val;
  });

  // Приватні — тільки адміну, з weight_private
  if (isAdmin) {
    const priv = _latestPrivVals();
    [["mPenisLength", "penisLength"], ["mPenisGirth", "penisGirth"]].forEach(([id, key]) => {
      const el = document.getElementById(id);
      if (!el) return;
      if ((force || !el.value) && priv[key] > 0) el.value = priv[key];
    });
  }

  // Зріст
  const heightEl = document.getElementById("userHeight");
  if (heightEl && (force || !heightEl.value) && last.height && parseFloat(last.height) > 0) {
    heightEl.value = parseFloat(last.height);
    localStorage.setItem("userHeight", last.height);
  }

  // Вага тіла
  const weightEl = document.getElementById("weightValue");
  if (weightEl && (force || !weightEl.value) && last.weight && parseFloat(last.weight) > 0) {
    weightEl.value = parseFloat(last.weight);
  }
};

// Викликаємо при перемиканні на вкладку "Вага"
document.querySelectorAll('.nav-btn[data-tab="tab-weight"]').forEach((btn) => {
  btn.addEventListener("click", () => {
    setTimeout(() => { if (window.autofillWeightForm) window.autofillWeightForm(true); }, 50);
  });
});
// Збереження нової ваги
const saveWeightBtn = document.getElementById("saveWeightBtn");
if (saveWeightBtn) {
  saveWeightBtn.addEventListener("click", async () => {
    if (!isAdmin) return;

    const date = document.getElementById("weightDate").value;
    const weight = parseFloat(document.getElementById("weightValue").value);
    const heightVal = document.getElementById("userHeight").value;

    // Збираємо заміри тіла
    const measurements = {
      neck: parseFloat(document.getElementById("mNeck").value) || 0,
      shoulders: parseFloat(document.getElementById("mShoulders").value) || 0,
      chest: parseFloat(document.getElementById("mChest").value) || 0,
      waist: parseFloat(document.getElementById("mWaist").value) || 0,
      bicep: parseFloat(document.getElementById("mBicep").value) || 0,
      thigh: parseFloat(document.getElementById("mThigh").value) || 0,
      calf: parseFloat(document.getElementById("mCalf").value) || 0,
      forearm: parseFloat(document.getElementById("mForearm").value) || 0,
    };
    // Приватні — НЕ в публічний документ
    const priv = {
      penisLength: parseFloat(document.getElementById("mPenisLength")?.value) || 0,
      penisGirth: parseFloat(document.getElementById("mPenisGirth")?.value) || 0,
    };

    if (heightVal) localStorage.setItem("userHeight", heightVal);

    if (!date || isNaN(weight) || weight <= 0) {
      alert("Вкажіть правильну дату та вагу (більше 0)!");
      return;
    }

    try {
      document.getElementById("status").innerText = "Збереження даних тіла...";

      const dataToWrite = {
        date: date,
        weight: weight,
        height: parseFloat(heightVal) || 0,
        ...measurements,
        updatedAt: Date.now(),
      };

      let savedId;
      if (_editingWeightId) {
        // Режим редагування — оновлюємо існуючий запис.
        // Заодно прибираємо приватні поля, якщо вони лишились у старому документі.
        savedId = _editingWeightId;
        await setDoc(doc(db, "weight", savedId), {
          ...dataToWrite,
          penisLength: deleteField(),
          penisGirth: deleteField(),
        }, { merge: true });
        _editingWeightId = null;
        const saveBtn2 = document.getElementById("saveWeightBtn");
        if (saveBtn2) { saveBtn2.textContent = "Зберегти дані тіла"; saveBtn2.style.background = ""; }
        document.getElementById("cancelWeightEditBtn")?.remove();
      } else {
        // Новий запис
        const ref = await addDoc(weightColRef, { ...dataToWrite, createdAt: Date.now() });
        savedId = ref.id;
      }

      // Приватні заміри — окремо, у захищену колекцію з тим самим id
      if (priv.penisLength > 0 || priv.penisGirth > 0 || _privWeights[savedId]) {
        try {
          await setDoc(doc(db, "weight_private", savedId),
            { ...priv, date: date, updatedAt: Date.now() }, { merge: true });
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

      document.getElementById("status").innerText = "Дані тіла оновлено ⚖️";
      setTimeout(() => {
        document.getElementById("status").innerText = "Хмара синхронізована ✅";
      }, 3000);
    } catch (err) {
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

  const fieldMap = {
    mNeck: "neck", mShoulders: "shoulders", mChest: "chest",
    mWaist: "waist", mBicep: "bicep", mThigh: "thigh",
    mCalf: "calf", mForearm: "forearm",
  };
  Object.entries(fieldMap).forEach(([elId, key]) => {
    const el = document.getElementById(elId);
    const v = _measVal(entry, key);
    if (el) el.value = v > 0 ? v : "";
  });
  // Приватні — з weight_private
  [["mPenisLength", "penisLength"], ["mPenisGirth", "penisGirth"]].forEach(([elId, key]) => {
    const el = document.getElementById(elId);
    const v = _privValFor(id, entry, key);
    if (el) el.value = v > 0 ? v : "";
  });

  // Показуємо кнопку "Скасувати" і міняємо текст кнопки збереження
  const saveBtn = document.getElementById("saveWeightBtn");
  if (saveBtn) {
    saveBtn.textContent = "💾 Оновити запис";
    saveBtn.style.background = "linear-gradient(135deg, #f59e0b, #d97706)";
  }

  let cancelBtn = document.getElementById("cancelWeightEditBtn");
  if (!cancelBtn) {
    cancelBtn = document.createElement("button");
    cancelBtn.id = "cancelWeightEditBtn";
    cancelBtn.className = "btn-outline-accent";
    cancelBtn.textContent = "✕ Скасувати редагування";
    cancelBtn.style.marginTop = "8px";
    cancelBtn.addEventListener("click", () => {
      _editingWeightId = null;
      if (saveBtn) {
        saveBtn.textContent = "Зберегти дані тіла";
        saveBtn.style.background = "";
      }
      cancelBtn.remove();
      // Відновлюємо автозаповнення
      if (window.autofillWeightForm) window.autofillWeightForm(true);
    });
    saveBtn?.parentNode?.insertBefore(cancelBtn, saveBtn.nextSibling);
  }

  // Прокрутка до форми
  document.getElementById("weightAdminPanel")?.scrollIntoView({ behavior: "smooth", block: "start" });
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
  container.innerHTML = "";

  // Логіка ІМТ (BMI)
  const bmiContainer = document.getElementById("bmiContainer");
  if (bmiContainer) {
    if (allWeights.length > 0) {
      const latestWeight = parseFloat(allWeights[0].weight) || 0;
      const heightCm = parseFloat(localStorage.getItem("userHeight"));

      if (
        !isNaN(heightCm) &&
        heightCm >= 30 &&
        heightCm <= 300 &&
        latestWeight > 0
      ) {
        const heightM = heightCm / 100;
        const bmi = (latestWeight / (heightM * heightM)).toFixed(1);
        let category = "";
        let bClass = "";
        if (bmi < 18.5) {
          category = "Недостатня вага";
          bClass = "bmi-warn";
        } else if (bmi < 25) {
          category = "Норма";
          bClass = "bmi-normal";
        } else if (bmi < 30) {
          category = "Зайва вага";
          bClass = "bmi-warn";
        } else {
          category = "Ожиріння";
          bClass = "bmi-danger";
        }

        bmiContainer.innerHTML = `<div class="bmi-badge ${bClass}">ІМТ: ${bmi} (${category})</div>`;
        document.getElementById("userHeight").value = heightCm;
      } else {
        bmiContainer.innerHTML = `<div style="font-size:0.85rem; color:var(--text-muted);">Вкажіть зріст у панелі вище, щоб побачити ІМТ</div>`;
      }
    } else {
      bmiContainer.innerHTML = "";
    }
  }

  if (allWeights.length === 0) {
    container.innerHTML =
      '<div class="empty-state">Ще немає записів ваги. Час зважитися!</div>';
    updateWeightChart();
    return;
  }

  let weightHTML = ""; // Коробка для ваги

  allWeights.forEach((w, index) => {
    let diffHTML = "";
    if (index < allWeights.length - 1) {
      let prevW = allWeights[index + 1];
      let diff = Math.round((w.weight - prevW.weight) * 10) / 10;
      if (diff > 0)
        diffHTML = `<span class="diff-badge negative">+${diff} кг</span>`;
      else if (diff < 0)
        diffHTML = `<span class="diff-badge">${diff} кг</span>`;
      else
        diffHTML = `<span class="diff-badge" style="background:var(--border); color:var(--text-muted);">Без змін</span>`;
    }

    const displayDate = formatDate(w.date);

    weightHTML += `
            <div class="timeline-item">
                <div class="timeline-dot" style="background: var(--highlight); border-color: var(--bg-color); box-shadow: 0 0 10px var(--highlight);"></div>
                <div class="timeline-header">
                    <span class="timeline-date">${ICONS.cal} ${displayDate}</span>
                    <div style="display:flex;gap:6px">
                      ${isAdmin ? `<button class="btn-edit" onclick="editWeightEntry('${w.id}')">✎ Редаг.</button>` : ""}
                      ${isAdmin ? `<button class="btn-del" onclick="deleteWeightEntry('${w.id}')">Видалити</button>` : ""}
                    </div>
                </div>
                <div class="timeline-content">
                    <span class="timeline-val">${w.weight} <span style="font-size: 1rem; color: var(--text-muted);">кг</span> ${diffHTML}</span>
                </div>
            </div>`;
  });

  container.innerHTML = weightHTML; // Вставляємо все за один раз

  // Викликаємо оновлення залежних елементів
  renderUI();
  renderBodyMap();
  updateWeightChart();
}

// Побудова графіка маси тіла
function updateWeightChart() {
  const canvas = document.getElementById("weightChart");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");

  const chartData = [...allWeights].reverse();
  const labels = chartData.map((w) => w.date);
  const dataPoints = chartData.map((w) => w.weight);

  // 🚀 ОПТИМІЗАЦІЯ: Оновлюємо дані, якщо графік вже є
  if (weightChartInstance) {
    weightChartInstance.data.labels = labels;
    weightChartInstance.data.datasets[0].data = dataPoints;
    weightChartInstance.update(); // Плавна анімація коливань ваги
  } else {
    // Створюємо вперше
    const style = getComputedStyle(document.body);
    const textColor = style.getPropertyValue("--text-muted").trim() || "#888";
    const gridColor =
      style.getPropertyValue("--border").trim() || "rgba(255,255,255,0.1)";
    const highlightColor =
      style.getPropertyValue("--highlight").trim() || "#f59e0b";

    let gradient = ctx.createLinearGradient(0, 0, 0, 400);
    gradient.addColorStop(0, "rgba(245, 158, 11, 0.5)");
    gradient.addColorStop(1, "rgba(245, 158, 11, 0.0)");

    weightChartInstance = new Chart(ctx, {
      type: "line",
      data: {
        labels: labels,
        datasets: [
          {
            label: "Динаміка ваги (кг)",
            data: dataPoints,
            borderColor: highlightColor,
            backgroundColor: gradient,
            borderWidth: 4,
            pointBackgroundColor: "#fff",
            pointBorderColor: highlightColor,
            pointBorderWidth: 2,
            pointRadius: 5,
            pointHoverRadius: 7,
            tension: 0.4,
            fill: true,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            labels: {
              color: textColor,
              font: { family: "Nunito", weight: "bold" },
            },
          },
          tooltip: {
            backgroundColor: "rgba(15, 23, 42, 0.9)",
            titleFont: { family: "Nunito", size: 14 },
            bodyFont: { family: "Nunito", size: 14 },
            padding: 12,
            cornerRadius: 12,
          },
        },
        scales: {
          x: {
            ticks: { color: textColor, font: { family: "Nunito" } },
            grid: { color: gridColor, drawBorder: false },
          },
          y: {
            ticks: { color: textColor, font: { family: "Nunito" } },
            grid: { color: gridColor, drawBorder: false, borderDash: [5, 5] },
            beginAtZero: false,
          },
        },
      },
    });
  }
}

function calculateExperience() {
  // Дата початку: 21.01.2023
  const startDate = new Date(2023, 0, 21);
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

  const expDetailedEl = document.getElementById("expDetailed");
  const expTotalEl = document.getElementById("expTotalDays");

  if (expDetailedEl && expTotalEl) {
    expDetailedEl.innerText = detailedText.trim();
    expTotalEl.innerText = `(Всього: ${diffDays} ${getWordForm(diffDays, "день", "дні", "днів")})`;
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
        document.getElementById("status").innerText = "Збереження фото...";
        await addDoc(collection(db, "photos"), {
          date: date,
          url: url,
          createdAt: Date.now(),
        });
        document.getElementById("photoUrl").value = "";
        document.getElementById("status").innerText = "Фото додано ✅";
      } catch (err) {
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

  // Фото прогресу — лише адміну (у правилах photos читає тільки адмін)
  if (!auth.currentUser) {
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

  // Знімаємо клас сітки з головного контейнера, бо тепер у нас будуть групи
  container.classList.remove("photo-grid");

  if (allPhotos.length === 0) {
    container.innerHTML =
      '<div class="empty-state">Ще немає жодного фото. Час додати перше!</div>';
    return;
  }

  // 1. Групуємо всі фотографії по їхніх датах
  const photosByDate = {};
  const sortedDates = []; // Щоб зберегти правильний порядок від найновіших

  allPhotos.forEach((p) => {
    if (!photosByDate[p.date]) {
      photosByDate[p.date] = [];
      sortedDates.push(p.date);
    }
    photosByDate[p.date].push(p);
  });

  // 2. Будуємо HTML-код: Заголовок дати -> Сітка фотографій цієї дати
  let html = "";
  sortedDates.forEach((dateStr) => {
    html += `
      <div class="photo-date-group">
          <div class="photo-date-header">
              ${ICONS.cal} ${formatDate(dateStr)}
          </div>
          <div class="photo-grid">`;

    // Вставляємо всі фото, які належать до цієї дати
    photosByDate[dateStr].forEach((p) => {
      let directUrl = getDriveDirectLink(p.url);
      html += `
              <div class="photo-card">
                  <img src="${directUrl}" alt="Progress Photo" loading="lazy" onclick="window.open('${p.url}', '_blank')" title="Відкрити оригінал на Диску">
                  <button class="photo-del-btn" onclick="deletePhoto('${p.id}')" title="Видалити">✖</button>
              </div>`;
    });

    html += `
          </div>
      </div>`;
  });

  container.innerHTML = html;
};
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
// === ЛОГІКА БІЧНОГО МЕНЮ ===
{
  const menuTrigger = document.getElementById("menuTrigger");
  const sideMenu = document.getElementById("sideMenu");
  const closeMenuBtn = document.getElementById("closeMenu");
  const menuOverlay = document.getElementById("menuOverlay");

  if (menuTrigger && sideMenu && closeMenuBtn && menuOverlay) {
    function openMenu() {
      sideMenu.classList.add("open");
      menuOverlay.classList.add("active");
      menuTrigger.classList.add("active");
      document.body.style.overflow = "hidden";
    }

    function closeMenu() {
      sideMenu.classList.remove("open");
      menuOverlay.classList.remove("active");
      menuTrigger.classList.remove("active");
      document.body.style.overflow = "";
    }

    menuTrigger.addEventListener("click", () =>
      sideMenu.classList.contains("open") ? closeMenu() : openMenu()
    );
    closeMenuBtn.addEventListener("click", closeMenu);
    menuOverlay.addEventListener("click", closeMenu);

    document.querySelectorAll(".side-menu__item").forEach((item) => {
      if (item.id !== "musicToggle") {
        item.addEventListener("click", closeMenu);
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && sideMenu.classList.contains("open")) closeMenu();
    });
  }
}
