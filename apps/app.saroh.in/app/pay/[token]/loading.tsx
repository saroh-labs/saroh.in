import { Skeleton } from "@saroh/ui/skeleton";

/** The pay page's shape while the bill is read. */
export default function Loading() {
    return (
        <main className="flex min-h-screen items-start justify-center bg-background px-4 py-7 sm:items-center">
            <section
                aria-busy="true"
                aria-label="Loading the bill"
                className="grid w-full max-w-[380px] gap-2.5 rounded-2xl border border-border bg-card px-[22px] py-6"
            >
                <Skeleton className="h-6 w-24" />
                <Skeleton className="h-4 w-40" />
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-9 w-36" />
                <Skeleton className="h-11 w-full" />
            </section>
        </main>
    );
}
