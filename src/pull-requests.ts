import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { engineEnv, localExecutable } from './catalog';

const execute = promisify(execFile);

export async function pullRequests(root: string, state: string, mine: boolean) {
  if (!['open', 'closed', 'merged', 'all'].includes(state)) throw Error('Unknown pull request state.');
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
  const args = ['pr', 'list', '--repo', hostname + '/' + repo.nameWithOwner, '--state', state,
    '--limit', '50', '--json', 'number,title,state,isDraft,author,createdAt,url'];
  if (mine) args.push('--author', '@me');
  const [login, rows] = await Promise.all([run(['api', '--hostname', hostname, 'user', '--jq', '.login']), run(args)]);
  return { isRepository: true, repository: repo.nameWithOwner, login, rows: JSON.parse(rows) };
}
