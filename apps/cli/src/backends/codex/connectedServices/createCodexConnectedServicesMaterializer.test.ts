import { access, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parse } from 'smol-toml';
import { describe, expect, it } from 'vitest';
import { buildConnectedServiceCredentialRecord } from '@piggercode/protocol';

import type { ApiClient } from '@/api/api';
import { createConnectedServiceGroupMutationCurrentnessValidator } from '@/daemon/connectedServices/credentials/createConnectedServiceGroupMutationCurrentnessValidator';
import type { ConnectedServicesProviderMaterializerInput } from '@/daemon/connectedServices/materialize/providerMaterializerTypes';
import { resolveConnectedServiceSelectionHomeDir } from '@/daemon/connectedServices/homes/resolveConnectedServiceHomeDir';
import { createCodexConnectedServicesMaterializer } from './createCodexConnectedServicesMaterializer';
import { writeCodexAuthStoreFile } from './writeCodexAuthStoreFile';

describe('createCodexConnectedServicesMaterializer', () => {
  it('leaves current pool credentials untouched when the authoritative group target is unavailable', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-codex-group-currentness-'));
    const record = buildConnectedServiceCredentialRecord({
      now: 1_000,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'stale-access', refreshToken: 'stale-refresh', idToken: 'id',
        providerAccountId: 'acct', providerEmail: null, scope: null, tokenType: null,
      },
    });
    const selection = {
      kind: 'group', serviceId: 'openai-codex', groupId: 'team', activeProfileId: 'work',
      fallbackProfileId: 'work', generation: 7, credentialRevision: null, record, policy: null,
    } as const;
    const rootDir = resolveConnectedServiceSelectionHomeDir({
      activeServerDir, serviceId: 'openai-codex', agentId: 'codex', fallbackProfileId: 'work', selection,
    });
    const codexHome = join(rootDir, 'codex-home');
    if (record.kind !== 'oauth') throw new Error('Expected OAuth fixture');
    await writeCodexAuthStoreFile({ codexHome, record: buildConnectedServiceCredentialRecord({
      ...record, now: 2_000, oauth: { ...record.oauth, raw: null, accessToken: 'current-access', refreshToken: 'current-refresh' },
    }) });
    const previousAuth = await readFile(join(codexHome, 'auth.json'), 'utf8');
    const previousProjection = await readFile(join(codexHome, '.happier-auth-projection.json'), 'utf8');

    // Only the remote API boundary is replaced; the canonical currentness reader remains real.
    const api = { getConnectedServiceAuthGroup: async () => null } as unknown as ApiClient;
    const result = await createCodexConnectedServicesMaterializer()({
      agentId: 'codex', activeServerDir, rootDir: join(activeServerDir, 'disposable-attempt'),
      recordsByServiceId: new Map([['openai-codex', record]]),
      selectionsByServiceId: new Map([['openai-codex', selection]]),
      processEnv: { CODEX_HOME: join(activeServerDir, 'user-codex') },
      sessionStateMode: 'existing', cleanupRoot: () => {},
      validateGroupMutationCurrentness: createConnectedServiceGroupMutationCurrentnessValidator({
        api, credentials: { token: 'fixture', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
      }),
    });
    expect(await readFile(join(codexHome, 'auth.json'), 'utf8')).toBe(previousAuth);
    expect(await readFile(join(codexHome, '.happier-auth-projection.json'), 'utf8')).toBe(previousProjection);
    expect(result?.diagnostics).toContainEqual(expect.objectContaining({
      severity: 'blocking', reason: 'authoritative_group_target_changed_before_materialization',
    }));
  });

  it('gives a probe a temporary home without the refresh token, so the probe can never rotate the login', async () => {
    const activeServerDir = await mkdtemp(join(tmpdir(), 'happier-codex-probe-home-'));
    const probeRoot = join(activeServerDir, 'probe-attempt');
    const record = buildConnectedServiceCredentialRecord({
      now: 1_000,
      serviceId: 'openai-codex',
      profileId: 'work',
      kind: 'oauth',
      expiresAt: null,
      oauth: {
        accessToken: 'access', refreshToken: 'live-refresh', idToken: 'id',
        providerAccountId: 'acct', providerEmail: null, scope: null, tokenType: null,
      },
    });

    const result = await createCodexConnectedServicesMaterializer()({
      agentId: 'codex', activeServerDir, rootDir: probeRoot,
      recordsByServiceId: new Map([['openai-codex', record]]),
      processEnv: { CODEX_HOME: join(activeServerDir, 'user-codex') },
      materializationPurpose: 'probe', cleanupRoot: () => {},
    });

    expect(result?.env.CODEX_HOME).toBe(join(probeRoot, 'codex-home'));
    const auth = JSON.parse(await readFile(join(probeRoot, 'codex-home', 'auth.json'), 'utf8')) as {
      tokens: { access_token: string; refresh_token: string };
    };
    expect(auth.tokens.access_token).toBe('access');
    expect(auth.tokens.refresh_token).toBe('');
  });

  describe('with an API key account', () => {
    const record = buildConnectedServiceCredentialRecord({
      now: 1_000, serviceId: 'openai', profileId: 'work', kind: 'token',
      token: { token: 'sk-work', providerAccountId: null, providerEmail: null },
    });
    const team = {
      kind: 'group', serviceId: 'openai', groupId: 'team', activeProfileId: 'work',
      fallbackProfileId: 'work', generation: 3, credentialRevision: null, record, policy: null,
    } as const;

    /** A computer whose own Codex is signed in, goes through a gateway and has a key in its environment. */
    async function materialize(input: Partial<ConnectedServicesProviderMaterializerInput>) {
      const root = await mkdtemp(join(tmpdir(), 'codex-key-account-'));
      const userHome = join(root, 'user-codex');
      await mkdir(userHome);
      await writeFile(join(userHome, 'auth.json'), '{"auth_mode":"chatgpt","tokens":{"access_token":"computer"}}');
      await writeFile(join(userHome, 'config.toml'), 'model = "gpt-6.1-sol"\nopenai_base_url = "https://gateway.example.test/v1"\n');
      const result = await createCodexConnectedServicesMaterializer()({
        agentId: 'codex', activeServerDir: root, rootDir: join(root, 'attempt'),
        recordsByServiceId: new Map([['openai', record]]),
        processEnv: { CODEX_HOME: userHome, OPENAI_API_KEY: 'sk-computer' }, cleanupRoot: () => {},
        ...input,
      });
      return { root, userHome, result, accountHomes: join(root, 'daemon', 'connected-services', 'homes', 'openai') };
    }

    it.each<[string, Partial<ConnectedServicesProviderMaterializerInput>, string]>([
      ['its own home', {}, 'daemon/connected-services/homes/openai/work/codex/codex-home'],
      ['the home of its pool', { selectionsByServiceId: new Map([['openai', team]]) }, 'daemon/connected-services/homes/openai/__groups/team/codex/codex-home'],
      ['a temporary home for a look-up', { materializationPurpose: 'probe' }, 'attempt/codex-home'],
    ])('signs Codex in with the key, in %s, and sends it only to OpenAI', async (_name, input, expectedHome) => {
      const { root, userHome, result } = await materialize(input);
      const codexHome = join(root, expectedHome);

      // The conversations stay with the user's; the key itself is in no environment.
      expect(result?.env).toEqual({ CODEX_HOME: codexHome, CODEX_SQLITE_HOME: userHome });
      const authFile = join(codexHome, 'auth.json');
      expect(JSON.parse(await readFile(authFile, 'utf8'))).toEqual({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-work' });
      expect((await stat(authFile)).mode & 0o777).toBe(0o600);
      const config = parse(await readFile(join(codexHome, 'config.toml'), 'utf8'));
      expect(config).toMatchObject({ model: 'gpt-6.1-sol', cli_auth_credentials_store: 'file' });
      expect(config).not.toHaveProperty('openai_base_url');
    });

    it('writes no key once the pool has moved on, and names the pool', async () => {
      const asked: unknown[] = [];
      const { accountHomes, result } = await materialize({
        selectionsByServiceId: new Map([['openai', team]]),
        validateGroupMutationCurrentness: async (target) => {
          asked.push(target);
          return { current: false };
        },
      });
      expect(asked).toEqual([{ serviceId: 'openai', groupId: 'team', profileId: 'work', generation: 3, credentialRevision: null }]);
      expect(result?.diagnostics).toEqual([expect.objectContaining({ severity: 'blocking', serviceId: 'openai' })]);
      await expect(access(join(accountHomes, '__groups', 'team', 'codex', 'codex-home', 'auth.json'))).rejects.toThrow(/ENOENT/u);
    });
  });
});
