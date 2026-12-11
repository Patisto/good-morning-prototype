export type Role = 'SUPER_MANAGER' | 'OWNER' | 'ADMINISTRATOR' | 'HOSTEL_MANAGER' | 'RESTAURANT_MANAGER' | 'RESTAURANT_CASHIER' | 'GROCERY_MANAGER' | 'GROCERY_CASHIER' | 'ACCOUNTANT' | 'SYSTEM_ADMINISTRATOR';
export type PaymentMethod = 'CASH' | 'AIRTEL_MONEY' | 'TNM_MPAMBA' | 'BANK' | 'OTHER' | 'CREDIT' | 'MEAL_CARD' | 'PAYCHANGU' | 'STAFF_MEAL';
export type SyncStatus = 'SYNCED' | 'PENDING' | 'FAILED';
export type RoomType = 'SINGLE' | 'DOUBLE';
export type RoomStatus = 'OCCUPIED' | 'PARTIAL' | 'VACANT';
export interface Room {
    id: string;
    housingUnit: string;
    housingUnitId: string;
    identifier: string;
    label?: string;
    type: RoomType;
    capacity: number;
    occupants: number;
    monthlyPrice?: number;
}
export interface Tenant {
    id: string;
    firstName: string;
    middleName?: string;
    lastName: string;
    gender?: string;
    dateOfBirth?: string;
    phone: string;
    altPhone?: string;
    email?: string;
    homeDistrict?: string;
    homeAddress?: string;
    emergencyContactName?: string;
    emergencyContactPhone?: string;
    emergencyContactRelationship?: string;
    institution?: string;
    programme?: string;
    faculty?: string;
    department?: string;
    yearOfStudy?: number;
    regNumber?: string;
    academicYear?: string;
    roomId: string;
    monthlyAmount: number;
    deposit?: number;
    moveInDate: string;
    checkoutDate?: string;
    agreementStatus: 'PENDING' | 'SIGNED' | 'EXPIRED';
    agreementSignature?: string;
}
export interface HostelPayment {
    id: string;
    tenantId: string;
    periodLabel: string; // "September 2026"
    expectedAmount: number;
    amountPaid: number;
    paymentMethod?: PaymentMethod;
    paymentDate?: string;
}
export interface FoodItem {
    id: string;
    name: string;
    unit: 'kg' | 'g' | 'litre' | 'piece';
    cost: number;
}
export interface DailyFoodRecord {
    id: string;
    date: string;
    foodItemId: string;
    quantity: number;
    cost: number;
}
export interface MenuItem {
    id: string;
    name: string;
    category: string;
    sellingPrice: number;
    available: boolean;
    currentStock: number;
    lowStockLevel: number;
}
export interface SaleLineItem {
    itemId: string;
    name: string;
    quantity: number;
    unitPrice: number;
}
export interface Sale {
    id: string;
    date: string;
    time: string;
    items: SaleLineItem[];
    total: number;
    paymentMethod: PaymentMethod;
    status: 'COMPLETED' | 'CANCELLED';
    cashier: string;
    syncStatus: SyncStatus;
}
export interface GroceryProduct {
    id: string;
    name: string;
    category: string;
    sellingPrice: number;
    buyingPrice: number;
    currentStock: number;
    lowStockLevel: number;
    unit: string;
}
export interface Expense {
    id: string;
    description: string;
    amount: number;
    business: 'HOSTEL' | 'RESTAURANT' | 'GROCERY' | 'GENERAL';
    date: string;
    paymentMethod: PaymentMethod;
    notes?: string;
}
export function formatMWK(amount: number): string {
    return 'MWK ' + Math.round(amount).toLocaleString('en-US', { maximumFractionDigits: 0 });
}
export function formatDisplayDate(value: string): string {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    const [year, month, day] = value.split('-').map(Number);
    return new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, day)));
}
export function formatDisplayDateTime(value: string): string {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    return new Intl.DateTimeFormat('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Africa/Blantyre',
    }).format(parsed);
}
export function uid(prefix: string): string {
    return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}
export type Business = 'HOSTEL' | 'RESTAURANT_A' | 'RESTAURANT_B' | 'GROCERY' | 'GENERAL' | 'RESTAURANT';
export type SalesBusiness = 'RESTAURANT_A' | 'RESTAURANT_B' | 'GROCERY';
export interface Product extends GroceryProduct {
    received: number;
    sold: number;
}
export interface Charge {
    id: string;
    tenantId: string;
    month: string;
    expectedAmount: number;
    amountPaid: number;
    openingBalance: number;
    notes: string;
    checkoutDate?: string | null;
}
export const businessName = (business: string) => ({ HOSTEL: 'Hostel', RESTAURANT_A: 'Upper restaurant', RESTAURANT_B: 'Lower restaurant', GROCERY: 'Grocery', GENERAL: 'General', RESTAURANT: 'Restaurant · Legacy records' }[business] ?? business);
export const paymentMethods: PaymentMethod[] = ['CASH', 'AIRTEL_MONEY', 'TNM_MPAMBA', 'BANK', 'OTHER'];
/** Methods a cashier can choose at the till; also the payment-history filter options. */
export const salePaymentMethods = (section: 'restaurant' | 'grocery'): PaymentMethod[] => section === 'restaurant'
    ? ['CASH', 'AIRTEL_MONEY', 'TNM_MPAMBA', 'BANK', 'CREDIT', 'MEAL_CARD', 'STAFF_MEAL', 'PAYCHANGU']
    : ['CASH', 'AIRTEL_MONEY', 'TNM_MPAMBA', 'BANK', 'CREDIT', 'PAYCHANGU'];
/** Rent receipt methods (rent_receipts_payment_method_check); the hostel payment-history filter options. */
export const hostelPaymentMethods: PaymentMethod[] = ['CASH', 'AIRTEL_MONEY', 'TNM_MPAMBA', 'BANK', 'OTHER', 'PAYCHANGU'];
const paymentMethodLabels: Record<PaymentMethod, string> = { CASH: 'Cash', AIRTEL_MONEY: 'Airtel Money', TNM_MPAMBA: 'TNM Mpamba', BANK: 'Bank', OTHER: 'Other', CREDIT: 'Credit', MEAL_CARD: 'Meal card', PAYCHANGU: 'PayChangu', STAFF_MEAL: 'Staff meal' };
export const paymentMethodLabel = (method: string) => paymentMethodLabels[method as PaymentMethod] ?? method.replaceAll('_', ' ');
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Blantyre', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export interface HousingUnit { id: string; name: string }
