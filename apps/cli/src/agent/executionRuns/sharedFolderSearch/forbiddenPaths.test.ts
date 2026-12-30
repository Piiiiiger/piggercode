import { describe, expect, it } from 'vitest';

import { leaveOutOfSearch } from './forbiddenPaths';

const inProject = (base: string, pattern: string) => leaveOutOfSearch([{ base, pattern }], '/home/dev/code/app');

describe('what a search in a project leaves out', () => {
  it('counts each pattern from the project, whichever folder it is written for', () => {
    expect(inProject('/home/dev/code/app', '/secrets')).toEqual(['/secrets']);
    expect(inProject('/home/dev/code/app/lib', '**/*.key')).toEqual(['/lib/**/*.key']);
    expect(inProject('/home/dev', 'code/*/secrets')).toEqual(['/secrets']);
    expect(inProject('/home/dev', '**/app/x.txt')).toEqual(['/**/app/x.txt', '/x.txt']);
    expect(inProject('/home/dev/code/app/lib', '../notes/./x.txt')).toEqual(['/notes/x.txt']);
    expect(inProject('/home/dev', '{code/app/a,code/other/b,notes}/x{1,2}')).toEqual(['/a/x1', '/a/x2']);
    expect(inProject('/etc', '**/*.key')).toEqual([]);
    // A step of the folder above is compared as the pattern means it, and shown as itself in the project's own.
    expect(inProject('/home/dev/code', 'a[p-q]?/lib [1]/\\*.{key}')).toEqual(['/lib\\ [1]/\\*.key']);
  });

  it('is everything when the project itself is meant', () => {
    for (const [base, pattern] of [['/', ''], ['/home/dev', 'code'], ['/home/dev', '**'], ['/home/dev/code', 'APP'], ['/home/dev/code/app', '**/*']] as const) {
      expect(inProject(base, pattern), `${base} ${pattern}`).toBeNull();
    }
  });

  it('compares the folders above the project as they are stored, and with each letter and its accent as one', () => {
    const [oneCharacter, twoCharacters] = ['é'.normalize('NFC'), 'é'.normalize('NFD')];
    const below = (folder: string, pattern: string) => leaveOutOfSearch([{ base: '/home/dev', pattern }], `/home/dev/${folder}/app`);
    for (const pattern of ['e*', `e*${twoCharacters}`]) {
      expect(below(`${twoCharacters}b${twoCharacters}`, `${pattern}/app/x.txt`), pattern).toEqual(['/x.txt']);
      expect(below(`${twoCharacters}b${twoCharacters}`, pattern), pattern).toBeNull();
    }
    expect(below(oneCharacter, 'e*')).toEqual([]);
    expect(below(oneCharacter, twoCharacters)).toBeNull();
    expect(below(twoCharacters, oneCharacter)).toBeNull();
    // A `\\` before what stands for itself changes nothing.
    expect(below(oneCharacter, `e\\${twoCharacters.slice(1)}`)).toBeNull();
  });

  it('is done at once with a pattern that can fit in a great many ways', () => {
    const [folder, deep] = ['a'.repeat(255), '/a'.repeat(20)];
    const started = performance.now();
    expect(leaveOutOfSearch([{ base: '/', pattern: `${'**/'.repeat(12)}b/x.txt` }], deep)).toContain('/**/b/x.txt');
    expect(leaveOutOfSearch([{ base: '/', pattern: `${'*a'.repeat(20)}*b/x.txt` }], `/${folder}`)).toEqual([]);
    expect(leaveOutOfSearch([{ base: '/', pattern: `${'*a'.repeat(20)}*/x.txt` }], `/${folder}`)).toEqual(['/x.txt']);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('leaves out every name that begins alike when programs read a set of characters differently', () => {
    // The last one is from alpha to alpha with an accent, which comes before it as one character.
    for (const set of ['[z-a]', '[!]', '[\\d]', '[\\]x]', '[[:alpha:]]', '[\u0391-\u0391\u0301]']) {
      expect(inProject('/home/dev/code/app', `/a${set}b/c`), set).toEqual(['/a*/c']);
      expect(inProject('/home/dev', `co${set}e/app/x.txt`), set).toEqual(['/x.txt']);
    }
  });
});
