import { describe, expect, it } from 'vitest';

import {
  MachineReplacementFieldsSchema,
  MachineReplacementReasonSchema,
} from './machineReplacement.js';

describe('machine replacement protocol', () => {
  it('parses explicit replacement intent and keeps replacement terminology', () => {
    expect(MachineReplacementReasonSchema.parse('reauth')).toBe('reauth');
    expect(MachineReplacementFieldsSchema.parse({
      replacesMachineId: 'machine-old',
      replacementReason: 'rotation',
    })).toEqual({
      replacesMachineId: 'machine-old',
      replacementReason: 'rotation',
    });
  });

});
