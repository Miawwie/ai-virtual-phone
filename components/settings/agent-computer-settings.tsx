"use client";

// Pengaturan 「Komputer Karakter」: deploy sekali klik (akun Cloudflare milik pengguna sendiri) + alamat/kunci + uji koneksi.
// Modul plug-and-play: jika tidak dikonfigurasi berarti tidak ada.

import { useState } from "react";
import { Laptop, Loader2, Rocket } from "lucide-react";
import { Input, Toggle } from "@/components/ui/form";
import {
  AGENT_COMPUTER_CONTAINER_DEPLOY_URL,
  AGENT_COMPUTER_DEPLOY_URL,
  loadAgentComputerConfig,
  saveAgentComputerConfig,
  testAgentComputer,
  type AgentComputerStatus,
} from "@/lib/agent-computer";
import {
  AGENT_COMPUTER_CAPABILITY_ID,
  getInternalCapability,
  loadInternalCapabilities,
  saveInternalCapabilities,
} from "@/lib/internal-capability-storage";

export function AgentComputerSettings({ onNotice }: { onNotice?: (msg: string) => void }) {
  const [config, setConfig] = useState(() => loadAgentComputerConfig());
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<AgentComputerStatus | null>(null);
  // Target tombol deploy: aktif = versi container (branch container, konfigurasi sudah bawaan), nonaktif = versi biasa
  const [containerDeploy, setContainerDeploy] = useState(false);
  // Dua saklar penentu siapa yang memakai komputer: Xiaofang tersimpan di konfigurasi koneksi, karakter memakai kemampuan bawaan (data yang sama dengan saklar kotak peralatan lama)
  const [connected, setConnected] = useState(() => {
    const saved = loadAgentComputerConfig();
    return Boolean(saved.endpoint && saved.token);
  });
  const [workshopOn, setWorkshopOn] = useState(() => loadAgentComputerConfig().workshopEnabled !== false);
  const [characterOn, setCharacterOn] = useState(() => {
    const capability = getInternalCapability(AGENT_COMPUTER_CAPABILITY_ID);
    return Boolean(capability && capability.enabled && capability.mode !== "off");
  });

  const handleWorkshopToggle = (value: boolean) => {
    const saved = loadAgentComputerConfig();
    saveAgentComputerConfig({ ...saved, workshopEnabled: value });
    setWorkshopOn(value);
  };

  const handleCharacterToggle = (value: boolean) => {
    const items = loadInternalCapabilities().map(item =>
      item.id === AGENT_COMPUTER_CAPABILITY_ID
        ? { ...item, enabled: value, mode: (value ? "auto" : "off") as typeof item.mode, updatedAt: Date.now() }
        : item
    );
    saveInternalCapabilities(items);
    setCharacterOn(value);
  };

  const handleTest = async () => {
    const draft = {
      ...config,
      endpoint: config.endpoint.trim().replace(/\/+$/, ""),
      token: config.token.trim(),
    };
    if (!draft.endpoint || !draft.token) {
      onNotice?.("Harap isi alamat Worker dan kunci koneksi terlebih dahulu");
      return;
    }
    setTesting(true);
    setStatus(null);
    try {
      const result = await testAgentComputer(draft);
      setStatus(result);
      if (result.ok) {
        const saved = { ...draft, mode: result.mode };
        saveAgentComputerConfig(saved);
        setConfig(saved);
        setConnected(true);
        onNotice?.(
          result.mode === "container"
            ? "Terhubung: Mode Container (Linux asli)"
            : result.mode === "shell"
              ? "Terhubung: Mode Lengkap (hardisk + shell)"
              : "Terhubung: Mode Dasar (hardisk)"
        );
      }
    } finally {
      setTesting(false);
    }
  };

  const handleDisconnect = () => {
    saveAgentComputerConfig({ endpoint: "", token: "", workshopEnabled: workshopOn });
    setConfig({ endpoint: "", token: "", workshopEnabled: workshopOn });
    setStatus(null);
    setConnected(false);
    onNotice?.("Komputer karakter telah diputuskan (data cloud tetap ada di akun Cloudflare Anda)");
  };

  return (
    <div className="flex flex-col gap-[16px]">
      <div className="ui-group-card !items-stretch">
        <div className="flex items-start gap-3">
          <div className="ui-icon-circle shrink-0"><Laptop size={20} /></div>
          <div className="flex-1 flex flex-col gap-1">
            <span className="menu-label font-medium">Komputer Karakter</span>
            <span className="menu-desc !mt-0">
              Berikan masing-masing satu komputer kecil di cloud untuk karakter dan Xiaofang: hardisk persisten + perintah umum.
              Di-deploy di akun Cloudflare Anda sendiri (paket gratis sudah cukup), data hanya milik Anda.
            </span>
          </div>
        </div>

        <div className="flex flex-col gap-3 mt-4">
          <div className="flex items-center gap-3">
            <div className="flex-1 flex flex-col gap-1 min-w-0">
              <span className="menu-label">Versi Container (Linux asli)</span>
              <span className="menu-desc !mt-0">Bisa instal software, akses internet penuh; butuh paket berbayar Cloudflare (mulai $5/bulan)</span>
            </div>
            <Toggle checked={containerDeploy} onChange={setContainerDeploy} />
          </div>

          <button
            type="button"
            className="ui-btn ui-btn-primary w-full justify-center"
            onClick={() => window.open(containerDeploy ? AGENT_COMPUTER_CONTAINER_DEPLOY_URL : AGENT_COMPUTER_DEPLOY_URL, "_blank", "noopener")}
          >
            <Rocket size={16} />
            {containerDeploy ? "Deploy Sekali Klik (Versi Container) ke Cloudflare" : "Deploy Sekali Klik ke Cloudflare"}
          </button>

          <span className="menu-desc !mt-0 text-center">
            {containerDeploy
              ? "Konfigurasi versi container sudah bawaan, alurnya sama dengan deploy biasa dan tidak perlu mengubah file apa pun; saat deploy tetap perlu menentukan kunci 「AGENT_TOKEN」 sendiri."
              : "Saat deploy perlu menentukan sendiri satu kunci koneksi 「AGENT_TOKEN」; setelah selesai, masukkan alamat Worker dan kuncinya di bawah."}
          </span>

          <button
            type="button"
            className="menu-desc !mt-0 text-center underline bg-transparent border-none cursor-pointer"
            onClick={() => window.open("https://github.com/xiaolongbao0709/agent-computer#部署按钮失败--想删掉重新部署", "_blank", "noopener")}
          >
            Deploy sekali klik gagal? Ada cara lain di sini
          </button>
        </div>
      </div>

      <div className="ui-group-card !items-stretch">
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <span className="menu-label font-medium">Alamat Worker</span>
            <Input
              value={config.endpoint}
              placeholder="https://ai-phone-agent-computer.xxx.workers.dev"
              onChange={e => setConfig(current => ({ ...current, endpoint: e.target.value }))}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="menu-label font-medium">Kunci Koneksi (AGENT_TOKEN)</span>
            <Input
              type="password"
              value={config.token}
              placeholder="Kunci yang Anda tentukan sendiri saat deploy"
              onChange={e => setConfig(current => ({ ...current, token: e.target.value }))}
            />
          </div>

          <button
            type="button"
            className="ui-btn ui-btn-primary w-full justify-center"
            disabled={testing}
            onClick={() => void handleTest()}
          >
            {testing ? <><Loader2 size={16} className="animate-spin" /> Menguji…</> : "Uji Koneksi dan Simpan"}
          </button>

          {status && (
            <span className="menu-desc !mt-0 text-center">
              {status.ok
                ? status.mode === "container"
                  ? "✓ Terhubung: Mode Container (Linux asli, bisa npm/pip, jaringan penuh)"
                  : status.mode === "shell"
                    ? "✓ Terhubung: Mode Lengkap (hardisk + perintah shell)"
                    : "✓ Terhubung: Mode Dasar (hardisk tersedia; shell belum tersedia, lihat panduan deploy)"
                : `✗ Gagal terhubung: ${status.error}`}
            </span>
          )}

          {config.endpoint.trim() !== "" && (
            <button
              type="button"
              className="ui-btn w-full justify-center text-[var(--c-danger)]"
              onClick={handleDisconnect}
            >
              Putuskan Koneksi
            </button>
          )}
        </div>
      </div>

      {connected && (
        <div className="ui-group-card !items-stretch">
          <span className="menu-label font-medium">Siapa yang memakai komputer ini</span>

          <div className="flex items-center gap-3 mt-3">
            <div className="flex-1 flex flex-col gap-1 min-w-0">
              <span className="menu-label">Karakter</span>
              <span className="menu-desc !mt-0">Satu komputer mandiri untuk tiap karakter: menulis buku harian, membuka file lama, mengirim file, menjalankan perintah</span>
            </div>
            <Toggle checked={characterOn} onChange={handleCharacterToggle} />
          </div>

          <div className="flex items-center gap-3 mt-3">
            <div className="flex-1 flex flex-col gap-1 min-w-0">
              <span className="menu-label">Xiaofang (Workshop)</span>
              <span className="menu-desc !mt-0">Memberikan satu mesin kerja untuk Xiaofang: membaca/menulis file, mengeksekusi perintah, menghasilkan file untuk diserahkan kepada Anda</span>
            </div>
            <Toggle checked={workshopOn} onChange={handleWorkshopToggle} />
          </div>
        </div>
      )}
    </div>
  );
}
