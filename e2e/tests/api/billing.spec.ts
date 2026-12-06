import { randomUUID } from 'node:crypto';

import { WEB_URL } from '../../config/stack.ts';
import { ACCOUNTS } from '../../support/accounts.ts';
import {
    addAdministrator,
    codeOf,
    COMPANY_DOMAIN,
    expect,
    fieldsOf,
    grantPlan,
    hireEmployee,
    markPastDue,
    messageOf,
    test,
} from '../../support/company-helpers.ts';
import { resetRateLimits } from '../../support/db.ts';
import { type HttpClient, type HttpResult } from '../../support/http.ts';
import { newPerson } from '../../support/people.ts';

interface Billing {
    plan: string;
    status: string;
    scheduledPlan: string | null;
    periodEndsAt: string | null;
    pastDueAt: string | null;
    graceEndsAt: string | null;
    hasBillingAccount: boolean;
    isGrantedPlan: boolean;
    isTestMode: boolean;
    plans: { plan: string; name: string; monthlyPrice: { amount: string; currency: string } }[];
}

interface MeBilling {
    organisation: {
        billing: { plan: string; features: string[]; maxEmployees: number | null; graceEndsAt: string | null };
    };
}

const BILLING = '/api/v1/billing';
const CHECKOUT = '/api/v1/billing/checkout-sessions';
const PLAN = '/api/v1/billing/plan';
const PORTAL = '/api/v1/billing/portal-sessions';
const SYNC = '/api/v1/billing/sync';
const WEBHOOK = '/api/v1/webhooks/stripe';
const BILLING_PAGE = `${WEB_URL}/settings/billing`;
const FAKE_PERIOD_DAYS = 30;
const DAY_MS = 86_400_000;
const STARTER_EMPLOYEE_LIMIT = 10;
const GRACE_PERIOD_DAYS = 7;
const INSIGHTS = `/api/v1/insights?year=${new Date().getUTCFullYear()}`;

const billingOf = async (client: HttpClient): Promise<Billing> => (await client.get<Billing>(BILLING)).body;

const planOf = async (client: HttpClient): Promise<MeBilling['organisation']['billing']> =>
    (await client.get<MeBilling>('/api/v1/auth/me')).body.organisation.billing;

const changePlan = async (client: HttpClient, plan: string): Promise<Billing> => {
    const result = await client.put<Billing>(PLAN, { plan });
    expect(result.status, `change to ${plan}`).toBe(200);
    return result.body;
};

/** Buys a paid plan the way the billing page does: the hosted checkout, then a re-read of the subscription. */
const subscribe = async (client: HttpClient, plan: 'TEAM' | 'BUSINESS'): Promise<Billing> => {
    const checkout = await client.post(CHECKOUT, { plan }, { idempotencyKey: true });
    expect(checkout.status).toBe(200);
    const synced = await client.post<Billing>(SYNC);
    expect(synced.status).toBe(200);
    return synced.body;
};

const expectUpgradeRequired = (result: HttpResult, plan: string, label: string): void => {
    expect(result.status, label).toBe(403);
    expect(codeOf(result), label).toBe('PLAN_UPGRADE_REQUIRED');
    expect(messageOf(result), label).toContain(plan);
};

test.describe('Billing', () => {
    test.beforeAll(() => {
        resetRateLimits();
    });

    test('the billing mode is public and the fake provider is not test mode', async ({ visitor }) => {
        const info = await visitor.get(`${BILLING}/info`);
        expect(info.status).toBe(200);
        expect(info.body).toEqual({ isTestMode: false });
    });

    test('a new company is on Starter with the plans on offer', async ({ newActiveCompany }) => {
        const company = await newActiveCompany();
        const billing = await billingOf(company.client);
        expect(billing).toMatchObject({
            plan: 'STARTER',
            status: 'NONE',
            scheduledPlan: null,
            periodEndsAt: null,
            pastDueAt: null,
            graceEndsAt: null,
            hasBillingAccount: false,
            isGrantedPlan: false,
            isTestMode: false,
        });
        expect(billing.plans).toEqual([
            expect.objectContaining({ plan: 'STARTER', monthlyPrice: { amount: '0.0000', currency: 'USD' } }),
            expect.objectContaining({ plan: 'TEAM', monthlyPrice: { amount: '29.0000', currency: 'USD' } }),
            expect.objectContaining({ plan: 'BUSINESS', monthlyPrice: { amount: '79.0000', currency: 'USD' } }),
        ]);
        expect(await planOf(company.client)).toEqual({
            plan: 'STARTER',
            features: [],
            maxEmployees: STARTER_EMPLOYEE_LIMIT,
            graceEndsAt: null,
        });
    });

    test('checkout buys Team: one session per key, the subscription applies on sync', async ({ newActiveCompany }) => {
        const company = await newActiveCompany();
        const { client } = company;

        await test.step('the request needs a key and a paid plan', async () => {
            const withoutKey = await client.post(CHECKOUT, { plan: 'TEAM' });
            expect(withoutKey.status).toBe(400);
            expect(codeOf(withoutKey)).toBe('INVALID_PARAMETER');
            for (const plan of ['STARTER', 'GOLD']) {
                const invalid = await client.post(CHECKOUT, { plan }, { idempotencyKey: true });
                expect(invalid.status, plan).toBe(400);
                expect(fieldsOf(invalid)).toEqual(['plan']);
            }
        });

        const key = randomUUID();
        const checkout = await client.post<{ url: string }>(CHECKOUT, { plan: 'TEAM' }, { idempotencyKey: key });
        expect(checkout.status).toBe(200);
        expect(checkout.body).toEqual({ url: `${BILLING_PAGE}?checkout=success` });
        const replay = await client.post(CHECKOUT, { plan: 'TEAM' }, { idempotencyKey: key });
        expect(replay.body).toEqual(checkout.body);
        const reused = await client.post(CHECKOUT, { plan: 'BUSINESS' }, { idempotencyKey: key });
        expect(reused.status).toBe(409);
        expect(codeOf(reused)).toBe('IDEMPOTENCY_KEY_REUSED');

        await test.step('until the subscription is read, the plan stays', async () => {
            expect(await billingOf(client)).toMatchObject({ plan: 'STARTER', status: 'NONE', hasBillingAccount: true });
        });

        const synced = await client.post<Billing>(SYNC);
        expect(synced.status).toBe(200);
        expect(synced.body).toMatchObject({
            plan: 'TEAM',
            status: 'ACTIVE',
            scheduledPlan: null,
            hasBillingAccount: true,
            isGrantedPlan: false,
        });
        const periodEndsAt = Date.parse(synced.body.periodEndsAt ?? '');
        expect(Math.abs(periodEndsAt - Date.now() - FAKE_PERIOD_DAYS * DAY_MS)).toBeLessThan(DAY_MS);
        expect(await planOf(company.client)).toMatchObject({
            plan: 'TEAM',
            features: ['reviews', 'structure'],
            maxEmployees: 50,
        });
        expect((await client.post<Billing>(SYNC)).body).toEqual(synced.body);

        await test.step('a subscribed company changes plans in the app, not through another checkout', async () => {
            const again = await client.post(CHECKOUT, { plan: 'BUSINESS' }, { idempotencyKey: true });
            expect(again.status).toBe(422);
            expect(codeOf(again)).toBe('BUSINESS_RULE_VIOLATION');
        });

        await test.step('the portal opens for a company with a billing account', async () => {
            const portal = await client.post<{ url: string }>(PORTAL);
            expect(portal.status).toBe(200);
            expect(portal.body).toEqual({ url: BILLING_PAGE });
        });
    });

    test('upgrades apply now, downgrades wait for the period end, keeping the plan drops the change', async ({
        newActiveCompany,
    }) => {
        const { client } = await newActiveCompany();
        const team = await subscribe(client, 'TEAM');

        const upgraded = await changePlan(client, 'BUSINESS');
        expect(upgraded).toMatchObject({ plan: 'BUSINESS', status: 'ACTIVE', scheduledPlan: null });
        expect(upgraded.periodEndsAt).toBe(team.periodEndsAt);
        expect((await planOf(client)).features).toEqual(['reviews', 'structure', 'insights', 'exports']);

        const downgrade = await changePlan(client, 'TEAM');
        expect(downgrade).toMatchObject({ plan: 'BUSINESS', scheduledPlan: 'TEAM' });
        expect((await planOf(client)).plan).toBe('BUSINESS');

        const kept = await changePlan(client, 'BUSINESS');
        expect(kept).toMatchObject({ plan: 'BUSINESS', scheduledPlan: null });

        const canceled = await changePlan(client, 'STARTER');
        expect(canceled).toMatchObject({ plan: 'BUSINESS', status: 'ACTIVE', scheduledPlan: 'STARTER' });
        expect((await client.get(INSIGHTS)).status).toBe(200);

        const resumed = await changePlan(client, 'BUSINESS');
        expect(resumed).toMatchObject({ plan: 'BUSINESS', scheduledPlan: null });
        expect(await changePlan(client, 'BUSINESS')).toEqual(resumed);

        const invalid = await client.put(PLAN, { plan: 'GOLD' });
        expect(invalid.status).toBe(400);
        expect(fieldsOf(invalid)).toEqual(['plan']);
    });

    test('a failed payment shows its grace period until the provider reports the subscription paid', async ({
        newActiveCompany,
    }) => {
        const company = await newActiveCompany();
        await subscribe(company.client, 'TEAM');
        markPastDue(company.id, 2);

        const pastDue = await billingOf(company.client);
        expect(pastDue).toMatchObject({ plan: 'TEAM', status: 'PAST_DUE' });
        const pastDueAt = Date.parse(pastDue.pastDueAt ?? '');
        expect(Date.parse(pastDue.graceEndsAt ?? '') - pastDueAt).toBe(GRACE_PERIOD_DAYS * DAY_MS);
        const me = await planOf(company.client);
        expect(me).toMatchObject({ plan: 'TEAM', graceEndsAt: pastDue.graceEndsAt });

        const synced = await company.client.post<Billing>(SYNC);
        expect(synced.body).toMatchObject({ plan: 'TEAM', status: 'ACTIVE', pastDueAt: null, graceEndsAt: null });
        expect((await planOf(company.client)).graceEndsAt).toBeNull();
    });

    test('without a subscription a paid plan needs checkout and there is no portal', async ({ newActiveCompany }) => {
        const { client } = await newActiveCompany();
        for (const plan of ['TEAM', 'BUSINESS']) {
            const refused = await client.put(PLAN, { plan });
            expect(refused.status, plan).toBe(422);
            expect(codeOf(refused)).toBe('BUSINESS_RULE_VIOLATION');
        }
        expect(await changePlan(client, 'STARTER')).toMatchObject({ plan: 'STARTER', status: 'NONE' });

        const portal = await client.post(PORTAL);
        expect(portal.status).toBe(422);
        expect(codeOf(portal)).toBe('BUSINESS_RULE_VIOLATION');

        const synced = await client.post<Billing>(SYNC);
        expect(synced.status).toBe(200);
        expect(synced.body).toMatchObject({ plan: 'STARTER', status: 'NONE', hasBillingAccount: false });
    });

    test('a granted plan is given up for Starter at once, or replaced by buying another', async ({
        newActiveCompany,
    }) => {
        const first = await newActiveCompany();
        grantPlan(first.id, 'TEAM');
        expect(await billingOf(first.client)).toMatchObject({ plan: 'TEAM', status: 'NONE', isGrantedPlan: true });
        expect((await planOf(first.client)).features).toEqual(['reviews', 'structure']);

        const samePlan = await first.client.post(CHECKOUT, { plan: 'TEAM' }, { idempotencyKey: true });
        expect(samePlan.status).toBe(422);
        expect((await first.client.put(PLAN, { plan: 'BUSINESS' })).status).toBe(422);

        const givenUp = await changePlan(first.client, 'STARTER');
        expect(givenUp).toMatchObject({ plan: 'STARTER', status: 'NONE', isGrantedPlan: false, scheduledPlan: null });
        expect((await planOf(first.client)).features).toEqual([]);

        const second = await newActiveCompany();
        grantPlan(second.id, 'TEAM');
        expect(await subscribe(second.client, 'BUSINESS')).toMatchObject({
            plan: 'BUSINESS',
            status: 'ACTIVE',
            isGrantedPlan: false,
        });
    });

    test('only owners manage billing', async ({ httpAs, visitor, platform, newActiveCompany }) => {
        const company = await newActiveCompany();
        const adminPerson = newPerson(COMPANY_DOMAIN);
        const admin = await addAdministrator(company.client, adminPerson);
        const employeePerson = newPerson(COMPANY_DOMAIN);
        const hired = await hireEmployee(company.client, employeePerson);
        const others = await Promise.all([
            httpAs({ email: adminPerson.email, password: admin.temporaryPassword }),
            httpAs({ email: employeePerson.email, password: hired.body.temporaryPassword ?? '' }),
            httpAs(ACCOUNTS.osdbAdmin),
        ]);
        for (const client of [...others, platform]) {
            const calls = [
                await client.get(BILLING),
                await client.put(PLAN, { plan: 'STARTER' }),
                await client.post(CHECKOUT, { plan: 'TEAM' }, { idempotencyKey: true }),
                await client.post(PORTAL),
                await client.post(SYNC),
            ];
            expect(calls.map((call) => call.status)).toEqual([403, 403, 403, 403, 403]);
            expect(calls.map(codeOf)).toEqual(Array.from({ length: calls.length }, () => 'FORBIDDEN'));
        }
        const anonymous = [
            await visitor.get(BILLING),
            await visitor.put(PLAN, { plan: 'STARTER' }),
            await visitor.post(CHECKOUT, { plan: 'TEAM' }, { idempotencyKey: true }),
            await visitor.post(PORTAL),
            await visitor.post(SYNC),
        ];
        expect(anonymous.map((call) => call.status)).toEqual([401, 401, 401, 401, 401]);
        expect(await billingOf(company.client)).toMatchObject({ plan: 'STARTER', hasBillingAccount: false });
    });
});

test.describe('Plan features and limits', () => {
    test.beforeAll(() => {
        resetRateLimits();
    });

    test('Starter locks reviews, structure changes, insights and exports; each plan opens its own', async ({
        httpAs,
        newActiveCompany,
    }) => {
        const { client } = await newActiveCompany();
        const employee = (await hireEmployee(client, newPerson(COMPANY_DOMAIN))).body;
        const structure = await client.get<{
            departments: { id: string; version: number; positions: { id: string }[] }[];
        }>('/api/v1/structure');
        expect(structure.status).toBe(200);
        const department = structure.body.departments[0];
        const positionId = department?.positions[0]?.id ?? '';
        const departmentId = department?.id ?? '';
        const reviews = `/api/v1/employees/${employee.id}/reviews`;
        const exports = [
            `/api/v1/employees/${employee.id}/activity/export`,
            `/api/v1/employees/${employee.id}/security-log/export`,
        ];
        const structureChanges = async (): Promise<[string, HttpResult][]> => [
            [
                'create department',
                await client.post(
                    '/api/v1/structure/departments',
                    { name: `Ops ${randomUUID()}` },
                    { idempotencyKey: true },
                ),
            ],
            [
                'rename department',
                await client.put(`/api/v1/structure/departments/${departmentId}`, { name: 'Renamed', version: 0 }),
            ],
            ['remove department', await client.delete(`/api/v1/structure/departments/${departmentId}`)],
            [
                'create position',
                await client.post(
                    `/api/v1/structure/departments/${departmentId}/positions`,
                    { title: 'Analyst' },
                    { idempotencyKey: true },
                ),
            ],
            ['rename position', await client.put(`/api/v1/structure/positions/${positionId}`, { title: 'Renamed' })],
            ['remove position', await client.delete(`/api/v1/structure/positions/${positionId}`)],
        ];

        await test.step('on Starter', async () => {
            expectUpgradeRequired(await client.get(reviews), 'Team', 'reviews');
            expectUpgradeRequired(
                await client.post(reviews, { title: 'Review' }, { idempotencyKey: true }),
                'Team',
                'create review',
            );
            for (const [label, result] of await structureChanges()) {
                expectUpgradeRequired(result, 'Team', label);
            }
            expectUpgradeRequired(await client.get(INSIGHTS), 'Business', 'insights');
            for (const path of exports) {
                expectUpgradeRequired(await client.get(path), 'Business', path);
            }
            expect((await client.get<typeof structure.body>('/api/v1/structure')).body).toEqual(structure.body);
            expect((await client.get(`/api/v1/employees/${employee.id}/activity`)).status).toBe(200);
        });

        await test.step('a foreign id still answers 404 before the plan is checked', async () => {
            const osdb = await (
                await httpAs(ACCOUNTS.osdbOwner)
            ).get<{ content: { id: string }[] }>('/api/v1/employees');
            const foreign = await client.get(`/api/v1/employees/${osdb.body.content[0]?.id ?? ''}/reviews`);
            expect(foreign.status).toBe(404);
        });

        await test.step('Team opens reviews and structure, not insights or exports', async () => {
            await subscribe(client, 'TEAM');
            expect((await client.get(reviews)).status).toBe(200);
            const created = await client.post(
                '/api/v1/structure/departments',
                { name: `Ops ${randomUUID().slice(0, 8)}` },
                { idempotencyKey: true },
            );
            expect(created.status).toBe(200);
            expectUpgradeRequired(await client.get(INSIGHTS), 'Business', 'insights on Team');
            expectUpgradeRequired(await client.get(exports[0] ?? ''), 'Business', 'export on Team');
        });

        await test.step('Business opens insights and exports', async () => {
            await changePlan(client, 'BUSINESS');
            expect((await client.get(INSIGHTS)).status).toBe(200);
            for (const path of exports) {
                const result = await client.get(path);
                expect(result.status, path).toBe(200);
                expect(result.headers['content-type'], path).toContain('text/csv');
            }
        });
    });

    test('Starter refuses the eleventh active employee until the company upgrades', async ({ newActiveCompany }) => {
        const { client } = await newActiveCompany();
        for (let hired = 0; hired < STARTER_EMPLOYEE_LIMIT; hired += 1) {
            expect((await hireEmployee(client, newPerson(COMPANY_DOMAIN))).status).toBe(200);
        }
        const eleventh = newPerson(COMPANY_DOMAIN);
        const refused = await hireEmployee(client, eleventh);
        expect(refused.status).toBe(403);
        expect(codeOf(refused)).toBe('PLAN_LIMIT_REACHED');
        expect(messageOf(refused)).toContain('Starter');
        const listed = await client.get<{ totalElements: number }>('/api/v1/employees?size=50');
        expect(listed.body.totalElements).toBe(STARTER_EMPLOYEE_LIMIT);

        await subscribe(client, 'TEAM');
        const allowed = await hireEmployee(client, eleventh);
        expect(allowed.status).toBe(200);
        expect((await client.get<{ totalElements: number }>('/api/v1/employees')).body.totalElements).toBe(
            STARTER_EMPLOYEE_LIMIT + 1,
        );
    });
});

test.describe('Billing webhooks', () => {
    test('a delivery without a valid signature is refused', async ({ visitor }) => {
        const event = { id: `evt_${randomUUID()}`, type: 'customer.subscription.updated', data: { object: {} } };
        const unsigned = await visitor.post(WEBHOOK, event);
        expect(unsigned.status).toBe(401);
        expect(codeOf(unsigned)).toBe('UNAUTHORIZED');

        const forged = await visitor.post(WEBHOOK, event, {
            headers: { 'Stripe-Signature': `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}` },
        });
        expect(forged.status).toBe(401);
        expect(codeOf(forged)).toBe('UNAUTHORIZED');

        const notJson = await visitor.post(WEBHOOK, 'hello', { headers: { 'Content-Type': 'text/plain' } });
        expect(notJson.status).toBe(415);
        expect(codeOf(notJson)).toBe('UNSUPPORTED_MEDIA_TYPE');
    });
});
