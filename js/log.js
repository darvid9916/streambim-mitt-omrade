// Ändringslogg per projekt i adminens webbläsare (localStorage). Delas inte mellan administratörer.
// Följer med i Excel/CSV-exporten. Tål att localStorage saknas (privat läge): då hålls loggen bara i minnet.

const mem = new Map();
const key = (projectId, mode) => `arbetsflode-admin:logg:${mode}:${projectId}`;

export function readLog(projectId, mode) {
  try {
    const s = localStorage.getItem(key(projectId, mode));
    if (s) return JSON.parse(s);
  } catch { /* privat läge eller blockerad lagring */ }
  return mem.get(key(projectId, mode)) ?? [];
}

export function appendLog(projectId, mode, entries, max = 2000) {
  const all = [...entries, ...readLog(projectId, mode)].slice(0, max);
  mem.set(key(projectId, mode), all);
  try { localStorage.setItem(key(projectId, mode), JSON.stringify(all)); } catch { /* finns kvar i minnet */ }
  return all;
}

export function clearLog(projectId, mode) {
  mem.delete(key(projectId, mode));
  try { localStorage.removeItem(key(projectId, mode)); } catch { /* inget att göra */ }
}

export const LOG_HEAD = ['Tid', 'Utförd av', 'Projekt', 'Arbetsflöde', 'Behörighet', 'Grupp/användare', 'Ändring', 'Resultat'];
export const logRow = (e) => [e.at, e.by, e.projectId, e.workflowName, e.permLabel, e.principalName, e.action, e.result];
