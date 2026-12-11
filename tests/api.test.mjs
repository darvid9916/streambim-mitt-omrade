// Kör: node tests/api.test.mjs  – mapper och adapter mot mock-servern, inklusive skrivspärrarna.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { suggest, detectFields, resolveMapping, mapWorkflow, patchBody, totalOf } from '../js/jsonapi.js';
import { createApi } from '../js/api/streambim.js';
import { mockTransport } from '../js/api/mock.js';

const json = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const apiCfg = json('../config/api.json');
const settings = json('../config/settings.json');

// Namnregler
assert.equal(suggest('assignee-groups'), 'assignee');
assert.equal(suggest('can-set-assignee-and-deadline'), 'assign', '"sätta ansvarig och tidsfrist" är att tilldela');
assert.equal(suggest('can-be-set-as-assignee'), 'assignee');
assert.equal(suggest('assign-groups'), 'assign');
assert.equal(suggest('assigned-to-group'), null, 'förvald ansvarig är ingen behörighet');
assert.equal(suggest('close-groups'), 'close');
assert.equal(suggest('editors'), 'edit');
assert.equal(suggest('general-access-groups'), 'general');
assert.equal(suggest('priority'), null);
// Fälten som StreamBIM faktiskt har (Diagnostik i Test 1)
assert.equal(suggest('general-access'), 'general');
assert.equal(suggest('can-edit-assigned-to-and-due-date'), 'assign');
assert.equal(suggest('can-be-assigned'), 'assignee');
assert.equal(suggest('can-comment'), 'comment');
assert.equal(suggest('can-close'), 'close');
assert.equal(suggest('can-set-priority'), 'priority');
assert.equal(suggest('can-set-cost'), 'cost');
for (const f of ['attachments', 'labels', 'topic-classifications', 'creation-author']) assert.equal(suggest(f), null, f);

// Riktigt format: ett fält med både grupper och användare, och en användare två gånger i editors
const real = {
  type: 'workflows', id: '1057', attributes: { name: '', title: '' },
  relationships: {
    'general-access': { data: [] }, 'can-close': { data: [{ type: 'groups', id: '8' }] },
    editors: { data: [{ type: 'users', id: 'a@x.se' }, { type: 'users', id: 'a@x.se' }] },
  },
};
const realMap = resolveMapping(real, apiCfg.permissionFields);
assert.ok(Object.values(realMap.verified).every(Boolean), 'alla fält är ifyllda i config/api.json');
const realWf = mapWorkflow(real, realMap);
assert.equal(realWf.name, 'Namnlöst arbetsflöde (1057)');
assert.deepEqual(realWf.permissions.edit, ['u:a@x.se'], 'dubbletter räknas en gång');
const realBody = patchBody(real, realWf, { ...realWf.permissions, edit: ['u:a@x.se', 'u:c@x.se'], general: ['g:8'] }, realMap);
assert.deepEqual(realBody.data.relationships.editors.data, [{ type: 'users', id: 'a@x.se' }, { type: 'users', id: 'c@x.se' }]);
assert.deepEqual(realBody.data.relationships['general-access'].data, [{ type: 'groups', id: '8' }]);
assert.deepEqual(Object.keys(realBody.data.relationships).sort(), ['editors', 'general-access']);
// Grupper får bara gruppbehörigheter och personer bara Redigera flödet
assert.throws(() => patchBody(real, realWf, { ...realWf.permissions, edit: ['g:8', 'u:a@x.se'] }, realMap), /bara till personer/);
assert.throws(() => patchBody(real, realWf, { ...realWf.permissions, general: ['u:b@x.se'] }, realMap), /bara till grupper/);
// En äldre felaktig post får finnas kvar och kan tas bort
const legacy = { ...real, relationships: { ...real.relationships, 'can-close': { data: [{ type: 'groups', id: '8' }, { type: 'users', id: 'old@x.se' }] } } };
const legacyWf = mapWorkflow(legacy, realMap);
assert.deepEqual(patchBody(legacy, legacyWf, { ...legacyWf.permissions, close: ['g:8'] }, realMap).data.relationships['can-close'].data, [{ type: 'groups', id: '8' }]);
assert.doesNotThrow(() => patchBody(legacy, legacyWf, { ...legacyWf.permissions, close: ['g:8', 'g:9', 'u:old@x.se'] }, realMap));

// Mappning och PATCH-kropp
const r = {
  type: 'workflows', id: '7', attributes: { name: 'X' },
  relationships: {
    'assigned-to-group': { data: { type: 'groups', id: '1' } },
    'close-groups': { data: [{ type: 'groups', id: '1' }] },
    'close-users': { data: [{ type: 'users', id: 'a@x.se' }] },
    'comment-groups': { data: [] },
    priority: { data: { type: 'topic-priorities', id: '2' } },
  },
};
assert.deepEqual(detectFields(r).map((f) => f.field), ['close-groups', 'close-users', 'comment-groups']);
const mapping = resolveMapping(r, {});
assert.deepEqual(mapping.fields.close, ['close-groups', 'close-users']);
assert.equal(mapping.verified.close, false);
assert.equal(resolveMapping(r, { close: ['close-groups'] }).verified.close, true);
const wf = mapWorkflow(r, mapping);
assert.deepEqual(wf.permissions.close, ['g:1', 'u:a@x.se']);
assert.equal(wf.defaultAssignee, 'g:1');
const body = patchBody(r, wf, { ...wf.permissions, close: ['g:1', 'g:3'], comment: ['g:4'] }, mapping);
assert.deepEqual(body.data.relationships['close-groups'].data, [{ type: 'groups', id: '1' }, { type: 'groups', id: '3' }]);
assert.deepEqual(body.data.relationships['close-users'].data, []);
assert.deepEqual(body.data.relationships['comment-groups'].data, [{ type: 'groups', id: '4' }], 'tomt fält: typen tas från namnet');
assert.ok(!('priority' in body.data.relationships), 'bara ändrade relationer skickas');
assert.throws(() => patchBody(r, wf, { ...wf.permissions, comment: ['u:b@x.se'] }, mapping), /bara till grupper/, 'användare hamnar aldrig i ett gruppfält');
assert.throws(() => patchBody(r, wf, { ...wf.permissions, edit: ['u:z@x.se'] }, mapping), /okänt/);
assert.equal(totalOf({ meta: { total: 12 } }), 12);
assert.equal(totalOf({}), null);

// Adapter mot mock
const api = createApi(mockTransport({ latency: 0 }), apiCfg, settings);
const info = await api.init();
assert.equal(info.projectId, '5364');
assert.equal(await api.myLevel(), 20);
const { workflows, mapping: m2, checklistError } = await api.loadWorkflows();
assert.equal(checklistError, null);
assert.equal(workflows.filter((w) => w.kind === 'workflow').length, 5);
// Checklistor: behörigheterna ligger i checklistans arbetsflöde (workflow-type checklist)
const cls = workflows.filter((w) => w.kind === 'checklist');
assert.equal(cls.length, 3);
const belys = cls.find((w) => w.listName === 'Egenkontroll belysning');
assert.equal(belys.id, '9101');
assert.equal(belys.checklistId, '71');
assert.equal(belys.name, 'Checklista: Egenkontroll belysning');
assert.deepEqual(belys.permissions.general, ['g:4', 'g:5']);
assert.deepEqual(belys.permissions.assignee, ['g:5']);
assert.deepEqual(belys.permissions.edit, ['u:bim@example.com', 'u:el1@example.com']);
assert.deepEqual(belys.editorIds, ['bim@example.com', 'el1@example.com']);
assert.deepEqual(m2.fields.edit, ['editors']);
const avv = workflows.find((w) => w.name === 'Avvikelser');
assert.deepEqual(avv.permissions.edit, ['u:bim@example.com']);
const { groups, users, memberSource } = await api.loadGroups();
assert.equal(memberSource, 'group-members');
assert.equal(groups.length, 9);
assert.equal(groups.find((g) => g.name === '@Project').memberIds.length, 10);
assert.equal(users.get('el1@example.com').name, 'Filip Elektriker');
assert.equal(users.size, 10, 'alla användare i projektet, även de som bara är med i @Project');
assert.equal(groups.find((g) => g.name === '@Project').readOnly, true);
for (const w of workflows) {
  for (const [p, list] of Object.entries(w.permissions)) for (const k of list) assert.equal(k[0], p === 'edit' ? 'u' : 'g', `${w.name} ${p} ${k}`);
}

// Gruppmedlemmar: POST/DELETE ger fel (201/204 → DataCloneError) men gäller ändå, så resultatet läses tillbaka
const el = groups.find((g) => g.name === '@EL-Elbolaget');
assert.deepEqual(el.adminIds, ['el1@example.com']);
const added = await api.setMember(el, 'konsult@example.com', true);
assert.equal(added.verified, true);
assert.match(added.note, /omläsning/);
assert.ok(el.memberIds.includes('konsult@example.com') && el.memberships['konsult@example.com']);
const removed = await api.setMember(el, 'konsult@example.com', false);
assert.equal(removed.verified, true);
assert.ok(!el.memberIds.includes('konsult@example.com'));
await assert.rejects(api.setMember(el, 'el1@example.com', false), /sista gruppadminen/);
await assert.rejects(api.setMember(groups.find((g) => g.name === '@Project'), 'konsult@example.com', false), /skrivskyddad/);
assert.equal((await api.setMember(el, 'el2@example.com', true)).note, 'redan medlem');

// Ny grupp: skapas, hittas genom omläsning (StreamBIM svarar 201) och den som skapar blir gruppadmin
{
  const noAccess = createApi(mockTransport({ latency: 0, accessGroups: false }), apiCfg, settings);
  await noAccess.init();
  const before = (await noAccess.loadGroups()).groups;
  assert.equal(before.length, 7, 'utan åtkomstgrupper');
  const { group, note } = await noAccess.createGroup({ name: 'Arbetsflöde Admin – se', description: 'test' });
  assert.equal(group.name, '@Arbetsflöde_Admin-se', 'mellanslag blir understreck, mocken sätter @ först');
  assert.deepEqual(group.adminIds, ['admin@example.com']);
  assert.equal(note, 'kontrollerad genom omläsning');
  assert.equal((await noAccess.loadGroups()).groups.length, 8);
  await assert.rejects(noAccess.createGroup({ name: 'arbetsflöde_admin - se' }), /finns redan/);
  await assert.rejects(noAccess.createGroup({ name: '  ' }), /Ange ett namn/);
  const raw = mockTransport({ latency: 0 });
  await assert.rejects(raw.request({ url: '/project-5364/api/v1/v2/groups', method: 'POST', body: { data: { attributes: { name: 'Med mellanslag' } } } }), /groupNameIllegal/, 'som StreamBIM: mellanslag avvisas');
  const { accessFor } = await import('../js/model.js');
  const acc = accessFor({ level: 10, email: 'admin@example.com', groups: (await noAccess.loadGroups()).groups }, settings.access);
  assert.equal(acc.via, 'view', 'den nya gruppen räknas som åtkomstgrupp');
}
const statuses = await api.loadStatuses();
const t = await api.countTopics(avv.id, new Map(statuses.map((s) => [s.id, s.name])));
assert.equal(t.total, 137);
assert.equal(Object.values(t.byStatus).reduce((a, b) => a + b, 0), 137);

// Demo: skrivning tillåten och verifieras genom att läsa tillbaka. Kroppen är hela arbetsflödet, som StreamBIM:s app skickar.
assert.equal(api.canWrite().ok, true);
const mt = mockTransport({ latency: 0 });
const mapi = createApi(mt, apiCfg, settings);
await mapi.init();
const { workflows: mw } = await mapi.loadWorkflows();
const mavv = mw.find((w) => w.name === 'Avvikelser');
// Checklistans åtkomst sparas med samma PATCH av checklistans arbetsflöde
const mbel = mw.find((w) => w.checklistId === '71');
const clSaved = await mapi.save(mbel.id, { ...mbel.permissions, assignee: ['g:4', 'g:5'], edit: ['u:bim@example.com'] });
assert.equal(clSaved.verified, true);
assert.deepEqual(clSaved.workflow.permissions.assignee, ['g:4', 'g:5']);
assert.deepEqual(mt.lastPatch().data.relationships.editors.data, [{ type: 'users', id: 'bim@example.com' }]);
assert.equal(mt.lastPatch().data.id, '9101');
const saved = await mapi.save(mavv.id, { ...mavv.permissions, close: ['g:2'] });
assert.equal(saved.verified, true);
assert.deepEqual(saved.workflow.permissions.close, ['g:2']);
const sent = mt.lastPatch();
assert.equal(sent.data.attributes.name, 'Avvikelser');
assert.deepEqual(Object.keys(sent.data.attributes).sort(), ['description', 'name', 'title']);
assert.ok(!('for-creation' in sent.data.attributes) && !('workflow-type' in sent.data.attributes), 'readOnly-fält skickas inte');
assert.ok(['general-access', 'can-comment', 'editors', 'assigned-to-group', 'labels', 'priority'].every((k) => k in sent.data.relationships), Object.keys(sent.data.relationships).join());
assert.deepEqual(sent.data.relationships['can-close'].data, [{ type: 'groups', id: '2' }]);
assert.ok(!('project' in sent.data.relationships));
// Bara utkastets ändringar läggs på en färsk läsning: någon annans ändring under tiden skrivs inte över
const egk = mw.find((w) => w.name === 'Egenkontroll EL');
const db0 = await mt.request({ url: '/project-5364/api/v1/v2/workflows/9002' });
db0.data.relationships['can-comment'].data.push({ type: 'groups', id: '7' });
await mt.request({ url: '/project-5364/api/v1/v2/workflows/9002', method: 'PATCH', body: { data: { ...db0.data, attributes: { name: 'Egenkontroll EL' } } } });
const s2 = await mapi.save(egk.id, { ...egk.permissions, close: ['g:4', 'g:5'] });
assert.equal(s2.verified, true);
assert.ok(s2.workflow.permissions.comment.includes('g:7'), 'samtidig ändring finns kvar');
assert.deepEqual(s2.workflow.permissions.close, ['g:4', 'g:5']);
// En kropp med bara relationer (det gamla sättet) avvisas av demoservern, och felet säger var svaret finns
const partialApi = createApi(mt, apiCfg, { ...settings, write: { ...settings.write, workflowBody: 'partial' } });
await partialApi.init(); await partialApi.loadWorkflows();
await assert.rejects(partialApi.save('9004', { ...mw.find((w) => w.id === '9004').permissions, close: [] }), /konsol \(F12\)/);

// Live: skrivspärrar (transporten låtsas vara live)
const live = { ...mockTransport({ latency: 0 }), mode: 'live' };
const off = { ...settings, write: { ...settings.write, enabled: false } };
const liveApi = createApi(live, apiCfg, off);
await liveApi.init(); await liveApi.loadWorkflows();
assert.match(liveApi.canWrite().reason, /inte påslaget/, 'avstängd som standard');
assert.match(liveApi.canWrite('members').reason, /inte påslaget/, 'gruppmedlemmar: avstängd som standard');
const { groups: liveGroups } = await liveApi.loadGroups();
await assert.rejects(liveApi.setMember(liveGroups.find((g) => g.id === '5'), 'konsult@example.com', true), /inte påslaget/);
await assert.rejects(liveApi.createGroup({ name: 'Ny' }), /inte påslaget/, 'nya grupper: samma spärr');
const on = { ...settings, write: { ...settings.write, enabled: true } };
const otherProject = createApi({ ...live, projectId: async () => '9999' }, apiCfg, on);
await otherProject.init().catch(() => {}); // mock har bara 5364: init misslyckas, men spärren ska ändå gälla
assert.match(otherProject.canWrite().reason, /godkända projekt/);
assert.match(otherProject.canWrite('members').reason, /godkända projekt/);
const unknownFields = { ...apiCfg, permissionFields: {} };
const testProject = createApi(live, unknownFields, on);
await testProject.init(); await testProject.loadWorkflows();
assert.match(testProject.canWrite().reason, /inte verifierade/, 'gissade fält räcker inte för att skriva');
await assert.rejects(testProject.save('9001', {}), /inte verifierade/);
const ready = createApi(live, apiCfg, on);
await ready.init(); await ready.loadWorkflows();
assert.equal(ready.canWrite().ok, true, 'testprojekt + påslaget + verifierade fält');

// Logg: när listan läses om syns ändringar som gjorts direkt i StreamBIM
const t2 = mockTransport({ latency: 0 });
const api2 = createApi(t2, apiCfg, settings);
await api2.init();
const first = await api2.loadWorkflows();
t2.simulateExternalChange();
const second = await api2.loadWorkflows({ refresh: true });
const { snapshotOf, diffSnapshots } = await import('../js/model.js');
const diff = diffSnapshots(snapshotOf(first.workflows), snapshotOf(second.workflows));
assert.equal(diff.length, 1);
assert.equal(diff[0].perm, 'comment');
// StreamBIM lägger till den inloggade sist bland redigerarna. Den posten får inte skickas tillbaka vid sparning.
const it = mockTransport({ latency: 0, injectSelf: true });
const iapi = createApi(it, apiCfg, settings);
await iapi.init();
const { workflows: iw } = await iapi.loadWorkflows();
const ib = iw.find((w) => w.checklistId === '71');
assert.ok(ib.permissions.edit.includes('u:admin@example.com'), 'visas som redigerare');
const r1 = await iapi.save(ib.id, { ...ib.permissions, general: ['g:1', 'g:4', 'g:5'] });
assert.equal(r1.verified, true, JSON.stringify(r1.mismatch));
assert.deepEqual(it.lastPatch().data.relationships.editors.data.map((d) => d.id), ['bim@example.com', 'el1@example.com'], 'den inloggade skickas inte med');
// Sparad redigerare som tar bort sig själv
await it.request({ url: '/project-5364/api/v1/v2/workflows/9102', method: 'PATCH', body: { data: { id: '9102', attributes: { name: '' }, relationships: { editors: { data: [{ type: 'users', id: 'admin@example.com' }, { type: 'users', id: 'platschef@example.com' }] } } } } });
const { workflows: iw2 } = await iapi.loadWorkflows({ refresh: true });
const sk = iw2.find((w) => w.id === '9102');
assert.deepEqual(sk.editorIds, ['admin@example.com', 'platschef@example.com', 'admin@example.com']);
const r2 = await iapi.save(sk.id, { ...sk.permissions, edit: ['u:platschef@example.com'] });
assert.equal(r2.verified, true, JSON.stringify(r2.mismatch));
assert.deepEqual(it.lastPatch().data.relationships.editors.data.map((d) => d.id), ['platschef@example.com']);
console.log('api: ok');
