import { getLogger } from "../infra/logger";

type FatalReporter = (error: unknown, context: string) => void;

const logger = getLogger("fatal");

const FATAL_SQLSTATE_PREFIXES = ["08", "53", "57P", "58"];
const FATAL_NETWORK_CODES = new Set([
    "ECONNREFUSED",
    "ECONNRESET",
    "ETIMEDOUT",
    "ENOTFOUND",
    "EHOSTUNREACH",
    "EPIPE",
]);

let reporter: FatalReporter = (error, context) => {
    logger.error(context, { error });
};

export function registerFatalReporter(nextReporter: FatalReporter): void {
    reporter = nextReporter;
}

export function reportFatalError(error: unknown, context: string): void {
    reporter(error, context);
}

export function isFatalDatabaseError(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const candidate = error as { code?: unknown; cause?: unknown; message?: unknown };
    if (typeof candidate.code === "string") {
        if (FATAL_NETWORK_CODES.has(candidate.code)) return true;
        if (FATAL_SQLSTATE_PREFIXES.some((prefix) => candidate.code === prefix || (candidate.code as string).startsWith(prefix))) {
            return true;
        }
        // Known non-fatal PostgreSQL SQLSTATE classes (e.g., 22xxx data, 23xxx integrity constraint, 42xxx syntax)
        if (/^[0-9A-Z]{5}$/.test(candidate.code)) {
            return false;
        }
    }
    if (typeof candidate.message === "string" && /Connection terminated unexpectedly|timeout expired/i.test(candidate.message)) {
        return true;
    }
    return candidate.cause ? isFatalDatabaseError(candidate.cause) : false;
}

export function reportFatalDatabaseError(error: unknown, context: string): boolean {
    if (!isFatalDatabaseError(error)) return false;
    reportFatalError(error, context);
    return true;
}
