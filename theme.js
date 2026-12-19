// ================================================================
//  theme.js — тема для всіх сторінок
//  localStorage «workoutTheme»: "dark" (за замовчуванням) | "light" | "system".
//  «system» — як у телефоні, і змінюється разом із ним.
//  Вибір — лише в Налаштуваннях на головній; решта сторінок тільки застосовує.
//  Перед першим малюванням тему ставить вбудований скрипт у <head> кожної сторінки
//  (та сама логіка, що й resolveTheme) — щоб світла не блимала темною.
//  Подія «themechange» на window — перебудувати графіки, кольори яких беруться з теми.
// ================================================================

const KEY = "workoutTheme";
const MODES = ["dark", "light", "system"];
const media = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: light)") : null;

export function getThemeMode() {
  let v = null;
  try { v = localStorage.getItem(KEY); } catch (e) { /* приватний режим */ }
  return MODES.includes(v) ? v : "dark";
}

export function resolveTheme(mode = getThemeMode()) {
  return mode === "light" || (mode === "system" && !!media && media.matches) ? "light" : "dark";
}

let _current = null;
export function applyTheme() {
  const theme = resolveTheme();
  document.documentElement.setAttribute("data-theme", theme);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "light" ? "#ffffff" : "#000000");
  const changed = _current !== null && _current !== theme;
  _current = theme;
  if (changed) window.dispatchEvent(new CustomEvent("themechange", { detail: { theme } }));
  return theme;
}

export function setThemeMode(mode) {
  if (MODES.includes(mode)) {
    try { localStorage.setItem(KEY, mode); } catch (e) { /* noop */ }
  }
  return applyTheme();
}

// Телефон перемкнув тему — «system» іде слідом
if (media) {
  const onSystemChange = () => { if (getThemeMode() === "system") applyTheme(); };
  if (media.addEventListener) media.addEventListener("change", onSystemChange);
  else if (media.addListener) media.addListener(onSystemChange); // старі Safari
}
// Тему змінили в іншій вкладці (Налаштування на головній, а модуль відкритий поруч)
window.addEventListener("storage", (e) => { if (e.key === KEY || e.key === null) applyTheme(); });

applyTheme();
