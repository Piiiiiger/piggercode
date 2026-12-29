import { db } from "@/storage/db";

export async function writeToSimpleCache(key: string, value: string) {
    await db.simpleCache.upsert({
        where: { key },
        update: { value },
        create: { key, value }
    });
}

export async function readFromSimpleCache(key: string): Promise<string | null> {
    const cache = await db.simpleCache.findFirst({
        where: { key }
    });
    return cache?.value ?? null;
}
