import { isThrowawayDatabase, NEWCOMER_EMAIL, seedPassword } from "./data";
import type { Db } from "./helpers";
import { hashPassword, id } from "./helpers";

/**
 * Kiran, just signed up and in no business, so Set up Saroh reads as it
 * does the first time ("What are you setting up?", not "Set up another").
 * Nothing makes a business as them: the setup shots stop short of Create.
 *
 * Only on a database on this machine (a local or CI throwaway), like Sam
 * (`staff.ts`). Returns the user's id, or null when it was skipped.
 */
export async function seedNewcomer(
    prisma: Db,
    databaseUrl: string | undefined = process.env.DATABASE_URL,
): Promise<string | null> {
    if (!isThrowawayDatabase(databaseUrl)) return null;

    const user = await prisma.user.upsert({
        where: { email: NEWCOMER_EMAIL },
        update: { name: "Kiran Desai", emailVerified: true },
        create: {
            id: id("user", "newcomer"),
            email: NEWCOMER_EMAIL,
            name: "Kiran Desai",
            emailVerified: true,
        },
    });
    // better-auth's own hasher, as for the owner and the reviewer.
    await prisma.account.upsert({
        where: { id: id("account", "newcomer") },
        update: { password: await hashPassword(seedPassword()) },
        create: {
            id: id("account", "newcomer"),
            accountId: user.id,
            providerId: "credential",
            userId: user.id,
            password: await hashPassword(seedPassword()),
        },
    });
    return user.id;
}
