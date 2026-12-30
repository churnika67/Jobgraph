import { generateKeyPairSync } from "node:crypto";
import jwt from "jsonwebtoken";
import { afterEach, describe, expect, it, vi } from "vitest";
import { googleVerifier, type GoogleIdentity } from "../src/google.js";
import { code, setup } from "./helpers.js";

const SIGN_IN = `mutation($c: String!) { googleSignIn(credential: $c) { token newAccount user { name role } } }`;
const ME = `{ me { email role } }`;

/** A fake check: the "credential" is a JSON identity, or "bad" for a token Google would reject. */
const fakeGoogle = {
  clientId: "test-client.apps.googleusercontent.com",
  verify: async (c: string): Promise<GoogleIdentity> => {
    if (c === "bad") throw new Error("invalid");
    return JSON.parse(c);
  },
};
const cred = (sub: string, email: string, name = "Sam Park") => JSON.stringify({ sub, email, name });

afterEach(() => vi.unstubAllGlobals());

describe("Google sign-in", () => {
  it("creates a job seeker on first sign-in and finds the same account after", async () => {
    const { gql } = await setup({ google: fakeGoogle });
    expect((await gql(`{ authConfig { googleClientId } }`)).data.authConfig.googleClientId).toBe(fakeGoogle.clientId);

    const first = await gql(SIGN_IN, { c: cred("g-1", "sam@gmail.com") });
    expect(first.errors).toBeUndefined();
    expect(first.data.googleSignIn).toMatchObject({ newAccount: true, user: { name: "Sam Park", role: "CANDIDATE" } });
    expect((await gql(ME, {}, first.data.googleSignIn.token)).data.me.email).toBe("sam@gmail.com");

    const again = await gql(SIGN_IN, { c: cred("g-1", "sam@gmail.com") });
    expect(again.data.googleSignIn.newAccount).toBe(false);

    // A Google-only account has no password, so email sign-in explains what to do.
    const pw = await gql(`mutation { login(email: "sam@gmail.com", password: "anything-at-all") { token } }`);
    expect(code(pw)).toBe("UNAUTHENTICATED");
    expect(pw.errors![0].message).toMatch(/Continue with Google/);
  });

  it("links to an existing account with the same verified email, and keeps its role", async () => {
    const { gql } = await setup({ google: fakeGoogle });
    const r = await gql(SIGN_IN, { c: cred("g-2", "employer@example.com") });
    expect(r.data.googleSignIn).toMatchObject({ newAccount: false, user: { role: "EMPLOYER" } });
    // A different Google account can't take over that email.
    const other = await gql(SIGN_IN, { c: cred("g-3", "employer@example.com") });
    expect(code(other)).toBe("BAD_USER_INPUT");
  });

  it("rejects bad tokens, and says so when Google sign-in isn't set up", async () => {
    const { gql } = await setup({ google: fakeGoogle });
    expect(code(await gql(SIGN_IN, { c: "bad" }))).toBe("UNAUTHENTICATED");
    const off = await setup({ google: { clientId: null, verify: null } });
    expect((await off.gql(`{ authConfig { googleClientId } }`)).data.authConfig.googleClientId).toBeNull();
    expect(code(await off.gql(SIGN_IN, { c: cred("g-1", "a@b.com") }))).toBe("BAD_USER_INPUT");
  });

  it("checks Google's signature, audience, issuer and verified email", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ keys: [jwk] }))));
    const verify = googleVerifier("my-app");
    const sign = (claims: object, key = privateKey) =>
      jwt.sign({ sub: "123", email: "Sam@Gmail.com", email_verified: true, name: "Sam", ...claims }, key, { algorithm: "RS256", keyid: "k1", expiresIn: "5m" });

    expect(await verify(sign({ aud: "my-app", iss: "https://accounts.google.com" }))).toEqual({ sub: "123", email: "sam@gmail.com", name: "Sam" });
    await expect(verify(sign({ aud: "someone-else", iss: "https://accounts.google.com" }))).rejects.toThrow();
    await expect(verify(sign({ aud: "my-app", iss: "https://evil.example" }))).rejects.toThrow();
    await expect(verify(sign({ aud: "my-app", iss: "accounts.google.com", email_verified: false }))).rejects.toThrow(/not verified/);
    const forger = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    await expect(verify(sign({ aud: "my-app", iss: "accounts.google.com" }, forger))).rejects.toThrow();
  });
});
