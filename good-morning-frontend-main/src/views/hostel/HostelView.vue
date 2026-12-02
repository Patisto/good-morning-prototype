<script setup lang="ts">
import { computed, ref, onMounted, watch } from 'vue';
import { useHostelStore } from '@/stores/hostel';
import { useAuthStore } from '@/stores/auth';
import { useRoute } from 'vue-router';
import RentPayments from '@/components/management/RentPayments.vue';
import HostelPaymentHistory from '@/components/management/HostelPaymentHistory.vue';
import HostelShareLinks from '@/components/management/HostelShareLinks.vue';
import RoomConfiguration from '@/components/management/RoomConfiguration.vue';
import FormModal from '@/components/ui/FormModal.vue';
import { useTask } from '@/composables/useTask';
import { downloadAgreement } from '@/lib/accommodation-agreement';
import StatusPill from '@/components/ui/StatusPill.vue';
import SearchInput from '@/components/ui/SearchInput.vue';
import { api, fromApi } from '@/lib/api';
import { formatMWK, today } from '@/types';
import type { Room, Tenant } from '@/types';
type TenantDraft = Omit<Tenant, 'id'>;
const hostel = useHostelStore();
const auth = useAuthStore();
const route = useRoute();
const tab = ref(String(route.query.tab || 'rooms'));
watch(() => route.query.tab, value => { tab.value = String(value || 'rooms'); });
const unitFilter = ref('');
const roomStatusFilter = ref<'ALL' | 'VACANT' | 'PARTIAL' | 'OCCUPIED'>('ALL');
const { busy, error, run } = useTask();
onMounted(() => run(async () => { await hostel.hydrate(); if (canManage.value) await loadApplications(); }));
const search = ref('');
const selectedRoom = ref<Room | null>(null);
const selectedTenant = ref<Tenant | null>(null);
const editing = ref(false);
const savingError = ref('');
type TenantApplication={id:string;applicant:Record<string,unknown>;preferredRoomId:string|null;status:'PENDING'|'APPROVED'|'DENIED';agreementAcceptedAt:string;agreementSignature:string;createdAt:string};
const applications=ref<TenantApplication[]>([]), applicationRooms=ref<Record<string,string>>({});
const selectedApplicationIds=ref<string[]>([]);
const publicRegistrationUrl=`${window.location.origin}/hostel/register`;
const configuredPaymentUrl=import.meta.env.VITE_PAYMENT_URL?.trim();
const localAppHost=['localhost','127.0.0.1','::1'].includes(window.location.hostname);
const localPaymentUrl=!!configuredPaymentUrl && /^https?:\/\/(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?(?:\/|$)/i.test(configuredPaymentUrl);
const paymentUrlBase=localPaymentUrl&&!localAppHost?'https://pay.goodmorningmw.online/':configuredPaymentUrl|| (localAppHost?'http://localhost:5174/':'https://pay.goodmorningmw.online/');
const publicRentPaymentUrl=`${paymentUrlBase.replace(/\/+$/,'')}/`;
const copiedRegistrationLink=ref(false), applicationSearch=ref(''), applicationStatusFilter=ref<'ALL'|'PENDING'|'APPROVED'|'DENIED'>('PENDING');
const pendingApplications=computed(()=>applications.value.filter(a=>a.status==='PENDING'));
const applicationCounts=computed(()=>({ALL:applications.value.length,PENDING:pendingApplications.value.length,APPROVED:applications.value.filter(a=>a.status==='APPROVED').length,DENIED:applications.value.filter(a=>a.status==='DENIED').length}));
const filteredApplications=computed(()=>applications.value.filter(application=>{
    const matchesStatus=applicationStatusFilter.value==='ALL'||application.status===applicationStatusFilter.value;
    const applicant=application.applicant;
    const query=applicationSearch.value.trim().toLowerCase();
    const matchesSearch=!query||[applicant.firstName,applicant.middleName,applicant.lastName,applicant.phone,applicant.email,applicant.institution,applicant.regNumber].some(value=>String(value??'').toLowerCase().includes(query));
    return matchesStatus&&matchesSearch;
}));
const visiblePendingApplicationIds=computed(()=>filteredApplications.value.filter(application=>application.status==='PENDING').map(application=>application.id));
const selectedPendingApplicationIds=computed(()=>selectedApplicationIds.value.filter(id=>pendingApplications.value.some(application=>application.id===id)));
async function loadApplications(){applications.value=fromApi<TenantApplication[]>(await api.get('/hostel/applications',auth.token));}
async function copyRegistrationLink(){try{await navigator.clipboard.writeText(publicRegistrationUrl);copiedRegistrationLink.value=true;window.setTimeout(()=>copiedRegistrationLink.value=false,2500);}catch{const input=document.createElement('textarea');input.value=publicRegistrationUrl;input.style.position='fixed';input.style.opacity='0';document.body.append(input);input.select();document.execCommand('copy');input.remove();copiedRegistrationLink.value=true;window.setTimeout(()=>copiedRegistrationLink.value=false,2500);}}
async function reviewApplication(application:TenantApplication,decision:'approve'|'deny'){await run(async()=>{if(decision==='approve') await api.post(`/hostel/applications/${application.id}/approve`,{roomId:applicationRooms.value[application.id]||application.preferredRoomId||undefined},auth.token);else await api.post(`/hostel/applications/${application.id}/deny`,{},auth.token);await Promise.all([hostel.hydrate(),loadApplications()]);});}
async function approveAll(){if(!confirm('Approve all pending applications? Each applicant will be assigned their preferred available room or the next available room.'))return;await run(async()=>{await api.post('/hostel/applications/approve-all',{},auth.token);await Promise.all([hostel.hydrate(),loadApplications()]);});}
function selectVisiblePending(){selectedApplicationIds.value=[...visiblePendingApplicationIds.value];}
async function approveSelected(){const ids=[...selectedPendingApplicationIds.value];if(!ids.length)return;if(!confirm(`Approve ${ids.length} selected application${ids.length===1?'':'s'}? Each applicant will be assigned their preferred room, selected room, or the next available room.`))return;await run(async()=>{await api.post('/hostel/applications/approve-selected',{applicationIds:ids,roomIds:Object.fromEntries(ids.map(id=>[id,applicationRooms.value[id]||undefined]))},auth.token);selectedApplicationIds.value=[];await Promise.all([hostel.hydrate(),loadApplications()]);});}
async function deleteApplication(application:TenantApplication){if(!confirm(`Delete the application record for ${application.applicant.firstName||'this applicant'}? This removes only the application record; an approved tenant will remain in the hostel.`))return;await run(async()=>{await api.delete(`/hostel/applications/${application.id}`,auth.token);applications.value=applications.value.filter(item=>item.id!==application.id);});}
function applicationStatusTone(status:TenantApplication['status']){return status==='APPROVED'?'success':status==='DENIED'?'danger':'pending';}
const canManage = computed(() => auth.canManage('hostel'));
const roomsByUnit = computed(() => {
    const groups = new Map<string, Room[]>();
    for (const room of hostel.rooms) {
        if (unitFilter.value && room.housingUnitId !== unitFilter.value)
            continue;
        if (roomStatusFilter.value !== 'ALL' && hostel.roomStatus(room) !== roomStatusFilter.value)
            continue;
        if (!groups.has(room.housingUnit))
            groups.set(room.housingUnit, []);
        groups.get(room.housingUnit)!.push(room);
    }
    return groups;
});
const filteredTenants = computed(() => hostel.tenants.filter((tenant) => !tenant.checkoutDate && `${tenant.firstName} ${tenant.lastName} ${tenant.roomId}`.toLowerCase().includes(search.value.toLowerCase())));
const roomName = (id: string) => { const room = hostel.rooms.find(r => r.id === id); return room?.label || room?.identifier || id; };
const roomOccupants = computed(() => selectedRoom.value ? hostel.tenantByRoom(selectedRoom.value.id) : []);
const availableRooms = computed(() => hostel.rooms.filter((room) => room.occupants < room.capacity || room.id === selectedTenant.value?.roomId));
function blankTenant(): TenantDraft {
    return { firstName: '', middleName: '', lastName: '', gender: '', dateOfBirth: '', phone: '', altPhone: '', email: '', homeDistrict: '', homeAddress: '', emergencyContactName: '', emergencyContactPhone: '', emergencyContactRelationship: '', institution: '', programme: '', faculty: '', department: '', yearOfStudy: undefined, regNumber: '', academicYear: '', roomId: '', monthlyAmount: 0, deposit: 0, moveInDate: today(), agreementStatus: 'PENDING' };
}
const form = ref<TenantDraft>(blankTenant());
function statusTone(room: Room) { const status = hostel.roomStatus(room); return status === 'OCCUPIED' ? 'success' : status === 'PARTIAL' ? 'pending' : 'neutral'; }
function openRoom(room: Room) { selectedRoom.value = room; }
function viewTenant(tenant: Tenant) { selectedRoom.value = null; selectedTenant.value = tenant; editing.value = false; }
async function markAgreementSigned() {
    if (!selectedTenant.value || !confirm('Confirm the signed physical accommodation form has been received?')) return;
    const updated = { ...selectedTenant.value, agreementStatus: 'SIGNED' as const };
    await run(async () => { await hostel.updateTenant(updated); selectedTenant.value = updated; });
}
function addTenant() { selectedTenant.value = null; form.value = blankTenant(); savingError.value = ''; editing.value = true; }
function editTenant() {
    if (!selectedTenant.value)
        return;
    form.value = { ...selectedTenant.value };
    savingError.value = '';
    editing.value = true;
}
watch(() => form.value.roomId, id => { form.value.monthlyAmount = hostel.rooms.find(r => r.id === id)?.monthlyPrice ?? 0; });
async function saveTenant() {
    savingError.value = '';
    await run(async () => {
        let tenantId: string;
        const existingId = selectedTenant.value?.id;
        const result = selectedTenant.value ? await hostel.updateTenant({ ...form.value, id: existingId! }) : await hostel.addTenant(form.value);
        tenantId = result.id ?? existingId ?? '';
        if (!tenantId) throw new Error('Tenant was saved, but the server did not return its record ID. Refresh the tenant list.');
        selectedTenant.value = hostel.tenants.find(t => t.id === tenantId) ?? null;
        editing.value = false;
    });
    savingError.value = error.value;
}
async function checkout() {
    if (!selectedTenant.value || !confirm('Check out this tenant today? Payment history will be retained.'))
        return;
    await run(async () => {
        await hostel.mutate(`/tenants/${selectedTenant.value!.id}/checkout`, { date: today() });
        selectedTenant.value = null;
    });
}
function closeModal() { selectedRoom.value = null; selectedTenant.value = null; editing.value = false; }
</script>

<template>
  <div class="space-y-4">
    <header class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="text-xl font-semibold">Hostel management</h2>
    </header>
    <p v-if="error" class="error" role="alert">
      {{ error }}
      <button class="underline" @click="run(() => hostel.hydrate())">
        Retry
      </button>
    </p>
    <p v-if="hostel.refreshError" class="error" role="alert">
      {{ hostel.refreshError }}
      <button class="underline" @click="run(() => hostel.hydrate())">
        Refresh
      </button>
    </p>
    <p v-if="busy" role="status" class="text-sm text-ink-muted">
      Saving / loading…
    </p>
    <div class="flex justify-end">
      <button v-if="canManage && tab === 'tenants'" type="button" class="btn" @click="addTenant">
        Register tenant
      </button>
      <button v-if="canManage && tab === 'tenants'" type="button" class="btn-secondary" @click="copyRegistrationLink">{{ copiedRegistrationLink ? 'Link copied!' : 'Copy public registration link' }}</button>
    </div>
    <div v-if="tab === 'rooms'" class="space-y-6">
      <label class="field max-w-sm">Housing unit
        <select v-model="unitFilter" class="input"><option value="">All units</option><option v-for="unit in hostel.units" :key="unit.id" :value="unit.id">{{ unit.name }}</option></select>
      </label>
      <div class="flex flex-wrap gap-2" role="group" aria-label="Filter rooms by occupancy">
        <button v-for="status in ['ALL','VACANT','PARTIAL','OCCUPIED']" :key="status" type="button" class="btn-secondary" :aria-pressed="roomStatusFilter===status" :class="roomStatusFilter===status ? '!border-primary !bg-primary-light !text-primary-dark' : ''" @click="roomStatusFilter=status as typeof roomStatusFilter">{{ status==='ALL' ? 'All rooms' : status.charAt(0)+status.slice(1).toLowerCase() }}</button>
      </div>
      <p v-if="!roomsByUnit.size" class="panel text-sm text-ink-muted">No rooms in this housing unit.</p>
      <div v-for="[unit, roomsInUnit] in roomsByUnit" :key="unit">
        <h3 class="mb-2 text-sm font-medium text-ink-muted">
          {{ unit }}
        </h3>
        <div class="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
          <button v-for="room in roomsInUnit" :key="room.id" type="button" class="w-full rounded border border-line bg-surface p-3 text-left transition hover:border-primary hover:shadow-sm" @click="openRoom(room)">
            <p class="font-medium">
              {{ room.label ?? room.identifier }}
            </p>
            <p class="text-xs text-ink-muted">
              {{ room.occupants }} of {{ room.capacity }} beds occupied
            </p>
            <p v-for="tenant in hostel.tenantByRoom(room.id)" :key="tenant.id" class="mt-1 truncate text-xs font-medium">{{ tenant.firstName }} {{ tenant.lastName }}</p>
            <StatusPill class="mt-2" :tone="statusTone(room)" :label="hostel.roomStatus(room).charAt(0) + hostel.roomStatus(room).slice(1).toLowerCase()" />
          </button>
        </div>
      </div>
    </div>
    <div v-else-if="tab === 'tenants'" class="space-y-3">
      <SearchInput v-model="search" placeholder="Search tenants by name or room…" />
      <div class="overflow-x-auto rounded border border-line bg-surface">
        <table class="w-full min-w-[640px] text-sm">
          <thead class="border-b border-line bg-paper text-left text-ink-muted">
            <tr>
              <th class="px-4 py-2 font-medium">
                Name
              </th>
              <th class="px-4 py-2 font-medium">
                Room
              </th>
              <th v-if="filteredTenants.some(tenant => tenant.institution)" class="px-4 py-2 font-medium">
                Institution
              </th>
              <th class="px-4 py-2 font-medium">
                Monthly
              </th>
              <th class="px-4 py-2 font-medium">
                Physical form
              </th>
              <th class="px-4 py-2 text-right font-medium">
                Details
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="tenant in filteredTenants" :key="tenant.id" class="border-b border-line last:border-0 hover:bg-paper">
              <td class="px-4 py-2 font-medium">
                {{ tenant.firstName }} {{ tenant.lastName }}
              </td>
              <td class="px-4 py-2 text-ink-muted">
                {{ roomName(tenant.roomId) }}
              </td>
              <td v-if="filteredTenants.some(item => item.institution)" class="px-4 py-2 text-ink-muted">
                {{ tenant.institution }}
              </td>
              <td class="tabular px-4 py-2">
                {{ formatMWK(tenant.monthlyAmount) }}
              </td>
              <td class="px-4 py-2">
                <StatusPill :tone="tenant.agreementStatus === 'SIGNED' ? 'success' : tenant.agreementStatus === 'PENDING' ? 'pending' : 'danger'" :label="tenant.agreementStatus.charAt(0) + tenant.agreementStatus.slice(1).toLowerCase()" />
              </td>
              <td class="px-4 py-2 text-right">
                <button type="button" class="btn-secondary" @click="viewTenant(tenant)">View profile</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="!filteredTenants.length" class="panel text-sm text-ink-muted">
        {{ search ? 'No tenants match this search.' : 'No active tenants yet.' }}
        <button v-if="canManage && !search" type="button" class="ml-1 font-medium text-primary underline" @click="addTenant">Register a tenant</button>
      </p>
    </div>
    <div v-else-if="tab === 'applications' && canManage" class="space-y-4">
      <section class="panel space-y-4">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 class="text-lg font-semibold">Public hostel applications</h2>
            <p class="mt-1 text-sm text-ink-muted">Share the registration link with applicants and review their submitted details here.</p>
            <button type="button" class="mt-2 text-sm font-medium text-primary underline" @click="copyRegistrationLink">{{ copiedRegistrationLink ? 'Registration link copied!' : 'Copy registration link' }}</button>
          </div>
          <div v-if="pendingApplications.length" class="flex flex-wrap gap-2">
            <button class="btn-secondary" :disabled="busy" @click="selectVisiblePending">Select pending shown ({{ visiblePendingApplicationIds.length }})</button>
            <button v-if="selectedPendingApplicationIds.length" class="btn" :disabled="busy" @click="approveSelected">Approve selected ({{ selectedPendingApplicationIds.length }})</button>
            <button class="btn-secondary" :disabled="busy" @click="approveAll">Approve all pending ({{ pendingApplications.length }})</button>
          </div>
        </div>
        <SearchInput v-model="applicationSearch" placeholder="Search applicants by name, phone, email, institution, or ID…" />
        <div class="flex flex-wrap gap-2" aria-label="Filter applications by status">
          <button v-for="status in (['ALL','PENDING','APPROVED','DENIED'] as const)" :key="status" type="button" class="rounded border px-3 py-2 text-sm" :class="applicationStatusFilter===status?'border-primary bg-primary-light font-semibold text-primary-dark':'border-line text-ink-muted'" :aria-pressed="applicationStatusFilter===status" @click="applicationStatusFilter=status">
            {{ status==='ALL'?'All':status==='DENIED'?'Rejected':status.charAt(0)+status.slice(1).toLowerCase() }} · {{ applicationCounts[status] }}
          </button>
        </div>
      </section>
      <article v-for="application in filteredApplications" :key="application.id" class="panel space-y-3">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="flex items-start gap-3">
            <input v-if="application.status==='PENDING'" v-model="selectedApplicationIds" :value="application.id" type="checkbox" class="mt-1 h-4 w-4 accent-primary" :aria-label="`Select ${application.applicant.firstName||'applicant'} for batch approval`" />
            <div>
            <h3 class="font-semibold">{{ application.applicant.firstName }} {{ application.applicant.middleName }} {{ application.applicant.lastName }}</h3>
            <p class="text-sm text-ink-muted">{{ application.applicant.phone }} · {{ application.applicant.email || 'No email' }} · {{ application.applicant.institution || 'No institution' }}</p>
            <p class="mt-1 text-xs text-ink-muted">Submitted {{ new Date(application.createdAt).toLocaleString() }} · Signed {{ new Date(application.agreementAcceptedAt).toLocaleString() }}</p>
            </div>
          </div>
          <StatusPill :tone="applicationStatusTone(application.status)" :label="application.status==='DENIED'?'Rejected':application.status.charAt(0)+application.status.slice(1).toLowerCase()" />
        </div>
        <details class="rounded border border-line p-3">
          <summary class="cursor-pointer text-sm font-medium">View submitted details and signature</summary>
          <dl class="mt-3 grid gap-2 sm:grid-cols-2">
            <template v-for="(value,key) in application.applicant" :key="key">
              <div v-if="value!==null&&value!==undefined&&value!==''">
                <dt class="text-xs capitalize text-ink-muted">{{ String(key).replace(/([A-Z])/g,' $1') }}</dt>
                <dd class="break-words text-sm">{{ value }}</dd>
              </div>
            </template>
            <div><dt class="text-xs text-ink-muted">Preferred room</dt><dd class="text-sm">{{ application.preferredRoomId ? roomName(application.preferredRoomId) : 'No preference' }}</dd></div>
          </dl>
          <img v-if="application.agreementSignature" :src="application.agreementSignature" alt="Applicant agreement signature" class="mt-3 h-20 max-w-72 rounded border border-line bg-white object-contain" />
        </details>
        <div v-if="application.status==='PENDING'" class="flex flex-wrap items-end gap-2">
          <label class="field min-w-56">Allocate room
            <select v-model="applicationRooms[application.id]" class="input">
              <option value="">{{ application.preferredRoomId ? `Preferred: ${roomName(application.preferredRoomId)}` : 'Choose available room' }}</option>
              <option v-for="room in availableRooms" :key="room.id" :value="room.id">{{ room.housingUnit }} · {{ room.label||room.identifier }} ({{ room.occupants }}/{{ room.capacity }})</option>
            </select>
          </label>
          <button class="btn" :disabled="busy" @click="reviewApplication(application,'approve')">Approve</button>
          <button class="btn-secondary" :disabled="busy" @click="reviewApplication(application,'deny')">Reject</button>
          <button class="btn-secondary" :disabled="busy" @click="deleteApplication(application)">Delete application</button>
        </div>
        <div v-else class="flex justify-end">
          <button class="btn-secondary" :disabled="busy" @click="deleteApplication(application)">Delete application</button>
        </div>
      </article>
      <p v-if="!filteredApplications.length" class="panel text-sm text-ink-muted">
        {{ applicationSearch ? 'No applications match your search.' : `No ${applicationStatusFilter==='ALL'?'':applicationStatusFilter.toLowerCase()+' '}applications to show.` }}
      </p>
    </div>
    <RentPayments v-else-if="tab === 'payments'" />
    <HostelPaymentHistory v-else-if="tab === 'payment-history'" />
    <HostelShareLinks v-else-if="tab === 'links'" :registration-url="publicRegistrationUrl" :payment-url="publicRentPaymentUrl" />
    <RoomConfiguration v-else-if="tab === 'configuration' && canManage" />

  </div>
  <FormModal v-if="selectedRoom || selectedTenant || editing" :title="editing ? (selectedTenant ? 'Edit tenant' : 'Add tenant') : selectedRoom ? (selectedRoom.label || selectedRoom.identifier) : 'Tenant profile'" :busy="busy" @close="closeModal">
      <div v-if="selectedRoom && !editing" class="space-y-3 p-5">
        <p class="text-sm text-ink-muted">
          {{ selectedRoom.housingUnit }} · {{ selectedRoom.occupants }}/{{ selectedRoom.capacity }} occupants
        </p>
        <p v-if="roomOccupants.length === 0" class="rounded bg-paper p-4 text-sm text-ink-muted">
          This room is vacant.
        </p>
        <button v-for="tenant in roomOccupants" :key="tenant.id" type="button" class="flex w-full items-center justify-between rounded border border-line p-4 text-left hover:border-primary" @click="viewTenant(tenant)">
          <span>
            <span class="block font-medium">
              {{ tenant.firstName }} {{ tenant.lastName }}
            </span>
            <span class="text-sm text-ink-muted">
              {{ tenant.institution || 'No institution recorded' }}
            </span>
          </span>
          <span class="text-sm text-primary">
            View profile →
          </span>
        </button>
      </div>
      <div v-else-if="selectedTenant && !editing" class="p-5">
        <div class="mb-5 flex items-start justify-between gap-4">
          <div>
            <p class="text-xl font-semibold">
              {{ selectedTenant.firstName }} {{ selectedTenant.middleName }} {{ selectedTenant.lastName }}
            </p>
            <p class="text-sm text-ink-muted">
              {{ roomName(selectedTenant.roomId) }} · {{ selectedTenant.institution || 'Institution not recorded' }}
            </p>
          </div>
          <div class="flex flex-wrap justify-end gap-2">
            <button type="button" class="rounded border border-primary px-3 py-2 text-sm font-medium text-primary hover:bg-primary-light" @click="downloadAgreement(selectedTenant, hostel.rooms)">
              Download agreement
            </button>
            <button v-if="canManage && selectedTenant.agreementStatus !== 'SIGNED'" type="button" class="btn-secondary" :disabled="busy" @click="markAgreementSigned">Mark physical form signed</button>
            <button v-if="canManage" type="button" class="rounded bg-primary px-3 py-2 text-sm font-medium text-white" @click="editTenant">
              Edit tenant / move room
            </button>
            <button v-if="canManage" type="button" class="btn-secondary" :disabled="busy" @click="checkout">
              Check out
            </button>
          </div>
        </div>
        <div class="grid gap-5 sm:grid-cols-2">
          <div>
            <h3 class="mb-2 font-medium">
              Personal information
            </h3>
            <dl class="space-y-1 text-sm">
              <div>
                <dt>
                  Phone
                </dt>
                <dd class="text-ink-muted">
                  {{ selectedTenant.phone }}
                </dd>
              </div>
              <div>
                <dt>
                  Email
                </dt>
                <dd class="text-ink-muted">
                  {{ selectedTenant.email || '—' }}
                </dd>
              </div>
              <div>
                <dt>
                  Gender / date of birth
                </dt>
                <dd class="text-ink-muted">
                  {{ selectedTenant.gender || '—' }} · {{ selectedTenant.dateOfBirth || '—' }}
                </dd>
              </div>
              <div>
                <dt>
                  Home address
                </dt>
                <dd class="text-ink-muted">
                  {{ selectedTenant.homeDistrict || '—' }} {{ selectedTenant.homeAddress || '' }}
                </dd>
              </div>
              <div>
                <dt>
                  Emergency contact
                </dt>
                <dd class="text-ink-muted">
                  {{ selectedTenant.emergencyContactName || '—' }} · {{ selectedTenant.emergencyContactPhone || '—' }}
                </dd>
              </div>
            </dl>
          </div>
          <div>
            <h3 class="mb-2 font-medium">
              Academic & accommodation
            </h3>
            <dl class="space-y-1 text-sm">
              <div>
                <dt>
                  Programme
                </dt>
                <dd class="text-ink-muted">
                  {{ selectedTenant.programme || '—' }}
                </dd>
              </div>
              <div>
                <dt>
                  Faculty / department
                </dt>
                <dd class="text-ink-muted">
                  {{ selectedTenant.faculty || '—' }} · {{ selectedTenant.department || '—' }}
                </dd>
              </div>
              <div>
                <dt>
                  Year / registration
                </dt>
                <dd class="text-ink-muted">
                  {{ selectedTenant.yearOfStudy || '—' }} · {{ selectedTenant.regNumber || '—' }}
                </dd>
              </div>
              <div>
                <dt>Monthly room rent</dt>
                <dd class="text-ink-muted">{{ formatMWK(selectedTenant.monthlyAmount) }}</dd>
              </div>
              <div>
                <dt>
                  Move-in / agreement
                </dt>
                <dd class="text-ink-muted">
                  {{ selectedTenant.moveInDate }} · {{ selectedTenant.agreementStatus }}
                </dd>
              </div>
            </dl>
          </div>
        </div>
      </div>
      <form v-else-if="editing" class="space-y-6 p-5" @submit.prevent="saveTenant">
        <p v-if="savingError" class="rounded bg-danger-light p-3 text-sm text-danger">
          {{ savingError }}
        </p>
        <fieldset :disabled="busy">
          <legend class="mb-3 font-semibold">
            Personal information
          </legend>
          <div class="grid gap-3 sm:grid-cols-2">
            <input v-model="form.firstName" required placeholder="First name *" class="rounded border border-line px-3 py-2 text-sm" />
            <input v-model="form.middleName" placeholder="Middle name" class="rounded border border-line px-3 py-2 text-sm" />
            <input v-model="form.lastName" required placeholder="Last name *" class="rounded border border-line px-3 py-2 text-sm" />
            <select v-model="form.gender" class="rounded border border-line px-3 py-2 text-sm">
              <option value="">
                Gender
              </option>
              <option>
                Female
              </option>
              <option>
                Male
              </option>
              <option>
                Other
              </option>
            </select>
            <input v-model="form.dateOfBirth" type="date" class="rounded border border-line px-3 py-2 text-sm" />
            <input v-model="form.phone" required placeholder="Phone number *" class="rounded border border-line px-3 py-2 text-sm" />
            <input v-model="form.altPhone" placeholder="Alternative phone" class="rounded border border-line px-3 py-2 text-sm" />
            <input v-model="form.email" type="email" placeholder="Email" class="rounded border border-line px-3 py-2 text-sm" />
            <input v-model="form.homeDistrict" placeholder="Home district" class="rounded border border-line px-3 py-2 text-sm" />
            <input v-model="form.homeAddress" placeholder="Home address" class="rounded border border-line px-3 py-2 text-sm" />
            <input v-model="form.emergencyContactName" placeholder="Emergency contact name" class="rounded border border-line px-3 py-2 text-sm" />
            <input v-model="form.emergencyContactPhone" placeholder="Emergency contact phone" class="rounded border border-line px-3 py-2 text-sm" />
            <input v-model="form.emergencyContactRelationship" placeholder="Emergency contact relationship" class="rounded border border-line px-3 py-2 text-sm sm:col-span-2" />
          </div>
        </fieldset>
        <fieldset :disabled="busy">
          <legend class="mb-3 font-semibold">
            Academic information
          </legend>
          <div class="grid gap-3 sm:grid-cols-2">
            <input v-model="form.institution" placeholder="Institution" class="rounded border border-line px-3 py-2 text-sm" />
            <input v-model="form.programme" placeholder="Programme" class="rounded border border-line px-3 py-2 text-sm" />
            <input v-model="form.faculty" placeholder="Faculty / school" class="rounded border border-line px-3 py-2 text-sm" />
            <input v-model="form.department" placeholder="Department" class="rounded border border-line px-3 py-2 text-sm" />
            <input v-model.number="form.yearOfStudy" min="1" type="number" placeholder="Year of study" class="rounded border border-line px-3 py-2 text-sm" />
            <input v-model="form.regNumber" placeholder="Student / registration number" class="rounded border border-line px-3 py-2 text-sm" />
            <input v-model="form.academicYear" placeholder="Academic year" class="rounded border border-line px-3 py-2 text-sm" />
          </div>
        </fieldset>
        <fieldset :disabled="busy">
          <legend class="mb-3 font-semibold">
            Accommodation
          </legend>
          <div class="grid gap-3 sm:grid-cols-2">
            <select v-model="form.roomId" required class="rounded border border-line px-3 py-2 text-sm">
              <option disabled value="">
                Select room *
              </option>
              <option v-for="room in availableRooms" :key="room.id" :value="room.id">
                {{ room.label ?? room.identifier }} — {{ room.occupants }}/{{ room.capacity }}
              </option>
            </select>
            <input v-model="form.moveInDate" :disabled="!!selectedTenant" :max="today()" required type="date" class="rounded border border-line px-3 py-2 text-sm" />
            <p class="input">
              Monthly rent: {{ formatMWK(form.monthlyAmount) }} · set in Configuration
            </p>
            <select v-model="form.agreementStatus" class="rounded border border-line px-3 py-2 text-sm">
              <option value="PENDING">Physical form not received</option>
              <option value="SIGNED">Physical form received and signed</option>
              <option value="EXPIRED">
                Agreement expired
              </option>
            </select>
          </div>
        </fieldset>
        <div class="flex justify-end gap-3">
          <button type="button" class="rounded border border-line px-4 py-2 text-sm" :disabled="busy" @click="selectedTenant ? (editing = false) : closeModal()">
            Cancel
          </button>
          <button type="submit" class="rounded bg-primary px-4 py-2 text-sm font-medium text-white" :disabled="busy">
            Save tenant
          </button>
        </div>
      </form>
  </FormModal>
</template>
