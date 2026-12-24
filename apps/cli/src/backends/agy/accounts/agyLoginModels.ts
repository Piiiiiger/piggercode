import { isAgyModelOffered } from '@/backends/agy/models/agyModelEffort';
import type { AgyListedModel } from '@/backends/agy/models/listAgyModels';

import { createAgyReadBackoff } from './agyReadBackoff';

/** A login agy can be asked on: its folder (null for agy's own home) and which login of that name it is. */
export type AgyModelsLogin = Readonly<{ accountId: string; homeDir: string | null; entry: string | null }>;

/** How long a login's list stands for those who only show or offer models before agy is asked again. */
export const AGY_LOGIN_MODELS_MAX_AGE_MS = 24 * 60 * 60_000;

/** `unknown`: agy never answered on the login, or its last answer lacks the model and could not be renewed. */
export type AgyModelOffer = 'offered' | 'not_offered' | 'unknown';

export type AgyLoginModelList = Readonly<{
  models: readonly AgyListedModel[];
  readAtMs: number;
  /** agy was asked again since and did not answer. */
  renewFailed: boolean;
}>;

export type AgyLoginModels = Readonly<{
  /** The models agy last listed on the login; null when it never answered there. */
  known: (login: AgyModelsLogin) => AgyLoginModelList | null;
  /** Whether the login offers the model (`planAgyModelRequest`), from what is known. */
  offer: (login: AgyModelsLogin, requiredModelId: string) => AgyModelOffer;
  /**
   * Asks agy for the models of these logins, all at once: of those with no list yet or, with `maxAgeMs`, a list at
   * least that old. A login agy did not answer on rests first (`agyReadBackoff.ts`). `force` asks on every one.
   */
  read: (logins: readonly AgyModelsLogin[], options?: Readonly<{ maxAgeMs?: number; force?: boolean }>) => Promise<void>;
}>;

/**
 * The one record of which models each agy login offers. What a login offers depends on its Google plan, and agy starts
 * on its default model when a login lacks the one asked for, so the choice of logins and the model picker read it here.
 * It lasts as long as the process.
 */
export function createAgyLoginModels(params: Readonly<{
  /** Runs `agy models` on the login; null when agy did not answer. It always ends. */
  readModels: (login: AgyModelsLogin) => Promise<readonly AgyListedModel[] | null>;
  now?: () => number;
}>): AgyLoginModels {
  const now = params.now ?? Date.now;
  const lists = new Map<string, AgyLoginModelList>();
  const reading = new Map<string, Promise<void>>();
  const backoff = createAgyReadBackoff(now);
  const keyOf = (login: AgyModelsLogin): string => `${login.accountId}\0${login.entry ?? ''}`;

  const ask = async (login: AgyModelsLogin): Promise<void> => {
    const key = keyOf(login);
    const models = await params.readModels(login);
    if (models) {
      lists.set(key, { models, readAtMs: now(), renewFailed: false });
      backoff.worked(key);
      return;
    }
    const last = lists.get(key);
    if (last) lists.set(key, { ...last, renewFailed: true });
    backoff.failed(key);
  };

  const known: AgyLoginModels['known'] = (login) => lists.get(keyOf(login)) ?? null;

  return {
    known,
    offer: (login, requiredModelId) => {
      const list = known(login);
      if (!list) return 'unknown';
      if (isAgyModelOffered(requiredModelId, list.models)) return 'offered';
      return list.renewFailed ? 'unknown' : 'not_offered';
    },
    read: async (logins, options = {}) => {
      await Promise.all(logins.map((login) => {
        const key = keyOf(login);
        const running = reading.get(key);
        if (running) return running;
        const list = lists.get(key);
        const isDue = !list || (options.maxAgeMs !== undefined && now() - list.readAtMs >= options.maxAgeMs);
        if (!options.force && (!isDue || backoff.isResting(key))) return undefined;
        const read = ask(login).finally(() => reading.delete(key));
        reading.set(key, read);
        return read;
      }));
    },
  };
}
