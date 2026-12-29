import { describe, expect, it } from 'vitest';

import { parseSpecialCommand } from './specialCommands.js';

describe('parseSpecialCommand', () => {
  it.each([
    { message: '/clear', expectedType: 'clear' },
    { message: '  /clear  ', expectedType: 'clear' },
    { message: '/compact', expectedType: 'compact' },
    { message: '/compact keep the summary', expectedType: 'compact' },
    { message: '/compact\tkeep the summary', expectedType: 'compact' },
    { message: '/compact\nkeep the summary', expectedType: 'compact' },
  ])('reads "$message" as a PiggerCode command', ({ message, expectedType }) => {
    expect(parseSpecialCommand(message).type).toBe(expectedType);
  });

  it.each([
    '/model',
    '/models',
    '/permissions',
    '/not-a-happier-command',
    'please run /compact later',
    'regular steering prompt',
  ])('leaves other text alone: %s', (message) => {
    expect(parseSpecialCommand(message).type).toBeNull();
  });
});
