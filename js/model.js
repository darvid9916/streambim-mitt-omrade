// Datamodell för Arbetsflöde-admin. Rena funktioner utan DOM och utan API, så att de kan testas med node.
//
// Arbetsflöde: { id, name, description, type, defaultAssignee, permissions: { [perm]: principalKey[] }, topics }
// Grupp:       { id, name, memberIds: email[] }
// Användare:   { email, name, level }
// Principal:   'g:<grupp-id>' eller 'u:<e-post>'. StreamBIM kan ge rättigheter både till grupper och enskilda användare.
// Utkast:      { [workflowId]: { [perm]: principalKey[] } }, bara de behörigheter som ändrats, med det önskade läget.

// StreamBIM:s behörigheter per arbetsflöde, som de finns i API:t (Diagnostik i Test 1, Sweco, 2026-12-01).
// StreamBIM skiljer inte på se/skapa/redigera: de ingår alla i "Allmän åtkomst". Behörigheter gäller hela flödet, inte ett steg.
// Det finns ingen separat lista för "sätta som klar" i API:t, men däremot för prioritet och kostnad.
export const PERMS = [
  { key: 'general', short: 'Allm', label: 'Allmän åtkomst', help: 'Se, skapa och redigera ärenden (titel, beskrivning, position, etiketter)' },
  { key: 'assign', short: 'Tilld', label: 'Tilldela', help: 'Ändra ansvarig och tidsfrist' },
  { key: 'assignee', short: 'Ansv', label: 'Kan bli ansvarig', help: 'Kan väljas som ansvarig. Ger läsrätt till flödets ärenden' },
  { key: 'comment', short: 'Komm', label: 'Kommentera', help: 'Kommentera ärenden. Ger läsrätt till flödets ärenden' },
  { key: 'close', short: 'Stäng', label: 'Stänga', help: 'Stänga ärenden' },
  { key: 'priority', short: 'Prio', label: 'Sätta prioritet', help: 'Ändra ärendens prioritet' },
  { key: 'cost', short: 'Kost', label: 'Sätta kostnad', help: 'Ändra ärendens kostnad' },
  { key: 'edit', short: 'Red', label: 'Redigera flödet', help: 'Ändra arbetsflödets mall och behörigheter' },
];
export const PERM_KEYS = PERMS.map((p) => p.key);
export const permOf = (key) => PERMS.find((p) => p.key === key);

export const LEVELS = { 0: 'Inaktiv', 5: 'Gäst', 10: 'Användare', 15: 'Workflows admin', 20: 'Projektadmin', 25: 'Kundadmin', 30: 'Ägare' };
export const levelName = (n) => (n == null ? 'okänd' : LEVELS[n] ?? `nivå ${n}`);
export const canEdit = (level, minLevel = 20) => typeof level === 'number' && level >= minLevel;

export const pkey = (kind, id) => `${kind}:${id}`;
export const parsePkey = (k) => ({ kind: k.slice(0, 1), id: k.slice(2) });

const sorted = (a) => [...new Set(a)].sort();
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Gällande lista för en behörighet: utkastet om det finns, annars originalet. */
export function effective(wf, draft, perm) {
  return draft[wf.id]?.[perm] ?? sorted(wf.permissions[perm] ?? []);
}

export const has = (wf, draft, perm, principal) => effective(wf, draft, perm).includes(principal);

export const isChanged = (wf, draft, perm, principal) =>
  has(wf, draft, perm, principal) !== (wf.permissions[perm] ?? []).includes(principal);

/** Slår av eller på en behörighet i utkastet. Tillbaka till originalläget tar bort posten. Returnerar ett nytt utkast. */
export function toggle(draft, wf, perm, principal, on = !has(wf, draft, perm, principal)) {
  const cur = effective(wf, draft, perm);
  const next = sorted(on ? [...cur, principal] : cur.filter((p) => p !== principal));
  const orig = sorted(wf.permissions[perm] ?? []);
  const forWf = { ...(draft[wf.id] ?? {}) };
  if (same(next, orig)) delete forWf[perm]; else forWf[perm] = next;
  const out = { ...draft };
  if (Object.keys(forWf).length) out[wf.id] = forWf; else delete out[wf.id];
  return out;
}

/** Alla ändringar i utkastet, en rad per arbetsflöde och behörighet, med före/efter. */
export function changes(workflows, draft) {
  const out = [];
  for (const wf of workflows) {
    for (const perm of PERM_KEYS) {
      const after = draft[wf.id]?.[perm];
      if (!after) continue;
      const before = sorted(wf.permissions[perm] ?? []);
      out.push({
        workflowId: wf.id, workflowName: wf.name, perm, before, after,
        added: after.filter((p) => !before.includes(p)),
        removed: before.filter((p) => !after.includes(p)),
      });
    }
  }
  return out;
}

export const changeCount = (workflows, draft) =>
  changes(workflows, draft).reduce((n, c) => n + c.added.length + c.removed.length, 0);

/** Utkastet för ett arbetsflöde som fullständiga listor, för att skriva till StreamBIM. */
export const wfAfter = (wf, draft) => Object.fromEntries(PERM_KEYS.map((p) => [p, effective(wf, draft, p)]));

/** Principaler som finns i något arbetsflöde (eller i utkastet). */
export function linkedPrincipals(wf, draft = {}) {
  return sorted(PERM_KEYS.flatMap((p) => effective(wf, draft, p)));
}

/** Rader i matrisen: alla grupper, och användare som har en direkt behörighet någonstans. */
export function principals(workflows, groups, users, draft = {}) {
  const rows = groups.map((g) => ({ key: pkey('g', g.id), kind: 'g', id: g.id, name: g.name, memberIds: g.memberIds ?? [] }));
  const known = new Set(rows.map((r) => r.key));
  for (const wf of workflows) {
    for (const k of linkedPrincipals(wf, draft)) {
      if (known.has(k)) continue;
      known.add(k);
      const { kind, id } = parsePkey(k);
      const u = kind === 'u' ? users.get(id) : null;
      rows.push({ key: k, kind, id, name: kind === 'u' ? (u?.name || id) : `Grupp ${id}`, memberIds: kind === 'u' ? [id] : [] });
    }
  }
  const order = (r) => (r.kind === 'g' ? 0 : 1);
  return rows.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name, 'sv'));
}

/** Namn på en principal för visning och export. */
export function principalName(key, groups, users) {
  const { kind, id } = parsePkey(key);
  if (kind === 'g') return groups.find((g) => g.id === id)?.name ?? `Grupp ${id}`;
  return users.get(id)?.name || id;
}

/** Vad en användare får göra, via grupper och direkt: { [perm]: Set<källa> } per arbetsflöde. */
export function userRights(email, wf, groups, draft = {}) {
  const via = [pkey('u', email), ...groups.filter((g) => (g.memberIds ?? []).includes(email)).map((g) => pkey('g', g.id))];
  return Object.fromEntries(PERM_KEYS.map((p) => [p, via.filter((k) => effective(wf, draft, p).includes(k))]));
}

/** Platt matris för export: en rad per principal och arbetsflöde. */
export function flatMatrix(workflows, rows, draft = {}) {
  const head = ['Grupp/användare', 'Typ', 'Arbetsflöde', ...PERMS.map((p) => p.label)];
  const body = [];
  for (const r of rows) {
    for (const wf of workflows) {
      const marks = PERM_KEYS.map((p) => (effective(wf, draft, p).includes(r.key) ? 'X' : ''));
      if (marks.some(Boolean)) body.push([r.name, r.kind === 'g' ? 'Grupp' : 'Användare', wf.name, ...marks]);
    }
  }
  return [head, ...body];
}

/** CSV med semikolon (svensk Excel), BOM och citattecken vid behov. */
export function toCsv(rows) {
  const cell = (v) => {
    const s = v == null ? '' : String(v);
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + rows.map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n';
}
