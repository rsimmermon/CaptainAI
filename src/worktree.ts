import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
async function git(cwd: string, ...args: string[]) {
  const { stdout } = await exec('git', ['-C', cwd, ...args], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 120000,
  });
  return stdout.trimEnd();
}

// Stable IDs keep a renamed agent on the same branch. The checkout is outside
// the office repository so it never appears in its working-tree status.
export async function agentWorktree(root: string, officeID: string, agentID: string, runGit = git) {
  // Git reports long paths on Windows. Expand shortened folder names so both sides compare equal.
  const top = realpathSync.native(await runGit(root, 'rev-parse', '--show-toplevel'));
  const parent = join(dirname(top), '.captain-worktrees', officeID);
  const tree = join(parent, agentID);
  const branch = 'captain/' + officeID + '/' + agentID;
  if (!existsSync(tree)) {
    mkdirSync(parent, { recursive: true });
    if (relative(parent, realpathSync(parent)) !== '')
      throw Error('Worktree storage must be a local directory at ' + parent);
    await runGit(root, 'worktree', 'add', '-b', branch, tree, 'HEAD');
  }
  const entries = (await runGit(root, 'worktree', 'list', '--porcelain', '-z')).split('\0\0');
  const registered = entries.some((entry) => {
    const fields = entry.split('\0');
    return (
      fields[0]?.startsWith('worktree ') &&
      relative(tree, resolve(fields[0].slice(9))) === '' &&
      fields.includes('branch refs/heads/' + branch)
    );
  });
  if (!registered || relative(tree, realpathSync(tree)) !== '')
    throw Error(
      'Expected the registered agent worktree on branch ' +
        branch +
        ' at ' +
        tree +
        '. Inspect the checkout before retrying.',
    );
  const [owner, actual, active] = await Promise.all([
    runGit(root, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
    runGit(tree, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
    runGit(tree, 'symbolic-ref', '--short', 'HEAD'),
  ]);
  if (relative(realpathSync(owner), realpathSync(actual)) !== '' || active !== branch)
    throw Error('Agent checkout no longer belongs to the expected repository and branch.');
  const cwd = realpathSync(join(tree, relative(top, realpathSync.native(root))));
  const sub = relative(tree, cwd);
  if (isAbsolute(sub) || sub === '..' || sub.startsWith('..' + sep))
    throw Error('Office folder resolves outside the agent worktree.');
  return { cwd, branch };
}
