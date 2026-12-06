import { randomUUID } from 'node:crypto';

import { type APIRequest, type APIRequestContext, type APIResponse } from '@playwright/test';

import { WEB_URL } from '../config/stack.ts';
import { type Account } from './accounts.ts';

const XSRF_COOKIE = 'XSRF-TOKEN';

export interface SendOptions {
    /** Sends a fresh `Idempotency-Key` (or the given one); every side-effecting POST needs it. */
    idempotencyKey?: string | true;
    /** Leaves the CSRF header out, to prove the server refuses the request. */
    withoutCsrf?: boolean;
    headers?: Record<string, string>;
}

/** A status and a parsed body, so a test can assert on both without throwing on 4xx. */
export interface HttpResult<T = unknown> {
    status: number;
    body: T;
    headers: Record<string, string>;
}

const toResult = async <T>(response: APIResponse): Promise<HttpResult<T>> => {
    const text = await response.text();
    let body: unknown = text;
    if (text && (response.headers()['content-type'] ?? '').includes('json')) {
        body = JSON.parse(text);
    }
    return { status: response.status(), body: body as T, headers: response.headers() };
};

/**
 * A raw HTTP client for API tests: every method answers `{ status, body }` instead of throwing, so policies,
 * validation and conflicts can be asserted. It goes through the web origin like the browser, so cookies, the CSRF
 * double-submit and `Idempotency-Key` rules apply exactly as in production.
 */
export class HttpClient {
    private constructor(private readonly context: APIRequestContext) {}

    /** A client with no session (a visitor). */
    static async anonymous(request: APIRequest): Promise<HttpClient> {
        return new HttpClient(await request.newContext({ baseURL: WEB_URL }));
    }

    /** A client signed in as the account; fails the test setup when the sign-in is refused. */
    static async signedIn(request: APIRequest, account: Pick<Account, 'email' | 'password'>): Promise<HttpClient> {
        const client = await HttpClient.anonymous(request);
        const result = await client.post('/api/v1/auth/login', { email: account.email, password: account.password });
        if (result.status !== 200) {
            throw new Error(`sign-in of ${account.email} answered ${result.status}: ${JSON.stringify(result.body)}`);
        }
        return client;
    }

    async get<T = unknown>(path: string, options: SendOptions = {}): Promise<HttpResult<T>> {
        return toResult<T>(await this.context.get(path, { headers: options.headers ?? {} }));
    }

    async post<T = unknown>(path: string, data?: unknown, options: SendOptions = {}): Promise<HttpResult<T>> {
        return toResult<T>(await this.context.post(path, { data, headers: await this.headersFor(options) }));
    }

    async put<T = unknown>(path: string, data?: unknown, options: SendOptions = {}): Promise<HttpResult<T>> {
        return toResult<T>(await this.context.put(path, { data, headers: await this.headersFor(options) }));
    }

    async delete<T = unknown>(path: string, data?: unknown, options: SendOptions = {}): Promise<HttpResult<T>> {
        return toResult<T>(await this.context.delete(path, { data, headers: await this.headersFor(options) }));
    }

    async dispose(): Promise<void> {
        await this.context.dispose();
    }

    private async headersFor(options: SendOptions): Promise<Record<string, string>> {
        const headers: Record<string, string> = { ...(options.headers ?? {}) };
        if (!options.withoutCsrf) {
            const { cookies } = await this.context.storageState();
            const token = cookies.find((cookie) => cookie.name === XSRF_COOKIE)?.value;
            if (token) {
                headers['X-XSRF-TOKEN'] = token;
            }
        }
        if (options.idempotencyKey) {
            headers['Idempotency-Key'] = options.idempotencyKey === true ? randomUUID() : options.idempotencyKey;
        }
        return headers;
    }
}
