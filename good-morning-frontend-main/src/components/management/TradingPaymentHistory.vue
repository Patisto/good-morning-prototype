<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { api, fromApi } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';
import { useTask } from '@/composables/useTask';
import { businessName, formatDisplayDate, formatMWK, today } from '@/types';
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
    creditBalance: number | null;
    creditPaid: number | null;
    items: { name: string; quantity: number; unitPrice: number }[];
};

const auth = useAuthStore();
const { busy, error, run } = useTask();
const month = ref(props.creditsOnly ? '' : today().slice(0, 7));
const receipts = ref<Receipt[]>([]);
const search = ref('');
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
const totalOutstanding = computed(() => creditRows.value.reduce((sum, receipt) => sum + Math.max(0, Number(receipt.creditBalance) || 0), 0));
const outstandingBills = computed(() => creditRows.value.filter(receipt => Number(receipt.creditBalance) > 0).length);

async function load() {
    const params = new URLSearchParams({ business: props.business });
    if (month.value) params.set('month', month.value);
    if (props.creditsOnly) params.set('creditsOnly', 'true');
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
watch(() => [props.creditsOnly, month.value, props.section, props.business], (current, previous) => {
    if (previous && current[0] !== previous[0]) {
        month.value = current[0] ? '' : today().slice(0, 7);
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

    <div class="panel flex flex-wrap items-end justify-between gap-3">
      <label class="field">{{ creditsOnly ? 'Credit sale month · blank shows all dates' : 'Sales month' }}<input v-model="month" class="input" type="month"></label>
      <button v-if="creditsOnly && month" type="button" class="btn-secondary" :disabled="busy" @click="month=''">All dates</button>
      <button class="btn-secondary" :disabled="busy" @click="run(load)">Refresh</button>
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

    <div class="overflow-x-auto">
      <table class="data-table">
        <thead><tr><th>Date / time</th><th>Items</th><th>Payment method</th><th>Status</th><th>Customer / staff</th><th>Cashier</th><th>Amount</th><th v-if="auth.canManage(section)">Action</th></tr></thead>
        <tbody>
          <tr v-for="receipt in (creditsOnly ? filteredCreditRows : receipts)" :key="receipt.id">
            <td>{{ formatDisplayDate(receipt.date) }}<span class="block text-xs text-ink-muted">{{ receipt.time }}</span></td>
            <td><ul><li v-for="(item, index) in receipt.items" :key="index">{{ item.quantity }} × {{ item.name }} · {{ formatMWK(item.unitPrice) }}</li></ul></td>
            <td>{{ receipt.paymentMethod.replaceAll('_', ' ') }}</td>
            <td>
              <span :class="['SUCCEEDED','COMPLETED','PAID'].includes(receipt.paymentStatus) ? 'text-green-700' : ['FAILED','CANCELLED','EXPIRED'].includes(receipt.paymentStatus) ? 'text-red-700' : 'text-amber-700'">{{ receipt.paymentStatus.replaceAll('_', ' ') }}</span>
              <span v-if="['CREDIT','STAFF_MEAL'].includes(receipt.paymentMethod)" class="block text-xs text-ink-muted">Paid {{ formatMWK(receipt.creditPaid || 0) }} · Due {{ formatMWK(receipt.creditBalance || 0) }}</span>
              <span v-if="receipt.failureReason" class="block max-w-48 text-xs text-ink-muted">{{ receipt.failureReason }}</span>
            </td>
            <td>{{ receipt.creditCustomer || '—' }}</td>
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
    <p v-else-if="!creditsOnly && !receipts.length && !busy" class="panel text-sm text-ink-muted">No recorded sales or payment attempts for {{ month }}.</p>

    <FormModal v-if="repaymentFor" :title="repaymentFor.paymentMethod === 'STAFF_MEAL' ? 'Record staff meal repayment' : 'Record credit repayment'" :busy="busy" @close="repaymentFor=null">
      <form class="space-y-4" @submit.prevent="recordRepayment">
        <p class="text-sm">{{ repaymentFor.creditCustomer || 'Customer' }} · remaining balance <strong>{{ formatMWK(repaymentFor.creditBalance || 0) }}</strong></p>
        <p class="text-sm text-ink-muted">Recording confirms the money was received. It will be added to income and reduce the outstanding balance.</p>
        <label class="field">Amount received (MWK)<input v-model.number="repaymentAmount" class="input" type="number" min="0.01" :max="repaymentFor.creditBalance || 0" step="0.01" required></label>
        <label class="field">Payment method<select v-model="repaymentMethod" class="input"><option v-for="method in paymentMethods.filter(method => !['CREDIT','MEAL_CARD','PAYCHANGU'].includes(method))" :key="method" :value="method">{{ method.replaceAll('_',' ') }}</option></select></label>
        <label class="field">Date received<input v-model="repaymentDate" class="input" type="date" :max="today()" required></label>
        <div class="flex justify-end gap-2"><button type="button" class="btn-secondary" :disabled="busy" @click="repaymentFor=null">Cancel</button><button class="btn" :disabled="busy">{{ busy ? 'Saving…' : 'Confirm repayment' }}</button></div>
      </form>
    </FormModal>
  </section>
</template>
