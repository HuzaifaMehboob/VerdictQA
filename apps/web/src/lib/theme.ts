export type Theme = 'light' | 'dark' | 'system';

const THEME_KEY = 'verdictqa-theme';
const SIDEBAR_KEY = 'verdictqa-sidebar';

/**
 * Runs in <head> before the first paint: applies the saved theme (or the OS
 * setting for "system") and the collapsed sidebar, so neither jumps on load.
 */
export const THEME_SCRIPT = `(function(){try{var e=document.documentElement;var t=localStorage.getItem("${THEME_KEY}")||"system";e.classList.toggle("dark",t==="dark"||(t==="system"&&matchMedia("(prefers-color-scheme: dark)").matches));if(localStorage.getItem("${SIDEBAR_KEY}")==="collapsed")e.dataset.sidebar="collapsed"}catch(x){}})()`;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the choice still applies until the page reloads.
  }
}

export function savedTheme(): Theme {
  const value = read(THEME_KEY);
  return value === 'light' || value === 'dark' ? value : 'system';
}

export function applyTheme(theme: Theme): void {
  write(THEME_KEY, theme === 'system' ? null : theme);
  const dark =
    theme === 'dark' ||
    (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
}

export function isSidebarCollapsed(): boolean {
  return document.documentElement.dataset.sidebar === 'collapsed';
}

export function setSidebarCollapsed(collapsed: boolean): void {
  write(SIDEBAR_KEY, collapsed ? 'collapsed' : null);
  if (collapsed) document.documentElement.dataset.sidebar = 'collapsed';
  else delete document.documentElement.dataset.sidebar;
}
