/**
 * A legal text with some of its passages replaced (billing map U14: the
 * Terms, Refund and Privacy text accepted for token billing, drawn while
 * its claim switch is on). Each passage must be in the text exactly once,
 * so a later edit of the owner's text can't leave a replacement silently
 * unapplied: it throws when the module loads, and the tests fail.
 */
export function swapPassages(
    body: string,
    passages: readonly (readonly [from: string, to: string])[],
): string {
    let out = body;
    for (const [from, to] of passages) {
        if (out.split(from).length !== 2) {
            throw new Error(
                `Legal passage not found exactly once: ${from.slice(0, 60)}`,
            );
        }
        out = out.replace(from, () => to);
    }
    return out;
}
