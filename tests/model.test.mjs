// Kör: node tests/model.test.mjs
import assert from 'node:assert/strict';
import { toggle, changes, changeCount, has, isChanged, wfAfter, principals, userRights, flatMatrix, toCsv, canEdit, allowedFor, GROUP_PERM_KEYS, toggleMember, memberChanges, memberChangeCount, membersOf, adminProblem, groupLock, snapshotOf, diffSnapshots } from '../js/model.js';

const wf = { id: '1', name: 'Avvikelser', permissions: { general: ['g:1'], close: ['g:2', 'u:a@x.se'] } };
const wf2 = { id: '2', name: 'RFI', permissions: { comment: ['g:2'] } };

// toggle på och av igen ger tomt utkast
let d = toggle({}, wf, 'close', 'g:3');
assert.deepEqual(d, { 1: { close: ['g:2', 'g:3', 'u:a@x.se'] } });
assert.ok(has(wf, d, 'close', 'g:3') && isChanged(wf, d, 'close', 'g:3'));
assert.deepEqual(toggle(d, wf, 'close', 'g:3'), {}, 'tillbaka till original tar bort posten');

// ändringar med före/efter
d = toggle(toggle({}, wf, 'general', 'g:1'), wf2, 'comment', 'g:5');
const c = changes([wf, wf2], d);
assert.equal(c.length, 2);
assert.deepEqual(c[0], { workflowId: '1', workflowName: 'Avvikelser', perm: 'general', before: ['g:1'], after: [], added: [], removed: ['g:1'] });
assert.deepEqual(c[1].added, ['g:5']);
assert.equal(changeCount([wf, wf2], d), 2);
assert.deepEqual(wfAfter(wf, d).general, []);
assert.deepEqual(wfAfter(wf, d).close, ['g:2', 'u:a@x.se'], 'orörda behörigheter följer med');

// toggle med explicit läge är idempotent
assert.deepEqual(toggle({}, wf, 'general', 'g:1', true), {});

// rader: grupper först, sedan användare med direkt behörighet
const groups = [{ id: '2', name: '@B', memberIds: ['b@x.se'] }, { id: '1', name: '@A', memberIds: ['a@x.se', 'b@x.se'] }];
const users = new Map([['a@x.se', { email: 'a@x.se', name: 'Anna' }]]);
const rows = principals([wf, wf2], groups, users);
assert.deepEqual(rows.map((r) => r.key), ['g:1', 'g:2', 'u:a@x.se']);
assert.equal(rows[2].name, 'Anna');

// vad en användare får via grupper och direkt
const r = userRights('a@x.se', wf, groups);
assert.deepEqual(r.general, ['g:1']);
assert.deepEqual(r.close, ['u:a@x.se']);
assert.deepEqual(userRights('b@x.se', wf, groups).close, ['g:2']);

// export
const m = flatMatrix([wf], rows);
assert.equal(m[0][2], 'Arbetsflöde');
assert.deepEqual(m.slice(1).map((x) => x[0]), ['@A', '@B', 'Anna']);
assert.equal(toCsv([['a;b', 'c"d'], [1, null]]), '﻿"a;b";"c""d"\r\n1;\r\n');

// roller
assert.equal(canEdit(20), true);
assert.equal(canEdit(15), false);
assert.equal(canEdit(null), false);
// grupper får bara gruppbehörigheter, personer bara Redigera flödet
assert.deepEqual(GROUP_PERM_KEYS, ['general', 'assign', 'assignee', 'comment', 'close', 'priority', 'cost']);
assert.ok(allowedFor('close', 'g') && !allowedFor('close', 'u') && allowedFor('edit', 'u') && !allowedFor('edit', 'g'));
assert.throws(() => toggle({}, wf, 'edit', 'g:1'), /bara till enskilda personer/);
assert.throws(() => toggle({}, wf, 'general', 'u:b@x.se'), /bara till grupper/);
assert.deepEqual(toggle({}, wf, 'edit', 'u:b@x.se'), { 1: { edit: ['u:b@x.se'] } });
assert.deepEqual(toggle({}, wf, 'close', 'u:a@x.se'), { 1: { close: ['g:2'] } }, 'äldre felaktig post kan tas bort');

// gruppmedlemmar i utkastet
const g = { id: '5', name: '@EL', memberIds: ['b@x.se', 'a@x.se'], adminIds: ['a@x.se'] };
let md = toggleMember({}, g, 'c@x.se', true);
assert.deepEqual(membersOf(g, md), ['a@x.se', 'b@x.se', 'c@x.se']);
md = toggleMember(md, g, 'b@x.se', false);
assert.deepEqual(memberChanges([g], md), [{ groupId: '5', groupName: '@EL', added: ['c@x.se'], removed: ['b@x.se'] }]);
assert.equal(memberChangeCount([g], md), 2);
assert.deepEqual(toggleMember(toggleMember({}, g, 'c@x.se', true), g, 'c@x.se', false), {}, 'tillbaka till original');
assert.equal(adminProblem(g, md), '');
assert.match(adminProblem(g, toggleMember({}, g, 'a@x.se', false)), /minst en gruppadmin/);
assert.match(groupLock({ readOnly: true }), /skrivskyddad/);
assert.equal(groupLock({}), '');

// ögonblicksbilder → ändringar gjorda direkt i StreamBIM
const s1 = snapshotOf([{ ...wf, description: '', defaultAssignee: 'g:1', permissions: { ...wf.permissions, edit: ['u:a@x.se'] } }, { ...wf2, description: 'x' }]);
const s2 = snapshotOf([{ ...wf, name: 'Avvikelser 2', description: '', defaultAssignee: 'g:2', permissions: { general: ['g:1', 'g:3'], close: ['g:2'], edit: ['u:b@x.se'] } },
  { id: '3', name: 'Ny', description: '', permissions: {} }]);
assert.deepEqual(diffSnapshots(s1, s1), []);
const brief = diffSnapshots(s1, s2).map((d) => `${d.workflowName}|${d.field}|${d.principal ?? ''}|${d.action}`);
assert.deepEqual(brief, [
  'Avvikelser 2|Namn||Ändrat', 'Avvikelser 2|Förvald ansvarig||Ändrat',
  'Avvikelser 2|Allmän åtkomst|g:3|Lagt till', 'Avvikelser 2|Stänga|u:a@x.se|Tagit bort',
  'Avvikelser 2|Redigera flödet|u:b@x.se|Lagt till', 'Avvikelser 2|Redigera flödet|u:a@x.se|Tagit bort',
  'Ny|Arbetsflöde||Nytt arbetsflöde', 'RFI|Arbetsflöde||Borttaget arbetsflöde',
]);
// övriga inställningar: jämförs bara när båda bilderna har dem
const st = { title: '', dueDays: 5, cost: '', positionless: false, sendNotification: true, labels: ['1'], priority: '2', classification: null, topicClassifications: [], logo: null };
const t1 = snapshotOf([{ ...wf, settings: st }]);
const t2 = snapshotOf([{ ...wf, settings: { ...st, dueDays: 10, labels: ['1', '4'], positionless: true } }]);
assert.deepEqual(diffSnapshots(t1, t2).map((d) => `${d.field}|${JSON.stringify(d.before)}|${JSON.stringify(d.after)}`),
  ['Tidsfrist (dagar)|5|10', 'Utan position|false|true', 'Etiketter|["1"]|["1","4"]']);
assert.deepEqual(diffSnapshots(snapshotOf([wf]), t2), [], 'äldre bild utan inställningar ger inga falska ändringar');
// checklistornas namn på behörigheterna
const { permLabel } = await import('../js/model.js');
assert.equal(permLabel({ kind: 'checklist' }, 'general'), 'Kan se checklistans status');
assert.equal(permLabel({ kind: 'checklist' }, 'assignee'), 'Kan fylla i checklistan');
assert.equal(permLabel({ kind: 'checklist' }, 'edit'), 'Checklistans redaktörer');
assert.equal(permLabel({ kind: 'workflow' }, 'general'), 'Allmän åtkomst');
console.log('model: ok');

// Åtkomst till widgeten
{
  const { accessFor, isAccessGroup } = await import('../js/model.js');
  const cfg = { viewGroup: 'Arbetsflöde_Admin_se', editGroup: 'Arbetsflöde_Admin_redigera' };
  const groups = [
    { id: '8', name: 'arbetsflöde admin - se', memberIds: ['Läsa@example.com'] },
    { id: '9', name: 'Arbetsflöde  Admin – Redigera', memberIds: ['red@example.com'] },
    { id: '1', name: '@Project', memberIds: ['ingen@example.com', 'lasa@example.com'] },
  ];
  const a = (level, email) => accessFor({ level, email, groups }, cfg, 20);
  assert.deepEqual([a(20, 'x@example.com').view, a(20, 'x@example.com').edit, a(20, 'x@example.com').via], [true, true, 'role'], 'projektadmin alltid');
  assert.deepEqual([a(30, 'x@example.com').admin], [true]);
  assert.deepEqual([a(10, 'red@example.com').view, a(10, 'red@example.com').edit, a(10, 'red@example.com').admin], [true, true, false], 'redigera-gruppen');
  assert.deepEqual([a(10, 'läsa@example.com').view, a(10, 'läsa@example.com').edit], [true, false], 'se-gruppen, e-post utan hänsyn till versaler');
  assert.deepEqual([a(10, 'ingen@example.com').view, a(10, 'ingen@example.com').via], [false, null], 'andra grupper ger ingen åtkomst');
  assert.equal(a(null, 'ingen@example.com').view, false, 'okänd roll utan grupp: ingen åtkomst');
  assert.equal(accessFor({ level: 10, email: 'red@example.com', groups: [] }, cfg).view, false, 'grupperna saknas: bara projektadmin');
  assert.equal(accessFor({ level: 15, email: 'red@example.com', groups }, {}).view, false, 'ingen konfiguration: bara projektadmin');
  const ag = a(20, 'x').groups;
  assert.equal(ag.view.id, '8'); assert.equal(ag.edit.id, '9');
  assert.ok(isAccessGroup(groups[0], ag) && !isAccessGroup(groups[2], ag));
  // StreamBIM visar gruppnamn med @ först, och understreck i stället för mellanslag är vanligt
  const { normName, cleanGroupName } = await import('../js/model.js');
  for (const n of ['@Arbetsflöde Admin – se', '@Arbetsflöde_Admin_-_se', 'arbetsflöde admin-se', '@ArbetsflödeAdmin—se', '@ARBETSFLÖDE_ADMIN_SE']) assert.equal(normName(n), normName(cfg.viewGroup), n);
  assert.notEqual(normName('@Arbetsflöde_Admin_redigera'), normName(cfg.viewGroup));
  assert.equal(cleanGroupName('  Arbetsflöde Admin – se '), 'Arbetsflöde_Admin-se');
  assert.equal(cleanGroupName('@Ny  grupp'), 'Ny_grupp');
  assert.equal(cleanGroupName('Arbetsflöde_Admin_se'), 'Arbetsflöde_Admin_se');
}
console.log('model: åtkomst ok');
