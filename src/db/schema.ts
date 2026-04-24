import { boolean, index, integer, pgTable, serial, text, timestamp, unique } from "drizzle-orm/pg-core";


export const phoneNumbers = pgTable(
    "PhoneNumber",
    {
        id: serial("id").primaryKey(),
        guildId: text("guildId").notNull(),
        userId: text("userId").notNull(),
        username: text("username").notNull(),
        number: text("number").notNull(),
        createdAt: timestamp("createdAt", { mode: "date" }).defaultNow(),
        updatedAt: timestamp("updatedAt", { mode: "date" }).defaultNow(),
    },
    (table) => ({
        guildUserUnique: unique("PhoneNumber_guildId_userId_key").on(table.guildId, table.userId),
    }),
);

export const inviteMessages = pgTable(
    "InviteMessage",
    {
        id: serial("id").primaryKey(),
        guildId: text("guildId").notNull(),
        channelId: text("channelId").notNull(),
        messageId: text("messageId").notNull(),
        createdAt: timestamp("createdAt", { mode: "date" }).defaultNow(),
    },
    (table) => ({
        guildMessageUnique: unique("InviteMessage_guildId_messageId_key").on(table.guildId, table.messageId),
    }),
);

export const birthdays = pgTable(
    "Birthday",
    {
        id: serial("id").primaryKey(),
        guildId: text("guildId").notNull(),
        userId: text("userId").notNull(),
        username: text("username").notNull(),
        month: integer("month").notNull(),
        day: integer("day").notNull(),
        createdAt: timestamp("createdAt", { mode: "date" }).defaultNow(),
        updatedAt: timestamp("updatedAt", { mode: "date" }).defaultNow(),
    },
    (table) => ({
        guildUserUnique: unique("Birthday_guildId_userId_key").on(table.guildId, table.userId),
    }),
);

export const profiles = pgTable(
    "Profile",
    {
        id: serial("id").primaryKey(),
        guildId: text("guildId").notNull(),
        userId: text("userId").notNull(),
        username: text("username").notNull(),
        month: integer("month"),
        day: integer("day"),
        phone: text("phone"),
        instagram: text("instagram"),
        everytime: text("everytime"),
        createdAt: timestamp("createdAt", { mode: "date" }).defaultNow(),
        updatedAt: timestamp("updatedAt", { mode: "date" }).defaultNow(),
    },
    (table) => ({
        guildUserUnique: unique("Profile_guildId_userId_key").on(table.guildId, table.userId),
    }),
);

export const assignments = pgTable(
    "Assignment",
    {
        id: serial("id").primaryKey(),
        guildId: text("guildId").notNull(),
        notionPageId: text("notionPageId"),
        title: text("title").notNull(),
        description: text("description"),
        suppliesDesc: text("supplies_desc"),
        deadline: timestamp("deadline", { mode: "date" }).notNull(),
        notionLastEditedAt: timestamp("notionLastEditedAt", { mode: "date" }),
        lastPublishedConfirmedAt: timestamp("lastPublishedConfirmedAt", { mode: "date" }),
        createdAt: timestamp("createdAt", { mode: "date" }).defaultNow(),
        notified2Days: boolean("notified2Days").default(false),
        notified1Day: boolean("notified1Day").default(false),
        notified1Hour: boolean("notified1Hour").default(false),
        type: text("type").default("과제"),
    },
    (table) => ({
        guildNotionPageUnique: unique("Assignment_guildId_notionPageId_key").on(table.guildId, table.notionPageId),
        deadlineIdx: index("idx_assignment_deadline").on(table.deadline),
        guildDeadlineIdx: index("idx_assignment_guild_deadline").on(table.guildId, table.deadline),
        guildPublishedDeadlineIdx: index("idx_assignment_guild_published_deadline").on(
            table.guildId,
            table.lastPublishedConfirmedAt,
            table.deadline,
        ),
    }),
);

export const assignmentMessages = pgTable(
    "AssignmentMessage",
    {
        id: serial("id").primaryKey(),
        guildId: text("guildId").notNull(),
        channelId: text("channelId").notNull(),
        messageId: text("messageId").notNull(),
        position: integer("position").notNull(),
        createdAt: timestamp("createdAt", { mode: "date" }).defaultNow(),
    },
    (table) => ({
        messageIdUnique: unique("AssignmentMessage_messageId_key").on(table.messageId),
        guildChannelPositionUnique: unique("AssignmentMessage_guildId_channelId_position_key").on(
            table.guildId,
            table.channelId,
            table.position,
        ),
    }),
);


export const assignmentAlerts = pgTable(
    "AssignmentAlert",
    {
        id: serial("id").primaryKey(),
        assignmentId: integer("assignmentId").notNull(),
        guildId: text("guildId").notNull(),
        channelId: text("channelId").notNull(),
        messageId: text("messageId").notNull(),
        notifyType: text("notifyType").notNull(),
        createdAt: timestamp("createdAt", { mode: "date" }).defaultNow(),
    },
    (table) => ({
        messageIdUnique: unique("AssignmentAlert_messageId_key").on(table.messageId),
        assignmentNotifyUnique: unique("AssignmentAlert_assignmentId_notifyType_key").on(
            table.assignmentId,
            table.notifyType,
        ),
    }),
);
