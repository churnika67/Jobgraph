// Company job boards to import. Each entry is a public board on Greenhouse or Lever: the token is
// the name in the board's URL (boards.greenhouse.io/<token>, jobs.lever.co/<token>).
export type Board = {
  source: "greenhouse" | "lever"; token: string; name: string; website: string;
  /** Legal employer names in the H-1B data, when they differ from the brand name. */
  h1b?: string[];
};

export const BOARDS: Board[] = [
  { source: "greenhouse", token: "airbnb", name: "Airbnb", website: "https://www.airbnb.com" },
  { source: "greenhouse", token: "stripe", name: "Stripe", website: "https://stripe.com" },
  { source: "greenhouse", token: "figma", name: "Figma", website: "https://www.figma.com" },
  { source: "greenhouse", token: "discord", name: "Discord", website: "https://discord.com" },
  { source: "greenhouse", token: "databricks", name: "Databricks", website: "https://www.databricks.com" },
  { source: "greenhouse", token: "robinhood", name: "Robinhood", website: "https://robinhood.com", h1b: ["ROBINHOOD MARKETS"] },
  { source: "greenhouse", token: "coinbase", name: "Coinbase", website: "https://www.coinbase.com" },
  { source: "greenhouse", token: "dropbox", name: "Dropbox", website: "https://www.dropbox.com" },
  { source: "greenhouse", token: "pinterest", name: "Pinterest", website: "https://www.pinterest.com" },
  { source: "greenhouse", token: "reddit", name: "Reddit", website: "https://www.reddit.com" },
  { source: "greenhouse", token: "lyft", name: "Lyft", website: "https://www.lyft.com" },
  { source: "greenhouse", token: "instacart", name: "Instacart", website: "https://www.instacart.com", h1b: ["MAPLEBEAR"] },
  { source: "greenhouse", token: "asana", name: "Asana", website: "https://asana.com" },
  { source: "greenhouse", token: "gitlab", name: "GitLab", website: "https://about.gitlab.com" },
  { source: "greenhouse", token: "cloudflare", name: "Cloudflare", website: "https://www.cloudflare.com" },
  { source: "greenhouse", token: "datadog", name: "Datadog", website: "https://www.datadoghq.com" },
  { source: "greenhouse", token: "mongodb", name: "MongoDB", website: "https://www.mongodb.com" },
  { source: "greenhouse", token: "elastic", name: "Elastic", website: "https://www.elastic.co", h1b: ["ELASTICSEARCH"] },
  { source: "greenhouse", token: "twilio", name: "Twilio", website: "https://www.twilio.com" },
  { source: "greenhouse", token: "okta", name: "Okta", website: "https://www.okta.com" },
  { source: "greenhouse", token: "samsara", name: "Samsara", website: "https://www.samsara.com" },
  { source: "greenhouse", token: "brex", name: "Brex", website: "https://www.brex.com" },
  { source: "greenhouse", token: "scaleai", name: "Scale AI", website: "https://scale.com" },
  { source: "greenhouse", token: "affirm", name: "Affirm", website: "https://www.affirm.com" },
  { source: "greenhouse", token: "chime", name: "Chime", website: "https://www.chime.com", h1b: ["CHIME FINANCIAL"] },
  { source: "greenhouse", token: "gusto", name: "Gusto", website: "https://gusto.com" },
  { source: "greenhouse", token: "duolingo", name: "Duolingo", website: "https://www.duolingo.com" },
  { source: "greenhouse", token: "flexport", name: "Flexport", website: "https://www.flexport.com" },
  { source: "greenhouse", token: "nuro", name: "Nuro", website: "https://www.nuro.ai" },
  { source: "greenhouse", token: "waymo", name: "Waymo", website: "https://waymo.com" },
  { source: "greenhouse", token: "roblox", name: "Roblox", website: "https://www.roblox.com" },
  { source: "greenhouse", token: "vercel", name: "Vercel", website: "https://vercel.com" },
  { source: "greenhouse", token: "toast", name: "Toast", website: "https://pos.toasttab.com" },
  { source: "greenhouse", token: "block", name: "Block", website: "https://block.xyz" },
  { source: "lever", token: "palantir", name: "Palantir", website: "https://www.palantir.com", h1b: ["PALANTIR TECHNOLOGIES"] },
  { source: "lever", token: "zoox", name: "Zoox", website: "https://zoox.com" },
  { source: "lever", token: "matchgroup", name: "Match Group", website: "https://mtch.com", h1b: ["MATCH GROUP AMERICAS", "MATCH GROUP"] },
  { source: "lever", token: "ro", name: "Ro", website: "https://ro.co", h1b: ["ROMAN HEALTH VENTURES"] },
];
