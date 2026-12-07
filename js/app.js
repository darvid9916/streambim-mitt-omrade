// Arbetsflöde-admin – StreamBIM-widget. UI:t. Pratar bara med API-lagret (api/streambim.js) och datamodellen (model.js).
//
// Två sorters behörigheter, som i StreamBIM:s egen datamodell, och de hålls isär i gränssnittet:
//   Gruppbehörigheter (Allmän, Tilldela, Ansvarig, Kommentera, Stänga, Prioritet, Kostnad) → bara grupper. Fliken Gruppbehörigheter.
//   Redigera flödet (editors) → bara enskilda personer. Fliken Redigera flöde.
import {
  PERMS, PERM_KEYS, GROUP_PERMS, GROUP_PERM_KEYS, CHECKLIST_PERMS, permLabel, allowedFor, permOf, levelName, canEdit, pkey, parsePkey, effective, has, isChanged,
  toggle, changes, changeCount, wfAfter, linkedPrincipals, principals, principalName, userRights, flatMatrix, toCsv,
  membersOf, toggleMember, memberChanges, memberChangeCount, groupLock, adminProblem, snapshotOf, diffSnapshots,
} from './model.js';
import { createApi, pool } from './api/streambim.js';
import { liveTransport, errText } from './api/transport.js';
import { mockTransport } from './api/mock.js';
import { readLog, appendLog, clearLog, readSnapshot, writeSnapshot, storageOk, LOG_HEAD, logRow } from './log.js';
import { xlsx } from './xlsx.js';

const S = {
  api: null, transport: null, settings: null, apiCfg: null, mode: 'live', projectId: '', email: '', level: null, editable: false,
  workflows: [], groups: [], users: new Map(), memberSource: '', statuses: [], mapping: null, topics: new Map(),
  draft: {}, mdraft: {}, tab: 'overview', expanded: false, probe: null, openGroups: new Set(), check: null,
  filter: { who: '', wf: '', q: '', qOverview: '', qMatrix: '', qEditors: '', qChecklists: '', qGroups: '', onlyWithRights: true, perms: new Set(GROUP_PERM_KEYS), log: 'all' },
};

// ---------- små hjälpare ----------
const $ = (id) => document.getElementById(id);
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const pn = (key) => principalName(key, S.groups, S.users);
/** Arbetsflöden för ärenden respektive checklistornas arbetsflöden (samma lista, olika vyer). */
const flows = () => S.workflows.filter((w) => w.kind !== 'checklist');
const lists = () => S.workflows.filter((w) => w.kind === 'checklist');
const wfById = (id) => S.workflows.find((w) => w.id === id);
const userLabel = (u) => `${u.name}${u.email !== u.name ? ` · ${u.email}` : ''}`;

/**
 * Byter innehåll i en flik utan att tappa markören i ett sökfält. Utan detta ritades fliken om vid varje
 * tangenttryckning och sökfältet tappade fokus efter första bokstaven. Fält som ska behålla fokus har data-focus.
 */
function paint(sec, ...kids) {
  const a = document.activeElement;
  const key = a && sec.contains(a) ? a.dataset?.focus : null;
  const sel = key && typeof a.selectionStart === 'number' ? [a.selectionStart, a.selectionEnd] : null;
  sec.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
  if (!key) return;
  const el = sec.querySelector(`[data-focus="${CSS.escape(key)}"]`);
  if (!el) return;
  el.focus();
  if (sel) try { el.setSelectionRange(...sel); } catch { /* fälttypen stöder inte markering */ }
}

/**
 * Sökbar lista: skriv en del av namnet och välj bland förslagen (input + datalist).
 * items = [{ value, label }]. onpick(value) körs när texten motsvarar exakt ett alternativ; tomt fält = '' om clearable.
 */
let pickerSeq = 0;
function picker({ items, value = '', placeholder, onpick, focusKey, clearable = false, cls = '' }) {
  const id = `pick${++pickerSeq}`;
  const cur = items.find((i) => i.value === value);
  const input = h('input', { type: 'search', class: `picker ${cls}`, list: id, placeholder, value: cur?.label ?? '', autocomplete: 'off', 'aria-label': placeholder, dataset: focusKey ? { focus: focusKey } : null });
  const commit = () => {
    const t = input.value.trim().toLowerCase();
    if (!t) { if (clearable && value) onpick(''); return; }
    let hit = items.find((i) => i.label.toLowerCase() === t);
    if (!hit) { const m = items.filter((i) => i.label.toLowerCase().includes(t)); if (m.length === 1) [hit] = m; }
    if (hit && hit.value !== value) onpick(hit.value);
  };
  input.addEventListener('change', commit);
  input.addEventListener('search', commit);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } });
  return h('span', { class: 'pickerwrap' }, input, h('datalist', { id }, items.map((i) => h('option', { value: i.label }))));
}

/**
 * StreamBIM lägger alltid till den inloggade sist bland redigerarna, även om personen inte har rätten
 * (Test 1, 2026-12-07: en borttagen redigerare syntes fortfarande för sig själv, men inte för andra).
 * Står du två gånger, eller inte sist, har du rätten på riktigt. Returnerar null för alla andra.
 */
function selfNote(wf, perm, k) {
  if (S.mode !== 'live' || perm !== 'edit' || k.toLowerCase() !== pkey('u', S.email).toLowerCase()) return null;
  const ids = (wf.editorIds ?? []).map((x) => x.toLowerCase()), me = S.email.toLowerCase();
  const n = ids.filter((x) => x === me).length;
  const real = n >= 2 || (n === 1 && ids[ids.length - 1] !== me);
  return real
    ? { real: true, short: 'du', title: 'Du har rätten. StreamBIM visar dessutom alltid dig själv i listan när du är inloggad.' }
    : { real: false, short: 'du · visas alltid', title: 'StreamBIM visar alltid dig själv här när du är inloggad, även om du inte har rätten. Om du har den på riktigt syns bara för andra. Ändringar som gäller dig själv kan därför inte upptäckas från ditt konto.' };
}
const un = (id) => S.users.get(id)?.name ?? id;
const byName = (a, b) => a.name.localeCompare(b.name, 'sv');
const today = () => new Date().toISOString().slice(0, 10);
const now = () => new Date().toLocaleString('sv-SE');
const fileBase = () => `Arbetsflode-admin_${S.projectId}_${today()}`;
const totalChanges = () => changeCount(S.workflows, S.draft) + memberChangeCount(S.groups, S.mdraft);
const activeUsers = () => [...S.users.values()].filter((u) => !u.inactive).sort(byName);
function download(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
function showError(msg) { $('error').textContent = msg; $('error').hidden = !msg; }
function notice(html, kind = 'info') {
  const n = $('notice');
  n.className = `notice ${kind}`; n.replaceChildren(...(Array.isArray(html) ? html : [html])); n.hidden = !html;
}
const timeout = (ms, msg) => new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms));

// ---------- uppstart ----------
async function loadJson(path) {
  const r = await fetch(path, { cache: 'no-store' });
  if (!r.ok) throw new Error(`Kunde inte läsa ${path} (${r.status})`);
  return r.json();
}

async function boot() {
  try {
    [S.settings, S.apiCfg] = await Promise.all([loadJson('config/settings.json'), loadJson('config/api.json')]);
    $('ver').textContent = `v${S.settings.version}`;
    const q = new URLSearchParams(location.search);
    const embedded = window.parent !== window;
    let transport;
    if (q.has('mock') || !embedded) {
      transport = mockTransport({ role: q.get('roll') === 'anvandare' ? 'user' : 'admin' });
      $('demoBadge').hidden = false;
    } else {
      await Promise.race([window.StreamBIM.connectToParent(window.parent, {}),
        timeout(15000, 'Kunde inte ansluta till StreamBIM. Widgeten måste öppnas inifrån ett projekt där den är aktiverad.')]);
      transport = liveTransport(window.StreamBIM.API);
      $('expandBtn').hidden = false;
    }
    S.mode = transport.mode; S.transport = transport;
    S.api = createApi(transport, S.apiCfg, S.settings);
    $('who').textContent = 'Läser arbetsflöden…';
    const info = await S.api.init();
    S.projectId = info.projectId; S.email = info.email;
    const [level, wf, gr, statuses, names] = await Promise.all([S.api.myLevel(), S.api.loadWorkflows(), S.api.loadGroups(), S.api.loadStatuses(), S.api.loadNames()]);
    S.names = names;
    S.level = level; S.editable = canEdit(level, S.settings.editMinLevel);
    S.workflows = wf.workflows.sort(byName); S.mapping = wf.mapping; S.checklistError = wf.checklistError;
    S.groups = gr.groups.sort(byName); S.users = gr.users; S.memberSource = gr.memberSource; S.statuses = statuses;
    detectExternalChanges();
    renderHeader();
    renderNotices();
    renderAll();
    countAllTopics();
    startWatch();
  } catch (e) {
    $('who').textContent = 'Ej ansluten';
    showError(errText(e));
  }
}

function renderHeader() {
  const isTest = S.projectId === S.settings.testProject?.id;
  const project = isTest ? S.settings.testProject.name : `projekt ${S.projectId}`;
  $('who').textContent = `${S.email} · ${project}`;
  const b = $('roleBadge');
  b.hidden = false;
  b.textContent = S.editable ? `${levelName(S.level)} · kan redigera` : `${levelName(S.level)} · skrivskyddad`;
  b.className = `badge ${S.editable ? 'ok' : 'ro'}`;
}

function renderNotices() {
  const items = [];
  if (S.mode === 'demo') items.push(h('p', null, h('strong', null, 'Demoläge.'), ' Påhittade arbetsflöden, grupper och personer. Ändringar sparas bara i webbläsaren. ',
    h('a', { href: '?mock=1&roll=anvandare' }, 'Prova som vanlig användare'), ' · ', h('a', { href: '?mock=1' }, 'som projektadmin'), '.'));
  if (!S.editable) items.push(h('p', null, S.level == null
    ? 'Kunde inte läsa din roll i projektet, så vyn är skrivskyddad.'
    : `Du är ${levelName(S.level).toLowerCase()} i projektet. Bara projektadmin och högre kan ändra behörigheter och grupper, så vyn är skrivskyddad.`));
  const unverified = PERM_KEYS.filter((p) => !S.mapping.verified[p]);
  if (S.mode === 'live' && unverified.length) {
    const missing = unverified.filter((p) => !S.mapping.fields[p].length);
    items.push(h('p', null, h('strong', null, 'Behörighetsfälten är inte verifierade. '),
      `Matrisen bygger på fält som widgeten gissat utifrån namnet${missing.length ? `, och ${missing.map((p) => permOf(p).label).join(', ')} hittades inte alls` : ''}. Kör fliken Diagnostik och fyll i config/api.json. Skrivning är avstängd tills dess.`));
  }
  notice(items.length ? items : '', unverified.length && S.mode === 'live' ? 'warn' : 'info');
}

async function countAllTopics() {
  const statusName = new Map(S.statuses.map((s) => [s.id, s.name]));
  await pool(flows(), 3, async (wf) => {
    S.topics.set(wf.id, 'loading');
    try { S.topics.set(wf.id, await S.api.countTopics(wf.id, statusName)); } catch (e) { S.topics.set(wf.id, { error: errText(e) }); }
    if (S.tab === 'overview') renderOverview();
  });
}

// ---------- flikar ----------
function setTab(tab) {
  S.tab = tab;
  for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== `tab-${tab}`;
  renderAll();
}

function renderAll() {
  ({ overview: renderOverview, matrix: renderMatrix, editors: renderEditors, checklists: renderChecklists, groups: renderGroups, log: renderLog, diag: renderDiag })[S.tab]?.();
  renderDraftBar();
}

/** Förklaring överst i flikarna, så att grupp- och personbehörigheter inte blandas ihop. */
function scopeNote(active) {
  const link = (tab, text) => (S.tab === tab ? h('strong', null, text) : h('button', { class: 'link', type: 'button', onclick: () => setTab(tab) }, text));
  return h('div', { class: 'scope' },
    h('div', { class: `scope-row${active === 'groups' ? ' active' : ''}` }, h('span', { class: 'tag g' }, 'Grupper'),
      h('span', null, link('matrix', 'Gruppbehörigheter'), ': ', GROUP_PERMS.map((p) => p.label).join(', '), '. Ges bara till grupper. Vem som ingår i en grupp ändras under ', link('groups', 'Grupper'), '.')),
    h('div', { class: `scope-row${active === 'editors' ? ' active' : ''}` }, h('span', { class: 'tag u' }, 'Personer'),
      h('span', null, link('editors', 'Redigera flödet'), ': ändra arbetsflödets mall och behörigheter. Ges bara till enskilda personer, aldrig till grupper.')));
}

// ---------- A. Överblick ----------
function topicCell(wf) {
  const t = S.topics.get(wf.id);
  if (!t || t === 'loading') return [h('td', { class: 'num muted' }, '…'), h('td', { class: 'muted' }, '')];
  if (t.error) return [h('td', { class: 'num muted', title: t.error }, '?'), h('td', { class: 'muted small' }, 'Kunde inte räkna')];
  const chips = Object.entries(t.byStatus).sort((a, b) => b[1] - a[1]).map(([s, n]) => h('span', { class: 'chip' }, `${s} ${n}`));
  return [h('td', { class: 'num' }, `${t.total}${t.capped ? '+' : ''}`), h('td', null, chips.length ? chips : h('span', { class: 'muted' }, '–'))];
}

function renderOverview() {
  const sec = $('tab-overview');
  const q = S.filter.qOverview.toLowerCase();
  const list = flows().filter((w) => !q || w.name.toLowerCase().includes(q) || w.description.toLowerCase().includes(q));
  const chip = (k) => h('button', {
    class: 'chip link', type: 'button', title: `Vad får ${pn(k)} göra?`,
    onclick: () => { S.filter.who = k; S.filter.wf = ''; setTab('matrix'); },
  }, pn(k));
  const rows = list.map((wf) => {
    const groupKeys = [...new Set(GROUP_PERM_KEYS.flatMap((p) => wf.permissions[p] ?? []))].filter((k) => parsePkey(k).kind === 'g').sort((a, b) => pn(a).localeCompare(pn(b), 'sv'));
    const editors = (wf.permissions.edit ?? []);
    return h('tr', null,
      h('td', null, h('button', { class: 'link', type: 'button', onclick: () => { S.filter.wf = wf.id; S.filter.who = ''; setTab('matrix'); } }, wf.name),
        wf.description ? h('div', { class: 'muted small' }, wf.description) : null),
      h('td', null, wf.defaultAssignee ? pn(wf.defaultAssignee) : h('span', { class: 'muted' }, '–')),
      ...topicCell(wf),
      h('td', null, groupKeys.length ? groupKeys.map(chip) : h('span', { class: 'muted' }, 'Inga')),
      h('td', null, editors.length ? editors.map(chip) : h('span', { class: 'muted' }, 'Inga')),
    );
  });
  paint(sec,
    h('div', { class: 'toolbar' },
      h('input', { type: 'search', placeholder: 'Sök arbetsflöde…', value: S.filter.qOverview, dataset: { focus: 'q-overview' }, oninput: (e) => { S.filter.qOverview = e.target.value; renderOverview(); } }),
      h('span', { class: 'muted small' }, `${flows().length} arbetsflöden · ${lists().length} checklistor · ${S.groups.length} grupper · ${S.users.size} användare`),
      h('span', { class: 'grow' }),
      exportButtons()),
    h('div', { class: 'scroll' }, h('table', { class: 'grid' },
      h('thead', null, h('tr', null, h('th', null, 'Arbetsflöde'), h('th', null, 'Förvald ansvarig'), h('th', { class: 'num' }, 'Ärenden'), h('th', null, 'Ärenden per status'),
        h('th', null, 'Grupper med behörighet'), h('th', null, 'Kan redigera flödet (personer)'))),
      h('tbody', null, rows.length ? rows : h('tr', null, h('td', { colspan: 6, class: 'muted' }, 'Inga arbetsflöden.'))))),
    h('p', { class: 'muted small' }, 'StreamBIM:s arbetsflöden har inga egna steg. Ärendestatus (Öppen, Klar, Stängd, Inte relevant) är gemensam för projektet, och behörigheterna gäller hela flödet. Klicka på ett flöde, en grupp eller en person för att se behörigheterna.'),
  );
}

// ---------- B. Gruppbehörigheter ----------
/** Knapp för en behörighet. En principal av fel slag (t.ex. en person i en gruppbehörighet) kan bara tas bort. */
function permButton(wf, perm, p, mini) {
  const on = has(wf, S.draft, perm, p), changed = isChanged(wf, S.draft, perm, p), def = permOf(perm);
  const wrongKind = !allowedFor(perm, parsePkey(p).kind);
  const why = perm === 'edit' ? 'Redigera flödet ges bara till enskilda personer.' : 'Gruppbehörigheter ges bara till grupper.';
  return h('button', {
    type: 'button', class: `perm${on ? ' on' : ''}${changed ? ' changed' : ''}${mini ? ' mini' : ''}${wrongKind ? ' legacy' : ''}`,
    'aria-pressed': String(on), disabled: !S.editable || (wrongKind && !on),
    title: wrongKind
      ? `${def.label} – ${pn(p)} i ${wf.name}. ${why}${on ? ' Den här äldre posten kan bara tas bort.' : ''}`
      : `${def.label} – ${pn(p)} i ${wf.name}${changed ? ' (ändrad i utkastet)' : ''}\n${def.help}`,
    dataset: { wf: wf.id, perm, p },
  }, mini ? def.short : on ? '✓' : '');
}

/** Personer som (felaktigt) har en direkt gruppbehörighet. StreamBIM:s egen app kan inte skapa sådana, men API:t kan. */
const legacyUserRows = (rows, wfs) => rows.filter((r) => r.kind === 'u' && wfs.some((wf) => GROUP_PERM_KEYS.some((p) => has(wf, S.draft, p, r.key) || (wf.permissions[p] ?? []).includes(r.key))));

/** Grupper och personer för filtret "Grupp/person" (sökbart). */
function whoItems() {
  return [
    ...S.groups.map((g) => ({ value: pkey('g', g.id), label: `${g.name} · grupp` })),
    ...activeUsers().map((u) => ({ value: pkey('u', u.id), label: `${userLabel(u)} · person` })),
  ];
}

function renderMatrix() {
  const sec = $('tab-matrix');
  const f = S.filter;
  const perms = GROUP_PERMS.filter((p) => f.perms.has(p.key));
  const q = f.qMatrix.toLowerCase();
  const wfs = flows().filter((w) => (!f.wf || w.id === f.wf) && (!q || !f.who || w.name.toLowerCase().includes(q)));
  const all = principals(flows(), S.groups, S.users, S.draft);
  const groupRows = [...all.filter((r) => r.kind === 'g'), ...legacyUserRows(all, flows())];

  const controls = h('div', { class: 'toolbar wrap' },
    h('label', null, 'Grupp/person ', picker({ items: whoItems(), value: f.who, clearable: true, focusKey: 'who', placeholder: 'Alla – skriv namn för att välja', onpick: (v) => { f.who = v; renderMatrix(); } })),
    h('label', null, 'Arbetsflöde ', picker({ items: flows().map((w) => ({ value: w.id, label: w.name })), value: f.wf, clearable: true, focusKey: 'wf', placeholder: 'Alla – skriv namn för att välja', onpick: (v) => { f.wf = v; renderMatrix(); } })),
    h('input', { type: 'search', placeholder: f.who ? 'Sök arbetsflöde…' : 'Sök grupp…', value: f.qMatrix, dataset: { focus: 'q-matrix' }, oninput: (e) => { f.qMatrix = e.target.value; renderMatrix(); } }),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.onlyWithRights, onchange: (e) => { f.onlyWithRights = e.target.checked; renderMatrix(); } }), ' Bara med behörighet'),
    h('span', { class: 'grow' }),
    exportButtons());

  const legend = h('div', { class: 'legend' }, GROUP_PERMS.map((p) => h('label', { class: 'check', title: p.help },
    h('input', { type: 'checkbox', checked: f.perms.has(p.key), onchange: (e) => { e.target.checked ? f.perms.add(p.key) : f.perms.delete(p.key); renderMatrix(); } }),
    ` ${p.label}`, S.mode === 'live' && !S.mapping.verified[p.key] ? h('span', { class: 'warnmark', title: 'Fältet är inte verifierat' }, ' ?') : null)));

  let title, table, after = null;
  const legacyNote = (r) => (r.kind === 'u' ? h('div', { class: 'muted small warnmark' }, 'person med direkt gruppbehörighet: kan bara tas bort') : null);
  if (f.who && parsePkey(f.who).kind === 'u') {
    // "Vad får person X göra?" – gruppbehörigheter via grupper (skrivskyddat här) + Redigera flödet (direkt, ändras här)
    const { id } = parsePkey(f.who);
    const groupsOfUser = S.groups.filter((g) => membersOf(g, S.mdraft).includes(id));
    title = h('div', { class: 'title' },
      h('h2', null, `Vad får ${pn(f.who)} göra?`),
      h('p', { class: 'muted small' }, `Medlem i: ${groupsOfUser.map((g) => g.name).join(', ') || 'inga grupper'}. `,
        'Gruppbehörigheterna kommer från grupperna och ändras i gruppen, eller genom att lägga till eller ta bort personen i en grupp under ',
        h('button', { class: 'link', type: 'button', onclick: () => setTab('groups') }, 'Grupper'), '. ', h('strong', null, 'Redigera flödet'), ' ges direkt till personen.'));
    const viaOf = (wf) => {
      const via = { ...userRights(id, wf, S.groups.map((g) => ({ ...g, memberIds: membersOf(g, S.mdraft) })), S.draft) };
      return via;
    };
    const rows = wfs.filter((wf) => !f.onlyWithRights || perms.some((p) => viaOf(wf)[p.key].length) || has(wf, S.draft, 'edit', f.who));
    table = h('table', { class: 'grid matrix' },
      h('thead', null,
        h('tr', null, h('th', { class: 'sticky', rowspan: 2 }, 'Arbetsflöde'), h('th', { class: 'c band g', colspan: perms.length }, 'Gruppbehörigheter (via grupper)'), h('th', { class: 'c band u sep' }, 'Personbehörighet')),
        h('tr', null, perms.map((p) => h('th', { class: 'c', title: p.help }, p.label)), h('th', { class: 'c sep', title: permOf('edit').help }, 'Redigera flödet'))),
      h('tbody', null, rows.length ? rows.map((wf) => {
        const via = viaOf(wf);
        return h('tr', null, h('th', { class: 'sticky' }, wf.name),
          perms.map((p) => {
            const groupsVia = via[p.key].filter((k) => k !== f.who);
            const direct = has(wf, S.draft, p.key, f.who) || (wf.permissions[p.key] ?? []).includes(f.who);
            return h('td', { class: 'c' },
              direct ? permButton(wf, p.key, f.who) : groupsVia.length ? h('span', { class: 'vmark', title: `Via ${groupsVia.map(pn).join(', ')}` }, '✓') : h('span', { class: 'muted' }, '–'),
              groupsVia.map((k) => h('div', { class: 'via' }, `via ${pn(k)}`)));
          }),
          h('td', { class: 'c sep' }, permButton(wf, 'edit', f.who)));
      }) : h('tr', null, h('td', { colspan: perms.length + 2, class: 'muted' }, 'Inga behörigheter.'))));
  } else if (f.who) {
    // "Vad får grupp X göra?" – rader = arbetsflöden, kolumner = gruppbehörigheter
    const { id } = parsePkey(f.who);
    title = h('div', { class: 'title' },
      h('h2', null, `Vad får ${pn(f.who)} göra?`),
      h('p', { class: 'muted small' }, `Medlemmar: ${memberNames(id)}. En grupp kan inte få Redigera flödet; den rätten ges till personer.`));
    const rows = wfs.filter((wf) => !f.onlyWithRights || perms.some((p) => has(wf, S.draft, p.key, f.who)));
    table = h('table', { class: 'grid matrix' },
      h('thead', null, h('tr', null, h('th', { class: 'sticky' }, 'Arbetsflöde'), perms.map((p) => h('th', { class: 'c', title: p.help }, p.label)))),
      h('tbody', null, rows.length ? rows.map((wf) => h('tr', null, h('th', { class: 'sticky' }, wf.name), perms.map((p) => h('td', { class: 'c' }, permButton(wf, p.key, f.who)))))
        : h('tr', null, h('td', { colspan: perms.length + 1, class: 'muted' }, 'Inga behörigheter. Avmarkera "Bara med behörighet" för att ge gruppen behörighet.'))));
  } else if (f.wf) {
    // "Vilka grupper får göra vad i flöde Y?" – rader = grupper, kolumner = gruppbehörigheter
    const wf = wfById(f.wf);
    title = h('div', { class: 'title' }, h('h2', null, `Vilka grupper får göra vad i ${wf.name}?`), wf.description ? h('p', { class: 'muted small' }, wf.description) : null);
    const rows = groupRows.filter((r) => (!q || r.name.toLowerCase().includes(q)) && (!f.onlyWithRights || perms.some((p) => has(wf, S.draft, p.key, r.key))));
    table = h('table', { class: 'grid matrix' },
      h('thead', null, h('tr', null, h('th', { class: 'sticky' }, 'Grupp'), perms.map((p) => h('th', { class: 'c', title: p.help }, p.label)))),
      h('tbody', null, rows.length ? rows.map((r) => h('tr', null, principalHeader(r, legacyNote(r)), perms.map((p) => h('td', { class: 'c' }, permButton(wf, p.key, r.key)))))
        : h('tr', null, h('td', { colspan: perms.length + 1, class: 'muted' }, 'Ingen grupp har behörighet. Avmarkera "Bara med behörighet" för att lägga till grupper.'))));
    const editors = effective(wf, S.draft, 'edit');
    after = h('p', { class: 'small' }, h('span', { class: 'tag u' }, 'Personer'), ' Kan redigera flödet: ',
      editors.length ? editors.map(pn).join(', ') : h('span', { class: 'muted' }, 'ingen'), ' · ',
      h('button', { class: 'link', type: 'button', onclick: () => setTab('editors') }, 'Ändra under Redigera flöde →'));
  } else {
    // Hela matrisen – rader = grupper, kolumner = arbetsflöden, en knapp per gruppbehörighet i varje cell
    title = h('div', { class: 'title' }, h('h2', null, 'Alla grupper × arbetsflöden'),
      h('p', { class: 'muted small' }, 'Välj en grupp, en person eller ett arbetsflöde ovan för en tydligare vy. Klicka på en förkortning för att ändra.'));
    const rows = groupRows.filter((r) => (!q || r.name.toLowerCase().includes(q)) && (!f.onlyWithRights || wfs.some((wf) => perms.some((p) => has(wf, S.draft, p.key, r.key)))));
    table = h('table', { class: 'grid matrix full' },
      h('thead', null, h('tr', null, h('th', { class: 'sticky' }, 'Grupp'), wfs.map((wf) => h('th', { class: 'c' },
        h('button', { class: 'link', type: 'button', onclick: () => { f.wf = wf.id; renderMatrix(); } }, wf.name))))),
      h('tbody', null, rows.map((r) => h('tr', null, principalHeader(r, legacyNote(r)),
        wfs.map((wf) => h('td', { class: 'cell' }, perms.map((p) => permButton(wf, p.key, r.key, true))))))));
  }
  paint(sec, scopeNote('groups'), controls, legend, title, h('div', { class: 'scroll' }, table), after,
    h('p',{ class: 'muted small' }, 'Kan bli ansvarig och Kommentera ger automatiskt läsrätt till flödets ärenden. Stänga ger inte rätt att markera som klar.'));
}

function memberNames(groupId) {
  const g = S.groups.find((x) => x.id === groupId);
  if (!g) return 'okänt';
  if (g.memberError) return `kunde inte läsas (${g.memberError})`;
  return membersOf(g, S.mdraft).map(un).join(', ') || 'inga';
}

function principalHeader(r, extra) {
  const g = r.kind === 'g' ? S.groups.find((x) => x.id === r.id) : null;
  return h('th', { class: 'sticky' },
    h('button', { class: 'link', type: 'button', onclick: () => { S.filter.who = r.key; S.filter.wf = ''; renderMatrix(); } }, r.name),
    h('div', { class: 'muted small' }, r.kind === 'g' ? `${g ? membersOf(g, S.mdraft).length : r.memberIds.length} medlemmar` : 'enskild person'), extra);
}

// ---------- C. Redigera flöde (bara personer) ----------
function renderEditors() {
  const sec = $('tab-editors');
  const q = S.filter.qEditors.toLowerCase();
  const list = flows().filter((w) => matchesQ(w, q, ['edit']));
  const rows = list.map((wf) => h('tr', null,
    h('td', null, h('strong', null, wf.name), wf.description ? h('div', { class: 'muted small' }, wf.description) : null),
    h('td', null, chipCell(wf, 'edit'))));
  paint(sec, scopeNote('editors'),
    h('div', { class: 'toolbar' },
      h('input', { type: 'search', placeholder: 'Sök arbetsflöde eller person…', value: S.filter.qEditors, dataset: { focus: 'q-editors' }, oninput: (e) => { S.filter.qEditors = e.target.value; renderEditors(); } }),
      S.mode === 'live' && !S.mapping.verified.edit ? h('span', { class: 'warnmark' }, 'Fältet editors är inte verifierat') : null),
    h('h2', null, 'Vilka personer får redigera arbetsflödet?'),
    h('p', { class: 'muted small' }, 'Den som får redigera ett flöde kan ändra dess mall (titel, beskrivning, förvald ansvarig, etiketter, prioritet, kostnad) och vilka grupper som har behörighet i det. Rätten ges bara till enskilda personer, inte till grupper. Skriv ett namn i fältet under ett flöde för att lägga till en person. Ändringarna hamnar i utkastet och sparas först när du granskat dem.'),
    S.mode === 'live' ? h('p', { class: 'muted small' }, h('strong', null, 'Obs: '), 'StreamBIM visar alltid dig själv som redigerare när du är inloggad, även där du inte har rätten. Där står "(du · visas alltid)". Om du har rätten på riktigt syns bara för andra.') : null,
    h('div', { class: 'scroll' }, h('table', { class: 'grid' },
      h('thead', null, h('tr', null, h('th', null, 'Arbetsflöde'), h('th', null, 'Kan redigera flödet'))),
      h('tbody', null, rows.length ? rows : h('tr', null, h('td', { colspan: 2, class: 'muted' }, 'Inga arbetsflöden.'))))));
}

/** Matchar sökningen flödets namn eller någon grupp/person i behörigheterna perms? */
function matchesQ(wf, q, perms) {
  if (!q) return true;
  const name = (wf.listName ?? wf.name).toLowerCase();
  if (name.includes(q) || (wf.description ?? '').toLowerCase().includes(q)) return true;
  return perms.some((p) => [...new Set([...(wf.permissions[p] ?? []), ...effective(wf, S.draft, p)])].some((k) => pn(k).toLowerCase().includes(q) || k.toLowerCase().includes(q)));
}

/**
 * Celler med grupper eller personer för en behörighet, med × för att ta bort och ett sökbart fält för att lägga till.
 * edit (Redigera flödet / checklistans redaktörer) = personer, övriga = grupper.
 */
function chipCell(wf, perm) {
  const kind = perm === 'edit' ? 'u' : 'g';
  if (wf.partial) return h('span', { class: 'muted small' }, 'Kunde inte läsas från StreamBIM.');
  const shown = [...new Set([...(wf.permissions[perm] ?? []), ...effective(wf, S.draft, perm)])].sort((a, b) => pn(a).localeCompare(pn(b), 'sv'));
  const chips = shown.map((k) => {
    const on = has(wf, S.draft, perm, k), changed = isChanged(wf, S.draft, perm, k);
    const wrong = !allowedFor(perm, parsePkey(k).kind);
    const self = selfNote(wf, perm, k);
    const lockSelf = self && !self.real && on && !changed; // du visas bara (StreamBIM lägger till dig): det finns inget att ta bort
    const title = self ? self.title : wrong ? (kind === 'u' ? 'En grupp ska inte ha den här rätten. Ta bort den och ge rätten till personer i stället.' : 'En enskild person ska inte ha den här rätten. Ta bort den och ge rätten till en grupp i stället.')
      : kind === 'u' ? S.users.get(parsePkey(k).id)?.email ?? '' : `${memberNames(parsePkey(k).id)}`;
    return h('span', { class: `chip ${kind === 'u' ? 'person' : 'group'}${changed ? (on ? ' added' : ' removed') : ''}${wrong ? ' legacy' : ''}${self ? ' self' : ''}`, title },
      changed && on ? '+ ' : '', pn(k), wrong ? (kind === 'u' ? ' (grupp)' : ' (person)') : '', self ? h('span', { class: 'muted' }, ` (${self.short})`) : null,
      S.editable && !lockSelf ? h('button', { type: 'button', class: 'x', title: on ? `Ta bort ${pn(k)}` : `Ångra: behåll ${pn(k)}`, onclick: () => edit(() => { S.draft = toggle(S.draft, wf, perm, k); }) }, on ? '×' : '↺') : null);
  });
  const cur = new Set(effective(wf, S.draft, perm));
  const items = kind === 'u'
    ? activeUsers().filter((u) => !cur.has(pkey('u', u.id))).map((u) => ({ value: pkey('u', u.id), label: userLabel(u) }))
    : S.groups.filter((g) => !cur.has(pkey('g', g.id))).map((g) => ({ value: pkey('g', g.id), label: g.name }));
  const add = S.editable ? picker({ items, cls: 'add', focusKey: `add-${wf.id}-${perm}`, placeholder: kind === 'u' ? '+ Lägg till person…' : '+ Lägg till grupp…',
    onpick: (v) => edit(() => { S.draft = toggle(S.draft, wf, perm, v, true); }) }) : null;
  return [chips.length ? chips : h('span', { class: 'muted' }, kind === 'u' ? 'Ingen person' : 'Ingen grupp'), add ? h('div', null, add) : null];
}

// ---------- C2. Checklistor ----------
function renderChecklists() {
  const sec = $('tab-checklists');
  const q = S.filter.qChecklists.toLowerCase();
  const all = lists().sort((a, b) => a.listName.localeCompare(b.listName, 'sv'));
  const list = all.filter((wf) => matchesQ(wf, q, CHECKLIST_PERMS.map((p) => p.key)));
  const rows = list.map((wf) => h('tr', null,
    h('th', { class: 'sticky' }, wf.listName),
    CHECKLIST_PERMS.map((p) => h('td', null, chipCell(wf, p.key)))));
  paint(sec,
    h('div', { class: 'scope' },
      h('div', { class: 'scope-row' }, h('span', { class: 'tag g' }, 'Grupper'), h('span', null, 'Kan se checklistans status och Kan fylla i checklistan ges till grupper, som i StreamBIM.')),
      h('div', { class: 'scope-row' }, h('span', { class: 'tag u' }, 'Personer'), h('span', null, 'Checklistans redaktörer får ändra checklistan och dess behörigheter. Ges bara till enskilda personer.'))),
    h('div', { class: 'toolbar' },
      h('input', { type: 'search', placeholder: 'Sök checklista, grupp eller person…', value: S.filter.qChecklists, dataset: { focus: 'q-checklists' }, oninput: (e) => { S.filter.qChecklists = e.target.value; renderChecklists(); } }),
      h('span', { class: 'muted small' }, `${list.length} av ${all.length} checklistor`)),
    S.checklistError ? h('p', { class: 'notice warn' }, `Checklistorna kunde inte läsas: ${S.checklistError}`) : null,
    h('p', { class: 'muted small' }, 'Samma åtkomsträttigheter som under Redigera checklista i StreamBIM. Skriv ett namn i fältet i en cell för att lägga till. Ändringarna hamnar i utkastet och sparas först när du granskat dem.'),
    S.mode === 'live' ? h('p', { class: 'muted small' }, 'StreamBIM visar alltid dig själv bland redaktörerna. Där det står "(du · visas alltid)" har du kanske inte rätten på riktigt.') : null,
    h('div', { class: 'scroll' }, h('table', { class: 'grid checklists' },
      h('thead', null, h('tr', null, h('th', { class: 'sticky' }, 'Checklista'), CHECKLIST_PERMS.map((p) => h('th', { title: p.help }, h('span', { class: `tag ${p.key === 'edit' ? 'u' : 'g'}` }, p.key === 'edit' ? 'Personer' : 'Grupper'), ' ', p.label)))),
      h('tbody', null, rows.length ? rows : h('tr', null, h('td', { colspan: 4, class: 'muted' }, all.length ? 'Ingen checklista matchar sökningen.' : 'Inga checklistor i projektet.'))))));
}

/** Kör en ändring av utkastet och visa fel (t.ex. fel slags principal) i stället för att krascha. */
function edit(fn) {
  try { showError(''); fn(); } catch (e) { showError(errText(e)); }
  renderAll();
}

// ---------- D. Grupper och medlemmar ----------
function renderGroups() {
  const q = S.filter.qGroups.toLowerCase();
  const canChangeMembers = S.editable && S.memberSource === 'group-members';
  const cards = S.groups.filter((g) => !q || g.name.toLowerCase().includes(q) || membersOf(g, S.mdraft).some((id) => id.toLowerCase().includes(q) || un(id).toLowerCase().includes(q)))
    .map((g) => {
      const k = pkey('g', g.id);
      const inFlows = flows().map((wf) => [wf, GROUP_PERMS.filter((p) => has(wf, S.draft, p.key, k))]).filter(([, ps]) => ps.length);
      const inLists = lists().map((wf) => [wf, CHECKLIST_PERMS.filter((p) => p.key !== 'edit' && has(wf, S.draft, p.key, k))]).filter(([, ps]) => ps.length);
      const cur = membersOf(g, S.mdraft);
      const shown = [...new Set([...(g.memberIds ?? []), ...cur])].sort((a, b) => un(a).localeCompare(un(b), 'sv'));
      const lock = groupLock(g);
      const editableHere = canChangeMembers && !lock;
      const problem = adminProblem(g, S.mdraft);
      const pending = memberChanges([g], S.mdraft)[0];
      const rows = shown.map((id) => {
        const u = S.users.get(id), isNow = cur.includes(id), was = (g.memberIds ?? []).includes(id);
        const isAdmin = (g.adminIds ?? []).includes(id);
        const lastAdmin = isAdmin && isNow && (g.adminIds ?? []).filter((a) => cur.includes(a)).length <= 1;
        const cls = isNow && !was ? 'added' : !isNow && was ? 'removed' : '';
        return h('tr', { class: cls },
          h('td', null, cls === 'added' ? '+ ' : '', u?.name ?? id), h('td', null, u?.email ?? id), h('td', null, u?.level != null ? levelName(u.level) : '–'),
          h('td', null, isAdmin ? 'Gruppadmin' : ''),
          editableHere ? h('td', { class: 'c' }, isNow
            ? h('button', { type: 'button', class: 'ghost small', disabled: lastAdmin, title: lastAdmin ? 'Gruppen måste ha minst en gruppadmin.' : `Ta bort ${u?.name ?? id} ur ${g.name}`, onclick: () => edit(() => { S.mdraft = toggleMember(S.mdraft, g, id, false); }) }, 'Ta bort')
            : h('button', { type: 'button', class: 'ghost small', onclick: () => edit(() => { S.mdraft = toggleMember(S.mdraft, g, id, true); }) }, 'Ångra')) : null);
      });
      const addSel = editableHere ? picker({ items: activeUsers().filter((u) => !cur.includes(u.id)).map((u) => ({ value: u.id, label: userLabel(u) })), cls: 'add', focusKey: `addm-${g.id}`,
        placeholder: '+ Lägg till person i gruppen…', onpick: (v) => edit(() => { S.mdraft = toggleMember(S.mdraft, g, v, true); }) }) : null;
      const card = h('details', { class: 'card', open: S.openGroups.has(g.id) || !!pending },
        h('summary', null, h('strong', null, g.name), h('span', { class: 'muted small' }, ` · ${cur.length} medlemmar · ${inFlows.length} arbetsflöden${inLists.length ? ` · ${inLists.length} checklistor` : ''}`),
          pending ? h('span', { class: 'chip changedchip' }, `${pending.added.length + pending.removed.length} osparade`) : null,
          lock ? h('span', { class: 'chip' }, 'skrivskyddad') : null),
        g.memberError ? h('p', { class: 'error' }, `Medlemmar kunde inte läsas: ${g.memberError}`) : null,
        lock && S.editable ? h('p', { class: 'muted small' }, lock) : null,
        problem ? h('p', { class: 'error' }, problem) : null,
        h('table', { class: 'grid compact members' },
          h('thead', null, h('tr', null, h('th', null, 'Namn'), h('th', null, 'E-post'), h('th', null, 'Roll i projektet'), h('th', null, 'I gruppen'), editableHere ? h('th', null, '') : null)),
          h('tbody', null, rows.length ? rows : h('tr', null, h('td', { colspan: 5, class: 'muted' }, 'Inga medlemmar.')))),
        addSel ? h('div', { class: 'toolbar' }, addSel) : null,
        h('p', { class: 'small' }, h('span', { class: 'tag g' }, 'Gruppbehörigheter'), ' ', inFlows.length
          ? inFlows.map(([wf, ps]) => h('span', { class: 'chip' }, `${wf.name}: ${ps.map((p) => p.short).join(' ')}`)) : 'inga'),
        inLists.length ? h('p', { class: 'small' }, h('span', { class: 'tag g' }, 'Checklistor'), ' ', inLists.map(([wf, ps]) => h('span', { class: 'chip', title: ps.map((p) => p.label).join(', ') }, `${wf.listName}: ${ps.map((p) => p.short).join(' ')}`))) : null,
        h('button', { class: 'link', type: 'button', onclick: () => { S.filter.who = k; S.filter.wf = ''; setTab('matrix'); } }, 'Ändra gruppens behörigheter →'));
      card.addEventListener('toggle', () => { card.open ? S.openGroups.add(g.id) : S.openGroups.delete(g.id); });
      return card;
    });
  const info = !S.editable ? null
    : S.memberSource !== 'group-members' ? h('p', { class: 'notice warn' }, 'Gruppmedlemskapen kunde inte läsas via StreamBIM:s group-members, så medlemmar kan bara visas här, inte ändras.')
      : h('p', { class: 'muted small' }, 'Lägg till eller ta bort personer i en grupp. Personen får då gruppens behörigheter i alla arbetsflöden. Ändringarna hamnar i utkastet och sparas först när du granskat dem. Nya medlemmar läggs till som vanliga medlemmar, inte gruppadmin.');
  paint($('tab-groups'),
    h('div', { class: 'toolbar' }, h('input', { type: 'search', placeholder: 'Sök grupp eller person…', value: S.filter.qGroups, dataset: { focus: 'q-groups' }, oninput: (e) => { S.filter.qGroups = e.target.value; renderGroups(); } })),
    info,
    cards.length ? cards : h('p', { class: 'muted' }, 'Inga grupper.'));
}

// ---------- E. Utkast, granskning och sparande ----------
function renderDraftBar() {
  const n = totalChanges();
  $('draftBar').hidden = !n;
  $('draftTxt').textContent = `${n} ${n === 1 ? 'ändring' : 'ändringar'} i utkastet (inte sparade)`;
}

function changeRows() {
  return changes(S.workflows, S.draft).flatMap((c) => [
    ...c.added.map((p) => ({ ...c, p, action: 'Lagt till' })),
    ...c.removed.map((p) => ({ ...c, p, action: 'Tagit bort' })),
  ]);
}
function memberRows() {
  return memberChanges(S.groups, S.mdraft).flatMap((c) => [
    ...c.added.map((u) => ({ ...c, u, on: true, action: 'Lagt till i gruppen' })),
    ...c.removed.map((u) => ({ ...c, u, on: false, action: 'Tagit bort ur gruppen' })),
  ]);
}
const draftCsv = () => toCsv([['Typ', 'Arbetsflöde/grupp', 'Behörighet', 'Grupp/person', 'Ändring'],
  ...changeRows().map((r) => [r.perm === 'edit' ? 'Personbehörighet' : 'Gruppbehörighet', r.workflowName, permLabel(wfById(r.workflowId), r.perm), pn(r.p), r.action]),
  ...memberRows().map((r) => ['Gruppmedlem', r.groupName, '', un(r.u), r.action])]);

function openReview() {
  const dlg = $('reviewDlg');
  const list = changes(S.workflows, S.draft);
  const mlist = memberChanges(S.groups, S.mdraft);
  const checks = [list.length ? S.api.canWrite('workflows') : null, mlist.length ? S.api.canWrite('members') : null].filter(Boolean);
  const blocked = checks.find((c) => !c.ok);
  const problems = S.groups.map((g) => adminProblem(g, S.mdraft) || (S.mdraft[g.id] && groupLock(g))).filter(Boolean);
  const canSave = !blocked && !problems.length && S.editable;
  const target = S.mode === 'demo' ? 'demodata i webbläsaren' : `StreamBIM, ${S.projectId === S.settings.testProject?.id ? S.settings.testProject.name : `projekt ${S.projectId}`}`;
  const confirmBox = h('input', { type: 'checkbox', id: 'confirmChk' });
  const saveBtn = h('button', { class: 'primary', type: 'button', disabled: true }, `Spara ${totalChanges()} ändringar`);
  confirmBox.addEventListener('change', () => { saveBtn.disabled = !confirmBox.checked || !canSave; });
  const result = h('div', { class: 'result' });
  saveBtn.addEventListener('click', () => saveDraft(saveBtn, confirmBox, result));
  const names = (keys) => keys.map(pn).join(', ') || '–';
  const isList = (c) => wfById(c.workflowId)?.kind === 'checklist';
  const groupPart = list.filter((c) => !isList(c) && c.perm !== 'edit'), editPart = list.filter((c) => !isList(c) && c.perm === 'edit'), listPart = list.filter(isList);
  const wfTable = (rows, who) => h('div', { class: 'scroll' }, h('table', { class: 'grid compact' },
    h('thead', null, h('tr', null, h('th', null, 'Arbetsflöde'), h('th', null, 'Behörighet'), h('th', null, `Före (${who})`), h('th', null, `Efter (${who})`), h('th', null, 'Ändring'))),
    h('tbody', null, rows.map((c) => h('tr', null, h('td', null, c.workflowName), h('td', null, permLabel(wfById(c.workflowId), c.perm)),
      h('td', null, names(c.before)), h('td', null, names(c.after)),
      h('td', null, c.added.map((p) => h('div', { class: 'add' }, `+ ${pn(p)}`)), c.removed.map((p) => h('div', { class: 'del' }, `− ${pn(p)}`))))))));
  dlg.replaceChildren(h('form', { method: 'dialog', class: 'dlg' },
    h('h2', null, 'Granska ändringar'),
    h('p', { class: 'muted small' }, 'Före = det som finns i StreamBIM nu. Efter = utkastet. Inget har sparats ännu.'),
    groupPart.length ? [h('h3', null, h('span', { class: 'tag g' }, 'Grupper'), ' Gruppbehörigheter'), wfTable(groupPart, 'grupper')] : null,
    editPart.length ? [h('h3', null, h('span', { class: 'tag u' }, 'Personer'), ' Redigera flödet'), wfTable(editPart, 'personer')] : null,
    listPart.length ? [h('h3', null, 'Checklistor'), wfTable(listPart, 'grupper/personer')] : null,
    mlist.length ? [h('h3', null, 'Gruppmedlemmar'), h('div', { class: 'scroll' }, h('table', { class: 'grid compact' },
      h('thead', null, h('tr', null, h('th', null, 'Grupp'), h('th', null, 'Före'), h('th', null, 'Ändring'))),
      h('tbody', null, mlist.map((c) => {
        const g = S.groups.find((x) => x.id === c.groupId);
        return h('tr', null, h('td', null, c.groupName), h('td', { class: 'small' }, (g.memberIds ?? []).map(un).join(', ') || '–'),
          h('td', null, c.added.map((u) => h('div', { class: 'add' }, `+ ${un(u)}`)), c.removed.map((u) => h('div', { class: 'del' }, `− ${un(u)}`))));
      }))))] : null,
    problems.map((p) => h('p', { class: 'notice warn' }, p)),
    blocked ? h('p', { class: 'notice warn' }, h('strong', null, 'Kan inte sparas härifrån. '), blocked.reason,
      ' Exportera utkastet och gör ändringarna i StreamBIM:s inställningar.') : null,
    canSave ? h('label', { class: 'check confirm' }, confirmBox, ` Jag har granskat ändringarna och vill skriva dem till ${target}.`) : null,
    result,
    h('div', { class: 'buttons' },
      h('button', { type: 'button', onclick: () => download(`${fileBase()}_utkast.csv`, draftCsv(), 'text/csv;charset=utf-8') }, 'Exportera utkast (CSV)'),
      h('span', { class: 'grow' }),
      h('button', { value: 'close', class: 'ghost' }, 'Stäng'),
      canSave ? saveBtn : null)));
  dlg.showModal();
}

async function saveDraft(saveBtn, confirmBox, result) {
  if (!confirmBox.checked || !S.editable) return;
  saveBtn.disabled = true; confirmBox.disabled = true;
  result.replaceChildren(h('p', { class: 'muted' }, 'Sparar…'));
  const lines = [], entries = [], saved = [];
  const base = () => ({ at: now(), source: 'Widget', by: S.email, projectId: S.projectId });
  for (const wf of S.workflows.filter((w) => S.draft[w.id])) {
    const rowsForWf = changeRows().filter((r) => r.workflowId === wf.id);
    let outcome, ok = false;
    try {
      const res = await S.api.save(wf.id, wfAfter(wf, S.draft));
      Object.assign(wf, { permissions: res.workflow.permissions, editorIds: res.workflow.editorIds });
      const d = { ...S.draft }; delete d[wf.id]; S.draft = d;
      saved.push(wf.id);
      ok = res.verified;
      outcome = S.mode === 'demo' ? 'sparad (demo)' : res.verified ? `sparad${res.callError ? ' (kontrollerad genom omläsning)' : ''}` : `sparad, men StreamBIM visar annat för ${res.mismatch.map((p) => permLabel(wf, p)).join(', ')}`;
    } catch (e) {
      outcome = `misslyckad: ${errText(e)}`;
    }
    lines.push(h('div', { class: ok ? 'add' : 'del' }, `${wf.name}: ${outcome}`));
    for (const r of rowsForWf) entries.push({ ...base(), kind: 'workflow', workflowName: wf.name, permLabel: permLabel(wf, r.perm), principalName: pn(r.p), action: r.action, result: outcome });
    result.replaceChildren(...lines);
  }
  for (const c of memberChanges(S.groups, S.mdraft)) {
    const g = S.groups.find((x) => x.id === c.groupId);
    const desired = S.mdraft[g.id];
    for (const r of memberRows().filter((x) => x.groupId === g.id)) {
      let outcome, ok = false;
      try {
        const res = await S.api.setMember(g, r.u, r.on);
        ok = res.verified;
        outcome = res.verified ? `${S.mode === 'demo' ? 'sparad (demo)' : 'sparad'}${res.note && S.mode !== 'demo' ? ` (${res.note})` : ''}` : `inte genomförd: ${res.note}`;
      } catch (e) { outcome = `misslyckad: ${errText(e)}`; }
      lines.push(h('div', { class: ok ? 'add' : 'del' }, `${g.name}: ${r.on ? '+' : '−'} ${un(r.u)}: ${outcome}`));
      entries.push({ ...base(), kind: 'member', workflowName: g.name, permLabel: 'Gruppmedlem', principalName: un(r.u), action: r.action, result: outcome });
      result.replaceChildren(...lines);
    }
    const md = { ...S.mdraft };
    if ([...g.memberIds].sort().join() === desired.join()) delete md[g.id];
    S.mdraft = md;
  }
  rememberSaved(saved);
  appendLog(S.projectId, S.mode, entries, S.settings.logMax);
  result.append(h('p', { class: 'muted small' }, `${entries.length} rader loggade under fliken Logg.`));
  renderAll();
}

// ---------- F. Logg: widgetens ändringar + ändringar gjorda direkt i StreamBIM ----------
// I demoläget nollställs låtsas-StreamBIM vid varje sidladdning, så där hålls ögonblicksbilden bara i minnet.
const persistSnapshot = () => S.mode !== 'demo';

/** Jämför arbetsflödena med förra ögonblicksbilden och loggar skillnaderna som ändringar gjorda i StreamBIM. Returnerar antalet. */
function detectExternalChanges(workflows = S.workflows) {
  const at = now();
  const prev = readSnapshot(S.projectId, S.mode);
  const partial = new Set(workflows.filter((w) => w.partial).map((w) => w.id));
  const current = snapshotOf(workflows.filter((w) => !partial.has(w.id)));
  const next = { ...current };
  for (const id of partial) if (prev?.workflows?.[id]) next[id] = prev.workflows[id]; // oläst: behåll förra bilden
  let found = [];
  if (prev?.workflows) {
    found = diffSnapshots(prev.workflows, next);
    const show = (v, setting) => {
      if (v == null || v === '' || (Array.isArray(v) && !v.length)) return '–';
      if (typeof v === 'boolean') return v ? 'Ja' : 'Nej';
      if (setting === 'labels') return v.map((x) => S.names?.labels.get(x) ?? `#${x}`).join(', ');
      if (setting === 'priority') return S.names?.priorities.get(v) ?? `#${v}`;
      if (Array.isArray(v)) return v.map((x) => `#${x}`).join(', ');
      if (setting === 'classification' || setting === 'logo') return `#${v}`;
      return /^[gu]:/.test(v) ? pn(v) : `"${v}"`;
    };
    appendLog(S.projectId, S.mode, found.map((d) => ({
      at, source: 'StreamBIM', kind: 'workflow', by: 'okänd (ändrat direkt i StreamBIM)', projectId: S.projectId,
      workflowName: d.workflowName, permLabel: d.perm ? permLabel(wfById(d.workflowId) ?? workflows.find((w) => w.id === d.workflowId), d.perm) : d.field, principalName: d.principal ? pn(d.principal) : '',
      action: d.perm ? d.action : `${d.action}${d.action === 'Ändrat' ? `: ${show(d.before, d.setting)} → ${show(d.after, d.setting)}` : ''}`,
      result: `upptäckt, ändrat efter ${prev.at}`,
    })), S.settings.logMax);
  }
  writeSnapshot(S.projectId, S.mode, { at, workflows: next }, persistSnapshot());
  S.check = { at, prevAt: prev?.at ?? null, found: found.length, skipped: partial.size };
  return found;
}

/** Efter en sparning: ta in de sparade flödena i ögonblicksbilden, så att de inte loggas en gång till som ändrade i StreamBIM. */
function rememberSaved(ids) {
  const snap = readSnapshot(S.projectId, S.mode);
  if (!snap || !ids.length) return;
  writeSnapshot(S.projectId, S.mode, { ...snap, workflows: { ...snap.workflows, ...snapshotOf(S.workflows.filter((w) => ids.includes(w.id))) } }, persistSnapshot());
}

/**
 * Läs arbetsflödena på nytt och leta efter ändringar som gjorts av någon annan. Utan utkast uppdateras även vyn.
 * Med ett osparat utkast lämnas det inlästa läget orört (annars kunde utkastet skriva över den andras ändring),
 * och användaren uppmanas att läsa om efter att ha sparat eller ångrat.
 */
let checking = false;
async function recheck({ quiet = false } = {}) {
  if (checking || !S.api) return;
  checking = true;
  S.watch = { ...(S.watch ?? { count: 0 }), running: true };
  try {
    let found;
    if (totalChanges()) {
      found = detectExternalChanges(await S.api.peekWorkflows());
      if (found.length) S.staleWhileDraft = true;
    } else {
      const wf = await S.api.loadWorkflows({ refresh: true });
      S.workflows = wf.workflows.sort(byName); S.mapping = wf.mapping; S.checklistError = wf.checklistError;
      found = detectExternalChanges();
      S.staleWhileDraft = false;
    }
    if (found.length) {
      const names = [...new Set(found.map((d) => d.workflowName))];
      notice(h('p', null, h('strong', null, `${found.length} ${found.length === 1 ? 'ändring gjord' : 'ändringar gjorda'} i StreamBIM av någon annan: `),
        names.join(', '), '. ', h('button', { class: 'link', type: 'button', onclick: () => setTab('log') }, 'Visa i loggen'),
        S.staleWhileDraft ? ' Du har ett osparat utkast: spara eller ångra det, så läses flödena om.' : ''), 'warn');
    }
    S.watch = { count: (S.watch?.count ?? 0) + 1, last: new Date().toLocaleTimeString('sv-SE'), error: null };
    if (!quiet || found.length || S.tab === 'log') renderAll();
  } catch (e) {
    S.watch = { ...(S.watch ?? {}), running: false, error: `${new Date().toLocaleTimeString('sv-SE')}: ${errText(e)}` };
    if (!quiet) showError(errText(e));
    if (S.tab === 'log') renderLog();
  } finally { checking = false; }
}

/** Bevakning medan widgeten är öppen: med jämna mellanrum och när fliken blir synlig igen. */
function startWatch() {
  const sec = Number(S.settings.watchSeconds ?? 60);
  if (!(sec > 0)) return;
  setInterval(() => { if (document.visibilityState === 'visible' && !$('reviewDlg').open) recheck({ quiet: true }); }, sec * 1000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') recheck({ quiet: true }); });
}

function renderLog() {
  const all = readLog(S.projectId, S.mode);
  const f = S.filter.log;
  const log = all.filter((e) => f === 'all' || (f === 'streambim' ? e.source === 'StreamBIM' : f === 'widget' ? (e.source ?? 'Widget') === 'Widget' && e.kind !== 'member' : f === 'member' ? e.kind === 'member' : true));
  let armed = false;
  const clearBtn = h('button', { type: 'button', class: 'ghost' }, 'Rensa logg');
  clearBtn.addEventListener('click', () => {
    if (!armed) { armed = true; clearBtn.textContent = 'Klicka igen för att rensa'; return; }
    clearLog(S.projectId, S.mode); renderLog();
  });
  const checkBtn = h('button', { type: 'button', class: 'primary' }, 'Leta efter ändringar i StreamBIM nu');
  checkBtn.addEventListener('click', () => { checkBtn.disabled = true; checkBtn.textContent = 'Läser…'; recheck(); });
  const watch = Number(S.settings.watchSeconds ?? 60);
  const c = S.check;
  const status = !c ? 'Inte kontrollerat ännu.'
    : !c.prevAt ? `Bevakningen startade ${c.at}. Ändringar som görs i StreamBIM efter det visas här.`
      : `Senast kontrollerat ${c.at}, jämfört med ${c.prevAt}: ${c.found ? `${c.found} ${c.found === 1 ? 'ändring gjord' : 'ändringar gjorda'} direkt i StreamBIM` : 'inga ändringar gjorda direkt i StreamBIM'}.${c.skipped ? ` ${c.skipped} arbetsflöden kunde inte läsas helt och jämfördes inte.` : ''}`;
  $('tab-log').replaceChildren(...[
    h('p', { class: 'small' }, 'Loggen visar ändringar av arbetsflödena och checklistornas åtkomst: dels de som sparats i widgeten, dels de som gjorts direkt i StreamBIM (behörigheter, redigerare, namn, beskrivning, förvald ansvarig, titelmall, tidsfrist, etiketter, prioritet, kostnad, klassificering, logotyp, nya och borttagna flöden och checklistor). Gruppmedlemskap som ändrats i widgeten loggas också.'),
    S.mode === 'live' ? h('p', { class: 'muted small' }, h('strong', null, 'Ändringar som gäller dig själv syns inte här. '), 'StreamBIM visar alltid den inloggade som redigerare, så om någon tar bort dig som redigerare ser ditt konto ingen skillnad. Andra användare ser ändringen.') : null,
    h('p', { class: 'muted small' }, `StreamBIM har ingen historik för arbetsflöden som går att läsa. Widgeten jämför därför med hur flödena såg ut vid förra kontrollen${watch > 0 ? `, och kontrollerar automatiskt var ${watch}:e sekund medan widgeten är öppen` : ''}. För ändringar gjorda av andra syns inte vem som gjorde dem (StreamBIM visar det inte), och tiden anges som "efter" förra kontrollen. Loggen och jämförelsebilden sparas i den här webbläsaren.`),
    S.mode === 'live' && !storageOk() ? h('p', { class: 'notice warn' }, h('strong', null, 'Webbläsaren blockerar widgetens lagring. '),
      'Det är vanligt när tredjepartscookies är blockerade. Loggen och jämförelsebilden finns då bara kvar tills sidan laddas om, så ändringar som görs medan widgeten är stängd kan inte upptäckas. Tillåt cookies och webbplatsdata för darvid9916.github.io i webbläsarens inställningar (eller för [*.]github.io), och ladda om. Exportera loggen innan du laddar om.') : null,
    h('div', { class: 'toolbar' }, checkBtn,
      S.mode === 'demo' && S.transport?.simulateExternalChange ? h('button', { type: 'button', onclick: () => { notice(h('p', null, `Demo: ${S.transport.simulateExternalChange()} (som om någon ändrat i StreamBIM). Klicka på Leta efter ändringar.`)); } }, 'Demo: ändra något i "StreamBIM"') : null,
      h('span', { class: 'muted small' }, status)),
    h('p', { class: 'muted small' }, `Automatisk kontroll: ${watch > 0 ? `var ${watch}:e sekund` : 'av'}`,
      S.watch?.last ? ` · senast ${S.watch.last} (${S.watch.count} st sedan start)` : ' · ingen ännu sedan start',
      ` · lagring i webbläsaren: ${S.mode === 'demo' ? 'demo (bara i minnet)' : storageOk() ? 'fungerar' : 'blockerad'}`,
      ` · v${S.settings.version}`,
      S.watch?.error ? h('span', { class: 'del' }, ` · senaste kontrollen misslyckades ${S.watch.error}`) : null),
    h('div', { class: 'toolbar' },
      h('label', null, 'Visa ', h('select', { onchange: (e) => { S.filter.log = e.target.value; renderLog(); } },
        [['all', 'Allt'], ['streambim', 'Ändrat direkt i StreamBIM'], ['widget', 'Sparat i widgeten (arbetsflöden)'], ['member', 'Gruppmedlemmar']].map(([v, t]) => h('option', { value: v, selected: f === v }, t)))),
      h('span', { class: 'muted small' }, `${log.length} av ${all.length} rader`),
      h('span', { class: 'grow' }),
      h('button', { type: 'button', onclick: () => download(`${fileBase()}_logg.csv`, toCsv([LOG_HEAD, ...log.map(logRow)]), 'text/csv;charset=utf-8') }, 'Exportera logg (CSV)'),
      clearBtn),
    h('div', { class: 'scroll' }, h('table', { class: 'grid compact' },
      h('thead', null, h('tr', null, LOG_HEAD.map((x) => h('th', null, x)))),
      h('tbody', null, log.length ? log.map((e) => h('tr', { class: e.source === 'StreamBIM' ? 'ext' : null }, logRow(e).map((v) => h('td', null, v ?? '')))) : h('tr', null, h('td', { colspan: LOG_HEAD.length, class: 'muted' }, 'Inga ändringar ännu.')))))].filter(Boolean));
}

// ---------- Export ----------
function exportButtons() {
  return h('span', { class: 'btngroup' },
    h('button', { type: 'button', onclick: exportXlsx }, 'Exportera Excel'),
    h('button', { type: 'button', onclick: () => download(`${fileBase()}_matris.csv`, toCsv(flatMatrix(flows(), principals(flows(), S.groups, S.users))), 'text/csv;charset=utf-8') }, 'CSV'));
}

function exportXlsx() {
  const rows = principals(flows(), S.groups, S.users);
  const statusNames = S.statuses.map((s) => s.name);
  const flowRows = [['Arbetsflöde', 'Beskrivning', 'Förvald ansvarig', 'Ärenden', ...statusNames, 'Grupper med behörighet', 'Kan redigera flödet'],
    ...flows().map((wf) => {
      const t = S.topics.get(wf.id);
      const ok = t && t !== 'loading' && !t.error;
      const groups = [...new Set(GROUP_PERM_KEYS.flatMap((p) => wf.permissions[p] ?? []))];
      return [wf.name, wf.description, wf.defaultAssignee ? pn(wf.defaultAssignee) : '', ok ? t.total : '', ...statusNames.map((s) => (ok ? t.byStatus[s] ?? 0 : '')),
        groups.map(pn).join(', '), (wf.permissions.edit ?? []).map(pn).join(', ')];
    })];
  const members = [['Grupp', 'Namn', 'E-post', 'Roll i projektet', 'Gruppadmin'],
    ...S.groups.flatMap((g) => g.memberIds.map((id) => { const u = S.users.get(id); return [g.name, u?.name ?? id, u?.email ?? id, u?.level != null ? levelName(u.level) : '', (g.adminIds ?? []).includes(id) ? 'Ja' : '']; }))];
  const sheets = [
    { name: 'Behörigheter', rows: flatMatrix(flows(), rows) },
    { name: 'Arbetsflöden', rows: flowRows },
    { name: 'Checklistor', rows: [['Checklista', ...CHECKLIST_PERMS.map((p) => p.label)], ...lists().map((wf) => [wf.listName, ...CHECKLIST_PERMS.map((p) => (wf.permissions[p.key] ?? []).map(pn).join(', '))])] },
    { name: 'Medlemmar', rows: members },
    { name: 'Logg', rows: [LOG_HEAD, ...readLog(S.projectId, S.mode).map(logRow)] },
    { name: 'Info', rows: [['Fält', 'Värde'], ['Projekt', S.projectId], ['Exporterad', now()], ['Av', S.email], ['Läge', S.mode === 'demo' ? 'Demo (påhittade data)' : 'StreamBIM'],
      ['Verifierade behörighetsfält', PERM_KEYS.filter((p) => S.mapping.verified[p]).map((p) => permOf(p).label).join(', ') || 'inga'],
      ['Gruppbehörigheter', `${GROUP_PERMS.map((p) => p.label).join(', ')}: ges bara till grupper`],
      ['Personbehörighet', 'Redigera flödet: ges bara till enskilda personer'],
      ['Checklistor', 'Kan se checklistans status och Kan fylla i checklistan: grupper. Checklistans redaktörer: personer'],
      ['Obs', 'Behörigheter = det som finns sparat i StreamBIM. Osparade utkast ingår inte.']] },
  ];
  const draft = [...changeRows().map((r) => [r.perm === 'edit' ? 'Personbehörighet' : 'Gruppbehörighet', r.workflowName, permLabel(wfById(r.workflowId), r.perm), pn(r.p), r.action]),
    ...memberRows().map((r) => ['Gruppmedlem', r.groupName, '', un(r.u), r.action])];
  if (draft.length) sheets.splice(1, 0, { name: 'Utkast (osparat)', rows: [['Typ', 'Arbetsflöde/grupp', 'Behörighet', 'Grupp/person', 'Ändring'], ...draft] });
  download(`${fileBase()}.xlsx`, xlsx(sheets), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}

// ---------- Diagnostik (bara läsning) ----------
function renderDiag() {
  const sec = $('tab-diag');
  const runBtn = h('button', { class: 'primary', type: 'button' }, S.probe ? 'Kör igen' : 'Kör diagnostik');
  runBtn.addEventListener('click', async () => {
    runBtn.disabled = true; runBtn.textContent = 'Läser…';
    try { S.probe = await S.api.probe(); } catch (e) { S.probe = { error: errText(e), steps: [], fields: [] }; }
    renderDiag();
  });
  const p = S.probe;
  const parts = [
    h('p', null, 'Diagnostiken ', h('strong', null, 'läser'), ' från StreamBIM (den skriver aldrig) och visar råa svar. Använd den i Test 1, Sweco för att bekräfta endpoints och vilka fält i ett arbetsflöde som håller behörigheterna. Stegen "Historik?" provar om StreamBIM har en historik för arbetsflöden; fel där är väntade.'),
    h('div', { class: 'toolbar' }, runBtn, p ? h('button', { type: 'button', onclick: () => download(`${fileBase()}_diagnostik.json`, JSON.stringify(p, null, 2), 'application/json') }, 'Ladda ner rapport') : null,
      p ? h('button', { type: 'button', onclick: () => navigator.clipboard?.writeText(JSON.stringify(p, null, 2)) }, 'Kopiera rapport') : null),
  ];
  if (p) {
    if (p.error) parts.push(h('p', { class: 'error' }, p.error));
    parts.push(h('p', { class: 'small' }, `Projekt ${p.projectId} · ${p.email} · bas: ${p.base ?? 'ingen fungerade'} · medlemmar läses via: ${S.memberSource || '–'}`));
    parts.push(h('div', { class: 'scroll' }, h('table', { class: 'grid compact' },
      h('thead', null, h('tr', null, h('th', null, 'Steg'), h('th', null, 'Resultat'), h('th', { class: 'num' }, 'ms'), h('th', null, 'Svar'))),
      h('tbody', null, p.steps.map((s) => h('tr', null, h('td', null, s.name, h('div', { class: 'muted small mono' }, s.url)),
        h('td', { class: s.ok ? 'add' : 'del' }, s.ok ? `OK · ${s.count} rader${s.total != null ? ` (totalt ${s.total})` : ''}` : s.error),
        h('td', { class: 'num' }, s.ms),
        h('td', null, s.ok ? h('details', null, h('summary', null, 'Visa'), h('pre', { class: 'mono' }, JSON.stringify(s.sample, null, 2).slice(0, 4000))) : '')))))));
    parts.push(h('h3', null, 'Fält i arbetsflödet som kan vara behörigheter'));
    parts.push(p.fields.length ? h('div', { class: 'scroll' }, h('table', { class: 'grid compact' },
      h('thead', null, h('tr', null, h('th', null, 'Fält'), h('th', null, 'Källa'), h('th', null, 'Innehåller'), h('th', { class: 'num' }, 'Antal'), h('th', null, 'Förslag'), h('th', null, 'I config/api.json'))),
      h('tbody', null, p.fields.map((d) => {
        const conf = PERM_KEYS.find((k) => (S.apiCfg.permissionFields[k] ?? []).includes(d.field));
        return h('tr', null, h('td', { class: 'mono' }, d.field), h('td', null, d.source === 'relationship' ? 'relation' : 'attribut'),
          h('td', null, d.kinds.map((k) => (k === 'g' ? 'grupper' : k === 'u' ? 'användare' : k)).join(', ') || '(tom)'), h('td', { class: 'num' }, d.count),
          h('td', null, d.suggested ? permOf(d.suggested).label : '–'), h('td', null, conf ? permOf(conf).label : '–'));
      }))))
      : h('p', { class: 'muted' }, 'Inga listfält hittades. Behörigheterna kanske ligger i en egen resurs: skicka rapporten för analys.'));
    parts.push(h('p', { class: 'muted small' }, 'Rapporten innehåller namn och e-postadresser från projektet. Dela den inte publikt.'));
  }
  sec.replaceChildren(...parts);
}

// ---------- händelser ----------
document.addEventListener('click', (e) => {
  const b = e.target.closest('button.perm');
  if (!b || b.disabled || !S.editable) return;
  const wf = S.workflows.find((w) => w.id === b.dataset.wf);
  edit(() => { S.draft = toggle(S.draft, wf, b.dataset.perm, b.dataset.p); });
});
for (const b of document.querySelectorAll('[data-tab]')) b.addEventListener('click', () => setTab(b.dataset.tab));
$('reviewBtn').addEventListener('click', openReview);
$('discardBtn').addEventListener('click', () => { S.draft = {}; S.mdraft = {}; renderAll(); if (S.staleWhileDraft) recheck({ quiet: true }); });
$('reviewDlg').addEventListener('close', () => { renderAll(); if (S.staleWhileDraft && !totalChanges()) recheck({ quiet: true }); });
$('expandBtn').addEventListener('click', async () => {
  S.expanded = !S.expanded;
  try { await window.StreamBIM.API.setExpanded(S.expanded); } catch { /* StreamBIM stöder det inte här */ }
  $('expandBtn').textContent = S.expanded ? 'Liten panel' : 'Helskärm';
});
window.addEventListener('beforeunload', (e) => { if (totalChanges()) e.preventDefault(); });

boot();
