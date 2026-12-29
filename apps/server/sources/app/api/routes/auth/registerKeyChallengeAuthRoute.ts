import { verifyAccountContentPublicKeyBinding } from "@piggercode/protocol";
import { z } from "zod";
import * as privacyKit from "privacy-kit";
import { db } from "@/storage/db";
import { inTx, type Tx } from "@/storage/inTx";
import { auth } from "@/app/auth/auth";
import { isAnonymousSignupOpen } from "@/app/auth/authPolicy";
import { enforceLoginEligibility } from "@/app/auth/enforceLoginEligibility";
import { type Fastify } from "../../types";
import { readEncryptionFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { resolveEffectiveDefaultAccountEncryptionMode } from "@piggercode/protocol";

export function registerKeyChallengeAuthRoute(app: Fastify): void {
    app.post('/v1/auth', {
        schema: {
            body: z.object({
                publicKey: z.string(),
                challenge: z.string(),
                signature: z.string(),
                contentPublicKey: z.string().optional(),
                contentPublicKeySig: z.string().optional()
            }).superRefine((value, ctx) => {
                const hasContentKey = typeof value.contentPublicKey === 'string';
                const hasContentSig = typeof value.contentPublicKeySig === 'string';
                if (hasContentKey !== hasContentSig) {
                    ctx.addIssue({
                        code: z.ZodIssueCode.custom,
                        message: 'contentPublicKey and contentPublicKeySig must be provided together'
                    });
                }
            })
        }
    }, async (request, reply) => {
        const tweetnacl = (await import("tweetnacl")).default;
        if (String(request.body.publicKey).length > 512) {
            return reply.code(401).send({ error: 'Invalid public key' });
        }
        let publicKey: ReturnType<typeof privacyKit.decodeBase64>;
        try {
            publicKey = privacyKit.decodeBase64(request.body.publicKey);
        } catch {
            return reply.code(401).send({ error: 'Invalid public key' });
        }
        if (String(request.body.signature).length > 4096 || String(request.body.challenge).length > 4096) {
            return reply.code(401).send({ error: 'Invalid signature' });
        }
        let challenge: Uint8Array;
        try {
            challenge = privacyKit.decodeBase64(request.body.challenge);
        } catch {
            return reply.code(401).send({ error: 'Invalid signature' });
        }
        let signature: Uint8Array;
        try {
            signature = privacyKit.decodeBase64(request.body.signature);
        } catch {
            return reply.code(401).send({ error: 'Invalid signature' });
        }
        if (publicKey.length !== tweetnacl.sign.publicKeyLength) {
            return reply.code(401).send({ error: 'Invalid public key' });
        }
        if (signature.length !== tweetnacl.sign.signatureLength) {
            return reply.code(401).send({ error: 'Invalid signature' });
        }
        const isValid = tweetnacl.sign.detached.verify(challenge, signature, publicKey);
        if (!isValid) {
            return reply.code(401).send({ error: 'Invalid signature' });
        }

        // Defensive: /v1/auth is often the first route hit on a fresh server, and some
        // dev/test entrypoints may register routes without going through startServer().
        // Ensure auth is initialized before issuing tokens.
        await auth.init();

        let contentPublicKey: Uint8Array | null = null;
        let contentPublicKeySig: Uint8Array | null = null;
        if (request.body.contentPublicKey && request.body.contentPublicKeySig) {
            try {
                contentPublicKey = privacyKit.decodeBase64(request.body.contentPublicKey);
                contentPublicKeySig = privacyKit.decodeBase64(request.body.contentPublicKeySig);
            } catch {
                return reply.code(400).send({ error: 'Invalid content key encoding' });
            }
            if (contentPublicKey.length !== tweetnacl.box.publicKeyLength) {
                return reply.code(400).send({ error: 'Invalid contentPublicKey' });
            }
            if (contentPublicKeySig.length !== tweetnacl.sign.signatureLength) {
                return reply.code(400).send({ error: 'Invalid contentPublicKeySig' });
            }

            const isContentKeyValid = verifyAccountContentPublicKeyBinding({
                signingPublicKeyHex: privacyKit.encodeHex(publicKey),
                contentPublicKeyB64: request.body.contentPublicKey,
                contentPublicKeySigB64: request.body.contentPublicKeySig,
            });
            if (!isContentKeyValid) {
                return reply.code(400).send({ error: 'Invalid contentPublicKeySig' });
            }
        }

        const publicKeyHex = privacyKit.encodeHex(publicKey);
        const contentKey = contentPublicKey && contentPublicKeySig
            ? { contentPublicKey: new Uint8Array(contentPublicKey), contentPublicKeySig: new Uint8Array(contentPublicKeySig) }
            : null;
        const findAccount = async (client: Pick<Tx, "account">) => await client.account.findUnique({
            where: { publicKey: publicKeyHex },
            select: { id: true },
        });

        let account = await findAccount(db);
        if (!account) {
            const signUp = await inTx(async (tx) => {
                const madeMeanwhile = await findAccount(tx);
                if (madeMeanwhile) return { account: madeMeanwhile, isNew: false };
                if (!await isAnonymousSignupOpen(process.env, tx)) return null;
                const encryption = readEncryptionFeatureEnv(process.env);
                const made = await tx.account.create({
                    data: {
                        publicKey: publicKeyHex,
                        encryptionMode: resolveEffectiveDefaultAccountEncryptionMode(encryption.storagePolicy, encryption.defaultAccountMode),
                        ...contentKey,
                    },
                    select: { id: true },
                });
                return { account: made, isNew: true };
            });
            if (!signUp) return reply.code(403).send({ error: "signup-disabled" });
            if (signUp.isNew) return reply.send({ success: true, token: await auth.createToken(signUp.account.id) });
            account = signUp.account;
        }

        const eligibility = await enforceLoginEligibility({ accountId: account.id, env: process.env });
        if (!eligibility.ok) {
            // Eligibility can fail closed with 401 (invalid-token) when the account cannot be validated.
            // We intentionally surface a generic auth-style error for 401 to avoid leaking internal details.
            if (eligibility.statusCode === 401) return reply.code(401).send({ error: "Invalid token" });
            if (eligibility.statusCode === 403 && eligibility.error === "provider-required") {
                return reply.code(403).send({ error: "provider-required", provider: eligibility.provider });
            }
            return reply.code(eligibility.statusCode).send({ error: eligibility.error });
        }

        // Important: avoid unnecessary writes during authentication. This route is hit on token refresh and during
        // reconnect flows; a write here can amplify SQLite lock contention and wedge the UI.
        if (contentKey) {
            await db.account.update({ where: { id: account.id }, data: { updatedAt: new Date(), ...contentKey } });
        }

        return reply.send({ success: true, token: await auth.createToken(account.id) });
    });
}
