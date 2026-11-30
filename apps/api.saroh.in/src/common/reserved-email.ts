import type { SendMailOptions } from "nodemailer";

/**
 * Names that never take mail (RFC 2606, RFC 6761): the `example` second-
 * level domains and the `example`, `test`, `invalid` and `localhost`
 * top-level names. Seeded people and fixtures use them (the showcase's
 * customers, DEC-284); a send to one would only bounce at SES and cost
 * Saroh's sending reputation.
 */
const RESERVED_DOMAINS = new Set(["example.com", "example.org", "example.net"]);
const RESERVED_TLDS = new Set(["example", "test", "invalid", "localhost"]);

/** The domain of an address, lower-cased; `Name <a@b>` is read too. */
function domainOf(address: string): string {
    const bare = /<([^>]*)>/.exec(address)?.[1] ?? address;
    return bare.trim().toLowerCase().split("@").pop() ?? "";
}

/** Whether an address is at a reserved or test name. */
export function isReservedEmailAddress(address: string): boolean {
    const domain = domainOf(address).replace(/\.$/, "");
    if (RESERVED_DOMAINS.has(domain)) return true;
    return RESERVED_TLDS.has(domain.split(".").pop() ?? "");
}

type Recipients = SendMailOptions["to"];
type One = string | { name?: string; address: string };

/** A recipients field as a flat list; a string may hold several, comma-separated. */
function listOf(field: Recipients): One[] {
    if (!field) return [];
    const items = Array.isArray(field) ? field : [field];
    return items.flatMap((item) =>
        typeof item === "string"
            ? item
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean)
            : [item as One],
    );
}

const addressOf = (one: One) => (typeof one === "string" ? one : one.address);

/**
 * The mail without its recipients at reserved names, and which domains
 * were dropped (for the log: domains only, never an address). `kept` is
 * false when no recipient is left.
 */
export function withoutReservedRecipients<
    T extends Pick<SendMailOptions, "to" | "cc" | "bcc">,
>(mail: T): { mail: T; dropped: string[]; kept: boolean } {
    const dropped: string[] = [];
    const out = { ...mail };
    let kept = 0;
    for (const field of ["to", "cc", "bcc"] as const) {
        if (mail[field] === undefined) continue;
        const keep = listOf(mail[field]).filter((one) => {
            if (!isReservedEmailAddress(addressOf(one))) return true;
            dropped.push(domainOf(addressOf(one)));
            return false;
        });
        kept += keep.length;
        out[field] = keep.length > 0 ? keep : undefined;
    }
    // Nothing dropped: the mail exactly as it was.
    if (dropped.length === 0) return { mail, dropped, kept: true };
    return { mail: out, dropped, kept: kept > 0 };
}
