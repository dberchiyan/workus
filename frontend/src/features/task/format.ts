/** "7 Dec 2026" for a `YYYY-MM-DD` day (UTC, so the day never shifts). */
export const formatDay = (isoDate: string, locale: string): string =>
    new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
        new Date(`${isoDate}T00:00:00Z`),
    );

/** "7 Dec 2026, 1:54 PM" in UTC (as every time in the app). */
export const formatDateTime = (iso: string, locale: string): string =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(iso));

export const fullName = (person: { firstName: string; lastName: string }): string =>
    `${person.firstName} ${person.lastName}`;
