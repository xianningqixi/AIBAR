<script setup lang="ts">
import AppPageHeader from '@/components/ui/AppPageHeader.vue'
import LibrarySubNav from '@/components/layout/LibrarySubNav.vue'
import ModsTab from '@/components/settings/ModsTab.vue'
</script>

<template>
  <div class="min-h-[100dvh] flex flex-col bg-bg">
    <AppPageHeader title="提示词 MOD" subtitle="可复用的提示词插件，按位置注入生成请求" back-to="/browse" mobile-only-back />
    <LibrarySubNav />

    <div class="max-w-6xl mx-auto w-full px-5 py-6 md:px-8 lg:px-10 flex-1 animate-fade-in-up">
      <ModsTab />
    </div>
  </div>
</template>
