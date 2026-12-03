/**
 * What else lets go of someone as they leave a business, before their
 * membership goes (GC-09): today their Google Calendar, registered at boot
 * by `CalendarSyncModule` (`CalendarReleaseService.releaseMember`). A hook
 * rather than an import, so the team module doesn't pull Google Calendar's
 * controllers into everything that imports it.
 */
export type MemberLeavingHook = (
    organizationId: string,
    membershipId: string,
) => Promise<void>;

let hook: MemberLeavingHook | null = null;

export function setMemberLeavingHook(next: MemberLeavingHook | null): void {
    hook = next;
}

export async function memberLeaving(
    organizationId: string,
    membershipId: string,
): Promise<void> {
    await hook?.(organizationId, membershipId);
}

/**
 * The same letting-go for two endings that remove no membership through
 * the team screen: a business deleted (its clean-up's `keys` step: the
 * memberships stay as records) and a person closing their Saroh account
 * (`onUserDeleting`: the memberships go by cascade). Registered beside the
 * hook above; null when Google Calendar isn't loaded.
 */
export interface ClosingHooks {
    businessDeleted: (organizationId: string) => Promise<void>;
    accountClosing: (userId: string) => Promise<void>;
}

let closing: ClosingHooks | null = null;

export function setClosingHooks(next: ClosingHooks | null): void {
    closing = next;
}

export async function businessDeleted(organizationId: string): Promise<void> {
    await closing?.businessDeleted(organizationId);
}

export async function accountClosing(userId: string): Promise<void> {
    await closing?.accountClosing(userId);
}
