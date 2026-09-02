type FatalReporter = (error: unknown, context: string) => void;

let reporter: FatalReporter = (error, context) => {
    console.error(`[Fatal] ${context}:`, error);
};

export function registerFatalReporter(nextReporter: FatalReporter): void {
    reporter = nextReporter;
}

export function reportFatalError(error: unknown, context: string): void {
    reporter(error, context);
}

export function isPostgresError(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const candidate = error as { code?: unknown; severity?: unknown; routine?: unknown; stack?: unknown; cause?: unknown };
    if (typeof candidate.code === "string" && /^[0-9A-Z]{5}$/.test(candidate.code)) return true;
    if (candidate.severity || candidate.routine) return true;
    if (typeof candidate.stack === "string" && /(?:pg-pool|node_modules[\\/]pg[\\/]|node-postgres)/i.test(candidate.stack)) return true;
    return candidate.cause ? isPostgresError(candidate.cause) : false;
}

export function reportFatalDatabaseError(error: unknown, context: string): boolean {
    if (!isPostgresError(error)) return false;
    reportFatalError(error, context);
    return true;
}
