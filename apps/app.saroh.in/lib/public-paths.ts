/**
 * The app's pages anyone may open, signed in or not (`middleware.ts`):
 * Saroh Social's data deletion status, read by whoever asked Meta to have
 * Saroh delete their data (plan saroh-social U8); and a Saroh bill's
 * single-bill pay page (billing map U11, R35), whose link is the whole
 * credential.
 */
const PUBLIC = [
    /^\/social\/deletion\/[^/]+\/?$/,
    /^\/pay\/[A-Za-z0-9_-]{32,}\/?$/,
];

export const isPublicPath = (pathname: string): boolean =>
    PUBLIC.some((p) => p.test(pathname));
