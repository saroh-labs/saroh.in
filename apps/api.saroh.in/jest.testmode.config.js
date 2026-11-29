/**
 * TEST-MODE project (billing map U15, reused by U13): specs that talk to
 * Razorpay's test mode, run by hand only (`pnpm --filter @saroh/api
 * test:testmode` with `U15_STEP=<step>`). Each spec guards itself and is
 * skipped without the `_TEST_` keys. Never in CI or the gate: the unit and
 * integration projects ignore `*.testmode.spec.ts`.
 *
 * @type {import('jest').Config}
 */
const base = require("./jest.config.js");

module.exports = {
    ...base,
    testMatch: ["<rootDir>/src/**/*.testmode.spec.ts"],
    testPathIgnorePatterns: ["/node_modules/"],
    // A step waits up to 10 minutes for a checkout paid by hand.
    testTimeout: 15 * 60 * 1000,
};
