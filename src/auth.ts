import { scryptSync, randomBytes, timingSafeEqual } from "node:crypto";
import jwt from "jsonwebtoken";

const SECRET = process.env.JWT_SECRET ?? "dev-only-secret-change-me";

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(password, salt, 32).toString("hex")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  const actual = scryptSync(password, salt, 32);
  return timingSafeEqual(actual, Buffer.from(hash, "hex"));
}

export function signToken(userId: number): string {
  return jwt.sign({ sub: String(userId) }, SECRET, { expiresIn: "1h" });
}

/** Returns the user id from a "Bearer <token>" header, or null if missing or invalid. */
export function userIdFromHeader(header: string | null): number | null {
  if (!header?.startsWith("Bearer ")) return null;
  try {
    const payload = jwt.verify(header.slice(7), SECRET) as { sub: string };
    return Number(payload.sub);
  } catch {
    return null;
  }
}
