import * as React from 'react';
import { View, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';
import {
    Canvas,
    FilterMode,
    Group,
    Image as SkiaImage,
    MipmapMode,
    Skia,
    rect,
    useImage,
} from '@shopify/react-native-skia';
import type { ImageProps } from 'expo-image';

import { PET_ATLAS_V1 } from '@piggercode/protocol';

import type { ResolvedPetAnimationFrame } from '@/components/pets/contract/resolvePetAnimationFrame';

type PetSpriteDataProps = ViewProps & Readonly<{
    dataSet: Readonly<{ petState: ResolvedPetAnimationFrame['state'] }>;
    'data-pet-state': ResolvedPetAnimationFrame['state'];
}>;

type NativeSkiaDataSource = string | number | Uint8Array | null | undefined;

export type PetSpriteProps = Readonly<{
    frame: ResolvedPetAnimationFrame;
    spritesheetSource?: ImageProps['source'];
    scale?: number;
    testID?: string;
    style?: StyleProp<ViewStyle>;
}>;

const NEAREST_NEIGHBOR_SAMPLING = Object.freeze({
    filter: FilterMode.Nearest,
    mipmap: MipmapMode.Nearest,
});

function resolveScale(value: number | undefined): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 1;
}

type ParsedDataUriBase64 =
    | Readonly<{ valid: true; base64: string }>
    | Readonly<{ valid: false }>;

function extractDataUriBase64(source: ImageProps['source'] | undefined): ParsedDataUriBase64 | null {
    const raw = typeof source === 'string'
        ? source
        : source && typeof source === 'object' && 'uri' in source && typeof source.uri === 'string'
            ? source.uri
            : null;
    if (raw === null || !/^data:/i.test(raw)) return null;
    const match = /^data:image\/(?:png|webp);base64,([\s\S]+)$/i.exec(raw.trim());
    if (!match?.[1]) return { valid: false };
    const compact = match[1].replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    if (compact.length === 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 === 1) {
        return { valid: false };
    }
    const unpadded = compact.replace(/=+$/g, '');
    const padded = unpadded.padEnd(unpadded.length + ((4 - (unpadded.length % 4)) % 4), '=');
    return { valid: true, base64: padded };
}

function resolveSkiaDataSource(source: ImageProps['source'] | undefined): NativeSkiaDataSource {
    if (typeof source === 'string' || typeof source === 'number' || source instanceof Uint8Array) {
        return source;
    }
    if (source && typeof source === 'object' && 'uri' in source && typeof source.uri === 'string') {
        return source.uri;
    }
    return undefined;
}

export function PetSprite(props: PetSpriteProps): React.ReactElement {
    const scale = resolveScale(props.scale);
    const width = props.frame.cellWidth * scale;
    const height = props.frame.cellHeight * scale;
    // Android Skia's `Data.fromURI` rejects `data:` URIs (`MalformedURLException: unknown protocol: data`),
    // so base64 data-URI spritesheets must decode synchronously through `Skia.Data.fromBase64`.
    const parsedDataUri = React.useMemo(
        () => extractDataUriBase64(props.spritesheetSource),
        [props.spritesheetSource],
    );
    const encodedDataImage = React.useMemo(() => {
        if (!parsedDataUri || !parsedDataUri.valid) return null;
        try {
            const skData = Skia.Data.fromBase64(parsedDataUri.base64);
            return Skia.Image.MakeImageFromEncoded(skData);
        } catch {
            return null;
        }
    }, [parsedDataUri]);
    const fallbackImage = useImage(
        parsedDataUri === null ? resolveSkiaDataSource(props.spritesheetSource) : null,
    );
    const image = parsedDataUri !== null ? encodedDataImage : fallbackImage;
    const rootStyle = {
        width,
        height,
        backgroundColor: 'transparent',
        overflow: 'hidden',
    } satisfies ViewStyle;

    const dataProps: PetSpriteDataProps = {
        testID: props.testID ?? 'pet-companion-sprite',
        dataSet: { petState: props.frame.state },
        'data-pet-state': props.frame.state,
        style: props.style ? [rootStyle, props.style] : rootStyle,
    };

    return (
        <View {...dataProps}>
            {props.spritesheetSource && image ? (
                <Canvas style={{ width, height }}>
                    <Group clip={rect(0, 0, width, height)}>
                        <SkiaImage
                            image={image}
                            x={-(props.frame.frame * props.frame.cellWidth * scale)}
                            y={-(props.frame.row * props.frame.cellHeight * scale)}
                            width={PET_ATLAS_V1.width * scale}
                            height={PET_ATLAS_V1.height * scale}
                            sampling={NEAREST_NEIGHBOR_SAMPLING}
                        />
                    </Group>
                </Canvas>
            ) : (
                <View
                    style={[
                        {
                            width,
                            height,
                            backgroundColor: 'transparent',
                        },
                        props.style,
                    ]}
                />
            )}
        </View>
    );
}
