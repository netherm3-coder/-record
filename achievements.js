// ================================================================
//  achievements.js — Система досягнень
// ================================================================

const MILESTONES = [
  // === СИЛОВІ ===
  { id: "first_pullup", name: "Перший Pull-up", description: "Перший рекорд у підтягуваннях", icon: "🎯", category: "strength", reward: 10,
    condition: (w) => w.some(r => r.exercise === "Підтягування"),
    progress: (w) => w.some(r => r.exercise === "Підтягування") ? 1 : 0 },

  { id: "ten_pullups", name: "10 Підтягувань", description: "Досягнути 10 повторень", icon: "💪", category: "strength", reward: 15,
    condition: (w) => w.some(r => r.exercise === "Підтягування" && parseInt(r.count) >= 10),
    progress: (w) => {
      const max = Math.max(0, ...w.filter(r => r.exercise === "Підтягування").map(r => parseInt(r.count) || 0));
      return Math.min(1, max / 10);
    }},

  { id: "twenty_pullups", name: "20 Підтягувань", description: "Досягнути 20 повторень", icon: "🔥", category: "strength", reward: 25,
    condition: (w) => w.some(r => r.exercise === "Підтягування" && parseInt(r.count) >= 20),
    progress: (w) => {
      const max = Math.max(0, ...w.filter(r => r.exercise === "Підтягування").map(r => parseInt(r.count) || 0));
      return Math.min(1, max / 20);
    }},

  { id: "fifty_pullups", name: "50 Підтягувань", description: "Феноменальні 50 повторень", icon: "🏆", category: "strength", reward: 50,
    condition: (w) => w.some(r => r.exercise === "Підтягування" && parseInt(r.count) >= 50),
    progress: (w) => {
      const max = Math.max(0, ...w.filter(r => r.exercise === "Підтягування").map(r => parseInt(r.count) || 0));
      return Math.min(1, max / 50);
    }},

  { id: "strength_master", name: "Силовий рекордсмен", description: "3+ рекорди в силових дисциплінах", icon: "⚡", category: "strength", reward: 20,
    condition: (w) => {
      const strength = ["Підтягування", "Відтискання", "Бруси"];
      return strength.filter(ex => w.some(r => r.exercise === ex)).length >= 3;
    },
    progress: (w) => {
      const strength = ["Підтягування", "Відтискання", "Бруси"];
      return Math.min(1, strength.filter(ex => w.some(r => r.exercise === ex)).length / 3);
    }},

  { id: "iron_will", name: "Залізна воля", description: "7 днів поспіль з рекордами", icon: "🛡️", category: "strength", reward: 30,
    condition: (w) => calculateStreak(w) >= 7,
    progress: (w) => Math.min(1, calculateStreak(w) / 7) },

  { id: "marathon_30", name: "Марафон 30", description: "30 днів поспіль", icon: "🌟", category: "strength", reward: 75,
    condition: (w) => calculateStreak(w) >= 30,
    progress: (w) => Math.min(1, calculateStreak(w) / 30) },

  { id: "month_titan", name: "Титан місяця", description: "10+ рекордів за один місяць", icon: "👑", category: "strength", reward: 40,
    condition: (w) => maxRecordsInMonth(w) >= 10,
    progress: (w) => Math.min(1, maxRecordsInMonth(w) / 10) },

  // === ШВИДКІСНІ ===
  { id: "sprinter", name: "Спринтер", description: "Перший рекорд у спринті", icon: "⚡", category: "speed", reward: 10,
    condition: (w) => w.some(r => r.exercise && r.exercise.includes("Спринт")),
    progress: (w) => w.some(r => r.exercise && r.exercise.includes("Спринт")) ? 1 : 0 },

  { id: "lightning", name: "Блискавиця", description: "5 рекордів у швидкісних", icon: "🌪️", category: "speed", reward: 30,
    condition: (w) => w.filter(r => r.exercise && (r.exercise.includes("Спринт") || r.exercise.includes("Човниковий"))).length >= 5,
    progress: (w) => Math.min(1, w.filter(r => r.exercise && (r.exercise.includes("Спринт") || r.exercise.includes("Човниковий"))).length / 5) },

  // === ВИТРИВАЛІСТЬ ===
  { id: "marathoner", name: "Марафонець", description: "Перший рекорд у бігу", icon: "🏃", category: "endurance", reward: 10,
    condition: (w) => w.some(r => r.exercise && r.exercise.includes("Біг")),
    progress: (w) => w.some(r => r.exercise && r.exercise.includes("Біг")) ? 1 : 0 },

  { id: "iron_lungs", name: "Залізні легені", description: "10 бігових рекордів", icon: "🫁", category: "endurance", reward: 35,
    condition: (w) => w.filter(r => r.exercise && r.exercise.includes("Біг")).length >= 10,
    progress: (w) => Math.min(1, w.filter(r => r.exercise && r.exercise.includes("Біг")).length / 10) },

  // === ТВЕРЕЗІСТЬ ===
  { id: "sober_7", name: "7 днів тверезості", description: "Тиждень без алкоголю", icon: "🍃", category: "sober", reward: 15,
    condition: (w, sd) => sd >= 7, progress: (w, sd) => Math.min(1, sd / 7) },
  { id: "sober_30", name: "30 днів тверезості", description: "Місяць без алкоголю", icon: "🌱", category: "sober", reward: 30,
    condition: (w, sd) => sd >= 30, progress: (w, sd) => Math.min(1, sd / 30) },
  { id: "sober_100", name: "100 днів", description: "Сотня без зривів", icon: "💚", category: "sober", reward: 75,
    condition: (w, sd) => sd >= 100, progress: (w, sd) => Math.min(1, sd / 100) },
  { id: "sober_365", name: "Рік тверезості", description: "365 днів без зривів", icon: "🏅", category: "sober", reward: 200,
    condition: (w, sd) => sd >= 365, progress: (w, sd) => Math.min(1, sd / 365) },

  // === ЗАГАЛЬНІ ===
  { id: "first_step", name: "Перший крок", description: "Перший рекорд у системі", icon: "🚀", category: "general", reward: 5,
    condition: (w) => w.length >= 1, progress: (w) => Math.min(1, w.length) },

  { id: "collector", name: "Колекціонер", description: "10+ рекордів", icon: "📦", category: "general", reward: 20,
    condition: (w) => w.length >= 10, progress: (w) => Math.min(1, w.length / 10) },

  { id: "archivist", name: "Архіватор", description: "50+ рекордів", icon: "📚", category: "general", reward: 50,
    condition: (w) => w.length >= 50, progress: (w) => Math.min(1, w.length / 50) },

  { id: "historian", name: "Історик", description: "Записи протягом 6+ місяців", icon: "📜", category: "general", reward: 40,
    condition: (w) => spanInMonths(w) >= 6, progress: (w) => Math.min(1, spanInMonths(w) / 6) },

  { id: "comeback", name: "Повернення", description: "Запис після 30+ днів перерви", icon: "🔄", category: "general", reward: 25,
    condition: (w) => hasComeback(w), progress: (w) => hasComeback(w) ? 1 : 0 },

  { id: "diversity", name: "Різноманітність", description: "Записи у 5+ дисциплінах", icon: "🎨", category: "general", reward: 30,
    condition: (w) => new Set(w.map(r => r.exercise)).size >= 5,
    progress: (w) => Math.min(1, new Set(w.map(r => r.exercise)).size / 5) },

  // === ПРОГРЕСІЯ ===
  { id: "improvement", name: "Поліпшення", description: "Побити свій рекорд", icon: "📈", category: "progress", reward: 15,
    condition: (w) => hasImprovement(w), progress: (w) => hasImprovement(w) ? 1 : 0 },

  { id: "win_streak", name: "Серія перемог", description: "Побити рекорд 3 рази", icon: "🎖️", category: "progress", reward: 35,
    condition: (w) => maxImprovements(w) >= 3, progress: (w) => Math.min(1, maxImprovements(w) / 3) },

  { id: "century_pullups", name: "100 підтягувань", description: "Досягнути 100 повторень — легенда", icon: "💎", category: "strength", reward: 150,
    condition: (w) => w.some(r => r.exercise === "Підтягування" && parseInt(r.count) >= 100),
    progress: (w) => {
      const max = Math.max(0, ...w.filter(r => r.exercise === "Підтягування").map(r => parseInt(r.count) || 0));
      return Math.min(1, max / 100);
    }},

  { id: "perfectionist", name: "Перфекціоніст", description: "20+ записів у одній дисципліні", icon: "🎯", category: "progress", reward: 25,
    condition: (w) => maxRecordsPerExercise(w) >= 20, progress: (w) => Math.min(1, maxRecordsPerExercise(w) / 20) },

  // === АРХІВ (private_logs) ===
  { id: "archive_pioneer", name: "Першопроходець", description: "Додати 2 записи в архів за день", icon: "🌱", category: "archive", reward: 10,
    condition: (w, sd, logs) => maxLogsPerDay(logs) >= 2,
    progress: (w, sd, logs) => Math.min(1, maxLogsPerDay(logs) / 2) },

  { id: "archive_focused", name: "Зосереджений", description: "Додати 5 записів в архів за день", icon: "🔬", category: "archive", reward: 25,
    condition: (w, sd, logs) => maxLogsPerDay(logs) >= 5,
    progress: (w, sd, logs) => Math.min(1, maxLogsPerDay(logs) / 5) },

  { id: "archive_obsessed", name: "Одержимий", description: "Додати 10 записів в архів за день", icon: "🌀", category: "archive", reward: 50,
    condition: (w, sd, logs) => maxLogsPerDay(logs) >= 10,
    progress: (w, sd, logs) => Math.min(1, maxLogsPerDay(logs) / 10) },

  { id: "archive_burst", name: "Сплеск", description: "2 записи в архів за 45 хвилин", icon: "⚡", category: "archive", reward: 15,
    condition: (w, sd, logs) => maxLogsInWindow(logs, 45 * 60000) >= 2,
    progress: (w, sd, logs) => Math.min(1, maxLogsInWindow(logs, 45 * 60000) / 2) },

  { id: "archive_storm", name: "Шторм", description: "3 записи в архів за 45 хвилин", icon: "🌪️", category: "archive", reward: 35,
    condition: (w, sd, logs) => maxLogsInWindow(logs, 45 * 60000) >= 3,
    progress: (w, sd, logs) => Math.min(1, maxLogsInWindow(logs, 45 * 60000) / 3) },

  { id: "archive_mythic_s", name: "Сенс життя", description: "Зафіксувати запис із рангом «S»", icon: "💞", category: "archive", reward: 500,
    condition: (w, sd, logs) => logs.some(l => l.is_s === true),
    progress: (w, sd, logs) => logs.some(l => l.is_s === true) ? 1 : 0 },

  // Записи зі знаком "+" (is_hardcore)
  { id: "archive_painter", name: "Маляр", description: "10 записів в архів зі знаком «+»", icon: "🎨", category: "archive", reward: 20,
    condition: (w, sd, logs) => _countPlus(logs) >= 10,
    progress: (w, sd, logs) => Math.min(1, _countPlus(logs) / 10) },

  { id: "archive_gourmet", name: "Гурман", description: "50 записів в архів зі знаком «+»", icon: "🍽️", category: "archive", reward: 60,
    condition: (w, sd, logs) => _countPlus(logs) >= 50,
    progress: (w, sd, logs) => Math.min(1, _countPlus(logs) / 50) },

  { id: "archive_savor", name: "Смакування моменту", description: "Запис зі знаком «+» та нотаткою «TB»", icon: "🍷", category: "archive", reward: 40,
    condition: (w, sd, logs) => _hasPlusWithNote(logs, "TB"),
    progress: (w, sd, logs) => _hasPlusWithNote(logs, "TB") ? 1 : 0 },

  // === ЖИМ ЛЕЖАЧИ ===
  { id: "bench_100", name: "Прощавай, пустий гриф", description: "Жим лежачи 100 кг", icon: "🏋️", category: "strength", reward: 40,
    condition: (w) => maxWeightFor(w, "Жим лежачи") >= 100,
    progress: (w) => Math.min(1, maxWeightFor(w, "Жим лежачи") / 100) },

  { id: "bench_150", name: "Гриф починає гнутися", description: "Жим лежачи 150 кг", icon: "💥", category: "strength", reward: 80,
    condition: (w) => maxWeightFor(w, "Жим лежачи") >= 150,
    progress: (w) => Math.min(1, maxWeightFor(w, "Жим лежачи") / 150) },

  { id: "bench_200", name: "Прощавай, легка атлетико", description: "Жим лежачи 200 кг", icon: "🦍", category: "strength", reward: 150,
    condition: (w) => maxWeightFor(w, "Жим лежачи") >= 200,
    progress: (w) => Math.min(1, maxWeightFor(w, "Жим лежачи") / 200) },

  // === МЕТА (рахується від суми зароблених очок) ===
  { id: "persistent", name: "Завзятий", description: "Набрати 2800 очок за досягнення", icon: "🔱", category: "general", reward: 300, meta: true,
    condition: (w, sd, logs, earned) => earned >= 2800,
    progress: (w, sd, logs, earned) => Math.min(1, (earned || 0) / 2800) },

  // === БІГ ===
  { id: "odyssey", name: "Одіссея", description: "1000 км сумарно за всі заходи", icon: "🗺️", category: "endurance", reward: 250,
    condition: (w) => totalKm(w) >= 1000,
    progress: (w) => Math.min(1, totalKm(w) / 1000) },

  { id: "run1k_400", name: "Замість кави", description: "1 км за 4:00", icon: "☕", category: "endurance", reward: 25,
    condition: (w) => bestTimeFor(w, "Біг 1 км", 240),
    progress: (w) => timeProgress(w, "Біг 1 км", 240) },

  { id: "run1k_330", name: "Сталеве серце", description: "1 км за 3:30", icon: "🫀", category: "endurance", reward: 60,
    condition: (w) => bestTimeFor(w, "Біг 1 км", 210),
    progress: (w) => timeProgress(w, "Біг 1 км", 210) },

  { id: "run1k_250", name: "Анаеробний ліміт", description: "1 км за 2:50", icon: "🔥", category: "endurance", reward: 120,
    condition: (w) => bestTimeFor(w, "Біг 1 км", 170),
    progress: (w) => timeProgress(w, "Біг 1 км", 170) },

  { id: "run1k_235", name: "Елітна каста", description: "1 км за 2:35", icon: "👑", category: "endurance", reward: 250,
    condition: (w) => bestTimeFor(w, "Біг 1 км", 155),
    progress: (w) => timeProgress(w, "Біг 1 км", 155) },

  { id: "run3k_1100", name: "Авангард", description: "3 км за 11:00", icon: "🎖️", category: "endurance", reward: 90,
    condition: (w) => bestTimeFor(w, "Біг 3 км", 660),
    progress: (w) => timeProgress(w, "Біг 3 км", 660) },

  // === ЗАГАЛЬНІ ===
  { id: "polyglot", name: "Поліглот", description: "5 нестандартних вправ", icon: "🧩", category: "general", reward: 35,
    condition: (w) => customExCount(w) >= 5,
    progress: (w) => Math.min(1, customExCount(w) / 5) },

  { id: "night_shift", name: "Нічна зміна", description: "Зробити запис після 00:00", icon: "🌙", category: "general", reward: 25,
    condition: (w, sd, logs) => hasNightEntry(w, logs),
    progress: (w, sd, logs) => hasNightEntry(w, logs) ? 1 : 0 },

  // === СТРІЛЬБА ===
  { id: "ammo_1000", name: "Пристрілка", description: "1000 набоїв сумарно", icon: "🎯", category: "shooting", reward: 40,
    condition: () => totalRounds() >= 1000,
    progress: () => Math.min(1, totalRounds() / 1000) },

  { id: "ammo_5000", name: "Невпинний тригер", description: "5000 набоїв сумарно", icon: "🔫", category: "shooting", reward: 100,
    condition: () => totalRounds() >= 5000,
    progress: () => Math.min(1, totalRounds() / 5000) },

  { id: "ammo_10000", name: "Стрілецький пакгауз", description: "10 000 набоїв сумарно", icon: "📦", category: "shooting", reward: 200,
    condition: () => totalRounds() >= 10000,
    progress: () => Math.min(1, totalRounds() / 10000) },

  { id: "arsenal", name: "Арсенал", description: "11 різних зразків зброї", icon: "⚔️", category: "shooting", reward: 80,
    condition: () => uniqueWeapons() >= 11,
    progress: () => Math.min(1, uniqueWeapons() / 11) },

  { id: "smoke_bolt", name: "Дим з-під затвора", description: "200 набоїв за одну сесію", icon: "💨", category: "shooting", reward: 50,
    condition: () => maxRoundsPerDay() >= 200,
    progress: () => Math.min(1, maxRoundsPerDay() / 200) },

  { id: "calibrated", name: "Калібрований", description: "Стріляти з 7 різних калібрів", icon: "🧮", category: "shooting", reward: 60,
    condition: () => uniqueCalibers() >= 7,
    progress: () => Math.min(1, uniqueCalibers() / 7) },

  // === КОЛЕКЦІЯ БАНОК (дані з window.allCans) ===
  { id: "cans_10", name: "Перша полиця", description: "10 банок у колекції", icon: "🥫", category: "cans", reward: 15,
    condition: () => cansHave() >= 10,
    progress: () => Math.min(1, cansHave() / 10) },

  { id: "cans_25", name: "Стелаж", description: "25 банок у колекції", icon: "🗄️", category: "cans", reward: 35,
    condition: () => cansHave() >= 25,
    progress: () => Math.min(1, cansHave() / 25) },

  { id: "cans_50", name: "Склад енергії", description: "50 банок у колекції", icon: "🔋", category: "cans", reward: 70,
    condition: () => cansHave() >= 50,
    progress: () => Math.min(1, cansHave() / 50) },

  { id: "cans_100", name: "Музей банок", description: "100 банок у колекції", icon: "🏛️", category: "cans", reward: 150,
    condition: () => cansHave() >= 100,
    progress: () => Math.min(1, cansHave() / 100) },

  { id: "cans_ltd_1", name: "Лімітка", description: "Перша лімітована, колаб чи сезонна банка", icon: "💎", category: "cans", reward: 15,
    condition: () => cansSpecial() >= 1,
    progress: () => Math.min(1, cansSpecial()) },

  { id: "cans_ltd_5", name: "Мисливець за лімітками", description: "5 лімітованих банок", icon: "🔎", category: "cans", reward: 40,
    condition: () => cansSpecial() >= 5,
    progress: () => Math.min(1, cansSpecial() / 5) },

  { id: "cans_ltd_15", name: "Рідкісний екземпляр", description: "15 лімітованих банок", icon: "🦄", category: "cans", reward: 90,
    condition: () => cansSpecial() >= 15,
    progress: () => Math.min(1, cansSpecial() / 15) },

  { id: "cans_importer", name: "Імпортер", description: "Банки з 5 країн маркування", icon: "🌍", category: "cans", reward: 50,
    condition: () => cansCountries() >= 5,
    progress: () => Math.min(1, cansCountries() / 5) },

  { id: "cans_zone", name: "Зона відчуження", description: "3 різні банки серії S.T.A.L.K.E.R.", icon: "☢️", category: "cans", reward: 50,
    condition: () => cansStalker() >= 3,
    progress: () => Math.min(1, cansStalker() / 3) },

  { id: "cans_taster", name: "Дегустатор", description: "Оцінити смак 25 енергетиків", icon: "👅", category: "cans", reward: 30,
    condition: () => cansRated() >= 25,
    progress: () => Math.min(1, cansRated() / 25) },

  { id: "cans_trader", name: "Обмінник", description: "10 дублів на обмін", icon: "🔁", category: "cans", reward: 30,
    condition: () => cansDupes() >= 10,
    progress: () => Math.min(1, cansDupes() / 10) },
];

// ================================================================
//  ХЕЛПЕРИ ДЛЯ НОВИХ ДОСЯГНЕНЬ
// ================================================================

// Сума кілометрів з назв вправ ("Біг 5 км", "Марш 30 км")
function totalKm(workouts) {
  let sum = 0;
  (workouts || []).forEach((w) => {
    const m = String(w.exercise || "").match(/([\d.]+)\s*км/i);
    if (m) sum += parseFloat(m[1]) || 0;
  });
  return sum;
}

// Найкращий (найменший) час для дисципліни, у секундах
function bestSecFor(workouts, exName) {
  let best = Infinity;
  (workouts || []).forEach((w) => {
    if (w.exercise !== exName) return;
    const m = String(w.count || "").match(/(\d+):(\d+)(?::(\d+))?/);
    if (!m) return;
    const sec = m[3] !== undefined
      ? +m[1] * 3600 + +m[2] * 60 + +m[3]
      : +m[1] * 60 + +m[2];
    if (sec > 0 && sec < best) best = sec;
  });
  return best;
}
function bestTimeFor(workouts, exName, targetSec) {
  return bestSecFor(workouts, exName) <= targetSec;
}
function timeProgress(workouts, exName, targetSec) {
  const best = bestSecFor(workouts, exName);
  if (!isFinite(best) || best <= 0) return 0;
  return Math.min(1, targetSec / best);
}

// Кількість нестандартних вправ
function customExCount(workouts) {
  const base = ["Підтягування", "Відтискання", "Бруси", "Біг", "Спринт", "Човниковий біг"];
  const set = new Set();
  (workouts || []).forEach((w) => {
    const ex = w.exercise;
    if (!ex) return;
    if (base.some((b) => ex === b || ex.startsWith(b + " "))) return;
    set.add(ex);
  });
  return set.size;
}

// Нічний запис (00:00–04:59) — з тренувань або з архіву
function hasNightEntry(workouts, logs) {
  const isNight = (ts) => {
    const h = new Date(ts).getHours();
    return h >= 0 && h < 5;
  };
  if ((workouts || []).some((w) => w.createdAt && isNight(w.createdAt))) return true;
  if ((logs || []).some((l) => l.timestamp && isNight(l.timestamp))) return true;
  return false;
}

// --- Стрільба (дані з window.allShootingLogs) ---
// Лише набої: записи гранат (kind: "grenade") не додаються ні до набоїв,
// ні до зразків зброї, ні до калібрів
function _shots() { return (window.allShootingLogs || []).filter((x) => x.kind !== "grenade"); }
function totalRounds() {
  return _shots().reduce((s, x) => s + (parseInt(x.count) || 0), 0);
}
function uniqueWeapons() {
  return new Set(_shots().map((x) => String(x.weapon || "").trim().toLowerCase()).filter(Boolean)).size;
}
function uniqueCalibers() {
  return new Set(_shots().map((x) => String(x.caliber || "").trim().toLowerCase()).filter(Boolean)).size;
}
function maxRoundsPerDay() {
  const byDay = {};
  _shots().forEach((x) => {
    if (!x.date) return;
    byDay[x.date] = (byDay[x.date] || 0) + (parseInt(x.count) || 0);
  });
  const vals = Object.values(byDay);
  return vals.length ? Math.max(...vals) : 0;
}

// --- Колекція банок (дані з window.allCans) ---
function _cansAll() { return window.allCans || []; }
function _cansHaveList() { return _cansAll().filter((c) => c.status === "have"); }
function cansHave() { return _cansHaveList().length; }
function cansSpecial() {
  return _cansHaveList().filter((c) => ["limited", "collab", "seasonal", "regional"].includes(c.edition)).length;
}
function cansCountries() {
  return new Set(_cansHaveList().map((c) => String(c.country || "").trim().toLowerCase()).filter(Boolean)).size;
}
// Різні назви банок, де в серії або назві є S.T.A.L.K.E.R. / Сталкер
function cansStalker() {
  const names = new Set();
  _cansHaveList().forEach((c) => {
    const hay = (String(c.series || "") + " " + String(c.name || "")).toLowerCase().replace(/[.\s\-_]/g, "");
    if (hay.includes("stalker") || hay.includes("сталкер")) {
      names.add(String(c.name || "").trim().toLowerCase());
    }
  });
  return names.size;
}
function cansRated() {
  return _cansAll().filter((c) => c.status !== "want" && parseFloat(c.rating) > 0).length;
}
function cansDupes() {
  return _cansHaveList().reduce((s, c) => s + Math.max(0, (parseInt(c.qty) || 1) - 1), 0);
}
// Максимальна додаткова вага для вправи ("1 (+90 кг)" -> 90)
function maxWeightFor(workouts, exName) {
  const needle = String(exName).toLowerCase();
  let max = 0;
  (workouts || []).forEach((w) => {
    if (!w.exercise || !String(w.exercise).toLowerCase().includes(needle)) return;
    const m = String(w.count).match(/\(\s*\+?\s*([\d.]+)\s*кг\s*\)/i);
    if (m) { const v = parseFloat(m[1]); if (v > max) max = v; }
  });
  return max;
}

// Хелпери для "+" досягнень
function _isPlus(log) {
  return log.is_hardcore === true || (typeof log.note === "string" && /\+/.test(log.note));
}
function _countPlus(logs) {
  if (!logs) return 0;
  return logs.filter(_isPlus).length;
}
function _hasPlusWithNote(logs, noteText) {
  if (!logs) return false;
  const target = String(noteText).trim().toLowerCase();
  return logs.some(l => _isPlus(l) && typeof l.note === "string" && l.note.trim().toLowerCase().includes(target));
}

// ================================================================
//  ХЕЛПЕРИ
// ================================================================
function calculateStreak(workouts) {
  if (workouts.length === 0) return 0;
  const dates = [...new Set(workouts.map(w => w.date))].sort().reverse();
  if (dates.length === 0) return 0;
  let streak = 1;
  let prev = new Date(dates[0]);
  for (let i = 1; i < dates.length; i++) {
    const cur = new Date(dates[i]);
    const diff = Math.round((prev - cur) / 86400000);
    if (diff === 1) { streak++; prev = cur; }
    else break;
  }
  return streak;
}

function maxRecordsInMonth(workouts) {
  const buckets = {};
  workouts.forEach(w => {
    if (!w.date) return;
    const m = w.date.substring(0, 7);
    buckets[m] = (buckets[m] || 0) + 1;
  });
  return Math.max(0, ...Object.values(buckets));
}

function spanInMonths(workouts) {
  if (workouts.length === 0) return 0;
  const dates = workouts.map(w => new Date(w.date)).filter(d => !isNaN(d));
  if (dates.length === 0) return 0;
  const min = Math.min(...dates.map(d => d.getTime()));
  const max = Math.max(...dates.map(d => d.getTime()));
  return (max - min) / (30 * 86400000);
}

function hasComeback(workouts) {
  if (workouts.length < 2) return false;
  const sorted = [...workouts].sort((a, b) => new Date(a.date) - new Date(b.date));
  for (let i = 1; i < sorted.length; i++) {
    const diff = (new Date(sorted[i].date) - new Date(sorted[i-1].date)) / 86400000;
    if (diff >= 30) return true;
  }
  return false;
}

function hasImprovement(workouts) {
  const byEx = {};
  workouts.forEach(w => {
    if (!byEx[w.exercise]) byEx[w.exercise] = [];
    byEx[w.exercise].push(w);
  });
  for (const ex in byEx) {
    const sorted = [...byEx[ex]].sort((a, b) => new Date(a.date) - new Date(b.date));
    let best = 0;
    for (const w of sorted) {
      const v = parseInt(w.count) || 0;
      if (best > 0 && v > best) return true;
      if (v > best) best = v;
    }
  }
  return false;
}

function maxImprovements(workouts) {
  const byEx = {};
  workouts.forEach(w => {
    if (!byEx[w.exercise]) byEx[w.exercise] = [];
    byEx[w.exercise].push(w);
  });
  let max = 0;
  for (const ex in byEx) {
    const sorted = [...byEx[ex]].sort((a, b) => new Date(a.date) - new Date(b.date));
    let best = 0, count = 0;
    for (const w of sorted) {
      const v = parseInt(w.count) || 0;
      if (best > 0 && v > best) count++;
      if (v > best) best = v;
    }
    if (count > max) max = count;
  }
  return max;
}

function maxRecordsPerExercise(workouts) {
  const buckets = {};
  workouts.forEach(w => { buckets[w.exercise] = (buckets[w.exercise] || 0) + 1; });
  return Math.max(0, ...Object.values(buckets));
}

function maxLogsPerDay(logs) {
  if (!logs || logs.length === 0) return 0;
  const buckets = {};
  logs.forEach(l => {
    const d = new Date(l.timestamp);
    const key = d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate();
    buckets[key] = (buckets[key] || 0) + 1;
  });
  return Math.max(0, ...Object.values(buckets));
}

function maxLogsInWindow(logs, windowMs) {
  if (!logs || logs.length < 2) return logs ? logs.length : 0;
  const sorted = [...logs].map(l => l.timestamp).sort((a, b) => a - b);
  let max = 1, left = 0;
  for (let right = 0; right < sorted.length; right++) {
    while (sorted[right] - sorted[left] > windowMs) left++;
    if (right - left + 1 > max) max = right - left + 1;
  }
  return max;
}


// ================================================================
//  РІВНІ (як у PUBG): споріднені досягнення — одна картка з рівнями
// ================================================================
const TIER_GROUPS = {
  pullups:     { title: "Підтягування",   ids: ["first_pullup", "ten_pullups", "twenty_pullups", "fifty_pullups", "century_pullups"] },
  bench:       { title: "Жим лежачи",     ids: ["bench_100", "bench_150", "bench_200"] },
  sober:       { title: "Тверезість",     ids: ["sober_7", "sober_30", "sober_100", "sober_365"] },
  volume:      { title: "Обсяг записів",  ids: ["first_step", "collector", "archivist"] },
  streak:      { title: "Серія днів",     ids: ["iron_will", "marathon_30"] },
  arch_day:    { title: "Записи за день", ids: ["archive_pioneer", "archive_focused", "archive_obsessed"] },
  arch_burst:  { title: "Сплеск",         ids: ["archive_burst", "archive_storm"] },
  arch_plus:   { title: "Записи «+»",     ids: ["archive_painter", "archive_gourmet"] },
  run1km:      { title: "1 км на час",    ids: ["run1k_400", "run1k_330", "run1k_250", "run1k_235"] },
  ammo:        { title: "Настріл",        ids: ["ammo_1000", "ammo_5000", "ammo_10000"] },
  cans:        { title: "Колекція банок", ids: ["cans_10", "cans_25", "cans_50", "cans_100"] },
  cans_ltd:    { title: "Лімітки",        ids: ["cans_ltd_1", "cans_ltd_5", "cans_ltd_15"] },
};

const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];

// id -> { group, level, total }
const TIER_OF = {};
Object.keys(TIER_GROUPS).forEach((g) => {
  TIER_GROUPS[g].ids.forEach((id, i) => {
    TIER_OF[id] = { group: g, level: i + 1, total: TIER_GROUPS[g].ids.length };
  });
});

// ================================================================
//  ЛОГІКА ДОСЯГНЕНЬ
// ================================================================
const CATEGORIES = {
  all: "Усі",
  strength: "Силові",
  speed: "Швидкість",
  endurance: "Витривалість",
  sober: "Тверезість",
  archive: "Архів",
  shooting: "Стрільба",
  cans: "Банки",
  general: "Загальні",
  progress: "Прогресія",
};

// Дата «Без алкоголю з» — з Налаштувань (app.js кладе її в window.__soberSince), інакше та, що була в коді
function getSobrietyDays() {
  const v = typeof window.__soberSince === "string" && /^\d{4}-\d{2}-\d{2}$/.test(window.__soberSince) ? window.__soberSince : "2023-08-24";
  const [y, m, d] = v.split("-").map(Number);
  return Math.max(0, Math.floor((Date.now() - new Date(y, m - 1, d).getTime()) / 86400000));
}

// Архів, стрільба й банки — приватні дані: гість їх не бачить узагалі
// (раніше бачив заблокованими, а архівні — ще й з описами).
const PRIVATE_CATEGORIES = ["archive", "shooting", "cans"];
// «Чистий» сховано від гостей (Налаштування) — тверезість теж приватна
function _privateCategories() {
  return window.__soberHidden ? PRIVATE_CATEGORIES.concat("sober") : PRIVATE_CATEGORIES;
}
function _visibleMilestones() {
  if (window.__isAdmin) return MILESTONES;
  const hidden = _privateCategories();
  return MILESTONES.filter((m) => !hidden.includes(m.category));
}

window.computeAchievements = (workouts) => {
  const sd = getSobrietyDays();
  const logs = window.__isAdmin ? (window.allPrivateLogs || []) : [];
  const w = workouts || [];
  const list = _visibleMilestones();

  // 1-й прохід — усі, крім мета-досягнень
  const base = {};
  list.forEach((m) => {
    if (m.meta) return;
    base[m.id] = {
      isUnlocked: m.condition(w, sd, logs),
      progress: m.progress(w, sd, logs),
    };
  });

  // Сума зароблених очок (без мета) — для мета-досягнень
  const earned = list
    .filter((m) => !m.meta && base[m.id] && base[m.id].isUnlocked)
    .reduce((sum, m) => sum + m.reward, 0);

  return list.map((m) => {
    const r = m.meta
      ? { isUnlocked: m.condition(w, sd, logs, earned), progress: m.progress(w, sd, logs, earned) }
      : base[m.id];
    return { ...m, isUnlocked: r.isUnlocked, progress: r.progress, tier: TIER_OF[m.id] || null };
  });
};

// ================================================================
//  ІКОНКИ ДОСЯГНЕНЬ — власний лінійний набір (24×24, колір — від категорії)
//  Ключ — назва групи рівнів (TIER_GROUPS) або id досягнення.
// ================================================================
const ACH_ICON = {
  // Групи рівнів
  pullups: '<path d="M4 4h16"/><path d="M12 20V8.5M7.5 13L12 8.5l4.5 4.5"/>',
  bench: '<path d="M2.5 10v4M5.5 7.5v9M18.5 7.5v9M21.5 10v4M5.5 12h13"/>',
  sober: '<path d="M12 21v-8"/><path d="M12 13c0-4.2 3-7 8-7 0 5-3 7.8-8 7z"/><path d="M12 15.5c0-3.2-2.2-5.5-6.5-5.5 0 3.6 2.5 5.6 6.5 5.5z"/>',
  volume: '<path d="M12 3l8.5 4.5L12 12 3.5 7.5z"/><path d="M3.5 12L12 16.5 20.5 12M3.5 16.5L12 21l8.5-4.5"/>',
  streak: '<path d="M12 3c.6 3.6 5 5.4 5 10.2A5 5 0 0 1 7 13.2c0-2.2 1-3.9 2.5-5 .2 1.6 1 2.7 2.1 3.1C11 8.6 11.4 5.6 12 3z"/>',
  arch_day: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4M9 15l2 2 4-4"/>',
  arch_burst: '<path d="M13 2.5L5 13.5h6.2L10 21.5l8-11h-6.2z"/>',
  arch_plus: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
  run1km: '<circle cx="12" cy="13" r="7.5"/><path d="M12 9v4l2.5 2M10 2.5h4M18.3 6.2l1.4-1.4"/>',
  ammo: '<path d="M9 21v-9.5C9 8 10.2 5.2 12 3.5c1.8 1.7 3 4.5 3 8V21z"/><path d="M9 16.5h6"/>',
  cans: '<path d="M8 3h8l1 2.5V20a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 20V5.5z"/><path d="M7 7.5h10M7 17.5h10"/>',
  cans_ltd: '<path d="M6.5 4h11L21 9l-9 11L3 9z"/><path d="M3 9h18M9.5 4L8 9l4 11 4-11-1.5-5"/>',
  // Окремі
  strength_master: '<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20h7M10 17h4"/>',
  month_titan: '<path d="M3.5 8l4.5 4.2L12 5l4 7.2L20.5 8 18.8 19H5.2z"/>',
  sprinter: '<path d="M3 6l7.5 6L3 18z"/><path d="M12.5 6l7.5 6-7.5 6z"/>',
  lightning: '<path d="M3 8.5h11.5a3 3 0 1 0-3-3"/><path d="M3 12.5h15.5a3 3 0 1 1-3 3"/><path d="M3 16.5h7"/>',
  marathoner: '<path d="M5.5 21V3.5"/><path d="M5.5 4.5h12l-2.2 4 2.2 4h-12"/>',
  iron_lungs: '<path d="M12 3.5v8M12 11.5l-2.5 2M12 11.5l2.5 2"/><path d="M9.5 7C6.3 7 4 10.8 4 15.5 4 18.3 5.4 20 7.4 20c1.6 0 2.6-1 2.6-2.6V11"/><path d="M14.5 7C17.7 7 20 10.8 20 15.5c0 2.8-1.4 4.5-3.4 4.5-1.6 0-2.6-1-2.6-2.6V11"/>',
  historian: '<path d="M3.8 12a8.2 8.2 0 1 0 2.4-5.8"/><path d="M3.5 3.5v4h4M12 8v4.2l3 1.8"/>',
  comeback: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  diversity: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><circle cx="16.5" cy="7.5" r="3.5"/><path d="M4.5 20l3-5.2 3 5.2z"/><rect x="13" y="13" width="7" height="7" rx="3.5"/>',
  improvement: '<path d="M3.5 17l5.5-5.5 4 4 7.5-7.5"/><path d="M15 8h5.5v5.5"/>',
  win_streak: '<circle cx="12" cy="14.5" r="5.5"/><path d="M8.8 10L6.5 3.5h3.8L12 7.5l1.7-4h3.8L15.2 10"/><path d="M10 14.5l1.5 1.5 2.5-3"/>',
  perfectionist: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.8"/><circle cx="12" cy="12" r="1.2"/>',
  archive_mythic_s: '<path d="M12 20s-7.5-4.6-7.5-10.1A4.2 4.2 0 0 1 12 7.6a4.2 4.2 0 0 1 7.5 2.3C19.5 15.4 12 20 12 20z"/>',
  archive_savor: '<path d="M7 3h10v4a5 5 0 0 1-10 0z"/><path d="M12 12v8.5M8 21h8"/>',
  persistent: '<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.3-7.5 9.5-4.3-1.2-7.5-4.9-7.5-9.5V6z"/><path d="M12 8.3l1.2 2.5 2.7.4-2 1.9.5 2.7L12 14.5l-2.4 1.3.5-2.7-2-1.9 2.7-.4z"/>',
  odyssey: '<path d="M9 4L3.5 6.3v13.5L9 17.5l6 2.5 5.5-2.3V4.2L15 6.5z"/><path d="M9 4v13.5M15 6.5V20"/>',
  run3k_1100: '<path d="M5 10.5l7-5 7 5"/><path d="M5 15l7-5 7 5"/><path d="M5 19.5l7-5 7 5"/>',
  polyglot: '<path d="M10 4.5a2 2 0 1 1 4 0V6h4.5v4.5H17a2 2 0 1 0 0 4h1.5V19h-4.5v-1.5a2 2 0 1 0-4 0V19H5.5v-4.5H7a2 2 0 1 0 0-4H5.5V6H10z"/>',
  night_shift: '<path d="M20 14.6A8 8 0 1 1 9.4 4a6.4 6.4 0 0 0 10.6 10.6z"/>',
  arsenal: '<path d="M4 20L18 6M14 4.5h5.5V10"/><path d="M20 20L6 6M4.5 10V4.5H10"/>',
  smoke_bolt: '<path d="M7 18.5a4 4 0 0 1-.3-8A5.3 5.3 0 0 1 16.8 9a3.8 3.8 0 0 1 .2 7.5"/><path d="M7 18.5h10"/>',
  calibrated: '<path d="M4 20L20 4"/><path d="M7.5 16.5l2 2M10.5 13.5l1.5 1.5M13.5 10.5l2 2M16.5 7.5l1.5 1.5"/>',
  cans_importer: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.6 5.6 3.6 9s-1.1 6.4-3.6 9c-2.5-2.6-3.6-5.6-3.6-9S9.5 5.6 12 3z"/>',
  cans_zone: '<path d="M12 3.5L21.5 20h-19z"/><path d="M12 10v4.5M12 17.2v.3"/>',
  cans_taster: '<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z"/>',
  cans_trader: '<path d="M4 8h13M14 5l3 3-3 3"/><path d="M20 16H7M10 13l-3 3 3 3"/>',
  _default: '<circle cx="12" cy="9" r="6"/><path d="M8.6 13.9L7 21.5l5-2.8 5 2.8-1.6-7.6"/>',
};

function achIconKey(a) {
  return (TIER_OF[a.id] && TIER_OF[a.id].group) || a.id;
}
// state: "off" — ще не отримано, "on" — отримано, "max" — усі рівні
function achBadge(a, state, extraCls) {
  const inner = ACH_ICON[achIconKey(a)] || ACH_ICON._default;
  return '<span class="ab-badge cat-' + a.category + " " + state + (extraCls ? " " + extraCls : "") + '">' +
    '<svg viewBox="0 0 24 24" aria-hidden="true">' + inner + "</svg></span>";
}

const _achFmt = (n) => Number(n).toLocaleString("uk-UA");

window.renderAchievementsTab = () => {
  const container = document.getElementById("achievementsContainer");
  if (!container) return;

  // Рахуємо з усієї історії; поки вона вантажиться — не показуємо неповні цифри
  if (!window.allWorkoutsFull) {
    if (window.listenToAllWorkouts) window.listenToAllWorkouts();
    container.innerHTML = '<div class="empty">Рахую досягнення…</div>';
    return;
  }
  const achievements = window.computeAchievements(window.allWorkoutsFull);
  const unlockedCount = achievements.filter((a) => a.isUnlocked).length;
  const totalReward = achievements.filter((a) => a.isUnlocked).reduce((s, a) => s + a.reward, 0);
  const maxReward = achievements.reduce((s, a) => s + a.reward, 0);

  const cats = Object.keys(CATEGORIES).filter((k) => window.__isAdmin || !_privateCategories().includes(k));
  let filter = container.dataset.filter || "all";
  if (!cats.includes(filter)) filter = "all";
  const list = filter === "all" ? achievements : achievements.filter((a) => a.category === filter);

  const byId = {};
  achievements.forEach((a) => { byId[a.id] = a; });

  // Комірки: група рівнів — одна комірка; решта — по одній
  const cells = [];
  const details = {};
  const doneGroups = {};
  list.forEach((a) => {
    if (a.tier) {
      const g = a.tier.group;
      if (doneGroups[g]) return;
      doneGroups[g] = true;
      const steps = TIER_GROUPS[g].ids.map((id) => byId[id]).filter(Boolean);
      const level = steps.filter((x) => x.isUnlocked).length;
      const next = steps[level] || null;
      const shown = level > 0 ? steps[level - 1] : steps[0];
      const isMax = level === steps.length;
      const key = "g:" + g;
      details[key] = { kind: "tier", group: g, steps, level, next, shown, isMax };
      cells.push({
        key,
        unlocked: level > 0,
        sortKey: level > 0 ? -level : 1 - (next ? next.progress : 0),
        badge: achBadge(shown, isMax ? "max" : level > 0 ? "on" : "off"),
        name: shown.name,
        meta: isMax ? "усі рівні" : (level > 0 ? ROMAN[level - 1] + " з " + ROMAN[steps.length - 1] : Math.round((next ? next.progress : 0) * 100) + "%"),
        pips: steps.map((x, i) => '<i class="' + (i < level ? "on" : "") + '"></i>').join(""),
      });
      return;
    }
    const key = a.id;
    details[key] = { kind: "one", a };
    cells.push({
      key,
      unlocked: a.isUnlocked,
      sortKey: a.isUnlocked ? -100 : 1 - a.progress,
      badge: achBadge(a, a.isUnlocked ? "on" : "off"),
      name: a.name,
      meta: a.isUnlocked ? "+" + a.reward + " очок" : Math.round(a.progress * 100) + "%",
      pips: "",
    });
  });

  // Отримані — зверху; далі за близькістю до отримання
  cells.sort((x, y) => (y.unlocked - x.unlocked) || (x.sortKey - y.sortKey));
  container._achDetails = details;

  const pills = cats.map((k) =>
    '<button type="button" class="pill' + (k === filter ? " active" : "") + '" data-filter="' + k + '">' + CATEGORIES[k] + "</button>"
  ).join("");

  const pct = achievements.length ? (unlockedCount / achievements.length) * 100 : 0;
  container.innerHTML =
    '<section class="hero ab-hero">' +
      '<div class="hero-label">Досягнення</div>' +
      '<div class="hero-value tnum">' + unlockedCount + ' <span class="ab-of">/ ' + achievements.length + "</span></div>" +
      '<div class="hero-sub tnum">' + _achFmt(totalReward) + " очок з " + _achFmt(maxReward) + "</div>" +
      '<div class="ab-bar"><div class="goal-bar-fill" style="width:' + pct + '%"></div></div>' +
    "</section>" +
    '<div class="pills ab-pills">' + pills + "</div>" +
    (cells.length
      ? '<div class="ab-grid">' + cells.map((c) =>
          '<button type="button" class="ab-cell' + (c.unlocked ? "" : " is-off") + '" data-ach="' + c.key + '">' +
            c.badge +
            '<span class="ab-name">' + c.name + "</span>" +
            (c.pips ? '<span class="ab-pips">' + c.pips + "</span>" : "") +
            '<span class="ab-meta tnum">' + c.meta + "</span>" +
          "</button>"
        ).join("") + "</div>"
      : '<div class="empty">Тут поки порожньо.</div>');

  if (!container._achInit) {
    container._achInit = true;
    container.addEventListener("click", (e) => {
      const pill = e.target.closest("[data-filter]");
      if (pill) {
        container.dataset.filter = pill.dataset.filter;
        window.renderAchievementsTab();
        return;
      }
      const cell = e.target.closest("[data-ach]");
      if (cell) openAchievementSheet(container._achDetails[cell.dataset.ach]);
    });
  }
};

// Панель досягнення: великий значок, опис, прогрес, рівні
function openAchievementSheet(d) {
  if (!d || !window.openSheet) return;
  const body = document.getElementById("entrySheetBody");
  const foot = document.getElementById("entrySheetFoot");
  if (!body || !foot) return;
  foot.hidden = true;
  foot.innerHTML = "";

  const bar = (p) => '<div class="ab-bar"><div class="goal-bar-fill" style="width:' + Math.round(p * 100) + '%"></div></div>';
  let html = "";
  let title;

  if (d.kind === "tier") {
    const { steps, level, next, shown, isMax, group } = d;
    title = TIER_GROUPS[group].title;
    const earned = steps.filter((x) => x.isUnlocked).reduce((s, x) => s + x.reward, 0);
    const maxG = steps.reduce((s, x) => s + x.reward, 0);
    html += '<div class="ab-detail">' + achBadge(shown, isMax ? "max" : level > 0 ? "on" : "off", "ab-badge-lg") +
      '<div class="ab-d-name">' + shown.name + "</div>" +
      '<div class="ab-d-desc">' + (next ? "Далі: " + next.description : "Усі рівні отримано") + "</div>" +
      (next ? bar(next.progress) + '<div class="ab-d-pct tnum">' + Math.round(next.progress * 100) + "% до рівня " + ROMAN[level] + "</div>" : "") +
      "</div>";
    html += '<dl class="ent-meta">' +
      "<div><dt>Категорія</dt><dd>" + (CATEGORIES[shown.category] || "") + "</dd></div>" +
      '<div><dt>Очки</dt><dd class="tnum">' + earned + " з " + maxG + "</dd></div></dl>";
    html += '<div class="ab-steps">' + steps.map((x, i) =>
      '<div class="ab-step' + (x.isUnlocked ? " done" : "") + '">' +
        '<span class="ab-step-lvl">' + ROMAN[i] + "</span>" +
        '<span class="ab-step-main"><span class="ab-step-name">' + x.name + '</span><span class="ab-step-desc">' + x.description + "</span></span>" +
        '<span class="ab-step-side tnum">' + (x.isUnlocked ? "✓" : "+" + x.reward) + "</span>" +
      "</div>"
    ).join("") + "</div>";
  } else {
    const a = d.a;
    title = a.name;
    html += '<div class="ab-detail">' + achBadge(a, a.isUnlocked ? "on" : "off", "ab-badge-lg") +
      '<div class="ab-d-desc">' + a.description + "</div>" +
      (a.isUnlocked ? '<div class="ab-d-pct text-up">Отримано</div>' : bar(a.progress) + '<div class="ab-d-pct tnum">' + Math.round(a.progress * 100) + "%</div>") +
      "</div>" +
      '<dl class="ent-meta">' +
        "<div><dt>Категорія</dt><dd>" + (CATEGORIES[a.category] || "") + "</dd></div>" +
        '<div><dt>Очки</dt><dd class="tnum">' + (a.isUnlocked ? "+" : "") + a.reward + "</dd></div>" +
      "</dl>";
  }
  body.innerHTML = html;
  window.openSheet("entrySheet", title);
}

// Toast при розблокуванні
let _hasAchBaseline = false;
try { _hasAchBaseline = localStorage.getItem("unlockedAch") !== null; } catch (e) { /* noop */ }
window._lastUnlockedIds = (() => {
  try { return JSON.parse(localStorage.getItem("unlockedAch") || "[]"); } catch (e) { return []; }
})();

window.checkNewAchievements = (workouts) => {
  const achievements = window.computeAchievements(workouts);
  const currentlyUnlocked = achievements.filter(a => a.isUnlocked).map(a => a.id);

  // Перший запуск на цьому пристрої: запам'ятовуємо стан мовчки, а не
  // показуємо «Розблоковано!» за все, що відкрито давно
  if (!_hasAchBaseline) {
    _hasAchBaseline = true;
    window._lastUnlockedIds = currentlyUnlocked;
    try { localStorage.setItem("unlockedAch", JSON.stringify(currentlyUnlocked)); } catch (e) { /* noop */ }
    return;
  }

  const newly = currentlyUnlocked.filter(id => !window._lastUnlockedIds.includes(id));

  newly.forEach(id => {
    const m = MILESTONES.find(x => x.id === id);
    if (m) showAchToast(m);
  });

  if (newly.length > 0) {
    // Об'єднуємо, а не замінюємо: якщо якісь дані ще не підвантажились,
    // уже відкриті досягнення не «забуваються» й не вискакують знову
    window._lastUnlockedIds = [...new Set([...window._lastUnlockedIds, ...currentlyUnlocked])];
    try { localStorage.setItem("unlockedAch", JSON.stringify(window._lastUnlockedIds)); } catch (e) { /* noop */ }
  }
};

function showAchToast(m) {
  const t = document.createElement("div");
  t.className = "ach-toast";
  t.innerHTML = '<div class="ach-toast-icon">' + achBadge(m, "on") + '</div>' +
    '<div class="ach-toast-body">' +
      '<div class="ach-toast-title">Нове досягнення</div>' +
      '<div class="ach-toast-name">' + m.name + '</div>' +
      '<div class="ach-toast-reward">+' + m.reward + ' очок</div>' +
    '</div>';
  document.body.appendChild(t);
  requestAnimationFrame(() => t.classList.add("visible"));
  setTimeout(() => {
    t.classList.remove("visible");
    setTimeout(() => t.remove(), 400);
  }, 3500);
}

// ================================================================
//  ЕКСПОРТ
// ================================================================
window.exportRecordsToCSV = (records) => {
  const headers = ["Дата", "Дисципліна", "Результат", "Доп. вага", "Час", "Нотатка"];
  const rows = records.map(r => [
    r.date || "",
    r.exercise || "",
    r.count || "",
    r.addWeight || "",
    r.time || "",
    (r.note || "").replace(/[\r\n]+/g, " "),
  ]);
  const csv = [headers, ...rows].map(row =>
    row.map(c => '"' + String(c).replace(/"/g, '""') + '"').join(",")
  ).join("\n");

  const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8;" });
  const link = document.createElement("a");
  const fname = "records_" + new Date().toISOString().slice(0, 10) + ".csv";
  link.href = URL.createObjectURL(blob);
  link.download = fname;
  link.click();
  URL.revokeObjectURL(link.href);
};

window.exportRecordsToPDF = async (records) => {
  if (typeof window.jspdf === "undefined") {
    alert("Бібліотека jsPDF ще завантажується. Спробуй за секунду.");
    return;
  }
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({ unit: "mm", format: "a4" });
  pdf.setFont("helvetica");

  // Шапка
  pdf.setFillColor(99, 102, 241);
  pdf.rect(0, 0, 210, 30, "F");
  pdf.setTextColor(255, 255, 255);
  pdf.setFontSize(20);
  pdf.text("MY RECORDS", 105, 15, { align: "center" });
  pdf.setFontSize(11);
  pdf.text("Records Room - Report " + new Date().toLocaleDateString("uk-UA"), 105, 23, { align: "center" });

  pdf.setTextColor(30, 30, 30);
  pdf.setFontSize(13);
  pdf.text("Statistics", 14, 42);

  const exercises = new Set(records.map(r => r.exercise)).size;
  const dates = records.map(r => r.date).filter(Boolean).sort();
  const period = dates.length > 0 ? dates[0] + " — " + dates[dates.length - 1] : "—";

  pdf.setFontSize(10);
  pdf.text("Total records: " + records.length, 14, 50);
  pdf.text("Disciplines: " + exercises, 14, 56);
  pdf.text("Period: " + period, 14, 62);

  // Таблиця
  pdf.setFontSize(13);
  pdf.text("Records List", 14, 76);

  pdf.setFontSize(9);
  pdf.setFillColor(230, 230, 235);
  pdf.rect(14, 80, 182, 7, "F");
  pdf.text("Date", 16, 85);
  pdf.text("Exercise", 45, 85);
  pdf.text("Result", 110, 85);
  pdf.text("Weight", 145, 85);
  pdf.text("Time", 175, 85);

  let y = 92;
  for (const r of records) {
    if (y > 280) { pdf.addPage(); y = 20; }
    pdf.text(String(r.date || "—"), 16, y);
    pdf.text(transliterate(r.exercise || "—").substring(0, 28), 45, y);
    pdf.text(String(r.count || "—"), 110, y);
    pdf.text(String(r.addWeight || "—"), 145, y);
    pdf.text(String(r.time || "—"), 175, y);
    y += 6;
  }

  pdf.save("records_" + new Date().toISOString().slice(0, 10) + ".pdf");
};

// Транслітерація для PDF (jsPDF без UTF-8)
function transliterate(s) {
  if (!s) return "";
  const map = {
    'а':'a','б':'b','в':'v','г':'h','ґ':'g','д':'d','е':'e','є':'ie','ж':'zh','з':'z',
    'и':'y','і':'i','ї':'i','й':'i','к':'k','л':'l','м':'m','н':'n','о':'o','п':'p',
    'р':'r','с':'s','т':'t','у':'u','ф':'f','х':'kh','ц':'ts','ч':'ch','ш':'sh','щ':'shch',
    'ь':'','ю':'iu','я':'ia',
    'А':'A','Б':'B','В':'V','Г':'H','Ґ':'G','Д':'D','Е':'E','Є':'Ye','Ж':'Zh','З':'Z',
    'И':'Y','І':'I','Ї':'Yi','Й':'Y','К':'K','Л':'L','М':'M','Н':'N','О':'O','П':'P',
    'Р':'R','С':'S','Т':'T','У':'U','Ф':'F','Х':'Kh','Ц':'Ts','Ч':'Ch','Ш':'Sh','Щ':'Shch',
    'Ь':'','Ю':'Yu','Я':'Ya'
  };
  return s.split("").map(c => map[c] !== undefined ? map[c] : c).join("");
}

// ================================================================
//  МОДАЛЬНЕ ВІКНО ЕКСПОРТУ
// ================================================================
window.showExportModal = () => {
  const body = document.getElementById("entrySheetBody");
  const foot = document.getElementById("entrySheetFoot");
  if (!body || !foot || !window.openSheet) return;
  const n = window.allWorkouts ? window.allWorkouts.length : 0;
  body.innerHTML = '<p class="export-info">Файл з усіма завантаженими записами (' + n + '). CSV відкривається в таблицях, PDF — для друку.</p>';
  foot.hidden = false;
  foot.innerHTML =
    '<button type="button" class="btn btn-secondary" id="expCsv">CSV</button>' +
    '<button type="button" class="btn btn-primary" id="expPdf">PDF</button>';
  foot.onclick = async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.id === "expCsv") {
      window.exportRecordsToCSV(window.allWorkouts || []);
      window.closeSheet();
    } else if (b.id === "expPdf") {
      b.disabled = true;
      await window.exportRecordsToPDF(window.allWorkouts || []);
      window.closeSheet();
    }
  };
  window.openSheet("entrySheet", "Експорт рекордів");
};

// Кількість мілстоунів (для перевірки версії)
window.ACH_MILESTONES_COUNT = MILESTONES.length;
