// API-lagret: allt widgeten vet om StreamBIM:s REST-API finns här och i config/api.json.
// Byt endpoints i config/api.json, eller byt transport (live/mock), utan att röra UI:t.
//
// createApi(transport, apiCfg, settings) →
//   init()                       → { projectId, email, base }
//   myLevel()                    → privilege-level för inloggad användare, eller null
//   loadWorkflows()              → { workflows, mapping }
//   loadGroups()                 → { groups, users: Map<email, user> }
//   loadStatuses()               → [{ id, name }]
//   countTopics(wfId, statusMap) → { total, byStatus, capped }
//   canWrite()                   → { ok, reason }
//   save(wfId, after)            → { workflow, verified, mismatch }
//   probe()                      → diagnostikrapport, bara läsning

import * as J from '../jsonapi.js';
import { PERM_KEYS } from '../model.js';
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

  async function loadWorkflows() {
    let resources = J.rows(listDoc);
    if (apiCfg.fetchEachWorkflow) {
      resources = await pool(resources, 4, async (r) => {
        try { return J.rows(await get(url('workflow', { id: r.id })))[0] ?? r; } catch { return r; }
      });
    }
    raw.clear();
    for (const r of resources) raw.set(String(r.id), r);
    // Mappningen bestäms på det arbetsflöde som har flest relationer, eftersom tomma listor saknar typ.
    const sample = [...resources].sort((a, b) =>
      Object.keys(b.relationships ?? {}).length - Object.keys(a.relationships ?? {}).length)[0];
    mapping = J.resolveMapping(sample, apiCfg.permissionFields);
    return { workflows: resources.map((r) => J.mapWorkflow(r, mapping)), mapping };
  }

  async function loadGroups() {
    const groups = J.rows(await get(url('groups'))).map(J.mapGroup);
    const users = new Map();
    await pool(groups, 4, async (g) => {
      try {
        const members = J.rows(await get(url('groupUsers', { groupIds: JSON.stringify([g.id]) }))).map(J.mapUser);
        g.memberIds = members.map((m) => m.email);
        for (const m of members) if (!users.has(m.email)) users.set(m.email, m);
      } catch (e) { g.memberError = errText(e); }
    });
    return { groups, users };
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

  function canWrite() {
    if (transport.mode === 'demo') return { ok: true, reason: 'Demoläge: ändringarna sparas bara i webbläsaren.' };
    const w = settings.write ?? {};
    if (!w.enabled) return { ok: false, reason: 'Att spara direkt till StreamBIM är inte påslaget ännu: det provas först i Test 1, Sweco. Exportera utkastet och gör ändringarna i StreamBIM under arbetsflödets inställningar.' };
    if (!(w.allowedProjectIds ?? []).includes(String(projectId))) return { ok: false, reason: 'Att spara direkt till StreamBIM är bara påslaget i godkända projekt, och det här är inte ett av dem. Exportera utkastet och gör ändringarna i StreamBIM under arbetsflödets inställningar.' };
    const unverified = PERM_KEYS.filter((p) => !mapping?.verified[p]);
    if (unverified.length) return { ok: false, reason: `Fälten för ${unverified.join(', ')} är inte verifierade. Fyll i permissionFields i config/api.json.` };
    return { ok: true, reason: '' };
  }

  async function save(wfId, after) {
    const allowed = canWrite();
    if (!allowed.ok) throw new Error(allowed.reason);
    const r = raw.get(String(wfId));
    if (!r) throw new Error(`Arbetsflöde ${wfId} är inte inläst.`);
    const before = J.mapWorkflow(r, mapping);
    const body = J.patchBody(r, before, after, mapping);
    await transport.request({ url: url('workflow', { id: wfId }), method: settings.write?.method ?? 'PATCH', body, contentType: settings.write?.contentType });
    // Läs tillbaka och jämför, så att en tyst ignorerad ändring inte loggas som sparad.
    const fresh = J.rows(await get(url('workflow', { id: wfId })))[0];
    if (fresh) raw.set(String(wfId), fresh);
    const workflow = J.mapWorkflow(fresh ?? r, mapping);
    const mismatch = PERM_KEYS.filter((p) => [...workflow.permissions[p]].sort().join() !== [...(after[p] ?? [])].sort().join());
    return { workflow, verified: !mismatch.length, mismatch };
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
    await step('Min roll (project-member)', f('member', { memberId: `${pid}-${mail}` }));
    await step('Ärendestatusar', f('topicStatuses'));
    return report;
  }

  return { init, myLevel, loadWorkflows, loadGroups, loadStatuses, countTopics, canWrite, save, probe, get mode() { return transport.mode; } };
}
