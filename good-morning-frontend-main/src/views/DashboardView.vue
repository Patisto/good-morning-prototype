<script setup lang="ts">
import { computed } from 'vue';
import { useAuthStore } from '@/stores/auth';
import { useRouter } from 'vue-router';
const auth = useAuthStore();
const router = useRouter();
const sections = computed(() => [
    { id: 'hostel', access: 'hostel', group: 'Operations', path: '/hostel', title: 'Hostel', detail: 'Rooms, tenants and rent payments', icon: '⌂' },
    { id: 'restaurant-upper', access: 'restaurant', group: 'Operations', path: '/restaurant?business=RESTAURANT_A', title: 'Upper restaurant', detail: 'Sales, stock and meal cards', icon: '◉' },
    { id: 'restaurant-lower', access: 'restaurant', group: 'Operations', path: '/restaurant?business=RESTAURANT_B', title: 'Lower restaurant', detail: 'Sales, stock and meal cards', icon: '◍' },
    { id: 'grocery', access: 'grocery', group: 'Operations', path: '/grocery', title: 'Grocery', detail: 'Sales, products and stock', icon: '▦' },
    { id: 'finance', access: 'finance', group: 'Operations', path: '/finance', title: 'Finance', detail: 'Revenue, expenses and reports', icon: '₭' },
    { id: 'users', access: 'users', group: 'Administration', path: '/team', title: 'Team & roles', detail: 'Manage staff access', icon: '♙' },
].filter(section => auth.canSee(section.access)));
const operations = computed(() => sections.value.filter(section => section.group === 'Operations'));
const administration = computed(() => sections.value.filter(section => section.group === 'Administration'));
function openSection(section: typeof sections.value[number]) {
    void router.push(section.path);
}
</script>
<template>
  <div class="mx-auto max-w-6xl space-y-6">
    <header>
      <p class="text-sm font-medium uppercase tracking-wide text-primary">Good Morning workspace</p>
      <h2 class="mt-1 text-2xl font-semibold">Welcome, {{ auth.name }}</h2>
      <p class="mt-1 text-sm text-ink-muted">Open an operation or manage staff access.</p>
    </header>
    <section v-if="operations.length" class="space-y-3">
      <h3 class="text-sm font-semibold uppercase tracking-wide text-ink-muted">Operations</h3>
      <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <button v-for="section in operations" :key="section.id" type="button" class="group min-h-36 rounded-lg border border-line bg-surface p-5 text-left transition hover:border-primary hover:shadow-md" @click="openSection(section)">
          <span class="flex h-10 w-10 items-center justify-center rounded-lg bg-primary-light text-xl font-semibold text-primary-dark">{{ section.icon }}</span>
          <span class="mt-4 flex items-center justify-between gap-3 font-semibold text-ink">
            {{ section.title }}
            <span class="text-primary transition group-hover:translate-x-1" aria-hidden="true">→</span>
          </span>
          <span class="mt-1 block text-sm text-ink-muted">{{ section.detail }}</span>
        </button>
      </div>
    </section>
    <section v-if="administration.length" class="space-y-3">
      <h3 class="text-sm font-semibold uppercase tracking-wide text-ink-muted">Administration</h3>
      <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <button v-for="section in administration" :key="section.id" type="button" class="group min-h-36 rounded-lg border border-line bg-surface p-5 text-left transition hover:border-primary hover:shadow-md" @click="openSection(section)">
          <span class="flex h-10 w-10 items-center justify-center rounded-lg bg-paper text-xl font-semibold text-ink-muted">{{ section.icon }}</span>
          <span class="mt-4 flex items-center justify-between gap-3 font-semibold text-ink">
            {{ section.title }}
            <span class="text-primary transition group-hover:translate-x-1" aria-hidden="true">→</span>
          </span>
          <span class="mt-1 block text-sm text-ink-muted">{{ section.detail }}</span>
        </button>
      </div>
    </section>
    <p v-if="!sections.length" class="rounded-lg border border-line bg-surface p-5 text-sm text-ink-muted">Your account does not have access to any sections. Contact your system manager.</p>
  </div>
</template>
