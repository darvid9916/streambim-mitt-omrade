// Översätter StreamBIM:s JSON:API-svar till widgetens datamodell (model.js) och tillbaka. Rena funktioner.
//
// VIKTIGT: StreamBIM dokumenterar inte vilka fält i ett arbetsflöde som håller behörigheterna. Därför:
// - config/api.json → permissionFields anger fälten när de är verifierade;
// - tom lista betyder "okänt": då föreslår suggest() ett fält utifrån namnet, och widgeten märker det som overifierat;
// - fälten verifierades i Test 1, Sweco (2026-12-01) och står i config/api.json.

import { PERM_KEYS, pkey, parsePkey, allowedFor } from './model.js';

export const rows = (doc) => (Array.isArray(doc?.data) ? doc.data : doc?.data ? [doc.data] : []);
export const attr = (r, ...names) => {
  for (const n of names) if (r?.attributes?.[n] != null && r.attributes[n] !== '') return r.attributes[n];
  return undefined;
};
const relData = (r, name) => r?.relationships?.[name]?.data;

export function mapGroup(r) {
  return {
    id: String(r.id), name: String(attr(r, 'name', 'title') ?? `Grupp ${r.id}`), memberIds: [], adminIds: [], memberships: {},
    readOnly: r?.attributes?.['is-read-only'] === true, imported: r?.attributes?.['is-imported'] === true,
  };
}

// Användarens id i StreamBIM är det som står i relationerna (editors, group-members). Det är normalt e-postadressen.
export function mapUser(r) {
  const id = String(r.id);
  const email = String(attr(r, 'email', 'username') ?? id);
  const name = attr(r, 'full-name', 'name') ?? [attr(r, 'first-name', 'given-name'), attr(r, 'last-name', 'family-name')].filter(Boolean).join(' ');
  return { id, email, name: String(name || email), level: attr(r, 'privilege-level') ?? null, inactive: attr(r, 'inactive') === true || attr(r, 'expired') === true };
}

/** group-members-resurs → { id, groupId, userId, isAdmin } (StreamBIM: rendrao/models/group-member). */
export function mapGroupMember(r) {
  return {
    id: String(r.id),
    groupId: relData(r, 'group')?.id != null ? String(relData(r, 'group').id) : null,
    userId: relData(r, 'user')?.id != null ? String(relData(r, 'user').id) : null,
    isAdmin: r?.attributes?.['is-admin'] === true,
  };
}

/** checklists-resurs → { id, name, workflowId }. Behörigheterna finns i checklistans arbetsflöde. */
export function mapChecklist(r) {
  const w = relData(r, 'workflow');
  return { id: String(r.id), name: String(attr(r, 'name') ?? `Checklista ${r.id}`), workflowId: w?.id != null ? String(w.id) : null };
}

/** POST-kropp för att lägga till en person i en grupp, som StreamBIM:s egen app gör det. */
export const memberBody = (groupId, userId, isAdmin = false) => ({
  data: {
    type: 'group-members', attributes: { 'is-admin': !!isAdmin },
    relationships: { group: { data: { type: 'groups', id: String(groupId) } }, user: { data: { type: 'users', id: String(userId) } } },
  },
});

/** POST-kropp för en ny grupp: samma fält som StreamBIM:s formulär "Skapa ny grupp" (gruppnamn, organisation, beskrivning). */
export const groupBody = ({ name, description = '' }) => ({
  data: { type: 'groups', attributes: { name: String(name), description: String(description ?? ''), organization: '' } },
});

// StreamBIM returnerar statusnamnen på engelska (t.ex. "open").
const STATUS_SV = { open: 'Öppen', 'in-progress': 'Pågående', inprogress: 'Pågående', done: 'Klar', closed: 'Stängd', 'not-relevant': 'Inte relevant', notrelevant: 'Inte relevant' };
export const mapStatus = (r) => {
  const name = String(attr(r, 'name', 'title', 'label') ?? r.id);
  return { id: String(r.id), name: STATUS_SV[name.toLowerCase().replace(/[\s_]+/g, '-')] ?? name };
};

// Fält som aldrig är behörigheter, även om namnet liknar en.
const NOT_PERMISSION = /^(assigned-to-(group|user)|created-by|updated-by|owner|project|priority|status|building|labels?|checklist|topics?|template)$/;

// Namnregler, i ordning. "Can set assignee and deadline" är rätten att tilldela, "Can be set as assignee" att bli ansvarig.
const RULES = [
  ['priority', /priorit/],
  ['cost', /cost/],
  ['assign', /deadline|due|set-?assign|assigned-to-and/],
  ['assignee', /assignee|assignable|be-?assigned/],
  ['assign', /assign/],
  ['comment', /comment/],
  ['done', /done|complete|finish|approv/],
  ['close', /clos/],
  ['edit', /edit/],
  ['general', /general|access|participant|member|viewer|read/],
];

export function suggest(field) {
  const f = field.toLowerCase();
  if (NOT_PERMISSION.test(f)) return null;
  return RULES.find(([, re]) => re.test(f))?.[0] ?? null;
}

const KIND_OF_TYPE = { groups: 'g', group: 'g', 'user-groups': 'g', users: 'u', user: 'u', 'project-members': 'u' };

/** Alla relationer och attribut i ett arbetsflöde som kan vara behörigheter, med typ och förslag. */
export function detectFields(r) {
  const out = [];
  for (const [field, rel] of Object.entries(r?.relationships ?? {})) {
    const data = rel?.data;
    if (!Array.isArray(data)) continue; // behörigheter är listor; en-till-en är t.ex. förvald ansvarig
    const kinds = [...new Set(data.map((d) => KIND_OF_TYPE[d.type] ?? d.type))];
    const principalLike = kinds.every((k) => k === 'g' || k === 'u');
    if (data.length && !principalLike) continue;
    out.push({ field, source: 'relationship', kinds, count: data.length, suggested: suggest(field) });
  }
  for (const [field, v] of Object.entries(r?.attributes ?? {})) {
    if (Array.isArray(v) && suggest(field)) out.push({ field, source: 'attribute', kinds: [], count: v.length, suggested: suggest(field) });
  }
  return out;
}

/**
 * Vilka fält som håller varje behörighet. Konfigurerade fält vinner. Annars föreslås fält utifrån namnet.
 * → { fields: { [perm]: string[] }, verified: { [perm]: boolean } }
 */
export function resolveMapping(sample, configured = {}) {
  const fields = {}, verified = {};
  const detected = sample ? detectFields(sample) : [];
  for (const perm of PERM_KEYS) {
    const conf = configured[perm] ?? [];
    if (conf.length) { fields[perm] = conf; verified[perm] = true; continue; }
    fields[perm] = detected.filter((d) => d.source === 'relationship' && d.suggested === perm).map((d) => d.field);
    verified[perm] = false;
  }
  return { fields, verified };
}

function principalsIn(r, field) {
  const data = relData(r, field);
  if (!Array.isArray(data)) return [];
  return data.map((d) => pkey(KIND_OF_TYPE[d.type] ?? 'g', String(d.id)));
}

export function mapWorkflow(r, mapping) {
  const permissions = {};
  for (const perm of PERM_KEYS) permissions[perm] = [...new Set((mapping.fields[perm] ?? []).flatMap((f) => principalsIn(r, f)))].sort();
  const g = relData(r, 'assigned-to-group'), u = relData(r, 'assigned-to-user');
  return {
    id: String(r.id),
    name: String(attr(r, 'name', 'title') ?? `Namnlöst arbetsflöde (${r.id})`),
    description: String(attr(r, 'description') ?? ''),
    type: String(attr(r, 'workflow-type') ?? ''),
    kind: attr(r, 'workflow-type') === 'checklist' ? 'checklist' : 'workflow',
    // Redigerare i den ordning StreamBIM skickar dem. StreamBIM lägger alltid till den inloggade sist i listan,
    // så en person som står en gång, sist, kanske inte har rätten på riktigt (se app.js selfNote).
    editorIds: (Array.isArray(relData(r, 'editors')) ? relData(r, 'editors') : []).map((d) => String(d.id)),
    defaultAssignee: g ? pkey('g', String(g.id)) : u ? pkey('u', String(u.id)) : null,
    permissions,
    settings: workflowSettings(r),
    topics: null,
  };
}

const ids = (d) => (Array.isArray(d) ? d.map((x) => String(x.id)).sort() : []);
const oneId = (d) => (d && d.id != null ? String(d.id) : null);
/** Övriga inställningar i flödet (mallen), för att upptäcka alla ändringar som görs i StreamBIM. */
export function workflowSettings(r) {
  const a = r?.attributes ?? {};
  return {
    title: a.title ?? '', dueDays: a['due-days'] ?? null, cost: a.cost ?? '',
    positionless: !!a.positionless, sendNotification: !!a['send-notification'],
    labels: ids(relData(r, 'labels')), priority: oneId(relData(r, 'priority')),
    classification: oneId(relData(r, 'workflow-classification')), topicClassifications: ids(relData(r, 'topic-classifications')),
    logo: oneId(relData(r, 'logo')),
  };
}

/**
 * JSON:API-kropp som bara innehåller de relationer som ändrats. I StreamBIM håller ett fält både grupper och
 * användare. Finns flera fält för samma behörighet (t.ex. ett för grupper och ett för användare) delas
 * principalerna upp efter fältets typ i originalet.
 */
export function patchBody(r, wf, after, mapping) {
  const relationships = {};
  for (const perm of PERM_KEYS) {
    const before = wf.permissions[perm] ?? [], next = after[perm] ?? [];
    if (before.length === next.length && before.every((p) => next.includes(p))) continue;
    const wrong = next.filter((p) => !before.includes(p) && !allowedFor(perm, parsePkey(p).kind));
    if (wrong.length) throw new Error(perm === 'edit' ? `Redigera flödet ges bara till personer, inte grupper (${wrong.join(', ')}).` : `"${perm}" ges bara till grupper, inte personer (${wrong.join(', ')}).`);
    const fields = mapping.fields[perm] ?? [];
    if (!fields.length) throw new Error(`Fältet för "${perm}" är okänt. Fyll i permissionFields i config/api.json.`);
    const typeOf = (field, kind) => {
      const seen = (relData(r, field) ?? []).find((d) => (KIND_OF_TYPE[d.type] ?? '') === kind);
      return seen?.type ?? (kind === 'g' ? 'groups' : 'users');
    };
    // Vilka slags principaler ett fält tar emot: namnet först (…-groups/…-users), sedan vad det redan
    // innehåller om behörigheten är uppdelad på flera fält. Annars båda (StreamBIM:s fält blandar dem).
    const kindsOf = (field) => {
      if (/groups?$/i.test(field)) return ['g'];
      if (/(users?|members?)$/i.test(field)) return ['u'];
      if (fields.length === 1) return ['g', 'u'];
      const ks = [...new Set((relData(r, field) ?? []).map((d) => KIND_OF_TYPE[d.type]))].filter(Boolean);
      return ks.length ? ks : ['g', 'u'];
    };
    const placed = new Set();
    for (const field of fields) {
      const kinds = kindsOf(field);
      const data = next.filter((p) => kinds.includes(parsePkey(p).kind) && !placed.has(p))
        .map((p) => { placed.add(p); const { kind, id } = parsePkey(p); return { type: typeOf(field, kind), id }; });
      relationships[field] = { data };
    }
    const left = next.filter((p) => !placed.has(p));
    if (left.length) throw new Error(`Hittar inget fält för ${left.join(', ')} i "${perm}".`);
  }
  return { data: { type: r.type ?? 'workflows', id: String(r.id), relationships } };
}

// Det StreamBIM:s app skickar när ett arbetsflöde sparas (rendrao/models/workflow + serializers/application):
// alla attribut och relationer som inte är readOnly. for-creation, can-edit, workflow-type, access,
// creation-author och attachments är readOnly och skickas inte.
export const WORKFLOW_ATTRS = ['name', 'description', 'positionless', 'title', 'due-days', 'cost', 'send-notification'];
export const WORKFLOW_RELS = ['editors', 'workflow-classification', 'logo', 'assigned-to-user', 'assigned-to-group', 'labels', 'priority',
  'topic-classifications', 'general-access', 'can-edit-assigned-to-and-due-date', 'can-be-assigned', 'can-set-cost', 'can-set-priority', 'can-close', 'can-comment'];

/** Hela arbetsflödet som PATCH-kropp, som StreamBIM:s app skickar det, med de ändrade relationerna ersatta. */
export function fullWorkflowBody(r, changed = {}) {
  const attributes = {}, relationships = {};
  for (const k of WORKFLOW_ATTRS) if (r?.attributes && k in r.attributes) attributes[k] = r.attributes[k];
  for (const k of WORKFLOW_RELS) {
    const rel = r?.relationships?.[k];
    if (rel && 'data' in rel) relationships[k] = { data: rel.data == null ? null : structuredClone(rel.data) };
  }
  Object.assign(relationships, changed);
  return { data: { type: r.type ?? 'workflows', id: String(r.id), attributes, relationships } };
}

/** Totalt antal i ett listsvar, om StreamBIM skickar det. */
export function totalOf(doc) {
  const m = doc?.meta ?? {};
  for (const k of ['total', 'count', 'totalCount', 'total-count', 'record-count']) if (typeof m[k] === 'number') return m[k];
  return null;
}
