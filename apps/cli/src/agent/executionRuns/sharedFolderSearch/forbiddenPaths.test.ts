import { describe, expect, it } from 'vitest';

import { leaveOutOfSearch } from './forbiddenPaths';

const inProject = (base: string, pattern: string) => leaveOutOfSearch([{ base, pattern }], '/home/dev/code/app');

describe('what a search in a project leaves out', () => {
  it('counts each pattern from the project, whichever folder it is written for', () => {
    expect(inProject('/home/dev/code/app', '/secrets')).toEqual(['/secrets']);
    expect(inProject('/home/dev/code/app/lib', '**/*.key')).toEqual(['/lib/**/*.key']);
    expect(inProject('/home/dev', 'code/*/secrets')).toEqual(['/secrets']);
    expect(inProject('/home/dev', '**/app/x.txt')).toEqual(['/x.txt', '/**/app/x.txt']);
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

  it('takes a set of characters it cannot read for any text', () => {
    expect(inProject('/home/dev/code/app', '/a[z-a]b')).toEqual(['/a*b']);
    expect(inProject('/home/dev/code/app', '/a[\\]x]b')).toEqual(['/a*x\\]b']);
  });
});
