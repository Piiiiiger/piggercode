/**
 * `piggercode setup` — the guided first run.
 *
 * Fresh interactive installs hand off here after the binary is ready. This asks
 * the one question the client cannot answer for itself: where the relay lives.
 * Everything else delegates to commands that already exist.
 *
 * The decision logic lives in `./setupPlan` so it can be tested without a
 * terminal; this file owns prompting and delegation only.
 */

import { hostname } from 'node:os';

import {
    AGENT_IDS,
    AGENTS_CORE,
    DEFAULT_AGENT_ID,
    getProviderCliRuntimeSpec,
    type AgentId,
} from '@piggercode/agents';
import {
    cmd,
    createSetupChoicePrompt,
    createStepPrinter,
    definitionList,
    errorFrame,
    gray,
    info,
    neutral,
    ok,
    renderSetupWelcome,
    sectionTitle,
    warn,
} from '@piggercode/cli-common/output';
import {
    resolveTailscaleInstallStrategy,
    type TailscaleStatusSnapshot,
} from '@piggercode/cli-common/tailscale';

import { resolveActiveServerAuthReadiness } from '@/auth/resolveActiveServerAuthReadiness';
import type { CommandContext } from '@/cli/commandRegistry';
import { reloadConfiguration } from '@/configuration';
import { inspectDaemonRunningStateAndCleanupStaleState, readDaemonRelayConnection } from '@/daemon/controlClient';
import { describeMissingRelayConnection, RELAY_CONNECTION_ADVICE, type RelayConnection } from '@/daemon/relayConnection';
import { readDaemonStartWaitPollMs, readDaemonStartWaitTimeoutMs } from '@/daemon/startupWaitDefaults';
import { waitForDaemonRunningWithinBudget } from '@/daemon/waitForDaemonRunningWithinBudget';
import { readTailscaleStatusSnapshot } from '@/integrations/tailscale/tailscaleStatus';
import { isTmuxAvailable } from '@/integrations/tmux';
import { resolveProviderCliCommand } from '@/runtime/managedTools/providerCliResolution';
import { invokeProviderCliInstall } from '@/runtime/managedTools/invokeProviderCliInstall';
import { runProviderCliInstallStep } from '@/runtime/managedTools/providerCliInstallStep';
import { getActiveServerProfile } from '@/server/serverProfiles';
import { isLoopbackServerHost } from '@/server/serverUrlClassification';
import { promptConfirmYesNo } from '@/terminal/prompts/promptConfirmYesNo';
import { isInteractiveTerminal, promptInput } from '@/terminal/prompts/promptInput';
import { promptMultipleChoice } from '@/terminal/prompts/promptMultipleChoice';
import { promptMultipleSelection } from '@/terminal/prompts/promptMultipleChoice';
import { openBrowser } from '@/ui/openBrowser';
import { spawnHappyCLI } from '@/utils/spawnHappyCLI';

import { defaultNameFromUrl } from './server/commandUtilities';
import { BUILTIN_RELAY } from '@/server/builtinRelay';
import {
    DEFER_SERVER_SELECTION_FOLLOW_UP_ENV,
    resolveServerSelectionBackgroundServiceOutcomeForCurrentRelay,
} from './backgroundServiceFollowUp';
import {
    buildSetupPlan,
    parseSetupArgs,
    type SetupAutonomy,
    type SetupRelayReachability,
    type SetupRelaySelection,
    type SetupStep,
} from './setupPlan';

/**
 * What setup hands its children when nobody is watching.
 *
 * `isInteractiveTerminal()` answers from the controlling terminal, and a script
 * that runs `piggercode setup --yes` from a shell still has one — so a child left
 * to decide for itself will happily prompt for a relay profile name nobody is
 * going to type. `PIGGERCODE_NONINTERACTIVE=1` is the signal the installers
 * already use to mean exactly this, and the CLI's one reader of it is
 * `isInteractiveTerminal()`, so setting it here settles every child at once.
 */
const UNATTENDED_CHILD_ENV: NodeJS.ProcessEnv = { PIGGERCODE_NONINTERACTIVE: '1' };

const HELP = `piggercode setup — connect this computer to your PiggerCode account

Usage:
  piggercode setup [options]

Options:
  --this-computer         Install and use a relay on this computer
  --relay <url>           Use a relay you already run
${BUILTIN_RELAY.configured ? `  --cloud                 Use the built-in relay (${BUILTIN_RELAY.name}) without being asked\n` : ''}\
  --yes                   Ask nothing. Every step that needs no answer runs. On a
                          computer that is not signed in yet, setup then stops at
                          signing in, which has to be approved on your phone or
                          in a browser, names the command that finishes it, and
                          exits non-zero. Name the relay too: setup never picks
                          one for you.
  --non-interactive       Change nothing. Setup says what it would need and exits
                          non-zero. Also how setup reads PIGGERCODE_NONINTERACTIVE=1
                          and a run with no terminal at all.
  -h, --help              Show this help

Setup asks where your relay runs, installs the background service that keeps this
computer connected, and signs you in. Your account lives on the relay you choose.
`;

async function listInstalledAgentIds(): Promise<AgentId[]> {
    const installed: AgentId[] = [];
    for (const agentId of AGENT_IDS) {
        try {
            if (resolveProviderCliCommand(agentId, {})) installed.push(agentId);
        } catch {
            // A resolver failure means "not usable here", which is what we asked.
        }
    }
    return installed;
}

async function readActiveRelayUrl(): Promise<string | null> {
    const profile = await getActiveServerProfile().catch(() => null);
    const url = String(profile?.serverUrl ?? '').trim();
    return url || null;
}

/**
 * What is left to do, stated per Tailscale state.
 *
 * `relay host install` already settles which address the relay profile uses and
 * warns when that address is local-only. What it never says is anything about
 * Tailscale itself — especially that an installed-but-stopped Tailscale is why no
 * tailnet address was on offer. That is the gap this fills, so nothing here
 * restates or second-guesses the address the install chose.
 */
async function printRelayReachabilityNextSteps(reachability: SetupRelayReachability): Promise<void> {
    const relayUrl = await readActiveRelayUrl();

    console.log('');
    if (relayUrl && !isLoopbackServerHost(relayUrl)) {
        console.log(ok(`This relay is ready at ${relayUrl}.`));
        console.log('');
        return;
    }

    console.log(warn('This relay is reachable from this computer only.'));
    if (reachability.kind === 'tailscaleNotRunning') {
        console.log(gray('  Tailscale is installed here but not running, so your tailnet addresses have'));
        console.log(gray('  nothing behind them. Start it and re-run the install to publish this relay:'));
        console.log('');
        console.log(`    ${cmd('tailscale up')}`);
        console.log(`    ${cmd('piggercode relay host install')}`);
        console.log('');
        return;
    }
    if (reachability.kind === 'tailnet') {
        console.log(gray('  Tailscale is running, but the relay was not published on it. Re-run the'));
        console.log(gray('  canonical install command to retry or review the Tailscale result:'));
        console.log('');
        console.log(`    ${cmd('piggercode relay host install')}`);
        console.log('');
        return;
    }
    console.log(gray('  If you already have an HTTPS address for it, point PiggerCode at that:'));
    console.log('');
    console.log(`    ${cmd('piggercode server add --server-url https://relay.example.com --use')}`);
    console.log('');
}

/**
 * Offer, never assume. Installing a VPN on someone's machine is not a detail to
 * slip into a setup flow, so the default is "no".
 */
async function offerTailscaleSetup(): Promise<void> {
    const wanted = await promptConfirmYesNo(
        'Set up Tailscale now? It gives this computer a private address your phone can reach.',
        { default: 'no' },
    );
    if (!wanted) {
        console.log(neutral('Skipped. Setup continues; you can do this any time.'));
        return;
    }

    const strategy = resolveTailscaleInstallStrategy(process.platform);
    console.log('');
    if (strategy.kind === 'downloadAndLaunch') {
        console.log(info(`Opening ${strategy.docsUrl}`));
        const opened = await openBrowser(strategy.docsUrl);
        if (!opened) {
            console.log(gray('  Open that page to download and install Tailscale.'));
        }
    } else {
        // There is no installer this CLI owns on this platform, and package
        // managers differ per distribution. The docs page beats pretending.
        console.log(info(`Install Tailscale for this platform: ${strategy.docsUrl}`));
    }

    console.log('');
    console.log(gray('Then, once it is installed and signed in, let the relay installer publish'));
    console.log(gray('and select the address through the same checked path setup uses:'));
    console.log('');
    console.log(`    ${cmd('tailscale up')}`);
    console.log(`    ${cmd('piggercode relay host install')}`);
    console.log('');
}

/**
 * How long setup waits for the sign-in to be approved before handing the
 * terminal back.
 *
 * Long enough to unlock a phone, open the app and approve; short enough that a
 * browser that never opened does not leave an installer-invoked setup holding a
 * terminal nobody is watching. `auth login` owns the wait and prints how to
 * finish it — setup only says how long it is prepared to block.
 */
const AUTH_WAIT_TIMEOUT_SECONDS = 300;

/**
 * Setup bounds how long its child may occupy the terminal. Authentication owns
 * method selection because only it knows whether this invocation creates a new
 * request or merely repairs machine registration from an existing credential.
 */
function resolveAuthLoginArgv(): readonly string[] {
    return ['auth', 'login', '--wait-timeout', String(AUTH_WAIT_TIMEOUT_SECONDS), '--no-daemon-start'];
}

async function runCliStep(
    args: readonly string[],
    params: Readonly<{ unattended: boolean; deferServerSelectionFollowUp?: boolean }>,
): Promise<number> {
    return await new Promise<number>((resolve) => {
        const extraEnv: NodeJS.ProcessEnv = {
            ...(params.unattended ? UNATTENDED_CHILD_ENV : {}),
            ...(params.deferServerSelectionFollowUp ? { [DEFER_SERVER_SELECTION_FOLLOW_UP_ENV]: '1' } : {}),
        };
        const child = spawnHappyCLI([...args], {
            stdio: 'inherit',
            ...(Object.keys(extraEnv).length > 0 ? { env: { ...process.env, ...extraEnv } } : {}),
        });
        child.on('error', () => resolve(1));
        child.on('exit', (code) => resolve(typeof code === 'number' ? code : 1));
    });
}

type RelayChoice = Readonly<{
    id: SetupRelaySelection['kind'];
    key: string;
    /** The word that chooses it as well. */
    word: string;
    label: string;
    description: string;
}>;

/** The first one is what Enter chooses. */
const RELAY_CHOICES: readonly RelayChoice[] = [
    ...(BUILTIN_RELAY.configured
        ? [{ id: 'cloud', key: 'c', word: 'cloud', label: `${BUILTIN_RELAY.name} (recommended)`, description: BUILTIN_RELAY.serverUrl } as const]
        : []),
    { id: 'thisComputer', key: 't', word: 'this', label: 'On this computer', description: 'Installs a relay here. Choose this for your first computer.' },
    { id: 'existing', key: 'r', word: 'relay', label: 'It already runs elsewhere', description: 'You need its address, for example https://relay.example.com' },
];

async function askWhereTheRelayLives(): Promise<SetupRelaySelection> {
    const defaultId = RELAY_CHOICES[0]!.id;
    const setupChoicePrompt = createSetupChoicePrompt({
        machineName: hostname(),
        subtitle: 'Connect your devices. Your coding agents run here.',
        question: 'Where does your relay run?',
        description: 'Your browser and phone reach this computer through it, and your account lives on it.',
        choices: RELAY_CHOICES.map(({ word: _word, ...choice }) => ({ ...choice, isDefault: choice.id === defaultId })),
    });
    const choice = await promptMultipleChoice(
        setupChoicePrompt.message,
        RELAY_CHOICES.map(({ id, key, word }) => ({ id, keys: [key, word], short: key })),
        {
            defaultId,
            maxAttempts: 3,
            ...(setupChoicePrompt.renderMessage
                ? {
                    animate: setupChoicePrompt.animate === true,
                    renderMessage: setupChoicePrompt.renderMessage,
                    ...(setupChoicePrompt.intervalMs === undefined ? {} : { intervalMs: setupChoicePrompt.intervalMs }),
                }
                : {}),
        },
    );

    if (choice !== 'existing') return { kind: choice };

    const url = (await promptInput('Relay address: ')).trim();
    if (!url) throw new Error('A relay address is needed to continue. Run `piggercode setup` again when you have it.');
    return { kind: 'existing', url };
}

/** Whether this computer already keeps the chosen relay connected by itself. */
async function hasBackgroundService(): Promise<boolean> {
    // A child process chose the relay, after this one had read its configuration.
    reloadConfiguration();
    const outcome = await resolveServerSelectionBackgroundServiceOutcomeForCurrentRelay();
    return outcome !== null
        && (outcome.defaultFollowingService !== 'not-installed' || outcome.selectedRelayServices.length > 0);
}

function listInstallableAgentIds(): AgentId[] {
    return AGENT_IDS.filter((agentId) => getProviderCliRuntimeSpec(agentId).manualInstallKind !== 'none');
}

async function offerCodingAgentSetup(installedAgentIds: readonly string[]): Promise<boolean> {
    const installed = new Set(installedAgentIds);
    const missing = listInstallableAgentIds().filter((agentId) => !installed.has(agentId));
    if (missing.length === 0) return true;
    const selected = await promptMultipleSelection<AgentId>(
        'Choose coding agents to install.',
        [
            ...missing.map((agentId) => {
                const runtimeSpec = getProviderCliRuntimeSpec(agentId);
                return {
                    id: agentId,
                    label: `${runtimeSpec.title} (${agentId})`,
                    description: runtimeSpec.managedInstall
                        ? 'PiggerCode-managed install'
                        : runtimeSpec.manualInstallKind === 'vendor_recipe'
                            ? 'Runs the agent vendor installer'
                            : 'Uses the catalog install command',
                    selected: agentId === DEFAULT_AGENT_ID,
                };
            }),
            { id: 'skip', label: 'Skip for now', kind: 'skip' as const },
        ],
    );
    if (selected.length === 0) return true;

    let allOk = true;
    // Each install is a visible step: it can take a while, and it ends as ✓ with how long it took.
    const steps = createStepPrinter();
    for (const agentId of selected) {
        const spec = getProviderCliRuntimeSpec(agentId);
        const result = await runProviderCliInstallStep(steps, spec.title, () => invokeProviderCliInstall({ agentId }));
        if (!result.ok) {
            allOk = false;
            console.error(gray(`  Could not install ${spec.title}: ${result.errorMessage}`));
            if (result.logPath) console.error(gray(`  Install log: ${result.logPath}`));
            continue;
        }
        const resolved = (() => {
            try {
                return resolveProviderCliCommand(agentId, {}) !== null;
            } catch {
                return false;
            }
        })();
        if (!resolved) {
            allOk = false;
            console.error(warn(`${spec.title} is installed, but it is not resolvable yet`));
            console.error(gray(`  Open a new shell or run ${cmd('piggercode status')}, then retry.`));
        }
    }
    return allOk;
}

/** A service that has just started connects in a moment: wait until it is connected or says why it is not. */
async function waitForRelayConnection(): Promise<RelayConnection | null> {
    let relay: RelayConnection | null = null;
    await waitForDaemonRunningWithinBudget({
        isRunning: async () => {
            relay = await readDaemonRelayConnection();
            return relay === null || relay.connected || relay.problem !== null;
        },
        timeoutMs: readDaemonStartWaitTimeoutMs(),
        pollMs: readDaemonStartWaitPollMs(),
    });
    return relay;
}

async function printFirstSessionSteps(installedAgentIds: readonly AgentId[]): Promise<void> {
    console.log('');
    const hasService = await hasBackgroundService();
    const daemonStatus = hasService ? (await inspectDaemonRunningStateAndCleanupStaleState()).status : 'not-running';
    const relay = daemonStatus === 'running' ? await waitForRelayConnection() : null;
    const connected = relay?.connected === true;
    if (!hasService) {
        console.log(warn('This computer is signed in, but not connected yet: it has no background service.'));
        console.log(gray(`  Connect it with ${cmd('piggercode daemon start')}, or run ${cmd('piggercode setup')} again to install the service.`));
    } else if (daemonStatus !== 'running') {
        console.log(warn(`This computer is signed in, but not connected yet: its background service is ${daemonStatus === 'starting' ? 'still starting' : 'not running'}.`));
        console.log(gray(`  ${cmd('piggercode service status')} shows what the service reports.`));
    } else if (relay === null) {
        console.log(ok('This computer is signed in and its background service is running.'));
    } else if (!relay.connected) {
        console.log(warn(`This computer is signed in, but its background service ${describeMissingRelayConnection(relay.problem)}`));
        console.log(gray(`  ${RELAY_CONNECTION_ADVICE}`));
        console.log(gray(`  ${cmd('piggercode status')} shows whether it is connected.`));
    }
    if (installedAgentIds.length === 0) {
        console.log(warn(connected
            ? 'This computer is connected, but you still need a coding agent before starting a session.'
            : 'You also need a coding agent before starting a session.'));
        console.log(gray(`  Run ${cmd('piggercode setup')} again to install one.`));
        return;
    }
    console.log(ok(connected ? 'Computer connected. Coding agent installed.' : 'Coding agent installed.'));
    if (!(await isTmuxAvailable())) {
        console.log(warn('Sessions run in tmux, which is not installed on this computer. Install it first.'));
    }
    console.log('');
    console.log(sectionTitle('Start your first session'));
    console.log(gray('  Sessions use the accounts you add in the app: Settings → Accounts & usage'));
    console.log(definitionList([
        { label: 'App', value: 'New session → this computer → choose a project' },
        { label: 'CLI', value: cmd(`piggercode ${AGENTS_CORE[installedAgentIds[0]!].cliSubcommand}`) },
    ], { indent: '  ' }));
}

/**
 * `server add` asks for a relay profile name whenever it can, and refuses to run
 * without `--name` the moment it cannot. Either way an unattended run has to
 * supply one, so it supplies the same default `server add` would have offered.
 */
function serverAddArgs(relayUrl: string): readonly string[] {
    return ['server', 'add', '--server-url', relayUrl, '--name', defaultNameFromUrl(relayUrl), '--use'];
}

async function runStep(step: SetupStep, unattended: boolean): Promise<boolean> {
    switch (step.kind) {
        case 'alreadyConfigured':
            console.log(ok(`This computer is already signed in (relay: ${step.relayUrl}).`));
            return true;
        case 'installLocalRelay':
            return (await runCliStep(['relay', 'host', 'install', '--use'], {
                unattended,
                deferServerSelectionFollowUp: true,
            })) === 0;
        case 'reportRelayReachability':
            await printRelayReachabilityNextSteps(step.reachability);
            return true;
        case 'offerTailscaleSetup':
            await offerTailscaleSetup();
            return true;
        case 'selectRelay': {
            return (await runCliStep(serverAddArgs(step.relayUrl), {
                unattended,
                deferServerSelectionFollowUp: true,
            })) === 0;
        }
        case 'selectCloudRelay':
            return (await runCliStep(['server', 'use', 'cloud'], {
                unattended,
                deferServerSelectionFollowUp: true,
            })) === 0;
        case 'installBackgroundService':
            if (await hasBackgroundService()) return true;
            if ((await runCliStep(['service', 'install', '--yes'], { unattended })) !== 0) {
                // Signing in still works, and so does this computer while the daemon runs.
                console.log(warn('Setup goes on without the background service.'));
            }
            return true;
        case 'authLogin':
            return (await runCliStep(resolveAuthLoginArgv(), { unattended })) === 0;
        case 'setupAgents':
            return await offerCodingAgentSetup(step.installedAgentIds);
        case 'warnNoAgent':
            console.log('');
            console.log(warn('No coding agent found on this computer.'));
            console.log(gray(`  PiggerCode drives your coding agent; it does not ship one. Install at least one, then run ${cmd('piggercode')} again:`));
            console.log('');
            console.log(definitionList(listInstallableAgentIds().slice(0, 3).map((agentId) => ({
                label: getProviderCliRuntimeSpec(agentId).title,
                value: cmd(`piggercode install provider ${agentId}`),
            })), { indent: '  ' }));
            console.log('');
            return true;
        default:
            return true;
    }
}

/** False once a step failed; setup has said so by then. */
async function runSteps(steps: readonly SetupStep[], unattended: boolean): Promise<boolean> {
    for (const step of steps) {
        if (await runStep(step, unattended)) continue;
        console.log('');
        console.log(warn('Setup stopped. Nothing was lost.'));
        console.log(gray(`  Run ${cmd('piggercode setup')} again to pick up where you left off, or ${cmd('piggercode status')} to see what is configured.`));
        // Exit non-zero so the installer reports setup as incomplete rather
        // than printing "you're ready". Installing the binary still
        // succeeded; finishing the guided setup did not.
        process.exitCode = 1;
        return false;
    }
    return true;
}

export async function handleSetupCliCommand(context: CommandContext): Promise<void> {
    const parsed = parseSetupArgs(context.args.slice(1), { builtinRelay: BUILTIN_RELAY.configured });

    if (parsed.kind === 'help') {
        console.log(HELP);
        return;
    }

    if (parsed.kind === 'invalid') {
        // Silently ignoring an unknown or contradictory flag is how a misspelled
        // `--this-computer` became a Cloud account nobody asked for.
        console.error(errorFrame(parsed.message, [`Run ${cmd('piggercode setup --help')} to see the options.`]));
        process.exitCode = 1;
        return;
    }

    // `--yes` is an explicit instruction to go ahead, so it outranks both the
    // ambient PIGGERCODE_NONINTERACTIVE=1 and a missing terminal — which is the
    // whole point of running setup from a script. `isInteractiveTerminal()` is
    // the CLI's one reader of that environment variable; setup does not keep a
    // second copy of the rule.
    const autonomy: SetupAutonomy = parsed.assumeYes
        ? 'unattended'
        : parsed.forcedNonInteractive || !isInteractiveTerminal()
            ? 'createNothing'
            : 'interactive';
    const unattended = autonomy === 'unattended';

    const [auth, activeProfile, installedAgentIds] = await Promise.all([
        // Readiness is the auth owner's to decide. Stored credential bytes say
        // nothing about whether the relay still accepts them or whether this
        // machine was ever registered — the two states setup exists to repair.
        resolveActiveServerAuthReadiness(),
        getActiveServerProfile().catch(() => null),
        listInstalledAgentIds(),
    ]);

    let relaySelection = parsed.relaySelection;

    // Probed only for a relay we are about to host here, and only once: nothing
    // else in this flow depends on Tailscale.
    let tailscaleProbe: Promise<TailscaleStatusSnapshot | null> | null = null;
    const tailscaleFor = async (selection: SetupRelaySelection | null): Promise<TailscaleStatusSnapshot | null> => {
        if (selection?.kind !== 'thisComputer') return null;
        tailscaleProbe ??= readTailscaleStatusSnapshot();
        return await tailscaleProbe;
    };

    const planFor = async (selection: SetupRelaySelection | null) => buildSetupPlan({
        autonomy,
        auth: {
            authenticated: auth.authenticated,
            credentialState: auth.credentialState,
            machineRegistered: auth.machineRegistered,
        },
        activeRelayUrl: activeProfile?.serverUrl ?? null,
        relaySelection: selection,
        installedAgentIds,
        tailscale: await tailscaleFor(selection),
    });

    let plan = await planFor(relaySelection);

    const needsRelayChoice = !relaySelection && !plan.stop && plan.steps.length === 0;
    if (autonomy === 'interactive' && !needsRelayChoice && !plan.steps.some((step) => step.kind === 'alreadyConfigured')) {
        console.log(renderSetupWelcome({
            machineName: hostname(),
            subtitle: 'Connect your devices. Your coding agents run here.',
        }));
    }

    // The one question setup owns. A plan that stops has already said why, so
    // asking here would be asking someone who is not there.
    if (needsRelayChoice) {
        relaySelection = await askWhereTheRelayLives();
        plan = await planFor(relaySelection);
    }

    if (!(await runSteps(plan.steps, unattended))) return;

    let stop = plan.stop;
    if (stop?.reason === 'needs-sign-in') {
        // Nobody has to approve a sign-in the chosen relay still accepts. A child process chose that relay,
        // after this one had read its configuration.
        reloadConfiguration();
        if ((await resolveActiveServerAuthReadiness()).authenticated) {
            if (!(await runSteps([{ kind: 'authLogin' }], unattended))) return;
            stop = null;
        }
    }
    if (stop) {
        if (plan.steps.length > 0) console.log('');
        console.log(stop.detail);
        // Setup is unfinished either way — nothing was created, or the sign-in
        // that finishes it still has to be approved by a person. The installer
        // reads a zero exit as "you're ready".
        process.exitCode = 1;
        return;
    }

    await printFirstSessionSteps(await listInstalledAgentIds());
}
