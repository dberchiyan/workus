import { randomInt } from 'node:crypto';

import { type APIRequest } from '@playwright/test';

import { type Account } from './accounts.ts';
import { ApiSession } from './api.ts';
import { addDays, todayIso } from './dates.ts';
import { type HttpClient, type HttpResult } from './http.ts';
import { newCompanyName, STRONG_PASSWORD } from './people.ts';

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const TAG_LENGTH = 6;
const MONEY_SCALE = 10_000n;
const CENTS_SCALE = 100n;
const PERCENT_TENTHS = 1000n;
const SATURDAY = 6;
const SUNDAY = 0;
const MONDAY = 1;
const DAYS_PER_WEEK = 7;

export interface Money {
    amount: string;
    currency: string;
}

export interface Person {
    id: string;
    firstName: string;
    lastName: string;
}

export interface Review {
    id: string;
    kind: 'STARTING' | 'REGULAR';
    title: string;
    reviewedAt: string;
    status: 'COMPLETED' | 'SCHEDULED' | 'CANCELED';
    salary: Money | null;
    responsibles: Person[];
    feedback: Record<'hr' | 'teamLead' | 'team' | 'client', unknown>;
    createdAt: string;
    version: number;
}

export interface EmployeeReviews {
    salary: {
        current: Money | null;
        previous: Money | null;
        changePercent: string | null;
        history: { reviewedAt: string; salary: Money }[];
    };
    content: Review[];
}

export interface ErrorBody {
    status: number;
    error: string;
    details?: { field: string; message: string }[];
}

export interface AuditValue {
    kind: string;
    [key: string]: unknown;
}

export interface ActivityEvent {
    action: string;
    actor: Person | null;
    target: { type: string; id: string; label: string };
    changes: { field: string; from: AuditValue | null; to: AuditValue | null }[];
}

export interface Hired {
    id: string;
    userId: string;
    firstName: string;
    lastName: string;
    email: string;
    temporaryPassword: string;
}

export interface HireOptions {
    firstName?: string;
    startsAt?: string;
    startingSalary?: string;
    responsibleUserIds?: string[];
    bornAt?: string;
    positionId?: string;
}

export interface ReviewInput {
    title?: string;
    reviewedAt?: string;
    status?: Review['status'];
    salary?: string;
    responsibleUserIds: string[];
    feedback?: Record<string, unknown>;
    version?: number;
}

/** Letters only, so names stay human and unique per run. */
export const uniqueTag = (): string =>
    Array.from({ length: TAG_LENGTH }, () => LETTERS[randomInt(LETTERS.length)]).join('');

/** The signed-in account's user id. */
export const userIdOf = async (client: HttpClient): Promise<string> =>
    (await client.get<{ id: string }>('/api/v1/auth/me')).body.id;

/** The first position of the caller's company. */
export const firstPositionId = async (client: HttpClient): Promise<string> => {
    const { body } = await client.get<{ content: { id: string }[] }>('/api/v1/positions');
    const position = body.content[0];
    if (!position) {
        throw new Error('The company has no positions');
    }
    return position.id;
};

/** Hires a new person through the API (starts today on the first position unless told otherwise). */
export const hireEmployee = async (client: HttpClient, domain: string, options: HireOptions = {}): Promise<Hired> => {
    const tag = uniqueTag();
    const firstName = options.firstName ?? 'Robin';
    const lastName = `Money ${tag[0]?.toUpperCase() ?? ''}${tag.slice(1)}`;
    const email = `${firstName.toLowerCase()}.${tag}@${domain}`;
    const result = await client.post<{ id: string; temporaryPassword: string }>(
        '/api/v1/employees',
        {
            firstName,
            lastName,
            email,
            positionId: options.positionId ?? (await firstPositionId(client)),
            startsAt: options.startsAt ?? todayIso(),
            startingSalary: options.startingSalary ?? '4000',
            responsibleUserIds: options.responsibleUserIds ?? [],
            ...(options.bornAt ? { bornAt: options.bornAt } : {}),
        },
        { idempotencyKey: true },
    );
    if (result.status !== 200) {
        throw new Error(`hire answered ${result.status}: ${JSON.stringify(result.body)}`);
    }
    const profile = await client.get<{ userId: string }>(`/api/v1/employees/${result.body.id}`);
    return {
        id: result.body.id,
        userId: profile.body.userId,
        firstName,
        lastName,
        email,
        temporaryPassword: result.body.temporaryPassword,
    };
};

/** A review request body with sensible defaults (a scheduled review a month ahead). */
export const reviewBody = (input: ReviewInput): Record<string, unknown> => ({
    title: input.title ?? `Review ${uniqueTag()}`,
    reviewedAt: input.reviewedAt ?? addDays(todayIso(), 30),
    status: input.status ?? 'SCHEDULED',
    responsibleUserIds: input.responsibleUserIds,
    ...(input.salary === undefined ? {} : { salary: input.salary }),
    ...(input.feedback === undefined ? {} : { feedback: input.feedback }),
    ...(input.version === undefined ? {} : { version: input.version }),
});

/** Adds a review and fails the setup when it is refused. */
export const addReview = async (client: HttpClient, employeeId: string, input: ReviewInput): Promise<Review> => {
    const result = await client.post<Review>(`/api/v1/employees/${employeeId}/reviews`, reviewBody(input), {
        idempotencyKey: true,
    });
    if (result.status !== 200) {
        throw new Error(`add review answered ${result.status}: ${JSON.stringify(result.body)}`);
    }
    return result.body;
};

export const listReviews = async (client: HttpClient, employeeId: string): Promise<HttpResult<EmployeeReviews>> =>
    client.get<EmployeeReviews>(`/api/v1/employees/${employeeId}/reviews`);

/** The employee's change history, newest first (first page of 100). */
export const activityOf = async (client: HttpClient, employeeId: string): Promise<ActivityEvent[]> =>
    (await client.get<{ content: ActivityEvent[] }>(`/api/v1/employees/${employeeId}/activity?size=100`)).body.content;

const toUnits = (amount: string, scale: bigint): bigint => {
    const [whole = '0', fraction = ''] = amount.split('.');
    const digits = scale.toString().length - 1;
    return BigInt(whole) * scale + BigInt(fraction.padEnd(digits, '0').slice(0, digits) || '0');
};

/** Divides rounding half away from zero (ROUND_HALF_UP of decimal.js). */
const divideHalfUp = (numerator: bigint, denominator: bigint): bigint => {
    const sign = numerator < 0n !== denominator < 0n ? -1n : 1n;
    const n = numerator < 0n ? -numerator : numerator;
    const d = denominator < 0n ? -denominator : denominator;
    const quotient = n / d;
    return sign * (2n * (n % d) >= d ? quotient + 1n : quotient);
};

const formatScaled = (value: bigint, digits: number): string => {
    const sign = value < 0n ? '-' : '';
    const text = (value < 0n ? -value : value).toString().padStart(digits + 1, '0');
    return `${sign}${text.slice(0, -digits)}.${text.slice(-digits)}`;
};

/** Expected `changePercent`: (current − previous) / previous × 100, one decimal, ROUND_HALF_UP. */
export const expectedPercent = (current: string, previous: string): string => {
    const now = toUnits(current, MONEY_SCALE);
    const before = toUnits(previous, MONEY_SCALE);
    return formatScaled(divideHalfUp((now - before) * PERCENT_TENTHS, before), 1);
};

/** Expected wire amount of a salary mean: rounded to the cent, ROUND_HALF_UP, shown with four places. */
export const expectedMean = (amounts: string[]): string => {
    const total = amounts.reduce((sum, amount) => sum + toUnits(amount, MONEY_SCALE), 0n);
    const cents = divideHalfUp(total * CENTS_SCALE, BigInt(amounts.length) * MONEY_SCALE);
    return `${formatScaled(cents, 2)}00`;
};

/** The wire form of an input amount: four decimal places. */
export const wireAmount = (amount: string): string => formatScaled(toUnits(amount.trim(), MONEY_SCALE), 4);

const weekday = (day: string): number => new Date(`${day}T00:00:00Z`).getUTCDay();

/** Monday to Friday days in [from, to] (the company has no holidays). */
export const workingDays = (from: string, to: string): number => {
    let count = 0;
    for (let day = from; day <= to; day = addDays(day, 1)) {
        count += weekday(day) === SATURDAY || weekday(day) === SUNDAY ? 0 : 1;
    }
    return count;
};

/** The first Monday on or after `day`. */
export const mondayFrom = (day: string): string =>
    addDays(day, (MONDAY - weekday(day) + DAYS_PER_WEEK) % DAYS_PER_WEEK);

/** A paragraph document as the review editor sends it. */
export const richText = (text: string): Record<string, unknown> => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

export interface FreshCompany {
    organisationId: string;
    owner: HttpClient;
    ownerUserId: string;
    ownerAccount: Pick<Account, 'email' | 'password'>;
}

/** Signs a new company up, has a platform admin approve it and signs its owner in (Starter plan). */
export const createApprovedCompany = async (
    request: APIRequest,
    signIn: (account: Pick<Account, 'email' | 'password'>) => Promise<HttpClient>,
    platformAdmin: Account,
): Promise<FreshCompany> => {
    const companyName = newCompanyName();
    const tag = uniqueTag();
    const ownerAccount = { email: `owner.${tag}@northwind.test`, password: STRONG_PASSWORD };
    const registration = await ApiSession.register(request, {
        companyName,
        owner: { firstName: 'Nora', lastName: `Owner ${tag}`, fullName: '', email: ownerAccount.email },
        password: STRONG_PASSWORD,
    });
    await registration.dispose();
    const platform = await ApiSession.signIn(request, platformAdmin);
    await platform.approveCompany(companyName);
    await platform.dispose();
    const owner = await signIn(ownerAccount);
    const me = await owner.get<{ id: string; organisation: { id: string } }>('/api/v1/auth/me');
    return { organisationId: me.body.organisation.id, owner, ownerUserId: me.body.id, ownerAccount };
};

export { grantPlan } from './db.ts';
