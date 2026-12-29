import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";

import { db } from "@/storage/db";
import { featuresRoutes } from "@/app/api/routes/features/featuresRoutes";
import { authRoutes } from "./authRoutes";
import { encryptString } from "@/modules/encrypt";
import { createAppCloseTracker } from "../../testkit/appLifecycle";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

const { trackApp, closeTrackedApps } = createAppCloseTracker();

function createTestApp() {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;
    return trackApp(typed);
}

function createAuthBody(seedByte = 7) {
    const seed = new Uint8Array(32).fill(seedByte);
    const kp = tweetnacl.sign.keyPair.fromSeed(seed);
    const challenge = new Uint8Array(32).fill(9);
    const signature = tweetnacl.sign.detached(challenge, kp.secretKey);
    return {
        secretSeed: seed,
        publicKeyHex: privacyKit.encodeHex(new Uint8Array(kp.publicKey)),
        body: {
            publicKey: privacyKit.encodeBase64(new Uint8Array(kp.publicKey)),
            challenge: privacyKit.encodeBase64(new Uint8Array(challenge)),
            signature: privacyKit.encodeBase64(new Uint8Array(signature)),
        },
    };
}

describe("authRoutes (auth policy) (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-auth-policy-",
            initAuth: true,
            initEncrypt: true,
        });
    }, 120_000);

    afterEach(async () => {
        await closeTrackedApps();
        harness.resetEnv();
        vi.unstubAllGlobals();
        await db.accountIdentity.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness.close();
    });

    /** One request for each key, all sent before the first one is answered. */
    async function signInAtOnce(seedBytes: readonly number[]) {
        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();
        const answered = await Promise.all(seedBytes.map(async (seedByte) => (
            await app.inject({ method: "POST", url: "/v1/auth", payload: createAuthBody(seedByte).body })
        )));
        await app.close();
        return answered;
    }

    it("returns 403 signup-disabled when anonymous signup is disabled and the account does not exist", async () => {
        harness.resetEnv({
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
        });

        const { body } = createAuthBody();

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: body,
        });

        expect(res.statusCode).toBe(403);
        expect(res.json()).toEqual({ error: "signup-disabled" });

        await app.close();
    });

    describe("when AUTH_ANONYMOUS_SIGNUP_ENABLED is not set", () => {
        async function signIn(seedByte: number) {
            const app = createTestApp();
            authRoutes(app as any);
            featuresRoutes(app as any);
            await app.ready();
            const auth = await app.inject({ method: "POST", url: "/v1/auth", payload: createAuthBody(seedByte).body });
            const features = (await app.inject({ method: "GET", url: "/v1/features" })).json();
            const offered = {
                signup: features.capabilities.auth.signup.methods.find((m: { id: string }) => m.id === "anonymous")?.enabled,
                provision: features.capabilities.auth.methods
                    .find((m: { id: string }) => m.id === "key_challenge")
                    ?.actions.find((a: { id: string }) => a.id === "provision")?.enabled,
            };
            await app.close();
            return { statusCode: auth.statusCode, body: auth.json(), offered };
        }

        it("takes the relay's first account and then no other, and says so to the app", async () => {
            harness.resetEnv();

            const app = createTestApp();
            featuresRoutes(app as any);
            await app.ready();
            const before = (await app.inject({ method: "GET", url: "/v1/features" })).json();
            expect(before.capabilities.auth.signup.methods).toContainEqual({ id: "anonymous", enabled: true });
            await app.close();

            const first = await signIn(7);
            expect(first.statusCode).toBe(200);
            expect(first.offered).toEqual({ signup: false, provision: false });

            const second = await signIn(8);
            expect(second.statusCode).toBe(403);
            expect(second.body).toEqual({ error: "signup-disabled" });
            expect(await db.account.count()).toBe(1);

            // The account that is there signs in as always.
            expect((await signIn(7)).statusCode).toBe(200);
        });

        it.each([
            { who: "two different people", keys: [7, 8], answers: [200, 403] },
            { who: "one person from two devices", keys: [7, 7], answers: [200, 200] },
        ])("makes one account when $who come at the same moment", async ({ keys, answers }) => {
            harness.resetEnv();
            const answered = await signInAtOnce(keys);
            expect(answered.map((res) => res.statusCode).sort()).toEqual(answers);
            expect(await db.account.count()).toBe(1);
        });

        it("offers and makes no account while the database does not answer", async () => {
            harness.resetEnv();
            const outage = new Error("disk I/O error");
            const lookup = vi.spyOn(db.account, "findFirst").mockRejectedValue(outage);
            const { $transaction } = db;
            Object.assign(db, { $transaction: async () => { throw outage; } });
            try {
                const refused = await signIn(7);
                expect(refused.statusCode).toBe(500);
                expect(refused.offered).toEqual({ signup: false, provision: false });
            } finally {
                lookup.mockRestore();
                Object.assign(db, { $transaction });
            }
            expect(await db.account.count()).toBe(0);
        });
    });

    it("keeps taking new accounts when AUTH_ANONYMOUS_SIGNUP_ENABLED is on", async () => {
        harness.resetEnv({ AUTH_ANONYMOUS_SIGNUP_ENABLED: "true" });
        for (const keys of [[7, 8], [9]]) {
            expect((await signInAtOnce(keys)).every((res) => res.statusCode === 200)).toBe(true);
        }
        expect(await db.account.count()).toBe(3);
    });

    it("returns 404 when key-challenge login is disabled", async () => {
        // With key-challenge disabled, the server must still have at least one other
        // viable login method configured to avoid a hard lockout.
        harness.resetEnv({
            PIGGERCODE_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "github",
            GITHUB_CLIENT_ID: "id",
            GITHUB_CLIENT_SECRET: "secret",
            GITHUB_REDIRECT_URL: "https://example.com/oauth/github/callback",
        });

        const { body } = createAuthBody();

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: body,
        });

        expect(res.statusCode).toBe(404);

        await app.close();
    });

    it("fails fast when key-challenge login is disabled and no other login methods are available", async () => {
        harness.resetEnv({
            PIGGERCODE_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
        });

        const app = createTestApp();
        expect(() => authRoutes(app as any)).toThrow(/no login methods/i);
        await app.close();
    });

    it("does not fail fast when key-challenge login is disabled and a keyless OAuth login method is configured", async () => {
        harness.resetEnv({
            PIGGERCODE_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: "0",
            AUTH_SIGNUP_PROVIDERS: "",
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "0",
            PIGGERCODE_FEATURE_AUTH_OAUTH__KEYLESS_ENABLED: "1",
            PIGGERCODE_FEATURE_AUTH_OAUTH__KEYLESS_PROVIDERS: "github",
            PIGGERCODE_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: "1",
            PIGGERCODE_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            GITHUB_CLIENT_ID: "id",
            GITHUB_CLIENT_SECRET: "secret",
            GITHUB_REDIRECT_URL: "https://example.com/oauth/github/callback",
        });

        const app = createTestApp();
        expect(() => authRoutes(app as any)).not.toThrow();
        await app.close();
    });

    it("returns 403 provider-required when a required identity provider is missing", async () => {
        harness.resetEnv({
            AUTH_REQUIRED_LOGIN_PROVIDERS: "github",
        });

        const { body, publicKeyHex } = createAuthBody();
        await db.account.create({ data: { publicKey: publicKeyHex } });

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: body,
        });

        expect(res.statusCode).toBe(403);
        expect(res.json()).toEqual({ error: "provider-required", provider: "github" });

        await app.close();
    });

    it("issues a token when GitHub is required for login and the account has a linked github identity", async () => {
        harness.resetEnv({
            AUTH_REQUIRED_LOGIN_PROVIDERS: "github",
        });

        const { body, publicKeyHex } = createAuthBody();
        const account = await db.account.create({ data: { publicKey: publicKeyHex } });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "123",
                providerLogin: "octocat",
                profile: { id: 123, login: "octocat" },
            },
        });

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: body,
        });

        expect(res.statusCode).toBe(200);
        const json = res.json();
        expect(json.success).toBe(true);
        expect(typeof json.token).toBe("string");
        expect(json.token.length).toBeGreaterThan(10);

        await app.close();
    });

    it("creates new accounts with encryptionMode=plain when plaintext storage is optional and defaultAccountMode=plain", async () => {
        harness.resetEnv({
            AUTH_ANONYMOUS_SIGNUP_ENABLED: "1",
            PIGGERCODE_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            PIGGERCODE_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: "plain",
        });

        const { body, publicKeyHex } = createAuthBody();

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: body,
        });
        expect(res.statusCode).toBe(200);

        const stored = await db.account.findUnique({
            where: { publicKey: publicKeyHex },
            select: { encryptionMode: true },
        });
        expect(stored?.encryptionMode).toBe("plain");

        await app.close();
    });

    it("returns 403 not-eligible when GitHub is required and the GitHub allowlist does not include the user", async () => {
        harness.resetEnv({
            AUTH_REQUIRED_LOGIN_PROVIDERS: "github",
            AUTH_GITHUB_ALLOWED_USERS: "bob",
        });

        const { body, publicKeyHex } = createAuthBody();
        const account = await db.account.create({ data: { publicKey: publicKeyHex } });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "123",
                providerLogin: "octocat",
                profile: { id: 123, login: "octocat" },
            },
        });

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: body,
        });

        expect(res.statusCode).toBe(403);
        expect(res.json()).toEqual({ error: "not-eligible" });

        await app.close();
    });

    it("returns 403 not-eligible (not 500) when GitHub allowlist is configured but providerLogin is null", async () => {
        harness.resetEnv({
            AUTH_REQUIRED_LOGIN_PROVIDERS: "github",
            AUTH_GITHUB_ALLOWED_USERS: "bob",
        });

        const { body, publicKeyHex } = createAuthBody();
        const account = await db.account.create({ data: { publicKey: publicKeyHex } });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "123",
                providerLogin: null,
                profile: { id: 123, login: "octocat" },
            },
        });

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: body,
        });

        expect(res.statusCode).toBe(403);
        expect(res.json()).toEqual({ error: "not-eligible" });

        await app.close();
    });

    it("returns 403 not-eligible when GitHub org allowlist is configured and the user is not a member (github_app)", async () => {
        const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
        harness.resetEnv({
            AUTH_REQUIRED_LOGIN_PROVIDERS: "github",
            AUTH_GITHUB_ALLOWED_ORGS: "acme",
            AUTH_OFFBOARDING_ENABLED: "1",
            AUTH_OFFBOARDING_INTERVAL_SECONDS: "60",
            AUTH_GITHUB_APP_ID: "1",
            AUTH_GITHUB_APP_PRIVATE_KEY: privateKey.export({ format: "pem", type: "pkcs1" }).toString(),
            AUTH_GITHUB_APP_INSTALLATION_ID_BY_ORG: "acme=123",
        });

        const { body, publicKeyHex } = createAuthBody();
        const account = await db.account.create({ data: { publicKey: publicKeyHex } });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "123",
                providerLogin: "octocat",
                profile: { id: 123, login: "octocat" },
                eligibilityNextCheckAt: new Date(0),
            },
        });

        const originalFetch = globalThis.fetch;
        vi.stubGlobal("fetch", (async (url: any, init?: any) => {
            const href = typeof url === "string" ? url : url?.href?.toString?.() ?? String(url);
            if (href.includes("/app/installations/123/access_tokens")) {
                return new Response(JSON.stringify({ token: "inst_tok", expires_at: new Date(Date.now() + 60_000).toISOString() }), {
                    status: 201,
                    headers: { "content-type": "application/json" },
                });
            }
            if (href.includes("/orgs/acme/members/octocat")) {
                return new Response(JSON.stringify({ message: "Not Found" }), {
                    status: 404,
                    headers: { "content-type": "application/json" },
                });
            }
            throw new Error(`Unexpected fetch: ${href} ${JSON.stringify(init ?? {})}`);
        }) as any);

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: body,
        });

        globalThis.fetch = originalFetch;

        expect(res.statusCode).toBe(403);
        expect(res.json()).toEqual({ error: "not-eligible" });

        await app.close();
    });

    it("returns 200 when GitHub org allowlist is configured and the user is a member (oauth_user_token)", async () => {
        harness.resetEnv({
            AUTH_REQUIRED_LOGIN_PROVIDERS: "github",
            AUTH_GITHUB_ALLOWED_ORGS: "acme",
            AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE: "oauth_user_token",
            GITHUB_STORE_ACCESS_TOKEN: "1",
        });

        const { body, publicKeyHex } = createAuthBody();
        const account = await db.account.create({ data: { publicKey: publicKeyHex } });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "123",
                providerLogin: "octocat",
                profile: { id: 123, login: "octocat" },
                token: encryptString(["user", account.id, "github", "token"], "user_tok") as any,
                eligibilityNextCheckAt: new Date(0),
            },
        });

        const originalFetch = globalThis.fetch;
        vi.stubGlobal("fetch", (async (url: any, init?: any) => {
            const href = typeof url === "string" ? url : url?.href?.toString?.() ?? String(url);
            if (href.includes("/orgs/acme/members/octocat")) {
                const authHeader = (init as any)?.headers?.Authorization ?? (init as any)?.headers?.authorization ?? "";
                if (!String(authHeader).includes("Bearer user_tok")) {
                    return new Response(JSON.stringify({ message: "Unauthorized" }), {
                        status: 401,
                        headers: { "content-type": "application/json" },
                    });
                }
                return new Response(null, { status: 204 });
            }
            throw new Error(`Unexpected fetch: ${href} ${JSON.stringify(init ?? {})}`);
        }) as any);

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: body,
        });

        globalThis.fetch = originalFetch;

        expect(res.statusCode).toBe(200);
        const json = res.json() as any;
        expect(json.success).toBe(true);
        expect(typeof json.token).toBe("string");

        await app.close();
    });

    it("returns 200 when GitHub org allowlist is configured and the user is a member (oauth_user_token via AccountIdentity.token)", async () => {
        harness.resetEnv({
            AUTH_REQUIRED_LOGIN_PROVIDERS: "github",
            AUTH_GITHUB_ALLOWED_ORGS: "acme",
            AUTH_GITHUB_ORG_MEMBERSHIP_SOURCE: "oauth_user_token",
            GITHUB_STORE_ACCESS_TOKEN: "1",
        });

        const { body, publicKeyHex } = createAuthBody();
        const account = await db.account.create({ data: { publicKey: publicKeyHex } });
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId: "123",
                providerLogin: "octocat",
                profile: { id: 123, login: "octocat", avatar_url: "x", name: null } as any,
                token: encryptString(["user", account.id, "github", "token"], "user_tok") as any,
                eligibilityNextCheckAt: new Date(0),
            },
        });

        const originalFetch = globalThis.fetch;
        vi.stubGlobal("fetch", (async (url: any, init?: any) => {
            const href = typeof url === "string" ? url : url?.href?.toString?.() ?? String(url);
            if (href.includes("/orgs/acme/members/octocat")) {
                const authHeader = (init as any)?.headers?.Authorization ?? (init as any)?.headers?.authorization ?? "";
                if (!String(authHeader).includes("Bearer user_tok")) {
                    return new Response(JSON.stringify({ message: "Unauthorized" }), {
                        status: 401,
                        headers: { "content-type": "application/json" },
                    });
                }
                return new Response(null, { status: 204 });
            }
            throw new Error(`Unexpected fetch: ${href} ${JSON.stringify(init ?? {})}`);
        }) as any);

        const app = createTestApp();
        authRoutes(app as any);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/auth",
            payload: body,
        });

        globalThis.fetch = originalFetch;

        expect(res.statusCode).toBe(200);
        const json = res.json() as any;
        expect(json.success).toBe(true);
        expect(typeof json.token).toBe("string");

        await app.close();
    });
});
