// Solana RPC reader — mint / freeze authority only, no signing, no keys.
//
// Reads the SPL Token mint layout (82 bytes) via getAccountInfo:
//   mintAuthorityOption  u32    @0
//   mintAuthority        32B    @4
//   supply               u64    @36
//   decimals             u8     @44
//   isInitialized        u8     @45
//   freezeAuthorityOption u32   @46
//   freezeAuthority      32B    @50
//
// null = authority revoked. "unknown" = the RPC call failed or the account
// could not be parsed — this function NEVER throws.

const RPC_URL = "https://api.mainnet-beta.solana.com";
const RPC_TIMEOUT_MS = 15_000;

export interface MintAuthorities {
  mintAuthority: string | null | "unknown";
  freezeAuthority: string | null | "unknown";
}

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Minimal base58 encode (no dependency) for raw 32-byte pubkeys. */
export function base58Encode(bytes: Uint8Array): string {
  // Count leading zero bytes — each becomes a leading "1".
  let zeroes = 0;
  while (zeroes < bytes.length && bytes[zeroes] === 0) zeroes++;
  // Convert base-256 digits to base-58.
  const digits: number[] = [0];
  for (let i = zeroes; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] * 256;
      digits[j] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let out = "1".repeat(zeroes);
  for (let i = digits.length - 1; i >= 0; i--) {
    out += BASE58_ALPHABET[digits[i]];
  }
  return out;
}

const UNKNOWN: MintAuthorities = {
  mintAuthority: "unknown",
  freezeAuthority: "unknown",
};

export async function getMintAuthorities(
  mintAddress: string,
): Promise<MintAuthorities> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
  try {
    const res = await fetch(RPC_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getAccountInfo",
        params: [mintAddress, { encoding: "base64", commitment: "confirmed" }],
      }),
      signal: controller.signal,
    });
    if (!res.ok) return UNKNOWN;
    const json = (await res.json()) as {
      result?: { value?: { data?: [string, string] } | null };
    };
    const b64 = json?.result?.value?.data?.[0];
    if (typeof b64 !== "string") return UNKNOWN;
    const bytes = Buffer.from(b64, "base64");
    if (bytes.length < 82) return UNKNOWN;
    const mintOption = bytes.readUInt32LE(0);
    const mintAuthority =
      mintOption === 0 ? null : base58Encode(bytes.subarray(4, 36));
    const freezeOption = bytes.readUInt32LE(46);
    const freezeAuthority =
      freezeOption === 0 ? null : base58Encode(bytes.subarray(50, 82));
    return { mintAuthority, freezeAuthority };
  } catch {
    return UNKNOWN;
  } finally {
    clearTimeout(timer);
  }
}
