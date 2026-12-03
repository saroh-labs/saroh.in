-- Google Calendar push channels: one row per `events.watch` channel Saroh
-- holds on a calendar a connection checks for busy times. Google calls
-- Saroh when the calendar changes; the row says which connection to read,
-- and holds the hash of the token each call must carry. Expand-only: a new
-- table, nothing existing changes.

-- CreateTable
CREATE TABLE "GoogleCalendarChannel" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "calendarId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "resourceId" TEXT,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GoogleCalendarChannel_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "GoogleCalendarChannel_channelId_key" ON "GoogleCalendarChannel"("channelId");

-- CreateIndex
CREATE INDEX "GoogleCalendarChannel_organizationId_idx" ON "GoogleCalendarChannel"("organizationId");

-- CreateIndex
CREATE INDEX "GoogleCalendarChannel_connectionId_idx" ON "GoogleCalendarChannel"("connectionId");

-- AddForeignKey
ALTER TABLE "GoogleCalendarChannel" ADD CONSTRAINT "GoogleCalendarChannel_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleCalendarChannel" ADD CONSTRAINT "GoogleCalendarChannel_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "GoogleCalendarConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-level security: the table is the business's, as the other Google
-- Calendar tables are.
ALTER TABLE "GoogleCalendarChannel" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "GoogleCalendarChannel" FORCE ROW LEVEL SECURITY;
CREATE POLICY "org_isolation" ON "GoogleCalendarChannel"
  USING (NULLIF(current_setting('app.current_organization_id', true), '') IS NULL
         OR "organizationId" = current_setting('app.current_organization_id', true))
  WITH CHECK (NULLIF(current_setting('app.current_organization_id', true), '') IS NULL
         OR "organizationId" = current_setting('app.current_organization_id', true));
