import type { output as ZodOutput, ZodTypeAny } from 'zod';

import type { SettingDefinition, SettingDefinitionMap } from './settingDefinition.js';

type SettingShape<TDefinitions extends SettingDefinitionMap> = {
  [TKey in keyof TDefinitions]: TDefinitions[TKey]['schema'];
};

type SettingDefaults<TDefinitions extends SettingDefinitionMap> = {
  [TKey in keyof TDefinitions]: ZodOutput<TDefinitions[TKey]['schema']>;
};

export type SettingArtifacts<TDefinitions extends SettingDefinitionMap> = Readonly<{
  definitions: TDefinitions;
  shape: SettingShape<TDefinitions>;
  defaults: SettingDefaults<TDefinitions>;
}>;

function parseSettingDefault<TDefinition extends SettingDefinition<ZodTypeAny>>(
  key: string,
  definition: TDefinition,
): ZodOutput<TDefinition['schema']> {
  if (!definition?.schema || typeof (definition.schema as any).safeParse !== 'function') {
    throw new Error(`Invalid schema for setting "${key}"`);
  }
  const parsedDefault = definition.schema.safeParse(definition.default);
  if (!parsedDefault.success) {
    throw new Error(`Invalid default for setting "${key}"`);
  }

  return parsedDefault.data as ZodOutput<TDefinition['schema']>;
}

export function buildSettingArtifacts<TDefinitions extends SettingDefinitionMap>(
  definitions: TDefinitions,
): SettingArtifacts<TDefinitions> {
  const shape = {} as SettingShape<TDefinitions>;
  const defaults = {} as SettingDefaults<TDefinitions>;

  for (const key of Object.keys(definitions) as Array<keyof TDefinitions>) {
    const definition = definitions[key];
    shape[key] = definition.schema;
    defaults[key] = parseSettingDefault(String(key), definition);
  }

  return { definitions, shape, defaults };
}
