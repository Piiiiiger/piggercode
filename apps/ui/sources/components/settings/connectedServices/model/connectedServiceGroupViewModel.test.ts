import { describe, expect, it, vi } from 'vitest';

import {
    normalizeConnectedServiceGroupPolicy,
    parseConnectedServiceGroupViewModels,
    resolveConnectedServiceGroupMemberIdentity,
    resolveConnectedServiceGroupProfileTitle,
} from './connectedServiceGroupViewModel';

describe('connectedServiceGroupViewModel', () => {
    it('preserves allowance selection while sanitizing unrelated legacy policy fields', () => {
        expect(normalizeConnectedServiceGroupPolicy({
            strategy: 'least_limited',
            autoSwitch: true,
            quotaLimitSelection: { mode: 'selected', providerLimitIds: ['spark'] },
            legacyUnknownField: true,
        })).toMatchObject({
            strategy: 'least_limited',
            autoSwitch: true,
            quotaLimitSelection: { mode: 'selected', providerLimitIds: ['spark'] },
        });
    });

    it('normalizes legacy group projections into a stable group view model', () => {
        const [group] = parseConnectedServiceGroupViewModels([{
            groupId: 'primary',
            label: 'Primary pool',
            activeProfileId: 'work',
            strategy: 'manual',
            autoSwitch: true,
            generation: 4,
            state: { status: 'exhausted', cooldownUntilMs: 1_800_000_000_000 },
            members: [{
                profileId: 'work',
                priority: 10,
                enabled: false,
                state: {
                    exhaustedUntilMs: 1_800_000_010_000,
                    lastFailureKind: 'usage_limit',
                },
            }],
        }]);

        expect(group).toMatchObject({
            groupId: 'primary',
            label: 'Primary pool',
            activeProfileId: 'work',
            generation: 4,
            status: 'needs_members',
            cooldownUntilMs: 1_800_000_000_000,
            policy: {
                strategy: 'manual',
                autoSwitch: true,
            },
            members: [{
                profileId: 'work',
                enabled: false,
                priority: 10,
                exhaustedUntilMs: 1_800_000_010_000,
                lastFailureKind: 'usage_limit',
            }],
        });
    });

    it('normalizes typed limiter fields and surfaces the concrete blocker in member subtitles', () => {
        const [group] = parseConnectedServiceGroupViewModels([{
            groupId: 'primary',
            activeProfileId: 'work',
            members: [
                {
                    profileId: 'work',
                    priority: 10,
                    enabled: true,
                    state: {
                        quotaExhaustedUntilMs: 1_800_000_010_000,
                        rateLimitedUntilMs: 1_800_000_020_000,
                        capacityLimitedUntilMs: 1_800_000_030_000,
                        authInvalidUntilMs: 1_800_000_040_000,
                        lastObservedAtMs: 1_800_000_000_000,
                        lastFailureKind: 'usage_limit',
                    },
                },
            ],
        }]);

        const member = group.members[0]!;

        expect(member).toMatchObject({
            quotaExhaustedUntilMs: 1_800_000_010_000,
            rateLimitedUntilMs: 1_800_000_020_000,
            capacityLimitedUntilMs: 1_800_000_030_000,
            authInvalidUntilMs: 1_800_000_040_000,
            lastObservedAtMs: 1_800_000_000_000,
            blocker: {
                kind: 'auth_invalid',
                untilMs: 1_800_000_040_000,
            },
            readiness: 'auth_invalid',
        });
    });

    it('does not surface expired limiter timestamps as active member blockers', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(1_800_000_100_000));
        try {
            const [group] = parseConnectedServiceGroupViewModels([{
                groupId: 'primary',
                activeProfileId: 'work',
                members: [
                    {
                        profileId: 'work',
                        priority: 10,
                        enabled: true,
                        state: {
                            quotaExhaustedUntilMs: 1_800_000_010_000,
                            lastObservedAtMs: 1_800_000_000_000,
                            lastFailureKind: 'usage_limit',
                        },
                    },
                ],
            }]);

            const member = group.members[0]!;

            expect(member.quotaExhaustedUntilMs).toBe(1_800_000_010_000);
            expect(member.blocker).toBeNull();
            expect(member.readiness).toBe('ready');
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not mark plan-unavailable or validation-blocked members as ready', () => {
        const [group] = parseConnectedServiceGroupViewModels([{
            groupId: 'primary',
            activeProfileId: 'work',
            members: [
                {
                    profileId: 'plan',
                    priority: 10,
                    enabled: true,
                    state: { planUnavailableUntilMs: 1_800_000_050_000 },
                },
                {
                    profileId: 'validation',
                    priority: 20,
                    enabled: true,
                    state: { validationBlockedUntilMs: 1_800_000_060_000 },
                },
            ],
        }]);

        expect(group.members[0]).toMatchObject({
            planUnavailableUntilMs: 1_800_000_050_000,
            blocker: { kind: 'plan_unavailable', untilMs: 1_800_000_050_000 },
            readiness: 'plan_unavailable',
        });

        expect(group.members[1]).toMatchObject({
            validationBlockedUntilMs: 1_800_000_060_000,
            blocker: { kind: 'validation_blocked', untilMs: 1_800_000_060_000 },
            readiness: 'validation_blocked',
        });
    });

    it('resolves a unified member identity with the display label primary and raw id only when distinct', () => {
        const labelled = resolveConnectedServiceGroupMemberIdentity({
            serviceId: 'openai-codex',
            profileId: 'leeroy',
            labelsByKey: { 'openai-codex/leeroy': 'batiplus' },
            profiles: [{ profileId: 'leeroy', providerEmail: 'leeroy.brun@gmail.com' }],
        });
        expect(labelled).toMatchObject({ label: 'batiplus', id: 'leeroy', hasDistinctId: true });
        expect(labelled.secondaryLabel).toBe('leeroy.brun@gmail.com · leeroy');
        expect(labelled.visibleLabel).toContain('leeroy');

        const unlabelled = resolveConnectedServiceGroupMemberIdentity({
            serviceId: 'openai-codex',
            profileId: 'work',
            labelsByKey: {},
        });
        expect(unlabelled).toMatchObject({ label: 'work', id: 'work', hasDistinctId: false });
    });

    it('uses profile labels when resolving group member titles', () => {
        expect(resolveConnectedServiceGroupProfileTitle({
            serviceId: 'openai-codex',
            profileId: 'work',
            labelsByKey: { 'openai-codex/work': 'Work account' },
        })).toBe('Work account');
    });

});
