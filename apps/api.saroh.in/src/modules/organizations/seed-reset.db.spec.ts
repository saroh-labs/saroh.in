/**
 * `db:seed:reset` on a database the product has been running on (dev,
 * 30 Nov 2026): a seeded business holds rows the seed didn't write — an
 * order made by hand on a seeded product and customer, a discount used on
 * a seeded order, an invoice the renewal job issued, analytics the API
 * computed. The reset removes them with the business, never a business
 * the seed didn't make, and when it can't finish it changes nothing. The
 * unit is packages/database/src/seed/run.ts (`resetSeeded`, imported from
 * source, as the showcase spec does). Integration project
 * (TEST_DATABASE_URL), plain and `TEST_RLS=on`.
 */
import { prisma } from "@saroh/database";

import { resetSeeded } from "../../../../../packages/database/src/seed/run";

const tag = `${process.pid}${Date.now() % 100000}`;
/** This spec's own seed prefix, so it never meets another spec's rows. */
const P = `seed_rt${tag}_`;
const ORG = `${P}org`;

/** A seeded business with a product, a customer and an order on them. */
async function seededBusiness() {
    await prisma.organization.create({
        data: { id: ORG, name: "Reset Studio", slug: `reset-${tag}` },
    });
    await prisma.store.create({
        data: { id: `${P}store`, name: "Shop", organizationId: ORG },
    });
    await prisma.product.create({
        data: {
            id: `${P}product`,
            organizationId: ORG,
            name: "Tea",
            slug: `tea-${tag}`,
            price: 100,
        },
    });
    await prisma.customer.create({
        data: {
            id: `${P}customer`,
            storeId: `${P}store`,
            email: `c-${tag}@example.com`,
        },
    });
    await prisma.discount.create({
        data: {
            id: `${P}discount`,
            organizationId: ORG,
            code: `TEN${tag}`,
            kind: "PERCENT",
            appliesTo: "ORDER",
        },
    });
    await order(`${P}order`, `S-${tag}`);
}

async function order(id: string, number: string) {
    await prisma.order.create({
        data: {
            id,
            organizationId: ORG,
            storeId: `${P}store`,
            orderId: number,
            customerId: `${P}customer`,
            subtotal: 100,
            total: 100,
            items: {
                create: {
                    id: `${id}_item`,
                    productId: `${P}product`,
                    quantity: 1,
                    price: 100,
                },
            },
        },
    });
}

/** What the running product and the team made in it. */
async function theirRows() {
    // The seed's own discount use, which the reset used to leave (dev).
    await prisma.discountRedemption.create({
        data: {
            id: `${P}redemption`,
            organizationId: ORG,
            discountId: `${P}discount`,
            orderId: `${P}order`,
            amount: 10,
            currency: "INR",
            code: `TEN${tag}`,
            kind: "PERCENT",
        },
    });
    // An order made by hand on the seeded product and customer.
    await order(`hand_order_${tag}`, `H-${tag}`);
    await prisma.invoice.create({
        data: {
            id: `renewal_invoice_${tag}`,
            organizationId: ORG,
            number: `INV-${tag}`,
            currency: "INR",
            subtotal: 100,
            total: 100,
        },
    });
    await prisma.analyticsDailyAggregate.create({
        data: {
            id: `job_agg_${tag}`,
            organizationId: ORG,
            siteId: "",
            date: new Date("2026-11-30T00:00:00Z"),
            type: "pageview",
            dimension: "path",
            dimensionValue: "/",
            count: 3,
        },
    });
}

describe("db:seed:reset on a database the product has run on", () => {
    it("removes a seeded business with what was made in it, and leaves a real one", async () => {
        const real = await prisma.organization.create({
            data: { name: "A real shop", slug: `real-shop-${tag}` },
        });
        await seededBusiness();
        await theirRows();

        const removed = await resetSeeded(prisma, P);

        expect(removed).toBeGreaterThanOrEqual(10);
        expect(await prisma.organization.count({ where: { id: ORG } })).toBe(0);
        expect(
            await prisma.order.count({ where: { id: `hand_order_${tag}` } }),
        ).toBe(0);
        expect(
            await prisma.invoice.count({
                where: { id: `renewal_invoice_${tag}` },
            }),
        ).toBe(0);
        expect(
            await prisma.organization.count({ where: { id: real.id } }),
        ).toBe(1);
    });

    it("when it can't finish, changes nothing", async () => {
        await seededBusiness();
        await theirRows();
        // A seeded login made a staff member of the console: `Restrict`
        // from the user, and outside any business, so the reset stops.
        await prisma.user.create({
            data: { id: `${P}user`, email: `rt-${tag}@saroh.dev`, name: "S" },
        });
        const admin = await prisma.platformAdmin.create({
            data: { userId: `${P}user` },
        });

        await expect(resetSeeded(prisma, P)).rejects.toThrow();

        // Everything is where it was, the invoices and orders too.
        expect(await prisma.organization.count({ where: { id: ORG } })).toBe(1);
        expect(
            await prisma.invoice.count({
                where: { id: `renewal_invoice_${tag}` },
            }),
        ).toBe(1);
        expect(
            await prisma.order.count({ where: { organizationId: ORG } }),
        ).toBe(2);
        expect(
            await prisma.discountRedemption.count({
                where: { id: `${P}redemption` },
            }),
        ).toBe(1);

        await prisma.platformAdmin.delete({ where: { id: admin.id } });
        await resetSeeded(prisma, P);
        expect(await prisma.user.count({ where: { id: `${P}user` } })).toBe(0);
    });
});
