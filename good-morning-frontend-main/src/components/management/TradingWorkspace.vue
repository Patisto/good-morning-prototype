<script setup lang="ts">
import { computed, ref, watch, nextTick, onMounted, onUnmounted } from 'vue';
import { useTrading } from '@/composables/useTrading';
import { useAuthStore } from '@/stores/auth';
import { businessName, formatMWK, formatDisplayDate, formatDisplayDateTime, today, type Product, type PaymentMethod, type Sale } from '@/types';
import ProductEditorModal from './ProductEditorModal.vue';
import ReasonModal from '@/components/ui/ReasonModal.vue';
import FormModal from '@/components/ui/FormModal.vue';
import { api, fromApi } from '@/lib/api';
import { useRoute } from 'vue-router';
import QRCode from 'qrcode';
import TradingPaymentHistory from './TradingPaymentHistory.vue';
const props = defineProps<{
    section: 'restaurant' | 'grocery';
}>();
const auth = useAuthStore();
const route = useRoute();
const { business, date, products, sales, entries, adjustments, canManage, revenue, busy, error, run, load, save, remove, sell } = useTrading(props.section);
const tab = ref(String(route.query.tab || 'sales')), search = ref(''), paymentMethod = ref<PaymentMethod>('CASH');
watch(() => route.query.tab, value => { tab.value = String(value || 'sales'); });
const cart = ref<{
    itemId: string;
    quantity: number;
}[]>([]);
const cartForm = ref<HTMLFormElement | null>(null);
const cartItemCount = computed(() => cart.value.length);
const productEditorOpen = ref(false);
const editedProduct = ref<Product | undefined>();
const stock = ref({ productId: '', quantity: 0, notes: '' });
const stockSearch = ref('');
const stockAdjustment = ref<{productId:string;quantity:number|null;reason:string}|null>(null);
const stockEntryToReverse = ref<(typeof entries.value)[number] | null>(null);
type MealCard = { id: string; customerName: string; phone: string; balance: number; business: string; expiresAt: string };
const mealCards = ref<MealCard[]>([]), managedMealCards = ref<MealCard[]>([]), selectedMealCardId = ref('');
type RestaurantStaff = {id:string;name:string;employeeCode:string|null;position:string;phone:string;business:string;active?:boolean;outstandingBalance?:number};
const restaurantStaff = ref<RestaurantStaff[]>([]), managedRestaurantStaff=ref<RestaurantStaff[]>([]), selectedStaffId = ref('');
const staffDraft = ref({name:'',employeeCode:'',position:'',phone:''}), staffEditId = ref('');
type MealCardHistory = {customer:string;history:{id:string;date:string;time:string;total:number;cashier:string;items:{name:string;quantity:number;unitPrice:number}[]}[]};
const mealCardHistory = ref<MealCardHistory|null>(null);
const mealCardDraft = ref({ customerName: '', phone: '', balance: 0, periodMonths: 1 });
const mealCardEdit = ref<{ id: string; customerName: string; phone: string; balance: number; expiresAt: string; balanceReason: string } | null>(null);
const creditCustomer = ref('');
const paymentSession = ref<{reference:string;checkoutUrl:string;qrDataUrl:string;status:string}|null>(null);
let paymentPollTimer: ReturnType<typeof setInterval> | undefined;
const calculator = ref({ paid: 0 });
const cashReceived = ref<number | null>(null);
const salesReceiptsOpen = ref(false), stockReceiptsOpen = ref(false);
const filtered = computed(() => products.value.filter(p => `${p.name} ${p.category}`.toLowerCase().includes(search.value.toLowerCase())));
const configurationSearch = ref(''), configurationCategory = ref('');
const configurationSort = ref<'name' | 'category' | 'unit' | 'sellingPrice' | 'buyingPrice'>('name');
const configurationDirection = ref<'asc' | 'desc'>('asc');
const categories = computed(() => [...new Set(products.value.map(product => product.category).filter(Boolean))].sort((a, b) => a.localeCompare(b)));
const configuredProducts = computed(() => products.value
    .filter(product => (!configurationCategory.value || product.category === configurationCategory.value)
        && `${product.name} ${product.category} ${product.unit}`.toLowerCase().includes(configurationSearch.value.trim().toLowerCase()))
    .sort((a, b) => {
        const left = a[configurationSort.value], right = b[configurationSort.value];
        const comparison = typeof left === 'number' && typeof right === 'number'
            ? left - right
            : String(left).localeCompare(String(right), undefined, { numeric: true, sensitivity: 'base' });
        return configurationDirection.value === 'asc' ? comparison : -comparison;
    }));
const selectedStockProduct = computed(() => products.value.find(product => product.id === stock.value.productId));
const stockProducts = computed(() => products.value.filter(product =>
    `${product.name} ${product.category} ${product.unit}`.toLowerCase().includes(stockSearch.value.trim().toLowerCase())
));
const stockAfterReceipt = computed(() => selectedStockProduct.value
    ? selectedStockProduct.value.currentStock + Math.max(0, Number(stock.value.quantity) || 0)
    : null);
const lineProduct = (id: string) => products.value.find(p => p.id === id);
const cartTotal = computed(() => cart.value.reduce((sum, line) => sum + Math.round((lineProduct(line.itemId)?.sellingPrice ?? 0) * line.quantity * 100) / 100, 0));
const cashChange = computed(() => Math.max(0, Number(cashReceived.value || 0) - cartTotal.value));
const cashStillDue = computed(() => Math.max(0, cartTotal.value - Number(cashReceived.value || 0)));
const cartValid = computed(() => cart.value.length > 0 && cart.value.every(line => {
    const product = lineProduct(line.itemId);
    return !!product && Number.isFinite(line.quantity) && line.quantity > 0 && line.quantity <= product.currentStock;
}));
const canSubmitSale = computed(() => !busy.value && cartValid.value
    && (paymentMethod.value !== 'CASH' || Number(cashReceived.value ?? 0) >= cartTotal.value)
    && (paymentMethod.value !== 'MEAL_CARD' || (!!selectedMealCardId.value && cartTotal.value > 0 && Number(selectedMealCard.value?.balance ?? 0) >= cartTotal.value))
    && (paymentMethod.value !== 'CREDIT' || !!creditCustomer.value.trim())
    && (paymentMethod.value !== 'STAFF_MEAL' || !!selectedStaffId.value));
const saleDisabledReason = computed(() => busy.value ? 'Please wait for the current request to finish.'
    : !cart.value.length ? 'Choose at least one in-stock item.'
        : !cartValid.value ? 'Check each quantity against the available stock.'
            : paymentMethod.value === 'CASH' && Number(cashReceived.value ?? 0) < cartTotal.value ? 'Enter the full amount received before recording this cash sale.'
                : paymentMethod.value === 'MEAL_CARD' && !selectedMealCardId.value ? 'Select a meal card customer.'
                    : paymentMethod.value === 'MEAL_CARD' && Number(selectedMealCard.value?.balance ?? 0) < cartTotal.value ? 'The meal card does not have enough balance for these items.'
                        : paymentMethod.value === 'CREDIT' && !creditCustomer.value.trim() ? 'Enter the customer name for this credit sale.'
                            : paymentMethod.value === 'STAFF_MEAL' && !selectedStaffId.value ? 'Select the staff member who ate.' : '');
const canSell = computed(() => auth.role !== 'ACCOUNTANT' && date.value === today());
const salePaymentMethods = computed(() => props.section === 'restaurant' ? ['CASH','AIRTEL_MONEY','TNM_MPAMBA','BANK','CREDIT','MEAL_CARD','STAFF_MEAL','PAYCHANGU'] : ['CASH','AIRTEL_MONEY','TNM_MPAMBA','BANK','CREDIT','PAYCHANGU']);
const selectedMealCard = computed(() => mealCards.value.find(card => card.id === selectedMealCardId.value));
const selectedRestaurantStaff = computed(() => restaurantStaff.value.find(staff => staff.id === selectedStaffId.value));
function closePaymentScreen(){if(paymentPollTimer)clearInterval(paymentPollTimer);paymentPollTimer=undefined;paymentSession.value=null;cart.value=[];selectedMealCardId.value='';creditCustomer.value='';cashReceived.value=null;}
async function pollPayment(reference:string){try{const state=await api.get<{status:string}>(`${props.section}/payments/${encodeURIComponent(reference)}/status?business=${business.value}`,auth.token);if(state.status==='SUCCEEDED'){if(paymentPollTimer)clearInterval(paymentPollTimer);paymentPollTimer=undefined;if(paymentSession.value?.reference===reference){paymentSession.value.status='Payment confirmed. Sale recorded.';window.setTimeout(()=>{if(paymentSession.value?.reference===reference)closePaymentScreen();},1800);}cart.value=[];cashReceived.value=null;await load();}else if(state.status==='PROCESSING'){if(paymentSession.value?.reference===reference)paymentSession.value.status='Payment received. Confirming with PayChangu…';}else if(!['PENDING'].includes(state.status)){if(paymentSession.value?.reference===reference)paymentSession.value.status=`Payment ${state.status.toLowerCase()}.`;}}catch{if(paymentSession.value?.reference===reference)paymentSession.value.status='Cannot reach the payment service. Keep this screen open and do not charge the customer again while we retry.';}}
onUnmounted(()=>{if(paymentPollTimer)clearInterval(paymentPollTimer);});
watch(cartTotal, (total, previous) => {
    if (cashReceived.value === null || cashReceived.value === previous)
        cashReceived.value = total;
});
async function loadMealCards() {
    if (props.section !== 'restaurant') return;
    const requests: Promise<unknown>[] = [api.get(`/restaurant/meal-cards?business=${business.value}`, auth.token)];
    if (canManage.value) requests.push(api.get(`/restaurant/meal-cards/manage?business=${business.value}`, auth.token));
    const [available, managed] = await Promise.all(requests);
    mealCards.value = fromApi<MealCard[]>(available);
    managedMealCards.value = canManage.value ? fromApi<MealCard[]>(managed) : [];
    if (selectedMealCardId.value && !mealCards.value.some(card => card.id === selectedMealCardId.value)) selectedMealCardId.value = '';
}
async function loadRestaurantStaff() {
    if(props.section!=='restaurant')return;
    const requests:Promise<unknown>[]=[api.get(`/restaurant/staff?business=${business.value}`,auth.token)];
    if(canManage.value)requests.push(api.get(`/restaurant/staff/manage?business=${business.value}`,auth.token));
    const [active,managed]=await Promise.all(requests);
    restaurantStaff.value=fromApi<RestaurantStaff[]>(active);
    managedRestaurantStaff.value=canManage.value?fromApi<RestaurantStaff[]>(managed):[];
    if(selectedStaffId.value&&!restaurantStaff.value.some(staff=>staff.id===selectedStaffId.value))selectedStaffId.value='';
}
async function loadMealCardHistory(card:MealCard) {
    await run(async()=>{mealCardHistory.value=fromApi<MealCardHistory>(await api.get(`/restaurant/meal-cards/${card.id}/history?business=${business.value}`,auth.token));});
}
function editStaff(staff?:RestaurantStaff){
    staffEditId.value=staff?.id??'';
    staffDraft.value=staff?{name:staff.name,employeeCode:staff.employeeCode??'',position:staff.position,phone:staff.phone}:{name:'',employeeCode:'',position:'',phone:''};
}
async function saveStaff(){
    await run(async()=>{await api.post(`/restaurant/staff?business=${business.value}`,{...staffDraft.value,id:staffEditId.value||undefined},auth.token);staffDraft.value={name:'',employeeCode:'',position:'',phone:''};staffEditId.value='';await loadRestaurantStaff();});
}
async function removeStaff(staff:RestaurantStaff){
    if(!confirm(`Deactivate ${staff.name}? They will no longer be selectable for staff meals; existing meal bills will remain in history.`))return;
    await run(async()=>{await api.delete(`/restaurant/staff/${staff.id}?business=${business.value}`,auth.token);await loadRestaurantStaff();});
}
async function activateStaff(staff:RestaurantStaff){
    await run(async()=>{await api.post(`/restaurant/staff/${staff.id}/activate?business=${business.value}`,{},auth.token);await loadRestaurantStaff();});
}
async function addMealCard() {
    await run(async () => {
        await api.post(`/restaurant/meal-cards?business=${business.value}`, mealCardDraft.value, auth.token);
        mealCardDraft.value = { customerName: '', phone: '', balance: 0, periodMonths: 1 };
        await loadMealCards();
    });
}
function editMealCard(card: MealCard) { mealCardEdit.value = { id: card.id, customerName: card.customerName, phone: card.phone, balance: card.balance, expiresAt: card.expiresAt?.slice(0, 10) || today(), balanceReason: '' }; }
async function saveMealCard() {
    const draft = mealCardEdit.value;
    if (!draft) return;
    await run(async () => { await api.post(`/restaurant/meal-cards/${draft.id}?business=${business.value}`, draft, auth.token); mealCardEdit.value = null; await loadMealCards(); });
}
async function renewMealCard(card: MealCard) {
    if (!confirm(`Renew ${card.customerName}'s meal card for one month? The new expiry will extend from the later of today or the current expiry.`)) return;
    await run(async () => { await api.post(`/restaurant/meal-cards/${card.id}/renew?business=${business.value}`, { periodMonths: 1 }, auth.token); await loadMealCards(); });
}
async function deleteMealCard(card: MealCard) {
    if (!confirm(`Delete ${card.customerName}'s meal card? Its remaining balance is ${formatMWK(card.balance)}. It will be removed from POS and cannot be used again; old sales and funding records will remain in reports.`)) return;
    await run(async () => { await api.delete(`/restaurant/meal-cards/${card.id}?business=${business.value}`, auth.token); await loadMealCards(); });
}
watch([business, date], () => { cart.value = []; cashReceived.value = null; selectedStaffId.value='';productEditorOpen.value = false; stock.value = { productId: '', quantity: 0, notes: '' };stockAdjustment.value=null;stockSearch.value=''; stockEntryToReverse.value = null; salesReceiptsOpen.value = false; stockReceiptsOpen.value = false; if (props.section === 'restaurant') void loadMealCards(); });
watch(business, () => { if (props.section === 'restaurant') {void loadMealCards();void loadRestaurantStaff();} }, { immediate: true });
watch([tab, date], async ([activeTab]) => { if (activeTab === 'stock') { await run(load); await nextTick(); } });
function add(product: Product) {
    const line = cart.value.find(l => l.itemId === product.id);
    if (line) {
        if (line.quantity + 1 <= product.currentStock)
            line.quantity += 1;
    }
    else
        cart.value.push({ itemId: product.id, quantity: Math.min(1, product.currentStock) });
}
function goToCart() {
    cartForm.value?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
async function checkout() {
    await run(async () => {
        if (paymentMethod.value !== 'PAYCHANGU') {
            await sell(cart.value, paymentMethod.value, { mealCardId: paymentMethod.value === 'MEAL_CARD' ? selectedMealCardId.value : undefined, creditCustomer: paymentMethod.value === 'CREDIT' ? creditCustomer.value : undefined, staffId:paymentMethod.value==='STAFF_MEAL'?selectedStaffId.value:undefined });
        } else {
            const endpoint = props.section === 'restaurant'
                ? `/restaurant/payments/initiate?business=${business.value}`
                : '/grocery/payments/initiate?business=GROCERY';
            const initiated = await api.post<{ reference: string; checkout_url?: string; status: string }>(endpoint, {
                amount: cartTotal.value,
                items: cart.value,
            }, auth.token);
            if (!initiated.checkout_url) throw new Error('PayChangu did not return a checkout link.');
            const qrDataUrl=await QRCode.toDataURL(initiated.checkout_url,{width:520,margin:2,errorCorrectionLevel:'H'});
            paymentSession.value={reference:initiated.reference,checkoutUrl:initiated.checkout_url,qrDataUrl,status:'Waiting for customer to scan and complete payment…'};
            paymentPollTimer=setInterval(()=>void pollPayment(initiated.reference),3000);
            return;
        }
        cart.value = []; selectedMealCardId.value = '';selectedStaffId.value=''; creditCustomer.value = ''; cashReceived.value = null;
        await load(); if (props.section === 'restaurant') await loadMealCards();
    });
}
async function receive() { await run(async () => { await save('/stock', { ...stock.value, date: date.value }); stock.value.quantity = 0; stock.value.notes = ''; await load(); }); }
function editStock(product:Product){stockAdjustment.value={productId:product.id,quantity:product.currentStock,reason:''};}
async function saveStockAdjustment(){
    const draft=stockAdjustment.value;
    if(!draft||draft.quantity===null)return;
    await run(async()=>{await save('/stock/adjustments',{productId:draft.productId,quantity:draft.quantity,date:date.value,reason:draft.reason});stockAdjustment.value=null;await load();});
}
function selectStockProduct(product: Product) {
    stock.value.productId = product.id;
    stockSearch.value = '';
}
async function reverseStockEntry(reason: string) {
    const entry = stockEntryToReverse.value;
    if (!entry || !reason) return;
    await run(async () => {
        await api.post(`/${props.section}/stock/${entry.id}/reverse?business=${business.value}`, { reason }, auth.token);
        stockEntryToReverse.value = null;
        await load();
    });
}
function edit(product?: Product) { editedProduct.value = product; productEditorOpen.value = true; }
async function deleteProduct(product: Product) {
    if (confirm(`Delete ${product.name} from the active catalogue? Historical sales will be retained.`))
        await run(() => remove(product.id));
}
async function eraseSale(sale: Sale) {
    const key = prompt('Enter the manager erase key to remove this sale and restore stock:');
    if (!key) return;
    if (!confirm(`Permanently erase this ${formatMWK(sale.total)} sale? Its stock will be restored.`)) return;
    await run(async () => { await api.delete(`/${props.section}/sales/${sale.id}?business=${business.value}&key=${encodeURIComponent(key)}`, auth.token); await load(); });
}
function printReport(title: string) {
    const w = window.open('', '_blank'); if (!w) return;
    w.document.write(`<html><head><title>${title} · ${date.value}</title><style>body{font:14px Arial;margin:32px}h1{color:#1f5b4c}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:8px;border-bottom:1px solid #ddd}</style></head><body><h1>Good Morning · ${businessName(business.value)}</h1><h2>${title} · ${date.value}</h2>${document.querySelector('[data-print-report]')?.innerHTML ?? ''}</body></html>`); w.document.close(); w.focus(); w.print();
}
const soldToday = (id: string) => sales.value.filter(s => s.status === 'COMPLETED').flatMap(s => s.items).filter(i => i.itemId === id).reduce((n, i) => n + i.quantity, 0);
function setToday() { date.value = today(); }
function focusSearch() { document.querySelector<HTMLInputElement>('[data-product-search]')?.focus(); }
function sortConfiguredProducts(key: typeof configurationSort.value) {
    if (configurationSort.value === key)
        configurationDirection.value = configurationDirection.value === 'asc' ? 'desc' : 'asc';
    else {
        configurationSort.value = key;
        configurationDirection.value = 'asc';
    }
}
function searchShortcut(event: KeyboardEvent) {
    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey
        && !['INPUT', 'TEXTAREA', 'SELECT'].includes((event.target as HTMLElement)?.tagName ?? '')) {
        event.preventDefault();
        focusSearch();
    }
}
onMounted(() => window.addEventListener('keydown', searchShortcut));
onUnmounted(() => window.removeEventListener('keydown', searchShortcut));
</script>
<template>
  <div class="space-y-5">
    <div class="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h2 class="text-xl font-semibold">
          {{ businessName(business) }}
        </h2>
        <p class="mt-1 text-sm text-ink-muted">
          {{ section==='restaurant' ? 'Receive the day’s sellable items, then track quantities sold and remaining.' : 'Configure products, receive stock, and record sales.' }}
        </p>
      </div>
      <div class="flex flex-wrap items-end gap-3">
        <label class="field">
          Business date · {{ formatDisplayDate(date) }}
          <input v-model="date" class="input" type="date" :max="today()" :disabled="busy" />
        </label>
        <button type="button" class="btn-secondary" :disabled="busy || date===today()" @click="setToday">Today</button>
        <button class="btn-secondary self-end" :disabled="busy" @click="run(load)">
          Refresh
        </button>
      </div>
    </div>
    <p v-if="date !== today()" class="rounded-md border border-pending/40 bg-pending-light p-3 text-sm text-ink" role="status">Viewing past date {{ formatDisplayDate(date) }}. New sales are available for today only.</p>
    <p v-if="error" role="alert" class="error">
      {{ error }}
    </p>
    <p v-if="busy" role="status" class="text-sm text-ink-muted">
      Saving / loading…
    </p>
    <div v-if="tab==='sales'" class="grid gap-3 sm:grid-cols-2">
      <div v-if="tab==='sales'" class="panel">
        <p class="text-sm text-ink-muted">
          Sales revenue · {{ date }}
        </p>
        <p class="mt-2 text-2xl font-semibold">
          {{ formatMWK(revenue) }}
        </p>
      </div>
      <div class="panel">
        <p class="text-sm text-ink-muted">
          Transactions
        </p>
        <p class="mt-2 text-2xl font-semibold">
          {{ sales.length }}
        </p>
      </div>
    </div>
    <template v-if="tab==='sales'">
      <p v-if="!canSell" class="text-sm text-ink-muted">
        Viewing sales history. New sales can be recorded for today by managers and cashiers.
      </p>
      <div v-if="canSell" class="grid items-start gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(20rem,0.85fr)]">
        <section class="panel space-y-3">
          <label class="field">
            Find item
            <input v-model="search" data-product-search class="input" placeholder="Search configured products · /" aria-label="Search configured products" />
          </label>
          <div class="grid gap-2 sm:grid-cols-2">
            <button v-for="product in filtered" :key="product.id" class="btn-secondary text-left" :disabled="busy || product.currentStock<=0" @click="add(product)">
              <span class="block font-semibold">
                {{ product.name }}
              </span>
              <span class="block">
                {{ formatMWK(product.sellingPrice) }} / {{ product.unit }}
              </span>
              <span class="text-xs text-ink-muted">
                {{ product.currentStock }} available
              </span>
            </button>
          </div>
          <div v-if="products.length && !filtered.length" class="rounded-md border border-dashed border-line bg-paper p-4 text-sm text-ink-muted">
            No items match “{{ search }}”. Change the search to see other products.
          </div>
          <div v-if="!products.length" class="rounded-md border border-dashed border-line bg-paper p-4 text-sm text-ink-muted">
            <p>No sellable items are available yet. Add an item, then receive stock.</p>
            <router-link class="btn-secondary mt-3" :to="{ path: route.path, query: { ...route.query, tab: 'configuration' } }">Open Configuration</router-link>
            <router-link class="btn-tertiary mt-3" :to="{ path: route.path, query: { ...route.query, tab: 'stock' } }">Open Stock</router-link>
          </div>
        </section>
        <form ref="cartForm" class="panel scroll-mt-4 space-y-3 xl:sticky xl:top-4" @submit.prevent="checkout">
          <h3 class="font-semibold">
            Current sale
          </h3>
          <div v-for="(line,index) in cart" :key="line.itemId" class="flex items-end gap-2">
            <label class="field flex-1">
              {{ lineProduct(line.itemId)?.name }}
              <input v-model.number="line.quantity" class="input" type="number" :min="section === 'grocery' ? 1 : 0.01" :step="section === 'grocery' ? 1 : 0.01" :max="lineProduct(line.itemId)?.currentStock" required />
            </label>
            <button type="button" class="btn-secondary" :disabled="busy" @click="cart.splice(index,1)">
              Remove
            </button>
          </div>
          <p v-if="!cart.length" class="text-sm text-ink-muted">
            Select an item to start a sale.
          </p>
          <fieldset class="space-y-2"><legend class="text-sm font-medium">Payment method</legend><div class="grid grid-cols-2 gap-2 sm:grid-cols-3"> <button v-for="m in salePaymentMethods" :key="m" type="button" class="min-h-11 rounded-md border px-3 text-sm font-medium" :class="paymentMethod===m ? 'border-primary bg-primary-light text-primary-dark' : 'border-line bg-surface'" :aria-pressed="paymentMethod===m" @click="paymentMethod=m as PaymentMethod">{{ m === 'CREDIT' ? 'Credit' : m === 'MEAL_CARD' ? 'Meal card' : m === 'STAFF_MEAL' ? 'Staff meal' : m.replaceAll('_',' ') }}</button></div></fieldset>
          <label v-if="paymentMethod === 'CREDIT'" class="field">Customer name for credit
            <input v-model="creditCustomer" class="input" required maxlength="500" placeholder="Who will pay later?">
          </label>
          <template v-if="paymentMethod === 'MEAL_CARD'">
            <label class="field">Meal card customer
              <select v-model="selectedMealCardId" class="input" required>
                <option value="">Select customer</option>
                <option v-for="card in mealCards" :key="card.id" :value="card.id">{{ card.customerName }} · balance {{ formatMWK(card.balance) }}</option>
              </select>
            </label>
            <p v-if="selectedMealCard" class="text-sm text-ink-muted">The meal card will be charged {{ formatMWK(cartTotal) }} for the products in this cart. Remaining balance: {{ formatMWK(selectedMealCard.balance) }}.</p>
          </template>
          <label v-if="paymentMethod === 'STAFF_MEAL'" class="field">Staff member who ate
            <select v-model="selectedStaffId" class="input" required>
              <option value="">Select staff member</option>
              <option v-for="staff in restaurantStaff" :key="staff.id" :value="staff.id">{{ staff.name }}{{ staff.employeeCode ? ` · ${staff.employeeCode}` : '' }}</option>
            </select>
          </label>
          <p v-if="paymentMethod === 'STAFF_MEAL'" class="text-sm text-ink-muted">This records the selected items as a staff meal bill owed by the employee. Record repayment from Payment history when paid.</p>
          <template v-if="paymentMethod === 'PAYCHANGU'">
            <p class="text-sm text-ink-muted">Show the customer a QR code to scan. They can choose any payment method available in PayChangu checkout.</p>
          </template>
          <div class="rounded-md bg-paper p-3">
            <p class="text-sm text-ink-muted">Amount due</p>
            <p class="tabular text-2xl font-semibold">
            {{ formatMWK(cartTotal) }}
            </p>
          </div>
          <template v-if="paymentMethod==='CASH'">
            <label class="field">Cash received (MWK)
              <input v-model.number="cashReceived" class="input" type="number" min="0" step="0.01" inputmode="decimal" />
            </label>
            <p v-if="cashStillDue" class="rounded bg-pending-light p-2 text-sm font-medium text-ink" role="status">Still due: {{ formatMWK(cashStillDue) }}</p>
            <p v-else class="text-sm font-medium">Change: {{ formatMWK(cashChange) }}</p>
          </template>
          <p v-if="!canSubmitSale" class="text-sm text-ink-muted" role="status">{{ saleDisabledReason }}</p>
          <button class="btn w-full" :disabled="!canSubmitSale">
            {{ paymentMethod === 'PAYCHANGU' ? 'Show payment QR' : 'Record sale' }}
          </button>
        </form>
      </div>
      <section class="panel space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2"><h3 class="font-semibold">Sale receipts · {{ date }} ({{ sales.length }})</h3><button type="button" class="btn-secondary" :aria-expanded="salesReceiptsOpen" @click="salesReceiptsOpen=!salesReceiptsOpen">{{ salesReceiptsOpen ? 'Hide sale receipts' : 'View sale receipts' }}</button></div>
        <div v-if="salesReceiptsOpen" class="space-y-3">
        <div class="flex justify-end"><button type="button" class="btn-secondary" @click="printReport('Daily sales')">Print receipts</button></div>
        <div class="overflow-x-auto" data-print-report>
          <table class="data-table">
            <thead>
              <tr>
                <th>
                  Time
                </th>
                <th>
                  Items
                </th>
                <th>
                  Total
                </th>
                <th>
                  Payment
                </th>
                <th>
                  Cashier
                </th>
                <th v-if="canManage">Action</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="sale in sales" :key="sale.id">
                <td>
                  {{ sale.time }}
                </td>
                <td>
                  {{ sale.items.map(i=>`${i.name} × ${i.quantity}`).join(', ') }}
                </td>
                <td>
                  {{ formatMWK(sale.total) }}
                </td>
                <td>
                  {{ sale.paymentMethod.replaceAll('_',' ') }}
                </td>
                <td>
                  {{ sale.cashier }}
                </td>
                <td v-if="canManage"><button class="btn-secondary text-danger" :disabled="busy" @click="eraseSale(sale)">Erase</button></td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="!sales.length" class="text-sm text-ink-muted">
          No sales for this date.
        </p>
        </div>
      </section>
      <button
        v-if="canSell && cartItemCount && !paymentSession"
        type="button"
        class="fixed bottom-5 right-5 z-20 flex h-14 w-14 items-center justify-center rounded-full bg-primary text-white shadow-lg ring-2 ring-white transition hover:bg-primary-dark focus:outline-none focus:ring-4 focus:ring-primary/30 xl:hidden"
        :aria-label="`Go to cart, ${cartItemCount} ${cartItemCount === 1 ? 'product' : 'products'} selected`"
        title="Go to cart"
        @click="goToCart"
      >
        <svg aria-hidden="true" class="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 3h2l2.2 11.1a2 2 0 0 0 2 1.6h8.9a2 2 0 0 0 2-1.6L21 8H6" />
          <circle cx="10" cy="20" r="1" />
          <circle cx="18" cy="20" r="1" />
        </svg>
        <span aria-hidden="true" class="absolute -right-1 -top-1 flex min-h-6 min-w-6 items-center justify-center rounded-full bg-white px-1 text-xs font-bold leading-none text-primary shadow">{{ cartItemCount }}</span>
        <span class="sr-only">{{ cartItemCount }} {{ cartItemCount === 1 ? 'product' : 'products' }} selected</span>
      </button>
    </template>
    <template v-else-if="tab==='payment-history'">
      <TradingPaymentHistory :section="section" :business="business" />
    </template>
    <template v-else-if="tab==='credits'">
      <TradingPaymentHistory :section="section" :business="business" credits-only />
    </template>
    <template v-else-if="tab==='stock'">
      <p class="text-sm text-ink-muted">
          Stock carries forward from the previous day after recorded sales. Enter only new deliveries or additional quantities received today.
      </p>
      <form v-if="canManage" class="panel space-y-4" @submit.prevent="receive">
        <div>
          <h3 class="font-semibold">Receive stock · {{ formatDisplayDate(date) }}</h3>
          <p class="mt-1 text-sm text-ink-muted">Enter a delivery or additional quantity; stock carries forward from prior dates.</p>
        </div>
        <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <div class="field relative">
            <label for="stock-item-search">Search and select an item</label>
            <input id="stock-item-search" v-model="stockSearch" class="input" type="search" autocomplete="off" placeholder="Start typing a product name" aria-label="Search stock items" :aria-expanded="Boolean(stockSearch.trim())" aria-controls="stock-item-suggestions" />
            <div v-if="stockSearch.trim()" id="stock-item-suggestions" class="absolute z-20 mt-1 max-h-60 w-full overflow-y-auto rounded-md border border-line bg-white p-1 shadow-lg" role="listbox" aria-label="Matching stock items">
              <button v-for="p in stockProducts" :key="p.id" type="button" class="flex w-full items-center justify-between gap-3 rounded px-3 py-2 text-left hover:bg-paper focus:bg-paper focus:outline-none" role="option" :aria-selected="stock.productId === p.id" @click="selectStockProduct(p)">
                <span class="min-w-0"><span class="block truncate font-medium">{{ p.name }}</span><span class="block text-xs text-ink-muted">{{ p.category || 'Uncategorised' }} · {{ p.unit }}</span></span>
                <span class="shrink-0 text-xs text-ink-muted">{{ p.currentStock }} {{ p.unit }} now</span>
              </button>
              <p v-if="!stockProducts.length" class="px-3 py-2 text-sm text-ink-muted">No items match “{{ stockSearch }}”.</p>
            </div>
            <p v-if="selectedStockProduct" class="mt-1 text-sm text-ink-muted">Selected: <strong class="text-ink">{{ selectedStockProduct.name }}</strong> · {{ selectedStockProduct.unit }}</p>
          </div>
          <label class="field">
            Quantity received <span v-if="selectedStockProduct">({{ selectedStockProduct.unit }})</span>
            <input v-model.number="stock.quantity" class="input" type="number" min="0.01" step="0.01" required />
          </label>
          <label class="field sm:col-span-2">
            Notes / transaction details
            <input v-model="stock.notes" class="input" maxlength="2000" />
          </label>
        </div>
        <div v-if="selectedStockProduct" class="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-md bg-paper p-3 text-sm">
          <span>Current stock on {{ formatDisplayDate(date) }}: <strong class="tabular">{{ selectedStockProduct.currentStock }} {{ selectedStockProduct.unit }}</strong></span>
          <span>After receipt: <strong class="tabular">{{ stockAfterReceipt }} {{ selectedStockProduct.unit }}</strong></span>
        </div>
        <div class="flex justify-end">
          <button class="btn" :disabled="busy || !stock.productId || Number(stock.quantity) <= 0">Receive stock</button>
        </div>
      </form>
      <form v-if="canManage && stockAdjustment" class="panel space-y-3" @submit.prevent="saveStockAdjustment">
        <div><h3 class="font-semibold">Edit stock · {{ products.find(p=>p.id===stockAdjustment?.productId)?.name }}</h3><p class="text-sm text-ink-muted">Set the physical quantity on {{ formatDisplayDate(date) }}. This creates a correction entry and preserves the stock history.</p></div>
        <div class="grid gap-3 sm:grid-cols-2">
          <label class="field">New quantity on hand<input v-model.number="stockAdjustment.quantity" class="input" type="number" min="0" :step="section==='grocery' ? 1 : 0.01" required></label>
          <label class="field">Reason for correction<input v-model="stockAdjustment.reason" class="input" maxlength="500" required placeholder="For example: physical stock count"></label>
        </div>
        <div class="flex justify-end gap-2"><button type="button" class="btn-secondary" :disabled="busy" @click="stockAdjustment=null">Cancel</button><button class="btn" :disabled="busy || stockAdjustment.quantity===null">{{ busy ? 'Saving…' : 'Save stock correction' }}</button></div>
      </form>
      <div class="overflow-x-auto">
        <table class="data-table">
          <thead>
            <tr>
              <th>
                Item
              </th>
              <th>
                Unit
              </th>
              <th>
                {{ section==='restaurant' ? 'Received today' : 'Total received to date' }}
              </th>
              <th>
                Sold on date
              </th>
              <th>
                Remaining
              </th>
              <th v-if="canManage">Action</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in products" :key="p.id">
              <td>
                {{ p.name }}
              </td>
              <td>
                {{ p.unit }}
              </td>
              <td>
                {{ p.received }}
              </td>
              <td>
                {{ soldToday(p.id) }}
              </td>
              <td :class="p.currentStock<=p.lowStockLevel ? 'text-danger' : ''">
                <span class="tabular">{{ p.currentStock }} {{ p.unit }}</span>
                <span v-if="p.currentStock<=p.lowStockLevel" class="ml-2 inline-flex rounded bg-pending-light px-2 py-0.5 text-xs font-medium text-pending">Low stock</span>
              </td>
              <td v-if="canManage"><button type="button" class="btn-secondary" :disabled="busy" @click="editStock(p)">Edit stock</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="!products.length" class="panel text-sm text-ink-muted">
        No configured items yet. Add items in Configuration before receiving stock.
        <router-link class="ml-1 font-medium text-primary underline" :to="{ path: route.path, query: { ...route.query, tab: 'configuration' } }">Open Configuration</router-link>
      </p>
      <section class="panel">
        <div class="flex flex-wrap items-center justify-between gap-2"><h3 class="font-semibold">Stock receipts · {{ date }} ({{ entries.length }})</h3><button type="button" class="btn-secondary" :aria-expanded="stockReceiptsOpen" @click="stockReceiptsOpen=!stockReceiptsOpen">{{ stockReceiptsOpen ? 'Hide receipts' : 'View stock receipts' }}</button></div>
        <div v-if="stockReceiptsOpen" class="mt-3 space-y-3">
        <div class="flex justify-end"><button type="button" class="btn-secondary" @click="printReport('Stock receipts')">Print receipts</button></div>
        <div v-for="e in entries" :key="e.id" class="flex flex-wrap items-center justify-between gap-3 border-b border-line py-2 text-sm last:border-0">
          <div>
            <p class="font-medium">{{ e.name }} · {{ e.quantity }}</p>
            <p class="text-xs text-ink-muted">{{ e.notes || 'No notes' }}<span v-if="e.reversedAt"> · Reversed {{ formatDisplayDateTime(e.reversedAt) }}<span v-if="e.reversedByName"> by {{ e.reversedByName }}</span> · {{ e.reversalReason }}</span></p>
          </div>
          <button v-if="canManage && !e.reversedAt" type="button" class="btn-secondary" :disabled="busy" @click="stockEntryToReverse=e">Reverse receipt</button>
          <span v-else-if="e.reversedAt" class="rounded bg-paper px-2 py-1 text-xs font-medium text-ink-muted">Reversed</span>
        </div>
        <p v-if="!entries.length" class="text-sm text-ink-muted">
          No stock received for this date.
        </p>
        </div>
      </section>
      <section v-if="adjustments.length" class="panel space-y-3">
        <h3 class="font-semibold">Stock corrections · {{ formatDisplayDate(date) }}</h3>
        <div v-for="adjustment in adjustments" :key="adjustment.id" class="flex flex-wrap items-center justify-between gap-3 border-b border-line py-2 text-sm last:border-0">
          <div><p class="font-medium">{{ adjustment.name }} · {{ adjustment.quantityDelta > 0 ? '+' : '' }}{{ adjustment.quantityDelta }}</p><p class="text-xs text-ink-muted">{{ adjustment.reason }} · Recorded by {{ adjustment.recordedByName || 'System' }}</p></div>
        </div>
      </section>
    </template>
    <template v-else-if="tab==='meal-cards' && section==='restaurant'">
      <section class="panel space-y-4">
        <div><h3 class="font-semibold">Restaurant meal cards</h3><p class="text-sm text-ink-muted">Register prepaid customers and choose how many months the card is valid. Each sale deducts the price of the products selected at POS. Expired cards cannot be used until renewed.</p></div>
        <form v-if="canManage" class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" @submit.prevent="addMealCard">
          <label class="field">Customer name<input v-model="mealCardDraft.customerName" class="input" required maxlength="500"></label>
          <label class="field">Phone<input v-model="mealCardDraft.phone" class="input" maxlength="100"></label>
          <label class="field">Amount paid in advance (MWK)<input v-model.number="mealCardDraft.balance" class="input" type="number" min="0" step="0.01" required></label>
          <label class="field">Valid for (months)<input v-model.number="mealCardDraft.periodMonths" class="input" type="number" min="1" max="24" step="1" required></label>
          <button class="btn sm:col-span-2 lg:col-span-4" :disabled="busy">Add prepaid customer</button>
        </form>
        <p v-else class="text-sm text-ink-muted">Ask a manager to register meal card customers.</p>
        <div class="overflow-x-auto"><table class="data-table"><thead><tr><th>Customer</th><th>Phone</th><th>Prepaid balance</th><th>Valid through</th><th>Eating history</th><th v-if="canManage">Actions</th></tr></thead><tbody><tr v-for="card in (canManage ? managedMealCards : mealCards)" :key="card.id"><td>{{ card.customerName }}</td><td>{{ card.phone || '—' }}</td><td>{{ formatMWK(card.balance) }}</td><td><span :class="card.expiresAt && card.expiresAt < today() ? 'text-danger' : ''">{{ card.expiresAt ? formatDisplayDate(card.expiresAt.slice(0,10)) : 'No expiry' }}</span><span v-if="card.expiresAt && card.expiresAt < today()" class="ml-1 text-xs text-danger">Expired</span></td><td><button type="button" class="btn-secondary" :disabled="busy" @click="loadMealCardHistory(card)">View history</button></td><td v-if="canManage"><div class="flex flex-wrap gap-1"><button type="button" class="btn-secondary" :disabled="busy" @click="editMealCard(card)">Edit</button><button type="button" class="btn-secondary" :disabled="busy" @click="renewMealCard(card)">Renew 1 month</button><button type="button" class="btn-secondary" :disabled="busy" @click="deleteMealCard(card)">Delete</button></div></td></tr></tbody></table></div>
        <p v-if="!(canManage ? managedMealCards : mealCards).length" class="text-sm text-ink-muted">No meal card customers for this restaurant.</p>
      </section>
      <FormModal v-if="mealCardEdit" title="Edit meal card customer" :busy="busy" @close="mealCardEdit=null">
        <form class="grid gap-3 sm:grid-cols-2" @submit.prevent="saveMealCard">
          <label class="field">Customer name<input v-model="mealCardEdit.customerName" class="input" required maxlength="500"></label>
          <label class="field">Phone<input v-model="mealCardEdit.phone" class="input" maxlength="100"></label>
          <label class="field">Current prepaid balance (MWK)<input v-model.number="mealCardEdit.balance" class="input" type="number" min="0" step="0.01" required></label>
          <label class="field sm:col-span-2">Valid through<input v-model="mealCardEdit.expiresAt" class="input" type="date" required></label>
          <label class="field sm:col-span-2">Balance adjustment reason <span class="text-xs text-ink-muted">(required only when changing the balance)</span><input v-model="mealCardEdit.balanceReason" class="input" maxlength="500" placeholder="For example: correcting a data entry mistake"></label>
          <p class="sm:col-span-2 text-xs text-ink-muted">Balance corrections are kept in an adjustment log and do not count as new cash income.</p>
          <div class="sm:col-span-2 flex justify-end gap-2"><button type="button" class="btn-secondary" :disabled="busy" @click="mealCardEdit=null">Cancel</button><button class="btn" :disabled="busy">{{ busy ? 'Saving…' : 'Save changes' }}</button></div>
        </form>
      </FormModal>
      <FormModal v-if="mealCardHistory" :title="`${mealCardHistory.customer} · Eating history`" :busy="busy" @close="mealCardHistory=null">
        <div class="space-y-3"><p class="text-sm text-ink-muted">Recorded restaurant purchases charged to this meal card.</p><div v-for="sale in mealCardHistory.history" :key="sale.id" class="rounded-md border border-line p-3"><div class="flex flex-wrap justify-between gap-2"><strong>{{ formatDisplayDate(sale.date) }} · {{ sale.time }}</strong><strong>{{ formatMWK(sale.total) }}</strong></div><ul class="mt-2 text-sm"><li v-for="(item,index) in sale.items" :key="index">{{ item.quantity }} × {{ item.name }} · {{ formatMWK(item.unitPrice) }}</li></ul><p class="mt-1 text-xs text-ink-muted">Served by {{ sale.cashier }}</p></div><p v-if="!mealCardHistory.history.length" class="text-sm text-ink-muted">No meal card purchases recorded yet.</p></div>
      </FormModal>
    </template>
    <template v-else-if="tab==='staff-meals' && section==='restaurant'">
      <section class="panel space-y-4">
        <div><h3 class="font-semibold">Restaurant working staff</h3><p class="text-sm text-ink-muted">Register staff here before recording meals against their account. Each staff meal is billed from the products and quantities selected at POS.</p></div>
        <form v-if="canManage" class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" @submit.prevent="saveStaff">
          <label class="field">Staff name<input v-model="staffDraft.name" class="input" required maxlength="300"></label>
          <label class="field">Staff / payroll number<input v-model="staffDraft.employeeCode" class="input" maxlength="80"></label>
          <label class="field">Position<input v-model="staffDraft.position" class="input" maxlength="120"></label>
          <label class="field">Phone<input v-model="staffDraft.phone" class="input" maxlength="100"></label>
          <div class="flex gap-2 sm:col-span-2 lg:col-span-4"><button class="btn" :disabled="busy">{{ staffEditId ? 'Save staff details' : 'Add staff member' }}</button><button v-if="staffEditId" type="button" class="btn-secondary" :disabled="busy" @click="editStaff()">Cancel edit</button></div>
        </form>
        <p v-else class="text-sm text-ink-muted">Ask a restaurant manager to register staff members.</p>
        <div class="overflow-x-auto"><table class="data-table"><thead><tr><th>Name</th><th>Staff number</th><th>Position</th><th>Phone</th><th v-if="canManage">Outstanding staff meals</th><th v-if="canManage">Status</th><th v-if="canManage">Actions</th></tr></thead><tbody><tr v-for="staff in (canManage ? managedRestaurantStaff : restaurantStaff)" :key="staff.id"><td>{{ staff.name }}</td><td>{{ staff.employeeCode || '—' }}</td><td>{{ staff.position || '—' }}</td><td>{{ staff.phone || '—' }}</td><td v-if="canManage" class="font-semibold">{{ formatMWK(staff.outstandingBalance || 0) }}</td><td v-if="canManage">{{ staff.active ? 'Active' : 'Inactive' }}</td><td v-if="canManage"><div class="flex gap-2"><button type="button" class="btn-secondary" :disabled="busy" @click="editStaff(staff)">Edit</button><button v-if="staff.active" type="button" class="btn-secondary" :disabled="busy" @click="removeStaff(staff)">Deactivate</button><button v-else type="button" class="btn-secondary" :disabled="busy" @click="activateStaff(staff)">Reactivate</button></div></td></tr></tbody></table></div>
        <p v-if="!(canManage ? managedRestaurantStaff : restaurantStaff).length" class="text-sm text-ink-muted">No active staff registered for this restaurant branch.</p>
      </section>
    </template>
    <template v-else-if="tab==='configuration' && canManage">
      <section class="panel space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 class="font-semibold">Configured items <span class="text-sm font-normal text-ink-muted">({{ configuredProducts.length }} shown)</span></h3>
            <p class="mt-1 text-sm text-ink-muted">Search by item, category, or unit. Select a column heading to sort.</p>
          </div>
          <button class="btn" :disabled="busy" @click="edit()">Add item</button>
        </div>
        <div class="flex flex-wrap gap-3">
          <label class="field min-w-56 flex-1">Search items
            <input v-model="configurationSearch" class="input" type="search" placeholder="Name, category, or unit" />
          </label>
          <label class="field min-w-48">Category
            <select v-model="configurationCategory" class="input"><option value="">All categories</option><option v-for="category in categories" :key="category" :value="category">{{ category }}</option></select>
          </label>
        </div>
      <div class="overflow-x-auto">
        <table class="data-table">
          <thead>
            <tr>
              <th :aria-sort="configurationSort==='name' ? (configurationDirection==='asc' ? 'ascending' : 'descending') : 'none'"><button type="button" class="font-semibold" @click="sortConfiguredProducts('name')">Name <span v-if="configurationSort==='name'" aria-hidden="true">{{ configurationDirection==='asc' ? '↑' : '↓' }}</span></button></th>
              <th :aria-sort="configurationSort==='category' ? (configurationDirection==='asc' ? 'ascending' : 'descending') : 'none'"><button type="button" class="font-semibold" @click="sortConfiguredProducts('category')">Category <span v-if="configurationSort==='category'" aria-hidden="true">{{ configurationDirection==='asc' ? '↑' : '↓' }}</span></button></th>
              <th :aria-sort="configurationSort==='unit' ? (configurationDirection==='asc' ? 'ascending' : 'descending') : 'none'"><button type="button" class="font-semibold" @click="sortConfiguredProducts('unit')">Unit <span v-if="configurationSort==='unit'" aria-hidden="true">{{ configurationDirection==='asc' ? '↑' : '↓' }}</span></button></th>
              <th :aria-sort="configurationSort==='sellingPrice' ? (configurationDirection==='asc' ? 'ascending' : 'descending') : 'none'"><button type="button" class="font-semibold" @click="sortConfiguredProducts('sellingPrice')">Selling price <span v-if="configurationSort==='sellingPrice'" aria-hidden="true">{{ configurationDirection==='asc' ? '↑' : '↓' }}</span></button></th>
              <th :aria-sort="configurationSort==='buyingPrice' ? (configurationDirection==='asc' ? 'ascending' : 'descending') : 'none'"><button type="button" class="font-semibold" @click="sortConfiguredProducts('buyingPrice')">Order price <span v-if="configurationSort==='buyingPrice'" aria-hidden="true">{{ configurationDirection==='asc' ? '↑' : '↓' }}</span></button></th>
              <th>
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in configuredProducts" :key="p.id">
              <td>
                {{ p.name }}
              </td>
              <td>
                {{ p.category }}
              </td>
              <td>
                {{ p.unit }}
              </td>
              <td>
                {{ formatMWK(p.sellingPrice) }}
              </td>
              <td>
                {{ formatMWK(p.buyingPrice) }}
              </td>
              <td class="space-x-2">
                <button class="btn-secondary" :disabled="busy" @click="edit(p)">
                  Edit
                </button>
                <button class="btn-destructive" :disabled="busy" @click="deleteProduct(p)">
                  Delete
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
        <p v-if="products.length && !configuredProducts.length" class="rounded-md border border-dashed border-line bg-paper p-4 text-sm text-ink-muted">No items match these filters. Clear search or choose another category.</p>
        <div v-if="!products.length" class="rounded-md border border-dashed border-line bg-paper p-5 text-sm text-ink-muted">
          <p class="font-semibold text-ink">No items configured for {{ businessName(business) }}.</p>
          <p class="mt-1">Add a sellable item with its unit and prices. Then receive stock before recording sales.</p>
          <button type="button" class="btn mt-3" :disabled="busy" @click="edit()">Add first item</button>
        </div>
      </section>
    </template>
    <ProductEditorModal v-if="productEditorOpen" :product="editedProduct" :section="section" :business="business" @close="productEditorOpen=false" @saved="run(load)" />
    <ReasonModal v-if="stockEntryToReverse" title="Reverse stock receipt" :description="`This will remove ${stockEntryToReverse.quantity} units of ${stockEntryToReverse.name} from stock history. The reversal is recorded and cannot be deleted.`" :busy="busy" :error="error" @close="stockEntryToReverse=null" @submit="reverseStockEntry" />
    <div v-if="paymentSession" class="fixed inset-0 z-[100] flex items-center justify-center bg-ink/70 p-3 sm:p-6" role="dialog" aria-modal="true" aria-labelledby="payment-qr-title">
      <section class="w-full max-w-xl space-y-4 rounded-xl bg-surface p-5 text-center shadow-2xl sm:p-7">
        <div class="flex justify-end"><button type="button" class="btn-secondary" @click="closePaymentScreen">Cancel / serve next customer</button></div>
        <h2 id="payment-qr-title" class="text-2xl font-bold">Scan to pay {{ formatMWK(cartTotal) }}</h2>
        <p class="text-sm text-ink-muted">Scan this QR code with a phone camera. Choose a payment option and complete payment in PayChangu.</p>
        <img :src="paymentSession.qrDataUrl" alt="QR code for PayChangu checkout" class="mx-auto aspect-square w-full max-w-sm rounded bg-white p-2" />
        <p class="font-medium" role="status">{{ paymentSession.status }}</p>
        <p class="text-xs text-ink-muted">Sale is recorded only after PayChangu confirms payment. Closing this screen leaves the payment pending; a later successful payment will still be recorded.</p>
        <a class="text-sm text-primary underline" :href="paymentSession.checkoutUrl" target="_blank" rel="noopener noreferrer">Open payment link on this device</a>
      </section>
    </div>
  </div>
</template>
