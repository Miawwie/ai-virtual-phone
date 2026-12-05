"use client";

import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ChevronDown,
  ChevronLeft,
  Clock,
  Copy,
  FileText,
  Folder,
  Gamepad2,
  Heart,
  ImageIcon,
  Library,
  MessageCircle,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Upload,
  Wand2,
  X,
} from "lucide-react";

import { GAME_CREATOR_GUIDE_MD, GAME_EMPTY_PICKER_HTML } from "@/lib/game-creator-guide";
import {
  deleteGameComment,
  deleteGameTemplate,
  fetchGameComments,
  fetchGameHallTemplate,
  fetchGameHallTemplates,
  fetchInstalledGameHallTemplates,
  postGameComment,
  publishGameTemplate,
  setGameFavorite,
  toggleGameLike,
  updateGameTemplate,
  uploadGameHallAsset,
} from "@/lib/game-hall-client";
import { useAccount } from "@/lib/account-context";
import { OnlineRoomConnection, onlineCloudApi } from "@/lib/online-room-client";
import { submitContentReport } from "@/lib/moderation-client";
import { buildGameRolePackage, callGameLLM } from "@/lib/game-engine";
import { downloadFile } from "@/lib/download-utils";
import {
  createDefaultGameDraft,
  deleteGameProjectionEvent,
  deleteInstalledGame,
  getGameCatalog,
  installGameTemplate,
  upsertLocalTestGame,
  loadGameDrafts,
  loadGameSave,
  loadGameState,
  markGamePlayed,
  parseGameRoleSlots,
  recordGameProjectionEvent,
  saveGameCollectionFolders,
  saveGameHallProfile,
  saveGameDrafts,
  saveLikedGameIds,
  saveGameRoleAssignments,
  saveGameSave,
  saveGameState,
} from "@/lib/game-storage";
import type {
  GameCollectionFolder,
  GameComment,
  GameHallDraft,
  GameInstalledItem,
  GameProjectionEntry,
  GameRoleAssignment,
  GameRolePackageMode,
  GameRoleSlot,
  GameState,
  GameTemplate,
  GameTemplateDraft,
} from "@/lib/game-types";
import { loadCharacters } from "@/lib/character-storage";
import type { Character } from "@/lib/character-types";
import type { LLMMessage } from "@/lib/llm-prompt-assembler";
import { resolveUserIdentity } from "@/lib/settings-storage";
import { incrementEventCounter } from "@/lib/memory-storage";
import { maybeRunSummarization } from "@/lib/memory-summarizer";
import { getPwaHostedSafeArea, PWA_DISPLAY_MODE_CHANGED_EVENT } from "@/lib/pwa-display-mode";
import { IFRAME_ERROR_CAPTURE_SCRIPT } from "@/lib/qa-iframe-error-bridge";

type GameMainView = "hall" | "library" | "studio";
type GameStudioMode = "published" | "drafts";
type GameNotice = { id: number; tone: "success" | "error" | "info"; text: string };
type RuntimeStage = "permission" | "picker" | "game";
type RuntimeTitleBarMaterial = "clear" | "solid" | "glass";
type RuntimeTitleBarConfig = {
  material: RuntimeTitleBarMaterial;
  background: string;
  color: string;
  borderColor: string;
  buttonBackground: string;
  buttonColor: string;
  buttonBorderColor: string;
  buttonRadius: string;
  buttonShadow: string;
  iconOpacity: number;
};
type GameLibraryCollection = {
  id: string;
  name: string;
  description: string;
  colorA: string;
  colorB: string;
  count: number;
  updatedAt?: string;
  games: GameInstalledItem[];
};
type GameCommentNode = GameComment & { replies: GameCommentNode[] };
type GameCommentDisplayItem = {
  comment: GameComment;
  replyTargetName?: string;
  visualDepth: 0 | 1;
};
type CommentDeleteTarget = { template: GameTemplate; comment: GameComment };

const GAME_PREVIEW_LOCAL_ID_PREFIX = "preview_game_";
const GAME_HALL_COMMENTS_ENABLED = false;
const GAME_DECORATIVE_CODE = "✦";
const GAME_ALLOWED_TAGS = ["Rekomendasi", "Kasual", "Cerita", "Teka-teki", "Interaktif", "Manajemen"];
const GAME_CATEGORY_FILTERS = GAME_ALLOWED_TAGS;
const GAME_COLLECTION_COLORS = [
  ["#a78bfa", "#fb7185"],
  ["#60a5fa", "#c084fc"],
  ["#f9a8d4", "#f97316"],
  ["#34d399", "#60a5fa"],
  ["#facc15", "#fb7185"],
];
const DEFAULT_GAME_COLLECTION_ID = "roles";
const DEFAULT_RUNTIME_TITLE_BAR: RuntimeTitleBarConfig = {
  material: "clear",
  background: "transparent",
  color: "rgba(36, 25, 47, 0.72)",
  borderColor: "transparent",
  buttonBackground: "rgba(255, 255, 255, 0.72)",
  buttonColor: "rgba(36, 25, 47, 0.72)",
  buttonBorderColor: "rgba(24, 17, 31, 0.08)",
  buttonRadius: "999px",
  buttonShadow: "0 8px 22px rgba(25, 18, 32, 0.12)",
  iconOpacity: 1,
};

const GAME_MAIN_TABS: Array<{ id: GameMainView; label: string; icon: typeof Gamepad2 }> = [
  { id: "hall", label: "Pusat Game", icon: Gamepad2 },
  { id: "studio", label: "Studio Kreasi", icon: Wand2 },
  { id: "library", label: "Saya", icon: Library },
];

function isSafeRuntimeCssValue(value: unknown, maxLength = 140): value is string {
  if (typeof value !== "string") return false;
  const text = value.trim();
  if (!text || text.length > maxLength) return false;
  if (/[<>{};]/.test(text)) return false;
  if (/url\s*\(/i.test(text)) return false;
  return true;
}

function normalizeRuntimeRadius(value: unknown, fallback: string): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return `${Math.max(0, Math.min(999, Math.round(value)))}px`;
  }
  if (!isSafeRuntimeCssValue(value, 24)) return fallback;
  if (/^\d{1,3}(\.\d{1,2})?(px|%)$/.test(value.trim()) || value.trim() === "999px") return value.trim();
  return fallback;
}

function normalizeRuntimeOpacity(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

function normalizeRuntimeTitleBarConfig(value: unknown): RuntimeTitleBarConfig {
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const material: RuntimeTitleBarMaterial =
    record.material === "glass" ? "glass" :
    record.material === "solid" ? "solid" :
    "clear";
  return {
    material,
    background: isSafeRuntimeCssValue(record.background) ? record.background.trim() : DEFAULT_RUNTIME_TITLE_BAR.background,
    color: isSafeRuntimeCssValue(record.color) ? record.color.trim() : DEFAULT_RUNTIME_TITLE_BAR.color,
    borderColor: isSafeRuntimeCssValue(record.borderColor) ? record.borderColor.trim() : DEFAULT_RUNTIME_TITLE_BAR.borderColor,
    buttonBackground: isSafeRuntimeCssValue(record.buttonBackground) ? record.buttonBackground.trim() : DEFAULT_RUNTIME_TITLE_BAR.buttonBackground,
    buttonColor: isSafeRuntimeCssValue(record.buttonColor) ? record.buttonColor.trim() : DEFAULT_RUNTIME_TITLE_BAR.buttonColor,
    buttonBorderColor: isSafeRuntimeCssValue(record.buttonBorderColor) ? record.buttonBorderColor.trim() : DEFAULT_RUNTIME_TITLE_BAR.buttonBorderColor,
    buttonRadius: normalizeRuntimeRadius(record.buttonRadius, DEFAULT_RUNTIME_TITLE_BAR.buttonRadius),
    buttonShadow: isSafeRuntimeCssValue(record.buttonShadow) ? record.buttonShadow.trim() : DEFAULT_RUNTIME_TITLE_BAR.buttonShadow,
    iconOpacity: normalizeRuntimeOpacity(record.iconOpacity, DEFAULT_RUNTIME_TITLE_BAR.iconOpacity),
  };
}

function formatGameDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatGameRelativeTime(value: string, now: number | null): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  if (now === null) return formatGameDate(value);
  const diffMinutes = Math.max(1, Math.round((now - date.getTime()) / 60000));
  if (diffMinutes < 60) return `${diffMinutes} menit lalu`;
  if (diffMinutes < 1440) return `${Math.round(diffMinutes / 60)} jam lalu`;
  if (diffMinutes < 43200) return `${Math.round(diffMinutes / 1440)} hari lalu`;
  const sameYear = new Date(now).getFullYear() === date.getFullYear();
  return date.toLocaleDateString("zh-CN", sameYear
    ? { month: "2-digit", day: "2-digit" }
    : { year: "numeric", month: "2-digit", day: "2-digit" });
}

function sanitizeHtml(value: string): string {
  return value.replace(/\u0000/g, "").trim();
}

function isInlineImage(value: string): boolean {
  return /^data:image\/(?:png|jpe?g|webp);base64,/i.test(value.trim());
}

function initials(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed.slice(0, 2).toUpperCase() : "Pemain";
}

function displayGameAuthorName(value: string): string {
  const trimmed = value.replace(/^@+/, "").trim();
  if (!trimmed || trimmed === "本机玩家" || trimmed === "匿名作者" || trimmed === "匿名玩家") {
    return "Anonim";
  }
  return trimmed;
}

function buildGameCommentTree(comments: GameComment[]): GameCommentNode[] {
  const nodes = new Map<string, GameCommentNode>();
  for (const comment of comments) {
    nodes.set(comment.id, { ...comment, replies: [] });
  }

  const roots: GameCommentNode[] = [];
  for (const comment of comments) {
    const node = nodes.get(comment.id);
    if (!node) continue;
    const parent = comment.parentId ? nodes.get(comment.parentId) : null;
    if (parent) {
      parent.replies.push(node);
    } else {
      roots.push(node);
    }
  }

  const sortTree = (items: GameCommentNode[]) => {
    items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    items.forEach(item => sortTree(item.replies));
  };
  sortTree(roots);
  return roots;
}

function flattenGameCommentTree(comments: GameComment[]): GameCommentDisplayItem[] {
  const commentById = new Map(comments.map(comment => [comment.id, comment]));
  const result: GameCommentDisplayItem[] = [];
  const collectDescendants = (node: GameCommentNode): GameCommentNode[] => {
    const descendants: GameCommentNode[] = [];
    const visit = (item: GameCommentNode) => {
      item.replies.forEach(reply => {
        descendants.push(reply);
        visit(reply);
      });
    };
    visit(node);
    return descendants.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  };

  buildGameCommentTree(comments).forEach(comment => {
    result.push({ comment, visualDepth: 0 });
    collectDescendants(comment).forEach(reply => {
      const parent = reply.parentId ? commentById.get(reply.parentId) : undefined;
      result.push({
        comment: reply,
        replyTargetName: parent?.authorName,
        visualDepth: 1,
      });
    });
  });
  return result;
}

function gameSearchText(template: GameTemplate): string {
  return [
    template.title,
    template.playNote,
    template.synopsis,
    displayGameAuthorName(template.authorName),
    template.tags.join(" "),
  ].join(" ").toLowerCase();
}

function gameDisplayDescription(template: GameTemplate): string {
  return template.playNote || template.synopsis;
}

function gameDisplayTags(template: GameTemplate): string[] {
  const allowed = parseAllowedGameTags(template.tags.join(" "));
  return allowed.length > 0 ? allowed : ["Interaktif"];
}

function gameMatchesCategory(template: GameTemplate, category: string): boolean {
  if (category === "Rekomendasi") return true;
  return gameDisplayTags(template).includes(category);
}

function parseAllowedGameTags(value: string): string[] {
  const requested = new Set(value.split(/[,\s，、#]+/).map(tag => tag.trim()).filter(Boolean));
  return GAME_ALLOWED_TAGS.filter(tag => requested.has(tag));
}

function installedGameActivityTime(item: GameInstalledItem): string {
  return item.lastPlayedAt || item.installedAt;
}

function latestInstalledGameTime(items: GameInstalledItem[]): string | undefined {
  return items
    .map(installedGameActivityTime)
    .filter(Boolean)
    .sort((a, b) => b.localeCompare(a))[0];
}

async function compressImageFile(file: File, options: { width: number; height: number; quality: number; fit?: "cover" | "contain" }): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("Harap pilih file gambar.");
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = options.width;
  canvas.height = options.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Browser saat ini tidak dapat memproses gambar.");
  if (options.fit === "contain") {
    const scale = Math.min(options.width / bitmap.width, options.height / bitmap.height);
    const dw = bitmap.width * scale;
    const dh = bitmap.height * scale;
    const dx = (options.width - dw) / 2;
    const dy = (options.height - dh) / 2;
    ctx.clearRect(0, 0, options.width, options.height);
    ctx.drawImage(bitmap, 0, 0, bitmap.width, bitmap.height, dx, dy, dw, dh);
    bitmap.close();
    return canvas.toDataURL("image/webp", options.quality);
  }
  const sourceRatio = bitmap.width / bitmap.height;
  const targetRatio = options.width / options.height;
  let sx = 0;
  let sy = 0;
  let sw = bitmap.width;
  let sh = bitmap.height;
  if (sourceRatio > targetRatio) {
    sw = bitmap.height * targetRatio;
    sx = (bitmap.width - sw) / 2;
  } else {
    sh = bitmap.width / targetRatio;
    sy = (bitmap.height - sh) / 2;
  }
  ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, options.width, options.height);
  bitmap.close();
  return canvas.toDataURL("image/webp", options.quality);
}

async function blobFromDataUrl(dataUrl: string): Promise<Blob> {
  const response = await fetch(dataUrl);
  return await response.blob();
}

function mergeTemplate(games: GameTemplate[], template: GameTemplate): GameTemplate[] {
  return [template, ...games.filter(item => item.id !== template.id)]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function isFullGameTemplate(template: GameTemplate): boolean {
  return Boolean(template.pickerHtml && template.gameHtml);
}

function createGameFrameSrcDoc(html: string, frameId: string): string {
  const body = html.trim();
  const base = /<html[\s>]/i.test(body)
    ? body
    : `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
</head>
<body>
${body}
</body>
</html>`;

  const safeAreaStyle = `<style id="ai-phone-game-safe-area">
:root {
  --ai-phone-game-safe-top: 88px;
  --ai-phone-game-safe-bottom: 24px;
  --ai-phone-game-safe-left: 16px;
  --ai-phone-game-safe-right: 16px;
  --ai-phone-game-back-size: 44px;
}
</style>`;
  const bridge = `${safeAreaStyle}<script>
(function(){
  var frameId = ${JSON.stringify(frameId)};
  var pending = {};
  var seq = 0;
  function request(action, payload){
    var requestId = frameId + '_' + (++seq);
    parent.postMessage({ source:'ai-phone-game-frame', type:'request', id:frameId, requestId:requestId, action:action, payload:payload || {} }, '*');
    return new Promise(function(resolve, reject){
      pending[requestId] = { resolve: resolve, reject: reject };
      setTimeout(function(){
        if (!pending[requestId]) return;
        delete pending[requestId];
        reject(new Error('AiPhoneGame request timeout: ' + action));
      }, 45000);
    });
  }
  var eventHandlers = {};
  window.addEventListener('message', function(event){
    var data = event.data || {};
    if (data.source !== 'ai-phone-game-host' || data.id !== frameId) return;
    if (data.type === 'layout.safe-area' && data.safeArea) {
      var safeArea = data.safeArea;
      var root = document.documentElement;
      root.style.setProperty('--ai-phone-game-safe-top', String(safeArea.top || '0px'));
      root.style.setProperty('--ai-phone-game-safe-right', String(safeArea.right || '0px'));
      root.style.setProperty('--ai-phone-game-safe-bottom', String(safeArea.bottom || '0px'));
      root.style.setProperty('--ai-phone-game-safe-left', String(safeArea.left || '0px'));
      root.style.setProperty('--ai-phone-game-bar-top', String(safeArea.barTop || '0px'));
      root.style.setProperty('--ai-phone-game-bar-height', String(safeArea.barHeight || '0px'));
      root.style.setProperty('--ai-phone-game-bar-clear-left', String(safeArea.barClearLeft || '0px'));
      root.style.setProperty('--ai-phone-game-bar-clear-right', String(safeArea.barClearRight || '0px'));
      window.dispatchEvent(new CustomEvent('aiphone:safe-area-change', { detail: safeArea }));
      return;
    }
    if (data.type === 'event' && data.event) {
      var handlers = (eventHandlers[data.event] || []).concat(eventHandlers['*'] || []);
      handlers.forEach(function(handler){
        Promise.resolve().then(function(){ return handler(data.payload, data.event); })
          .catch(function(err){ setTimeout(function(){ throw err; }, 0); });
      });
      return;
    }
    if (!data.requestId) return;
    var item = pending[data.requestId];
    if (!item) return;
    delete pending[data.requestId];
    if (data.ok) item.resolve(data.result);
    else item.reject(new Error(data.error || 'AiPhoneGame request failed'));
  });
  var api = {
    on: function(eventName, handler){
      var key = String(eventName || '').trim();
      if (!key || typeof handler !== 'function') throw new Error('AiPhoneGame.on 需要事件名和回调函数');
      (eventHandlers[key] = eventHandlers[key] || []).push(handler);
      return function(){
        eventHandlers[key] = (eventHandlers[key] || []).filter(function(item){ return item !== handler; });
      };
    },
    off: function(eventName, handler){
      var key = String(eventName || '').trim();
      eventHandlers[key] = (eventHandlers[key] || []).filter(function(item){ return item !== handler; });
    },
    room: {
      create: function(payload){ return request('room.create', payload || {}); },
      join: function(payload){ return request('room.join', payload || {}); },
      current: function(){ return request('room.current'); },
      send: function(payload){ return request('room.send', { payload: payload }); },
      setState: function(state){ return request('room.setState', { state: state }); },
      getState: function(){ return request('room.getState'); },
      players: function(){ return request('room.players'); },
      kick: function(userId){ return request('room.kick', { userId: userId }); },
      close: function(){ return request('room.close'); },
      leave: function(){ return request('room.leave'); },
      report: function(reason){ return request('room.report', { reason: reason }); }
    },
    cloud: {
      put: function(payload){ return request('cloud.put', payload || {}); },
      get: function(payload){ return request('cloud.get', typeof payload === 'string' ? { id: payload } : (payload || {})); },
      list: function(payload){ return request('cloud.list', payload || {}); },
      update: function(payload){ return request('cloud.update', payload || {}); },
      delete: function(payload){ return request('cloud.delete', typeof payload === 'string' ? { id: payload } : (payload || {})); },
      takeRandom: function(payload){ return request('cloud.takeRandom', payload || {}); },
      report: function(payload){ return request('cloud.report', payload || {}); }
    },
    listAvailableCharacters: function(){ return request('listAvailableCharacters'); },
    getRoleSlots: function(){ return request('getRoleSlots'); },
    submitRoleAssignments: function(assignments){ return request('submitRoleAssignments', assignments || {}); },
    cancelRoleSelection: function(){ return request('cancelRoleSelection'); },
    getRoleLightPackage: function(target){ return request('getRolePackage', { target: target, mode: 'light' }); },
    getRoleFullPackage: function(target){ return request('getRolePackage', { target: target, mode: 'full' }); },
    getPlayerProfile: function(){ return request('getPlayerProfile'); },
    callLLM: function(payload){ return request('callLLM', payload || {}); },
    callGlobalLLM: function(payload){ return request('callGlobalLLM', payload || {}); },
    recordGameEvent: function(payload){ return request('recordGameEvent', payload || {}); },
    saveGame: function(data){ return request('saveGame', { data: data }); },
    loadGame: function(){ return request('loadGame'); },
    setTitleBar: function(options){ return request('setTitleBar', options || {}); },
    closeGame: function(){ return request('closeGame'); }
  };
  window.AiPhoneGame = Object.assign({}, window.AiPhoneGame || {}, api);
})();
</script>`;

  if (/<body[\s>]/i.test(base)) {
    return base.replace(/<body([^>]*)>/i, `<body$1>${IFRAME_ERROR_CAPTURE_SCRIPT}${bridge}`);
  }
  return `${IFRAME_ERROR_CAPTURE_SCRIPT}${bridge}${base}`;
}

function GameIframe({
  html,
  title,
  allowExternalControl,
  onBridgeRequest,
  registerEventSender,
}: {
  html: string;
  title: string;
  allowExternalControl: boolean;
  onBridgeRequest: (action: string, payload: unknown) => Promise<unknown> | unknown;
  registerEventSender?: (sender: ((event: string, payload: unknown) => void) | null) => void;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [frameId] = useState(() => `game_frame_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
  const srcDoc = useMemo(() => createGameFrameSrcDoc(html, frameId), [frameId, html]);
  const syncHostedSafeArea = useCallback(() => {
    const frame = iframeRef.current;
    if (!frame) return;
    // 实测悬浮返回钮几何：top 取其下沿（整体让位），bar* 取整行位置和左侧
    // 水平占位（供想与返回钮同排摆按钮的游戏贴行对齐）；找不到时退回估算值。
    // 下沿之后只留 4px，与按钮自身的 top 偏移各占一半，两处都留 8px 会叠成一整条。
    let measured;
    const backBtn = document.querySelector(".game-runtime-floating-back");
    if (backBtn) {
      const backRect = backBtn.getBoundingClientRect();
      const frameRect = frame.getBoundingClientRect();
      if (backRect.height > 0) {
        measured = {
          topPx: backRect.bottom - frameRect.top + 4,
          barTopPx: backRect.top - frameRect.top,
          barHeightPx: backRect.height,
          barClearLeftPx: backRect.right - frameRect.left + 8,
        };
      }
    }
    frame.contentWindow?.postMessage({
      source: "ai-phone-game-host",
      type: "layout.safe-area",
      id: frameId,
      safeArea: getPwaHostedSafeArea("game", false, measured),
    }, "*");
  }, [frameId]);

  useEffect(() => {
    window.addEventListener(PWA_DISPLAY_MODE_CHANGED_EVENT, syncHostedSafeArea);
    document.addEventListener("fullscreenchange", syncHostedSafeArea);
    window.addEventListener("pageshow", syncHostedSafeArea);
    return () => {
      window.removeEventListener(PWA_DISPLAY_MODE_CHANGED_EVENT, syncHostedSafeArea);
      document.removeEventListener("fullscreenchange", syncHostedSafeArea);
      window.removeEventListener("pageshow", syncHostedSafeArea);
    };
  }, [syncHostedSafeArea]);

  useEffect(() => {
    if (!registerEventSender) return;
    registerEventSender((event, payload) => {
      iframeRef.current?.contentWindow?.postMessage({
        source: "ai-phone-game-host",
        type: "event",
        id: frameId,
        event,
        payload,
      }, "*");
    });
    return () => registerEventSender(null);
  }, [frameId, registerEventSender]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (iframeRef.current && event.source !== iframeRef.current.contentWindow) return;
      const data = event.data;
      if (!data || typeof data !== "object") return;
      const record = data as Record<string, unknown>;
      if (record.source !== "ai-phone-game-frame" || record.id !== frameId) return;
      if (record.type !== "request") return;
      const requestId = String(record.requestId || "");
      const action = String(record.action || "");
      if (!requestId || !action) return;
      void Promise.resolve(onBridgeRequest(action, record.payload))
        .then(result => {
          iframeRef.current?.contentWindow?.postMessage({
            source: "ai-phone-game-host",
            type: "response",
            id: frameId,
            requestId,
            ok: true,
            result,
          }, "*");
        })
        .catch(err => {
          iframeRef.current?.contentWindow?.postMessage({
            source: "ai-phone-game-host",
            type: "response",
            id: frameId,
            requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }, "*");
        });
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [frameId, onBridgeRequest]);

  return (
    <iframe
      ref={iframeRef}
      title={title}
      className="game-hub-frame"
      sandbox={allowExternalControl ? "allow-scripts allow-same-origin" : "allow-scripts"}
      allow="autoplay"
      onLoad={syncHostedSafeArea}
      srcDoc={srcDoc}
    />
  );
}

function parseBridgeMessages(value: unknown): LLMMessage[] {
  if (!Array.isArray(value)) throw new Error("messages harus berupa array.");
  return value.slice(0, 160).map((item): LLMMessage => {
    if (!item || typeof item !== "object") throw new Error("Terdapat entri tidak valid di dalam messages.");
    const record = item as Record<string, unknown>;
    const role = record.role === "assistant" || record.role === "user" || record.role === "system"
      ? record.role
      : "user";
    if (typeof record.content !== "string") throw new Error("Bridge game saat ini hanya mengizinkan messages berupa teks.");
    return {
      role,
      content: record.content.slice(0, 120000),
      _debugMeta: { marker: "gameBridgeMessage", depth: 0, order: 0 },
    };
  });
}

function assignmentMap(assignments: GameRoleAssignment[]): Map<string, string[]> {
  return new Map(assignments.map(item => [item.slotId, item.characterIds]));
}

function normalizeAssignmentPayload(payload: unknown, slots: GameRoleSlot[], characters: Character[]): GameRoleAssignment[] {
  if (!payload || typeof payload !== "object") throw new Error("Hasil pemilihan karakter tidak valid.");
  const record = payload as Record<string, unknown>;
  const rawSlots = record.slots && typeof record.slots === "object" ? record.slots as Record<string, unknown> : record;
  const characterIds = new Set(characters.map(item => item.id));
  const result: GameRoleAssignment[] = [];

  for (const slot of slots) {
    const raw = rawSlots[slot.id];
    const list = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
    const selected = Array.from(new Set(list.map(item => String(item)).filter(id => characterIds.has(id)))).slice(0, slot.max);
    if (selected.length < slot.min) {
      throw new Error(`${slot.label} membutuhkan minimal ${slot.min} karakter.`);
    }
    result.push({ slotId: slot.id, characterIds: selected });
  }

  return result;
}

function createDraftId(): string {
  return `game_draft_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function createTemplateFromDraft(
  draft: GameTemplateDraft,
  state: GameState,
  existing?: GameTemplate | null,
  options: { anonymous?: boolean; authorId?: string; authorName?: string; authorAvatar?: string } = {},
): GameTemplate {
  const title = draft.title.trim();
  const gameHtml = sanitizeHtml(draft.gameHtml);
  const roleSlots = parseGameRoleSlots(draft.roleSlotsText);
  const pickerHtml = roleSlots.length > 0 ? sanitizeHtml(draft.pickerHtml) : GAME_EMPTY_PICKER_HTML;
  if (!title) throw new Error("Judul game tidak boleh kosong.");
  if (roleSlots.length > 0 && !pickerHtml) throw new Error("HTML pemilihan karakter tidak boleh kosong saat slot karakter diaktifkan.");
  if (!gameHtml) throw new Error("HTML game tidak boleh kosong.");
  const tags = parseAllowedGameTags(draft.tagsText);
  if (tags.length === 0) throw new Error("Harap pilih minimal satu tag game.");
  const now = new Date().toISOString();
  return {
    id: existing?.id || `game_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    title,
    codeName: GAME_DECORATIVE_CODE,
    subtitle: "",
    synopsis: "",
    playNote: draft.playNote.trim(),
    coverImage: draft.coverImage.trim(),
    tags,
    authorId: existing?.authorId || options.authorId || state.userId,
    authorName: options.anonymous ? "Anonim" : displayGameAuthorName(options.authorName?.trim() || state.displayName.trim() || draft.authorName.trim()),
    authorAvatar: options.anonymous ? "" : (options.authorAvatar ?? state.avatarUrl).trim(),
    source: "community",
    version: existing ? existing.version + 1 : 1,
    roleSlots,
    pickerHtml,
    gameHtml,
    allowExternalControl: draft.allowExternalControl,
    purchaseCount: existing?.purchaseCount ?? 0,
    rating: existing?.rating ?? 0,
    likeCount: existing?.likeCount ?? 0,
    favoriteCount: existing?.favoriteCount ?? 0,
    commentCount: existing?.commentCount ?? 0,
    likedByMe: existing?.likedByMe ?? false,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

function draftFromTemplate(template: GameTemplate): GameTemplateDraft {
  const tags = parseAllowedGameTags(template.tags.join(" "));
  return {
    title: template.title,
    codeName: GAME_DECORATIVE_CODE,
    subtitle: "",
    synopsis: "",
    playNote: gameDisplayDescription(template),
    coverImage: template.coverImage,
    tagsText: tags.length > 0 ? tags.join(" ") : "Interaktif",
    authorName: template.authorName,
    roleSlotsText: JSON.stringify(template.roleSlots, null, 2),
    pickerHtml: template.pickerHtml,
    gameHtml: template.gameHtml,
    allowExternalControl: template.allowExternalControl,
  };
}

export function GameHubApp({ onClose, autoOpenLocalId }: { onClose: () => void; autoOpenLocalId?: string }) {
  const { account } = useAccount();
  const [mainView, setMainView] = useState<GameMainView>("hall");
  const [studioMode, setStudioMode] = useState<GameStudioMode>("drafts");
  const [state, setState] = useState<GameState>(() => loadGameState());
  const [communityGames, setCommunityGames] = useState<GameTemplate[]>([]);
  const [communityLoading, setCommunityLoading] = useState(false);
  const [communityError, setCommunityError] = useState<string | null>(null);
  const [communityErrorDialog, setCommunityErrorDialog] = useState<string | null>(null);
  const dismissedCommunityErrorRef = useRef<string | null>(null);
  // 云端同步失败改为一次性弹窗（同一条错误只弹一次），不再常驻横幅——自部署无云端时界面保持干净
  useEffect(() => {
    if (communityError && dismissedCommunityErrorRef.current !== communityError) {
      dismissedCommunityErrorRef.current = communityError;
      setCommunityErrorDialog(communityError);
    }
  }, [communityError]);
  const [notice, setNotice] = useState<GameNotice | null>(null);
  const [selectedTemplate, setSelectedTemplate] = useState<GameTemplate | null>(null);
  const [creatorPageOpen, setCreatorPageOpen] = useState(false);
  const [draft, setDraft] = useState<GameTemplateDraft>(() => createDefaultGameDraft());
  const [drafts, setDrafts] = useState<GameHallDraft[]>(() => loadGameDrafts());
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  // 当前编辑的草稿来自资源集市时是集市路径，否则 null。别人的作品只能本机试玩，不能发布到大厅。
  const [editingImportedFrom, setEditingImportedFrom] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [publishAnonymously, setPublishAnonymously] = useState(false);
  const [runtimeGame, setRuntimeGame] = useState<GameInstalledItem | null>(null);
  const [runtimeStage, setRuntimeStage] = useState<RuntimeStage | null>(null);
  const [advancedAllowed, setAdvancedAllowed] = useState(false);
  const [runtimeAssignments, setRuntimeAssignments] = useState<GameRoleAssignment[]>([]);
  const [runtimeTitleBar, setRuntimeTitleBar] = useState<RuntimeTitleBarConfig>(DEFAULT_RUNTIME_TITLE_BAR);
  const [advancedStudioOpen, setAdvancedStudioOpen] = useState(false);
  const [creatorGuideOpen, setCreatorGuideOpen] = useState(false);
  const [commentsByGame, setCommentsByGame] = useState<Record<string, GameComment[]>>({});
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [commentReplyTargets, setCommentReplyTargets] = useState<Record<string, GameComment>>({});
  const [commentDeleteTarget, setCommentDeleteTarget] = useState<CommentDeleteTarget | null>(null);
  const [commentMenu, setCommentMenu] = useState<{ template: GameTemplate; comment: GameComment; x: number; y: number } | null>(null);
  const commentPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commentPressTriggeredRef = useRef(false);
  const gameRoomRef = useRef<OnlineRoomConnection | null>(null);
  const gameEventSenderRef = useRef<((event: string, payload: unknown) => void) | null>(null);
  const registerGameEventSender = useCallback((sender: ((event: string, payload: unknown) => void) | null) => {
    gameEventSenderRef.current = sender;
  }, []);
  const postGameEvent = useCallback((event: string, payload: unknown) => {
    gameEventSenderRef.current?.(event, payload);
  }, []);
  // 组件卸载兜底：退房（房主退房 = 关房）
  useEffect(() => () => {
    gameRoomRef.current?.leave();
    gameRoomRef.current = null;
  }, []);
  const commentPressPosRef = useRef<{ x: number; y: number } | null>(null);
  const [submittingCommentIds, setSubmittingCommentIds] = useState<Record<string, boolean>>({});
  const [deletingCommentIds, setDeletingCommentIds] = useState<Record<string, boolean>>({});
  const [commentsLoadingId, setCommentsLoadingId] = useState<string | null>(null);
  const [expandedCommentsGameId, setExpandedCommentsGameId] = useState<string | null>(null);
  const [hallSearch, setHallSearch] = useState("");
  const [hallCategory, setHallCategory] = useState("Rekomendasi");
  const [activeCollectionId, setActiveCollectionId] = useState(DEFAULT_GAME_COLLECTION_ID);
  const [newCollectionOpen, setNewCollectionOpen] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState("");
  const [collectionPickerTemplate, setCollectionPickerTemplate] = useState<GameTemplate | null>(null);
  const [collectionMenuId, setCollectionMenuId] = useState<string | null>(null);
  const [recordMenuId, setRecordMenuId] = useState<string | null>(null);
  const [deleteCollectionTarget, setDeleteCollectionTarget] = useState<GameLibraryCollection | null>(null);
  const [collectionDeleteBlockedOpen, setCollectionDeleteBlockedOpen] = useState(false);
  const [studioMenuId, setStudioMenuId] = useState<string | null>(null);
  const [profileEditorOpen, setProfileEditorOpen] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const [coverDeleteConfirmOpen, setCoverDeleteConfirmOpen] = useState(false);
  const [profileDraftName, setProfileDraftName] = useState("");
  const [profileDraftAvatar, setProfileDraftAvatar] = useState("");
  const [relativeNow, setRelativeNow] = useState<number | null>(null);
  const htmlFileInputRef = useRef<HTMLInputElement | null>(null);
  const coverFileInputRef = useRef<HTMLInputElement | null>(null);
  const avatarFileInputRef = useRef<HTMLInputElement | null>(null);
  const previewGameSaveRef = useRef<unknown>(null);
  const fullGameRequestsRef = useRef<Record<string, Promise<GameTemplate>>>({});

  const builtinCatalog = useMemo(() => getGameCatalog(), []);
  const catalog = useMemo(() => [...communityGames, ...builtinCatalog], [builtinCatalog, communityGames]);
  const filteredCatalog = useMemo(() => {
    const query = hallSearch.trim().toLowerCase();
    return catalog.filter(template => {
      if (!gameMatchesCategory(template, hallCategory)) return false;
      return !query || gameSearchText(template).includes(query);
    });
  }, [catalog, hallCategory, hallSearch]);
  const recentPlayedGames = useMemo(
    () => state.installedGames
      .filter(item => item.playCount > 0)
      .sort((a, b) => installedGameActivityTime(b).localeCompare(installedGameActivityTime(a))),
    [state.installedGames],
  );
  const recentGameEvents = useMemo(
    () => [...(state.gameEvents ?? [])]
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, 20),
    [state.gameEvents],
  );
  const libraryCollections = useMemo<GameLibraryCollection[]>(() => {
    const sortedInstalled = [...state.installedGames]
      .sort((a, b) => installedGameActivityTime(b).localeCompare(installedGameActivityTime(a)));
    const defaultCollectionHidden = state.hiddenDefaultCollectionIds.includes(DEFAULT_GAME_COLLECTION_ID);
    const customFolders = (state.collectionFolders ?? []).map((folder): GameLibraryCollection => {
      const ids = new Set(folder.gameIds);
      const games = sortedInstalled.filter(item => ids.has(item.remoteTemplateId));
      return {
        id: folder.id,
        name: folder.name,
        description: folder.description || "Folder favorit kustom",
        colorA: folder.colorA,
        colorB: folder.colorB,
        count: games.length,
        updatedAt: folder.updatedAt,
        games,
      };
    });
    return [
      ...(defaultCollectionHidden ? [] : [{
        id: DEFAULT_GAME_COLLECTION_ID,
        name: "Interaksi Karakter",
        description: "Game yang ditambahkan ke lemari kecil akan muncul di sini terlebih dahulu",
        colorA: "#c4b5fd",
        colorB: "#f9a8d4",
        count: sortedInstalled.length,
        updatedAt: latestInstalledGameTime(sortedInstalled),
        games: sortedInstalled,
      }]),
      ...customFolders,
    ];
  }, [state.collectionFolders, state.hiddenDefaultCollectionIds, state.installedGames]);
  const installedTemplateIds = useMemo(() => new Set(state.installedGames.map(item => item.remoteTemplateId)), [state.installedGames]);
  const publishedGames = useMemo(
    () => communityGames.filter(item => item.authorId === account.id || item.authorId === "local_user"),
    [account.id, communityGames],
  );
  const publishedFavoriteTotal = useMemo(
    () => publishedGames.reduce((total, item) => total + item.favoriteCount, 0),
    [publishedGames],
  );
  const editingTemplate = useMemo(
    () => editingTemplateId ? communityGames.find(item => item.id === editingTemplateId) ?? null : null,
    [communityGames, editingTemplateId],
  );
  // 正在编辑的草稿是否已关联发布条目：关联时发布按钮显示「更新发布」（发布=同步更新原条目）
  const editingDraftLinked = useMemo(
    () => editingDraftId ? Boolean(drafts.find(item => item.id === editingDraftId)?.publishedTemplateId) : false,
    [drafts, editingDraftId],
  );

  useEffect(() => {
    const syncState = () => setState(loadGameState());
    window.addEventListener("ai-phone-game-updated", syncState);
    return () => window.removeEventListener("ai-phone-game-updated", syncState);
  }, []);

  useEffect(() => {
    void loadCommunityGames();
  }, []);

  useEffect(() => {
    setSelectedTemplate(current => {
      if (!current || current.source !== "community") return current;
      return communityGames.find(item => item.id === current.id) ?? current;
    });
  }, [communityGames]);

  useEffect(() => () => {
    if (commentPressTimerRef.current) clearTimeout(commentPressTimerRef.current);
  }, []);

  useEffect(() => {
    const updateRelativeNow = () => setRelativeNow(Date.now());
    updateRelativeNow();
    const timer = window.setInterval(updateRelativeNow, 60000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(null), 2600);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!collectionMenuId && !studioMenuId && !recordMenuId) return undefined;

    const closeFloatingMenus = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".game-collection-menu, .game-studio-card-menu, .game-play-record-menu")) return;
      setCollectionMenuId(null);
      setStudioMenuId(null);
      setRecordMenuId(null);
    };

    document.addEventListener("pointerdown", closeFloatingMenus);
    return () => document.removeEventListener("pointerdown", closeFloatingMenus);
  }, [collectionMenuId, studioMenuId, recordMenuId]);

  function showNotice(tone: GameNotice["tone"], text: string): void {
    setNotice({ id: Date.now(), tone, text });
  }

  function syncCloudInstalledTemplates(templates: GameTemplate[]): { added: number; refreshed: number } {
    if (templates.length === 0) return { added: 0, refreshed: 0 };
    const cloudTemplates = new Map(templates.map(template => [template.id, template]));
    const existingIds = new Set(loadGameState().installedGames.map(item => item.remoteTemplateId));
    let added = 0;
    for (const template of templates) {
      if (existingIds.has(template.id)) continue;
      const result = installGameTemplate(template);
      if (result.ok && result.installedGame) {
        existingIds.add(template.id);
        added += 1;
      }
    }

    const latest = loadGameState();
    let refreshed = 0;
    const installedGames = latest.installedGames.map(item => {
      const cloudTemplate = cloudTemplates.get(item.remoteTemplateId);
      if (!cloudTemplate) return item;
      if (
        item.templateSnapshot.version === cloudTemplate.version
        && item.templateSnapshot.updatedAt === cloudTemplate.updatedAt
        && item.templateSnapshot.likeCount === cloudTemplate.likeCount
        && item.templateSnapshot.favoriteCount === cloudTemplate.favoriteCount
        && item.templateSnapshot.commentCount === cloudTemplate.commentCount
      ) {
        return item;
      }
      refreshed += 1;
      return {
        ...item,
        templateSnapshot: cloudTemplate,
      };
    });

    if (added > 0 || refreshed > 0) {
      setState(saveGameState({
        ...latest,
        installedGames,
      }));
    }
    return { added, refreshed };
  }

  async function ensureFullGameTemplate(template: GameTemplate): Promise<GameTemplate> {
    if (template.source !== "community" || isFullGameTemplate(template)) return template;
    const current = communityGames.find(item => item.id === template.id);
    if (current && isFullGameTemplate(current)) return current;
    let request = fullGameRequestsRef.current[template.id];
    if (!request) {
      request = fetchGameHallTemplate(template.id).finally(() => {
        delete fullGameRequestsRef.current[template.id];
      });
      fullGameRequestsRef.current[template.id] = request;
    }
    const fullTemplate = await request;
    setCommunityGames(currentGames => mergeTemplate(currentGames, fullTemplate));
    setSelectedTemplate(currentSelected => currentSelected?.id === fullTemplate.id ? { ...currentSelected, ...fullTemplate } : currentSelected);
    setCollectionPickerTemplate(currentPicker => currentPicker?.id === fullTemplate.id ? { ...currentPicker, ...fullTemplate } : currentPicker);
    return fullTemplate;
  }

  function createCollectionFolder(): void {
    const name = newCollectionName.trim();
    if (!name) {
      showNotice("error", "Beri nama folder favorit terlebih dahulu");
      return;
    }
    if (state.collectionFolders.some(folder => folder.name === name)) {
      showNotice("info", "Sudah ada folder favorit dengan nama yang sama");
      return;
    }
    const now = new Date().toISOString();
    const colors = GAME_COLLECTION_COLORS[state.collectionFolders.length % GAME_COLLECTION_COLORS.length];
    const folder: GameCollectionFolder = {
      id: `collection_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      name,
      description: "Folder favorit kustom",
      colorA: colors[0],
      colorB: colors[1],
      gameIds: [],
      createdAt: now,
      updatedAt: now,
    };
    setState(saveGameCollectionFolders([folder, ...state.collectionFolders]));
    setActiveCollectionId(folder.id);
    setNewCollectionName("");
    setNewCollectionOpen(false);
    showNotice("success", "Folder favorit berhasil dibuat");
  }

  function requestDeleteCollectionFolder(collection: GameLibraryCollection): void {
    setCollectionMenuId(null);
    if (libraryCollections.length <= 1) {
      setDeleteCollectionTarget(null);
      setCollectionDeleteBlockedOpen(true);
      return;
    }
    setDeleteCollectionTarget(collection);
  }

  function confirmDeleteCollectionFolder(): void {
    const target = deleteCollectionTarget;
    if (!target) return;
    const folderId = target.id;
    const latest = loadGameState();
    const deletingDefaultCollection = folderId === DEFAULT_GAME_COLLECTION_ID;
    const existing = deletingDefaultCollection
      ? null
      : latest.collectionFolders.find(folder => folder.id === folderId);
    if (!existing) {
      if (!deletingDefaultCollection) {
        setCollectionMenuId(null);
        setDeleteCollectionTarget(null);
        showNotice("error", "Kategori ini tidak ditemukan");
        return;
      }
    }
    const gameIdsToRemove = new Set(deletingDefaultCollection
      ? latest.installedGames.map(item => item.remoteTemplateId)
      : existing?.gameIds ?? []);
    const removedGames = latest.installedGames.filter(item => gameIdsToRemove.has(item.remoteTemplateId));
    const removedLocalIds = new Set(removedGames.map(item => item.localId));
    const nextState = saveGameState({
      ...latest,
      installedGames: latest.installedGames.filter(item => !gameIdsToRemove.has(item.remoteTemplateId)),
      hiddenDefaultCollectionIds: deletingDefaultCollection
        ? [...new Set([...(latest.hiddenDefaultCollectionIds ?? []), DEFAULT_GAME_COLLECTION_ID])]
        : latest.hiddenDefaultCollectionIds,
      collectionFolders: latest.collectionFolders
        .filter(folder => folder.id !== folderId)
        .map(folder => ({
          ...folder,
          gameIds: folder.gameIds.filter(id => !gameIdsToRemove.has(id)),
          updatedAt: folder.gameIds.some(id => gameIdsToRemove.has(id)) ? new Date().toISOString() : folder.updatedAt,
        })),
      saves: latest.saves.filter(item => !removedLocalIds.has(item.localGameId)),
      gameEvents: latest.gameEvents.filter(item => !removedLocalIds.has(item.localGameId)),
    });
    setState(nextState);
    if (activeCollectionId === folderId) setActiveCollectionId("");
    removedGames.forEach(item => {
      void syncFavoriteCount(item.templateSnapshot, false);
    });
    setCollectionMenuId(null);
    setDeleteCollectionTarget(null);
    showNotice("info", removedGames.length > 0 ? "Kategori beserta game di dalamnya telah dihapus" : "Kategori telah dihapus");
  }

  async function loadCommunityGames(showResult = false): Promise<void> {
    setCommunityLoading(true);
    setCommunityError(null);
    try {
      const games = await fetchGameHallTemplates(account.id);
      let restored = { added: 0, refreshed: 0 };
      try {
        restored = syncCloudInstalledTemplates(await fetchInstalledGameHallTemplates());
      } catch (err) {
        console.warn("[GameHub] Cloud installed games restore failed:", err);
      }
      setCommunityGames(games.map(game => ({
        ...game,
        likedByMe: game.likedByMe || state.likedGameIds.includes(game.id),
        favoritedByMe: game.favoritedByMe || installedTemplateIds.has(game.id),
      })));
      if (restored.added > 0 && !showResult) {
        showNotice("success", `Berhasil memulihkan ${restored.added} game lemari kecil dari cloud`);
      } else if (showResult) {
        const suffix = restored.added > 0 ? `，memulihkan ${restored.added} game lemari kecil` : "";
        showNotice("success", games.length > 0 ? `Menyinkronkan ${games.length} game bersama${suffix}` : "Pusat game bersama sedang kosong");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Pusat game bersama sedang tidak tersedia";
      setCommunityError(message);
      if (showResult) showNotice("error", message);
    } finally {
      setCommunityLoading(false);
    }
  }

  async function syncFavoriteCount(template: GameTemplate, favorited: boolean): Promise<void> {
    if (template.source !== "community") return;
    const previousCount = template.favoriteCount;
    const nextCount = Math.max(0, previousCount + (favorited ? 1 : -1));
    patchTemplateLocal(template.id, { favoriteCount: nextCount });
    try {
      const result = await setGameFavorite({ gameId: template.id, userId: account.id, favorited });
      patchTemplateLocal(template.id, { favoriteCount: result.favoriteCount });
    } catch (err) {
      patchTemplateLocal(template.id, { favoriteCount: previousCount });
      console.warn("[GameHub] Favorite state update failed:", err);
    }
  }

  function installTemplate(template: GameTemplate, options: { countFavorite: boolean }): GameInstalledItem | null {
    const existing = state.installedGames.find(item => item.remoteTemplateId === template.id);
    if (existing) {
      return existing;
    }
    if (!isFullGameTemplate(template)) {
      showNotice("error", "Paket game belum selesai dimuat, silakan coba lagi sebentar");
      return null;
    }
    const result = installGameTemplate(template);
    setState(result.state);
    if (!result.ok || !result.installedGame) {
      showNotice(result.error === "已经安装过这个游戏。" ? "info" : "error", result.error === "已经安装过这个游戏。" ? "Game ini sudah terpasang." : (result.error || "Gagal memasang"));
      return result.installedGame ?? null;
    }
    if (options.countFavorite) void syncFavoriteCount(template, true);
    return result.installedGame;
  }

  function openCollectionPicker(template: GameTemplate): void {
    setCollectionPickerTemplate(template);
  }

  function closeCollectionPicker(): void {
    setCollectionPickerTemplate(null);
  }

  async function addTemplateToLibrary(template: GameTemplate, collectionId: string): Promise<void> {
    let fullTemplate = template;
    try {
      fullTemplate = await ensureFullGameTemplate(template);
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal memuat detail game");
      return;
    }
    const wasInstalled = state.installedGames.some(item => item.remoteTemplateId === template.id);
    const installed = installTemplate(fullTemplate, { countFavorite: !wasInstalled });
    if (!installed) return;

    const collection = libraryCollections.find(item => item.id === collectionId);
    if (!collection) {
      showNotice("error", "Kategori ini tidak ditemukan");
      return;
    }

    if (collectionId !== DEFAULT_GAME_COLLECTION_ID) {
      const latest = loadGameState();
      const nextFolders = latest.collectionFolders.map(folder => {
        if (folder.id !== collectionId) return folder;
        if (folder.gameIds.includes(fullTemplate.id)) return folder;
        return {
          ...folder,
          gameIds: [fullTemplate.id, ...folder.gameIds],
          updatedAt: new Date().toISOString(),
        };
      });
      setState(saveGameCollectionFolders(nextFolders));
    }

    setActiveCollectionId(collectionId);
    closeCollectionPicker();
    showNotice("success", `Ditambahkan ke ${collection.name}`);
  }

  function toggleTemplateLibrary(template: GameTemplate): void {
    const existing = state.installedGames.find(item => item.remoteTemplateId === template.id);
    if (!existing) {
      openCollectionPicker(template);
      return;
    }
    const result = deleteInstalledGame(existing.localId);
    setState(result.state);
    if (!result.ok) {
      showNotice("error", result.error || "Gagal menghapus");
      return;
    }
    void syncFavoriteCount(template, false);
    showNotice("info", "Dihapus dari lemari koleksi");
  }

  function deleteGameRecord(eventId: string): void {
    const result = deleteGameProjectionEvent(eventId);
    setState(result.state);
    setRecordMenuId(null);
    if (!result.ok) {
      showNotice("error", result.error || "Gagal menghapus");
      return;
    }
    showNotice("info", "Catatan bermain ini telah dihapus");
  }

  async function handleTemplatePrimaryAction(template: GameTemplate): Promise<void> {
    const existing = state.installedGames.find(item => item.remoteTemplateId === template.id);
    if (existing) {
      openRuntime(existing);
      return;
    }
    try {
      openCollectionPicker(await ensureFullGameTemplate(template));
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal memuat detail game");
    }
  }

  function openRuntime(item: GameInstalledItem): void {
    const nextStage = item.templateSnapshot.allowExternalControl
      ? "permission"
      : item.templateSnapshot.roleSlots.length > 0 ? "picker" : "game";
    setRuntimeGame(item);
    setRuntimeAssignments(item.roleAssignments);
    setAdvancedAllowed(false);
    setRuntimeTitleBar(DEFAULT_RUNTIME_TITLE_BAR);
    setRuntimeStage(nextStage);
    if (nextStage === "game" && !isPreviewGame(item.localId)) setState(markGamePlayed(item.localId));
    setSelectedTemplate(null);
  }

  // 工坊预览等场景：带 autoOpenLocalId 打开时，挂载后直接进入该游戏运行时
  const autoOpenedRef = useRef(false);
  useEffect(() => {
    if (!autoOpenLocalId || autoOpenedRef.current) return;
    const item = loadGameState().installedGames.find(installed => installed.localId === autoOpenLocalId);
    if (!item) return;
    autoOpenedRef.current = true;
    setMainView("studio");
    setStudioMode("drafts");
    openRuntime(item);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpenLocalId]);

  function closeRuntime(): void {
    gameRoomRef.current?.leave();
    gameRoomRef.current = null;
    setRuntimeGame(null);
    setRuntimeStage(null);
    setAdvancedAllowed(false);
    setRuntimeTitleBar(DEFAULT_RUNTIME_TITLE_BAR);
    setRuntimeAssignments([]);
  }

  function confirmAdvancedPermission(): void {
    if (!runtimeGame) return;
    const nextStage = runtimeGame.templateSnapshot.roleSlots.length > 0 ? "picker" : "game";
    setAdvancedAllowed(true);
    setRuntimeStage(nextStage);
    if (nextStage === "game" && !isPreviewGame(runtimeGame.localId)) setState(markGamePlayed(runtimeGame.localId));
  }

  function updateDraft<K extends keyof GameTemplateDraft>(key: K, value: GameTemplateDraft[K]): void {
    setDraft(current => ({ ...current, [key]: value }));
  }

  function toggleDraftTag(tag: string): void {
    if (!GAME_ALLOWED_TAGS.includes(tag)) return;
    setDraft(current => {
      const selected = new Set(parseAllowedGameTags(current.tagsText));
      if (selected.has(tag)) {
        selected.delete(tag);
      } else {
        selected.add(tag);
      }
      return {
        ...current,
        tagsText: GAME_ALLOWED_TAGS.filter(item => selected.has(item)).join(" "),
      };
    });
  }

  function resetDraft(): void {
    setEditingDraftId(null);
    setEditingImportedFrom(null);
    setEditingTemplateId(null);
    setAdvancedStudioOpen(false);
    setPublishAnonymously(false);
    setDraft(createDefaultGameDraft());
  }

  function openCreatorPage(): void {
    resetDraft();
    setCreatorGuideOpen(false);
    setCreatorPageOpen(true);
    setMainView("studio");
  }

  function closeCreatorPage(): void {
    setCreatorPageOpen(false);
    setCreatorGuideOpen(false);
    resetDraft();
  }

  function saveDraft(): void {
    const now = new Date().toISOString();
    const id = editingDraftId || createDraftId();
    const title = draft.title.trim() || "Game Tanpa Judul";
    const tags = parseAllowedGameTags(draft.tagsText);
    const normalizedDraft = { ...draft, tagsText: (tags.length > 0 ? tags : ["Interaktif"]).join(" ") };
    setDraft(normalizedDraft);
    setDrafts(current => {
      const existing = current.find(item => item.id === id);
      // 编辑已发布游戏时存草稿：写入关联，草稿标签显示「已发布」，之后发布即同步更新原条目
      const publishedTemplateId = editingTemplate?.id || existing?.publishedTemplateId;
      return saveGameDrafts([
        {
          id,
          title,
          draft: normalizedDraft,
          publishedTemplateId,
          // 关联草稿存了新内容但还没提交更新：卡片在「已发布」旁提示有未发布改动
          hasUnpublishedChanges: publishedTemplateId ? true : undefined,
          // 来源标记跟着草稿走：改了内容再存也洗不掉，否则禁发布形同虚设
          importedFrom: editingImportedFrom || existing?.importedFrom,
          createdAt: existing?.createdAt || now,
          updatedAt: now,
        },
        ...current.filter(item => item.id !== id),
      ]);
    });
    // 从「修改已发布」进入的存草稿：转入草稿编辑模式，后续发布走草稿关联（同步更新原条目）
    if (editingTemplate?.id) {
      setEditingTemplateId(null);
      setEditingDraftId(id);
    }
    showNotice("success", "Draf telah disimpan");
  }

  function editDraft(item: GameHallDraft): void {
    setStudioMenuId(null);
    setEditingDraftId(item.id);
    setEditingImportedFrom(item.importedFrom || null);
    setEditingTemplateId(null);
    setDraft(item.draft);
    setAdvancedStudioOpen(parseGameRoleSlots(item.draft.roleSlotsText).length > 0);
    setPublishAnonymously(false);
    setCreatorPageOpen(true);
    setMainView("studio");
  }

  function deleteDraft(id: string): void {
    setStudioMenuId(null);
    setDrafts(current => saveGameDrafts(current.filter(item => item.id !== id)));
    if (editingDraftId === id) setEditingDraftId(null);
    showNotice("info", "Draf telah dihapus");
  }

  // 导出草稿为 JSON 文件（blob 下载，不触发页面刷新），可发给别人从草稿箱「从文件导入」
  // 已发布游戏直接导出为草稿文件（拉全量模板转换，不经过创建表单）
  async function exportPublishedGameFile(template: GameTemplate): Promise<void> {
    try {
      const fullTemplate = await ensureFullGameTemplate(template);
      const payload = {
        type: "ai-phone-game-draft",
        version: 1,
        title: fullTemplate.title,
        draft: draftFromTemplate(fullTemplate),
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      await downloadFile(blob, `${fullTemplate.title.trim() || "Draf Game"}.json`);
      showNotice("success", "Berhasil diekspor sebagai file draf");
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal mengekspor");
    }
  }

  async function exportDraftFile(item: GameHallDraft): Promise<void> {
    try {
      // 带上来源标记：集市来的作品导出再导入依然禁发布，不能靠转一手洗掉出处
      const payload = { type: "ai-phone-game-draft", version: 1, title: item.title, draft: item.draft, importedFrom: item.importedFrom };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      await downloadFile(blob, `${item.title.trim() || "Draf Game"}.json`);
      showNotice("success", "Draf berhasil diekspor menjadi file");
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal mengekspor");
    }
  }

  // 导入草稿 JSON：整张创建表单自动填好（与「上传 HTML」共用一个入口，按扩展名分流）
  async function importDraftIntoForm(file: File): Promise<void> {
    try {
      const payload = JSON.parse(await file.text()) as { type?: string; draft?: Record<string, unknown>; title?: string; importedFrom?: unknown };
      if (payload?.type !== "ai-phone-game-draft" || !payload.draft || typeof payload.draft !== "object") {
        throw new Error("Bukan file draf game yang valid (harus dihasilkan dari tombol 'Ekspor File' di kotak draf)");
      }
      const importedFrom = typeof payload.importedFrom === "string" && payload.importedFrom.trim()
        ? payload.importedFrom.trim().slice(0, 400)
        : null;
      // 只吸收与默认草稿同名同类型的字段，忽略其余内容
      const base = createDefaultGameDraft();
      const incoming = payload.draft;
      const importedDraft = { ...base } as Record<string, unknown>;
      for (const key of Object.keys(base)) {
        const value = incoming[key];
        if (typeof value === typeof (base as Record<string, unknown>)[key]) importedDraft[key] = value;
      }
      const nextDraft = importedDraft as GameTemplateDraft;
      setEditingDraftId(null);
      setEditingImportedFrom(importedFrom);
      setEditingTemplateId(null);
      setDraft(nextDraft);
      setAdvancedStudioOpen(parseGameRoleSlots(nextDraft.roleSlotsText).length > 0);
      const title = (typeof payload.title === "string" && payload.title.trim()) || nextDraft.title.trim() || "Game Terimpor";
      showNotice("success", importedFrom
        ? `Draf '${title}' telah diimpor. Ini adalah karya dari katalog, hanya bisa dimainkan secara lokal dan tidak dapat dipublikasikan ke pusat game.`
        : `Draf '${title}' telah diimpor. Periksa terlebih dahulu sebelum menyimpan draf atau mempublikasikannya.`);
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal mengimpor");
    }
  }

  async function editPublished(template: GameTemplate): Promise<void> {
    let fullTemplate = template;
    try {
      fullTemplate = await ensureFullGameTemplate(template);
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal memuat detail game");
      return;
    }
    setStudioMenuId(null);
    setEditingTemplateId(fullTemplate.id);
    setEditingDraftId(null);
    setEditingImportedFrom(null);
    setDraft(draftFromTemplate(fullTemplate));
    setAdvancedStudioOpen(fullTemplate.roleSlots.length > 0);
    setPublishAnonymously(displayGameAuthorName(fullTemplate.authorName) === "Anonim" && !fullTemplate.authorAvatar);
    setCreatorPageOpen(true);
    setMainView("studio");
  }

  async function copyCreatorGuide(): Promise<void> {
    try {
      await navigator.clipboard.writeText(GAME_CREATOR_GUIDE_MD);
      showNotice("success", "Panduan pembuatan telah disalin");
    } catch {
      showNotice("error", "Gagal menyalin, silakan pilih teks secara manual untuk menyalin");
    }
  }

  async function uploadGameHtmlFile(file: File | null): Promise<void> {
    if (!file) return;
    if (/\.json$/i.test(file.name) || file.type === "application/json") {
      await importDraftIntoForm(file);
      return;
    }
    const isHtmlFile = /\.(html?|xhtml)$/i.test(file.name) || file.type === "text/html";
    if (!isHtmlFile) {
      showNotice("error", "Harap pilih file HTML atau file draf JSON");
      return;
    }
    try {
      const text = await file.text();
      const html = text.replace(/^\uFEFF/, "");
      if (!html.trim()) {
        showNotice("error", "File HTML kosong");
        return;
      }
      updateDraft("gameHtml", html);
      showNotice("success", `${file.name} berhasil diimpor`);
    } catch {
      showNotice("error", "Gagal membaca file HTML");
    }
  }

  async function uploadCoverFile(file: File | null): Promise<void> {
    if (!file) return;
    try {
      const image = await compressImageFile(file, { width: 704, height: 640, quality: 0.84 });
      updateDraft("coverImage", image);
      showNotice("success", "Sampul berhasil dimuat");
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal membaca sampul");
    }
  }

  function confirmDeleteCoverImage(): void {
    updateDraft("coverImage", "");
    setCoverDeleteConfirmOpen(false);
    showNotice("success", "Sampul telah dihapus");
  }

  function openProfileEditor(): void {
    setProfileDraftName(state.displayName);
    setProfileDraftAvatar(state.avatarUrl);
    setProfileEditorOpen(true);
  }

  function closeProfileEditor(): void {
    setProfileEditorOpen(false);
  }

  async function uploadProfileEditorAvatar(file: File | null): Promise<void> {
    if (!file) return;
    try {
      const image = await compressImageFile(file, { width: 256, height: 256, quality: 0.84, fit: "contain" });
      setProfileDraftAvatar(image);
      showNotice("success", "Avatar berhasil dimuat");
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal membaca avatar");
    }
  }

  async function saveProfileEditor(): Promise<void> {
    if (profileSaving) return;
    setProfileSaving(true);
    const displayName = profileDraftName.trim() || "Pemain Lokal";
    try {
      const avatarUrl = await uploadInlineAsset(profileDraftAvatar, "avatar", `${account.id}-avatar.webp`);
      const next = saveGameHallProfile({ displayName, avatarUrl });
      setState(next);
      setProfileDraftAvatar(avatarUrl);
      setDraft(current => ({ ...current, authorName: next.displayName }));
      setProfileEditorOpen(false);
      showNotice("success", "Profil berhasil disimpan");
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal menyimpan avatar");
    } finally {
      setProfileSaving(false);
    }
  }

  async function uploadInlineAsset(value: string, kind: "cover" | "avatar", filename: string): Promise<string> {
    if (!isInlineImage(value)) return value;
    const blob = await blobFromDataUrl(value);
    const result = await uploadGameHallAsset({ file: blob, filename, kind });
    return result.url;
  }

  async function prepareTemplateForPublish(template: GameTemplate): Promise<GameTemplate> {
    const coverImage = await uploadInlineAsset(template.coverImage, "cover", `${template.id}-cover.webp`);
    const authorAvatar = await uploadInlineAsset(template.authorAvatar, "avatar", `${account.id}-avatar.webp`);
    if (authorAvatar && authorAvatar !== state.avatarUrl) {
      setState(saveGameHallProfile({ displayName: state.displayName, avatarUrl: authorAvatar }));
    }
    return { ...template, coverImage, authorAvatar };
  }

  async function resolveProfileAvatarForCloud(): Promise<string> {
    const latest = loadGameState();
    const avatarUrl = latest.avatarUrl || state.avatarUrl;
    if (!isInlineImage(avatarUrl)) return avatarUrl;
    const uploadedAvatarUrl = await uploadInlineAsset(avatarUrl, "avatar", `${account.id}-avatar.webp`);
    const next = saveGameHallProfile({
      displayName: latest.displayName || state.displayName,
      avatarUrl: uploadedAvatarUrl,
    });
    setState(next);
    return uploadedAvatarUrl;
  }

  function isPreviewGame(localId: string): boolean {
    return localId.startsWith(GAME_PREVIEW_LOCAL_ID_PREFIX);
  }

  function localTestDraft(): void {
    try {
      const now = new Date().toISOString();
      const template = { ...createTemplateFromDraft(draft, state, editingTemplate), source: "local" as const, updatedAt: now };
      // 稳定 key：优先用草稿 id；若是未保存的新草稿，先存草稿再测，保证重复测试幂等
      let draftId = editingDraftId;
      if (!draftId) {
        draftId = createDraftId();
        const title = draft.title.trim() || "Game Tanpa Judul";
        setEditingDraftId(draftId);
        setDrafts(current => saveGameDrafts([{ id: draftId as string, title, draft, importedFrom: editingImportedFrom || undefined, createdAt: now, updatedAt: now }, ...current]));
      }
      const result = upsertLocalTestGame(draftId, template);
      if (!result.ok || !result.installedGame) {
        showNotice("error", result.error || "Draf saat ini tidak dapat diuji");
        return;
      }
      setState(result.state);
      openRuntime(result.installedGame);
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Draf saat ini tidak dapat diuji");
    }
  }

  async function publishDraft(): Promise<void> {
    // 集市导入的是别人的作品：本机随便玩，但不能借道这里发到共享大厅
    if (editingImportedFrom) {
      showNotice("error", "Ini adalah karya yang diimpor dari katalog, hanya bisa dimainkan secara lokal dan tidak dapat dipublikasikan ke pusat game bersama");
      return;
    }
    setPublishing(true);
    try {
      // 关联发布：修改已发布模式用该模板；否则草稿带关联时解析出已发布条目 → 同步更新同一条目
      let existingPublished = editingTemplate;
      const linkedId = !existingPublished && editingDraftId
        ? drafts.find(item => item.id === editingDraftId)?.publishedTemplateId
        : undefined;
      if (!existingPublished && linkedId) {
        try {
          const known = publishedGames.find(item => item.id === linkedId);
          existingPublished = known ? await ensureFullGameTemplate(known) : await fetchGameHallTemplate(linkedId);
        } catch {
          existingPublished = null; // 大厅条目已不存在：退化为发布新条目，成功后改写关联
        }
      }
      const template = await prepareTemplateForPublish(createTemplateFromDraft(draft, state, existingPublished, {
        anonymous: publishAnonymously,
        authorId: account.id,
        authorName: state.displayName,
        authorAvatar: state.avatarUrl,
      }));
      const published = existingPublished
        ? await updateGameTemplate(template)
        : await publishGameTemplate(template);
      setCommunityGames(current => mergeTemplate(current, published));
      // 发布后保留草稿并写入关联：草稿标签变「已发布」，下次发布即同步更新，不产生新条目
      if (editingDraftId) {
        const now = new Date().toISOString();
        setDrafts(current => saveGameDrafts(current.map(item =>
          item.id === editingDraftId
            ? { ...item, title: draft.title.trim() || item.title, draft, publishedTemplateId: published.id, hasUnpublishedChanges: undefined, updatedAt: now }
            : item,
        )));
      }
      setEditingDraftId(null);
      setEditingTemplateId(null);
      setStudioMode("published");
      setCreatorPageOpen(false);
      setCreatorGuideOpen(false);
      setMainView("studio");
      showNotice("success", existingPublished ? "Perubahan game telah disinkronkan" : "Game berhasil dipublikasikan ke pusat game bersama");
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal memublikasikan");
    } finally {
      setPublishing(false);
    }
  }

  async function deletePublished(template: GameTemplate): Promise<void> {
    try {
      await deleteGameTemplate({ id: template.id, authorId: template.authorId });
      setCommunityGames(current => current.filter(item => item.id !== template.id));
      // 清掉指向该条目的草稿关联：标签回到「未发布」，之后发布会作为新条目
      setDrafts(current => current.some(item => item.publishedTemplateId === template.id)
        ? saveGameDrafts(current.map(item => item.publishedTemplateId === template.id
          ? { ...item, publishedTemplateId: undefined, hasUnpublishedChanges: undefined }
          : item))
        : current);
      showNotice("success", "Dihapus dari pusat game bersama");
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal menghapus");
    }
  }

  function patchTemplateLocal(templateId: string, patch: Partial<GameTemplate>): void {
    setCommunityGames(current => current.map(item => item.id === templateId ? { ...item, ...patch } : item));
    setSelectedTemplate(current => current?.id === templateId ? { ...current, ...patch } : current);
  }

  async function toggleLike(template: GameTemplate): Promise<void> {
    if (template.source !== "community") {
      showNotice("info", "Game bawaan belum mendukung fitur suka");
      return;
    }
    const wasLiked = Boolean(template.likedByMe || state.likedGameIds.includes(template.id));
    const nextLiked = !wasLiked;
    const nextCount = Math.max(0, template.likeCount + (nextLiked ? 1 : -1));
    const nextLikedIds = nextLiked
      ? [...new Set([...state.likedGameIds, template.id])]
      : state.likedGameIds.filter(id => id !== template.id);
    setState(saveLikedGameIds(nextLikedIds));
    patchTemplateLocal(template.id, { likedByMe: nextLiked, likeCount: nextCount });
    try {
      const result = await toggleGameLike({ gameId: template.id, userId: account.id });
      patchTemplateLocal(template.id, { likedByMe: result.liked, likeCount: result.likeCount });
      setState(saveLikedGameIds(result.liked
        ? [...new Set([...nextLikedIds, template.id])]
        : nextLikedIds.filter(id => id !== template.id)));
    } catch (err) {
      setState(saveLikedGameIds(state.likedGameIds));
      patchTemplateLocal(template.id, { likedByMe: wasLiked, likeCount: template.likeCount });
      showNotice("error", err instanceof Error ? err.message : "Gagal menyukai");
    }
  }

  async function ensureCommentsLoaded(template: GameTemplate): Promise<void> {
    if (!GAME_HALL_COMMENTS_ENABLED) return;
    if (template.source !== "community" || commentsByGame[template.id]) return;
    setCommentsLoadingId(template.id);
    try {
      const comments = await fetchGameComments(template.id);
      setCommentsByGame(current => ({ ...current, [template.id]: comments }));
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal memuat komentar");
    } finally {
      setCommentsLoadingId(null);
    }
  }

  function openTemplateDetails(template: GameTemplate): void {
    setSelectedTemplate(template);
    setExpandedCommentsGameId(GAME_HALL_COMMENTS_ENABLED && template.source === "community" ? template.id : null);
    if (GAME_HALL_COMMENTS_ENABLED && template.source === "community") void ensureCommentsLoaded(template);
    if (template.source === "community" && !isFullGameTemplate(template)) {
      void ensureFullGameTemplate(template).catch(err => {
        showNotice("error", err instanceof Error ? err.message : "Gagal memuat detail game");
      });
    }
  }

  function closeTemplateDetails(): void {
    const templateId = selectedTemplate?.id;
    setSelectedTemplate(null);
    setExpandedCommentsGameId(null);
    if (templateId) {
      setCommentReplyTargets(current => {
        if (!current[templateId]) return current;
        const next = { ...current };
        delete next[templateId];
        return next;
      });
    }
  }

  function toggleTemplateComments(template: GameTemplate): void {
    if (!GAME_HALL_COMMENTS_ENABLED) return;
    const nextOpen = expandedCommentsGameId !== template.id;
    setExpandedCommentsGameId(nextOpen ? template.id : null);
    if (nextOpen && template.source === "community") void ensureCommentsLoaded(template);
  }

  async function submitComment(template: GameTemplate): Promise<void> {
    if (!GAME_HALL_COMMENTS_ENABLED) return;
    const content = (commentDrafts[template.id] || "").trim();
    if (!content || submittingCommentIds[template.id]) return;
    const replyTarget = commentReplyTargets[template.id];
    setSubmittingCommentIds(current => ({ ...current, [template.id]: true }));
    try {
      const authorAvatar = await resolveProfileAvatarForCloud();
      const result = await postGameComment({
        gameId: template.id,
        parentId: replyTarget?.id,
        authorId: account.id,
        authorName: state.displayName || account.displayName || "Pemain Anonim",
        authorAvatar,
        content,
      });
      setCommentsByGame(current => ({
        ...current,
        [template.id]: [...(current[template.id] ?? []), result.comment],
      }));
      setCommentDrafts(current => ({ ...current, [template.id]: "" }));
      setCommentReplyTargets(current => {
        if (!current[template.id]) return current;
        const next = { ...current };
        delete next[template.id];
        return next;
      });
      setExpandedCommentsGameId(template.id);
      patchTemplateLocal(template.id, { commentCount: result.commentCount });
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal mengirim komentar");
    } finally {
      setSubmittingCommentIds(current => {
        const next = { ...current };
        delete next[template.id];
        return next;
      });
    }
  }

  function canDeleteGameComment(template: GameTemplate, comment: GameComment): boolean {
    return GAME_HALL_COMMENTS_ENABLED && template.source === "community" && (comment.authorId === account.id || template.authorId === account.id);
  }

  function requestDeleteGameComment(template: GameTemplate, comment: GameComment): void {
    if (!canDeleteGameComment(template, comment)) return;
    setCommentDeleteTarget({ template, comment });
  }

  function clearCommentPressTimer(): void {
    if (commentPressTimerRef.current) {
      clearTimeout(commentPressTimerRef.current);
      commentPressTimerRef.current = null;
    }
  }

  function handleCommentPointerDown(event: React.PointerEvent, template: GameTemplate, comment: GameComment): void {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    commentPressPosRef.current = { x: event.clientX, y: event.clientY };
    commentPressTriggeredRef.current = false;
    clearCommentPressTimer();
    commentPressTimerRef.current = setTimeout(() => {
      commentPressTriggeredRef.current = true;
      const point = commentPressPosRef.current ?? { x: event.clientX, y: event.clientY };
      const menuWidth = 168;
      const x = Math.min(Math.max(point.x, menuWidth / 2 + 12), window.innerWidth - menuWidth / 2 - 12);
      const y = Math.max(point.y - 16, 64);
      setCommentMenu({ template, comment, x, y });
      commentPressTimerRef.current = null;
    }, 480);
  }

  function handleCommentPointerMove(event: React.PointerEvent): void {
    const start = commentPressPosRef.current;
    if (!start) return;
    if (Math.abs(event.clientX - start.x) > 10 || Math.abs(event.clientY - start.y) > 10) {
      clearCommentPressTimer();
    }
  }

  function handleCommentPointerEnd(): void {
    commentPressPosRef.current = null;
    clearCommentPressTimer();
  }

  async function handleCopyGameComment(comment: GameComment): Promise<void> {
    setCommentMenu(null);
    try {
      await navigator.clipboard.writeText(comment.content);
      showNotice("success", "Komentar telah disalin");
    } catch {
      showNotice("error", "Gagal menyalin");
    }
  }

  async function confirmDeleteGameComment(): Promise<void> {
    const target = commentDeleteTarget;
    if (!target || deletingCommentIds[target.comment.id]) return;
    setDeletingCommentIds(current => ({ ...current, [target.comment.id]: true }));
    try {
      const result = await deleteGameComment({ commentId: target.comment.id });
      const deletedIds = result.deletedIds.length > 0 ? result.deletedIds : [target.comment.id];
      const deletedSet = new Set(deletedIds);
      setCommentsByGame(current => ({
        ...current,
        [target.template.id]: (current[target.template.id] ?? []).filter(comment => !deletedSet.has(comment.id)),
      }));
      setCommentReplyTargets(current => {
        const replyTarget = current[target.template.id];
        if (!replyTarget || !deletedSet.has(replyTarget.id)) return current;
        const next = { ...current };
        delete next[target.template.id];
        return next;
      });
      patchTemplateLocal(target.template.id, { commentCount: result.commentCount });
      setCommentDeleteTarget(null);
      showNotice("success", deletedIds.length > 1 ? "Komentar dan balasan telah dihapus" : "Komentar telah dihapus");
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal menghapus komentar");
    } finally {
      setDeletingCommentIds(current => {
        const next = { ...current };
        delete next[target.comment.id];
        return next;
      });
    }
  }

  async function handleBridgeRequest(action: string, payload: unknown): Promise<unknown> {
    if (!runtimeGame) throw new Error("Game belum dimulai.");
    const template = runtimeGame.templateSnapshot;
    const characters = loadCharacters();
    const characterById = new Map(characters.map(character => [character.id, character]));
    const assignments = runtimeAssignments;
    const map = assignmentMap(assignments);
    const ensureAdvancedAccess = () => {
      if (!template.allowExternalControl || !advancedAllowed) {
        throw new Error("Game ini belum memperoleh izin game lanjutan, tidak dapat membaca paket karakter, memanggil model, atau menulis memori game.");
      }
    };

    if (action.startsWith("room.") || action.startsWith("cloud.")) {
      const namespace = `game:${template.id}`;

      if (action.startsWith("cloud.")) {
        const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
        const cloudAction = action.slice("cloud.".length);
        if (cloudAction === "report") {
          const reportId = String(record.id ?? "").trim();
          if (!reportId) throw new Error("cloud.report kekurangan id.");
          await submitContentReport({
            contentType: "online_doc",
            contentId: reportId,
            reason: String(record.reason ?? "").slice(0, 500),
          });
          return true;
        }
        if (!["put", "get", "list", "update", "delete", "takeRandom"].includes(cloudAction)) {
          throw new Error(`Aksi cloud tidak dikenal: ${action}`);
        }
        const response = await onlineCloudApi({
          action: cloudAction,
          namespace,
          collection: record.collection,
          id: record.id,
          data: record.data,
          sortKey: record.sortKey,
          limit: record.limit,
          mine: record.mine,
          orderBy: record.orderBy,
        });
        if (cloudAction === "list") return response.docs;
        if (cloudAction === "delete") return { deleted: response.deleted === true };
        return response.doc ?? null;
      }

      const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
      const publicRoomInfo = (connection: OnlineRoomConnection) => ({
        id: connection.info.id,
        code: connection.info.code,
        title: connection.info.title,
        maxPlayers: connection.info.maxPlayers,
        meta: connection.info.meta,
        hostUserId: connection.info.hostUserId,
        hostName: connection.info.hostName,
        isHost: connection.info.isHost,
        selfUserId: connection.selfUserId,
        selfName: connection.selfName,
        players: connection.players(),
      });
      const current = gameRoomRef.current && !gameRoomRef.current.isClosed ? gameRoomRef.current : null;

      if (action === "room.create" || action === "room.join") {
        if (current) {
          current.leave();
          gameRoomRef.current = null;
        }
        const events = {
          onMessage: (message: { from: { userId: string; name: string }; payload: unknown; sentAt: number }) => {
            postGameEvent("room.message", { from: message.from, payload: message.payload, sentAt: message.sentAt });
          },
          onPlayers: (players: unknown[]) => postGameEvent("room.players", { players }),
          onState: (roomState: Record<string, unknown>) => postGameEvent("room.state", { state: roomState }),
          onClosed: (reason: string) => {
            gameRoomRef.current = null;
            postGameEvent("room.closed", { reason });
          },
        };
        const connection = action === "room.create"
          ? await OnlineRoomConnection.create({
            namespace,
            title: typeof record.title === "string" ? record.title : template.title.slice(0, 80),
            maxPlayers: Number(record.maxPlayers ?? 8) || 8,
            meta: record.meta && typeof record.meta === "object" && !Array.isArray(record.meta)
              ? record.meta as Record<string, unknown>
              : {},
          }, events)
          : await OnlineRoomConnection.join({ namespace, code: String(record.code ?? "") }, events);
        gameRoomRef.current = connection;
        return publicRoomInfo(connection);
      }

      if (action === "room.current") {
        return current ? { ...publicRoomInfo(current), state: current.state() } : null;
      }
      if (action === "room.leave") {
        if (current) {
          current.leave();
          gameRoomRef.current = null;
        }
        return { ok: true };
      }
      if (!current) throw new Error("Tidak ada ruangan multiplayer yang terhubung saat ini, silakan room.create atau room.join terlebih dahulu.");
      if (action === "room.report") {
        await submitContentReport({
          contentType: "online_room",
          contentId: current.info.id,
          reason: String(record.reason ?? "").slice(0, 500),
        });
        return true;
      }
      if (action === "room.send") {
        await current.send(record.payload ?? null);
        return { ok: true };
      }
      if (action === "room.setState") {
        const roomState = record.state ?? record.data;
        if (!roomState || typeof roomState !== "object" || Array.isArray(roomState)) throw new Error("room.setState membutuhkan objek state.");
        await current.setState(roomState as Record<string, unknown>);
        return { ok: true };
      }
      if (action === "room.getState") return current.state();
      if (action === "room.players") return current.players();
      if (action === "room.kick") {
        await current.kick(String(record.userId ?? ""));
        return { ok: true };
      }
      if (action === "room.close") {
        await current.close();
        gameRoomRef.current = null;
        return { ok: true };
      }
      throw new Error(`Aksi multiplayer tidak dikenal: ${action}`);
    }

    if (action === "listAvailableCharacters") {
      return characters.map(character => ({
        id: character.id,
        name: character.name,
        avatar: character.avatar || "",
        subtitle: character.personality?.split(/\n/)[0]?.slice(0, 42) || "",
      }));
    }

    if (action === "getRoleSlots") return template.roleSlots;

    if (action === "getPlayerProfile") {
      const identity = resolveUserIdentity(undefined, "game");
      return {
        name: identity?.name?.trim() || state.displayName || "Pemain",
      };
    }

    if (action === "setTitleBar") {
      setRuntimeTitleBar(normalizeRuntimeTitleBarConfig(payload));
      return { ok: true };
    }

    if (action === "submitRoleAssignments") {
      const nextAssignments = normalizeAssignmentPayload(payload, template.roleSlots, characters);
      setRuntimeAssignments(nextAssignments);
      setRuntimeStage("game");
      if (!isPreviewGame(runtimeGame.localId)) {
        setState(saveGameRoleAssignments(runtimeGame.localId, nextAssignments));
        setState(markGamePlayed(runtimeGame.localId));
      }
      return { ok: true };
    }

    if (action === "cancelRoleSelection" || action === "closeGame") {
      closeRuntime();
      return { ok: true };
    }

    if (action === "getRolePackage") {
      ensureAdvancedAccess();
      const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
      const target = String(record.target || "");
      const mode: GameRolePackageMode = record.mode === "full" ? "full" : "light";
      const slotCharacters = map.get(target);
      let fromSlot = false;
      let ids: string[] = [];
      if (slotCharacters && slotCharacters.length > 0) {
        fromSlot = true;
        ids = slotCharacters;
      } else if (characters.some(character => character.id === target)) {
        ids = [target];
      }
      if (ids.length === 0) throw new Error(`Slot karakter atau karakter tidak ditemukan: ${target}`);
      const packages = await Promise.all(ids.map(characterId => buildGameRolePackage({
        characterId,
        slotId: fromSlot ? target : undefined,
        mode,
      })));
      return packages.length === 1 ? packages[0] : packages;
    }

    if (action === "callLLM") {
      ensureAdvancedAccess();
      const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
      const messages = parseBridgeMessages(record.messages);
      const requestedCharacterId = typeof record.characterId === "string" ? record.characterId : "";
      const fallbackCharacterId = requestedCharacterId
        || assignments.flatMap(item => item.characterIds)[0]
        || undefined;
      return await callGameLLM({ messages, characterId: fallbackCharacterId });
    }

    if (action === "callGlobalLLM") {
      ensureAdvancedAccess();
      const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
      const messages = parseBridgeMessages(record.messages);
      return await callGameLLM({ messages });
    }

    if (action === "recordGameEvent") {
      ensureAdvancedAccess();
      if (isPreviewGame(runtimeGame.localId)) {
        return { ok: true, recorded: 0, preview: true };
      }
      const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
      const summary = typeof record.summary === "string" ? record.summary.trim() : "";
      if (!summary) throw new Error("recordGameEvent membutuhkan summary.");
      const rawCharacterIds = Array.isArray(record.characterIds)
        ? record.characterIds
        : typeof record.characterId === "string"
          ? [record.characterId]
          : [];
      const characterIds = [...new Set(rawCharacterIds.map(id => String(id || "").trim()).filter(Boolean))];
      if (characterIds.length === 0) throw new Error("recordGameEvent membutuhkan minimal satu ID karakter.");
      const unknownIds = characterIds.filter(id => !characterById.has(id));
      if (unknownIds.length > 0) throw new Error(`recordGameEvent tidak dapat menemukan karakter: ${unknownIds.join(", ")}`);
      const playerIdentity = resolveUserIdentity(undefined, "game");
      const playerName = playerIdentity?.name?.trim() || state.displayName || "Pemain";
      let nextState: GameState | null = null;
      let recorded = 0;
      for (const characterId of characterIds) {
        const character = characterById.get(characterId);
        if (!character) continue;
        const result = recordGameProjectionEvent({
          localGameId: runtimeGame.localId,
          remoteTemplateId: runtimeGame.remoteTemplateId,
          templateTitle: String(record.title || template.title || "Game Tanpa Judul"),
          characterId,
          characterName: character.name,
          playerName,
          summary,
        });
        nextState = result.state;
        if (result.entry) {
          recorded += 1;
          try {
            incrementEventCounter(characterId);
            maybeRunSummarization(characterId, character.name)
              .catch(err => console.warn("[GameHub] Summarization check failed:", err));
          } catch (err) {
            console.warn("[GameHub] Memory counter failed:", err);
          }
        }
      }
      if (nextState) setState(nextState);
      return { ok: true, recorded };
    }

    if (action === "saveGame") {
      const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
      if (isPreviewGame(runtimeGame.localId)) {
        previewGameSaveRef.current = record.data ?? null;
        return { ok: true };
      }
      setState(saveGameSave(runtimeGame.localId, record.data ?? null));
      return { ok: true };
    }

    if (action === "loadGame") return isPreviewGame(runtimeGame.localId)
      ? previewGameSaveRef.current
      : loadGameSave(runtimeGame.localId);

    throw new Error(`Aksi bridge game tidak dikenal: ${action}`);
  }

  function openInstalledGameDetails(item: GameInstalledItem): void {
    const latestTemplate = catalog.find(template => template.id === item.remoteTemplateId);
    openTemplateDetails(latestTemplate ?? item.templateSnapshot);
  }

  function renderCollectionGame(item: GameInstalledItem, compact = false) {
    const template = item.templateSnapshot;
    const hasCover = Boolean(template.coverImage);
    return (
      <button
        key={item.localId}
        type="button"
        className={compact ? "game-collection-mini" : "game-recent-card"}
        onClick={() => openInstalledGameDetails(item)}
      >
        <div className={`${compact ? "game-collection-mini-cover" : "game-recent-cover"} ${hasCover ? "has-image" : ""}`}>
          {hasCover ? <img src={template.coverImage} alt="" /> : <ImageIcon size={compact ? 18 : 24} />}
        </div>
        <div>
          <strong>{template.title}</strong>
          <span>{compact ? `@${displayGameAuthorName(template.authorName)}` : `${item.playCount > 0 ? `Dimainkan ${item.playCount} kali` : "Belum dimulai"}`}</span>
        </div>
      </button>
    );
  }

  function renderGameRecord(entry: GameProjectionEntry, index: number) {
    const item = state.installedGames.find(game => game.localId === entry.localGameId)
      ?? state.installedGames.find(game => game.remoteTemplateId === entry.remoteTemplateId);
    const template = item?.templateSnapshot;
    const title = template?.title || entry.templateTitle || "Game Tanpa Judul";
    const hasCover = Boolean(template?.coverImage);
    const menuOpen = recordMenuId === entry.id;
    return (
      <div key={entry.id} className={`game-play-record-card ${menuOpen ? "is-menu-open" : ""}`} style={{ animationDelay: `${index * 0.04}s` }}>
        <button
          type="button"
          className="game-play-record-main"
          onClick={() => {
            setRecordMenuId(null);
            if (item) {
              openInstalledGameDetails(item);
              return;
            }
            showNotice("info", "Game ini sudah tidak ada di dalam lemari");
          }}
        >
          <div className={`game-play-record-cover ${hasCover ? "has-image" : ""}`}>
            {hasCover && template?.coverImage ? <img src={template.coverImage} alt="" /> : <FileText size={22} />}
          </div>
          <div className="game-play-record-copy">
            <strong>{title}</strong>
            <p>{entry.characterName} · {formatGameRelativeTime(entry.timestamp, relativeNow)}</p>
            <span>{entry.summary}</span>
          </div>
        </button>
        <div className="game-collection-menu game-play-record-menu">
          <button
            type="button"
            aria-label={`Aksi catatan ${title}`}
            onClick={() => {
              setCollectionMenuId(null);
              setStudioMenuId(null);
              setRecordMenuId(menuOpen ? null : entry.id);
            }}
          >
            <MoreHorizontal size={17} />
          </button>
          {menuOpen ? (
            <div className="game-collection-menu-pop">
              <button
                type="button"
                className="is-danger"
                onClick={() => deleteGameRecord(entry.id)}
              >
                Hapus
              </button>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  function renderLibraryCollection(collection: GameLibraryCollection, index: number) {
    const open = activeCollectionId === collection.id;
    const menuOpen = collectionMenuId === collection.id;
    const updatedText = collection.updatedAt ? `Diperbarui ${formatGameDate(collection.updatedAt)}` : "Belum ada game";
    return (
      <div key={collection.id} className={`game-collection-item ${menuOpen ? "is-menu-open" : ""}`} style={{ animationDelay: `${index * 0.04}s` }}>
        <div className={`game-collection-folder ${open ? "is-open" : ""}`}>
          <button
            type="button"
            className="game-collection-folder-main"
            onClick={() => {
              setCollectionMenuId(null);
              if (collection.games.length === 0) {
                showNotice("info", "Tidak ada game di dalam lemari ini~");
                return;
              }
              setActiveCollectionId(open ? "" : collection.id);
            }}
          >
            <div
              className="game-collection-thumb"
              style={{ background: `linear-gradient(135deg, ${collection.colorA}, ${collection.colorB})` }}
            >
              <Folder size={24} fill="currentColor" fillOpacity={0.26} />
              <span>{collection.count}</span>
            </div>
            <div>
              <strong>{collection.name}</strong>
              <p>{collection.count} favorit · {updatedText}</p>
            </div>
          </button>
          <div className="game-collection-menu">
            <button
              type="button"
              aria-label={`Aksi ${collection.name}`}
              onClick={() => setCollectionMenuId(menuOpen ? null : collection.id)}
            >
              <MoreHorizontal size={17} />
            </button>
            {menuOpen ? (
              <div className="game-collection-menu-pop">
                <button
                  type="button"
                  className="is-danger"
                  onClick={() => requestDeleteCollectionFolder(collection)}
                >
                  Hapus
                </button>
              </div>
            ) : null}
          </div>
        </div>
        {open && collection.games.length > 0 ? (
          <div className="game-collection-preview">
            {collection.games.slice(0, 3).map(item => renderCollectionGame(item, true))}
          </div>
        ) : null}
      </div>
    );
  }

  function collectionHasTemplate(collection: GameLibraryCollection, templateId: string): boolean {
    if (collection.id === DEFAULT_GAME_COLLECTION_ID) return installedTemplateIds.has(templateId);
    return state.collectionFolders.some(folder => folder.id === collection.id && folder.gameIds.includes(templateId));
  }

  function renderGameCard(template: GameTemplate, index = 0) {
    const hasCover = Boolean(template.coverImage);
    const authorName = displayGameAuthorName(template.authorName);
    const installed = installedTemplateIds.has(template.id);
    const displayTags = gameDisplayTags(template);
    return (
      <article key={template.id} className="game-discover-card">
        <button type="button" className="game-discover-main" onClick={() => openTemplateDetails(template)}>
          <div className={`game-discover-cover game-discover-cover--${index % 4} ${hasCover ? "has-image" : ""}`}>
            {hasCover ? (
              <img src={template.coverImage} alt="" />
            ) : (
              <ImageIcon className="game-discover-placeholder-icon" size={28} aria-hidden="true" />
            )}
            {displayTags[0] ? <span>{displayTags[0]}</span> : null}
          </div>
          <div className="game-discover-body">
            <strong>{template.title}</strong>
            <p>{gameDisplayDescription(template)}</p>
            <div className="game-discover-foot">
              <div>
                <span><Heart size={10} />{template.likeCount}</span>
                {GAME_HALL_COMMENTS_ENABLED ? <span><MessageCircle size={10} />{template.commentCount}</span> : null}
                <span><Archive size={10} />{template.favoriteCount}</span>
              </div>
              <em>@{authorName}</em>
            </div>
          </div>
        </button>
        <button
          type="button"
          className={`game-discover-favorite ${installed ? "is-installed" : ""}`}
          aria-label={installed ? "Hapus dari lemari koleksi" : "Tambahkan ke lemari kecil"}
          aria-pressed={installed}
          onClick={() => toggleTemplateLibrary(template)}
        >
          <Heart size={12} fill={installed ? "currentColor" : "none"} />
        </button>
      </article>
    );
  }

  function renderCollectionPickerModal(template: GameTemplate) {
    return (
      <div className="game-modal" role="presentation" onClick={closeCollectionPicker}>
        <section
          className="game-modal-card game-modal-card--collection-picker"
          role="dialog"
          aria-modal="true"
          aria-label="Pilih kategori favorit"
          onClick={event => event.stopPropagation()}
        >
          <div className="game-modal-head">
            <div>
              <span>COLLECTION</span>
              <strong>Masukkan ke kategori mana?</strong>
            </div>
            <button type="button" aria-label="Tutup" onClick={closeCollectionPicker}>
              <X size={18} />
            </button>
          </div>
          <div className="game-collection-picker-list" aria-label="Daftar kategori favorit">
            {libraryCollections.map(collection => {
              const included = collectionHasTemplate(collection, template.id);
              return (
                <button
                  key={collection.id}
                  type="button"
                  disabled={included}
                  onClick={() => void addTemplateToLibrary(template, collection.id)}
                >
                  <span style={{ background: `linear-gradient(135deg, ${collection.colorA}, ${collection.colorB})` }}>
                    <Folder size={17} fill="currentColor" fillOpacity={0.24} />
                  </span>
                  <div>
                    <strong>{collection.name}</strong>
                    <p>{included ? "Sudah ada di kategori ini" : `${collection.count} favorit`}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      </div>
    );
  }

  function handleStudioCardKeyDown(event: React.KeyboardEvent<HTMLElement>, action: () => void): void {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    action();
  }

  function renderPublishedStudioCard(template: GameTemplate, index: number) {
    const menuId = `published:${template.id}`;
    const menuOpen = studioMenuId === menuId;
    return (
      <article
        key={template.id}
        className={`game-studio-list-card game-studio-list-card--published ${menuOpen ? "is-menu-open" : ""}`}
        role="button"
        tabIndex={0}
        style={{ animationDelay: `${index * 0.06}s` }}
        onClick={() => void editPublished(template)}
        onKeyDown={event => handleStudioCardKeyDown(event, () => { void editPublished(template); })}
      >
        <div className="game-studio-list-icon">
          <Send size={18} strokeWidth={2.5} />
        </div>
        <div className="game-studio-list-copy">
          <div>
            <strong>{template.title}</strong>
            <span>Dipublikasikan</span>
          </div>
          <time>{formatGameDate(template.updatedAt)}</time>
        </div>
        <div className="game-studio-card-menu">
          <button
            type="button"
            aria-label="Buka menu aksi"
            onClick={event => {
              event.stopPropagation();
              setStudioMenuId(current => current === menuId ? null : menuId);
            }}
          >
            <MoreHorizontal size={17} />
          </button>
          {menuOpen ? (
            <div className="game-studio-card-menu-pop" onClick={event => event.stopPropagation()}>
              <button type="button" onClick={() => { setStudioMenuId(null); void editPublished(template); }}>Edit</button>
              <button type="button" onClick={() => { setStudioMenuId(null); openTemplateDetails(template); }}>Lihat Detail</button>
              <button type="button" onClick={() => { setStudioMenuId(null); void exportPublishedGameFile(template); }}>Ekspor File</button>
              <button type="button" className="is-danger" onClick={() => { setStudioMenuId(null); void deletePublished(template); }}>Hapus</button>
            </div>
          ) : null}
        </div>
      </article>
    );
  }

  function renderDraftStudioCard(item: GameHallDraft, index: number) {
    const menuId = `draft:${item.id}`;
    const menuOpen = studioMenuId === menuId;
    return (
      <article
        key={item.id}
        className={`game-studio-list-card game-studio-list-card--draft ${menuOpen ? "is-menu-open" : ""}`}
        role="button"
        tabIndex={0}
        style={{ animationDelay: `${index * 0.06}s` }}
        onClick={() => editDraft(item)}
        onKeyDown={event => handleStudioCardKeyDown(event, () => editDraft(item))}
      >
        <div className="game-studio-list-icon">
          <Pencil size={18} strokeWidth={2.5} />
        </div>
        <div className="game-studio-list-copy">
          <div>
            <strong>{item.title}</strong>
            {item.importedFrom
              ? <span data-pub="no">Karya katalog · Tidak dapat dipublikasikan</span>
              : <span data-pub={item.publishedTemplateId ? "yes" : "no"}>{item.publishedTemplateId ? "Dipublikasikan" : "Belum dipublikasikan"}</span>}
            {item.publishedTemplateId && item.hasUnpublishedChanges ? <i className="game-dirty-hint">Ada perubahan belum dipublikasikan</i> : null}
          </div>
          <time>{formatGameDate(item.updatedAt)}</time>
        </div>
        <div className="game-studio-card-menu">
          <button
            type="button"
            aria-label="Buka menu aksi"
            onClick={event => {
              event.stopPropagation();
              setStudioMenuId(current => current === menuId ? null : menuId);
            }}
          >
            <MoreHorizontal size={17} />
          </button>
          {menuOpen ? (
            <div className="game-studio-card-menu-pop" onClick={event => event.stopPropagation()}>
              <button type="button" onClick={() => { setStudioMenuId(null); editDraft(item); }}>Edit</button>
              <button type="button" onClick={() => { setStudioMenuId(null); void exportDraftFile(item); }}>Ekspor File</button>
              <button type="button" className="is-danger" onClick={() => { setStudioMenuId(null); deleteDraft(item.id); }}>Hapus</button>
            </div>
          ) : null}
        </div>
      </article>
    );
  }

  function renderGameCommentItem(template: GameTemplate, item: GameCommentDisplayItem) {
    const { comment, replyTargetName, visualDepth } = item;
    const replyToComment = () => {
      setCommentReplyTargets(current => ({ ...current, [template.id]: comment }));
      setExpandedCommentsGameId(template.id);
    };
    return (
      <div key={comment.id} className="game-comment-thread" data-depth={visualDepth}>
        <div className="game-comment">
          <div className="game-comment-avatar">
            {comment.authorAvatar ? <img src={comment.authorAvatar} alt="" /> : <span>{initials(comment.authorName)}</span>}
          </div>
          <div
            className="game-comment-body"
            role="button"
            tabIndex={0}
            aria-label={`Balas komentar ${comment.authorName}`}
            onPointerDown={event => handleCommentPointerDown(event, template, comment)}
            onPointerMove={handleCommentPointerMove}
            onPointerUp={handleCommentPointerEnd}
            onPointerCancel={handleCommentPointerEnd}
            onClick={event => {
              if (commentPressTriggeredRef.current) {
                commentPressTriggeredRef.current = false;
                event.preventDefault();
                return;
              }
              replyToComment();
            }}
            onKeyDown={event => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              replyToComment();
            }}
          >
            <div className="game-comment-meta">
              <strong>{comment.authorName}</strong>
              {replyTargetName ? (
                <>
                  <span className="game-comment-reply-label">membalas</span>
                  <strong className="game-comment-reply-target">{replyTargetName}</strong>
                </>
              ) : null}
            </div>
            <p>{comment.content}</p>
            <div className="game-comment-actions">
              <time dateTime={comment.createdAt}>{formatGameRelativeTime(comment.createdAt, relativeNow)}</time>
              <button
                type="button"
                className="game-comment-reply-btn"
                aria-label={`Balas ${comment.authorName}`}
                onClick={event => {
                  event.stopPropagation();
                  replyToComment();
                }}
              >
                Balas
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  function renderTemplateDetailPage(template: GameTemplate) {
    const comments = commentsByGame[template.id] ?? [];
    const commentItems = flattenGameCommentTree(comments);
    const installed = installedTemplateIds.has(template.id);
    const canComment = GAME_HALL_COMMENTS_ENABLED && template.source === "community";
    const commentsExpanded = expandedCommentsGameId === template.id;
    const authorName = displayGameAuthorName(template.authorName);
    const displayTags = gameDisplayTags(template);
    return (
      <section className="game-detail-page" aria-label="Detail game">
        <article className="game-detail-card game-modal-card--detail">
          <div className="game-modal-author">
            <div className="game-avatar">
              {template.authorAvatar ? <img src={template.authorAvatar} alt="" /> : <span>{initials(authorName)}</span>}
            </div>
            <div>
              <strong>{authorName}</strong>
              <time dateTime={template.updatedAt}>{formatGameRelativeTime(template.updatedAt, relativeNow)}</time>
            </div>
          </div>
          <div className="game-modal-head">
            <div className="game-modal-head-top">
              <span>{GAME_DECORATIVE_CODE}</span>
            </div>
            <div className="game-modal-title-row">
              <strong>{template.title}</strong>
              <button type="button" className={`game-modal-title-action ${installed ? "is-primary" : ""}`} onClick={() => void handleTemplatePrimaryAction(template)}>
                {installed ? <><Play size={12} fill="currentColor" strokeWidth={2.4} />Mulai Game</> : <><Plus size={12} strokeWidth={2.6} />Tambah ke Lemari Kecil</>}
              </button>
            </div>
          </div>
          {gameDisplayDescription(template) ? <p className="game-modal-note">{gameDisplayDescription(template)}</p> : null}
          <div className={`game-modal-cover ${template.coverImage ? "has-image" : ""}`}>
            {template.coverImage ? <img src={template.coverImage} alt="" /> : <ImageIcon size={28} />}
          </div>
          {displayTags.length > 0 ? (
            <div className="game-modal-tags">
              {displayTags.map(tag => <span key={tag}>#{tag}</span>)}
            </div>
          ) : null}
          {template.source === "community" ? (
            <button
              type="button"
              className="game-detail-report-link"
              style={{ border: "none", background: "none", color: "var(--text-tertiary, #999)", fontSize: 11, alignSelf: "flex-end", padding: "2px 4px", cursor: "pointer" }}
              onClick={() => {
                void submitContentReport({
                  contentType: "game",
                  contentId: template.id,
                  preview: `${template.title} — ${gameDisplayDescription(template) || ""}`.slice(0, 200),
                  ownerId: template.authorId || "",
                  ownerName: template.authorName || "",
                })
                  .then(() => showNotice("success", "Telah dilaporkan, admin akan segera menanganinya"))
                  .catch(err => showNotice("error", err instanceof Error ? err.message : "Gagal melaporkan"));
              }}
            >
              Laporkan game ini
            </button>
          ) : null}
          {GAME_HALL_COMMENTS_ENABLED ? (
            <div className={`game-comments game-comments--modal ${commentsExpanded ? "is-open" : ""}`}>
              <div className="game-modal-subhead">
                <strong>Komentar</strong>
                <button type="button" onClick={() => toggleTemplateComments(template)} disabled={!canComment}>
                  <span>{canComment ? `${template.commentCount} komentar` : "Game bawaan belum mendukung komentar"}</span>
                  {canComment ? <ChevronDown size={14} /> : null}
                </button>
              </div>
              {commentsExpanded ? (
                <>
                  {canComment && commentsLoadingId === template.id ? <div className="game-comments-empty">Memuat komentar…</div> : null}
                  {canComment && commentsLoadingId !== template.id && comments.length === 0 ? <div className="game-comments-empty">Belum ada komentar.</div> : null}
                  {commentItems.map(item => renderGameCommentItem(template, item))}
                </>
              ) : null}
            </div>
          ) : null}
        </article>
      </section>
    );
  }

  function renderTemplateDetailBottomBar(template: GameTemplate) {
    const liked = Boolean(template.likedByMe || state.likedGameIds.includes(template.id));
    const installed = installedTemplateIds.has(template.id);
    const canComment = GAME_HALL_COMMENTS_ENABLED && template.source === "community";
    const commentsExpanded = expandedCommentsGameId === template.id;
    const replyTarget = commentReplyTargets[template.id];
    const submittingComment = Boolean(submittingCommentIds[template.id]);
    return (
      <div className="game-detail-bottom-bar">
        {GAME_HALL_COMMENTS_ENABLED ? (
          canComment ? (
            <div className="game-detail-bottom-input">
              {replyTarget ? (
                <button
                  type="button"
                  className="game-reply-target-pill"
                  aria-label="Batalkan balasan"
                  onClick={() => setCommentReplyTargets(current => {
                    const next = { ...current };
                    delete next[template.id];
                    return next;
                  })}
                >
                  <span>Balas @{replyTarget.authorName}</span>
                  <X size={12} strokeWidth={2.6} />
                </button>
              ) : null}
              <input
                value={commentDrafts[template.id] || ""}
                maxLength={300}
                placeholder={replyTarget ? `Balas @${replyTarget.authorName}...` : "Tulis komentar..."}
                onChange={event => setCommentDrafts(current => ({ ...current, [template.id]: event.target.value }))}
                onKeyDown={event => {
                  if (event.key === "Enter" && !submittingComment) void submitComment(template);
                }}
              />
              {(commentDrafts[template.id] || "").trim() ? (
                <button
                  type="button"
                  className={submittingComment ? "is-loading" : ""}
                  disabled={submittingComment}
                  aria-busy={submittingComment}
                  aria-label={submittingComment ? "Mengirim komentar" : "Kirim komentar"}
                  onClick={() => void submitComment(template)}
                >
                  {submittingComment ? <span className="game-comment-send-spinner" aria-hidden="true" /> : "Kirim"}
                </button>
              ) : null}
            </div>
          ) : (
            <div className="game-detail-bottom-input is-disabled" aria-disabled="true">Game bawaan belum mendukung komentar</div>
          )
        ) : null}
        <div className="game-detail-bottom-actions" aria-label="Data interaksi">
          <button type="button" className={liked ? "is-active" : ""} onClick={() => void toggleLike(template)} aria-label="Suka">
            <Heart size={21} strokeWidth={1.8} fill={liked ? "currentColor" : "none"} />
            <span>{template.likeCount}</span>
          </button>
          <button type="button" className={installed ? "is-active" : ""} onClick={() => toggleTemplateLibrary(template)} aria-pressed={installed} aria-label="Favorit">
            <Archive size={21} strokeWidth={1.8} />
            <span>{template.favoriteCount}</span>
          </button>
          {GAME_HALL_COMMENTS_ENABLED ? (
            <button type="button" className={commentsExpanded ? "is-active" : ""} onClick={() => toggleTemplateComments(template)} disabled={!canComment} aria-label="Komentar">
              <MessageCircle size={21} strokeWidth={1.8} />
              <span>{template.commentCount}</span>
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  const runtimeAllowExternal = Boolean(runtimeGame?.templateSnapshot.allowExternalControl && advancedAllowed);
  const headerTitle = selectedTemplate
    ? "Game · Detail Game"
    : creatorPageOpen
    ? editingTemplate
      ? "Game · Edit Game"
      : editingDraftId
        ? "Game · Edit Draf"
        : "Game · Mulai Sebuah Cerita"
    : mainView === "studio"
      ? "Game · Studio Kreasi"
      : mainView === "library"
        ? "Game · Saya"
        : "Game · Pusat Game";
  const runtimeBackButtonStyle: CSSProperties = {
    background: runtimeTitleBar.buttonBackground,
    color: runtimeTitleBar.buttonColor,
    borderColor: runtimeTitleBar.buttonBorderColor,
    borderRadius: runtimeTitleBar.buttonRadius,
    boxShadow: runtimeTitleBar.buttonShadow,
    opacity: runtimeTitleBar.iconOpacity,
  };

  return (
    <div className="game-hub-root">
      <header className="game-hub-header">
        <button
          type="button"
          aria-label={selectedTemplate ? "Kembali ke halaman sebelumnya" : creatorPageOpen ? "Kembali ke studio kreasi" : "Kembali ke layar utama"}
          onClick={selectedTemplate ? closeTemplateDetails : creatorPageOpen ? closeCreatorPage : onClose}
        >
          <ChevronLeft size={22} strokeWidth={2.5} />
        </button>
        <div>
          <strong>{headerTitle}</strong>
        </div>
        {creatorPageOpen ? (
          <span className="game-header-spacer" aria-hidden="true" />
        ) : (
          <button
            type="button"
            className={communityLoading ? "is-spinning" : ""}
            aria-label={selectedTemplate ? "Segarkan detail game" : "Segarkan pusat game"}
            onClick={() => void loadCommunityGames(true)}
            disabled={communityLoading}
          >
            <RefreshCw size={21} strokeWidth={2.3} />
          </button>
        )}
      </header>

      <main className={`game-hub-scroll ${creatorPageOpen || selectedTemplate ? "game-hub-scroll--page" : ""} ${selectedTemplate ? "game-hub-scroll--detail" : ""}`}>
        {selectedTemplate ? renderTemplateDetailPage(selectedTemplate) : null}

        {!selectedTemplate && !creatorPageOpen && mainView === "hall" ? (
          <section className="game-hero game-hero--hall">
            <div className="game-search">
              <input
                value={hallSearch}
                placeholder="Cari game, kreator, atau tag"
                onChange={event => setHallSearch(event.target.value)}
              />
              <button type="button" aria-label="Cari game" onClick={() => void loadCommunityGames(true)}>
                <Search size={16} />
              </button>
            </div>
            <div
              className="game-category-row"
              aria-label="Kategori game"
              data-active-index={Math.max(0, GAME_CATEGORY_FILTERS.indexOf(hallCategory))}
            >
              {GAME_CATEGORY_FILTERS.map(category => (
                <button
                  key={category}
                  type="button"
                  className={hallCategory === category ? "is-active" : ""}
                  onClick={() => setHallCategory(category)}
                >
                  {category}
                </button>
              ))}
            </div>
          </section>
        ) : null}

        {!selectedTemplate && mainView === "hall" ? (
          <section className="game-grid">
            <div className="game-section-head">
              <Gamepad2 size={16} />
              <span>Rekomendasi Hari Ini</span>
              <b>{filteredCatalog.length}</b>
            </div>
            {filteredCatalog.length === 0 ? (
              <div className="game-empty">Pusat game masih kosong nih~</div>
            ) : filteredCatalog.map((template, index) => renderGameCard(template, index))}
          </section>
        ) : null}

        {!selectedTemplate && mainView === "library" ? (
          <section className="game-list">
            <div className="game-library-head">
              <h2>Lemari Saya</h2>
              <button
                type="button"
                className="game-soft-pill-button"
                onClick={() => {
                  setNewCollectionName("");
                  setNewCollectionOpen(true);
                }}
              >
                <Plus size={13} />
                Kategori Baru
              </button>
            </div>
            <div className="game-collection-list" aria-label="Daftar folder favorit">
              {libraryCollections.map(renderLibraryCollection)}
            </div>
            <div className="game-recent-played">
              <div className="game-recent-head">
                <h2><Clock size={14} />Terakhir Dimainkan</h2>
                <span>{recentPlayedGames.length} game</span>
              </div>
              {recentPlayedGames.length === 0 ? (
                <div className="game-empty">Belum ada game di lemari koleksi yang pernah dimulai.</div>
              ) : (
                <div className="game-recent-row">
                  {recentPlayedGames.slice(0, 8).map(item => renderCollectionGame(item))}
                </div>
              )}
            </div>
            <div className="game-play-records">
              <div className="game-recent-head">
                <h2><FileText size={14} />Catatan Terbaru</h2>
                <span>{recentGameEvents.length} catatan</span>
              </div>
              {recentGameEvents.length === 0 ? (
                <div className="game-empty">Belum ada catatan balasan dari game mini</div>
              ) : (
                <div className="game-play-record-list" aria-label="Catatan game terbaru">
                  {recentGameEvents.map(renderGameRecord)}
                </div>
              )}
            </div>
          </section>
        ) : null}

        {!selectedTemplate && mainView === "studio" ? (
          <section className="game-studio">
            {!creatorPageOpen ? (
              <>
              <section className="game-workshop-profilebar" aria-label="Profil studio kreasi">
                <div className="game-workshop-profile-avatar">
                  {state.avatarUrl ? <img src={state.avatarUrl} alt="" /> : <span>{initials(state.displayName)}</span>}
                </div>
                <div className="game-workshop-profile-main">
                  <div className="game-workshop-profile-top">
                    <strong>{state.displayName}</strong>
                    <button type="button" className="game-soft-pill-button game-profile-edit-pill" onClick={openProfileEditor}>
                      <Pencil size={13} />
                      Edit Profil
                    </button>
                  </div>
                  <div className="game-workshop-profile-stats" aria-label="Statistik kreasi">
                    <span>Draf <b>{drafts.length}</b></span>
                    <i aria-hidden="true" />
                    <span>Dipublikasikan <b>{publishedGames.length}</b></span>
                    <i aria-hidden="true" />
                    <span>Favorit <b>{publishedFavoriteTotal}</b></span>
                  </div>
                </div>
              </section>

              <div className="game-studio-tabs" role="tablist" aria-label="Manajemen publikasi game" data-active-index={studioMode === "drafts" ? 0 : 1}>
                <button type="button" className={studioMode === "drafts" ? "is-active" : ""} onClick={() => setStudioMode("drafts")}>Kotak Draf</button>
                <button type="button" className={studioMode === "published" ? "is-active" : ""} onClick={() => setStudioMode("published")}>Dipublikasikan</button>
              </div>

              {studioMode === "published" ? (
                publishedGames.length === 0 ? (
                  <div className="game-empty">Belum ada game yang dipublikasikan.</div>
                ) : (
                  <div className="game-published-list">
                    {publishedGames.map(renderPublishedStudioCard)}
                  </div>
                )
              ) : null}

              {studioMode === "drafts" ? (
                drafts.length === 0 ? (
                  <div className="game-empty">Belum ada draf yang disimpan.</div>
                ) : (
                  <div className="game-published-list">
                    {drafts.map(renderDraftStudioCard)}
                  </div>
                )
              ) : null}

              </>
            ) : null}

            {creatorPageOpen ? (
              <>
                {editingTemplate ? (
                  <div className="game-editing-banner">
                    <span>MODIFYING</span>
                    <strong>{editingTemplate.title}</strong>
                    <button type="button" onClick={closeCreatorPage}>Batalkan Perubahan</button>
                  </div>
                ) : null}
                {editingDraftId && !editingTemplate ? (
                  <div className="game-drafting-title">
                    <span>DRAFTING</span>
                    <strong>{draft.title.trim() || drafts.find(item => item.id === editingDraftId)?.title || "Draf Tanpa Judul"}</strong>
                  </div>
                ) : null}
                <div className="game-studio-panel">
                  <h3>Panduan Pembuatan</h3>
                  <p className="game-studio-hint">Lihat panduan lengkapnya, lalu berikan bersama ide game kamu kepada asisten kreasi. Setelah menghasilkan satu file HTML utuh, unggah atau tempelkan ke bawah ini untuk mempublikasikannya.</p>
                  <div className="game-studio-actions">
                    <button type="button" className="game-soft-wide-button" onClick={() => setCreatorGuideOpen(open => !open)}>
                      <FileText size={14} />
                      {creatorGuideOpen ? "Tutup Panduan Pembuatan" : "Lihat Panduan Pembuatan"}
                    </button>
                  </div>
                  {creatorGuideOpen ? (
                    <div className="game-guide-box">
                      <textarea className="game-guide-text" value={GAME_CREATOR_GUIDE_MD} rows={16} readOnly spellCheck={false} />
                      <div className="game-studio-actions game-guide-actions">
                        <button type="button" className="game-soft-wide-button" onClick={() => void copyCreatorGuide()}><Copy size={14} /> Salin Teks Lengkap</button>
                      </div>
                    </div>
                  ) : null}
                </div>
                <div className="game-studio-panel">
                  <h3>Profil Game</h3>
                  <label>Judul Game<input value={draft.title} onChange={event => updateDraft("title", event.target.value)} /></label>
                  <div className="game-meta-row">
                    <label className="game-play-note-field">Catatan Bermain<textarea value={draft.playNote} rows={6} placeholder="Tulis panduan untuk pemain, rekomendasi cara bermain, atau hal yang perlu diperhatikan layaknya unggahan. Teks ini akan tampil di kartu daftar dan halaman detail game." onChange={event => updateDraft("playNote", event.target.value)} /></label>
                    <div className="game-cover-field">
                      <span>Sampul Game</span>
                      <div className={`game-cover-frame ${draft.coverImage ? "has-image" : ""}`}>
                        <div className="game-cover-preview-window">
                          {draft.coverImage ? (
                            <img src={draft.coverImage} alt="" />
                          ) : (
                            <button
                              type="button"
                              className="game-cover-upload"
                              onClick={() => coverFileInputRef.current?.click()}
                            >
                              <Upload size={14} />
                              Unggah Sampul
                            </button>
                          )}
                        </div>
                        {draft.coverImage ? (
                          <button
                            type="button"
                            className="game-cover-remove"
                            aria-label="Hapus sampul game"
                            onClick={() => setCoverDeleteConfirmOpen(true)}
                          >
                            <X size={15} strokeWidth={3} />
                          </button>
                        ) : null}
                      </div>
                      <input
                        ref={coverFileInputRef}
                        className="game-file-input"
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        aria-label="Unggah sampul game"
                        onChange={event => {
                          const file = event.currentTarget.files?.[0] ?? null;
                          event.currentTarget.value = "";
                          void uploadCoverFile(file);
                        }}
                      />
                    </div>
                  </div>
                  <div className="game-tag-picker" role="group" aria-label="Tag game">
                    <span>Tag</span>
                    <div>
                      {GAME_ALLOWED_TAGS.map(tag => {
                        const active = parseAllowedGameTags(draft.tagsText).includes(tag);
                        return (
                          <button
                            key={tag}
                            type="button"
                            className={active ? "is-active" : ""}
                            aria-pressed={active}
                            onClick={() => toggleDraftTag(tag)}
                          >
                            #{tag}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
                <div className="game-studio-panel">
                  <h3>HTML Satu File</h3>
                  <p className="game-studio-hint">Dapat langsung mengunggah file HTML lengkap atau menempelkannya secara manual.</p>
                  <input
                    ref={htmlFileInputRef}
                    className="game-file-input"
                    type="file"
                    accept=".html,.htm,.json,text/html,application/json"
                    aria-label="Unggah file HTML atau draf"
                    onChange={event => {
                      const file = event.currentTarget.files?.[0] ?? null;
                      event.currentTarget.value = "";
                      void uploadGameHtmlFile(file);
                    }}
                  />
                  <div className="game-html-import">
                    <button type="button" className="game-soft-wide-button" onClick={() => htmlFileInputRef.current?.click()}><Upload size={14} /> Unggah HTML / Draf</button>
                  </div>
                  <textarea value={draft.gameHtml} rows={18} spellCheck={false} onChange={event => updateDraft("gameHtml", event.target.value)} />
                </div>
                <div className="game-studio-panel game-anonymous-section">
                  <h3>Publikasi Anonim</h3>
                  <label className="game-studio-check game-studio-switch game-anonymous-publish">
                    <input
                      type="checkbox"
                      checked={publishAnonymously}
                      onChange={event => setPublishAnonymously(event.target.checked)}
                    />
                    <span>
                      <strong>Publikasi Anonim</strong>
                      <em>Jika dicentang, publikasi kali ini akan tampil sebagai anonim dan tidak menggunakan nama panggilan serta avatar dari studio kreasi.</em>
                    </span>
                  </label>
                </div>
                <div className="game-studio-panel">
                  <h3>Izin Game Lanjutan</h3>
                  <label className="game-studio-check game-studio-switch game-advanced-permission-switch">
                    <input type="checkbox" checked={draft.allowExternalControl} onChange={event => updateDraft("allowExternalControl", event.target.checked)} />
                    <span>
                      <strong>Aktifkan Izin Game Lanjutan</strong>
                      <em>Aktifkan jika HTML perlu membaca paket karakter, memanggil model, atau menulis memori game. Penerima akan melihat konfirmasi risiko setiap kali memulai game.</em>
                    </span>
                  </label>
                </div>
                <div className="game-studio-panel game-publish-actions-panel">
                  <div className="game-studio-actions">
                    <button type="button" onClick={localTestDraft}><Play size={14} /> Uji Lokal</button>
                    <button type="button" onClick={saveDraft}><Archive size={14} /> Simpan Draf</button>
                    <button type="button" className="is-primary" disabled={publishing || Boolean(editingImportedFrom)}
                      title={editingImportedFrom ? "Karya yang diimpor dari katalog hanya dapat diuji secara lokal" : undefined}
                      onClick={() => void publishDraft()}>
                      <Send size={14} />
                      {editingImportedFrom ? "Karya Katalog · Tidak Dapat Dipublikasikan" : publishing ? "Menyinkronkan" : editingTemplate ? "Simpan Perubahan" : editingDraftLinked ? "Perbarui Publikasi" : "Publikasikan Bersama"}
                    </button>
                  </div>
                  {editingImportedFrom && (
                    <p className="game-studio-hint">Ini adalah karya yang diimpor dari katalog, dapat diuji secara lokal dan diubah untuk dipakai sendiri, tetapi tidak dapat dipublikasikan ke pusat game bersama.</p>
                  )}
                </div>
                {/* 角色槽位属于旧的模板级选人通路（现行做法是游戏 HTML 内自行选人），
                    入口不再对新草稿开放；仅在编辑已带槽位的存量作品时显示以保持兼容。 */}
                {parseGameRoleSlots(draft.roleSlotsText).length > 0 ? (
                  <details className="game-advanced-details" open={advancedStudioOpen} onToggle={event => setAdvancedStudioOpen(event.currentTarget.open)}>
                    <summary>Pengaturan Lanjutan: Slot Karakter & Halaman Pemilihan Terpisah (Kompatibilitas Versi Lama)</summary>
                    <div className="game-studio-panel">
                      <h3>JSON Slot Karakter</h3>
                      <p className="game-studio-hint">Karya ini menggunakan mekanisme slot karakter versi lama, kemampuan edit tetap dipertahankan di sini. Jika dikosongkan menjadi [], akan beralih ke pemilihan karakter di dalam game.</p>
                      <textarea value={draft.roleSlotsText} rows={10} spellCheck={false} onChange={event => updateDraft("roleSlotsText", event.target.value)} />
                    </div>
                    <div className="game-studio-panel">
                      <h3>HTML Pemilihan Karakter Terpisah</h3>
                      <p className="game-studio-hint">Hanya digunakan apabila slot karakter di atas tidak kosong.</p>
                      <textarea value={draft.pickerHtml} rows={12} spellCheck={false} onChange={event => updateDraft("pickerHtml", event.target.value)} />
                    </div>
                  </details>
                ) : null}
              </>
            ) : null}
          </section>
        ) : null}
      </main>

      {!selectedTemplate && !creatorPageOpen && mainView === "studio" ? (
        <button type="button" className="game-studio-fab" aria-label="Buat game baru" onClick={openCreatorPage}>
          <Plus size={26} strokeWidth={2.6} />
        </button>
      ) : null}

      {!selectedTemplate && !creatorPageOpen ? (
        <nav className="game-bottom-nav" aria-label="Navigasi game">
          <div className="game-bottom-tabs" data-active-index={Math.max(0, GAME_MAIN_TABS.findIndex(tab => tab.id === mainView))}>
            {GAME_MAIN_TABS.map(tab => {
              const Icon = tab.icon;
              const active = mainView === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  className={active ? "is-active" : ""}
                  onClick={() => setMainView(tab.id)}
                >
                  <Icon size={20} strokeWidth={active ? 2.6 : 2.2} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      ) : null}

      {selectedTemplate ? renderTemplateDetailBottomBar(selectedTemplate) : null}

      {notice ? (
        <div key={notice.id} className={`game-toast game-toast--${notice.tone}`} role="status">
          {notice.text}
        </div>
      ) : null}

      {collectionPickerTemplate ? renderCollectionPickerModal(collectionPickerTemplate) : null}

      {profileEditorOpen ? (
        <div className="game-modal" role="presentation" onClick={closeProfileEditor}>
          <section
            className="game-modal-card game-modal-card--profile-editor"
            role="dialog"
            aria-modal="true"
            aria-label="Edit profil"
            onClick={event => event.stopPropagation()}
          >
            <div className="game-modal-head">
              <div>
                <span>PROFILE</span>
              </div>
              <button type="button" aria-label="Tutup" disabled={profileSaving} onClick={closeProfileEditor}>
                <X size={18} />
              </button>
            </div>
            <div className="game-profile-editor">
              <input
                ref={avatarFileInputRef}
                className="game-file-input"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                aria-label="Unggah avatar"
                onChange={event => {
                  const file = event.currentTarget.files?.[0] ?? null;
                  event.currentTarget.value = "";
                  void uploadProfileEditorAvatar(file);
                }}
              />
              <button
                type="button"
                className={`game-profile-editor-avatar ${profileDraftAvatar ? "has-image" : ""}`}
                onClick={() => avatarFileInputRef.current?.click()}
              >
                {profileDraftAvatar ? <img src={profileDraftAvatar} alt="" /> : <span>{initials(profileDraftName || state.displayName)}</span>}
                <em>Unggah Avatar</em>
              </button>
              <label>
                <span>Nama Panggilan</span>
                <input
                  value={profileDraftName}
                  maxLength={40}
                  placeholder="Masukkan nama panggilan di pusat game"
                  onChange={event => setProfileDraftName(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === "Enter") void saveProfileEditor();
                  }}
                />
              </label>
            </div>
            <div className="game-modal-actions">
              <button type="button" disabled={profileSaving} onClick={closeProfileEditor}>Batal</button>
              <button type="button" className="is-primary" disabled={profileSaving} onClick={() => void saveProfileEditor()}>
                {profileSaving ? "Menyimpan" : "Simpan"}
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {coverDeleteConfirmOpen ? (
        <div
          className="game-modal"
          role="presentation"
          onClick={() => setCoverDeleteConfirmOpen(false)}
        >
          <section
            className="game-modal-card game-modal-card--cover-delete"
            role="dialog"
            aria-modal="true"
            aria-label="Hapus sampul game"
            onClick={event => event.stopPropagation()}
          >
            <div className="game-modal-head">
              <div>
                <span>DELETE</span>
                <strong>Hapus gambar ini?</strong>
              </div>
              <button type="button" aria-label="Tutup" onClick={() => setCoverDeleteConfirmOpen(false)}>
                <X size={18} />
              </button>
            </div>
            <p className="game-delete-copy">Setelah dihapus, tampilan akan kembali ke sampul default.</p>
            <div className="game-modal-actions">
              <button type="button" onClick={() => setCoverDeleteConfirmOpen(false)}>Batal</button>
              <button type="button" className="is-danger" onClick={confirmDeleteCoverImage}>Konfirmasi Hapus</button>
            </div>
          </section>
        </div>
      ) : null}

      {communityErrorDialog ? (
        <div className="game-modal" role="presentation" onClick={() => setCommunityErrorDialog(null)}>
          <section
            className="game-modal-card"
            role="alertdialog"
            aria-modal="true"
            aria-label="Gagal menyinkronkan ke cloud"
            onClick={event => event.stopPropagation()}
          >
            <div className="game-modal-head">
              <div>
                <span>SYNC</span>
                <strong>Gagal menyinkronkan ke cloud</strong>
              </div>
              <button type="button" aria-label="Tutup" onClick={() => setCommunityErrorDialog(null)}>
                <X size={18} />
              </button>
            </div>
            <p className="game-delete-copy">{communityErrorDialog}</p>
            <p className="game-delete-copy">Draf lokal, konten terpasang, dan pengujian lokal tidak terpengaruh; jika instans mandiri belum mengonfigurasi katalog cloud, konten lokal dapat digunakan melalui 'Impor File'.</p>
            <div className="game-modal-actions">
              <button type="button" onClick={() => setCommunityErrorDialog(null)}>Mengerti</button>
            </div>
          </section>
        </div>
      ) : null}

      {commentMenu ? (
        <div
          className="game-comment-menu-overlay"
          role="presentation"
          onPointerDown={() => setCommentMenu(null)}
        >
          <div
            className="game-comment-menu"
            role="menu"
            style={{ left: commentMenu.x, top: commentMenu.y }}
            onPointerDown={event => event.stopPropagation()}
          >
            <button
              type="button"
              role="menuitem"
              className="game-comment-menu-btn"
              onClick={() => void handleCopyGameComment(commentMenu.comment)}
            >
              Salin
            </button>
            {canDeleteGameComment(commentMenu.template, commentMenu.comment) ? (
              <button
                type="button"
                role="menuitem"
                className="game-comment-menu-btn is-danger"
                onClick={() => {
                  const { template, comment } = commentMenu;
                  setCommentMenu(null);
                  requestDeleteGameComment(template, comment);
                }}
              >
                Hapus
              </button>
            ) : null}
            <button
              type="button"
              role="menuitem"
              className="game-comment-menu-btn"
              onClick={() => {
                const { comment } = commentMenu;
                setCommentMenu(null);
                void submitContentReport({
                  contentType: "game_comment",
                  contentId: comment.id,
                  preview: comment.content.slice(0, 200),
                  ownerId: comment.authorId || "",
                  ownerName: comment.authorName || "",
                })
                  .then(() => showNotice("success", "Telah dilaporkan, admin akan segera menanganinya"))
                  .catch(err => showNotice("error", err instanceof Error ? err.message : "Gagal melaporkan"));
              }}
            >
              Laporkan
            </button>
          </div>
        </div>
      ) : null}

      {commentDeleteTarget ? (
        <div
          className="game-modal"
          role="presentation"
          onClick={() => setCommentDeleteTarget(null)}
        >
          <section
            className="game-modal-card game-modal-card--comment-delete"
            role="dialog"
            aria-modal="true"
            aria-label="Hapus komentar"
            onClick={event => event.stopPropagation()}
          >
            <div className="game-modal-head">
              <div>
                <span>DELETE</span>
                <strong>Hapus komentar ini?</strong>
              </div>
              <button type="button" aria-label="Tutup" onClick={() => setCommentDeleteTarget(null)}>
                <X size={18} />
              </button>
            </div>
            <p className="game-delete-copy">
              Setelah dihapus, komentar tidak akan tampil lagi di bawah game ini.
              {(commentsByGame[commentDeleteTarget.template.id] ?? []).some(item => item.parentId === commentDeleteTarget.comment.id)
                ? " Balasan di bawah komentar ini juga akan ikut dihapus."
                : ""}
            </p>
            <div className="game-modal-actions">
              <button type="button" onClick={() => setCommentDeleteTarget(null)}>Batal</button>
              <button
                type="button"
                className="is-danger"
                disabled={Boolean(deletingCommentIds[commentDeleteTarget.comment.id])}
                onClick={() => void confirmDeleteGameComment()}
              >
                {deletingCommentIds[commentDeleteTarget.comment.id] ? "Menghapus" : "Konfirmasi Hapus"}
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {deleteCollectionTarget ? (
        <div
          className="game-modal"
          role="presentation"
          onClick={() => setDeleteCollectionTarget(null)}
        >
          <section
            className="game-modal-card game-modal-card--delete-collection"
            role="dialog"
            aria-modal="true"
            aria-label="Hapus kategori folder favorit"
            onClick={event => event.stopPropagation()}
          >
            <div className="game-modal-head">
              <div>
                <span>DELETE</span>
                <strong>Hapus kategori folder favorit?</strong>
              </div>
              <button type="button" aria-label="Tutup" onClick={() => setDeleteCollectionTarget(null)}>
                <X size={18} />
              </button>
            </div>
            <p className="game-delete-copy">
              Hapus kategori folder favorit “{deleteCollectionTarget.name}” beserta game di dalamnya?
              {deleteCollectionTarget.games.length > 0 ? ` Setelah dikonfirmasi, ${deleteCollectionTarget.games.length} game juga akan dihapus dari lemari koleksi.` : ""}
            </p>
            <div className="game-modal-actions">
              <button type="button" onClick={() => setDeleteCollectionTarget(null)}>Batal</button>
              <button type="button" className="is-danger" onClick={confirmDeleteCollectionFolder}>Yakin Hapus</button>
            </div>
          </section>
        </div>
      ) : null}

      {collectionDeleteBlockedOpen ? (
        <div
          className="game-modal"
          role="presentation"
          onClick={() => setCollectionDeleteBlockedOpen(false)}
        >
          <section
            className="game-modal-card game-modal-card--delete-collection"
            role="dialog"
            aria-modal="true"
            aria-label="Tidak dapat menghapus kategori folder favorit"
            onClick={event => event.stopPropagation()}
          >
            <div className="game-modal-head">
              <div>
                <span>NOTICE</span>
                <strong>Lemari ini tidak dapat dihapus</strong>
              </div>
              <button type="button" aria-label="Tutup" onClick={() => setCollectionDeleteBlockedOpen(false)}>
                <X size={18} />
              </button>
            </div>
            <p className="game-delete-copy">Lemari ini tidak dapat dihapus karena hanya tersisa satu lemari saja~</p>
            <div className="game-modal-actions">
              <button type="button" className="is-primary" onClick={() => setCollectionDeleteBlockedOpen(false)}>Mengerti</button>
            </div>
          </section>
        </div>
      ) : null}

      {newCollectionOpen ? (
        <div
          className="game-modal"
          role="presentation"
          onClick={() => {
            setNewCollectionOpen(false);
            setNewCollectionName("");
          }}
        >
          <section
            className="game-modal-card game-modal-card--collection"
            role="dialog"
            aria-modal="true"
            aria-label="Buat lemari baru"
            onClick={event => event.stopPropagation()}
          >
            <div className="game-modal-head">
              <div>
                <span>NEW COLLECTION</span>
              </div>
              <button
                type="button"
                aria-label="Tutup"
                onClick={() => {
                  setNewCollectionOpen(false);
                  setNewCollectionName("");
                }}
              >
                <X size={18} />
              </button>
            </div>
            <div className="game-collection-create">
              <label>
                <span>Nama Lemari</span>
                <input
                  value={newCollectionName}
                  maxLength={40}
                  placeholder="Misalnya: Mini game kencan"
                  onChange={event => setNewCollectionName(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === "Enter") createCollectionFolder();
                  }}
                />
              </label>
              <p>Setelah dibuat, lemari akan muncul di daftar lemari dan game favorit dapat diatur ke dalamnya nanti.</p>
            </div>
            <div className="game-modal-actions">
              <button
                type="button"
                onClick={() => {
                  setNewCollectionOpen(false);
                  setNewCollectionName("");
                }}
              >
                Batal
              </button>
              <button type="button" className="is-primary" onClick={createCollectionFolder}>Buat Lemari</button>
            </div>
          </section>
        </div>
      ) : null}

      {runtimeGame && runtimeStage ? (
        <div className="game-runtime-layer">
          <section className={`game-runtime-card game-runtime-card--${runtimeStage}`}>
            {runtimeStage === "permission" ? (
              <div className="game-runtime-permission-top">
                <button type="button" aria-label="Kembali" onClick={closeRuntime}>
                  <ChevronLeft size={22} strokeWidth={2.5} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="game-runtime-floating-back"
                aria-label="Kembali"
                onClick={closeRuntime}
                style={runtimeBackButtonStyle}
              >
                <ChevronLeft size={22} strokeWidth={2.5} />
              </button>
            )}

            {runtimeStage === "permission" ? (
              <div className="game-permission">
                <ShieldAlert size={34} />
                <h2>Konfirmasi Izin Game Lanjutan</h2>
                <p>Game ini menggunakan izin game lanjutan, yang berpotensi mengontrol tampilan halaman saat ini, memutar audio, mengakses data halaman lokal, membaca paket prompt karakter yang kamu pilih, serta menulis hasil penting permainan ke memori karakter. Harap jalankan hanya game dari kreator terpercaya.</p>
                <span>Izin kali ini hanya berlaku untuk game yang sedang dibuka; setelah ditutup dan dibuka kembali, sistem akan menanyakan ulang.</span>
                <div className="game-permission-actions">
                  <button type="button" onClick={closeRuntime}>Batal</button>
                  <button type="button" className="is-primary" onClick={confirmAdvancedPermission}>Izinkan dan Lanjutkan</button>
                </div>
              </div>
            ) : null}

            {runtimeStage === "picker" ? (
              <GameIframe
                key={`${runtimeGame.localId}-picker-${advancedAllowed ? "advanced" : "safe"}`}
                title={`${runtimeGame.templateSnapshot.title} Pemilihan Karakter`}
                html={runtimeGame.templateSnapshot.pickerHtml}
                allowExternalControl={runtimeAllowExternal}
                onBridgeRequest={handleBridgeRequest}
              />
            ) : null}

            {runtimeStage === "game" ? (
              <GameIframe
                key={`${runtimeGame.localId}-game-${advancedAllowed ? "advanced" : "safe"}`}
                title={`${runtimeGame.templateSnapshot.title} Game`}
                html={runtimeGame.templateSnapshot.gameHtml}
                allowExternalControl={runtimeAllowExternal}
                onBridgeRequest={handleBridgeRequest}
                registerEventSender={registerGameEventSender}
              />
            ) : null}
          </section>
        </div>
      ) : null}
    </div>
  );
}
