import { computed, ref, watch } from 'vue';
import { api, fromApi } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';
import { useRoute } from 'vue-router';
import { useTask } from './useTask';
import { today, type Product, type Sale, type SalesBusiness, type PaymentMethod } from '@/types';
export function useTrading(section: 'restaurant' | 'grocery') {
    const auth = useAuthStore();
    const route = useRoute();
    const requestedBusiness = String(route.query.business ?? '');
    const business = ref<SalesBusiness>(section === 'grocery' ? 'GROCERY' : requestedBusiness === 'RESTAURANT_B' ? 'RESTAURANT_B' : 'RESTAURANT_A');
    const date = ref(today()), products = ref<Product[]>([]), sales = ref<Sale[]>([]);
    const entries = ref<{
        id: string;
        name: string;
        quantity: number;
        notes: string;
        date: string;
        reversedAt: string | null;
        reversalReason: string;
        reversedByName: string | null;
    }[]>([]);
    const adjustments = ref<{
        id: string;
        name: string;
        quantityDelta: number;
        reason: string;
        date: string;
        recordedByName: string | null;
    }[]>([]);
    const task = useTask();
    const path = (suffix = '') => `/${section}${suffix}?business=${business.value}`;
    const canManage = computed(() => auth.canManage(section));
    const revenue = computed(() => sales.value
        .filter(s => s.status === 'COMPLETED' && !['CREDIT','STAFF_MEAL','MEAL_CARD'].includes(s.paymentMethod ?? ''))
        .reduce((sum, s) => sum + s.total, 0));
    async function load() {
        const data = fromApi<{
            products: Product[];
            sales: Sale[];
            entries: typeof entries.value;
            adjustments: typeof adjustments.value;
        }>(await api.get(`${path()}&date=${date.value}`, auth.token));
        products.value = data.products;
        sales.value = data.sales;
        entries.value = data.entries;
        adjustments.value = data.adjustments;
    }
    async function save(suffix: string, body: unknown) {
        await api.post(path(suffix), body, auth.token);
    }
    async function remove(id: string) { await api.delete(path(`/products/${id}`), auth.token); await load(); }
    async function sell(items: {
        itemId: string;
        quantity: number;
    }[], paymentMethod: PaymentMethod, extras: { mealCardId?: string; creditCustomer?: string; staffId?: string; network?: string; phone?: string } = {}) {
        await save('/sales', { date: date.value, items, paymentMethod, ...extras });
    }
    watch([business, date], () => {
        products.value = [];
        sales.value = [];
        entries.value = [];
        adjustments.value = [];
        void task.run(load);
    }, { immediate: true });
    watch(() => route.query.business, value => {
        if (section === 'restaurant' && (value === 'RESTAURANT_A' || value === 'RESTAURANT_B')) business.value = value;
    });
    return { business, date, products, sales, entries, adjustments, canManage, revenue, ...task, load, save, remove, sell };
}
