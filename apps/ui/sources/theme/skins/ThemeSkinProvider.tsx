import * as React from 'react';
import * as Fonts from 'expo-font';
import { Platform, useWindowDimensions } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { installWebFontFaces } from '@/platform/installWebFontFaces';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { resolveThemeSkin } from './resolveThemeSkin';
import type { ThemeSkin, ThemeSkinDotFont } from './themeSkin';
import { ThemeSkinContext } from './ThemeSkinContext';

/** `theme.css` reads these marks of the page: components set their corners in hundreds of places, and draw as many icons. */
function useWebPageMarks({ corners, pixelArt }: ThemeSkin): void {
    React.useLayoutEffect(() => {
        if (Platform.OS !== 'web' || !(corners || pixelArt)) return;
        const { dataset } = document.documentElement;
        if (corners) dataset.happyCorners = corners;
        if (pixelArt) dataset.happyPixelArt = 'true';
        return () => {
            delete dataset.happyCorners;
            delete dataset.happyPixelArt;
        };
    }, [corners, pixelArt]);
}

function loadDotFont({ family, file }: ThemeSkinDotFont): Promise<void> {
    return Platform.OS === 'web'
        ? installWebFontFaces({ [family]: file }, `happier-web-font-faces-${family}`)
        : Fonts.loadAsync({ [family]: file });
}

/** The skin as this screen can show it: a font it brings along comes when its file is there, in sizes that are sharp here. */
function useSkinWithFont(skin: ThemeSkin): ThemeSkin {
    const { scale } = useWindowDimensions();
    const [loadedFont, setLoadedFont] = React.useState<ThemeSkinDotFont | null>(null);
    const font = skin.dotFont;
    React.useEffect(() => {
        if (!font || font === loadedFont) return;
        let wanted = true;
        fireAndForget(loadDotFont(font).then(() => { if (wanted) setLoadedFont(font); }), { tag: 'ThemeSkinProvider.loadDotFont' });
        return () => { wanted = false; };
    }, [font, loadedFont]);
    return React.useMemo(() => {
        if (!font) return skin;
        return font === loadedFont ? { ...skin, fontSizeStep: font.dots / scale } : { ...skin, fonts: null };
    }, [font, loadedFont, scale, skin]);
}

/** Gives the app the parts of the active theme's skin, and changes them with the theme. */
export function ThemeSkinProvider(props: React.PropsWithChildren) {
    const { theme } = useUnistyles();
    const skin = useSkinWithFont(resolveThemeSkin(theme));
    useWebPageMarks(skin);
    return <ThemeSkinContext.Provider value={skin}>{props.children}</ThemeSkinContext.Provider>;
}
