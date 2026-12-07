const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';
const HALF = 0.5;

export const MAX_RANK_LENGTH = 64;

/** Re-ranked columns use hex keys (a subset of DIGITS, so the order stays byte order): 12 digits, 2^48 values. */
const HEX_RADIX = 16;
export const RERANK_WIDTH = 12;
export const RERANK_SPACE = HEX_RADIX ** RERANK_WIDTH;

const digitOf = (rank: string, index: number): number => DIGITS.indexOf(rank[index] ?? DIGITS[0] ?? '');

/**
 * A key strictly between `lower` and `upper` in byte order ('' = before everything, undefined =
 * after everything). Keys are base-36 fractions without trailing zeros, so there is always room
 * between two of them; the key grows by a digit only when its neighbours are adjacent.
 */
export const rankBetween = (lower: string, upper: string | undefined): string => {
    if (upper !== undefined) {
        let shared = 0;
        while (shared < upper.length && digitOf(lower, shared) === digitOf(upper, shared)) {
            shared += 1;
        }
        if (shared > 0) {
            return `${upper.slice(0, shared)}${rankBetween(lower.slice(shared), upper.slice(shared))}`;
        }
    }
    const low = lower === '' ? 0 : digitOf(lower, 0);
    const high = upper === undefined ? DIGITS.length : digitOf(upper, 0);
    if (high - low > 1) {
        return DIGITS[Math.round(HALF * (low + high))] ?? '';
    }
    if (upper !== undefined && upper.length > 1) {
        return upper.slice(0, 1);
    }
    return `${DIGITS[low] ?? ''}${rankBetween(lower.slice(1), undefined)}`;
};

/** Evenly spaced keys for `count` cards (the seed; a re-rank does the same in SQL). */
export const evenRanks = (count: number): string[] => {
    const step = Math.floor(RERANK_SPACE / (count + 1));
    return Array.from({ length: count }, (_, index) =>
        ((index + 1) * step).toString(HEX_RADIX).padStart(RERANK_WIDTH, '0').replace(/0+$/, ''),
    );
};
