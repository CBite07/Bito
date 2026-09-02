export class PermanentConfigError extends Error {
    public readonly exitCode = 78;
    constructor(message: string) {
        super(message);
        this.name = "PermanentConfigError";
    }
}

export function formatError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
