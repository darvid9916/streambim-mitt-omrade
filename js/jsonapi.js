// Översätter StreamBIM:s JSON:API-svar till widgetens datamodell (model.js) och tillbaka. Rena funktioner.
//
// VIKTIGT: StreamBIM dokumenterar inte vilka fält i ett arbetsflöde som håller behörigheterna. Därför:
// - config/api.json → permissionFields anger fälten när de är verifierade;
// - tom lista betyder "okänt": då föreslår suggest() ett fält utifrån namnet, och widgeten märker det som overifierat;
// - fliken Diagnostik visar alla fält i ett riktigt arbetsflöde, så att mappningen kan bekräftas.

import { PERM_KEYS, pkey, parsePkey } from './model.js';

export const rows = (doc) => (Array.isArray(doc?.data) ? doc.data : doc?.data ? [doc.data] : []);
export const attr = (r, ...names) => {
  for (const n of names) if (r?.attributes?.[n] != null && r.attributes[n] !== '') return r.attributes[n];
  return undefined;
};
const relData = (r, name) => r?.relationships?.[name]?.data;

export function mapGroup(r) {
  return { id: String(r.id), name: String(attr(r, 'name', 'title') ?? `Grupp ${r.id}`), memberIds: [] };
}

export function mapUser(r) {
  const email = String(attr(r, 'email', 'username') ?? r.id);
  const name = attr(r, 'full-name', 'name') ?? [attr(r, 'given-name'), attr(r, 'family-name')].filter(Boolean).join(' ');
  return { email, name: String(name || email), level: attr(r, 'privilege-level') ?? null };
}

export const mapStatus = (r) => ({ id: String(r.id), name: String(attr(r, 'name', 'title', 'label') ?? r.id) });

// Fält som aldrig är behörigheter, även om namnet liknar en.
const NOT_PERMISSION = /^(assigned-to-(group|user)|created-by|updated-by|owner|project|priority|status|building|labels?|checklist|topics?|template)$/;

// Namnregler, i ordning. "Can set assignee and deadline" är rätten att tilldela, "Can be set as assignee" att bli ansvarig.
const RULES = [
  ['assign', /deadline|due|set-?assign/],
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
    name: String(attr(r, 'name', 'title') ?? `Arbetsflöde ${r.id}`),
    description: String(attr(r, 'description') ?? ''),
    type: String(attr(r, 'workflow-type') ?? ''),
    defaultAssignee: g ? pkey('g', String(g.id)) : u ? pkey('u', String(u.id)) : null,
    permissions,
    topics: null,
  };
}

/**
 * JSON:API-kropp som bara innehåller de relationer som ändrats. Finns flera fält för samma behörighet
 * (t.ex. ett för grupper och ett för användare) delas principalerna upp efter fältets typ i originalet.
 */
export function patchBody(r, wf, after, mapping) {
  const relationships = {};
  for (const perm of PERM_KEYS) {
    const before = wf.permissions[perm] ?? [], next = after[perm] ?? [];
    if (before.length === next.length && before.every((p) => next.includes(p))) continue;
    const fields = mapping.fields[perm] ?? [];
    if (!fields.length) throw new Error(`Fältet för "${perm}" är okänt. Kör Diagnostik och fyll i config/api.json.`);
    const typeOf = (field, kind) => {
      const seen = (relData(r, field) ?? []).find((d) => (KIND_OF_TYPE[d.type] ?? '') === kind);
      return seen?.type ?? (kind === 'g' ? 'groups' : 'users');
    };
    const kindsOf = (field) => {
      const ks = [...new Set((relData(r, field) ?? []).map((d) => KIND_OF_TYPE[d.type]))].filter(Boolean);
      if (ks.length) return ks;
      if (/group/i.test(field)) return ['g'];
      if (/user|member/i.test(field)) return ['u'];
      return ['g', 'u'];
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

/** Totalt antal i ett listsvar, om StreamBIM skickar det. */
export function totalOf(doc) {
  const m = doc?.meta ?? {};
  for (const k of ['total', 'count', 'totalCount', 'total-count', 'record-count']) if (typeof m[k] === 'number') return m[k];
  return null;
}
