import { type APIRequest } from '@playwright/test';

import { ACCOUNTS } from './accounts.ts';
import { todayIso } from './dates.ts';
import { execSql, resetRateLimits } from './db.ts';
import { test as base } from './fixtures.ts';
import { HttpClient, type HttpResult } from './http.ts';
import { newCompanyName, newPerson, type Person, STRONG_PASSWORD } from './people.ts';

const STARTING_SALARY = '4200';

export const COMPANY_DOMAIN = 'northwind.test';

export interface ErrorBody {
    status: number;
    error: string;
    message: string;
    details?: { field: string; message: string }[];
    traceId: string;
}

export interface OrganisationBody {
    id: string;
    name: string;
    version: number;
}

export interface RegisteredCompany {
    id: string;
    name: string;
    owner: Person;
    password: string;
    /** The owner's session opened by the registration itself. */
    client: HttpClient;
}

export interface HiredEmployee {
    id: string;
    firstName: string;
    lastName: string;
    temporaryPassword: string | null;
}

export interface AdministratorBody {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    role: 'OWNER' | 'ADMIN';
    version: number;
}

/** The registration body the sign-up page sends. */
export const registrationOf = (
    companyName: string,
    owner: Person,
    password: string = STRONG_PASSWORD,
): Record<string, string> => ({
    organisationName: companyName,
    firstName: owner.firstName,
    lastName: owner.lastName,
    email: owner.email,
    password,
});

/** The fields a 400 names, so a test asserts the field rather than the wording. */
export const fieldsOf = (result: HttpResult): string[] =>
    ((result.body as ErrorBody).details ?? []).map((detail) => detail.field);

export const codeOf = (result: HttpResult): string => (result.body as ErrorBody).error;

export const messageOf = (result: HttpResult): string => (result.body as ErrorBody).message;

/**
 * Registers a new company (it waits for approval) with a fresh sign-up budget, since sign-up is limited to three an
 * hour per network; the returned client holds the owner's session from the registration.
 */
export const registerCompany = async (request: APIRequest): Promise<RegisteredCompany> => {
    resetRateLimits();
    const client = await HttpClient.anonymous(request);
    const name = newCompanyName();
    const owner = newPerson(COMPANY_DOMAIN);
    const result = await client.post<OrganisationBody>('/api/v1/registrations', registrationOf(name, owner));
    if (result.status !== 200) {
        throw new Error(`registration answered ${result.status}: ${JSON.stringify(result.body)}`);
    }
    return { id: result.body.id, name, owner, password: STRONG_PASSWORD, client };
};

/** Approves a company as a platform admin; fails the setup when refused. */
export const approveCompany = async (platform: HttpClient, organisationId: string): Promise<void> => {
    const result = await platform.post(`/api/v1/platform/organisations/${organisationId}/approval`);
    if (result.status !== 200) {
        throw new Error(`approval answered ${result.status}: ${JSON.stringify(result.body)}`);
    }
};

/** Hires a person starting today on the company's first position. */
export const hireEmployee = async (owner: HttpClient, person: Person): Promise<HttpResult<HiredEmployee>> => {
    const positions = await owner.get<{ content: { id: string }[] }>('/api/v1/positions');
    const position = positions.body.content[0];
    if (!position) {
        throw new Error(`the company has no positions: ${JSON.stringify(positions.body)}`);
    }
    return owner.post<HiredEmployee>(
        '/api/v1/employees',
        {
            firstName: person.firstName,
            lastName: person.lastName,
            email: person.email,
            positionId: position.id,
            startsAt: todayIso(),
            startingSalary: STARTING_SALARY,
            responsibleUserIds: [],
        },
        { idempotencyKey: true },
    );
};

/** Adds an admin as the company's owner; fails the setup when refused. */
export const addAdministrator = async (
    owner: HttpClient,
    person: Person,
): Promise<AdministratorBody & { temporaryPassword: string }> => {
    const result = await owner.post<AdministratorBody & { temporaryPassword: string }>(
        '/api/v1/organisation/administrators',
        { firstName: person.firstName, lastName: person.lastName, email: person.email },
        { idempotencyKey: true },
    );
    if (result.status !== 200) {
        throw new Error(`adding an admin answered ${result.status}: ${JSON.stringify(result.body)}`);
    }
    return result.body;
};

/** Moves a subscribed company into a failed payment that started `daysAgo` days ago, which only the provider causes. */
export const markPastDue = (organisationId: string, daysAgo: number): void => {
    execSql(
        `UPDATE organisations SET subscription_status = 'PAST_DUE', past_due_at = now() - interval '${daysAgo} days' ` +
            `WHERE id = '${organisationId}';`,
    );
};

interface CompanyFixtures {
    /** A platform admin's client. */
    platform: HttpClient;
    /** Registers a new company waiting for approval; its owner's client is disposed after the test. */
    newCompany: () => Promise<RegisteredCompany>;
    /** Registers and approves a new company. */
    newActiveCompany: () => Promise<RegisteredCompany>;
}

/** The project's `test` plus fresh companies, so every test owns the company it changes. */
export const test = base.extend<CompanyFixtures>({
    platform: async ({ httpAs }, use) => {
        await use(await httpAs(ACCOUNTS.platformAdmin));
    },
    newCompany: async ({ playwright }, use) => {
        const owners: HttpClient[] = [];
        await use(async () => {
            const company = await registerCompany(playwright.request);
            owners.push(company.client);
            return company;
        });
        await Promise.all(owners.map(async (client) => client.dispose()));
    },
    newActiveCompany: async ({ newCompany, platform }, use) => {
        await use(async () => {
            const company = await newCompany();
            await approveCompany(platform, company.id);
            return company;
        });
    },
});

export { grantPlan } from './db.ts';
export { expect } from './fixtures.ts';
