CREATE TABLE IF NOT EXISTS "Birthday" (
	"id" serial PRIMARY KEY NOT NULL,
	"guildId" text NOT NULL,
	"userId" text NOT NULL,
	"username" text NOT NULL,
	"month" integer NOT NULL,
	"day" integer NOT NULL,
	"createdAt" timestamp DEFAULT now(),
	"updatedAt" timestamp DEFAULT now(),
	CONSTRAINT "Birthday_guildId_userId_key" UNIQUE("guildId","userId")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "InviteMessage" (
	"id" serial PRIMARY KEY NOT NULL,
	"guildId" text NOT NULL,
	"channelId" text NOT NULL,
	"messageId" text NOT NULL,
	"createdAt" timestamp DEFAULT now(),
	CONSTRAINT "InviteMessage_guildId_messageId_key" UNIQUE("guildId","messageId")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "PhoneNumber" (
	"id" serial PRIMARY KEY NOT NULL,
	"guildId" text NOT NULL,
	"userId" text NOT NULL,
	"username" text NOT NULL,
	"number" text NOT NULL,
	"createdAt" timestamp DEFAULT now(),
	"updatedAt" timestamp DEFAULT now(),
	CONSTRAINT "PhoneNumber_guildId_userId_key" UNIQUE("guildId","userId")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "Profile" (
	"id" serial PRIMARY KEY NOT NULL,
	"guildId" text NOT NULL,
	"userId" text NOT NULL,
	"username" text NOT NULL,
	"month" integer,
	"day" integer,
	"phone" text,
	"instagram" text,
	"everytime" text,
	"createdAt" timestamp DEFAULT now(),
	"updatedAt" timestamp DEFAULT now(),
	CONSTRAINT "Profile_guildId_userId_key" UNIQUE("guildId","userId")
);
--> statement-breakpoint
ALTER TABLE "AssignmentAlert" DROP CONSTRAINT IF EXISTS "AssignmentAlert_messageId_unique";--> statement-breakpoint
ALTER TABLE "AssignmentAlert" DROP CONSTRAINT IF EXISTS "assignment_alert_assignment_notify_unique";--> statement-breakpoint
ALTER TABLE "AssignmentMessage" DROP CONSTRAINT IF EXISTS "AssignmentMessage_messageId_unique";--> statement-breakpoint
ALTER TABLE "AssignmentMessage" DROP CONSTRAINT IF EXISTS "assignment_message_guild_channel_position_unique";--> statement-breakpoint
DO $$
BEGIN
	IF NOT EXISTS (
		SELECT 1
		FROM pg_constraint
		WHERE conname = 'AssignmentAlert_messageId_key'
	) THEN
		ALTER TABLE "AssignmentAlert" ADD CONSTRAINT "AssignmentAlert_messageId_key" UNIQUE("messageId");
	END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
	IF NOT EXISTS (
		SELECT 1
		FROM pg_constraint
		WHERE conname = 'AssignmentAlert_assignmentId_notifyType_key'
	) THEN
		ALTER TABLE "AssignmentAlert" ADD CONSTRAINT "AssignmentAlert_assignmentId_notifyType_key" UNIQUE("assignmentId","notifyType");
	END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
	IF NOT EXISTS (
		SELECT 1
		FROM pg_constraint
		WHERE conname = 'AssignmentMessage_messageId_key'
	) THEN
		ALTER TABLE "AssignmentMessage" ADD CONSTRAINT "AssignmentMessage_messageId_key" UNIQUE("messageId");
	END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
	IF NOT EXISTS (
		SELECT 1
		FROM pg_constraint
		WHERE conname = 'AssignmentMessage_guildId_channelId_position_key'
	) THEN
		ALTER TABLE "AssignmentMessage" ADD CONSTRAINT "AssignmentMessage_guildId_channelId_position_key" UNIQUE("guildId","channelId","position");
	END IF;
END $$;