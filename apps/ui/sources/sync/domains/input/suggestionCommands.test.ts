import { afterEach, describe, expect, it } from 'vitest';

import { storage } from '../state/storage';
import { t } from '@/text';

describe('suggestionCommands', () => {
    afterEach(() => {
        // Keep tests isolated; reset to an empty-ish state.
        storage.setState({ sessions: {} } as any);
    });

    it('merges pre-session native commands with provider commands while preserving local built-in and template precedence', async () => {
        storage.setState({ sessions: {}, settings: { promptInvocationsV1: { v: 1, entries: [{
            id: 'local-template', token: '/template', title: 'Local template',
            target: { kind: 'doc', artifactId: 'local-doc' }, behavior: 'insert', allowArgs: false, availableIn: 'global',
        }] } } } as any);
        const { searchCommands } = await import('./suggestionCommands');
        const nativeCommands = [
            { command: 'project-check', description: 'Check this project' },
            { command: 'init', description: 'Initialize this project' },
            { command: 'template', description: 'Provider template' },
            { command: 'clear', description: 'Provider clear' },
            { command: 'memory', description: 'Open project memory' },
        ];

        expect(await searchCommands(null, 'project-check', { nativeCommands }))
            .toEqual([{ command: 'project-check', description: 'Check this project' }]);
        const commands = await searchCommands(null, '', { nativeCommands, limit: 100 });
        expect(commands.filter((command) => command.command === 'clear')).toEqual([
            { command: 'clear', description: 'Clear the conversation' },
        ]);
        expect(commands.filter((command) => command.command === 'init')).toEqual([
            { command: 'init', description: 'Initialize this project' },
        ]);
        expect(commands.filter((command) => command.command === 'template')).toEqual([
            expect.objectContaining({ command: 'template', description: 'Local template', promptInvocation: expect.any(Object) }),
        ]);
        expect(commands.filter((command) => command.command === 'memory')).toEqual([
            { command: 'memory', description: 'Open project memory' },
        ]);
        storage.setState({ sessions: { live: { metadata: { slashCommandDetails: nativeCommands } } } } as any);
        const liveCommands = await searchCommands('live', '', { limit: 100 });
        expect(liveCommands).toEqual(commands);

    });

    it('suggests only commands an agent answers', async () => {
        storage.setState({ sessions: { s1: { metadata: undefined } }, settings: {} } as any);
        const { searchCommands } = await import('./suggestionCommands');

        for (const sessionId of [null, 's1']) {
            expect((await searchCommands(sessionId, '', { limit: 100 })).map((entry) => entry.command))
                .toEqual(['compact', 'clear', 'goal']);
        }
    });

    it('includes configured prompt template invocations', async () => {
        storage.setState({
            sessions: { s1: { metadata: undefined } },
            settings: {
                promptInvocationsV1: {
                    v: 1,
                    entries: [
                        {
                            id: 't1',
                            token: '/foo',
                            title: 'Foo template',
                            target: { kind: 'doc', artifactId: 'a1' },
                            behavior: 'insert',
                            allowArgs: true,
                            availableIn: 'global',
                        },
                    ],
                },
            },
        } as any);

        const { searchCommands } = await import('./suggestionCommands');
        const commands = await searchCommands('s1', '', { limit: 100 });
        expect(commands.find((c) => c.command === 'foo')).toMatchObject({
            command: 'foo',
            promptInvocation: {
                invocationId: 't1',
                token: '/foo',
                targetArtifactId: 'a1',
                behavior: 'insert',
                allowArgs: true,
            },
        });
    });

    it('never lets a prompt template take the place of a default command', async () => {
        storage.setState({
            sessions: { s1: { metadata: undefined } },
            settings: {
                promptInvocationsV1: {
                    v: 1,
                    entries: [
                        {
                            id: 't1',
                            token: '/clear',
                            title: 'Clear template',
                            target: { kind: 'doc', artifactId: 'a1' },
                            behavior: 'insert',
                            allowArgs: false,
                            availableIn: 'global',
                        },
                    ],
                },
            },
        } as any);

        const { searchCommands } = await import('./suggestionCommands');
        const commands = await searchCommands('s1', '', { limit: 100 });
        expect(commands.filter((c) => c.command === 'clear')).toEqual([
            { command: 'clear', description: t('slashCommands.clear') },
        ]);
    });
});
