// A passkey made in software, as a browser or a phone would answer: an ES256 key, attestation "none".
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

type Bytes = Buffer;
/** CBOR for what an attestation holds: small integers, strings, bytes and maps. */
function cbor(value: number | string | Bytes | Map<number | string, unknown>): Bytes {
  const head = (major: number, n: number) =>
    Buffer.from(n < 24 ? [(major << 5) | n] : n < 256 ? [(major << 5) | 24, n] : [(major << 5) | 25, n >> 8, n & 255]);
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v as never)])]);
}
const b64 = (b: Bytes) => b.toString("base64url");
const sha = (data: string | Bytes) => createHash("sha256").update(data).digest();

type Options = { challenge: string; rp?: { id?: string }; rpId?: string; user?: { id: string } };
type Changed = { /** false: no PIN or fingerprint was asked. */ verified?: boolean; origin?: string; rpId?: string };

export function passkeyDevice() {
  let key: KeyObject, id = "", handle = "", counter = 0;

  const client = (type: string, challenge: string, origin: string) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  function authData(rpId: string, flags: number, more: Bytes = Buffer.alloc(0)): Bytes {
    const count = Buffer.alloc(4);
    count.writeUInt32BE(++counter);
    return Buffer.concat([sha(rpId), Buffer.from([flags]), count, more]);
  }

  return {
    get id() { return id; },
    /** The answer to "add a passkey". */
    create(options: Options, origin: string, changed: Changed = {}) {
      const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
      const jwk = pair.publicKey.export({ format: "jwk" });
      key = pair.privateKey;
      const credential = randomBytes(32);
      id = b64(credential);
      handle = options.user!.id;
      const cose = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")]]));
      const length = Buffer.alloc(2);
      length.writeUInt16BE(credential.length);
      const attested = Buffer.concat([Buffer.alloc(16), length, credential, cose]);
      // User present, verified, attested credential data follows.
      const data = authData(changed.rpId ?? options.rp!.id!, changed.verified === false ? 0x41 : 0x45, attested);
      return {
        id, rawId: id, type: "public-key", clientExtensionResults: {},
        response: {
          clientDataJSON: b64(client("webauthn.create", options.challenge, changed.origin ?? origin)),
          attestationObject: b64(cbor(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", data]]))),
          transports: ["internal"],
        },
      };
    },
    /** The answer to "sign in with a passkey". */
    sign(options: Options, origin: string, changed: Changed = {}) {
      const data = authData(changed.rpId ?? options.rpId!, changed.verified === false ? 0x01 : 0x05);
      const clientData = client("webauthn.get", options.challenge, changed.origin ?? origin);
      return {
        id, rawId: id, type: "public-key", clientExtensionResults: {},
        response: {
          clientDataJSON: b64(clientData), authenticatorData: b64(data), userHandle: handle,
          signature: b64(sign("sha256", Buffer.concat([data, sha(clientData)]), key)),
        },
      };
    },
  };
}
