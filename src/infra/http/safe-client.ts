import { getLogger, type Logger } from "../logger";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export class AdapterKilledError extends Error {
    constructor(message = "외부 어댑터가 Kill Switch에 의해 차단되었습니다.") {
        super(message);
        this.name = "AdapterKilledError";
    }
}

export class CircuitBreakerOpenError extends Error {
    public readonly nextAttemptAt: number;

    constructor(nextAttemptAt: number) {
        super(`서킷 브레이커가 열려 있어 요청을 차단했습니다. (재시도 가능 시각: ${new Date(nextAttemptAt).toISOString()})`);
        this.name = "CircuitBreakerOpenError";
        this.nextAttemptAt = nextAttemptAt;
    }
}

export class HttpStatusError extends Error {
    public readonly status: number;
    public readonly retryable: boolean;

    constructor(status: number, message?: string) {
        super(message ?? `HTTP 요청 실패 (status=${status})`);
        this.name = "HttpStatusError";
        this.status = status;
        this.retryable = status === 408 || status === 425 || status === 429 || status >= 500;
    }
}

export type SafeHttpClientOptions = {
    /** 연락처(URL 또는 이메일)가 포함된 명확한 식별 User-Agent */
    userAgent: string;
    /** 요청 간 최소 간격 (ms). 기본 1000ms */
    minIntervalMs?: number;
    /** 요청 타임아웃 (ms). P0 상한 8000ms 강제. 기본 6000ms */
    timeoutMs?: number;
    /** 최대 재시도 횟수. P0 상한 2회 권장(최대 3회 허용). 기본 2회 */
    maxRetries?: number;
    /** 지수 백오프 기본 지연 (ms). 기본 400ms */
    baseBackoffMs?: number;
    /** 지터 비율 (0~1). 기본 0.3 */
    jitterRatio?: number;
    /** 연속 실패 시 서킷 브레이커 차단 임계값. 기본 3회 */
    failureThreshold?: number;
    /** 서킷 브레이커 차단 유지 시간 (ms). 기본 60_000ms */
    circuitCooldownMs?: number;
    /** 어댑터 Kill Switch 확인 함수. true면 요청 즉시 차단 */
    killSwitch?: () => boolean;
    fetchFn?: FetchLike;
    sleepFn?: (ms: number) => Promise<void>;
    nowFn?: () => number;
    randomFn?: () => number;
    logger?: Logger;
};

export type SafeRequestOptions = {
    method?: "GET" | "POST" | "HEAD";
    headers?: Record<string, string>;
    body?: string | URLSearchParams;
    etag?: string;
    lastModified?: string;
    timeoutMs?: number;
};

export type SafeHttpResponse<T> = {
    status: number;
    notModified: boolean;
    body: T | null;
    etag?: string;
    lastModified?: string;
    headers: Headers;
};

const MAX_ALLOWED_TIMEOUT_MS = 8_000;
const MIN_ALLOWED_TIMEOUT_MS = 500;
const MAX_ALLOWED_RETRIES = 3;
const CONTACT_HINT_PATTERN = /(https?:\/\/|mailto:|contact|@)/i;

function defaultSleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        timer.unref?.();
    });
}

function isRetryableError(error: unknown): boolean {
    if (error instanceof AdapterKilledError || error instanceof CircuitBreakerOpenError) {
        return false;
    }
    if (error instanceof HttpStatusError) {
        return error.retryable;
    }
    return true;
}

export class SafeHttpClient {
    private readonly userAgent: string;
    private readonly minIntervalMs: number;
    private readonly timeoutMs: number;
    private readonly maxRetries: number;
    private readonly baseBackoffMs: number;
    private readonly jitterRatio: number;
    private readonly failureThreshold: number;
    private readonly circuitCooldownMs: number;
    private readonly killSwitch: () => boolean;
    private readonly fetchFn: FetchLike;
    private readonly sleepFn: (ms: number) => Promise<void>;
    private readonly nowFn: () => number;
    private readonly randomFn: () => number;
    private readonly logger: Logger;

    // P0: Strict concurrency = 1 serial queue
    private queueTail: Promise<void> = Promise.resolve();
    private lastRequestStartedAt = 0;

    // P0: Circuit Breaker state
    private circuitState: CircuitState = "CLOSED";
    private consecutiveFailures = 0;
    private circuitOpenedAt = 0;

    constructor(options: SafeHttpClientOptions) {
        const trimmedUa = options.userAgent?.trim() ?? "";
        if (!trimmedUa || !/^[\x20-\x7E]+$/.test(trimmedUa) || !CONTACT_HINT_PATTERN.test(trimmedUa)) {
            throw new Error("P0 정책 위반: User-Agent는 ASCII 문자와 봇 식별 정보·연락처(URL 또는 이메일)를 포함해야 합니다.");
        }

        const timeoutMs = options.timeoutMs ?? 6_000;
        if (!Number.isFinite(timeoutMs) || timeoutMs < MIN_ALLOWED_TIMEOUT_MS || timeoutMs > MAX_ALLOWED_TIMEOUT_MS) {
            throw new Error(`P0 정책 위반: timeoutMs는 ${MIN_ALLOWED_TIMEOUT_MS}~${MAX_ALLOWED_TIMEOUT_MS}ms 범위여야 합니다.`);
        }

        const maxRetries = options.maxRetries ?? 2;
        if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > MAX_ALLOWED_RETRIES) {
            throw new Error(`P0 정책 위반: maxRetries는 0~${MAX_ALLOWED_RETRIES} 범위여야 합니다.`);
        }

        this.userAgent = trimmedUa;
        this.minIntervalMs = Math.max(0, options.minIntervalMs ?? 1_000);
        this.timeoutMs = timeoutMs;
        this.maxRetries = maxRetries;
        this.baseBackoffMs = Math.max(50, options.baseBackoffMs ?? 400);
        this.jitterRatio = Math.min(1, Math.max(0, options.jitterRatio ?? 0.3));
        this.failureThreshold = Math.max(1, options.failureThreshold ?? 3);
        this.circuitCooldownMs = Math.max(1_000, options.circuitCooldownMs ?? 60_000);
        this.killSwitch = options.killSwitch ?? (() => false);
        this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
        this.sleepFn = options.sleepFn ?? defaultSleep;
        this.nowFn = options.nowFn ?? (() => Date.now());
        this.randomFn = options.randomFn ?? (() => Math.random());
        this.logger = options.logger ?? getLogger("infra:http");
    }

    getCircuitState(): CircuitState {
        if (this.circuitState === "OPEN" && this.nowFn() - this.circuitOpenedAt >= this.circuitCooldownMs) {
            return "HALF_OPEN";
        }
        return this.circuitState;
    }

    async getText(url: string, options: Omit<SafeRequestOptions, "method" | "body"> = {}): Promise<SafeHttpResponse<string>> {
        return this.request<string>(url, { ...options, method: "GET" }, (response) => response.text());
    }

    async getJson<T>(url: string, options: Omit<SafeRequestOptions, "method" | "body"> = {}): Promise<SafeHttpResponse<T>> {
        return this.request<T>(url, { ...options, method: "GET" }, async (response) => (await response.json()) as T);
    }

    async postFormJson<T>(
        url: string,
        form: URLSearchParams,
        options: Omit<SafeRequestOptions, "method" | "body"> = {},
    ): Promise<SafeHttpResponse<T>> {
        return this.request<T>(
            url,
            {
                ...options,
                method: "POST",
                headers: {
                    "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                    ...options.headers,
                },
                body: form,
            },
            async (response) => (await response.json()) as T,
        );
    }

    private enqueue<T>(task: () => Promise<T>): Promise<T> {
        const result = this.queueTail.then(task, task);
        this.queueTail = result.then(() => undefined, () => undefined);
        return result;
    }

    private ensureAllowedBeforeAttempt(): void {
        if (this.killSwitch()) {
            throw new AdapterKilledError();
        }
        const now = this.nowFn();
        if (this.circuitState === "OPEN") {
            const elapsed = now - this.circuitOpenedAt;
            if (elapsed < this.circuitCooldownMs) {
                throw new CircuitBreakerOpenError(this.circuitOpenedAt + this.circuitCooldownMs);
            }
            this.circuitState = "HALF_OPEN";
            this.logger.info("서킷 브레이커 HALF_OPEN 전환(단일 프로브 시도)");
        }
    }

    private recordSuccess(): void {
        if (this.circuitState !== "CLOSED") {
            this.logger.info("서킷 브레이커 CLOSED 복구");
        }
        this.circuitState = "CLOSED";
        this.consecutiveFailures = 0;
    }

    private recordFailure(): void {
        this.consecutiveFailures += 1;
        if (this.circuitState === "HALF_OPEN" || this.consecutiveFailures >= this.failureThreshold) {
            this.circuitState = "OPEN";
            this.circuitOpenedAt = this.nowFn();
            this.logger.warn("서킷 브레이커 OPEN 차단 시작", {
                consecutiveFailures: this.consecutiveFailures,
                cooldownMs: this.circuitCooldownMs,
            });
        }
    }

    private computeBackoffMs(attempt: number): number {
        const expDelay = this.baseBackoffMs * (2 ** attempt);
        const jitter = Math.floor(expDelay * this.jitterRatio * this.randomFn());
        return expDelay + jitter;
    }

    private async waitForMinInterval(): Promise<void> {
        if (this.minIntervalMs <= 0 || this.lastRequestStartedAt === 0) return;
        const elapsed = this.nowFn() - this.lastRequestStartedAt;
        const waitMs = this.minIntervalMs - elapsed;
        if (waitMs > 0) {
            await this.sleepFn(waitMs);
        }
    }

    private async request<T>(
        url: string,
        options: SafeRequestOptions,
        parseBody: (response: Response) => Promise<T>,
    ): Promise<SafeHttpResponse<T>> {
        // Fast-fail before entering queue if kill switch or open circuit is active
        this.ensureAllowedBeforeAttempt();

        return this.enqueue(async () => {
            this.ensureAllowedBeforeAttempt();

            const effectiveTimeout = Math.min(
                MAX_ALLOWED_TIMEOUT_MS,
                Math.max(MIN_ALLOWED_TIMEOUT_MS, options.timeoutMs ?? this.timeoutMs),
            );
            const headers = new Headers(options.headers);
            headers.set("User-Agent", this.userAgent);
            if (options.etag) headers.set("If-None-Match", options.etag);
            if (options.lastModified) headers.set("If-Modified-Since", options.lastModified);

            let lastError: unknown;

            for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
                if (this.killSwitch()) {
                    throw new AdapterKilledError();
                }

                await this.waitForMinInterval();
                this.lastRequestStartedAt = this.nowFn();

                const controller = new AbortController();
                const timeoutHandle = setTimeout(() => controller.abort(new Error(`HTTP timeout after ${effectiveTimeout}ms`)), effectiveTimeout);
                timeoutHandle.unref?.();

                try {
                    const response = await this.fetchFn(url, {
                        method: options.method ?? "GET",
                        headers,
                        body: options.body instanceof URLSearchParams ? options.body.toString() : options.body,
                        signal: controller.signal,
                    });

                    const etag = response.headers.get("etag") ?? undefined;
                    const lastModified = response.headers.get("last-modified") ?? undefined;

                    if (response.status === 304) {
                        this.recordSuccess();
                        return {
                            status: 304,
                            notModified: true,
                            body: null,
                            etag,
                            lastModified,
                            headers: response.headers,
                        };
                    }

                    if (!response.ok) {
                        throw new HttpStatusError(response.status);
                    }

                    const body = await parseBody(response);
                    this.recordSuccess();
                    return {
                        status: response.status,
                        notModified: false,
                        body,
                        etag,
                        lastModified,
                        headers: response.headers,
                    };
                } catch (error) {
                    lastError = error;
                    const retryable = isRetryableError(error);
                    if (!retryable || attempt >= this.maxRetries) {
                        this.recordFailure();
                        throw error;
                    }
                    const delayMs = this.computeBackoffMs(attempt);
                    this.logger.warn("외부 HTTP 요청 재시도 대기", {
                        attempt: attempt + 1,
                        maxRetries: this.maxRetries,
                        delayMs,
                    });
                    await this.sleepFn(delayMs);
                } finally {
                    clearTimeout(timeoutHandle);
                }
            }

            this.recordFailure();
            throw lastError;
        });
    }
}
