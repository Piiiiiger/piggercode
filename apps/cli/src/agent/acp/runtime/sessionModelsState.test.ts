import { describe, expect, it } from 'vitest';

import { applyObservedAcpModelOptions } from './sessionModelsState';


describe('applyObservedAcpModelOptions', () => {
  it('uses current-session choices without retaining stale choices or changing other models', () => {
    const catalogEffort = { id: 'reasoning_effort', currentValue: 'high',
      options: [{ value: 'medium' }, { value: 'high' }] };
    const observedEffort = { id: 'reasoning_effort', currentValue: 'medium', options: [{ value: 'medium' }] };
    const thinking = { id: 'thinking', currentValue: 'on', options: [{ value: 'on' }] };
    const models = [
      { id: 'default' },
      { id: 'model-a', modelOptions: [catalogEffort, thinking] },
      { id: 'model-b', modelOptions: [catalogEffort] },
    ];
    expect(applyObservedAcpModelOptions(models, 'model-a', [observedEffort])).toEqual([
      { id: 'default' },
      { id: 'model-a', modelOptions: [observedEffort] },
      { id: 'model-b', modelOptions: [catalogEffort] },
    ]);
    expect(applyObservedAcpModelOptions(models, 'unknown-model', [observedEffort])).toEqual(models);
  });
});
