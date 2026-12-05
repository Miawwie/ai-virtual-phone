"use client";

import { forwardRef, Fragment, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChatSession, ChatMessage, CHAT_APP_SETTINGS_UPDATED_EVENT, CHAT_INITIAL_VISIBLE_MESSAGE_COUNT, CHAT_LOAD_MORE_MESSAGE_COUNT, CHAT_REQUEST_REPLY_EVENT, loadChatAppSettings, loadChatMessages, loadChatContacts, loadChatSessions, saveChatSessions, pushChatMessage, updateChatMessage, deleteChatMessage, deleteChatMessagesFrom, deleteChatMessagesByIds, retractChatMessage, editChatMessage, updateMessageMediaData, replaceResponseBatchWithParts, replaceGroupResponseRound, isReadingDiscussMessage, isSystemInstructionMessage, createResponseBatchId, createResponseRoundId, getLatestStateValues, getLatestCharacterStateValues, compareChatMessages, isSessionStreamingEnabled } from "@/lib/chat-storage";
import { cleanStreamText, splitStreamPreviewSegments, stripLiteralTexts, stripXmlTagBlocks } from "@/lib/stream-preview";
import type { StateValue } from "@/lib/chat-storage";
import { parseStateValues, mergeStateValues } from "@/lib/state-value-parser";
import { parseAIResponse, type ParsedMessagePart } from "@/lib/rich-message-parser";
import { isKnownStickerLabel } from "@/lib/sticker-data";
import { translateReasoningText } from "@/lib/reasoning-translate";
import { MessageBubble, MediaDetailModal, prewarmStickerCache, BilingualTextBlock, isStandaloneHtmlPreviewContent, normalizeTextBubbleContent } from "./message-bubble";
import { GeneratedImageErrorDialog } from "./generated-image-error-dialog";
import { PhotoInputModal, TextPhotoModal, VoiceRecordModal, RedPacketModal, LocationInputModal, SystemInstructionModal } from "./rich-input-modals";
import { EmojiPanel, StickerPanel } from "./emoji-panel";
import { StickerSearchSuggest } from "./sticker-search-suggest";
import { StateValuesPanel } from "./state-values-panel";
import { generateChatCompletion, generateOfflineChatCompletion, flattenCompletionResult, ChatEngineError } from "@/lib/chat-engine";
import { formatOfflineTurnXml as formatOfflineTurnXmlShared, buildOfflinePromptHistory as buildOfflinePromptHistoryShared } from "@/lib/offline-prompt-builder";
import { getStatusRegionConfig, isCustomStatusRegionActive } from "@/lib/chat-status-region";
import { CustomStatusFrame } from "@/components/chat/custom-status-frame";
import { sendBrowserNotification } from "@/lib/browser-notification";
import { dispatchChatMessageNotice } from "@/lib/chat-notification-events";
import { shouldSendChatInputOnEnter } from "@/lib/chat-input-keyboard";
import { useChatBottomReserve } from "./use-chat-bottom-reserve";
import ReactMarkdown from "react-markdown";
import rehypeRaw from "rehype-raw";
import remarkGfm from "remark-gfm";
import { createPortal } from "react-dom";

import { loadCharacters } from "@/lib/character-storage";
import { Character } from "@/lib/character-types";
import { loadCustomAppChatPlusActions, type RegisteredCustomAppChatPlusAction } from "@/lib/custom-app-chat-directives";
import { CUSTOM_APPS_UPDATED_EVENT, getInstalledCustomApp } from "@/lib/custom-app-storage";
import { toCustomAppIconId, type InstalledCustomApp } from "@/lib/custom-app-types";
import { CustomAppRunner } from "@/components/app-market/custom-app-runner";
import { CustomAppForegroundBoundary } from "@/components/app-market/custom-app-failure";

import { ChatSettingsPanel } from "./chat-settings-panel";
import { VoiceCallScreen } from "./voice-call-screen";
import { VideoCallScreen } from "./video-call-screen";
import { GroupCallScreen } from "./group-call-screen";
import { TransferTargetModal } from "./transfer-target-modal";
import { GiftPickerModal } from "./gift-picker-modal";
import { ConfirmDialog } from "@/components/ui/modal";
import { deleteWeixinCloudMessagesFromCloud, emitWeixinSyncToast, syncAllWeixinBotRuntimesToCloud } from "@/lib/weixin-cloud-sync";
import { loadBindingConfig, loadPresets, loadRegexes, resolveBinding, resolveUserIdentity } from "@/lib/settings-storage";
import { generateGroupChatCompletion, generateGroupOfflineChatCompletion, parseGroupChatResponse, buildEditableGroupRoundText } from "@/lib/group-chat-engine";
import { appendChatOfflineTurn, deleteChatOfflineTurn, deleteChatOfflineTurnsFrom, extractThinkingTag, loadChatOfflineTurns, parseOfflineResponse, saveChatOfflineTurns, updateChatOfflineTurn, type ChatOfflineTurn } from "@/lib/chat-offline-storage";
import { applyDisplayRegex, applyEditRegex } from "@/lib/llm-prompt-assembler";
import { scheduleFollowUp, cancelFollowUp, cancelBackgroundGeneration, isBackgroundReplyGenerating } from "@/lib/follow-up-service";
import { useKeyboardDismissAutoSend } from "@/components/chat/use-keyboard-dismiss-auto-send";
import { cancelBailoutKey } from "@/lib/push-bailout-client";
import { PENDING_REPLY_PREFIX } from "@/lib/friend-request-engine";
import type { UserIdentity } from "@/components/settings/user-identity";
import { AlertCircle, Blocks, Check, Trash2, User, ChevronLeft, ChevronRight, Clapperboard, Clock, Gift, Languages, Loader2, MoreHorizontal, X } from "lucide-react";
import { setDebugChatState } from "@/lib/debug-store";
import { SessionCustomCSS } from "@/components/ui/session-custom-css";
import { setChatActive } from "@/lib/music-action-queue";
import { getMusicControlBridge } from "@/lib/music-control-bridge";
import { findPlayableMatch, getNeteaseLyrics, getNeteaseSongDetail } from "@/lib/music-service";
import { approveMemoryWriteRequest } from "@/lib/tool-executor";
import type { MemoryWriteRequest, ToolResult } from "@/lib/tool-executor";
import { formatChatUiTime } from "@/lib/chat-time";
import { parseActionTags } from "@/lib/action-parser";
import { kvGet, kvSet, kvRemove } from "@/lib/kv-db";
import { creditWalletBalance, payWithWalletBalance } from "@/lib/wallet-storage";
import { loadDeliveredShoppingGifts, type ShoppingGiftCandidate } from "@/lib/shopping-gift-utils";
import { settleShoppingPaymentRequest } from "@/lib/shopping-payment-request";
import type { RegexConfig } from "@/lib/settings-types";
import { MacroEngine } from "@/lib/macro-engine";
import {
    createPendingChatGeneratedImageData,
    generateAndApplyChatGeneratedImage,
    isPendingChatGeneratedImageMessage,
} from "@/lib/generated-image-retry";
import { scrollElementWithinContainer } from "@/lib/dom-scroll";
import { ChatFallbackAvatar } from "./chat-fallback-avatar";
import { ChatScreenEffectOverlay, type ActiveScreenEffect } from "./chat-screen-effect";
import {
    formatChatDiceResultMessage,
    isDiceOnlyMessage,
    matchChatScreenEffectRule,
    rollChatDiceFace,
} from "@/lib/chat-screen-effects";
import { abortableDelay, throwIfAborted } from "@/lib/abort-utils";
import { GROUP_SELF_KEY, canGroupAdminAct, applyGroupAdminAction, buildGroupAdminNoticeText, getGroupMemberDisplayName, getGroupMuteRemainingMs, getGroupRole, isGroupMuted, formatMuteRemainingLabel, resolveGroupMemberKeyByName, type GroupAdminAction } from "@/lib/group-admin";
import { extractTextToolDirectiveText } from "@/lib/text-tool-protocol";
import { emitChatPluginEvent, getChatPluginHookBus, runChatPluginTransform } from "@/lib/chat-plugin-hooks";
import { CHAT_PLUGIN_TOAST_EVENT, getChatPluginRuntime } from "@/lib/chat-plugin-runtime";
import { ChatPluginSlot } from "@/components/chat/chat-plugin-slot";

// ── Call system message detection ──────────────────────────
// Call messages are stored with user/assistant role for correct prompt alternation,
// but should render as centered system notifications in the UI.
const CALL_SYS_RE = /\[(?:我|I)(?:向.+)?(?:发起了|挂断了|拒绝了|取消了)(?:群?(?:语音|视频)通话)|\[(?:I|You)\s+(?:started|ended|declined|canceled)\s+(?:a\s+)?(?:group\s+)?(?:voice|video)\s+call/i;
function isCallSysMsg(msg: ChatMessage): boolean {
    return CALL_SYS_RE.test(msg.content);
}
/** Returns the effective UI role: call messages render as "system" regardless of stored role */
const ACTION_MEDIA_TYPES = new Set(["poke", "accept_red_packet", "decline_red_packet", "accept_transfer", "decline_transfer", "accept_payment_request", "decline_payment_request", "group_admin_notice"]);
// Poke/group admin notices/call logs render as gray system text without a folded panel entry —
// attaching status panels/inner monologues/state values to them would be hidden by the display layer, so skip them when mounting.
function canCarryFoldedPanel(part: { content?: string; mediaType?: ChatMessage["mediaType"] }): boolean {
    if (part.mediaType === "poke" || part.mediaType === "group_admin_notice") return false;
    return !CALL_SYS_RE.test(part.content || "");
}
function uiRole(msg: ChatMessage): string {
    if (msg.role === "system" || ACTION_MEDIA_TYPES.has(msg.mediaType || "")) return "system";
    if (isCallSysMsg(msg)) return "system";
    return msg.role;
}

function isChatRoomElementVisible(element: HTMLElement | null): boolean {
    if (!element || !element.isConnected) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = window.getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden";
}

function splitOfflineParagraphs(text: string): string[] {
    const normalized = text.replace(/\r\n?/g, "\n").trim();
    if (!normalized) return [];
    const splitPlainText = (value: string) => value
        .split(/\n\s*\n+/)
        .map(part => part.trim())
        .filter(Boolean);

    const parts: string[] = [];
    const fenceRx = /(^|\n)([ \t]*)(```|~~~)[^\n]*\n[\s\S]*?\n[ \t]*\3(?=\n|$)/g;
    let cursor = 0;
    let match: RegExpExecArray | null;

    while ((match = fenceRx.exec(normalized)) !== null) {
        const fenceStart = match.index + match[1].length;
        const before = normalized.slice(cursor, fenceStart);
        parts.push(...splitPlainText(before));

        const fencedBlock = normalized.slice(fenceStart, fenceRx.lastIndex).trim();
        if (fencedBlock) parts.push(fencedBlock);
        cursor = fenceRx.lastIndex;
    }

    parts.push(...splitPlainText(normalized.slice(cursor)));
    return parts;
}

function hasOfflineHtmlPreview(text: string): boolean {
    return splitOfflineParagraphs(text).some(part => isStandaloneHtmlPreviewContent(part));
}

const OfflineAssistantTextBlock = memo(function OfflineAssistantTextBlock({
    text,
    defaultExpanded,
}: {
    text: string;
    defaultExpanded: boolean;
}) {
    const paragraphs = useMemo(() => splitOfflineParagraphs(text), [text]);
    if (paragraphs.length <= 1) {
        return <BilingualTextBlock defaultExpanded="{defaultExpanded}" htmlFrameVariant="offline" mode="markdown" text="{text}"/>;
    }
    return (
        <div className="chat-offline-paragraph-stack">
            {paragraphs.map((paragraph, index) => (
                <div className="chat-offline-paragraph" key={`${index}-${paragraph.slice(0, 16)}`}>
                    <BilingualTextBlock defaultExpanded="{defaultExpanded}" htmlFrameVariant="offline" mode="markdown" text="{paragraph}"/>
                </div>
            ))}
        </div>
    );
});

const CHAT_VISUAL_MEDIA_TYPES = new Set([
    "sticker",
    "dice",
    "red_packet",
    "transfer",
    "payment_request",
    "gift",
    "contact_card",
    "image",
    "location",
    "music_share",
    "xiaohongshu_note_share",
    "app_card",
    "audio",
    "video",
    "quote",
    "media_file",
]);

const WEIXIN_CLOUD_DELETE_TIMEOUT_MS = 15000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error(message)), timeoutMs);
        promise.then(
            value => {
                window.clearTimeout(timer);
                resolve(value);
            },
            error => {
                window.clearTimeout(timer);
                reject(error);
            },
        );
    });
}

function getWeixinCloudDeleteTargetCount(messages: ChatMessage[]): number {
    const targets = new Set<string>();
    for (const message of messages) {
        const sync = message.cloudSync;
        if (sync?.source !== "weixin-cloud") continue;
        if (!sync.botId || !sync.externalId) continue;
        targets.add(`${sync.botId}\u0000${sync.externalId}`);
    }
    return targets.size;
}

const CHAT_MEDIA_BUBBLE_TYPES = new Set([
    "sticker",
    "dice",
    "red_packet",
    "transfer",
    "payment_request",
    "gift",
    "contact_card",
    "image",
    "location",
    "music_share",
    "xiaohongshu_note_share",
    "app_card",
    "media_file",
]);

const STANDALONE_CARD_BUBBLE_STYLE = {
    background: "transparent",
    border: "none",
    boxShadow: "none",
    backdropFilter: "none",
    WebkitBackdropFilter: "none",
    padding: 0,
    overflow: "visible",
} as const;

function getChatFlowVisibleContent(msg: ChatMessage, displayContent?: string): string {
    return normalizeTextBubbleContent(displayContent ?? msg.content);
}

function isChatVisualMedia(msg: ChatMessage): boolean {
    return !!msg.mediaType && CHAT_VISUAL_MEDIA_TYPES.has(msg.mediaType);
}
/** Single-line summary for the reasoning trigger bar: takes the first non-empty line and strips markdown markers */
function reasoningPreviewLine(text: string): string {
    for (const rawLine of text.split("\n")) {
        const line = rawLine
            .replace(/```+/g, "")
            .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
            .replace(/\*\*([^*]+)\*\*/g, "$1")
            .replace(/__([^_]+)__/g, "$1")
            .replace(/\*([^*]+)\*/g, "$1")
            .replace(/`([^`]+)`/g, "$1")
            .replace(/^\s*#{1,6}\s+/, "")
            .replace(/^\s*>\s+/, "")
            .replace(/^\s*[-*+]\s+/, "")
            .replace(/[*`]+/g, "")
            .trim();
        if (line) return line;
    }
    return "Thinking Process";
}

function isHiddenChatFlowMessage(msg: ChatMessage, displayContent?: string): boolean {
    if (msg.mediaType === "tool_result" || msg.mediaType === "tool_call") return true;
    return !isChatVisualMedia(msg)
        && !getChatFlowVisibleContent(msg, displayContent)
        && uiRole(msg) !== "system"
        && !msg.statusPanel
        && !msg.innerMonologue
        && !msg.reasoningText;
}

// ── Background generation tracking ──────────────────────────
const GENERATING_PREFIX = "chat-generating:";
const CHAT_BG_COMPLETE = "chat-bg-complete";
const CHAT_OFFLINE_MODE_PREFIX = "chat-offline-mode:";
const CHAT_THEATER_MODE_PREFIX = "chat-theater-mode:";
const GENERATING_LOCK_TTL_MS = 5 * 60 * 1000;
const OFFLINE_INITIAL_LOAD = 10;
const OFFLINE_LOAD_MORE_COUNT = 10;

type PendingNativeToolCall = {
    id: string;
    name: string;
};

type ActiveGenerationRun = {
    runId: string;
    controller: AbortController;
    pendingNativeToolCalls: PendingNativeToolCall[];
};

type GenerationRunGuard = {
    signal?: AbortSignal;
    isActive?: () => boolean;
};

type AssistantMessageDraft = Omit<ChatMessage, "id" | "createdAt" | "status"> & { status?: ChatMessage["status"] };

type ManagedGenerationOptions = {
    history: ChatMessage[];
    errorPrefix?: string;
    onDecline?: () => void | Promise<void>;
};

const activeGenerationRuns = new Map<string, ActiveGenerationRun>();
const activeOfflineGenerationRuns = new Map<string, Omit<ActiveGenerationRun, "pendingNativeToolCalls">>();

function generationLockKey(sessionId: string): string {
    return GENERATING_PREFIX + sessionId;
}

function setGenerationLock(sessionId: string): void {
    kvSet(generationLockKey(sessionId), JSON.stringify({ startedAt: Date.now() }));
}

function clearGenerationLock(sessionId: string): void {
    kvRemove(generationLockKey(sessionId));
}

function hasActiveGenerationLock(sessionId: string): boolean {
    const key = generationLockKey(sessionId);
    const raw = kvGet(key);
    if (!raw) return false;
    let startedAt = 0;
    try {
        const parsed = JSON.parse(raw);
        startedAt = Number(parsed?.startedAt) || 0;
    } catch {
        startedAt = 0;
    }
    if (!startedAt || Date.now() - startedAt > GENERATING_LOCK_TTL_MS) {
        kvRemove(key);
        return false;
    }
    return true;
}

function createGenerationRun(sessionId: string): ActiveGenerationRun {
    const existing = activeGenerationRuns.get(sessionId);
    existing?.controller.abort();
    const run: ActiveGenerationRun = {
        runId: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        controller: new AbortController(),
        pendingNativeToolCalls: [],
    };
    activeGenerationRuns.set(sessionId, run);
    return run;
}

function isGenerationRunActive(sessionId: string, runId: string): boolean {
    const run = activeGenerationRuns.get(sessionId);
    return Boolean(run && run.runId === runId && !run.controller.signal.aborted);
}

function finishGenerationRun(sessionId: string, runId: string): boolean {
    const run = activeGenerationRuns.get(sessionId);
    if (!run || run.runId !== runId) return false;
    activeGenerationRuns.delete(sessionId);
    return true;
}

function trackNativeToolCalls(sessionId: string, runId: string, calls: PendingNativeToolCall[]): void {
    const run = activeGenerationRuns.get(sessionId);
    if (!run || run.runId !== runId) return;
    const existingIds = new Set(run.pendingNativeToolCalls.map(call => call.id));
    for (const call of calls) {
        if (call.id && !existingIds.has(call.id)) {
            run.pendingNativeToolCalls.push(call);
            existingIds.add(call.id);
        }
    }
}

function resolveNativeToolCall(sessionId: string, runId: string, toolCallId: string): void {
    const run = activeGenerationRuns.get(sessionId);
    if (!run || run.runId !== runId) return;
    run.pendingNativeToolCalls = run.pendingNativeToolCalls.filter(call => call.id !== toolCallId);
}

function cancelGenerationRun(sessionId: string): ActiveGenerationRun | null {
    const run = activeGenerationRuns.get(sessionId);
    if (!run) return null;
    run.controller.abort();
    activeGenerationRuns.delete(sessionId);
    return run;
}

function isAbortLikeError(error: unknown): boolean {
    if (!error) return false;
    if (error instanceof DOMException && error.name === "AbortError") return true;
    if (error instanceof Error) {
        return error.name === "AbortError" || /aborted|abort/i.test(error.message);
    }
    return false;
}

function throwIfGenerationStopped(guard?: GenerationRunGuard): void {
    throwIfAborted(guard?.signal);
    if (guard?.isActive && !guard.isActive()) {
        throw new DOMException("Aborted", "AbortError");
    }
}

function createOfflineGenerationRun(sessionId: string): Omit<ActiveGenerationRun, "pendingNativeToolCalls"> {
    const existing = activeOfflineGenerationRuns.get(sessionId);
    existing?.controller.abort();
    const run = {
        runId: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        controller: new AbortController(),
    };
    activeOfflineGenerationRuns.set(sessionId, run);
    return run;
}

function isOfflineGenerationRunActive(sessionId: string, runId: string): boolean {
    const run = activeOfflineGenerationRuns.get(sessionId);
    return Boolean(run && run.runId === runId && !run.controller.signal.aborted);
}

function finishOfflineGenerationRun(sessionId: string, runId: string): boolean {
    const run = activeOfflineGenerationRuns.get(sessionId);
    if (!run || run.runId !== runId) return false;
    activeOfflineGenerationRuns.delete(sessionId);
    return true;
}

function cancelOfflineGenerationRun(sessionId: string): boolean {
    const run = activeOfflineGenerationRuns.get(sessionId);
    if (!run) return false;
    run.controller.abort();
    activeOfflineGenerationRuns.delete(sessionId);
    return true;
}

// ── Rich media reprocessing on mount ──────────────────────────

const TIME_GAP = 1 * 60 * 1000;

function shouldShowTimestamp(currentMsg: string, prevMsg: string | null): boolean {
    if (!prevMsg) return true; // First message always shows time
    return new Date(currentMsg).getTime() - new Date(prevMsg).getTime() > TIME_GAP;
}

type ChatRoomProps = {
    session: ChatSession;
    onBack: () => void;
    /** Callback when session is deleted in settings: parent unmounts this chat room and returns to list */
    onDeleted?: () => void;
};

type OfflineActionTarget = {
    turnId: string;
    role: "user" | "assistant";
};

type ContextMenuAnchor = {
    x: number;
    y: number;
};

type RenderChatMessage = ChatMessage & {
    displayProjected?: boolean;
    displaySourceId?: string;
};

type ScrollAnchorSnapshot = {
    messageId: string;
    offsetDelta: number;
};

type PendingMessageJump = {
    messageId: string;
    fallbackMessageId?: string;
};

const TRANSIENT_MESSAGE_PREFIX = "ui-transient-";
type RichModalKind = "photo" | "text_photo" | "red_packet" | "transfer" | "location" | "transfer_target" | "voice_msg" | "gift" | "system_instruction";
type ChatTextInputHandle = {
    appendText: (text: string, options?: { focus?: boolean }) => void;
    clear: () => void;
};
type OfflineTextInputHandle = {
    clear: () => void;
    setText: (text: string) => void;
    restoreIfEmpty: (text: string) => void;
};

function isTransientMessage(msg: Pick<ChatMessage, "id"> | string): boolean {
    return (typeof msg === "string" ? msg : msg.id).startsWith(TRANSIENT_MESSAGE_PREFIX);
}

function copyTextToClipboard(text: string): void {
    const fallbackCopy = () => {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.cssText = "position:fixed;left:-9999px;top:-9999px;opacity:0";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        try { document.execCommand("copy"); } catch {}
        document.body.removeChild(ta);
    };
    if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).catch(fallbackCopy);
    } else {
        fallbackCopy();
    }
}

function MemoryWriteRequestCard({
    msg,
    onApprove,
    onIgnore,
}: {
    msg: ChatMessage;
    onApprove: (msg: ChatMessage) => void | Promise<void>;
    onIgnore: (msg: ChatMessage) => void;
}) {
    const status = msg.mediaData?.memoryRequestStatus || "pending";
    const content = msg.mediaData?.memoryContent || msg.content;
    const reason = msg.mediaData?.memoryReason;
    const importance = msg.mediaData?.memoryImportance;
    const statusText = status === "approved" ? "Saved to long-term memory" : status === "ignored" ? "Ignored" : "Waiting for your confirmation";

    return (
        <div className="w-[280px] rounded-2xl border border-[var(--c-border)] bg-[var(--c-card)]/95 backdrop-blur px-4 py-3 flex flex-col gap-3 ui-bubble-shadow">
            <div className="flex items-center justify-between gap-3">
                <span className="menu-label">Wants to remember this</span>
                <span className="menu-desc !mt-0 shrink-0">{statusText}</span>
            </div>
            <div className="rounded-xl bg-[var(--c-input)]/70 px-3 py-2">
                <p className="menu-desc !mt-0 leading-6 whitespace-pre-wrap">{content}</p>
            </div>
            {(reason || typeof importance === "number") && (
                <div className="flex flex-col gap-1">
                    {reason && <span className="menu-desc !mt-0">Reason: {reason}</span>}
                    {typeof importance === "number" && <span className="menu-desc !mt-0">Importance: {importance.toFixed(2)}</span>}
                </div>
            )}
            {status === "pending" ? (
                <div className="flex gap-2">
                    <button onClick={() => void onApprove(msg)} className="ui-btn ui-btn-primary flex-1">Confirm</button>
                    <button onClick={() => onIgnore(msg)} className="ui-btn ui-btn-outline flex-1">Ignore</button>
                </div>
            ) : null}
        </div>
    );
}

function SystemInstructionCard({ content }: { content: string }) {
    return (
        <>
            <div className="chat-system-instruction-head">
                <span className="chat-system-instruction-title">System Instruction</span>
            </div>
            <div className="chat-system-instruction-body">{content}</div>
        </>
    );
}

type CustomChatPlusPresentation = "panel" | "modal" | "fullscreen" | "none";

type ActiveCustomChatPlus = {
    app: InstalledCustomApp;
    action: RegisteredCustomAppChatPlusAction;
    presentation: Exclude<CustomChatPlusPresentation, "fullscreen">;
    launchContext: Record<string, unknown>;
};

function getCustomChatPlusPresentation(action: RegisteredCustomAppChatPlusAction): CustomChatPlusPresentation {
    if (action.presentation === "fullscreen" || action.presentation === "app") return "fullscreen";
    if (action.presentation === "modal") return "modal";
    if (action.presentation === "none") return "none";
    return "panel";
}

function normalizeCustomPanelHeight(value: unknown): string | undefined {
    const text = String(value ?? "").trim();
    if (!text) return undefined;
    if (/^\d{2,3}$/.test(text)) return `${Math.max(220, Math.min(680, Number(text)))}px`;
    if (/^\d{2,3}px$/.test(text)) return text;
    if (/^\d{2,3}vh$/.test(text)) return text;
    if (/^calc\([^)]+\)$/.test(text)) return text;
    return undefined;
}

const ChatTextInputBar = memo(forwardRef<ChatTextInputHandle, {
    characterName: string;
    characterId: string;
    stickerCharacterIds?: string[];
    isGroup: boolean;
    isSpectator: boolean;
    muteUntilMs: number;
    isGenerating: boolean;
    theaterMode: boolean;
    enterToSendEnabled: boolean;
    quotingMessage: ChatMessage | null;
    showEmojiPanel: boolean;
    showStickerPanel: boolean;
    showPlusMenu: boolean;
    customPlusActions: RegisteredCustomAppChatPlusAction[];
    onClearQuote: () => void;
    onToggleOfflineMode: () => void;
    onClosePanels: () => void;
    onToggleEmojiPanel: () => void;
    onToggleStickerPanel: () => void;
    onTogglePlusMenu: () => void;
    onToggleTheaterMode: () => void;
    onCloseTheaterMode: () => void;
    onOpenRichModal: (modal: RichModalKind) => void;
    onOpenCustomPlusAction: (action: RegisteredCustomAppChatPlusAction) => void;
    onStartVideoCall: () => void;
    onStartVoiceCall: () => void;
    onSendText: (text: string, options?: { autoReply?: boolean }) => boolean;
    onStopGeneration: () => void;
    onTriggerAIResponse: () => void;
    onSendSticker: (name: string, url?: string) => void;
}>(function ChatTextInputBar({
    characterName,
    characterId,
    stickerCharacterIds,
    isGroup,
    isSpectator,
    muteUntilMs,
    isGenerating,
    theaterMode,
    enterToSendEnabled,
    quotingMessage,
    showEmojiPanel,
    showStickerPanel,
    showPlusMenu,
    customPlusActions,
    onClearQuote,
    onToggleOfflineMode,
    onClosePanels,
    onToggleEmojiPanel,
    onToggleStickerPanel,
    onTogglePlusMenu,
    onToggleTheaterMode,
    onCloseTheaterMode,
    onOpenRichModal,
    onOpenCustomPlusAction,
    onStartVideoCall,
    onStartVoiceCall,
    onSendText,
    onStopGeneration,
    onTriggerAIResponse,
    onSendSticker,
}, ref) {
    const [inputText, setInputText] = useState("");
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    // Sticker search suggestions: set to true on ESC/blur to hide, re-enabled on input change
    const [suggestClosed, setSuggestClosed] = useState(false);
    // Spectator group / muted: lock input and rich media triggers, leaving only offline toggle and generate button
    const [muteNowTick, setMuteNowTick] = useState(() => Date.now());
    useEffect(() => {
        if (!muteUntilMs || muteUntilMs <= Date.now()) return;
        const timer = window.setInterval(() => setMuteNowTick(Date.now()), 30000);
        return () => window.clearInterval(timer);
    }, [muteUntilMs]);
    const muteRemainingMs = muteUntilMs > muteNowTick ? muteUntilMs - muteNowTick : 0;
    const inputLocked = isSpectator || muteRemainingMs > 0;

    const resetTextareaHeight = () => {
        if (textareaRef.current) textareaRef.current.style.height = "auto";
    };

    const appendText = useCallback((text: string, options?: { focus?: boolean }) => {
        setInputText(prev => prev + text);
        requestAnimationFrame(() => {
            const ta = textareaRef.current;
            if (!ta) return;
            ta.style.height = "auto";
            ta.style.height = Math.min(ta.scrollHeight, 120) + "px";
            if (options?.focus !== false) ta.focus();
        });
    }, []);

    useImperativeHandle(ref, () => ({
        appendText,
        clear: () => {
            setInputText("");
            resetTextareaHeight();
        },
    }), [appendText]);

    const handleSubmit = () => {
        if (inputLocked) return;
        if (isGenerating) {
            onStopGeneration();
            return;
        }
        const trimmed = inputText.trim();
        if (!trimmed) return;
        if (!onSendText(trimmed)) return;
        setInputText("");
        resetTextareaHeight();
        onClosePanels();
    };

    const panelOpen = showEmojiPanel || showStickerPanel || showPlusMenu;
    const suggestCharacterIds = useMemo(
        () => (isGroup ? (stickerCharacterIds || []) : characterId ? [characterId] : []),
        [isGroup, stickerCharacterIds, characterId],
    );
    const suggestEnabled = !inputLocked && !panelOpen && !suggestClosed && inputText.trim().length > 0;
    const plusMenuItems = [
        { icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--c-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2" /><circle cx="8.5" cy="8.5" r="1.5" /><polyline points="21 15 16 10 5 21" /></svg>, label: "Photo", onClick: () => onOpenRichModal("photo") },
        { icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--c-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2" /><line x1="7" y1="8" x2="17" y2="8" /><line x1="7" y1="12" x2="14" y2="12" /><line x1="7" y1="16" x2="11" y2="16" /></svg>, label: "Text Image", onClick: () => onOpenRichModal("text_photo") },
        { icon: <AlertCircle size={22} strokeWidth={1.5} color="var(--c-text)" />, label: "System Prompt", onClick: () => onOpenRichModal("system_instruction") },
        { icon: <Clapperboard size={22} strokeWidth={1.5} color={theaterMode ? "var(--c-icon-active)" : "var(--c-text)"} />, label: "Side Story Mode", active: theaterMode, onClick: onToggleTheaterMode },
        { icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--c-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M23 7l-7 5 7 5V7z" /><rect x="1" y="5" width="15" height="14" rx="2" ry="2" /></svg>, label: "Video Call", onClick: onStartVideoCall },
        { icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--c-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" /><path d="M19 10v2a7 7 0 0 1-14 0v-2" /><line x1="12" y1="19" x2="12" y2="22" /></svg>, label: "Voice Call", onClick: onStartVoiceCall },
        { icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--c-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="5" width="20" height="14" rx="2" /><line x1="2" y1="10" x2="22" y2="10" /></svg>, label: "Red Packet", onClick: () => onOpenRichModal("red_packet") },
        { icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--c-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><text x="12" y="16" textAnchor="middle" fontSize="12" fill="var(--c-text)" stroke="none">¥</text></svg>, label: "Transfer", onClick: () => onOpenRichModal(isGroup ? "transfer_target" : "transfer") },
        { icon: <Gift size={22} strokeWidth={1.5} color="var(--c-text)" />, label: "Gift", onClick: () => onOpenRichModal("gift") },
        { icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--c-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" /><circle cx="12" cy="10" r="3" /></svg>, label: "Location", onClick: () => onOpenRichModal("location") },
        { icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--c-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" /><path d="M19 10v2a7 7 0 0 1-14 0v-2" /><line x1="12" y1="19" x2="12" y2="22" /><line x1="8" y1="22" x2="16" y2="22" /></svg>, label: "Voice Msg", onClick: () => onOpenRichModal("voice_msg") },
        ...customPlusActions.map(action => ({
            icon: action.appIconDataUrl
                ? <span className="chat-plus-custom-app-icon" style={{ backgroundImage: `url(${action.appIconDataUrl})` }} aria-hidden="true" />
                : <Blocks size={22} strokeWidth={1.5} color="var(--c-text)" />,
            label: action.label,
            onClick: () => onOpenCustomPlusAction(action),
        })),
    ];

    return (
        <div className="chat-input-bar chat-room-main-pane flex flex-col" data-ui="input">
            {theaterMode && (
                <div className="chat-theater-mode-strip" role="status">
                    <span className="chat-theater-mode-icon" aria-hidden="true">
                        <Clapperboard size={16} strokeWidth={1.8} />
                    </span>
                    <span className="chat-theater-mode-title">Side Story Mode</span>
                    <button
                        type="button"
                        className="chat-theater-mode-close"
                        onClick={onCloseTheaterMode}
                        aria-label="Close Side Story Mode"
                        title="Close Side Story Mode"
                    >
                        <X size={14} strokeWidth={2} />
                    </button>
                </div>
            )}
            {quotingMessage && (
                <div className="chat-quote-bar">
                    <div className="flex-1 ts-12 text-[var(--c-icon)] overflow-hidden text-ellipsis whitespace-nowrap">
                        Quoting {quotingMessage.role === "user" ? "You" : characterName}: {quotingMessage.content.slice(0, 40)}
                    </div>
                    <button onClick={onClearQuote} className="ui-bare-btn text-[var(--c-icon)] ts-16 leading-none p-[2px]">✕</button>
                </div>
            )}

            {suggestEnabled && (
                <StickerSearchSuggest
                    query={inputText}
                    characterIds={suggestCharacterIds}
                    onSend={(name, url) => {
                        onSendSticker(name, url);
                        setInputText("");
                        resetTextareaHeight();
                    }}
                    onClose={() => setSuggestClosed(true)}
                />
            )}
            <textarea
                ref={textareaRef}
                rows={1}
                value={inputText}
                onChange={e => {
                    setInputText(e.target.value);
                    setSuggestClosed(false);
                    e.target.style.height = "auto";
                    e.target.style.height = Math.min(e.target.scrollHeight, 120) + "px";
                }}
                onFocus={(e) => {
                    if (panelOpen) {
                        e.target.blur();
                        onClosePanels();
                        const target = e.target as HTMLTextAreaElement;
                        requestAnimationFrame(() => requestAnimationFrame(() => target.focus()));
                    }
                    setSuggestClosed(false);
                }}
                onBlur={() => setSuggestClosed(true)}
                onKeyDown={e => {
                    if (e.key === "Escape") {
                        setSuggestClosed(true);
                        return;
                    }
                    if (shouldSendChatInputOnEnter(e, enterToSendEnabled)) {
                        e.preventDefault();
                        handleSubmit();
                    }
                }}
                enterKeyHint={enterToSendEnabled ? "send" : "enter"}
                className="chat-input-textarea"
                disabled={inputLocked}
                placeholder={inputLocked
                    ? (isSpectator ? "Spectating — you are not in this group" : `Muted, ${Math.ceil(muteRemainingMs / 60000)}m remaining`)
                    : (theaterMode ? "Write side story prompt..." : undefined)}
            />

            <div className="chat-input-actions">
                <button
                    onClick={onToggleOfflineMode}
                    className="ui-bare-btn text-[var(--c-text)] chat-offline-toggle"
                    aria-label="Offline Mode"
                    title="Offline Mode"
                >
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 0 1 18 0Z" />
                        <circle cx="12" cy="10" r="3" />
                    </svg>
                </button>
                <button onClick={onToggleEmojiPanel} disabled={inputLocked} className="ui-bare-btn text-[var(--c-text)]" style={inputLocked ? { opacity: 0.35 } : undefined}>
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><path d="M8 14s1.5 2 4 2 4-2 4-2" /><line x1="9" y1="9" x2="9.01" y2="9" /><line x1="15" y1="9" x2="15.01" y2="9" /></svg>
                </button>
                <button onClick={onToggleStickerPanel} disabled={inputLocked} className="ui-bare-btn text-[var(--c-text)]" style={inputLocked ? { opacity: 0.35 } : undefined}>
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M15.5 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3Z" /><polyline points="14 3 14 8 21 8" /><path d="M8 13h0" /><path d="M16 13h0" /><path d="M10 17c.5.3 1.2.5 2 .5s1.5-.2 2-.5" /></svg>
                </button>
                <button onClick={onTogglePlusMenu} disabled={inputLocked} className="ui-bare-btn text-[var(--c-text)]" style={inputLocked ? { opacity: 0.35 } : undefined}>
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="16" /><line x1="8" y1="12" x2="16" y2="12" /></svg>
                </button>
                <button
                    onClick={handleSubmit}
                    disabled={!isGenerating && (inputLocked || !inputText.trim())}
                    style={inputLocked && !isGenerating ? { opacity: 0.35 } : undefined}
                    className="ui-bare-btn text-[var(--c-text)]"
                    aria-label={isGenerating ? "Stop generation" : "Send"}
                    title={isGenerating ? "Stop generation" : "Send"}
                >
                    {isGenerating ? (
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <circle cx="12" cy="12" r="10" />
                            <rect x="9" y="9" width="6" height="6" rx="1" />
                        </svg>
                    ) : (
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>
                    )}
                </button>
                {!isGenerating && (
                    <button
                        className="ui-bare-btn text-[var(--c-text)]"
                        title={!inputLocked && inputText.trim() ? "Send input and trigger reply" : "Trigger AI reply"}
                        onClick={() => {
                            const trimmed = inputText.trim();
                            // If input has text: send it and immediately trigger model reply in one tap;
                            // if empty, just trigger AI proactive reply
                            if (!inputLocked && trimmed) {
                                if (!onSendText(trimmed, { autoReply: true })) return;
                                setInputText("");
                                resetTextareaHeight();
                            } else {
                                onTriggerAIResponse();
                            }
                            onClosePanels();
                        }}
                    >
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.582a.5.5 0 0 1 0 .963L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
                            <path d="M20 3v4" /><path d="M22 5h-4" />
                        </svg>
                    </button>
                )}
            </div>

            {showPlusMenu && (
                <div className="chat-plus-menu">
                    {plusMenuItems.map((item, i) => (
                        <div key={`${item.label}-${i}`} onClick={item.onClick} className="chat-plus-menu-item flex flex-col items-center gap-1.5 cursor-pointer" {...(item.active ? { "data-active": "" } : {})}>
                            <div className="chat-plus-icon-box">
                                {item.icon}
                            </div>
                            <span className="ts-11 text-[var(--c-text)]">{item.label}</span>
                        </div>
                    ))}
                </div>
            )}
            {showPlusMenu && (
                <ChatPluginSlot name="chat.inputToolbar" slotProps={{ isGroup }} className="chat-plugin-input-toolbar" />
            )}

            {showEmojiPanel && (
                <EmojiPanel
                    onSelect={(emoji) => appendText(emoji, { focus: false })}
                    onEffectSend={(text) => {
                        if (inputLocked || isGenerating) return;
                        onSendText(text);
                        onClosePanels();
                    }}
                />
            )}

            {showStickerPanel && (
                <StickerPanel
                    onSend={onSendSticker}
                    characterId={characterId}
                    characterIds={stickerCharacterIds}
                />
            )}
        </div>
    );
}));

const OfflineTextInputBar = memo(forwardRef<OfflineTextInputHandle, {
    isOfflineGenerating: boolean;
    isSpectator: boolean;
    showEmojiPanel: boolean;
    enterToSendEnabled: boolean;
    onToggleOfflineMode: () => void;
    onCloseEmojiPanel: () => void;
    onToggleEmojiPanel: () => void;
    onSendText: (text: string) => boolean;
    onStopGeneration: () => void;
}>(function OfflineTextInputBar({
    isOfflineGenerating,
    isSpectator,
    showEmojiPanel,
    enterToSendEnabled,
    onToggleOfflineMode,
    onCloseEmojiPanel,
    onToggleEmojiPanel,
    onSendText,
    onStopGeneration,
}, ref) {
    const [inputText, setInputText] = useState("");
    const inputTextRef = useRef("");
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);

    const resetTextareaHeight = () => {
        if (textareaRef.current) textareaRef.current.style.height = "auto";
    };

    const resizeTextarea = useCallback(() => {
        const ta = textareaRef.current;
        if (!ta) return;
        ta.style.height = "auto";
        ta.style.height = Math.min(ta.scrollHeight, 120) + "px";
    }, []);

    const setTextAndResize = useCallback((text: string) => {
        inputTextRef.current = text;
        setInputText(text);
        requestAnimationFrame(resizeTextarea);
    }, [resizeTextarea]);

    const appendText = useCallback((text: string, options?: { focus?: boolean }) => {
        const nextText = inputTextRef.current + text;
        inputTextRef.current = nextText;
        setInputText(nextText);
        requestAnimationFrame(() => {
            resizeTextarea();
            if (options?.focus !== false) textareaRef.current?.focus();
        });
    }, [resizeTextarea]);

    useImperativeHandle(ref, () => ({
        clear: () => {
            inputTextRef.current = "";
            setInputText("");
            resetTextareaHeight();
        },
        setText: setTextAndResize,
        restoreIfEmpty: (text: string) => {
            if (inputTextRef.current.trim()) return;
            setTextAndResize(text);
        },
    }), [setTextAndResize]);

    const handleSubmit = () => {
        if (isOfflineGenerating) {
            onSendText(inputTextRef.current);
            return;
        }
        const trimmed = inputTextRef.current.trim();
        if (!trimmed && !isSpectator) return;
        if (!onSendText(trimmed)) return;
        inputTextRef.current = "";
        setInputText("");
        resetTextareaHeight();
    };

    return (
        <div className="chat-input-bar chat-room-main-pane flex flex-col" data-ui="input">
            <textarea
                ref={textareaRef}
                rows={1}
                value={inputText}
                onChange={e => {
                    inputTextRef.current = e.target.value;
                    setInputText(e.target.value);
                    e.target.style.height = "auto";
                    e.target.style.height = Math.min(e.target.scrollHeight, 120) + "px";
                }}
                onFocus={(e) => {
                    if (showEmojiPanel) {
                        e.target.blur();
                        onCloseEmojiPanel();
                        const target = e.target as HTMLTextAreaElement;
                        requestAnimationFrame(() => requestAnimationFrame(() => target.focus()));
                    }
                }}
                onKeyDown={e => {
                    if (shouldSendChatInputOnEnter(e, enterToSendEnabled)) {
                        e.preventDefault();
                        handleSubmit();
                    }
                }}
                enterKeyHint={enterToSendEnabled ? "send" : "enter"}
                className="chat-input-textarea"
                disabled={isSpectator}
                placeholder={isSpectator ? "Spectating — tap the right button to advance their offline interaction" : undefined}
            />
            <div className="chat-input-actions">
                <button
                    type="button"
                    onClick={onToggleOfflineMode}
                    disabled={isOfflineGenerating}
                    className="ui-bare-btn text-[var(--c-text)]"
                    aria-label="Back to Online Mode"
                    title="Back to Online Mode"
                >
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4Z" />
                        <path d="M8 9h8" />
                        <path d="M8 13h5" />
                    </svg>
                </button>
                <button
                    onClick={onToggleEmojiPanel}
                    disabled={isSpectator}
                    className="ui-bare-btn text-[var(--c-text)]"
                    style={isSpectator ? { opacity: 0.35 } : undefined}
                    aria-label="Emoji"
                    title="Emoji"
                >
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><path d="M8 14s1.5 2 4 2 4-2 4-2" /><line x1="9" y1="9" x2="9.01" y2="9" /><line x1="15" y1="9" x2="15.01" y2="9" /></svg>
                </button>
                <button
                    type="button"
                    onClick={() => { if (isOfflineGenerating) onStopGeneration(); else handleSubmit(); }}
                    disabled={!isOfflineGenerating && !isSpectator && !inputText.trim()}
                    className="ui-bare-btn text-[var(--c-text)]"
                    aria-label={isOfflineGenerating ? "Stop offline generation" : "Send"}
                    title={isOfflineGenerating ? "Stop offline generation" : "Send"}
                >
                    {isOfflineGenerating ? (
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <circle cx="12" cy="12" r="10" />
                            <rect x="9" y="9" width="6" height="6" rx="1" />
                        </svg>
                    ) : (
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>
                    )}
                </button>
            </div>
            {showEmojiPanel && (
                <EmojiPanel onSelect={(emoji) => appendText(emoji, { focus: false })} />
            )}
        </div>
    );
}));

export function ChatRoom({ session, onBack, onDeleted }: ChatRoomProps) {
    const [liveCSS, setLiveCSS] = useState(session.customCSS || "");
    const [messages, setMessages] = useState<ChatMessage[]>([]);
    const [transientMessages, setTransientMessages] = useState<ChatMessage[]>([]);
    const [stickerReady, setStickerReady] = useState(false);
    const [character, setCharacter] = useState<Character | null>(() => {
        const chars = loadCharacters();
        return chars.find(c => c.id === session.contactId) || null;
    });
    const [isGenerating, setIsGenerating] = useState(false);
    const [offlineMode, setOfflineMode] = useState(false);
    const [theaterMode, setTheaterMode] = useState(() => kvGet(CHAT_THEATER_MODE_PREFIX + session.id) === "1");
    const [offlineTurns, setOfflineTurns] = useState<ChatOfflineTurn[]>([]);
    const [offlineVisibleCount, setOfflineVisibleCount] = useState(OFFLINE_INITIAL_LOAD);
    const [pendingOfflineUserText, setPendingOfflineUserText] = useState("");
    const [isOfflineGenerating, setIsOfflineGenerating] = useState(false);
    // Streaming generation preview: one for online (1-on-1/group) and one for offline, updated live and cleared on completion
    const [streamPreview, setStreamPreview] = useState<null | {
        /** 1-on-1: finalized bubble segments split by blank lines, last segment is actively typing */
        texts?: string[];
        parts?: { characterId: string; characterName: string; texts: string[] }[];
    }>(null);
    const [offlineStreamPreview, setOfflineStreamPreview] = useState<null | { content: string; summary: string }>(null);
    const streamAccumRef = useRef("");
    const offlineStreamAccumRef = useRef("");
    // rAF coalescing frame for online streaming preview parsing (rate-limited: parse full text at most once per frame)
    const streamParseFrameRef = useRef(0);
    // rAF coalescing frame for offline streaming preview parsing
    const offlineStreamFrameRef = useRef(0);
    const [activeOfflineTarget, setActiveOfflineTarget] = useState<OfflineActionTarget | null>(null);
    const [editingOfflineTarget, setEditingOfflineTarget] = useState<OfflineActionTarget | null>(null);
    const [editingOfflineContent, setEditingOfflineContent] = useState("");
    const [regexRevision, setRegexRevision] = useState(0);
    // Whether there are unsent user messages waiting for AI generation
    const [pendingGenerate, setPendingGenerate] = useState(false);
    const [chatToast, setChatToast] = useState<string | null>(null);
    const chatToastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
    // Auto image generation failure: show modal alert once and dismiss on close
    const [imageGenerationFailure, setImageGenerationFailure] = useState<string | null>(null);
    const [cloudDeletePending, setCloudDeletePending] = useState<{ count: number } | null>(null);
    const [showPlusMenu, setShowPlusMenu] = useState(false);
    const [customPlusActions, setCustomPlusActions] = useState<RegisteredCustomAppChatPlusAction[]>(() => loadCustomAppChatPlusActions());
    const [activeCustomChatPlus, setActiveCustomChatPlus] = useState<ActiveCustomChatPlus | null>(null);
    const [showSettings, setShowSettings] = useState(false);
    const [showVoiceCall, setShowVoiceCall] = useState(false);
    const [showVideoCall, setShowVideoCall] = useState(false);
    const [callMinimized, setCallMinimized] = useState(false);
    const [callInitiator, setCallInitiator] = useState<"user" | "character">("user");
    const [callInitiatorName, setCallInitiatorName] = useState<string>("");
    const [userIdentity, setUserIdentity] = useState<UserIdentity | null>(null);
    const [enterToSendEnabled, setEnterToSendEnabled] = useState(() => loadChatAppSettings().enterToSendEnabled === true);

    // Rich media input modals
    const [richModal, setRichModal] = useState<RichModalKind | null>(null);
    const [transferTarget, setTransferTarget] = useState<Character | null>(null);
    // Media detail modal (red packet / transfer detail view)
    const [mediaDetailMsg, setMediaDetailMsg] = useState<ChatMessage | null>(null);
    // Quote reply
    const [quotingMessage, setQuotingMessage] = useState<ChatMessage | null>(null);
    // Emoji panel
    const [showEmojiPanel, setShowEmojiPanel] = useState(false);
    const [showStickerPanel, setShowStickerPanel] = useState(false);
    const chatTextInputRef = useRef<ChatTextInputHandle | null>(null);
    const offlineTextInputRef = useRef<OfflineTextInputHandle | null>(null);// Long-press / context menu for messages
    const [activeMsg, setActiveMsg] = useState<ChatMessage | null>(null);
    const [contextMenuAnchor, setContextMenuAnchor] = useState<ContextMenuAnchor | null>(null);
    const [editingMsg, setEditingMsg] = useState<ChatMessage | null>(null);
    const [editContent, setEditContent] = useState("");
    // Batch delete mode
    const [batchSelectMode, setBatchSelectMode] = useState(false);
    const [selectedMsgIds, setSelectedMsgIds] = useState<Set<string>>(new Set());
    const [confirmDeleteMode, setConfirmDeleteMode] = useState<"none" | "batch" | "clear">("none");
    // Auto-reply timers (for AI poke / red packet / transfer reactions)
    const pokeAutoReplyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
    const redPacketAutoReplyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
    const transferAutoReplyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

    // Track whether the user has manually scrolled away from the bottom
    const userScrolledUpRef = useRef(false);
    const lastScrollTopRef = useRef(0);
    // Pagination: number of messages currently visible (from the end of messages)
    const [visibleCount, setVisibleCount] = useState(CHAT_INITIAL_VISIBLE_MESSAGE_COUNT);
    const isLoadingMoreRef = useRef(false);
    const isLoadingMoreOfflineRef = useRef(false);
    const prevMessagesLenRef = useRef(0);
    const prevOfflineLenRef = useRef(0);
    const [activeScreenEffect, setActiveScreenEffect] = useState<ActiveScreenEffect | null>(null);
    const playedScreenEffectKeysRef = useRef<Set<string>>(new Set());
    const lastScreenEffectAtRef = useRef<number>(0);
    const [showStateValuesPanel, setShowStateValuesPanel] = useState(false);
    const scrollContainerRef = useRef<HTMLDivElement>(null);
    const pendingScrollAnchorRef = useRef<ScrollAnchorSnapshot | null>(null);
    const pendingMessageJumpRef = useRef<PendingMessageJump | null>(null);
    const [highlightedJumpMessageId, setHighlightedJumpMessageId] = useState<string | null>(null);
    const jumpHighlightTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
    const listEndRef = useRef<HTMLDivElement>(null);
    const pageRootRef = useRef<HTMLDivElement>(null);
    const chatRoomActiveRef = useRef(true);
    const sessionRef = useRef(session);
    sessionRef.current = session;
    const isGroup = session.type === "group";
    const [currentSession, setCurrentSession] = useState<ChatSession>(session);
    const currentSessionRef = useRef(currentSession);
    currentSessionRef.current = currentSession;

    useEffect(() => {
        setCurrentSession(session);
        setLiveCSS(session.customCSS || "");
    }, [session]);

    // Spectator group: user is not in memberIds or mutedMembers (not applicable to self)
    const isSpectator = isGroup && Array.isArray(currentSession.memberIds) && !currentSession.memberIds.includes(GROUP_SELF_KEY);
    const selfMuteUntilMs = isGroup ? getGroupMuteRemainingMs(currentSession.mutedMembers, GROUP_SELF_KEY) : 0;

    // Keep character and user identity updated in real time (so name/avatar/bio edits apply immediately)
    useEffect(() => {
        const updateCharacter = () => {
            const chars = loadCharacters();
            const c = chars.find(ch => ch.id === session.contactId) || null;
            setCharacter(c);
            setUserIdentity(resolveUserIdentity(c));
        };
        updateCharacter();
        window.addEventListener("character-updated", updateCharacter);
        window.addEventListener("user-identity-updated", updateCharacter);
        return () => {
            window.removeEventListener("character-updated", updateCharacter);
            window.removeEventListener("user-identity-updated", updateCharacter);
        };
    }, [session.contactId]);

    useEffect(() => {
        const syncChatSettings = () => {
            setEnterToSendEnabled(loadChatAppSettings().enterToSendEnabled === true);
        };
        syncChatSettings();
        window.addEventListener(CHAT_APP_SETTINGS_UPDATED_EVENT, syncChatSettings);
        return () => window.removeEventListener(CHAT_APP_SETTINGS_UPDATED_EVENT, syncChatSettings);
    }, []);

    useEffect(() => {
        setCustomPlusActions(loadCustomAppChatPlusActions());
    }, [session.id, session.contactId]);

    const handleOpenCustomPlusAction = useCallback((action: RegisteredCustomAppChatPlusAction) => {
        const app = getInstalledCustomApp(action.appId);
        if (!app) {
            setChatToast(`App "${action.appTitle || action.appId}" is not installed`);
            return;
        }
        const presentation = getCustomChatPlusPresentation(action);
        if (presentation === "none") {
            setChatToast(`Triggered ${action.label}`);
            return;
        }
        setShowPlusMenu(false);
        setActiveCustomChatPlus({
            app,
            action,
            presentation,
            launchContext: {
                source: "chat-room-plus-menu",
                sessionId: currentSessionRef.current.id,
                sessionType: currentSessionRef.current.type,
                contactId: currentSessionRef.current.contactId,
                characterId: character?.id ?? currentSessionRef.current.contactId,
                characterName: character?.name ?? currentSessionRef.current.name,
                actionId: action.id,
                actionLabel: action.label,
            },
        });
    }, [character?.id, character?.name]);

    // Group member name & avatar lookup
    const [groupMembersMap, setGroupMembersMap] = useState>(new Map());
    const [allCharactersMap, setAllCharactersMap] = useState>(new Map());
    const loadGroupMembers = useCallback(() => {
        const chars = loadCharacters();
        const charMap = new Map<string, Character>();
        for (const c of chars) charMap.set(c.id, c);
        setAllCharactersMap(charMap);
        if (currentSession.memberIds) {
            const m = new Map<string, Character>();
            for (const id of currentSession.memberIds) {
                const c = charMap.get(id);
                if (c) m.set(id, c);
            }
            setGroupMembersMap(m);
        }
    }, [currentSession.memberIds]);

    useEffect(() => {
        loadGroupMembers();
        window.addEventListener("character-updated", loadGroupMembers);
        return () => window.removeEventListener("character-updated", loadGroupMembers);
    }, [loadGroupMembers]);

    // Resolve member info by senderId
    const getSenderInfo = useCallback((senderId?: string, senderName?: string) => {
        if (!senderId) return { name: senderName || currentSession.name, avatar: character?.avatar || "", role: undefined };
        if (senderId === GROUP_SELF_KEY) {
            return {
                name: userIdentity?.name || "You",
                avatar: userIdentity?.avatar || "",
                role: isGroup ? getGroupRole(currentSession.groupRoles, GROUP_SELF_KEY, currentSession.ownerId) : undefined,
            };
        }
        const c = allCharactersMap.get(senderId) || groupMembersMap.get(senderId);
        return {
            name: c?.name || senderName || "Member",
            avatar: c?.avatar || "",
            role: isGroup ? getGroupRole(currentSession.groupRoles, senderId, currentSession.ownerId) : undefined,
        };
    }, [allCharactersMap, groupMembersMap, character?.avatar, currentSession.name, currentSession.groupRoles, currentSession.ownerId, userIdentity?.name, userIdentity?.avatar, isGroup]);

    const getSenderLabel = useCallback((senderId?: string, senderName?: string) => {
        if (!isGroup) return character?.name || currentSession.name;
        if (!senderId || senderId === GROUP_SELF_KEY) return userIdentity?.name || "You";
        return getGroupMemberDisplayName(currentSession, senderId, allCharactersMap) || senderName || "Member";
    }, [isGroup, character?.name, currentSession, allCharactersMap, userIdentity?.name]);

    const stickerCharacterIds = useMemo(() => {
        if (!isGroup) return character?.id ? [character.id] : [];
        const ids = new Set<string>(currentSession.memberIds || []);
        if (character?.id) ids.add(character.id);
        return Array.from(ids);
    }, [isGroup, currentSession.memberIds, character?.id]);

    // Session-scoped background generation lock + live runtime run tracking
    const isSessionGenerating = useCallback((targetSessionId: string): boolean => {
        return Boolean(activeGenerationRuns.get(targetSessionId)) || hasActiveGenerationLock(targetSessionId);
    }, []);

    const isCurrentSessionGenerating = useCallback((): boolean => {
        return isSessionGenerating(currentSessionRef.current.id);
    }, [isSessionGenerating]);

    // Sync generating state with lock and live run (including across page navigation)
    useEffect(() => {
        const sid = currentSession.id;
        const syncGeneratingState = () => {
            const active = isSessionGenerating(sid);
            setIsGenerating(active);
            if (!active) {
                setStreamPreview(null);
                streamAccumRef.current = "";
            }
        };
        syncGeneratingState();
        const handleStorage = (e: StorageEvent) => {
            if (e.key === generationLockKey(sid)) syncGeneratingState();
        };
        const handleBgComplete = (e: Event) => {
            const detail = (e as CustomEvent<{ sessionId?: string }>).detail;
            if (!detail?.sessionId || detail.sessionId === sid) syncGeneratingState();
        };
        const timer = window.setInterval(syncGeneratingState, 1200);
        window.addEventListener("storage", handleStorage);
        window.addEventListener(CHAT_BG_COMPLETE, handleBgComplete);
        return () => {
            window.clearInterval(timer);
            window.removeEventListener("storage", handleStorage);
            window.removeEventListener(CHAT_BG_COMPLETE, handleBgComplete);
        };
    }, [currentSession.id, isSessionGenerating]);

    // Helper: show transient toast inside chat
    const showChatToast = useCallback((text: string) => {
        setChatToast(text);
        clearTimeout(chatToastTimer.current);
        chatToastTimer.current = setTimeout(() => setChatToast(null), 2200);
    }, []);

    useEffect(() => {
        const handlePluginToast = (event: Event) => {
            const detail = (event as CustomEvent<{ text?: string }>).detail;
            if (detail?.text) showChatToast(detail.text);
        };
        window.addEventListener(CHAT_PLUGIN_TOAST_EVENT, handlePluginToast);
        return () => window.removeEventListener(CHAT_PLUGIN_TOAST_EVENT, handlePluginToast);
    }, [showChatToast]);

    // Helper: notify parent app that session list (last message / unread) updated
    const notifySessionsChanged = useCallback(() => {
        window.dispatchEvent(new Event("chat-sessions-updated"));
    }, []);

    // Helper: cancel pending auto-reply timers on unmount or session switch
    const clearAutoReplyTimers = useCallback(() => {
        clearTimeout(pokeAutoReplyTimer.current);
        clearTimeout(redPacketAutoReplyTimer.current);
        clearTimeout(transferAutoReplyTimer.current);
    }, []);

    const showMessageActionToast = useCallback((text: string) => {
        showChatToast(text);
        const targetSessionId = currentSessionRef.current.id;
        return () => {
            if (!chatRoomActiveRef.current) return;
            if (currentSessionRef.current.id !== targetSessionId) return;
            showChatToast(text);
        };
    }, [showChatToast]);

    // Helper: trigger a proactive AI reply when user pokes / sends red packet / sends transfer
    const triggerAutoReplyForAction = useCallback((actionPrompt: string) => {
        if (isSpectator || selfMuteUntilMs > 0) return;
        const targetSession = currentSessionRef.current;
        const sid = targetSession.id;
        // Skip if background generation is already active
        if (isSessionGenerating(sid) || isBackgroundReplyGenerating(sid)) return;
        // Build recent context with action system hint
        const currentMsgs = loadChatMessages(sid);
        const tempHint: ChatMessage = {
            id: `_action_${Date.now()}`,
            sessionId: sid,
            role: "system",
            content: actionPrompt,
            createdAt: new Date().toISOString(),
        };
        const historyWithHint = [...currentMsgs, tempHint];
        // Delay slightly so user sees the action message first
        clearTimeout(pokeAutoReplyTimer.current);
        pokeAutoReplyTimer.current = setTimeout(async () => {
            const activeTarget = currentSessionRef.current.id === sid ? currentSessionRef.current : targetSession;
            if (isSessionGenerating(sid) || isBackgroundReplyGenerating(sid)) return;
            const run = createGenerationRun(sid);
            setGenerationLock(sid);
            if (currentSessionRef.current.id === sid) setIsGenerating(true);
            try {
                const chars = loadCharacters();
                const currentChar = chars.find(c => c.id === activeTarget.contactId) || character;
                const activeIdentity = resolveUserIdentity(currentChar);
                const latestMsgs = loadChatMessages(sid);
                const latestHistory = [...latestMsgs, tempHint];
                const guard = { signal: run.controller.signal, isActive: () => isGenerationRunActive(sid, run.runId) };
                if (activeTarget.type === "group") {
                    const memberIds = activeTarget.memberIds || [];
                    const members = memberIds.map(id => chars.find(c => c.id === id)).filter((c): c is Character => Boolean(c));
                    const reply = await generateGroupChatCompletion(activeTarget, members, latestHistory, {
                        signal: guard.signal,
                        isActive: guard.isActive,
                        onNativeToolCallsTracked: calls => trackNativeToolCalls(sid, run.runId, calls),
                        onNativeToolCallResolved: id => resolveNativeToolCall(sid, run.runId, id),
                    });
                    throwIfGenerationStopped(guard);
                    if (reply) {
                        const groupRes = parseGroupChatResponse(reply, members);
                        const batchId = createResponseBatchId();
                        const roundId = createResponseRoundId();
                        for (let pIdx = 0; pIdx < groupRes.parts.length; pIdx++) {
                            const part = groupRes.parts[pIdx];
                            const memberChar = chars.find(c => c.id === part.characterId);
                            const newMsgs = await applyParsedPartsToSession(sid, activeTarget, memberChar || currentChar, part.parsed, {
                                senderId: part.characterId,
                                senderName: part.characterName,
                                responseBatchId: batchId,
                                responseRoundId: roundId,
                                attachMetaToFirstOnly: pIdx === 0,
                                guard,
                            });
                            throwIfGenerationStopped(guard);
                            for (const m of newMsgs) {
                                pushChatMessage(sid, m);
                                if (currentSessionRef.current.id === sid) setMessages(loadChatMessages(sid));
                                emitChatPluginEvent("message.afterReceive", { sessionId: sid, message: m });
                            }
                        }
                        updateSessionLastMsg(sid, groupRes.parts[groupRes.parts.length - 1]?.parsed.textSegments[0] || "Replied");
                    }
                } else {
                    const reply = await generateChatCompletion(activeTarget, currentChar, latestHistory, {
                        signal: guard.signal,
                        isActive: guard.isActive,
                        onNativeToolCallsTracked: calls => trackNativeToolCalls(sid, run.runId, calls),
                        onNativeToolCallResolved: id => resolveNativeToolCall(sid, run.runId, id),
                    });
                    throwIfGenerationStopped(guard);
                    if (reply) {
                        const parsed = parseAIResponse(reply, currentChar?.id);
                        const batchId = createResponseBatchId();
                        const newMsgs = await applyParsedPartsToSession(sid, activeTarget, currentChar, parsed, {
                            senderId: currentChar?.id,
                            senderName: currentChar?.name,
                            responseBatchId: batchId,
                            guard,
                        });
                        throwIfGenerationStopped(guard);
                        for (const m of newMsgs) {
                            pushChatMessage(sid, m);
                            if (currentSessionRef.current.id === sid) setMessages(loadChatMessages(sid));
                            emitChatPluginEvent("message.afterReceive", { sessionId: sid, message: m });
                        }
                        if (parsed.textSegments.length > 0) {
                            updateSessionLastMsg(sid, parsed.textSegments[parsed.textSegments.length - 1]);
                        } else if (parsed.stickers.length > 0) {
                            updateSessionLastMsg(sid, `[Sticker: ${parsed.stickers[0].name}]`);
                        } else if (parsed.photos.length > 0) {
                            updateSessionLastMsg(sid, `[Photo: ${parsed.photos[0]}]`);
                        } else if (parsed.voiceMsg) {
                            updateSessionLastMsg(sid, `[Voice ${parsed.voiceMsg.duration}"]: ${parsed.voiceMsg.text}`);
                        } else if (parsed.redPacket) {
                            updateSessionLastMsg(sid, `[Red Packet: ¥${parsed.redPacket.amount}]`);
                        } else if (parsed.transfer) {
                            updateSessionLastMsg(sid, `[Transfer: ¥${parsed.transfer.amount}]`);
                        } else if (parsed.gift) {
                            updateSessionLastMsg(sid, `[Gift: ${parsed.gift.name}]`);
                        } else if (parsed.location) {
                            updateSessionLastMsg(sid, `[Location: ${parsed.location}]`);
                        } else if (parsed.videoCall) {
                            updateSessionLastMsg(sid, `[Video Call: ${parsed.videoCall}]`);
                        } else if (parsed.poke) {
                            updateSessionLastMsg(sid, `${currentChar?.name || "Character"} poked ${activeIdentity.name}`);
                        }
                    }
                }
                if (currentSessionRef.current.id === sid) {
                    setMessages(loadChatMessages(sid));
                    notifySessionsChanged();
                }
                emitChatPluginEvent("chat.afterReply", { sessionId: sid, session: activeTarget });
            } catch (err) {
                if (isAbortLikeError(err)) return;
                console.warn("Action auto-reply failed:", err);
            } finally {
                if (finishGenerationRun(sid, run.runId)) {
                    clearGenerationLock(sid);
                    if (currentSessionRef.current.id === sid) setIsGenerating(false);
                }
            }
        }, 700);
        void historyWithHint;
    }, [character, isSessionGenerating, isSpectator, selfMuteUntilMs, notifySessionsChanged]);

    // Resolve an assistant message's display text & display-only media parts through the active regex scripts.
    // The stored `msg.content` and `msg.mediaType` stay untouched so regeneration, editing, and history replay
    // always see the original raw output.
    const resolveDisplayContent = useCallback((msg: ChatMessage, regexList: RegexConfig[]): {
        text: string;
        mediaType?: ChatMessage["mediaType"];
        mediaData?: ChatMessage["mediaData"];
        projected?: boolean;
    } => {
        if (msg.role !== "assistant" || isReadingDiscussMessage(msg) || isSystemInstructionMessage(msg)) {
            return { text: msg.content, mediaType: msg.mediaType, mediaData: msg.mediaData };
        }
        const transformedText = applyDisplayRegex(msg.content, regexList);
        if (transformedText === msg.content) {
            return { text: msg.content, mediaType: msg.mediaType, mediaData: msg.mediaData };
        }
        // If a display regex rewrote an unparsed/plain assistant message into a sticker/photo/voice/dice/etc. directive,
        // project it as that rich media type for rendering without mutating stored history.
        if (!msg.mediaType || msg.mediaType === "text") {
            const parsed = parseAIResponse(transformedText, msg.senderId || character?.id);
            if (parsed.stickers.length > 0 && !parsed.textSegments.length) {
                const st = parsed.stickers[0];
                return {
                    text: "",
                    mediaType: "sticker",
                    mediaData: { ...msg.mediaData, stickerName: st.name, stickerUrl: st.url },
                    projected: true,
                };
            }
            if (parsed.photos.length > 0 && !parsed.textSegments.length) {
                return {
                    text: "",
                    mediaType: "image",
                    mediaData: { ...msg.mediaData, photoDesc: parsed.photos[0] },
                    projected: true,
                };
            }
            if (parsed.voiceMsg && !parsed.textSegments.length) {
                return {
                    text: parsed.voiceMsg.text,
                    mediaType: "audio",
                    mediaData: { ...msg.mediaData, audioDuration: parsed.voiceMsg.duration, audioText: parsed.voiceMsg.text },
                    projected: true,
                };
            }
            if (parsed.dice && !parsed.textSegments.length) {
                return {
                    text: "",
                    mediaType: "dice",
                    mediaData: { ...msg.mediaData, diceValue: parsed.dice.value },
                    projected: true,
                };
            }
        }
        return { text: transformedText, mediaType: msg.mediaType, mediaData: msg.mediaData };
    }, [character?.id]);

    // Prewarm sticker cache on mount
    useEffect(() => {
        prewarmStickerCache().then(() => setStickerReady(true)).catch(() => setStickerReady(true));
    }, []);

    // Load messages & cancel background push when entering this chat room
    const loadAndCancel = useCallback(() => {
        const sid = session.id;
        setMessages(loadChatMessages(sid));
        setTransientMessages([]);
        setOfflineTurns(loadChatOfflineTurns(sid));
        setVisibleCount(CHAT_INITIAL_VISIBLE_MESSAGE_COUNT);
        setOfflineVisibleCount(OFFLINE_INITIAL_LOAD);
        setPendingOfflineUserText("");
        setOfflineMode(kvGet(CHAT_OFFLINE_MODE_PREFIX + sid) === "1");
        setTheaterMode(kvGet(CHAT_THEATER_MODE_PREFIX + sid) === "1");
        userScrolledUpRef.current = false;
        // Cancel scheduled background push when user opens the chat
        cancelFollowUp(sid);
        cancelBailoutKey(`chat-bailout:${sid}`);
    }, [session.id]);

    const scrollToBottom = useCallback((instant = false) => {
        const container = scrollContainerRef.current;
        if (container) {
            container.scrollTo({
                top: container.scrollHeight,
                behavior: instant ? "auto" : "smooth",
            });
            return;
        }
        listEndRef.current?.scrollIntoView({ behavior: instant ? "auto" : "smooth" });
    }, []);

    const captureScrollAnchor = useCallback((): ScrollAnchorSnapshot | null => {
        const container = scrollContainerRef.current;
        if (!container) return null;
        const containerRect = container.getBoundingClientRect();
        const items = container.querySelectorAll<HTMLElement>("[data-chat-msg-id]");
        for (const item of items) {
            const rect = item.getBoundingClientRect();
            const isPartiallyVisible = rect.bottom > containerRect.top + 4 && rect.top < containerRect.bottom;
            if (!isPartiallyVisible) continue;
            const messageId = item.dataset.chatMsgId;
            if (!messageId) continue;
            return {
                messageId,
                offsetDelta: rect.top - containerRect.top,
            };
        }
        return null;
    }, []);

    const highlightMessageById = useCallback((messageId: string) => {
        clearTimeout(jumpHighlightTimerRef.current);
        setHighlightedJumpMessageId(messageId);
        jumpHighlightTimerRef.current = setTimeout(() => {
            setHighlightedJumpMessageId(prev => (prev === messageId ? null : prev));
        }, 1800);
    }, []);

    const scrollToMessageById = useCallback((messageId: string, options?: { instant?: boolean; highlight?: boolean }) => {
        const container = scrollContainerRef.current;
        if (!container) return false;
        const escapedId = typeof CSS !== "undefined" && typeof CSS.escape === "function"
            ? CSS.escape(messageId)
            : messageId.replace(/["\\]/g, "\\$&");
        const target = container.querySelector<HTMLElement>(`[data-chat-msg-id="${escapedId}"]`);
        if (!target) return false;
        scrollElementWithinContainer(container, target, {
            behavior: options?.instant ? "auto" : "smooth",
            block: "center",
        });
        if (options?.highlight !== false) {
            highlightMessageById(messageId);
        }
        return true;
    }, [highlightMessageById]);

    const applyOfflineMode = useCallback((nextOffline: boolean) => {
        const sid = currentSessionRef.current.id;
        kvSet(CHAT_OFFLINE_MODE_PREFIX + sid, nextOffline ? "1" : "0");
        setOfflineMode(nextOffline);
        setShowEmojiPanel(false);
        setShowStickerPanel(false);
        setShowPlusMenu(false);
        setActiveMsg(null);
        setContextMenuAnchor(null);
        setActiveOfflineTarget(null);
        setEditingOfflineTarget(null);
        setEditingOfflineContent("");
        userScrolledUpRef.current = false;
        requestAnimationFrame(() => scrollToBottom(true));
    }, [scrollToBottom]);

    const applyTheaterMode = useCallback((nextTheater: boolean) => {
        const sid = currentSessionRef.current.id;
        kvSet(CHAT_THEATER_MODE_PREFIX + sid, nextTheater ? "1" : "0");
        setTheaterMode(nextTheater);
        if (nextTheater) {
            setShowEmojiPanel(false);
            setShowStickerPanel(false);
            setShowPlusMenu(false);
        }
    }, []);

    useEffect(() => {
        if (!offlineMode) return;
        const handleStorage = (e: StorageEvent) => {
            if (e.key === CHAT_OFFLINE_MODE_PREFIX + currentSessionRef.current.id && e.newValue === "0") {
                setOfflineMode(false);
            }
        };
        window.addEventListener("storage", handleStorage);
        return () => window.removeEventListener("storage", handleStorage);
    }, [offlineMode]);

    // When session is switched or updated, reload messages; when entering, jump straight to bottom
    useEffect(() => {
        chatRoomActiveRef.current = true;
        loadAndCancel();
        setChatActive(true);
        const targetSessionId = session.id;
        // Mark session unread count as 0 when opened
        const sessions = loadChatSessions();
        const idx = sessions.findIndex(s => s.id === targetSessionId);
        if (idx !== -1 && (sessions[idx].unreadCount || 0) > 0) {
            sessions[idx] = { ...sessions[idx], unreadCount: 0 };
            saveChatSessions(sessions);
            notifySessionsChanged();
        }
        // Scroll to latest message immediately after initial render (double rAF ensures layout is ready)
        let innerRaf = 0;
        const outerRaf = requestAnimationFrame(() => {
            innerRaf = requestAnimationFrame(() => {
                scrollToBottom(true);
                prevMessagesLenRef.current = loadChatMessages(targetSessionId).length;
                prevOfflineLenRef.current = loadChatOfflineTurns(targetSessionId).length;
            });
        });
        return () => {
            chatRoomActiveRef.current = false;
            cancelAnimationFrame(outerRaf);
            cancelAnimationFrame(innerRaf);
            clearAutoReplyTimers();
            clearTimeout(chatToastTimer.current);
            clearTimeout(jumpHighlightTimerRef.current);
            setChatActive(false);
        };
    }, [session.id, loadAndCancel, notifySessionsChanged, scrollToBottom, clearAutoReplyTimers]);

    useEffect(() => {
        const handleRequestReply = (e: Event) => {
            const detail = (e as CustomEvent<{ sessionId?: string }>).detail;
            if (!detail?.sessionId || detail.sessionId !== currentSessionRef.current.id) return;
            if (!isChatRoomElementVisible(pageRootRef.current)) return;
            if (offlineMode) {
                void triggerOfflineGeneration("");
                return;
            }
            if (isCurrentSessionGenerating()) return;
            const currentMsgs = loadChatMessages(currentSessionRef.current.id);
            void runManagedGeneration(currentSessionRef.current.id, currentSessionRef.current, {
                history: currentMsgs,
            });
        };
        window.addEventListener(CHAT_REQUEST_REPLY_EVENT, handleRequestReply);
        return () => window.removeEventListener(CHAT_REQUEST_REPLY_EVENT, handleRequestReply);
    });

    // Helper: update last message preview & timestamp on current session
    const updateSessionLastMsg = useCallback((sid: string, text: string, options?: { incrementUnread?: boolean }) => {
        const sessions = loadChatSessions();
        const idx = sessions.findIndex(s => s.id === sid);
        if (idx !== -1) {
            const isViewingThisSession = chatRoomActiveRef.current && currentSessionRef.current.id === sid && isChatRoomElementVisible(pageRootRef.current);
            const nextUnread = options?.incrementUnread && !isViewingThisSession
                ? (sessions[idx].unreadCount || 0) + 1
                : isViewingThisSession ? 0 : sessions[idx].unreadCount;
            sessions[idx] = {
                ...sessions[idx],
                lastMessage: text,
                lastMessageTime: new Date().toISOString(),
                unreadCount: nextUnread,
            };
            saveChatSessions(sessions);
            if (sid === currentSessionRef.current.id) {
                setCurrentSession(sessions[idx]);
            }
            notifySessionsChanged();
        }
    }, [notifySessionsChanged]);

    const removeTransientMessage = useCallback((msgId: string) => {
        setTransientMessages(prev => prev.filter(m => m.id !== msgId));
    }, []);

    const pushTransientMessage = useCallback((msg: Omit<ChatMessage, "id" | "createdAt">): ChatMessage => {
        const full: ChatMessage = {
            ...msg,
            id: `${TRANSIENT_MESSAGE_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2)}`,
            createdAt: new Date().toISOString(),
        };
        setTransientMessages(prev => [...prev, full]);
        return full;
    }, []);

    const scheduleAutoReplyIfAllowed = useCallback((sid: string, targetSession: ChatSession, historyForReply: ChatMessage[]) => {
        if (!targetSession.autoReply) return;
        const binding = resolveBinding(targetSession.bindingId);
        const presets = loadPresets();
        const activePreset = presets.find(p => p.id === binding.presetId) || presets[0];
        if (!activePreset?.autoReplyEnabled) return;
        const activeUser = resolveUserIdentity(character);
        const delayMs = activePreset.autoReplyDelayMs ?? 15000;
        const lastMsg = historyForReply[historyForReply.length - 1];
        const lastIsSystem = lastMsg?.role === "system";
        scheduleFollowUp(sid, targetSession, character, activeUser, {
            delayMs,
            isSystemTrigger: lastIsSystem,
        });
    }, [character]);

    // Helper: write a group or private call log message into history (does NOT trigger auto-reply)
    const appendCallLogMessage = useCallback((text: string, options?: { senderId?: string; senderName?: string }) => {
        const sid = currentSessionRef.current.id;
        const msg: ChatMessage = {
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            sessionId: sid,
            role: "user",
            content: text,
            senderId: options?.senderId || GROUP_SELF_KEY,
            senderName: options?.senderName,
            createdAt: new Date().toISOString(),
            status: "sent",
        };
        pushChatMessage(sid, msg);
        if (currentSessionRef.current.id === sid) {
            setMessages(loadChatMessages(sid));
        }
        updateSessionLastMsg(sid, text);
    }, [updateSessionLastMsg]);

    // Convert parsed rich AI response into ChatMessage objects (shared by main generation & auto-reply)
    const applyParsedPartsToSession = async (
        sid: string,
        targetSession: ChatSession,
        targetChar: Character | null | undefined,
        parsed: ReturnType<typeof parseAIResponse>,
        options?: {
            senderId?: string;
            senderName?: string;
            responseBatchId?: string;
            responseRoundId?: string;
            attachMetaToFirstOnly?: boolean;
            theaterMode?: boolean;
            guard?: GenerationRunGuard;
        },
    ): Promise<ChatMessage[]> => {
        throwIfGenerationStopped(options?.guard);
        const created: ChatMessage[] = [];
        const activeUser = resolveUserIdentity(targetChar);
        const senderId = options?.senderId || targetChar?.id;
        const senderName = options?.senderName || targetChar?.name;
        const batchId = options?.responseBatchId || createResponseBatchId();
        const roundId = options?.responseRoundId;
        const attachMetaToFirstOnly = options?.attachMetaToFirstOnly ?? false;
        const theaterMode = options?.theaterMode ?? false;
        const totalParts =
            parsed.textSegments.length +
            parsed.stickers.length +
            parsed.photos.length +
            parsed.voiceMsgs.length +
            parsed.redPackets.length +
            parsed.transfers.length +
            parsed.gifts.length +
            parsed.locations.length +
            parsed.videoCalls.length +
            parsed.pokes.length +
            parsed.dices.length +
            parsed.adminActions.length +
            parsed.memoryWriteRequests.length;
        const baseOrderMs = Date.now();
        let nextSeq = 0;

        const addMsg = (partial: Omit<ChatMessage, "id" | "sessionId" | "createdAt" | "status">) => {
            const seq = nextSeq++;
            const createdAt = new Date(baseOrderMs + seq).toISOString();
            const isFirstPart = seq === 0;
            const isLastPart = totalParts > 0 && seq === totalParts - 1;
            const msg: ChatMessage = {
                id: `msg_${baseOrderMs}_${seq}_${Math.random().toString(36).slice(2)}`,
                sessionId: sid,
                createdAt,
                status: "sent",
                senderId,
                senderName,
                responseBatchId: batchId,
                ...(roundId ? { responseRoundId: roundId } : {}),
                ...(theaterMode ? { theaterMode: true } : {}),
                // Persist reasoning / inner monologue / status panel on the first or last part as appropriate so UI can render them cleanly
                ...(isFirstPart && parsed.reasoningText ? { reasoningText: parsed.reasoningText } : {}),
                ...((attachMetaToFirstOnly ? isFirstPart : isLastPart) && canCarryFoldedPanel(partial)
                    ? {
                        ...(parsed.innerMonologue ? { innerMonologue: parsed.innerMonologue } : {}),
                        ...(parsed.statusPanel ? { statusPanel: parsed.statusPanel } : {}),
                    }
                    : {}),
                ...partial,
            };
            created.push(msg);
        };

        // 1. Text segments
        for (const seg of parsed.textSegments) {
            addMsg({ role: "assistant", content: seg });
        }

        // 2. Stickers
        for (const st of parsed.stickers) {
            addMsg({
                role: "assistant",
                content: st.name,
                mediaType: "sticker",
                mediaData: { stickerName: st.name, stickerUrl: st.url },
            });
        }

        // 3. Photos (generate image automatically when configured)
        const genImgConfig = targetChar?.imageGenConfig || loadChatAppSettings().imageGenConfig;
        const isAutoImageGenEnabled = Boolean(genImgConfig?.enabled);
        for (const photoDesc of parsed.photos) {
            if (isAutoImageGenEnabled) {
                addMsg({
                    role: "assistant",
                    content: photoDesc,
                    mediaType: "image",
                    mediaData: createPendingChatGeneratedImageData(photoDesc),
                });
            } else {
                addMsg({
                    role: "assistant",
                    content: photoDesc,
                    mediaType: "image",
                    mediaData: { photoDesc },
                });
            }
        }

        // 4. Voice messages
        for (const v of parsed.voiceMsgs) {
            addMsg({
                role: "assistant",
                content: v.text,
                mediaType: "audio",
                mediaData: { audioDuration: v.duration, audioText: v.text },
            });
        }

        // 5. Red packets
        for (const rp of parsed.redPackets) {
            addMsg({
                role: "assistant",
                content: rp.greeting,
                mediaType: "red_packet",
                mediaData: { amount: rp.amount, greeting: rp.greeting },
            });
        }

        // 6. Transfers
        for (const tr of parsed.transfers) {
            addMsg({
                role: "assistant",
                content: tr.note,
                mediaType: "transfer",
                mediaData: { amount: tr.amount, note: tr.note, transferStatus: "pending" },
            });
        }

        // 7. Gifts
        for (const gf of parsed.gifts) {
            addMsg({
                role: "assistant",
                content: gf.note || gf.name,
                mediaType: "gift",
                mediaData: { giftName: gf.name, giftNote: gf.note },
            });
        }

        // 8. Locations
        for (const loc of parsed.locations) {
            addMsg({
                role: "assistant",
                content: loc,
                mediaType: "location",
                mediaData: { locationName: loc },
            });
        }

        // 9. Video call requests
        for (const vc of parsed.videoCalls) {
            const label = targetChar?.name || senderName || "Character";
            addMsg({
                role: "assistant",
                content: `[${label} requested a video call${vc ? `: ${vc}` : ""}]`,
                mediaType: "video_call",
                mediaData: { videoCallPrompt: vc, videoCallStatus: "pending" },
            });
        }

        // 10. Poke
        for (const pokeTarget of parsed.pokes) {
            const actor = targetChar?.name || senderName || "Character";
            const target = pokeTarget === activeUser.name || pokeTarget === "我" || pokeTarget === "你" ? activeUser.name : pokeTarget;
            addMsg({
                role: "system",
                content: `${actor} poked ${target}`,
                mediaType: "poke",
            });
        }

        // 11. Dice
        for (const d of parsed.dices) {
            addMsg({
                role: "assistant",
                content: formatChatDiceResultMessage(d.value),
                mediaType: "dice",
                mediaData: { diceValue: d.value },
            });
        }

        // 12. Group admin actions
        for (const adm of parsed.adminActions) {
            const memberKey = resolveGroupMemberKeyByName(targetSession, adm.targetName, allCharactersMap);
            const actorKey = senderId || targetChar?.id || "";
            if (!memberKey || memberKey === GROUP_SELF_KEY || !canGroupAdminAct(targetSession, actorKey, adm.action as GroupAdminAction)) {
                continue;
            }
            const actorLabel = getGroupMemberDisplayName(targetSession, actorKey, allCharactersMap);
            const targetLabel = getGroupMemberDisplayName(targetSession, memberKey, allCharactersMap);
            const updatedSession = applyGroupAdminAction(targetSession, memberKey, adm.action as GroupAdminAction, adm.durationSec, adm.title);
            const sessions = loadChatSessions();
            const sIdx = sessions.findIndex(s => s.id === sid);
            if (sIdx !== -1) {
                sessions[sIdx] = {
                    ...sessions[sIdx],
                    groupRoles: updatedSession.groupRoles,
                    mutedMembers: updatedSession.mutedMembers,
                    memberTitles: updatedSession.memberTitles,
                };
                saveChatSessions(sessions);
                if (currentSessionRef.current.id === sid) {
                    setCurrentSession(sessions[sIdx]);
                }
                notifySessionsChanged();
            }
            addMsg({
                role: "system",
                content: buildGroupAdminNoticeText(adm.action as GroupAdminAction, actorLabel, targetLabel, adm.durationSec, adm.title),
                mediaType: "group_admin_notice",
            });
        }

        // 13. Long-term memory write requests
        for (const req of parsed.memoryWriteRequests) {
            addMsg({
                role: "system",
                content: req.content,
                mediaType: "memory_write_request",
                mediaData: {
                    memoryContent: req.content,
                    memoryReason: req.reason,
                    memoryImportance: req.importance,
                    memoryRequestStatus: "pending",
                },
            });
        }

        // 14. Save parsed state values
        if (parsed.stateValues && Object.keys(parsed.stateValues).length > 0) {
            const prevState = getLatestStateValues(sid);
            const merged = mergeStateValues(prevState, parsed.stateValues);
            if (Object.keys(merged).length > 0 && canCarryFoldedPanel(created[created.length - 1] || {})) {
                const last = created[created.length - 1];
                if (last) {
                    last.stateValues = merged;
                }
            }
        }

        throwIfGenerationStopped(options?.guard);

        // 15. Generate images asynchronously for any pending image messages
        const pendingImageMsgs = created.filter(m => m.mediaType === "image" && isPendingChatGeneratedImageMessage(m));
        if (pendingImageMsgs.length > 0) {
            const imageGenGuard: GenerationRunGuard = {
                signal: options?.guard?.signal,
                isActive: () => Boolean(options?.guard?.isActive?.() ?? true) && !pendingImageMsgs.every(m => isPendingChatGeneratedImageMessage(m) === false),
            };
            const firstFailure = await new Promise<string | null>(resolve => {
                let resolved = false;
                let remaining = pendingImageMsgs.length;
                for (const imgMsg of pendingImageMsgs) {
                    const photoDesc = imgMsg.mediaData?.photoDesc || imgMsg.content;
                    void generateAndApplyChatGeneratedImage(photoDesc, targetChar).then(result => {
                        if (options?.guard?.signal?.aborted || (options?.guard?.isActive && !options.guard.isActive())) {
                            if (!resolved) {
                                resolved = true;
                                resolve(null);
                            }
                            return;
                        }
                        if (result.ok) {
                            imgMsg.mediaData = {
                                ...imgMsg.mediaData,
                                photoDataUrl: result.dataUrl,
                                photoDesc,
                                imageGenStatus: "ready",
                                imageGenError: undefined,
                            };
                            if (currentSessionRef.current.id === sid) {
                                updateMessageMediaData(sid, imgMsg.id, imgMsg.mediaData);
                                setMessages(loadChatMessages(sid));
                            }
                        } else {
                            imgMsg.mediaData = {
                                ...imgMsg.mediaData,
                                photoDesc,
                                photoDataUrl: undefined,
                                imageGenStatus: "error",
                                imageGenError: result.error,
                            };
                            if (currentSessionRef.current.id === sid) {
                                updateMessageMediaData(sid, imgMsg.id, imgMsg.mediaData);
                                setMessages(loadChatMessages(sid));
                            }
                            if (!resolved) {
                                resolved = true;
                                resolve(result.error);
                                return;
                            }
                        }
                        remaining -= 1;
                        if (remaining === 0 && !resolved) {
                            resolved = true;
                            resolve(null);
                        }
                    });
                }
                void imageGenGuard;
            });
            throwIfGenerationStopped(options?.guard);
            if (firstFailure && chatRoomActiveRef.current && currentSessionRef.current.id === sid) {
                setImageGenerationFailure(firstFailure);
            }
        }

        throwIfGenerationStopped(options?.guard);
        return created;
    };

    const appendAssistantMessagesToSession = useCallback((
        sid: string,
        msgsToAppend: AssistantMessageDraft[],
        options?: {
            notifyLastMessage?: string;
            scheduleReply?: boolean;
            targetSession?: ChatSession;
            extraHistoryForSchedule?: ChatMessage[];
        },
    ): ChatMessage[] => {
        const baseNow = Date.now();
        const created = msgsToAppend.map((draft, idx) => {
            const { status, ...rest } = draft;
            return {
                ...rest,
                id: `msg_${baseNow}_${idx}_${Math.random().toString(36).slice(2)}`,
                sessionId: sid,
                createdAt: new Date(baseNow + idx).toISOString(),
                status: status || ("sent" as const),
            };
        });
        for (const m of created) {
            pushChatMessage(sid, m);
            if (currentSessionRef.current.id === sid) {
                setMessages(loadChatMessages(sid));
            }
            emitChatPluginEvent("message.afterReceive", { sessionId: sid, message: m });
        }
        if (options?.notifyLastMessage) {
            updateSessionLastMsg(sid, options.notifyLastMessage);
        }
        if (options?.scheduleReply) {
            const sess = options.targetSession || currentSessionRef.current;
            const latestMsgs = loadChatMessages(sid);
            scheduleAutoReplyIfAllowed(sid, sess, options.extraHistoryForSchedule ? [...latestMsgs, ...options.extraHistoryForSchedule] : latestMsgs);
        }
        return created;
    }, [scheduleAutoReplyIfAllowed, updateSessionLastMsg]);

    // Shared lifecycle runner for online generation so main send, AI button, and retry behave identically
    const runManagedGeneration = async (
        sid: string,
        targetSession: ChatSession,
        options: ManagedGenerationOptions,
    ): Promise<boolean> => {
        const run = createGenerationRun(sid);
        const runId = run.runId;
        const isActive = () => isGenerationRunActive(sid, runId);
        const guard: GenerationRunGuard = { signal: run.controller.signal, isActive };
        setGenerationLock(sid);
        if (currentSessionRef.current.id === sid) {
            setIsGenerating(true);
            setStreamPreview(null);
        }
        streamAccumRef.current = "";
        cancelFollowUp(sid);

        const chars = loadCharacters();
        const currentChar = chars.find(c => c.id === targetSession.contactId) || character;
        const activeUser = resolveUserIdentity(currentChar);
        const binding = resolveBinding(targetSession.bindingId);
        const presets = loadPresets();
        const activePreset = presets.find(p => p.id === binding.presetId) || presets[0];
        const canStream = isSessionStreamingEnabled(targetSession, activePreset);

        const flushStreamPreview = () => {
            if (!isActive() || !chatRoomActiveRef.current || currentSessionRef.current.id !== sid) return;
            const raw = streamAccumRef.current;
            if (!raw.trim()) {
                setStreamPreview(null);
                return;
            }
            if (targetSession.type === "group") {
                const memberIds = targetSession.memberIds || [];
                const members = memberIds.map(id => chars.find(c => c.id === id)).filter((c): c is Character => Boolean(c));
                const parsedGroup = parseGroupChatResponse(raw, members);
                const parts = parsedGroup.parts
                    .map(p => ({
                        characterId: p.characterId,
                        characterName: p.characterName,
                        texts: splitStreamPreviewSegments(p.parsed.textSegments.join("\n\n") || (p.parsed.rawText || "")),
                    }))
                    .filter(p => p.texts.length > 0);
                setStreamPreview(parts.length > 0 ? { parts } : null);
            } else {
                const parsedSingle = parseAIResponse(raw, currentChar?.id);
                const texts = splitStreamPreviewSegments(parsedSingle.textSegments.join("\n\n") || (parsedSingle.rawText || ""));
                setStreamPreview(texts.length > 0 ? { texts } : null);
            }
        };

        const scheduleStreamPreviewFlush = () => {
            if (streamParseFrameRef.current) return;
            streamParseFrameRef.current = requestAnimationFrame(() => {
                streamParseFrameRef.current = 0;
                flushStreamPreview();
            });
        };

        const onStreamDelta = canStream
            ? (_delta: string, accumulated: string) => {
                if (!isActive()) return;
                streamAccumRef.current = accumulated;
                scheduleStreamPreviewFlush();
            }
            : undefined;

        const cancelScheduledStreamFlush = () => {
            if (streamParseFrameRef.current) {
                cancelAnimationFrame(streamParseFrameRef.current);
                streamParseFrameRef.current = 0;
            }
            streamAccumRef.current = "";
        };

        let succeeded = false;
        try {
            if (targetSession.type === "group") {
                const memberIds = targetSession.memberIds || [];
                const members = memberIds.map(id => chars.find(c => c.id === id)).filter((c): c is Character => Boolean(c));
                const reply = await generateGroupChatCompletion(targetSession, members, options.history, {
                    signal: guard.signal,
                    isActive,
                    onStreamDelta,
                    onNativeToolCallsTracked: calls => trackNativeToolCalls(sid, runId, calls),
                    onNativeToolCallResolved: id => resolveNativeToolCall(sid, runId, id),
                });
                throwIfGenerationStopped(guard);
                cancelScheduledStreamFlush();
                if (currentSessionRef.current.id === sid) setStreamPreview(null);
                if (reply) {
                    const groupRes = parseGroupChatResponse(reply, members);
                    const batchId = createResponseBatchId();
                    const roundId = createResponseRoundId();
                    const allCreated: ChatMessage[] = [];
                    for (let pIdx = 0; pIdx < groupRes.parts.length; pIdx++) {
                        throwIfGenerationStopped(guard);
                        const part = groupRes.parts[pIdx];
                        const memberChar = chars.find(c => c.id === part.characterId);
                        const newMsgs = await applyParsedPartsToSession(sid, targetSession, memberChar || currentChar, part.parsed, {
                            senderId: part.characterId,
                            senderName: part.characterName,
                            responseBatchId: batchId,
                            responseRoundId: roundId,
                            attachMetaToFirstOnly: pIdx === 0,
                            guard,
                        });
                        throwIfGenerationStopped(guard);
                        allCreated.push(...newMsgs);
                    }
                    throwIfGenerationStopped(guard);
                    for (const m of allCreated) {
                        pushChatMessage(sid, m);
                        if (currentSessionRef.current.id === sid) setMessages(loadChatMessages(sid));
                        emitChatPluginEvent("message.afterReceive", { sessionId: sid, message: m });
                    }
                    const lastPart = groupRes.parts[groupRes.parts.length - 1];
                    const lastText = lastPart?.parsed.textSegments[lastPart.parsed.textSegments.length - 1]
                        || lastPart?.parsed.stickers[0]?.name
                        || "Replied";
                    updateSessionLastMsg(sid, lastText);
                    if (currentSessionRef.current.id === sid) {
                        setMessages(loadChatMessages(sid));
                        setPendingGenerate(false);
                        notifySessionsChanged();
                    }
                    emitChatPluginEvent("chat.afterReply", { sessionId: sid, session: targetSession });
                    scheduleAutoReplyIfAllowed(sid, targetSession, [...options.history, ...allCreated]);
                    succeeded = true;
                }
            } else {
                const reply = await generateChatCompletion(targetSession, currentChar, options.history, {
                    signal: guard.signal,
                    isActive,
                    onStreamDelta,
                    onNativeToolCallsTracked: calls => trackNativeToolCalls(sid, runId, calls),
                    onNativeToolCallResolved: id => resolveNativeToolCall(sid, runId, id),
                });
                throwIfGenerationStopped(guard);
                cancelScheduledStreamFlush();
                if (currentSessionRef.current.id === sid) setStreamPreview(null);
                if (reply) {
                    const parsed = parseAIResponse(reply, currentChar?.id);
                    const batchId = createResponseBatchId();
                    const newMsgs = await applyParsedPartsToSession(sid, targetSession, currentChar, parsed, {
                        senderId: currentChar?.id,
                        senderName: currentChar?.name,
                        responseBatchId: batchId,
                        guard,
                    });
                    throwIfGenerationStopped(guard);
                    for (const m of newMsgs) {
                        pushChatMessage(sid, m);
                        if (currentSessionRef.current.id === sid) setMessages(loadChatMessages(sid));
                        emitChatPluginEvent("message.afterReceive", { sessionId: sid, message: m });
                    }
                    let lastSummary = "";
                    if (parsed.textSegments.length > 0) {
                        lastSummary = parsed.textSegments[parsed.textSegments.length - 1];
                    } else if (parsed.stickers.length > 0) {
                        lastSummary = `[Sticker: ${parsed.stickers[0].name}]`;
                    } else if (parsed.photos.length > 0) {
                        lastSummary = `[Photo: ${parsed.photos[0]}]`;
                    } else if (parsed.voiceMsg) {
                        lastSummary = `[Voice ${parsed.voiceMsg.duration}"]: ${parsed.voiceMsg.text}`;
                    } else if (parsed.redPacket) {
                        lastSummary = `[Red Packet: ¥${parsed.redPacket.amount}]`;
                    } else if (parsed.transfer) {
                        lastSummary = `[Transfer: ¥${parsed.transfer.amount}]`;
                    } else if (parsed.gift) {
                        lastSummary = `[Gift: ${parsed.gift.name}]`;
                    } else if (parsed.location) {
                        lastSummary = `[Location: ${parsed.location}]`;
                    } else if (parsed.videoCall) {
                        lastSummary = `[Video Call: ${parsed.videoCall}]`;
                    } else if (parsed.poke) {
                        lastSummary = `${currentChar?.name || "Character"} poked ${activeUser.name}`;
                    }
                    if (lastSummary) {
                        updateSessionLastMsg(sid, lastSummary);
                    }
                    if (currentSessionRef.current.id === sid) {
                        setMessages(loadChatMessages(sid));
                        setPendingGenerate(false);
                        notifySessionsChanged();
                    }
                    emitChatPluginEvent("chat.afterReply", { sessionId: sid, session: targetSession });
                    scheduleAutoReplyIfAllowed(sid, targetSession, [...options.history, ...newMsgs]);
                    succeeded = true;
                }
            }
        } catch (err) {
            if (isAbortLikeError(err)) {
                return false;
            }
            const errMsg = err instanceof ChatEngineError
                ? err.message
                : err instanceof Error
                    ? err.message
                    : "Generation failed";
            if (chatRoomActiveRef.current && currentSessionRef.current.id === sid) {
                const prefix = options.errorPrefix ? `${options.errorPrefix}: ` : "";
                showChatToast(`${prefix}${errMsg}`);
            }
        } finally {
            cancelScheduledStreamFlush();
            if (currentSessionRef.current.id === sid) setStreamPreview(null);
            if (finishGenerationRun(sid, runId)) {
                clearGenerationLock(sid);
                if (currentSessionRef.current.id === sid) setIsGenerating(false);
                window.dispatchEvent(new CustomEvent(CHAT_BG_COMPLETE, { detail: { sessionId: sid } }));
            }
        }
        return succeeded;
    };

    const handleStopGeneration = useCallback(() => {
        const sid = currentSessionRef.current.id;
        cancelGenerationRun(sid);
        clearGenerationLock(sid);
        cancelBackgroundGeneration(sid);
        if (streamParseFrameRef.current) {
            cancelAnimationFrame(streamParseFrameRef.current);
            streamParseFrameRef.current = 0;
        }
        streamAccumRef.current = "";
        setStreamPreview(null);
        setIsGenerating(false);
        setPendingGenerate(false);
        window.dispatchEvent(new CustomEvent(CHAT_BG_COMPLETE, { detail: { sessionId: sid } }));
    }, []);// Send text message
    const handleSendText = (text: string, options?: { autoReply?: boolean }): boolean => {
        if (isSpectator) {
            showChatToast("Spectating — you are not in this group");
            return false;
        }
        if (selfMuteUntilMs > 0) {
            showChatToast(`Muted, ${formatMuteRemainingLabel(selfMuteUntilMs)} remaining`);
            return false;
        }
        const trimmed = text.trim();
        if (!trimmed) return false;

        // If quoting a message, prepend quote reference
        let finalContent = trimmed;
        if (quotingMessage) {
            const quoteSender = quotingMessage.role === "user"
                ? (userIdentity?.name || "You")
                : getSenderLabel(quotingMessage.senderId, quotingMessage.senderName);
            finalContent = `[Quote ${quoteSender}: ${quotingMessage.content.slice(0, 60)}] ${trimmed}`;
            setQuotingMessage(null);
        }

        // If user entered a /status or similar command, check if there's an action tag
        const actions = parseActionTags(finalContent);
        const sid = currentSessionRef.current.id;
        const targetSession = currentSessionRef.current;
        const activeUser = resolveUserIdentity(character);
        const msg: ChatMessage = {
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            sessionId: sid,
            role: "user",
            content: finalContent,
            senderId: GROUP_SELF_KEY,
            senderName: activeUser.name,
            ...(theaterMode ? { theaterMode: true } : {}),
            createdAt: new Date().toISOString(),
            status: "sent",
        };
        const transformedMsg = runChatPluginTransform("message.beforeSend", msg, { sessionId: sid });
        const finalMsg = transformedMsg && typeof transformedMsg === "object" && "content" in transformedMsg
            ? { ...(transformedMsg as ChatMessage), id: msg.id, sessionId: sid, createdAt: msg.createdAt }
            : msg;

        pushChatMessage(sid, finalMsg);
        const updatedMsgs = loadChatMessages(sid);
        setMessages(updatedMsgs);
        setPendingGenerate(true);
        userScrolledUpRef.current = false;
        updateSessionLastMsg(sid, finalMsg.content);
        emitChatPluginEvent("message.afterSend", { sessionId: sid, message: finalMsg });

        if (actions.poke) {
            const pokeMsg: ChatMessage = {
                id: `msg_${Date.now() + 1}_${Math.random().toString(36).slice(2)}`,
                sessionId: sid,
                role: "system",
                content: `${activeUser.name} poked ${character?.name || targetSession.name}`,
                mediaType: "poke",
                createdAt: new Date(Date.now() + 1).toISOString(),
                status: "sent",
            };
            pushChatMessage(sid, pokeMsg);
            setMessages(loadChatMessages(sid));
        }

        if (options?.autoReply && !isCurrentSessionGenerating()) {
            void runManagedGeneration(sid, targetSession, { history: loadChatMessages(sid) });
        } else {
            scheduleAutoReplyIfAllowed(sid, targetSession, loadChatMessages(sid));
        }
        return true;
    };

    const handleTriggerAIResponse = () => {
        if (isCurrentSessionGenerating()) return;
        const sid = currentSessionRef.current.id;
        const targetSession = currentSessionRef.current;
        const currentMsgs = loadChatMessages(sid);
        void runManagedGeneration(sid, targetSession, { history: currentMsgs });
    };

    const handleSendSticker = (name: string, url?: string) => {
        if (isSpectator || selfMuteUntilMs > 0) return;
        const sid = currentSessionRef.current.id;
        const targetSession = currentSessionRef.current;
        const activeUser = resolveUserIdentity(character);
        const msg: ChatMessage = {
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            sessionId: sid,
            role: "user",
            content: name,
            senderId: GROUP_SELF_KEY,
            senderName: activeUser.name,
            mediaType: "sticker",
            mediaData: { stickerName: name, stickerUrl: url },
            ...(theaterMode ? { theaterMode: true } : {}),
            createdAt: new Date().toISOString(),
            status: "sent",
        };
        pushChatMessage(sid, msg);
        const updated = loadChatMessages(sid);
        setMessages(updated);
        setPendingGenerate(true);
        userScrolledUpRef.current = false;
        updateSessionLastMsg(sid, `[Sticker: ${name}]`);
        scheduleAutoReplyIfAllowed(sid, targetSession, updated);
    };

    // Offline mode helpers
    const formatOfflineTurnXml = useCallback((turn: ChatOfflineTurn, charName: string, userName: string): string => {
        return formatOfflineTurnXmlShared(turn, charName, userName);
    }, []);

    const buildOfflinePromptHistory = useCallback((
        turns: ChatOfflineTurn[],
        targetSession: ChatSession,
        charName: string,
        userName: string,
    ): ChatMessage[] => {
        return buildOfflinePromptHistoryShared(turns, targetSession, charName, userName);
    }, []);

    const triggerOfflineGeneration = async (draftUserText: string, baseTurnsOverride?: ChatOfflineTurn[]) => {
        const sid = currentSessionRef.current.id;
        const targetSession = currentSessionRef.current;
        if (activeOfflineGenerationRuns.has(sid)) return;
        const run = createOfflineGenerationRun(sid);
        const runId = run.runId;
        const isActive = () => isOfflineGenerationRunActive(sid, runId);
        const guard: GenerationRunGuard = { signal: run.controller.signal, isActive };

        const trimmed = draftUserText.trim();
        const chars = loadCharacters();
        const currentChar = chars.find(c => c.id === targetSession.contactId) || character;
        const activeUser = resolveUserIdentity(currentChar);
        const charName = currentChar?.name || targetSession.name;
        const userName = activeUser.name || "You";

        let workingTurns = baseTurnsOverride ? [...baseTurnsOverride] : [...loadChatOfflineTurns(sid)];
        let appendedUserTurn: ChatOfflineTurn | null = null;
        if (trimmed) {
            const nowIso = new Date().toISOString();
            appendedUserTurn = {
                id: `off_u_${Date.now()}_${Math.random().toString(36).slice(2)}`,
                role: "user",
                content: trimmed,
                createdAt: nowIso,
            };
            workingTurns = [...workingTurns, appendedUserTurn];
            saveChatOfflineTurns(sid, workingTurns);
            if (currentSessionRef.current.id === sid) {
                setOfflineTurns(workingTurns);
                setPendingOfflineUserText("");
                offlineTextInputRef.current?.clear();
                userScrolledUpRef.current = false;
            }
            updateSessionLastMsg(sid, trimmed);
        }

        if (currentSessionRef.current.id === sid) {
            setIsOfflineGenerating(true);
            setOfflineStreamPreview(null);
        }
        offlineStreamAccumRef.current = "";

        const binding = resolveBinding(targetSession.bindingId);
        const presets = loadPresets();
        const activePreset = presets.find(p => p.id === binding.presetId) || presets[0];
        const canStreamOffline = isSessionStreamingEnabled(targetSession, activePreset);

        const flushOfflineStreamPreview = () => {
            if (!isActive() || !chatRoomActiveRef.current || currentSessionRef.current.id !== sid) return;
            const raw = offlineStreamAccumRef.current;
            if (!raw.trim()) {
                setOfflineStreamPreview(null);
                return;
            }
            const parsed = parseOfflineResponse(raw, charName);
            const cleaned = cleanStreamText(parsed.content || "");
            const summary = stripXmlTagBlocks(cleaned).trim() || "Writing offline scene...";
            setOfflineStreamPreview({ content: cleaned, summary });
        };

        const scheduleOfflineStreamFlush = () => {
            if (offlineStreamFrameRef.current) return;
            offlineStreamFrameRef.current = requestAnimationFrame(() => {
                offlineStreamFrameRef.current = 0;
                flushOfflineStreamPreview();
            });
        };

        const onOfflineStreamDelta = canStreamOffline
            ? (_delta: string, accumulated: string) => {
                if (!isActive()) return;
                offlineStreamAccumRef.current = accumulated;
                scheduleOfflineStreamFlush();
            }
            : undefined;

        const cancelOfflineStreamFlush = () => {
            if (offlineStreamFrameRef.current) {
                cancelAnimationFrame(offlineStreamFrameRef.current);
                offlineStreamFrameRef.current = 0;
            }
            offlineStreamAccumRef.current = "";
        };

        try {
            const promptHistory = buildOfflinePromptHistory(workingTurns, targetSession, charName, userName);
            const rawReply = targetSession.type === "group"
                ? await generateGroupOfflineChatCompletion(
                    targetSession,
                    (targetSession.memberIds || []).map(id => chars.find(c => c.id === id)).filter((c): c is Character => Boolean(c)),
                    promptHistory,
                    {
                        signal: guard.signal,
                        isActive,
                        onStreamDelta: onOfflineStreamDelta,
                        onNativeToolCallsTracked: calls => trackNativeToolCalls(sid, runId, calls),
                        onNativeToolCallResolved: id => resolveNativeToolCall(sid, runId, id),
                    },
                )
                : await generateOfflineChatCompletion(targetSession, currentChar, promptHistory, {
                    signal: guard.signal,
                    isActive,
                    onStreamDelta: onOfflineStreamDelta,
                    onNativeToolCallsTracked: calls => trackNativeToolCalls(sid, runId, calls),
                    onNativeToolCallResolved: id => resolveNativeToolCall(sid, runId, id),
                });
            throwIfGenerationStopped(guard);
            cancelOfflineStreamFlush();
            if (currentSessionRef.current.id === sid) setOfflineStreamPreview(null);
            if (!rawReply) return;

            const parsed = parseOfflineResponse(rawReply, charName);
            const assistantTurn: ChatOfflineTurn = {
                id: `off_a_${Date.now()}_${Math.random().toString(36).slice(2)}`,
                role: "assistant",
                content: parsed.content,
                summary: parsed.summary || undefined,
                reasoningText: parsed.reasoningText || undefined,
                createdAt: new Date().toISOString(),
            };
            const finalTurns = [...loadChatOfflineTurns(sid), assistantTurn];
            saveChatOfflineTurns(sid, finalTurns);
            if (currentSessionRef.current.id === sid) {
                setOfflineTurns(finalTurns);
                userScrolledUpRef.current = false;
            }
            const previewText = parsed.summary || stripXmlTagBlocks(parsed.content).trim() || "Offline scene updated";
            updateSessionLastMsg(sid, previewText);
        } catch (err) {
            if (isAbortLikeError(err)) {
                if (appendedUserTurn) {
                    const reverted = loadChatOfflineTurns(sid).filter(t => t.id !== appendedUserTurn!.id);
                    saveChatOfflineTurns(sid, reverted);
                    if (currentSessionRef.current.id === sid) {
                        setOfflineTurns(reverted);
                        offlineTextInputRef.current?.restoreIfEmpty(trimmed);
                    }
                }
                return;
            }
            const errMsg = err instanceof ChatEngineError
                ? err.message
                : err instanceof Error
                    ? err.message
                    : "Offline generation failed";
            if (appendedUserTurn) {
                const reverted = loadChatOfflineTurns(sid).filter(t => t.id !== appendedUserTurn!.id);
                saveChatOfflineTurns(sid, reverted);
                if (currentSessionRef.current.id === sid) {
                    setOfflineTurns(reverted);
                    setPendingOfflineUserText(trimmed);
                    offlineTextInputRef.current?.restoreIfEmpty(trimmed);
                }
            }
            if (chatRoomActiveRef.current && currentSessionRef.current.id === sid) {
                showChatToast(errMsg);
            }
        } finally {
            cancelOfflineStreamFlush();
            if (currentSessionRef.current.id === sid) setOfflineStreamPreview(null);
            if (finishOfflineGenerationRun(sid, runId)) {
                if (currentSessionRef.current.id === sid) setIsOfflineGenerating(false);
            }
        }
    };

    const handleSendOfflineText = (text: string): boolean => {
        const trimmed = text.trim();
        if (!trimmed && !isSpectator) return false;
        if (isOfflineGenerating) return false;
        void triggerOfflineGeneration(trimmed);
        return true;
    };

    const handleStopOfflineGeneration = useCallback(() => {
        const sid = currentSessionRef.current.id;
        cancelOfflineGenerationRun(sid);
        if (offlineStreamFrameRef.current) {
            cancelAnimationFrame(offlineStreamFrameRef.current);
            offlineStreamFrameRef.current = 0;
        }
        offlineStreamAccumRef.current = "";
        setOfflineStreamPreview(null);
        setIsOfflineGenerating(false);
    }, []);

    const handleOfflineRegenerate = useCallback(async (turn: ChatOfflineTurn) => {
        if (isOfflineGenerating) return;
        const sid = currentSessionRef.current.id;
        const currentTurns = loadChatOfflineTurns(sid);
        const idx = currentTurns.findIndex(t => t.id === turn.id);
        if (idx === -1) return;
        const targetTurn = currentTurns[idx];
        const baseTurns = targetTurn.role === "assistant"
            ? currentTurns.slice(0, idx)
            : currentTurns.slice(0, idx + 1);
        const draftToSend = targetTurn.role === "user"
            ? targetTurn.content
            : (idx > 0 && currentTurns[idx - 1].role === "user" ? currentTurns[idx - 1].content : "");
        const trimmedTurns = targetTurn.role === "user" ? currentTurns.slice(0, idx) : baseTurns;
        saveChatOfflineTurns(sid, trimmedTurns);
        setOfflineTurns(trimmedTurns);
        setActiveOfflineTarget(null);
        await triggerOfflineGeneration(draftToSend, trimmedTurns);
    }, [isOfflineGenerating]);

    const handleOfflineDeleteTurn = useCallback((turn: ChatOfflineTurn) => {
        if (isOfflineGenerating) return;
        const sid = currentSessionRef.current.id;
        const updated = deleteChatOfflineTurn(sid, turn.id);
        setOfflineTurns(updated);
        setActiveOfflineTarget(null);
    }, [isOfflineGenerating]);

    const handleOfflineDeleteFromTurn = useCallback((turn: ChatOfflineTurn) => {
        if (isOfflineGenerating) return;
        const sid = currentSessionRef.current.id;
        const updated = deleteChatOfflineTurnsFrom(sid, turn.id);
        setOfflineTurns(updated);
        setActiveOfflineTarget(null);
    }, [isOfflineGenerating]);

    const handleSaveOfflineEdit = useCallback(() => {
        if (!editingOfflineTarget) return;
        const sid = currentSessionRef.current.id;
        const targetTurn = offlineTurns.find(t => t.id === editingOfflineTarget.turnId);
        const activeRegexes = loadRegexes().filter(r => r.enabled);
        const nextRaw = applyEditRegex(editingOfflineContent, activeRegexes);
        const nextContent = targetTurn?.role === "assistant"
            ? parseOfflineResponse(nextRaw, character?.name || currentSessionRef.current.name).content
            : nextRaw;
        const updated = updateChatOfflineTurn(sid, editingOfflineTarget.turnId, nextContent);
        setOfflineTurns(updated);
        setEditingOfflineTarget(null);
        setEditingOfflineContent("");
    }, [editingOfflineTarget, editingOfflineContent, offlineTurns, character?.name]);

    // Auto-scroll to bottom when new messages arrive, unless user scrolled up
    const scrollToBottomRef = useRef(scrollToBottom);
    scrollToBottomRef.current = scrollToBottom;

    // Track scroll position to detect manual scroll-up vs loading older messages
    const handleScroll = useCallback(() => {
        const el = scrollContainerRef.current;
        if (!el) return;
        const currentTop = el.scrollTop;
        const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
        // User scrolled up manually
        if (currentTop < lastScrollTopRef.current - 4 && distanceFromBottom > 80) {
            userScrolledUpRef.current = true;
        }
        // User scrolled back near bottom
        if (distanceFromBottom <= 40) {
            userScrolledUpRef.current = false;
        }
        lastScrollTopRef.current = currentTop;

        // Load more older messages when scrolled near top
        if (offlineMode) {
            if (currentTop < 120 && offlineVisibleCount < offlineTurns.length && !isLoadingMoreOfflineRef.current) {
                isLoadingMoreOfflineRef.current = true;
                pendingScrollAnchorRef.current = captureScrollAnchor();
                setOfflineVisibleCount(prev => Math.min(prev + OFFLINE_LOAD_MORE_COUNT, offlineTurns.length));
                requestAnimationFrame(() => {
                    isLoadingMoreOfflineRef.current = false;
                });
            }
            return;
        }

        if (currentTop < 120 && visibleCount < messages.length && !isLoadingMoreRef.current) {
            isLoadingMoreRef.current = true;
            pendingScrollAnchorRef.current = captureScrollAnchor();
            setVisibleCount(prev => Math.min(prev + CHAT_LOAD_MORE_MESSAGE_COUNT, messages.length));
            requestAnimationFrame(() => {
                isLoadingMoreRef.current = false;
            });
        }
    }, [offlineMode, offlineVisibleCount, offlineTurns.length, visibleCount, messages.length, captureScrollAnchor]);

    // Visible slice of messages (from the tail) so initial render is fast for long histories
    const allDisplayMessages = useMemo<RenderChatMessage[]>(() => {
        const combined = [...messages, ...transientMessages].sort(compareChatMessages);
        const activeRegexes = loadRegexes().filter(r => r.enabled);
        void regexRevision;
        return combined.map(msg => {
            const resolved = resolveDisplayContent(msg, activeRegexes);
            if (!resolved.projected && resolved.text === msg.content && resolved.mediaType === msg.mediaType && resolved.mediaData === msg.mediaData) {
                return msg;
            }
            return {
                ...msg,
                content: resolved.text,
                mediaType: resolved.mediaType,
                mediaData: resolved.mediaData,
                displayProjected: resolved.projected,
                displaySourceId: msg.id,
            };
        });
    }, [messages, transientMessages, resolveDisplayContent, regexRevision]);

    const visibleMessages = useMemo(() => {
        if (allDisplayMessages.length <= visibleCount) return allDisplayMessages;
        return allDisplayMessages.slice(allDisplayMessages.length - visibleCount);
    }, [allDisplayMessages, visibleCount]);

    const hasMoreOlderMessages = !offlineMode && visibleCount < allDisplayMessages.length;

    const visibleOfflineTurns = useMemo(() => {
        if (offlineTurns.length <= offlineVisibleCount) return offlineTurns;
        return offlineTurns.slice(offlineTurns.length - offlineVisibleCount);
    }, [offlineTurns, offlineVisibleCount]);

    const hasMoreOlderOfflineTurns = offlineMode && offlineVisibleCount < offlineTurns.length;

    const latestStateValues = useMemo<Record<string, StateValue> | null>(() => {
        const sid = currentSession.id;
        const primaryState = getLatestStateValues(sid);
        if (primaryState && Object.keys(primaryState).length > 0) {
            return primaryState;
        }
        if (currentSession.contactId) {
            const charState = getLatestCharacterStateValues(currentSession.contactId);
            if (charState && Object.keys(charState).length > 0) {
                return charState;
            }
        }
        return primaryState;
    }, [currentSession.id, currentSession.contactId, messages, isGenerating]);

    const statusRegionConfig = useMemo(
        () => getStatusRegionConfig(character, currentSession),
        [character, currentSession],
    );
    const customStatusActive = useMemo(
        () => isCustomStatusRegionActive(statusRegionConfig, latestStateValues),
        [statusRegionConfig, latestStateValues],
    );
    const statusRegionVars = useMemo(() => {
        const rawVars = (statusRegionConfig as { cssVars?: Record<string, string> } | null)?.cssVars;
        if (!rawVars || typeof rawVars !== "object") return undefined;
        const style: Record<string, string> = {};
        for (const [key, val] of Object.entries(rawVars)) {
            if (typeof val === "string" && val.trim()) {
                style[key.startsWith("--") ? key : `--${key}`] = val.trim();
            }
        }
        return Object.keys(style).length > 0 ? style : undefined;
    }, [statusRegionConfig]);

    // Trigger screen effects when new messages arrive
    useEffect(() => {
        const settings = loadChatAppSettings();
        if (settings.screenEffectsEnabled === false) return;
        const activeUser = resolveUserIdentity(character);
        const candidates = offlineMode
            ? visibleOfflineTurns.map(turn => ({
                key: `off:${turn.id}`,
                role: turn.role,
                text: `${turn.content}\n${turn.summary || ""}`,
            }))
            : visibleMessages.map(msg => ({
                key: `msg:${msg.id}`,
                role: msg.role,
                text: msg.content,
            }));
        if (candidates.length === 0) return;

        // Seed already-present messages on initial mount without replaying old history
        if (playedScreenEffectKeysRef.current.size === 0) {
            for (const c of candidates) playedScreenEffectKeysRef.current.add(c.key);
            return;
        }

        const now = Date.now();
        for (const item of candidates) {
            if (playedScreenEffectKeysRef.current.has(item.key)) continue;
            playedScreenEffectKeysRef.current.add(item.key);
            if (now - lastScreenEffectAtRef.current < 450) continue;
            const roleLabel = item.role === "user"
                ? activeUser.name
                : item.role === "assistant"
                    ? (character?.name || currentSession.name)
                    : "system";
            const matched = matchChatScreenEffectRule(item.text, {
                role: roleLabel,
                sessionId: currentSession.id,
                characterId: character?.id,
            });
            if (matched) {
                lastScreenEffectAtRef.current = now;
                setActiveScreenEffect({
                    id: `${item.key}_${now}`,
                    rule: matched,
                });
                break;
            }
        }
    }, [visibleMessages, visibleOfflineTurns, offlineMode, character, currentSession.id, currentSession.name]);

    const jumpToMessageInChat = useCallback((messageId: string, fallbackMessageId?: string): boolean => {
        const targetIndex = allDisplayMessages.findIndex(m => m.id === messageId);
        const resolvedIndex = targetIndex !== -1
            ? targetIndex
            : fallbackMessageId
                ? allDisplayMessages.findIndex(m => m.id === fallbackMessageId)
                : -1;
        if (resolvedIndex === -1) return false;
        const resolvedMsg = allDisplayMessages[resolvedIndex];
        if (offlineMode) {
            applyOfflineMode(false);
        }
        const neededCount = Math.max(visibleCount, allDisplayMessages.length - resolvedIndex + 6);
        if (neededCount > visibleCount) {
            pendingMessageJumpRef.current = {
                messageId: resolvedMsg.id,
                fallbackMessageId: resolvedMsg.id === messageId ? fallbackMessageId : undefined,
            };
            setVisibleCount(Math.min(allDisplayMessages.length, neededCount));
            return true;
        }
        requestAnimationFrame(() => {
            if (!scrollToMessageById(resolvedMsg.id) && fallbackMessageId && fallbackMessageId !== resolvedMsg.id) {
                scrollToMessageById(fallbackMessageId);
            }
        });
        return true;
    }, [allDisplayMessages, offlineMode, applyOfflineMode, visibleCount, scrollToMessageById]);

    useLayoutEffect(() => {
        const anchor = pendingScrollAnchorRef.current;
        const container = scrollContainerRef.current;
        if (!anchor || !container) return;
        pendingScrollAnchorRef.current = null;
        const escapedId = typeof CSS !== "undefined" && typeof CSS.escape === "function"
            ? CSS.escape(anchor.messageId)
            : anchor.messageId.replace(/["\\]/g, "\\$&");
        const target = container.querySelector<HTMLElement>(`[data-chat-msg-id="${escapedId}"]`);
        if (!target) return;
        const currentDelta = target.getBoundingClientRect().top - container.getBoundingClientRect().top;
        container.scrollTop += currentDelta - anchor.offsetDelta;
        lastScrollTopRef.current = container.scrollTop;
    }, [visibleCount, offlineVisibleCount]);

    useLayoutEffect(() => {
        const jump = pendingMessageJumpRef.current;
        if (!jump) return;
        if (scrollToMessageById(jump.messageId)) {
            pendingMessageJumpRef.current = null;
            return;
        }
        if (jump.fallbackMessageId && scrollToMessageById(jump.fallbackMessageId)) {
            pendingMessageJumpRef.current = null;
        }
    }, [visibleMessages, scrollToMessageById]);

    useEffect(() => {
        if (offlineMode) {
            const prevLen = prevOfflineLenRef.current;
            const nextLen = offlineTurns.length;
            prevOfflineLenRef.current = nextLen;
            if (isLoadingMoreOfflineRef.current) return;
            if (nextLen > prevLen && !userScrolledUpRef.current) {
                scrollToBottomRef.current(false);
            }
            return;
        }
        const prevLen = prevMessagesLenRef.current;
        const nextLen = messages.length;
        prevMessagesLenRef.current = nextLen;
        if (isLoadingMoreRef.current) return;
        if (nextLen > prevLen && !userScrolledUpRef.current) {
            scrollToBottomRef.current(false);
        }
    }, [messages.length, offlineTurns.length, offlineMode]);

    // Auto-scroll when streaming preview updates if user hasn't scrolled up
    useEffect(() => {
        if ((streamPreview || offlineStreamPreview) && !userScrolledUpRef.current) {
            scrollToBottomRef.current(true);
        }
    }, [streamPreview, offlineStreamPreview]);

    const showPanel = showEmojiPanel || showStickerPanel || showPlusMenu;
    useChatBottomReserve(pageRootRef, showPanel);
    useKeyboardDismissAutoSend({
        containerRef: pageRootRef,
        enabled: !showPanel && !showSettings && !richModal && !editingMsg && !editingOfflineTarget,
        onDismiss: () => {
            if (offlineMode) {
                if (isOfflineGenerating || isSpectator) return;
                const draft = offlineTextInputRef.current ? "" : "";
                void draft;
                const ta = pageRootRef.current?.querySelector<HTMLTextAreaElement>(".chat-input-textarea");
                const val = ta?.value.trim() || "";
                if (val && handleSendOfflineText(val)) {
                    offlineTextInputRef.current?.clear();
                }
                return;
            }
            if (isSpectator || selfMuteUntilMs > 0 || isGenerating) return;
            const ta = pageRootRef.current?.querySelector<HTMLTextAreaElement>(".chat-input-textarea");
            const val = ta?.value.trim() || "";
            if (val && handleSendText(val)) {
                chatTextInputRef.current?.clear();
            }
        },
    });

    // Listen for live custom CSS updates from settings panel
    useEffect(() => {
        const handleCSSUpdate = (e: Event) => {
            const detail = (e as CustomEvent<{ sessionId: string; css: string }>).detail;
            if (detail?.sessionId === currentSessionRef.current.id) {
                setLiveCSS(detail.css);
            }
        };
        window.addEventListener("chat-css-updated", handleCSSUpdate);
        return () => window.removeEventListener("chat-css-updated", handleCSSUpdate);
    }, []);

    // Listen for external message updates (e.g. accept red packet / transfer / background push)
    useEffect(() => {
        const handleMsgUpdate = (e: Event) => {
            const detail = (e as CustomEvent<{ sessionId?: string }>).detail;
            const sid = currentSessionRef.current.id;
            if (!detail?.sessionId || detail.sessionId === sid) {
                const latest = loadChatMessages(sid);
                setMessages(latest);
                const sessions = loadChatSessions();
                const updatedSess = sessions.find(s => s.id === sid);
                if (updatedSess) setCurrentSession(updatedSess);
            }
        };
        window.addEventListener("chat-messages-updated", handleMsgUpdate);
        return () => window.removeEventListener("chat-messages-updated", handleMsgUpdate);
    }, []);

    // Listen for live regex script changes so display transforms reflect immediately
    useEffect(() => {
        const handleRegexChange = () => setRegexRevision(r => r + 1);
        window.addEventListener("regex-updated", handleRegexChange);
        return () => window.removeEventListener("regex-updated", handleRegexChange);
    }, []);

    // Helper: close all input panels
    const closeAllPanels = () => {
        setShowEmojiPanel(false);
        setShowStickerPanel(false);
        setShowPlusMenu(false);
    };

    const toggleEmojiPanel = () => {
        if (isSpectator || selfMuteUntilMs > 0) return;
        const next = !showEmojiPanel;
        setShowEmojiPanel(next);
        if (next) {
            setShowStickerPanel(false);
            setShowPlusMenu(false);
        }
    };

    const toggleStickerPanel = () => {
        if (isSpectator || selfMuteUntilMs > 0) return;
        const next = !showStickerPanel;
        setShowStickerPanel(next);
        if (next) {
            setShowEmojiPanel(false);
            setShowPlusMenu(false);
        }
    };

    const togglePlusMenu = () => {
        if (isSpectator || selfMuteUntilMs > 0) return;
        const next = !showPlusMenu;
        setShowPlusMenu(next);
        if (next) {
            setShowEmojiPanel(false);
            setShowStickerPanel(false);
        }
    };

    // Helper: delete a single message
    const executeDeleteSingleMessage = (msg: ChatMessage) => {
        const sid = currentSessionRef.current.id;
        if (isTransientMessage(msg)) {
            removeTransientMessage(msg.id);
        } else {
            deleteChatMessage(sid, msg.id);
            setMessages(loadChatMessages(sid));
        }
        setActiveMsg(null);
        setContextMenuAnchor(null);
    };

    const handleDeleteMessage = (msg: ChatMessage) => {
        if (isTransientMessage(msg)) {
            executeDeleteSingleMessage(msg);
            return;
        }
        const cloudCount = getWeixinCloudDeleteTargetCount([msg]);
        if (cloudCount > 0) {
            setActiveMsg(null);
            setContextMenuAnchor(null);
            setCloudDeletePending({ count: cloudCount });
            return;
        }
        executeDeleteSingleMessage(msg);
    };

    // Helper: delete this message and all subsequent messages
    const handleDeleteFromMessage = (msg: ChatMessage) => {
        const sid = currentSessionRef.current.id;
        if (isTransientMessage(msg)) {
            const idx = transientMessages.findIndex(m => m.id === msg.id);
            if (idx !== -1) {
                setTransientMessages(prev => prev.slice(0, idx));
            }
            setActiveMsg(null);
            setContextMenuAnchor(null);
            return;
        }
        deleteChatMessagesFrom(sid, msg.id);
        setMessages(loadChatMessages(sid));
        setActiveMsg(null);
        setContextMenuAnchor(null);
    };

    // Helper: retract message (2 min window or user message)
    const handleRetractMessage = (msg: ChatMessage) => {
        const sid = currentSessionRef.current.id;
        if (isTransientMessage(msg)) {
            removeTransientMessage(msg.id);
            setActiveMsg(null);
            setContextMenuAnchor(null);
            return;
        }
        retractChatMessage(sid, msg.id);
        setMessages(loadChatMessages(sid));
        setActiveMsg(null);
        setContextMenuAnchor(null);
    };

    // Helper: start editing message
    const handleStartEdit = (msg: ChatMessage) => {
        const activeRegexes = loadRegexes().filter(r => r.enabled);
        setEditingMsg(msg);
        setEditContent(applyEditRegex(msg.content, activeRegexes));
        setActiveMsg(null);
        setContextMenuAnchor(null);
    };

    // Helper: save edited message
    const handleSaveEdit = () => {
        if (!editingMsg) return;
        const sid = currentSessionRef.current.id;
        const activeRegexes = loadRegexes().filter(r => r.enabled);
        const nextContent = applyEditRegex(editContent, activeRegexes);
        if (isTransientMessage(editingMsg)) {
            setTransientMessages(prev => prev.map(m => (m.id === editingMsg.id ? { ...m, content: nextContent } : m)));
            setEditingMsg(null);
            return;
        }
        editChatMessage(sid, editingMsg.id, nextContent);
        setMessages(loadChatMessages(sid));
        setEditingMsg(null);
    };

    // Helper: toggle message in batch selection
    const toggleSelectMsg = (id: string) => {
        setSelectedMsgIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const executeBatchDelete = () => {
        const sid = currentSessionRef.current.id;
        const ids = Array.from(selectedMsgIds);
        const transientIds = ids.filter(id => isTransientMessage(id));
        const persistedIds = ids.filter(id => !isTransientMessage(id));
        if (transientIds.length > 0) {
            const transientSet = new Set(transientIds);
            setTransientMessages(prev => prev.filter(m => !transientSet.has(m.id)));
        }
        if (persistedIds.length > 0) {
            deleteChatMessagesByIds(sid, persistedIds);
            setMessages(loadChatMessages(sid));
        }
        setSelectedMsgIds(new Set());
        setBatchSelectMode(false);
        setConfirmDeleteMode("none");
    };

    // Helper: batch delete selected messages
    const handleBatchDelete = () => {
        if (selectedMsgIds.size === 0) return;
        const selectedMessages = messages.filter(m => selectedMsgIds.has(m.id));
        const cloudCount = getWeixinCloudDeleteTargetCount(selectedMessages);
        if (cloudCount > 0) {
            setConfirmDeleteMode("none");
            setCloudDeletePending({ count: cloudCount });
            return;
        }
        setConfirmDeleteMode("batch");
    };

    // Helper: clear all messages in current chat
    const handleClearAll = () => {
        const cloudCount = getWeixinCloudDeleteTargetCount(messages);
        if (cloudCount > 0) {
            setCloudDeletePending({ count: cloudCount });
            return;
        }
        setConfirmDeleteMode("clear");
    };

    const executeClearAll = () => {
        const sid = currentSessionRef.current.id;
        saveChatSessions(loadChatSessions().map(s => s.id === sid ? { ...s, lastMessage: "", lastMessageTime: undefined } : s));
        localStorage.setItem(`chat_msgs_${sid}`, JSON.stringify([]));
        setMessages([]);
        setTransientMessages([]);
        setConfirmDeleteMode("none");
        notifySessionsChanged();
    };

    const executeCloudDeleteAndLocal = async (deleteLocal: () => void) => {
        const sid = currentSessionRef.current.id;
        const targetMessages = messages;
        setCloudDeletePending(null);
        const restoreToast = showMessageActionToast("Deleting from WeChat Cloud...");
        try {
            const result = await withTimeout(
                deleteWeixinCloudMessagesFromCloud(sid, targetMessages),
                WEIXIN_CLOUD_DELETE_TIMEOUT_MS,
                "WeChat cloud delete timed out",
            );
            const cloudOk = result.deletedCount > 0 || result.errors.length === 0;
            if (!cloudOk) {
                restoreToast();
                showChatToast(result.errors[0] || "Failed to delete from WeChat Cloud");
                return;
            }
            deleteLocal();
            void syncAllWeixinBotRuntimesToCloud().catch(() => {});
            showChatToast(`Deleted ${result.deletedCount} message${result.deletedCount === 1 ? "" : "s"} from WeChat Cloud`);
        } catch (err) {
            restoreToast();
            showChatToast(err instanceof Error ? err.message : "Failed to delete from WeChat Cloud");
        }
    };

    // Helper: retry / regenerate an assistant message
    const handleRegenerateMessage = async (msg: ChatMessage) => {
        if (isCurrentSessionGenerating()) return;
        setActiveMsg(null);
        setContextMenuAnchor(null);
        const sid = currentSessionRef.current.id;
        const targetSession = currentSessionRef.current;
        const currentMsgs = loadChatMessages(sid);
        const idx = currentMsgs.findIndex(m => m.id === msg.id);
        if (idx === -1) return;

        // If part of a multi-part response batch, regenerate from the first message of that batch
        let startIdx = idx;
        if (msg.responseBatchId) {
            const firstBatchIdx = currentMsgs.findIndex(m => m.responseBatchId === msg.responseBatchId);
            if (firstBatchIdx !== -1) startIdx = firstBatchIdx;
        }
        // In group chat, if part of a multi-speaker round, regenerate from the start of that round
        if (targetSession.type === "group" && msg.responseRoundId) {
            const firstRoundIdx = currentMsgs.findIndex(m => m.responseRoundId === msg.responseRoundId);
            if (firstRoundIdx !== -1) startIdx = Math.min(startIdx, firstRoundIdx);
        }

        const historyBefore = currentMsgs.slice(0, startIdx);
        const removedMsgs = currentMsgs.slice(startIdx);
        const cloudCount = getWeixinCloudDeleteTargetCount(removedMsgs);
        if (cloudCount > 0) {
            const restoreToast = showMessageActionToast("Deleting from WeChat Cloud...");
            try {
                const cloudRes = await withTimeout(
                    deleteWeixinCloudMessagesFromCloud(sid, removedMsgs),
                    WEIXIN_CLOUD_DELETE_TIMEOUT_MS,
                    "WeChat cloud delete timed out",
                );
                if (cloudRes.deletedCount === 0 && cloudRes.errors.length > 0) {
                    restoreToast();
                    showChatToast(cloudRes.errors[0] || "Failed to delete from WeChat Cloud");
                    return;
                }
            } catch (err) {
                restoreToast();
                showChatToast(err instanceof Error ? err.message : "Failed to delete from WeChat Cloud");
                return;
            }
        }
        // Delete removed messages from storage
        localStorage.setItem(`chat_msgs_${sid}`, JSON.stringify(historyBefore));
        setMessages(historyBefore);

        await runManagedGeneration(sid, targetSession, {
            history: historyBefore,
            errorPrefix: "Regenerate failed",
            onDecline: () => {
                // Restore removed messages if user declined
                const restored = [...historyBefore, ...removedMsgs];
                localStorage.setItem(`chat_msgs_${sid}`, JSON.stringify(restored));
                setMessages(restored);
            },
        });
    };

    const handleRetryGeneratedImage = async (msg: ChatMessage) => {
        if (msg.mediaType !== "image") return;
        const photoDesc = msg.mediaData?.photoDesc || msg.content || "";
        if (!photoDesc.trim()) return;
        const sid = currentSessionRef.current.id;
        const targetSession = currentSessionRef.current;
        const chars = loadCharacters();
        const targetChar = msg.senderId
            ? chars.find(c => c.id === msg.senderId) || character
            : chars.find(c => c.id === targetSession.contactId) || character;

        updateMessageMediaData(sid, msg.id, {
            ...msg.mediaData,
            photoDesc,
            imageGenStatus: "generating",
            imageGenError: undefined,
        });
        if (currentSessionRef.current.id === sid) {
            setMessages(loadChatMessages(sid));
        }

        const result = await generateAndApplyChatGeneratedImage(photoDesc, targetChar);
        if (result.ok) {
            updateMessageMediaData(sid, msg.id, {
                ...msg.mediaData,
                photoDesc,
                photoDataUrl: result.dataUrl,
                imageGenStatus: "ready",
                imageGenError: undefined,
            });
            if (currentSessionRef.current.id === sid) {
                setMessages(loadChatMessages(sid));
            }
        } else {
            updateMessageMediaData(sid, msg.id, {
                ...msg.mediaData,
                photoDesc,
                photoDataUrl: undefined,
                imageGenStatus: "error",
                imageGenError: result.error,
            });
            if (currentSessionRef.current.id === sid) {
                setMessages(loadChatMessages(sid));
                setImageGenerationFailure(result.error);
            }
        }
    };

    // Helper: open context menu at position or center
    const openContextMenu = (msg: ChatMessage, e?: React.MouseEvent | React.TouchEvent) => {
        setActiveMsg(msg);
        if (e) {
            let clientX = window.innerWidth / 2;
            let clientY = window.innerHeight / 2;
            if ("touches" in e && e.touches.length > 0) {
                clientX = e.touches[0].clientX;
                clientY = e.touches[0].clientY;
            } else if ("clientX" in e) {
                clientX = e.clientX;
                clientY = e.clientY;
            }
            setContextMenuAnchor({ x: clientX, y: clientY });
        } else {
            setContextMenuAnchor({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
        }
    };

    // Handle accept / decline red packet
    const handleAcceptRedPacket = (msg: ChatMessage) => {
        const sid = currentSessionRef.current.id;
        const amount = Number(msg.mediaData?.amount || 0);
        const activeUser = resolveUserIdentity(character);
        if (msg.role === "assistant" && amount > 0) {
            creditWalletBalance(amount, `Red packet from ${character?.name || currentSession.name}: ${msg.content || "Best wishes"}`);
        }
        updateMessageMediaData(sid, msg.id, { ...msg.mediaData, opened: true });
        const sysMsg: ChatMessage = {
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            sessionId: sid,
            role: "system",
            content: `${activeUser.name} opened ${msg.role === "user" ? "their own" : (character?.name || "character's")} red packet${amount ? ` (¥${amount.toFixed(2)})` : ""}`,
            mediaType: "accept_red_packet",
            createdAt: new Date().toISOString(),
            status: "sent",
        };
        pushChatMessage(sid, sysMsg);
        setMessages(loadChatMessages(sid));
        setMediaDetailMsg(null);
        triggerAutoReplyForAction(`[System: ${activeUser.name} opened your red packet of ¥${amount.toFixed(2)}]`);
    };

    const handleDeclineRedPacket = (msg: ChatMessage) => {
        const sid = currentSessionRef.current.id;
        const activeUser = resolveUserIdentity(character);
        updateMessageMediaData(sid, msg.id, { ...msg.mediaData, declined: true });
        const sysMsg: ChatMessage = {
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            sessionId: sid,
            role: "system",
            content: `${activeUser.name} declined the red packet`,
            mediaType: "decline_red_packet",
            createdAt: new Date().toISOString(),
            status: "sent",
        };
        pushChatMessage(sid, sysMsg);
        setMessages(loadChatMessages(sid));
        setMediaDetailMsg(null);
        triggerAutoReplyForAction(`[System: ${activeUser.name} declined your red packet]`);
    };

    // Handle accept / decline transfer
    const handleAcceptTransfer = (msg: ChatMessage) => {
        const sid = currentSessionRef.current.id;
        const amount = Number(msg.mediaData?.amount || 0);
        const activeUser = resolveUserIdentity(character);
        if (msg.role === "assistant" && amount > 0) {
            creditWalletBalance(amount, `Transfer from ${character?.name || currentSession.name}: ${msg.content || "Transfer"}`);
        }
        updateMessageMediaData(sid, msg.id, { ...msg.mediaData, transferStatus: "accepted" });
        const sysMsg: ChatMessage = {
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            sessionId: sid,
            role: "system",
            content: `${activeUser.name} accepted the transfer${amount ? ` of ¥${amount.toFixed(2)}` : ""}`,
            mediaType: "accept_transfer",
            createdAt: new Date().toISOString(),
            status: "sent",
        };
        pushChatMessage(sid, sysMsg);
        setMessages(loadChatMessages(sid));
        setMediaDetailMsg(null);
        triggerAutoReplyForAction(`[System: ${activeUser.name} accepted your transfer of ¥${amount.toFixed(2)}]`);
    };

    const handleDeclineTransfer = (msg: ChatMessage) => {
        const sid = currentSessionRef.current.id;
        const activeUser = resolveUserIdentity(character);
        updateMessageMediaData(sid, msg.id, { ...msg.mediaData, transferStatus: "declined" });
        const sysMsg: ChatMessage = {
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            sessionId: sid,
            role: "system",
            content: `${activeUser.name} declined the transfer`,
            mediaType: "decline_transfer",
            createdAt: new Date().toISOString(),
            status: "sent",
        };
        pushChatMessage(sid, sysMsg);
        setMessages(loadChatMessages(sid));
        setMediaDetailMsg(null);
        triggerAutoReplyForAction(`[System: ${activeUser.name} declined your transfer]`);
    };

    const handleAcceptPaymentRequest = (msg: ChatMessage) => {
        const sid = currentSessionRef.current.id;
        const activeUser = resolveUserIdentity(character);
        const result = settleShoppingPaymentRequest(sid, msg, "accepted", activeUser.name);
        if (!result.ok) {
            showChatToast(result.error);
            return;
        }
        setMessages(loadChatMessages(sid));
        setMediaDetailMsg(null);
        showChatToast(`Paid ¥${Number(msg.mediaData?.amount || 0).toFixed(2)}`);
        triggerAutoReplyForAction(`[System: ${activeUser.name} accepted and paid your payment request of ¥${Number(msg.mediaData?.amount || 0).toFixed(2)}]`);
    };

    const handleDeclinePaymentRequest = (msg: ChatMessage) => {
        const sid = currentSessionRef.current.id;
        const activeUser = resolveUserIdentity(character);
        const result = settleShoppingPaymentRequest(sid, msg, "declined", activeUser.name);
        if (!result.ok) {
            showChatToast(result.error);
            return;
        }
        setMessages(loadChatMessages(sid));
        setMediaDetailMsg(null);
        triggerAutoReplyForAction(`[System: ${activeUser.name} declined your payment request]`);
    };

    const handleApproveMemoryRequest = async (msg: ChatMessage) => {
        const sid = currentSessionRef.current.id;
        const content = (msg.mediaData?.memoryContent || msg.content || "").trim();
        if (!content) return;
        const charId = msg.senderId || character?.id || currentSession.contactId;
        const request: MemoryWriteRequest = {
            characterId: charId,
            content,
            reason: msg.mediaData?.memoryReason,
            importance: typeof msg.mediaData?.memoryImportance === "number" ? msg.mediaData.memoryImportance : 0.7,
            sourceSessionId: sid,
        };
        const res: ToolResult = await approveMemoryWriteRequest(request);
        updateMessageMediaData(sid, msg.id, {
            ...msg.mediaData,
            memoryRequestStatus: res.ok ? "approved" : "pending",
        });
        setMessages(loadChatMessages(sid));
        showChatToast(res.ok ? "Saved to long-term memory" : (res.error || "Failed to save memory"));
    };

    const handleIgnoreMemoryRequest = (msg: ChatMessage) => {
        const sid = currentSessionRef.current.id;
        updateMessageMediaData(sid, msg.id, {
            ...msg.mediaData,
            memoryRequestStatus: "ignored",
        });
        setMessages(loadChatMessages(sid));
        showChatToast("Ignored memory request");
    };

    // Handle photo send
    const handleSendPhoto = (photoDesc: string, photoDataUrl?: string) => {
        if (isSpectator || selfMuteUntilMs > 0) return;
        const sid = currentSessionRef.current.id;
        const targetSession = currentSessionRef.current;
        const activeUser = resolveUserIdentity(character);
        const msg: ChatMessage = {
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            sessionId: sid,
            role: "user",
            content: photoDesc,
            senderId: GROUP_SELF_KEY,
            senderName: activeUser.name,
            mediaType: "image",
            mediaData: { photoDesc, photoDataUrl },
            ...(theaterMode ? { theaterMode: true } : {}),
            createdAt: new Date().toISOString(),
            status: "sent",
        };
        pushChatMessage(sid, msg);
        const updated = loadChatMessages(sid);
        setMessages(updated);
        setPendingGenerate(true);
        userScrolledUpRef.current = false;
        updateSessionLastMsg(sid, `[Photo: ${photoDesc}]`);
        setRichModal(null);
        scheduleAutoReplyIfAllowed(sid, targetSession, updated);
    };

    // Handle text-as-photo send
    const handleSendTextPhoto = (textContent: string, caption?: string) => {
        if (isSpectator || selfMuteUntilMs > 0) return;
        const sid = currentSessionRef.current.id;
        const targetSession = currentSessionRef.current;
        const activeUser = resolveUserIdentity(character);
        const msg: ChatMessage = {
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            sessionId: sid,
            role: "user",
            content: caption || textContent,
            senderId: GROUP_SELF_KEY,
            senderName: activeUser.name,
            mediaType: "image",
            mediaData: { textAsPhoto: textContent, photoDesc: caption || textContent },
            ...(theaterMode ? { theaterMode: true } : {}),
            createdAt: new Date().toISOString(),
            status: "sent",
        };
        pushChatMessage(sid, msg);
        const updated = loadChatMessages(sid);
        setMessages(updated);
        setPendingGenerate(true);
        userScrolledUpRef.current = false;
        updateSessionLastMsg(sid, `[Text Photo: ${caption || textContent.slice(0, 20)}]`);
        setRichModal(null);
        scheduleAutoReplyIfAllowed(sid, targetSession, updated);
    };

    // Handle system instruction message send
    const handleSendSystemInstruction = (instructionText: string) => {
        const trimmed = instructionText.trim();
        if (!trimmed) return;
        const sid = currentSessionRef.current.id;
        const targetSession = currentSessionRef.current;
        const msg: ChatMessage = {
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            sessionId: sid,
            role: "system",
            content: trimmed,
            mediaType: "system_instruction",
            ...(theaterMode ? { theaterMode: true } : {}),
            createdAt: new Date().toISOString(),
            status: "sent",
        };
        pushChatMessage(sid, msg);
        const updated = loadChatMessages(sid);
        setMessages(updated);
        userScrolledUpRef.current = false;
        updateSessionLastMsg(sid, `[System Instruction] ${trimmed}`);
        setRichModal(null);
        scheduleAutoReplyIfAllowed(sid, targetSession, updated);
    };

    // Handle voice message send
    const handleSendVoiceMsg = (duration: number, text: string) => {
        if (isSpectator || selfMuteUntilMs > 0) return;
        const sid = currentSessionRef.current.id;
        const targetSession = currentSessionRef.current;
        const activeUser = resolveUserIdentity(character);
        const msg: ChatMessage = {
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            sessionId: sid,
            role: "user",
            content: text,
            senderId: GROUP_SELF_KEY,
            senderName: activeUser.name,
            mediaType: "audio",
            mediaData: { audioDuration: duration, audioText: text },
            ...(theaterMode ? { theaterMode: true } : {}),
            createdAt: new Date().toISOString(),
            status: "sent",
        };
        pushChatMessage(sid, msg);
        const updated = loadChatMessages(sid);
        setMessages(updated);
        setPendingGenerate(true);
        userScrolledUpRef.current = false;
        updateSessionLastMsg(sid, `[Voice ${duration}"]: ${text}`);
        setRichModal(null);
        scheduleAutoReplyIfAllowed(sid, targetSession, updated);
    };

    // Handle red packet send
    const handleSendRedPacket = (amount: number, greeting: string) => {
        if (isSpectator || selfMuteUntilMs > 0) return;
        const sid = currentSessionRef.current.id;
        const targetSession = currentSessionRef.current;
        const activeUser = resolveUserIdentity(character);
        const msg: ChatMessage = {
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            sessionId: sid,
            role: "user",
            content: greeting,
            senderId: GROUP_SELF_KEY,
            senderName: activeUser.name,
            mediaType: "red_packet",
            mediaData: { amount, greeting },
            ...(theaterMode ? { theaterMode: true } : {}),
            createdAt: new Date().toISOString(),
            status: "sent",
        };
        pushChatMessage(sid, msg);
        const updated = loadChatMessages(sid);
        setMessages(updated);
        userScrolledUpRef.current = false;
        updateSessionLastMsg(sid, `[Red Packet: ¥${amount.toFixed(2)}]`);
        setRichModal(null);
        triggerAutoReplyForAction(`[System: ${activeUser.name} sent a red packet of ¥${amount.toFixed(2)} with greeting "${greeting}"]`);
    };

    // Handle transfer send
    const handleSendTransfer = (amount: number, note: string, recipient?: Character | null) => {
        if (isSpectator || selfMuteUntilMs > 0) return;
        const sid = currentSessionRef.current.id;
        const targetSession = currentSessionRef.current;
        const activeUser = resolveUserIdentity(character);
        const payRes = payWithWalletBalance(amount, `Transfer to ${recipient?.name || character?.name || targetSession.name}: ${note || "Transfer"}`);
        if (!payRes.ok) {
            showChatToast(payRes.error || "Insufficient balance");
            return;
        }
        const msg: ChatMessage = {
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            sessionId: sid,
            role: "user",
            content: note,
            senderId: GROUP_SELF_KEY,
            senderName: activeUser.name,
            mediaType: "transfer",
            mediaData: {
                amount,
                note,
                transferStatus: "pending",
                ...(recipient ? { targetCharacterId: recipient.id, targetCharacterName: recipient.name } : {}),
            },
            ...(theaterMode ? { theaterMode: true } : {}),
            createdAt: new Date().toISOString(),
            status: "sent",
        };
        pushChatMessage(sid, msg);
        const updated = loadChatMessages(sid);
        setMessages(updated);
        userScrolledUpRef.current = false;
        updateSessionLastMsg(sid, `[Transfer: ¥${amount.toFixed(2)}${recipient ? ` to ${recipient.name}` : ""}]`);
        setRichModal(null);
        setTransferTarget(null);
        triggerAutoReplyForAction(`[System: ${activeUser.name} transferred ¥${amount.toFixed(2)}${recipient ? ` to ${recipient.name}` : ""} with note "${note}"]`);
    };

    const handleSendGift = (gift: ShoppingGiftCandidate, note: string) => {
        if (isSpectator || selfMuteUntilMs > 0) return;
        const sid = currentSessionRef.current.id;
        const targetSession = currentSessionRef.current;
        const activeUser = resolveUserIdentity(character);
        const msg: ChatMessage = {
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            sessionId: sid,
            role: "user",
            content: note || gift.name,
            senderId: GROUP_SELF_KEY,
            senderName: activeUser.name,
            mediaType: "gift",
            mediaData: {
                giftName: gift.name,
                giftNote: note,
                giftPrice: gift.price,
                giftImage: gift.image,
                giftOrderId: gift.orderId,
            },
            ...(theaterMode ? { theaterMode: true } : {}),
            createdAt: new Date().toISOString(),
            status: "sent",
        };
        pushChatMessage(sid, msg);
        const updated = loadChatMessages(sid);
        setMessages(updated);
        setPendingGenerate(true);
        userScrolledUpRef.current = false;
        updateSessionLastMsg(sid, `[Gift: ${gift.name}]`);
        setRichModal(null);
        triggerAutoReplyForAction(`[System: ${activeUser.name} sent a gift "${gift.name}"${note ? ` with note "${note}"` : ""}]`);
    };

    // Handle location send
    const handleSendLocation = (locationName: string) => {
        if (isSpectator || selfMuteUntilMs > 0) return;
        const sid = currentSessionRef.current.id;
        const targetSession = currentSessionRef.current;
        const activeUser = resolveUserIdentity(character);
        const msg: ChatMessage = {
            id: `msg_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            sessionId: sid,
            role: "user",
            content: locationName,
            senderId: GROUP_SELF_KEY,
            senderName: activeUser.name,
            mediaType: "location",
            mediaData: { locationName },
            ...(theaterMode ? { theaterMode: true } : {}),
            createdAt: new Date().toISOString(),
            status: "sent",
        };
        pushChatMessage(sid, msg);
        const updated = loadChatMessages(sid);
        setMessages(updated);
        setPendingGenerate(true);
        userScrolledUpRef.current = false;
        updateSessionLastMsg(sid, `[Location: ${locationName}]`);
        setRichModal(null);
        scheduleAutoReplyIfAllowed(sid, targetSession, updated);
    };

    // Determine if a message is a standalone visual card (not a text bubble)
    const isStandaloneCard = (msg: ChatMessage) => {
        return msg.mediaType && CHAT_MEDIA_BUBBLE_TYPES.has(msg.mediaType);
    };

    // Background image style for chat room
    const bgStyle: React.CSSProperties = currentSession.bgImage
        ? { backgroundImage: `url(${currentSession.bgImage})`, backgroundSize: "cover", backgroundPosition: "center" }
        : {};
    const statusRegionStyle: React.CSSProperties | undefined = statusRegionVars
        ? (statusRegionVars as React.CSSProperties)
        : undefined;
    const customPanelHeight = activeCustomChatPlus?.presentation === "panel"
        ? normalizeCustomPanelHeight(activeCustomChatPlus.action.panelHeight)
        : undefined;

    return (
        <div ref={pageRootRef} className={`chat-room-page${theaterMode ? " chat-theater-mode" : ""}`} style={{ ...bgStyle, ...statusRegionStyle }}>
            {activeScreenEffect && (
                <ChatScreenEffectOverlay
                    key={activeScreenEffect.id}
                    effect={activeScreenEffect.rule}
                    onDone={() => setActiveScreenEffect(null)}
                />
            )}
            {liveCSS && <SessionCustomCSS css={liveCSS} scopeSelector=".chat-room-page" />}

            {/* Top Header */}
            <div className="chat-room-header" data-ui="header">
                <button onClick={onBack} className="chat-header-btn" aria-label="Back">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
                </button>
                <div className="chat-header-title">
                    <div className="chat-header-name">{currentSession.name}</div>
                    {isGroup && Array.isArray(currentSession.memberIds) && (
                        <div className="chat-header-sub">
                            {isSpectator ? "Spectating" : `${currentSession.memberIds.length} members`}
                        </div>
                    )}
                    {!isGroup && character?.status && (
                        <div className="chat-header-sub">{character.status}</div>
                    )}
                </div>
                <div className="chat-header-actions">
                    <ChatPluginSlot name="chat.headerRight" slotProps={{ session: currentSession }} className="chat-plugin-header-slot" />
                    <button
                        onClick={() => setShowStateValuesPanel(v => !v)}
                        className="chat-header-btn"
                        aria-label="State values"
                        title="State values"
                        data-active={showStateValuesPanel ? "" : undefined}
                    >
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                            <line x1="18" y1="20" x2="18" y2="10" />
                            <line x1="12" y1="20" x2="12" y2="4" />
                            <line x1="6" y1="20" x2="6" y2="14" />
                        </svg>
                    </button>
                    {batchSelectMode ? (
                        <button
                            onClick={() => {
                                setBatchSelectMode(false);
                                setSelectedMsgIds(new Set());
                            }}
                            className="chat-header-btn text-[13px] font-medium px-2"
                        >
                            Cancel
                        </button>
                    ) : (
                        <button onClick={() => setShowSettings(true)} className="chat-header-btn" aria-label="Chat settings">
                            <MoreHorizontal size={20} strokeWidth={1.6} />
                        </button>
                    )}
                </div>
            </div>

            {customStatusActive && statusRegionConfig && (
                <CustomStatusFrame
                    config={statusRegionConfig}
                    stateValues={latestStateValues}
                    character={character}
                    session={currentSession}
                    userIdentity={userIdentity}
                />
            )}

            {/* Toast notice inside chat room */}
            {chatToast && (
                <div className="chat-room-toast" role="status">
                    {chatToast}
                </div>
            )}

            {/* State values drawer/panel */}
            {showStateValuesPanel && (
                <StateValuesPanel
                    stateValues={latestStateValues}
                    onClose={() => setShowStateValuesPanel(false)}
                />
            )}

            {/* Message list scroll container */}
            <div
                ref={scrollContainerRef}
                onScroll={handleScroll}
                onClick={() => {
                    if (showPanel) closeAllPanels();
                    if (activeMsg) {
                        setActiveMsg(null);
                        setContextMenuAnchor(null);
                    }
                    if (activeOfflineTarget) setActiveOfflineTarget(null);
                }}
                className="chat-messages-container"
            >
                {offlineMode ? (
                    <>
                        {hasMoreOlderOfflineTurns && (
                            <div className="flex justify-center py-2">
                                <button
                                    type="button"
                                    onClick={() => {
                                        isLoadingMoreOfflineRef.current = true;
                                        pendingScrollAnchorRef.current = captureScrollAnchor();
                                        setOfflineVisibleCount(prev => Math.min(prev + OFFLINE_LOAD_MORE_COUNT, offlineTurns.length));
                                        requestAnimationFrame(() => {
                                            isLoadingMoreOfflineRef.current = false;
                                        });
                                    }}
                                    className="ui-btn ui-btn-outline ts-12 px-3 py-1"
                                >
                                    Load earlier turns ({offlineTurns.length - offlineVisibleCount} more)
                                </button>
                            </div>
                        )}
                        {visibleOfflineTurns.length === 0 && !offlineStreamPreview && (
                            <div className="chat-empty-hint">
                                Offline Mode — write a scene or tap send to begin
                            </div>
                        )}
                        {visibleOfflineTurns.map((turn, idx) => {
                            const prevTurn = idx > 0 ? visibleOfflineTurns[idx - 1] : null;
                            const showTime = shouldShowTimestamp(turn.createdAt, prevTurn?.createdAt || null);
                            const isSelected = activeOfflineTarget?.turnId === turn.id;
                            const senderInfo = turn.role === "user"
                                ? { name: userIdentity?.name || "You", avatar: userIdentity?.avatar || "" }
                                : { name: character?.name || currentSession.name, avatar: character?.avatar || "" };
                            const isOfflineHtml = turn.role === "assistant" && hasOfflineHtmlPreview(turn.content);

                            return (
                                <Fragment key={turn.id}>
                                    {showTime && (
                                        <div className="chat-time-divider">
                                            {formatChatUiTime(turn.createdAt)}
                                        </div>
                                    )}
                                    <div
                                        className={`chat-offline-turn ${turn.role === "user" ? "chat-offline-turn-user" : "chat-offline-turn-assistant"}${isOfflineHtml ? " chat-offline-turn-html" : ""}`}
                                        onClick={e => {
                                            e.stopPropagation();
                                            setActiveOfflineTarget(prev => prev?.turnId === turn.id ? null : { turnId: turn.id, role: turn.role });
                                        }}
                                    >
                                        {turn.role === "assistant" && (
                                            <div className="chat-offline-header">
                                                {senderInfo.avatar ? (
                                                    <img src={senderInfo.avatar} alt={senderInfo.name} className="chat-offline-avatar" />
                                                ) : (
                                                    <ChatFallbackAvatar label={senderInfo.name} className="chat-offline-avatar" />
                                                )}
                                                <span className="chat-offline-name">{senderInfo.name}</span>
                                                {turn.summary && <span className="chat-offline-summary">{turn.summary}</span>}
                                            </div>
                                        )}
                                        {turn.role === "assistant" && turn.reasoningText && (
                                            <details className="chat-reasoning-details mb-1.5" onClick={e => e.stopPropagation()}>
                                                <summary className="chat-reasoning-summary">
                                                    <span className="chat-reasoning-chevron" aria-hidden="true">▸</span>
                                                    <span className="chat-reasoning-summary-text">{reasoningPreviewLine(turn.reasoningText)}</span>
                                                </summary>
                                                <div className="chat-reasoning-body">
                                                    {translateReasoningText(turn.reasoningText)}
                                                </div>
                                            </details>
                                        )}
                                        <div className="chat-offline-body">
                                            {turn.role === "assistant"
                                                ? <OfflineAssistantTextBlock text={turn.content} defaultExpanded={false} />
                                                : <BilingualTextBlock text={turn.content} mode="plain" defaultExpanded={false} />}
                                        </div>
                                        {isSelected && (
                                            <div className="chat-offline-action-bar" onClick={e => e.stopPropagation()}>
                                                <button
                                                    type="button"
                                                    onClick={() => copyTextToClipboard(turn.content)}
                                                    className="chat-offline-action-btn"
                                                >
                                                    Copy
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        const activeRegexes = loadRegexes().filter(r => r.enabled);
                                                        setEditingOfflineTarget({ turnId: turn.id, role: turn.role });
                                                        setEditingOfflineContent(applyEditRegex(turn.content, activeRegexes));
                                                        setActiveOfflineTarget(null);
                                                    }}
                                                    className="chat-offline-action-btn"
                                                >
                                                    Edit
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => void handleOfflineRegenerate(turn)}
                                                    disabled={isOfflineGenerating}
                                                    className="chat-offline-action-btn"
                                                >
                                                    Regenerate
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleOfflineDeleteTurn(turn)}
                                                    disabled={isOfflineGenerating}
                                                    className="chat-offline-action-btn danger"
                                                >
                                                    Delete
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleOfflineDeleteFromTurn(turn)}
                                                    disabled={isOfflineGenerating}
                                                    className="chat-offline-action-btn danger"
                                                >
                                                    Delete From Here
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                </Fragment>
                            );
                        })}
                        {offlineStreamPreview && (
                            <div className="chat-offline-turn chat-offline-turn-assistant chat-streaming-preview">
                                <div className="chat-offline-header">
                                    {character?.avatar ? (
                                        <img src={character.avatar} alt={character.name} className="chat-offline-avatar" />
                                    ) : (
                                        <ChatFallbackAvatar label={character?.name || currentSession.name} className="chat-offline-avatar" />
                                    )}
                                    <span className="chat-offline-name">{character?.name || currentSession.name}</span>
                                    <span className="chat-offline-summary">{offlineStreamPreview.summary}</span>
                                </div>
                                <div className="chat-offline-body">
                                    <OfflineAssistantTextBlock text={offlineStreamPreview.content} defaultExpanded={false} />
                                </div>
                            </div>
                        )}
                        {isOfflineGenerating && !offlineStreamPreview && (
                            <div className="chat-typing-indicator">
                                <span className="chat-typing-dot" />
                                <span className="chat-typing-dot" />
                                <span className="chat-typing-dot" />
                            </div>
                        )}
                    </>
                ) : (
                    <>
                        {hasMoreOlderMessages && (
                            <div className="flex justify-center py-2">
                                <button
                                    type="button"
                                    onClick={() => {
                                        isLoadingMoreRef.current = true;
                                        pendingScrollAnchorRef.current = captureScrollAnchor();
                                        setVisibleCount(prev => Math.min(prev + CHAT_LOAD_MORE_MESSAGE_COUNT, allDisplayMessages.length));
                                        requestAnimationFrame(() => {
                                            isLoadingMoreRef.current = false;
                                        });
                                    }}
                                    className="ui-btn ui-btn-outline ts-12 px-3 py-1"
                                >
                                    Load earlier messages ({allDisplayMessages.length - visibleCount} more)
                                </button>
                            </div>
                        )}
                        {visibleMessages.length === 0 && !streamPreview && (
                            <div className="chat-empty-hint">
                                No messages yet — say hello!
                            </div>
                        )}

                        {visibleMessages.map((msg, idx) => {
                            if (isHiddenChatFlowMessage(msg)) return null;
                            const prevMsg = idx > 0 ? visibleMessages[idx - 1] : null;
                            const showTime = shouldShowTimestamp(msg.createdAt, prevMsg?.createdAt || null);
                            const role = uiRole(msg);
                            const isUser = role === "user";
                            const isSystem = role === "system";
                            const sender = getSenderInfo(msg.senderId, msg.senderName);
                            const isJumpTarget = highlightedJumpMessageId === msg.id;

                            if (isSystem) {
                                if (msg.mediaType === "memory_write_request") {
                                    return (
                                        <Fragment key={msg.id}>
                                            {showTime && <div className="chat-time-divider">{formatChatUiTime(msg.createdAt)}</div>}
                                            <div data-chat-msg-id={msg.id} className={`flex justify-center my-2 px-3${isJumpTarget ? " chat-msg-jump-highlight" : ""}`}>
                                                <MemoryWriteRequestCard
                                                    msg={msg}
                                                    onApprove={handleApproveMemoryRequest}
                                                    onIgnore={handleIgnoreMemoryRequest}
                                                />
                                            </div>
                                        </Fragment>
                                    );
                                }
                                if (msg.mediaType === "system_instruction") {
                                    return (
                                        <Fragment key={msg.id}>
                                            {showTime && <div className="chat-time-divider">{formatChatUiTime(msg.createdAt)}</div>}
                                            <div
                                                data-chat-msg-id={msg.id}
                                                onClick={e => {
                                                    if (batchSelectMode) {
                                                        e.stopPropagation();
                                                        toggleSelectMsg(msg.id);
                                                    } else {
                                                        openContextMenu(msg, e);
                                                    }
                                                }}
                                                className={`chat-system-instruction-msg${batchSelectMode && selectedMsgIds.has(msg.id) ? " selected" : ""}${isJumpTarget ? " chat-msg-jump-highlight" : ""}`}
                                            >
                                                <SystemInstructionCard content={msg.content} />
                                            </div>
                                        </Fragment>
                                    );
                                }
                                return (
                                    <Fragment key={msg.id}>
                                        {showTime && <div className="chat-time-divider">{formatChatUiTime(msg.createdAt)}</div>}
                                        <div
                                            data-chat-msg-id={msg.id}
                                            onClick={e => {
                                                if (batchSelectMode) {
                                                    e.stopPropagation();
                                                    toggleSelectMsg(msg.id);
                                                } else {
                                                    openContextMenu(msg, e);
                                                }
                                            }}
                                            className={`chat-system-msg${isJumpTarget ? " chat-msg-jump-highlight" : ""}`}
                                        >
                                            {msg.content}
                                        </div>
                                    </Fragment>
                                );
                            }

                            const standaloneCard = isStandaloneCard(msg);
                            const bubbleStyle: React.CSSProperties | undefined = standaloneCard
                                ? STANDALONE_CARD_BUBBLE_STYLE
                                : undefined;

                            return (
                                <Fragment key={msg.id}>
                                    {showTime && (
                                        <div className="chat-time-divider">
                                            {formatChatUiTime(msg.createdAt)}
                                        </div>
                                    )}
                                    <div
                                        data-chat-msg-id={msg.id}
                                        className={`chat-msg-row ${isUser ? "chat-msg-row-user" : "chat-msg-row-assistant"}${batchSelectMode ? " chat-msg-selectable" : ""}${isJumpTarget ? " chat-msg-jump-highlight" : ""}`}
                                        onClick={() => {
                                            if (batchSelectMode) toggleSelectMsg(msg.id);
                                        }}
                                    >
                                        {batchSelectMode && (
                                            <div className={`chat-select-checkbox${selectedMsgIds.has(msg.id) ? " checked" : ""}`}>
                                                {selectedMsgIds.has(msg.id) && <Check size={13} strokeWidth={2.5} />}
                                            </div>
                                        )}

                                        {!isUser && (
                                            <div className="chat-msg-avatar-wrap">
                                                {sender.avatar ? (
                                                    <img src={sender.avatar} alt={sender.name} className="chat-msg-avatar" />
                                                ) : (
                                                    <ChatFallbackAvatar label={sender.name} className="chat-msg-avatar" />
                                                )}
                                            </div>
                                        )}

                                        <div className={`chat-msg-content-col ${isUser ? "items-end" : "items-start"}`}>
                                            {isGroup && !isUser && (
                                                <div className="chat-msg-sender-row">
                                                    <span className="chat-msg-sender-name">{sender.name}</span>
                                                    {sender.role && (
                                                        <span className={`chat-group-role-badge role-${sender.role}`}>
                                                            {sender.role === "owner" ? "Owner" : "Admin"}
                                                        </span>
                                                    )}
                                                </div>
                                            )}

                                            {!isUser && msg.reasoningText && (
                                                <details className="chat-reasoning-details mb-1">
                                                    <summary className="chat-reasoning-summary">
                                                        <span className="chat-reasoning-chevron" aria-hidden="true">▸</span>
                                                        <span className="chat-reasoning-summary-text">{reasoningPreviewLine(msg.reasoningText)}</span>
                                                    </summary>
                                                    <div className="chat-reasoning-body">
                                                        {translateReasoningText(msg.reasoningText)}
                                                    </div>
                                                </details>
                                            )}

                                            <div
                                                style={bubbleStyle}
                                                onContextMenu={e => {
                                                    if (batchSelectMode) return;
                                                    e.preventDefault();
                                                    openContextMenu(msg, e);
                                                }}
                                                onClick={e => {
                                                    if (batchSelectMode) return;
                                                    if (standaloneCard || msg.mediaType === "audio" || msg.mediaType === "video_call" || msg.mediaType === "quote") {
                                                        openContextMenu(msg, e);
                                                    }
                                                }}
                                            >
                                                <MessageBubble
                                                    message={msg}
                                                    characterName={sender.name}
                                                    onAcceptRedPacket={handleAcceptRedPacket}
                                                    onDeclineRedPacket={handleDeclineRedPacket}
                                                    onAcceptTransfer={handleAcceptTransfer}
                                                    onDeclineTransfer={handleDeclineTransfer}
                                                    onAcceptPaymentRequest={handleAcceptPaymentRequest}
                                                    onDeclinePaymentRequest={handleDeclinePaymentRequest}
                                                    onRetryGeneratedImage={handleRetryGeneratedImage}
                                                    onOpenMediaDetail={setMediaDetailMsg}
                                                    onJumpToMessage={jumpToMessageInChat}
                                                    onContextMenu={e => openContextMenu(msg, e)}
                                                />
                                            </div>
                                        </div>

                                        {isUser && (
                                            <div className="chat-msg-avatar-wrap">
                                                {sender.avatar ? (
                                                    <img src={sender.avatar} alt={sender.name} className="chat-msg-avatar" />
                                                ) : (
                                                    <ChatFallbackAvatar label={sender.name} className="chat-msg-avatar" />
                                                )}
                                            </div>
                                        )}
                                    </div>
                                </Fragment>
                            );
                        })}

                        {/* Streaming preview bubbles while online generation is in progress */}
                        {streamPreview?.texts && streamPreview.texts.map((t, i) => (
                            <div key={`stream-single-${i}`} className="chat-msg-row chat-msg-row-assistant chat-streaming-preview">
                                <div className="chat-msg-avatar-wrap">
                                    {character?.avatar ? (
                                        <img src={character.avatar} alt={character.name} className="chat-msg-avatar" />
                                    ) : (
                                        <ChatFallbackAvatar label={character?.name || currentSession.name} className="chat-msg-avatar" />
                                    )}
                                </div>
                                <div className="chat-msg-content-col items-start">
                                    <div className="chat-bubble chat-bubble-assistant">
                                        <BilingualTextBlock text={t} mode="markdown" defaultExpanded={false} />
                                    </div>
                                </div>
                            </div>
                        ))}

                        {streamPreview?.parts && streamPreview.parts.map((part, pIdx) => {
                            const memberSender = getSenderInfo(part.characterId, part.characterName);
                            return part.texts.map((t, tIdx) => (
                                <div key={`stream-grp-${pIdx}-${tIdx}`} className="chat-msg-row chat-msg-row-assistant chat-streaming-preview">
                                    <div className="chat-msg-avatar-wrap">
                                        {memberSender.avatar ? (
                                            <img src={memberSender.avatar} alt={memberSender.name} className="chat-msg-avatar" />
                                        ) : (
                                            <ChatFallbackAvatar label={memberSender.name} className="chat-msg-avatar" />
                                        )}
                                    </div>
                                    <div className="chat-msg-content-col items-start">
                                        {isGroup && tIdx === 0 && (
                                            <div className="chat-msg-sender-row">
                                                <span className="chat-msg-sender-name">{memberSender.name}</span>
                                            </div>
                                        )}
                                        <div className="chat-bubble chat-bubble-assistant">
                                            <BilingualTextBlock text={t} mode="markdown" defaultExpanded={false} />
                                        </div>
                                    </div>
                                </div>
                            ));
                        })}

                        {isGenerating && !streamPreview && (
                            <div className="chat-typing-indicator">
                                <span className="chat-typing-dot" />
                                <span className="chat-typing-dot" />
                                <span className="chat-typing-dot" />
                            </div>
                        )}
                    </>
                )}
                <div ref={listEndRef} />
            </div>

            {/* Batch delete bottom bar */}
            {batchSelectMode && (
                <div className="chat-batch-bar">
                    <span className="ts-13 text-[var(--c-text)]">
                        {selectedMsgIds.size} selected
                    </span>
                    <button
                        onClick={handleBatchDelete}
                        disabled={selectedMsgIds.size === 0}
                        className="ui-btn ui-btn-danger ts-13 px-4 py-1.5"
                    >
                        Delete ({selectedMsgIds.size})
                    </button>
                </div>
            )}

            {/* Embedded custom app panel from Plus menu */}
            {!batchSelectMode && activeCustomChatPlus && activeCustomChatPlus.presentation === "panel" && (
                <div
                    className="chat-custom-plus-panel"
                    style={customPanelHeight ? { height: customPanelHeight, maxHeight: customPanelHeight } : undefined}
                >
                    <div className="chat-custom-plus-panel-head">
                        <span className="chat-custom-plus-panel-title">
                            {activeCustomChatPlus.action.label || activeCustomChatPlus.app.title}
                        </span>
                        <button
                            type="button"
                            onClick={() => setActiveCustomChatPlus(null)}
                            className="ui-bare-btn text-[var(--c-icon)] p-1"
                            aria-label="Close panel"
                        >
                            <X size={16} />
                        </button>
                    </div>
                    <div className="chat-custom-plus-panel-body">
                        <CustomAppForegroundBoundary app={activeCustomChatPlus.app}>
                            <CustomAppRunner app={activeCustomChatPlus.app} launchContext={activeCustomChatPlus.launchContext} />
                        </CustomAppForegroundBoundary>
                    </div>
                </div>
            )}

            {/* Bottom input bar */}
            {!batchSelectMode && (
                offlineMode ? (
                    <OfflineTextInputBar
                        ref={offlineTextInputRef}
                        isOfflineGenerating={isOfflineGenerating}
                        isSpectator={isSpectator}
                        showEmojiPanel={showEmojiPanel}
                        enterToSendEnabled={enterToSendEnabled}
                        onToggleOfflineMode={() => applyOfflineMode(false)}
                        onCloseEmojiPanel={() => setShowEmojiPanel(false)}
                        onToggleEmojiPanel={toggleEmojiPanel}
                        onSendText={handleSendOfflineText}
                        onStopGeneration={handleStopOfflineGeneration}
                    />
                ) : (
                    <ChatTextInputBar
                        ref={chatTextInputRef}
                        characterName={character?.name || currentSession.name}
                        characterId={character?.id || currentSession.contactId || ""}
                        stickerCharacterIds={stickerCharacterIds}
                        isGroup={isGroup}
                        isSpectator={isSpectator}
                        muteUntilMs={selfMuteUntilMs}
                        isGenerating={isGenerating}
                        theaterMode={theaterMode}
                        enterToSendEnabled={enterToSendEnabled}
                        quotingMessage={quotingMessage}
                        showEmojiPanel={showEmojiPanel}
                        showStickerPanel={showStickerPanel}
                        showPlusMenu={showPlusMenu}
                        customPlusActions={customPlusActions}
                        onClearQuote={() => setQuotingMessage(null)}
                        onToggleOfflineMode={() => applyOfflineMode(true)}
                        onClosePanels={closeAllPanels}
                        onToggleEmojiPanel={toggleEmojiPanel}
                        onToggleStickerPanel={toggleStickerPanel}
                        onTogglePlusMenu={togglePlusMenu}
                        onToggleTheaterMode={() => applyTheaterMode(!theaterMode)}
                        onCloseTheaterMode={() => applyTheaterMode(false)}
                        onOpenRichModal={modal => {
                            if (modal === "transfer_target") {
                                const members = (currentSession.memberIds || [])
                                    .map(id => allCharactersMap.get(id))
                                    .filter((c): c is Character => Boolean(c));
                                setTransferTarget(null);
                                setRichModal(members.length > 0 ? "transfer_target" : "transfer");
                            } else {
                                setRichModal(modal);
                            }
                            setShowPlusMenu(false);
                        }}
                        onOpenCustomPlusAction={handleOpenCustomPlusAction}
                        onStartVideoCall={() => {
                            setShowPlusMenu(false);
                            setCallInitiator("user");
                            setCallInitiatorName("");
                            setShowVideoCall(true);
                        }}
                        onStartVoiceCall={() => {
                            setShowPlusMenu(false);
                            setCallInitiator("user");
                            setCallInitiatorName("");
                            setShowVoiceCall(true);
                        }}
                        onSendText={handleSendText}
                        onStopGeneration={handleStopGeneration}
                        onTriggerAIResponse={handleTriggerAIResponse}
                        onSendSticker={handleSendSticker}
                    />
                )
            )}

            {/* Modal custom app from Plus menu */}
            {activeCustomChatPlus && activeCustomChatPlus.presentation === "modal" && (
                <div className="modal-backdrop" onClick={() => setActiveCustomChatPlus(null)}>
                    <div
                        className="modal-card chat-custom-plus-modal-card"
                        onClick={e => e.stopPropagation()}
                    >
                        <div className="modal-header">
                            <span className="modal-title">{activeCustomChatPlus.action.label || activeCustomChatPlus.app.title}</span>
                            <button
                                type="button"
                                onClick={() => setActiveCustomChatPlus(null)}
                                className="ui-bare-btn text-[var(--c-icon)] p-1"
                                aria-label="Close modal"
                            >
                                <X size={18} />
                            </button>
                        </div>
                        <div className="chat-custom-plus-modal-body">
                            <CustomAppForegroundBoundary app={activeCustomChatPlus.app}>
                                <CustomAppRunner app={activeCustomChatPlus.app} launchContext={activeCustomChatPlus.launchContext} />
                            </CustomAppForegroundBoundary>
                        </div>
                    </div>
                </div>
            )}

            {/* Fullscreen custom app from Plus menu */}
            {activeCustomChatPlus && activeCustomChatPlus.presentation === "fullscreen" && (
                <div className="chat-custom-plus-fullscreen" role="dialog" aria-modal="true" aria-label={activeCustomChatPlus.action.label || activeCustomChatPlus.app.title}>
                    <div className="chat-custom-plus-fullscreen-head">
                        <span className="chat-custom-plus-fullscreen-title">
                            {activeCustomChatPlus.action.label || activeCustomChatPlus.app.title}
                        </span>
                        <button
                            type="button"
                            onClick={() => setActiveCustomChatPlus(null)}
                            className="chat-header-btn"
                            aria-label="Close app"
                        >
                            <X size={20} />
                        </button>
                    </div>
                    <div className="chat-custom-plus-fullscreen-body">
                        <CustomAppForegroundBoundary app={activeCustomChatPlus.app}>
                            <CustomAppRunner app={activeCustomChatPlus.app} launchContext={activeCustomChatPlus.launchContext} />
                        </CustomAppForegroundBoundary>
                    </div>
                </div>
            )}

            {/* Message Context Menu */}
            {activeMsg && contextMenuAnchor && (
                <div
                    className="chat-context-menu-backdrop"
                    onClick={() => {
                        setActiveMsg(null);
                        setContextMenuAnchor(null);
                    }}
                >
                    <div
                        className="chat-context-menu"
                        style={{
                            left: Math.min(Math.max(12, contextMenuAnchor.x - 85), window.innerWidth - 182),
                            top: Math.min(Math.max(12, contextMenuAnchor.y - 12), window.innerHeight - 280),
                        }}
                        onClick={e => e.stopPropagation()}
                    >
                        {activeMsg.content && (
                            <button
                                onClick={() => {
                                    copyTextToClipboard(activeMsg.content);
                                    setActiveMsg(null);
                                    setContextMenuAnchor(null);
                                    showChatToast("Copied");
                                }}
                                className="chat-context-menu-item"
                            >
                                Copy
                            </button>
                        )}
                        <button
                            onClick={() => {
                                setQuotingMessage(activeMsg);
                                setActiveMsg(null);
                                setContextMenuAnchor(null);
                            }}
                            className="chat-context-menu-item"
                        >
                            Quote
                        </button>
                        {!isTransientMessage(activeMsg) && (
                            <button
                                onClick={() => handleStartEdit(activeMsg)}
                                className="chat-context-menu-item"
                            >
                                Edit
                            </button>
                        )}
                        {activeMsg.role === "assistant" && !isTransientMessage(activeMsg) && !isGenerating && (
                            <button
                                onClick={() => void handleRegenerateMessage(activeMsg)}
                                className="chat-context-menu-item"
                            >
                                Regenerate
                            </button>
                        )}
                        {!isTransientMessage(activeMsg) && (
                            <button
                                onClick={() => handleRetractMessage(activeMsg)}
                                className="chat-context-menu-item"
                            >
                                Retract
                            </button>
                        )}
                        <button
                            onClick={() => {
                                setBatchSelectMode(true);
                                setSelectedMsgIds(new Set([activeMsg.id]));
                                setActiveMsg(null);
                                setContextMenuAnchor(null);
                            }}
                            className="chat-context-menu-item"
                        >
                            Select More
                        </button>
                        <button
                            onClick={() => handleDeleteFromMessage(activeMsg)}
                            className="chat-context-menu-item danger"
                        >
                            Delete From Here
                        </button>
                        <button
                            onClick={() => handleDeleteMessage(activeMsg)}
                            className="chat-context-menu-item danger"
                        >
                            Delete
                        </button>
                    </div>
                </div>
            )}

            {/* Edit Message Modal */}
            {editingMsg && (
                <div className="modal-backdrop" onClick={() => setEditingMsg(null)}>
                    <div className="modal-card" onClick={e => e.stopPropagation()}>
                        <div className="modal-header">
                            <span className="modal-title">Edit Message</span>
                            <button onClick={() => setEditingMsg(null)} className="ui-bare-btn text-[var(--c-icon)] p-1">✕</button>
                        </div>
                        <textarea
                            rows={4}
                            value={editContent}
                            onChange={e => setEditContent(e.target.value)}
                            className="ui-input mb-3"
                        />
                        <div className="flex justify-end gap-2">
                            <button onClick={() => setEditingMsg(null)} className="ui-btn ui-btn-outline">Cancel</button>
                            <button onClick={handleSaveEdit} className="ui-btn ui-btn-primary">Save</button>
                        </div>
                    </div>
                </div>
            )}

            {/* Edit Offline Turn Modal */}
            {editingOfflineTarget && (
                <div className="modal-backdrop" onClick={() => setEditingOfflineTarget(null)}>
                    <div className="modal-card" onClick={e => e.stopPropagation()}>
                        <div className="modal-header">
                            <span className="modal-title">Edit Offline Scene</span>
                            <button onClick={() => setEditingOfflineTarget(null)} className="ui-bare-btn text-[var(--c-icon)] p-1">✕</button>
                        </div>
                        <textarea
                            rows={6}
                            value={editingOfflineContent}
                            onChange={e => setEditingOfflineContent(e.target.value)}
                            className="ui-input mb-3"
                        />
                        <div className="flex justify-end gap-2">
                            <button onClick={() => setEditingOfflineTarget(null)} className="ui-btn ui-btn-outline">Cancel</button>
                            <button onClick={handleSaveOfflineEdit} className="ui-btn ui-btn-primary">Save</button>
                        </div>
                    </div>
                </div>
            )}

            {/* Rich Input Modals */}
            {richModal === "photo" && (
                <PhotoInputModal
                    onSend={handleSendPhoto}
                    onClose={() => setRichModal(null)}
                />
            )}
            {richModal === "text_photo" && (
                <TextPhotoModal
                    onSend={handleSendTextPhoto}
                    onClose={() => setRichModal(null)}
                />
            )}
            {richModal === "system_instruction" && (
                <SystemInstructionModal
                    onSend={handleSendSystemInstruction}
                    onClose={() => setRichModal(null)}
                />
            )}
            {richModal === "voice_msg" && (
                <VoiceRecordModal
                    onSend={handleSendVoiceMsg}
                    onClose={() => setRichModal(null)}
                />
            )}
            {richModal === "red_packet" && (
                <RedPacketModal
                    mode="red_packet"
                    onSend={(amount, text) => handleSendRedPacket(amount, text)}
                    onClose={() => setRichModal(null)}
                />
            )}
            {richModal === "transfer_target" && (
                <TransferTargetModal
                    members={(currentSession.memberIds || [])
                        .map(id => allCharactersMap.get(id))
                        .filter((c): c is Character => Boolean(c))}
                    onSelect={member => {
                        setTransferTarget(member);
                        setRichModal("transfer");
                    }}
                    onClose={() => {
                        setTransferTarget(null);
                        setRichModal(null);
                    }}
                />
            )}
            {richModal === "transfer" && (
                <RedPacketModal
                    mode="transfer"
                    recipientName={transferTarget?.name}
                    onSend={(amount, text) => handleSendTransfer(amount, text, transferTarget)}
                    onClose={() => {
                        setTransferTarget(null);
                        setRichModal(null);
                    }}
                />
            )}
            {richModal === "gift" && (
                <GiftPickerModal
                    recipientName={character?.name || currentSession.name}
                    onSend={handleSendGift}
                    onClose={() => setRichModal(null)}
                />
            )}
            {richModal === "location" && (
                <LocationInputModal
                    onSend={handleSendLocation}
                    onClose={() => setRichModal(null)}
                />
            )}

            {/* Media Detail Modal (Red Packet / Transfer) */}
            {mediaDetailMsg && (
                <MediaDetailModal
                    message={mediaDetailMsg}
                    characterName={character?.name || currentSession.name}
                    onClose={() => setMediaDetailMsg(null)}
                    onAcceptRedPacket={handleAcceptRedPacket}
                    onDeclineRedPacket={handleDeclineRedPacket}
                    onAcceptTransfer={handleAcceptTransfer}
                    onDeclineTransfer={handleDeclineTransfer}
                    onAcceptPaymentRequest={handleAcceptPaymentRequest}
                    onDeclinePaymentRequest={handleDeclinePaymentRequest}
                />
            )}

            {/* Auto Image Generation Failure Dialog */}
            <GeneratedImageErrorDialog
                error={imageGenerationFailure}
                onClose={() => setImageGenerationFailure(null)}
            />

            {/* Voice Call Screen */}
            {showVoiceCall && (
                isGroup ? (
                    <GroupCallScreen
                        session={currentSession}
                        members={(currentSession.memberIds || []).map(id => allCharactersMap.get(id)).filter((c): c is Character => Boolean(c))}
                        mode="voice"
                        onClose={() => { setShowVoiceCall(false); setCallMinimized(false); }}
                        onAppendCallLog={appendCallLogMessage}
                    />
                ) : (
                    <VoiceCallScreen
                        session={currentSession}
                        character={character}
                        initiator={callInitiator}
                        onClose={() => { setShowVoiceCall(false); setCallMinimized(false); }}
                        onAppendCallLog={appendCallLogMessage}
                    />
                )
            )}

            {/* Video Call Screen */}
            {showVideoCall && (
                isGroup ? (
                    <GroupCallScreen
                        session={currentSession}
                        members={(currentSession.memberIds || []).map(id => allCharactersMap.get(id)).filter((c): c is Character => Boolean(c))}
                        mode="video"
                        onClose={() => { setShowVideoCall(false); setCallMinimized(false); }}
                        onAppendCallLog={appendCallLogMessage}
                    />
                ) : (
                    <VideoCallScreen
                        session={currentSession}
                        character={character}
                        initiator={callInitiator}
                        onClose={() => { setShowVideoCall(false); setCallMinimized(false); }}
                        onAppendCallLog={appendCallLogMessage}
                    />
                )
            )}

            {/* Chat Settings Panel */}
            {showSettings && (
                <ChatSettingsPanel
                    session={currentSession}
                    onClose={() => setShowSettings(false)}
                    onSessionUpdated={updated => {
                        setCurrentSession(updated);
                        if (updated.customCSS !== undefined) setLiveCSS(updated.customCSS || "");
                        notifySessionsChanged();
                    }}
                    onClearMessages={handleClearAll}
                    onSessionDeleted={() => {
                        setShowSettings(false);
                        notifySessionsChanged();
                        onDeleted?.();
                    }}
                    onJumpToMessage={jumpToMessageInChat}
                />
            )}

            {/* Confirm Delete Dialogs */}
            <ConfirmDialog
                open={confirmDeleteMode === "batch"}
                title="Delete Selected Messages"
                message={`Are you sure you want to delete ${selectedMsgIds.size} selected message(s)?`}
                confirmText="Delete"
                danger
                onConfirm={executeBatchDelete}
                onCancel={() => setConfirmDeleteMode("none")}
            />
            <ConfirmDialog
                open={confirmDeleteMode === "clear"}
                title="Clear Chat History"
                message="Are you sure you want to delete all messages in this conversation? This cannot be undone."
                confirmText="Clear All"
                danger
                onConfirm={executeClearAll}
                onCancel={() => setConfirmDeleteMode("none")}
            />
            <ConfirmDialog
                open={Boolean(cloudDeletePending)}
                title="Delete WeChat Cloud Messages"
                message={`Delete ${cloudDeletePending?.count || 0} synced message(s) from WeChat Cloud?`}
                confirmText="Delete"
                danger
                onConfirm={() => {
                    if (!cloudDeletePending) return;
                    if (confirmDeleteMode === "batch") {
                        void executeCloudDeleteAndLocal(executeBatchDelete);
                    } else if (confirmDeleteMode === "clear") {
                        void executeCloudDeleteAndLocal(executeClearAll);
                    } else if (activeMsg) {
                        const target = activeMsg;
                        void executeCloudDeleteAndLocal(() => executeDeleteSingleMessage(target));
                    } else {
                        setCloudDeletePending(null);
                    }
                }}
                onCancel={() => setCloudDeletePending(null)}
            />
        </div>
    );
}
