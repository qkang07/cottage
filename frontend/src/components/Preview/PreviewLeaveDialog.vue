<script setup lang="ts">
import { ElAlert, ElButton, ElDialog } from 'element-plus';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import { useWorkspaceStore } from '../../stores/workspace';

const { t } = useI18n();
const store = useWorkspaceStore();
const { previewLeaveRequest, previewSaving, previewSaveError } = storeToRefs(store);
</script>

<template>
  <ElDialog
    :model-value="Boolean(previewLeaveRequest)"
    :title="t('preview.leaveTitle')"
    width="min(480px, calc(100vw - 32px))"
    append-to-body
    :close-on-click-modal="false"
    :close-on-press-escape="!previewSaving"
    :show-close="!previewSaving"
    @update:model-value="(open) => { if (!open) void store.resolvePreviewLeave('cancel'); }"
  >
    <p>{{ t('preview.leaveHint', { path: previewLeaveRequest?.path }) }}</p>
    <ElAlert v-if="previewSaveError" type="error" :closable="false" :title="previewSaveError" />
    <template #footer>
      <ElButton :disabled="previewSaving" @click="store.resolvePreviewLeave('cancel')">{{ t('common.cancel') }}</ElButton>
      <ElButton :disabled="previewSaving" @click="store.resolvePreviewLeave('discard')">{{ t('preview.discardDraft') }}</ElButton>
      <ElButton type="primary" :loading="previewSaving" @click="store.resolvePreviewLeave('save')">{{ t('common.save') }}</ElButton>
    </template>
  </ElDialog>
</template>
