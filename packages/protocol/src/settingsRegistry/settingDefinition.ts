import type { input as ZodInput, ZodTypeAny } from 'zod';

export type SettingStorageScope = 'account' | 'local';

export type SettingDefinition<TSchema extends ZodTypeAny = ZodTypeAny> = Readonly<{
  schema: TSchema;
  default: ZodInput<TSchema>;
  description: string;
  storageScope: SettingStorageScope;
}>;

export type SettingDefinitionMap = Readonly<Record<string, SettingDefinition<ZodTypeAny>>>;

type SettingDefinitionInput<TSchema extends ZodTypeAny = ZodTypeAny> = Readonly<{
  schema: TSchema;
  default: ZodInput<TSchema>;
  description: string;
  storageScope: SettingStorageScope | string;
}>;

type NormalizedSettingDefinition<TValue extends SettingDefinitionInput<ZodTypeAny>> =
  SettingDefinition<Extract<TValue['schema'], ZodTypeAny>>;

export function defineSettingDefinitions<
  const TDefinitions extends Readonly<Record<string, SettingDefinitionInput<ZodTypeAny>>>
>(
  definitions: TDefinitions,
): { readonly [TKey in keyof TDefinitions]: NormalizedSettingDefinition<TDefinitions[TKey]> } {
  return definitions as unknown as { readonly [TKey in keyof TDefinitions]: NormalizedSettingDefinition<TDefinitions[TKey]> };
}
