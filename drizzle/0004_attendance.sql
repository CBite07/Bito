CREATE TABLE "AttendanceActiveSession" (
	"id" serial PRIMARY KEY NOT NULL,
	"guildId" text NOT NULL,
	"userId" text NOT NULL,
	"channelId" text NOT NULL,
	"startedAt" timestamp NOT NULL,
	"lastAccruedAt" timestamp NOT NULL,
	"createdAt" timestamp DEFAULT now(),
	"updatedAt" timestamp DEFAULT now(),
	CONSTRAINT "AttendanceActiveSession_guildId_userId_key" UNIQUE("guildId","userId")
);
--> statement-breakpoint
CREATE TABLE "AttendanceDaily" (
	"id" serial PRIMARY KEY NOT NULL,
	"guildId" text NOT NULL,
	"userId" text NOT NULL,
	"localDate" date NOT NULL,
	"creditedSeconds" integer DEFAULT 0 NOT NULL,
	"completedAt" timestamp,
	"createdAt" timestamp DEFAULT now(),
	"updatedAt" timestamp DEFAULT now(),
	CONSTRAINT "AttendanceDaily_guildId_userId_localDate_key" UNIQUE("guildId","userId","localDate")
);
--> statement-breakpoint
CREATE TABLE "AttendanceUser" (
	"id" serial PRIMARY KEY NOT NULL,
	"guildId" text NOT NULL,
	"userId" text NOT NULL,
	"username" text NOT NULL,
	"totalSeconds" integer DEFAULT 0 NOT NULL,
	"completedDays" integer DEFAULT 0 NOT NULL,
	"tierKey" text,
	"cappedAt" timestamp,
	"createdAt" timestamp DEFAULT now(),
	"updatedAt" timestamp DEFAULT now(),
	CONSTRAINT "AttendanceUser_guildId_userId_key" UNIQUE("guildId","userId")
);
--> statement-breakpoint
CREATE INDEX "idx_attendance_active_last_accrued" ON "AttendanceActiveSession" USING btree ("lastAccruedAt");--> statement-breakpoint
CREATE INDEX "idx_attendance_daily_guild_date" ON "AttendanceDaily" USING btree ("guildId","localDate");--> statement-breakpoint
CREATE INDEX "idx_attendance_user_guild_total" ON "AttendanceUser" USING btree ("guildId","totalSeconds","completedDays");