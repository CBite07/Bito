export type JobName = "cafeteria" | "birthday";
type JobStatus = { lastStartedAt: Date | null; lastSucceededAt: Date | null; lastError: string | null };
const jobs: Record<JobName, JobStatus> = {
    cafeteria: { lastStartedAt: null, lastSucceededAt: null, lastError: null },
    birthday: { lastStartedAt: null, lastSucceededAt: null, lastError: null },
};
let ready = false;
const startedAt = new Date();

export const runtimeStatus = {
    get ready(): boolean { return ready; },
    setReady(value: boolean): void { ready = value; },
    get startedAt(): Date { return startedAt; },
    startJob(name: JobName): void { jobs[name].lastStartedAt = new Date(); jobs[name].lastError = null; },
    succeedJob(name: JobName): void { jobs[name].lastSucceededAt = new Date(); },
    failJob(name: JobName, error: unknown): void { jobs[name].lastError = error instanceof Error ? error.message : String(error); },
    getJob(name: JobName): Readonly<JobStatus> { return jobs[name]; },
};
