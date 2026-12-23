/* eslint-disable camelcase */
exports.shorthands = undefined;

exports.up = (pgm) => {
    pgm.sql(`
        CREATE TABLE IF NOT EXISTS "GuildRolePanelConfig" (
            "guildId" TEXT NOT NULL,
            "roleKey" TEXT NOT NULL,
            "roleId" TEXT NOT NULL,
            label TEXT NOT NULL,
            description TEXT,
            emoji TEXT,
            enabled BOOLEAN NOT NULL DEFAULT TRUE,
            "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY ("guildId", "roleKey")
        );

        CREATE TABLE IF NOT EXISTS "UserNotificationPreference" (
            "guildId" TEXT NOT NULL,
            "userId" TEXT NOT NULL,
            "dmOptOut" BOOLEAN NOT NULL DEFAULT FALSE,
            "dmFailureCount" INTEGER NOT NULL DEFAULT 0,
            "dmBlockedAt" TIMESTAMPTZ,
            "quietHoursStart" SMALLINT,
            "quietHoursEnd" SMALLINT,
            "assignmentLeadMinutes" JSONB NOT NULL DEFAULT '[1440, 60]'::jsonb,
            "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY ("guildId", "userId")
        );

        CREATE TABLE IF NOT EXISTS "Course" (
            id TEXT PRIMARY KEY,
            "guildId" TEXT NOT NULL,
            "ownerUserId" TEXT,
            kind TEXT NOT NULL,
            department TEXT,
            grade SMALLINT,
            name TEXT NOT NULL,
            "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "idx_course_guild_owner"
            ON "Course" ("guildId", "ownerUserId", kind);

        CREATE TABLE IF NOT EXISTS "UserCourseSubscription" (
            "guildId" TEXT NOT NULL,
            "userId" TEXT NOT NULL,
            "courseId" TEXT NOT NULL REFERENCES "Course"(id) ON DELETE CASCADE,
            "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY ("guildId", "userId", "courseId")
        );

        CREATE TABLE IF NOT EXISTS "Assignment" (
            id TEXT PRIMARY KEY,
            "guildId" TEXT NOT NULL,
            "userId" TEXT NOT NULL,
            "courseId" TEXT REFERENCES "Course"(id) ON DELETE SET NULL,
            "courseName" TEXT NOT NULL,
            "isElective" BOOLEAN NOT NULL DEFAULT FALSE,
            title TEXT NOT NULL,
            "dueAt" TIMESTAMPTZ NOT NULL,
            "completedAt" TIMESTAMPTZ,
            "snoozedUntil" TIMESTAMPTZ,
            "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS "idx_assignment_guild_user_due"
            ON "Assignment" ("guildId", "userId", "dueAt");

        CREATE TABLE IF NOT EXISTS "AssignmentReminderDelivery" (
            "assignmentId" TEXT NOT NULL REFERENCES "Assignment"(id) ON DELETE CASCADE,
            "stageKey" TEXT NOT NULL,
            "userId" TEXT NOT NULL,
            "deliveredAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY ("assignmentId", "stageKey", "userId")
        );

        CREATE TABLE IF NOT EXISTS "ProactiveDmState" (
            "guildId" TEXT NOT NULL,
            "userId" TEXT NOT NULL,
            topic TEXT NOT NULL,
            step TEXT NOT NULL,
            "pendingPayload" JSONB,
            "promptCount" INTEGER NOT NULL DEFAULT 0,
            "lastPromptedAt" TIMESTAMPTZ,
            "snoozedUntil" TIMESTAMPTZ,
            dismissed BOOLEAN NOT NULL DEFAULT FALSE,
            "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY ("guildId", "userId", topic)
        );

        CREATE TABLE IF NOT EXISTS "CacheSnapshot" (
            "cacheKey" TEXT PRIMARY KEY,
            payload JSONB NOT NULL,
            etag TEXT,
            "lastModified" TEXT,
            "fetchedAt" TIMESTAMPTZ NOT NULL,
            "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
    `);
};

exports.down = (pgm) => {
    pgm.sql(`
        DROP TABLE IF EXISTS "CacheSnapshot";
        DROP TABLE IF EXISTS "ProactiveDmState";
        DROP TABLE IF EXISTS "AssignmentReminderDelivery";
        DROP TABLE IF EXISTS "Assignment";
        DROP TABLE IF EXISTS "UserCourseSubscription";
        DROP TABLE IF EXISTS "Course";
        DROP TABLE IF EXISTS "UserNotificationPreference";
        DROP TABLE IF EXISTS "GuildRolePanelConfig";
    `);
};
