/**
 * Whole screens recorded from the real Claude in tmux, by Claude version. A newer version gets a folder of its own; the
 * recordings here are never changed.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseClaudeScreenState, type ClaudeScreenState } from './screenState';

type ScenarioExpectation = Readonly<{ expect: Partial<ClaudeScreenState> }>;

// Each fixture file MUST have an entry here; the test fails if a fixture is undocumented.
const SCENARIOS_2_1_170: Readonly<Record<string, ScenarioExpectation>> = {
  idle: {
    expect: { inputBoxInteractive: true, generating: false, modeMarker: 'default' },
  },
  acceptEdits: {
    expect: { inputBoxInteractive: true, modeMarker: 'acceptEdits' },
  },
  planMode: {
    expect: { inputBoxInteractive: true, modeMarker: 'plan' },
  },
  autoMode: {
    expect: { inputBoxInteractive: true, modeMarker: 'auto' },
  },
  switchModelDialog: {
    expect: { switchModelDialogVisible: true, inputBoxInteractive: false },
  },
  queuedDuringGeneration: {
    expect: { generating: true, queuedMessageBannerVisible: true, inputBoxInteractive: false },
  },
  permissionPrompt: {
    expect: { permissionPromptVisible: true, inputBoxInteractive: false },
  },
  permissionEditor: {
    expect: { permissionEditorOpen: true, inputBoxInteractive: false },
  },
  trustFolder: {
    expect: { trustFolderPromptVisible: true, inputBoxInteractive: false },
  },
  modelConfirmation: {
    expect: { visibleModel: 'Sonnet 4.6', inputBoxInteractive: true },
  },
  effortConfirmation: {
    expect: { visibleEffort: 'high', inputBoxInteractive: true },
  },
  heavyResumeNonInteractive: {
    expect: { inputBoxInteractive: false, generating: false, modeMarker: null },
  },
};

// The `Change effort level?` dialog that `/effort <level>` opens on a conversation cached at a different effort, and the
// `Switch model?` wording of 2.1.173 ("Yes, switch to <model>").
const SCENARIOS_2_1_173: Readonly<Record<string, ScenarioExpectation>> = {
  effortChangeDialog: {
    expect: {
      effortChangeDialogVisible: true,
      effortChangeDialogTarget: 'high',
      inputBoxInteractive: false,
      generating: false,
    },
  },
  effortKeptAfterDecline: {
    expect: {
      effortChangeDialogVisible: false,
      latestEffortConfirmation: { kind: 'kept', level: 'low' },
      // Stale "Set effort level to …" rows linger above; the latest one wins.
      visibleEffort: 'low',
      inputBoxInteractive: true,
    },
  },
  effortSetAfterDialogConfirm: {
    expect: {
      effortChangeDialogVisible: false,
      latestEffortConfirmation: { kind: 'set', level: 'high' },
      visibleEffort: 'high',
      inputBoxInteractive: true,
    },
  },
  switchModelDialog: {
    expect: { switchModelDialogVisible: true, inputBoxInteractive: false },
  },
};

const MANIFESTS: Readonly<Record<string, Readonly<Record<string, ScenarioExpectation>>>> = {
  'claude-2.1.170': SCENARIOS_2_1_170,
  'claude-2.1.173': SCENARIOS_2_1_173,
};

for (const [claudeVersion, scenarios] of Object.entries(MANIFESTS)) {
  describe(`parseClaudeScreenState with recorded screens of ${claudeVersion}`, () => {
    const fixtureDir = join(__dirname, '__fixtures__', claudeVersion);
    const fixtureFiles = readdirSync(fixtureDir).filter((f) => f.endsWith('.txt'));

    it('has at least one fixture and every fixture is documented in the manifest', () => {
      expect(fixtureFiles.length).toBeGreaterThan(0);
      for (const file of fixtureFiles) {
        const scenario = file.replace(/\.txt$/, '');
        expect(scenarios[scenario], `undocumented fixture: ${file}`).toBeDefined();
      }
    });

    for (const [scenario, expectation] of Object.entries(scenarios)) {
      it(`parses ${scenario} with the expected flags`, () => {
        const raw = readFileSync(join(fixtureDir, `${scenario}.txt`), 'utf8');
        const state = parseClaudeScreenState(raw);

        expect(state).toMatchObject(expectation.expect);
      });
    }
  });
}
