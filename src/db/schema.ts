import { date, index, integer, pgTable, serial, text, timestamp, unique } from "drizzle-orm/pg-core";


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

export const attendanceUsers = pgTable(
    "AttendanceUser",
    {
        id: serial("id").primaryKey(),
        guildId: text("guildId").notNull(),
        userId: text("userId").notNull(),
        username: text("username").notNull(),
        totalSeconds: integer("totalSeconds").notNull().default(0),
        completedDays: integer("completedDays").notNull().default(0),
        tierKey: text("tierKey"),
        cappedAt: timestamp("cappedAt", { mode: "date" }),
        createdAt: timestamp("createdAt", { mode: "date" }).defaultNow(),
        updatedAt: timestamp("updatedAt", { mode: "date" }).defaultNow(),
    },
    (table) => ({
        guildUserUnique: unique("AttendanceUser_guildId_userId_key").on(table.guildId, table.userId),
        guildTotalIdx: index("idx_attendance_user_guild_total").on(
            table.guildId,
            table.totalSeconds,
            table.completedDays,
        ),
    }),
);

export const attendanceDaily = pgTable(
    "AttendanceDaily",
    {
        id: serial("id").primaryKey(),
        guildId: text("guildId").notNull(),
        userId: text("userId").notNull(),
        localDate: date("localDate").notNull(),
        creditedSeconds: integer("creditedSeconds").notNull().default(0),
        completedAt: timestamp("completedAt", { mode: "date" }),
        createdAt: timestamp("createdAt", { mode: "date" }).defaultNow(),
        updatedAt: timestamp("updatedAt", { mode: "date" }).defaultNow(),
    },
    (table) => ({
        guildUserDateUnique: unique("AttendanceDaily_guildId_userId_localDate_key").on(
            table.guildId,
            table.userId,
            table.localDate,
        ),
        guildDateIdx: index("idx_attendance_daily_guild_date").on(table.guildId, table.localDate),
    }),
);

export const attendanceActiveSessions = pgTable(
    "AttendanceActiveSession",
    {
        id: serial("id").primaryKey(),
        guildId: text("guildId").notNull(),
        userId: text("userId").notNull(),
        channelId: text("channelId").notNull(),
        startedAt: timestamp("startedAt", { mode: "date" }).notNull(),
        lastAccruedAt: timestamp("lastAccruedAt", { mode: "date" }).notNull(),
        createdAt: timestamp("createdAt", { mode: "date" }).defaultNow(),
        updatedAt: timestamp("updatedAt", { mode: "date" }).defaultNow(),
    },
    (table) => ({
        guildUserUnique: unique("AttendanceActiveSession_guildId_userId_key").on(table.guildId, table.userId),
        lastAccruedIdx: index("idx_attendance_active_last_accrued").on(table.lastAccruedAt),
    }),
);
