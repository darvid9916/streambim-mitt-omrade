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
  { key: 'edit', short: 'Red', label: 'Redigera flödet', help: 'Ändra arbetsflödets mall och behörigheter. Ges bara till enskilda personer' },
];
export const PERM_KEYS = PERMS.map((p) => p.key);
export const permOf = (key) => PERMS.find((p) => p.key === key);

// Checklistor: StreamBIM lagrar checklistans behörigheter i ett eget arbetsflöde (workflow-type "checklist").
// rendrao/models/checklist: editors = workflow.editors, canSeeChecklistStatus = workflow.generalAccess,
// canFillOutChecklist = workflow.canBeAssigned. Etiketterna är StreamBIM:s egna (Redigera checklista).
export const CHECKLIST_PERMS = [
  { key: 'general', short: 'Se', label: 'Kan se checklistans status', help: 'Se checklistans status. Ges bara till grupper' },
  { key: 'assignee', short: 'Fyll', label: 'Kan fylla i checklistan', help: 'Fylla i checklistan. Ges bara till grupper' },
  { key: 'edit', short: 'Red', label: 'Checklistans redaktörer', help: 'Ändra checklistan och dess behörigheter. Ges bara till enskilda personer' },
];
/** Behörighetens namn, med checklistans egna namn när flödet hör till en checklista. */
export const permLabel = (wf, perm) => (wf?.kind === 'checklist' ? CHECKLIST_PERMS.find((p) => p.key === perm)?.label : null) ?? permOf(perm)?.label ?? perm;

// I StreamBIM:s datamodell (rendrao/models/workflow) är de sju ärendebehörigheterna listor med grupper,
// medan "editors" (Redigera flödet) är en lista med användare. Widgeten följer samma uppdelning.
export const GROUP_PERMS = PERMS.filter((p) => p.key !== 'edit');
export const GROUP_PERM_KEYS = GROUP_PERMS.map((p) => p.key);
export const USER_PERM_KEYS = ['edit'];
/** Får en principal av slaget kind ('g'/'u') ges behörigheten perm? */
export const allowedFor = (perm, kind) => (perm === 'edit' ? kind === 'u' : kind === 'g');

export const LEVELS = { 0: 'Inaktiv', 5: 'Gäst', 10: 'Användare', 15: 'Workflows admin', 20: 'Projektadmin', 25: 'Kundadmin', 30: 'Ägare' };
export const levelName = (n) => (n == null ? 'okänd' : LEVELS[n] ?? `nivå ${n}`);
export const canEdit = (level, minLevel = 20) => typeof level === 'number' && level >= minLevel;

// Åtkomst till widgeten. Projektadmin och högre (minLevel) har alltid full åtkomst. Övriga släpps in via två
// valfria StreamBIM-grupper (settings.access): medlem i editGroup får redigera, medlem i viewGroup får se.
// Gruppnamn jämförs utan hänsyn till versaler, inledande @, mellanslag, understreck och bindestreck
// (StreamBIM visar gruppnamn som @Namn och tillåter inte mellanslag i namnet, så understreck är vanligt).
export const normName = (s) => String(s ?? '').toLowerCase().replace(/^\s*@+/, '').replace(/[\s_\-‐-―−]+/g, '');
// StreamBIM avvisar gruppnamn med mellanslag (400 groupNameIllegal, Test 1 2026-12-08). Mellanslag blir understreck.
export const cleanGroupName = (s) => String(s ?? '').trim().replace(/^@+/, '').replace(/\s*[‐-―−]\s*/g, '-').replace(/\s+/g, '_');
export function accessGroups(groups = [], cfg = {}) {
  const find = (name) => (name ? groups.find((g) => normName(g.name) === normName(name)) ?? null : null);
  return { view: find(cfg?.viewGroup), edit: find(cfg?.editGroup) };
}
export const isAccessGroup = (g, ag) => !!g && !!ag && (g.id === ag.view?.id || g.id === ag.edit?.id);
/** → { view, edit, admin, via: 'role' | 'edit' | 'view' | null, groups: { view, edit } } */
export function accessFor({ level, email, groups = [] }, cfg = {}, minLevel = 20) {
  const ag = accessGroups(groups, cfg);
  const me = String(email ?? '').toLowerCase();
  const inGroup = (g) => !!g && !!me && (g.memberIds ?? []).some((id) => String(id).toLowerCase() === me);
  if (canEdit(level, minLevel)) return { view: true, edit: true, admin: true, via: 'role', groups: ag };
  if (inGroup(ag.edit)) return { view: true, edit: true, admin: false, via: 'edit', groups: ag };
  if (inGroup(ag.view)) return { view: true, edit: false, admin: false, via: 'view', groups: ag };
  return { view: false, edit: false, admin: false, via: null, groups: ag };
}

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

/**
 * Slår av eller på en behörighet i utkastet. Tillbaka till originalläget tar bort posten. Returnerar ett nytt utkast.
 * Att ge en behörighet kräver rätt slags principal (allowedFor). Att ta bort går alltid, så att äldre
 * felaktiga poster (t.ex. en enskild användare i en gruppbehörighet) kan rensas.
 */
export function toggle(draft, wf, perm, principal, on = !has(wf, draft, perm, principal)) {
  if (on && !has(wf, draft, perm, principal) && !allowedFor(perm, parsePkey(principal).kind)) {
    throw new Error(perm === 'edit' ? 'Redigera flödet ges bara till enskilda personer, inte till grupper.' : `${permOf(perm)?.label ?? perm} ges bara till grupper, inte till enskilda personer.`);
  }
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

// ---------- gruppmedlemmar ----------
// Medlemsutkast: { [grupp-id]: användar-id[] }, bara grupper som ändrats, med önskad medlemslista.

export const membersOf = (g, mdraft = {}) => mdraft[g.id] ?? sorted(g.memberIds ?? []);
export const isMember = (g, mdraft, userId) => membersOf(g, mdraft).includes(userId);

/** Lägger till eller tar bort en person i utkastet. Tillbaka till originalet tar bort posten. */
export function toggleMember(mdraft, g, userId, on = !isMember(g, mdraft, userId)) {
  const cur = membersOf(g, mdraft);
  const next = sorted(on ? [...cur, userId] : cur.filter((u) => u !== userId));
  const out = { ...mdraft };
  if (same(next, sorted(g.memberIds ?? []))) delete out[g.id]; else out[g.id] = next;
  return out;
}

/** Medlemsändringar: en rad per grupp med tillagda och borttagna. */
export function memberChanges(groups, mdraft) {
  return groups.filter((g) => mdraft[g.id]).map((g) => {
    const before = sorted(g.memberIds ?? []), after = mdraft[g.id];
    return { groupId: g.id, groupName: g.name, added: after.filter((u) => !before.includes(u)), removed: before.filter((u) => !after.includes(u)) };
  }).filter((c) => c.added.length || c.removed.length);
}

export const memberChangeCount = (groups, mdraft) => memberChanges(groups, mdraft).reduce((n, c) => n + c.added.length + c.removed.length, 0);

/** Kan gruppens medlemmar ändras? Skrivskyddade och importerade grupper ändras bara i StreamBIM eller källsystemet. */
export function groupLock(g) {
  if (g.readOnly) return 'Gruppen är skrivskyddad i StreamBIM (t.ex. projektets automatiska grupp).';
  if (g.imported) return 'Gruppen är importerad och ändras i källsystemet.';
  return '';
}

/** StreamBIM kräver minst en gruppadmin. Returnerar ett felmeddelande om utkastet tar bort den sista. */
export function adminProblem(g, mdraft) {
  const admins = g.adminIds ?? [];
  if (!admins.length || !mdraft[g.id]) return '';
  return admins.some((a) => mdraft[g.id].includes(a)) ? '' : `${g.name} måste ha minst en gruppadmin kvar. Ta inte bort den sista.`;
}

// ---------- logg: ändringar som gjorts direkt i StreamBIM ----------
// StreamBIM:s API har ingen historik för arbetsflöden. Widgeten sparar därför en ögonblicksbild av alla
// arbetsflöden och jämför vid nästa inläsning. Skillnader loggas som "upptäckt" med tidsintervall.

/** Ögonblicksbild: bara det som rör arbetsflödena. */
export function snapshotOf(workflows) {
  return Object.fromEntries(workflows.map((wf) => [wf.id, {
    name: wf.name, description: wf.description ?? '', defaultAssignee: wf.defaultAssignee ?? null,
    permissions: Object.fromEntries(PERM_KEYS.map((p) => [p, sorted(wf.permissions[p] ?? [])])),
    ...(wf.settings ? { settings: wf.settings } : {}),
  }]));
}

/** Svenska namn på flödets övriga inställningar (jsonapi.workflowSettings). */
export const SETTING_LABELS = {
  title: 'Titelmall', dueDays: 'Tidsfrist (dagar)', cost: 'Kostnad', positionless: 'Utan position', sendNotification: 'Skicka avisering',
  labels: 'Etiketter', priority: 'Prioritet', classification: 'Klassificering', topicClassifications: 'Ärendeklassificeringar', logo: 'Logotyp',
};

/**
 * Skillnader mellan två ögonblicksbilder → [{ workflowId, workflowName, perm|null, field, principal|null, action, before, after }].
 * perm = behörighet (null för namn, beskrivning, förvald ansvarig, nytt/borttaget flöde).
 */
export function diffSnapshots(prev, next) {
  const out = [];
  for (const [id, n] of Object.entries(next)) {
    const p = prev[id];
    if (!p) { out.push({ workflowId: id, workflowName: n.name, perm: null, field: 'Arbetsflöde', principal: null, action: 'Nytt arbetsflöde', before: '', after: n.name }); continue; }
    if (p.name !== n.name) out.push({ workflowId: id, workflowName: n.name, perm: null, field: 'Namn', principal: null, action: 'Ändrat', before: p.name, after: n.name });
    if ((p.description ?? '') !== (n.description ?? '')) out.push({ workflowId: id, workflowName: n.name, perm: null, field: 'Beskrivning', principal: null, action: 'Ändrat', before: p.description, after: n.description });
    if ((p.defaultAssignee ?? null) !== (n.defaultAssignee ?? null)) out.push({ workflowId: id, workflowName: n.name, perm: null, field: 'Förvald ansvarig', principal: null, action: 'Ändrat', before: p.defaultAssignee, after: n.defaultAssignee });
    // Övriga inställningar jämförs bara om båda bilderna har dem (äldre bilder saknar dem).
    if (p.settings && n.settings) {
      for (const key of Object.keys(SETTING_LABELS)) {
        if (JSON.stringify(p.settings[key] ?? null) !== JSON.stringify(n.settings[key] ?? null)) {
          out.push({ workflowId: id, workflowName: n.name, perm: null, setting: key, field: SETTING_LABELS[key], principal: null, action: 'Ändrat', before: p.settings[key], after: n.settings[key] });
        }
      }
    }
    for (const perm of PERM_KEYS) {
      const b = p.permissions?.[perm] ?? [], a = n.permissions?.[perm] ?? [];
      for (const k of a) if (!b.includes(k)) out.push({ workflowId: id, workflowName: n.name, perm, field: permOf(perm).label, principal: k, action: 'Lagt till' });
      for (const k of b) if (!a.includes(k)) out.push({ workflowId: id, workflowName: n.name, perm, field: permOf(perm).label, principal: k, action: 'Tagit bort' });
    }
  }
  for (const [id, p] of Object.entries(prev)) if (!next[id]) out.push({ workflowId: id, workflowName: p.name, perm: null, field: 'Arbetsflöde', principal: null, action: 'Borttaget arbetsflöde', before: p.name, after: '' });
  return out;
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
