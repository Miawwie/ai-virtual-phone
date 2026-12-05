import { kvGet, kvSet, registerKvMigration } from "./kv-db";
import type { WalletAccountType, WalletCard, WalletPaymentInput, WalletPaymentResult, WalletState, WalletTransaction } from "./wallet-types";

const WALLET_STATE_KEY = "ai_phone_wallet_state_v1";
const LEGACY_DEFAULT_WALLET_CARD_ID = "wallet_default_balance_card";
const DEFAULT_WALLET_BANK_CARD_ID = "wallet_default_bank_card";
const DEFAULT_WALLET_BALANCE = 10000;

export const WALLET_BALANCE_ACCOUNT_ID = "wallet_balance_account";
export const WALLET_UPDATED_EVENT = "wallet-state-updated";

registerKvMigration(WALLET_STATE_KEY);

function cleanText(value: unknown, maxLength: number): string {
  return String(value ?? "").replace(/\u0000/g, "").trim().slice(0, maxLength);
}

function normalizeMoney(value: unknown): number {
  const amount = typeof value === "number" ? value : Number(String(value ?? "").replace(/[¥￥元,\s]/g, ""));
  if (!Number.isFinite(amount)) return 0;
  return Math.max(0, Math.round(amount * 100) / 100);
}

function normalizeSignedMoney(value: unknown): number {
  const amount = typeof value === "number" ? value : Number(String(value ?? "").replace(/[¥￥元,\s]/g, ""));
  if (!Number.isFinite(amount)) return 0;
  return Math.round(amount * 100) / 100;
}

function generateWalletId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function isBalanceAccountId(accountId: string | undefined): boolean {
  return !accountId || accountId === WALLET_BALANCE_ACCOUNT_ID || accountId === LEGACY_DEFAULT_WALLET_CARD_ID;
}

function getAccountType(accountId: string): WalletAccountType {
  return isBalanceAccountId(accountId) ? "balance" : "card";
}

function createDefaultWalletCard(now = new Date().toISOString()): WalletCard {
  return {
    id: DEFAULT_WALLET_BANK_CARD_ID,
    title: "Kartu Debit",
    bankLabel: "CHAT WALLET",
    maskedNumber: "**** **** **** 0214",
    cardStyle: "graphite",
    balance: 0,
    note: "Kartu bank bawaan yang dibuat otomatis oleh sistem",
    accentLabel: "Tabungan",
    isDefault: true,
    createdAt: now,
    updatedAt: now,
  };
}

function normalizeCard(value: unknown): WalletCard | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const id = cleanText(record.id, 120);
  const title = cleanText(record.title, 80);
  if (!id || !title) return null;
  const normalizedTitle = title === "备用余额卡" ? "Kartu Debit" : title;
  const rawStyle = cleanText(record.cardStyle, 40);
  const cardStyle = rawStyle === "graphite" || rawStyle === "silver" ? rawStyle : "obsidian";
  const now = new Date().toISOString();
  return {
    id,
    title: normalizedTitle,
    bankLabel: cleanText(record.bankLabel, 80) || "CHAT WALLET",
    maskedNumber: cleanText(record.maskedNumber, 40) || "**** **** **** 0000",
    cardStyle,
    balance: normalizeMoney(record.balance),
    note: cleanText(record.note, 240),
    accentLabel: cleanText(record.accentLabel, 24) || "Tabungan",
    isDefault: record.isDefault === true,
    createdAt: cleanText(record.createdAt, 80) || now,
    updatedAt: cleanText(record.updatedAt, 80) || now,
  };
}

function normalizeTransaction(value: unknown): WalletTransaction | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const id = cleanText(record.id, 120);
  const rawCardId = cleanText(record.cardId, 120);
  const cardId = rawCardId === LEGACY_DEFAULT_WALLET_CARD_ID ? WALLET_BALANCE_ACCOUNT_ID : rawCardId;
  const title = cleanText(record.title, 120);
  const rawKind = cleanText(record.kind, 40);
  const kind = rawKind === "payment" || rawKind === "adjustment" || rawKind === "transfer_out" || rawKind === "refund"
    ? rawKind
    : "transfer_in";
  if (!id || !cardId || !title) return null;
  const rawAccountType = cleanText(record.accountType, 40);
  return {
    id,
    cardId,
    accountType: rawAccountType === "card" || rawAccountType === "balance" ? rawAccountType : getAccountType(cardId),
    title,
    amount: normalizeSignedMoney(record.amount),
    kind,
    category: cleanText(record.category, 80) || "Saldo",
    createdAt: cleanText(record.createdAt, 80) || new Date().toISOString(),
    detail: cleanText(record.detail, 400),
    balanceAfter: normalizeMoney(record.balanceAfter),
    relatedOrderId: cleanText(record.relatedOrderId, 120) || undefined,
  };
}

function normalizeWalletState(state: WalletState): WalletState {
  const now = new Date().toISOString();
  const cards = state.cards.length > 0 ? state.cards : [createDefaultWalletCard(now)];
  const defaultCardId = cards.some(card => card.id === state.defaultCardId) ? state.defaultCardId : cards[0].id;
  return {
    balance: normalizeMoney(state.balance),
    cards: cards.map(card => ({
      ...card,
      isDefault: card.id === defaultCardId,
      balance: normalizeMoney(card.balance),
    })),
    transactions: state.transactions.slice(0, 300),
    defaultCardId,
    updatedAt: state.updatedAt || now,
  };
}

export function createDefaultWalletState(): WalletState {
  const now = new Date().toISOString();
  const card = createDefaultWalletCard(now);
  return {
    balance: DEFAULT_WALLET_BALANCE,
    cards: [card],
    transactions: [{
      id: "wallet_initial_balance",
      cardId: WALLET_BALANCE_ACCOUNT_ID,
      accountType: "balance",
      title: "Saldo Awal",
      amount: DEFAULT_WALLET_BALANCE,
      kind: "transfer_in",
      category: "Inisialisasi",
      createdAt: now,
      detail: "Akun saldo dibuat otomatis oleh sistem",
      balanceAfter: DEFAULT_WALLET_BALANCE,
    }],
    defaultCardId: card.id,
    updatedAt: now,
  };
}

function migrateLegacyParsedState(parsed: Record<string, unknown>): WalletState {
  const now = new Date().toISOString();
  const rawCards = Array.isArray(parsed.cards)
    ? parsed.cards.map(normalizeCard).filter((card): card is WalletCard => Boolean(card))
    : [];
  const legacyBalanceCard = rawCards.find(card => card.id === LEGACY_DEFAULT_WALLET_CARD_ID || card.title === "默认余额卡");
  const explicitBalance = normalizeMoney(parsed.balance);
  const balance = typeof parsed.balance === "number" || typeof parsed.balance === "string"
    ? explicitBalance
    : normalizeMoney(legacyBalanceCard?.balance ?? 0);
  const cards = rawCards.filter(card => card.id !== LEGACY_DEFAULT_WALLET_CARD_ID && card.title !== "默认余额卡");
  const normalizedCards = cards.length > 0 ? cards : [createDefaultWalletCard(now)];
  const transactions = Array.isArray(parsed.transactions)
    ? parsed.transactions.map(normalizeTransaction).filter((transaction): transaction is WalletTransaction => Boolean(transaction))
    : [];
  const defaultCardId = cleanText(parsed.defaultCardId, 120);
  return normalizeWalletState({
    balance,
    cards: normalizedCards,
    transactions,
    defaultCardId: normalizedCards.some(card => card.id === defaultCardId) ? defaultCardId : normalizedCards[0].id,
    updatedAt: cleanText(parsed.updatedAt, 80) || now,
  });
}

export function loadWalletState(): WalletState {
  if (typeof window === "undefined") return createDefaultWalletState();
  try {
    const raw = kvGet(WALLET_STATE_KEY);
    if (!raw) {
      const next = createDefaultWalletState();
      saveWalletState(next);
      return next;
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const next = migrateLegacyParsedState(parsed);
    if (!("balance" in parsed) || next.cards.length === 0) saveWalletState(next);
    return next;
  } catch {
    const next = createDefaultWalletState();
    saveWalletState(next);
    return next;
  }
}

export function saveWalletState(state: WalletState): WalletState {
  const next = normalizeWalletState({ ...state, updatedAt: new Date().toISOString() });
  kvSet(WALLET_STATE_KEY, JSON.stringify(next));
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(WALLET_UPDATED_EVENT, { detail: next }));
  }
  return next;
}

export function formatWalletAmount(amount: number): string {
  const safeAmount = normalizeMoney(amount);
  return `¥${safeAmount.toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function getWalletBalance(state: WalletState): number {
  return normalizeMoney(state.balance);
}

export function getWalletTotalBalance(state: WalletState): number {
  return normalizeMoney(state.balance) + state.cards.reduce((sum, card) => sum + normalizeMoney(card.balance), 0);
}

export function createWalletCard(input?: Partial<Pick<WalletCard, "title" | "bankLabel" | "maskedNumber" | "cardStyle" | "balance" | "note" | "accentLabel">>): WalletState {
  const current = loadWalletState();
  const now = new Date().toISOString();
  const card: WalletCard = {
    id: generateWalletId("wallet_card"),
    title: cleanText(input?.title, 80) || "Kartu Debit",
    bankLabel: cleanText(input?.bankLabel, 80) || "CHAT WALLET",
    maskedNumber: cleanText(input?.maskedNumber, 40) || `**** **** **** ${String(Math.floor(Math.random() * 10000)).padStart(4, "0")}`,
    cardStyle: input?.cardStyle === "graphite" || input?.cardStyle === "silver" ? input.cardStyle : "obsidian",
    balance: normalizeMoney(input?.balance),
    note: cleanText(input?.note, 240),
    accentLabel: cleanText(input?.accentLabel, 24) || "Tabungan",
    isDefault: current.cards.length === 0,
    createdAt: now,
    updatedAt: now,
  };
  return saveWalletState({
    ...current,
    cards: [card, ...current.cards],
    defaultCardId: current.cards.length === 0 ? card.id : current.defaultCardId,
  });
}

export function deleteWalletCard(cardId: string): { ok: boolean; state: WalletState; error?: string } {
  const current = loadWalletState();
  if (current.cards.length <= 1) {
    return { ok: false, state: current, error: "Minimal harus menyisakan satu kartu bank." };
  }
  const nextCards = current.cards.filter(card => card.id !== cardId);
  if (nextCards.length === current.cards.length) return { ok: false, state: current, error: "Kartu ini tidak ditemukan." };
  const defaultCardId = current.defaultCardId === cardId ? nextCards[0].id : current.defaultCardId;
  const next = saveWalletState({
    ...current,
    cards: nextCards,
    defaultCardId,
    transactions: current.transactions.filter(transaction => transaction.cardId !== cardId),
  });
  return { ok: true, state: next };
}

export function setDefaultWalletCard(cardId: string): WalletState {
  const current = loadWalletState();
  if (!current.cards.some(card => card.id === cardId)) return current;
  return saveWalletState({ ...current, defaultCardId: cardId });
}

function createTransaction(input: {
  accountId: string;
  accountType: WalletAccountType;
  title: string;
  amount: number;
  kind: WalletTransaction["kind"];
  category: string;
  detail: string;
  balanceAfter: number;
  relatedOrderId?: string;
}): WalletTransaction {
  return {
    id: generateWalletId("wallet_tx"),
    cardId: input.accountId,
    accountType: input.accountType,
    title: cleanText(input.title, 120),
    amount: normalizeSignedMoney(input.amount),
    kind: input.kind,
    category: cleanText(input.category, 80),
    createdAt: new Date().toISOString(),
    detail: cleanText(input.detail, 400),
    balanceAfter: normalizeMoney(input.balanceAfter),
    relatedOrderId: cleanText(input.relatedOrderId, 120) || undefined,
  };
}

export function transferCardToWalletBalance(cardId: string, amount: number): { ok: boolean; state: WalletState; transactions?: WalletTransaction[]; error?: string } {
  const current = loadWalletState();
  const transferAmount = normalizeMoney(amount);
  if (transferAmount <= 0) return { ok: false, state: current, error: "Nominal transfer masuk harus lebih besar dari 0." };
  const card = current.cards.find(item => item.id === cardId);
  if (!card) return { ok: false, state: current, error: "Kartu bank ini tidak ditemukan." };
  if (normalizeMoney(card.balance) < transferAmount) {
    return { ok: false, state: current, error: "Saldo kartu bank ini tidak mencukupi untuk ditransfer ke saldo." };
  }
  const now = new Date().toISOString();
  const balanceAfter = normalizeMoney(current.balance + transferAmount);
  const cardBalanceAfter = normalizeMoney(card.balance - transferAmount);
  const balanceTransaction = createTransaction({
    accountId: WALLET_BALANCE_ACCOUNT_ID,
    accountType: "balance",
    title: "Transfer Kartu Bank ke Saldo",
    amount: transferAmount,
    kind: "transfer_in",
    category: "Transfer Masuk",
    detail: `${card.title} ditransfer ke saldo sebesar ${formatWalletAmount(transferAmount)}`,
    balanceAfter,
  });
  const cardTransaction = createTransaction({
    accountId: card.id,
    accountType: "card",
    title: "Transfer ke Saldo",
    amount: -transferAmount,
    kind: "transfer_out",
    category: "Transfer ke Saldo",
    detail: `Ditransfer ke saldo sebesar ${formatWalletAmount(transferAmount)}`,
    balanceAfter: cardBalanceAfter,
  });
  const next = saveWalletState({
    ...current,
    balance: balanceAfter,
    cards: current.cards.map(item => item.id === card.id ? { ...item, balance: cardBalanceAfter, updatedAt: now } : item),
    transactions: [balanceTransaction, cardTransaction, ...current.transactions],
  });
  return { ok: true, state: next, transactions: [balanceTransaction, cardTransaction] };
}

export function transferWalletBalanceToCard(cardId: string, amount: number): { ok: boolean; state: WalletState; transactions?: WalletTransaction[]; error?: string } {
  const current = loadWalletState();
  const transferAmount = normalizeMoney(amount);
  if (transferAmount <= 0) return { ok: false, state: current, error: "Nominal penarikan harus lebih besar dari 0." };
  const card = current.cards.find(item => item.id === cardId);
  if (!card) return { ok: false, state: current, error: "Kartu bank ini tidak ditemukan." };
  if (normalizeMoney(current.balance) < transferAmount) {
    return { ok: false, state: current, error: "Saldo tidak mencukupi untuk melakukan penarikan." };
  }
  const now = new Date().toISOString();
  const balanceAfter = normalizeMoney(current.balance - transferAmount);
  const cardBalanceAfter = normalizeMoney(card.balance + transferAmount);
  const balanceTransaction = createTransaction({
    accountId: WALLET_BALANCE_ACCOUNT_ID,
    accountType: "balance",
    title: "Tarik ke Kartu Bank",
    amount: -transferAmount,
    kind: "transfer_out",
    category: "Penarikan",
    detail: `Ditarik ke ${card.title} sebesar ${formatWalletAmount(transferAmount)}`,
    balanceAfter,
  });
  const cardTransaction = createTransaction({
    accountId: card.id,
    accountType: "card",
    title: "Penarikan Saldo Masuk",
    amount: transferAmount,
    kind: "transfer_in",
    category: "Penarikan",
    detail: `Penarikan saldo masuk sebesar ${formatWalletAmount(transferAmount)}`,
    balanceAfter: cardBalanceAfter,
  });
  const next = saveWalletState({
    ...current,
    balance: balanceAfter,
    cards: current.cards.map(item => item.id === card.id ? { ...item, balance: cardBalanceAfter, updatedAt: now } : item),
    transactions: [balanceTransaction, cardTransaction, ...current.transactions],
  });
  return { ok: true, state: next, transactions: [balanceTransaction, cardTransaction] };
}

export function adjustWalletCardAccount(
  cardId: string,
  amount: number,
  direction: "in" | "out",
): { ok: boolean; state: WalletState; transaction?: WalletTransaction; error?: string } {
  const current = loadWalletState();
  const transferAmount = normalizeMoney(amount);
  if (transferAmount <= 0) return { ok: false, state: current, error: "Nominal harus lebih besar dari 0." };
  const card = current.cards.find(item => item.id === cardId);
  if (!card) return { ok: false, state: current, error: "Kartu bank ini tidak ditemukan." };
  const signedAmount = direction === "in" ? transferAmount : -transferAmount;
  const balanceAfter = normalizeMoney(card.balance + signedAmount);
  if (direction === "out" && normalizeMoney(card.balance) < transferAmount) {
    return { ok: false, state: current, error: "Saldo kartu bank ini tidak mencukupi untuk ditransfer keluar dari akun." };
  }
  const now = new Date().toISOString();
  const transaction = createTransaction({
    accountId: card.id,
    accountType: "card",
    title: direction === "in" ? "Transfer Masuk Akun" : "Transfer Keluar Akun",
    amount: signedAmount,
    kind: direction === "in" ? "transfer_in" : "transfer_out",
    category: "Akun Kartu Bank",
    detail: `${card.title} ${direction === "in" ? "transfer masuk akun" : "transfer keluar akun"} sebesar ${formatWalletAmount(transferAmount)}`,
    balanceAfter,
  });
  const next = saveWalletState({
    ...current,
    cards: current.cards.map(item => item.id === card.id ? { ...item, balance: balanceAfter, updatedAt: now } : item),
    transactions: [transaction, ...current.transactions],
  });
  return { ok: true, state: next, transaction };
}

export function creditWalletBalance(amount: number, title: string, detail: string, category = "Saldo"): WalletPaymentResult {
  const current = loadWalletState();
  const creditAmount = normalizeMoney(amount);
  if (creditAmount <= 0) return { ok: false, state: current, error: "Nominal masuk tidak valid." };
  const balanceAfter = normalizeMoney(current.balance + creditAmount);
  const transaction = createTransaction({
    accountId: WALLET_BALANCE_ACCOUNT_ID,
    accountType: "balance",
    title: title || "Saldo Masuk",
    amount: creditAmount,
    kind: "transfer_in",
    category,
    detail,
    balanceAfter,
  });
  const next = saveWalletState({
    ...current,
    balance: balanceAfter,
    transactions: [transaction, ...current.transactions],
  });
  return { ok: true, state: next, transaction };
}

export function payWithWalletAccount(input: WalletPaymentInput): WalletPaymentResult {
  const current = loadWalletState();
  const paymentAmount = normalizeMoney(input.amount);
  if (paymentAmount <= 0) return { ok: false, state: current, error: "Nominal pembayaran tidak valid." };
  const accountId = input.accountId || input.cardId || WALLET_BALANCE_ACCOUNT_ID;
  const now = new Date().toISOString();

  if (isBalanceAccountId(accountId)) {
    if (normalizeMoney(current.balance) < paymentAmount) {
      return { ok: false, state: current, error: "Saldo tidak mencukupi untuk menyelesaikan pembayaran." };
    }
    const balanceAfter = normalizeMoney(current.balance - paymentAmount);
    const transaction = createTransaction({
      accountId: WALLET_BALANCE_ACCOUNT_ID,
      accountType: "balance",
      title: cleanText(input.title, 120) || "Pembayaran Saldo",
      amount: -paymentAmount,
      kind: "payment",
      category: cleanText(input.category, 80) || "Pembayaran",
      detail: cleanText(input.detail, 400) || "Pembayaran saldo",
      balanceAfter,
      relatedOrderId: input.relatedOrderId,
    });
    const next = saveWalletState({
      ...current,
      balance: balanceAfter,
      transactions: [transaction, ...current.transactions],
    });
    return { ok: true, state: next, transaction };
  }

  const card = current.cards.find(item => item.id === accountId);
  if (!card) return { ok: false, state: current, error: "Kartu bank pembayaran tidak ditemukan." };
  if (normalizeMoney(card.balance) < paymentAmount) {
    return { ok: false, state: current, error: "Saldo kartu bank ini tidak mencukupi untuk menyelesaikan pembayaran." };
  }
  const balanceAfter = normalizeMoney(card.balance - paymentAmount);
  const transaction = createTransaction({
    accountId: card.id,
    accountType: "card",
    title: cleanText(input.title, 120) || "Pembayaran Kartu Bank",
    amount: -paymentAmount,
    kind: "payment",
    category: cleanText(input.category, 80) || "Pembayaran",
    detail: cleanText(input.detail, 400) || "Pembayaran kartu bank",
    balanceAfter,
    relatedOrderId: input.relatedOrderId,
  });
  const next = saveWalletState({
    ...current,
    cards: current.cards.map(item => item.id === card.id ? { ...item, balance: balanceAfter, updatedAt: now } : item),
    transactions: [transaction, ...current.transactions],
  });
  return { ok: true, state: next, transaction };
}

export function payWithWalletBalance(input: Omit<WalletPaymentInput, "accountId" | "cardId">): WalletPaymentResult {
  return payWithWalletAccount({ ...input, accountId: WALLET_BALANCE_ACCOUNT_ID });
}

export function payWithWalletCard(input: WalletPaymentInput): WalletPaymentResult {
  return payWithWalletAccount({ ...input, accountId: input.cardId || input.accountId });
}
