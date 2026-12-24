import { expect, it } from 'vitest';

import { plainTextOf, readStyledLines } from './styledText';

const ESC = '\u001b';

it('reads the text of a capture with the style it is shown in, which holds until it changes, also on the next line', () => {
  const lines = readStyledLines(`${ESC}[1m›${ESC}[0m ${ESC}[2mAsk\nmore${ESC}[0;38;5;75m and${ESC}[39m so`);
  expect(lines.map(plainTextOf)).toEqual(['› Ask', 'more and so']);
  expect(lines[1]).toEqual([
    { text: 'more', style: { dim: true, foreground: null } },
    { text: ' and', style: { dim: false, foreground: '38;5;75' } },
    { text: ' so', style: { dim: false, foreground: null } },
  ]);
});

it('takes the numbers of a colour for no attributes: alone 2 means dim, and 0 or 22 end that', () => {
  const isDimAfter = (codes: string) => readStyledLines(`${codes}text`)[0]![0]!.style.dim;
  for (const colour of ['48;2;30;30;30', '48;5;2', '58;2;2;2;2', '38;2;238;238;238']) {
    expect(isDimAfter(`${ESC}[${colour}m`)).toBe(false);
  }
  for (const colour of ['48;2;0;22;0', '48;5;0', '58;5;22', '38;2;0;0;0']) {
    expect(isDimAfter(`${ESC}[2m${ESC}[${colour}m`)).toBe(true);
  }
});
