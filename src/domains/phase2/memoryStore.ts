import {
    defaultPreference,
    type AssignmentRecord,
    type CourseRecord,
    type GuildRolePanelItem,
    type NotificationRoleKey,
    type PersonalDataDeletionResult,
    type Phase2Store,
    type ProactiveDmStateRecord,
    type ProactiveDmTopic,
    type UserNotificationPreference,
    type UserProfileSnapshot,
} from "./store";

export class InMemoryPhase2Store implements Phase2Store {
    private readonly rolePanels = new Map<string, GuildRolePanelItem>();
    private readonly preferences = new Map<string, UserNotificationPreference>();
    private readonly courses = new Map<string, CourseRecord>();
    private readonly subscriptions = new Set<string>();
    private readonly assignments = new Map<string, AssignmentRecord>();
    private readonly reminderDeliveries = new Set<string>();
    private readonly proactiveStates = new Map<string, ProactiveDmStateRecord>();
    private readonly profiles = new Map<string, UserProfileSnapshot>();

    async listNotificationRoles(guildId: string): Promise<GuildRolePanelItem[]> {
        return [...this.rolePanels.values()]
            .filter((item) => item.guildId === guildId)
            .map((item) => ({ ...item }));
    }

    async upsertNotificationRole(item: GuildRolePanelItem): Promise<void> {
        this.rolePanels.set(`${item.guildId}:${item.roleKey}`, { ...item });
    }

    async deleteNotificationRole(guildId: string, roleKey: NotificationRoleKey): Promise<boolean> {
        return this.rolePanels.delete(`${guildId}:${roleKey}`);
    }

    async getPreference(guildId: string, userId: string): Promise<UserNotificationPreference> {
        const existing = this.preferences.get(`${guildId}:${userId}`);
        return existing
            ? { ...existing, assignmentLeadMinutes: [...existing.assignmentLeadMinutes] }
            : defaultPreference(guildId, userId);
    }

    async upsertPreference(pref: UserNotificationPreference): Promise<void> {
        this.preferences.set(`${pref.guildId}:${pref.userId}`, {
            ...pref,
            assignmentLeadMinutes: [...pref.assignmentLeadMinutes],
        });
    }

    async createCourse(course: CourseRecord): Promise<void> {
        this.courses.set(course.id, { ...course });
    }

    async listCommonCourses(guildId: string, filter?: { department?: string; grade?: number }): Promise<CourseRecord[]> {
        return [...this.courses.values()]
            .filter((c) => {
                if (c.guildId !== guildId || c.ownerUserId !== null) return false;
                if (filter?.department && c.department !== filter.department) return false;
                if (filter?.grade !== undefined && c.grade !== filter.grade) return false;
                return true;
            })
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((c) => ({ ...c }));
    }

    async listPersonalElectives(guildId: string, userId: string): Promise<CourseRecord[]> {
        return [...this.courses.values()]
            .filter((c) => c.guildId === guildId && c.ownerUserId === userId && c.kind === "elective")
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((c) => ({ ...c }));
    }

    async updatePersonalElective(guildId: string, userId: string, courseIdOrName: string, newName: string): Promise<boolean> {
        const target = [...this.courses.values()].find(
            (c) =>
                c.guildId === guildId &&
                c.ownerUserId === userId &&
                c.kind === "elective" &&
                (c.id === courseIdOrName || c.name === courseIdOrName),
        );
        if (!target) return false;
        this.courses.set(target.id, { ...target, name: newName });
        return true;
    }

    async deletePersonalElective(guildId: string, userId: string, courseIdOrName: string): Promise<boolean> {
        const target = [...this.courses.values()].find(
            (c) =>
                c.guildId === guildId &&
                c.ownerUserId === userId &&
                c.kind === "elective" &&
                (c.id === courseIdOrName || c.name === courseIdOrName),
        );
        if (!target) return false;
        return this.courses.delete(target.id);
    }

    async subscribeCourse(guildId: string, userId: string, courseId: string): Promise<void> {
        this.subscriptions.add(`${guildId}:${userId}:${courseId}`);
    }

    async unsubscribeCourse(guildId: string, userId: string, courseId: string): Promise<boolean> {
        return this.subscriptions.delete(`${guildId}:${userId}:${courseId}`);
    }

    async listSubscribedCourseIds(guildId: string, userId: string): Promise<string[]> {
        const prefix = `${guildId}:${userId}:`;
        return [...this.subscriptions]
            .filter((entry) => entry.startsWith(prefix))
            .map((entry) => entry.slice(prefix.length));
    }

    async createAssignment(assignment: AssignmentRecord): Promise<void> {
        this.assignments.set(assignment.id, { ...assignment });
    }

    async getAssignment(guildId: string, userId: string, assignmentId: string): Promise<AssignmentRecord | null> {
        const found = this.assignments.get(assignmentId);
        if (!found || found.guildId !== guildId || found.userId !== userId) return null;
        return { ...found };
    }

    async listUserAssignments(guildId: string, userId: string, includeCompleted = false): Promise<AssignmentRecord[]> {
        return [...this.assignments.values()]
            .filter((a) => a.guildId === guildId && a.userId === userId && (includeCompleted || a.completedAt === null))
            .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime())
            .map((a) => ({ ...a }));
    }

    async listPendingAssignments(guildId: string): Promise<AssignmentRecord[]> {
        return [...this.assignments.values()]
            .filter((a) => a.guildId === guildId && a.completedAt === null)
            .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime())
            .map((a) => ({ ...a }));
    }

    async markAssignmentCompleted(guildId: string, userId: string, assignmentId: string, completedAt: Date): Promise<boolean> {
        const found = this.assignments.get(assignmentId);
        if (!found || found.guildId !== guildId || found.userId !== userId) return false;
        this.assignments.set(assignmentId, { ...found, completedAt, updatedAt: completedAt });
        return true;
    }

    async snoozeAssignment(guildId: string, userId: string, assignmentId: string, snoozedUntil: Date): Promise<boolean> {
        const found = this.assignments.get(assignmentId);
        if (!found || found.guildId !== guildId || found.userId !== userId) return false;
        this.assignments.set(assignmentId, { ...found, snoozedUntil, updatedAt: new Date() });
        return true;
    }

    async deleteAssignment(guildId: string, userId: string, assignmentId: string): Promise<boolean> {
        const found = this.assignments.get(assignmentId);
        if (!found || found.guildId !== guildId || found.userId !== userId) return false;
        this.assignments.delete(assignmentId);
        for (const key of [...this.reminderDeliveries]) {
            if (key.startsWith(`${assignmentId}:`)) this.reminderDeliveries.delete(key);
        }
        return true;
    }

    async claimAssignmentReminder(assignmentId: string, stageKey: string, userId: string): Promise<boolean> {
        const key = `${assignmentId}:${stageKey}:${userId}`;
        if (this.reminderDeliveries.has(key)) return false;
        this.reminderDeliveries.add(key);
        return true;
    }

    async releaseAssignmentReminder(assignmentId: string, stageKey: string, userId: string): Promise<void> {
        this.reminderDeliveries.delete(`${assignmentId}:${stageKey}:${userId}`);
    }

    async getProactiveState(guildId: string, userId: string, topic: ProactiveDmTopic): Promise<ProactiveDmStateRecord | null> {
        const found = this.proactiveStates.get(`${guildId}:${userId}:${topic}`);
        return found ? structuredClone(found) : null;
    }

    async listUserProactiveStates(guildId: string, userId: string): Promise<ProactiveDmStateRecord[]> {
        return [...this.proactiveStates.values()]
            .filter((s) => s.guildId === guildId && s.userId === userId)
            .map((s) => structuredClone(s));
    }

    async findActiveProactiveStateByUser(userId: string): Promise<ProactiveDmStateRecord | null> {
        const active = [...this.proactiveStates.values()]
            .filter((s) => s.userId === userId && s.step !== "idle" && !s.dismissed)
            .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
        return active[0] ? structuredClone(active[0]) : null;
    }

    async upsertProactiveState(state: ProactiveDmStateRecord): Promise<void> {
        this.proactiveStates.set(`${state.guildId}:${state.userId}:${state.topic}`, structuredClone(state));
    }

    async getProfile(guildId: string, userId: string): Promise<UserProfileSnapshot | null> {
        const found = this.profiles.get(`${guildId}:${userId}`);
        return found ? { ...found } : null;
    }

    async upsertBirthday(guildId: string, userId: string, username: string, month: number, day: number): Promise<void> {
        const existing = this.profiles.get(`${guildId}:${userId}`);
        this.profiles.set(`${guildId}:${userId}`, {
            guildId,
            userId,
            username,
            month,
            day,
            phone: existing?.phone ?? null,
            instagram: existing?.instagram ?? null,
            everytime: existing?.everytime ?? null,
        });
    }

    async deleteUserPersonalData(
        guildId: string,
        userId: string,
        scope: { profile?: boolean; courses?: boolean; assignments?: boolean; preferences?: boolean; attendance?: boolean },
    ): Promise<PersonalDataDeletionResult> {
        let profileDeleted = false;
        let coursesDeleted = 0;
        let subscriptionsDeleted = 0;
        let assignmentsDeleted = 0;
        let proactiveStatesDeleted = 0;
        let preferencesDeleted = false;

        if (scope.profile) {
            profileDeleted = this.profiles.delete(`${guildId}:${userId}`);
            if (this.proactiveStates.delete(`${guildId}:${userId}:birthday_onboarding`)) {
                proactiveStatesDeleted += 1;
            }
        }
        if (scope.courses) {
            for (const [id, course] of [...this.courses.entries()]) {
                if (course.guildId === guildId && course.ownerUserId === userId) {
                    this.courses.delete(id);
                    coursesDeleted += 1;
                }
            }
            const prefix = `${guildId}:${userId}:`;
            for (const sub of [...this.subscriptions]) {
                if (sub.startsWith(prefix)) {
                    this.subscriptions.delete(sub);
                    subscriptionsDeleted += 1;
                }
            }
        }
        if (scope.assignments) {
            for (const [id, assignment] of [...this.assignments.entries()]) {
                if (assignment.guildId === guildId && assignment.userId === userId) {
                    this.assignments.delete(id);
                    assignmentsDeleted += 1;
                }
            }
            for (const key of [...this.reminderDeliveries]) {
                if (key.endsWith(`:${userId}`)) this.reminderDeliveries.delete(key);
            }
            if (this.proactiveStates.delete(`${guildId}:${userId}:assignment_checkin`)) {
                proactiveStatesDeleted += 1;
            }
        }
        if (scope.preferences) {
            preferencesDeleted = this.preferences.delete(`${guildId}:${userId}`);
            for (const [key, state] of [...this.proactiveStates.entries()]) {
                if (state.guildId === guildId && state.userId === userId) {
                    this.proactiveStates.delete(key);
                    proactiveStatesDeleted += 1;
                }
            }
        }

        return {
            profileDeleted,
            coursesDeleted,
            subscriptionsDeleted,
            assignmentsDeleted,
            proactiveStatesDeleted,
            preferencesDeleted,
            attendanceDeleted: false,
        };
    }
}
