export type NotificationRoleKey = "meal" | "assignments" | "bus" | "announcements";

export type GuildRolePanelItem = {
    guildId: string;
    roleKey: NotificationRoleKey;
    roleId: string;
    label: string;
    description?: string;
    emoji?: string;
    enabled: boolean;
};

export type UserNotificationPreference = {
    guildId: string;
    userId: string;
    dmOptOut: boolean;
    dmFailureCount: number;
    dmBlockedAt: Date | null;
    quietHoursStart: number | null;
    quietHoursEnd: number | null;
    /** 마감 전 알림 시점(분 단위), 기본값 [1440, 60] (D-1, H-1) */
    assignmentLeadMinutes: number[];
};

export type CourseKind = "common" | "major" | "elective";

export type CourseRecord = {
    id: string;
    guildId: string;
    ownerUserId: string | null;
    kind: CourseKind;
    department: string | null;
    grade: number | null;
    name: string;
    createdAt: Date;
};

export type AssignmentRecord = {
    id: string;
    guildId: string;
    userId: string;
    courseId: string | null;
    courseName: string;
    isElective: boolean;
    title: string;
    dueAt: Date;
    completedAt: Date | null;
    snoozedUntil: Date | null;
    createdAt: Date;
    updatedAt: Date;
};

export type ProactiveDmTopic = "birthday_onboarding" | "assignment_checkin";
export type ProactiveDmStep =
    | "idle"
    | "awaiting_birthday"
    | "awaiting_birthday_confirm"
    | "awaiting_assignment_input"
    | "awaiting_assignment_confirm";

export type ProactiveDmStateRecord = {
    guildId: string;
    userId: string;
    topic: ProactiveDmTopic;
    step: ProactiveDmStep;
    pendingPayload: Record<string, unknown> | null;
    promptCount: number;
    lastPromptedAt: Date | null;
    snoozedUntil: Date | null;
    dismissed: boolean;
    updatedAt: Date;
};

export type UserProfileSnapshot = {
    guildId: string;
    userId: string;
    username: string;
    month: number | null;
    day: number | null;
    phone: string | null;
    instagram: string | null;
    everytime: string | null;
};

export type PersonalDataDeletionResult = {
    profileDeleted: boolean;
    coursesDeleted: number;
    subscriptionsDeleted: number;
    assignmentsDeleted: number;
    proactiveStatesDeleted: number;
    preferencesDeleted: boolean;
    attendanceDeleted: boolean;
};

export interface Phase2Store {
    // Role panel config per guild
    listNotificationRoles(guildId: string): Promise<GuildRolePanelItem[]>;
    upsertNotificationRole(item: GuildRolePanelItem): Promise<void>;
    deleteNotificationRole(guildId: string, roleKey: NotificationRoleKey): Promise<boolean>;

    // User notification preferences (DM opt-out, 50007 block, quiet hours, lead minutes)
    getPreference(guildId: string, userId: string): Promise<UserNotificationPreference>;
    upsertPreference(pref: UserNotificationPreference): Promise<void>;

    // Courses (common/major vs personal electives)
    createCourse(course: CourseRecord): Promise<void>;
    listCommonCourses(guildId: string, filter?: { department?: string; grade?: number }): Promise<CourseRecord[]>;
    listPersonalElectives(guildId: string, userId: string): Promise<CourseRecord[]>;
    updatePersonalElective(guildId: string, userId: string, courseIdOrName: string, newName: string): Promise<boolean>;
    deletePersonalElective(guildId: string, userId: string, courseIdOrName: string): Promise<boolean>;
    subscribeCourse(guildId: string, userId: string, courseId: string): Promise<void>;
    unsubscribeCourse(guildId: string, userId: string, courseId: string): Promise<boolean>;
    listSubscribedCourseIds(guildId: string, userId: string): Promise<string[]>;

    // Assignments + dedup reminder deliveries
    createAssignment(assignment: AssignmentRecord): Promise<void>;
    getAssignment(guildId: string, userId: string, assignmentId: string): Promise<AssignmentRecord | null>;
    listUserAssignments(guildId: string, userId: string, includeCompleted?: boolean): Promise<AssignmentRecord[]>;
    listPendingAssignments(guildId: string): Promise<AssignmentRecord[]>;
    markAssignmentCompleted(guildId: string, userId: string, assignmentId: string, completedAt: Date): Promise<boolean>;
    snoozeAssignment(guildId: string, userId: string, assignmentId: string, snoozedUntil: Date): Promise<boolean>;
    deleteAssignment(guildId: string, userId: string, assignmentId: string): Promise<boolean>;
    claimAssignmentReminder(assignmentId: string, stageKey: string, userId: string): Promise<boolean>;
    releaseAssignmentReminder(assignmentId: string, stageKey: string, userId: string): Promise<void>;

    // Proactive DM state machine
    getProactiveState(guildId: string, userId: string, topic: ProactiveDmTopic): Promise<ProactiveDmStateRecord | null>;
    listUserProactiveStates(guildId: string, userId: string): Promise<ProactiveDmStateRecord[]>;
    findActiveProactiveStateByUser(userId: string): Promise<ProactiveDmStateRecord | null>;
    upsertProactiveState(state: ProactiveDmStateRecord): Promise<void>;

    // Profile helpers + P1 user data deletion
    getProfile(guildId: string, userId: string): Promise<UserProfileSnapshot | null>;
    upsertBirthday(guildId: string, userId: string, username: string, month: number, day: number): Promise<void>;
    deleteUserPersonalData(
        guildId: string,
        userId: string,
        scope: { profile?: boolean; courses?: boolean; assignments?: boolean; preferences?: boolean; attendance?: boolean },
    ): Promise<PersonalDataDeletionResult>;
}

export function defaultPreference(guildId: string, userId: string): UserNotificationPreference {
    return {
        guildId,
        userId,
        dmOptOut: false,
        dmFailureCount: 0,
        dmBlockedAt: null,
        quietHoursStart: null,
        quietHoursEnd: null,
        assignmentLeadMinutes: [1440, 60],
    };
}
