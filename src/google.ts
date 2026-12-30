import { createPublicKey } from "node:crypto";
import jwt from "jsonwebtoken";

/** What JobGraph keeps from a verified Google sign-in. */
export type GoogleIdentity = { sub: string; email: string; name: string };
export type GoogleVerifier = (credential: string) => Promise<GoogleIdentity>;

export const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || null;
const CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS: [string, string] = ["accounts.google.com", "https://accounts.google.com"];

type Jwk = { kid: string; kty: string; n: string; e: string; alg?: string };
let keys: { at: number; byKid: Map<string, Jwk> } | null = null;

async function googleKey(kid: string): Promise<Jwk> {
  // Google rotates its signing keys every few days; refetch hourly, or at once for an unknown key id.
  if (!keys || Date.now() - keys.at > 3_600_000 || !keys.byKid.has(kid)) {
    const res = await fetch(CERTS_URL);
    if (!res.ok) throw new Error(`Google keys: HTTP ${res.status}`);
    const body = (await res.json()) as { keys: Jwk[] };
    keys = { at: Date.now(), byKid: new Map(body.keys.map((k) => [k.kid, k])) };
  }
  const k = keys.byKid.get(kid);
  if (!k) throw new Error("Unknown Google signing key");
  return k;
}

/**
 * Checks a Google ID token from the "Sign in with Google" button: signed by Google (RS256),
 * issued for this app's client id, not expired, and for a verified email address.
 */
export function googleVerifier(clientId: string): GoogleVerifier {
  return async (credential) => {
    const decoded = jwt.decode(credential, { complete: true });
    if (!decoded || typeof decoded.payload === "string" || !decoded.header.kid) throw new Error("Not a Google ID token");
    const key = createPublicKey({ key: (await googleKey(decoded.header.kid)) as never, format: "jwk" });
    const p = jwt.verify(credential, key, { algorithms: ["RS256"], audience: clientId, issuer: ISSUERS }) as jwt.JwtPayload & {
      email?: string; email_verified?: boolean | string; name?: string;
    };
    if (!p.sub || !p.email || !(p.email_verified === true || p.email_verified === "true")) throw new Error("Google account email is not verified");
    return { sub: p.sub, email: p.email.toLowerCase(), name: (p.name || p.email.split("@")[0]).slice(0, 100) };
  };
}
