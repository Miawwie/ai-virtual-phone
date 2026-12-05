// lib/mixology/mascot-tools.ts
// Racikan Eksklusif · Eksekutor Alat Maskot: asisten desktop menulis langsung ke lemari minuman dan resep.
//
// Memakai penyimpanan dan aturan yang sama dengan antarmuka lemari minuman: item bawaan resmi dan karya orang lain yang diimpor ke lemari tidak boleh diubah,
// isi utama kartu karakter yang diimpor disegel (alat juga hanya mengembalikan metadata); penghapusan sengaja tidak disediakan — maskot hanya membuat dan tidak membongkar,
// membongkar barang diserahkan kepada pengguna sendiri di lemari minuman (di sana ada dialog konfirmasi).
// Spesifikasi penulisan tiap jenis bahan diambil sesuai kebutuhan lewat «读取制作说明» (diturunkan dari sumber yang sama dengan prompt delegasi untuk manusia),
// di sini hanya melakukan validasi field: ketentuan validasi diselaraskan dengan importer (transfer.ts) dan editor, pesan error diberikan pada tingkat yang bisa diperbaiki.

import type { ToolResult } from "../tool-executor";
import {
    MIX_KIND_LABELS,
    MIX_SLOT_ORDER,
    createMixId,
    mixPanelLayoutSummary,
    normalizeMixPanelLayout,
    normalizeMixTags,
    type MixCharacterCard,
    type MixCondition,
    type MixFilterRule,
    type MixMaterial,
    type MixMaterialKind,
    type MixSlotEntry,
    type MixTicketVar,
    normalizeMixConnectorNames,
    normalizeMixDialogueButton,
    MIX_CONNECTOR_NAME_RE,
} from "./types";
import {
    MIX_CABINET_UPDATED_EVENT,
    getMixMaterial,
    isMixBuiltinId,
    listMixBuiltins,
    loadMixCabinet,
    loadMixRecipes,
    saveMixMaterial,
    saveMixRecipe,
    findMixConnector,
    loadMixConnectors,
    saveMixConnector,
    deleteMixConnector,
} from "./storage";
import { MIX_CONNECTOR_KEY_PLACEHOLDER, MIX_CONNECTOR_PRESETS, parseMixConnectorHeaders } from "./connectors";

import { buildMixCraftSpec } from "./crafting-guides";
import { isMixCardFreeform, MIX_CARD_FIELD_KEYS, normalizeMixCardProfile } from "./card-freeform";
import { normalizePartCondition } from "./hall-parts";

/** Memberi tahu aplikasi Racikan Eksklusif yang sedang terbuka untuk memuat ulang daftar setelah berhasil menulis ke penyimpanan, jika tidak antarmuka baru refresh saat pengguna berinteraksi */
function broadcastCabinetUpdated(): void {
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(MIX_CABINET_UPDATED_EVENT));
}

/** Apakah disegel: aturan yang sama dengan isSealedMaterial (mixology-shared.tsx) pada antarmuka lemari minuman —
 *  hanya «kartu karakter milik orang lain yang diambil dari halaman bahan minuman» yang menyembunyikan isi utama. Tidak di-import dari lapisan komponen agar tidak menyeret UI ke dalam lib. */
function isSealed(material: MixMaterial): boolean {
    return Boolean(material.imported) && material.kind === "character";
}

const KIND_SET = new Set<string>(MIX_SLOT_ORDER);

function asKind(value: unknown): MixMaterialKind | null {
    return typeof value === "string" && KIND_SET.has(value) ? (value as MixMaterialKind) : null;
}

function text(value: unknown): string {
    return typeof value === "string" ? value : "";
}

/** Label asal bahan: bawaan resmi / impor ke lemari / buatan sendiri */
function originOf(material: MixMaterial): string {
    if (isMixBuiltinId(material.id)) return "Resmi";
    return material.imported ? "Impor (karya orang lain, tidak dapat diubah)" : "Buatan sendiri";
}

// ── Daftar Isi Lemari Minuman ─────────────────────────────────────────

export function mixToolListCabinet(args: Record<string, unknown>): ToolResult {
    const NAME = "列出酒柜";
    const kindArg = args.kind === undefined || args.kind === "" ? null : asKind(args.kind);
    if (args.kind !== undefined && args.kind !== "" && !kindArg) {
        return { name: NAME, success: false, error: `Jenis bahan tidak dikenal: ${String(args.kind)}. Pilihan: ${MIX_SLOT_ORDER.join(" / ")}` };
    }
    const cabinet = loadMixCabinet().filter((m) => !kindArg || m.kind === kindArg);
    const builtins = (kindArg ? listMixBuiltins(kindArg) : listMixBuiltins()).slice();
    const lines: string[] = [];
    lines.push(`Lemari minuman memiliki ${cabinet.length} item${kindArg ? ` «${MIX_KIND_LABELS[kindArg]}»` : " bahan"}, item bawaan resmi ${builtins.length} item.`);
    for (const m of [...cabinet].sort((a, b) => b.updatedAt - a.updatedAt)) {
        lines.push(`· [${m.id}] ${MIX_KIND_LABELS[m.kind]} «${m.name}» (${originOf(m)})${m.hook ? ` — ${m.hook.slice(0, 40)}` : ""}`);
    }
    for (const m of builtins) {
        lines.push(`· [${m.id}] ${MIX_KIND_LABELS[m.kind]} «${m.name}» (Resmi)`);
    }
    const recipes = loadMixRecipes();
    if (!kindArg && recipes.length) {
        lines.push(`Tersedia ${recipes.length} resep racikan: ${recipes.map((r) => `«${r.name}»`).join(", ")}`);
    }
    return { name: NAME, success: true, data: lines.join("\n") };
}

// ── Membaca Bahan ─────────────────────────────────────────

/** Mencari bahan berdasarkan id atau nama; jika nama ganda tampilkan daftar kandidat agar model datang lagi membawa id */
function findMaterial(args: Record<string, unknown>): { ok?: MixMaterial; err?: string } {
    const id = text(args.id).trim();
    if (id) {
        const m = getMixMaterial(id);
        return m ? { ok: m } : { err: `Tidak ada bahan dengan id ${id}.` };
    }
    const name = text(args.name).trim();
    if (!name) return { err: "Harap kirim salah satu dari id atau name." };
    const all = [...loadMixCabinet(), ...listMixBuiltins()];
    const hits = all.filter((m) => m.name === name);
    if (hits.length === 0) return { err: `Di lemari minuman tidak ada bahan bernama «${name}». Bisa diperiksa dulu memakai 列出酒柜.` };
    if (hits.length > 1) return { err: `Ada ${hits.length} bahan yang sama-sama bernama «${name}»: ${hits.map((m) => `[${m.id}] ${MIX_KIND_LABELS[m.kind]}`).join(", ")}. Silakan panggil lagi dengan menyertakan id.` };
    return { ok: hits[0] };
}

function describeMaterial(material: MixMaterial): string {
    const lines: string[] = [];
    lines.push(`[${material.id}] ${MIX_KIND_LABELS[material.kind]} «${material.name}» (${originOf(material)})`);
    if (material.hook) lines.push(`Deskripsi singkat: ${material.hook}`);
    if (material.tags?.length) lines.push(`Tag: ${material.tags.join(", ")}`);
    const field = (label: string, value: string | undefined) => {
        if (value?.trim()) lines.push(`【${label}】\n${value}`);
    };
    switch (material.kind) {
        case "character": {
            const c = material as MixCharacterCard;
            if (isMixCardFreeform(c)) {
                // Mode satu-kotak: kedua teks utama diberikan apa adanya (subbagian ## disusun sendiri oleh penulis), untuk mengubahnya pakai profileText / worldText
                lines.push("Cara penulisan profil: satu kotak (profileMode = freeform; untuk mengubah profil kirimkan teks utama utuh profileText / worldText)");
                field("Profil Karakter", c.profileText); field("Dunia & Alur", c.worldText);
            } else {
                field("Informasi Dasar", c.baseInfo); field("Kepribadian", c.personality); field("Penampilan", c.appearance);
                field("Latar Belakang", c.background); field("Dunia", c.worldview); field("Kognisi Awal", c.cognition);
                field("Relasi & Identitas", c.relations); field("Alur Saat Ini", c.plot); field("Pengaturan Tambahan", c.extra);
            }
            c.openings.forEach((o, i) => field(`Kalimat Pembuka ${i + 1}`, o));
            if (c.examples?.length) field("Contoh Dialog", c.examples.map((e) => `${e.role}: ${e.text}`).join("\n"));
            field("Kanvas Pembuka", c.canvas);
            break;
        }
        case "persona":
            field("Nama Kamu", material.userName); field("Persona Pengguna", material.content);
            break;
        case "ticket":
            field("Kontrak Output", material.contract); field("Kode Render", material.renderHtml);
            field("Data Contoh Pratinjau", material.previewRaw);
            field("Pengiriman Balik Riwayat", material.historyFeed === "all" ? "all (kirim balik semua giliran)" : material.historyFeed === "none" ? "none (tidak dikirim balik sama sekali)" : undefined);
            if (material.vars?.length) field("Variabel yang Diingat", material.vars.map((v) => `${v.name}${v.initial ? `=${v.initial}` : ""}`).join(", "));
            break;
        case "garnish":
            field("CSS Tampilan", material.css);
            break;
        case "encore":
            field("Kontrak Output", material.contract); field("Kode Render", material.renderHtml ?? material.html);
            field("Data Contoh Pratinjau", material.previewRaw);
            field("Pengiriman Balik Riwayat", material.historyFeed === "all" ? "all (kirim balik semua giliran)" : material.historyFeed === "none" ? "none (tidak dikirim balik sama sekali)" : undefined);
            break;
        case "filter":
            field("Aturan Pembersihan", material.rules.map((r, i) => `${i + 1}. /${r.find}/ → ${r.replace || "(Hapus)"} (${r.mode === "display" ? "Hanya Tampilan" : "Masuk Konteks"})`).join("\n"));
            break;
        case "mechanism":
            if (material.trusted) lines.push("Mode eksekusi: Mode Tepercaya (trusted = true, kode dijalankan langsung di dalam halaman sesi, mendaftarkan slot dan hook memakai mix.slot / mix.on)");
            field(material.trusted ? "Kode" : "Logika Hook", material.script); field("Kode Antarmuka", material.panelHtml);
            field("Penempatan", material.layout ? mixPanelLayoutSummary(material.layout) : undefined);
            if (material.dialogueButton?.icon) field("Tombol Dialog", `${material.dialogueButton.icon}${material.dialogueButton.title ? ` ${material.dialogueButton.title}` : ""}`);
            if (material.connectors?.length) {
                field("Konektor yang Dibutuhkan", material.connectors.map((n) => `${n}${findMixConnector(n) ? " (sudah dikonfigurasi di perangkat lokal pengguna)" : " (belum dikonfigurasi di perangkat lokal pengguna, perlu dibuat di menu «Konektor» pada lemari minuman)"}`).join("\n"));
            }
            break;
        default:
            field(`Isi ${MIX_KIND_LABELS[material.kind]}`, (material as { content?: string }).content);
    }
    return lines.join("\n");
}

export function mixToolReadMaterial(args: Record<string, unknown>): ToolResult {
    const NAME = "读取材料";
    const r = findMaterial(args);
    if (!r.ok) return { name: NAME, success: false, error: r.err };
    if (isSealed(r.ok)) {
        return {
            name: NAME, success: true,
            data: `[${r.ok.id}] Kartu karakter «${r.ok.name}» adalah karya orang lain yang dimasukkan ke lemari dari halaman bahan minuman, isi utamanya disegel (aturan sama dengan antarmuka lemari minuman), tidak dapat dibaca maupun diubah.${r.ok.hook ? `\nDeskripsi singkat: ${r.ok.hook}` : ""}`,
        };
    }
    return { name: NAME, success: true, data: describeMaterial(r.ok) };
}

// ── Membaca Spesifikasi Pembuatan ─────────────────────────────────────

export function mixToolReadCraftSpec(args: Record<string, unknown>): ToolResult {
    const NAME = "读取制作说明";
    const kind = asKind(args.kind);
    if (!kind) return { name: NAME, success: false, error: `Harap kirim jenis bahan kind. Pilihan: ${MIX_SLOT_ORDER.join(" / ")}` };
    return { name: NAME, success: true, data: buildMixCraftSpec(kind) };
}

// ── Membuat / Memperbarui Bahan ──────────────────────────────────

type FieldSpec = { key: string; kinds: MixMaterialKind[] };
/** Field isi utama yang diizinkan ditulis untuk tiap kind (metadata name/hook/tags berlaku umum untuk semua jenis, diproses terpisah) */
const CONTENT_FIELDS: FieldSpec[] = [
    { key: "content", kinds: ["persona", "preface", "base", "flavor", "glass", "strength", "checklist"] },
    // Kata pengantar dapat menimpa seluruh set judul bagian (objek {base:"…",character:"…",…}, kunci kosong memakai default)
    { key: "sectionTitles", kinds: ["preface"] },
    { key: "userName", kinds: ["persona"] },
    { key: "baseInfo", kinds: ["character"] },
    { key: "personality", kinds: ["character"] },
    { key: "appearance", kinds: ["character"] },
    { key: "background", kinds: ["character"] },
    { key: "worldview", kinds: ["character"] },
    { key: "cognition", kinds: ["character"] },
    { key: "relations", kinds: ["character"] },
    { key: "plot", kinds: ["character"] },
    { key: "extra", kinds: ["character"] },
    // Profil satu kotak: saat profileMode="freeform" kedua teks utama masing-masing satu field, sembilan field kotak terpisah di atas tidak lagi dipakai
    { key: "profileMode", kinds: ["character"] },
    { key: "profileText", kinds: ["character"] },
    { key: "worldText", kinds: ["character"] },
    { key: "canvas", kinds: ["character"] },
    { key: "openings", kinds: ["character"] },
    { key: "examples", kinds: ["character"] },
    { key: "contract", kinds: ["ticket", "encore"] },
    { key: "renderHtml", kinds: ["ticket", "encore"] },
    { key: "previewRaw", kinds: ["ticket", "encore"] },
    { key: "historyFeed", kinds: ["ticket", "encore"] },
    { key: "vars", kinds: ["ticket"] },
    { key: "css", kinds: ["garnish"] },
    { key: "rules", kinds: ["filter"] },
    { key: "script", kinds: ["mechanism"] },
    { key: "panelHtml", kinds: ["mechanism"] },
    { key: "layout", kinds: ["mechanism"] },
    // Nama konektor yang akan dipakai antarmuka (array string); mix.call hanya meloloskan yang sudah dideklarasikan
    { key: "connectors", kinds: ["mechanism"] },
    // Tombol dialog (penulisan lama, masih dikenali): {icon, title}. Penulisan baru didaftarkan di dalam kode antarmuka dengan window.mix.dialogueButton({icon,title})
    { key: "dialogueButton", kinds: ["mechanism"] },
    // Mode tepercaya: kode dijalankan langsung di dalam halaman (tidak masuk sandbox)
    { key: "trusted", kinds: ["mechanism"] },
];

function normalizeOpenings(value: unknown): string[] | { err: string } {
    if (!Array.isArray(value)) return { err: "openings harus berupa array string, tiap elemen satu kalimat pembuka." };
    const list = value.filter((o): o is string => typeof o === "string" && Boolean(o.trim())).map((o) => o.trim());
    return list;
}

function normalizeExamples(value: unknown): { role: "user" | "char"; text: string }[] | { err: string } {
    if (!Array.isArray(value)) return { err: 'examples harus berupa array, elemen berbentuk {"role":"user"|"char","text":"…"}.' };
    const out: { role: "user" | "char"; text: string }[] = [];
    for (const item of value) {
        const role = (item as Record<string, unknown>)?.role;
        const t = (item as Record<string, unknown>)?.text;
        if ((role !== "user" && role !== "char") || typeof t !== "string" || !t.trim()) {
            return { err: 'Ada elemen yang tidak sah di examples: role hanya boleh "user" atau "char", dan text tidak boleh kosong.' };
        }
        out.push({ role, text: t.trim() });
    }
    return out;
}

function normalizeVars(value: unknown): MixTicketVar[] | { err: string } {
    if (!Array.isArray(value)) return { err: 'vars harus berupa array, elemen berbentuk {"name":"Keakraban","initial":"50"}.' };
    const out: MixTicketVar[] = [];
    for (const item of value) {
        const name = text((item as Record<string, unknown>)?.name).trim();
        if (!name) return { err: "Ada elemen yang kehilangan name di vars." };
        const initial = text((item as Record<string, unknown>)?.initial).trim();
        out.push(initial ? { name, initial } : { name });
    }
    return out;
}

function normalizeRules(value: unknown): MixFilterRule[] | { err: string } {
    if (!Array.isArray(value) || value.length === 0) return { err: 'rules harus berupa array tidak kosong, elemen berbentuk {"find":"…","replace":"…","mode":"display"|"context"}.' };
    const out: MixFilterRule[] = [];
    for (const [i, item] of value.entries()) {
        const record = item as Record<string, unknown>;
        const find = text(record?.find);
        const mode = record?.mode;
        if (!find.trim()) return { err: `Aturan ke-${i + 1} kehilangan find.` };
        if (mode !== "display" && mode !== "context") return { err: `Mode pada aturan ke-${i + 1} harus berupa "display" (Hanya Tampilan) atau "context" (Masuk Konteks).` };
        try {
            new RegExp(find, "g");
        } catch {
            return { err: `Gagal mengompilasi regex pada aturan ke-${i + 1}: ${find} (jangan menyertakan pembatas garis miring atau backtick).` };
        }
        out.push({ find, replace: text(record?.replace), mode });
    }
    return out;
}

/** Menggabungkan field isi utama dari parameter alat ke dalam objek bahan; mengembalikan pesan error atau null */
function applyContentFields(target: Record<string, unknown>, kind: MixMaterialKind, args: Record<string, unknown>): string | null {
    for (const spec of CONTENT_FIELDS) {
        if (args[spec.key] === undefined) continue;
        if (!spec.kinds.includes(kind)) {
            return `Field ${spec.key} tidak berlaku untuk ${MIX_KIND_LABELS[kind]} (berlaku untuk: ${spec.kinds.map((k) => MIX_KIND_LABELS[k]).join("/")}).`;
        }
        switch (spec.key) {
            case "openings": {
                const r = normalizeOpenings(args[spec.key]);
                if (!Array.isArray(r)) return r.err;
                target.openings = r;
                break;
            }
            case "examples": {
                const r = normalizeExamples(args[spec.key]);
                if (!Array.isArray(r)) return r.err;
                target.examples = r;
                break;
            }
            case "vars": {
                const r = normalizeVars(args[spec.key]);
                if (!Array.isArray(r)) return r.err;
                target.vars = r;
                break;
            }
            case "rules": {
                const r = normalizeRules(args[spec.key]);
                if (!Array.isArray(r)) return r.err;
                target.rules = r;
                break;
            }
            case "layout": {
                const normalized = normalizeMixPanelLayout(args[spec.key]);
                if (!normalized) return 'layout harus berupa objek tata letak, seperti {"slot":"inputbar-left","icon":"🎲","autoHeight":true}.';
                target.layout = normalized;
                break;
            }
            case "trusted": {
                const v = args[spec.key];
                if (v !== true && v !== false) return "trusted hanya boleh berupa true (Mode Tepercaya: kode berjalan langsung di dalam halaman) atau false (sandbox).";
                if (v) target.trusted = true; else delete target.trusted;
                break;
            }
            case "dialogueButton": {
                const raw = args[spec.key];
                if (raw === null || raw === "" || raw === false) { delete target.dialogueButton; break; }
                const button = normalizeMixDialogueButton(raw);
                if (!button) return 'dialogueButton harus berupa {"icon":"🔊","title":"Bacakan kalimat ini"} (icon wajib diisi, satu-dua emoji atau satu karakter); kirim null untuk membatalkan.';
                target.dialogueButton = button;
                break;
            }
            case "connectors": {
                const names = normalizeMixConnectorNames(args[spec.key]);
                if (Array.isArray(args[spec.key]) && (args[spec.key] as unknown[]).length && !names.length) {
                    return 'connectors harus berupa array nama, nama hanya boleh memakai huruf kecil, angka, -, _, diawali huruf atau angka (seperti ["tts"]).';
                }
                if (names.length) target.connectors = names;
                else delete target.connectors;
                break;
            }
            case "historyFeed": {
                const v = args[spec.key];
                if (v !== "latest" && v !== "all" && v !== "none") return 'historyFeed hanya boleh berupa "latest" (hanya kirim balik giliran paling akhir, default), "all" (kirim balik semua giliran), atau "none" (tidak dikirim balik sama sekali).';
                if (v === "latest") delete target.historyFeed;
                else target.historyFeed = v;
                break;
            }
            case "profileMode": {
                const v = args[spec.key];
                if (v !== "form" && v !== "freeform") return 'profileMode hanya boleh berupa "form" (formulir terpisah, default) atau "freeform" (satu kotak: Profil Karakter / Dunia & Alur masing-masing satu teks utama).';
                target.profileMode = v;
                break;
            }
            default: {
                const value = args[spec.key];
                if (typeof value !== "string") return `Field ${spec.key} harus berupa string.`;
                target[spec.key] = value;
            }
        }
    }
    if (kind === "character") {
        // Normalisasi mode profil: jika mengirim teks utama utuh tanpa menyebut mode, dianggap beralih ke mode satu-kotak;
        // jika kartu satu-kotak dikirimi field kotak terpisah akan diabaikan secara diam-diam, sehingga langsung ditolak dan diarahkan.
        const gaveText = args.profileText !== undefined || args.worldText !== undefined;
        if (gaveText && args.profileMode === undefined && target.profileMode !== "freeform") target.profileMode = "freeform";
        const gaveFields = MIX_CARD_FIELD_KEYS.filter((key) => args[key] !== undefined);
        if (target.profileMode === "freeform" && gaveFields.length) {
            return `Profil kartu ini berbentuk satu kotak, field kotak terpisah ${gaveFields.join("/")} tidak akan berlaku. Silakan ubah dengan mengirim profileText (teks utuh Profil Karakter) / worldText (teks utuh Dunia & Alur), atau kirim profileMode:"form" terlebih dahulu untuk kembali ke formulir terpisah sebelum mengubahnya.`;
        }
        Object.assign(target, normalizeMixCardProfile(target as unknown as MixCharacterCard));
        for (const key of [...MIX_CARD_FIELD_KEYS, "profileMode", "profileText", "worldText"] as const) {
            if (target[key] === undefined) delete target[key];
        }
    }
    return null;
}

/** Validasi sumber sampul: URL image host / jarak jauh atau dataURL, selain itu (path lokal, string pendek karangan) ditolak */
function normalizeCover(value: unknown): string | { err: string } {
    const cover = text(value).trim();
    if (/^https?:\/\//.test(cover) || cover.startsWith("data:image/")) return cover;
    return { err: "cover harus berupa alamat gambar http(s) (bisa didapat dengan mengunggah ke image host lewat paket pemrosesan gambar) atau dataURL yang diawali data:image/." };
}

/**
 * Saran kualitas: tidak menghalangi penyimpanan, tetapi menyoroti bagian yang masih tipis ke dalam respons sukses —
 * panduan penggunaan mengharuskan maskot menindaklanjuti dan melengkapinya, ini adalah sisi panduan lunak untuk mencegah bermalas-malasan.
 */
function qualityHints(material: Record<string, unknown>, kind: MixMaterialKind): string {
    if (kind === "ticket") {
        const contract = typeof material.contract === "string" ? material.contract.trim().length : 0;
        if (contract > 0 && contract < 300)
            return `\nSaran kualitas (disarankan dilengkapi memakai 更新材料):\n- Kontrak output baru ${contract} karakter, tidak cukup menopang status bar yang berisi — satu kartu umumnya 6~10 item, item deskriptif diminta ditulis sebagai kalimat lengkap berdetail, ditambah satu-dua subbagian teks panjang (lihat ketentuan kepadatan informasi di panduan pembuatan)`;
        return "";
    }
    if (kind === "encore") {
        const contract = typeof material.contract === "string" ? material.contract.trim().length : 0;
        if (contract > 0 && contract < 300)
            return `\nSaran kualitas (disarankan dilengkapi memakai 更新材料):\n- Kontrak output baru ${contract} karakter — teater mini adalah sajian tambahan yang dibaca pemain saat menunggu generasi, kontrak harus menuntut bobot konten tiap giliran setara karya mini (utas kiriman sosial yang utuh / satu babak drama pendek utuh, sekitar sepuluh baris mulai dua-tiga ratus karakter, lihat panduan pembuatan), pertunjukan tambahan tiga-lima baris sama saja tidak tampil`;
        return "";
    }
    if (kind !== "character") return "";
    const hints: string[] = [];
    const len = (key: string) => (typeof material[key] === "string" ? (material[key] as string).trim().length : 0);
    const openings = Array.isArray(material.openings) ? material.openings.length : 0;
    if (openings < 2) hints.push("Kalimat pembuka baru satu opsi, tulis 2~3 opsi dengan sudut masuk berbeda sesuai spesifikasi untuk dipilih pemain");
    if (Array.isArray(material.openings)) {
        const thin = (material.openings as unknown[]).filter((o) => typeof o === "string" && o.trim().length > 0 && o.trim().length < 300).length;
        if (thin > 0) hints.push(`Ada ${thin} kalimat pembuka kurang dari 300 karakter — tiap opsi minimal empat-lima ratus karakter, latar, tindakan, dialog, dan isi batin disusun menjadi satu adegan utuh, serta ditulis memakai penanda narasi utama («» dialog, *…* isi hati, 【】 baris latar)`);
    }
    const examples = Array.isArray(material.examples) ? material.examples.length : 0;
    if (examples < 6) hints.push(`Contoh dialog baru ${Math.floor(examples / 2)} giliran, disarankan dilengkapi hingga 3~5 giliran untuk mengunci gaya bahasa`);
    const canvas = len("canvas");
    if (!canvas) hints.push("Belum ada kanvas pembuka — lengkapi satu halaman sampul utuh sesuai «Spesifikasi Pembuatan Kanvas»");
    else if (canvas < 6000) hints.push(`Kanvas pembuka baru ${canvas} karakter, bobotnya kurang — kanvas adalah satu halaman panjang setinggi beberapa layar (umumnya 4~5 modul, di dalam modul bisa memakai lipatan/klik interaktif untuk menyimpan konten), buat tiap modul dalam dan padat, jangan disusutkan menjadi satu kartu informasi saja`);
    if (material.profileMode === "freeform") {
        // Mode satu kotak melihat teks utuh: bobot masing-masing bagian kira-kira setara total empat-lima kotak pada mode formulir terpisah
        for (const [key, label] of [["profileText", "Profil Karakter"], ["worldText", "Dunia & Alur"]] as const) {
            if (len(key) === 0) hints.push(`${label} masih kosong`);
            else if (len(key) < 240) hints.push(`${label} masih tipis (${len(key)} karakter), pisahkan kepribadian/latar belakang/dunia/relasi, dll. memakai subbagian ##, lalu padatkan masing-masing dengan detail konkret`);
        }
    } else {
        for (const [key, label] of [["personality", "Kepribadian"], ["background", "Latar Belakang"], ["worldview", "Dunia"], ["relations", "Relasi & Identitas"]] as const) {
            if (len(key) === 0) hints.push(`${label} masih kosong`);
            else if (len(key) < 60) hints.push(`${label} masih tipis (${len(key)} karakter), padatkan dengan rincian perilaku konkret`);
        }
    }
    return hints.length ? `\nSaran kualitas (disarankan dilengkapi memakai 更新材料):\n- ${hints.join("\n- ")}` : "";
}

/** Validasi hasil jadi: ketentuan sama dengan importer/editor, sebutkan langsung apa yang kurang */
function validateMaterial(material: Record<string, unknown>, kind: MixMaterialKind): string | null {
    const has = (key: string) => typeof material[key] === "string" && (material[key] as string).trim().length > 0;
    switch (kind) {
        case "character":
            if (!Array.isArray(material.openings) || material.openings.length === 0) return "Kartu karakter minimal harus memiliki satu kalimat pembuka (openings), jika tidak sesi tidak bisa dimulai.";
            return null;
        case "persona": case "preface": case "base": case "flavor": case "glass": case "strength": case "checklist":
            if (!has("content")) return `${MIX_KIND_LABELS[kind]} kehilangan isi utama (content).`;
            return null;
        case "ticket":
            if (!has("contract")) return "Tiket kehilangan kontrak output (contract).";
            if (!has("renderHtml")) return "Tiket kehilangan kode render (renderHtml).";
            return null;
        case "garnish":
            if (!has("css")) return "Tampilan kehilangan CSS (css).";
            return null;
        case "encore":
            if (!has("renderHtml")) return "Tail kehilangan kode render (renderHtml).";
            return null;
        case "filter":
            if (!Array.isArray(material.rules) || material.rules.length === 0) return "Filter minimal harus memiliki satu aturan (rules).";
            return null;
        case "mechanism":
            if (material.trusted === true && !has("script")) return "Mekanisme mode tepercaya wajib memiliki script (kode dijalankan di dalam halaman, mendaftarkan slot dan hook memakai mix.slot / mix.on).";
            if (!has("script") && !has("panelHtml")) return "Logika hook (script) dan kode antarmuka (panelHtml) pada mekanisme minimal harus ditulis salah satunya.";
            return null;
    }
}

export function mixToolCreateMaterial(args: Record<string, unknown>): ToolResult {
    const NAME = "创建材料";
    const kind = asKind(args.kind);
    if (!kind) return { name: NAME, success: false, error: `Harap kirim jenis bahan kind. Pilihan: ${MIX_SLOT_ORDER.join(" / ")}` };
    const name = text(args.name).trim();
    if (!name) return { name: NAME, success: false, error: "Harap kirim nama bahan name." };

    const now = Date.now();
    const material: Record<string, unknown> = { id: createMixId("mixmat"), kind, name, createdAt: now, updatedAt: now };
    if (kind === "character") {
        material.charName = text(args.charName).trim() || name;
        material.openings = [];
    }
    const hook = text(args.hook).trim();
    if (hook) material.hook = hook;
    const tags = normalizeMixTags(args.tags);
    if (tags.length) material.tags = tags;
    if (args.cover !== undefined) {
        // Sampul hanya diterima oleh kartu karakter: sampul daftar untuk jenis lain dibuat otomatis dari hasil render, tidak disimpan ke database maupun diunggah
        if (kind !== "character") return { name: NAME, success: false, error: "Hanya kartu karakter yang membutuhkan cover — sampul daftar untuk tiket/dekorasi/tail dibuat otomatis dari hasil render, tidak menerima gambar sampul." };
        const cover = normalizeCover(args.cover);
        if (typeof cover !== "string") return { name: NAME, success: false, error: cover.err };
        material.cover = cover;
    }

    const fieldErr = applyContentFields(material, kind, args);
    if (fieldErr) return { name: NAME, success: false, error: fieldErr };
    const invalid = validateMaterial(material, kind);
    if (invalid) return { name: NAME, success: false, error: invalid };

    saveMixMaterial(material as unknown as MixMaterial);
    broadcastCabinetUpdated();
    return {
        name: NAME, success: true,
        data: `${MIX_KIND_LABELS[kind]} «${name}» telah dimasukkan ke lemari minuman (id: ${material.id}). Pengguna dapat melihat detail dan pratinjau efek di lemari minuman pada aplikasi Racikan Eksklusif, lalu meraciknya menjadi sesi di bar.${qualityHints(material, kind)}`,
    };
}

export function mixToolUpdateMaterial(args: Record<string, unknown>): ToolResult {
    const NAME = "更新材料";
    const r = findMaterial(args);
    if (!r.ok) return { name: NAME, success: false, error: r.err };
    const existing = r.ok;
    if (isMixBuiltinId(existing.id)) return { name: NAME, success: false, error: "Item bawaan resmi tidak dapat diubah. Bisa menjadikannya acuan untuk membuat bahan baru." };
    if (existing.imported) return { name: NAME, success: false, error: "Karya orang lain yang diimpor ke lemari tidak dapat diubah (aturan sama dengan antarmuka lemari minuman). Bisa membuat bahan sendiri yang baru." };
    if (args.kind !== undefined && asKind(args.kind) !== existing.kind) {
        return { name: NAME, success: false, error: `Jenis bahan tidak bisa diubah (item ini adalah ${MIX_KIND_LABELS[existing.kind]}). Jika ingin mengganti jenis, silakan buat baru.` };
    }

    const next: Record<string, unknown> = { ...existing };
    const changed: string[] = [];
    const newName = text(args.name).trim();
    if (newName && newName !== existing.name) {
        next.name = newName;
        if (existing.kind === "character") next.charName = text(args.charName).trim() || newName;
        changed.push("name");
    } else if (existing.kind === "character" && text(args.charName).trim()) {
        next.charName = text(args.charName).trim();
        changed.push("charName");
    }
    if (args.hook !== undefined) { next.hook = text(args.hook).trim(); changed.push("hook"); }
    if (args.tags !== undefined) { next.tags = normalizeMixTags(args.tags); changed.push("tags"); }
    if (args.cover !== undefined) {
        if (existing.kind !== "character") return { name: NAME, success: false, error: "Hanya kartu karakter yang membutuhkan cover — sampul daftar untuk tiket/dekorasi/tail dibuat otomatis dari hasil render, tidak menerima gambar sampul." };
        const cover = normalizeCover(args.cover);
        if (typeof cover !== "string") return { name: NAME, success: false, error: cover.err };
        next.cover = cover;
        changed.push("cover");
    }

    const before = JSON.stringify(next);
    const fieldErr = applyContentFields(next, existing.kind, args);
    if (fieldErr) return { name: NAME, success: false, error: fieldErr };
    for (const spec of CONTENT_FIELDS) {
        if (args[spec.key] !== undefined && spec.kinds.includes(existing.kind)) changed.push(spec.key);
    }
    if (!changed.length && before === JSON.stringify(next)) {
        return { name: NAME, success: false, error: "Tidak ada field yang dikirim untuk diubah." };
    }
    const invalid = validateMaterial(next, existing.kind);
    if (invalid) return { name: NAME, success: false, error: invalid };

    saveMixMaterial(next as unknown as MixMaterial);
    broadcastCabinetUpdated();
    return { name: NAME, success: true, data: `Telah memperbarui ${MIX_KIND_LABELS[existing.kind]} «${next.name}» pada bagian: ${[...new Set(changed)].join(", ")}.${qualityHints(next, existing.kind)}` };
}

// ── Menyimpan Resep ─────────────────────────────────────────

const SINGLE_KINDS: MixMaterialKind[] = ["character", "persona", "preface"];

export function mixToolSaveRecipe(args: Record<string, unknown>): ToolResult {
    const NAME = "保存配方";
    const name = text(args.name).trim();
    if (!name) return { name: NAME, success: false, error: "Harap beri nama untuk racikan ini (name)." };
    const slotsArg = args.slots;
    if (!Array.isArray(slotsArg) || slotsArg.length === 0) {
        return { name: NAME, success: false, error: 'slots harus berupa array tidak kosong, elemen berbentuk {"kind":"character","material":"nama atau id bahan","when":{…syarat aktif opsional}}.' };
    }

    const slots: Partial<Record<MixMaterialKind, MixSlotEntry[]>> = {};
    const picked: string[] = [];
    for (const [i, item] of slotsArg.entries()) {
        const record = item as Record<string, unknown>;
        const kind = asKind(record?.kind);
        if (!kind) return { name: NAME, success: false, error: `Kind pada slot ke-${i + 1} tidak sah. Pilihan: ${MIX_SLOT_ORDER.join(" / ")}` };
        const ref = text(record?.material).trim();
        if (!ref) return { name: NAME, success: false, error: `Slot ke-${i + 1} kehilangan material (nama atau id bahan).` };
        const found = findMaterial({ id: ref, name: ref });
        const material = found.ok ?? findMaterial({ name: ref }).ok;
        if (!material) return { name: NAME, success: false, error: `Slot ke-${i + 1}: ${found.err ?? `tidak menemukan «${ref}»`}` };
        if (material.kind !== kind) {
            return { name: NAME, success: false, error: `Slot ke-${i + 1}: «${material.name}» adalah ${MIX_KIND_LABELS[material.kind]}, bukan ${MIX_KIND_LABELS[kind]}.` };
        }
        const entries = slots[kind] ?? (slots[kind] = []);
        if (SINGLE_KINDS.includes(kind) && entries.length >= 1) {
            return { name: NAME, success: false, error: `Slot ${MIX_KIND_LABELS[kind]} hanya boleh diisi 1 item.` };
        }
        const entry: MixSlotEntry = { materialId: material.id };
        if (record?.when !== undefined && !SINGLE_KINDS.includes(kind)) {
            const when = normalizePartCondition(record.when);
            if (!when) {
                return { name: NAME, success: false, error: `Syarat aktif pada slot ke-${i + 1} tidak sah. Mendukung: {"type":"turn","after":N} / {"type":"var","name":"…","op":">=","value":"…"} / {"type":"keyword","words":["…"],"within":N} / {"type":"chance","percent":N}.` };
            }
            entry.when = when as MixCondition;
        }
        entries.push(entry);
        picked.push(`${MIX_KIND_LABELS[kind]} «${material.name}»`);
    }
    if (!slots.character?.length) return { name: NAME, success: false, error: "Resep wajib memiliki satu kartu karakter, jika tidak sesi tidak bisa dimulai." };

    const existing = loadMixRecipes().find((r) => r.name === name && !r.imported);
    const now = Date.now();
    saveMixRecipe({
        ...(existing ?? { id: createMixId("mixrec"), createdAt: now, updatedAt: now }),
        name,
        slots,
        imported: undefined,
    });
    broadcastCabinetUpdated();
    return {
        name: NAME, success: true,
        data: `${existing ? "Telah memperbarui" : "Telah meracik"} «${name}»: ${picked.join(" + ")}. Pengguna dapat memilihnya untuk memulai sesi di bar pada aplikasi Racikan Eksklusif.`,
    };
}

// ── Konektor ──────────────────────────────────────────
// Konektor adalah konfigurasi API eksternal milik pengguna sendiri (antarmuka mekanisme memakai mix.call untuk meminta host memanggilkan).
// Maskot dapat membantu membuatkan konektor untuk pengguna (sekali klik preset, atau menulis sendiri alamat dan template), tetapi kunci API dibiarkan sebagai placeholder —
// kunci API tidak seharusnya melewati percakapan dan model, pengguna cukup menempelkannya di menu «Konektor» pada lemari minuman.

/** Menyamarkan kunci API pada header: hanya memberi tahu model apakah ada dan apakah masih berupa placeholder, tidak mengembalikan nilai asli */
function describeConnectorHeaders(headers: Record<string, string>): string {
    return Object.entries(headers)
        .map(([key, value]) => {
            const secret = /authorization|key|token|secret/i.test(key);
            if (!secret) return `${key}: ${value}`;
            return `${key}: ${value.includes(MIX_CONNECTOR_KEY_PLACEHOLDER) ? "(kunci API masih berupa placeholder, menunggu diisi pengguna)" : "(sudah diisi, tidak ditampilkan)"}`;
        })
        .join("; ");
}

export function mixToolListConnectors(): ToolResult {
    const NAME = "列出连接器";
    const list = loadMixConnectors();
    const lines: string[] = [];
    lines.push(`Konektor di perangkat lokal ada ${list.length} buah.`);
    for (const c of list) {
        lines.push(`· ${c.name}${c.note ? ` (${c.note})` : ""} — ${c.method} ${c.url}, respons ${c.response}${c.preset ? `, preset ${c.preset}` : ""}`);
        if (Object.keys(c.headers).length) lines.push(` Header: ${describeConnectorHeaders(c.headers)}`);
    }
    lines.push(`Preset tersedia: ${MIX_CONNECTOR_PRESETS.map((p) => `${p.id} (${p.label})`).join(", ")}.`);
    lines.push("Mekanisme resmi «Bacakan» membutuhkan konektor bernama tts: setelah dipasang, di belakang tiap kalimat dialog pada sesi akan muncul ikon speaker, klik satu kali untuk membacakan kalimat tersebut.");
    return { name: NAME, success: true, data: lines.join("\n") };
}

type HeadersArg = { headers: Record<string, string> } | { err: string };
function normalizeHeadersArg(value: unknown): HeadersArg {
    if (value === undefined) return { headers: {} };
    if (typeof value === "string") return { headers: parseMixConnectorHeaders(value) };
    if (!value || typeof value !== "object" || Array.isArray(value)) return { err: 'headers harus berupa objek {"Nama":"Nilai"} atau teks satu baris satu «Nama: Nilai».' };
    const out: Record<string, string> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
        const name = key.trim();
        if (!name) continue;
        if (typeof raw !== "string") return { err: `Nilai header ${name} harus berupa string.` };
        out[name] = raw;
    }
    return { headers: out };
}

export function mixToolSaveConnector(args: Record<string, unknown>): ToolResult {
    const NAME = "创建连接器";
    const presetId = text(args.preset).trim();
    const preset = presetId ? MIX_CONNECTOR_PRESETS.find((p) => p.id === presetId) : null;
    if (presetId && !preset) {
        return { name: NAME, success: false, error: `Tidak ada preset bernama ${presetId}. Pilihan: ${MIX_CONNECTOR_PRESETS.map((p) => p.id).join(" / ")}` };
    }
    const built = preset?.build();
    const name = (text(args.name).trim() || built?.name || "").toLowerCase();
    if (!MIX_CONNECTOR_NAME_RE.test(name)) {
        return { name: NAME, success: false, error: "name hanya boleh memakai huruf kecil, angka, -, _, diawali huruf atau angka, maksimal 32 karakter (seperti tts)." };
    }
    const url = text(args.url).trim() || built?.url || "";
    try {
        const parsed = new URL(url.replace(/\{\{[^}]*\}\}/g, "x"));
        if (!/^https?:$/.test(parsed.protocol)) throw new Error("bad");
    } catch {
        return { name: NAME, success: false, error: "url harus berupa alamat http(s) yang lengkap (jika memakai preset boleh tidak dikirim)." };
    }
    const headersArg = normalizeHeadersArg(args.headers);
    if ("err" in headersArg) return { name: NAME, success: false, error: headersArg.err };
    const headers = Object.keys(headersArg.headers).length ? headersArg.headers : built?.headers ?? {};
    const method = args.method === "GET" ? "GET" : args.method === "POST" || args.method === undefined ? (built?.method ?? "POST") : null;
    if (!method) return { name: NAME, success: false, error: 'method hanya boleh berupa "POST" atau "GET".' };
    const response = args.response === undefined ? (built?.response ?? "json") : args.response;
    if (response !== "json" && response !== "text" && response !== "blob") {
        return { name: NAME, success: false, error: 'response hanya boleh berupa "json" (diurai menjadi objek), "text", atau "blob" (biner diubah menjadi data: URL).' };
    }
    const body = args.body === undefined ? (built?.body ?? "") : text(args.body);
    if (method === "POST" && !body.trim() && !preset) {
        return { name: NAME, success: false, error: "Konektor POST membutuhkan template body permintaan (placeholder {{nama_parameter}}, bisa ditulis {{nama_parameter|nilai_default}})." };
    }

    const existing = findMixConnector(name);
    if (existing && args.overwrite !== true) {
        return { name: NAME, success: false, error: `Sudah ada konektor bernama «${name}». Jika ingin menimpa silakan kirim juga overwrite: true; jika ingin mempertahankan silakan ganti nama.` };
    }
    const note = text(args.note).trim() || built?.note;
    saveMixConnector({
        id: existing?.id ?? createMixId("mixconn"),
        name,
        note: note || undefined,
        url,
        method,
        headers,
        body,
        response,
        preset: preset?.id ?? existing?.preset,
        createdAt: existing?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
    });
    const placeholder = Object.values(headers).some((v) => v.includes(MIX_CONNECTOR_KEY_PLACEHOLDER));
    return {
        name: NAME, success: true,
        data: `Konektor «${name}» telah ${existing ? "diperbarui" : "dibuat"} (${method} ${url}).`
            + (placeholder
                ? "\nKunci API masih berupa placeholder: harap ingatkan pengguna untuk membuka Racikan Eksklusif → Lemari Minuman → «Konektor» di pojok kanan atas → buka item ini, mengganti «Kunci API Kamu» di header menjadi API Key miliknya sendiri lalu simpan (bisa klik «Coba Kirim Sekali» untuk memverifikasi). Jangan meminta kunci API kepada pengguna, kunci API tidak melewati percakapan."
                : "\nPengguna dapat melihat atau mencoba memanggilnya di Racikan Eksklusif → Lemari Minuman → «Konektor»."),
    };
}

export function mixToolDeleteConnector(args: Record<string, unknown>): ToolResult {
    const NAME = "删除连接器";
    const name = text(args.name).trim().toLowerCase();
    const existing = name ? findMixConnector(name) : null;
    if (!existing) return { name: NAME, success: false, error: `Di perangkat lokal tidak ada konektor bernama «${name || "(kosong)"}». Bisa diperiksa dulu memakai 列出连接器.` };
    deleteMixConnector(existing.id);
    return { name: NAME, success: true, data: `Konektor «${name}» telah dihapus. Mekanisme yang menggunakannya akan memberi tahu pengguna untuk membuatnya kembali saat dipanggil.` };
}
