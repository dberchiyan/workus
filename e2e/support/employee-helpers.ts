import { randomInt } from 'node:crypto';

import { expect } from '@playwright/test';

import { todayIso } from './dates.ts';
import { execSql } from './db.ts';
import { type HttpClient, type HttpResult } from './http.ts';
import { type Person } from './people.ts';

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const TAG_LENGTH = 8;
const UUID_PATTERN = /^[0-9a-f-]{36}$/;

export const STARTING_SALARY = '4200';

export interface ApiError {
    error: string;
    message: string;
    details?: { field: string; message: string }[];
}

export interface Page<T> {
    content: T[];
    totalElements: number;
}

export interface PositionOption {
    id: string;
    title: string;
    category: { id: string; name: string };
}

export interface Responsible {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    role: string;
    positionTitle: string | null;
}

export interface EmployeeProfile {
    id: string;
    userId: string;
    firstName: string;
    lastName: string;
    email: string;
    role: string;
    position: PositionOption;
    startsAt: string;
    bornAt: string | null;
    terminatedAt: string | null;
    termination: { reason: string; comment: string | null } | null;
    status: 'ACTIVE' | 'TERMINATED';
    contacts: {
        mobile: string | null;
        personalEmail: string | null;
        linkedinUrl: string | null;
        telegram: string | null;
        address: string | null;
    };
    responsibles: Responsible[];
    createdAt: string;
    version: number;
}

export interface EmployeeListItem {
    id: string;
    userId: string;
    firstName: string;
    lastName: string;
    email: string;
    position: PositionOption;
    responsibles: { id: string; firstName: string; lastName: string }[];
    responsibleCount: number;
    startsAt: string;
    terminatedAt: string | null;
    status: 'ACTIVE' | 'TERMINATED';
}

export interface HiredEmployee {
    id: string;
    firstName: string;
    lastName: string;
    temporaryPassword: string | null;
}

export interface AuditValue {
    kind: string;
    [key: string]: unknown;
}

export interface ActivityEvent {
    id: string;
    occurredAt: string;
    action: string;
    actor: { id: string; firstName: string; lastName: string } | null;
    target: { type: string; id: string; label: string };
    changes: { field: string; from: AuditValue | null; to: AuditValue | null }[];
}

export interface SecurityEvent {
    id: string;
    action: string;
    occurredAt: string;
    ip: string | null;
    userAgent: string | null;
    isNewDevice: boolean;
}

export interface Review {
    id: string;
    kind: 'STARTING' | 'REGULAR';
    title: string;
    reviewedAt: string;
    status: 'COMPLETED' | 'SCHEDULED' | 'CANCELED';
    salary: { amount: string; currency: string } | null;
    responsibles: { id: string; firstName: string; lastName: string }[];
    version: number;
}

export interface CurrentUser {
    id: string;
    email: string;
    role: string;
    organisation: { id: string };
}

export interface HireRequest {
    firstName: string;
    lastName: string;
    email: string;
    positionId: string;
    startsAt: string;
    startingSalary: string;
    responsibleUserIds: string[];
    mobile?: string;
    personalEmail?: string;
    linkedinUrl?: string;
    telegram?: string;
    address?: string;
    bornAt?: string;
}

/** The person as hired: their profile id, account and one-time password. */
export interface Hire {
    id: string;
    person: Person;
    password: string;
}

/** A short letters-only tag shared by the people of one test, so a search finds exactly them. */
export const newTag = (): string =>
    Array.from({ length: TAG_LENGTH }, () => LETTERS[randomInt(LETTERS.length)]).join('');

/** A person of the tag's group: the last name carries the tag, the first name tells them apart. */
export const groupMember = (tag: string, firstName: string): Person => {
    const lastName = `Tester ${tag}`;
    return {
        firstName,
        lastName,
        fullName: `${firstName} ${lastName}`,
        email: `${firstName.toLowerCase()}.${tag}@osdb.io`,
    };
};

/** The field names of a refusal's details, sorted, so a test names every field it expects. */
export const fieldsOf = (result: HttpResult<ApiError>): string[] =>
    (result.body.details ?? []).map((detail) => detail.field).sort();

/** Asserts the status and error code (and the field named in the details, when given) of a refused request. */
export const expectRefused = (result: HttpResult, status: number, code: string, field?: string): void => {
    expect(result.status, JSON.stringify(result.body)).toBe(status);
    expect(result.body).toMatchObject({ error: code });
    if (field) {
        expect(result.body).toMatchObject({ details: expect.arrayContaining([expect.objectContaining({ field })]) });
    }
};

export const me = async (client: HttpClient): Promise<CurrentUser> => {
    const result = await client.get<CurrentUser>('/api/v1/auth/me');
    expect(result.status).toBe(200);
    return result.body;
};

export const positionsOf = async (client: HttpClient): Promise<PositionOption[]> => {
    const result = await client.get<{ content: PositionOption[] }>('/api/v1/positions');
    expect(result.status).toBe(200);
    return result.body.content;
};

/** A hire request for the person starting today on the given position, without responsibles. */
export const hireRequest = (person: Person, positionId: string): HireRequest => ({
    firstName: person.firstName,
    lastName: person.lastName,
    email: person.email,
    positionId,
    startsAt: todayIso(),
    startingSalary: STARTING_SALARY,
    responsibleUserIds: [],
});

/** Hires through the API and asserts it worked; `changes` override the default request. */
export const hire = async (client: HttpClient, person: Person, changes: Partial<HireRequest> = {}): Promise<Hire> => {
    const [position] = await positionsOf(client);
    if (!position) {
        throw new Error('The company has no positions to hire into');
    }
    const result = await client.post<HiredEmployee>(
        '/api/v1/employees',
        { ...hireRequest(person, position.id), ...changes },
        { idempotencyKey: true },
    );
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(result.body.id).toMatch(UUID_PATTERN);
    return { id: result.body.id, person, password: result.body.temporaryPassword ?? '' };
};

export const profileOf = async (client: HttpClient, employeeId: string): Promise<EmployeeProfile> => {
    const result = await client.get<EmployeeProfile>(`/api/v1/employees/${employeeId}`);
    expect(result.status).toBe(200);
    return result.body;
};

/** The edit request that keeps the profile as it is — tests change only what they are about. */
export const editRequestOf = (profile: EmployeeProfile): Record<string, unknown> => ({
    firstName: profile.firstName,
    lastName: profile.lastName,
    email: profile.email,
    positionId: profile.position.id,
    startsAt: profile.startsAt,
    ...(profile.bornAt ? { bornAt: profile.bornAt } : {}),
    ...Object.fromEntries(Object.entries(profile.contacts).filter(([, value]) => value !== null)),
    version: profile.version,
});

export const activityOf = async (client: HttpClient, employeeId: string, query = ''): Promise<Page<ActivityEvent>> => {
    const result = await client.get<Page<ActivityEvent>>(`/api/v1/employees/${employeeId}/activity${query}`);
    expect(result.status).toBe(200);
    return result.body;
};

export const securityLogOf = async (
    client: HttpClient,
    employeeId: string,
    query = '',
): Promise<Page<SecurityEvent>> => {
    const result = await client.get<Page<SecurityEvent>>(`/api/v1/employees/${employeeId}/security-log${query}`);
    expect(result.status).toBe(200);
    return result.body;
};

export const reviewsOf = async (client: HttpClient, employeeId: string): Promise<Review[]> => {
    const result = await client.get<{ content: Review[] }>(`/api/v1/employees/${employeeId}/reviews`);
    expect(result.status).toBe(200);
    return result.body.content;
};

/** Employees matching the query string (e.g. `?search=tag`). */
export const listEmployees = async (client: HttpClient, query: string): Promise<Page<EmployeeListItem>> => {
    const result = await client.get<Page<EmployeeListItem>>(`/api/v1/employees${query}`);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    return result.body;
};

/**
 * Fails unless the audit log holds the action for the target. Company actions (structure, …) have no read endpoint,
 * so the row is checked in the database (E2E-2: what no answer shows); the SQL raises when it is missing.
 */
export const expectAuditRecorded = (checks: { action: string; targetId: string }[]): void => {
    const conditions = checks
        .map(
            ({ action, targetId }) =>
                `IF NOT EXISTS (SELECT 1 FROM audit_events WHERE action = '${action}' AND target_id = '${targetId}') ` +
                `THEN RAISE EXCEPTION 'missing audit event ${action} for ${targetId}'; END IF;`,
        )
        .join(' ');
    expect(() => {
        execSql(`DO $$ BEGIN ${conditions} END $$;`);
    }).not.toThrow();
};
