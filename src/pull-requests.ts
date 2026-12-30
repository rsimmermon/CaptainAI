import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { engineEnv, localExecutable } from './catalog';

const execute = promisify(execFile);

export async function pullRequests(root: string, state: string, author = '', draft = 'all', page = 1, perPage = 25) {
  if (!['open', 'closed', 'merged', 'all'].includes(state)) throw Error('Unknown pull request state.');
  if (!['all', 'draft', 'ready'].includes(draft)) throw Error('Unknown pull request draft filter.');
  const enteredAuthor = author.trim();
  const requestedAuthor = /^@me$/i.test(enteredAuthor) ? '@me' : enteredAuthor.replace(/^@/, '');
  if (requestedAuthor && requestedAuthor !== '@me' &&
      !/^[a-z\d](?:[a-z\d-]{0,38})?(?:\[bot\])?$/i.test(requestedAuthor))
    throw Error('Enter one GitHub username or @me for the author filter.');
  if (!Number.isSafeInteger(page) || page < 1 || ![25, 50, 100, 300].includes(perPage) ||
      page > Math.floor(Number.MAX_SAFE_INTEGER / perPage))
    throw Error('Choose a valid pull request page and page size.');
  const git = localExecutable('git');
  if (!git) throw Error('Install Git on the office host to detect the repository.');
  const env: NodeJS.ProcessEnv = engineEnv(git);
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GH_REPO', 'GH_DEBUG']) delete env[key];
  env.LC_ALL = 'C';
  env.GH_PROMPT_DISABLED = '1';
  const options = { cwd: root, env, windowsHide: true, timeout: 20000, maxBuffer: 2 * 1024 * 1024 };
  try {
    await execute(git, ['rev-parse', '--git-dir'], options);
  } catch (error) {
    const message = String((error as { stderr?: string }).stderr || '');
    if (/not a git repository/i.test(message)) return { isRepository: false };
    throw Error('Git could not read the office folder. Check its path and Git permissions.');
  }
  const gh = localExecutable('gh');
  if (!gh) throw Error('Install GitHub CLI (gh) on the office host, then refresh.');
  async function run(args: string[]) {
    try {
      return (await execute(gh!, args, options)).stdout.trim();
    } catch (error) {
      const failure = error as { stderr?: string; code?: number; killed?: boolean };
      if (failure.killed) throw Error('GitHub CLI timed out. Refresh to try again.');
      if (failure.code === 4 || /gh auth login|HTTP 401/i.test(failure.stderr || ''))
        throw Error('Sign in with gh auth login on the office host, then refresh.');
      if (/remote|default repository/i.test(failure.stderr || ''))
        throw Error('Check the GitHub remote for this office. For multiple remotes, choose one with gh repo set-default.');
      throw Error('GitHub CLI could not load pull requests. Check connectivity and repository access on the office host.');
    }
  }
  const repo = JSON.parse(await run(['repo', 'view', '--json', 'nameWithOwner,url']));
  const hostname = new URL(repo.url).hostname;
  const login = await run(['api', '--hostname', hostname, 'user', '--jq', '.login']);
  const [owner, name] = repo.nameWithOwner.split('/');
  const fields = 'number title state isDraft author { login } createdAt url headRefName baseRefName labels(first: 100) { nodes { name color } }';
  const states = state === 'all' ? '' : `states: [${state.toUpperCase()}], `;
  const useSearch = !!requestedAuthor || draft !== 'all';
  const query = useSearch
    ? `query($search: String!, $first: Int!, $after: String) {
        search(query: $search, type: ISSUE, first: $first, after: $after) {
          issueCount pageInfo { hasNextPage endCursor } nodes { ... on PullRequest { ${fields} } }
        }
      }`
    : `query($owner: String!, $name: String!, $first: Int!, $after: String) {
        repository(owner: $owner, name: $name) {
          pullRequests(${states}first: $first, after: $after, orderBy: {field: CREATED_AT, direction: DESC}) {
            totalCount pageInfo { hasNextPage endCursor } nodes { ${fields} }
          }
        }
      }`;
  const searchState = state === 'all' ? '' : state === 'closed' ? ' is:closed -is:merged' : ` is:${state}`;
  const searchAuthor = requestedAuthor ? ` author:${requestedAuthor === '@me' ? login : requestedAuthor}` : '';
  const searchDraft = draft === 'all' ? '' : ` draft:${draft === 'draft'}`;
  const search = `repo:${repo.nameWithOwner} is:pr${searchAuthor}${searchState}${searchDraft} sort:created-desc`;
  const rows: unknown[] = [];
  let skip = (page - 1) * perPage;
  let after: string | null = null;
  let total = 0;
  do {
    // GraphQL connections allow at most 100 nodes per request. Walk cursors to the requested page.
    const first = Math.min(100, skip || perPage - rows.length);
    const args = ['api', 'graphql', '--hostname', hostname, '-f', `query=${query}`, '-F', `first=${first}`];
    if (useSearch) args.push('-f', `search=${search}`);
    else args.push('-f', `owner=${owner}`, '-f', `name=${name}`);
    if (after) args.push('-f', `after=${after}`);
    const result = JSON.parse(await run(args));
    if (result.errors?.length) throw Error('GitHub could not load pull requests: ' + result.errors[0].message);
    const connection = useSearch ? result.data?.search : result.data?.repository?.pullRequests;
    if (!connection) throw Error('GitHub did not return pull requests for this repository.');
    total = useSearch ? connection.issueCount : connection.totalCount;
    if (useSearch && total > 1000 && page * perPage > 1000)
      throw Error('GitHub search can only page through the first 1,000 matching pull requests.');
    if (skip) skip -= connection.nodes.length;
    else rows.push(...connection.nodes);
    if (!connection.pageInfo.hasNextPage || (!skip && rows.length >= perPage)) break;
    after = connection.pageInfo.endCursor;
  } while (true);
  return { isRepository: true, repository: repo.nameWithOwner, login, rows, total, page, perPage };
}
