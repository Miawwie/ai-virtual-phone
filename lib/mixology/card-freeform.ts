// lib/mixology/card-freeform.ts
// Konversi antara dua mode pengeditan profil pada kartu karakter.
//
// Formulir terpisah: sembilan field masing-masing menempati satu kotak, saat perakitan tiap kotak menjadi satu subbagian ## (judulnya adalah label kotak tersebut).
// Mode satu-kotak: Profil Karakter / Dunia & Alur masing-masing satu kotak besar, penulis langsung menulis subbagian ##, teks utamanya masuk ke prompt apa adanya.
// Ketentuan konversi kedua sisi sama persis dengan perakit: formulir → satu-kotak tanpa kehilangan data; satu-kotak → formulir diklaim berdasarkan judul yang dikenali,
// subbagian yang tidak dikenali diturunkan menjadi ### lalu digabungkan bersama prosa tanpa judul ke bagian akhir kotak cadangan (Profil Karakter → Latar Belakang, Dunia & Alur → Pengaturan Tambahan),
// prosa yang tidak dikenali judulnya juga masuk ke kotak cadangan — tidak ada konten yang hilang, hanya posisinya yang berubah.
// Nama karakter tidak ikut dikonversi: disediakan oleh `charName` kartu, saat perakitan otomatis ditambahkan ## 角色名.

import type { MixCharacterCard } from "./types";

export type MixCardProfileKey = "baseInfo" | "personality" | "appearance" | "background";
export type MixCardWorldKey = "worldview" | "cognition" | "relations" | "plot" | "extra";
export type MixCardFieldKey = MixCardProfileKey | MixCardWorldKey;

export type MixCardFieldSpec<K extends MixCardFieldKey> = {
    key: K;
    /** Label kotak = judul ## di dalam prompt */
    label: string;
    /** Alias yang juga dikenali saat beralih dari satu-kotak ke formulir (redaksi lama / penulisan sehari-hari) */
    aliases?: string[];
};

/** Kotak pada bagian "Profil Karakter", diurutkan sesuai urutan perakitan */
export const MIX_CARD_PROFILE_FIELDS: MixCardFieldSpec<MixCardProfileKey>[] = [
    { key: "baseInfo", label: "Informasi Dasar" },
    { key: "personality", label: "Kepribadian" },
    { key: "appearance", label: "Penampilan" },
    { key: "background", label: "Latar Belakang" },
];

/** Kotak pada bagian "Dunia & Alur", diurutkan sesuai urutan perakitan */
export const MIX_CARD_WORLD_FIELDS: MixCardFieldSpec<MixCardWorldKey>[] = [
    { key: "worldview", label: "Dunia" },
    { key: "cognition", label: "Kognisi Awal terhadap {{user}}", aliases: ["Kognisi Awal", "Kognisi Awal terhadap user"] },
    { key: "relations", label: "Relasi & Identitas" },
    { key: "plot", label: "Alur Saat Ini" },
    { key: "extra", label: "Pengaturan Tambahan" },
];

export const MIX_CARD_FIELD_KEYS: MixCardFieldKey[] = [
    ...MIX_CARD_PROFILE_FIELDS.map((f) => f.key),
    ...MIX_CARD_WORLD_FIELDS.map((f) => f.key),
];

/** Menentukan ke kotak mana konten yang tidak dikenali jatuh pada mode satu-kotak */
export const MIX_CARD_PROFILE_FALLBACK: MixCardProfileKey = "background";
export const MIX_CARD_WORLD_FALLBACK: MixCardWorldKey = "extra";

/** Judul ## untuk nama karakter: jika ditulis di dalam teks satu-kotak, perakit tidak akan menambahkannya lagi */
export const MIX_CARD_NAME_LABEL = "角色名";

export function isMixCardFreeform(card: Pick<MixCharacterCard, "profileMode">): boolean {
    return card.profileMode === "freeform";
}

type FieldValues = Partial<Record<MixCardFieldKey, string | undefined>>;

/** Formulir → satu-kotak: kotak yang tidak kosong masing-masing menjadi satu subbagian ##, urutan sesuai perakitan */
export function buildMixCardFreeformText<K extends MixCardFieldKey>(
    fields: MixCardFieldSpec<K>[],
    values: FieldValues,
): string {
    return fields
        .map((f) => {
            const value = values[f.key]?.trim();
            return value ? `## ${f.label}\n${value}` : "";
        })
        .filter(Boolean)
        .join("\n\n");
}

export type MixCardParsedFreeform<K extends MixCardFieldKey> = {
    values: Partial<Record<K, string>>;
    /** Jumlah subbagian yang judulnya tidak dikenali (termasuk paragraf prosa tanpa judul), dipakai untuk memberi tahu penulis sebelum beralih mode */
    unmatched: number;
};

function normalizeHeading(text: string): string {
    return text.replace(/\s+/g, "").replace(/[{}]/g, "").toLowerCase();
}

/**
 * Satu-kotak → formulir. Memindai baris demi baris judul `## `, mencocokkan ke kotak yang sesuai berdasarkan label (termasuk alias);
 * jika judul yang sama ditulis dua kali maka digabungkan berurutan. Subbagian yang tidak dikenali diturunkan menjadi ### lalu bersama prosa tanpa judul
 * digabungkan ke bagian akhir kotak cadangan. Bagian `## 角色名` langsung dibuang (nama karakter disediakan oleh nama kartu).
 */
export function parseMixCardFreeformText<K extends MixCardFieldKey>(
    text: string,
    fields: MixCardFieldSpec<K>[],
    fallback: K,
): MixCardParsedFreeform<K> {
    const lookup = new Map<string, K>();
    for (const f of fields) {
        lookup.set(normalizeHeading(f.label), f.key);
        for (const alias of f.aliases ?? []) lookup.set(normalizeHeading(alias), f.key);
    }
    const nameHeading = normalizeHeading(MIX_CARD_NAME_LABEL);

    const values: Partial<Record<K, string>> = {};
    const rest: string[] = [];
    let unmatched = 0;
    const push = (key: K, body: string) => {
        const trimmed = body.trim();
        if (!trimmed) return;
        values[key] = values[key] ? `${values[key]}\n\n${trimmed}` : trimmed;
    };

    // Memecah menjadi subbagian [judul, isi]; judul bagian pertama bisa kosong (diawali prosa)
    const sections: { heading: string | null; lines: string[] }[] = [{ heading: null, lines: [] }];
    for (const line of text.split(/\r?\n/)) {
        const m = /^##\s+(.+?)\s*$/.exec(line);
        if (m && !/^#/.test(m[1])) {
            sections.push({ heading: m[1], lines: [] });
        } else {
            sections[sections.length - 1].lines.push(line);
        }
    }

    for (const section of sections) {
        const body = section.lines.join("\n").trim();
        if (section.heading === null) {
            if (!body) continue;
            unmatched += 1;
            rest.push(body);
            continue;
        }
        const normalized = normalizeHeading(section.heading);
        if (normalized === nameHeading) continue;
        const key = lookup.get(normalized);
        if (key) {
            push(key, body);
        } else {
            unmatched += 1;
            rest.push(body ? `### ${section.heading}\n${body}` : `### ${section.heading}`);
        }
    }
    if (rest.length) push(fallback, rest.join("\n\n"));
    return { values, unmatched };
}

/** Ketentuan perakitan/tampilan: apa pun modenya, ambil isi "Profil Karakter" (tanpa nama karakter) */
export function mixCardProfileText(card: MixCharacterCard): string {
    return isMixCardFreeform(card) ? (card.profileText ?? "").trim() : buildMixCardFreeformText(MIX_CARD_PROFILE_FIELDS, card);
}

/** Ketentuan perakitan/tampilan: apa pun modenya, ambil isi "Dunia & Alur" */
export function mixCardWorldText(card: MixCharacterCard): string {
    return isMixCardFreeform(card) ? (card.worldText ?? "").trim() : buildMixCardFreeformText(MIX_CARD_WORLD_FIELDS, card);
}

/** Saat penulis menulis sendiri ## 角色名 di dalam teks satu-kotak, perakit tidak akan menambahkannya lagi */
export function mixCardTextHasNameHeading(text: string): boolean {
    return text.split(/\r?\n/).some((line) => {
        const m = /^##\s+(.+?)\s*$/.exec(line);
        return Boolean(m) && normalizeHeading(m![1]) === normalizeHeading(MIX_CARD_NAME_LABEL);
    });
}

/**
 * Menormalkan kartu ke mode yang dideklarasikannya: mode satu-kotak mengosongkan sembilan field (isi hanya membaca profileText/worldText),
 * mode formulir menghapus kedua teks bagian. Dipakai secara seragam untuk penyimpanan/impor/penulisan alat agar kedua set data tidak berdampingan dan saling dibaca sendiri-sendiri.
 * Jika sisi target kosong saat berpindah mode, konversi terlebih dahulu dari sisi lainnya agar konten tidak hilang.
 */
export function normalizeMixCardProfile<T extends MixCharacterCard>(card: T): T {
    const next: MixCharacterCard = { ...card };
    if (isMixCardFreeform(card)) {
        if (!next.profileText?.trim()) next.profileText = buildMixCardFreeformText(MIX_CARD_PROFILE_FIELDS, card) || undefined;
        if (!next.worldText?.trim()) next.worldText = buildMixCardFreeformText(MIX_CARD_WORLD_FIELDS, card) || undefined;
        for (const key of MIX_CARD_FIELD_KEYS) delete next[key];
        next.profileMode = "freeform";
        if (!next.profileText) delete next.profileText;
        if (!next.worldText) delete next.worldText;
    } else {
        const hasFields = MIX_CARD_FIELD_KEYS.some((key) => card[key]?.trim());
        if (!hasFields) {
            const profile = parseMixCardFreeformText(card.profileText ?? "", MIX_CARD_PROFILE_FIELDS, MIX_CARD_PROFILE_FALLBACK).values;
            const world = parseMixCardFreeformText(card.worldText ?? "", MIX_CARD_WORLD_FIELDS, MIX_CARD_WORLD_FALLBACK).values;
            Object.assign(next, profile, world);
        }
        delete next.profileMode;
        delete next.profileText;
        delete next.worldText;
    }
    return next as T;
}
