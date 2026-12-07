// API-lagret: allt widgeten vet om StreamBIM:s REST-API finns här och i config/api.json.
// Byt endpoints i config/api.json, eller byt transport (live/mock), utan att röra UI:t.
//
// createApi(transport, apiCfg, settings) →
//   init()                       → { projectId, email, base }
//   myLevel()                    → privilege-level för inloggad användare, eller null
//   loadWorkflows({ refresh })   → { workflows, mapping }   refresh = läs listan på nytt
//   peekWorkflows()              → workflows, utan att ändra det inlästa läget (bevakningen)
//   loadGroups()                 → { groups, users: Map<användar-id, user>, memberSource }
//   loadMemberships()            → [{ id, groupId, userId, isAdmin }] eller null om resursen inte svarar
//   loadStatuses()               → [{ id, name }]
//   countTopics(wfId, statusMap) → { total, byStatus, capped }
//   canWrite(what)               → { ok, reason }   what = 'workflows' | 'members'
//   save(wfId, after)            → { workflow, verified, mismatch, callError }
//   setMember(group, userId, on) → { verified, note }  lägger till/tar bort en person i en grupp
//   probe()                      → diagnostikrapport, bara läsning

import * as J from '../jsonapi.js';
import { PERM_KEYS, groupLock, parsePkey } from '../model.js';
import { errText } from './transport.js';

export async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

export function createApi(transport, apiCfg, settings) {
  let projectId = null, email = null, base = null, listDoc = null, mapping = null;
  const raw = new Map(); // workflowId → JSON:API-resurs, behövs för att bygga PATCH

  const fill = (tpl, vars = {}, b = base) => tpl.replace(/\{(\w+)\}/g, (_, k) => {
    if (k === 'base') return b;
    const v = k === 'projectId' ? projectId : vars[k];
    return encodeURIComponent(v ?? '');
  });
  const url = (name, vars) => fill(apiCfg.endpoints[name], vars);
  const get = (u) => transport.request({ url: u, method: 'GET' });
  /** Alla sidor av en lista. */
  async function getAll(name, vars = {}) {
    const limit = apiCfg.pageSize ?? 500, out = [];
    for (let skip = 0; skip < 20000; skip += limit) {
      const page = J.rows(await get(url(name, { ...vars, limit, skip })));
      out.push(...page);
      if (page.length < limit) break;
    }
    return out;
  }

  async function init() {
    [projectId, email] = await Promise.all([transport.projectId(), transport.email()]);
    const tried = [];
    for (const b of apiCfg.basePaths) {
      const candidate = b.replace('{projectId}', encodeURIComponent(projectId));
      try {
        listDoc = await get(fill(apiCfg.endpoints.workflows, {}, candidate));
        base = candidate;
        break;
      } catch (e) { tried.push(`${candidate}: ${errText(e)}`); }
    }
    if (!base) throw new Error(`Kunde inte läsa arbetsflöden från StreamBIM.\n${tried.join('\n')}`);
    return { projectId, email, base };
  }

  async function myLevel() {
    try {
      const doc = await get(url('member', { memberId: `${projectId}-${email}` }));
      const lvl = J.attr(J.rows(doc)[0], 'privilege-level');
      return typeof lvl === 'number' ? lvl : null;
    } catch { return null; }
  }

  /**
   * Checklistornas arbetsflöden. Varje checklista har ett eget arbetsflöde med redaktörer och behörigheter.
   * store = true: spara råsvaren så att save() kan skriva dem (false i bevakningen medan ett utkast finns).
   */
  async function loadChecklistFlows({ store = true } = {}) {
    const lists = J.rows(await get(url('checklists'))).map(J.mapChecklist).filter((c) => c.workflowId);
    const out = await pool(lists, 4, async (c) => {
      let r = null;
      try { r = J.rows(await get(url('workflow', { id: c.workflowId })))[0] ?? null; } catch { r = null; }
      if (r && store) raw.set(String(r.id), r);
      const base = r ? J.mapWorkflow(r, mapping) : { id: c.workflowId, description: '', type: 'checklist', defaultAssignee: null, editorIds: [], permissions: Object.fromEntries(PERM_KEYS.map((p) => [p, []])), topics: null };
      return { ...base, id: c.workflowId, kind: 'checklist', checklistId: c.id, listName: c.name, name: `Checklista: ${c.name}`, partial: !r };
    });
    // Flera checklistor kan i teorin dela arbetsflöde: visa det bara en gång.
    const seen = new Set();
    return out.filter((w) => !seen.has(w.id) && seen.add(w.id));
  }
  async function withChecklists(workflows, opts) {
    try { return { workflows: [...workflows, ...await loadChecklistFlows(opts)], checklistError: null }; } catch (e) { return { workflows, checklistError: errText(e) }; }
  }

  async function loadWorkflows({ refresh = false } = {}) {
    if (refresh || !listDoc) listDoc = await get(url('workflows'));
    let resources = J.rows(listDoc).filter((r) => J.attr(r, 'workflow-type') !== 'checklist');
    if (apiCfg.fetchEachWorkflow) {
      resources = await pool(resources, 4, async (r) => {
        try { return J.rows(await get(url('workflow', { id: r.id })))[0] ?? { ...r, partial: true }; } catch { return { ...r, partial: true }; }
      });
    }
    raw.clear();
    for (const r of resources) raw.set(String(r.id), r);
    // Mappningen bestäms på det arbetsflöde som har flest relationer, eftersom tomma listor saknar typ.
    const sample = [...resources].sort((a, b) =>
      Object.keys(b.relationships ?? {}).length - Object.keys(a.relationships ?? {}).length)[0];
    mapping = J.resolveMapping(sample, apiCfg.permissionFields);
    // partial = bara listsvaret lästes. Då jämförs flödet inte mot ögonblicksbilden (loggen), för att undvika falska ändringar.
    const flows = resources.map((r) => ({ ...J.mapWorkflow(r, mapping), partial: !!r.partial }));
    const { workflows, checklistError } = await withChecklists(flows, { store: true });
    return { workflows, mapping, checklistError };
  }

  /** Läser alla arbetsflöden utan att röra det inlästa läget (används av bevakningen medan ett utkast finns). */
  async function peekWorkflows() {
    let resources = J.rows(await get(url('workflows'))).filter((r) => J.attr(r, 'workflow-type') !== 'checklist');
    if (apiCfg.fetchEachWorkflow) {
      resources = await pool(resources, 4, async (r) => {
        try { return J.rows(await get(url('workflow', { id: r.id })))[0] ?? { ...r, partial: true }; } catch { return { ...r, partial: true }; }
      });
    }
    const { workflows } = await withChecklists(resources.map((r) => ({ ...J.mapWorkflow(r, mapping), partial: !!r.partial })), { store: false });
    return workflows;
  }

  async function loadMemberships() {
    try { return (await getAll('groupMembers')).map(J.mapGroupMember).filter((m) => m.groupId && m.userId); } catch { return null; }
  }

  function applyMemberships(groups, memberships) {
    const byId = new Map(groups.map((g) => [g.id, g]));
    for (const g of groups) { g.memberIds = []; g.adminIds = []; g.memberships = {}; }
    for (const m of memberships) {
      const g = byId.get(m.groupId);
      if (!g) continue;
      if (!g.memberIds.includes(m.userId)) g.memberIds.push(m.userId);
      if (m.isAdmin && !g.adminIds.includes(m.userId)) g.adminIds.push(m.userId);
      g.memberships[m.userId] = m.id;
    }
  }

  async function loadGroups() {
    const groups = J.rows(await get(url('groups'))).map(J.mapGroup);
    const users = new Map();
    // Som StreamBIM:s egen app: alla användare och alla gruppmedlemskap. Annars, som tidigare, användare per grupp.
    const [allUsers, memberships] = await Promise.all([getAll('users').catch(() => null), loadMemberships()]);
    for (const u of (allUsers ?? []).map(J.mapUser)) users.set(u.id, u);
    if (memberships && allUsers) {
      applyMemberships(groups, memberships);
      return { groups, users, memberSource: 'group-members' };
    }
    await pool(groups, 4, async (g) => {
      try {
        const members = J.rows(await get(url('groupUsers', { groupIds: JSON.stringify([g.id]) }))).map(J.mapUser);
        g.memberIds = members.map((m) => m.id);
        for (const m of members) if (!users.has(m.id)) users.set(m.id, m);
      } catch (e) { g.memberError = errText(e); }
    });
    if (memberships) { applyMemberships(groups, memberships); return { groups, users, memberSource: 'group-members' }; }
    return { groups, users, memberSource: 'users' };
  }

  /** Namn på etiketter och prioriteter (för loggen). Tål att resurserna inte svarar. */
  async function loadNames() {
    const names = async (ep) => {
      try { return new Map(J.rows(await get(url(ep))).map((r) => [String(r.id), String(J.attr(r, 'name', 'title', 'label') ?? r.id)])); } catch { return new Map(); }
    };
    const [labels, priorities] = await Promise.all([names('topicLabels'), names('topicPriorities')]);
    return { labels, priorities };
  }

  async function loadStatuses() {
    try { return J.rows(await get(url('topicStatuses'))).map(J.mapStatus); } catch { return []; }
  }

  async function countTopics(wfId, statusName = new Map()) {
    const { pageSize, maxPerWorkflow } = apiCfg.topics;
    const byStatus = {};
    let total = 0, skip = 0;
    for (;;) {
      const doc = await get(url('topics', { id: wfId, limit: pageSize, skip }));
      const page = J.rows(doc);
      // Kontroll: om filtret ignoreras får alla flöden samma ärenden. Räkna bara de som verkligen hör till flödet.
      const mine = page.filter((t) => {
        const w = t.relationships?.workflow?.data;
        return !w || String(w.id) === String(wfId);
      });
      for (const t of mine) {
        const s = t.relationships?.status?.data?.id;
        const name = s ? statusName.get(String(s)) ?? `Status ${s}` : 'Utan status';
        byStatus[name] = (byStatus[name] ?? 0) + 1;
      }
      total += mine.length;
      const reported = J.totalOf(doc);
      if (reported != null && skip === 0 && reported <= pageSize) return { total: reported, byStatus, capped: false };
      skip += pageSize;
      if (page.length < pageSize) return { total, byStatus, capped: false };
      if (skip >= maxPerWorkflow) return { total, byStatus, capped: true };
    }
  }

  function canWrite(what = 'workflows') {
    if (transport.mode === 'demo') return { ok: true, reason: 'Demoläge: ändringarna sparas bara i webbläsaren.' };
    const w = settings.write ?? {};
    if (!w.enabled) return { ok: false, reason: 'Att spara direkt till StreamBIM är inte påslaget ännu: det provas först i Test 1, Sweco. Exportera utkastet och gör ändringarna i StreamBIM under arbetsflödets inställningar.' };
    if (!(w.allowedProjectIds ?? []).includes(String(projectId))) return { ok: false, reason: 'Att spara direkt till StreamBIM är bara påslaget i godkända projekt, och det här är inte ett av dem. Exportera utkastet och gör ändringarna i StreamBIM under arbetsflödets inställningar.' };
    if (what === 'members') return { ok: true, reason: '' };
    const unverified = PERM_KEYS.filter((p) => !mapping?.verified[p]);
    if (unverified.length) return { ok: false, reason: `Fälten för ${unverified.join(', ')} är inte verifierade. Fyll i permissionFields i config/api.json.` };
    return { ok: true, reason: '' };
  }

  // StreamBIM lägger alltid till den inloggade sist bland redigerarna i svaret, även när personen inte är sparad
  // som redigerare (Test 1, 2026-12-07). Den posten får aldrig skickas tillbaka, annars blir man redigerare på
  // riktigt bara av att spara något annat. transport.selfAppended styr det (live: ja, demo: nej).
  const appendsSelf = () => transport.selfAppended ?? transport.mode === 'live';
  const editField = () => mapping?.fields?.edit?.[0] ?? 'editors';
  /** De redigerare som verkligen är sparade i resursen (utan den inloggade som StreamBIM lagt till sist). */
  function storedEditors(res) {
    const d = res?.relationships?.[editField()]?.data;
    let ids = Array.isArray(d) ? d.map((x) => String(x.id)) : [];
    const me = String(email ?? '').toLowerCase();
    if (appendsSelf() && me && ids.length && ids[ids.length - 1].toLowerCase() === me) ids = ids.slice(0, -1);
    return [...new Set(ids)].map((id) => `u:${id}`).sort();
  }
  /** Behörigheterna som de är sparade (edit = storedEditors). */
  const storedPerms = (res) => ({ ...J.mapWorkflow(res, mapping).permissions, edit: storedEditors(res) });

  async function save(wfId, after) {
    const allowed = canWrite();
    if (!allowed.ok) throw new Error(allowed.reason);
    const loaded = raw.get(String(wfId));
    if (!loaded) throw new Error(`Arbetsflöde ${wfId} är inte inläst.`);
    // Läs flödet på nytt precis före sparningen och lägg bara på utkastets ändringar (tillagda/borttagna),
    // så att ändringar som någon annan gjort sedan sidan lästes in inte skrivs över.
    const r = J.rows(await get(url('workflow', { id: wfId })))[0] ?? loaded;
    const orig = J.mapWorkflow(loaded, mapping), before = storedPerms(r);
    const desired = {};
    for (const p of PERM_KEYS) {
      const want = after[p] ?? [], had = orig.permissions[p] ?? [];
      const add = want.filter((k) => !had.includes(k)), del = had.filter((k) => !want.includes(k));
      desired[p] = [...new Set([...before[p].filter((k) => !del.includes(k)), ...add])].sort();
    }
    const partial = J.patchBody(r, { permissions: before }, desired, mapping);
    const changed = { ...partial.data.relationships };
    // Skicka alltid de sparade redigerarna, aldrig den inloggade som StreamBIM bara lagt till i svaret.
    if (appendsSelf() && !changed[editField()]) changed[editField()] = { data: before.edit.map((k) => ({ type: 'users', id: parsePkey(k).id })) };
    // Som StreamBIM:s egen app (model.save()): hela arbetsflödet med alla skrivbara fält. 'partial' = bara ändrade relationer.
    const body = settings.write?.workflowBody === 'partial' ? { data: { ...partial.data, relationships: changed } } : J.fullWorkflowBody(r, changed);
    // makeApiRequest släpper bara igenom HTTP 200. Ett fel här kan alltså ändå betyda att ändringen gick igenom.
    let callError = null;
    try {
      await transport.request({ url: url('workflow', { id: wfId }), method: settings.write?.method ?? 'PATCH', body, contentType: settings.write?.contentType });
    } catch (e) { callError = errText(e); }
    // Läs tillbaka och jämför, så att en tyst ignorerad ändring inte loggas som sparad.
    const fresh = J.rows(await get(url('workflow', { id: wfId })))[0];
    if (fresh) raw.set(String(wfId), fresh);
    const workflow = J.mapWorkflow(fresh ?? r, mapping);
    const now = storedPerms(fresh ?? r);
    const mismatch = PERM_KEYS.filter((p) => [...now[p]].sort().join() !== desired[p].join());
    const wanted = PERM_KEYS.filter((p) => [...before[p]].sort().join() !== desired[p].join());
    if (callError && wanted.every((p) => mismatch.includes(p))) {
      throw new Error(`StreamBIM tog inte emot ändringen (svaret var inte 200: ${callError}). Svarets status och text står i webbläsarens konsol (F12) i StreamBIM-fliken, som en varning med XMLHttpRequest.`);
    }
    return { workflow, verified: !mismatch.length, mismatch, callError };
  }

  /**
   * Lägger till (on = true) eller tar bort en person i en grupp. StreamBIM svarar 201/204, som makeApiRequest
   * inte släpper igenom, så ett fel från anropet betyder inte att det misslyckades: läs alltid tillbaka.
   * Uppdaterar group.memberIds/adminIds/memberships med det StreamBIM visar efteråt.
   */
  async function setMember(group, userId, on) {
    const allowed = canWrite('members');
    if (!allowed.ok) throw new Error(allowed.reason);
    const lock = groupLock(group);
    if (lock) throw new Error(lock);
    if (!on && (group.adminIds ?? []).includes(userId) && group.adminIds.length <= 1) throw new Error('Den sista gruppadminen kan inte tas bort.');
    let callError = null;
    if (on) {
      if (group.memberIds.includes(userId)) return { verified: true, note: 'redan medlem' };
      try { await transport.request({ url: url('groupMemberCreate'), method: 'POST', body: J.memberBody(group.id, userId), contentType: settings.write?.contentType }); } catch (e) { callError = errText(e); }
    } else {
      const mid = group.memberships?.[userId];
      if (!mid) throw new Error('Hittar inte medlemskapet. Läs om sidan och försök igen.');
      try { await transport.request({ url: url('groupMember', { id: mid }), method: 'DELETE' }); } catch (e) { callError = errText(e); }
    }
    const memberships = await loadMemberships();
    if (!memberships) throw new Error(`Kunde inte läsa tillbaka gruppens medlemmar${callError ? ` (anropet gav: ${callError})` : ''}.`);
    applyMemberships([group], memberships.filter((m) => m.groupId === group.id));
    const verified = group.memberIds.includes(userId) === on;
    return { verified, note: verified ? (callError ? 'kontrollerad genom omläsning' : '') : (callError ?? 'StreamBIM visar ingen ändring') };
  }

  /** Läser (aldrig skriver) det widgeten behöver och visar råa svar, för att verifiera endpoints och fältnamn. */
  async function probe() {
    const steps = [];
    const step = async (name, u) => {
      const t = performance.now();
      try {
        const doc = await get(u);
        steps.push({ name, url: u, ok: true, ms: Math.round(performance.now() - t), count: J.rows(doc).length, total: J.totalOf(doc), sample: J.rows(doc)[0] ?? doc });
        return doc;
      } catch (e) {
        steps.push({ name, url: u, ok: false, ms: Math.round(performance.now() - t), error: errText(e) });
        return null;
      }
    };
    const pid = projectId ?? await transport.projectId();
    const mail = email ?? await transport.email();
    let b = base;
    for (const p of apiCfg.basePaths) {
      const candidate = p.replace('{projectId}', encodeURIComponent(pid));
      const doc = await step(`Arbetsflöden via ${p}`, fill(apiCfg.endpoints.workflows, {}, candidate));
      if (doc && !b) b = candidate;
    }
    const report = { projectId: pid, email: mail, base: b, steps, fields: [] };
    if (!b) return report;
    const f = (name, vars) => fill(apiCfg.endpoints[name], vars, b);
    const list = J.rows(await get(f('workflows')).catch(() => null));
    // Översikt utan id:n och e-post: hur många och vilka typer varje behörighetsfält håller, per arbetsflöde.
    const filled = (r) => Object.values(r.relationships ?? {}).reduce((n, v) => n + (Array.isArray(v?.data) ? v.data.length : 0), 0);
    report.workflows = list.map((r) => ({
      id: String(r.id), name: J.attr(r, 'name') ?? '', title: J.attr(r, 'title') ?? '', forCreation: r.attributes?.['for-creation'] ?? null,
      fields: Object.fromEntries(Object.entries(r.relationships ?? {}).filter(([, v]) => Array.isArray(v?.data) && v.data.length)
        .map(([k, v]) => [k, { count: v.data.length, types: [...new Set(v.data.map((d) => d.type))] }])),
    }));
    const richest = [...list].sort((a, b) => filled(b) - filled(a))[0];
    if (richest) {
      const one = await step('Arbetsflödet med flest ifyllda behörigheter (alla fält)', f('workflow', { id: richest.id }));
      report.fields = J.detectFields(J.rows(one)[0] ?? richest);
      await step('Ärenden i det arbetsflödet', f('topics', { id: richest.id, limit: 5, skip: 0 }));
    }
    await step('Ärenden utan filter (meta)', `${b}/topics?page[limit]=1&page[skip]=0`);
    const groups = await step('Grupper', f('groups'));
    const members = (g) => (Array.isArray(g.relationships?.['group-members']?.data) ? g.relationships['group-members'].data.length : 0);
    const g0 = [...J.rows(groups)].sort((x, y) => members(y) - members(x))[0];
    if (g0) await step(`Användare i grupp ${J.attr(g0, 'name') ?? g0.id}`, f('groupUsers', { groupIds: JSON.stringify([String(g0.id)]) }));
    await step('Alla användare (users)', f('users', { limit: 5, skip: 0 }));
    await step('Gruppmedlemskap (group-members)', f('groupMembers', { limit: 5, skip: 0 }));
    await step('Min roll (project-member)', f('member', { memberId: `${pid}-${mail}` }));
    await step('Ärendestatusar', f('topicStatuses'));
    // Finns historik för arbetsflöden? Adresserna är gissningar; de flesta förväntas svara med fel.
    for (const tpl of apiCfg.historyProbe ?? []) await step(`Historik? ${tpl.replace('{base}', '')}`, fill(tpl, { id: richest?.id ?? '' }, b));
    return report;
  }

  return { init, myLevel, loadWorkflows, peekWorkflows, loadNames, loadGroups, loadMemberships, loadStatuses, countTopics, canWrite, save, setMember, probe, get mode() { return transport.mode; } };
}
