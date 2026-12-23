export type StoredProfile = {
    guildId: string;
    userId: string;
    username: string;
    month: number | null;
    day: number | null;
    phone: string | null;
    instagram: string | null;
    everytime: string | null;
};

export type UserDataDeletionSummary = {
    profileDeleted: boolean;
    attendanceDeleted: boolean;
};

export interface KeyValueStore {
    get<T>(key: string): Promise<T | null>;
    set<T>(key: string, value: T, ttlMs?: number): Promise<void>;
    delete(key: string): Promise<boolean>;
}

export interface ProfileStore {
    get(guildId: string, userId: string): Promise<StoredProfile | null>;
    list(guildId: string): Promise<StoredProfile[]>;
    upsert(profile: StoredProfile): Promise<void>;
    delete(guildId: string, userId: string): Promise<boolean>;
}

/**
 * 마이그레이션 가능한 저장소 추상화 인터페이스.
 * 테스트/로컬에서는 InMemoryStorage, 운영에서는 PostgresStorage를 주입할 수 있다.
 */
export interface StoragePort {
    readonly kv: KeyValueStore;
    readonly profiles: ProfileStore;
    /** P1 개인정보 삭제/탈퇴 경로용 사용자 데이터 일괄 삭제 */
    deleteUserData(guildId: string, userId: string): Promise<UserDataDeletionSummary>;
    healthCheck(): Promise<{ ok: boolean; latencyMs: number }>;
}

export { InMemoryStorage } from "./memory";
export { PostgresStorage } from "./postgres";
