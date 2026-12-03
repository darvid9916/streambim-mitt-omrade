// Ändringslogg per projekt i adminens webbläsare (localStorage). Delas inte mellan administratörer.
// Följer med i Excel/CSV-exporten. Tål att localStorage saknas (privat läge): då hålls loggen bara i minnet.
//
// Två källor:
//   Widget    – ändringar som sparats härifrån (vem, när, vad, resultat).
//   StreamBIM – ändringar av arbetsflöden som gjorts direkt i StreamBIM. StreamBIM:s API har ingen historik för
//               arbetsflöden, så widgeten jämför med en ögonblicksbild från förra inläsningen (model.diffSnapshots).
//               Vem som ändrade syns inte, och tiden är ett intervall: efter förra kontrollen, före den här.

const mem = new Map();
const key = (projectId, mode, what = 'logg') => `arbetsflode-admin:${what}:${mode}:${projectId}`;

function read(k, fallback) {
  try {
    const s = localStorage.getItem(k);
    if (s) return JSON.parse(s);
  } catch { /* privat läge eller blockerad lagring */ }
  return mem.get(k) ?? fallback;
}
function write(k, v) {
  mem.set(k, v);
  try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* finns kvar i minnet */ }
}

/**
 * Fungerar webbläsarens lagring för widgeten? Den är ofta blockerad när widgeten körs inbäddad i StreamBIM
 * och tredjepartscookies är blockerade. Då finns loggen och jämförelsebilden bara kvar tills sidan laddas om.
 */
export function storageOk() {
  try {
    const k = 'arbetsflode-admin:test';
    localStorage.setItem(k, '1');
    const ok = localStorage.getItem(k) === '1';
    localStorage.removeItem(k);
    return ok;
  } catch { return false; }
}

export const readLog = (projectId, mode) => read(key(projectId, mode), []);

export function appendLog(projectId, mode, entries, max = 2000) {
  const all = [...entries, ...readLog(projectId, mode)].slice(0, max);
  write(key(projectId, mode), all);
  return all;
}

export function clearLog(projectId, mode) {
  mem.delete(key(projectId, mode));
  try { localStorage.removeItem(key(projectId, mode)); } catch { /* inget att göra */ }
}

/** Senaste ögonblicksbilden av arbetsflödena: { at, workflows } eller null. */
export const readSnapshot = (projectId, mode) => mem.get(key(projectId, mode, 'bild')) ?? read(key(projectId, mode, 'bild'), null);
/** persist = false: bara i minnet (demoläget, där låtsas-StreamBIM nollställs vid varje sidladdning). */
export function writeSnapshot(projectId, mode, snap, persist = true) {
  if (persist) write(key(projectId, mode, 'bild'), snap);
  else mem.set(key(projectId, mode, 'bild'), snap);
}

export const LOG_HEAD = ['Tid', 'Källa', 'Utförd av', 'Projekt', 'Arbetsflöde/grupp', 'Behörighet/fält', 'Grupp/användare', 'Ändring', 'Resultat'];
export const logRow = (e) => [e.at, e.source ?? 'Widget', e.by, e.projectId, e.workflowName, e.permLabel, e.principalName, e.action, e.result];
