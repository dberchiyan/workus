import { type Account, SEED_PASSWORD } from './accounts.ts';
import { type ApiSession } from './api.ts';
import { addDays, isoDay, nextWeekday } from './dates.ts';
import { type HttpClient, type HttpResult } from './http.ts';
import { newPerson, type Person } from './people.ts';

const SATURDAY = 6;
const SUNDAY = 0;
const NOTIFICATION_PAGE_SIZE = 100;
const ISO_YEAR_LENGTH = 4;

export const TimeOffType = { VACATION: 'VACATION', SICK_DAY: 'SICK_DAY', DAY_OFF: 'DAY_OFF' } as const;
export type TimeOffType = (typeof TimeOffType)[keyof typeof TimeOffType];

/** The second seeded OSDB admin — not in `ACCOUNTS`, used as an admin who is not responsible for a request. */
export const OSDB_SECOND_ADMIN: Account = {
    name: 'Olivia Bennett',
    email: 'olivia.bennett@osdb.io',
    password: SEED_PASSWORD,
};

export interface ApiError {
    error: string;
    message: string;
    details?: { field: string; message: string }[];
}

export interface PersonRef {
    id: string;
    firstName: string;
    lastName: string;
}

export interface TimeOffComment {
    id: string;
    body: string;
    createdAt: string;
    editedAt: string | null;
    author: PersonRef;
}

export interface HistoryEntry {
    action: 'CREATED' | 'APPROVED' | 'REJECTED' | 'CANCELED' | 'RESPONSIBLES_CHANGED';
    actor: PersonRef | null;
}

export interface TimeOffRequest {
    id: string;
    type: TimeOffType;
    startsAt: string;
    endsAt: string;
    days: number;
    status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELED';
    note: string | null;
    decisionComment: string | null;
    decidedAt: string | null;
    decidedBy: PersonRef | null;
    responsibles: PersonRef[];
    history: HistoryEntry[];
    comments: TimeOffComment[];
    commentCount: number;
    canCancel: boolean;
}

export interface ManagedTimeOffRequest extends Omit<TimeOffRequest, 'canCancel'> {
    employee: { id: string; userId: string; firstName: string; lastName: string };
    can: { approve: boolean; reject: boolean; cancel: boolean };
}

export interface Page<T> {
    content: T[];
    totalElements: number;
}

export interface LeaveBalance {
    type: TimeOffType;
    cycleStartsAt: string;
    cycleEndsAt: string;
    allowance: number | null;
    used: number;
    pending: number;
    available: number | null;
}

export interface Holiday {
    id: string;
    heldAt: string;
    name: string;
    isRecurring: boolean;
    isCarriedOver: boolean;
    version: number;
}

export interface Notification {
    id: string;
    type: string;
    readAt: string | null;
    actor: { id: string } | null;
    subject: { type: string; id: string };
    request: { type: string; startsAt: string; endsAt: string; employee: { userId: string } };
}

/** A freshly hired employee: their employee id, user id, a signed-in client and the account to sign in again. */
export interface HiredPerson {
    employeeId: string;
    userId: string;
    firstName: string;
    lastName: string;
    account: Account;
    http: HttpClient;
}

interface Hiring {
    api: ApiSession;
    httpAs: (account: Pick<Account, 'email' | 'password'>) => Promise<HttpClient>;
}

/** The signed-in user's id. */
export const userIdOf = async (client: HttpClient): Promise<string> =>
    (await client.get<{ id: string }>('/api/v1/auth/me')).body.id;

/** Hires a new OSDB employee starting today with the given responsible people and signs them in. */
export const hireEmployee = async (
    { api, httpAs }: Hiring,
    responsibleUserIds: string[],
    person: Person = newPerson('osdb.io'),
): Promise<HiredPerson> => {
    const hired = await api.hire(person, responsibleUserIds);
    const account: Account = { name: person.fullName, email: person.email, password: hired.temporaryPassword };
    const http = await httpAs(account);
    return {
        employeeId: hired.id,
        userId: await userIdOf(http),
        firstName: person.firstName,
        lastName: person.lastName,
        account,
        http,
    };
};

const isWeekend = (day: string): boolean => {
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    return weekday === SATURDAY || weekday === SUNDAY;
};

/** Calendar months later; the day is clamped to the month's length, as the leave cycles count. */
export const addMonths = (day: string, months: number): string => {
    const date = new Date(`${day}T00:00:00Z`);
    const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months + 1, 0)).getUTCDate();
    return isoDay(
        new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, Math.min(date.getUTCDate(), lastDay))),
    );
};

const yearOf = (day: string): number => Number(day.slice(0, ISO_YEAR_LENGTH));

/** The company's holidays of the years from `from` to `to`, as `YYYY-MM-DD`. */
export const holidayDates = async (client: HttpClient, from: string, to: string): Promise<Set<string>> => {
    const dates = new Set<string>();
    for (let year = yearOf(from); year <= yearOf(to); year += 1) {
        const { body } = await client.get<{ content: Holiday[] }>(`/api/v1/holidays?year=${year}`);
        body.content.forEach((holiday) => dates.add(holiday.heldAt));
    }
    return dates;
};

/** Mon–Fri days in [from, to] that are not holidays — the product's own count, computed independently. */
export const workingDaysBetween = (from: string, to: string, holidays: ReadonlySet<string>): number => {
    let days = 0;
    for (let day = from; day <= to; day = addDays(day, 1)) {
        if (!isWeekend(day) && !holidays.has(day)) {
            days += 1;
        }
    }
    return days;
};

/** The first working day (weekday, not a holiday) strictly after `day`. */
export const nextWorkingDay = (day: string, holidays: ReadonlySet<string>): string => {
    let candidate = nextWeekday(day);
    while (holidays.has(candidate)) {
        candidate = nextWeekday(candidate);
    }
    return candidate;
};

/** The last day of a period that starts on the working day `from` and holds exactly `days` working days. */
export const endAfterWorkingDays = (from: string, days: number, holidays: ReadonlySet<string>): string => {
    let end = from;
    while (workingDaysBetween(from, end, holidays) < days) {
        end = addDays(end, 1);
    }
    return end;
};

/** The first Saturday strictly after `day`. */
export const nextSaturday = (day: string): string => {
    let candidate = addDays(day, 1);
    while (new Date(`${candidate}T00:00:00Z`).getUTCDay() !== SATURDAY) {
        candidate = addDays(candidate, 1);
    }
    return candidate;
};

/** The employee asks for time off. */
export const requestTimeOff = async (
    employee: HttpClient,
    request: { type: TimeOffType; startsAt: string; endsAt: string; note?: string },
    idempotencyKey: string | true = true,
): Promise<HttpResult<TimeOffRequest>> =>
    employee.post<TimeOffRequest>('/api/v1/time-off/requests', request, { idempotencyKey });

/** Asks for time off and fails the setup unless it is accepted. */
export const requestTimeOffOk = async (
    employee: HttpClient,
    request: { type: TimeOffType; startsAt: string; endsAt: string; note?: string },
): Promise<TimeOffRequest> => {
    const result = await requestTimeOff(employee, request);
    if (result.status !== 200) {
        throw new Error(`time-off request answered ${result.status}: ${JSON.stringify(result.body)}`);
    }
    return result.body;
};

/** A decision by a responsible admin: approval, rejection or cancellation. */
export const decide = async (
    admin: HttpClient,
    requestId: string,
    decision: 'approval' | 'rejection' | 'cancellation',
    body: unknown = {},
): Promise<HttpResult<ManagedTimeOffRequest>> =>
    admin.post<ManagedTimeOffRequest>(`/api/v1/time-off-requests/${requestId}/${decision}`, body);

/** One balance of the employee's own, by type. */
export const ownBalance = async (employee: HttpClient, type: TimeOffType): Promise<LeaveBalance | undefined> =>
    (await employee.get<{ content: LeaveBalance[] }>('/api/v1/time-off/balances')).body.content.find(
        (balance) => balance.type === type,
    );

/** The recipient's notifications about one request, newest first. */
export const notificationsAbout = async (recipient: HttpClient, requestId: string): Promise<Notification[]> =>
    (
        await recipient.get<Page<Notification>>(`/api/v1/notifications?size=${NOTIFICATION_PAGE_SIZE}`)
    ).body.content.filter((notification) => notification.subject.id === requestId);

/** The fields a validation or business-rule error names. */
export const fieldsOf = (result: HttpResult): string[] =>
    ((result.body as ApiError).details ?? []).map((detail) => detail.field);

/** The error code of a refused request. */
export const codeOf = (result: HttpResult): string => (result.body as ApiError).error;
