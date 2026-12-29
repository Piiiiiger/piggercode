import * as React from 'react';
import { FlatList, type FlatListProps, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import type { FlashListProps } from '@shopify/flash-list';

import { resolveFlashListRuntime, type FlashListCompatComponent } from './resolveFlashListRuntime';

export type FlashListRef<T> = Readonly<{
  scrollToIndex: (params: { index: number; animated?: boolean; viewPosition?: number; viewOffset?: number }) => void | Promise<void>;
  scrollToOffset: (params: { offset: number; animated?: boolean }) => void;
  getScrollableNode?: () => unknown;
  clearLayoutCacheOnUpdate?: () => void;
}>;

export type FlashListCompatMaintainVisibleContentPosition =
  | FlatListProps<unknown>['maintainVisibleContentPosition']
  | FlashListProps<unknown>['maintainVisibleContentPosition'];

export type FlashListPropsCompat<T> = Omit<FlatListProps<T>, 'maintainVisibleContentPosition'> & Readonly<{
  maintainVisibleContentPosition?: FlashListCompatMaintainVisibleContentPosition;
  happierPauseOffsetCorrection?: boolean;
  estimatedItemSize?: number;
  drawDistance?: number;
  overrideItemLayout?: (layout: unknown, item: T, index: number, maxColumns?: number, extraData?: unknown) => void;
  getItemType?: (item: T, index: number, extraData?: unknown) => string | number | undefined;
  initialScrollIndexParams?: Readonly<{ viewOffset?: number }>;
  onStartReached?: () => void;
  onStartReachedThreshold?: number;
  onLoad?: (info: { elapsedTimeInMs: number }) => void;
  overrideProps?: Record<string, unknown>;
}>;

function resolveFlatListMaintainVisibleContentPosition<T>(
  value: FlashListCompatMaintainVisibleContentPosition | undefined,
): FlatListProps<T>['maintainVisibleContentPosition'] | undefined {
  if (value == null) return value;
  if (typeof value !== 'object') return undefined;
  if (!('minIndexForVisible' in value)) return undefined;
  if (typeof value.minIndexForVisible !== 'number' || !Number.isFinite(value.minIndexForVisible)) {
    return undefined;
  }
  const result: NonNullable<FlatListProps<T>['maintainVisibleContentPosition']> = {
    minIndexForVisible: value.minIndexForVisible,
  };
  if (
    'autoscrollToTopThreshold' in value &&
    (typeof value.autoscrollToTopThreshold === 'number' || value.autoscrollToTopThreshold == null)
  ) {
    result.autoscrollToTopThreshold = value.autoscrollToTopThreshold;
  }
  return result;
}

const FallbackFlashListBase = React.forwardRef(function FallbackFlashListInner<T>(
  props: FlashListPropsCompat<T>,
  ref: React.ForwardedRef<FlashListRef<T>>,
) {
  const {
    estimatedItemSize: _estimatedItemSize,
    drawDistance: _drawDistance,
    overrideItemLayout: _overrideItemLayout,
    getItemType: _getItemType,
    initialScrollIndexParams: _initialScrollIndexParams,
    happierPauseOffsetCorrection: _happierPauseOffsetCorrection,
    maintainVisibleContentPosition,
    onStartReached,
    onStartReachedThreshold,
    onLoad,
    overrideProps: _overrideProps,
    onScroll,
    ...restProps
  } = props;
  const flatListMaintainVisibleContentPosition =
    resolveFlatListMaintainVisibleContentPosition<T>(maintainVisibleContentPosition);

  const startReachedRef = React.useRef(false);
  const forwardedOnScroll = React.useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    onScroll?.(event);
    if (!onStartReached) return;

    const thresholdRatio =
      typeof onStartReachedThreshold === 'number' && Number.isFinite(onStartReachedThreshold)
        ? Math.max(0, onStartReachedThreshold)
        : 0;
    const thresholdPx = Math.max(1, thresholdRatio * 100);
    const offsetY = event.nativeEvent.contentOffset?.y ?? 0;

    if (offsetY <= thresholdPx) {
      if (!startReachedRef.current) {
        startReachedRef.current = true;
        onStartReached();
      }
      return;
    }

    startReachedRef.current = false;
  }, [onScroll, onStartReached, onStartReachedThreshold]);

  React.useEffect(() => {
    onLoad?.({ elapsedTimeInMs: 0 });
  }, [onLoad]);

  return (
    <FlatList
      {...restProps}
      ref={ref as never}
      maintainVisibleContentPosition={flatListMaintainVisibleContentPosition}
      onScroll={forwardedOnScroll}
    />
  );
}) as unknown as FlashListCompatComponent;

function loadFlashListModule(): unknown {
  return require('@shopify/flash-list') as typeof import('@shopify/flash-list');
}

const runtime = resolveFlashListRuntime(loadFlashListModule, FallbackFlashListBase);

export const FlashList = (runtime.usingFallback ? FallbackFlashListBase : runtime.Component) as FlashListCompatComponent;
