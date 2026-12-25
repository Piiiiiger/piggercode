import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { ProjectMapGenerationResponseV1Schema, ProjectMapUpdateResponseV1Schema, type ProjectMapUpdateResponseV1 } from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerProjectMapRpcHandlers } from '@/api/machine/rpcHandlers.projectMap';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { reloadConfiguration } from '@/configuration';
import { DAEMON_SERVICE_MANAGED_BY_ENV_KEY } from '@/daemon/service/plan';
import { registerScmHandlers } from '@/rpc/handlers/scm';

import type { askForMapUpdate } from './askForMapUpdate';
import { createProjectMapGenerations } from './projectMapGenerations';
import { createProjectMapUpdates } from './projectMapUpdates';

const MAP = `# Shop

- Cart \`src/cart\`：holds what was chosen
- Pay \`src/pay.ts\`：takes the money
- [ ] Refunds：give money back
`;

let root: string;
let project: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'pc-map-update-'));
  project = join(root, 'shop');
  vi.stubEnv('PIGGERCODE_HOME_DIR', join(root, 'home'));
  reloadConfiguration();
  await write('src/cart/index.ts', 'src/pay.ts');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  reloadConfiguration();
  await rm(root, { recursive: true, force: true });
});

async function write(...paths: string[]): Promise<void> {
  for (const path of paths) {
    await mkdir(dirname(join(project, path)), { recursive: true });
    await writeFile(join(project, path), `${path} ${Math.random()}\n`);
  }
}
const remove = async (path: string): Promise<void> => await rm(join(project, path), { recursive: true });
const git = (...args: string[]): string => execFileSync('git', args, { cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const commit = (title: string): void => {
  git('add', '-A');
  git('commit', '-m', title);
};
const beginRepository = (): void => {
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test User');
};

type Asked = Parameters<typeof askForMapUpdate>[0]['changes'];

/** A daemon with its real source control and file access, and an AI that answers what the test says. Another one is the daemon started again. */
function daemon(answer: string | (() => Promise<string>) = 'NOTHING') {
  const asked: Asked[] = [];
  const ai = { answer };
  const rpcHandlerManager = new RpcHandlerManager({ scopePrefix: 'machine', encryptionKey: null, encryptionVariant: 'plain', logger: () => undefined });
  registerScmHandlers(rpcHandlerManager, project);
  registerProjectMapRpcHandlers({
    rpcHandlerManager,
    workingDirectory: project,
    accessPolicy: { kind: 'osUser' },
    getAdditionalAllowedWriteDirs: () => [],
    updates: createProjectMapUpdates(async ({ changes }) => {
      asked.push(changes);
      return typeof ai.answer === 'string' ? ai.answer : await ai.answer();
    }),
    generations: createProjectMapGenerations(async () => {
      await write('src/made-meanwhile.ts');
      return MAP;
    }),
  });
  return {
    ai,
    asked,
    get: async (text = MAP, directory = project): Promise<ProjectMapUpdateResponseV1> => ProjectMapUpdateResponseV1Schema.parse(
      await rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_PROJECT_MAP_UPDATE_GET, { directory, text }),
    ),
    taken: async (updateId: string): Promise<unknown> => (
      await rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_PROJECT_MAP_UPDATE_TAKEN, { directory: project, updateId })
    ),
    generate: async (): Promise<void> => {
      await rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_PROJECT_MAP_GENERATION_START, { directory: project, agentId: 'claude', language: 'en' });
      await vi.waitFor(async () => expect(ProjectMapGenerationResponseV1Schema.parse(
        await rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_PROJECT_MAP_GENERATION_GET, { directory: project }),
      )).toMatchObject({ generation: { state: 'done' } }), { interval: 10 });
    },
  };
}

const RIGHT = { ok: true, update: null };
const changed = (what: Partial<Asked>): Asked => ({ added: [], deleted: [], modified: [], commits: [], ...what });
const idOf = (answer: ProjectMapUpdateResponseV1): string => (answer.ok && answer.update ? answer.update.updateId : '');

describe('keeping a map right while the project changes', () => {
  it('asks nothing the first time, nor while nothing has changed, also after the daemon was started again', async () => {
    beginRepository();
    commit('first');
    const { get, asked } = daemon();
    expect(await get()).toEqual(RIGHT);
    expect(await get()).toEqual(RIGHT);
    await write('src/pay.ts'); // not committed yet
    expect(await get()).toEqual(RIGHT);
    expect(asked).toEqual([]);

    await write('src/new.ts');
    const again = daemon();
    expect(await again.get()).toEqual(RIGHT);
    expect(again.asked).toEqual([changed({ added: ['src/new.ts'] })]);
    // The answer was that nothing has to change, so that is settled.
    expect(await again.get()).toEqual(RIGHT);
    expect(again.asked).toHaveLength(1);
  });

  it('gives the map as it should be until it is taken, without asking again', async () => {
    beginRepository();
    commit('first');
    const { get, taken, asked } = daemon('ADD 0 | Search | src/search | finds things');
    await get();
    await write('src/search/index.ts');
    await write('src/pay.ts');
    commit('feat: search');

    const update = await get();
    expect(asked).toEqual([changed({ added: ['src/search/index.ts'], modified: ['src/pay.ts'], commits: ['feat: search'] })]);
    const text = `${MAP}- Search \`src/search\`：finds things\n`;
    expect(update).toEqual({ ok: true, update: { updateId: expect.any(String), text } });
    expect(await get()).toEqual(update); // the answer got lost
    expect(asked).toHaveLength(1);

    await taken('another');
    expect(await get()).toEqual(update);
    await taken(idOf(update));
    expect(await get(text)).toEqual(RIGHT);
    expect(await get(MAP)).toEqual(RIGHT); // the user undid it: it does not come back
    expect(asked).toHaveLength(1);
  });

  it('asks again when the map or the project is another one meanwhile', async () => {
    beginRepository();
    commit('first');
    const { get, asked } = daemon('ADD 0 | Search | src/search | finds things');
    await get();
    await write('src/search/index.ts');
    const first = await get();
    const other = MAP.replace('takes the money', 'takes money');
    expect(await get(other)).toMatchObject({ update: { text: `${other}- Search \`src/search\`：finds things\n` } });
    await write('src/other.ts');
    expect(idOf(await get(other))).not.toBe(idOf(first));
    expect(asked.map(({ added }) => added)).toEqual([['src/search/index.ts'], ['src/search/index.ts'], ['src/other.ts', 'src/search/index.ts']]);
  });

  it('asks once when two apps look at the same time', async () => {
    beginRepository();
    commit('first');
    const { get, asked } = daemon(async () => {
      await new Promise((resolve) => { setTimeout(resolve, 500); }); // time for the other one to come to its own question
      return 'ADD 0 | Search | src/search | finds things';
    });
    await get();
    await write('src/search/index.ts');
    const [one, two] = await Promise.all([get(), get()]);
    expect(two).toEqual(one);
    expect(asked).toHaveLength(1);
  });

  it('compares how the files ended up, whatever became of the commits', async () => {
    beginRepository();
    await write('src/gone.ts');
    commit('first');
    git('checkout', '-b', 'side');
    await write('src/side.ts');
    commit('side');
    git('checkout', 'main');
    await write('src/loose.ts'); // there, and the other one gone, but not committed at the first look
    await remove('src/gone.ts');
    const { get, asked } = daemon();
    await get();

    commit('as it was already');
    git('merge', '--no-edit', 'side');
    await get();
    expect(asked.at(-1)).toMatchObject({ added: ['src/side.ts'], deleted: [], modified: [] });

    await rename(join(project, 'src/side.ts'), join(project, 'src/moved.ts'));
    git('add', '-A');
    git('commit', '--amend', '-m', 'one commit instead');
    await get();
    expect(asked.at(-1)).toMatchObject({ added: ['src/moved.ts'], deleted: ['src/side.ts'], modified: [] });

    git('checkout', 'side');
    await get();
    expect(asked.at(-1)).toMatchObject({ added: ['src/gone.ts', 'src/side.ts'], deleted: ['src/loose.ts', 'src/moved.ts'] });
    expect(asked).toHaveLength(3);

    git('checkout', '-b', 'fresh');
    git('commit', '--allow-empty', '-m', 'nothing in it');
    expect(await get()).toEqual(RIGHT);
    expect(asked).toHaveLength(3);
  });

  it('begins anew when the repository no longer has the commit it stood on', async () => {
    beginRepository();
    commit('first');
    const { get, asked } = daemon();
    await get();
    await remove('.git');
    beginRepository();
    await write('src/new.ts');
    commit('another beginning');
    expect(await get()).toEqual(RIGHT);
    expect(asked).toEqual([]);
    await write('src/newer.ts');
    await get();
    expect(asked).toEqual([changed({ added: ['src/newer.ts'] })]);
  });

  it('goes with a repository from before its first commit', async () => {
    beginRepository();
    git('add', 'src/pay.ts');
    const { get, asked } = daemon();
    await get();
    await write('src/new.ts');
    commit('first');
    await get();
    expect(asked).toEqual([changed({ added: ['src/new.ts'], commits: ['first'] })]);
  });

  it('sees only the folder the map is of', async () => {
    beginRepository();
    commit('first');
    const { get, asked } = daemon();
    const folder = join(project, 'src');
    await get(MAP, folder);
    await write('other/new.ts', 'pay.ts');
    commit('elsewhere');
    expect(await get(MAP, folder)).toEqual(RIGHT);
    expect(asked).toEqual([]);
    await write('src/new.ts', '.piggercode/project-map.md', 'src/.piggercode/project-map.md');
    await get(MAP, folder);
    expect(asked).toEqual([changed({ added: ['new.ts'] })]);
  });

  it('loses nothing of what happens while Git gives no answer', async () => {
    beginRepository();
    commit('first');
    const { get, asked } = daemon();
    await get();
    await write('src/new.ts', 'src/pay.ts');
    commit('second');

    const tree = git('rev-parse', 'HEAD^{tree}');
    const object = join(project, '.git', 'objects', tree.slice(0, 2), tree.slice(2));
    await rename(object, `${object}.away`);
    expect(await get()).toEqual({ ok: false, errorCode: 'changes_unreadable' });
    await rename(`${object}.away`, object);

    // The same when it looks for once as if there were no repository.
    await rename(join(project, '.git'), join(root, 'git-away'));
    expect(await get()).toEqual(RIGHT);
    expect(asked).toEqual([]);
    await rename(join(root, 'git-away'), join(project, '.git'));

    await get();
    expect(asked).toEqual([changed({ added: ['src/new.ts'], modified: ['src/pay.ts'], commits: ['second'] })]);
  });

  it('compares the names in a project without Git', async () => {
    await write('docs/plan.md', 'node_modules/one/index.js');
    const { get, asked } = daemon();
    expect(await get()).toEqual(RIGHT);
    await write('src/pay.ts', 'node_modules/two/index.js', '.piggercode/project-map.md');
    expect(await get()).toEqual(RIGHT);
    expect(asked).toEqual([]);

    await write('src/search/index.ts', 'src/search/words.ts');
    await remove('docs');
    await get();
    expect(asked).toEqual([changed({ added: ['src/search/index.ts', 'src/search/words.ts'], deleted: ['docs/plan.md'] })]);

    // In a folder with too many names to list, one more is not seen, and none seems gone.
    await write(...Array.from({ length: 45 }, (_, at) => `pictures/${at}.png`));
    await get();
    await write('pictures/00.png');
    expect(await get()).toEqual(RIGHT);
    expect(asked.slice(1)).toEqual([changed({ added: ['pictures'] })]);
  });

  it('compares a new map with the project as it was when the AI began to look', async () => {
    beginRepository();
    commit('first');
    const { get, generate, asked } = daemon();
    await generate();
    const text = await readFile(join(project, '.piggercode', 'project-map.md'), 'utf8');
    await get(text);
    expect(asked).toEqual([changed({ added: ['src/made-meanwhile.ts'] })]);
  });

  it('says why it could not ask, and asks again the next time', async () => {
    beginRepository();
    commit('first');
    const { ai, get, asked } = daemon();
    await get();
    await write('src/new.ts');

    vi.stubEnv(DAEMON_SERVICE_MANAGED_BY_ENV_KEY, 'desktop');
    expect(await get()).toEqual({ ok: false, errorCode: 'agents_not_hosted' });
    vi.stubEnv(DAEMON_SERVICE_MANAGED_BY_ENV_KEY, '');
    expect(asked).toEqual([]);

    // One that would not read back the same is only for the user to change.
    expect(await get(`${MAP}\n  \`\`\`\n  open\n`)).toEqual({ ok: false, errorCode: 'invalid_request' });
    expect(asked).toEqual([]);

    ai.answer = "You've hit your limit · resets 3pm";
    expect(await get()).toEqual({ ok: false, errorCode: 'usage_limit' });
    ai.answer = 'Sorry?';
    expect(await get()).toEqual({ ok: false, errorCode: 'failed' });
    ai.answer = async () => { throw new Error('ended'); };
    expect(await get()).toEqual({ ok: false, errorCode: 'failed' });
    ai.answer = 'NOTHING';
    expect(await get()).toEqual(RIGHT);
    expect(asked).toHaveLength(4);
  });
});
