import cron, { type ScheduledTask } from "node-cron";
import { getLogger, type Logger } from "../logger";
import { runtimeStatus } from "../../runtime/status";

export const SCHEDULER_TIME_ZONE = "Asia/Seoul";

export type JobSnapshot = {
    name: string;
    kind: "cron" | "interval";
    schedule: string;
    running: boolean;
    skipCount: number;
    lastStartedAt: Date | null;
    lastSucceededAt: Date | null;
    lastFailedAt: Date | null;
    lastError: string | null;
};

export type JobTriggerOutcome = {
    name: string;
    skipped: boolean;
    succeeded: boolean;
    error?: Error;
};

type InternalJob = {
    name: string;
    kind: "cron" | "interval";
    schedule: string;
    run: () => Promise<void>;
    onError?: (error: unknown) => void;
    cronTask?: ScheduledTask;
    intervalHandle?: NodeJS.Timeout;
    intervalMs?: number;
    running: boolean;
    skipCount: number;
    lastStartedAt: Date | null;
    lastSucceededAt: Date | null;
    lastFailedAt: Date | null;
    lastError: string | null;
};

export type CronJobInput = {
    name: string;
    schedule: string;
    run: () => Promise<void>;
    onError?: (error: unknown) => void;
    autoStart?: boolean;
};

export type IntervalJobInput = {
    name: string;
    intervalMs: number;
    run: () => Promise<void>;
    onError?: (error: unknown) => void;
    autoStart?: boolean;
};

export class AppScheduler {
    public readonly timeZone = SCHEDULER_TIME_ZONE;
    private readonly jobs = new Map<string, InternalJob>();
    private readonly logger: Logger;

    constructor(options: { logger?: Logger } = {}) {
        this.logger = options.logger ?? getLogger("infra:scheduler");
    }

    registerCron(input: CronJobInput): void {
        if (this.jobs.has(input.name)) {
            throw new Error(`이미 등록된 스케줄러 잡입니다: ${input.name}`);
        }
        if (!cron.validate(input.schedule)) {
            throw new Error(`유효하지 않은 cron 표현식입니다(${input.name}): ${input.schedule}`);
        }

        const job: InternalJob = {
            name: input.name,
            kind: "cron",
            schedule: input.schedule,
            run: input.run,
            onError: input.onError,
            running: false,
            skipCount: 0,
            lastStartedAt: null,
            lastSucceededAt: null,
            lastFailedAt: null,
            lastError: null,
        };

        job.cronTask = cron.schedule(
            input.schedule,
            () => {
                void this.executeJob(job);
            },
            {
                timezone: this.timeZone,
                noOverlap: true,
                name: `scheduler-${input.name}`,
            },
        );

        if (input.autoStart === false) {
            void job.cronTask.stop();
        }

        this.jobs.set(input.name, job);
        this.logger.info("cron 잡 등록", { name: input.name, schedule: input.schedule, timeZone: this.timeZone });
    }

    registerInterval(input: IntervalJobInput): void {
        if (this.jobs.has(input.name)) {
            throw new Error(`이미 등록된 스케줄러 잡입니다: ${input.name}`);
        }
        if (!Number.isFinite(input.intervalMs) || input.intervalMs < 100) {
            throw new Error(`intervalMs는 100ms 이상이어야 합니다(${input.name}).`);
        }

        const job: InternalJob = {
            name: input.name,
            kind: "interval",
            schedule: `every ${input.intervalMs}ms`,
            intervalMs: Math.floor(input.intervalMs),
            run: input.run,
            onError: input.onError,
            running: false,
            skipCount: 0,
            lastStartedAt: null,
            lastSucceededAt: null,
            lastFailedAt: null,
            lastError: null,
        };

        if (input.autoStart !== false) {
            this.startIntervalJob(job);
        }

        this.jobs.set(input.name, job);
        this.logger.info("interval 잡 등록", { name: input.name, intervalMs: job.intervalMs, timeZone: this.timeZone });
    }

    startAll(): void {
        for (const job of this.jobs.values()) {
            if (job.kind === "cron" && job.cronTask) {
                void job.cronTask.start();
            } else if (job.kind === "interval" && !job.intervalHandle) {
                this.startIntervalJob(job);
            }
        }
    }

    async stopAll(): Promise<void> {
        const stopPromises: Promise<unknown>[] = [];
        for (const job of this.jobs.values()) {
            if (job.cronTask) {
                stopPromises.push(Promise.resolve(job.cronTask.stop()));
            }
            if (job.intervalHandle) {
                clearInterval(job.intervalHandle);
                job.intervalHandle = undefined;
            }
        }
        await Promise.allSettled(stopPromises);
        this.jobs.clear();
    }

    async triggerNow(name: string): Promise<JobTriggerOutcome> {
        const job = this.jobs.get(name);
        if (!job) {
            throw new Error(`등록되지 않은 스케줄러 잡입니다: ${name}`);
        }
        return this.executeJob(job);
    }

    getJobSnapshot(name: string): JobSnapshot | null {
        const job = this.jobs.get(name);
        if (!job) return null;
        return {
            name: job.name,
            kind: job.kind,
            schedule: job.schedule,
            running: job.running,
            skipCount: job.skipCount,
            lastStartedAt: job.lastStartedAt,
            lastSucceededAt: job.lastSucceededAt,
            lastFailedAt: job.lastFailedAt,
            lastError: job.lastError,
        };
    }

    listJobSnapshots(): JobSnapshot[] {
        return [...this.jobs.keys()]
            .map((name) => this.getJobSnapshot(name))
            .filter((item): item is JobSnapshot => item !== null);
    }

    private startIntervalJob(job: InternalJob): void {
        if (!job.intervalMs) return;
        job.intervalHandle = setInterval(() => {
            void this.executeJob(job);
        }, job.intervalMs);
        job.intervalHandle.unref?.();
    }

    private async executeJob(job: InternalJob): Promise<JobTriggerOutcome> {
        if (job.running) {
            job.skipCount += 1;
            this.logger.warn("중복 실행 방지로 잡 스킵", { name: job.name, skipCount: job.skipCount });
            return { name: job.name, skipped: true, succeeded: false };
        }

        job.running = true;
        job.lastStartedAt = new Date();
        job.lastError = null;
        runtimeStatus.startJob(job.name);

        try {
            await job.run();
            job.lastSucceededAt = new Date();
            runtimeStatus.succeedJob(job.name);
            return { name: job.name, skipped: false, succeeded: true };
        } catch (error) {
            const err = error instanceof Error ? error : new Error(String(error));
            job.lastFailedAt = new Date();
            job.lastError = err.message;
            runtimeStatus.failJob(job.name, err);
            this.logger.error("스케줄러 잡 실행 실패", { name: job.name, error: err });
            job.onError?.(error);
            return { name: job.name, skipped: false, succeeded: false, error: err };
        } finally {
            job.running = false;
        }
    }
}
