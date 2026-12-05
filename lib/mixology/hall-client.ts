"use client";

// Racikan Eksklusif · Klien Daftar Minuman/Lobi: melalui jalur internal /api/mixology/* (khusus situs resmi;
// saat self-hosted belum mengonfigurasi Supabase, endpoint mengembalikan 503/setupRequired dan antarmuka menanganinya sebagai belum dibuka).

import { loadMixProfile } from "./storage";
import type { MixCondition, MixMaterial, MixMaterialKind } from "./types";
import { captureMixMatThumb } from "./mat-thumb";

function stripLocalOnly(material: MixMaterial): MixMaterial {
    const { publishedId: _publishedId, publishedAt: _publishedAt, ...rest } = material;
    // Hanya kartu karakter yang menerima sampul: tiket/dekorasi/tail sudah lama diubah menjadi hasil render mini sebagai poster,
    // field cover yang tersisa pada bahan lama tidak ikut diunggah (jika tidak dihapus di sini, dihapus lalu diunggah ulang pun masih membawa gambar lama)
    if (material.kind !== "character") delete (rest as { cover?: string }).cover;
    return rest as MixMaterial;
}

/**
 * Field sampul untuk item yang diunggah.
 * Kartu karakter memakai gambar yang diatur sendiri oleh penulis; tiket/tail tidak memiliki pengaturan gambar, diganti dengan memotret langsung hasil render menjadi
 * thumbnail WebP berukuran sangat kecil — daftar lobi tidak mengirimkan payload, tidak bisa merender tampilannya, hanya bisa mengandalkan gambar ini.
 * Jika gagal dipotret maka kembali ke string kosong: item tetap diunggah seperti biasa, daftar kembali ke ikon placeholder.
 */
async function hallCover(material: MixMaterial): Promise<string> {
    if (material.kind === "character") return material.cover ?? "";
    return await captureMixMatThumb(material);
}

function authorFields(): { authorName: string; authorAvatar: string } {
    const profile = loadMixProfile();
    return { authorName: profile.name ?? "", authorAvatar: profile.avatar ?? "" };
}

export type MixHallType = "material" | "recipe";
export type MixHallEntryBase = {
    id: string; name: string; authorId: string; authorName: string; authorAvatar: string; cover: string;
    likeCount: number; saveCount: number; viewCount: number; commentCount: number;
    likedByMe?: boolean; savedByMe?: boolean; createdAt: string; updatedAt: string;
};
export type MixHallMaterial = MixHallEntryBase & { kind: MixMaterialKind; hook: string; tags: string[]; payload?: MixMaterial | null };
export type MixHallRecipePart = {
    id: string; kind: MixMaterialKind; name: string; builtin?: boolean; gone?: boolean; material?: MixMaterial | null;
    authorName?: string; authorAvatar?: string; when?: MixCondition;
};
export type MixHallRecipe = MixHallEntryBase & { intro: string; charName: string; partNames: string[]; parts?: MixHallRecipePart[] };
export type MixHallComment = {
    id: string; targetType: MixHallType; targetId: string; parentId?: string; authorId: string; authorName: string; content: string; createdAt: string;
};

type HallListResponse = { ok: boolean; entries?: unknown[]; setupRequired?: boolean; error?: string };
type HallEntryResponse = { ok: boolean; entry?: unknown; error?: string };
type HallReactionResponse = { ok: boolean; liked?: boolean; saved?: boolean; likeCount?: number; saveCount?: number; error?: string };
type HallCommentsResponse = { ok: boolean; comments?: MixHallComment[]; comment?: MixHallComment; deletedIds?: string[]; error?: string };

async function fetchJson<T>(input: RequestInfo | URL, init?: RequestInit): Promise<T> {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    try {
        const response = await fetch(input, { ...init, credentials: "include", signal: controller.signal });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${response.status}`);
        return data as T;
    } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw new Error("Permintaan habis waktu, silakan coba lagi nanti.");
        throw err;
    } finally {
        window.clearTimeout(timeout);
    }
}

export async function fetchHallMaterials(kind?: MixMaterialKind, mine?: boolean): Promise<{ entries: MixHallMaterial[]; setupRequired: boolean }> {
    const query = `${kind ? `&kind=${kind}` : ""}${mine ? "&mine=1" : ""}`;
    const data = await fetchJson<HallListResponse>(
        `/api/mixology/hall-list?type=material${query}`,
        mine ? { cache: "no-store" } : undefined,
    );
    return { entries: (data.entries ?? []) as MixHallMaterial[], setupRequired: Boolean(data.setupRequired) };
}

export async function fetchHallMaterial(id: string): Promise<MixHallMaterial> {
    const data = await fetchJson<HallEntryResponse>(`/api/mixology/hall?type=material&id=${encodeURIComponent(id)}`, { cache: "no-store" });
    if (!data.entry) throw new Error("Gagal memuat detail bahan");
    return data.entry as MixHallMaterial;
}

export async function fetchHallRecipes(mine?: boolean): Promise<{ entries: MixHallRecipe[]; setupRequired: boolean }> {
    const data = await fetchJson<HallListResponse>(
        `/api/mixology/hall-list?type=recipe${mine ? "&mine=1" : ""}`,
        mine ? { cache: "no-store" } : undefined,
    );
    return { entries: (data.entries ?? []) as MixHallRecipe[], setupRequired: Boolean(data.setupRequired) };
}

export async function fetchHallRecipe(id: string): Promise<MixHallRecipe> {
    const data = await fetchJson<HallEntryResponse>(`/api/mixology/hall?type=recipe&id=${encodeURIComponent(id)}`, { cache: "no-store" });
    if (!data.entry) throw new Error("Gagal memuat detail resep");
    return data.entry as MixHallRecipe;
}

export async function shareHallMaterial(material: MixMaterial): Promise<MixHallMaterial> {
    const data = await fetchJson<HallEntryResponse>("/api/mixology/hall", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "material", kind: material.kind, name: material.name, hook: material.hook ?? "", cover: await hallCover(material), tags: material.tags ?? [], payload: stripLocalOnly(material), ...authorFields() }),
    });
    if (!data.entry) throw new Error("Gagal membagikan");
    return data.entry as MixHallMaterial;
}

export type MixHallRecipeShareInput = {
    name: string; intro?: string; cover?: string; charName?: string; partNames: string[];
    parts: Array<Pick<MixHallRecipePart, "id" | "kind" | "name" | "builtin">>;
};

export async function shareHallRecipe(input: MixHallRecipeShareInput): Promise<MixHallRecipe> {
    const data = await fetchJson<HallEntryResponse>("/api/mixology/hall", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "recipe", ...input, ...authorFields() }),
    });
    if (!data.entry) throw new Error("Gagal membagikan");
    return data.entry as MixHallRecipe;
}

export class MixHallGoneError extends Error {}

async function putHall(body: Record<string, unknown>): Promise<unknown> {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    try {
        const response = await fetch("/api/mixology/hall", {
            method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: controller.signal,
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data?.ok === false) {
            if (data?.gone) throw new MixHallGoneError(data?.error || "Konten sudah ditarik");
            throw new Error(data?.error || `HTTP ${response.status}`);
        }
        return (data as { entry?: unknown }).entry;
    } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw new Error("Permintaan habis waktu, silakan coba lagi nanti.");
        throw err;
    } finally { window.clearTimeout(timeout); }
}

export async function updateHallMaterial(publishedId: string, material: MixMaterial): Promise<MixHallMaterial> {
    return await putHall({ type: "material", id: publishedId, kind: material.kind, name: material.name, hook: material.hook ?? "", cover: await hallCover(material), tags: material.tags ?? [], payload: stripLocalOnly(material), ...authorFields() }) as MixHallMaterial;
}
export async function updateHallRecipe(publishedId: string, input: MixHallRecipeShareInput): Promise<MixHallRecipe> {
    return await putHall({ type: "recipe", id: publishedId, ...input, ...authorFields() }) as MixHallRecipe;
}
/**
 * Melengkapi satu thumbnail untuk item yang sudah diunggah (saat item lama diunggah dulu belum ada fitur pemotretan gambar ini).
 * Hanya mengisi sampul dan tidak mengubah waktu pembaruan, sehingga melengkapi sampul tidak mendorong item lama ke urutan paling atas lobi.
 * Jika gagal dipotret maka tidak mengirim permintaan dan mengembalikan string kosong.
 */
export async function backfillHallThumb(publishedId: string, material: MixMaterial): Promise<string> {
    const cover = await captureMixMatThumb(material);
    if (!cover) return "";
    const res = await fetchJson<{ ok: boolean; cover?: string; error?: string }>("/api/mixology/hall", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "material", id: publishedId, action: "thumb", cover }),
    });
    if (!res.ok) throw new Error(res.error || "Gagal melengkapi sampul");
    return res.cover ?? "";
}

export async function removeHallEntry(type: MixHallType, id: string): Promise<void> {
    await fetchJson<{ ok: boolean }>("/api/mixology/hall", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, id }) });
}
export async function toggleHallLike(type: MixHallType, id: string): Promise<{ liked: boolean; likeCount: number }> {
    const data = await fetchJson<HallReactionResponse>("/api/mixology/hall", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, id, action: "toggle_like" }) });
    return { liked: Boolean(data.liked), likeCount: data.likeCount ?? 0 };
}
export async function markHallSaved(type: MixHallType, id: string): Promise<{ saveCount: number }> {
    const data = await fetchJson<HallReactionResponse>("/api/mixology/hall", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, id, action: "save" }) });
    return { saveCount: data.saveCount ?? 0 };
}
export async function fetchHallComments(type: MixHallType, targetId: string): Promise<MixHallComment[]> {
    const data = await fetchJson<HallCommentsResponse>(`/api/mixology/comments?type=${type}&targetId=${encodeURIComponent(targetId)}`, { cache: "no-store" });
    return data.comments ?? [];
}
export async function postHallComment(type: MixHallType, targetId: string, content: string, parentId?: string): Promise<MixHallComment> {
    const data = await fetchJson<HallCommentsResponse>("/api/mixology/comments", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, targetId, content, parentId }) });
    if (!data.comment) throw new Error("Gagal mengirim komentar");
    return data.comment;
}
export async function deleteHallComment(commentId: string): Promise<string[]> {
    const data = await fetchJson<HallCommentsResponse>("/api/mixology/comments", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ commentId }) });
    return data.deletedIds ?? [];
}
