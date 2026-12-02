import baseConfig, { restrictEnvAccess } from "@saroh/eslint-config/base";

/** @type {import('typescript-eslint').Config} */
export default [
    {
        // Spec files are excluded from tsconfig (build must not compile tests),
        // so the type-aware project service can't parse them. Lint of tests can
        // be reintroduced with the S0-003 isolated test harness.
        ignores: ["dist/**", "**/*.spec.ts", "test/**"],
    },
    ...baseConfig,
    {
        rules: {
            "no-console": ["warn", { allow: ["warn", "error", "info"] }],
            // The built API runs from dist, where only its own dependencies
            // resolve: `express` used through Nest's failed to boot on CI.
            "import/no-extraneous-dependencies": [
                "error",
                {
                    // A developer's tools, run where dev deps are installed.
                    devDependencies: ["src/cli/ask.cli.ts", "eval/**"],
                    packageDir: import.meta.dirname,
                },
            ],
            // 05-P-01: `@Ip()` is Express's `req.ip`, which a caller could
            // steer through X-Forwarded-For; limits key on `@ClientAddress()`.
            "no-restricted-syntax": [
                "error",
                {
                    selector:
                        "ImportDeclaration[source.value='@nestjs/common'] > ImportSpecifier[imported.name='Ip']",
                    message:
                        "Use @ClientAddress() (common/decorators/client-address.decorator.ts): @Ip() trusts X-Forwarded-For, which a caller can write.",
                },
            ],
        },
    },
    ...restrictEnvAccess,
    {
        // Billing map U5: the token path must survive U12's deletion of the
        // provider-subscription path. Last, so it extends (not loses) the
        // env and @Ip() rules above for these files.
        files: [
            "src/modules/billing/tokens/**/*.ts",
            "src/modules/billing/period-bill.ts",
            "src/modules/billing/bill-dates.ts",
        ],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    paths: [
                        {
                            name: "process",
                            importNames: ["env"],
                            message:
                                "Use `import { env } from '~/env'` instead to ensure validated types.",
                        },
                    ],
                    patterns: [
                        {
                            regex: "(^|/)(provider-plan-sync\\.service|addon-charges|term-ending|billing-term|checkout-quote)$",
                            message:
                                "The token path must survive U12's deletion: don't import the provider-subscription path's modules.",
                        },
                    ],
                },
            ],
            "no-restricted-syntax": [
                "error",
                {
                    selector:
                        "ImportDeclaration[source.value='@nestjs/common'] > ImportSpecifier[imported.name='Ip']",
                    message:
                        "Use @ClientAddress() (common/decorators/client-address.decorator.ts): @Ip() trusts X-Forwarded-For, which a caller can write.",
                },
                {
                    selector: "Identifier[name='invoiceRenewalInTx']",
                    message:
                        "The token path must survive U12's deletion: never reference invoiceRenewalInTx.",
                },
            ],
        },
    },
];
