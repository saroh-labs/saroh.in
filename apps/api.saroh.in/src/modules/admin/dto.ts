import type { Edition } from "@saroh/edition";
import { EDITIONS } from "@saroh/edition";
import { Transform, Type } from "class-transformer";
import {
    ArrayMaxSize,
    ArrayMinSize,
    IsArray,
    IsBoolean,
    IsEmail,
    IsIn,
    IsInt,
    IsISO8601,
    IsOptional,
    IsString,
    Matches,
    Max,
    MaxLength,
    Min,
    MinLength,
} from "class-validator";

import type { ContactTopic } from "../contact-messages/dto";
import { CONTACT_TOPICS } from "../contact-messages/dto";
import type { DeployApp, DeployEnvironment } from "./admin-deployments";
import { DEPLOY_APPS, DEPLOY_ENVIRONMENTS } from "./admin-deployments";
import type { PreviewKind } from "./admin-offers";
import { PREVIEW_KINDS } from "./admin-offers";
import { AdminRole } from "./admin-permissions";
import type { PeopleFilter } from "./sign-in-help-rules";
import { PEOPLE_FILTERS } from "./sign-in-help-rules";
import type { StaffEngagement, StaffJob } from "./staff-profile";
import { STAFF_ENGAGEMENTS, STAFF_JOBS } from "./staff-profile";

/** As many roles as the registry has: a grant may hold every one. */
const ROLE_COUNT = Object.values(AdminRole).length;

const trim = ({ value }: { value: unknown }) =>
    typeof value === "string" ? value.trim() : value;

/**
 * Payload for every flag mutation.
 *
 * `reason` is REQUIRED, not optional: the flags decision (DECISIONS.md) commits
 * to recording operator AND reason for each change, and an audit trail of
 * unexplained boolean flips is close to useless during an incident review. The
 * minimum length is deliberate — it makes "x" as annoying to type as something
 * true.
 */
export class SetFlagDto {
    @IsBoolean()
    enabled!: boolean;

    @Transform(trim)
    @IsString()
    @MinLength(4, { message: "Give a reason for this change" })
    @MaxLength(500)
    reason!: string;

    @Transform(trim)
    @IsString()
    @MinLength(8)
    @MaxLength(200)
    idempotencyKey!: string;
}

/** Clearing an override still needs a reason — it is a rollout change too. */
export class ClearFlagOverrideDto {
    @Transform(trim)
    @IsString()
    @MinLength(4, { message: "Give a reason for this change" })
    @MaxLength(500)
    reason!: string;

    @Transform(trim)
    @IsString()
    @MinLength(8)
    @MaxLength(200)
    idempotencyKey!: string;
}

export class ListAdminAuditDto {
    @IsOptional()
    @IsString()
    @MaxLength(200)
    cursor?: string;

    /**
     * The one field in the API that arrives as TEXT and is declared a number:
     * this DTO is bound to the QUERY STRING, where `?limit=50` is the string
     * "50" and nothing else is possible.
     *
     * Converted here, explicitly. The pipe used to do it for every property of
     * every DTO — which is also how the string "false" became `true` on eleven
     * boolean fields (#314). `Number("abc")` is NaN and `@IsInt` refuses it, so
     * a bad limit is still a 400 rather than a silent default.
     */
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(100)
    limit?: number;

    @IsOptional()
    @IsString()
    @MaxLength(200)
    actorUserId?: string;

    @IsOptional()
    @IsString()
    @MaxLength(200)
    organizationId?: string;

    /** Part of a staff member's name or email (review B6). */
    @IsOptional()
    @IsString()
    @MaxLength(200)
    actor?: string;

    /** Part of a business's name. */
    @IsOptional()
    @IsString()
    @MaxLength(200)
    business?: string;

    @IsOptional()
    @IsString()
    @MaxLength(120)
    action?: string;
}

export class OpenAdminAccessSessionDto {
    @Transform(trim)
    @IsString()
    @MinLength(4, { message: "Give a reason for support access" })
    @MaxLength(500)
    reason!: string;

    @Transform(trim)
    @IsString()
    @MinLength(8)
    @MaxLength(200)
    idempotencyKey!: string;
}

export class RevokeAdminAccessSessionDto {
    @Transform(trim)
    @IsString()
    @MinLength(4, { message: "Give a reason for closing support access" })
    @MaxLength(500)
    reason!: string;

    @Transform(trim)
    @IsString()
    @MinLength(8)
    @MaxLength(200)
    idempotencyKey!: string;
}

/** Every operator write carries a reason and an idempotency key. */
export class OperatorReasonDto {
    @Transform(trim)
    @IsString()
    @MinLength(4, { message: "Give a reason for this change" })
    @MaxLength(500)
    reason!: string;

    @Transform(trim)
    @IsString()
    @MinLength(8)
    @MaxLength(200)
    idempotencyKey!: string;
}

/** Mark a business a showcase, or clear the mark (DEC-284). */
export class ShowcaseDto extends OperatorReasonDto {
    @IsBoolean()
    showcase!: boolean;
}

/** Destructive lifecycle changes are confirmed by typing the business's name. */
export class ConfirmedOperatorDto extends OperatorReasonDto {
    @IsString()
    @MaxLength(200)
    confirmName!: string;
}

/**
 * Suspend, optionally with a legal hold (DEC-122): "Suspended for activity
 * the law prohibits — keep its data". The reason given is the hold's.
 */
export class SuspendDto extends ConfirmedOperatorDto {
    @IsOptional()
    @IsBoolean()
    legalHold?: boolean;
}

export class ScheduleDeletionDto extends ConfirmedOperatorDto {
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(7)
    @Max(90)
    retentionDays?: number;
}

export class ChangePlanDto extends OperatorReasonDto {
    @IsString()
    @MaxLength(200)
    planId!: string;
}

export class TrialDto extends OperatorReasonDto {
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(90)
    days!: number;

    @IsOptional()
    @IsString()
    @MaxLength(200)
    planId?: string;
}

export class RaiseLimitDto extends OperatorReasonDto {
    @IsString()
    @MaxLength(80)
    key!: string;

    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(1_000_000)
    value!: number;

    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(365)
    days!: number;
}

export class SetModuleDto extends OperatorReasonDto {
    @IsBoolean()
    enabled!: boolean;
}

export class AddNoteDto {
    @Transform(trim)
    @IsString()
    @MinLength(2)
    @MaxLength(4000)
    body!: string;
}

/** The business directory's query string. */
export class ListOrganizationsDto {
    @IsOptional()
    @IsString()
    @MaxLength(200)
    q?: string;

    @IsOptional()
    @IsIn(["ACTIVE", "SUSPENDED", "PENDING_DELETION", "DELETED_RETAINED"])
    lifecycle?: string;

    @IsOptional()
    @IsString()
    @MaxLength(80)
    plan?: string;

    @IsOptional()
    @IsString()
    @MaxLength(80)
    module?: string;

    @IsOptional()
    @IsIn(["attention"])
    health?: "attention";

    /** `on`: only businesses on legal hold (DEC-122). */
    @IsOptional()
    @IsIn(["on"])
    legalHold?: "on";

    /** Real businesses (the default), demos, or both (DEC-284). */
    @IsOptional()
    @IsIn(["real", "demo", "all"])
    kind?: "real" | "demo" | "all";

    /** `picker`: the flag screen's id/name/slug list, unpaged. */
    @IsOptional()
    @IsIn(["picker"])
    for?: "picker";

    @IsOptional()
    @IsString()
    @MaxLength(200)
    cursor?: string;

    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(100)
    limit?: number;
}

/** Storage used per business (#798): sorted by size, one page at a time. */
/** A page of one flag's history (`?page=`, from 1). */
export class FlagHistoryDto {
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(10_000)
    page?: number;
}

export class ListStorageUsageDto {
    @IsOptional()
    @IsIn(["most", "least", "closest"])
    order?: "most" | "least" | "closest";

    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(100_000)
    page?: number;

    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(100)
    limit?: number;
}

/** Grant staff access to someone with a Saroh account. */
export class GrantStaffDto {
    @Transform(trim)
    @IsEmail()
    @MaxLength(320)
    email!: string;

    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(ROLE_COUNT)
    @IsString({ each: true })
    roles!: string[];

    @Transform(trim)
    @IsString()
    @MinLength(4, { message: "Give a reason for this change" })
    @MaxLength(500)
    reason!: string;

    @IsOptional()
    @IsISO8601()
    expiresAt?: string;

    /** Add a teammate (U17): what they work as, kept on their profile. */
    @IsOptional()
    @IsIn(STAFF_JOBS)
    worksAs?: StaffJob;

    @IsOptional()
    @IsBoolean()
    onCommission?: boolean;

    /** Which consoles they may open. Left out: see the service. */
    @IsOptional()
    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(EDITIONS.length)
    @IsIn(EDITIONS, { each: true })
    editions?: Edition[];

    @Transform(trim)
    @IsString()
    @MinLength(8)
    @MaxLength(200)
    idempotencyKey!: string;
}

/** Set exactly which roles a staff member holds, and until when. */
export class AmendStaffDto extends OperatorReasonDto {
    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(ROLE_COUNT)
    @IsString({ each: true })
    roles!: string[];

    /** An ISO date, or absent for no expiry. */
    @IsOptional()
    @IsISO8601()
    expiresAt?: string;

    /** Which consoles they may open, exactly. Left out: unchanged. */
    @IsOptional()
    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(EDITIONS.length)
    @IsIn(EDITIONS, { each: true })
    editions?: Edition[];
}

/**
 * A teammate's profile (DEC-169, U18). A PUT: every field but the tax id is
 * set to what is sent, so a field left out is cleared. The tax id is the
 * exception: left out, it stays as it is (it is never sent back to be
 * re-sent); sent, it replaces the one on file.
 */
export class SaveStaffProfileDto extends OperatorReasonDto {
    @IsIn(STAFF_JOBS)
    worksAs!: StaffJob;

    @IsOptional()
    @Transform(trim)
    @IsEmail()
    @MaxLength(320)
    workEmail?: string | null;

    @IsOptional()
    @Transform(trim)
    @IsString()
    @MaxLength(32)
    phone?: string | null;

    @IsOptional()
    @Transform(trim)
    @IsString()
    @MaxLength(80)
    city?: string | null;

    @IsOptional()
    @IsArray()
    @ArrayMaxSize(12)
    @IsString({ each: true })
    @MaxLength(40, { each: true })
    languages?: string[];

    /** A calendar date, `YYYY-MM-DD`. */
    @IsOptional()
    @Matches(/^\d{4}-\d{2}-\d{2}$/, {
        message: "joinedOn is a date like 2026-10-18",
    })
    joinedOn?: string | null;

    @IsOptional()
    @IsString()
    @MaxLength(64)
    reportsToPlatformAdminId?: string | null;

    @IsOptional()
    @IsIn(STAFF_ENGAGEMENTS)
    engagement?: StaffEngagement | null;

    /** How many businesses they can look after at once. */
    @IsOptional()
    @IsInt()
    @Min(1)
    @Max(10_000)
    capacity?: number | null;

    @IsOptional()
    @IsBoolean()
    onCommission?: boolean;

    @IsOptional()
    @Transform(trim)
    @IsString()
    @MaxLength(200)
    emergencyContact?: string | null;

    /** Replaces the tax id on file. Needs `team:pay` as well as `team:write`. */
    @IsOptional()
    @Transform(trim)
    @IsString()
    @MinLength(4)
    @MaxLength(32)
    taxId?: string;
}

/**
 * The Users list (U9): an optional search and the chips, as
 * `?q=…&filter=owners,unverified`. With neither, the newest accounts.
 */
export class SearchPeopleDto {
    @IsOptional()
    @Transform(trim)
    @IsString()
    @MinLength(2)
    @MaxLength(200)
    q?: string;

    @IsOptional()
    @Transform(({ value }: { value: unknown }) =>
        typeof value === "string"
            ? value
                  .split(",")
                  .map((part) => part.trim())
                  .filter((part) => part.length > 0)
            : value,
    )
    @IsArray()
    @ArrayMaxSize(PEOPLE_FILTERS.length)
    @IsIn(PEOPLE_FILTERS, { each: true })
    filter?: PeopleFilter[];

    /** Which page of the list, from 1 (`LIST_LIMIT` a page). Text: converted. */
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(1000)
    page?: number;
}

/** Change a person's sign-in email (U9). */
export class ChangeSignInEmailDto extends OperatorReasonDto {
    @Transform(({ value }: { value: unknown }) =>
        typeof value === "string" ? value.trim().toLowerCase() : value,
    )
    @IsEmail({}, { message: "Enter a whole email address" })
    @MaxLength(254)
    email!: string;
}

/** Businesses on Free a person may own beyond their one (DEC-227). */
export class SetExtraFreeBusinessesDto extends OperatorReasonDto {
    @Type(() => Number)
    @IsInt()
    @Min(0)
    @Max(100)
    extra!: number;
}

export class ChangeMemberRoleDto extends OperatorReasonDto {
    @IsString()
    @MaxLength(80)
    role!: string;
}

/** The targets of a dry run. */
export class OperationTargetsDto {
    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(500)
    @IsString({ each: true })
    ids!: string[];
}

/** The targets of a bulk operation, with its reason and idempotency key. */
export class StartOperationDto extends OperatorReasonDto {
    @IsArray()
    @ArrayMinSize(1)
    @ArrayMaxSize(500)
    @IsString({ each: true })
    ids!: string[];
}

export class ListJobsDto {
    @IsOptional()
    @IsIn(["PENDING", "PROCESSING", "DONE", "FAILED", "CANCELLED"])
    status?: string;

    @IsOptional()
    @IsString()
    @MaxLength(120)
    type?: string;

    @IsOptional()
    @IsString()
    @MaxLength(200)
    organizationId?: string;

    @IsOptional()
    @IsString()
    @MaxLength(200)
    cursor?: string;
}

export class ListWebhooksDto {
    @IsOptional()
    @IsIn(["RECEIVED", "PROCESSED", "FAILED", "IGNORED"])
    status?: string;

    @IsOptional()
    @IsString()
    @MaxLength(60)
    provider?: string;

    @IsOptional()
    @IsString()
    @MaxLength(200)
    organizationId?: string;

    @IsOptional()
    @IsString()
    @MaxLength(200)
    cursor?: string;
}

export class ExplainFlagDto {
    @IsOptional()
    @IsString()
    @MaxLength(200)
    organizationId?: string;
}

export class ListWaitlistDto {
    /**
     * Waiting (the default) leaves out free-tool email gates, which are not
     * people waiting for Saroh; "tools" lists only those.
     */
    @IsOptional()
    @IsIn(["waiting", "invited", "tools"])
    state?: "waiting" | "invited" | "tools";

    /** One person's entry, by their address (the Leads and Messages links). */
    @IsOptional()
    @Transform(trim)
    @IsString()
    @MaxLength(320)
    email?: string;

    @IsOptional()
    @IsString()
    @MaxLength(120)
    source?: string;

    /** One of the form's kinds (U30), or "none" for entries without one. */
    @IsOptional()
    @IsString()
    @MaxLength(40)
    kind?: string;

    /** A city as typed, matched without case, or "none". */
    @IsOptional()
    @IsString()
    @MaxLength(80)
    city?: string;

    /** A two-letter country, or "none" for entries without one. */
    @IsOptional()
    @IsString()
    @MaxLength(4)
    country?: string;

    @IsOptional()
    @IsString()
    @MaxLength(200)
    cursor?: string;
}

/** Remove one entry when its owner asks (U30, KTD-17). */
export class DeleteWaitlistDto extends OperatorReasonDto {}

/** Customers' reports (saroh.in/customers), newest first. */
export class ListBusinessReportsDto {
    @IsOptional()
    @IsIn(["open", "done", "all"])
    status?: "open" | "done" | "all";

    @IsOptional()
    @IsString()
    @MaxLength(200)
    cursor?: string;
}

/** Marking a report done carries a reason, as every operator write does. */
export class MarkBusinessReportDoneDto extends OperatorReasonDto {}

/** Messages from saroh.in/contact (DEC-137), newest first. */
export class ListContactMessagesDto {
    /** One of the form's topics; every topic when unset. */
    @IsOptional()
    @IsIn(CONTACT_TOPICS)
    topic?: ContactTopic;

    /** Open (not handled yet) or handled; both when unset. */
    @IsOptional()
    @IsIn(["open", "handled"])
    state?: "open" | "handled";

    /** One person's messages, by their address (the Leads link). */
    @IsOptional()
    @Transform(trim)
    @IsString()
    @MaxLength(320)
    email?: string;

    @IsOptional()
    @IsString()
    @MaxLength(200)
    cursor?: string;
}

/** Mark a message handled, or open again (the team replied from its mailbox). */
export class MarkContactMessageDto {
    @IsBoolean()
    handled!: boolean;
}

/**
 * A catalogue override on one business (plans catalogue U11): grant or
 * remove a catalogue row, or set its limit up or down. `expiresAt` is
 * optional: without one it lasts until an operator removes it.
 */
export class ModuleOverrideDto extends OperatorReasonDto {
    @IsIn(["grant", "remove", "limit"])
    kind!: "grant" | "remove" | "limit";

    @IsString()
    @MaxLength(80)
    moduleKey!: string;

    /** The new limit, for `limit` only. */
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(0)
    @Max(1_000_000)
    value?: number;

    @IsOptional()
    @IsISO8601()
    expiresAt?: string;
}

/** A custom monthly price for one business, before GST, in paise (KTD-18). */
export class PriceOverrideDto extends OperatorReasonDto {
    @Type(() => Number)
    @IsInt()
    @Min(0)
    @Max(100_000_000)
    pricePaise!: number;

    @IsOptional()
    @IsISO8601()
    expiresAt?: string;
}

/**
 * Put a business on a catalogue plan until a date, whatever its
 * subscription says (how grandfathering works, U5). Writing one replaces
 * the plan override it had, so extending is writing a later date.
 */
export class PlanOverrideDto extends OperatorReasonDto {
    @IsString()
    @MaxLength(80)
    planKey!: string;

    @IsISO8601()
    expiresAt!: string;
}

/**
 * The dry run of a custom offer or of Take away a module… (admin console
 * U5, R5): the offer as filled in so far. No reason or idempotency key: it
 * writes nothing, and the write that follows takes both.
 */
export class OfferPreviewDto {
    @IsIn(PREVIEW_KINDS)
    kind!: PreviewKind;

    @IsOptional()
    @IsString()
    @MaxLength(80)
    planKey?: string;

    @IsOptional()
    @IsInt()
    @Min(0)
    @Max(100_000_000)
    pricePaise?: number;

    @IsOptional()
    @IsString()
    @MaxLength(80)
    moduleKey?: string;

    @IsOptional()
    @IsInt()
    @Min(1)
    @Max(1_000_000)
    value?: number;

    @IsOptional()
    @IsISO8601()
    expiresAt?: string;
}

/** Move one business to the live catalogue version, now or at its renewal. */
export class CatalogueMoveDto extends OperatorReasonDto {
    @IsIn(["now", "renewal"])
    when!: "now" | "renewal";
}

/**
 * Start a deploy of one Cloudflare app in one environment (#886). `confirm`
 * is the production Worker's name typed back, and the service refuses a
 * production deploy without it; a dev deploy needs none. The reason is
 * optional: the ledger records who, which app, which environment and when
 * regardless.
 */
export class StartDeploymentDto {
    @IsIn(DEPLOY_APPS)
    app!: DeployApp;

    @IsIn(DEPLOY_ENVIRONMENTS)
    environment!: DeployEnvironment;

    @IsOptional()
    @Transform(trim)
    @IsString()
    @MaxLength(100)
    confirm?: string;

    @IsOptional()
    @Transform(trim)
    @IsString()
    @MaxLength(500)
    reason?: string;

    @Transform(trim)
    @IsString()
    @MinLength(8)
    @MaxLength(200)
    idempotencyKey!: string;
}
