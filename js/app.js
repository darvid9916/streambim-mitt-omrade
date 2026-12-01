// Arbetsflöde-admin – StreamBIM-widget. UI:t. Pratar bara med API-lagret (api/streambim.js) och datamodellen (model.js).
import {
  PERMS, PERM_KEYS, permOf, levelName, canEdit, pkey, parsePkey, has, isChanged, toggle, changes, changeCount,
  wfAfter, linkedPrincipals, principals, principalName, userRights, flatMatrix, toCsv,
} from './model.js';
import { createApi, pool } from './api/streambim.js';
import { liveTransport, errText } from './api/transport.js';
import { mockTransport } from './api/mock.js';
import { readLog, appendLog, clearLog, LOG_HEAD, logRow } from './log.js';
import { xlsx } from './xlsx.js';

const S = {
  api: null, settings: null, apiCfg: null, mode: 'live', projectId: '', email: '', level: null, editable: false,
  workflows: [], groups: [], users: new Map(), statuses: [], mapping: null, topics: new Map(),
  draft: {}, tab: 'overview', expanded: false, probe: null,
  filter: { who: '', wf: '', q: '', onlyWithRights: true, perms: new Set(PERM_KEYS) },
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
const byName = (a, b) => a.name.localeCompare(b.name, 'sv');
const today = () => new Date().toISOString().slice(0, 10);
const now = () => new Date().toLocaleString('sv-SE');
const fileBase = () => `Arbetsflode-admin_${S.projectId}_${today()}`;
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
    S.mode = transport.mode;
    S.api = createApi(transport, S.apiCfg, S.settings);
    $('who').textContent = 'Läser arbetsflöden…';
    const info = await S.api.init();
    S.projectId = info.projectId; S.email = info.email;
    const [level, wf, gr, statuses] = await Promise.all([S.api.myLevel(), S.api.loadWorkflows(), S.api.loadGroups(), S.api.loadStatuses()]);
    S.level = level; S.editable = canEdit(level, S.settings.editMinLevel);
    S.workflows = wf.workflows.sort(byName); S.mapping = wf.mapping;
    S.groups = gr.groups.sort(byName); S.users = gr.users; S.statuses = statuses;
    renderHeader();
    renderNotices();
    renderAll();
    countAllTopics();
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
    : `Du är ${levelName(S.level).toLowerCase()} i projektet. Bara projektadmin och högre kan ändra behörigheter, så vyn är skrivskyddad.`));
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
  await pool(S.workflows, 3, async (wf) => {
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
  ({ overview: renderOverview, matrix: renderMatrix, groups: renderGroups, log: renderLog, diag: renderDiag })[S.tab]?.();
  renderDraftBar();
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
  const q = S.filter.q.toLowerCase();
  const list = S.workflows.filter((w) => !q || w.name.toLowerCase().includes(q) || w.description.toLowerCase().includes(q));
  const rows = list.map((wf) => {
    const linked = linkedPrincipals(wf);
    return h('tr', null,
      h('td', null, h('button', { class: 'link', type: 'button', onclick: () => { S.filter.wf = wf.id; S.filter.who = ''; setTab('matrix'); } }, wf.name),
        wf.description ? h('div', { class: 'muted small' }, wf.description) : null),
      h('td', null, wf.defaultAssignee ? pn(wf.defaultAssignee) : h('span', { class: 'muted' }, '–')),
      ...topicCell(wf),
      h('td', null, linked.length ? linked.map((k) => h('button', {
        class: 'chip link', type: 'button', title: `Vad får ${pn(k)} göra?`,
        onclick: () => { S.filter.who = k; S.filter.wf = ''; setTab('matrix'); },
      }, pn(k))) : h('span', { class: 'muted' }, 'Inga')),
    );
  });
  sec.replaceChildren(
    h('div', { class: 'toolbar' },
      h('input', { type: 'search', placeholder: 'Sök arbetsflöde…', value: S.filter.q, oninput: (e) => { S.filter.q = e.target.value; renderOverview(); } }),
      h('span', { class: 'muted small' }, `${S.workflows.length} arbetsflöden · ${S.groups.length} grupper · ${S.users.size} användare`),
      h('span', { class: 'grow' }),
      exportButtons()),
    h('div', { class: 'scroll' }, h('table', { class: 'grid' },
      h('thead', null, h('tr', null, h('th', null, 'Arbetsflöde'), h('th', null, 'Förvald ansvarig'), h('th', { class: 'num' }, 'Ärenden'), h('th', null, 'Ärenden per status'), h('th', null, 'Kopplade grupper och användare'))),
      h('tbody', null, rows.length ? rows : h('tr', null, h('td', { colspan: 5, class: 'muted' }, 'Inga arbetsflöden.'))))),
    h('p', { class: 'muted small' }, 'StreamBIM:s arbetsflöden har inga egna steg. Ärendestatus (Öppen, Klar, Stängd, Inte relevant) är gemensam för projektet, och behörigheterna gäller hela flödet. Klicka på ett flöde eller en grupp för att se behörigheterna.'),
  );
}

// ---------- B. Behörighetsmatris ----------
function permButton(wf, perm, p, mini) {
  const on = has(wf, S.draft, perm, p), changed = isChanged(wf, S.draft, perm, p), def = permOf(perm);
  return h('button', {
    type: 'button', class: `perm${on ? ' on' : ''}${changed ? ' changed' : ''}${mini ? ' mini' : ''}`,
    'aria-pressed': String(on), disabled: !S.editable,
    title: `${def.label} – ${pn(p)} i ${wf.name}${changed ? ' (ändrad i utkastet)' : ''}\n${def.help}`,
    dataset: { wf: wf.id, perm, p },
  }, mini ? def.short : on ? '✓' : '');
}

function whoOptions() {
  const rows = principals(S.workflows, S.groups, S.users, S.draft);
  const directUsers = new Set(rows.filter((r) => r.kind === 'u').map((r) => r.key));
  return [
    h('option', { value: '' }, 'Alla grupper'),
    h('optgroup', { label: 'Grupper' }, rows.filter((r) => r.kind === 'g').map((r) => h('option', { value: r.key, selected: S.filter.who === r.key }, r.name))),
    h('optgroup', { label: 'Användare (via grupper och direkt)' }, [...S.users.values()].sort(byName).map((u) => {
      const k = pkey('u', u.email);
      return h('option', { value: k, selected: S.filter.who === k }, `${u.name}${directUsers.has(k) ? ' *' : ''}`);
    })),
  ];
}

function renderMatrix() {
  const sec = $('tab-matrix');
  const f = S.filter;
  const perms = PERMS.filter((p) => f.perms.has(p.key));
  const q = f.q.toLowerCase();
  const wfs = S.workflows.filter((w) => (!f.wf || w.id === f.wf) && (!q || !f.who || w.name.toLowerCase().includes(q)));
  const allRows = principals(S.workflows, S.groups, S.users, S.draft);

  const controls = h('div', { class: 'toolbar wrap' },
    h('label', null, 'Grupp/användare ', h('select', { onchange: (e) => { f.who = e.target.value; renderMatrix(); } }, whoOptions())),
    h('label', null, 'Arbetsflöde ', h('select', { onchange: (e) => { f.wf = e.target.value; renderMatrix(); } },
      h('option', { value: '' }, 'Alla arbetsflöden'), S.workflows.map((w) => h('option', { value: w.id, selected: f.wf === w.id }, w.name)))),
    h('input', { type: 'search', placeholder: f.who ? 'Sök arbetsflöde…' : 'Sök grupp…', value: f.q, oninput: (e) => { f.q = e.target.value; renderMatrix(); } }),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.onlyWithRights, onchange: (e) => { f.onlyWithRights = e.target.checked; renderMatrix(); } }), ' Bara med behörighet'),
    h('span', { class: 'grow' }),
    exportButtons());

  const legend = h('div', { class: 'legend' }, PERMS.map((p) => h('label', { class: 'check', title: p.help },
    h('input', { type: 'checkbox', checked: f.perms.has(p.key), onchange: (e) => { e.target.checked ? f.perms.add(p.key) : f.perms.delete(p.key); renderMatrix(); } }),
    h('b', null, p.short), ` ${p.label}`, S.mode === 'live' && !S.mapping.verified[p.key] ? h('span', { class: 'warnmark', title: 'Fältet är inte verifierat' }, ' ?') : null)));

  let title, table;
  if (f.who) {
    // "Vad får X göra?" – rader = arbetsflöden, kolumner = behörigheter
    const { kind, id } = parsePkey(f.who);
    const isUser = kind === 'u';
    const groupsOfUser = isUser ? S.groups.filter((g) => g.memberIds.includes(id)) : [];
    title = h('div', { class: 'title' },
      h('h2', null, `Vad får ${pn(f.who)} göra?`),
      isUser ? h('p', { class: 'muted small' }, `Medlem i: ${groupsOfUser.map((g) => g.name).join(', ') || 'inga grupper'}. Bocken gäller direkt behörighet. "via" visar vad användaren får genom sina grupper.`)
        : h('p', { class: 'muted small' }, `Medlemmar: ${memberNames(id)}`));
    const rows = wfs.filter((wf) => !f.onlyWithRights || perms.some((p) => isUser
      ? userRights(id, wf, S.groups, S.draft)[p.key].length : has(wf, S.draft, p.key, f.who)));
    table = h('table', { class: 'grid matrix' },
      h('thead', null, h('tr', null, h('th', { class: 'sticky' }, 'Arbetsflöde'), perms.map((p) => h('th', { class: 'c', title: p.help }, p.label)))),
      h('tbody', null, rows.length ? rows.map((wf) => {
        const via = isUser ? userRights(id, wf, S.groups, S.draft) : null;
        return h('tr', null, h('th', { class: 'sticky' }, wf.name), perms.map((p) => h('td', { class: 'c' },
          permButton(wf, p.key, f.who),
          via ? via[p.key].filter((k) => k !== f.who).map((k) => h('div', { class: 'via' }, `via ${pn(k)}`)) : null)));
      }) : h('tr', null, h('td', { colspan: perms.length + 1, class: 'muted' }, 'Inga behörigheter.'))));
  } else if (f.wf) {
    // "Vem får göra vad i flöde Y?" – rader = grupper/användare, kolumner = behörigheter
    const wf = S.workflows.find((w) => w.id === f.wf);
    title = h('div', { class: 'title' }, h('h2', null, `Vem får göra vad i ${wf.name}?`), wf.description ? h('p', { class: 'muted small' }, wf.description) : null);
    const rows = allRows.filter((r) => (!q || r.name.toLowerCase().includes(q)) && (!f.onlyWithRights || perms.some((p) => has(wf, S.draft, p.key, r.key))));
    table = h('table', { class: 'grid matrix' },
      h('thead', null, h('tr', null, h('th', { class: 'sticky' }, 'Grupp/användare'), perms.map((p) => h('th', { class: 'c', title: p.help }, p.label)))),
      h('tbody', null, rows.length ? rows.map((r) => h('tr', null, principalHeader(r), perms.map((p) => h('td', { class: 'c' }, permButton(wf, p.key, r.key)))))
        : h('tr', null, h('td', { colspan: perms.length + 1, class: 'muted' }, 'Ingen har behörighet. Avmarkera "Bara med behörighet" för att lägga till grupper.'))));
  } else {
    // Hela matrisen – rader = grupper/användare, kolumner = arbetsflöden, en knapp per behörighet i varje cell
    title = h('div', { class: 'title' }, h('h2', null, 'Alla grupper × arbetsflöden'),
      h('p', { class: 'muted small' }, 'Välj en grupp eller ett arbetsflöde ovan för en tydligare vy. Klicka på en förkortning för att ändra.'));
    const rows = allRows.filter((r) => (!q || r.name.toLowerCase().includes(q)) && (!f.onlyWithRights || wfs.some((wf) => perms.some((p) => has(wf, S.draft, p.key, r.key)))));
    table = h('table', { class: 'grid matrix full' },
      h('thead', null, h('tr', null, h('th', { class: 'sticky' }, 'Grupp/användare'), wfs.map((wf) => h('th', { class: 'c' },
        h('button', { class: 'link', type: 'button', onclick: () => { f.wf = wf.id; renderMatrix(); } }, wf.name))))),
      h('tbody', null, rows.map((r) => h('tr', null, principalHeader(r),
        wfs.map((wf) => h('td', { class: 'cell' }, perms.map((p) => permButton(wf, p.key, r.key, true))))))));
  }
  sec.replaceChildren(controls, legend, title, h('div', { class: 'scroll' }, table),
    h('p', { class: 'muted small' }, 'Kan bli ansvarig och Kommentera ger automatiskt läsrätt till flödets ärenden. Stänga ger inte rätt att markera som klar.'));
}

function memberNames(groupId) {
  const g = S.groups.find((x) => x.id === groupId);
  if (!g) return 'okänt';
  if (g.memberError) return `kunde inte läsas (${g.memberError})`;
  return g.memberIds.map((e) => S.users.get(e)?.name ?? e).join(', ') || 'inga';
}

function principalHeader(r) {
  return h('th', { class: 'sticky' },
    h('button', { class: 'link', type: 'button', onclick: () => { S.filter.who = r.key; S.filter.wf = ''; renderMatrix(); } }, r.name),
    h('div', { class: 'muted small' }, r.kind === 'g' ? `${r.memberIds.length} medlemmar` : 'enskild användare'));
}

// ---------- Grupper och medlemmar ----------
function renderGroups() {
  const q = S.filter.q.toLowerCase();
  const cards = S.groups.filter((g) => !q || g.name.toLowerCase().includes(q) || g.memberIds.some((e) => e.toLowerCase().includes(q) || (S.users.get(e)?.name ?? '').toLowerCase().includes(q)))
    .map((g) => {
      const k = pkey('g', g.id);
      const flows = S.workflows.map((wf) => [wf, PERMS.filter((p) => has(wf, S.draft, p.key, k))]).filter(([, ps]) => ps.length);
      return h('details', { class: 'card' },
        h('summary', null, h('strong', null, g.name), h('span', { class: 'muted small' }, ` · ${g.memberIds.length} medlemmar · ${flows.length} arbetsflöden`)),
        g.memberError ? h('p', { class: 'error' }, `Medlemmar kunde inte läsas: ${g.memberError}`) : null,
        h('table', { class: 'grid compact' },
          h('thead', null, h('tr', null, h('th', null, 'Namn'), h('th', null, 'E-post'), h('th', null, 'Roll i projektet'))),
          h('tbody', null, g.memberIds.map((e) => { const u = S.users.get(e); return h('tr', null, h('td', null, u?.name ?? e), h('td', null, e), h('td', null, u?.level != null ? levelName(u.level) : '–')); }))),
        h('p', { class: 'small' }, h('strong', null, 'Behörigheter: '), flows.length
          ? flows.map(([wf, ps]) => h('span', { class: 'chip' }, `${wf.name}: ${ps.map((p) => p.short).join(' ')}`)) : 'inga'),
        h('button', { class: 'link', type: 'button', onclick: () => { S.filter.who = k; S.filter.wf = ''; setTab('matrix'); } }, `Visa i matrisen →`));
    });
  $('tab-groups').replaceChildren(
    h('div', { class: 'toolbar' }, h('input', { type: 'search', placeholder: 'Sök grupp eller person…', value: S.filter.q, oninput: (e) => { S.filter.q = e.target.value; renderGroups(); } })),
    ...(cards.length ? cards : [h('p', { class: 'muted' }, 'Inga grupper.')]));
}

// ---------- C. Utkast, granskning och sparande ----------
function renderDraftBar() {
  const n = changeCount(S.workflows, S.draft);
  $('draftBar').hidden = !n;
  $('draftTxt').textContent = `${n} ${n === 1 ? 'ändring' : 'ändringar'} i utkastet (inte sparade)`;
}

function changeRows() {
  return changes(S.workflows, S.draft).flatMap((c) => [
    ...c.added.map((p) => ({ ...c, p, action: 'Lagt till' })),
    ...c.removed.map((p) => ({ ...c, p, action: 'Tagit bort' })),
  ]);
}

function openReview() {
  const dlg = $('reviewDlg');
  const list = changes(S.workflows, S.draft);
  const write = S.api.canWrite();
  const target = S.mode === 'demo' ? 'demodata i webbläsaren' : `StreamBIM, ${S.projectId === S.settings.testProject?.id ? S.settings.testProject.name : `projekt ${S.projectId}`}`;
  const confirmBox = h('input', { type: 'checkbox', id: 'confirmChk' });
  const saveBtn = h('button', { class: 'primary', type: 'button', disabled: true }, `Spara ${changeCount(S.workflows, S.draft)} ändringar`);
  confirmBox.addEventListener('change', () => { saveBtn.disabled = !confirmBox.checked || !write.ok || !S.editable; });
  const result = h('div', { class: 'result' });
  saveBtn.addEventListener('click', () => saveDraft(saveBtn, confirmBox, result));
  const names = (keys) => keys.map(pn).join(', ') || '–';
  dlg.replaceChildren(h('form', { method: 'dialog', class: 'dlg' },
    h('h2', null, 'Granska ändringar'),
    h('p', { class: 'muted small' }, 'Före = det som finns i StreamBIM nu. Efter = utkastet. Inget har sparats ännu.'),
    h('div', { class: 'scroll' }, h('table', { class: 'grid compact' },
      h('thead', null, h('tr', null, h('th', null, 'Arbetsflöde'), h('th', null, 'Behörighet'), h('th', null, 'Före'), h('th', null, 'Efter'), h('th', null, 'Ändring'))),
      h('tbody', null, list.map((c) => h('tr', null, h('td', null, c.workflowName), h('td', null, permOf(c.perm).label),
        h('td', null, names(c.before)), h('td', null, names(c.after)),
        h('td', null, c.added.map((p) => h('div', { class: 'add' }, `+ ${pn(p)}`)), c.removed.map((p) => h('div', { class: 'del' }, `− ${pn(p)}`)))))))),
    write.ok ? null : h('p', { class: 'notice warn' }, h('strong', null, 'Kan inte sparas härifrån. '), write.reason,
      ' Exportera utkastet och gör ändringarna i StreamBIM:s inställningar för arbetsflöden.'),
    write.ok && S.editable ? h('label', { class: 'check confirm' }, confirmBox, ` Jag har granskat ändringarna och vill skriva dem till ${target}.`) : null,
    result,
    h('div', { class: 'buttons' },
      h('button', { type: 'button', onclick: () => download(`${fileBase()}_utkast.csv`, toCsv([['Arbetsflöde', 'Behörighet', 'Grupp/användare', 'Ändring'],
        ...changeRows().map((r) => [r.workflowName, permOf(r.perm).label, pn(r.p), r.action])]), 'text/csv;charset=utf-8') }, 'Exportera utkast (CSV)'),
      h('span', { class: 'grow' }),
      h('button', { value: 'close', class: 'ghost' }, 'Stäng'),
      write.ok && S.editable ? saveBtn : null)));
  dlg.showModal();
}

async function saveDraft(saveBtn, confirmBox, result) {
  if (!confirmBox.checked || !S.editable) return;
  saveBtn.disabled = true; confirmBox.disabled = true;
  result.replaceChildren(h('p', { class: 'muted' }, 'Sparar…'));
  const touched = S.workflows.filter((wf) => S.draft[wf.id]);
  const lines = [], entries = [];
  for (const wf of touched) {
    const rowsForWf = changeRows().filter((r) => r.workflowId === wf.id);
    let outcome;
    try {
      const res = await S.api.save(wf.id, wfAfter(wf, S.draft));
      Object.assign(wf, { permissions: res.workflow.permissions });
      const d = { ...S.draft }; delete d[wf.id]; S.draft = d;
      outcome = S.mode === 'demo' ? 'sparad (demo)' : res.verified ? 'sparad' : `sparad, men StreamBIM visar annat för ${res.mismatch.join(', ')}`;
      lines.push(h('div', { class: res.verified ? 'add' : 'del' }, `${wf.name}: ${outcome}`));
    } catch (e) {
      outcome = `misslyckad: ${errText(e)}`;
      lines.push(h('div', { class: 'del' }, `${wf.name}: ${outcome}`));
    }
    for (const r of rowsForWf) entries.push({ at: now(), by: S.email, projectId: S.projectId, workflowName: wf.name, permLabel: permOf(r.perm).label, principalName: pn(r.p), action: r.action, result: outcome });
    result.replaceChildren(...lines);
  }
  appendLog(S.projectId, S.mode, entries, S.settings.logMax);
  result.append(h('p', { class: 'muted small' }, `${entries.length} rader loggade under fliken Logg.`));
  renderAll();
}

// ---------- Logg ----------
function renderLog() {
  const log = readLog(S.projectId, S.mode);
  let armed = false;
  const clearBtn = h('button', { type: 'button', class: 'ghost' }, 'Rensa logg');
  clearBtn.addEventListener('click', () => {
    if (!armed) { armed = true; clearBtn.textContent = 'Klicka igen för att rensa'; return; }
    clearLog(S.projectId, S.mode); renderLog();
  });
  $('tab-log').replaceChildren(
    h('div', { class: 'toolbar' },
      h('span', { class: 'muted small' }, `${log.length} ändringar. Loggen sparas i den här webbläsaren och delas inte med andra administratörer.`),
      h('span', { class: 'grow' }),
      h('button', { type: 'button', onclick: () => download(`${fileBase()}_logg.csv`, toCsv([LOG_HEAD, ...log.map(logRow)]), 'text/csv;charset=utf-8') }, 'Exportera logg (CSV)'),
      clearBtn),
    h('div', { class: 'scroll' }, h('table', { class: 'grid compact' },
      h('thead', null, h('tr', null, LOG_HEAD.map((x) => h('th', null, x)))),
      h('tbody', null, log.length ? log.map((e) => h('tr', null, logRow(e).map((v) => h('td', null, v ?? '')))) : h('tr', null, h('td', { colspan: LOG_HEAD.length, class: 'muted' }, 'Inga ändringar ännu.'))))));
}

// ---------- Export ----------
function exportButtons() {
  return h('span', { class: 'btngroup' },
    h('button', { type: 'button', onclick: exportXlsx }, 'Exportera Excel'),
    h('button', { type: 'button', onclick: () => download(`${fileBase()}_matris.csv`, toCsv(flatMatrix(S.workflows, principals(S.workflows, S.groups, S.users))), 'text/csv;charset=utf-8') }, 'CSV'));
}

function exportXlsx() {
  const rows = principals(S.workflows, S.groups, S.users);
  const statusNames = S.statuses.map((s) => s.name);
  const flows = [['Arbetsflöde', 'Beskrivning', 'Förvald ansvarig', 'Ärenden', ...statusNames, 'Kopplade grupper och användare'],
    ...S.workflows.map((wf) => {
      const t = S.topics.get(wf.id);
      const ok = t && t !== 'loading' && !t.error;
      return [wf.name, wf.description, wf.defaultAssignee ? pn(wf.defaultAssignee) : '', ok ? t.total : '', ...statusNames.map((s) => (ok ? t.byStatus[s] ?? 0 : '')), linkedPrincipals(wf).map(pn).join(', ')];
    })];
  const members = [['Grupp', 'Namn', 'E-post', 'Roll i projektet'],
    ...S.groups.flatMap((g) => g.memberIds.map((e) => { const u = S.users.get(e); return [g.name, u?.name ?? e, e, u?.level != null ? levelName(u.level) : '']; }))];
  const sheets = [
    { name: 'Behörigheter', rows: flatMatrix(S.workflows, rows) },
    { name: 'Arbetsflöden', rows: flows },
    { name: 'Medlemmar', rows: members },
    { name: 'Logg', rows: [LOG_HEAD, ...readLog(S.projectId, S.mode).map(logRow)] },
    { name: 'Info', rows: [['Fält', 'Värde'], ['Projekt', S.projectId], ['Exporterad', now()], ['Av', S.email], ['Läge', S.mode === 'demo' ? 'Demo (påhittade data)' : 'StreamBIM'],
      ['Verifierade behörighetsfält', PERM_KEYS.filter((p) => S.mapping.verified[p]).map((p) => permOf(p).label).join(', ') || 'inga'],
      ['Obs', 'Behörigheter = det som finns sparat i StreamBIM. Osparade utkast ingår inte.']] },
  ];
  const draft = changeRows();
  if (draft.length) sheets.splice(1, 0, { name: 'Utkast (osparat)', rows: [['Arbetsflöde', 'Behörighet', 'Grupp/användare', 'Ändring'], ...draft.map((r) => [r.workflowName, permOf(r.perm).label, pn(r.p), r.action])] });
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
    h('p', null, 'Diagnostiken ', h('strong', null, 'läser'), ' från StreamBIM (den skriver aldrig) och visar råa svar. Använd den i Test 1, Sweco för att bekräfta endpoints och vilka fält i ett arbetsflöde som håller behörigheterna.'),
    h('div', { class: 'toolbar' }, runBtn, p ? h('button', { type: 'button', onclick: () => download(`${fileBase()}_diagnostik.json`, JSON.stringify(p, null, 2), 'application/json') }, 'Ladda ner rapport') : null,
      p ? h('button', { type: 'button', onclick: () => navigator.clipboard?.writeText(JSON.stringify(p, null, 2)) }, 'Kopiera rapport') : null),
  ];
  if (p) {
    if (p.error) parts.push(h('p', { class: 'error' }, p.error));
    parts.push(h('p', { class: 'small' }, `Projekt ${p.projectId} · ${p.email} · bas: ${p.base ?? 'ingen fungerade'}`));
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
  S.draft = toggle(S.draft, wf, b.dataset.perm, b.dataset.p);
  renderAll();
});
for (const b of document.querySelectorAll('[data-tab]')) b.addEventListener('click', () => setTab(b.dataset.tab));
$('reviewBtn').addEventListener('click', openReview);
$('discardBtn').addEventListener('click', () => { S.draft = {}; renderAll(); });
$('reviewDlg').addEventListener('close', () => renderAll());
$('expandBtn').addEventListener('click', async () => {
  S.expanded = !S.expanded;
  try { await window.StreamBIM.API.setExpanded(S.expanded); } catch { /* StreamBIM stöder det inte här */ }
  $('expandBtn').textContent = S.expanded ? 'Liten panel' : 'Helskärm';
});
window.addEventListener('beforeunload', (e) => { if (changeCount(S.workflows, S.draft)) e.preventDefault(); });

boot();
