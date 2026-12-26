'use strict';
/**
 * A small client for Linear's GraphQL API (https://developers.linear.app).
 *
 * Used by the Linear tool (tools.js: list, search, get, create, update, comment) and by the
 * "assign to Akron" agent (linear-agent.js: issues assigned to Akron's Linear user, comments).
 * Every value travels as a GraphQL variable, never spliced into the query text.
 *
 * Auth: a personal API key goes in the Authorization header as is (Linear's documented form);
 * an OAuth access token goes as "Bearer <token>".
 */

const ENDPOINT = 'https://api.linear.app/graphql';
const TIMEOUT_MS = 30000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDENTIFIER_RE = /^[A-Za-z][A-Za-z0-9]{0,9}-\d{1,9}$/;

const ISSUE_FIELDS = `id identifier title description url priority updatedAt createdAt
  state { id name type } assignee { id name } team { id key name } project { id name }`;

class LinearError extends Error {
  constructor(message, { status = 0, code = '' } = {}) {
    super(message);
    this.name = 'LinearError';
    this.status = status;
    this.code = code;
  }
}

function authHeader(key) {
  const k = String(key || '').trim();
  if (!k) return '';
  if (/^bearer\s/i.test(k)) return k;
  // Personal keys (lin_api_…) go as they are; OAuth access tokens (lin_oauth_…) as a bearer token.
  return k.startsWith('lin_oauth_') ? 'Bearer ' + k : k;
}

// AKRON_LINEAR_API_URL points the client at a fake Linear server in tests.
function createLinearClient({ apiKey, endpoint = process.env.AKRON_LINEAR_API_URL || ENDPOINT, fetchImpl, timeoutMs = TIMEOUT_MS } = {}) {
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  const auth = authHeader(apiKey);

  async function query(gql, variables = {}) {
    if (!auth) throw new LinearError('Linear is not connected. Add a Linear API key in Settings → Git → Linear.', { code: 'no_key' });
    let res;
    try {
      res = await doFetch(endpoint, {
        method: 'POST',
        headers: { authorization: auth, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ query: gql, variables }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new LinearError('Could not reach Linear: ' + ((e && e.message) || e), { code: 'network' });
    }
    const data = await res.json().catch(() => ({}));
    const errs = Array.isArray(data && data.errors) ? data.errors : [];
    if (!res.ok || errs.length) {
      const msg = errs.map((e) => (e && (e.extensions && e.extensions.userPresentableMessage)) || (e && e.message) || '').filter(Boolean).join('; ');
      if (res.status === 401 || /authenticat/i.test(msg)) throw new LinearError('Linear did not accept the API key.', { status: res.status || 401, code: 'auth' });
      throw new LinearError(`Linear error${res.status && !res.ok ? ' ' + res.status : ''}: ${(msg || JSON.stringify(data)).slice(0, 400)}`, { status: res.status });
    }
    return (data && data.data) || {};
  }

  const viewer = async () => (await query('query { viewer { id name email } }')).viewer || null;

  async function teams() {
    const d = await query('query { teams(first: 100) { nodes { id key name } } }');
    return (d.teams && d.teams.nodes) || [];
  }

  async function users() {
    const d = await query('query { users(first: 200) { nodes { id name displayName email active } } }');
    return ((d.users && d.users.nodes) || []).filter((u) => u && u.active !== false);
  }

  async function listIssues({ first = 10 } = {}) {
    const d = await query(`query($first: Int!) { issues(first: $first, orderBy: updatedAt) { nodes { ${ISSUE_FIELDS} } } }`, { first: clampFirst(first) });
    return (d.issues && d.issues.nodes) || [];
  }

  async function searchIssues(term, { first = 10 } = {}) {
    const d = await query(`query($term: String!, $first: Int!) { searchIssues(term: $term, first: $first) { nodes { ${ISSUE_FIELDS} } } }`, { term: String(term || ''), first: clampFirst(first) });
    return (d.searchIssues && d.searchIssues.nodes) || [];
  }

  /** One issue by its id or its identifier (ENG-12); Linear's issue(id:) takes either. */
  async function getIssue(idOrIdentifier) {
    const id = String(idOrIdentifier || '').trim();
    if (!id) throw new LinearError('Give the issue id or identifier (for example ENG-12).', { code: 'bad_input' });
    const d = await query(`query($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} comments(first: 20) { nodes { id body createdAt user { id name } } } } }`, { id });
    if (!d.issue) throw new LinearError(`Linear has no issue ${id}.`, { code: 'not_found' });
    return d.issue;
  }

  /** The issue's id (a UUID) for an identifier such as ENG-12. */
  async function resolveIssueId(idOrIdentifier) {
    const id = String(idOrIdentifier || '').trim();
    if (UUID_RE.test(id)) return id;
    return (await getIssue(id)).id;
  }

  /** The team's id for a team id or key (ENG). */
  async function resolveTeamId(teamIdOrKey) {
    const t = String(teamIdOrKey || '').trim();
    if (!t) throw new LinearError('Give the team (its key, for example ENG, or its id).', { code: 'bad_input' });
    if (UUID_RE.test(t)) return t;
    const hit = (await teams()).find((x) => x && (String(x.key).toLowerCase() === t.toLowerCase() || String(x.name).toLowerCase() === t.toLowerCase()));
    if (!hit) throw new LinearError(`Linear has no team "${t}".`, { code: 'not_found' });
    return hit.id;
  }

  async function createIssue(input = {}) {
    const clean = issueInput(input);
    if (!clean.title) throw new LinearError('A new issue needs a title.', { code: 'bad_input' });
    clean.teamId = await resolveTeamId(input.teamId || input.team || input.teamKey);
    const d = await query(`mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { ${ISSUE_FIELDS} } } }`, { input: clean });
    if (!d.issueCreate || !d.issueCreate.success) throw new LinearError('Linear did not create the issue.');
    return d.issueCreate.issue;
  }

  async function updateIssue(idOrIdentifier, input = {}) {
    const id = await resolveIssueId(idOrIdentifier);
    const clean = issueInput(input);
    if (input.teamId || input.teamKey) clean.teamId = await resolveTeamId(input.teamId || input.teamKey);
    if (!Object.keys(clean).length) throw new LinearError('Nothing to change: give a title, description, state, assignee, priority or project.', { code: 'bad_input' });
    const d = await query(`mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { ${ISSUE_FIELDS} } } }`, { id, input: clean });
    if (!d.issueUpdate || !d.issueUpdate.success) throw new LinearError('Linear did not update the issue.');
    return d.issueUpdate.issue;
  }

  async function createComment(idOrIdentifier, body) {
    const text = String(body || '').trim();
    if (!text) throw new LinearError('A comment needs some text.', { code: 'bad_input' });
    const issueId = await resolveIssueId(idOrIdentifier);
    const d = await query('mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id url } } }', { input: { issueId, body: text.slice(0, 60000) } });
    if (!d.commentCreate || !d.commentCreate.success) throw new LinearError('Linear did not add the comment.');
    return d.commentCreate.comment || {};
  }

  /** Open issues (not completed or canceled) assigned to one user. */
  async function assignedIssues(userId, { first = 50, maxPages = 20 } = {}) {
    const out = [];
    let after = null;
    for (let page = 0; page < maxPages; page++) {
      const d = await query(`query($uid: ID!, $first: Int!, $after: String) { issues(first: $first, after: $after, orderBy: updatedAt, filter: { assignee: { id: { eq: $uid } }, state: { type: { nin: ["completed", "canceled"] } } }) { nodes { ${ISSUE_FIELDS} } pageInfo { hasNextPage endCursor } } }`, { uid: String(userId || ''), first: clampFirst(first, 100), after });
      out.push(...((d.issues && d.issues.nodes) || []));
      const info = d.issues && d.issues.pageInfo;
      if (!info || !info.hasNextPage || !info.endCursor || info.endCursor === after) break;
      after = info.endCursor;
    }
    return out;
  }

  return { query, viewer, teams, users, listIssues, searchIssues, getIssue, resolveIssueId, resolveTeamId, createIssue, updateIssue, createComment, assignedIssues };
}

function clampFirst(n, max = 50) { return Math.max(1, Math.min(Number(n) || 10, max)); }

/** Only the fields an issue create/update takes, each a plain value. */
function issueInput(input = {}) {
  const out = {};
  const str = (k, v) => { if (typeof v === 'string' && v.trim()) out[k] = v.trim(); };
  str('title', input.title);
  if (typeof input.description === 'string') out.description = input.description;
  str('stateId', input.stateId);
  str('assigneeId', input.assigneeId);
  str('projectId', input.projectId);
  if (input.priority !== undefined && input.priority !== null && input.priority !== '') {
    const p = Number(input.priority);
    if (Number.isInteger(p) && p >= 0 && p <= 4) out.priority = p;
  }
  return out;
}

/** "ENG-12: title [state] (assignee)" lines for the model. */
function formatIssues(nodes) {
  return (nodes || []).map((n) => `- ${n.identifier}: ${n.title}${n.state && n.state.name ? ` [${n.state.name}]` : ''}${n.assignee && n.assignee.name ? ` (${n.assignee.name})` : ''}${n.url ? ` ${n.url}` : ''}`).join('\n');
}

module.exports = { createLinearClient, formatIssues, issueInput, authHeader, LinearError, ENDPOINT, UUID_RE, IDENTIFIER_RE };
