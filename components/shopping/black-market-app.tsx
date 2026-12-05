"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  Check,
  ChevronLeft,
  Copy,
  Eye,
  FileText,
  Pencil,
  Plus,
  MoreHorizontal,
  Download,
  Upload,
  PenLine,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  Trash2,
} from "lucide-react";
import { downloadFile } from "@/lib/download-utils";
import { kvGet, kvSet, registerKvMigration } from "@/lib/kv-db";

import {
  BLACK_MARKET_DAILY_CHECKIN_CREDITS,
  BLACK_MARKET_UPDATED_EVENT,
  copyBlackMarketTheaterToVault,
  discardBlackMarketSceneSession,
  deleteBlackMarketTheaterProjectionEvent,
  deleteBlackMarketOwnedTheater,
  formatShadowCredits,
  getBlackMarketCatalog,
  getBlackMarketSceneSession,
  upsertLocalTestTheater,
  appendBlackMarketSceneMessage,
  loadAllBlackMarketTheaterProjectionEntries,
  loadBlackMarketSceneSessions,
  loadBlackMarketState,
  startBlackMarketSceneSession,
  syncBlackMarketWallet,
  syncOwnedBlackMarketTheaterSnapshot,
  trimBlackMarketSceneMessagesFrom,
  updateBlackMarketSceneMessageAndTrimAfter,
} from "@/lib/black-market-storage";
import {
  expandBlackMarketMacros,
  generateBlackMarketSceneReply,
  summarizeAndRecordBlackMarketScene,
} from "@/lib/black-market-scene-engine";
import {
  checkInBlackMarketCloud,
  deleteBlackMarketTheater,
  fetchBlackMarketTheater,
  fetchPurchasedBlackMarketTheatersCloud,
  fetchBlackMarketTheaters,
  fetchBlackMarketWallet,
  publishBlackMarketTheater,
  purchaseBlackMarketTheaterCloud,
  updateBlackMarketTheater,
} from "@/lib/black-market-client";
import { useAccount } from "@/lib/account-context";
import { loadCharacters } from "@/lib/character-storage";
import type { Character } from "@/lib/character-types";
import { resolveUserIdentity } from "@/lib/settings-storage";
import type { BlackMarketOwnedTheater, BlackMarketRenderRule, BlackMarketSceneSession, BlackMarketState, BlackMarketTheaterProjectionEntry, BlackMarketTheaterTemplate } from "@/lib/black-market-types";
import { IFRAME_ERROR_CAPTURE_SCRIPT } from "@/lib/qa-iframe-error-bridge";

type BlackMarketAppProps = {
  onClose: () => void;
  /** Skenario seperti pratinjau workshop: langsung buka pintu masuk uji coba teater lokal ini setelah dimuat */
  autoOpenLocalId?: string;
};

type BlackMarketTab = "market" | "vault" | "ledger" | "studio";
type BlackMarketStudioMode = "published" | "drafts" | "create";
type BlackMarketPreviewMode = "info" | "opening";
type BlackMarketSceneBusy = "reply" | "summary" | null;
type BlackMarketDeleteTarget =
  | { kind: "owned"; localId: string }
  | { kind: "published"; templateId: string };
type BlackMarketExternalCanvasRequest = "start" | "resume" | null;
type BlackMarketSceneConfirmAction = "return" | "archive" | "restart" | "summary";
type BlackMarketNotice = {
  id: number;
  tone: "success" | "error" | "info";
  text: string;
};

const MARKET_TABS: Array<{ id: BlackMarketTab; label: string }> = [
  { id: "market", label: "Pasar" },
  { id: "vault", label: "Brankas Gelap" },
  { id: "ledger", label: "Mutasi" },
  { id: "studio", label: "Terbitkan" },
];

const BLACK_MARKET_THEATER_FRAME_MIN_HEIGHT = 320;
const BLACK_MARKET_THEATER_FRAME_COLLAPSE_THRESHOLD = 900;
const BLACK_MARKET_THEATER_FRAME_COLLAPSED_HEIGHT = 620;
const BLACK_MARKET_REPLY_FRAME_MIN_HEIGHT = 90;
const BLACK_MARKET_STUDIO_DRAFTS_KEY = "ai_phone_black_market_studio_drafts_v1";
// Daftarkan migrasi localStorage → kv-db: draf versi lama yang ada di localStorage akan ditarik ke kv saat pertama kali masuk
registerKvMigration(BLACK_MARKET_STUDIO_DRAFTS_KEY);
const BLACK_MARKET_STUDIO_TEST_USER_SAMPLE = "Apa sebenarnya yang ingin kamu sembunyikan tadi?";
const BLACK_MARKET_STUDIO_TEST_ASSISTANT_SAMPLE = `*Dia tiba-tiba menggenggam erat ujung lengan bajunya, napasnya tertahan sejenak.*

【Rahasia】Aku memang selalu tahu jawabannya, hanya saja aku tidak ingin kamu mendengarnya kuakui langsung.

\`\`\`html
<style>
  body{margin:0;background:#050608;color:#ecfdf5;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;padding:12px}
  .probe{border:1px solid rgba(0,255,102,.28);padding:12px;background:rgba(0,255,102,.06)}
  button{margin-top:10px;border:1px solid #00ff66;background:transparent;color:#00ff66;padding:8px 10px}
</style>
<div class="probe">
  <b>INTERACTION TEST</b>
  <p>Ini adalah kanvas html di dalam balasan ASSISTANT.</p>
  <button data-action="Terus desak rahasia ini">Terus desak</button>
</div>
\`\`\``;

type TheaterDraft = {
  title: string;
  codeName: string;
  subtitle: string;
  synopsis: string;
  storyText: string;
  tagsText: string;
  price: string;
  authorName: string;
  openingHtml: string;
  allowExternalControl: boolean;
  aiInstruction: string;
  outputContract: string;
  renderRulesText: string;
  renderCss: string;
  memorySummaryPrompt: string;
};

type BlackMarketStudioDraft = {
  id: string;
  title: string;
  draft: TheaterDraft;
  sourceTemplateId?: string;
  sourceTemplateTitle?: string;
  /** Bernilai true jika setelah mengaitkan arsip terbitan, draf disimpan lagi di perangkat ini tapi belum dikirim pembaruannya; dihapus setelah pembaruan terbitan berhasil */
  hasUnpublishedChanges?: boolean;
  /**
   * Penanda sumber: mencatat jalur file di bursa saat diimpor dari bursa sumber daya. Karya orang lain, bisa dipakai di perangkat ini,
   * tapi tidak bisa dinaikkan ke pasar gelap. Akan tetap terbawa saat menyimpan draf, mengekspor, lalu mengimpor lagi, agar asal-usul tidak bisa dihapus.
   */
  importedFrom?: string;
  createdAt: string;
  updatedAt: string;
};

function formatBlackMarketDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function generateBlackMarketFileNumber(): string {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const prefix = letters[Math.floor(Math.random() * letters.length)] || "X";
  const slot = Math.floor(Math.random() * 10);
  const suffix = Date.now().toString(36).slice(-3).toUpperCase();
  return `${prefix}${slot}-${suffix}`;
}

function getBlackMarketFileNumber(template: BlackMarketTheaterTemplate): string {
  return template.fileNumber?.trim() || "AUTO";
}

function isFullBlackMarketTheater(template: BlackMarketTheaterTemplate): boolean {
  return Boolean(template.openingHtml && template.aiInstruction);
}

function escapeSceneHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeRenderHtml(value: string): string {
  return value
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/\son\w+=(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript:/gi, "");
}

function sanitizeRenderCss(value: string): string {
  return value.replace(/<\/?style\b[^>]*>/gi, "").replace(/<\/?script\b[^>]*>/gi, "");
}

function preserveRenderedHtmlSegment(value: string): string {
  return escapeSceneHtml(value).replace(/\n/g, "<br />");
}

function restoreRenderedHtmlMarkers(html: string, renderedSegments: Array<{ marker: string; html: string }>): string {
  let restored = html;
  for (let pass = 0; pass <= renderedSegments.length; pass += 1) {
    let changed = false;
    for (const segment of renderedSegments) {
      if (!restored.includes(segment.marker)) continue;
      restored = restored.split(segment.marker).join(segment.html);
      changed = true;
    }
    if (!changed) break;
  }
  return restored.replace(/\uE000BM_RENDER_\d+\uE000/g, "");
}

type BlackMarketReplySegment =
  | { type: "text"; content: string }
  | { type: "html"; content: string };

function splitBlackMarketReplyContent(content: string): BlackMarketReplySegment[] {
  const segments: BlackMarketReplySegment[] = [];
  const regex = /```html[^\n]*\n([\s\S]*?)```/gi;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(content)) !== null) {
    const before = content.slice(lastIndex, match.index);
    if (before.trim()) segments.push({ type: "text", content: before });
    const html = match[1]?.trim();
    if (html) segments.push({ type: "html", content: html });
    lastIndex = match.index + match[0].length;
  }

  const rest = content.slice(lastIndex);
  if (rest.trim()) segments.push({ type: "text", content: rest });
  return segments.length > 0 ? segments : [{ type: "text", content }];
}

function normalizeRegexFlags(flags: string): string {
  const unique = Array.from(new Set(flags.split("").filter(flag => "dgimsuvy".includes(flag))));
  if (!unique.includes("g")) unique.push("g");
  return unique.join("");
}

function createBlackMarketTheaterFrameSrcDoc(html: string, frameId: string): string {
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

  const bridge = `<style>
html,body{
  overflow:hidden!important;
  -webkit-overflow-scrolling:touch;
  min-height:0!important;
}
</style>
<script>
(function(){
  var frameId = ${JSON.stringify(frameId)};
  function measureHeight(){
    var body = document.body;
    if (!body) return ${BLACK_MARKET_THEATER_FRAME_MIN_HEIGHT};
    var bodyRect = body.getBoundingClientRect();
    var height = bodyRect.height;
    for (var i = 0; i < body.children.length; i++) {
      var child = body.children[i];
      var rect = child.getBoundingClientRect();
      if (rect.width || rect.height) height = Math.max(height, rect.bottom - bodyRect.top);
    }
    return Math.max(Math.ceil(height), ${BLACK_MARKET_THEATER_FRAME_MIN_HEIGHT});
  }
  function sendHeight(){
    var height = measureHeight();
    parent.postMessage({ source: 'black-market-theater-frame', type: 'resize', id: frameId, height: height }, '*');
  }
  function scheduleHeight(){
    requestAnimationFrame(function(){
      sendHeight();
      requestAnimationFrame(sendHeight);
    });
  }
  var existing = window.Theater || {};
  window.Theater = Object.assign({
    startScene: function(payload){ parent.postMessage({ source:'black-market-theater', type:'startScene', payload: payload || {} }, '*'); },
    sendUserAction: function(text){ parent.postMessage({ source:'black-market-theater', type:'sendUserAction', text: text || '' }, '*'); },
    endScene: function(){ parent.postMessage({ source:'black-market-theater', type:'endScene' }, '*'); }
  }, existing);
  window.addEventListener('load', scheduleHeight);
  window.addEventListener('resize', scheduleHeight);
  document.addEventListener('click', scheduleHeight, true);
  document.addEventListener('toggle', scheduleHeight, true);
  document.addEventListener('transitionend', scheduleHeight, true);
  document.addEventListener('animationend', scheduleHeight, true);
  if (window.MutationObserver) {
    new MutationObserver(scheduleHeight).observe(document.documentElement, {
      attributes: true,
      childList: true,
      subtree: true,
      characterData: true
    });
  }
  if (window.ResizeObserver) {
    var ro = new ResizeObserver(scheduleHeight);
    ro.observe(document.documentElement);
    if (document.body) ro.observe(document.body);
  }
  setTimeout(sendHeight, 80);
  setTimeout(sendHeight, 500);
  setTimeout(sendHeight, 1600);
})();
</script>`;

  return /<\/body>/i.test(base) ? base.replace(/<\/body>/i, `${IFRAME_ERROR_CAPTURE_SCRIPT}${bridge}</body>`) : `${base}${IFRAME_ERROR_CAPTURE_SCRIPT}${bridge}`;
}

function createBlackMarketReplyFrameSrcDoc(html: string, frameId: string): string {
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

  const bridge = `<script>
(function(){
  var frameId = ${JSON.stringify(frameId)};
  function measureHeight(){
    var body = document.body;
    if (!body) return ${BLACK_MARKET_REPLY_FRAME_MIN_HEIGHT};
    var bodyRect = body.getBoundingClientRect();
    var height = bodyRect.height;
    for (var i = 0; i < body.children.length; i++) {
      var child = body.children[i];
      var rect = child.getBoundingClientRect();
      if (rect.width || rect.height) height = Math.max(height, rect.bottom - bodyRect.top);
    }
    return Math.max(Math.ceil(height), ${BLACK_MARKET_REPLY_FRAME_MIN_HEIGHT});
  }
  function sendHeight(){
    var height = measureHeight();
    parent.postMessage({ source: 'black-market-reply-canvas', type: 'resize', id: frameId, height: height }, '*');
  }
  function scheduleHeight(){
    requestAnimationFrame(function(){
      sendHeight();
      requestAnimationFrame(sendHeight);
    });
  }
  window.Theater = window.Theater || {
    startScene: function(payload){ parent.postMessage({ source:'black-market-theater', type:'startScene', payload: payload || {} }, '*'); },
    sendUserAction: function(text){ parent.postMessage({ source:'black-market-theater', type:'sendUserAction', text: text || '' }, '*'); },
    endScene: function(){ parent.postMessage({ source:'black-market-theater', type:'endScene' }, '*'); }
  };
  document.addEventListener('click', function(event){
    var target = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
    if (!target) return;
    event.preventDefault();
    parent.postMessage({ source:'black-market-theater', type:'sendUserAction', text: target.getAttribute('data-action') || target.textContent || '' }, '*');
  }, true);
  window.addEventListener('load', scheduleHeight);
  window.addEventListener('resize', scheduleHeight);
  document.addEventListener('click', scheduleHeight, true);
  document.addEventListener('toggle', scheduleHeight, true);
  document.addEventListener('transitionend', scheduleHeight, true);
  document.addEventListener('animationend', scheduleHeight, true);
  if (window.MutationObserver) {
    new MutationObserver(scheduleHeight).observe(document.documentElement, {
      attributes: true,
      childList: true,
      subtree: true,
      characterData: true
    });
  }
  if (window.ResizeObserver) {
    var ro = new ResizeObserver(scheduleHeight);
    ro.observe(document.documentElement);
    if (document.body) ro.observe(document.body);
  }
  setTimeout(sendHeight, 80);
  setTimeout(sendHeight, 500);
  setTimeout(sendHeight, 1600);
})();
</script>`;

  return /<\/body>/i.test(base) ? base.replace(/<\/body>/i, `${IFRAME_ERROR_CAPTURE_SCRIPT}${bridge}</body>`) : `${base}${IFRAME_ERROR_CAPTURE_SCRIPT}${bridge}`;
}

/** Temukan nenek moyang gulir vertikal terdekat (untuk penjangkaran gulir manual saat tinggi iframe berubah) */
function findScrollParent(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node) {
    const style = window.getComputedStyle(node);
    if (/(auto|scroll)/.test(style.overflowY)) return node;
    node = node.parentElement;
  }
  return null;
}

/**
 * Saat tinggi iframe dilaporkan secara asinkron (koreksi 80/500/1600ms setelah dimuat), jika seluruh iframe berada
 * di atas viewport gulir, konten akan terdorong ke bawah dan isi di dalam viewport seketika bergeser ke atas (iOS tidak memiliki scroll anchoring).
 * Di sini scrollTop dikompensasi secara manual agar visual tetap stabil; CSS pendamping sudah mematikan overflow-anchor bawaan,
 * untuk menghindari kompensasi ganda di Chrome. Mengembalikan setter: catat nilai kompensasi lalu perbarui tinggi.
 */
function useAnchoredFrameHeight(
  iframeRef: { current: HTMLIFrameElement | null },
  minHeight: number,
): [number, (next: number) => void] {
  const [height, setHeight] = useState(minHeight);
  const heightRef = useRef(minHeight);
  const pendingAdjustRef = useRef(0);

  const applyHeight = (raw: number) => {
    const next = Math.max(minHeight, Math.round(raw));
    const prev = heightRef.current;
    if (next === prev) return;
    const el = iframeRef.current;
    const scroller = findScrollParent(el);
    if (el && scroller) {
      if (next < prev) {
        // Perlindungan batas bawah: pengecilan akan memperpendek scrollHeight; jika sisa jarak gulir tidak mencukupi,
        // scrollTop akan dibatasi browser dan viewport seketika meloncat—saat itu batalkan pengecilan ini,
        // lalu perketat pada pelaporan berikutnya dari skrip jembatan (setelah meninggalkan bagian bawah).
        const slack = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
        if (prev - next > slack - 4) return;
      }
      const frameBottom = el.getBoundingClientRect().bottom;
      const viewTop = scroller.getBoundingClientRect().top;
      if (frameBottom <= viewTop + 1) pendingAdjustRef.current += next - prev;
    }
    heightRef.current = next;
    setHeight(next);
  };

  useLayoutEffect(() => {
    if (!pendingAdjustRef.current) return;
    const scroller = findScrollParent(iframeRef.current);
    if (scroller) scroller.scrollTop += pendingAdjustRef.current;
    pendingAdjustRef.current = 0;
  });

  return [height, applyHeight];
}

/** Jam terminal (komponen mandiri: mencegah seluruh halaman pasar gelap ikut me-render ulang tiap detik) */
function BlackMarketTerminalClock() {
  const [time, setTime] = useState("00:00:00");
  useEffect(() => {
    const tick = () => {
      const date = new Date();
      const pad = (value: number) => String(value).padStart(2, "0");
      setTime(`${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <>{time}</>;
}

/** Angka latensi tiruan (komponen mandiri: mencegah seluruh halaman me-render ulang tiap 2,6 detik) */
function BlackMarketLatencyMeter() {
  const [latency, setLatency] = useState(147);
  useEffect(() => {
    const timer = window.setInterval(() => {
      setLatency(118 + Math.floor(Math.random() * 74));
    }, 2600);
    return () => window.clearInterval(timer);
  }, []);
  return <>{latency}ms</>;
}

function BlackMarketTheaterHtmlFrame({
  html,
  title,
  allowExternalControl = false,
  collapsible = false,
}: {
  html: string;
  title: string;
  allowExternalControl?: boolean;
  collapsible?: boolean;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [frameId] = useState(() => `bm_theater_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
  const [height, applyHeight] = useAnchoredFrameHeight(iframeRef, BLACK_MARKET_THEATER_FRAME_MIN_HEIGHT);
  const applyHeightRef = useRef(applyHeight);
  applyHeightRef.current = applyHeight;
  const [collapsed, setCollapsed] = useState(false);
  const srcDoc = useMemo(() => createBlackMarketTheaterFrameSrcDoc(html, frameId), [frameId, html]);
  const canCollapse = collapsible && height > BLACK_MARKET_THEATER_FRAME_COLLAPSE_THRESHOLD;
  const displayedHeight = canCollapse && collapsed
    ? Math.min(height, BLACK_MARKET_THEATER_FRAME_COLLAPSED_HEIGHT)
    : height;

  useEffect(() => {
    setCollapsed(false);
  }, [html]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (iframeRef.current && event.source !== iframeRef.current.contentWindow) return;
      const data = event.data;
      if (!data || typeof data !== "object") return;
      const record = data as Record<string, unknown>;
      const isBridgeResize = record.source === "black-market-theater-frame" && record.type === "resize" && record.id === frameId;
      const isLegacyResize = record.source === "black-market-theater" && record.type === "resize";
      if (!isBridgeResize && !isLegacyResize) return;
      const nextHeight = Number(record.height);
      if (!Number.isFinite(nextHeight)) return;
      applyHeightRef.current(nextHeight);
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [frameId]);

  return (
    <div className="cp-black-market-frame-wrap">
      <iframe
        ref={iframeRef}
        title={title}
        className="cp-black-market-preview-frame"
        sandbox={allowExternalControl ? "allow-scripts allow-same-origin" : "allow-scripts"}
        allow="autoplay"
        scrolling="no"
        srcDoc={srcDoc}
        style={{ height: displayedHeight, touchAction: "pan-y" }}
      />
      {canCollapse ? (
        <button
          type="button"
          className="cp-black-market-frame-toggle"
          onClick={() => setCollapsed(value => !value)}
        >
          {collapsed ? "Luaskan Pembuka Lengkap" : "Ciutkan Pembuka"}
        </button>
      ) : null}
    </div>
  );
}

function renderSceneMessageHtml(content: string, template?: BlackMarketTheaterTemplate): string {
  let text = content;
  const renderedSegments: Array<{ marker: string; html: string }> = [];
  if (!template || template.renderRules.length === 0) return escapeSceneHtml(text).replace(/\n/g, "<br />");
  for (const rule of template.renderRules) {
    try {
      const regex = new RegExp(rule.pattern, normalizeRegexFlags(rule.flags));
      text = text.replace(regex, (...args: unknown[]) => {
        const full = String(args[0] ?? "");
        const hasNamedGroups = typeof args[args.length - 1] === "object" && args[args.length - 1] !== null;
        const captureEnd = hasNamedGroups ? args.length - 3 : args.length - 2;
        const captures = args.slice(1, captureEnd).map(value => String(value ?? ""));
        const namedGroups = hasNamedGroups ? args[args.length - 1] as Record<string, unknown> : null;
        let output = rule.template || "<span>$&</span>";
        output = output.replace(/\$&/g, preserveRenderedHtmlSegment(full));
        captures.forEach((capture, index) => {
          output = output.replace(new RegExp(`\\$${index + 1}`, "g"), preserveRenderedHtmlSegment(capture));
        });
        if (namedGroups) {
          output = output.replace(/\$<([^>]+)>/g, (_match, name: string) => preserveRenderedHtmlSegment(String(namedGroups[name] ?? "")));
        }
        const marker = `\uE000BM_RENDER_${renderedSegments.length}\uE000`;
        renderedSegments.push({ marker, html: sanitizeRenderHtml(output) });
        return marker;
      });
    } catch {
      continue;
    }
  }
  const html = escapeSceneHtml(text).replace(/\n/g, "<br />");
  return restoreRenderedHtmlMarkers(html, renderedSegments);
}

function BlackMarketReplyHtmlFrame({ html, title, allowExternalControl = false }: { html: string; title: string; allowExternalControl?: boolean }) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [frameId] = useState(() => `bm_reply_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
  const [height, applyHeight] = useAnchoredFrameHeight(iframeRef, BLACK_MARKET_REPLY_FRAME_MIN_HEIGHT);
  const applyHeightRef = useRef(applyHeight);
  applyHeightRef.current = applyHeight;
  const srcDoc = useMemo(() => createBlackMarketReplyFrameSrcDoc(html, frameId), [frameId, html]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (iframeRef.current && event.source !== iframeRef.current.contentWindow) return;
      const data = event.data;
      if (!data || typeof data !== "object") return;
      const record = data as Record<string, unknown>;
      if (record.source !== "black-market-reply-canvas" || record.type !== "resize" || record.id !== frameId) return;
      const nextHeight = Number(record.height);
      if (!Number.isFinite(nextHeight)) return;
      applyHeightRef.current(nextHeight);
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [frameId]);

  return (
    <iframe
      ref={iframeRef}
      title={title}
      className="cp-black-market-reply-frame"
      sandbox={allowExternalControl ? "allow-scripts allow-same-origin" : "allow-scripts"}
      allow="autoplay"
      srcDoc={srcDoc}
      style={{ height }}
    />
  );
}

function BlackMarketSceneMessageContent({
  content,
  template,
  characterName,
  userName,
  messageId,
  allowExternalControl = false,
}: {
  content: string;
  template: BlackMarketTheaterTemplate;
  characterName: string;
  userName: string;
  messageId: string;
  allowExternalControl?: boolean;
}) {
  const segments = useMemo(() => splitBlackMarketReplyContent(content), [content]);

  return (
    <div className="cp-black-market-scene-message-body">
      {segments.map((segment, index) => {
        if (segment.type === "html") {
          return (
            <BlackMarketReplyHtmlFrame
              key={`${messageId}-html-${index}`}
              title={`Kanvas balasan teater mini ${index + 1}`}
              html={expandBlackMarketMacros(segment.content, characterName, userName)}
              allowExternalControl={allowExternalControl}
            />
          );
        }
        return (
          <div
            key={`${messageId}-text-${index}`}
            className="cp-black-market-scene-text-segment"
            dangerouslySetInnerHTML={{ __html: renderSceneMessageHtml(segment.content, template) }}
          />
        );
      })}
    </div>
  );
}

function resolveOwnedTemplateIds(state: BlackMarketState): Set<string> {
  return new Set(state.ownedTheaters.map(item => item.remoteTemplateId));
}

function createStarterOpeningHtml(title = "Arsip Malam Kustom", codeName = "CUSTOM_THEATER"): string {
  return String.raw`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <style>
    *{box-sizing:border-box}
    html,body{margin:0;background:#050608;color:#ecfdf5;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
    body{min-height:100%;display:grid;place-items:center;padding:18px}
    .card{width:min(100%,360px);background:#080c0a;border:1px solid rgba(82,255,158,.22);padding:18px;box-shadow:0 22px 60px rgba(0,0,0,.42)}
    .label{font-size: calc(10px*var(--app-text-scale,1));color:#52ff9e;letter-spacing:.12em}
    h1{margin:9px 0 4px;font-size: calc(23px*var(--app-text-scale,1));line-height:1}
    p{margin:0;color:#a8b7b0;font:calc(13px*var(--app-text-scale,1))/1.7 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;white-space:pre-wrap}
    button{margin-top:16px;min-height:38px;border:0;background:#52ff9e;color:#050608;font:800 calc(12px*var(--app-text-scale,1)) ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;padding:0 14px;cursor:pointer}
  </style>
</head>
<body>
  <main class="card">
    <div class="label">${codeName} // OPENING CANVAS</div>
    <h1>${title}</h1>
    <p>Tulis di sini alur pembuka, tombol, animasi, dan interaksi yang dilihat {{user}} setelah mengklik “Buka Segel Arsip”.
Makro {{char}} dan {{user}} bisa digunakan; saat segel benar-benar dibuka akan diganti dengan nama karakter saat ini dan nama persona pengguna yang terikat.</p>
    <button onclick="Theater.startScene({custom:true})">Buka Segel Cerita</button>
  </main>
  <script>
    window.Theater = window.Theater || {
      startScene: function(payload){ parent.postMessage({ source:'black-market-theater', type:'startScene', payload: payload || {} }, '*'); },
      sendUserAction: function(text){ parent.postMessage({ source:'black-market-theater', type:'sendUserAction', text: text || '' }, '*'); },
      endScene: function(){ parent.postMessage({ source:'black-market-theater', type:'endScene' }, '*'); }
    };
    parent.postMessage({ source:'black-market-theater', type:'resize', height: document.documentElement.scrollHeight }, '*');
  </script>
</body>
</html>`;
}

function createDefaultDraft(): TheaterDraft {
  const defaultIntro = "Tulis pengantar arsip yang memikat: asal mula peristiwa, situasi pembuka, dan mengapa {{user}} terseret ke dalamnya.";
  return {
    title: "Arsip Malam Tanpa Judul",
    codeName: "CUSTOM_THEATER",
    subtitle: "",
    synopsis: defaultIntro,
    storyText: defaultIntro,
    tagsText: "cerita,interaktif,kustom",
    price: "120",
    authorName: "Penjual Anonim",
    openingHtml: createStarterOpeningHtml(),
    allowExternalControl: false,
    aiInstruction: [
      "【Latar Cerita Saat Ini】{{user}} baru saja membuka segel sebuah arsip malam kustom, dan {{char}} terseret ke dalam cerita ini. Lanjutkan peran berdasarkan alur pembuka.",
      "【Penguncian Status Wajib】Selama saluran malam ini berlangsung, kamu harus mematuhi aturan cerita yang ditetapkan penulis, jangan keluar dari karakter, dan jangan menjelaskan sistem.",
      "【Pemeranan Perilaku】Padukan persona aslimu, hubungan dengan pemain, serta tekanan peristiwa saat ini untuk memberi respons yang memiliki aksi, emosi, dan perkembangan alur.",
      "【Langkah Berikutnya】Tanggapi perkataan yang baru saja diucapkan pemain, lalu dorong cerita ke tahap berikutnya.",
    ].join("\n"),
    outputContract: "Gambarkan aksi dengan diapit *aksi*. Isi batin penting dapat memakai penanda 【Hilang Kendali】 atau 【Rahasia】 agar mudah dirender dengan gaya kustom. Bila butuh balasan interaktif lengkap, dapat mengeluarkan blok kode ```html```, yang akan dirender sebagai kanvas balasan mandiri.",
    renderRulesText: JSON.stringify([
      {
        id: "stage",
        name: "Aksi Panggung",
        pattern: "\\*([^*]{1,160})\\*",
        flags: "g",
        className: "bm-stage-action",
        template: "<span class=\"bm-stage-action\">$1</span>",
      },
      {
        id: "secret",
        name: "Pengungkapan Rahasia",
        pattern: "【Rahasia】\\s*([\\s\\S]*?)(?=\\n?【(?:Hilang Kendali|Rahasia|Reaksi)】|$)",
        flags: "g",
        className: "bm-secret-line",
        template: "<div class=\"bm-secret-line\">$1</div>",
      },
    ], null, 2),
    renderCss: [
      ".bm-stage-action{color:#6b7280;font-style:italic;}",
      ".bm-secret-line{margin:8px 0;padding:10px 12px;background:#111827;color:#f9fafb;font-size: calc(13px*var(--app-text-scale,1));line-height:1.55;}",
    ].join("\n"),
    memorySummaryPrompt: "Ringkas peristiwa penting yang terjadi dalam saluran malam ini, perubahan sikap yang terungkap dari karakter, serta pilihan penting yang dibuat pemain, lalu tuliskan menjadi 1 catatan memori jangka pendek.",
  };
}

function createStudioDraftId(): string {
  return `bm_draft_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeStudioDraftPayload(value: unknown): TheaterDraft {
  const fallback = createDefaultDraft();
  if (!value || typeof value !== "object") return fallback;
  const record = value as Record<string, unknown>;
  return {
    title: String(record.title ?? fallback.title),
    codeName: String(record.codeName ?? fallback.codeName),
    subtitle: String(record.subtitle ?? fallback.subtitle),
    synopsis: String(record.synopsis ?? fallback.synopsis),
    storyText: String(record.storyText ?? fallback.storyText),
    tagsText: String(record.tagsText ?? fallback.tagsText),
    price: String(record.price ?? fallback.price),
    authorName: String(record.authorName ?? fallback.authorName),
    openingHtml: String(record.openingHtml ?? fallback.openingHtml),
    allowExternalControl: record.allowExternalControl === true,
    aiInstruction: String(record.aiInstruction ?? fallback.aiInstruction),
    outputContract: String(record.outputContract ?? fallback.outputContract),
    renderRulesText: String(record.renderRulesText ?? fallback.renderRulesText),
    renderCss: String(record.renderCss ?? fallback.renderCss),
    memorySummaryPrompt: String(record.memorySummaryPrompt ?? fallback.memorySummaryPrompt),
  };
}

function normalizeStudioDraftRecord(value: unknown): BlackMarketStudioDraft | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const id = String(record.id ?? "").trim();
  if (!id) return null;
  const draft = normalizeStudioDraftPayload(record.draft);
  const now = new Date().toISOString();
  return {
    id,
    title: String(record.title ?? draft.title ?? "Draf Tanpa Judul").trim() || "Draf Tanpa Judul",
    draft,
    sourceTemplateId: String(record.sourceTemplateId ?? "").trim() || undefined,
    sourceTemplateTitle: String(record.sourceTemplateTitle ?? "").trim() || undefined,
    hasUnpublishedChanges: record.hasUnpublishedChanges === true ? true : undefined,
    importedFrom: String(record.importedFrom ?? "").trim().slice(0, 400) || undefined,
    createdAt: String(record.createdAt ?? now),
    updatedAt: String(record.updatedAt ?? now),
  };
}

function loadBlackMarketStudioDrafts(): BlackMarketStudioDraft[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed = JSON.parse(kvGet(BLACK_MARKET_STUDIO_DRAFTS_KEY) || "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeStudioDraftRecord)
      .filter((item): item is BlackMarketStudioDraft => Boolean(item))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  } catch {
    return [];
  }
}

function saveBlackMarketStudioDrafts(items: BlackMarketStudioDraft[]): BlackMarketStudioDraft[] {
  const next = items.slice(0, 80).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (typeof window !== "undefined") {
    kvSet(BLACK_MARKET_STUDIO_DRAFTS_KEY, JSON.stringify(next));
  }
  return next;
}

function createDraftFromTemplate(template: BlackMarketTheaterTemplate): TheaterDraft {
  return {
    title: template.title,
    codeName: template.codeName,
    subtitle: template.subtitle,
    synopsis: template.synopsis,
    storyText: template.storyText,
    tagsText: template.tags.join(","),
    price: String(template.price),
    authorName: template.authorName,
    openingHtml: template.openingHtml,
    allowExternalControl: template.allowExternalControl,
    aiInstruction: template.aiInstruction,
    outputContract: template.outputContract,
    renderRulesText: JSON.stringify(template.renderRules, null, 2),
    renderCss: template.renderCss,
    memorySummaryPrompt: template.memorySummaryPrompt,
  };
}

function parseDraftRenderRules(source: string): BlackMarketRenderRule[] {
  const parsed = JSON.parse(source) as unknown;
  if (!Array.isArray(parsed)) throw new Error("Aturan render harus berupa array JSON.");
  return parsed.map((item, index) => {
    if (!item || typeof item !== "object") throw new Error(`Format aturan render ke-${index + 1} salah.`);
    const record = item as Record<string, unknown>;
    const id = String(record.id ?? "").trim();
    const pattern = String(record.pattern ?? "").trim();
    if (!id || !pattern) throw new Error(`Aturan render ke-${index + 1} kekurangan id atau pattern.`);
    return {
      id,
      name: String(record.name ?? "Aturan render").trim().slice(0, 80),
      pattern,
      flags: String(record.flags ?? "g").trim().slice(0, 12) || "g",
      className: String(record.className ?? "bm-render-rule").trim().slice(0, 120) || "bm-render-rule",
      template: String(record.template ?? "<span>$&</span>").trim().slice(0, 2000) || "<span>$&</span>",
    };
  });
}

function createDraftPreviewTemplate(draft: TheaterDraft, renderRules: BlackMarketRenderRule[]): BlackMarketTheaterTemplate {
  return {
    id: "draft_preview",
    title: draft.title || "Arsip Malam Uji Coba",
    codeName: draft.codeName || "DRAFT_PREVIEW",
    fileNumber: "AUTO",
    subtitle: draft.subtitle,
    synopsis: draft.synopsis,
    storyText: draft.storyText,
    tags: draft.tagsText.split(/[,\s，、]+/).map(item => item.trim()).filter(Boolean).slice(0, 8),
    rarity: "common",
    glyph: "◆",
    price: Number(draft.price) || 0,
    authorId: "draft_preview",
    authorName: draft.authorName || "Penjual Anonim",
    source: "local",
    version: 1,
    durationTurns: 8,
    allowExternalControl: draft.allowExternalControl,
    openingHtml: draft.openingHtml,
    aiInstruction: draft.aiInstruction,
    outputContract: draft.outputContract,
    renderRules,
    renderCss: draft.renderCss,
    memorySummaryPrompt: draft.memorySummaryPrompt,
    purchaseCount: 0,
    rating: 0,
    createdAt: "",
    updatedAt: "",
  };
}

export function BlackMarketApp({ onClose, autoOpenLocalId }: BlackMarketAppProps) {
  const { account } = useAccount();
  const [state, setState] = useState<BlackMarketState>(() => loadBlackMarketState());
  const [theaterRecords, setTheaterRecords] = useState<BlackMarketTheaterProjectionEntry[]>(() => loadAllBlackMarketTheaterProjectionEntries());
  const [selectedTab, setSelectedTab] = useState<BlackMarketTab>("market");
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [selectedTemplateMode, setSelectedTemplateMode] = useState<BlackMarketPreviewMode>("info");
  const [notice, setNotice] = useState<BlackMarketNotice | null>(null);
  const [communityTheaters, setCommunityTheaters] = useState<BlackMarketTheaterTemplate[]>([]);
  const [communityLoading, setCommunityLoading] = useState(false);
  const [communityError, setCommunityError] = useState<string | null>(null);
  const [communityErrorDialog, setCommunityErrorDialog] = useState<string | null>(null);
  const dismissedCommunityErrorRef = useRef<string | null>(null);
  const [walletBusy, setWalletBusy] = useState<"sync" | "checkin" | "purchase" | null>(null);
  const [studioMode, setStudioMode] = useState<BlackMarketStudioMode>("published");
  const defaultDraft = useMemo(() => createDefaultDraft(), []);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  // Berisi jalur bursa saat draf yang sedang diedit berasal dari bursa sumber daya, jika tidak maka null. Karya orang lain hanya bisa dipakai di perangkat ini dan tidak bisa dinaikkan.
  const [editingImportedFrom, setEditingImportedFrom] = useState<string | null>(null);
  const [studioDrafts, setStudioDrafts] = useState<BlackMarketStudioDraft[]>(() => loadBlackMarketStudioDrafts());
  const studioDraftFileInputRef = useRef<HTMLInputElement | null>(null);
  const [draft, setDraft] = useState<TheaterDraft>(() => createDefaultDraft());
  const [publishing, setPublishing] = useState(false);
  const [deletingTemplateId, setDeletingTemplateId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BlackMarketDeleteTarget | null>(null);
  const [recordMenuId, setRecordMenuId] = useState<string | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [launchOwnedId, setLaunchOwnedId] = useState<string | null>(null);
  const [launchCharacterId, setLaunchCharacterId] = useState("");
  const [activeScene, setActiveScene] = useState<BlackMarketSceneSession | null>(null);
  const [externalCanvasAllowed, setExternalCanvasAllowed] = useState(false);
  const [externalCanvasRequest, setExternalCanvasRequest] = useState<BlackMarketExternalCanvasRequest>(null);
  const [sceneConfirmAction, setSceneConfirmAction] = useState<BlackMarketSceneConfirmAction | null>(null);
  const [sceneInput, setSceneInput] = useState("");
  const [editingSceneMessageId, setEditingSceneMessageId] = useState<string | null>(null);
  const [sceneBusy, setSceneBusy] = useState<BlackMarketSceneBusy>(null);
  const [studioTestUserMessage, setStudioTestUserMessage] = useState(BLACK_MARKET_STUDIO_TEST_USER_SAMPLE);
  const [studioTestAssistantMessage, setStudioTestAssistantMessage] = useState(BLACK_MARKET_STUDIO_TEST_ASSISTANT_SAMPLE);
  const fullTheaterRequestsRef = useRef<Record<string, Promise<BlackMarketTheaterTemplate>>>({});

  const builtinCatalog = useMemo(() => getBlackMarketCatalog(), []);
  const characters = useMemo(() => loadCharacters(), []);
  const catalog = useMemo(() => {
    const seen = new Set<string>();
    return [...communityTheaters, ...builtinCatalog].filter(item => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }, [builtinCatalog, communityTheaters]);
  const ownedTemplateIds = useMemo(() => resolveOwnedTemplateIds(state), [state]);
  const publishedTheaters = useMemo(
    () => communityTheaters.filter(item => item.authorId === account.id || item.authorId === "local_user"),
    [account.id, communityTheaters],
  );
  const selectedTemplate = useMemo(
    () => catalog.find(item => item.id === selectedTemplateId) ?? null,
    [catalog, selectedTemplateId],
  );
  const launchOwnedTheater = useMemo(
    () => state.ownedTheaters.find(item => item.localId === launchOwnedId) ?? null,
    [launchOwnedId, state.ownedTheaters],
  );
  const selectedOwnedTheater = useMemo(
    () => selectedTemplate ? state.ownedTheaters.find(item => item.remoteTemplateId === selectedTemplate.id) ?? null : null,
    [selectedTemplate, state.ownedTheaters],
  );
  const pendingDeleteOwned = useMemo(
    () => deleteTarget?.kind === "owned"
      ? state.ownedTheaters.find(item => item.localId === deleteTarget.localId) ?? null
      : null,
    [deleteTarget, state.ownedTheaters],
  );
  const pendingDeletePublished = useMemo(
    () => deleteTarget?.kind === "published"
      ? communityTheaters.find(item => item.id === deleteTarget.templateId) ?? null
      : null,
    [deleteTarget, communityTheaters],
  );
  const launchCharacter = useMemo(
    () => characters.find(item => item.id === launchCharacterId) ?? null,
    [characters, launchCharacterId],
  );
  const editingTemplate = useMemo(
    () => editingTemplateId ? communityTheaters.find(item => item.id === editingTemplateId) ?? null : null,
    [communityTheaters, editingTemplateId],
  );
  const editingStudioDraft = useMemo(
    () => editingDraftId ? studioDrafts.find(item => item.id === editingDraftId) ?? null : null,
    [editingDraftId, studioDrafts],
  );
  const resumableLaunchScene = useMemo(() => {
    if (!launchOwnedTheater || !launchCharacterId) return null;
    return loadBlackMarketSceneSessions().find(session =>
      session.localTheaterId === launchOwnedTheater.localId
      && session.characterId === launchCharacterId
      && session.status === "active"
    ) ?? null;
  }, [launchCharacterId, launchOwnedTheater, state]);
  const launchActiveCharacterIds = useMemo(() => {
    if (!launchOwnedTheater) return new Set<string>();
    return new Set(loadBlackMarketSceneSessions()
      .filter(session => session.localTheaterId === launchOwnedTheater.localId && session.status === "active")
      .map(session => session.characterId));
  }, [launchOwnedTheater, state]);
  const draftPreviewRenderRules = useMemo(() => {
    try {
      return parseDraftRenderRules(draft.renderRulesText);
    } catch {
      return [];
    }
  }, [draft.renderRulesText]);
  const draftPreviewTemplate = useMemo(
    () => createDraftPreviewTemplate(draft, draftPreviewRenderRules),
    [draft, draftPreviewRenderRules],
  );

  useEffect(() => {
    const syncState = () => {
      setState(loadBlackMarketState());
      setTheaterRecords(loadAllBlackMarketTheaterProjectionEntries());
    };
    window.addEventListener(BLACK_MARKET_UPDATED_EVENT, syncState);
    return () => window.removeEventListener(BLACK_MARKET_UPDATED_EVENT, syncState);
  }, []);

  useEffect(() => {
    if (!recordMenuId) return undefined;
    const closeRecordMenu = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest(".cp-black-market-record-menu")) return;
      setRecordMenuId(null);
    };
    document.addEventListener("pointerdown", closeRecordMenu);
    return () => document.removeEventListener("pointerdown", closeRecordMenu);
  }, [recordMenuId]);

  useEffect(() => {
    void loadCommunityTheaters();
  }, []);

  useEffect(() => {
    let active = true;
    setWalletBusy("sync");
    Promise.all([fetchBlackMarketWallet(), fetchPurchasedBlackMarketTheatersCloud()])
      .then(([wallet, purchasedTheaters]) => {
        if (!active) return;
        syncBlackMarketWallet(wallet);
        const added = copyPurchasedTheatersToVault(purchasedTheaters);
        if (added > 0) {
          setNotice({ id: Date.now(), tone: "info", text: `Memulihkan ${added} arsip malam yang sudah dibeli` });
        }
      })
      .catch(err => {
        if (!active) return;
        const message = err instanceof Error ? err.message : "Gagal menyinkronkan dompet pasar gelap";
        setNotice({ id: Date.now(), tone: "error", text: message });
      })
      .finally(() => {
        if (active) setWalletBusy(null);
      });
    return () => {
      active = false;
    };
  }, [account.id]);

  // Kegagalan sinkronisasi awan diubah menjadi popup sekali tampil (kesalahan yang sama hanya muncul sekali), tidak lagi berupa banner tetap—saat di-deploy mandiri tanpa awan, antarmuka tetap bersih
  useEffect(() => {
    if (communityError && dismissedCommunityErrorRef.current !== communityError) {
      dismissedCommunityErrorRef.current = communityError;
      setCommunityErrorDialog(communityError);
    }
  }, [communityError]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(null), 2600);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data || typeof data !== "object") return;
      const record = data as Record<string, unknown>;
      if (record.source !== "black-market-theater") return;
      if (record.type === "resize") return;
      if (record.type === "startScene") {
        setNotice({ id: Date.now(), tone: "info", text: activeScene ? "Kanvas pembuka siap, silakan masukkan tindakan Anda." : "Silakan pilih karakter terlebih dahulu lalu masuk ke teater mini." });
      }
      if (record.type === "sendUserAction") {
        const text = String(record.text ?? "").trim();
        if (text) {
          if (activeScene) {
            void handleSceneSubmit(text);
          } else {
            setSceneInput(text);
            setNotice({ id: Date.now(), tone: "info", text: "Tindakan dari kanvas terbaca, silakan pilih karakter untuk masuk ke teater mini." });
          }
        }
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [activeScene, sceneBusy, sceneInput]);

  function showNotice(tone: BlackMarketNotice["tone"], text: string): void {
    setNotice({ id: Date.now(), tone, text });
  }

  async function ensureFullTheaterTemplate(template: BlackMarketTheaterTemplate): Promise<BlackMarketTheaterTemplate> {
    if (template.source !== "community" || isFullBlackMarketTheater(template)) return template;
    const current = communityTheaters.find(item => item.id === template.id);
    if (current && isFullBlackMarketTheater(current)) return current;
    let request = fullTheaterRequestsRef.current[template.id];
    if (!request) {
      request = fetchBlackMarketTheater(template.id).finally(() => {
        delete fullTheaterRequestsRef.current[template.id];
      });
      fullTheaterRequestsRef.current[template.id] = request;
    }
    const fullTemplate = await request;
    setCommunityTheaters(currentTheaters => [fullTemplate, ...currentTheaters.filter(item => item.id !== fullTemplate.id)]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    return fullTemplate;
  }

  function copyPurchasedTheatersToVault(theaters: BlackMarketTheaterTemplate[]): number {
    const known = new Set(loadBlackMarketState().ownedTheaters.map(item => item.remoteTemplateId));
    let added = 0;
    for (const theater of theaters) {
      if (known.has(theater.id)) continue;
      const result = copyBlackMarketTheaterToVault(theater);
      if (result.ok) {
        known.add(theater.id);
        added += 1;
      }
    }
    setState(loadBlackMarketState());
    return added;
  }

  async function restorePurchasedTheatersFromCloud(): Promise<number> {
    const purchased = await fetchPurchasedBlackMarketTheatersCloud();
    return copyPurchasedTheatersToVault(purchased);
  }

  function closeTemplatePreview(): void {
    setSelectedTemplateId(null);
    setSelectedTemplateMode("info");
  }

  function openTemplateInfo(templateId: string): void {
    setSelectedTemplateMode("info");
    setSelectedTemplateId(templateId);
    const template = catalog.find(item => item.id === templateId);
    if (template && template.source === "community" && !isFullBlackMarketTheater(template)) {
      void ensureFullTheaterTemplate(template).catch(err => {
        showNotice("error", err instanceof Error ? err.message : "Gagal memuat detail arsip malam");
      });
    }
  }

  function resolveSceneUserName(character?: Character | null): string {
    if (!character) return "Pengguna";
    return resolveUserIdentity(character.id, "shopping")?.name?.trim()
      || resolveUserIdentity(character.id, "chat")?.name?.trim()
      || "Pengguna";
  }

  function expandForNeutralPreview(text: string): string {
    return expandBlackMarketMacros(text, "Karakter", "Pengguna");
  }

  function isOwnPublishedTemplate(template: BlackMarketTheaterTemplate): boolean {
    return template.authorId === account.id || template.authorId === "local_user";
  }

  function requiresExternalCanvasPermission(item?: BlackMarketOwnedTheater | null): boolean {
    return item?.templateSnapshot.allowExternalControl === true;
  }

  // Skenario seperti pratinjau workshop: saat dibuka dengan autoOpenLocalId, langsung masuk ke pintu uji coba teater tersebut setelah dimuat
  const autoOpenedRef = useRef(false);
  useEffect(() => {
    if (!autoOpenLocalId || autoOpenedRef.current) return;
    const item = loadBlackMarketState().ownedTheaters.find(owned => owned.localId === autoOpenLocalId);
    if (!item) return;
    autoOpenedRef.current = true;
    setSelectedTab("studio");
    setStudioMode("drafts");
    openSceneLauncher(item);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpenLocalId]);

  function openSceneLauncher(item: BlackMarketOwnedTheater): void {
    const existing = loadBlackMarketSceneSessions().find(session =>
      session.localTheaterId === item.localId && session.status === "active"
    );
    setLaunchOwnedId(item.localId);
    setLaunchCharacterId(existing?.characterId || characters[0]?.id || "");
    setExternalCanvasAllowed(false);
    setExternalCanvasRequest(null);
    setActiveScene(null);
    setSceneInput("");
    setSelectedTemplateId(null);
    setSelectedTemplateMode("info");
  }

  function closeSceneLayer(): void {
    setLaunchOwnedId(null);
    setActiveScene(null);
    setExternalCanvasAllowed(false);
    setExternalCanvasRequest(null);
    setSceneConfirmAction(null);
    setSceneInput("");
    setSceneBusy(null);
  }

  function getSceneConfirmMeta(action: BlackMarketSceneConfirmAction): { code: string; title: string; body: string; hint: string; confirmLabel: string; danger?: boolean } {
    if (action === "return") {
      return {
        code: "RETURN_TO_MARKET",
        title: "Kembali ke pasar gelap?",
        body: "Jendela teater mini saat ini akan ditutup, dan sesi teater mini yang belum berakhir akan disimpan sehingga bisa dilanjutkan nanti dari brankas gelap.",
        hint: "Tidak akan ditulis ke memori jangka pendek dan tidak akan menghapus progres saat ini.",
        confirmLabel: "Konfirmasi kembali",
      };
    }
    if (action === "archive") {
      return {
        code: "SAVE_FOR_LATER",
        title: "Lanjutkan nanti?",
        body: "Teater mini saat ini akan disimpan sementara dan kembali ke pasar gelap, lalu bisa dibuka kembali untuk dilanjutkan dari brankas gelap.",
        hint: "Riwayat percakapan saat ini akan disimpan di sesi teater mini lokal.",
        confirmLabel: "Konfirmasi simpan sementara",
      };
    }
    if (action === "restart") {
      return {
        code: "RESTART_SCENE",
        title: "Mulai ulang?",
        body: "Tindakan ini akan membuang sesi teater mini yang belum berakhir saat ini dan memuat ulang pembuka.",
        hint: "Ringkasan yang sudah ditulis ke memori jangka pendek tidak akan dihapus; cerita saat ini yang belum diringkas akan dikosongkan.",
        confirmLabel: "Konfirmasi mulai ulang",
        danger: true,
      };
    }
    return {
      code: "WRITE_MEMORY",
      title: "Akhiri dan tulis ke memori?",
      body: "Ringkasan akan dibuat berdasarkan catatan teater mini saat ini, lalu ditulis ke memori jangka pendek karakter tersebut.",
      hint: "Setelah ditulis, teater mini ini akan ditandai sebagai sudah berakhir.",
      confirmLabel: "Konfirmasi tulis",
    };
  }

  function requestSceneConfirm(action: BlackMarketSceneConfirmAction): void {
    if (!activeScene) return;
    if (action === "restart" && (sceneBusy || activeScene.status === "ended")) return;
    if (action === "summary" && (sceneBusy || activeScene.status === "ended" || activeScene.messages.length === 0)) return;
    setSceneConfirmAction(action);
  }

  function cancelSceneConfirm(): void {
    setSceneConfirmAction(null);
  }

  function confirmSceneAction(): void {
    const action = sceneConfirmAction;
    if (!action) return;
    setSceneConfirmAction(null);
    if (action === "return" || action === "archive") {
      closeSceneLayer();
      return;
    }
    if (action === "restart") {
      handleSceneRestart();
      return;
    }
    void handleSceneSummary();
  }

  function expandForScene(text: string): string {
    const characterName = activeScene?.characterName || launchCharacter?.name || "Karakter";
    const userName = activeScene?.userName || resolveSceneUserName(launchCharacter);
    return expandBlackMarketMacros(text, characterName, userName);
  }

  function activateSceneFromLauncher(): void {
    if (!launchOwnedTheater) return;
    if (!launchCharacter) {
      showNotice("error", "Silakan pilih satu karakter terlebih dahulu.");
      return;
    }
    if (resumableLaunchScene) {
      setActiveScene(resumableLaunchScene);
      showNotice("info", "Melanjutkan teater mini yang belum berakhir");
      return;
    }
    const result = startBlackMarketSceneSession({
      localTheaterId: launchOwnedTheater.localId,
      characterId: launchCharacter.id,
      characterName: launchCharacter.name,
      userName: resolveSceneUserName(launchCharacter),
    });
    setState(result.state);
    if (!result.ok || !result.session) {
      showNotice("error", result.error || "Gagal membuka segel");
      return;
    }
    setActiveScene(result.session);
    showNotice("success", "Segel teater mini telah dibuka");
  }

  function startSceneFromLauncher(): void {
    if (!launchOwnedTheater) return;
    if (!launchCharacter) {
      showNotice("error", "Silakan pilih satu karakter terlebih dahulu.");
      return;
    }
    if (requiresExternalCanvasPermission(launchOwnedTheater) && !externalCanvasAllowed) {
      setExternalCanvasRequest(resumableLaunchScene ? "resume" : "start");
      return;
    }
    activateSceneFromLauncher();
  }

  function confirmExternalCanvasRequest(): void {
    setExternalCanvasAllowed(true);
    setExternalCanvasRequest(null);
    activateSceneFromLauncher();
  }

  function cancelExternalCanvasRequest(): void {
    setExternalCanvasRequest(null);
    showNotice("info", "Pembukaan segel kanvas bebas lanjutan dibatalkan");
  }

  async function copySceneMessage(content: string): Promise<void> {
    try {
      if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(content);
      showNotice("success", "Tersalin");
    } catch {
      showNotice("error", "Gagal menyalin");
    }
  }

  function beginEditSceneUserMessage(message: BlackMarketSceneSession["messages"][number]): void {
    if (!activeScene || activeScene.status !== "active" || message.role !== "user" || sceneBusy) return;
    setEditingSceneMessageId(message.id);
    setSceneInput(message.content);
    showNotice("info", "Setelah diedit dan dikirim, cerita setelah baris ini akan ditulis ulang.");
  }

  async function requestSceneReply(submittedSessionId: string, content: string): Promise<void> {
    setSceneBusy("reply");
    setSceneInput("");
    try {
      const result = await generateBlackMarketSceneReply(submittedSessionId, content);
      setActiveScene(result.session);
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal membuat cerita");
      const restored = getBlackMarketSceneSession(submittedSessionId);
      if (restored) setActiveScene(restored);
    } finally {
      setSceneBusy(null);
    }
  }

  async function handleSceneSubmit(text?: string): Promise<void> {
    const content = (text ?? sceneInput).trim();
    if (!activeScene || activeScene.status !== "active" || !content || sceneBusy) return;
    const submittedSessionId = activeScene.id;

    const editingId = text === undefined ? editingSceneMessageId : null;
    if (editingId) {
      const target = activeScene.messages.find(message => message.id === editingId && message.role === "user");
      if (!target) {
        setEditingSceneMessageId(null);
        showNotice("error", "Tindakan yang ingin diedit tidak ditemukan.");
        return;
      }
      const updated = updateBlackMarketSceneMessageAndTrimAfter(submittedSessionId, editingId, content);
      if (updated) setActiveScene(updated);
      setEditingSceneMessageId(null);
      await requestSceneReply(submittedSessionId, content);
      return;
    }

    const withUser = appendBlackMarketSceneMessage(submittedSessionId, "user", content);
    if (withUser) setActiveScene(withUser);
    setEditingSceneMessageId(null);
    await requestSceneReply(submittedSessionId, content);
  }

  async function retrySceneFromAssistantMessage(message: BlackMarketSceneSession["messages"][number]): Promise<void> {
    if (!activeScene || activeScene.status !== "active" || message.role !== "assistant" || sceneBusy) return;
    const targetIndex = activeScene.messages.findIndex(item => item.id === message.id);
    if (targetIndex < 0) return;
    const previousUser = [...activeScene.messages.slice(0, targetIndex)].reverse().find(item => item.role === "user");
    if (!previousUser) {
      showNotice("error", "Tindakan yang bisa dipakai untuk mencoba ulang tidak ditemukan.");
      return;
    }
    const trimmed = trimBlackMarketSceneMessagesFrom(activeScene.id, message.id);
    if (trimmed) setActiveScene(trimmed);
    setEditingSceneMessageId(null);
    await requestSceneReply(activeScene.id, previousUser.content);
  }

  async function retrySceneFromUserMessage(message: BlackMarketSceneSession["messages"][number]): Promise<void> {
    if (!activeScene || activeScene.status !== "active" || message.role !== "user" || sceneBusy) return;
    const isLastMessage = activeScene.messages[activeScene.messages.length - 1]?.id === message.id;
    if (!isLastMessage) return;
    const trimmed = updateBlackMarketSceneMessageAndTrimAfter(activeScene.id, message.id, message.content);
    if (trimmed) setActiveScene(trimmed);
    setEditingSceneMessageId(null);
    await requestSceneReply(activeScene.id, message.content);
  }

  async function handleSceneSummary(): Promise<void> {
    if (!activeScene || sceneBusy) return;
    setSceneBusy("summary");
    try {
      const result = await summarizeAndRecordBlackMarketScene(activeScene.id);
      setActiveScene(result.session);
      showNotice("success", "Ringkasan teater mini telah ditulis ke memori jangka pendek");
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal meringkas memori");
    } finally {
      setSceneBusy(null);
    }
  }

  function handleSceneRestart(): void {
    if (!activeScene || sceneBusy || activeScene.status === "ended") return;
    const previous = activeScene;
    const discarded = discardBlackMarketSceneSession(previous.id);
    const result = startBlackMarketSceneSession({
      localTheaterId: previous.localTheaterId,
      characterId: previous.characterId,
      characterName: previous.characterName,
      userName: previous.userName,
    });
    setState(result.state || discarded.state);
    setSceneInput("");
    setSceneBusy(null);
    if (!result.ok || !result.session) {
      setActiveScene(null);
      showNotice("error", result.error || "Gagal memulai ulang");
      return;
    }
    setActiveScene(result.session);
    showNotice("success", "Telah dimulai ulang, catatan teater mini dibuang");
  }

  function handleDeleteOwned(item: BlackMarketOwnedTheater): void {
    const result = deleteBlackMarketOwnedTheater(item.localId);
    setState(result.state);
    if (!result.ok) {
      showNotice("error", result.error || "Gagal menghapus");
      return;
    }
    if (launchOwnedId === item.localId) closeSceneLayer();
    setDeleteTarget(null);
    showNotice("success", "Dihapus dari brankas gelap");
  }

  function handleDeleteTheaterRecord(entry: BlackMarketTheaterProjectionEntry): void {
    const result = deleteBlackMarketTheaterProjectionEvent(entry.id);
    setRecordMenuId(null);
    setTheaterRecords(loadAllBlackMarketTheaterProjectionEntries());
    if (!result.ok) {
      showNotice("error", result.error || "Gagal menghapus");
      return;
    }
    showNotice("success", "Catatan memori teater mini ini telah dihapus");
  }

  function closeDeleteConfirm(): void {
    if (deletingTemplateId) return;
    setDeleteTarget(null);
  }

  function confirmDeleteTarget(): void {
    if (deleteTarget?.kind === "owned" && pendingDeleteOwned) {
      handleDeleteOwned(pendingDeleteOwned);
      return;
    }
    if (deleteTarget?.kind === "published" && pendingDeletePublished) {
      void handleDeletePublished(pendingDeletePublished);
      return;
    }
    setDeleteTarget(null);
  }

  async function loadCommunityTheaters(showResult = false): Promise<void> {
    setCommunityLoading(true);
    setCommunityError(null);
    try {
      const theaters = await fetchBlackMarketTheaters();
      setCommunityTheaters(theaters);
      if (showResult) showNotice("success", theaters.length > 0 ? `Menyinkronkan ${theaters.length} arsip malam` : "Pasar berbagi sedang kosong");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Pasar berbagi sedang tidak tersedia";
      setCommunityError(message);
      if (showResult) showNotice("error", message);
    } finally {
      setCommunityLoading(false);
    }
  }

  async function handleCheckin(): Promise<void> {
    if (walletBusy) return;
    setWalletBusy("checkin");
    try {
      const wallet = await checkInBlackMarketCloud();
      setState(syncBlackMarketWallet(wallet));
      showNotice("success", `Absen harian berhasil, +${BLACK_MARKET_DAILY_CHECKIN_CREDITS} SC`);
    } catch (err) {
      showNotice("info", err instanceof Error ? err.message : "Anda sudah absen hari ini.");
    } finally {
      setWalletBusy(null);
    }
  }

  function handleOperatorTalk(): void {
    showNotice("info", "Interaksi mediator kreasi sedang dalam pengembangan");
  }

  async function handlePurchase(template: BlackMarketTheaterTemplate): Promise<void> {
    if (walletBusy) return;
    if (state.ownedTheaters.some(item => item.remoteTemplateId === template.id)) {
      showNotice("info", "Sudah masuk ke brankas gelap.");
      return;
    }
    setWalletBusy("purchase");
    try {
      const fullTemplate = await ensureFullTheaterTemplate(template);
      // Built-in / local theaters are not in the cloud catalog (the cloud
      // purchase RPC would return theater_not_found), and they are operator
      // freebies — copy them straight into the vault at no cost.
      if (template.source !== "community") {
        const localResult = copyBlackMarketTheaterToVault(fullTemplate);
        if (!localResult.ok) {
          showNotice("error", localResult.error ?? "Gagal mengambil");
          return;
        }
        setState(localResult.state);
        setSelectedTab("vault");
        showNotice("success", "Dimasukkan ke brankas gelap secara gratis");
        return;
      }
      const result = await purchaseBlackMarketTheaterCloud(template.id);
      const copied = copyBlackMarketTheaterToVault({
        ...fullTemplate,
        purchaseCount: fullTemplate.purchaseCount + 1,
      });
      const next = syncBlackMarketWallet(result.wallet);
      setState(next);
      if (copied.ok) {
        setCommunityTheaters(current => current.map(item => item.id === template.id ? { ...item, purchaseCount: item.purchaseCount + 1 } : item));
      }
      setSelectedTab("vault");
      showNotice("success", "Disalin ke brankas gelap");
      return;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Gagal membeli";
      if (message.includes("已经收入暗柜")) {
        let restored = 0;
        try {
          restored = await restorePurchasedTheatersFromCloud();
        } catch {
          restored = 0;
        }
        const fullTemplate = await ensureFullTheaterTemplate(template);
        const copied = restored > 0 ? { ok: true, state: loadBlackMarketState() } : copyBlackMarketTheaterToVault(fullTemplate);
        try {
          const wallet = await fetchBlackMarketWallet();
          setState(syncBlackMarketWallet(wallet));
        } catch {
          setState(copied.state);
        }
        if (copied.ok || restored > 0) {
          setSelectedTab("vault");
          showNotice("info", "Dipulihkan ke brankas gelap dari riwayat pembelian.");
          return;
        }
      }
      showNotice("error", message);
    } finally {
      setWalletBusy(null);
    }
  }

  async function handleOwnTemplateUnseal(template: BlackMarketTheaterTemplate): Promise<void> {
    const existing = state.ownedTheaters.find(item => item.remoteTemplateId === template.id);
    if (existing) {
      openSceneLauncher(existing);
      return;
    }
    let fullTemplate = template;
    try {
      fullTemplate = await ensureFullTheaterTemplate(template);
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal memuat detail arsip malam");
      return;
    }
    const result = copyBlackMarketTheaterToVault(fullTemplate);
    setState(result.state);
    if (result.ok && result.ownedTheater) {
      showNotice("success", "Disalin ke brankas gelap");
      openSceneLauncher(result.ownedTheater);
      return;
    }
    showNotice("error", result.error ?? "Gagal membuka segel");
  }

  async function handleTemplatePrimaryAction(template: BlackMarketTheaterTemplate): Promise<void> {
    if (isOwnPublishedTemplate(template)) {
      await handleOwnTemplateUnseal(template);
      return;
    }
    await handlePurchase(template);
  }

  function updateDraft<K extends keyof TheaterDraft>(key: K, value: TheaterDraft[K]): void {
    setDraft(current => ({ ...current, [key]: value }));
  }

  function clearDraftSampleOnFocus<K extends keyof TheaterDraft>(key: K): void {
    if (editingTemplateId) return;
    const sample = defaultDraft[key];
    setDraft(current => current[key] === sample ? { ...current, [key]: "" } as TheaterDraft : current);
  }

  function clearDraftDescriptionOnFocus(): void {
    if (editingTemplateId) return;
    setDraft(current => (
      current.synopsis === defaultDraft.synopsis || current.storyText === defaultDraft.storyText
        ? { ...current, synopsis: "", storyText: "" }
        : current
    ));
  }

  function updateDraftDescription(value: string): void {
    setDraft(current => ({
      ...current,
      synopsis: value.trim().slice(0, 180),
      storyText: value,
    }));
  }

  function resetDraft(): void {
    setEditingTemplateId(null);
    setEditingDraftId(null);
    setEditingImportedFrom(null);
    setDraft(createDefaultDraft());
    setPreviewNonce(value => value + 1);
  }

  async function beginEditPublished(template: BlackMarketTheaterTemplate): Promise<void> {
    let fullTemplate = template;
    try {
      fullTemplate = await ensureFullTheaterTemplate(template);
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal memuat detail arsip malam");
      return;
    }
    setEditingTemplateId(fullTemplate.id);
    setEditingDraftId(null);
    setEditingImportedFrom(null);
    setDraft(createDraftFromTemplate(fullTemplate));
    setStudioMode("create");
    setPreviewNonce(value => value + 1);
  }

  function beginEditStudioDraft(item: BlackMarketStudioDraft): void {
    setEditingTemplateId(null);
    setEditingDraftId(item.id);
    setEditingImportedFrom(item.importedFrom || null);
    setDraft(item.draft);
    setStudioMode("create");
    setPreviewNonce(value => value + 1);
  }

  function handleSaveStudioDraft(): void {
    const now = new Date().toISOString();
    const id = editingDraftId || createStudioDraftId();
    const title = draft.title.trim() || "Draf Tanpa Judul";
    const existingDraft = editingDraftId ? studioDrafts.find(item => item.id === editingDraftId) : null;
    const sourceTemplateId = editingTemplate?.id || existingDraft?.sourceTemplateId;
    const sourceTemplateTitle = editingTemplate?.title || existingDraft?.sourceTemplateTitle;
    setStudioDrafts(current => {
      const existing = current.find(item => item.id === id);
      return saveBlackMarketStudioDrafts([
        {
          id,
          title,
          draft,
          sourceTemplateId,
          sourceTemplateTitle,
          // Draf terkait menyimpan isi baru tetapi pembaruannya belum dikirim: kartu di samping "Terbit" memberi tahu ada perubahan yang belum diterbitkan
          hasUnpublishedChanges: sourceTemplateId ? true : undefined,
          // Penanda sumber mengikuti draf: tetap tidak bisa dihapus meski isi diubah lalu disimpan ulang, jika tidak maka larangan menaikkan tidak ada artinya
          importedFrom: editingImportedFrom || existing?.importedFrom,
          createdAt: existing?.createdAt || now,
          updatedAt: now,
        },
        ...current.filter(item => item.id !== id),
      ]);
    });
    if (editingTemplate?.id) {
      setEditingTemplateId(null);
      setEditingDraftId(id);
    }
    showNotice("success", "Draf tersimpan");
  }

  function handleDeleteStudioDraft(id: string): void {
    setStudioDrafts(current => saveBlackMarketStudioDrafts(current.filter(item => item.id !== id)));
    if (editingDraftId === id) {
      setEditingDraftId(null);
    }
    showNotice("info", "Draf dihapus");
  }

  // Ekspor draf teater menjadi file JSON (unduhan blob, tidak memicu muat ulang halaman), bisa dikirim ke orang lain untuk di-"Impor dari file"
  async function exportStudioDraftFile(item: BlackMarketStudioDraft): Promise<void> {
    try {
      // Sertakan penanda sumber: karya yang berasal dari bursa tetap tidak bisa dinaikkan meski diekspor lalu diimpor ulang, asal-usul tidak bisa dihilangkan lewat perpindahan tangan
      const payload = { type: "ai-phone-theater-draft", version: 1, title: item.title, draft: item.draft, importedFrom: item.importedFrom };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      await downloadFile(blob, `${item.title.trim() || "Draf Teater"}.json`);
      showNotice("success", "Draf berhasil diekspor menjadi file");
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal mengekspor");
    }
  }

  // Arsip yang sudah diterbitkan langsung diekspor menjadi file draf (mengambil templat lengkap untuk dikonversi, tidak melewati formulir pembuatan)
  async function exportPublishedTemplateFile(template: BlackMarketTheaterTemplate): Promise<void> {
    try {
      const fullTemplate = await ensureFullTheaterTemplate(template);
      const payload = {
        type: "ai-phone-theater-draft",
        version: 1,
        title: fullTemplate.title,
        draft: createDraftFromTemplate(fullTemplate),
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      await downloadFile(blob, `${fullTemplate.title.trim() || "Draf Teater"}.json`);
      showNotice("success", "Berhasil diekspor menjadi file draf");
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal mengekspor");
    }
  }

  // Impor JSON draf: seluruh formulir pembuatan otomatis terisi (pintu masuk berada di bagian atas formulir "Buat & Terbitkan")
  async function importStudioDraftFile(file: File): Promise<void> {
    try {
      const payload = JSON.parse(await file.text()) as { type?: string; draft?: unknown; title?: string; importedFrom?: unknown };
      if (payload?.type !== "ai-phone-theater-draft" || !payload.draft || typeof payload.draft !== "object") {
        throw new Error("Bukan file draf teater yang valid (perlu dibuat melalui tombol \"EXPORT\" di kotak draf)");
      }
      const importedFrom = typeof payload.importedFrom === "string" && payload.importedFrom.trim()
        ? payload.importedFrom.trim().slice(0, 400)
        : null;
      const importedDraft = normalizeStudioDraftPayload(payload.draft);
      setEditingDraftId(null);
      setEditingImportedFrom(importedFrom);
      setEditingTemplateId(null);
      setDraft(importedDraft);
      const title = (typeof payload.title === "string" && payload.title.trim()) || importedDraft.title.trim() || "Teater Diimpor";
      showNotice("success", importedFrom
        ? `Draf "${title}" diimpor; ini karya dari bursa, bisa dipakai di perangkat ini tetapi tidak bisa dinaikkan`
        : `Draf "${title}" diimpor; periksa lalu simpan draf atau terbitkan`);
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal mengimpor");
    }
  }

  function buildDraftTemplate(existing?: BlackMarketTheaterTemplate | null): BlackMarketTheaterTemplate {
    const title = draft.title.trim();
    const openingHtml = draft.openingHtml.trim();
    const aiInstruction = draft.aiInstruction.trim();
    if (!title) throw new Error("Judul item tidak boleh kosong.");
    if (!openingHtml) throw new Error("Kanvas pembuka tidak boleh kosong.");
    if (!aiInstruction) throw new Error("Instruksi cerita tidak boleh kosong.");
    const now = new Date().toISOString();
    return {
      id: existing?.id || `bm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      title,
      codeName: draft.codeName.trim() || "CUSTOM_THEATER",
      fileNumber: existing?.fileNumber?.trim() || generateBlackMarketFileNumber(),
      subtitle: draft.subtitle.trim() || draft.synopsis.trim().slice(0, 56),
      synopsis: draft.synopsis.trim() || draft.storyText.trim().slice(0, 180),
      storyText: draft.storyText.trim() || draft.synopsis.trim(),
      tags: draft.tagsText.split(/[,\s，、]+/).map(tag => tag.trim()).filter(Boolean).slice(0, 8),
      rarity: "common",
      glyph: "◆",
      price: Math.min(500, Math.max(0, Math.round(Number(draft.price) || 0))),
      authorId: existing?.authorId || account.id,
      authorName: draft.authorName.trim() || account.displayName || "Penjual Anonim",
      source: "community",
      version: existing ? existing.version + 1 : 1,
      durationTurns: 8,
      allowExternalControl: draft.allowExternalControl,
      openingHtml,
      aiInstruction,
      outputContract: draft.outputContract.trim(),
      renderRules: parseDraftRenderRules(draft.renderRulesText),
      renderCss: draft.renderCss.trim(),
      memorySummaryPrompt: draft.memorySummaryPrompt.trim(),
      purchaseCount: existing?.purchaseCount ?? 0,
      rating: existing?.rating ?? 0,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
  }

  function localTestDraft(): void {
    try {
      const template = { ...buildDraftTemplate(editingTemplate), source: "local" as const };
      // Kunci stabil: utamakan id draf; jika draf baru belum tersimpan, simpan draf dulu baru uji agar pengujian berulang bersifat idempoten
      let draftId = editingDraftId;
      if (!draftId) {
        draftId = createStudioDraftId();
        const now = new Date().toISOString();
        const title = draft.title.trim() || "Draf Tanpa Judul";
        setEditingDraftId(draftId);
        setStudioDrafts(current => saveBlackMarketStudioDrafts([
          { id: draftId as string, title, draft, createdAt: now, updatedAt: now },
          ...current.filter(item => item.id !== draftId),
        ]));
      }
      const result = upsertLocalTestTheater(draftId, template);
      if (!result.ok || !result.ownedTheater) {
        showNotice("error", result.error || "Draf saat ini tidak dapat diuji");
        return;
      }
      setState(result.state);
      openSceneLauncher(result.ownedTheater);
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Draf saat ini tidak dapat diuji");
    }
  }

  async function handlePublishDraft(): Promise<void> {
    // Karya yang diimpor dari bursa adalah milik orang lain: bebas dipakai di perangkat ini, tetapi tidak boleh dinaikkan ke pasar gelap lewat jalur ini
    if (editingImportedFrom) {
      showNotice("error", "Ini adalah karya yang diimpor dari bursa sumber daya, hanya bisa dipakai di perangkat ini dan tidak bisa dinaikkan");
      return;
    }
    setPublishing(true);
    try {
      // Penerbitan terkait: mode edit arsip terbitan menggunakan arsip tersebut; jika tidak, jika draf memiliki kaitan maka uraikan arsip aslinya → perbarui entri yang sama secara sinkron
      let existingTemplate = editingTemplate;
      const linkedId = !existingTemplate ? editingStudioDraft?.sourceTemplateId?.trim() : undefined;
      if (!existingTemplate && linkedId) {
        try {
          const known = communityTheaters.find(item => item.id === linkedId);
          existingTemplate = known ? await ensureFullTheaterTemplate(known) : await fetchBlackMarketTheater(linkedId);
        } catch {
          existingTemplate = null; // Arsip asli sudah tidak ada: turun menjadi menerbitkan arsip baru, tulis ulang kaitan setelah berhasil
        }
      }
      const template = buildDraftTemplate(existingTemplate);
      const published = existingTemplate
        ? await updateBlackMarketTheater(template)
        : await publishBlackMarketTheater(template);
      const snapshotSync = existingTemplate
        ? syncOwnedBlackMarketTheaterSnapshot(published)
        : null;
      if (snapshotSync?.updatedCount) {
        setState(snapshotSync.state);
      }
      // Setelah diterbitkan, simpan draf dan tulis kaitannya: label berubah menjadi "Terbit", penerbitan berikutnya langsung memperbarui secara sinkron tanpa membuat arsip baru
      if (editingDraftId) {
        const now = new Date().toISOString();
        setStudioDrafts(current => saveBlackMarketStudioDrafts(current.map(item =>
          item.id === editingDraftId
            ? {
                ...item,
                title: draft.title.trim() || item.title,
                draft,
                sourceTemplateId: published.id,
                sourceTemplateTitle: published.title,
                hasUnpublishedChanges: undefined,
                updatedAt: now,
              }
            : item,
        )));
        setEditingDraftId(null);
      }
      setCommunityTheaters(current => [published, ...current.filter(item => item.id !== published.id)]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
      setSelectedTab("studio");
      setSelectedTemplateId(published.id);
      setEditingTemplateId(null);
      setStudioMode("published");
      showNotice(
        "success",
        existingTemplate
          ? snapshotSync?.updatedCount
            ? `Arsip malam telah diperbarui secara sinkron, dan memperbarui ${snapshotSync.updatedCount} salinan brankas gelap`
            : "Arsip malam telah diperbarui secara sinkron"
          : "Arsip malam telah dikirim ke pasar gelap",
      );
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal menerbitkan");
    } finally {
      setPublishing(false);
    }
  }

  async function handleDeletePublished(template: BlackMarketTheaterTemplate): Promise<void> {
    if (deletingTemplateId) return;
    setDeletingTemplateId(template.id);
    try {
      await deleteBlackMarketTheater({ id: template.id, authorId: template.authorId });
      setCommunityTheaters(current => current.filter(item => item.id !== template.id));
      // Hapus kaitan draf yang mengarah ke arsip ini: label kembali menjadi "Belum Terbit", penerbitan setelahnya akan menjadi arsip baru
      setStudioDrafts(current => current.some(item => item.sourceTemplateId === template.id)
        ? saveBlackMarketStudioDrafts(current.map(item => item.sourceTemplateId === template.id
          ? { ...item, sourceTemplateId: undefined, sourceTemplateTitle: undefined, hasUnpublishedChanges: undefined }
          : item))
        : current);
      if (selectedTemplateId === template.id) setSelectedTemplateId(null);
      if (editingTemplateId === template.id) resetDraft();
      setDeleteTarget(null);
      showNotice("success", "Dihapus dari pasar berbagi");
    } catch (err) {
      showNotice("error", err instanceof Error ? err.message : "Gagal menghapus");
    } finally {
      setDeletingTemplateId(null);
    }
  }

  function renderMarketCard(template: BlackMarketTheaterTemplate) {
    const owned = ownedTemplateIds.has(template.id);
    const own = isOwnPublishedTemplate(template);
    return (
      <article key={template.id} className="cp-black-market-card">
        <div className="cp-black-market-card-top">
          <span className="cp-black-market-id">{getBlackMarketFileNumber(template)}</span>
        </div>
        <div className="cp-black-market-card-title">
          <div>
            <strong>{template.title}</strong>
            <em>SELLER · {template.authorName.trim() || "Penjual Anonim"}</em>
          </div>
        </div>
        <div className="cp-black-market-card-divider" />
        <p>{expandForNeutralPreview(template.synopsis)}</p>
        <div className="cp-black-market-tags">
          {template.tags.slice(0, 3).map(tag => <span key={tag}>{tag}</span>)}
        </div>
        <div className="cp-black-market-card-actions">
          <button type="button" onClick={() => openTemplateInfo(template.id)}>
            <Eye size={15} />
            INFO
          </button>
          <button
            type="button"
            className="is-primary"
            onClick={() => own ? void handleOwnTemplateUnseal(template) : void handlePurchase(template)}
            disabled={(owned && !own) || walletBusy === "purchase"}
          >
            {own ? <Play size={15} /> : owned ? <Check size={15} /> : <Copy size={15} />}
            {own ? "UNSEAL" : owned ? "OWNED" : template.source === "community" ? `BUY · ${formatShadowCredits(template.price)}` : "FREE"}
          </button>
        </div>
      </article>
    );
  }

  function renderOwnedCard(item: BlackMarketOwnedTheater) {
    const template = item.templateSnapshot;
    return (
      <article key={item.localId} className="cp-black-market-owned-card">
        <div>
          <span>VAULT ITEM</span>
          <strong>{template.title}</strong>
          <p>{expandForNeutralPreview(template.subtitle || template.synopsis)}</p>
        </div>
        <div className="cp-black-market-owned-meta">
          <span>{getBlackMarketFileNumber(template)}</span>
          <span>{formatBlackMarketDate(item.purchasedAt)}</span>
          <span>{item.useCount > 0 ? `Segel dibuka ${item.useCount} kali` : "Segel belum dibuka"}</span>
        </div>
        <div className="cp-black-market-owned-actions">
          <button type="button" onClick={() => openTemplateInfo(template.id)}>INFO</button>
          <button type="button" className="is-primary" onClick={() => openSceneLauncher(item)}>UNSEAL</button>
          <button type="button" className="is-danger" onClick={() => setDeleteTarget({ kind: "owned", localId: item.localId })}>DELETE</button>
        </div>
      </article>
    );
  }

  function renderTheaterRecord(entry: BlackMarketTheaterProjectionEntry) {
    const character = characters.find(item => item.id === entry.characterId);
    const menuOpen = recordMenuId === entry.id;
    return (
      <article key={entry.id} className="cp-black-market-record-card">
        <div className="cp-black-market-record-main">
          <span>THEATER MEMORY</span>
          <strong>{entry.theaterTitle || "Teater Mini Tanpa Judul"}</strong>
          <p>{entry.content}</p>
          <div className="cp-black-market-record-meta">
            <span>{character?.name || entry.characterId}</span>
            <span>{formatBlackMarketDate(entry.timestamp)}</span>
          </div>
        </div>
        <div className="cp-black-market-record-menu">
          <button
            type="button"
            aria-label={`Tindakan catatan ${entry.theaterTitle || "teater mini"}`}
            onClick={() => setRecordMenuId(menuOpen ? null : entry.id)}
          >
            <MoreHorizontal size={16} />
          </button>
          {menuOpen ? (
            <div className="cp-black-market-record-pop">
              <button type="button" onClick={() => handleDeleteTheaterRecord(entry)}>
                DELETE
              </button>
            </div>
          ) : null}
        </div>
      </article>
    );
  }

  const pendingDeleteTitle = pendingDeleteOwned?.templateSnapshot.title || pendingDeletePublished?.title || "";
  const pendingDeleteBusy = deleteTarget?.kind === "published" && pendingDeletePublished
    ? deletingTemplateId === pendingDeletePublished.id
    : false;
  const sceneConfirmMeta = sceneConfirmAction ? getSceneConfirmMeta(sceneConfirmAction) : null;

  return (
    <div className="cp-black-market-root">
      <div className="cp-black-market-noise" />
      <div className="cp-black-market-scanlines" />

      <header className="cp-black-market-header">
        <button type="button" aria-label="Kembali ke belanja" onClick={onClose}>
          <ChevronLeft size={22} strokeWidth={2.5} />
        </button>
        <div>
          <span>STYGIAN CHANNEL</span>
          <strong>BLACK MARKET</strong>
        </div>
        <button
          type="button"
          aria-label="Segarkan teater pasar gelap"
          onClick={() => void loadCommunityTheaters(true)}
          disabled={communityLoading}
        >
          <RefreshCw size={18} strokeWidth={2.4} className={communityLoading ? "cp-spin" : ""} />
        </button>
      </header>

      <main className="cp-black-market-scroll">
        <section className="cp-black-market-statusbar" aria-label="Status koneksi pasar gelap">
          <span className="cp-black-market-led" />
          <span className="is-green">CONNECTED</span>
          <span>·</span>
          <span>TOR://night-channel.onion</span>
          <b><BlackMarketTerminalClock /></b>
          <span>·</span>
          <span><BlackMarketLatencyMeter /></span>
        </section>

        <div className="cp-black-market-warning">△ THIS SESSION IS BEING MONITORED △</div>

        <section className="cp-black-market-title-block">
          <div className="cp-black-market-title-prefix">v2.4.1 // STYGIAN · Saluran Malam · SANDBOX</div>
          <h1 className="cp-black-market-brand" data-text="BLACK MARKET">BLACK MARKET</h1>
          <div className="cp-black-market-title-sub">── // ACCESS GRANTED · WELCOME BACK ──────</div>
        </section>

        <section className="cp-black-market-operator">
          <span className="cp-black-market-corner is-tl" />
          <span className="cp-black-market-corner is-tr" />
          <span className="cp-black-market-corner is-bl" />
          <span className="cp-black-market-corner is-br" />
          <div className="cp-black-market-camera" aria-hidden="true">
            <span className="cp-black-market-camera-rec">● REC</span>
            <span className="cp-black-market-camera-sig">SIG -72dB</span>
            <span className="cp-black-market-camera-id">OPERATOR_03 / <BlackMarketTerminalClock /></span>
          </div>
          <div className="cp-black-market-operator-info">
            <div className="cp-black-market-operator-label">OPERATOR_03</div>
            <div className="cp-black-market-operator-status">{communityLoading ? "Sedang mengkalibrasi sinyal bersama." : communityError ? "Sinyal tidak stabil." : "Menunggu kamu mengucapkan pikiran pertama."}</div>
            <div className="cp-black-market-operator-meta">
              <span>· Peran&nbsp;&nbsp;<b>Mediator Kreasi</b></span>
              <span>· Kepercayaan&nbsp;&nbsp;<b>★★☆☆☆</b></span>
              <span>· Sumber Asli&nbsp;&nbsp;<i>████████</i></span>
            </div>
            <div className="cp-black-market-operator-actions">
              <button type="button" className="cp-black-market-talk-btn" onClick={handleOperatorTalk}>
                {"// TALK ->"}
              </button>
              <button type="button" className="cp-black-market-sync-btn" onClick={() => void loadCommunityTheaters(true)} disabled={communityLoading}>
                {communityLoading ? "// SYNCING" : "// REFRESH MARKET ->"}
              </button>
            </div>
          </div>
        </section>

        <section className="cp-black-market-wallet">
          <div>
            <span>WALLET</span>
            <strong>{formatShadowCredits(state.wallet.balance)}</strong>
            <em>SHADOW CREDITS · ENCRYPTED ✓</em>
          </div>
          <button type="button" onClick={() => void handleCheckin()} disabled={walletBusy === "sync" || walletBusy === "checkin"}>
            {walletBusy === "sync" ? "SYNCING" : walletBusy === "checkin" ? "CHECKING" : `+${BLACK_MARKET_DAILY_CHECKIN_CREDITS} DAILY`}
          </button>
        </section>

        <nav className="cp-black-market-tabs" aria-label="Navigasi pasar gelap">
          {MARKET_TABS.map(tab => (
            <button
              key={tab.id}
              type="button"
              className={selectedTab === tab.id ? "is-active" : ""}
              onClick={() => setSelectedTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        <div className="cp-black-market-inventory-head">
          <span>──[ INVENTORY · {selectedTab === "market" ? catalog.length : selectedTab === "vault" ? state.ownedTheaters.length : selectedTab === "ledger" ? state.wallet.transactions.length : 1} ENTRIES ]</span>
          <b>[{selectedTab.toUpperCase()}]</b>
        </div>

        {selectedTab === "market" ? (
          <section className="cp-black-market-grid">
            {catalog.map(renderMarketCard)}
          </section>
        ) : null}

        {selectedTab === "vault" ? (
          <section className="cp-black-market-list">
            <div className="cp-black-market-section-head">
              <Archive size={16} />
              <span>Brankas Gelap Lokal</span>
              <b>{state.ownedTheaters.length}</b>
            </div>
            {state.ownedTheaters.length === 0 ? (
              <div className="cp-black-market-empty">Belum ada arsip malam yang bisa dibuka segelnya di brankas gelap.</div>
            ) : state.ownedTheaters.map(renderOwnedCard)}
            <div className="cp-black-market-section-head cp-black-market-record-head">
              <FileText size={16} />
              <span>Catatan Terbaru</span>
              <b>{theaterRecords.length}</b>
            </div>
            {theaterRecords.length === 0 ? (
              <div className="cp-black-market-empty cp-black-market-record-empty">Tidak ada catatan kiriman balik teater mini</div>
            ) : (
              <div className="cp-black-market-record-list" aria-label="Catatan kiriman balik teater mini">
                {theaterRecords.slice(0, 20).map(renderTheaterRecord)}
              </div>
            )}
          </section>
        ) : null}

        {selectedTab === "ledger" ? (
          <section className="cp-black-market-list">
            <div className="cp-black-market-section-head">
              <FileText size={16} />
              <span>Mutasi Shadow Credits</span>
              <b>{state.wallet.transactions.length}</b>
            </div>
            {state.wallet.transactions.map(transaction => (
              <article key={transaction.id} className="cp-black-market-ledger-row">
                <div>
                  <strong>{transaction.title}</strong>
                  <span>{transaction.detail}</span>
                  <time>{formatBlackMarketDate(transaction.createdAt)}</time>
                </div>
                <b className={transaction.amount >= 0 ? "is-plus" : "is-minus"}>
                  {transaction.amount >= 0 ? "+" : ""}{transaction.amount} SC
                </b>
              </article>
            ))}
          </section>
        ) : null}

        {selectedTab === "studio" ? (
          <section className="cp-black-market-studio">
            <div className="cp-black-market-section-head">
              <PenLine size={16} />
              <span>Studio Arsip Malam</span>
              <b>{publishedTheaters.length} PUBLISHED · {studioDrafts.length} DRAFTS</b>
            </div>

            <div className="cp-black-market-studio-tabs" role="tablist" aria-label="Manajemen penerbitan">
              <button
                type="button"
                role="tab"
                aria-selected={studioMode === "published"}
                className={studioMode === "published" ? "is-active" : ""}
                onClick={() => setStudioMode("published")}
              >
                Terbit
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={studioMode === "create"}
                className={studioMode === "create" ? "is-active" : ""}
                onClick={() => setStudioMode("create")}
              >
                Buat & Terbitkan
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={studioMode === "drafts"}
                className={studioMode === "drafts" ? "is-active" : ""}
                onClick={() => setStudioMode("drafts")}
              >
                Kotak Draf
              </button>
            </div>

            {studioMode === "published" ? (
              <div className="cp-black-market-studio-panel">
                <h3>Arsip Berbagi Saya</h3>
                <p className="cp-black-market-studio-hint">Menampilkan arsip malam yang diterbitkan dari perangkat ini ke pasar berbagi awan. Mengubah atau menghapus hanya memengaruhi pasar berbagi, dan salinan lokal yang sudah dibeli tidak akan berubah.</p>
                {publishedTheaters.length === 0 ? (
                  <div className="cp-black-market-empty">Belum ada arsip malam yang pernah diterbitkan.</div>
                ) : (
                  <div className="cp-black-market-published-list">
                    {publishedTheaters.map(template => (
                      <article key={template.id} className="cp-black-market-published-card">
                        <div>
                          <span>{getBlackMarketFileNumber(template)}</span>
                          <strong>{template.title}</strong>
                          <p>{expandForNeutralPreview(template.subtitle || template.synopsis || template.storyText)}</p>
                          <time>{formatBlackMarketDate(template.updatedAt)}</time>
                        </div>
                        <div className="cp-black-market-published-actions">
                          <button type="button" onClick={() => openTemplateInfo(template.id)}>
                            <Eye size={14} />
                            INFO
                          </button>
                          <button type="button" onClick={() => void beginEditPublished(template)}>
                            <Pencil size={14} />
                            MODIFY
                          </button>
                          <button type="button" onClick={() => void exportPublishedTemplateFile(template)}>
                            <Download size={14} />
                            EXPORT
                          </button>
                          <button
                            type="button"
                            className="is-danger"
                            disabled={deletingTemplateId === template.id}
                            onClick={() => setDeleteTarget({ kind: "published", templateId: template.id })}
                          >
                            <Trash2 size={14} />
                            {deletingTemplateId === template.id ? "DELETING" : "DELETE"}
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </div>
            ) : null}

            {studioMode === "drafts" ? (
              <div className="cp-black-market-studio-panel">
                <h3>Kotak Draf</h3>
                <p className="cp-black-market-studio-hint">Draf hanya disimpan di perangkat saat ini dan tidak akan masuk ke pasar berbagi.</p>
                {studioDrafts.length === 0 ? (
                  <div className="cp-black-market-empty">Belum ada draf yang disimpan.</div>
                ) : (
                  <div className="cp-black-market-published-list">
                    {studioDrafts.map(item => (
                      <article key={item.id} className="cp-black-market-published-card">
                        <div>
                          {item.importedFrom
                            ? <span data-pub="no">Karya Bursa · Tidak Bisa Dinaikkan</span>
                            : <span data-pub={item.sourceTemplateId ? "yes" : "no"}>{item.sourceTemplateId ? "Terbit" : "Belum Terbit"}</span>}
                          {item.sourceTemplateId && item.hasUnpublishedChanges ? <i className="cp-bm-dirty-hint">Ada perubahan belum terbit</i> : null}
                          <strong>{item.title}</strong>
                          <p>{item.sourceTemplateId ? `Terkait: ${item.sourceTemplateTitle || "Arsip Terbit"}` : item.draft.subtitle || item.draft.synopsis || item.draft.storyText}</p>
                          <time>{formatBlackMarketDate(item.updatedAt)}</time>
                        </div>
                        <div className="cp-black-market-published-actions">
                          <button type="button" onClick={() => beginEditStudioDraft(item)}>
                            <Pencil size={14} />
                            EDIT
                          </button>
                          <button type="button" onClick={() => void exportStudioDraftFile(item)}>
                            <Download size={14} />
                            EXPORT
                          </button>
                          <button type="button" className="is-danger" onClick={() => handleDeleteStudioDraft(item.id)}>
                            <Trash2 size={14} />
                            DELETE
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </div>
            ) : null}

            {studioMode === "create" ? (
              <>
                {editingTemplate ? (
                  <div className="cp-black-market-editing-banner">
                    <span>Sedang Mengubah</span>
                    <strong>{editingTemplate.title}</strong>
                    <button type="button" onClick={resetDraft}>Batal Mengubah</button>
                  </div>
                ) : null}
                {editingDraftId && !editingTemplate ? (
                  <div className="cp-black-market-editing-banner">
                    <span>{editingStudioDraft?.sourceTemplateId ? "Draf Terbit" : "Dalam Draf"}</span>
                    <strong>{editingStudioDraft?.title || "Draf Tanpa Judul"}</strong>
                    <button type="button" onClick={resetDraft}>Keluar dari Draf</button>
                  </div>
                ) : null}

                <div className="cp-black-market-studio-panel">
                  <h3>Arsip Item</h3>
                  <p className="cp-black-market-studio-hint">Cukup isi judul dan deskripsi yang akan dilihat pengguna; nomor internal akan diproses otomatis, dan nama panggilan penerbit bisa diatur terpisah setiap kali.</p>
                  <div className="cp-bm-draft-import-row">
                    <button type="button" onClick={() => studioDraftFileInputRef.current?.click()}>
                      <Upload size={14} /> Impor File Draf
                    </button>
                    <input
                      ref={studioDraftFileInputRef}
                      type="file"
                      accept=".json,application/json"
                      style={{ display: "none" }}
                      onChange={event => {
                        const file = event.target.files?.[0];
                        event.target.value = "";
                        if (file) void importStudioDraftFile(file);
                      }}
                    />
                  </div>
                  <label>
                    Nama Arsip
                    <input value={draft.title} onFocus={() => clearDraftSampleOnFocus("title")} onChange={event => updateDraft("title", event.target.value)} />
                  </label>
                  <label>
                    Nama Panggilan Penerbit
                    <input
                      value={draft.authorName}
                      maxLength={40}
                      placeholder="Misalnya Penjual Anonim / Petugas Arsip Malam"
                      onFocus={() => clearDraftSampleOnFocus("authorName")}
                      onChange={event => updateDraft("authorName", event.target.value)}
                    />
                  </label>
                  <div className="cp-black-market-nickname-actions" aria-label="Pintasan nama panggilan penerbit">
                    <button type="button" onClick={() => updateDraft("authorName", account.displayName || "Penjual Anonim")}>Pakai Nama Akun</button>
                    <button type="button" onClick={() => updateDraft("authorName", "Penjual Anonim")}>Penjual Anonim</button>
                  </div>
                  <label>
                    Deskripsi Arsip
                    <textarea value={draft.storyText || draft.synopsis} onFocus={clearDraftDescriptionOnFocus} onChange={event => updateDraftDescription(event.target.value)} rows={5} />
                  </label>
                  <div className="cp-black-market-studio-row">
                    <label>
                      Tag Daftar
                      <input value={draft.tagsText} onFocus={() => clearDraftSampleOnFocus("tagsText")} onChange={event => updateDraft("tagsText", event.target.value)} />
                    </label>
                    <label>
                      Harga
                      <input inputMode="numeric" value={draft.price} onFocus={() => clearDraftSampleOnFocus("price")} onChange={event => updateDraft("price", event.target.value)} />
                    </label>
                  </div>
                </div>

                <div className="cp-black-market-studio-panel">
                  <h3>Kanvas Pembuka</h3>
                  <p className="cp-black-market-studio-hint">Makro yang tersedia: {"{{char}}"} = nama karakter yang membuka segel, {"{{user}}"} = nama persona pengguna yang terikat karakter tersebut. Akan diganti otomatis saat dijalankan.</p>
                  <label className="cp-black-market-studio-check">
                    <input
                      type="checkbox"
                      checked={draft.allowExternalControl}
                      onChange={event => updateDraft("allowExternalControl", event.target.checked)}
                    />
                    <span>
                      <strong>Aktifkan Kanvas Bebas Lanjutan</strong>
                      <em>Mengizinkan kode teater mini berkomunikasi same-origin dengan halaman luar, untuk efek seperti bilah musik tetap, bilah samping, atau lapisan mengambang global. Penerima akan melihat konfirmasi risiko setiap kali membuka segel.</em>
                    </span>
                  </label>
                  <textarea value={draft.openingHtml} onFocus={() => clearDraftSampleOnFocus("openingHtml")} onChange={event => updateDraft("openingHtml", event.target.value)} rows={12} spellCheck={false} />
                </div>

                <div className="cp-black-market-studio-panel">
                  <h3>Instruksi Cerita</h3>
                  <p className="cp-black-market-studio-hint">Instruksi cerita, kontrak keluaran, dan prompt ringkasan memori juga mendukung {"{{char}}"} dan {"{{user}}"}.</p>
                  <textarea value={draft.aiInstruction} onFocus={() => clearDraftSampleOnFocus("aiInstruction")} onChange={event => updateDraft("aiInstruction", event.target.value)} rows={10} />
                  <label>
                    Kontrak Keluaran
                    <textarea value={draft.outputContract} onFocus={() => clearDraftSampleOnFocus("outputContract")} onChange={event => updateDraft("outputContract", event.target.value)} rows={4} />
                  </label>
                  <p className="cp-black-market-studio-hint">Balasan AI mendukung render regex biasa, dan juga mendukung keluaran blok kode ```html``` sebagai kanvas balasan mandiri. Di dalam kanvas bisa memakai Theater.sendUserAction(&quot;teks&quot;) atau tombol data-action untuk mengirimkan pilihan kembali ke teater mini.</p>
                  <details className="cp-black-market-studio-advanced">
                    <summary>Pengaturan Render Lanjutan</summary>
                    <label>
                      JSON Aturan Regex
                      <textarea value={draft.renderRulesText} onFocus={() => clearDraftSampleOnFocus("renderRulesText")} onChange={event => updateDraft("renderRulesText", event.target.value)} rows={8} spellCheck={false} />
                    </label>
                    <label>
                      CSS Render
                      <textarea value={draft.renderCss} onFocus={() => clearDraftSampleOnFocus("renderCss")} onChange={event => updateDraft("renderCss", event.target.value)} rows={5} spellCheck={false} />
                    </label>
                    <label>
                      Prompt Ringkasan Memori
                      <textarea value={draft.memorySummaryPrompt} onFocus={() => clearDraftSampleOnFocus("memorySummaryPrompt")} onChange={event => updateDraft("memorySummaryPrompt", event.target.value)} rows={4} />
                    </label>
                  </details>
                </div>

                <div className="cp-black-market-studio-panel">
                  <h3>Uji Coba Jalankan</h3>
                  <BlackMarketTheaterHtmlFrame
                    key={previewNonce}
                    title="Kanvas Uji Coba Arsip Malam Kustom"
                    html={expandForNeutralPreview(draft.openingHtml)}
                    allowExternalControl={draft.allowExternalControl}
                  />
                  <div className="cp-black-market-studio-test">
                    <div className="cp-black-market-studio-test-head">
                      <h3>Uji Kontrak Keluaran</h3>
                      <span>LOCAL_RENDER_ONLY</span>
                    </div>
                    <p className="cp-black-market-studio-hint">Tidak meminta API di sini. Setelah memasukkan teks USER dan ASSISTANT secara manual, akan langsung dirender sesuai logika JSON aturan regex, CSS render, dan blok kode ```html``` saat ini.</p>
                    <div className="cp-black-market-studio-test-grid">
                      <label>
                        Pesan Uji USER
                        <textarea
                          value={studioTestUserMessage}
                          onChange={event => setStudioTestUserMessage(event.target.value)}
                          onFocus={() => {
                            if (studioTestUserMessage === BLACK_MARKET_STUDIO_TEST_USER_SAMPLE) setStudioTestUserMessage("");
                          }}
                          rows={8}
                          spellCheck={false}
                        />
                      </label>
                      <label>
                        Pesan Uji ASSISTANT
                        <textarea
                          value={studioTestAssistantMessage}
                          onChange={event => setStudioTestAssistantMessage(event.target.value)}
                          onFocus={() => {
                            if (studioTestAssistantMessage === BLACK_MARKET_STUDIO_TEST_ASSISTANT_SAMPLE) setStudioTestAssistantMessage("");
                          }}
                          rows={8}
                          spellCheck={false}
                        />
                      </label>
                    </div>
                    {draft.renderCss ? <style>{sanitizeRenderCss(draft.renderCss)}</style> : null}
                    <div className="cp-black-market-scene-log cp-black-market-studio-render-preview" aria-label="Pratinjau render kontrak keluaran">
                      {studioTestUserMessage.trim() ? (
                        <article className="cp-black-market-scene-message is-user">
                          <span>USER</span>
                          <BlackMarketSceneMessageContent
                            content={studioTestUserMessage}
                            template={draftPreviewTemplate}
                            characterName="Karakter"
                            userName="Pengguna"
                            messageId="studio-test-user"
                          />
                        </article>
                      ) : null}
                      {studioTestAssistantMessage.trim() ? (
                        <article className="cp-black-market-scene-message is-assistant">
                          <span>ASSISTANT</span>
                          <BlackMarketSceneMessageContent
                            content={studioTestAssistantMessage}
                            template={draftPreviewTemplate}
                            characterName="Karakter"
                            userName="Pengguna"
                            messageId="studio-test-assistant"
                          />
                        </article>
                      ) : null}
                      {!studioTestUserMessage.trim() && !studioTestAssistantMessage.trim() ? (
                        <p className="cp-black-market-scene-empty">Setelah memasukkan pesan uji, hasil render akhir dari kontrak keluaran akan tampil di sini.</p>
                      ) : null}
                    </div>
                  </div>
                  <div className="cp-black-market-studio-actions">
                    <button type="button" onClick={resetDraft}>
                      <Plus size={14} />
                      Baru
                    </button>
                    <button type="button" onClick={handleSaveStudioDraft}>
                      <FileText size={14} />
                      Simpan Draf
                    </button>
                    <button type="button" onClick={() => setPreviewNonce(value => value + 1)}>
                      <Play size={14} />
                      Segarkan Pratinjau
                    </button>
                    <button type="button" onClick={localTestDraft}>
                      <Play size={14} />
                      Uji di Perangkat
                    </button>
                    <button type="button" className="is-primary" disabled={publishing || Boolean(editingImportedFrom)}
                      title={editingImportedFrom ? "Karya yang diimpor dari bursa hanya bisa dipakai di perangkat ini" : undefined}
                      onClick={() => void handlePublishDraft()}>
                      <Send size={14} />
                      {editingImportedFrom ? "Karya Bursa · Tidak Bisa Dinaikkan" : publishing ? "Menyinkronkan" : editingTemplate ? "Simpan Perubahan" : editingStudioDraft?.sourceTemplateId ? "Perbarui Terbitan" : "Terbitkan Berbagi"}
                    </button>
                  </div>
                  {editingImportedFrom ? (
                    <p className="cp-black-market-studio-hint">Ini adalah karya yang diimpor dari bursa sumber daya, dapat dipakai dan diubah untuk dimainkan sendiri di perangkat ini, tetapi tidak bisa dinaikkan ke pasar gelap.</p>
                  ) : null}
                </div>
              </>
            ) : null}
          </section>
        ) : null}
      </main>

      {notice ? (
        <div key={notice.id} className={`cp-black-market-toast cp-black-market-toast--${notice.tone}`} role="status">
          {notice.text}
        </div>
      ) : null}

      {communityErrorDialog ? (
        <div className="cp-black-market-modal cp-black-market-confirm-modal" role="presentation" onClick={() => setCommunityErrorDialog(null)}>
          <section className="cp-black-market-modal-card cp-black-market-confirm-card" role="alertdialog" aria-modal="true" aria-label="Gagal menyinkronkan awan" onClick={event => event.stopPropagation()}>
            <div className="cp-black-market-modal-head">
              <div>
                <span>SYNC ERROR</span>
                <strong>Gagal menyinkronkan awan</strong>
              </div>
              <button type="button" onClick={() => setCommunityErrorDialog(null)}>Tutup</button>
            </div>
            <div className="cp-black-market-confirm-body">
              <div className="cp-black-market-confirm-code">OFFLINE_MODE</div>
              <p>{communityErrorDialog}</p>
              <span>Brankas gelap lokal, arsip bawaan, dan uji coba di perangkat tidak terpengaruh.</span>
            </div>
            <div className="cp-black-market-modal-actions cp-black-market-confirm-actions">
              <button type="button" className="is-primary" onClick={() => setCommunityErrorDialog(null)}>Mengerti</button>
            </div>
          </section>
        </div>
      ) : null}

      {sceneConfirmMeta ? (
        <div className="cp-black-market-modal cp-black-market-confirm-modal" role="presentation" onClick={cancelSceneConfirm}>
          <section className="cp-black-market-modal-card cp-black-market-confirm-card" role="dialog" aria-modal="true" aria-label={sceneConfirmMeta.title} onClick={event => event.stopPropagation()}>
            <div className="cp-black-market-modal-head">
              <div>
                <span>SCENE ACTION</span>
                <strong>{sceneConfirmMeta.title}</strong>
              </div>
              <button type="button" onClick={cancelSceneConfirm}>Tutup</button>
            </div>
            <div className="cp-black-market-confirm-body">
              <div className="cp-black-market-confirm-code">{sceneConfirmMeta.code}</div>
              <p>{sceneConfirmMeta.body}</p>
              <span>{sceneConfirmMeta.hint}</span>
            </div>
            <div className="cp-black-market-modal-actions cp-black-market-confirm-actions">
              <button type="button" onClick={cancelSceneConfirm}>Batal</button>
              <button
                type="button"
                className={sceneConfirmMeta.danger ? "is-danger" : "is-primary"}
                onClick={confirmSceneAction}
              >
                {sceneConfirmMeta.confirmLabel}
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {deleteTarget ? (
        <div className="cp-black-market-modal cp-black-market-confirm-modal" role="presentation" onClick={closeDeleteConfirm}>
          <section className="cp-black-market-modal-card cp-black-market-confirm-card" role="dialog" aria-modal="true" aria-label="Konfirmasi hapus" onClick={event => event.stopPropagation()}>
            <div className="cp-black-market-modal-head">
              <div>
                <span>{deleteTarget.kind === "owned" ? "DELETE VAULT ITEM" : "DELETE MARKET FILE"}</span>
                <strong>{pendingDeleteTitle || "Arsip Tidak Dikenal"}</strong>
              </div>
              <button type="button" disabled={pendingDeleteBusy} onClick={closeDeleteConfirm}>Tutup</button>
            </div>
            <div className="cp-black-market-confirm-body">
              <div className="cp-black-market-confirm-code">CONFIRM_PURGE</div>
              <p>
                {deleteTarget.kind === "owned"
                  ? "Ini akan menghapus item tersebut dari brankas gelap lokal dan membuang sesi teater mini terkait yang belum selesai. Ringkasan cerita yang sudah ditulis ke memori jangka pendek dapat dihapus satu per satu di catatan terbaru pada brankas gelap."
                  : "Ini akan menghapus arsip terbitan tersebut dari pasar berbagi. Salinan yang sudah dibeli ke brankas gelap lokal tidak akan terpengaruh."}
              </p>
              <span>Tindakan ini tidak akan mengembalikan Shadow Credits.</span>
            </div>
            <div className="cp-black-market-modal-actions cp-black-market-confirm-actions">
              <button type="button" disabled={pendingDeleteBusy} onClick={closeDeleteConfirm}>Batal</button>
              <button type="button" className="is-danger" disabled={pendingDeleteBusy} onClick={confirmDeleteTarget}>
                {pendingDeleteBusy ? "DELETING" : "Konfirmasi Hapus"}
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {externalCanvasRequest && launchOwnedTheater ? (
        <div className="cp-black-market-modal cp-black-market-confirm-modal" role="presentation" onClick={cancelExternalCanvasRequest}>
          <section className="cp-black-market-modal-card cp-black-market-confirm-card cp-black-market-external-card" role="dialog" aria-modal="true" aria-label="Konfirmasi kanvas bebas lanjutan" onClick={event => event.stopPropagation()}>
            <div className="cp-black-market-modal-head">
              <div>
                <span>ADVANCED CANVAS</span>
                <strong>{launchOwnedTheater.templateSnapshot.title}</strong>
              </div>
              <button type="button" onClick={cancelExternalCanvasRequest}>Tutup</button>
            </div>
            <div className="cp-black-market-confirm-body">
              <div className="cp-black-market-confirm-code">EXTERNAL_CONTROL_REQUEST</div>
              <p>Teater mini ini menggunakan kanvas bebas lanjutan, yang mungkin mengontrol tampilan halaman saat ini, memutar audio, atau mengakses data halaman lokal. Harap buka segel hanya untuk karya dari kreator tepercaya. Apakah diizinkan?</p>
              <span>Izin kali ini hanya berlaku untuk teater mini yang sedang dibuka; setelah ditutup dan dibuka lagi akan ditanyakan kembali.</span>
            </div>
            <div className="cp-black-market-modal-actions cp-black-market-confirm-actions">
              <button type="button" onClick={cancelExternalCanvasRequest}>Batal</button>
              <button type="button" className="is-primary" onClick={confirmExternalCanvasRequest}>
                Izinkan dan Buka Segel
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {selectedTemplate ? (
        <div className="cp-black-market-modal" role="presentation" onClick={closeTemplatePreview}>
          <section className="cp-black-market-modal-card" role="dialog" aria-modal="true" aria-label="Pratinjau arsip malam" onClick={event => event.stopPropagation()}>
            <div className="cp-black-market-modal-head">
              <div>
                <span>{selectedTemplateMode === "opening" ? "Kanvas Pembuka" : "Arsip Malam"}</span>
                <strong>{selectedTemplate.title}</strong>
              </div>
              <button type="button" onClick={closeTemplatePreview}>Tutup</button>
            </div>
            {selectedTemplateMode === "opening" ? (
              <BlackMarketTheaterHtmlFrame
                title={`Kanvas Pembuka ${selectedTemplate.title}`}
                html={expandForNeutralPreview(selectedTemplate.openingHtml)}
              />
            ) : (
              <>
                <section className="cp-black-market-info-flat" aria-label="Informasi arsip malam">
                  <div className="cp-black-market-info-meta">
                    <span>{getBlackMarketFileNumber(selectedTemplate)}</span>
                    <span>{selectedTemplate.tags.slice(0, 3).join(" / ") || "Belum dikategorikan"}</span>
                  </div>
                  <p className="cp-black-market-file-intro">{expandForNeutralPreview(selectedTemplate.storyText || selectedTemplate.synopsis)}</p>
                  <div className="cp-black-market-file-actions">
                    <button
                      type="button"
                      className="is-primary"
                      onClick={() => selectedOwnedTheater ? openSceneLauncher(selectedOwnedTheater) : void handleTemplatePrimaryAction(selectedTemplate)}
                      disabled={!selectedOwnedTheater && !isOwnPublishedTemplate(selectedTemplate) && walletBusy === "purchase"}
                    >
                      {selectedOwnedTheater || isOwnPublishedTemplate(selectedTemplate) ? "Buka Segel Arsip" : selectedTemplate.source === "community" ? `Beli · ${formatShadowCredits(selectedTemplate.price)}` : "Ambil Gratis"}
                    </button>
                    <button type="button" onClick={closeTemplatePreview}>Amati Dulu</button>
                  </div>
                  <div className="cp-black-market-file-hint">{selectedOwnedTheater || isOwnPublishedTemplate(selectedTemplate) ? "Setelah segel dibuka akan masuk ke teater mini mandiri dan tidak ditulis ke obrolan biasa." : selectedTemplate.source === "community" ? "Setelah dibeli akan disalin ke brankas gelap, lalu pilih karakter untuk membuka segel." : "Setelah diambil gratis akan disalin ke brankas gelap, lalu pilih karakter untuk membuka segel."}</div>
                </section>
              </>
            )}
            {selectedTemplateMode === "opening" ? (
              <div className="cp-black-market-modal-actions">
                <button type="button" onClick={() => setSelectedTemplateMode("info")}>Kembali ke Arsip</button>
                <button
                  type="button"
                  className="is-primary"
                  disabled={(ownedTemplateIds.has(selectedTemplate.id) && !isOwnPublishedTemplate(selectedTemplate)) || walletBusy === "purchase"}
                  onClick={() => void handleTemplatePrimaryAction(selectedTemplate)}
                >
                  {isOwnPublishedTemplate(selectedTemplate) ? "Buka Segel Arsip" : ownedTemplateIds.has(selectedTemplate.id) ? "Sudah Dimiliki" : selectedTemplate.source === "community" ? `Beli · ${formatShadowCredits(selectedTemplate.price)}` : "Ambil Gratis"}
                </button>
              </div>
            ) : null}
          </section>
        </div>
      ) : null}

      {launchOwnedTheater ? (
        <div className={`cp-black-market-modal${activeScene ? " cp-black-market-scene-modal" : ""}`} role="presentation" onClick={closeSceneLayer}>
          <section className={`cp-black-market-modal-card cp-black-market-scene-card${activeScene ? " cp-black-market-scene-session-card" : ""}`} role="dialog" aria-modal="true" aria-label="Buka segel teater mini" onClick={event => event.stopPropagation()}>
            {!activeScene ? (
              <>
                <div className="cp-black-market-modal-head">
                  <div>
                    <span>SELECT TARGET</span>
                    <strong>{launchOwnedTheater.templateSnapshot.title}</strong>
                  </div>
                  <button type="button" onClick={closeSceneLayer}>Tutup</button>
                </div>
                <p className="cp-black-market-modal-copy">Pilih satu karakter untuk masuk ke teater mini mandiri. Jalannya cerita tidak ditulis ke obrolan biasa, dan setelah selesai dapat dipilih untuk diringkas ke memori jangka pendek.</p>
                <div className="cp-black-market-character-grid">
                  {characters.length === 0 ? (
                    <div className="cp-black-market-empty">Belum ada karakter yang tersedia.</div>
                  ) : characters.map(char => {
                    const canResume = launchActiveCharacterIds.has(char.id);
                    return (
                      <button
                        key={char.id}
                        type="button"
                        className={launchCharacterId === char.id ? "is-active" : ""}
                        onClick={() => setLaunchCharacterId(char.id)}
                      >
                        <span>{char.avatar ? <img src={char.avatar} alt="" /> : char.name.slice(0, 1)}</span>
                        <strong>{char.name}</strong>
                        <em>{resolveSceneUserName(char)}{canResume ? " · Bisa Dilanjutkan" : " · Mulai Baru"}</em>
                      </button>
                    );
                  })}
                </div>
                <div className="cp-black-market-modal-actions">
                  <button type="button" onClick={closeSceneLayer}>Batal</button>
                  <button type="button" className="is-primary" disabled={!launchCharacter} onClick={startSceneFromLauncher}>
                    {resumableLaunchScene ? "Lanjutkan Teater Mini" : "Masuk ke Pembuka"}
                  </button>
                </div>
              </>
            ) : (
              <>
                {launchOwnedTheater.templateSnapshot.renderCss ? (
                  <style>{sanitizeRenderCss(launchOwnedTheater.templateSnapshot.renderCss)}</style>
                ) : null}
                <div className="cp-black-market-scene-toolbar" aria-label="Operasi teater mini">
                  <div className="cp-black-market-scene-toolbar-group">
                    <button type="button" aria-label="Kembali ke pasar gelap" onClick={() => requestSceneConfirm("return")}>
                      <ChevronLeft size={20} strokeWidth={2.5} />
                    </button>
                    <button type="button" aria-label="Lanjutkan nanti" onClick={() => requestSceneConfirm("archive")}>
                      <Archive size={18} strokeWidth={2.35} />
                    </button>
                  </div>
                  <div className="cp-black-market-scene-toolbar-group">
                    <button
                      type="button"
                      aria-label="Mulai ulang teater mini"
                      disabled={activeScene.status === "ended" || sceneBusy !== null}
                      onClick={() => requestSceneConfirm("restart")}
                    >
                      <RotateCcw size={18} strokeWidth={2.35} />
                    </button>
                    <button
                      type="button"
                      aria-label="Akhiri dan tulis ke memori"
                      disabled={activeScene.status === "ended" || sceneBusy !== null || activeScene.messages.length === 0}
                      onClick={() => requestSceneConfirm("summary")}
                    >
                      <FileText size={18} strokeWidth={2.35} className={sceneBusy === "summary" ? "cp-spin" : ""} />
                    </button>
                  </div>
                </div>
                <div className="cp-black-market-scene-flow">
                  {externalCanvasAllowed && launchOwnedTheater.templateSnapshot.allowExternalControl ? (
                    <div id="black-market-creator-layer" className="cp-black-market-creator-layer" />
                  ) : null}
                  <BlackMarketTheaterHtmlFrame
                    key={activeScene.id}
                    title={`Kanvas Pembuka ${launchOwnedTheater.templateSnapshot.title}`}
                    html={expandForScene(launchOwnedTheater.templateSnapshot.openingHtml)}
                    allowExternalControl={externalCanvasAllowed && launchOwnedTheater.templateSnapshot.allowExternalControl}
                    collapsible
                  />
                  <div className="cp-black-market-scene-log">
                    {activeScene.messages.length === 0 ? (
                      <p className="cp-black-market-scene-empty">Pembuka telah dimuat. Masukkan kalimat atau tindakan pertama agar karakter menyambut alur cerita ini.</p>
                    ) : activeScene.messages.map(message => {
                      const isLastMessage = activeScene.messages[activeScene.messages.length - 1]?.id === message.id;
                      const canMutateScene = activeScene.status === "active" && sceneBusy === null;
                      const canRetryAssistant = canMutateScene && message.role === "assistant";
                      const canRetryUser = canMutateScene && message.role === "user" && isLastMessage;
                      return (
                        <article key={message.id} className={`cp-black-market-scene-message is-${message.role}`}>
                          <div className="cp-black-market-scene-message-head">
                            <span>{message.role === "assistant" ? activeScene.characterName : activeScene.userName}</span>
                            <span className="cp-black-market-scene-message-actions" aria-label="Operasi pesan">
                              <button
                                type="button"
                                onClick={() => void copySceneMessage(message.content)}
                                aria-label="Salin teks asli"
                                title="Salin"
                              >
                                <Copy size={12} />
                              </button>
                              {message.role === "user" ? (
                                <button
                                  type="button"
                                  onClick={() => beginEditSceneUserMessage(message)}
                                  disabled={!canMutateScene}
                                  aria-label="Edit dan ulangi ke belakang"
                                  title="Edit"
                                >
                                  <Pencil size={12} />
                                </button>
                              ) : null}
                              {canRetryAssistant ? (
                                <button
                                  type="button"
                                  onClick={() => void retrySceneFromAssistantMessage(message)}
                                  aria-label="Coba ulang dari sini ke bawah"
                                  title="Coba ulang ke bawah"
                                >
                                  <RotateCcw size={12} />
                                </button>
                              ) : null}
                              {canRetryUser ? (
                                <button
                                  type="button"
                                  onClick={() => void retrySceneFromUserMessage(message)}
                                  aria-label="Buat ulang"
                                  title="Buat ulang"
                                >
                                  <RotateCcw size={12} />
                                </button>
                              ) : null}
                            </span>
                          </div>
                          <BlackMarketSceneMessageContent
                            content={message.content}
                            template={launchOwnedTheater.templateSnapshot}
                            characterName={activeScene.characterName}
                            userName={activeScene.userName}
                            messageId={message.id}
                            allowExternalControl={externalCanvasAllowed && launchOwnedTheater.templateSnapshot.allowExternalControl}
                          />
                        </article>
                      );
                    })}
                    {sceneBusy === "reply" ? (
                      <article className="cp-black-market-scene-message is-assistant is-thinking" aria-live="polite">
                        <span>{activeScene.characterName}</span>
                        <div className="cp-black-market-thinking-text">
                          Sedang berpikir
                          <i aria-hidden="true" />
                          <i aria-hidden="true" />
                          <i aria-hidden="true" />
                        </div>
                      </article>
                    ) : null}
                  </div>
                  {activeScene.summary ? (
                    <div className="cp-black-market-scene-summary">
                      <span>RECENT_THEATER</span>
                      <p>{activeScene.summary}</p>
                    </div>
                  ) : null}
                </div>
                {activeScene.status === "active" ? (
                  <div className="cp-black-market-scene-input-wrap">
                    {editingSceneMessageId ? (
                      <div className="cp-black-market-scene-editing">
                        <span>Sedang mengedit tindakan riwayat</span>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingSceneMessageId(null);
                            setSceneInput("");
                          }}
                        >
                          Batal
                        </button>
                      </div>
                    ) : null}
                    <div className="cp-black-market-scene-input">
                      <textarea
                        value={sceneInput}
                        onChange={event => setSceneInput(event.target.value)}
                        rows={3}
                        placeholder={editingSceneMessageId ? "Setelah diubah dan dikirim, cerita berikutnya akan ditulis ulang..." : "Masukkan tindakan, dialog, atau pilihan Anda..."}
                        disabled={sceneBusy !== null}
                      />
                      <button type="button" className="is-primary" disabled={!sceneInput.trim() || sceneBusy !== null} onClick={() => void handleSceneSubmit()}>
                        {sceneBusy === "reply" ? "Membuat" : editingSceneMessageId ? "Tulis Ulang" : "Kirim"}
                      </button>
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}
