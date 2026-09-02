/* eslint-disable camelcase */
exports.shorthands = undefined;

exports.up = (pgm) => {
    const legacyTimestampConfirmedUtc = process.env.LEGACY_TIMESTAMP_TIME_ZONE === "UTC";
    pgm.sql(`
        CREATE TABLE IF NOT EXISTS "Profile" (
            id SERIAL PRIMARY KEY,
            "guildId" TEXT NOT NULL,
            "userId" TEXT NOT NULL,
            username TEXT NOT NULL,
            month INTEGER,
            day INTEGER,
            phone TEXT,
            instagram TEXT,
            everytime TEXT,
            "createdAt" TIMESTAMPTZ DEFAULT NOW(),
            "updatedAt" TIMESTAMPTZ DEFAULT NOW(),
            CONSTRAINT "Profile_guildId_userId_key" UNIQUE("guildId", "userId")
        );

        CREATE TABLE IF NOT EXISTS "AttendanceUser" (
            id SERIAL PRIMARY KEY,
            "guildId" TEXT NOT NULL,
            "userId" TEXT NOT NULL,
            username TEXT NOT NULL,
            "totalSeconds" INTEGER NOT NULL DEFAULT 0,
            "completedDays" INTEGER NOT NULL DEFAULT 0,
            "tierKey" TEXT,
            "tierRoleId" TEXT,
            "cappedAt" TIMESTAMPTZ,
            "createdAt" TIMESTAMPTZ DEFAULT NOW(),
            "updatedAt" TIMESTAMPTZ DEFAULT NOW(),
            CONSTRAINT "AttendanceUser_guildId_userId_key" UNIQUE("guildId", "userId")
        );

        CREATE TABLE IF NOT EXISTS "AttendanceDaily" (
            id SERIAL PRIMARY KEY,
            "guildId" TEXT NOT NULL,
            "userId" TEXT NOT NULL,
            "localDate" DATE NOT NULL,
            "creditedSeconds" INTEGER NOT NULL DEFAULT 0,
            "completedAt" TIMESTAMPTZ,
            "createdAt" TIMESTAMPTZ DEFAULT NOW(),
            "updatedAt" TIMESTAMPTZ DEFAULT NOW(),
            CONSTRAINT "AttendanceDaily_guildId_userId_localDate_key" UNIQUE("guildId", "userId", "localDate")
        );

        CREATE TABLE IF NOT EXISTS "AttendanceActiveSession" (
            id SERIAL PRIMARY KEY,
            "guildId" TEXT NOT NULL,
            "userId" TEXT NOT NULL,
            "channelId" TEXT NOT NULL,
            "startedAt" TIMESTAMPTZ NOT NULL,
            "lastAccruedAt" TIMESTAMPTZ NOT NULL,
            "createdAt" TIMESTAMPTZ DEFAULT NOW(),
            "updatedAt" TIMESTAMPTZ DEFAULT NOW(),
            CONSTRAINT "AttendanceActiveSession_guildId_userId_key" UNIQUE("guildId", "userId")
        );

        CREATE TABLE IF NOT EXISTS "ManagedMessage" (
            id SERIAL PRIMARY KEY,
            "guildId" TEXT NOT NULL,
            kind TEXT NOT NULL,
            "channelId" TEXT NOT NULL,
            "messageId" TEXT NOT NULL,
            "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT "ManagedMessage_guildId_kind_key" UNIQUE("guildId", kind)
        );

        CREATE TABLE IF NOT EXISTS "NotificationDelivery" (
            id SERIAL PRIMARY KEY,
            "guildId" TEXT NOT NULL,
            kind TEXT NOT NULL,
            "localDate" DATE NOT NULL,
            "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT "NotificationDelivery_guildId_kind_localDate_key" UNIQUE("guildId", kind, "localDate")
        );

        CREATE INDEX IF NOT EXISTS "idx_attendance_user_guild_total"
            ON "AttendanceUser" ("guildId", "totalSeconds" DESC, "completedDays" DESC);
        CREATE INDEX IF NOT EXISTS "idx_attendance_daily_guild_date"
            ON "AttendanceDaily" ("guildId", "localDate");
        CREATE INDEX IF NOT EXISTS "idx_attendance_active_last_accrued"
            ON "AttendanceActiveSession" ("lastAccruedAt");
    `);

    // CREATE TABLE IF NOT EXISTS만으로는 이미 존재하는 운영 테이블의 새 열을 채택할 수 없다.
    pgm.sql(`
        ALTER TABLE "Profile" ADD COLUMN IF NOT EXISTS month INTEGER;
        ALTER TABLE "Profile" ADD COLUMN IF NOT EXISTS day INTEGER;
        ALTER TABLE "Profile" ADD COLUMN IF NOT EXISTS phone TEXT;
        ALTER TABLE "Profile" ADD COLUMN IF NOT EXISTS instagram TEXT;
        ALTER TABLE "Profile" ADD COLUMN IF NOT EXISTS everytime TEXT;
        ALTER TABLE "Profile" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMPTZ DEFAULT NOW();
        ALTER TABLE "Profile" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMPTZ DEFAULT NOW();
        ALTER TABLE "AttendanceUser" ADD COLUMN IF NOT EXISTS "tierRoleId" TEXT;

        CREATE UNIQUE INDEX IF NOT EXISTS "uq_profile_guild_user"
            ON "Profile" ("guildId", "userId");
        CREATE UNIQUE INDEX IF NOT EXISTS "uq_attendance_user_guild_user"
            ON "AttendanceUser" ("guildId", "userId");
        CREATE UNIQUE INDEX IF NOT EXISTS "uq_attendance_daily_guild_user_date"
            ON "AttendanceDaily" ("guildId", "userId", "localDate");
        CREATE UNIQUE INDEX IF NOT EXISTS "uq_attendance_active_guild_user"
            ON "AttendanceActiveSession" ("guildId", "userId");
    `);

    pgm.sql(`
        DO $$
        BEGIN
            IF to_regclass('public."Birthday"') IS NOT NULL THEN
                INSERT INTO "Profile" ("guildId", "userId", username, month, day)
                SELECT "guildId", "userId", username, month, day FROM "Birthday"
                ON CONFLICT ("guildId", "userId") DO UPDATE
                SET username = EXCLUDED.username, month = EXCLUDED.month, day = EXCLUDED.day, "updatedAt" = NOW();
            END IF;
            IF to_regclass('public."PhoneNumber"') IS NOT NULL THEN
                INSERT INTO "Profile" ("guildId", "userId", username, phone)
                SELECT "guildId", "userId", username, regexp_replace(number, '[^0-9]', '', 'g') FROM "PhoneNumber"
                ON CONFLICT ("guildId", "userId") DO UPDATE
                SET username = EXCLUDED.username, phone = EXCLUDED.phone, "updatedAt" = NOW();
            END IF;
        END $$;

        DROP TABLE IF EXISTS "Birthday";
        DROP TABLE IF EXISTS "PhoneNumber";
        DROP TABLE IF EXISTS "InviteMessage";
    `);

    pgm.sql(`
        DO $$
        BEGIN
            IF EXISTS (
                SELECT 1 FROM "Profile"
                WHERE (month IS NULL) <> (day IS NULL)
                   OR month NOT BETWEEN 1 AND 12
                   OR day NOT BETWEEN 1 AND 31
                   OR (month IS NOT NULL AND make_date(2000, month, day) IS NULL)
            ) THEN
                RAISE EXCEPTION 'Profile에 실제 달력 날짜가 아닌 생일 데이터가 있습니다. 마이그레이션 전에 수정해주세요.';
            END IF;
        EXCEPTION WHEN datetime_field_overflow THEN
            RAISE EXCEPTION 'Profile에 실제 달력 날짜가 아닌 생일 데이터가 있습니다. 마이그레이션 전에 수정해주세요.';
        END $$;
    `);

    for (const table of ["Profile", "AttendanceUser", "AttendanceDaily", "AttendanceActiveSession"]) {
        for (const column of ["createdAt", "updatedAt"]) {
            pgm.sql(`DO $$ BEGIN
                IF EXISTS (
                    SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = '${table}' AND column_name = '${column}'
                      AND data_type = 'timestamp without time zone'
                ) THEN
                    IF NOT ${legacyTimestampConfirmedUtc} THEN
                        RAISE EXCEPTION 'timestamp without time zone 변환 전 LEGACY_TIMESTAMP_TIME_ZONE=UTC 확인이 필요합니다.';
                    END IF;
                    ALTER TABLE "${table}" ALTER COLUMN "${column}" TYPE TIMESTAMPTZ USING "${column}" AT TIME ZONE 'UTC';
                END IF;
            END $$;`);
        }
    }
    for (const [table, column] of [["AttendanceUser", "cappedAt"], ["AttendanceDaily", "completedAt"], ["AttendanceActiveSession", "startedAt"], ["AttendanceActiveSession", "lastAccruedAt"]]) {
        pgm.sql(`DO $$ BEGIN
            IF EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = '${table}' AND column_name = '${column}'
                  AND data_type = 'timestamp without time zone'
            ) THEN
                IF NOT ${legacyTimestampConfirmedUtc} THEN
                    RAISE EXCEPTION 'timestamp without time zone 변환 전 LEGACY_TIMESTAMP_TIME_ZONE=UTC 확인이 필요합니다.';
                END IF;
                ALTER TABLE "${table}" ALTER COLUMN "${column}" TYPE TIMESTAMPTZ USING "${column}" AT TIME ZONE 'UTC';
            END IF;
        END $$;`);
    }
};

exports.down = (pgm) => {
    pgm.dropTable("NotificationDelivery", { ifExists: true });
    pgm.dropTable("ManagedMessage", { ifExists: true });
};
