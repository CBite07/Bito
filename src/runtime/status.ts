export type JobName = "birthday" | (string & {});
export type JobStatus = { lastStartedAt: Date | null; lastSucceededAt: Date | null; lastError: string | null };

const jobs = new Map<string, JobStatus>([
    ["birthday", { lastStartedAt: null, lastSucceededAt: null, lastError: null }],
]);
let ready = false;

function ensureJob(name: string): JobStatus {
    let status = jobs.get(name);
    if (!status) {
        status = { lastStartedAt: null, lastSucceededAt: null, lastError: null };
        jobs.set(name, status);
    }
    return status;
}

export const runtimeStatus = {
    get ready(): boolean { return ready; },
    setReady(value: boolean): void { ready = value; },
    startJob(name: JobName): void {
        const job = ensureJob(name);
        job.lastStartedAt = new Date();
        job.lastError = null;
    },
    succeedJob(name: JobName): void {
        ensureJob(name).lastSucceededAt = new Date();
    },
    failJob(name: JobName, error: unknown): void {
        ensureJob(name).lastError = error instanceof Error ? error.message : String(error);
    },
    getJob(name: JobName): Readonly<JobStatus> {
        return { ...ensureJob(name) };
    },
};
