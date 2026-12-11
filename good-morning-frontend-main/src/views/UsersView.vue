<script setup lang="ts">
import AccountEditorModal from '@/components/management/AccountEditorModal.vue';
import { onMounted, ref } from 'vue';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';
import { useTask } from '@/composables/useTask';
const auth = useAuthStore(), { busy, error, run } = useTask();
interface User {
    id: string;
    name: string;
    email: string;
    role: string;
    active: boolean;
}
const users = ref<User[]>([]), roles = ref<string[]>([]);
const editorOpen = ref(false);
const editedUser = ref<User | undefined>();
const notificationEmails = ref(['', '', '']);
const notificationSettingsSaved = ref(false);
const savingNotificationEmails = ref(false);
const testingNotificationEmails = ref(false);
const notificationMessage = ref('');
const notificationError = ref('');
const notificationTestResults = ref<{ email: string; sent: boolean; error?: string }[]>([]);
function edit(user?: User) { editedUser.value = user; editorOpen.value = true; }
async function load() {
    const [data, notificationSettings] = await Promise.all([api.get<{
        users: User[];
        roles: string[];
    }>('/users', auth.token), api.get<{ emails: string[]; saved: boolean }>('/users/notification-emails', auth.token)]);
    users.value = data.users;
    roles.value = data.roles;
    notificationEmails.value = [...notificationSettings.emails.slice(0, 3), '', '', ''].slice(0, 3);
    notificationSettingsSaved.value = notificationSettings.saved;
}
async function saveNotificationEmails() {
    savingNotificationEmails.value = true;
    notificationMessage.value = '';
    notificationError.value = '';
    notificationTestResults.value = [];
    try {
        const emails = notificationEmails.value.map(email => email.trim()).filter(Boolean);
        const result = await api.put<{ emails: string[] }>('/users/notification-emails', { emails }, auth.token);
        notificationEmails.value = [...result.emails, '', '', ''].slice(0, 3);
        notificationSettingsSaved.value = true;
        notificationMessage.value = 'Notification recipients saved.';
    }
    catch (error) {
        notificationError.value = error instanceof Error ? error.message : 'Could not save notification recipients.';
    }
    finally {
        savingNotificationEmails.value = false;
    }
}
async function testNotificationEmails() {
    testingNotificationEmails.value = true;
    notificationMessage.value = '';
    notificationError.value = '';
    notificationTestResults.value = [];
    try {
        const emails = notificationEmails.value.map(email => email.trim()).filter(Boolean);
        const saved = await api.put<{ emails: string[] }>('/users/notification-emails', { emails }, auth.token);
        notificationEmails.value = [...saved.emails, '', '', ''].slice(0, 3);
        notificationSettingsSaved.value = true;
        const result = await api.post<{ results: { email: string; sent: boolean; error?: string }[]; configured: boolean }>('/users/notification-emails/test', {}, auth.token);
        notificationTestResults.value = result.results;
        notificationMessage.value = result.configured
            ? 'Test attempts completed. Check each recipient result below.'
            : 'No recipient addresses are configured yet.';
    }
    catch (error) {
        notificationError.value = error instanceof Error ? error.message : 'Could not send test emails.';
    }
    finally {
        testingNotificationEmails.value = false;
    }
}
onMounted(() => run(load));
</script>
<template>
  <div class="space-y-4">
    <h2 class="text-xl font-semibold">
      Team & roles
    </h2>
    <p class="text-sm text-ink-muted">
      Each account has one role. Business managers and cashiers work in their assigned business, accountants review central financial reports, system managers oversee the business sections, and authorised administrators manage staff accounts.
    </p>
    <p v-if="error" class="error" role="alert">
      {{ error }}
    </p>
    <button class="btn" :disabled="busy || !roles.length" @click="edit()">Add account</button>
    <AccountEditorModal v-if="editorOpen" :user="editedUser" :roles="roles" @close="editorOpen=false" @saved="run(load)" />
    <section class="card space-y-4" aria-labelledby="notification-email-heading">
      <div>
        <h3 id="notification-email-heading" class="text-lg font-semibold">Transaction email recipients</h3>
        <p class="mt-1 text-sm text-ink-muted">Payment notifications go to these addresses. Add one to three recipients. Sending a test saves this list and checks SMTP delivery to each address.</p>
        <p v-if="!notificationSettingsSaved" class="mt-1 text-xs text-ink-muted">Currently showing the existing environment or manager-account recipients. Saving here makes this list the active configuration.</p>
      </div>
      <div class="grid gap-3 sm:grid-cols-3">
        <label v-for="(_, index) in notificationEmails" :key="index" class="block space-y-1">
          <span class="text-sm font-medium">Email {{ index + 1 }}<span v-if="index === 0" class="text-red-600"> *</span></span>
          <input v-model="notificationEmails[index]" class="input w-full" type="email" autocomplete="email" :placeholder="index === 0 ? 'accounts@example.com' : 'Optional'" :aria-label="`Transaction notification email ${index + 1}`">
        </label>
      </div>
      <div class="flex flex-wrap gap-2">
        <button class="btn" :disabled="savingNotificationEmails || testingNotificationEmails || !notificationEmails.some(email => email.trim())" @click="saveNotificationEmails">
          {{ savingNotificationEmails ? 'Saving…' : 'Save recipients' }}
        </button>
        <button class="btn-secondary" :disabled="savingNotificationEmails || testingNotificationEmails || !notificationEmails.some(email => email.trim())" @click="testNotificationEmails">
          {{ testingNotificationEmails ? 'Saving and sending…' : 'Save & send test' }}
        </button>
      </div>
      <p v-if="notificationMessage" class="text-sm text-green-700" role="status">{{ notificationMessage }}</p>
      <p v-if="notificationError" class="error" role="alert">{{ notificationError }}</p>
      <ul v-if="notificationTestResults.length" class="space-y-1 text-sm" aria-label="Email test results">
        <li v-for="result in notificationTestResults" :key="result.email" :class="result.sent ? 'text-green-700' : 'text-red-700'">
          {{ result.email }}: {{ result.sent ? 'SMTP accepted the test email' : `Failed — ${result.error}` }}
        </li>
      </ul>
      <p v-if="notificationTestResults.some(result => result.sent)" class="text-xs text-ink-muted">SMTP acceptance confirms the mail server accepted the message; it cannot guarantee inbox placement.</p>
    </section>
    <div class="overflow-x-auto">
      <table class="data-table">
        <thead>
          <tr>
            <th>
              Name
            </th>
            <th>
              Email
            </th>
            <th>
              Role
            </th>
            <th>
              Status
            </th>
            <th>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="user in users" :key="user.id">
            <td>
              {{ user.name }}
            </td>
            <td>
              {{ user.email }}
            </td>
            <td>
              {{ user.role.replaceAll('_',' ') }}
            </td>
            <td>
              {{ user.active ? 'Active' : 'Inactive' }}
            </td>
            <td>
              <button class="btn-secondary" :disabled="busy || user.id===auth.user?.id" @click="edit(user)">
                Edit
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
