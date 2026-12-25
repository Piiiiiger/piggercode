import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { listProjectFiles, projectHas, type ProjectFolderAccess } from './projectFiles';

let folder: string;
const never = new AbortController().signal;

beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), 'pc-map-files-')); });
afterEach(async () => { await rm(folder, { recursive: true, force: true }); });

async function make(...paths: string[]): Promise<void> {
  for (const path of paths) {
    await mkdir(join(folder, path, '..'), { recursive: true });
    if (path.endsWith('/')) await mkdir(join(folder, path), { recursive: true });
    else await writeFile(join(folder, path), '');
  }
}

describe('the list of a project\'s files', () => {
  it('names what is there level by level, folders first, and opens only what the project made itself', async () => {
    await make('README.md', 'src/cart/total.ts', 'src/index.ts', 'node_modules/react/index.js', '.github/workflows/ci.yml', '.git/HEAD', 'docs/');
    expect(await listProjectFiles(folder, never)).toEqual({
      list: [
        '.: .github/, docs/, node_modules/, src/, README.md',
        'docs: ',
        'src: cart/, index.ts',
        'src/cart: total.ts',
      ].join('\n'),
      complete: true,
      whole: [
        { path: '', names: ['.github/', 'docs/', 'node_modules/', 'src/', 'README.md'] },
        { path: 'docs', names: [] },
        { path: 'src', names: ['cart/', 'index.ts'] },
        { path: 'src/cart', names: ['total.ts'] },
      ],
    });
  });

  it('follows no link', async () => {
    await make('src/index.ts');
    await symlink(folder, join(folder, 'src', 'again'));
    const { list } = await listProjectFiles(folder, never);
    expect(list.split('\n')).toEqual(['.: src/', 'src: again, index.ts']);
  });

  it('says so when it does not have everything', async () => {
    await make(...Array.from({ length: 45 }, (_, at) => `pictures/${String(at).padStart(2, '0')}.png`));
    const many = await listProjectFiles(folder, never);
    expect(many.list.split('\n')[1]).toMatch(/^pictures: 00\.png, .*39\.png, and 5 more$/);
    expect(many.complete).toBe(false);
    expect(many.whole).toEqual([{ path: '', names: ['pictures/'] }]);

    await make(...Array.from({ length: 120 }, (_, at) => `parts/${at % 4}/${at}/`));
    const deep = await listProjectFiles(folder, never);
    expect(deep.list.split('\n')).toHaveLength(100);
    expect(deep.complete).toBe(false);
  });

  it('tells a folder that is gone from one that cannot be used', async () => {
    await expect(listProjectFiles(join(folder, 'gone'), never)).rejects.toMatchObject({ code: 'folder_gone' });
    await make('file');
    await expect(listProjectFiles(join(folder, 'file'), never)).rejects.toMatchObject({ code: 'folder_gone' });
  });
});

describe('what a project has', () => {
  it('is what is there now', async () => {
    await make('src/index.ts');
    expect(await projectHas(folder, 'src', never)).toBe(true);
    expect(await projectHas(folder, 'src/index.ts', never)).toBe(true);
    expect(await projectHas(folder, 'src/other.ts', never)).toBe(false);
  });
});

describe('in folders other computers share here', () => {
  type Read = Readonly<{ path: string; answer: (names?: string[]) => void }>;

  /** `/work` and `/laptop` are shared by two computers, which answer when the test says so. */
  function computers(away: ReadonlySet<string> = new Set()) {
    const reads: Read[] = [];
    let reading = 0;
    let mostAtOnce = 0;
    const mountOf = (path: string) => ['/work', '/laptop'].find((mount) => path.startsWith(mount));
    const access: ProjectFolderAccess = {
      check: async (path) => (away.has(mountOf(path)!)
        ? { inSharedFolder: true, problem: 'not answering', failureReason: { code: 'shared_folder_unavailable', params: { path, computer: 'computer' } } }
        : { inSharedFolder: true, problem: null }),
      locate: (path) => ({
        kind: 'mounted', path, machineId: null,
        mount: { path: mountOf(path)!, label: 'computer', folder: 'code', device: '0:1' },
      }),
      readdir: (path) => new Promise((resolve) => {
        reading += 1;
        mostAtOnce = Math.max(mostAtOnce, reading);
        reads.push({
          path,
          answer: (names = []) => {
            reading -= 1;
            resolve(names.map((name) => ({ name, isDirectory: () => name.endsWith('dir') })));
          },
        });
      }),
    };
    return { access, reads, mostAtOnce: () => mostAtOnce };
  }

  it('reads one folder at a time of each computer, and none waits for another computer', async () => {
    const { access, reads, mostAtOnce } = computers();
    const first = listProjectFiles('/work/a', never, undefined, access);
    const second = listProjectFiles('/work/b', never, undefined, access);
    await vi.waitFor(() => expect(reads.map((read) => read.path)).toEqual(['/work/a']));

    const elsewhere = listProjectFiles('/laptop/c', never, undefined, access);
    await vi.waitFor(() => expect(reads.map((read) => read.path)).toEqual(['/work/a', '/laptop/c']));
    reads[1]!.answer(['README.md']);
    await expect(elsewhere).resolves.toMatchObject({ list: '.: README.md', complete: true });

    reads[0]!.answer(['one.ts']);
    await expect(first).resolves.toMatchObject({ list: '.: one.ts' });
    await vi.waitFor(() => expect(reads).toHaveLength(3));
    reads[2]!.answer(['two.ts']);
    await expect(second).resolves.toMatchObject({ list: '.: two.ts' });
    expect(mostAtOnce()).toBe(2);
  });

  it('ends at once when stopped, also behind a read that gets no answer, and reads nothing more afterwards', async () => {
    const { access, reads } = computers();
    const stop = new AbortController();
    const hanging = listProjectFiles('/work/hanging', stop.signal, undefined, access);
    const waiting = listProjectFiles('/work/waiting', stop.signal, undefined, access);
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    stop.abort();
    await expect(hanging).rejects.toMatchObject({ name: 'AbortError' });
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });

    reads[0]!.answer();
    await new Promise((resolve) => setImmediate(resolve));
    expect(reads).toHaveLength(1);
  });

  it('reads nothing of a computer that does not answer', async () => {
    const { access, reads } = computers(new Set(['/work']));
    await expect(listProjectFiles('/work/a', never, undefined, access)).rejects.toMatchObject({ code: 'folder_unavailable' });
    expect(reads).toEqual([]);
  });
});
