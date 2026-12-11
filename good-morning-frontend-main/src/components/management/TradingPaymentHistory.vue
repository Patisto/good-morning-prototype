<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { api, fromApi } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';
import { useTask } from '@/composables/useTask';
import { businessName, formatDisplayDate, formatMWK, paymentMethodLabel, salePaymentMethods, today } from '@/types';
import FormModal from '@/components/ui/FormModal.vue';
import { paymentMethods, type PaymentMethod } from '@/types';

const props = withDefaults(defineProps<{
    section: 'restaurant' | 'grocery';
    business: 'RESTAURANT_A' | 'RESTAURANT_B' | 'GROCERY';
    creditsOnly?: boolean;
}>(), { creditsOnly: false });

type Receipt = {
    id: string;
    business: string;
    date: string;
    time: string;
    total: number;
    paymentMethod: string;
    paymentStatus: string;
    failureReason: string | null;
    cashier: string;
    creditCustomer: string | null;
    customerName: string | null;
    customerType: 'CREDIT' | 'STAFF' | 'MEAL_CARD' | 'WALK_IN';
    creditBalance: number | null;
    creditPaid: number | null;
    items: { name: string; quantity: number; unitPrice: number }[];
};

const auth = useAuthStore();
const { busy, error, run } = useTask();
const month = ref(props.creditsOnly ? '' : today().slice(0, 7));
const receipts = ref<Receipt[]>([]);
const search = ref('');
const methodFilter = ref<PaymentMethod | ''>('');
const methodOptions = computed(() => salePaymentMethods(props.section));
const includeSettled = ref(false);
const repaymentFor = ref<Receipt | null>(null);
const repaymentAmount = ref<number | null>(null);
const repaymentMethod = ref<PaymentMethod>('CASH');
const repaymentDate = ref(today());

const creditRows = computed(() => receipts.value.filter(receipt => ['CREDIT', 'STAFF_MEAL'].includes(receipt.paymentMethod)));
const filteredCreditRows = computed(() => {
    const term = search.value.trim().toLowerCase();
    return creditRows.value.filter(receipt => (includeSettled.value || Number(receipt.creditBalance) > 0)
        && (!term || `${receipt.creditCustomer ?? ''} ${receipt.cashier} ${receipt.items.map(item => item.name).join(' ')}`.toLowerCase().includes(term)));
});
/** Failed, cancelled or expired PayChangu attempts are listed but no money was received. */
const unpaidStatuses = ['FAILED', 'CANCELLED', 'EXPIRED'];
const customerLabel = (receipt: Receipt) => receipt.customerType === 'WALK_IN' ? 'Walk-in customer' : receipt.customerName || receipt.creditCustomer || 'Walk-in customer';
const visibleRows = computed(() => {
    const term = search.value.trim().toLowerCase();
    return term ? receipts.value.filter(receipt => `${customerLabel(receipt)} ${receipt.cashier} ${receipt.items.map(item => item.name).join(' ')}`.toLowerCase().includes(term)) : receipts.value;
});
const countedRows = computed(() => visibleRows.value.filter(receipt => !unpaidStatuses.includes(receipt.paymentStatus)));
const salesTotal = computed(() => countedRows.value.reduce((sum, receipt) => sum + (Number(receipt.total) || 0), 0));
/** Money actually in hand: credit and staff meals count only what has been repaid; PayChangu only once it succeeded.
 *  Meal-card sales were paid at top-up (Finance counts the funding), so counting them here would count that money twice. */
const receivedTotal = computed(() => countedRows.value.reduce((sum, receipt) => {
    if (receipt.paymentMethod === 'MEAL_CARD') return sum;
    if (['CREDIT', 'STAFF_MEAL'].includes(receipt.paymentMethod)) return sum + (Number(receipt.creditPaid) || 0);
    if (receipt.paymentMethod === 'PAYCHANGU' && receipt.paymentStatus !== 'SUCCEEDED') return sum;
    return sum + (Number(receipt.total) || 0);
}, 0));
const emptyMessage = computed(() => search.value.trim() ? 'No payments match your search.'
    : `No recorded ${methodFilter.value ? `${paymentMethodLabel(methodFilter.value)} ` : ''}sales or payment attempts for ${month.value}.`);
const totalOutstanding = computed(() => creditRows.value.reduce((sum, receipt) => sum + Math.max(0, Number(receipt.creditBalance) || 0), 0));
const outstandingBills = computed(() => creditRows.value.filter(receipt => Number(receipt.creditBalance) > 0).length);

async function load() {
    const params = new URLSearchParams({ business: props.business });
    if (month.value) params.set('month', month.value);
    if (props.creditsOnly) params.set('creditsOnly', 'true');
    else if (methodFilter.value) params.set('paymentMethod', methodFilter.value);
    receipts.value = fromApi<Receipt[]>(await api.get(`/${props.section}/payment-history?${params}`, auth.token));
}
function openRepayment(receipt: Receipt) {
    repaymentFor.value = receipt;
    repaymentAmount.value = receipt.creditBalance;
    repaymentMethod.value = 'CASH';
    repaymentDate.value = today();
}
async function recordRepayment() {
    const receipt = repaymentFor.value;
    if (!receipt || !repaymentAmount.value) return;
    await run(async () => {
        await api.post(`/${props.section}/credit-sales/${receipt.id}/repayments?business=${props.business}`, {
            amount: repaymentAmount.value,
            paymentMethod: repaymentMethod.value,
            paymentDate: repaymentDate.value,
        }, auth.token);
        repaymentFor.value = null;
        await load();
    });
}
watch(() => [props.creditsOnly, month.value, props.section, props.business, methodFilter.value], (current, previous) => {
    // A section switch can leave a method the new section does not offer; clearing it re-runs this watcher.
    if (previous && current[2] !== previous[2] && methodFilter.value) {
        methodFilter.value = '';
        return;
    }
    if (previous && current[0] !== previous[0]) {
        month.value = current[0] ? '' : today().slice(0, 7);
        search.value = '';
        return;
    }
    void run(load);
}, { immediate: true });
</script>

<template>
  <section class="space-y-4">
    <header>
      <h3 class="text-xl font-semibold">{{ businessName(business) }} · {{ creditsOnly ? 'Credits' : 'Payment history' }}</h3>
      <p class="text-sm text-ink-muted">{{ creditsOnly ? 'Find outstanding customer credit and staff meal bills, then record repayments.' : 'Unpaid customer credit and staff meal bills stay pending and are not counted as income until repayment is recorded.' }}</p>
    </header>

    <div class="panel space-y-3">
      <!-- Same grid as Hostel payment history. Credits mode puts "All dates" in the method column and keeps Refresh in the last column. -->
      <div class="grid grid-cols-2 items-end gap-3 lg:grid-cols-[12rem_12rem_minmax(0,1fr)_auto]">
        <label class="field min-w-0">{{ creditsOnly ? 'Credit sale month' : 'Sales month' }}<input v-model="month" class="input w-full" type="month"></label>
        <template v-if="!creditsOnly">
          <label class="field min-w-0">Payment method<select v-model="methodFilter" class="input w-full"><option value="">All methods</option><option v-for="option in methodOptions" :key="option" :value="option">{{ paymentMethodLabel(option) }}</option></select></label>
          <label class="field col-span-2 min-w-0 lg:col-span-1">Search customer, item, or cashier<input v-model="search" class="input w-full" type="search" placeholder="Start typing to filter payments"></label>
        </template>
        <button v-else-if="month" type="button" class="btn-secondary" :disabled="busy" @click="month=''">All dates</button>
        <button class="btn-secondary col-span-2 lg:col-span-1 lg:col-start-4" :disabled="busy" @click="run(load)">Refresh</button>
      </div>
      <p class="text-xs text-ink-muted">{{ creditsOnly ? 'Clear the month (or choose All dates) to show credit sales from every date.' : 'Shows sales and PayChangu payment attempts dated in this month.' }}</p>
    </div>

    <template v-if="creditsOnly">
      <div class="grid gap-3 sm:grid-cols-2">
        <div class="panel"><p class="text-sm text-ink-muted">Outstanding bills</p><p class="mt-1 text-2xl font-semibold tabular">{{ outstandingBills }}</p></div>
        <div class="panel"><p class="text-sm text-ink-muted">Total outstanding</p><p class="mt-1 text-2xl font-semibold tabular">{{ formatMWK(totalOutstanding) }}</p></div>
      </div>
      <div class="panel flex flex-wrap items-center justify-between gap-3">
        <label class="field min-w-64 flex-1">Search customer, staff member, item, or cashier<input v-model="search" class="input" type="search" placeholder="Start typing to filter credits"></label>
        <label class="flex items-center gap-2 text-sm"><input v-model="includeSettled" type="checkbox"> Include settled bills</label>
      </div>
    </template>

    <p v-if="error" class="error">{{ error }}</p>
    <p v-if="!creditsOnly && visibleRows.length" class="text-sm text-ink-muted">
      <strong class="text-ink">{{ visibleRows.length }}</strong> {{ visibleRows.length === 1 ? 'payment' : 'payments' }}{{ methodFilter ? ` · ${paymentMethodLabel(methodFilter)}` : '' }} · Sales <strong class="tabular text-ink">{{ formatMWK(salesTotal) }}</strong> · Received <strong class="tabular text-ink">{{ formatMWK(receivedTotal) }}</strong>
      <span v-if="visibleRows.some(receipt => unpaidStatuses.includes(receipt.paymentStatus))"> (failed, cancelled and expired PayChangu attempts are not counted)</span>
      <span v-if="visibleRows.some(receipt => receipt.paymentMethod === 'MEAL_CARD')" class="block text-xs">Meal-card sales were paid at top-up and are not counted in Received.</span>
    </p>

    <div class="overflow-x-auto">
      <table class="data-table">
        <thead><tr><th>Date / time</th><th>Items</th><th>Payment method</th><th>Status</th><th>Customer</th><th>Cashier</th><th>Amount</th><th v-if="auth.canManage(section)">Action</th></tr></thead>
        <tbody>
          <tr v-for="receipt in (creditsOnly ? filteredCreditRows : visibleRows)" :key="receipt.id">
            <td>{{ formatDisplayDate(receipt.date) }}<span class="block text-xs text-ink-muted">{{ receipt.time }}</span></td>
            <td><ul><li v-for="(item, index) in receipt.items" :key="index">{{ item.quantity }} × {{ item.name }} · {{ formatMWK(item.unitPrice) }}</li></ul></td>
            <td>{{ paymentMethodLabel(receipt.paymentMethod) }}</td>
            <td>
              <span :class="['SUCCEEDED','COMPLETED','PAID'].includes(receipt.paymentStatus) ? 'text-green-700' : ['FAILED','CANCELLED','EXPIRED'].includes(receipt.paymentStatus) ? 'text-red-700' : 'text-amber-700'">{{ receipt.paymentStatus.replaceAll('_', ' ') }}</span>
              <span v-if="['CREDIT','STAFF_MEAL'].includes(receipt.paymentMethod)" class="block text-xs text-ink-muted">Paid {{ formatMWK(receipt.creditPaid || 0) }} · Due {{ formatMWK(receipt.creditBalance || 0) }}</span>
              <span v-if="receipt.failureReason" class="block max-w-48 text-xs text-ink-muted">{{ receipt.failureReason }}</span>
            </td>
            <td>
              <span v-if="receipt.customerType === 'WALK_IN'" class="text-ink-muted">Walk-in customer</span>
              <template v-else>{{ customerLabel(receipt) }}<span v-if="receipt.customerType === 'STAFF'" class="ml-1 rounded bg-primary-light px-1.5 py-0.5 text-xs font-medium text-primary-dark">Staff</span></template>
            </td>
            <td>{{ receipt.cashier }}</td>
            <td class="font-semibold">{{ formatMWK(receipt.total) }}</td>
            <td v-if="auth.canManage(section)">
              <button v-if="['CREDIT','STAFF_MEAL'].includes(receipt.paymentMethod) && Number(receipt.creditBalance) > 0" type="button" class="btn-secondary" :disabled="busy" @click="openRepayment(receipt)">Record repayment</button>
              <span v-else-if="['CREDIT','STAFF_MEAL'].includes(receipt.paymentMethod)" class="text-sm text-green-700">Paid in full</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="creditsOnly && !filteredCreditRows.length && !busy" class="panel text-sm text-ink-muted">{{ search ? 'No credit bills match your search.' : 'No outstanding credit bills for this period.' }}</p>
    <p v-else-if="!creditsOnly && !visibleRows.length && !busy" class="panel text-sm text-ink-muted">{{ emptyMessage }}</p>

    <FormModal v-if="repaymentFor" :title="repaymentFor.paymentMethod === 'STAFF_MEAL' ? 'Record staff meal repayment' : 'Record credit repayment'" :busy="busy" @close="repaymentFor=null">
      <form class="space-y-4" @submit.prevent="recordRepayment">
        <p class="text-sm">{{ repaymentFor.creditCustomer || 'Customer' }} · remaining balance <strong>{{ formatMWK(repaymentFor.creditBalance || 0) }}</strong></p>
        <p class="text-sm text-ink-muted">Recording confirms the money was received. It will be added to income and reduce the outstanding balance.</p>
        <label class="field">Amount received (MWK)<input v-model.number="repaymentAmount" class="input" type="number" min="0.01" :max="repaymentFor.creditBalance || 0" step="0.01" required></label>
        <label class="field">Payment method<select v-model="repaymentMethod" class="input"><option v-for="method in paymentMethods.filter(method => !['CREDIT','MEAL_CARD','PAYCHANGU'].includes(method))" :key="method" :value="method">{{ paymentMethodLabel(method) }}</option></select></label>
        <label class="field">Date received<input v-model="repaymentDate" class="input" type="date" :max="today()" required></label>
        <div class="flex justify-end gap-2"><button type="button" class="btn-secondary" :disabled="busy" @click="repaymentFor=null">Cancel</button><button class="btn" :disabled="busy">{{ busy ? 'Saving…' : 'Confirm repayment' }}</button></div>
      </form>
    </FormModal>
  </section>
</template>
