import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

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
