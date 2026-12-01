// Kör: node tests/model.test.mjs
import assert from 'node:assert/strict';
import { toggle, changes, changeCount, has, isChanged, wfAfter, principals, userRights, flatMatrix, toCsv, canEdit } from '../js/model.js';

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
console.log('model: ok');
