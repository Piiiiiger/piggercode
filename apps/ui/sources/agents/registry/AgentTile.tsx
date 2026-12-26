import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { getAgentPickerIconScale, getAgentTile } from '@/agents/catalog/catalog';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { PixelArt } from '@/components/ui/pixelArt/PixelArt';
import type { ThemeSkinTile } from '@/theme/skins/themeSkin';
import { useThemeSkin } from '@/theme/skins/ThemeSkinContext';

import { AgentIcon } from './AgentIcon';
import type { AgentId } from './registryCore';

/** How far the ring stands outside the tile. */
const RING_REACH = 4;

/** An agent's logo on a tile in the agent's colour, in a skin that shows agents that way. */
export const AgentTile = React.memo(function AgentTile(props: Readonly<{
    /** Null for a session whose agent this app does not know. */
    agentId: AgentId | null;
    tile: ThemeSkinTile;
    /** Turns the tile's ring, where it has one. */
    running?: boolean;
    animationEnabled?: boolean;
    /** What the tile says to a screen reader; without words it is decoration. */
    accessibilityLabel?: string;
    testID?: string;
    ringTestID?: string;
}>) {
    const { theme } = useUnistyles();
    const { pixelArt } = useThemeSkin();
    const { agentId, tile } = props;
    const agent = agentId ? getAgentTile(agentId) : null;
    const logoColor = agent ? tile.logoColor ?? agent.logo : theme.colors.text.secondary;
    return (
        <View
            testID={props.testID}
            accessibilityLabel={props.accessibilityLabel}
            accessibilityRole={props.accessibilityLabel ? 'image' : undefined}
            style={[styles.tile, { width: tile.size, height: tile.size, backgroundColor: agent?.fill ?? theme.colors.surface.selected }, tile.box]}
        >
            {pixelArt && agent ? (
                <PixelArt picture={agent.pixels} colors={{ '#': logoColor }} dot={tile.logoSize / agent.pixels.length} />
            ) : (
                <AgentIcon
                    agentId={agentId}
                    size={tile.logoSize}
                    color={logoColor}
                    style={{ transform: [{ scale: agentId ? getAgentPickerIconScale(agentId) : 1 }] }}
                />
            )}
            {props.running && tile.ring ? (
                <View testID={props.ringTestID} pointerEvents="none" style={styles.ring}>
                    <ActivitySpinner
                        variant="classicRing"
                        size={tile.size + 2 * RING_REACH}
                        color={tile.ring.color}
                        animationEnabled={props.animationEnabled}
                        style={tile.ring.style}
                    />
                </View>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create(() => ({
    tile: {
        flexShrink: 0,
        alignItems: 'center',
        justifyContent: 'center',
    },
    ring: {
        position: 'absolute',
        top: -RING_REACH,
        right: -RING_REACH,
        bottom: -RING_REACH,
        left: -RING_REACH,
        alignItems: 'center',
        justifyContent: 'center',
    },
}));
