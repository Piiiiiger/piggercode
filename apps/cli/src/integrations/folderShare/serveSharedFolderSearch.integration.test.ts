import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { SharedFolderSearch } from '@piggercode/protocol';
import { afterEach, describe, expect, it } from 'vitest';

import { answerSearch, searchProject } from './serveSharedFolderSearch';

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function projectWith(files: readonly string[]): string {
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'piggercode-searched-project-')));
  folders.push(project);
  for (const file of files) {
    mkdirSync(dirname(join(project, file)), { recursive: true });
    writeFileSync(join(project, file), 'needle\n');
  }
  return project;
}

const KINDS = {
  text: { kind: 'text', pattern: 'needle' },
  filesOnly: { kind: 'text', pattern: 'needle', filesOnly: true },
  files: { kind: 'files' },
} as const;

/** What each kind of search answers. */
async function searchEachWay(project: string, leaveOut: readonly string[]) {
  const answers = await Promise.all(Object.entries(KINDS).map(async ([kind, asked]) => {
    const answer = await searchProject(project, { ...asked, in: '.', globs: [], leaveOut: [...leaveOut] } as SharedFolderSearch);
    if (!answer.success) throw new Error(answer.error);
    return [kind, answer.text] as const;
  }));
  return Object.fromEntries(answers) as Record<keyof typeof KINDS, string>;
}

const composed = (text: string) => text.normalize('NFC');
const decomposed = (text: string) => text.normalize('NFD');

describe.skipIf(process.platform === 'win32')('a search in a folder this computer shares', () => {
  it.each([
    { rule: '/**/?.pem', hidden: ['a.pem', composed('1/é.pem'), decomposed('2/é.pem'), '密.pem'], shown: ['ab.pem'] },
    { rule: '/[!b].pem', hidden: ['a.pem', composed('é.pem'), '密.pem'], shown: ['b.pem'] },
    { rule: '/[S].pem', hidden: ['s.pem', '\u017F.pem'], shown: ['t.pem'] },
    { rule: '/Σ.txt', hidden: ['σ.txt', 'ς.txt'], shown: ['s.txt'] },
    { rule: composed('/Ä.txt'), hidden: [composed('ä.txt')], shown: ['a.txt'] },
    { rule: composed('/ắ.txt'), hidden: [`${composed('ă')}\u0301.txt`], shown: [composed('ă.txt')] },
    { rule: composed('/é ü ぎ 한글/x'), hidden: [decomposed('é ü ぎ 한글/x/a.txt')], shown: [decomposed('é ü ぎ 한글/y.txt')] },
    { rule: decomposed('/é ü ぎ 한글/x'), hidden: [composed('é ü ぎ 한글/x/a.txt')], shown: [composed('é ü ぎ 한글/y.txt')] },
    { rule: '/密钥', hidden: ['密钥/a.txt', '密钥/b/c.txt'], shown: ['资料/a.txt', '说明.txt'] },
  ])('shows nothing of what $rule names, and all the rest', async ({ rule, hidden, shown }) => {
    const project = projectWith([...hidden, ...shown]);

    const { text, filesOnly, files } = await searchEachWay(project, [rule]);

    const inOrder = [...shown].sort();
    expect(files.split('\n').filter(Boolean).sort()).toEqual(inOrder);
    expect(filesOnly.split('\n').filter(Boolean).sort()).toEqual(inOrder);
    expect(text.split('\n\n').sort().join('\n').trim()).toBe(inOrder.map((file) => `${file}\n1:needle`).join('\n'));
  });

  it('does not pass a search the system ended off as one that found nothing', () => {
    expect(answerSearch({ kind: 'files', in: '.', globs: [], leaveOut: [] }, { end: 'finished', stdout: '', stderr: '', exitCode: -1 }))
      .toEqual({ success: false, error: expect.stringContaining('ended') });
  });

  it('shows nothing of it either when more is found than fits into one answer', async () => {
    const number = (index: number) => String(index).padStart(4, '0');
    const names = Array.from({ length: 900 }, (_, index) => [`${number(index)}密钥文件夹里的内容è.key`, `${number(index)}说明文件夹里的内容.txt`]).flat();
    const project = projectWith(names.map(decomposed));

    for (const [kind, text] of Object.entries(await searchEachWay(project, [composed('/*密钥文件夹里的内容è.key')]))) {
      expect(text, kind).toContain('More was found than fits here');
      expect(text, kind).toContain('0001说明文件夹里的内容.txt');
      expect(text, kind).not.toContain('key');
      expect(text, kind).not.toContain('\uFFFD');
    }
  });
});
