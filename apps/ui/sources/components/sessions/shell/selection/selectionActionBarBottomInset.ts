// Gap (px) between the selection action bar and what is under it.
const ACTION_BAR_BOTTOM_GAP = 12;

/**
 * The room (px) the selection action bar keeps under it. It ends the session list's column. On a phone that
 * column goes on UNDER the floating tab bar, whose MEASURED height it clears, on every platform; where there is
 * no tab bar it clears the safe area.
 */
export function resolveSelectionActionBarBottomInset(params: Readonly<{
    bottomChromeHeight: number;
    safeAreaBottom: number;
}>): number {
    return (params.bottomChromeHeight > 0 ? params.bottomChromeHeight : params.safeAreaBottom) + ACTION_BAR_BOTTOM_GAP;
}
