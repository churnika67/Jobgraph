import { useState } from "react";

const COLORS = ["#2f5bea", "#0f7b6c", "#b54708", "#7a3db8", "#c4320a", "#1570ef", "#087443", "#9e165f"];

/** Companies whose web address isn't simply their name + ".com". */
const DOMAINS: Record<string, string> = {
  elastic: "elastic.co", harvey: "harvey.ai", scaleai: "scale.com", wayve: "wayve.ai", perplexity: "perplexity.ai", "1x": "1x.tech",
  sierra: "sierra.ai", nuro: "nuro.ai", baseten: "baseten.co", toast: "toasttab.com", oscarhealth: "hioscar.com", block: "block.xyz",
  lightmatter: "lightmatter.co", temporal: "temporal.io", togetherai: "together.ai", imctrading: "imc.com", decagon: "decagon.ai",
  lovable: "lovable.dev", notion: "notion.so", grafanalabs: "grafana.com", waabi: "waabi.ai", matchgroup: "mtch.com",
  handshake: "joinhandshake.com", kodiakrobotics: "kodiak.ai", elevenlabs: "elevenlabs.io", graphcore: "graphcore.ai",
  riotgames: "riotgames.com", epicgames: "epicgames.com", janestreet: "janestreet.com", jumptrading: "jumptrading.com",
  google: "google.com", meta: "meta.com", microsoft: "microsoft.com", apple: "apple.com",
};

export function companyDomain(name: string, website?: string | null) {
  if (website) {
    try { return new URL(website.startsWith("http") ? website : `https://${website}`).hostname.replace(/^www\./, ""); } catch { /* fall through */ }
  }
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  return DOMAINS[key] ?? `${key}.com`;
}

/**
 * The company's own logo (its site icon), on a white tile. Falls back to a letter mark in a color
 * picked from the name when no icon loads, so each company still looks the same everywhere.
 */
export function CompanyLogo({ name, website, size = 44 }: { name: string; website?: string | null; size?: number }) {
  const [failed, setFailed] = useState(false);
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  if (!failed) {
    const src = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(companyDomain(name, website))}&sz=128`;
    return (
      <span className="logo img" style={{ width: size, height: size }} aria-hidden>
        <img src={src} alt="" width={Math.round(size * 0.66)} height={Math.round(size * 0.66)} loading="lazy"
          onError={() => setFailed(true)}
          onLoad={(e) => { if (e.currentTarget.naturalWidth <= 16) setFailed(true); }} />
      </span>
    );
  }
  return (
    <span className="logo" style={{ width: size, height: size, background: COLORS[h % COLORS.length], fontSize: size * 0.42 }} aria-hidden>
      {name.replace(/[^A-Za-z0-9]/g, "").charAt(0).toUpperCase() || "?"}
    </span>
  );
}
