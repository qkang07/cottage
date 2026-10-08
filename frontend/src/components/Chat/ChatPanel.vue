<script setup lang="ts">
import {
  AddOutline,
  ChatbubbleOutline,
  CloseOutline,
  DocumentOutline,
  DocumentTextOutline,
  FolderOpenOutline,
  LayersOutline,
  ListOutline,
  Pin,
  PinOutline,
  SearchOutline,
  TimeOutline,
  TrashOutline,
  } from '@vicons/ionicons5';
import {
  ElButton,
  ElCollapse,
  ElCollapseItem,
  ElInput,
  ElMessage,
  ElMessageBox
} from 'element-plus';
import CottageTooltip from '@/ui/CottageTooltip.vue';
import {
  NEllipsis,
  NIcon,
  NSpin,
  NText
} from '@/ui/element-plus-primitives';
import { storeToRefs } from 'pinia';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  collectMessageChangedFiles,
  type MessageChangedFile,
} from '../../chat/messageChangedFiles';
import type { AgentStatus } from '../../agent/CottageAgent';
import type { OptionalToolGroupId } from '../../agent/toolCatalog';
import type { SearchSource } from '../../config/constants';
import type { CottageAgent } from '../../agent/CottageAgent';
import {
  projectStoredHistoryForUi,
  type CottageMessage,
} from '../../agent/messages';
import type { ComposedUserMessage } from '../../chat/userMessageFormat';
import { submitMessage } from '../../chat/submitMessage';
import type { ChatAttachment } from '../../chat/attachments';
import { formatSessionTime, loadSessionSnapshot } from '../../config/chatSessions';
import {
  configRevision,
  getActiveModelPreset,
  getLlmConfig,
} from '../../config/store';
import {
  isApiKeyRequiredForConfig,
  presetHasApiKey,
  presetHasProviderConnection,
} from '../../config/llmKeyStatus';
import {
  normalizeProviderId,
} from '../../config/constants';
import { getSecretForProvider } from '../../config/secrets';
import { useAgentStore } from '../../stores/agent';
import { useAiChangedFilesStore } from '../../stores/aiChangedFiles';
import { useDebugPanelStore } from '../../stores/debugPanel';
import { useExplorerModeStore } from '../../stores/explorerMode';
import { useNewEntryDialogStore } from '../../stores/newEntryDialog';
import { useSidebarCollapseStore } from '../../stores/sidebarCollapse';
import { useTaskStore } from '../../stores/task';
import { useThemeStore } from '../../stores/theme';
import { useWorkspaceStore } from '../../stores/workspace';
import {
  getPendingStagedApproval,
  pendingStagedApprovalRevision,
} from '../../platform/staging';
import ChatComposer from './ChatComposer.vue';
import ChatMessageList from './ChatMessageList.vue';
import StagedReviewBanner from './StagedReviewBanner.vue';
import PlanCenter from '../Plan/PlanCenter.vue';
import { getPendingAsk, resolvePendingAsk } from '../../agent/askUserTool';
import AgentStatusBar from './AgentStatusBar.vue';

type ActiveModelStatus =
  | { kind: 'ok' }
  | { kind: 'no-model' }
  | { kind: 'missing-key'; provider: string };
function collectChangedFilesFromChat(chat: CottageAgent): MessageChangedFile[] {
  const seen = new Map<string, MessageChangedFile>();
  for (const message of chat.messages) {
    for (const file of collectMessageChangedFiles(message, { includeResetState: true })) {
      const existing = seen.get(file.path);
      if (!existing) {
        seen.set(file.path, file);
        continue;
      }
      existing.changeId = file.changeId;
      if (file.kind === 'deleted') existing.kind = 'deleted';
    }
  }
  return [...seen.values()];
}
const { t } = useI18n();
const message = ElMessage;
const agentStore = useAgentStore();
const taskStore = useTaskStore();
const workspaceStore = useWorkspaceStore();
const explorerModeStore = useExplorerModeStore();
const sidebarStore = useSidebarCollapseStore();
const debugPanelStore = useDebugPanelStore();
const newEntryStore = useNewEntryDialogStore();
const themeStore = useThemeStore();
const {
  chat,
  chatSessions,
  activeChatId,
  enabledToolGroups,
  searchSource,
  availableSearchSources,
  lastMountError,
  chatMounting,
  preloadingChatSessionId,
  sessionRuntimeStatus,
} = storeToRefs(agentStore);
const { runningTaskId } = storeToRefs(taskStore);
const { snapshot, selectedPath } = storeToRefs(workspaceStore);
const { explorerMode } = storeToRefs(explorerModeStore);
const { isDark } = storeToRefs(themeStore);
const {
  secrets,
  secretsVersion,
} = storeToRefs(agentStore);
const emit = defineEmits<{
  (e: 'openSettings'): void;
  (e: 'openReview'): void;
}>();
const activeModelStatus = computed<ActiveModelStatus>(() => {
  // 依赖响应式引用，密钥或配置变化时重算
  void secretsVersion.value;
  void configRevision.value;
  const llmConfig = getLlmConfig();
  if (!llmConfig) return { kind: 'no-model' };
  const provider = normalizeProviderId(llmConfig.provider);
  const preset = getActiveModelPreset();
  if (preset && !presetHasProviderConnection(preset, secrets.value)) {
    return { kind: 'no-model' };
  }
  const providerSecret = getSecretForProvider(
    secrets.value,
    provider,
    llmConfig.connectionId,
  );
  // 无预设的旧配置仍可直接携带 Key / Base URL；除此之外必须有对应提供商连接。
  if (
    !preset &&
    !providerSecret &&
    !llmConfig.apiKey?.trim() &&
    !llmConfig.baseUrl?.trim()
  ) {
    return { kind: 'no-model' };
  }
  const secretBaseUrl =
    (preset ? secrets.value.presetApiKeys?.[preset.id]?.baseUrl : undefined) ||
    providerSecret?.baseUrl;
  if (!isApiKeyRequiredForConfig(llmConfig, secretBaseUrl)) return { kind: 'ok' };
  const hasKey = preset
    ? presetHasApiKey(preset, secrets.value)
    : Boolean(
        llmConfig.apiKey?.trim() ||
          providerSecret?.apiKey?.trim(),
      );
  return hasKey ? { kind: 'ok' } : { kind: 'missing-key', provider };
});
const historyOpen = ref(false);
const plansOpen = ref(false);
const historyQuery = ref('');
const historyPreview = ref<{ sessionId: string; messages: CottageMessage[] } | null>(null);
const historyMessages = computed(() =>
  !chat.value && historyPreview.value?.sessionId === activeChatId.value
    ? historyPreview.value.messages
    : [],
);
watch(
  activeChatId,
  (sessionId) => {
    historyPreview.value = null;
    if (!sessionId) return;
    void loadSessionSnapshot(sessionId)
      .then((snapshot) => {
        if (activeChatId.value === sessionId) {
          historyPreview.value = {
            sessionId,
            messages: projectStoredHistoryForUi(snapshot.history),
          };
        }
      })
      .catch((error) => {
        console.warn('[Chat] 读取历史会话失败，已跳过只读展示：', error);
      });
  },
  { immediate: true },
);
const chatBusy = computed(() => chat.value?.viewState.busy ?? false);
const agentStatus = computed<AgentStatus>(
  () => chat.value?.viewState.status ?? { phase: 'idle' },
);
const chatMessageCount = computed(
  () => chat.value?.viewState.messages.length ?? historyMessages.value.length,
);
const contextTokens = computed(() => chat.value?.viewState.contextTokens ?? 0);
const contextTokensCalibrated = computed(
  () => chat.value?.viewState.contextTokensCalibrated ?? false,
);
const contextWindow = computed(() => chat.value?.viewState.contextWindow ?? 0);
const contextTokensPercent = computed(
  () => chat.value?.viewState.contextTokensPercent ?? 0,
);
const modifiedFileEntries = computed(() => {
  const c = chat.value;
  if (!c) return [];
  void c.viewState.sectionVersion;
  return collectChangedFilesFromChat(c);
});
const modifiedFiles = computed(() =>
  modifiedFileEntries.value.map((f) => f.path),
);
// 同步到 AI 改动标记 store，供文件管理器角标展示
const aiChangedFilesStore = useAiChangedFilesStore();
const aiChangedScopeId = computed(
  () => chat.value?.getSessionId() ?? activeChatId.value ?? null,
);
watch(
  [modifiedFileEntries, aiChangedScopeId],
  ([entries, sessionId]) => {
    void aiChangedFilesStore.sync(entries, sessionId ?? null);
  },
  { immediate: true },
);
const modifiedFilesExpanded = ref<string[]>([]);
const stopBeforeSendInProgress = ref(false);
const mountRetrying = ref(false);
/** 待发送的图片附件（粘贴/拖拽/上传/链接导入） */
const pendingAttachments = ref<ChatAttachment[]>([]);
function handleAddAttachments(attachments: ChatAttachment[]) {
  pendingAttachments.value = [...pendingAttachments.value, ...attachments];
}
function handleRemoveAttachment(id: string) {
  pendingAttachments.value = pendingAttachments.value.filter(
    (att) => att.id !== id,
  );
}
const activeSession = computed(() =>
  chatSessions.value.find((s) => s.id === activeChatId.value),
);
const activeRuntimeStatus = computed(() =>
  activeChatId.value ? sessionRuntimeStatus.value[activeChatId.value] : undefined,
);
const runtimeActionAnswer = ref('');
const runtimeRecoverySubmittingSessionId = ref<string | null>(null);
const runtimeRecoverySubmittingDecision = ref<'resume' | 'cancel' | null>(null);
const runtimeRecoverySubmitting = computed(
  () =>
    Boolean(
      activeChatId.value &&
        runtimeRecoverySubmittingSessionId.value === activeChatId.value,
    ),
);
const runtimeRecoveryLoadingDecision = computed(() =>
  runtimeRecoverySubmitting.value ? runtimeRecoverySubmittingDecision.value : null,
);
const genericPendingAction = computed(() => {
  const action = activeRuntimeStatus.value?.pendingAction;
  if (!action || action.kind === 'recovery_decision') return undefined;
  const payload = action.payload;
  if (
    payload &&
    typeof payload === 'object' &&
    !Array.isArray(payload) &&
    (payload.source === 'legacy_browser_adapter' || payload.migrated === true)
  ) return undefined;
  return action;
});
async function handleRuntimeAction(resolution: Record<string, string>) {
  try {
    await agentStore.resolveCurrentRuntimeAction(resolution);
    runtimeActionAnswer.value = '';
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error));
  }
}
async function handleRuntimeRecovery(decision: 'resume' | 'cancel') {
  if (runtimeRecoverySubmitting.value) return;
  const sessionId = activeChatId.value;
  if (!sessionId) return;
  runtimeRecoverySubmittingSessionId.value = sessionId;
  runtimeRecoverySubmittingDecision.value = decision;
  try {
    await agentStore.resolveRunRecovery(decision);
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error));
  } finally {
    if (runtimeRecoverySubmittingSessionId.value === sessionId) {
      runtimeRecoverySubmittingSessionId.value = null;
      runtimeRecoverySubmittingDecision.value = null;
    }
  }
}
async function handleRuntimeThaw() {
  try {
    await agentStore.thawCurrentRun();
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error));
  }
}
type SessionStatusKind = 'running' | 'approval' | 'interrupted' | null;
function sessionStatusKind(sessionId: string): SessionStatusKind {
  const status = sessionRuntimeStatus.value[sessionId];
  if (!status) return null;
  if (status.state === 'waiting_user') return 'approval';
  if (['queued', 'running', 'freeze_requested'].includes(status.state)) return 'running';
  if (['frozen', 'recovery_required', 'failed', 'cancelled'].includes(status.state)) {
    return 'interrupted';
  }
  return null;
}
function sessionStatusLabel(sessionId: string): string {
  const status = sessionRuntimeStatus.value[sessionId];
  if (!status) return '';
  if (status.state === 'waiting_user') {
    return status.pendingActionKind === 'ask_user'
      ? t('chat.sessionWaitingAnswer')
      : t('chat.sessionApproval');
  }
  if (status.state === 'freeze_requested') return t('chat.sessionFreezing');
  if (status.state === 'frozen') return t('chat.sessionFrozen');
  if (status.state === 'recovery_required') return t('chat.sessionRecoveryRequired');
  if (status.recovering) return t('chat.sessionRecovering');
  if (status.state === 'failed') return t('chat.sessionFailed');
  if (status.state === 'cancelled') return t('chat.sessionInterrupted');
  return t('chat.sessionRunning');
}
const backgroundBusyCount = computed(() =>
  Object.entries(sessionRuntimeStatus.value).filter(
    ([id, status]) => status.busy && id !== activeChatId.value,
  ).length,
);
const filteredChatSessions = computed(() => {
  const query = historyQuery.value.trim().toLocaleLowerCase();
  if (!query) return chatSessions.value;
  return chatSessions.value.filter((item) =>
    item.title.toLocaleLowerCase().includes(query),
  );
});
const taskRunning = computed(() => Boolean(runningTaskId.value));
const chatLoading = computed(
  () =>
    Boolean(snapshot.value) &&
    activeModelStatus.value.kind === 'ok' &&
    !chat.value &&
    chatMounting.value,
);
const chatNotReady = computed(
  () =>
    Boolean(snapshot.value) &&
    activeModelStatus.value.kind === 'ok' &&
    !chat.value &&
    !chatMounting.value &&
    // 后台预加载是正常待机态，不依赖历史快照是否已经读取完成。
    // 发送时若仍未完成，ensureChatMounted 才会将其提升为可见 loading。
    preloadingChatSessionId.value !== activeChatId.value,
);
/** 无消息或设置/未就绪提示时：将提示与输入框作为一组垂直居中 */
const chatComposerCentered = computed(() => {
  if (!snapshot.value) return false;
  if (chatMessageCount.value > 0) return false;
  if (activeModelStatus.value.kind !== 'ok') return true;
  if (chatLoading.value || chatNotReady.value) return true;
  if (chat.value && !chatBusy.value) return true;
  return false;
});
/** 空白工作区：欢迎面板与聊天合并（无文件预览 / 非资源管理器 / 无暂存审批） */
const hasPendingStagedReview = computed(() => {
  void pendingStagedApprovalRevision.value;
  const sessionId = chat.value?.getSessionId() ?? activeChatId.value ?? null;
  return Boolean(
    getPendingStagedApproval(sessionId)?.store.pendingEntriesList().length,
  );
});
const showChatWelcome = computed(
  () =>
    Boolean(snapshot.value) &&
    !selectedPath.value &&
    !explorerMode.value &&
    !hasPendingStagedReview.value &&
    chatMessageCount.value === 0 &&
    !chatBusy.value,
);
const workspaceName = computed(() => snapshot.value?.rootName ?? null);
interface QuickAction {
  key: string;
  title: string;
  desc: string;
  icon: typeof FolderOpenOutline;
  disabled: boolean;
  run: () => void;
}
const quickActions = computed<QuickAction[]>(() => [
  {
    key: 'browse',
    title: t('preview.actionBrowse'),
    desc: t('preview.actionBrowseDesc'),
    icon: FolderOpenOutline,
    disabled: !snapshot.value,
    run: () => explorerModeStore.openExplorer(),
  },
  {
    key: 'search',
    title: t('preview.actionSearch'),
    desc: t('preview.actionSearchDesc'),
    icon: SearchOutline,
    disabled: !snapshot.value,
    run: () => sidebarStore.expandSidebar('search'),
  },
  {
    key: 'index',
    title: t('preview.actionIndex'),
    desc: t('preview.actionIndexDesc'),
    icon: LayersOutline,
    disabled: !snapshot.value,
    run: () => debugPanelStore.show('index'),
  },
  {
    key: 'newFile',
    title: t('preview.actionNewFile'),
    desc: t('preview.actionNewFileDesc'),
    icon: DocumentTextOutline,
    disabled: !snapshot.value,
    run: () => newEntryStore.open({ mode: 'file', dir: '', lockDir: false }),
  },
]);
const inputDisabled = computed(
  () =>
    taskRunning.value ||
    !snapshot.value ||
    chatLoading.value ||
    chatNotReady.value ||
    ['freeze_requested', 'frozen', 'recovery_required'].includes(
      activeRuntimeStatus.value?.state ?? '',
    ) ||
    Boolean(genericPendingAction.value),
);
async function waitForChatIdle(instance: CottageAgent, timeoutMs = 4000): Promise<boolean> {
  if (!instance.busy) return true;
  return new Promise((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      timer = null;
      cleanup(false);
    }, timeoutMs);
    const stopWatch = watch(
      () => instance.viewState.busy,
      (busy) => {
        if (!busy) cleanup(true);
      },
    );
    const cleanup = (idle: boolean) => {
      if (done) return;
      done = true;
      stopWatch();
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      resolve(idle);
    };
  });
}
async function handleSend(msg: ComposedUserMessage): Promise<boolean> {
  try {
    return await acceptMessage(msg);
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error));
    return false;
  }
}
async function acceptMessage(msg: ComposedUserMessage): Promise<boolean> {
  const sessionId = activeChatId.value;
  const workspaceId = workspaceStore.activeWorkspaceId;
  if (!snapshot.value) {
    message.warning(t('common.openWorkspaceFolderFirst'));
    return false;
  }
  let currentChat = chat.value;
  if (!currentChat) {
    await agentStore.ensureChatMounted();
    currentChat = chat.value;
  }
  if (sessionId !== activeChatId.value || workspaceId !== workspaceStore.activeWorkspaceId) return false;
  if (!currentChat) {
    if (!getLlmConfig()) {
      message.warning(t('chat.needModelToast'));
    } else if (agentStore.lastMountError) {
      message.warning(agentStore.lastMountError);
    } else {
      message.warning(t('chat.chatNotReady'));
    }
    return false;
  }
  if (taskRunning.value) {
    message.info(t('chat.taskRunningPauseFirst'));
    return false;
  }
  const pendingAsk = getPendingAsk(currentChat.getSessionId());
  if (pendingAsk) {
    const answer = msg.llmContent.trim();
    if (!answer) {
      message.info(t('chat.enterAnswerFirst'));
      return false;
    }
    resolvePendingAsk(answer, currentChat.getSessionId());
    return true;
  }
  const pendingAskCall = currentChat
    .getPendingInteractionCalls()
    .find((c) => c.interaction.kind === 'ask_user');
  if (pendingAskCall) {
    const answer = msg.llmContent.trim();
    if (!answer) {
      message.info(t('chat.enterAnswerFirst'));
      return false;
    }
    const request = currentChat.resolveInteraction(pendingAskCall.callId, {
      kind: 'ask_user',
      chosen: answer,
    });
    // The interaction is marked resolved synchronously; a restored Agent may
    // continue its entire next turn in the returned Promise.
    const accepted = !currentChat.getPendingInteractionCalls().some((call) => call.callId === pendingAskCall.callId);
    void request.catch((error) => message.error(error instanceof Error ? error.message : String(error)));
    return accepted;
  }
  const orchestrator = agentStore.orchestrator;
  if (
    orchestrator &&
    orchestrator.state.status === 'paused' &&
    orchestrator.humanQuestion
  ) {
    agentStore.answerOrchestrationHuman(msg.llmContent.trim());
    return true;
  }
  if (currentChat.busy) {
    if (stopBeforeSendInProgress.value) {
      message.info(t('chat.stoppingPrev'));
      return false;
    }
    stopBeforeSendInProgress.value = true;
    currentChat.abort();
    const idle = await waitForChatIdle(currentChat);
    stopBeforeSendInProgress.value = false;
    if (!idle) {
      message.warning(t('chat.stopRetryLater'));
      return false;
    }
    if (chat.value !== currentChat || workspaceId !== workspaceStore.activeWorkspaceId) return false;
  }
  const contentToSend = msg.llmContent.trim();
  if (!contentToSend && !msg.attachments?.length) return false;
  return submitMessage(currentChat, msg,
    () => {
      const sentIds = new Set(msg.attachments?.map((attachment) => attachment.id));
      pendingAttachments.value = pendingAttachments.value.filter((attachment) => !sentIds.has(attachment.id));
    },
    (error) => { message.error(error instanceof Error ? error.message : String(error)); },
  );
}
function handleNewChat() {
  void agentStore.createNewChat().then(() => {
    if (!chat.value) {
      message.warning(lastMountError.value ?? t('chat.chatNotReady'));
    }
  });
  historyOpen.value = false;
}
async function handleRetryMount() {
  mountRetrying.value = true;
  try {
    await agentStore.retryChatMount();
    if (!chat.value) {
      message.warning(lastMountError.value ?? t('chat.chatStillNotReady'));
    }
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error));
  } finally {
    mountRetrying.value = false;
  }
}
function handleSwitchChat(sessionId: string) {
  void agentStore.switchChat(sessionId);
  historyOpen.value = false;
}
function handleTogglePin(sessionId: string, event: Event) {
  event.stopPropagation();
  void agentStore.togglePinChat(sessionId).catch((error) => {
    message.error(error instanceof Error ? error.message : String(error));
  });
}
function handleDeleteSession(sessionId: string, title: string, event: Event) {
  event.stopPropagation();
  void ElMessageBox.confirm(
    t('chat.confirmDeleteSessionBody', { title }),
    t('chat.confirmDeleteSessionTitle'),
    {
      type: 'warning',
      confirmButtonText: t('common.delete'),
      cancelButtonText: t('common.cancel'),
    },
  )
    .then(async () => {
      try {
        await agentStore.deleteChat(sessionId);
        message.success(t('chat.sessionDeleted'));
      } catch (error) {
        message.error(error instanceof Error ? error.message : String(error));
      }
    })
    .catch(() => undefined);
}
function handleToggleToolGroup(groupId: OptionalToolGroupId, enabled: boolean) {
  const next = enabled
    ? [...new Set([...enabledToolGroups.value, groupId])]
    : enabledToolGroups.value.filter((id) => id !== groupId);
  void agentStore.setEnabledToolGroups(next).catch((error) => {
    message.error(error instanceof Error ? error.message : String(error));
  });
}
function handleSetSearchSource(source: SearchSource | null) {
  void agentStore.setSearchSource(source).catch((error) => {
    message.error(error instanceof Error ? error.message : String(error));
  });
}
</script>
<template>
  <div
    class="panel chat-panel"
    :class="{
      'chat-panel-centered': chatComposerCentered && !showChatWelcome,
      'chat-panel-welcome': showChatWelcome,
    }"
  >
    <div class="panel-header chat-panel-header">
      <div class="chat-panel-title">
        <NIcon :component="ChatbubbleOutline" class="chat-panel-title-icon" />
        <NEllipsis class="chat-panel-heading" :tooltip="true" style="font-weight: 600">
          {{ activeSession?.title ?? t('chat.newChat') }}
        </NEllipsis>
      </div>
      <div class="cottage-button-row">
        <CottageTooltip :content="t('chat.planCenter')" placement="top">
          <ElButton
            class="cottage-history-btn"
            plain
            :disabled="!snapshot"
            @click="plansOpen = true"
          >
            <template #icon><NIcon :component="ListOutline" /></template>
            {{ t('chat.modeSpec') }}
          </ElButton>
        </CottageTooltip>
        <CottageTooltip :content="t('chat.newChat')" placement="top">
          <ElButton
            class="cottage-new-chat-btn"
            type="primary"
            :disabled="!snapshot"
            @click="handleNewChat"
          >
            <template #icon>
              <NIcon :component="AddOutline" />
            </template>
            {{ t('chat.newChat') }}
          </ElButton>
        </CottageTooltip>
        <CottageTooltip
          :content="backgroundBusyCount > 0 ? t('chat.backgroundBusy', { count: backgroundBusyCount }) : t('chat.history')"
          placement="top"
        >
          <ElButton
            class="cottage-history-btn"
            plain
            :disabled="!snapshot"
            @click="historyOpen = true"
          >
            <template #icon>
              <NIcon :component="TimeOutline" />
            </template>
            {{ t('chat.history') }}
            <span v-if="backgroundBusyCount > 0" class="cottage-history-dot" />
          </ElButton>
        </CottageTooltip>
      </div>
    </div>
    <div v-show="showChatWelcome" class="chat-welcome-hero">
      <span class="chat-welcome-badge">
        <img
          :src="isDark ? '/logo-dark.svg' : '/logo-light.svg'"
          alt="Open Cottage"
          class="chat-welcome-logo"
        />
      </span>
      <h2 class="chat-welcome-title">
        {{
          workspaceName
            ? t('preview.welcomeBack', { name: workspaceName })
            : t('preview.welcomeCottage')
        }}
      </h2>
      <p class="chat-welcome-subtitle">
        {{
          workspaceName
            ? t('preview.hintWithWorkspace')
            : t('preview.hintNoWorkspace')
        }}
      </p>
    </div>
    <div
      v-show="!showChatWelcome"
      class="panel-body chat-messages"
    >
      <StagedReviewBanner v-if="snapshot" @open-review="emit('openReview')" />
      <div
        v-if="genericPendingAction"
        class="pending-gate-banner"
        :data-kind="genericPendingAction.kind === 'ask_user' ? 'ask' : 'approval'"
      >
        <div class="pending-gate-banner-inner">
          <div class="pending-gate-banner-head">
            <NText strong class="pending-gate-banner-title">
              {{ genericPendingAction.title }}
            </NText>
          </div>
          <NText v-if="genericPendingAction.message" class="pending-gate-banner-message" depth="2">
            {{ genericPendingAction.message }}
          </NText>
          <ElInput
            v-if="genericPendingAction.kind === 'ask_user'"
            v-model="runtimeActionAnswer"
            :placeholder="t('chat.answerPlaceholder')"
            @keyup.enter="runtimeActionAnswer.trim() && handleRuntimeAction({ answer: runtimeActionAnswer.trim() })"
          />
          <div class="pending-gate-banner-actions">
            <ElButton
              v-if="genericPendingAction.kind === 'ask_user'"
              type="primary"
              size="small"
              :disabled="!runtimeActionAnswer.trim()"
              @click="handleRuntimeAction({ answer: runtimeActionAnswer.trim() })"
            >
              {{ t('chat.sendAnswer') }}
            </ElButton>
            <template v-else>
              <ElButton
                type="primary"
                size="small"
                @click="handleRuntimeAction({ decision: 'approved' })"
              >
                {{ t('chat.runtimeApprove') }}
              </ElButton>
              <ElButton size="small" @click="handleRuntimeAction({ decision: 'rejected' })">
                {{ t('chat.runtimeReject') }}
              </ElButton>
            </template>
          </div>
        </div>
      </div>
      <div
        v-else-if="activeRuntimeStatus?.state === 'recovery_required'"
        class="pending-gate-banner"
        data-kind="approval"
      >
        <div class="pending-gate-banner-inner">
          <div class="pending-gate-banner-head">
            <NText strong class="pending-gate-banner-title">
              {{ t('chat.runtimeRecoveryTitle') }}
            </NText>
          </div>
          <NText class="pending-gate-banner-message" depth="2">
            {{ t('chat.runtimeRecoveryMessage') }}
          </NText>
          <NText
            v-if="runtimeRecoverySubmitting"
            class="pending-gate-banner-message"
            depth="3"
            role="status"
            aria-live="polite"
          >
            {{ t('chat.runtimeRecoveringAction') }}
          </NText>
          <div class="pending-gate-banner-actions">
            <ElButton
              type="primary"
              size="small"
              :loading="runtimeRecoveryLoadingDecision === 'resume'"
              :disabled="runtimeRecoverySubmitting"
              @click="handleRuntimeRecovery('resume')"
            >
              {{ t('chat.runtimeResume') }}
            </ElButton>
            <ElButton
              size="small"
              :loading="runtimeRecoveryLoadingDecision === 'cancel'"
              :disabled="runtimeRecoverySubmitting"
              @click="handleRuntimeRecovery('cancel')"
            >
              {{ t('chat.runtimeCancel') }}
            </ElButton>
          </div>
        </div>
      </div>
      <div
        v-else-if="activeRuntimeStatus?.state === 'frozen'"
        class="pending-gate-banner"
        data-kind="ask"
      >
        <div class="pending-gate-banner-inner">
          <div class="pending-gate-banner-head">
            <NText strong class="pending-gate-banner-title">
              {{ t('chat.runtimeFrozenTitle') }}
            </NText>
          </div>
          <NText class="pending-gate-banner-message" depth="2">
            {{ t('chat.runtimeFrozenMessage') }}
          </NText>
          <div class="pending-gate-banner-actions">
            <ElButton type="primary" size="small" @click="handleRuntimeThaw">
              {{ t('chat.runtimeThaw') }}
            </ElButton>
          </div>
        </div>
      </div>
      <NText v-if="!snapshot" depth="3">
        {{ t('chat.needWorkspaceHint') }}
      </NText>
      <template v-else>
        <ChatMessageList
          v-if="chat || historyMessages.length > 0"
          :chat="chat"
          :messages="historyMessages"
          :session-id="activeChatId"
          :task-running="taskRunning"
        />
      </template>
    </div>
    <div class="chat-composer-dock">
      <div
        v-show="!showChatWelcome && chat && modifiedFiles.length > 0"
        class="chat-modified-files-wrap"
      >
        <ElCollapse
          v-model="modifiedFilesExpanded"
          class="chat-modified-files-collapse"
        >
          <ElCollapseItem name="modified-files">
            <template #title>
              <span class="chat-modified-files-label">
                <NIcon :component="DocumentOutline" />
                <span>{{ t('chat.modifiedFiles') }}</span>
                <NText depth="3">{{ modifiedFiles.length }}</NText>
              </span>
            </template>
            <div class="chat-modified-files-list">
              <div
                v-for="path in modifiedFiles"
                :key="path"
                class="chat-modified-files-entry"
              >
                <CottageTooltip
                  :content="path"
                  placement="top"
                  delay="lazy"
                >
                  <button
                    type="button"
                    :class="
                      path === selectedPath
                        ? 'chat-modified-files-item chat-modified-files-item-active'
                        : 'chat-modified-files-item'
                    "
                    @click="workspaceStore.selectFile(path)"
                  >
                    {{ path }}
                  </button>
                </CottageTooltip>
              </div>
            </div>
          </ElCollapseItem>
        </ElCollapse>
      </div>
      <AgentStatusBar
        v-if="!showChatWelcome && chatBusy && agentStatus.phase !== 'idle'"
        :status="agentStatus"
      />
      <ChatComposer
        :disabled="inputDisabled"
        :busy="chatBusy"
        :task-running="taskRunning"
        :mounting="chatLoading"
        :not-ready="chatNotReady"
        :not-ready-message="lastMountError"
        :setup-state="activeModelStatus.kind"
        :mount-retrying="mountRetrying"
        :enabled-tool-groups="enabledToolGroups"
        :search-source="searchSource"
        :available-search-sources="availableSearchSources"
        :context-tokens="contextTokens"
        :context-tokens-calibrated="contextTokensCalibrated"
        :context-window="contextWindow"
        :context-tokens-percent="contextTokensPercent"
        :attachments="pendingAttachments"
        :submit-message="handleSend"
        @stop="chat?.abort?.()"
        @toggle-tool-group="handleToggleToolGroup"
        @set-search-source="handleSetSearchSource"
        @add-attachments="handleAddAttachments"
        @remove-attachment="handleRemoveAttachment"
        @open-settings="emit('openSettings')"
        @retry-mount="void handleRetryMount()"
      />
    </div>
    <div v-show="showChatWelcome" class="chat-welcome-actions">
      <button
        v-for="action in quickActions"
        :key="action.key"
        type="button"
        class="chat-welcome-card"
        :disabled="action.disabled"
        @click="action.run()"
      >
        <span class="chat-welcome-card-icon">
          <NIcon :component="action.icon" />
        </span>
        <span class="chat-welcome-card-text">
          <span class="chat-welcome-card-title">{{ action.title }}</span>
          <span class="chat-welcome-card-desc">{{ action.desc }}</span>
        </span>
      </button>
    </div>
    <div v-if="historyOpen" class="chat-history-overlay">
      <div class="panel-header chat-history-overlay-header">
        <span class="chat-history-overlay-title">{{ t('chat.history') }}</span>
        <div class="cottage-button-row">
          <CottageTooltip :content="t('chat.newChat')" placement="top">
            <ElButton
              class="cottage-icon-btn"
              text
              :disabled="!snapshot"
              @click="handleNewChat"
            >
              <template #icon>
                <NIcon :component="AddOutline" />
              </template>
            </ElButton>
          </CottageTooltip>
          <CottageTooltip :content="t('common.close')" placement="top">
            <ElButton class="cottage-icon-btn" text @click="historyOpen = false">
              <template #icon>
                <NIcon :component="CloseOutline" />
              </template>
            </ElButton>
          </CottageTooltip>
        </div>
      </div>
      <div class="chat-history-overlay-body">
        <ElInput
          v-if="chatSessions.length > 0"
          v-model="historyQuery"
          class="chat-history-search"
          clearable
          :placeholder="t('chat.searchHistory')"
        >
          <template #prefix><NIcon :component="SearchOutline" /></template>
        </ElInput>
        <NText v-if="chatSessions.length === 0" depth="3">{{ t('chat.noHistory') }}</NText>
        <NText v-else-if="filteredChatSessions.length === 0" depth="3">{{ t('chat.noHistory') }}</NText>
        <NText v-if="historyQuery && filteredChatSessions.length > 0" depth="3" class="chat-history-results">
          {{ t('chat.historyResults', { shown: filteredChatSessions.length, total: chatSessions.length }) }}
        </NText>
        <div v-if="filteredChatSessions.length > 0" class="chat-session-list">
          <div
            v-for="item in filteredChatSessions"
            :key="item.id"
            role="button"
            tabindex="0"
            :class="[
              'chat-session-item',
              item.id === activeChatId ? 'chat-session-item-active' : '',
              item.pinned ? 'chat-session-item-pinned' : '',
            ]"
            @click="handleSwitchChat(item.id)"
            @keydown.enter="handleSwitchChat(item.id)"
            @keydown.space.prevent="handleSwitchChat(item.id)"
          >
            <div class="chat-session-item-row">
              <span class="chat-session-item-title">
                <CottageTooltip
                  v-if="item.pinned"
                  :content="t('chat.unpinSession')"
                  placement="top"
                  delay="lazy"
                >
                  <span class="chat-session-pin-badge">
                    <NIcon :component="Pin" class="chat-session-pin-icon" />
                  </span>
                </CottageTooltip>
                <span class="chat-session-item-title-text">{{ item.title }}</span>
              </span>
              <div class="chat-session-item-actions" @click.stop>
                <CottageTooltip
                  :content="item.pinned ? t('chat.unpinSession') : t('chat.pinSession')"
                  placement="top"
                >
                  <ElButton
                    class="cottage-icon-btn chat-session-action-btn"
                    :class="{ 'chat-session-action-btn-pinned': item.pinned }"
                    text
                    size="small"
                    @click="handleTogglePin(item.id, $event)"
                  >
                    <template #icon>
                      <NIcon :component="item.pinned ? Pin : PinOutline" />
                    </template>
                  </ElButton>
                </CottageTooltip>
                <CottageTooltip :content="t('chat.deleteSession')" placement="top">
                  <ElButton
                    class="cottage-icon-btn chat-session-action-btn"
                    text
                    size="small"
                    @click="handleDeleteSession(item.id, item.title, $event)"
                  >
                    <template #icon>
                      <NIcon :component="TrashOutline" />
                    </template>
                  </ElButton>
                </CottageTooltip>
              </div>
            </div>
            <span
              v-if="sessionStatusKind(item.id) === 'approval'"
              class="chat-session-badge chat-session-badge-approval"
            >
              {{ sessionStatusLabel(item.id) }}
            </span>
            <span
              v-else-if="sessionStatusKind(item.id) === 'running'"
              class="chat-session-badge chat-session-badge-running"
            >
              <NSpin size="small" />
              {{ sessionStatusLabel(item.id) }}
            </span>
            <span
              v-else-if="sessionStatusKind(item.id) === 'interrupted'"
              class="chat-session-badge chat-session-badge-interrupted"
            >
              {{ sessionStatusLabel(item.id) }}
            </span>
            <span class="chat-session-item-time">
              {{ formatSessionTime(item.updatedAt) }}
            </span>
          </div>
        </div>
      </div>
    </div>
    <div v-if="plansOpen" class="chat-history-overlay">
      <div class="panel-header chat-history-overlay-header">
        <span class="chat-history-overlay-title">{{ t('chat.planCenter') }}</span>
        <CottageTooltip :content="t('common.close')" placement="top">
          <ElButton class="cottage-icon-btn" text @click="plansOpen = false">
            <template #icon><NIcon :component="CloseOutline" /></template>
          </ElButton>
        </CottageTooltip>
      </div>
      <div class="chat-history-overlay-body">
        <PlanCenter @close="plansOpen = false" />
      </div>
    </div>
  </div>
</template>
