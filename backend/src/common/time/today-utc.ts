/** Today as a UTC calendar date (midnight UTC), matching `@db.Date` values. */
export const todayUtc = (): Date => {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
};
