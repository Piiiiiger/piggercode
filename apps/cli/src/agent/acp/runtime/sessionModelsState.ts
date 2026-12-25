function normalizeOptionToken(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase().replace(/[\s_-]+/g, '-')
    : typeof value === 'number' && Number.isFinite(value) ? String(value)
    : typeof value === 'boolean' ? String(value)
    : '';
}

export function isAcpModelScopedConfigOption(option: Readonly<{
  id?: unknown;
  name?: unknown;
  category?: unknown;
}>): boolean {
  const category = normalizeOptionToken(option.category);
  if (category === 'model-config' || category === 'model-option' || category === 'thought-level') return true;

  const id = normalizeOptionToken(option.id);
  const name = normalizeOptionToken(option.name);
  return id === 'reasoning-effort'
    || id === 'reasoning'
    || id === 'effort'
    || id === 'thought-level'
    || id === 'service-tier'
    || id === 'fast'
    || id === 'thinking'
    || id === 'context'
    || id === 'context-size'
    || id === 'context-window'
    || name === 'reasoning-effort'
    || name === 'reasoning'
    || name === 'thought-level'
    || name === 'thinking'
    || name === 'fast'
    || name === 'context';
}

/** Current-session options are authoritative only for the observed model. */
export function applyObservedAcpModelOptions<
  TOption extends Readonly<{ id: string }>,
  TModel extends Readonly<{ id: string; modelOptions?: ReadonlyArray<TOption> }>,
>(
  models: ReadonlyArray<TModel>,
  currentModelId: unknown,
  observedOptions: ReadonlyArray<TOption>,
  previousModels: ReadonlyArray<TModel> = [],
): TModel[] {
  const previousById = new Map(previousModels.map((model) => [model.id, model]));
  const catalogModels = models.map((model) => {
    if (model.id === 'default') return model;
    const previous = previousById.get(model.id);
    return previous ? { ...previous, ...model } : model;
  });
  return catalogModels.map((model) => {
    if (model.id === 'default' || model.id !== currentModelId) return model;
    return { ...model, modelOptions: observedOptions.length > 0 ? [...observedOptions] : undefined };
  });
}
