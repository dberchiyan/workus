import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

import { backendEnv } from '../config/stack.ts';

const BACKEND_DIR = resolve(import.meta.dirname, '../../backend');

/**
 * Runs SQL against the run's database through the backend's Prisma CLI (the same path as the reset), for what the
 * API cannot arrange or show: resetting rate-limit budgets, moving a row in time, granting a plan. It returns no rows;
 * a check of what no answer shows raises an exception in a `DO` block, which fails the call.
 */
export const execSql = (sql: string): void => {
    execFileSync('npx', ['prisma', 'db', 'execute', '--stdin'], {
        cwd: BACKEND_DIR,
        env: { ...process.env, ...backendEnv() },
        input: sql,
        stdio: ['pipe', 'ignore', 'inherit'],
    });
};

/** Gives every limiter (sign-in, password change, sign-up) a fresh budget, so each file starts unthrottled. */
export const resetRateLimits = (): void => {
    execSql('DELETE FROM rate_limits;');
};

/**
 * Gives a company a plan without a subscription, as the seed does for its showcase companies — the product has no
 * screen for granting plans, so the row is set directly.
 */
export const grantPlan = (organisationId: string, plan: 'STARTER' | 'TEAM' | 'BUSINESS'): void => {
    execSql(`UPDATE organisations SET plan = '${plan}' WHERE id = '${organisationId}';`);
};

/**
 * Run by Node in the backend's folder, so it finds the backend's `pg` driver and connection settings the way the Prisma
 * CLI above does: one connection that answers each JSON line `{ sql, params }` on stdin with one line `{ rows }` or
 * `{ error }`, in order.
 */
const SESSION_SCRIPT = `
const { createInterface } = require('node:readline');
const pg = require('pg');
try { process.loadEnvFile('.env'); } catch {}
const answer = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
(async () => {
    const env = process.env;
    const client = new pg.Client({
        host: env.DATABASE_HOST, port: Number(env.DATABASE_PORT), database: env.DATABASE_NAME,
        user: env.DATABASE_USERNAME, password: env.DATABASE_PASSWORD,
    });
    await client.connect();
    answer({ rows: [] });
    for await (const line of createInterface({ input: process.stdin })) {
        const { sql, params } = JSON.parse(line);
        try {
            answer({ rows: (await client.query(sql, params)).rows });
        } catch (error) {
            answer({ error: String(error) });
        }
    }
    await client.end();
})().catch((error) => {
    answer({ error: String(error) });
    process.exit(1);
});
`;

export interface DbSession {
    /** Runs one statement on the session's own connection and answers its rows. */
    query: <T>(sql: string, params?: unknown[]) => Promise<T[]>;
    close: () => Promise<void>;
}

/**
 * A connection of its own that stays open between statements, for what one `execSql` call cannot arrange: holding a
 * lock while requests run into it, so a race between two requests plays out the same way on every run (E2E-22).
 * Statements are sent one at a time — the caller awaits each answer before the next.
 */
export const openDbSession = async (): Promise<DbSession> => {
    const child = spawn('node', ['-e', SESSION_SCRIPT], {
        cwd: BACKEND_DIR,
        env: { ...process.env, ...backendEnv() },
        stdio: ['pipe', 'pipe', 'inherit'],
    });
    const answers = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const nextAnswer = async (): Promise<unknown[]> => {
        const line = await answers.next();
        if (line.done === true) {
            throw new Error('The database session ended');
        }
        const answer = JSON.parse(line.value) as { rows?: unknown[]; error?: string };
        if (answer.error !== undefined) {
            throw new Error(answer.error);
        }
        return answer.rows ?? [];
    };
    await nextAnswer();
    return {
        query: async <T>(sql: string, params: unknown[] = []): Promise<T[]> => {
            child.stdin.write(`${JSON.stringify({ sql, params })}\n`);
            return (await nextAnswer()) as T[];
        },
        close: async (): Promise<void> => {
            const exited = once(child, 'exit');
            child.stdin.end();
            await exited;
        },
    };
};
