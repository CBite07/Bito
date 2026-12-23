import type {
    KeyValueStore,
    ProfileStore,
    StoragePort,
    StoredProfile,
    UserDataDeletionSummary,
} from "./index";

type KvRecord = {
    value: unknown;
    expiresAt: number | null;
};

export class InMemoryStorage implements StoragePort {
    private readonly nowFn: () => number;
    private readonly kvMap = new Map<string, KvRecord>();
    private readonly profileMap = new Map<string, StoredProfile>();

    public readonly kv: KeyValueStore;
    public readonly profiles: ProfileStore;

    constructor(options: { nowFn?: () => number } = {}) {
        this.nowFn = options.nowFn ?? (() => Date.now());

        this.kv = {
            get: async <T>(key: string): Promise<T | null> => {
                const record = this.kvMap.get(key);
                if (!record) return null;
                if (record.expiresAt !== null && this.nowFn() > record.expiresAt) {
                    this.kvMap.delete(key);
                    return null;
                }
                return structuredClone(record.value) as T;
            },
            set: async <T>(key: string, value: T, ttlMs?: number): Promise<void> => {
                const expiresAt = ttlMs !== undefined ? this.nowFn() + ttlMs : null;
                this.kvMap.set(key, { value: structuredClone(value), expiresAt });
            },
            delete: async (key: string): Promise<boolean> => {
                return this.kvMap.delete(key);
            },
        };

        this.profiles = {
            get: async (guildId: string, userId: string): Promise<StoredProfile | null> => {
                const found = this.profileMap.get(`${guildId}:${userId}`);
                return found ? { ...found } : null;
            },
            list: async (guildId: string): Promise<StoredProfile[]> => {
                return [...this.profileMap.values()]
                    .filter((profile) => profile.guildId === guildId)
                    .sort((a, b) => a.username.localeCompare(b.username) || a.userId.localeCompare(b.userId))
                    .map((profile) => ({ ...profile }));
            },
            upsert: async (profile: StoredProfile): Promise<void> => {
                this.profileMap.set(`${profile.guildId}:${profile.userId}`, { ...profile });
            },
            delete: async (guildId: string, userId: string): Promise<boolean> => {
                return this.profileMap.delete(`${guildId}:${userId}`);
            },
        };
    }

    async deleteUserData(guildId: string, userId: string): Promise<UserDataDeletionSummary> {
        const profileDeleted = await this.profiles.delete(guildId, userId);
        return { profileDeleted, attendanceDeleted: false };
    }

    async healthCheck(): Promise<{ ok: boolean; latencyMs: number }> {
        return { ok: true, latencyMs: 0 };
    }
}
