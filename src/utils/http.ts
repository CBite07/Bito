import axios, { type AxiosRequestConfig } from "axios";

export async function postFormWithRetry<T>(
    url: string,
    form: URLSearchParams,
    options: {
        timeoutMs?: number;
        retries?: number;
        request?: (url: string, body: string, config: AxiosRequestConfig) => Promise<T>;
    } = {},
): Promise<T> {
    const timeout = options.timeoutMs ?? 7_000;
    const retries = options.retries ?? 2;
    const config: AxiosRequestConfig = {
        headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
        timeout,
    };
    const request = options.request ?? (async (requestUrl: string, body: string, requestConfig: AxiosRequestConfig) => {
        const response = await axios.post<T>(requestUrl, body, requestConfig);
        return response.data;
    });

    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
        try {
            return await request(url, form.toString(), config);
        } catch (error) {
            lastError = error;
            const status = axios.isAxiosError(error) ? error.response?.status : undefined;
            const retryable = status === undefined || status === 408 || status === 425 || status === 429 || status >= 500;
            if (attempt >= retries || !retryable) throw error;
            await new Promise<void>((resolve) => setTimeout(resolve, 300 * (2 ** attempt)));
        }
    }
    throw lastError;
}
