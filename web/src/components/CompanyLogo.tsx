const COLORS = ["#2f5bea", "#0f7b6c", "#b54708", "#7a3db8", "#c4320a", "#1570ef", "#087443", "#9e165f"];

/** A letter mark in a color picked from the company name, so each company looks the same everywhere. */
export function CompanyLogo({ name, size = 44 }: { name: string; size?: number }) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (
    <span className="logo" style={{ width: size, height: size, background: COLORS[h % COLORS.length], fontSize: size * 0.42 }} aria-hidden>
      {name.replace(/[^A-Za-z0-9]/g, "").charAt(0).toUpperCase() || "?"}
    </span>
  );
}
