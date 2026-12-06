import { defineConfig, devices } from '@playwright/test';

import { API_URL, backendEnv, WEB_PORT, WEB_URL } from './config/stack.ts';

const isCI = Boolean(process.env.CI);
const skipsBuild = process.env.E2E_SKIP_BUILD === '1';
const SERVER_START_TIMEOUT_MS = 240_000;
const TEST_TIMEOUT_MS = 60_000;
const EXPECT_TIMEOUT_MS = 10_000;
const DEFAULT_LANDING_PORT = 4321;
const LANDING_PORT = Number(process.env.E2E_LANDING_PORT ?? DEFAULT_LANDING_PORT);
const LANDING_URL = `http://localhost:${LANDING_PORT}`;
const LANDING_TESTS = /tests\/landing\//;
const DESKTOP_WIDTH = 1440;
const DESKTOP_HEIGHT = 900;
const PHONE_WIDTH = 375;
const PHONE_HEIGHT = 812;

export default defineConfig({
    testDir: './tests',
    fullyParallel: false,
    workers: 1,
    forbidOnly: isCI,
    retries: isCI ? 1 : 0,
    timeout: TEST_TIMEOUT_MS,
    expect: { timeout: EXPECT_TIMEOUT_MS },
    reporter: isCI ? [['github'], ['html', { open: 'never' }]] : [['list'], ['html', { open: 'never' }]],
    use: {
        baseURL: WEB_URL,
        locale: 'en-US',
        timezoneId: 'UTC',
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
        video: 'retain-on-failure',
    },
    projects: [
        { name: 'desktop', use: { ...devices['Desktop Chrome'] }, testIgnore: LANDING_TESTS },
        { name: 'phone', use: { ...devices['Pixel 7'] }, grep: /@mobile/, testIgnore: LANDING_TESTS },
        {
            name: 'landing',
            testMatch: LANDING_TESTS,
            grepInvert: /@phone/,
            use: {
                ...devices['Desktop Chrome'],
                baseURL: LANDING_URL,
                viewport: { width: DESKTOP_WIDTH, height: DESKTOP_HEIGHT },
            },
        },
        {
            name: 'landing-phone',
            testMatch: LANDING_TESTS,
            use: {
                ...devices['Pixel 7'],
                baseURL: LANDING_URL,
                viewport: { width: PHONE_WIDTH, height: PHONE_HEIGHT },
            },
        },
    ],
    webServer: [
        {
            name: 'backend',
            cwd: '../backend',
            command: `${skipsBuild ? '' : 'npm run build && '}node ../e2e/setup/reset-database.ts && node dist/main.js`,
            url: `${API_URL}/health/ready`,
            env: backendEnv(),
            timeout: SERVER_START_TIMEOUT_MS,
            reuseExistingServer: false,
            stdout: 'ignore',
            stderr: 'pipe',
        },
        {
            name: 'frontend',
            cwd: '../frontend',
            command: `${skipsBuild ? '' : 'npm run build && '}npx vite preview --port ${WEB_PORT} --strictPort`,
            url: WEB_URL,
            env: { API_PROXY_TARGET: API_URL, VITE_API_BASE_URL: '' },
            timeout: SERVER_START_TIMEOUT_MS,
            reuseExistingServer: false,
            stdout: 'ignore',
            stderr: 'pipe',
        },
        {
            name: 'landing',
            cwd: '../landing',
            command: `${skipsBuild ? '' : 'npm run build && '}npx astro preview --port ${LANDING_PORT} --ignore-lock`,
            url: LANDING_URL,
            timeout: SERVER_START_TIMEOUT_MS,
            reuseExistingServer: false,
            stdout: 'ignore',
            stderr: 'pipe',
        },
    ],
});
