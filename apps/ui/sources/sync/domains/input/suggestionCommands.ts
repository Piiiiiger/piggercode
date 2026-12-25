/**
 * Suggestion commands functionality for slash commands
 * Reads commands directly from session metadata storage
 */

import Fuse from 'fuse.js';
import { listActionSpecs, type ActionId } from '@piggercode/protocol';
import { storage } from '../state/storage';
import { isActionEnabledInState } from '@/sync/domains/settings/actionsSettings';
import { actionTextKeys } from '@/sync/domains/settings/actionTexts';
import { BUILT_IN_PROMPTS } from './slashCommands/builtInPrompts';
import type { PromptInvocationSuggestionMetadata } from './slashCommands/promptInvocationSuggestion';
import { t } from '@/text';

export interface CommandItem {
    command: string;        // The command without slash (e.g., "compact")
    description?: string;   // Optional description of what the command does
    promptInvocation?: PromptInvocationSuggestionMetadata;
}

interface SearchOptions {
    limit?: number;
    threshold?: number;
    nativeCommands?: readonly Pick<CommandItem, 'command' | 'description'>[];
}

// Default commands always available
function defaultCommands(): CommandItem[] {
    return [
        { command: 'compact', description: t('slashCommands.compact') },
        { command: 'clear', description: t('slashCommands.clear') },
        { command: 'goal', description: t('session.workState.commandDescription') },
    ];
}

function describeActionSlashToken(token: string, actionId: ActionId): string {
    if (token === '/review' || token === '/h.review') return t('slashCommands.review');
    if (token === '/h.plan') return t('slashCommands.plan');
    if (token === '/h.delegate') return t('slashCommands.delegate');
    if (token === '/h.voice') return t('slashCommands.voice');
    if (token === '/h.runs') return t('slashCommands.runs');
    if (token === '/h.voice.reset') return t('slashCommands.voiceReset');
    if (token === '/pet' || token === '/h.pet') return t('commandPalette.pets.chooseSubtitle');
    return t(actionTextKeys(actionId).description);
}

function buildActionSlashCommands(state: any): CommandItem[] {
    const out: CommandItem[] = [];
    for (const spec of listActionSpecs()) {
        if (spec.surfaces.ui_slash_command !== true) continue;
        if (!isActionEnabledInState(state as any, spec.id, { surface: 'ui_slash_command', placement: 'slash_command' } as any)) continue;
        const tokens = spec.slash?.tokens ?? [];
        for (const token of tokens) {
            if (typeof token !== 'string') continue;
            if (!token.startsWith('/')) continue;
            const command = token.slice(1);
            if (command.trim().length === 0) continue;
            if (out.find((c) => c.command === command)) continue;
            out.push({
                command,
                description: describeActionSlashToken(token, spec.id),
            });
        }
    }
    return out;
}

function buildBuiltInSlashCommands(): CommandItem[] {
    const out: CommandItem[] = [];
    for (const entry of BUILT_IN_PROMPTS) {
        const command = entry.token.startsWith('/') ? entry.token.slice(1) : entry.token;
        if (command.trim().length === 0) continue;
        out.push({ command, description: entry.title });
    }
    return out;
}

function buildPromptInvocationSlashCommands(state: any): CommandItem[] {
    const out: CommandItem[] = [];

    const entries = (state as any)?.settings?.promptInvocationsV1?.entries;
    if (!Array.isArray(entries) || entries.length === 0) return out;

    for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue;
        const token = typeof (entry as any).token === 'string' ? String((entry as any).token) : '';
        if (!token.startsWith('/')) continue;

        const availableIn = typeof (entry as any).availableIn === 'string' ? String((entry as any).availableIn) : 'global';
        if (availableIn !== 'global') continue;

        const command = token.slice(1);
        if (command.trim().length === 0) continue;

        const title = typeof (entry as any).title === 'string' ? String((entry as any).title) : '';
        const invocationId = typeof (entry as any).id === 'string' ? String((entry as any).id) : '';
        const targetArtifactId = typeof (entry as any).target?.artifactId === 'string'
            ? String((entry as any).target.artifactId)
            : '';
        if (!invocationId || !targetArtifactId) continue;

        const rawBehavior = typeof (entry as any).behavior === 'string' ? String((entry as any).behavior) : 'insert';
        const behavior = rawBehavior === 'insert_on_send' || rawBehavior === 'insert_and_send'
            ? rawBehavior
            : 'insert';
        out.push({
            command,
            description: title.trim().length > 0 ? title : undefined,
            promptInvocation: {
                invocationId,
                token,
                targetArtifactId,
                behavior,
                allowArgs: (entry as any).allowArgs === true,
            },
        });
    }

    return out;
}

/** What the well-known commands of the agents do, for a command that comes without a description. */
const KNOWN_COMMANDS = ['compact', 'help', 'clear', 'reset', 'export', 'debug', 'status', 'stop', 'abort', 'cancel'] as const;

function describeKnownCommand(command: string): string | undefined {
    const known = KNOWN_COMMANDS.find((candidate) => candidate === command);
    return known ? t(`slashCommands.${known}`) : undefined;
}

// Get commands from session metadata.
// Before a session exists, built-in, action and default commands remain available. A host
// can supply the native catalog observed for its selected machine/provider/workspace.
function getCommandsFromSession(
    sessionId: string | null,
    nativeCommands: readonly Pick<CommandItem, 'command' | 'description'>[] = [],
): CommandItem[] {
    const state = storage.getState();
    const session = sessionId ? state.sessions?.[sessionId] : undefined;
    // Built-in core slash commands (e.g. /happier-diagnose) are always available
    // and cannot be shadowed by user templates or session-provided commands.
    const commands: CommandItem[] = [
        ...buildActionSlashCommands(state),
        ...buildBuiltInSlashCommands(),
        ...defaultCommands(),
    ];

    // Add prompt template tokens (never overriding action/built-in/default commands).
    for (const invocation of buildPromptInvocationSlashCommands(state)) {
        if (commands.find((c) => c.command === invocation.command)) continue;
        commands.push(invocation);
    }
    // Prefer richer metadata when available
    const details = session?.metadata?.slashCommandDetails;
    const publishedCommands: readonly { command?: unknown; description?: unknown }[] = Array.isArray(details) && details.length > 0
        ? details
        : (session?.metadata?.slashCommands ?? []).map((command) => ({ command }));
    for (const d of [...publishedCommands, ...nativeCommands]) {
        const cmd = typeof d.command === 'string' ? d.command : null;
        if (!cmd) continue;
        if (commands.find(c => c.command === cmd)) continue;
        commands.push({
            command: cmd,
            description: typeof d.description === 'string' && d.description.trim().length > 0
                ? d.description
                : describeKnownCommand(cmd)
        });
    }
    
    return commands;
}

// Main export: search commands with fuzzy matching
export async function searchCommands(
    sessionId: string | null,
    query: string,
    options: SearchOptions = {}
): Promise<CommandItem[]> {
    const { limit = 10, threshold = 0.3 } = options;
    
    // Get commands from session metadata (no caching)
    const commands = getCommandsFromSession(sessionId, options.nativeCommands);
    
    // If query is empty, return all commands
    if (!query || query.trim().length === 0) {
        return commands.slice(0, limit);
    }
    
    // Setup Fuse for fuzzy search
    const fuseOptions = {
        keys: [
            { name: 'command', weight: 0.7 },
            { name: 'description', weight: 0.3 }
        ],
        threshold,
        includeScore: true,
        shouldSort: true,
        minMatchCharLength: 1,
        ignoreLocation: true,
        useExtendedSearch: true
    };
    
    const fuse = new Fuse(commands, fuseOptions);
    const results = fuse.search(query, { limit });
    
    return results.map(result => result.item);
}

// Get all available commands for a session
export function getAllCommands(sessionId: string | null): CommandItem[] {
    return getCommandsFromSession(sessionId);
}
