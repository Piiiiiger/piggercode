import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { authenticateAndStartDaemon } from '../../src/testkit/uiE2e/authenticateAndStartDaemon';
import { collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';
import { readSignedInAccount } from '../../src/testkit/connectedAccounts';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { sessionListRow } from '../../src/testkit/uiE2e/sessionListRow';
import { spawnSessionFromDaemon } from '../../src/testkit/uiE2e/spawnSessionFromDaemon';

const run = createRunDirs({ runLabel: 'ui-e2e' });

type DraftMigrationItem = Readonly<{
  address?: Readonly<{ kind?: unknown; draftId?: unknown }>;
  expectedRevision?: unknown;
  content?: Readonly<{ t?: unknown }>;
}>;

type AccountMigrationRequest = Readonly<{
  toMode?: unknown;
  connectedServices?: unknown;
  sessionDrafts?: Readonly<{ items?: readonly DraftMigrationItem[] }>;
}>;

async function toggleAccountEncryptionMode(params: Readonly<{
  page: Page;
  uiBaseUrl: string;
  expectedMode: 'plain' | 'e2ee';
}>): Promise<AccountMigrationRequest> {
  await params.page.goto(`${params.uiBaseUrl}/settings/account`, { waitUntil: 'domcontentloaded' });
  await expect(params.page.getByTestId('settings-account-encryption-mode-switch')).toHaveCount(1, { timeout: 120_000 });
  const migrateOk = params.page.waitForResponse(
    (resp) =>
      new URL(resp.url()).pathname === '/v1/account/encryption/migrate' && resp.request().method() === 'POST' && resp.status() === 200,
    { timeout: 60_000 },
  );
  await params.page.getByTestId('settings-account-encryption-mode-switch').click();
  const migrateResp = await migrateOk;
  const migrationRequest = migrateResp.request().postDataJSON() as AccountMigrationRequest;
  const migrateJson = (await migrateResp.json()) as { success?: unknown; mode?: unknown };
  expect(migrateJson?.success).toBe(true);
  expect(migrateJson?.mode).toBe(params.expectedMode);
  expect(migrationRequest.toMode).toBe(params.expectedMode);
  return migrationRequest;
}

async function createNewSessionDraft(params: Readonly<{
  page: Page;
  uiBaseUrl: string;
  text: string;
}>): Promise<string> {
  const requestedDraftId = randomUUID();
  await gotoDomContentLoadedWithRetries(
    params.page,
    `${params.uiBaseUrl}/new?draftId=${encodeURIComponent(requestedDraftId)}&happier_hmr=0`,
    120_000,
  );
  const composer = params.page.getByTestId('new-session-composer-input');
  await expect(composer).toBeVisible({ timeout: 120_000 });
  await expect.poll(() => new URL(params.page.url()).searchParams.get('draftId'), { timeout: 60_000 })
    .toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  const draftId = new URL(params.page.url()).searchParams.get('draftId');
  if (!draftId) throw new Error('new-session draft route did not establish a draftId');
  expect(draftId).toBe(requestedDraftId);
  const mutation = params.page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/v1/account/session-drafts/mutate'
      && response.request().method() === 'POST'
      && response.status() === 200,
    { timeout: 60_000 },
  );
  await composer.fill(params.text);
  await composer.blur();
  await mutation;
  return draftId;
}

async function expectNewSessionDraftReadable(params: Readonly<{
  page: Page;
  uiBaseUrl: string;
  draftId: string;
  text: string;
}>): Promise<void> {
  await gotoDomContentLoadedWithRetries(
    params.page,
    `${params.uiBaseUrl}/new?draftId=${encodeURIComponent(params.draftId)}&happier_hmr=0`,
    120_000,
  );
  await expect(params.page.getByTestId('new-session-composer-input')).toHaveValue(params.text, { timeout: 60_000 });
}

/** The keys `authenticateAndStartDaemon` stored go along; the sessions started afterwards run with them. */
function expectApiKeysMigrated(request: AccountMigrationRequest, kind: 'plain' | 'sealed'): void {
  const expectedCredentialRevision = expect.stringMatching(/^csr_/);
  expect(request.connectedServices).toMatchObject({
    action: 'migrate',
    credentials: expect.arrayContaining([
      expect.objectContaining({ serviceId: 'anthropic', kind, expectedCredentialRevision }),
      expect.objectContaining({ serviceId: 'openai', kind, expectedCredentialRevision }),
    ]),
  });
}

function expectCompleteDraftMigration(params: Readonly<{
  request: AccountMigrationRequest;
  draftIds: readonly string[];
  envelope: 'plain' | 'encrypted';
}>): void {
  const items = params.request.sessionDrafts?.items;
  expect(items).toHaveLength(params.draftIds.length);
  expect(new Set(items?.map((item) => item.address?.draftId))).toEqual(new Set(params.draftIds));
  for (const item of items ?? []) {
    expect(item.address?.kind).toBe('newSession');
    expect(item.expectedRevision).toEqual(expect.any(Number));
    expect(item.content?.t).toBe(params.envelope);
  }
}

test.describe('ui e2e: encryption opt-out mode switching', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('encryption-optout-mode-switch-suite');
  const cliHomeDir = resolve(join(suiteDir, 'cli-home'));

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;

  test.beforeAll(async () => {
    const uiWebEnv = {
      ...process.env,
      EXPO_PUBLIC_DEBUG: '1',
      EXPO_PUBLIC_HAPPY_SERVER_URL: server?.baseUrl ?? '',
      EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}`,
      PIGGERCODE_E2E_UI_WEB_MODE: 'export',
      PIGGERCODE_E2E_UI_WEB_EXPORT_TIMEOUT_MS: process.env.PIGGERCODE_E2E_UI_WEB_EXPORT_TIMEOUT_MS ?? '900000',
      PIGGERCODE_E2E_UI_WEB_EXPORT_FALLBACK_TO_METRO: '0',
      PIGGERCODE_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS: process.env.PIGGERCODE_E2E_UI_WEB_SCRIPT_FETCH_TIMEOUT_MS ?? '480000',
    };
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiWebEnv));
    await mkdir(cliHomeDir, { recursive: true });

    server = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      extraEnv: {
        // Keep web create-account stable (binding signature is not reliably available on web).
        PIGGERCODE_BUILD_FEATURES_DENY: 'sharing.contentKeys',
        PIGGERCODE_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
        PIGGERCODE_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        PIGGERCODE_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
        PIGGERCODE_FEATURE_SESSIONS_DRAFTS__ENABLED: '1',
      },
    });

    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        ...uiWebEnv,
        EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
      },
    });

    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await ui?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  test('switches modes and keeps old sessions readable (e2ee → plain → e2ee)', { tag: "@smoke" }, async ({ page }, testInfo) => {
    // Auth, daemon, CLI, and browser phases enforce their own deadlines throughout this composed scenario.
    test.setTimeout(0);
    if (!server || !ui) throw new Error('missing server/ui fixtures');
    if (!uiBaseUrl) throw new Error('missing ui base url');

    const testDir = resolve(join(suiteDir, 't1-mode-switch'));
    await mkdir(testDir, { recursive: true });

    const diagnostics = collectBrowserDiagnostics({ page });

    let daemon: StartedDaemon | null = null;
    let thrown: unknown = null;
    try {
      daemon = await authenticateAndStartDaemon({
        page,
        testDir,
        cliHomeDir,
        serverUrl: server.baseUrl,
        uiBaseUrl,
        extraEnv: { PIGGERCODE_CLAUDE_PATH: fakeClaudeFixturePath() },
      });

      const draftAText = `account-mode draft A ${run.runId}`;
      const draftBText = `account-mode draft B ${run.runId}`;
      const draftAId = await createNewSessionDraft({ page, uiBaseUrl, text: draftAText });
      const draftBId = await createNewSessionDraft({ page, uiBaseUrl, text: draftBText });
      expect(draftBId).not.toBe(draftAId);

      // The list names a session after its folder, which only a readable session shows.
      const startSession = async (name: string): Promise<{ id: string; name: string }> => {
        const directory = join(testDir, name);
        await mkdir(directory, { recursive: true });
        return { id: await spawnSessionFromDaemon({ daemon: daemon!, directory }), name };
      };
      const expectSessionsReadable = async (sessions: ReadonlyArray<{ id: string; name: string }>): Promise<void> => {
        await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/?happier_hmr=0`, 120_000);
        for (const session of sessions) {
          await expect(sessionListRow(page, session.id)).toContainText(session.name, { timeout: 120_000 });
        }
      };
      const encryptionOf = async (sessionId: string) => {
        const { token } = await readSignedInAccount({ serverBaseUrl: server!.baseUrl, cliHomeDir });
        return (await fetchSessionV2(server!.baseUrl, token, sessionId)).encryptionMode;
      };

      const encrypted = await startSession('started-encrypted');
      expect(await encryptionOf(encrypted.id)).toBe('e2ee');
      await expectSessionsReadable([encrypted]);

      const migrationToPlain = await toggleAccountEncryptionMode({ page, uiBaseUrl, expectedMode: 'plain' });
      // Converting Machine content retires its previous daemon encryption context.
      daemon = await daemon.restart();
      expectApiKeysMigrated(migrationToPlain, 'plain');
      expectCompleteDraftMigration({
        request: migrationToPlain,
        draftIds: [draftAId, draftBId],
        envelope: 'plain',
      });
      await expectNewSessionDraftReadable({ page, uiBaseUrl, draftId: draftAId, text: draftAText });
      await expectNewSessionDraftReadable({ page, uiBaseUrl, draftId: draftBId, text: draftBText });

      const plain = await startSession('started-plain');
      expect(await encryptionOf(plain.id)).toBe('plain');
      await expectSessionsReadable([encrypted, plain]);

      const migrationToE2ee = await toggleAccountEncryptionMode({ page, uiBaseUrl, expectedMode: 'e2ee' });
      daemon = await daemon.restart();
      expectApiKeysMigrated(migrationToE2ee, 'sealed');
      expectCompleteDraftMigration({
        request: migrationToE2ee,
        draftIds: [draftAId, draftBId],
        envelope: 'encrypted',
      });
      await expectNewSessionDraftReadable({ page, uiBaseUrl, draftId: draftAId, text: draftAText });
      await expectNewSessionDraftReadable({ page, uiBaseUrl, draftId: draftBId, text: draftBText });

      const encryptedAgain = await startSession('started-encrypted-again');
      expect(await encryptionOf(encryptedAgain.id)).toBe('e2ee');
      await expectSessionsReadable([encrypted, plain, encryptedAgain]);
    } catch (error) {
      thrown = error;
      throw error;
    } finally {
      await daemon?.stop().catch(() => {});
      if (thrown) {
        await testInfo.attach('browser-diagnostics.md', { body: diagnostics(), contentType: 'text/markdown' });
      }
    }
  });
});
