import path from "node:path";
import { defineConfig } from "vitest/config";

/**
 * Unit tests for the workspace app's `lib/` (#287).
 *
 * The app had no test runner at all, so the modules every screen leans on —
 * the 403/404 mapping that decides whether a failure is explained or offered a
 * retry, the editor preferences a merchant's layout is restored from — had
 * nothing pinning them.
 *
 * `node`, not `jsdom`: what is covered here is logic, not components. The
 * components' own states are pinned in `@saroh/ui`, and the four scenes need a
 * real browser, which is `e2e/`. A runner that claims more than it does invites
 * the next person to stop looking.
 */
export default defineConfig({
    resolve: {
        // The same `@/` the app imports by, so a test reads like the code.
        alias: { "@": path.resolve(__dirname) },
    },
    test: {
        environment: "node",
        globals: true,
        // Plans are shown here, as on the e2e stack (DEC-136), so every
        // plan notice and lock is still tested. A test of the hidden state
        // mocks `lib/saroh-billing/plans-shown`.
        env: {
            NEXT_PUBLIC_PLANS: "on",
            NEXT_PUBLIC_API_AREA: "on",
            NEXT_PUBLIC_SHARE_POSTS: "on",
            NEXT_PUBLIC_ASK_AI: "on",
        },
        // A component test that opens a few sheets passes 5s on a busy CI
        // runner and leaves its dialog open for the tests after it (23 Oct:
        // order-sheets, then place-section). Locally they take under a second.
        testTimeout: 15_000,
        // jsdom answers `:modal` slowly enough to time a test out.
        setupFiles: ["./vitest.setup.ts"],
        // Plus the editor's pure helpers that sit beside the component using
        // them, such as what a save can send (`saveable-sections.ts`).
        include: [
            "lib/**/*.test.ts",
            // What a page draws for a role, read as markup (`lib/access`).
            "lib/**/*.test.tsx",
            "components/**/*.test.ts",
            // The editor's shell, pinned while it was split (#260). It opts
            // into jsdom itself; everything else stays on `node`.
            "components/**/*.test.tsx",
            // A route handler's own decisions (`app/open/[organizationId]`).
            "app/**/route.test.ts",
            // Where a page sends someone before drawing (`app/onboarding`).
            "app/**/page.test.tsx",
        ],
    },
});
