#!/bin/bash
# The local gate before a batch is pushed (docs/patterns/devops-tooling-and-deploy.md
# → Branches, batches and pull requests). It runs what CI runs, on this machine,
# so a failure costs minutes here instead of a push and a CI round trip. Every step here exists because CI once caught it first —
# docs/architecture/DEV_LEARNINGS.md has the stories.
#
#   pnpm prepush                 secrets, private prices, lint, types, checks, and the unit
#                                tests and vitest specs the branch's changes
#                                reach (what .husky/pre-push runs)
#   pnpm prepush --int           … plus the full unit suites and the API
#                                integration specs the branch's changes reach
#                                (jest --findRelatedTests, plus an always-run
#                                set), in groups, on parallel test databases,
#                                then the same specs again under RLS
#                                (TEST_RLS=on), as CI's two matrix modes
#   pnpm prepush --e2e           … plus the browser specs that cover what the
#                                branch changed (scripts/e2e-affected.mjs), on
#                                desk AND phone, against CI's seeded stack
#                                built from HEAD (E2E_DATABASE_URL), then the
#                                permission-state specs they reach on the
#                                app's production build (CI's "Permission
#                                states (production build)")
#   pnpm prepush --all           --int and --e2e; the browser step runs
#                                alongside the integration groups
#   … --full                     the WHOLE integration suite and every browser
#                                spec (alone: --all --full). CI always does.
#   … --no-cache                 run every step, even ones already passed on
#                                this tree, and bypass turbo's cache
#
# Fast because nothing runs twice:
#   - A step that passes is recorded against the tree it passed on
#     (`git rev-parse HEAD^{tree}`, only when no tracked file is modified), in
#     <git common dir>/prepush-cache/<tree>-<step>. The next run on that tree
#     prints "=== lint PASS (cached)". Per step, so --int reuses the quick
#     steps' passes, and a full unit pass stands in for a changed-only one.
#     Secrets are never cached: a leak lives in history, not in the tree. A
#     tree that differs from a passed one only in docs/ or *.md has passed too.
#   - lint, typecheck, the api's unit tests and every vitest suite run through
#     turbo, for the packages changed since BASE (origin/development) and their
#     dependents — CI's `...[base]` filter — with turbo's local cache (turbo
#     already shares one cache between a checkout and its worktrees).
#   - The quick run tests only what the change reaches: jest --changedSince and
#     vitest --changed, from the newest commit whose tree passed that step, else
#     from the merge base. --int and --all run the full suites.
#   - Integration groups run on PREPUSH_INT_DBS (default 3) test databases at
#     once, TEST_DATABASE_URL's name with -1, -2, … appended, created if missing
#     and reset by the suite's own globalSetup before every group. One jest run
#     over the whole suite can segfault, so the suite is cut into
#     PREPUSH_INT_GROUPS (default 16) shards; a shard that crashes without a
#     jest summary is retried once.
#   - Integration and browser runs are targeted, as the quick run's unit
#     tests are: only the integration specs related to the changed api files
#     (and the permission, RLS and module-annotation specs, always), and only
#     the browser specs whose `// @covers` keys the changes reach. A change
#     to the schema, seed, auth, common/ or the harness runs everything, and
#     --full forces it. A full pass counts for a targeted one.
#   - --e2e and --all, when they have specs to run, stop this repo's `pnpm
#     dev` stack (next dev, nest watch and turbo dev started from this repo
#     or one of its worktrees, matched by command line and path) to free the
#     CPU, and say how to start it again. PREPUSH_KEEP_DEV=1 leaves it
#     running. The quick run never stops anything.
#   - The browser specs run through e2e/run.mjs: fullyParallel on
#     PW_WORKERS (default 4 here), then the `@serial` ones one at a time.
#     One browser run per machine: a second `--e2e` waits for the first's
#     lock (<git common dir>/prepush-e2e.lock, PREPUSH_E2E_LOCK_WAIT
#     seconds, default 1800) instead of taking its ports, and teardown
#     stops only the servers its own run started.
#
# Measured 2026-09-29 (12-core Mac, a batch 209 files ahead): the hook 3s on a
# tree that passed, 19–32s after a code change (was 75s); --int 95s (was
# ~7 min); --all 10.7 min (was ~25), nearly all of it the browser specs.
# Targeted, on a commit touching one screen and one api module: --e2e 105s
# for 2 spec files (was 657s for 25), the integration step 9s for 10 specs
# (was 84s for 381). The CI mirrors added 2026-09-30: RLS after plain +26s
# targeted, +98s whole suite; the permission suite after the browser specs
# +83–102s.
#
# Integration needs TEST_DATABASE_URL naming a database with "test" in it (and a
# changed migration needs REPLAY_DATABASE_URL, a throwaway one; the browser step
# needs E2E_DATABASE_URL, another), and
# PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION set for the reset. It never prints
# any of them. bash 3 compatible (macOS): no mapfile, no associative arrays.
# Always low priority, so the laptop stays usable (owner, 12 Nov 2026): the
# full gate runs builds, browsers, Jest and Vitest at once, which held a load
# of ~15 on a 12-core Mac and froze everything else. nice 10, and on macOS the
# utility QoS clamp (children inherit both): idle cores are still used, but
# anything the person is doing goes first. No opt-out.
if [ -z "${PREPUSH_LOWERED:-}" ]; then
    export PREPUSH_LOWERED=1
    if command -v taskpolicy >/dev/null 2>&1; then
        exec taskpolicy -c utility nice -n 10 bash "$0" "$@"
    fi
    exec nice -n 10 bash "$0" "$@"
fi
set -o pipefail
cd "$(git rev-parse --show-toplevel)" || exit 1

INT=0; E2E=0; USE_CACHE=1; FULL=0
for a in "$@"; do
    case "$a" in
        --int) INT=1 ;;
        --e2e) E2E=1 ;;
        --all) INT=1; E2E=1 ;;
        --full) FULL=1 ;;
        --no-cache) USE_CACHE=0 ;;
        *) echo "unknown option $a"; exit 2 ;;
    esac
done
# --full alone means everything, all of it.
[ "$FULL" = 1 ] && [ "$INT" = 0 ] && [ "$E2E" = 0 ] && { INT=1; E2E=1; }
QUICK=1; { [ "$INT" = 1 ] || [ "$E2E" = 1 ]; } && QUICK=0
T0=$(date +%s)

BASE=${PREPUSH_BASE:-origin/development}
git fetch -q origin development 2>/dev/null || true
# Changed-since is measured from where the branch left BASE, so a BASE that
# moved on does not count its own commits as this branch's changes.
MB=$(git merge-base "$BASE" HEAD 2>/dev/null || echo "$BASE")
CHANGED=$(git diff --name-only "$MB" HEAD)

COMMON=$(cd "$(git rev-parse --git-common-dir)" && pwd)
PASSES=$COMMON/prepush-cache
mkdir -p "$PASSES"
# A tree two weeks old is not coming back.
find "$PASSES" -type f -mtime +14 -delete 2>/dev/null
TURBO_FORCE=""; [ "$USE_CACHE" = 0 ] && TURBO_FORCE="--force=true"

# The tree the pass cache is keyed on: HEAD's, and only when the working tree
# holds nothing else (untracked files are ignored, as git does).
TREE=""
if [ -z "$(git status --porcelain --untracked-files=no)" ]; then
    TREE=$(git rev-parse 'HEAD^{tree}')
else
    echo "    (tracked files are modified: nothing is read from or written to the pass cache)"
fi
# Trees that differ from HEAD's only in docs and Markdown, which no step reads
# (CI's `changes` job skips its code gates on them too): a pass on one of them
# is a pass here. HEAD's own first; then its first-parent ancestors, up to the
# first commit that changed code.
SAME_CODE=$TREE
if [ -n "$TREE" ]; then
    for c in $(git rev-list --first-parent --max-count=20 HEAD~1 2>/dev/null); do
        git diff --name-only "$c" HEAD | grep -vE '^(docs/|.*\.md$)' >/dev/null && break
        SAME_CODE="$SAME_CODE $(git rev-parse "$c^{tree}")"
    done
fi

# A template with its X's works on GNU and BSD mktemp alike; `-t prepush`
# fails on Linux, and every step then reports a FAIL it never ran. Lost
# once to a merge that kept the old line (DEV_LEARNINGS), so stop loudly.
W=$(mktemp -d "${TMPDIR:-/tmp}/prepush.XXXXXX") || {
    echo "prepush: could not make its log directory" >&2
    exit 1
}
LOG=$W/step.log
FAILED=""
# cached <step> [<step that also counts>…]
cached() {
    local s t
    [ "$USE_CACHE" = 1 ] && [ -n "$TREE" ] || return 1
    # Never cached: a leak lives in history, an advisory is published after
    # the tree passed, and a build is a means.
    case "$1" in secrets | private | audit | int-build | deps) return 1 ;; esac
    for t in $SAME_CODE; do
        for s in "$@"; do [ -f "$PASSES/$t-$s" ] && return 0; done
    done
    return 1
}
record() {
    case "$1" in secrets | private | audit | int-build | deps) return 0 ;; esac
    [ -n "$TREE" ] && date +%s >"$PASSES/$TREE-$1"; return 0
}
say() { printf '=== %-16s %s\n' "$1" "$2"; }
# A step that ran but could not check anything (the registry was unreachable)
# writes why to $STEP_SKIP and returns 0; `step` then says SKIP with that
# reason instead of PASS, and doesn't record a pass.
STEP_SKIP="$W/step.skip"
# step <name> <command…>: runs it unless this tree already passed it. A full
# pass of a step counts for its changed-only form ("vitest" for
# "vitest:changed").
step() {
    local name=$1 s; shift
    if cached "$name" "${name%:changed}"; then say "$name" "PASS (cached)"; return 0; fi
    printf '=== %-16s ' "$name"
    s=$(date +%s)
    rm -f "$STEP_SKIP"
    if "$@" >"$LOG" 2>&1; then
        if [ -s "$STEP_SKIP" ]; then
            echo "SKIP — $(cat "$STEP_SKIP") ($(( $(date +%s) - s ))s)"
        else
            echo "PASS ($(( $(date +%s) - s ))s)"; record "$name"
        fi
    else
        echo "FAIL ($(( $(date +%s) - s ))s)"; tail -40 "$LOG"; FAILED="$FAILED $name"
    fi
}
# bg_step <name> <command…>: the same, in the background; bg_report prints it.
# Waits on its own jobs only: the browser run is in the background too.
BG=""; BG_PIDS=""
bg_step() {
    local name=$1; shift
    BG="$BG $name"
    if cached "$name" "${name%:changed}"; then echo cached >"$W/$name.rc"; return 0; fi
    ( s=$(date +%s); "$@" >"$W/$name.log" 2>&1; echo "$? $(( $(date +%s) - s ))" >"$W/$name.rc" ) &
    BG_PIDS="$BG_PIDS $!"
}
bg_report() {
    local name rc secs note p
    for p in $BG_PIDS; do wait "$p"; done
    BG_PIDS=""
    for name in $BG; do
        read -r rc secs note <"$W/$name.rc"
        if [ "$rc" = cached ]; then say "$name" "PASS (cached)"
        elif [ "$rc" = 0 ] && [ -n "$note" ]; then say "$name" "PASS ($note)"; record "$name"
        elif [ "$rc" = 0 ]; then say "$name" "PASS (${secs}s)"; record "$name"
        else say "$name" "FAIL (${secs}s)"; tail -40 "$W/$name.log"; FAILED="$FAILED $name"
        fi
    done
    BG=""
}

# Packages changed since the merge base, and everything that depends on them —
# the same set CI's `...[base]` filter reaches. Asked lazily: a fully cached
# run never starts turbo.
AFFECTED_LIST=""
affected() {
    if [ -z "$AFFECTED_LIST" ]; then
        # A failed query counts every package as affected: an empty answer
        # once skipped the api's unit tests on a batch that changed the api.
        if AFFECTED_RAW=$(pnpm -s exec turbo ls --filter="...[$MB]" 2>/dev/null); then
            AFFECTED_LIST=$(echo "$AFFECTED_RAW" | sed -nE 's/^  ([^ ]+) .*/\1/p')
            # "Nothing affected" must agree with git: code changed under
            # apps/ or packages/ means the query is wrong, so run them all.
            if [ -z "$AFFECTED_LIST" ]; then
                if git diff --name-only "$MB" HEAD | grep -E '^(apps|packages)/' >/dev/null; then
                    AFFECTED_LIST="(all)"
                else
                    AFFECTED_LIST="(none)"
                fi
            fi
        else
            AFFECTED_LIST="(all)"
        fi
    fi
    [ "$AFFECTED_LIST" = "(all)" ] || echo "$AFFECTED_LIST" | grep -x "$1" >/dev/null
}
TURBO="pnpm -s exec turbo run --output-logs=errors-only $TURBO_FORCE"
# Builds two at a time, the rest queued (owner, 12 Nov 2026): a Next
# production build takes 2-3 GB, and seven at once pushed the laptop into swap.
BUILD_CONC="--concurrency=2"
# free_gb: memory the system can hand out now, in whole GB.
free_gb() {
    if command -v vm_stat >/dev/null 2>&1; then
        vm_stat | awk '/page size of/ {ps=$8} /Pages (free|inactive|speculative)/ {gsub(/\./, "", $NF); n += $NF} END {printf "%d", n * ps / 1073741824}'
    else
        awk '/MemAvailable/ {printf "%d", $2 / 1048576}' /proc/meminfo
    fi
}
# wait_for_memory <what>: before a heavy step, wait (up to 10 minutes) while
# under 4 GB is free, instead of piling on and pushing the laptop into swap.
wait_for_memory() {
    local i=0
    while [ "$(free_gb)" -lt 4 ] && [ $i -lt 60 ]; do
        [ $i = 0 ] && echo "    waiting for memory before $1 (under 4 GB free)"
        sleep 10; i=$((i + 1))
    done
}
# Builds what the affected packages' tests import: the packages they depend
# on, and @saroh/database's own build (its prisma generate) when it is one of
# them. Done apart, and the tests then run with --only, because turbo hashes a
# run's pass-through arguments into EVERY task in it: `-- --changed=<sha>`
# made every ^build a cache miss, rebuilt on each commit.
test_deps() {
    local p f=""
    affected x
    for p in $AFFECTED_LIST; do
        [ "$p" = "(none)" ] && continue
        f="$f --filter=$p^..."
    done
    affected @saroh/database && f="$f --filter=@saroh/database"
    [ -n "$f" ] || return 0
    # shellcheck disable=SC2086
    $TURBO build $BUILD_CONC $f
}

# ---------------------------------------------------------------------------
# 4. (defined first, started early) Browser specs for the screens this branch
# touched, on CI's stack.
#
# A mirror of CI's "Browser E2E (seeded stack)" job (.github/workflows/ci.yml,
# `browser-e2e-shard`), not of `pnpm dev`: a fresh database migrated and
# seeded with the showcase, production builds of the api, accounts, app and
# renderer on CI's bare ports, CI's placeholder env, and CI=1. Specs run
# against the long-lived saroh-dev failed 21 times on data drift in one run
# (DEV_LEARNINGS "23 local browser failures, none of them a bug").
#
# It builds and runs from its own detached worktree of HEAD (committed work
# only), so the `.next` of a running `pnpm dev` is never touched and no local
# `.env` leaks in — a runner has none either. It shares nothing with the
# integration step: its own database, CI's ports, which the integration specs
# never bind (they listen on port 0). If one of CI's ports is taken, the step
# says which and stops.
#
# Needs E2E_DATABASE_URL naming a throwaway database with "test" in its name.
# It is dropped and re-created each run. Server logs stay in $E2E_LOGS.
# A route folder or a component folder that changed picks every spec that
# names it. Both projects: the phone has its own bars, sheets and toasts.
# The detached worktree both browser suites run from, at HEAD and installed.
e2e_worktree() {
    local dir=$1
    if [ -d "$dir/.git" ] || [ -f "$dir/.git" ]; then
        git -C "$dir" checkout -q --detach -f "$SHA"
        # Another unit's run leaves its untracked files here (a spec file
        # this tree doesn't have ran, and failed, in T4's run). Ignored
        # files, node_modules and .next, stay.
        git -C "$dir" clean -fdq
    else
        git worktree add -q --detach -f "$dir" "$SHA"
    fi
    cd "$dir"
    echo "--- worktree $dir at $(git rev-parse --short HEAD)"
    # A kept .next built by another Next version breaks the build (16.3.8 →
    # 16.4.2 couldn't resolve its own font loader), so a new lockfile clears it.
    local lock
    lock=$(git hash-object pnpm-lock.yaml)
    if [ "$(cat .prepush-lock 2>/dev/null)" != "$lock" ]; then
        rm -rf apps/*/.next
        echo "$lock" >.prepush-lock
    fi
    pnpm install --frozen-lockfile --prefer-offline
}
# Whether a spec of this run opens the operator console: an `admin:` key in
# its @covers line (admin plan U23). Only then is admin.saroh.in built and
# started, as the marketing site is for its specs. Spec paths are relative
# to e2e/, read from the current directory's tree.
specs_open_admin() {
    local s
    for s in $1; do
        grep -qE '^// @covers.* admin:' "e2e/$s" 2>/dev/null && return 0
    done
    return 1
}
e2e_stack() {
    set -e
    local url=$1 name=$2 dir=$3 specs=$4
    local maint
    maint=$(echo "$url" | sed -E 's#/[^/?]+(\?.*)?$#/postgres#')
    e2e_worktree "$dir"
    pnpm --filter @saroh/database generate

    # CI's job env, verbatim: placeholders that no live service accepts.
    export CI=1 SKIP_ENV_VALIDATION=1 PORT=3333
    # The browser reaches the API on loopback; trusting it lets a spec give
    # each customer its own address (x-forwarded-for), as Cloudflare does,
    # so one run's customers don't share the public rate limits.
    export TRUST_PROXY=private
    export DATABASE_URL="$url" DATABASE_TARGET_CONFIRM="$name"
    export BETTER_AUTH_SECRET=ci-placeholder-secret-at-least-32-characters # gitleaks:allow (CI placeholder)
    export APIKEY_ENC_KEY=fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210 # gitleaks:allow (test key, 32 bytes hex)
    export WEBHOOK_SECRET_KEY=abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789 # gitleaks:allow (test key, 32 bytes hex)
    export BETTER_AUTH_URL=http://localhost:3333
    export BETTER_AUTH_TRUSTED_ORIGINS=http://localhost:3000,http://localhost:3003,http://localhost:3006,http://localhost:3007,http://localhost:3008,http://localhost:3333
    export APP_URL=http://localhost:3003
    export NEXT_PUBLIC_ACCOUNTS_URL=http://localhost:3000
    # Where accounts sends a new account (onboarding); unset, a production
    # build falls back to https://app.saroh.in (signup-from-marketing.spec).
    export NEXT_PUBLIC_APP_URL=http://localhost:3003
    export NEXT_PUBLIC_API_URL=http://localhost:3333
    export NEXT_PUBLIC_BETTER_AUTH_URL=http://localhost:3333
    export NEXT_PUBLIC_ROOT_DOMAIN=localhost
    # Saroh's own plans are shown on this stack (DEC-136), as CI: the plan
    # specs need Settings › Plan and billing and its prompts.
    export NEXT_PUBLIC_PLANS=on
    export EMAIL_FROM="Saroh <noreply@saroh.in>"
    export E2E_APP_URL=http://localhost:3003
    export E2E_ACCOUNTS_URL=http://localhost:3000
    export E2E_API_URL=http://localhost:3333
    export E2E_RENDERER_URL=http://localhost:3005
    # The marketing site (saroh.in, the `web` package), built and started
    # only when a spec that opens it runs (marketing, link-preview, resources,
    # help and privacy specs; plan U29), as CI does: its waitlist forwards to
    # this stack's API, and pricing reads the catalogue there (the
    # placeholder when there is none).
    export E2E_WEB_URL=http://localhost:3002
    # The operator console (admin.saroh.in), built and started only when an
    # `admin:` spec runs (specs_open_admin; admin plan U23), as CI does. The
    # seed's staff login, a Platform owner by grant, signs in to it.
    export E2E_ADMIN_URL=http://localhost:3006
    # Resources pages before their publish date, as CI: without it the Help
    # and Privacy specs skip themselves and test nothing.
    export RESOURCES_PREVIEW=1
    # Templates on, as CI (DEC-135): the gallery on saroh.in and the template
    # picker in the app, which the templates specs open. Unset is off.
    export NEXT_PUBLIC_TEMPLATES=on
    # saroh.in's release switches on, as CI (plan 2026-11-13-002).
    export NEXT_PUBLIC_AI_APPS=on NEXT_PUBLIC_ASK_AI=on NEXT_PUBLIC_SOCIAL=on
    export NEXT_PUBLIC_DEVELOPERS=on NEXT_PUBLIC_DOCS=on
    export NEXT_PUBLIC_WEBSITE_LIBRARY=on
    # Settings › API and AI apps on, as CI: the role specs list its tab.
    export NEXT_PUBLIC_API_AREA=on
    # The redesigned Website area on, as CI (plan 2026-11-18-001). The
    # api's switch is the only one: the app asks the api (DEC-240).
    export WEBSITE_AREA=on
    # Share as a post and Create post on, as CI (DEC-217): app and API.
    export NEXT_PUBLIC_SHARE_POSTS=on SHARE_POSTS=on
    # Ask AI's screens on, as CI (DEC-220).
    export NEXT_PUBLIC_ASK_AI=on
    local web_filter=""
    case " $(echo $specs) " in *marketing.spec.ts* | *link-preview.spec.ts* | *qr-code-maker.spec.ts* | *resources.spec.ts* | *search-pages-content.spec.ts* | *help.spec.ts* | *privacy.spec.ts*) web_filter=--filter=web ;; esac
    local admin_filter=""
    if specs_open_admin "$specs"; then admin_filter=--filter=admin; fi
    # The Global edition's app and accounts (DEC-204), built into
    # `.next-global` and started on 3007 and 3008 only when a Global spec
    # runs, as CI does on every shard. Unset, those specs skip themselves.
    local global=""
    # shellcheck disable=SC2086,SC2116
    case " $(echo $specs) " in *global-screens.spec.ts* | *global-plan-billing.spec.ts*) global=1 ;; esac
    if [ -n "$global" ]; then
        export E2E_GLOBAL_APP_URL=http://localhost:3007
        export E2E_GLOBAL_ACCOUNTS_URL=http://localhost:3008
    else
        unset E2E_GLOBAL_APP_URL E2E_GLOBAL_ACCOUNTS_URL
    fi
    # The API's links to the renderer (pay links, DEC-069 L6): this stack's,
    # never production's saroh.app, which a redirect would otherwise leave for.
    export RENDERER_URL=http://localhost:3005
    # Where the API's emails send someone to accounts: a staff invite's
    # link (admin plan U24) opens this stack's, never production's.
    export ACCOUNTS_URL=http://localhost:3000
    # The only origin the API takes an /admin write from: this stack's console.
    export ADMIN_URL=http://localhost:3006
    export SITE_RELAY_SECRET=saroh-dev-insecure-site-relay-secret-not-for-production
    export SITE_ACCOUNTS_CODE_SECRET=ci-placeholder-site-code-secret-at-least-32-chars # gitleaks:allow (CI placeholder)
    export SITE_CODES_EMAIL_FAKE=log
    # Customers' accounts on merchant sites, as CI and production: the API,
    # saroh.app and the runner all read it, so the account specs run instead
    # of skipping themselves (review #25).
    export SITE_ACCOUNT_AREA=on
    # Many workers share one seeded login: the per-person ceiling (04-F9) is off here.
    export MEMBER_REQUESTS_PER_MINUTE=0
    # Asha sets up a business in every setup spec: the set-ups-a-day ceiling (DEC-227) is off here.
    export BUSINESS_CREATES_PER_DAY=0
    # The link preview tool's spec serves its pages on this machine, which
    # the API's SSRF guard refuses; this test-only list lets it reach them.
    # The API won't boot with it under NODE_ENV=production.
    export LINK_PREVIEW_TEST_HOSTS=127.0.0.1
    # Custom domains on fakes (#861): `.example.com` verifies without DNS and
    # hosting puts a hostname in the state its first label names, so the
    # own-domain spec's hosting states run. Test only, as above; the spec
    # runs them when E2E_DOMAIN_HOSTING says the API has them.
    export DOMAIN_HOSTING_FAKE=1 E2E_DOMAIN_HOSTING=fake
    # Stripe on a fake (U8): made-up keys connect and intents are made without
    # calling Stripe; only the signed webhook settles. Test only, as above;
    # the stripe-checkout spec runs when the runner sees it too.
    export STRIPE_FAKE=1
    # Saroh's own bills on the fake token provider, as CI (test only). Run
    # the token journeys with E2E_SAROH_TOKENS=1 in the environment.
    export SAROH_TOKENS_FAKE=1 E2E_SAROH_TOKENS=1
    # Email keys connect without asking Resend, as CI (test only).
    export COMMS_KEYS_FAKE=1
    export PAYMENTS_ENC_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef # gitleaks:allow (test key, as in the API specs)
    # Ask AI on a script, as CI: nothing calls Anthropic. Test only, as above;
    # the text key is a throwaway for this stack's test conversations.
    export AI_PROVIDER_FAKE=1
    export AI_TEXT_ENC_KEY=fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210 # gitleaks:allow (test key, this stack only)
    # Saroh Social on an in-memory Meta (the social spec), as CI: connecting
    # comes straight back with a made-up account and posts are kept in
    # memory. Test only. Its key is a throwaway that seals only this
    # stack's test channels.
    export SOCIAL_FAKE=1
    # Connect's callback address, as CI; unset, Connect answers 503.
    export API_PUBLIC_URL=http://localhost:3333
    export SOCIAL_ENC_KEY=0011223344556677889900aabbccddeeff0011223344556677889900aabbccdd # gitleaks:allow (test key, this stack only)
    # Google Calendar on an in-memory Google (the google-calendar spec), as
    # CI: consent comes straight back and nothing calls Google. Test only.
    export GOOGLE_CALENDAR_FAKE=1
    export CALENDAR_ENC_KEY=2233445566778899aabbccddeeff00112233445566778899aabbccddeeff0011 # gitleaks:allow (test key, this stack only)

    # The run's database is a copy of a seeded template, "<name>-template",
    # when the template was seeded from the same migrations, schema and seed
    # sources on the same day (e2e_seed_key), within the last
    # PREPUSH_E2E_TEMPLATE_HOURS (default 4): the showcase lays its diary out
    # relative to the moment it runs. The key and the time it was seeded are
    # the template's COMMENT, which a copy does not inherit, so nothing extra
    # lands in the run's database. `CREATE DATABASE … TEMPLATE` is a file
    # copy (about a second, against ~40s of migrate and seed); it needs no one
    # connected to the template, and nothing but this ever connects to it.
    local tpl="$name-template" key meta seeded_at max_age s
    key=$(e2e_seed_key)
    max_age=$(( ${PREPUSH_E2E_TEMPLATE_HOURS:-4} * 3600 ))
    meta=$(psql "$maint" -tAc "SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname = '$tpl'" 2>/dev/null || true)
    seeded_at=$(echo "$meta" | sed -nE "s/^prepush-e2e $key ([0-9]+)$/\1/p")
    s=$(date +%s)
    dropdb --if-exists --force --maintenance-db="$maint" "$name"
    if [ "$USE_CACHE" = 1 ] && [ -n "$seeded_at" ] &&
        [ $(( s - seeded_at )) -lt "$max_age" ]; then
        echo "--- database: a copy of $tpl (seeded $(( (s - seeded_at) / 60 )) min ago, key $key)"
        createdb --maintenance-db="$maint" --template="$tpl" "$name"
        echo "    copied in $(( $(date +%s) - s ))s"
        echo "--- build"
        # shellcheck disable=SC2086
        wait_for_memory "the production builds"
        pnpm turbo run build --log-order=grouped $BUILD_CONC \
            --filter=@saroh/database --filter=@saroh/api --filter=auth \
            --filter=application --filter=sites $web_filter $admin_filter
    else
        echo "--- database: fresh, migrated and seeded (no template for key $key)"
        createdb --maintenance-db="$maint" "$name"
        pnpm --filter @saroh/database db:migrate:deploy

        # As CI: the seed and the build in one turbo run, so they overlap;
        # turbo still makes the seed wait for the builds it runs on
        # (turbo.json). Seeded into the run's own database, so DATABASE_URL —
        # which turbo hashes into every task — is the same on both paths and
        # a build replays from turbo's cache either way.
        echo "--- seed and build"
        # shellcheck disable=SC2086
        wait_for_memory "the production builds"
        pnpm turbo run db:seed:showcase build --log-order=grouped $BUILD_CONC \
            --filter=@saroh/database --filter=@saroh/api --filter=auth \
            --filter=application --filter=sites $web_filter $admin_filter
        echo "    migrated, seeded and built in $(( $(date +%s) - s ))s"

        # Kept for the next run, before anything connects to this one.
        dropdb --if-exists --force --maintenance-db="$maint" "$tpl"
        createdb --maintenance-db="$maint" --template="$name" "$tpl"
        psql "$maint" -qc "COMMENT ON DATABASE \"$tpl\" IS 'prepush-e2e $key $s'"
        echo "    kept as $tpl for the next run"
    fi

    if [ -n "$global" ]; then
        echo "--- build the Global app and accounts"
        NEXT_PUBLIC_APP_URL=http://localhost:3007 NEXT_PUBLIC_ACCOUNTS_URL=http://localhost:3008 \
            pnpm turbo run build:global --log-order=grouped $BUILD_CONC \
            --filter=application --filter=auth
    fi

    # Each server's PID goes in $E2E_LOGS/pids, and teardown (stop_stack)
    # stops those and what they started — never "whatever listens on 3000",
    # which once was another run's stack.
    echo "--- start the stack (logs in $E2E_LOGS)"
    pnpm --filter @saroh/api start >"$E2E_LOGS/api.log" 2>&1 &
    echo $! >>"$E2E_LOGS/pids"
    pnpm --filter auth exec next start -p 3000 >"$E2E_LOGS/accounts.log" 2>&1 &
    echo $! >>"$E2E_LOGS/pids"
    pnpm --filter application exec next start -p 3003 >"$E2E_LOGS/app.log" 2>&1 &
    echo $! >>"$E2E_LOGS/pids"
    pnpm --filter sites exec next start -p 3005 >"$E2E_LOGS/renderer.log" 2>&1 &
    echo $! >>"$E2E_LOGS/pids"
    if [ -n "$web_filter" ]; then
        API_URL=http://localhost:3333 pnpm --filter web exec next start -p 3002 >"$E2E_LOGS/web.log" 2>&1 &
        echo $! >>"$E2E_LOGS/pids"
    fi
    if [ -n "$admin_filter" ]; then
        pnpm --filter admin exec next start -p 3006 >"$E2E_LOGS/admin.log" 2>&1 &
        echo $! >>"$E2E_LOGS/pids"
    fi
    if [ -n "$global" ]; then
        NEXT_DIST_DIR=.next-global NEXT_PUBLIC_EDITION=GLOBAL \
            NEXT_PUBLIC_APP_URL=http://localhost:3007 NEXT_PUBLIC_ACCOUNTS_URL=http://localhost:3008 \
            pnpm --filter auth exec next start -p 3008 >"$E2E_LOGS/accounts-global.log" 2>&1 &
        echo $! >>"$E2E_LOGS/pids"
        NEXT_DIST_DIR=.next-global NEXT_PUBLIC_EDITION=GLOBAL \
            NEXT_PUBLIC_APP_URL=http://localhost:3007 NEXT_PUBLIC_ACCOUNTS_URL=http://localhost:3008 \
            pnpm --filter application exec next start -p 3007 >"$E2E_LOGS/app-global.log" 2>&1 &
        echo $! >>"$E2E_LOGS/pids"
    fi
    wait_up api http://localhost:3333/health "200 307"
    wait_up accounts http://localhost:3000/login "200 307"
    wait_up app http://localhost:3003/ "200 307"
    wait_up renderer http://localhost:3005/preview/not-a-token "200 307 404"
    [ -z "$web_filter" ] || wait_up web http://localhost:3002/ "200"
    # 307: the console sends someone signed out to accounts' sign-in.
    [ -z "$admin_filter" ] || wait_up admin http://localhost:3006/ "200 307"
    [ -z "$global" ] || wait_up accounts-global http://localhost:3008/login "200 307"
    [ -z "$global" ] || wait_up app-global http://localhost:3007/ "200 307"

    # The runner (e2e/run.mjs): sign in once, then desk and phone in
    # parallel on PW_WORKERS, then the @serial tests one at a time.
    echo "--- specs:$specs"
    cd e2e
    # shellcheck disable=SC2086
    wait_for_memory "the browser specs"
    PW_WORKERS=${PW_WORKERS:-4} node run.mjs $specs
}
# What the seeded template depends on: the migrations and schema, the seed
# and everything it imports (the showcase, the block contract its sections
# are checked against, better-auth's password hasher through the lockfile),
# and the day in India, where the seed counts "today". Git's own object ids
# for those paths at HEAD, so it costs nothing. CI's browser shards key their
# database dump on the same files.
e2e_seed_key() {
    local p
    {
        for p in packages/database/prisma packages/database/src \
            packages/database/package.json packages/block-contract/src \
            packages/pricing-catalog/src \
            pnpm-lock.yaml; do
            git rev-parse "HEAD:$p" 2>/dev/null || echo "no $p"
        done
        TZ=Asia/Kolkata date +%F
    } | shasum | cut -c1-12
}
wait_up() {
    local attempt code want
    for attempt in $(seq 1 90); do
        code=$(curl -s -o /dev/null -w '%{http_code}' "$2" || echo 000)
        for want in $3; do
            [ "$code" = "$want" ] && { echo "$1 is up ($code)"; return 0; }
        done
        sleep 2
    done
    echo "$1 never came up (last status $code) — see $E2E_LOGS/$1.log"
    return 1
}
stop_stack() {
    # Only what this run started: the servers' PIDs (e2e_stack writes them)
    # and their descendants — next-server, node dist/main. Never by port: a
    # second run on the same machine once SIGTERMed the first one's stack.
    local all="" kids more p
    [ -n "${E2E_LOGS:-}" ] && [ -f "$E2E_LOGS/pids" ] || return 0
    kids=$(cat "$E2E_LOGS/pids")
    while [ -n "$kids" ]; do
        all="$all $kids"; more=""
        for p in $kids; do more="$more $(pgrep -P "$p" 2>/dev/null | tr '\n' ' ' || true)"; done
        kids=$(echo "$more" | xargs)
    done
    # A server already gone makes kill answer 1: under the caller's `set -e`
    # that would fail a green run from inside its EXIT trap.
    # shellcheck disable=SC2086
    if [ -n "$all" ]; then kill $all 2>/dev/null || true; fi
    rm -f "$E2E_LOGS/pids"
    return 0
}

# One browser run per machine at a time: they share CI's ports, the
# $E2E_DIR worktree and the E2E database. `flock` isn't on macOS, so the
# lock is a directory (mkdir is atomic) under the git common dir holding
# the owner's PID; one whose PID is dead is stale and taken over. A second
# `--e2e` waits up to PREPUSH_E2E_LOCK_WAIT seconds (default 1800) for the
# first to finish, saying whose run it waits on, then fails clearly.
E2E_LOCK=$COMMON/prepush-e2e.lock
e2e_lock() {
    local waited=0 limit=${PREPUSH_E2E_LOCK_WAIT:-1800} holder said=""
    while ! mkdir "$E2E_LOCK" 2>/dev/null; do
        holder=$(cat "$E2E_LOCK/pid" 2>/dev/null)
        if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then
            echo "--- lock: $holder is gone; taking its stale lock"
            rm -rf "$E2E_LOCK"
            continue
        fi
        if [ "$waited" -ge "$limit" ]; then
            echo "e2e lock: another browser run (pid ${holder:-?}) has held $E2E_LOCK for ${limit}s — not starting a second one on its ports"
            return 1
        fi
        [ -z "$said" ] && echo "--- lock: waiting for the browser run in pid ${holder:-?} to finish ($E2E_LOCK)" && said=1
        sleep 5; waited=$((waited + 5))
    done
    echo "$1" >"$E2E_LOCK/pid"
}
e2e_unlock() {
    [ "$(cat "$E2E_LOCK/pid" 2>/dev/null)" = "$1" ] && rm -rf "$E2E_LOCK"
    return 0
}

# This repo's `pnpm dev` stack (portless), started from the main checkout or
# any of its worktrees: turbo dev, next dev, nest watch and the portless
# wrappers, matched by command line AND a path under one of those checkouts,
# plus whatever they started. Never matched by a bare program name.
stop_dev_stack() {
    local roots r pid cmd hit tops="" kids all="" more p restart=""
    roots=$(git worktree list --porcelain | sed -n 's/^worktree //p')
    while read -r pid cmd; do
        case "$cmd" in
            *"turbo run dev"* | *"turbo dev"* | *"next dev"* | *"nest start"* | *"portless/dist/cli.js"*) ;;
            *) continue ;;
        esac
        hit=""
        for r in $roots; do
            [ "$r" = "$E2E_DIR" ] && continue
            case "$cmd" in *"$r/"*) hit=$r ;; esac
        done
        [ -n "$hit" ] || continue
        tops="$tops $pid"
        case "$cmd" in
            *"turbo run dev"*)
                restart="$restart
    (cd $hit && pnpm turbo run dev${cmd##*turbo run dev})" ;;
        esac
    done <<EOF
$(ps -axo pid=,command=)
EOF
    if [ -z "$tops" ]; then
        echo "    (no dev stack of this repo is running)"
        return 0
    fi
    # Their descendants too: next-server, node dist/main, package watchers.
    all=$tops; kids=$tops
    while [ -n "$kids" ]; do
        more=""
        for p in $kids; do more="$more $(pgrep -P "$p" 2>/dev/null | tr '\n' ' ')"; done
        kids=$(echo "$more" | xargs)
        all="$all $kids"
    done
    all=$(echo "$all" | tr " " "\n" | grep . | sort -un | tr "\n" " ")
    echo "=== stop dev stack  (frees the CPU for the build and the specs)"
    for p in $all; do
        cmd=$(ps -o command= -p "$p" 2>/dev/null) || continue
        echo "    stopped $p ${cmd:0:110}"
    done
    # shellcheck disable=SC2086
    kill $all 2>/dev/null || true
    echo "    start it again with \`pnpm dev\` (or \`pnpm dev:app\`) in its checkout; it was:$restart"
}

# 4b. The permission states on a production build: a mirror of CI's
# "Permission states (production build)" job (`permissions-e2e`), which runs
# `pnpm --filter @saroh/e2e test:permissions` with PERMISSIONS_APP_URL and
# PERMISSIONS_API_URL set and nothing else. It is not the seeded stack:
# e2e/permissions.config.ts starts its own two servers through Playwright's
# webServer, a fake api (e2e/fixtures/permissions-api.mjs, per-role answers)
# on 3334 and app.saroh.in built for it — `turbo run build` then `next start`
# on 3004, so errors are redacted as in production. The app's NEXT_PUBLIC_*
# urls point at the fake api and are baked into that build, so it can't share
# the browser step's build of the app; turbo keys each on its env, and both
# replay from its cache the next time. So it runs after the browser specs, in
# the same worktree and under the same lock, and never beside them: one
# production build of the app at a time.
#
# The same env as the runner: only PATH, HOME, USER, TMPDIR and LANG pass
# through from this shell, plus CI=1 and the two urls, so no DATABASE_URL,
# NEXT_PUBLIC_* or other local setting reaches the build.
e2e_perms() {
    set -e
    local dir=$1 specs=$2
    e2e_worktree "$dir"
    echo "--- permission suite:${specs:- every spec}"
    # shellcheck disable=SC2086
    env -i PATH="$PATH" HOME="$HOME" USER="${USER:-}" TMPDIR="${TMPDIR:-/tmp}" \
        LANG="${LANG:-en_US.UTF-8}" CI=1 \
        PERMISSIONS_APP_URL=http://localhost:3004 PERMISSIONS_API_URL=http://localhost:3334 \
        pnpm --filter @saroh/e2e test:permissions $specs
}

E2E_PID=""; E2E_STATUS=""; PERM_STATUS=""
# The specs are chosen by scripts/e2e-affected.mjs: every spec names what it
# exercises (`// @covers app:/commerce/orders api:orders …`), and the branch's
# changed files are mapped onto those keys through an import scan of the apps
# and the api. A global change (schema, seed, ui, auth, tooling, CI, root
# config) picks all of them; so does --full. CI always runs every spec.
# The permission suite is chosen the same way (`--suite permissions`, its
# specs' @covers name the app routes they open); an api change never picks
# it, since it answers with a fake api.
e2e_start() {
    local total ports p
    # Keyed on HEAD's tree even when files are modified: HEAD is what it tests.
    E2E_TREE=$(git rev-parse 'HEAD^{tree}')
    if [ "$FULL" = 1 ]; then
        E2E_STEP=e2e-desk-phone; PERM_STEP=e2e-permissions
    else
        E2E_STEP=e2e-desk-phone:affected; PERM_STEP=e2e-permissions:affected
    fi
    if [ "$USE_CACHE" = 1 ] && { [ -f "$PASSES/$E2E_TREE-$E2E_STEP" ] ||
        [ -f "$PASSES/$E2E_TREE-e2e-desk-phone" ]; }; then
        E2E_STATUS=cached
    else
        total=$(ls e2e/tests/*.spec.ts | wc -l | tr -d ' ')
        if [ "$FULL" = 1 ]; then
            specs=$(cd e2e && ls tests/*.spec.ts)
            echo "=== e2e selection   all $total specs (--full)"
        else
            specs=$(echo "$CHANGED" | node scripts/e2e-affected.mjs --stdin 2>"$W/e2e-why.log")
            echo "=== e2e selection   $(head -1 "$W/e2e-why.log" | sed 's/^e2e: //')"
            sed -n '2,60p' "$W/e2e-why.log"
            [ "$(wc -l <"$W/e2e-why.log")" -gt 60 ] && echo "      … (full list: $W/e2e-why.log)"
        fi
        specs=$(echo ${PREPUSH_E2E_SPECS:-$specs})  # PREPUSH_E2E_SPECS: run just these (tests/x.spec.ts …)
        e2e_db=$(echo "${E2E_DATABASE_URL:-}" | sed -E 's#^.*/([^/?]+)(\?.*)?$#\1#')
        if [ -z "$specs" ]; then E2E_STATUS=none
        elif [ -z "${E2E_DATABASE_URL:-}" ] || ! echo "$e2e_db" | grep -q test; then E2E_STATUS=nodb
        else E2E_STATUS=run
        fi
    fi
    if [ "$USE_CACHE" = 1 ] && { [ -f "$PASSES/$E2E_TREE-$PERM_STEP" ] ||
        [ -f "$PASSES/$E2E_TREE-e2e-permissions" ]; }; then
        PERM_STATUS=cached
    else
        if [ "$FULL" = 1 ]; then
            perm_specs=""; PERM_STATUS=run
            echo "=== permissions     every spec (--full)"
        else
            perm_specs=$(echo "$CHANGED" | node scripts/e2e-affected.mjs --suite permissions --stdin 2>"$W/perm-why.log")
            echo "=== permissions     $(head -1 "$W/perm-why.log" | sed 's/^e2e: //')"
            sed -n '2,20p' "$W/perm-why.log"
            perm_specs=$(echo $perm_specs)
            if [ -z "$perm_specs" ]; then PERM_STATUS=none; else PERM_STATUS=run; fi
        fi
    fi
    [ "$E2E_STATUS" = run ] || [ "$PERM_STATUS" = run ] || return 0

    # Only a run that has specs to run takes the CPU back from `pnpm dev`.
    if [ "${PREPUSH_KEEP_DEV:-}" = 1 ]; then
        echo "    (PREPUSH_KEEP_DEV=1: the dev stack is left running)"
    else
        stop_dev_stack
    fi
    [ -n "$(git status --porcelain)" ] && \
        echo "    (uncommitted changes are not in the browser run: it tests HEAD)"
    SHA=$(git rev-parse HEAD)
    E2E_LOGS=$(mktemp -d "${TMPDIR:-/tmp}/prepush-e2e-logs.XXXXXX")
    [ "$E2E_STATUS" = run ] &&
        echo "=== e2e (in the background) $(echo "$specs" | wc -w | tr -d ' ') spec files, desk + phone"
    [ "$PERM_STATUS" = run ] &&
        echo "=== permissions (in the background, after the browser specs) desk + phone, production build"
    ports=""
    [ "$E2E_STATUS" = run ] && ports="3333 3000 3003 3005"
    # The marketing site, when its spec is in the run (e2e_stack).
    [ "$E2E_STATUS" = run ] && case " $(echo $specs) " in
        *marketing.spec.ts* | *link-preview.spec.ts* | *qr-code-maker.spec.ts* | *resources.spec.ts* | *search-pages-content.spec.ts* | *help.spec.ts* | *privacy.spec.ts*) ports="$ports 3002" ;; esac
    # The operator console, when an `admin:` spec is in the run.
    [ "$E2E_STATUS" = run ] && specs_open_admin "$specs" && ports="$ports 3006"
    [ "$PERM_STATUS" = run ] && ports="$ports 3004 3334"
    trap stop_stack EXIT
    # In the background: the lock first (waiting on another run, if one is
    # going), then CI's ports — free, or taken by something that isn't a
    # browser run — and only then the worktree, the database and the stack;
    # then the permission suite. Each part leaves "<rc> <seconds>" in
    # $E2E_LOGS/<part>.rc.
    (
        me=$(sh -c 'echo $PPID')
        e2e_lock "$me" || exit 3
        # The stack goes before the lock does, so the next run finds the
        # ports free; a signal takes the same way out.
        trap 'stop_stack; e2e_unlock "$me"' EXIT
        trap 'exit 130' INT TERM
        busy=""
        for p in $ports; do
            lsof -nP -iTCP:$p -sTCP:LISTEN >/dev/null 2>&1 && busy="$busy $p"
        done
        if [ -n "$busy" ]; then
            echo "e2e ports taken:$busy — stop whatever listens there (a bare-port dev server?)"
            exit 4
        fi
        if [ "$E2E_STATUS" = run ]; then
            s=$(date +%s)
            ( e2e_stack "$E2E_DATABASE_URL" "$e2e_db" "$E2E_DIR" "$specs" ) >"$E2E_LOGS/run.log" 2>&1
            echo "$? $(( $(date +%s) - s ))" >"$E2E_LOGS/browser.rc"
            stop_stack
        fi
        if [ "$PERM_STATUS" = run ]; then
            s=$(date +%s)
            ( e2e_perms "$E2E_DIR" "$perm_specs" ) >"$E2E_LOGS/permissions.log" 2>&1
            echo "$? $(( $(date +%s) - s ))" >"$E2E_LOGS/permissions.rc"
        fi
    ) >"$E2E_LOGS/job.log" 2>&1 &
    E2E_PID=$!
}
# e2e_part <step> <part> <log> <grep pattern>: one part's result.
e2e_part() {
    local step=$1 part=$2 log=$3 pattern=$4 rc secs
    if [ ! -f "$E2E_LOGS/$part.rc" ]; then
        say "$step" "FAIL (never ran)"
        tail -5 "$E2E_LOGS/job.log"
        echo "    logs: $E2E_LOGS"
        FAILED="$FAILED $step"; return 0
    fi
    read -r rc secs <"$E2E_LOGS/$part.rc"
    if [ "$rc" = 0 ]; then
        say "$step" "PASS (${secs}s)"
        # It tested HEAD's tree, whatever the working tree holds.
        date +%s >"$PASSES/$E2E_TREE-$step"
    else
        say "$step" "FAIL (${secs}s)"
        grep -E "$pattern" "$E2E_LOGS/$log" | tail -40
        echo "    run log and server logs: $E2E_LOGS"
        FAILED="$FAILED $step"
    fi
}
e2e_finish() {
    case "$E2E_STATUS" in
        cached) say "$E2E_STEP" "PASS (cached)" ;;
        none) say e2e "no spec covers what changed (scripts/e2e-affected.mjs); CI runs them all" ;;
        nodb) say e2e "FAIL — set E2E_DATABASE_URL to a throwaway *test* database (it is dropped and re-created)"
            FAILED="$FAILED e2e(db)" ;;
    esac
    case "$PERM_STATUS" in
        cached) say "$PERM_STEP" "PASS (cached)" ;;
        none) say permissions "no permission spec covers what changed (--suite permissions); CI runs them all" ;;
    esac
    [ -n "$E2E_PID" ] || return 0
    [ "$INT" = 1 ] && echo "    (waiting for the browser run)"
    wait "$E2E_PID"
    [ "$E2E_STATUS" = run ] && e2e_part "$E2E_STEP" browser run.log \
        "✘|^\s+[0-9]+ (failed|passed|skipped|flaky)|never came up|Error:|=== e2e:"
    [ "$PERM_STATUS" = run ] && e2e_part "$PERM_STEP" permissions permissions.log \
        "✘|^\s+[0-9]+ (failed|passed|skipped|flaky)|Error:|ELIFECYCLE|Timed out|already used"
    stop_stack
    trap - EXIT
}

# ---------------------------------------------------------------------------
# 1. Secrets. The repo is public: a hit is a leak, not a lint. Never cached:
# a secret committed and then deleted leaves the same tree behind.
if [ "$INT" = 1 ]; then
    case "${TEST_DATABASE_URL:-}" in
        *test*) ;;
        *) echo "TEST_DATABASE_URL must name a test database"; exit 1 ;;
    esac
fi
# Ctrl-C stops everything this run started: workers, jest, the e2e stack.
trap 'trap - INT TERM; [ -n "$E2E_PID" ] && stop_stack; kill 0' INT TERM
if command -v gitleaks >/dev/null 2>&1; then
    step secrets gitleaks git . --redact --no-banner --exit-code 1 \
        --log-opts="$BASE..HEAD"
else
    echo "=== secrets          SKIP — install gitleaks (brew install gitleaks); CI runs it"
fi

# Saroh's real prices and limits never enter the public repo; they live in
# the database. The values to look for live on the owner's machine only
# (scripts/check-private-terms.sh says where). Never cached, like secrets.
step private scripts/check-private-terms.sh "$STEP_SKIP"

# CI's dependency audit (critical only), the same rule: a critical advisory
# fails; an unreachable registry is a SKIP, which CI runs again. Never cached,
# because a new advisory fails a tree that passed yesterday (#771, Next.js
# next/og RCE).
#
# What counts as unreachable: the socket and DNS errors, pnpm's own fetch and
# bad-response codes, and "offline". Anything else is a real failure, and its
# reason is printed: the advisory table's lines, else the output's last 20.
AUDIT_NET_ERRORS='ERR_SOCKET_TIMEOUT|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|FetchError|ERR_PNPM_FETCH_5|ERR_PNPM_AUDIT_BAD_RESPONSE|offline'
# One attempt, bounded: `timeout 60` where there is one (gtimeout from
# coreutils on a Mac), else pnpm's own fetch timeout and one quick retry.
# PREPUSH_AUDIT_REGISTRY points it elsewhere, to try the offline path by hand.
audit_once() {
    if command -v timeout >/dev/null 2>&1; then
        timeout 60 pnpm audit --audit-level critical ${PREPUSH_AUDIT_REGISTRY:+--registry "$PREPUSH_AUDIT_REGISTRY"}
    elif command -v gtimeout >/dev/null 2>&1; then
        gtimeout 60 pnpm audit --audit-level critical ${PREPUSH_AUDIT_REGISTRY:+--registry "$PREPUSH_AUDIT_REGISTRY"}
    else
        npm_config_fetch_timeout=20000 npm_config_fetch_retries=1 \
            npm_config_fetch_retry_mintimeout=2000 npm_config_fetch_retry_maxtimeout=5000 \
            pnpm audit --audit-level critical ${PREPUSH_AUDIT_REGISTRY:+--registry "$PREPUSH_AUDIT_REGISTRY"}
    fi
}
audit_critical() {
    local out rc attempt lines
    for attempt in 1 2 3; do
        out=$(audit_once 2>&1) && return 0
        rc=$?
        # 124: the attempt ran out its 60s, which is the registry not answering.
        if [ "$rc" != 124 ] && ! printf '%s' "$out" | grep -iE "$AUDIT_NET_ERRORS" >/dev/null; then
            lines=$(printf '%s\n' "$out" | grep -E '│ (critical|Package|Vulnerable|Patched)|More info|Severity')
            if [ -n "$lines" ]; then
                printf '%s\n' "$lines"
            else
                printf '%s\n' "$out" | tail -20
            fi
            return 1
        fi
        echo "audit: registry unreachable (attempt $attempt of 3, exit $rc)"
        [ "$attempt" -lt 3 ] && sleep 3
    done
    echo "registry unreachable; CI will run it" >"$STEP_SKIP"
    return 0
}
step audit audit_critical

E2E_DIR=${PREPUSH_E2E_DIR:-${TMPDIR:-/tmp}/saroh-prepush-e2e}
if [ "$E2E" = 1 ]; then
    # Started now: it builds from its own worktree while everything else runs.
    e2e_start
fi

# 2. Static checks and unit tests, side by side.
#
# The check:* scripts read sources only, so they start at once. Everything
# that goes through turbo first waits for one build of what the affected
# packages import (test_deps), then runs with --only, so no two turbo runs
# ever build the same package at the same time.
bg_step branch-base pnpm run check:branch-base
bg_step routes pnpm run check:routes
bg_step catalog-lock pnpm run check:catalog-lock
bg_step edge-headers pnpm run check:edge-headers
bg_step security-headers pnpm run check:security-headers
bg_step deploy-env pnpm run check:deploy-env
bg_step blocks pnpm run check:blocks
bg_step site-motion pnpm run check:site-motion
bg_step cycles pnpm run check:cycles
bg_step private-terms-test pnpm run check:private-terms
# The lists every public route must be on. They read the controllers from
# disk, so `--changedSince` never picks them for a new controller: a new
# public address passed the quick gate and failed CI (3 Dec 2026).
bg_step route-lists pnpm run check:route-lists
bg_step e2e-covers pnpm run check:e2e-covers
bg_step merchant-site-tracking pnpm run check:merchant-site-tracking
bg_step migration-ids pnpm run check:migration-ids
bg_step decision-ids pnpm run check:decision-ids
bg_step mktemp pnpm run check:mktemp
bg_step website-area-switch pnpm run check:website-area-switch
bg_step domains pnpm run check:domains
bg_step openapi pnpm run check:openapi
bg_step docs-links pnpm run check:docs-links
bg_step shared-data pnpm run check:shared-data
bg_step edition-branches pnpm run check:edition-branches
bg_step date-inputs pnpm run check:date-inputs
bg_step native-selects pnpm run check:native-selects
bg_step admin-money pnpm run check:admin-money
bg_step overlays pnpm run check:overlays
bg_step choices pnpm run check:choices
bg_step history-state pnpm run check:history-state
bg_step e2e-signed-in-request pnpm run check:e2e-signed-in-request
bg_step client-calls pnpm run check:client-calls
bg_step query-keys pnpm run check:query-keys
bg_step rq-routes pnpm run check:rq-routes
bg_step rq-refresh pnpm run check:rq-refresh
bg_step db-teardown pnpm run check:db-teardown
bg_step icon-button-tips pnpm run check:icon-button-tips
bg_step tag-strip pnpm run check:tag-strip
bg_step titles pnpm run check:titles
bg_step words pnpm run check:words
bg_step content-dates pnpm run check:content-dates "$BASE"
# Production's release switches: each on one is ready (pages, shots,
# claims rows), and nothing behind an off one is dated ahead (U15).
bg_step feature-release pnpm run check:feature-release
bg_step formats pnpm run check:formats
bg_step copy pnpm run check:copy
bg_step dupes pnpm run check:dupes

# Unit tests. The quick run takes only the specs the change reaches; --int and
# --all run the full suites. As CI: the api's unit tests mock the environment,
# so its zod check is skipped.
#
# "Changed" is counted from the newest commit on this branch whose tree
# already passed that step (the specs its changes reached passed there, and
# everything before it was covered by that run's own base), else from the
# merge base. A small commit on a branch that passed a moment ago tests only
# what that commit reaches, not the whole branch again.
since() {
    local c t s
    [ "$USE_CACHE" = 1 ] || { echo "$MB"; return 0; }
    for c in $(git rev-list --first-parent --max-count=50 "$MB..HEAD" 2>/dev/null); do
        t=$(git rev-parse "$c^{tree}")
        for s in "$@"; do
            [ -f "$PASSES/$t-$s" ] && { echo "$c"; return 0; }
        done
    done
    echo "$MB"
}
# Capped, because everything below starts at once beside the browser run's
# five production builds. Uncapped, Jest and every package's Vitest each start
# a worker per core: on a 12-core, 24 GB laptop vitest ran 7x slower than
# alone (138s against 20s), a 120s seed test timed out, and prisma generate
# and Jest workers crashed (DEV_LEARNINGS, 5 Oct 2026). CI runs each job on
# its own machine and is unchanged.
GATE_TURBO="$TURBO --concurrency=${PREPUSH_TURBO_CONCURRENCY:-3}"
JEST_WORKERS="--maxWorkers=${PREPUSH_JEST_WORKERS:-4} --workerIdleMemoryLimit=1GB"
VITEST_WORKERS="--maxWorkers=${PREPUSH_VITEST_WORKERS:-2}"
if [ "$QUICK" = 1 ]; then
    API_UNIT=api-unit:changed; VITEST=vitest:changed; SEEDS=seeds:changed
    JEST_ARGS="-- --changedSince=$(since api-unit:changed api-unit) $JEST_WORKERS"
    VITEST_ARGS="-- --changed=$(since vitest:changed vitest) --passWithNoTests $VITEST_WORKERS"
    SEED_ARGS="-- --changed=$(since seeds:changed seeds) --passWithNoTests $VITEST_WORKERS"
else
    API_UNIT=api-unit; VITEST=vitest; SEEDS=seeds
    JEST_ARGS="-- $JEST_WORKERS"; VITEST_ARGS="-- $VITEST_WORKERS"
    SEED_ARGS="-- $VITEST_WORKERS"
fi

if ! cached lint || ! cached typecheck || ! cached "$API_UNIT" api-unit ||
    ! cached "$VITEST" vitest || ! cached "$SEEDS" seeds; then
    step deps test_deps
fi
# lint and typecheck over the affected packages, as CI's static job.
bg_step lint $GATE_TURBO lint --only --filter="...[$MB]"
bg_step typecheck $GATE_TURBO typecheck --only --filter="...[$MB]"
if cached "$API_UNIT" api-unit; then
    BG="$BG $API_UNIT"; echo cached >"$W/$API_UNIT.rc"
elif ! affected @saroh/api; then
    BG="$BG $API_UNIT"; echo "0 0 the api is not affected" >"$W/$API_UNIT.rc"
else
    # shellcheck disable=SC2086
    bg_step "$API_UNIT" env SKIP_ENV_VALIDATION=1 $TURBO test:unit --only \
        --filter=@saroh/api $JEST_ARGS
fi
# CI's unit job sets these (.github/workflows/ci.yml, job "unit"); run the
# same here, or a test that reads one passes locally and fails in CI
# (seed/staff.test.ts and user-menu.test.tsx, 19 Oct 2026). Keep in step
# with the job's env; its placeholder auth secret is left out on purpose.
CI_UNIT_ENV=(
    DATABASE_URL=postgresql://postgres:postgres@localhost:5432/saroh_ci_dummy
    BETTER_AUTH_URL=http://localhost:3333
    APP_URL=http://localhost:3003
    CORS_ORIGIN=http://localhost:3000
    NEXT_PUBLIC_ACCOUNTS_URL=http://localhost:3000
    NEXT_PUBLIC_API_URL=http://localhost:3333
    NEXT_PUBLIC_BETTER_AUTH_URL=http://localhost:3333
    NEXT_PUBLIC_ROOT_DOMAIN=saroh.app
)
# Every other package with a `test` script, as CI's unit job runs them, but
# the database package: its demo-seed tests build 70 days of a business and
# take most of a minute alone, so they run after this burst, not inside it.
# shellcheck disable=SC2086
bg_step "$VITEST" env "${CI_UNIT_ENV[@]}" $GATE_TURBO test --only --filter="...[$MB]" --filter='!@saroh/api' \
    --filter='!@saroh/database' $VITEST_ARGS
bg_report
if cached "$SEEDS" seeds; then
    say "$SEEDS" "PASS (cached)"
elif affected @saroh/database; then
    # shellcheck disable=SC2086
    step "$SEEDS" env "${CI_UNIT_ENV[@]}" $TURBO test --only \
        --filter=@saroh/database $SEED_ARGS
fi

# A new migration must replay onto an empty database and match schema.prisma.
# REPLAY_DATABASE_URL names a throwaway database (its name must contain "test"),
# dropped and re-created each run: the replay must start from nothing.
replay() {
    local rdb rmaint
    rdb=$(echo "$REPLAY_DATABASE_URL" | sed -E 's#^.*/([^/?]+)(\?.*)?$#\1#')
    rmaint=$(echo "$REPLAY_DATABASE_URL" | sed -E 's#/[^/?]+(\?.*)?$#/postgres\1#')
    case "$rdb" in *test*) ;; *) echo "REPLAY_DATABASE_URL must name a *test* database"; return 1 ;; esac
    dropdb --if-exists --force --maintenance-db="$rmaint" "$rdb" &&
        createdb --maintenance-db="$rmaint" "$rdb" &&
        DATABASE_URL="$REPLAY_DATABASE_URL" DATABASE_TARGET_CONFIRM="$rdb" \
            pnpm --filter @saroh/database db:verify:replay &&
        # Then, on the same database rebuilt to just before it, the billing
        # profiles migration's data move against rows (DEC-167): the replay
        # runs it on an empty database, where none of its rules meet a row.
        MIGFOLD_DATABASE_URL="$REPLAY_DATABASE_URL" pnpm run check:migration-fold
}
if echo "$CHANGED" | grep "^packages/database/prisma/" >/dev/null; then
    case "${REPLAY_DATABASE_URL:-}" in
        # Beside the integration run: its own database, mostly waiting on Postgres.
        *test*) bg_step db-replay replay ;;
        *)
            if cached db-replay; then say db-replay "PASS (cached)"; else
                say db-replay "SKIP — migrations changed: set REPLAY_DATABASE_URL to a throwaway *test* database"
                [ "$INT" = 1 ] && FAILED="$FAILED db-replay(unset)"
            fi ;;
    esac
fi

# A dependency or an app's Next, OpenNext or wrangler config changed: accounts'
# sign-in pages must answer in the Workers runtime, where nothing else here
# runs Next (23 Oct 2026: Next 16.4.2 on OpenNext 1.20.9, every Worker 500).
# The same paths as CI's cf-runtime job (.github/workflows/ci.yml).
CF_RUNTIME_RE='^(pnpm-lock\.yaml|pnpm-workspace\.yaml|apps/[^/]+/(package\.json|wrangler\.[^/]+|open-next\.config\.[^/]+|next\.config\.[^/]+))$'
if echo "$CHANGED" | grep -E "$CF_RUNTIME_RE" >/dev/null; then
    step cf-runtime bash scripts/check-cf-runtime.sh
fi

# ---------------------------------------------------------------------------
# 3. API integration, in shards on parallel databases.
#
# One jest run over the whole suite can crash a worker (a segfault, no
# summary), so the suite is cut into INT_GROUPS shards (jest --shard, as CI cuts
# it). N workers each own one database and take the next unclaimed shard until
# none are left; every shard's globalSetup resets its worker's database
# (`prisma db push --force-reset`), and inside a shard the specs run serially
# with a TRUNCATE between files. Two runs on one database reset each other's
# rows and fail at random, so no two workers ever share one. Each worker also
# has its own TMPDIR: the fake site-code outbox is a file per email there.
#
# Two modes, as CI's matrix: plain (INT_TAG=int), then RLS (INT_TAG=int-rls,
# TEST_RLS=on), where each shard's globalSetup replays the migrations (where
# the policies live; ~3s) and the specs connect as a NOBYPASSRLS role
# (apps/api.saroh.in/test/rls-mode.ts). RLS runs after plain, on the same
# PREPUSH_INT_DBS databases, never beside it: every reset drops and re-creates
# the whole schema in one transaction, and Postgres' lock table is shared by
# every database (max_locks_per_transaction × max_connections, 6,400 slots
# on a default install). A reset holds one lock per table, index and sequence,
# ~800 of them, so twice the resets at once, beside another checkout's run,
# can end in "out of shared memory". The RLS
# role is one per cluster and every RLS shard's globalSetup gives it a new
# password, which a Postgres that trusts local connections (Homebrew's
# default) never checks; one that checks passwords needs PREPUSH_INT_DBS=1.
int_worker() {
    local i=$1 url=$2 k tries rc s
    local tmp=$W/$INT_TAG-tmp-$i
    mkdir -p "$tmp"
    k=1
    while [ "$k" -le "$INT_GROUPS" ]; do
        if mkdir "$W/$INT_TAG-claim-$k" 2>/dev/null; then
            tries=0
            while :; do
                tries=$((tries + 1))
                s=$(date +%s)
                # shellcheck disable=SC2086
                ( cd apps/api.saroh.in && TEST_DATABASE_URL=$url TEST_RLS=$INT_RLS TMPDIR=$tmp \
                    SKIP_ENV_VALIDATION=1 pnpm -s exec jest -c jest.integration.config.js \
                    --shard="$k/$INT_GROUPS" --cacheDirectory="$JEST_CACHE" --ci --no-watchman \
                    --workerIdleMemoryLimit=1GB \
                    ${INT_RUN_PATHS:+--runTestsByPath $INT_RUN_PATHS} ) \
                    >"$W/$INT_TAG-$k.log" 2>&1
                rc=$?
                if [ $rc != 0 ] && [ $tries = 1 ] && ! grep -qE '^Tests:' "$W/$INT_TAG-$k.log"; then
                    cp "$W/$INT_TAG-$k.log" "$W/$INT_TAG-$k.crash.log"
                    printf '    %s %s/%s crashed without a jest summary on db %s — retrying once\n' "$INT_TAG" "$k" "$INT_GROUPS" "$i"
                    continue
                fi
                break
            done
            printf '%s %s %s %s\n' "$rc" "$(( $(date +%s) - s ))" "$i" "$tries" >"$W/$INT_TAG-$k.rc"
            if [ $rc = 0 ]; then
                printf '    %-7s %2s/%s  pass  %4ss  db %s%s\n' "$INT_TAG" "$k" "$INT_GROUPS" "$(( $(date +%s) - s ))" "$i" \
                    "$([ $tries = 2 ] && echo ' (after a retry)')"
            else
                printf '    %-7s %2s/%s  FAIL  %4ss  db %s\n' "$INT_TAG" "$k" "$INT_GROUPS" "$(( $(date +%s) - s ))" "$i"
            fi
        fi
        k=$((k + 1))
    done
}
int_run() {
    local n i name url maint exists k rc bad="" pids=""
    n=${PREPUSH_INT_DBS:-3}
    INT_GROUPS=${PREPUSH_INT_GROUPS:-16}
    if [ -n "$INT_RUN_PATHS" ]; then
        # A few specs a shard: each shard pays for its own schema reset.
        k=$(echo "$INT_RUN_PATHS" | wc -w | tr -d ' ')
        k=$(( (k + 2) / 3 ))
        [ "$k" -lt "$INT_GROUPS" ] && INT_GROUPS=$k
        [ "$INT_GROUPS" -lt "$n" ] && n=$INT_GROUPS
    fi
    JEST_CACHE=${TMPDIR:-/tmp}/saroh-prepush-jest
    name=$(echo "$TEST_DATABASE_URL" | sed -E 's#^.*/([^/?]+)(\?.*)?$#\1#')
    maint=$(echo "$TEST_DATABASE_URL" | sed -E 's#/[^/?]+(\?.*)?$#/postgres\1#')
    i=1
    while [ $i -le "$n" ]; do
        case "$name-$i" in *test*) ;; *) echo "test database names must contain \"test\""; return 1 ;; esac
        exists=$(psql "$maint" -tAc "SELECT 1 FROM pg_database WHERE datname = '$name-$i'" 2>/dev/null)
        if [ "$exists" != 1 ]; then
            createdb --maintenance-db="$maint" "$name-$i" >/dev/null 2>&1 ||
                { echo "could not create test database $name-$i"; return 1; }
            echo "    created test database $name-$i"
        fi
        i=$((i + 1))
    done
    say "$INT_TAG" "$INT_GROUPS shards on $n test databases, $name-1 to $name-$n"
    wait_for_memory "the integration shards"
    i=1
    while [ $i -le "$n" ]; do
        url=$(echo "$TEST_DATABASE_URL" | sed -E "s#/([^/?]+)(\\?.*)?\$#/\\1-$i\\2#")
        int_worker "$i" "$url" &
        pids="$pids $!"
        i=$((i + 1))
    done
    for i in $pids; do wait "$i"; done
    k=1
    while [ $k -le "$INT_GROUPS" ]; do
        if [ ! -f "$W/$INT_TAG-$k.rc" ]; then bad="$bad $k"
        else
            read -r rc _ <"$W/$INT_TAG-$k.rc"
            [ "$rc" = 0 ] || bad="$bad $k"
        fi
        k=$((k + 1))
    done
    for k in $bad; do
        echo "--- $INT_TAG shard $k/$INT_GROUPS (log $W/$INT_TAG-$k.log)"
        grep -E "^(FAIL|Tests:|Test Suites:)|● [^C]" "$W/$INT_TAG-$k.log" | head -30
        grep -qE '^Tests:' "$W/$INT_TAG-$k.log" || tail -30 "$W/$INT_TAG-$k.log"
    done
    [ -z "$bad" ]
}
# Which integration specs. Locally, only those the change reaches: jest
# --findRelatedTests over the api files that changed (and the api files that
# import a changed workspace package), plus the specs that guard every module
# at once. A change to what every spec stands on runs the whole suite, as
# --full does. CI always runs the whole suite, plain and under RLS; so does
# this: the RLS run takes the same selection (less the specs the RLS config
# leaves out) and has its own pass, int-rls or int-rls:affected.
INT_FULL_RE='^(packages/(database|auth)/|apps/api\.saroh\.in/(src/common/|src/[^/]+\.ts$|test/|jest[^/]*$|package\.json$|tsconfig[^/]*$)|pnpm-lock\.yaml$)'
INT_ALWAYS_RE='/(capabilities/module-annotations\.spec|rls/[^/]+|[^/]+-rls\.db\.spec|[^/]*permissions?[^/.]*(\.db)?\.spec)\.ts$'
INT_PATHS=""; INT_WHY=""
if [ "$FULL" = 1 ]; then INT_STEP=int; INT_WHY="the whole suite (--full)"
else
    INT_WHY=$(echo "$CHANGED" | grep -E "$INT_FULL_RE" | head -1)
    if [ -n "$INT_WHY" ]; then INT_STEP=int; INT_WHY="the whole suite: $INT_WHY changed"
    else INT_STEP=int:affected
    fi
fi
INT_RLS_STEP=int-rls${INT_STEP#int}
int_select() {
    local srcs="" f p all related always
    for f in $(echo "$CHANGED" | grep -E '^apps/api\.saroh\.in/src/.*\.ts$'); do
        [ -f "$f" ] && srcs="$srcs ${f#apps/api.saroh.in/}"
    done
    # A workspace package the api imports (templates, object-storage, …).
    for p in $(echo "$CHANGED" | sed -nE 's#^packages/([^/]+)/.*#\1#p' | sort -u); do
        for f in $(grep -rlE "from [\"']@saroh/$p[/\"']" apps/api.saroh.in/src --include='*.ts' 2>/dev/null); do
            srcs="$srcs ${f#apps/api.saroh.in/}"
        done
    done
    all=$(cd apps/api.saroh.in && SKIP_ENV_VALIDATION=1 pnpm -s exec jest -c jest.integration.config.js \
        --listTests --no-watchman 2>/dev/null) || return 1
    always=$(echo "$all" | grep -E "$INT_ALWAYS_RE")
    related=""
    if [ -n "$srcs" ]; then
        # shellcheck disable=SC2086
        related=$(cd apps/api.saroh.in && SKIP_ENV_VALIDATION=1 pnpm -s exec jest -c jest.integration.config.js \
            --listTests --no-watchman --findRelatedTests $srcs 2>/dev/null) || return 1
    fi
    INT_PATHS=$(printf '%s\n%s\n' "$related" "$always" | grep . | sort -u | tr '\n' ' ')
    INT_WHY="$(echo "$related" | grep -c .) related to $(echo "$srcs" | wc -w | tr -d ' ') changed api files + $(echo "$always" | grep -c .) always-run (permissions, RLS, module annotations) = $(echo "$INT_PATHS" | wc -w | tr -d ' ') of $(echo "$all" | grep -c .) specs"
}
# The RLS run's specs: the plain selection, less what jest.integration.config
# leaves out under TEST_RLS (the backfill specs that need the owner's DDL).
# The whole suite needs no list: the config leaves them out itself.
int_rls_select() {
    local all p
    INT_RLS_PATHS=""
    [ -n "$INT_PATHS" ] || return 0
    all=$(cd apps/api.saroh.in && TEST_RLS=on SKIP_ENV_VALIDATION=1 pnpm -s exec jest \
        -c jest.integration.config.js --listTests --no-watchman 2>/dev/null) || return 1
    for p in $INT_PATHS; do
        echo "$all" | grep -xF "$p" >/dev/null && INT_RLS_PATHS="$INT_RLS_PATHS $p"
    done
    return 0
}
# int_mode plain|rls: one integration run, recorded as its own step.
int_mode() {
    local name s
    if [ "$1" = rls ]; then
        INT_TAG=int-rls; INT_RLS=on; name=$INT_RLS_STEP
        if ! int_rls_select; then
            say "$name" "FAIL — could not list the RLS specs"; FAILED="$FAILED $name"; return 0
        fi
        INT_RUN_PATHS=$INT_RLS_PATHS
        if [ -n "$INT_PATHS" ]; then
            say int-rls "the same selection under TEST_RLS=on: $(echo "$INT_RUN_PATHS" | wc -w | tr -d ' ') specs"
        else
            say int-rls "the whole suite under TEST_RLS=on"
        fi
    else
        INT_TAG=int; INT_RLS=""; name=$INT_STEP; INT_RUN_PATHS=$INT_PATHS
    fi
    s=$(date +%s)
    if int_run; then say "$name" "PASS ($(( $(date +%s) - s ))s)"; record "$name"
    else say "$name" "FAIL ($(( $(date +%s) - s ))s)"; FAILED="$FAILED $name"
    fi
}
if [ "$INT" = 1 ]; then
    INT_NEED=""
    if cached "$INT_STEP" int; then say "$INT_STEP" "PASS (cached)"; else INT_NEED=plain; fi
    if cached "$INT_RLS_STEP" int-rls; then say "$INT_RLS_STEP" "PASS (cached)"; else INT_NEED="$INT_NEED rls"; fi
    if [ -n "$INT_NEED" ]; then
        # The api's workspace packages are consumed built, as in CI. The
        # Prisma client is generated into node_modules, outside turbo's
        # cached outputs, so a cache hit after a schema merge left it stale
        # (DEV_LEARNINGS, 6 Oct): generate it first, every time (~1s).
        step int-build sh -c "pnpm --filter @saroh/database exec prisma generate >/dev/null && $TURBO build $BUILD_CONC --filter='@saroh/api^...'"
        if [ "$INT_STEP" = int ] || int_select; then
            say int "$INT_WHY"
            # One mode after the other, never side by side (int_worker).
            for m in $INT_NEED; do int_mode "$m"; done
        else say "$INT_STEP" "FAIL — could not list the integration specs"; FAILED="$FAILED $INT_STEP"
        fi
    fi
fi

bg_report
[ "$E2E" = 1 ] && e2e_finish

# A production-like build of saroh.in carries no word or file of a page that
# isn't live, nor a draft tool's code (plans 2026-10-31-002 R3, 2026-11-01-001
# U4). A whole site build, so not in the quick run; after the browser run,
# never beside it.
if [ "$QUICK" = 0 ] && affected web; then
    step draft-words pnpm run check:draft-words
fi

# saroh.tech's postbuild fails on a claim the product can't back (DEC-203).
if [ "$QUICK" = 0 ] && affected tech; then
    step tech-claims node scripts/tech-claims-build.mjs
fi

[ -n "$W" ] && [ -z "$FAILED" ] && rm -rf "$W"
echo "--- $(( $(date +%s) - T0 ))s"
if [ -n "$FAILED" ]; then
    echo "FAILED:$FAILED"; exit 1
fi
echo "ALL PASS — push the batch."
