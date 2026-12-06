import { type APIRequest, expect, type Page } from '@playwright/test';

import { AppShell } from '../pages/app-shell.ts';
import { SignInPage } from '../pages/sign-in-page.ts';
import { type Account, ACCOUNTS } from './accounts.ts';
import { ApiSession } from './api.ts';
import { nextWeekday, todayIso } from './dates.ts';
import { type HttpClient, type HttpResult } from './http.ts';
import { newCompanyName, newPerson, type Person, STRONG_PASSWORD } from './people.ts';

const OK = 200;
const WORKING_DAYS_PER_REQUEST = 3;

export interface Hire {
    id: string;
    person: Person;
    account: Account;
}

export interface Period {
    startsAt: string;
    endsAt: string;
}

export interface NewCompany {
    name: string;
    owner: Account;
}

interface Created {
    id: string;
}

/** Fails the arrangement with the answer's body, so a broken setup never looks like a broken flow. */
const created = (result: HttpResult, what: string): Created => {
    if (result.status !== OK) {
        throw new Error(`${what} answered ${result.status}: ${JSON.stringify(result.body)}`);
    }
    return result.body as Created;
};

/** Hires a fresh person into the admin's company (OSDB) with the admin as their responsible person. */
export const hireReportingTo = async (admin: ApiSession): Promise<Hire> => {
    const person = newPerson('osdb.io');
    const { id: adminId } = await admin.me();
    const hired = await admin.hire(person, [adminId]);
    return {
        id: hired.id,
        person,
        account: { name: person.fullName, email: person.email, password: hired.temporaryPassword },
    };
};

/**
 * Three working days from the next weekday on — three, so a company holiday on one of them still leaves the request
 * at least one working day.
 */
export const upcomingPeriod = (): Period => {
    const startsAt = nextWeekday(todayIso());
    let endsAt = startsAt;
    for (let day = 1; day < WORKING_DAYS_PER_REQUEST; day += 1) {
        endsAt = nextWeekday(endsAt);
    }
    return { startsAt, endsAt };
};

/** The employee asks for vacation over the period; returns the request id. */
export const requestVacation = async (employee: HttpClient, period: Period, note: string): Promise<string> => {
    const result = await employee.post(
        '/api/v1/time-off/requests',
        { type: 'VACATION', ...period, note },
        { idempotencyKey: true },
    );
    return created(result, 'time-off request').id;
};

/** A responsible admin approves the request. */
export const approveRequest = async (admin: HttpClient, requestId: string): Promise<void> => {
    created(
        await admin.post(`/api/v1/time-off-requests/${requestId}/approval`, undefined, { idempotencyKey: true }),
        'approval',
    );
};

/** Adds a scheduled review with the given responsible person; returns the review id. */
export const scheduleReview = async (
    admin: HttpClient,
    employeeId: string,
    review: { title: string; reviewedAt: string; responsibleUserId: string },
): Promise<string> => {
    const result = await admin.post(
        `/api/v1/employees/${employeeId}/reviews`,
        {
            title: review.title,
            reviewedAt: review.reviewedAt,
            status: 'SCHEDULED',
            responsibleUserIds: [review.responsibleUserId],
        },
        { idempotencyKey: true },
    );
    return created(result, 'review').id;
};

/** Signs a new company up and has a platform admin approve it; the owner's account is ready to sign in. */
export const createApprovedCompany = async (request: APIRequest): Promise<NewCompany> => {
    const name = newCompanyName();
    const owner = newPerson('northwind.test');
    const registration = await ApiSession.register(request, { companyName: name, owner, password: STRONG_PASSWORD });
    await registration.dispose();
    const platform = await ApiSession.signIn(request, ACCOUNTS.platformAdmin);
    await platform.approveCompany(name);
    await platform.dispose();
    return { name, owner: { name: owner.fullName, email: owner.email, password: STRONG_PASSWORD } };
};

/** Ends the flow the way a person does — through the account menu — and checks the sign-in page is back. */
export const signOut = async (page: Page): Promise<void> => {
    await new AppShell(page).signOut();
    await expect(new SignInPage(page).heading).toBeVisible();
};

/** A day as the app writes it in English (`Dec 20, 2026`); days are UTC across the product. */
export const formatDay = (day: string): string =>
    new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(
        new Date(`${day}T00:00:00Z`),
    );
