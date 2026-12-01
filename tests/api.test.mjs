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
assert.throws(() => patchBody(r, wf, { ...wf.permissions, comment: ['u:b@x.se'] }, mapping), /Hittar inget fält/, 'användare hamnar aldrig i ett gruppfält');
assert.throws(() => patchBody(r, wf, { ...wf.permissions, edit: ['g:1'] }, mapping), /okänt/);
assert.equal(totalOf({ meta: { total: 12 } }), 12);
assert.equal(totalOf({}), null);

// Adapter mot mock
const api = createApi(mockTransport({ latency: 0 }), apiCfg, settings);
const info = await api.init();
assert.equal(info.projectId, '5364');
assert.equal(await api.myLevel(), 20);
const { workflows, mapping: m2 } = await api.loadWorkflows();
assert.equal(workflows.length, 5);
assert.deepEqual(m2.fields.edit, ['editors-groups', 'editors-users']);
const avv = workflows.find((w) => w.name === 'Avvikelser');
assert.deepEqual(avv.permissions.edit, ['u:bim@example.com']);
const { groups, users } = await api.loadGroups();
assert.equal(groups.length, 7);
assert.equal(groups.find((g) => g.name === '@Project').memberIds.length, 9);
assert.equal(users.get('el1@example.com').name, 'Filip Elektriker');
const statuses = await api.loadStatuses();
const t = await api.countTopics(avv.id, new Map(statuses.map((s) => [s.id, s.name])));
assert.equal(t.total, 137);
assert.equal(Object.values(t.byStatus).reduce((a, b) => a + b, 0), 137);

// Demo: skrivning tillåten och verifieras genom att läsa tillbaka
assert.equal(api.canWrite().ok, true);
const saved = await api.save(avv.id, { ...avv.permissions, close: ['g:2'] });
assert.equal(saved.verified, true);
assert.deepEqual(saved.workflow.permissions.close, ['g:2']);

// Live: skrivspärrar (transporten låtsas vara live)
const live = { ...mockTransport({ latency: 0 }), mode: 'live' };
const liveApi = createApi(live, apiCfg, settings);
await liveApi.init(); await liveApi.loadWorkflows();
assert.match(liveApi.canWrite().reason, /avstängd/, 'avstängd som standard');
const on = { ...settings, write: { ...settings.write, enabled: true } };
const otherProject = createApi({ ...live, projectId: async () => '9999' }, apiCfg, on);
await otherProject.init().catch(() => {}); // mock har bara 5364: init misslyckas, men spärren ska ändå gälla
assert.match(otherProject.canWrite().reason, /allowedProjectIds/);
const testProject = createApi(live, apiCfg, on);
await testProject.init(); await testProject.loadWorkflows();
assert.match(testProject.canWrite().reason, /inte verifierade/, 'gissade fält räcker inte för att skriva');
await assert.rejects(testProject.save('9001', {}), /inte verifierade/);
const verifiedCfg = { ...apiCfg, permissionFields: Object.fromEntries(Object.entries(m2.fields)) };
const ready = createApi(live, verifiedCfg, on);
await ready.init(); await ready.loadWorkflows();
assert.equal(ready.canWrite().ok, true, 'testprojekt + påslaget + verifierade fält');

// Diagnostik läser bara
const report = await api.probe();
assert.ok(report.steps.every((s) => s.ok || s.name.includes('/project-')), JSON.stringify(report.steps.filter((s) => !s.ok)));
assert.ok(report.fields.some((f) => f.field === 'close-groups' && f.suggested === 'close'));
console.log('api: ok');
