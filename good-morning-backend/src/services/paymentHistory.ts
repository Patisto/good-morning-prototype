/** Payment methods a cashier can choose at the till, per trading section. */
export const paymentHistoryMethods = {
    restaurant: ['CASH', 'AIRTEL_MONEY', 'TNM_MPAMBA', 'BANK', 'CREDIT', 'MEAL_CARD', 'STAFF_MEAL', 'PAYCHANGU'],
    grocery: ['CASH', 'AIRTEL_MONEY', 'TNM_MPAMBA', 'BANK', 'CREDIT', 'PAYCHANGU'],
} as const;

/**
 * Reads the optional payment-history method filter.
 * Returns null for "all methods", the method when it is on the allow-list, or undefined when it is not accepted.
 */
export function parsePaymentHistoryMethod(section: keyof typeof paymentHistoryMethods, value: unknown): string | null | undefined {
    if (value === undefined || value === '') return null;
    return typeof value === 'string' && (paymentHistoryMethods[section] as readonly string[]).includes(value) ? value : undefined;
}
