<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { api, fromApi } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';
import { useTask } from '@/composables/useTask';
import { formatDisplayDateTime, formatMWK, hostelPaymentMethods, paymentMethodLabel, today, type PaymentMethod } from '@/types';
import ReasonModal from '@/components/ui/ReasonModal.vue';
type Receipt = { id: string; chargeId: string; month: string; tenantId: string; firstName: string; lastName: string; phone: string; paymentDate: string; paymentMethod: string; amount: number; reversedAt: string | null; reversalReason: string; recordedByName: string | null };
const auth = useAuthStore(), { busy, error, run } = useTask();
const month = ref(today().slice(0, 7)), receipts = ref<Receipt[]>([]), selected = ref<Receipt | null>(null);
const methodFilter = ref<PaymentMethod | ''>(''), search = ref('');

const visibleRows = computed(() => {
    const term = search.value.trim().toLowerCase();
    return term ? receipts.value.filter(receipt => `${receipt.firstName} ${receipt.lastName} ${receipt.phone} ${receipt.recordedByName || 'System'}`.toLowerCase().includes(term)) : receipts.value;
});
const salesTotal = computed(() => visibleRows.value.reduce((sum, receipt) => sum + (Number(receipt.amount) || 0), 0));
/** Reversed receipts stay listed for audit but are no longer money received. */
const receivedTotal = computed(() => visibleRows.value.filter(receipt => !receipt.reversedAt).reduce((sum, receipt) => sum + (Number(receipt.amount) || 0), 0));
const reversedCount = computed(() => visibleRows.value.filter(receipt => receipt.reversedAt).length);
const emptyMessage = computed(() => search.value.trim() ? 'No hostel payments match your search.'
    : `No ${methodFilter.value ? `${paymentMethodLabel(methodFilter.value)} ` : ''}hostel payments recorded against rent for ${month.value}.`);

async function load() {
    const params = new URLSearchParams({ month: month.value });
    if (methodFilter.value) params.set('paymentMethod', methodFilter.value);
    receipts.value = fromApi<Receipt[]>(await api.get(`/hostel/payment-history?${params}`, auth.token));
}
watch(() => [month.value, methodFilter.value], () => void run(load), { immediate: true });
async function reverse(reason: string) {
    if (!selected.value) return;
    const receipt = selected.value;
    await run(async () => {
        await api.post(`/hostel/charges/${receipt.chargeId}/receipts/${receipt.id}/reverse`, { reason }, auth.token);
        selected.value = null;
        await load();
    });
}
</script>

<template>
  <div class="space-y-4">
    <div class="panel space-y-3">
      <!-- Two columns on phones (search and Refresh span both); fixed month/method widths on large screens. -->
      <div class="grid grid-cols-2 items-end gap-3 lg:grid-cols-[12rem_12rem_minmax(0,1fr)_auto]">
        <label class="field min-w-0">Rent month<input v-model="month" class="input w-full" type="month"></label>
        <label class="field min-w-0">Payment method<select v-model="methodFilter" class="input w-full"><option value="">All methods</option><option v-for="option in hostelPaymentMethods" :key="option" :value="option">{{ paymentMethodLabel(option) }}</option></select></label>
        <label class="field col-span-2 min-w-0 lg:col-span-1">Search tenant, phone, or recorded by<input v-model="search" class="input w-full" type="search" placeholder="Start typing to filter payments"></label>
        <button class="btn-secondary col-span-2 lg:col-span-1" :disabled="busy" @click="run(load)">Refresh</button>
      </div>
      <p class="text-xs text-ink-muted">Shows receipts recorded against this rent month, regardless of payment date.</p>
    </div>

    <p v-if="error" class="error">{{ error }}</p>
    <p v-if="visibleRows.length" class="text-sm text-ink-muted">
      <strong class="text-ink">{{ visibleRows.length }}</strong> {{ visibleRows.length === 1 ? 'payment' : 'payments' }}{{ methodFilter ? ` · ${paymentMethodLabel(methodFilter)}` : '' }} · Sales <strong class="tabular text-ink">{{ formatMWK(salesTotal) }}</strong> · Received <strong class="tabular text-ink">{{ formatMWK(receivedTotal) }}</strong>
      <span v-if="reversedCount"> ({{ reversedCount }} reversed {{ reversedCount === 1 ? 'receipt' : 'receipts' }} not counted as received)</span>
    </p>

    <div class="overflow-x-auto">
      <table class="data-table">
        <thead><tr><th>Payment date</th><th>Tenant</th><th>Method</th><th>Amount</th><th>Recorded by</th><th>Status</th><th>Action</th></tr></thead>
        <tbody>
          <tr v-for="receipt in visibleRows" :key="receipt.id">
            <td>{{ receipt.paymentDate }}</td>
            <td>{{ receipt.firstName }} {{ receipt.lastName }}<span class="block text-xs text-ink-muted">{{ receipt.phone }}</span></td>
            <td>{{ paymentMethodLabel(receipt.paymentMethod) }}</td>
            <td class="font-semibold">{{ formatMWK(receipt.amount) }}</td>
            <td>{{ receipt.recordedByName || 'System' }}</td>
            <td>
              <span v-if="receipt.reversedAt" class="text-red-700">Reversed {{ formatDisplayDateTime(receipt.reversedAt) }} · {{ receipt.reversalReason }}</span>
              <span v-else>Recorded</span>
            </td>
            <td>
              <button v-if="auth.canManage('hostel') && !receipt.reversedAt" class="btn-secondary" :disabled="busy" @click="selected=receipt">Reverse payment</button>
              <span v-else-if="receipt.reversedAt" class="text-xs text-ink-muted">Already reversed</span>
              <span v-else class="text-xs text-ink-muted">Manager access required</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="!visibleRows.length && !busy" class="panel text-sm text-ink-muted">{{ emptyMessage }}</p>

    <ReasonModal v-if="selected" title="Reverse payment" description="This removes the payment from the tenant’s rent balance and retains an audit record. Enter the reason for correcting this payment." :busy="busy" :error="error" @close="selected=null" @submit="reverse" />
  </div>
</template>
