import { todayIso } from './dates.ts';
import { type HttpClient, type HttpResult } from './http.ts';
import { newPerson, type Person } from './people.ts';

export const OSDB_DOMAIN = 'osdb.io';
export const SESSION_COOKIE = 'workus_session';
export const XSRF_COOKIE = 'XSRF-TOKEN';
const OK = 200;

/** The error body every refusal shares; `error` carries the `ErrorCode`. */
export interface ApiError {
    status: number;
    error: string;
    message: string;
    path: string;
    traceId: string;
    details?: { field: string; message: string }[];
}

/** A fresh account with its sign-in details, so a test can change it without touching the seed. */
export interface FreshAccount {
    person: Person;
    email: string;
    password: string;
    userId: string;
}

export interface FreshEmployee extends FreshAccount {
    employeeId: string;
}

interface Page<T> {
    content: T[];
    totalElements: number;
}

interface Position {
    id: string;
}

interface HiredEmployee {
    id: string;
    temporaryPassword: string | null;
}

interface AddedAdministrator {
    id: string;
    temporaryPassword: string | null;
}

/** The body of a result that must have succeeded; fails with the server's answer otherwise. */
export const okBody = <T>(result: HttpResult<T>): T => {
    if (result.status !== OK) {
        throw new Error(`expected ${OK}, got ${result.status}: ${JSON.stringify(result.body)}`);
    }
    return result.body;
};

/** The company's first position — any will do for people the tests hire. */
export const firstPositionId = async (owner: HttpClient): Promise<string> => {
    const { content } = okBody(await owner.get<Page<Position>>('/api/v1/positions'));
    const position = content[0];
    if (!position) {
        throw new Error('The company has no positions to hire into');
    }
    return position.id;
};

/** The body a hire sends — the same person and key always produce the same request. */
export const hireRequest = (person: Person, positionId: string, responsibleUserIds: string[] = []): object => ({
    firstName: person.firstName,
    lastName: person.lastName,
    email: person.email,
    positionId,
    startsAt: todayIso(),
    startingSalary: '4200',
    responsibleUserIds,
});

/** Hires a new person through an admin's client; their user id is read through their own first sign-in. */
export const hireEmployee = async (
    admin: HttpClient,
    signIn: (account: { email: string; password: string }) => Promise<HttpClient>,
    responsibleUserIds: string[] = [],
): Promise<FreshEmployee & { client: HttpClient }> => {
    const person = newPerson(OSDB_DOMAIN);
    const hired = okBody(
        await admin.post<HiredEmployee>(
            '/api/v1/employees',
            hireRequest(person, await firstPositionId(admin), responsibleUserIds),
            { idempotencyKey: true },
        ),
    );
    if (!hired.temporaryPassword) {
        throw new Error('The hire answered without a temporary password');
    }
    const account = { email: person.email, password: hired.temporaryPassword };
    const client = await signIn(account);
    const me = okBody(await client.get<{ id: string }>('/api/v1/auth/me'));
    return { ...account, person, userId: me.id, employeeId: hired.id, client };
};

/** An owner adds a new administrator; returns the account with its one-time password. */
export const addAdministrator = async (owner: HttpClient): Promise<FreshAccount> => {
    const person = newPerson(OSDB_DOMAIN);
    const added = okBody(
        await owner.post<AddedAdministrator>(
            '/api/v1/organisation/administrators',
            { firstName: person.firstName, lastName: person.lastName, email: person.email },
            { idempotencyKey: true },
        ),
    );
    if (!added.temporaryPassword) {
        throw new Error('Adding an administrator answered without a temporary password');
    }
    return { person, email: person.email, password: added.temporaryPassword, userId: added.id };
};

/** One cookie of a `Set-Cookie` header (Playwright joins several with new lines), with its attributes. */
export const setCookie = (headers: Record<string, string>, name: string): string | undefined =>
    (headers['set-cookie'] ?? '').split('\n').find((cookie) => cookie.startsWith(`${name}=`));

/** The value a `Set-Cookie` line gives the cookie. */
export const cookieValue = (cookie: string | undefined): string =>
    cookie?.slice(cookie.indexOf('=') + 1).split(';')[0] ?? '';
