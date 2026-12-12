import type { Business } from '../types';

/** Businesses an "All businesses" expense is shared across: legacy RESTAURANT and the unallocated GENERAL bucket are excluded. */
export function sharedExpenseTargets(allowed: Business[]): Business[] {
    return allowed.filter(business => business !== 'RESTAURANT' && business !== 'GENERAL');
}

/** Splits an amount equally to 2 decimals; any rounding remainder goes on the first share so the shares add up exactly. */
export function splitExpenseAmount(amount: number, parts: number): number[] {
    if (!Number.isInteger(parts) || parts < 1) throw new Error('An expense must be split into at least one part.');
    const cents = Math.round(amount * 100);
    const base = Math.floor(cents / parts);
    const remainder = cents - base * parts;
    return Array.from({ length: parts }, (_, index) => (base + (index === 0 ? remainder : 0)) / 100);
}
