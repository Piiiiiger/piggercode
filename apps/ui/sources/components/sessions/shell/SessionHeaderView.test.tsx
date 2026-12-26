import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    createExpoVectorIconsMock,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { builtInThemeSkin } from '@/dev/testkit/fixtures/themeSkinFixtures';
import { PageSkinContext, ThemeSkinContext } from '@/theme/skins/ThemeSkinContext';
import { installSessionScreenCommonModuleMocks, resetSessionScreenCommonModuleMockState } from './sessionScreenTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let platformOs: 'ios' | 'android' | 'web' = 'ios';
const headerMocks = vi.hoisted(() => ({
    identityMode: 'avatar' as 'avatar' | 'agentLogo' | 'none',
    deviceType: 'tablet' as 'phone' | 'tablet',
    windowControlsInsetPx: 0,
}));

installSessionScreenCommonModuleMocks({
    // Only this one key is steered; every other setting still resolves through the real module, or
    // the rest of the tree renders against undefined and the suite falls over.
    storage: async (importOriginal: <T>() => Promise<T>) => {
        const { createPartialStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
        const base = await createPartialStorageModuleMock(importOriginal, {});
        return {
            ...base,
            useSetting: ((key: string) => (key === 'sessionHeaderIdentityDisplay'
                ? headerMocks.identityMode
                : (base.useSetting as (k: string) => unknown)(key))) as typeof base.useSetting,
        };
    },
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: {
                get OS() {
                    return platformOs;
                },
                select: (values: any) => values?.[platformOs] ?? values?.default ?? null,
            },
            View: 'View',
            Text: 'Text',
            Pressable: ({ children, ...props }: any) => React.createElement('Pressable', props, children),
        });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                colors: {
                    header: { background: '#fff', tint: '#111' },
                    surface: '#fff',
                    surfaceHigh: '#f5f5f5',
                    divider: '#ddd',
                    textSecondary: '#666',
                    shadow: { color: '#000', opacity: 0.2 },
                },
            },
        });
    },
});

vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 24, bottom: 0, left: 0, right: 0 }),
}));

vi.mock('@/utils/platform/responsive', () => ({
    useDeviceType: () => headerMocks.deviceType,
    useIsTablet: () => headerMocks.deviceType === 'tablet',
}));

vi.mock('@/components/navigation/shell/desktopChrome/useNarrowWindowControlsInsetPx', () => ({
    useNarrowWindowControlsInsetPx: () => headerMocks.windowControlsInsetPx,
}));

vi.mock('@expo/vector-icons', async () => createExpoVectorIconsMock());

vi.mock('@/components/ui/avatar/Avatar', () => ({
    Avatar: (props: any) => React.createElement('Avatar', props),
}));

vi.mock('@/agents/registry/AgentIcon', () => ({
    AgentIcon: (props: any) => React.createElement('AgentIcon', props),
}));

// The catalog loads the agents' pictures.
vi.mock('@/agents/catalog/catalog', () => ({
    getAgentPickerIconScale: () => 1,
    getAgentTile: (agentId: string) => ({ fill: `fill of ${agentId}`, logo: `logo of ${agentId}`, pixels: ['#.', '.#'] }),
}));

vi.mock('@/constants/Typography', () => ({
    Typography: {
        default: () => ({}),
    },
}));

function flattenStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) {
        return style.reduce<Record<string, unknown>>((acc, entry) => ({
            ...acc,
            ...flattenStyle(entry),
        }), {});
    }
    if (!style || typeof style !== 'object') {
        return {};
    }
    return style as Record<string, unknown>;
}

describe('SessionHeaderView', () => {
    afterEach(() => {
        platformOs = 'ios';
        headerMocks.identityMode = 'avatar';
        headerMocks.deviceType = 'tablet';
        headerMocks.windowControlsInsetPx = 0;
        standardCleanup();
        resetSessionScreenCommonModuleMockState();
    });

    it('renders an optional rightElement', async () => {
        const { SessionHeaderView } = await import('./SessionHeaderView');

        const screen = await renderScreen(
            <SessionHeaderView
                title="Title"
                rightElement={React.createElement('Text', null, 'RIGHT')}
            />,
        );

        expect(screen.getTextContent()).toContain('RIGHT');
    });

    it('goes back only where there is a page to go back to', async () => {
        const { SessionHeaderView } = await import('./SessionHeaderView');
        const onBackPress = vi.fn();

        const beside = await renderScreen(<SessionHeaderView title="Title" />);
        expect(beside.findByTestId('session-header-back')).toBeNull();

        headerMocks.deviceType = 'phone';
        const alone = await renderScreen(<SessionHeaderView title="Title" onBackPress={onBackPress} />);
        await alone.pressByTestIdAsync('session-header-back');
        expect(onBackPress).toHaveBeenCalledOnce();
    });

    it('names the project beside the title, and leaves it out on a phone', async () => {
        const { SessionHeaderView } = await import('./SessionHeaderView');

        const wide = await renderScreen(<SessionHeaderView title="Title" subtitle="lantern" />);
        expect(wide.getTextContent()).toContain('lantern');

        headerMocks.deviceType = 'phone';
        const phone = await renderScreen(<SessionHeaderView title="Title" subtitle="lantern" />);
        expect(phone.getTextContent()).toContain('Title');
        expect(phone.getTextContent()).not.toContain('lantern');
    });

    it('is one line high below the status bar, and starts right of a narrow window\'s own buttons', async () => {
        const { SessionHeaderView } = await import('./SessionHeaderView');
        const barStyle = async () => flattenStyle((await renderScreen(<SessionHeaderView title="Title" />)).findByTestId('session-header')?.props.style);

        expect(await barStyle()).toMatchObject({ height: 24 + 44, paddingTop: 24, paddingLeft: 20 });
        headerMocks.deviceType = 'phone';
        expect(await barStyle()).toMatchObject({ height: 24 + 46, paddingTop: 24, paddingLeft: 16 });
        headerMocks.windowControlsInsetPx = 96;
        expect(await barStyle()).toMatchObject({ paddingLeft: 96 });
    });

    it('stands on the top line of its page\'s frame in a skin that frames pages', async () => {
        const { SessionHeaderView } = await import('./SessionHeaderView');
        const { page } = builtInThemeSkin('terminalDark').window!;
        const header = (framed: boolean) => (
            <PageSkinContext.Provider value={framed ? page : null}>
                <SessionHeaderView title="Title" subtitle="lantern" rightElement={React.createElement('Text', null, 'RIGHT')} />
            </PageSkinContext.Provider>
        );
        const screen = await renderScreen(header(false));
        const title = () => screen.findAllByType('Text').find((node) => node.props.children === 'Title')!;
        expect(screen.findByTestId('page-bar-line')).toBeNull();
        const plainTitle = title();

        await screen.update(header(true));
        const bar = screen.findByTestId('session-header')!;
        expect(flattenStyle(bar.props.style)).toMatchObject({ height: 24 + page.barHeight, borderBottomWidth: 0 });
        // Drawn first, so everything on the bar covers the line.
        expect(bar.findAll((node) => typeof node.type === 'string' && node !== bar)[0]?.props.testID).toBe('page-bar-line');
        expect(flattenStyle(title().props.style)).toMatchObject({ color: page.barTitle.color });
        expect(title()).toBe(plainTitle);
        expect(screen.getTextContent()).toContain('RIGHT');
    });

    it('leads the title with the agent on its tile and labels the project in a skin that does, whatever leads the title elsewhere', async () => {
        headerMocks.identityMode = 'none';
        const { SessionHeaderView } = await import('./SessionHeaderView');
        const { page } = builtInThemeSkin('boldDark').window!;
        const { label, ground } = page.sessionBar!;
        const header = (skinned: boolean) => (
            <PageSkinContext.Provider value={skinned ? page : null}>
                <SessionHeaderView title="Title" subtitle="lantern" agentId="claude" onBackPress={() => {}} />
            </PageSkinContext.Provider>
        );
        const screen = await renderScreen(header(false));
        expect(screen.findByTestId('session-header-tile')).toBeNull();
        expect(screen.findAllByType('AgentIcon')).toHaveLength(0);

        await screen.update(header(true));
        expect(screen.findByTestId('session-header-tile')).not.toBeNull();
        expect(screen.findAllByType('AgentIcon').map((node) => node.props.agentId)).toEqual(['claude']);
        const project = screen.findByTestId('session-header-project')!;
        expect(flattenStyle(project.props.style)).toMatchObject({ backgroundColor: label.box.backgroundColor });
        expect(project.findAll((node) => node.children.length === 1 && node.children[0] === 'lantern')).not.toHaveLength(0);
        // The bar has a ground of its own, and what stands on it the colours for it.
        expect(flattenStyle(screen.findByTestId('session-header')!.props.style)).toMatchObject({ backgroundColor: ground!.bar.backgroundColor });
        const title = screen.findAllByType('Text').find((node) => node.props.children === 'Title')!;
        expect(flattenStyle(title.props.style)).toMatchObject({ color: ground!.title });
        expect(screen.findByTestId('session-header-back')!.findAll((node) => node.props.color === ground!.buttons)).not.toHaveLength(0);
    });

    it('draws the logo on the tile from dots in a skin that draws its pictures that way', async () => {
        const { SessionHeaderView } = await import('./SessionHeaderView');
        // As the app gives it until the skin's font is there: the type is not what this is about.
        const skin = { ...builtInThemeSkin('pixelDark'), fonts: null };
        const screen = await renderScreen(
            <ThemeSkinContext.Provider value={skin}>
                <PageSkinContext.Provider value={skin.window!.page}>
                    <SessionHeaderView title="Title" subtitle="lantern" agentId="claude" />
                </PageSkinContext.Provider>
            </ThemeSkinContext.Provider>,
        );
        expect(screen.findAllByType('AgentIcon')).toHaveLength(0);
        expect(screen.findByTestId('session-header-tile')!.findAll((node) => node.props.fill === 'logo of claude')).not.toHaveLength(0);
    });

    it('leaves what leads the title to the user in a skin without tiles', async () => {
        const { SessionHeaderView } = await import('./SessionHeaderView');
        const header = (
            <PageSkinContext.Provider value={builtInThemeSkin('printDark').window!.page}>
                <SessionHeaderView title="Title" subtitle="lantern" agentId="claude" />
            </PageSkinContext.Provider>
        );
        headerMocks.identityMode = 'agentLogo';
        expect((await renderScreen(header)).findAllByType('AgentIcon')).toHaveLength(1);
        headerMocks.identityMode = 'none';
        const screen = await renderScreen(header);
        expect(screen.findAllByType('AgentIcon')).toHaveLength(0);
        expect(screen.findByTestId('session-header-tile')).toBeNull();
    });

    it('renders header badges when provided', async () => {
        const { SessionHeaderView } = await import('./SessionHeaderView');

        const screen = await renderScreen(
            <SessionHeaderView
                title="Title"
                badges={['Direct', 'Codex · happy-host']}
            />,
        );

        expect(() => screen.findByProps({ testID: 'session-header-badge:0' })).not.toThrow();
        expect(() => screen.findByProps({ testID: 'session-header-badge:1' })).not.toThrow();
        expect(screen.getTextContent()).toContain('Direct');
        expect(screen.getTextContent()).toContain('Codex · happy-host');
    });

    // The header's leading slot is a user preference. `agentLogo` with no resolvable agent renders
    // nothing rather than quietly falling back to the avatar, which would override a choice the user
    // already made.
    async function renderWithIdentity(
        mode: 'avatar' | 'agentLogo' | 'none',
        props: { avatarId?: string; agentId?: string; flavor?: string } = { avatarId: 'avatar-1', agentId: 'claude' },
    ) {
        headerMocks.identityMode = mode;
        const { SessionHeaderView } = await import('./SessionHeaderView');
        return renderScreen(<SessionHeaderView title="Title" {...(props as object)} />);
    }

    it('leads with the generated avatar when the user picks it', async () => {
        const screen = await renderWithIdentity('avatar', { avatarId: 'avatar-1', agentId: 'codex', flavor: 'claude' });
        expect(screen.root.findAllByType('Avatar' as never)).toHaveLength(1);
        expect(screen.root.findByType('Avatar' as never).props.flavor).toBe('codex');
        expect(screen.root.findAllByType('AgentIcon' as never)).toHaveLength(0);
    });

    it('leads with the agent logo when the user picks it', async () => {
        const screen = await renderWithIdentity('agentLogo');
        expect(screen.root.findAllByType('Avatar' as never)).toHaveLength(0);
        const icons = screen.root.findAllByType('AgentIcon' as never);
        expect(icons).toHaveLength(1);
        expect((icons[0] as unknown as { props: { agentId: string } }).props.agentId).toBe('claude');
    });

    it('leads with the title when the user picks none', async () => {
        const screen = await renderWithIdentity('none');
        expect(screen.root.findAllByType('Avatar' as never)).toHaveLength(0);
        expect(screen.findAllByTestId('session-header-avatar')).toHaveLength(0);
    });

    it('shows nothing rather than the avatar when the agent logo is picked but no agent resolves', async () => {
        const screen = await renderWithIdentity('agentLogo', { avatarId: 'avatar-1' });
        expect(screen.root.findAllByType('Avatar' as never)).toHaveLength(0);
        expect(screen.root.findAllByType('AgentIcon' as never)).toHaveLength(0);
        expect(screen.findAllByTestId('session-header-avatar')).toHaveLength(0);
    });

    it('suppresses session-scoped testIDs when the session screen is hidden', async () => {
        const { SessionScreenTestIdsProvider } = await import('./sessionScreenTestIds');
        const { SessionHeaderView } = await import('./SessionHeaderView');

        const screen = await renderScreen(
            <SessionScreenTestIdsProvider enabled={false}>
                <SessionHeaderView
                    title="Title"
                    badges={['Direct']}
                    avatarId="avatar-1"
                    onBackPress={() => {}}
                />
            </SessionScreenTestIdsProvider>,
        );

        expect(screen.findAllByTestId('session-header-back')).toHaveLength(0);
        expect(screen.findAllByTestId('session-header-badge:0')).toHaveLength(0);
        expect(screen.findAllByTestId('session-header-avatar')).toHaveLength(0);
    });

    it('uses start-side overflow ellipsis for head-mode subtitles on web without reordering path text', async () => {
        platformOs = 'web';
        const { SessionHeaderView } = await import('./SessionHeaderView');
        const subtitle = '~/Documents/Development/happier-demo-projects/lantern';

        const screen = await renderScreen(
            <SessionHeaderView
                title="Title"
                subtitle={subtitle}
                subtitleEllipsizeMode="head"
            />,
        );

        const outerSubtitle = screen.root.findAll((node) => {
            const style = flattenStyle(node.props?.style);
            return String(node.type) === 'Text'
                && node.props.numberOfLines === 1
                && style.writingDirection === 'rtl';
        })[0];
        const innerSubtitle = screen.root.findAll((node) =>
            String(node.type) === 'Text'
            && node.props.children === subtitle,
        )[0];

        expect(screen.getTextContent()).toContain(subtitle);
        expect(outerSubtitle).toBeTruthy();
        expect(innerSubtitle).toBeTruthy();
        expect(flattenStyle(outerSubtitle?.props.style)).toMatchObject({
            writingDirection: 'rtl',
            textAlign: 'left',
        });
        expect(flattenStyle(innerSubtitle?.props.style)).toMatchObject({
            writingDirection: 'ltr',
            unicodeBidi: 'isolate',
        });
    });

    it('uses native head ellipsis for head-mode subtitles outside web', async () => {
        platformOs = 'ios';
        const { SessionHeaderView } = await import('./SessionHeaderView');
        const subtitle = '~/Documents/Development/happier-demo-projects/lantern';

        const screen = await renderScreen(
            <SessionHeaderView
                title="Title"
                subtitle={subtitle}
                subtitleEllipsizeMode="head"
            />,
        );

        const subtitleNode = screen.root.findAll((node) =>
            String(node.type) === 'Text'
            && node.props.children === subtitle
            && node.props.numberOfLines === 1,
        )[0];

        expect(subtitleNode?.props.ellipsizeMode).toBe('head');
    });
});
