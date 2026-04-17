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
        title: text("title").notNull(),
        description: text("description"),
        suppliesDesc: text("supplies_desc"),
        deadline: timestamp("deadline", { mode: "date" }).notNull(),
        createdAt: timestamp("createdAt", { mode: "date" }).defaultNow(),
        notified2Days: boolean("notified2Days").default(false),
        notified1Day: boolean("notified1Day").default(false),
        notified1Hour: boolean("notified1Hour").default(false),
        type: text("type").default("과제"),
    },
    (table) => ({
        deadlineIdx: index("idx_assignment_deadline").on(table.deadline),
        guildDeadlineIdx: index("idx_assignment_guild_deadline").on(table.guildId, table.deadline),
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

/**
 * Sheets 동기화 아웃박스 테이블 (4단계)
 * - PostgreSQL LISTEN/NOTIFY + Batch 처리 패턴의 영속 큐
 * - 재시작 후 PENDING 레코드 자동 복구
 * - idempotency_key로 중복 enqueue 방지
 */
export const assignmentSheetOutbox = pgTable(
    "assignment_sheet_outbox",
    {
        id: serial("id").primaryKey(),
        assignmentId: integer("assignment_id").notNull(),
        guildId: text("guild_id").notNull(),
        action: text("action").notNull(), // 'UPSERT' | 'DELETE'
        status: text("status").notNull().default("PENDING"), // 'PENDING' | 'PROCESSING' | 'DONE' | 'DEAD'
        attempts: integer("attempts").notNull().default(0),
        errorMessage: text("error_message"),
        createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
        nextRunAt: timestamp("next_run_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
        idempotencyKey: text("idempotency_key").notNull(),
    },
    (table) => ({
        idempotencyKeyUnique: unique("assignment_sheet_outbox_idempotency_key_key").on(
            table.idempotencyKey,
        ),
        statusNextRunIdx: index("idx_outbox_status_next_run").on(table.status, table.nextRunAt),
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
