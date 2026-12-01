/** "a", "a and b", "a, b and c" (DEC-195, B5), or with "or". */
export function sentenceList(
    items: readonly string[],
    and: "and" | "or" = "and",
): string {
    if (items.length <= 1) return items.join("");
    return `${items.slice(0, -1).join(", ")} ${and} ${items[items.length - 1]}`;
}
