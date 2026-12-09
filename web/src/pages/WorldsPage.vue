<script setup lang="ts">
import AppPageHeader from '@/components/ui/AppPageHeader.vue'
import LibrarySubNav from '@/components/layout/LibrarySubNav.vue'
import WorldTab from '@/components/settings/WorldTab.vue'
</script>

<template>
  <div class="min-h-[100dvh] flex flex-col bg-bg">
    <AppPageHeader title="世界书" subtitle="长期设定资料库，按关键词自动注入提示词" back-to="/browse" mobile-only-back width="page" />
    <LibrarySubNav />

    <main class="page-shell flex-1 animate-fade-in-up">
      <WorldTab />
    </main>
  </div>
</template>
