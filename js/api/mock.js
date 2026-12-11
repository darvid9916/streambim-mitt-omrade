// Demoläge: en låtsas-StreamBIM i webbläsaren som svarar på samma JSON:API-adresser som config/api.json.
// Hela kedjan (adapter → mapper → UI) körs alltså även i demo. Ändringar sparas bara i minnet.
//
// Relationsnamnen (general-access, can-close m.fl.) och sökvägen är desamma som i StreamBIM (Diagnostik i Test 1).
// Som i StreamBIM:s datamodell håller ärendebehörigheterna grupper och editors användare.
// Gruppmedlemskap är egna resurser (group-members). POST och DELETE beter sig som live: ändringen görs, men
// svaret (201/204) kommer fram som ett fel, eftersom makeApiRequest bara släpper igenom 200. Samma sak för nya grupper
// (POST /groups). Där sätts @ före namnet, som StreamBIM gör (verifierat i Test 1 2026-12-08, där svaret var 200).
// Alla personer och e-postadresser är påhittade (example.com), eftersom GitHub Pages är publikt.

const PROJECT = '5364';
const BASE = `/project-${PROJECT}/api/v1/v2`;

const GROUPS = [
  ['1', '@Project'], ['2', '@Sweco_BIM-samordning'], ['3', '@Byggherre'], ['4', '@Platsledning'],
  ['5', '@EL-Elbolaget'], ['6', '@VE-Ventab'], ['7', '@Besiktning'],
  // Åtkomst till widgeten (settings.access): ger ingen behörighet i StreamBIM.
  ['8', '@Arbetsflöde_Admin_se'], ['9', '@Arbetsflöde_Admin_redigera'],
];
const PEOPLE = [
  ['admin@example.com', 'Alva Admin', 20, ['1', '2']],
  ['bim@example.com', 'Bo Samordnare', 15, ['1', '2', '9']],
  ['bestallare@example.com', 'Cecilia Byggherre', 10, ['1', '3']],
  ['platschef@example.com', 'David Platschef', 10, ['1', '4', '8']],
  ['arbetsledare@example.com', 'Eva Arbetsledare', 10, ['1', '4']],
  ['el1@example.com', 'Filip Elektriker', 10, ['1', '5']],
  ['el2@example.com', 'Greta Elektriker', 10, ['1', '5']],
  ['vent@example.com', 'Hugo Ventilation', 10, ['1', '6']],
  ['besiktning@example.com', 'Ida Besiktning', 10, ['1', '7']],
  ['konsult@example.com', 'Jonas Konsult', 10, ['1']],
];
const READ_ONLY_GROUPS = ['1']; // @Project: projektets automatiska grupp
const STATUSES = [['2000', 'open'], ['2001', 'done'], ['2002', 'closed'], ['2003', 'not-relevant']];

// [id, namn, beskrivning, förvald ansvarig, behörigheter, antal ärenden]
const WORKFLOWS = [
  ['9001', 'Avvikelser', 'Avvikelser på plats', ['g', '4'], {
    general: ['1'], assign: ['2', '4'], assignee: ['4', '5', '6'], comment: ['1'], close: ['2', '4'], priority: ['2', '4'], cost: ['4'], edit: ['u:bim@example.com'],
  }, 137],
  ['9002', 'Egenkontroll EL', 'Egenkontroller för elentreprenaden', ['g', '5'], {
    general: ['4', '5'], assign: ['4'], assignee: ['5'], comment: ['2', '4', '5'], close: ['4'], priority: ['4'], cost: [], edit: ['u:bim@example.com', 'u:platschef@example.com'],
  }, 64],
  ['9003', 'Frågor till projektering (RFI)', 'Frågor från produktion till projektörer', ['g', '2'], {
    general: ['2', '3', '4', '5', '6'], assign: ['2'], assignee: ['2', '3'], comment: ['2', '3', '4', '5', '6'], close: ['2'], priority: ['2'], cost: [], edit: ['u:bim@example.com'],
  }, 212],
  ['9004', 'Skyddsronder', 'Arbetsmiljö, skyddsronder', ['g', '4'], {
    general: ['4'], assign: ['4'], assignee: ['4', '5', '6'], comment: ['4', '5', '6'], close: ['4'], priority: ['4'], cost: [], edit: ['u:platschef@example.com'],
  }, 18],
  ['9005', 'Besiktningsanmärkningar', 'Anmärkningar från slutbesiktning', ['g', '7'], {
    general: ['3', '7'], assign: ['7'], assignee: ['5', '6'], comment: ['3', '4', '7'], close: ['7'], priority: ['7'], cost: ['3'], edit: ['u:bim@example.com', 'u:besiktning@example.com'],
  }, 0],
];
// Checklistor: [checklist-id, namn, arbetsflödes-id, behörigheter]. Behörigheterna ligger i checklistans arbetsflöde.
const CHECKLISTS = [
  ['71', 'Egenkontroll belysning', '9101', { general: ['4', '5'], assignee: ['5'], edit: ['u:bim@example.com', 'u:el1@example.com'] }],
  ['72', 'Skyddsrond vecka', '9102', { general: ['1'], assignee: ['4'], edit: ['u:platschef@example.com'] }],
  ['73', 'Slutbesiktning ventilation', '9103', { general: ['3', '6', '7'], assignee: ['6'], edit: ['u:besiktning@example.com'] }],
];
const FIELD = {
  general: 'general-access', assign: 'can-edit-assigned-to-and-due-date', assignee: 'can-be-assigned', comment: 'can-comment',
  close: 'can-close', priority: 'can-set-priority', cost: 'can-set-cost', edit: 'editors',
};

function buildDb() {
  const ref = (p) => (p.startsWith('u:') ? { type: 'users', id: p.slice(2) } : { type: 'groups', id: p });
  const workflows = WORKFLOWS.map(([id, name, description, [k, a], perms]) => {
    const relationships = {
      project: { data: { type: 'projects', id: PROJECT } },
      'assigned-to-group': { data: k === 'g' ? { type: 'groups', id: a } : null },
      'assigned-to-user': { data: k === 'u' ? { type: 'users', id: a } : null },
    };
    for (const [perm, list] of Object.entries(perms)) relationships[FIELD[perm]] = { data: list.map(ref) };
    relationships.labels = { data: [] };
    relationships.priority = { data: { type: 'topic-priorities', id: '2' } };
    return { type: 'workflows', id, attributes: { name, description, 'workflow-type': 'workflow', title: '', 'for-creation': true }, relationships };
  });
  for (const [, , wid, perms] of CHECKLISTS) {
    const relationships = { 'assigned-to-group': { data: null }, 'assigned-to-user': { data: null }, labels: { data: [] }, priority: { data: { type: 'topic-priorities', id: '2' } } };
    for (const f of Object.values(FIELD)) relationships[f] = { data: [] };
    for (const [perm, list] of Object.entries(perms)) relationships[FIELD[perm]] = { data: list.map(ref) };
    workflows.push({ type: 'workflows', id: wid, attributes: { name: '', description: '', 'workflow-type': 'checklist', title: '', 'for-creation': false }, relationships });
  }
  const topics = [];
  let n = 1;
  for (const [wfId, , , , , count] of WORKFLOWS) {
    for (let i = 0; i < count; i++) {
      const status = STATUSES[(i * 7 + Number(wfId)) % (i % 5 === 0 ? 4 : 3)][0];
      topics.push({ type: 'topics', id: String(n++), attributes: { title: `Ärende ${i + 1}` },
        relationships: { workflow: { data: { type: 'workflows', id: wfId } }, status: { data: { type: 'statuses', id: status } } } });
    }
  }
  // Gruppadmin: Alva Admin i sina grupper, annars gruppens första medlem.
  const memberships = [];
  let mid = 7000;
  for (const [gid] of GROUPS) {
    const members = PEOPLE.filter((x) => x[3].includes(gid));
    members.forEach(([email], i) => memberships.push({ id: String(mid++), groupId: gid, userId: email, isAdmin: email === 'admin@example.com' || (i === 0 && !members.some((m) => m[0] === 'admin@example.com')) }));
  }
  return { workflows, topics, memberships, nextMemberId: mid, groups: GROUPS.map((g) => [...g]), nextGroupId: 100 };
}

// Demo-roller: admin = projektadmin, user = vanlig användare i gruppen "se", editor = Workflows admin i gruppen
// "redigera", none = vanlig användare utan åtkomstgrupp.
const ROLE_USER = { admin: 'admin@example.com', user: 'platschef@example.com', editor: 'bim@example.com', none: 'konsult@example.com' };

// accessGroups = false: projektet saknar åtkomstgrupperna (som ett nytt projekt), så att de kan skapas i demon.
export function mockTransport({ role = 'admin', latency = 120, injectSelf = false, accessGroups = true } = {}) {
  const db = buildDb();
  if (!accessGroups) {
    const ids = ['8', '9'];
    db.groups = db.groups.filter(([id]) => !ids.includes(id));
    db.memberships = db.memberships.filter((m) => !ids.includes(m.groupId));
  }
  const me = ROLE_USER[role] ?? ROLE_USER.admin;
  const wait = () => new Promise((r) => setTimeout(r, latency * (0.5 + Math.random())));
  const page = (list, q) => {
    const skip = Number(q.get('page[skip]') ?? 0), limit = Number(q.get('page[limit]') ?? 100);
    return { data: list.slice(skip, skip + limit) };
  };
  const userRes = ([email, name, level]) => ({ type: 'users', id: email, attributes: { email, 'full-name': name, 'privilege-level': level } });

  async function request({ url, method = 'GET', body }) {
    await wait();
    const u = new URL(url, 'https://mock.invalid');
    const path = decodeURIComponent(u.pathname), q = u.searchParams;
    if (!path.startsWith(BASE)) throw new Error(`404 ${path}`);
    const rest = path.slice(BASE.length);
    let m;
    if (rest === '/workflows' && method === 'GET') return page(db.workflows.filter((w) => w.attributes['workflow-type'] === 'workflow'), q);
    if (rest === '/checklists' && method === 'GET') return { data: CHECKLISTS.map(([id, name, wid]) => ({ type: 'checklists', id, attributes: { name, 'is-draft': false }, relationships: { workflow: { data: { type: 'workflows', id: wid } } } })) };
    if ((m = rest.match(/^\/workflows\/([^/]+)$/))) {
      const wf = db.workflows.find((w) => w.id === m[1]);
      if (!wf) throw new Error('404 workflow');
      if (method === 'GET') {
        const out = structuredClone(wf);
        // Som StreamBIM: den inloggade läggs alltid till sist bland redigerarna i svaret.
        if (injectSelf) out.relationships.editors = { data: [...(out.relationships.editors?.data ?? []), { type: 'users', id: me }] };
        return { data: out };
      }
      if (method === 'PATCH') {
        // Som vi misstänker att StreamBIM gör: hela arbetsflödet krävs (namnet får vara tomt, som i checklistornas arbetsflöden) (svar annat än 200 → DataCloneError i widgeten).
        if (!('name' in (body?.data?.attributes ?? {}))) throw new DOMException('Failed to execute postMessage (HTTP 400: name saknas)', 'DataCloneError');
        db.lastPatch = structuredClone(body);
        Object.assign(wf.attributes, body.data.attributes);
        for (const [k, v] of Object.entries(body?.data?.relationships ?? {})) wf.relationships[k] = structuredClone(v);
        return { data: structuredClone(wf) };
      }
    }
    if (rest === '/groups' && method === 'POST') {
      const name = String(body?.data?.attributes?.name ?? '').trim();
      if (!name) throw new Error('422 namn saknas');
      // Som StreamBIM (Test 1, 2026-12-08): mellanslag ger 400 groupNameIllegal, som når widgeten som DataCloneError.
      if (/\s/.test(name)) throw new DOMException('Failed to execute postMessage (HTTP 400: groupNameIllegal)', 'DataCloneError');
      db.groups.push([String(db.nextGroupId++), name.startsWith('@') ? name : `@${name}`]);
      throw new DOMException('Failed to execute postMessage (HTTP 201)', 'DataCloneError');
    }
    if (rest === '/groups') return page(db.groups.map(([id, name]) => ({ type: 'groups', id, attributes: { name, 'is-read-only': READ_ONLY_GROUPS.includes(id), 'is-imported': false },
      relationships: { 'group-members': { data: db.memberships.filter((m) => m.groupId === id).map((m) => ({ type: 'group-members', id: m.id })) } } })), q);
    if (rest === '/users') {
      const ids = JSON.parse(q.get('filter[groups]') ?? '[]');
      const inGroups = (email) => db.memberships.some((m) => m.userId === email && ids.includes(m.groupId));
      return page(PEOPLE.filter((p) => !ids.length || inGroups(p[0])).map(userRes), q);
    }
    const memberRes = (m) => ({ type: 'group-members', id: m.id, attributes: { 'is-admin': m.isAdmin },
      relationships: { group: { data: { type: 'groups', id: m.groupId } }, user: { data: { type: 'users', id: m.userId } } } });
    if (rest === '/group-members' && method === 'GET') return page(db.memberships.map(memberRes), q);
    if (rest === '/group-members' && method === 'POST') {
      const rel = body?.data?.relationships ?? {};
      const m = { id: String(db.nextMemberId++), groupId: rel.group?.data?.id, userId: rel.user?.data?.id, isAdmin: !!body?.data?.attributes?.['is-admin'] };
      if (!db.groups.some(([id]) => id === m.groupId) || !PEOPLE.some((x) => x[0] === m.userId)) throw new Error('422 ogiltig grupp eller användare');
      if (READ_ONLY_GROUPS.includes(m.groupId)) throw new Error('403 gruppen är skrivskyddad');
      db.memberships.push(m);
      throw new DOMException('Failed to execute postMessage (HTTP 201)', 'DataCloneError');
    }
    if ((m = rest.match(/^\/group-members\/([^/]+)$/)) && method === 'DELETE') {
      const i = db.memberships.findIndex((x) => x.id === m[1]);
      if (i < 0) throw new Error('404 group-member');
      if (READ_ONLY_GROUPS.includes(db.memberships[i].groupId)) throw new Error('403 gruppen är skrivskyddad');
      db.memberships.splice(i, 1);
      throw new DOMException('Failed to execute postMessage (HTTP 204)', 'DataCloneError');
    }
    if ((m = rest.match(/^\/project-members\/(.+)$/))) {
      const email = m[1].slice(PROJECT.length + 1);
      const p = PEOPLE.find((x) => x[0] === email);
      if (!p) throw new Error('404 member');
      return { data: { type: 'project-members', id: m[1], attributes: { 'privilege-level': p[2], 'given-name': p[1] } } };
    }
    if (rest === '/topic-statuses') return { data: STATUSES.map(([id, name]) => ({ type: 'statuses', id, attributes: { name } })) };
    if (rest === '/topics') {
      const wf = q.get('filter[workflow]');
      const list = db.topics.filter((t) => !wf || t.relationships.workflow.data.id === wf);
      return { ...page(list, q), meta: { total: list.length } };
    }
    throw new Error(`404 ${method} ${rest}`);
  }

  /** Demo: låtsas att någon ändrar ett arbetsflöde direkt i StreamBIM (för att visa loggen). Returnerar en beskrivning. */
  function simulateExternalChange() {
    const flows = db.workflows.filter((w) => w.attributes['workflow-type'] === 'workflow');
    const wf = flows[Math.floor(Math.random() * flows.length)];
    const rel = wf.relationships['can-comment'];
    const g = db.groups[Math.floor(Math.random() * db.groups.length)][0];
    const i = rel.data.findIndex((d) => d.id === g);
    if (i >= 0) rel.data.splice(i, 1); else rel.data.push({ type: 'groups', id: g });
    return `${wf.attributes.name}: Kommentera ${i >= 0 ? 'borttaget för' : 'tillagt för'} grupp ${g}`;
  }

  return { mode: 'demo', selfAppended: injectSelf, request, simulateExternalChange, lastPatch: () => db.lastPatch, projectId: async () => PROJECT, email: async () => me };
}
