CREATE TABLE "AssignmentAlert" (
	"id" serial PRIMARY KEY NOT NULL,
	"assignmentId" integer NOT NULL,
	"guildId" text NOT NULL,
	"channelId" text NOT NULL,
	"messageId" text NOT NULL,
	"notifyType" text NOT NULL,
	"createdAt" timestamp DEFAULT now(),
	CONSTRAINT "AssignmentAlert_messageId_unique" UNIQUE("messageId"),
	CONSTRAINT "assignment_alert_assignment_notify_unique" UNIQUE("assignmentId","notifyType")
);
--> statement-breakpoint
CREATE TABLE "AssignmentMessage" (
	"id" serial PRIMARY KEY NOT NULL,
	"guildId" text NOT NULL,
	"channelId" text NOT NULL,
	"messageId" text NOT NULL,
	"position" integer NOT NULL,
	"createdAt" timestamp DEFAULT now(),
	CONSTRAINT "AssignmentMessage_messageId_unique" UNIQUE("messageId"),
	CONSTRAINT "assignment_message_guild_channel_position_unique" UNIQUE("guildId","channelId","position")
);
--> statement-breakpoint
CREATE TABLE "Assignment" (
	"id" serial PRIMARY KEY NOT NULL,
	"guildId" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"supplies_desc" text,
	"deadline" timestamp NOT NULL,
	"createdAt" timestamp DEFAULT now(),
	"notified2Days" boolean DEFAULT false,
	"notified1Day" boolean DEFAULT false,
	"notified1Hour" boolean DEFAULT false,
	"type" text DEFAULT '과제'
);
