import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { writeNewProjectMap } from './writeNewProjectMap';

// Real files; single calls can be made to go wrong, as on a drive or a shared folder that does not do them.
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return { ...real, link: vi.fn(real.link), writeFile: vi.fn(real.writeFile), readFile: vi.fn(real.readFile) };
});

const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
const TEXT = '# Shop\n\n- Cart: holds what was chosen\n';
let folder: string;
let map: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'pc-map-write-'));
  map = join(folder, '.piggercode', 'project-map.md');
});
afterEach(async () => {
  vi.mocked(fs.link).mockReset();
  vi.mocked(fs.writeFile).mockReset();
  vi.mocked(fs.readFile).mockReset();
  await rm(folder, { recursive: true, force: true });
});

const write = async (signal = new AbortController().signal) => await writeNewProjectMap(folder, TEXT, signal, () => undefined);
const names = async () => (await readdir(join(folder, '.piggercode'))).sort();
const failing = (code: string) => Object.assign(new Error(code), { code });

describe('writing the first map of a project', () => {
  it('leaves the map and the lines that keep it out of Git, and nothing else', async () => {
    await write();
    expect(await readFile(map, 'utf8')).toBe(TEXT);
    expect(await readFile(join(folder, '.piggercode', '.gitignore'), 'utf8')).toBe('project-map.md\n.gitignore\n');
    expect(await names()).toEqual(['.gitignore', 'project-map.md']);
  });

  it('adds only what is missing to an ignore file that is there', async () => {
    await mkdir(join(folder, '.piggercode'));
    await writeFile(join(folder, '.piggercode', '.gitignore'), 'own-rule\r\nproject-map.md');
    await write();
    expect(await readFile(join(folder, '.piggercode', '.gitignore'), 'utf8')).toBe('own-rule\r\nproject-map.md\n.gitignore\n');
  });

  it('never replaces a map, whether it was there before or came at the last moment', async () => {
    await mkdir(join(folder, '.piggercode'));
    await writeFile(map, 'mine');
    await expect(write()).rejects.toMatchObject({ code: 'map_exists' });
    await rm(map);
    vi.mocked(fs.link).mockImplementationOnce(async (...args) => {
      writeFileSync(map, 'mine');
      await real.link(...args);
    });
    await expect(write()).rejects.toMatchObject({ code: 'map_exists' });
    expect(await readFile(map, 'utf8')).toBe('mine');
    expect(await names()).toEqual(['.gitignore', 'project-map.md']);
  });

  it('makes no project folder that is gone', async () => {
    await rm(folder, { recursive: true });
    await expect(write()).rejects.toMatchObject({ code: 'folder_gone' });
    await expect(readdir(folder)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each(['.piggercode', '.piggercode/.gitignore'])('writes nothing through a link at %s', async (place) => {
    const other = await mkdtemp(join(tmpdir(), 'pc-map-other-'));
    try {
      await writeFile(join(other, '.gitignore'), 'theirs\n');
      if (place !== '.piggercode') await mkdir(join(folder, '.piggercode'));
      await symlink(place === '.piggercode' ? other : join(other, '.gitignore'), join(folder, place));
      await expect(write()).rejects.toMatchObject({ code: 'map_elsewhere' });
      expect(await readdir(other)).toEqual(['.gitignore']);
      expect(await readFile(join(other, '.gitignore'), 'utf8')).toBe('theirs\n');
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });

  it('leaves nothing when it was stopped before the last step', async () => {
    const stop = new AbortController();
    stop.abort();
    await expect(write(stop.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(await readdir(folder)).toEqual([]);

    const later = new AbortController();
    vi.mocked(fs.writeFile).mockImplementationOnce(async (...args) => {
      await real.writeFile(...args);
      later.abort();
    });
    await expect(write(later.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(await readdir(folder)).toEqual([]);
  });

  it('puts no part of a map in place when the folder kept only the beginning of it', async () => {
    vi.mocked(fs.readFile).mockResolvedValueOnce(TEXT.slice(0, 10));
    await expect(write()).rejects.toMatchObject({ code: 'write_failed' });
    expect(await readdir(folder)).toEqual([]);
  });

  it('leaves a .piggercode folder that was there before, also an empty one', async () => {
    await mkdir(join(folder, '.piggercode'));
    vi.mocked(fs.readFile).mockResolvedValueOnce(TEXT.slice(0, 10));
    await expect(write()).rejects.toMatchObject({ code: 'write_failed' });
    expect(await readdir(join(folder, '.piggercode'))).toEqual([]);
  });

  describe('where a file cannot have two names', () => {
    let atLastMoment = () => {};
    beforeEach(() => {
      atLastMoment = () => {};
      vi.mocked(fs.link).mockImplementationOnce(async () => { atLastMoment(); throw failing('EPERM'); });
    });

    it('writes it as a new file', async () => {
      await write();
      expect(await readFile(map, 'utf8')).toBe(TEXT);
      expect(await names()).toEqual(['.gitignore', 'project-map.md']);
    });

    it('still never replaces a map', async () => {
      atLastMoment = () => writeFileSync(map, 'mine');
      await expect(write()).rejects.toMatchObject({ code: 'map_exists' });
      expect(await readFile(map, 'utf8')).toBe('mine');
    });

    it.each(['with an error', 'without a word'])('says that it failed when the drive kept only the beginning, %s', async (how) => {
      vi.mocked(fs.writeFile).mockImplementation(async (path, data, options) => {
        if (path !== map) return await real.writeFile(path, data, options);
        await real.writeFile(path, String(data).slice(0, 10), options);
        if (how === 'with an error') throw failing('EIO');
      });
      await expect(write()).rejects.toMatchObject({ code: 'write_failed' });
      expect(await real.readFile(map, 'utf8')).toBe(TEXT.slice(0, 10));
      expect(await names()).toEqual(['.gitignore', 'project-map.md']);
    });
  });
});
