import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushHookEffects } from '@/dev/testkit';
import { createAdvancedDebounce } from './debounce';

describe('debounce utilities', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('createAdvancedDebounce', () => {
        describe('basic functionality', () => {
            it('runs the first calls at once and only the last of the later ones after the delay', async () => {
                const mockFn = vi.fn();
                const { debounced } = createAdvancedDebounce(mockFn, { delay: 1000 });

                debounced('first');
                debounced('second');
                debounced('third');
                
                expect(mockFn).toHaveBeenCalledTimes(2);
                
                await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 1000 });
                expect(mockFn).toHaveBeenCalledTimes(3);
                expect(mockFn).toHaveBeenNthCalledWith(3, 'third');
            });

            it('executes immediately when delay is 0 (no timers)', async () => {
                const mockFn = vi.fn();
                const { debounced } = createAdvancedDebounce(mockFn, { delay: 0, immediateCount: 1 });

                debounced('first');
                debounced('second');
                debounced('third');

                expect(mockFn).toHaveBeenCalledTimes(3);
                expect(mockFn).toHaveBeenNthCalledWith(1, 'first');
                expect(mockFn).toHaveBeenNthCalledWith(2, 'second');
                expect(mockFn).toHaveBeenNthCalledWith(3, 'third');

                await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 10 });
                expect(mockFn).toHaveBeenCalledTimes(3);
            });

            it('should work with reducer', async () => {
                const mockFn = vi.fn();
                const { debounced } = createAdvancedDebounce(mockFn, {
                    delay: 1000,
                    reducer: (prev: number, curr: number) => prev + curr
                });

                debounced(1);
                debounced(2);
                debounced(3);
                debounced(4);
                
                expect(mockFn).toHaveBeenCalledTimes(2);
                
                await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 1000 });
                expect(mockFn).toHaveBeenCalledTimes(3);
                expect(mockFn).toHaveBeenNthCalledWith(3, 7); // 3 + 4
            });
        });

        describe('cancel functionality', () => {
            it('should cancel pending execution', async () => {
                const mockFn = vi.fn();
                const { debounced, cancel } = createAdvancedDebounce(mockFn, { delay: 1000 });

                debounced('first');
                debounced('second');
                debounced('third');
                
                expect(mockFn).toHaveBeenCalledTimes(2);
                
                cancel();
                
                await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 1000 });
                expect(mockFn).toHaveBeenCalledTimes(2);
            });

            it('should allow new calls after cancel', async () => {
                const mockFn = vi.fn();
                const { debounced, cancel } = createAdvancedDebounce(mockFn, { delay: 1000 });

                debounced('first');
                debounced('second');
                debounced('third');
                
                cancel();
                
                debounced('fourth');
                
                await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 1000 });
                expect(mockFn).toHaveBeenCalledTimes(3);
                expect(mockFn).toHaveBeenNthCalledWith(3, 'fourth');
            });

            it('should handle cancel when no pending execution exists', () => {
                const mockFn = vi.fn();
                const { cancel } = createAdvancedDebounce(mockFn, { delay: 1000 });

                expect(() => cancel()).not.toThrow();
            });
        });

        describe('reset functionality', () => {
            it('should reset call count and allow immediate execution again', async () => {
                const mockFn = vi.fn();
                const { debounced, reset } = createAdvancedDebounce(mockFn, { delay: 1000 });

                debounced('first');
                debounced('second');
                debounced('third');
                
                expect(mockFn).toHaveBeenCalledTimes(2);
                
                reset();
                
                debounced('fourth');
                debounced('fifth');
                
                expect(mockFn).toHaveBeenCalledTimes(4);
                expect(mockFn).toHaveBeenNthCalledWith(3, 'fourth');
                expect(mockFn).toHaveBeenNthCalledWith(4, 'fifth');
            });

            it('should cancel pending execution when resetting', async () => {
                const mockFn = vi.fn();
                const { debounced, reset } = createAdvancedDebounce(mockFn, { delay: 1000 });

                debounced('first');
                debounced('second');
                debounced('third');
                
                reset();
                
                await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 1000 });
                expect(mockFn).toHaveBeenCalledTimes(2);
            });

            it('should handle reset when no calls have been made', () => {
                const mockFn = vi.fn();
                const { reset } = createAdvancedDebounce(mockFn, { delay: 1000 });

                expect(() => reset()).not.toThrow();
            });
        });

        describe('flush functionality', () => {
            it('should immediately execute pending call', async () => {
                const mockFn = vi.fn();
                const { debounced, flush } = createAdvancedDebounce(mockFn, { delay: 1000 });

                debounced('first');
                debounced('second');
                debounced('third');
                
                expect(mockFn).toHaveBeenCalledTimes(2);
                
                flush();
                
                expect(mockFn).toHaveBeenCalledTimes(3);
                expect(mockFn).toHaveBeenNthCalledWith(3, 'third');
            });

            it('should execute reduced value when reducer is provided', async () => {
                const mockFn = vi.fn();
                const { debounced, flush } = createAdvancedDebounce(mockFn, {
                    delay: 1000,
                    reducer: (prev: number, curr: number) => prev + curr
                });

                debounced(1);
                debounced(2);
                debounced(3);
                debounced(4);
                
                flush();
                
                expect(mockFn).toHaveBeenCalledTimes(3);
                expect(mockFn).toHaveBeenNthCalledWith(3, 7); // 3 + 4
            });

            it('should prevent timer execution after flush', async () => {
                const mockFn = vi.fn();
                const { debounced, flush } = createAdvancedDebounce(mockFn, { delay: 1000 });

                debounced('first');
                debounced('second');
                debounced('third');
                
                flush();
                
                await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 1000 });
                expect(mockFn).toHaveBeenCalledTimes(3);
            });

            it('should handle flush when no pending execution exists', () => {
                const mockFn = vi.fn();
                const { flush } = createAdvancedDebounce(mockFn, { delay: 1000 });

                expect(() => flush()).not.toThrow();
            });

            it('should not execute pending value after cancel followed by flush', () => {
                const mockFn = vi.fn();
                const { debounced, cancel, flush } = createAdvancedDebounce(mockFn, { delay: 1000 });

                debounced('first');
                debounced('second');
                debounced('third');
                cancel();
                flush();

                expect(mockFn).toHaveBeenCalledTimes(2);
            });

            it('should allow new calls after flush', async () => {
                const mockFn = vi.fn();
                const { debounced, flush } = createAdvancedDebounce(mockFn, { delay: 1000 });

                debounced('first');
                debounced('second');
                debounced('third');
                
                flush();
                
                debounced('fourth');
                
                await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 1000 });
                expect(mockFn).toHaveBeenCalledTimes(4);
                expect(mockFn).toHaveBeenNthCalledWith(4, 'fourth');
            });
        });

        describe('interaction between control methods', () => {
            it('should handle cancel after reset', async () => {
                const mockFn = vi.fn();
                const { debounced, reset, cancel } = createAdvancedDebounce(mockFn, { delay: 1000 });

                debounced('first');
                debounced('second');
                debounced('third');
                
                reset();
                debounced('fourth');
                debounced('fifth');
                debounced('sixth');
                
                cancel();
                
                await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 1000 });
                expect(mockFn).toHaveBeenCalledTimes(4);
            });

            it('should handle flush after reset', async () => {
                const mockFn = vi.fn();
                const { debounced, reset, flush } = createAdvancedDebounce(mockFn, { delay: 1000 });

                debounced('first');
                debounced('second');
                debounced('third');
                
                reset();
                debounced('fourth');
                debounced('fifth');
                debounced('sixth');
                
                flush();
                
                expect(mockFn).toHaveBeenCalledTimes(5);
                expect(mockFn).toHaveBeenNthCalledWith(5, 'sixth');
            });

            it('should handle multiple control method calls', async () => {
                const mockFn = vi.fn();
                const { debounced, reset, cancel, flush } = createAdvancedDebounce(mockFn, { delay: 1000 });

                debounced('first');
                cancel();
                reset();
                flush();
                
                expect(mockFn).toHaveBeenCalledTimes(1);
                
                debounced('second');
                debounced('third');
                
                expect(mockFn).toHaveBeenCalledTimes(3);
            });
        });

        describe('real-world scenarios', () => {
            it('should handle search use case with cancel on unmount', async () => {
                const mockSearch = vi.fn();
                const { debounced, cancel } = createAdvancedDebounce(mockSearch, {
                    delay: 500,
                    immediateCount: 1,
                    reducer: (prev: string, curr: string) => curr // Use latest query
                });

                debounced('r');
                debounced('re');
                debounced('rea');
                debounced('react');
                
                expect(mockSearch).toHaveBeenCalledTimes(1);
                
                // Simulate component unmount
                cancel();
                
                await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 500 });
                expect(mockSearch).toHaveBeenCalledTimes(1);
            });

            it('should handle save use case with flush on page unload', () => {
                const mockSave = vi.fn();
                const { debounced, flush } = createAdvancedDebounce(mockSave, {
                    delay: 2000,
                    immediateCount: 0,
                    reducer: (prev: { content: string }, curr: { content: string }) => curr
                });

                debounced({ content: 'draft1' });
                debounced({ content: 'draft2' });
                debounced({ content: 'draft3' });
                
                expect(mockSave).not.toHaveBeenCalled();
                
                // Simulate page unload
                flush();
                
                expect(mockSave).toHaveBeenCalledTimes(1);
                expect(mockSave).toHaveBeenCalledWith({ content: 'draft3' });
            });

            it('should handle analytics batching use case', async () => {
                const mockSendAnalytics = vi.fn();
                const { debounced } = createAdvancedDebounce(mockSendAnalytics, {
                    delay: 1000,
                    immediateCount: 0,
                    reducer: (prev: string[], curr: string[]) => [...prev, ...curr]
                });

                debounced(['click']);
                debounced(['scroll']);
                debounced(['hover', 'focus']);
                debounced(['blur']);
                
                expect(mockSendAnalytics).not.toHaveBeenCalled();
                
                await flushHookEffects({ cycles: 1, turns: 0, advanceTimersMs: 1000 });
                expect(mockSendAnalytics).toHaveBeenCalledTimes(1);
                expect(mockSendAnalytics).toHaveBeenCalledWith(['click', 'scroll', 'hover', 'focus', 'blur']);
            });
        });
    });
});
