#!/usr/bin/env node
/**
 * Stampies Apple Wallet (.pkpass) cryptographic verifier.
 *
 * Usage:
 *   node scripts/verify-apple-pkpass.mjs --self-test
 *   node scripts/verify-apple-pkpass.mjs --pkpass <path-or-url> [--wwdr <pem-or-der>] [--root <pem-or-der>]
 *
 * Self-test mode fetches Apple Pass Type ID certificate DZV9N9FF2V via App Store Connect API
 * using credentials read strictly in memory from the Bitwarden export CSV, signs a synthetic
 * Stampies pass via server/wallet/signing.mjs, verifies ZIP integrity, pass.json fields,
 * manifest.json SHA-1 hashes, and runs `openssl smime -verify` against Apple WWDR G4 + Root CA.
 *
 * Never logs or prints keys, certificates, tokens, or secrets.
 * Always deletes any temporary directory in finally.
 */
import { X509Certificate, createHash, createPrivateKey, sign } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");

const APPLE_CERT_ID = "DZV9N9FF2V";
const EXPECTED_PASS_TYPE_ID = "pass.au.fintex.stampies";
const WWDR_G4_URL = "https://www.apple.com/certificateauthority/AppleWWDRCAG4.cer";
const APPLE_ROOT_URL = "https://www.apple.com/appleca/AppleIncRootCertificate.cer";
const DEFAULT_BITWARDEN_CSV = "C:\\Users\\Crater\\Downloads\\bitwarden_export_20261128223216.csv";

const PEM_FENCE = "-".repeat(5);

function derToPem(derBuffer, label) {
  const b64 = Buffer.from(derBuffer).toString("base64");
  const lines = b64.match(/.{1,64}/g) ?? [];
  return [
    `${PEM_FENCE}BEGIN ${label}${PEM_FENCE}`,
    ...lines,
    `${PEM_FENCE}END ${label}${PEM_FENCE}`,
    "",
  ].join("\n");
}

function normalizeCertToPem(rawBuffer) {
  const asText = rawBuffer.toString("utf8");
  if (asText.includes(`${PEM_FENCE}BEGIN CERTIFICATE${PEM_FENCE}`)) {
    return asText.endsWith("\n") ? asText : `${asText}\n`;
  }
  return derToPem(rawBuffer, "CERTIFICATE");
}

function locateOpenssl() {
  const candidates = [
    process.env.OPENSSL_BIN,
    "openssl",
    "C:\\Program Files\\Git\\usr\\bin\\openssl.exe",
    "C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe",
    "/usr/bin/openssl",
    "/usr/local/bin/openssl",
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ["version"], {
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 5000,
      });
      if (candidate !== "openssl") {
        const binDir = dirname(candidate);
        const sep = process.platform === "win32" ? ";" : ":";
        if (!(process.env.PATH ?? "").includes(binDir)) {
          process.env.PATH = `${binDir}${sep}${process.env.PATH ?? ""}`;
        }
      }
      return candidate;
    } catch {
      // Try next candidate
    }
  }
  throw new Error("OpenSSL binary not found. Set OPENSSL_BIN or add openssl to PATH.");
}

// CRC-32 table for ZIP verification
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Parse a ZIP archive buffer via its End-of-Central-Directory and Central Directory.
 * Supports method 0 (stored) and method 8 (deflated). Verifies CRC-32 for every entry.
 */
export function parseZipEntries(zipBuffer) {
  if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length < 22) {
    throw new Error("ZIP buffer is too small.");
  }
  if (zipBuffer.readUInt32LE(0) !== 0x04034b50) {
    throw new Error("Invalid ZIP magic bytes (expected PK\\x03\\x04).");
  }

  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuffer.length - 65557);
  for (let i = zipBuffer.length - 22; i >= minOffset; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("ZIP End of Central Directory record not found.");
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  const entries = new Map();

  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > zipBuffer.length || zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error(`Invalid ZIP central directory header at entry ${i}.`);
    }
    const method = zipBuffer.readUInt16LE(cursor + 10);
    const expectedCrc = zipBuffer.readUInt32LE(cursor + 16);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42);
    const name = zipBuffer.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    cursor += 46 + nameLen + extraLen + commentLen;

    if (
      localHeaderOffset + 30 > zipBuffer.length ||
      zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50
    ) {
      throw new Error(`Invalid ZIP local header for entry "${name}".`);
    }
    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = zipBuffer.subarray(dataStart, dataStart + compressedSize);

    let data;
    if (method === 0) {
      data = Buffer.from(rawSlice);
    } else if (method === 8) {
      data = inflateRawSync(rawSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for "${name}".`);
    }

    if (data.length !== uncompressedSize) {
      throw new Error(`ZIP size mismatch for "${name}".`);
    }
    const actualCrc = crc32(data);
    if (actualCrc !== expectedCrc) {
      throw new Error(`ZIP CRC-32 mismatch for "${name}".`);
    }
    entries.set(name, data);
  }

  return entries;
}

// RFC 4180 CSV parser for reading Bitwarden export strictly in memory
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(field);
        field = "";
      } else if (ch === "\r") {
        // Ignore CR
      } else if (ch === "\n") {
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
      } else {
        field += ch;
      }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function extractPemBlock(text) {
  const beginMarker = `${PEM_FENCE}BEGIN `;
  const endMarker = `${PEM_FENCE}END `;
  const start = text.indexOf(beginMarker);
  if (start === -1) return null;
  const endStart = text.indexOf(endMarker, start);
  if (endStart === -1) return null;
  const endFinish = text.indexOf(PEM_FENCE, endStart + endMarker.length);
  if (endFinish === -1) return null;
  return `${text.slice(start, endFinish + PEM_FENCE.length).trim()}\n`;
}

function parseBitwardenFields(fieldsText) {
  const map = new Map();
  for (const rawLine of (fieldsText ?? "").split("\n")) {
    const idx = rawLine.indexOf(":");
    if (idx === -1) continue;
    const k = rawLine.slice(0, idx).trim();
    const v = rawLine.slice(idx + 1).trim();
    if (k) map.set(k.toLowerCase(), v);
  }
  return map;
}

function loadBitwardenCredentialsInMemory(csvPath) {
  if (!existsSync(csvPath)) {
    throw new Error(`Bitwarden CSV not found at configured path.`);
  }
  const rows = parseCsv(readFileSync(csvPath, "utf8"));
  if (rows.length < 2) {
    throw new Error("Bitwarden CSV is empty.");
  }
  const headers = rows[0];
  const nameIdx = headers.indexOf("name");
  const notesIdx = headers.indexOf("notes");
  const fieldsIdx = headers.indexOf("fields");

  let ascKeyPem = null;
  let ascKeyId = null;
  let ascIssuerId = null;
  let teamId = null;
  let passSigningKeyPem = null;

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const name = row[nameIdx] ?? "";
    const notes = row[notesIdx] ?? "";
    const fields = parseBitwardenFields(row[fieldsIdx] ?? "");

    if (name.includes("GQ43YP4N5K")) {
      const pem = extractPemBlock(notes);
      if (pem && !ascKeyPem) ascKeyPem = pem;
      if (fields.get("key id")) ascKeyId = fields.get("key id");
      if (fields.get("issuer id")) ascIssuerId = fields.get("issuer id");
      if (fields.get("team id")) teamId = fields.get("team id");
    }
    if (name === "Stampies Apple Wallet pass signing key") {
      const pem = extractPemBlock(notes);
      if (pem) passSigningKeyPem = pem;
    }
  }

  if (!ascKeyPem || !ascKeyId || !ascIssuerId || !teamId) {
    throw new Error("Missing App Store Connect API credentials in Bitwarden export.");
  }
  if (!passSigningKeyPem) {
    throw new Error("Missing Stampies Apple Wallet pass signing key in Bitwarden export.");
  }

  return {
    ascKeyPem,
    ascKeyId,
    ascIssuerId,
    teamId,
    passSigningKeyPem,
  };
}

function buildAscJwt({ keyId, issuerId, privateKeyPem }) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(
    JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }),
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: issuerId,
      iat: now - 10,
      exp: now + 300,
      aud: "appstoreconnect-v1",
    }),
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const key = createPrivateKey(privateKeyPem);
  const sig = sign("sha256", Buffer.from(signingInput), {
    key,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `${signingInput}.${sig}`;
}

async function fetchBuffer(url, headers = {}) {
  const res = await fetch(url, { headers });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${new URL(url).hostname}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

async function fetchAppleCertificatePem(certId, jwt) {
  const url = `https://api.appstoreconnect.apple.com/v1/certificates/${encodeURIComponent(certId)}`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${jwt}`,
      Accept: "application/json",
    },
  });
  if (!res.ok) {
    throw new Error(`App Store Connect API returned HTTP ${res.status} for certificate ${certId}.`);
  }
  const body = await res.json();
  const content = body?.data?.attributes?.certificateContent;
  if (!content || typeof content !== "string") {
    throw new Error(`Certificate ${certId} response missing certificateContent.`);
  }
  return derToPem(Buffer.from(content, "base64"), "CERTIFICATE");
}

function loadIconPngBuffer() {
  const repoIcon = join(REPO_ROOT, "assets", "icon.png");
  if (existsSync(repoIcon)) {
    const buf = readFileSync(repoIcon);
    if (buf.length >= 32 && buf.length <= 1024 * 1024) {
      return buf;
    }
  }
  // Minimal valid 1x1 PNG fallback (>32 bytes)
  return Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
}

/**
 * Verify a .pkpass buffer end-to-end:
 * 1. ZIP structure & CRC-32
 * 2. Required files present
 * 3. pass.json schema fields
 * 4. manifest.json SHA-1 hashes match every archived file
 * 5. OpenSSL smime -verify CMS signature chain against Apple WWDR G4 + Apple Root CA
 */
export async function verifyPkpassBuffer(
  pkpassBuffer,
  { wwdrPem, rootPem, allowAnyPassType = false, opensslBin = "openssl" },
) {
  const checks = [];
  const entries = parseZipEntries(pkpassBuffer);
  checks.push({
    name: "zip-structure",
    ok: true,
    detail: `${entries.size} entries parsed and CRC-32 verified`,
  });

  const requiredFiles = ["pass.json", "manifest.json", "signature", "icon.png", "icon@2x.png"];
  for (const file of requiredFiles) {
    if (!entries.has(file)) {
      throw new Error(`Missing required file in .pkpass archive: ${file}`);
    }
  }
  checks.push({
    name: "required-files",
    ok: true,
    detail: requiredFiles.join(", "),
  });

  const passJson = JSON.parse(entries.get("pass.json").toString("utf8"));
  if (passJson.formatVersion !== 1) {
    throw new Error(`Expected pass.json formatVersion 1, got ${passJson.formatVersion}`);
  }
  if (!allowAnyPassType && passJson.passTypeIdentifier !== EXPECTED_PASS_TYPE_ID) {
    throw new Error(
      `Expected passTypeIdentifier ${EXPECTED_PASS_TYPE_ID}, got ${passJson.passTypeIdentifier}`,
    );
  }
  if (!/^[A-Z0-9]{10}$/.test(passJson.teamIdentifier ?? "")) {
    throw new Error("Invalid teamIdentifier in pass.json.");
  }
  if (!passJson.serialNumber || !passJson.organizationName || !passJson.description) {
    throw new Error("Missing core metadata fields in pass.json.");
  }
  if (!passJson.storeCard || !Array.isArray(passJson.storeCard.primaryFields)) {
    throw new Error("Missing storeCard.primaryFields in pass.json.");
  }
  if (!passJson.barcode && (!Array.isArray(passJson.barcodes) || passJson.barcodes.length === 0)) {
    throw new Error("Missing barcode/barcodes in pass.json.");
  }
  checks.push({
    name: "pass-json",
    ok: true,
    detail: `passTypeIdentifier=${passJson.passTypeIdentifier}, teamIdentifier=${passJson.teamIdentifier}, serialNumber=${passJson.serialNumber}`,
  });

  const manifestRaw = entries.get("manifest.json");
  const manifest = JSON.parse(manifestRaw.toString("utf8"));
  const expectedFiles = [...entries.keys()].filter(
    (name) => name !== "manifest.json" && name !== "signature",
  );
  const manifestKeys = Object.keys(manifest);
  if (manifestKeys.length !== expectedFiles.length) {
    throw new Error(
      `manifest.json entry count (${manifestKeys.length}) does not match archive files (${expectedFiles.length}).`,
    );
  }
  for (const name of expectedFiles) {
    const actualSha1 = createHash("sha1").update(entries.get(name)).digest("hex");
    if (manifest[name] !== actualSha1) {
      throw new Error(`SHA-1 mismatch in manifest.json for "${name}".`);
    }
  }
  checks.push({
    name: "manifest-sha1",
    ok: true,
    detail: `${expectedFiles.length} file hashes verified`,
  });

  const tmpDir = mkdtempSync(join(tmpdir(), "stampies-pkpass-verify-"));
  try {
    const sigPath = join(tmpDir, "signature");
    const manifestPath = join(tmpDir, "manifest.json");
    const wwdrPath = join(tmpDir, "wwdr.pem");
    const rootPath = join(tmpDir, "root.pem");
    const outPath = join(tmpDir, "verified.out");

    writeFileSync(sigPath, entries.get("signature"), { mode: 0o600 });
    writeFileSync(manifestPath, manifestRaw, { mode: 0o600 });
    writeFileSync(wwdrPath, wwdrPem, { mode: 0o600 });
    writeFileSync(rootPath, rootPem, { mode: 0o600 });

    // Verify detached CMS/PKCS#7 signature against Apple Root CA + WWDR G4 intermediate
    execFileSync(
      opensslBin,
      [
        "smime",
        "-verify",
        "-binary",
        "-inform",
        "DER",
        "-in",
        sigPath,
        "-content",
        manifestPath,
        "-CAfile",
        rootPath,
        "-certfile",
        wwdrPath,
        "-purpose",
        "any",
        "-out",
        outPath,
      ],
      { stdio: ["ignore", "pipe", "pipe"], timeout: 10000 },
    );

    const verifiedBytes = readFileSync(outPath);
    if (!verifiedBytes.equals(manifestRaw)) {
      throw new Error("OpenSSL verified content did not match manifest.json.");
    }

    checks.push({
      name: "cms-signature-chain",
      ok: true,
      detail: "openssl smime -verify passed against Apple WWDR G4 and Apple Root CA",
    });
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  return { ok: true, checks };
}

function parseArgs(argv) {
  const args = {
    selfTest: false,
    pkpass: null,
    wwdr: null,
    root: null,
    allowAnyPassType: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--self-test") {
      args.selfTest = true;
    } else if (arg === "--pkpass") {
      args.pkpass = argv[++i] ?? null;
    } else if (arg === "--wwdr") {
      args.wwdr = argv[++i] ?? null;
    } else if (arg === "--root") {
      args.root = argv[++i] ?? null;
    } else if (arg === "--allow-any-pass-type") {
      args.allowAnyPassType = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage:\n" +
          "  node scripts/verify-apple-pkpass.mjs --self-test\n" +
          "  node scripts/verify-apple-pkpass.mjs --pkpass <path-or-url> [--wwdr <file>] [--root <file>] [--allow-any-pass-type]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

async function runSelfTest(opensslBin) {
  const csvPath = process.env.BITWARDEN_CSV_PATH || DEFAULT_BITWARDEN_CSV;
  const creds = loadBitwardenCredentialsInMemory(csvPath);
  const jwt = buildAscJwt({
    keyId: creds.ascKeyId,
    issuerId: creds.ascIssuerId,
    privateKeyPem: creds.ascKeyPem,
  });

  const [certPem, wwdrDer, rootDer] = await Promise.all([
    fetchAppleCertificatePem(APPLE_CERT_ID, jwt),
    fetchBuffer(WWDR_G4_URL),
    fetchBuffer(APPLE_ROOT_URL),
  ]);

  const wwdrPem = normalizeCertToPem(wwdrDer);
  const rootPem = normalizeCertToPem(rootDer);

  const signerCert = new X509Certificate(certPem);
  const wwdrCert = new X509Certificate(wwdrPem);
  const rootCert = new X509Certificate(rootPem);

  if (!signerCert.checkIssued(wwdrCert) || !signerCert.verify(wwdrCert.publicKey)) {
    throw new Error(`Certificate ${APPLE_CERT_ID} is not issued/signed by Apple WWDR G4.`);
  }
  if (!wwdrCert.checkIssued(rootCert) || !wwdrCert.verify(rootCert.publicKey)) {
    throw new Error("Apple WWDR G4 is not issued/signed by Apple Root CA.");
  }

  const tmpDir = mkdtempSync(join(tmpdir(), "stampies-pkpass-sign-"));
  let pkpassBuffer;
  try {
    const certPath = join(tmpDir, "pass-cert.pem");
    const keyPath = join(tmpDir, "pass-key.pem");
    const wwdrPath = join(tmpDir, "wwdr.pem");
    const rootPath = join(tmpDir, "root.pem");

    writeFileSync(certPath, certPem, { mode: 0o600 });
    writeFileSync(keyPath, creds.passSigningKeyPem, { mode: 0o600 });
    writeFileSync(wwdrPath, wwdrPem, { mode: 0o600 });
    writeFileSync(rootPath, rootPem, { mode: 0o600 });

    const { createAppleSigner } = await import("../server/wallet/signing.mjs");
    const iconBytes = loadIconPngBuffer();

    const signPass = createAppleSigner({
      teamIdentifier: creds.teamId,
      certificatePath: certPath,
      privateKeyPath: keyPath,
      intermediatePath: wwdrPath,
      rootPath,
      assets: {
        "icon.png": iconBytes,
        "icon@2x.png": iconBytes,
      },
    });

    pkpassBuffer = signPass({
      passId: "stampies-selftest-pass-01",
      stamps: 3,
      redeemed: false,
      timeZone: "Australia/Sydney",
      program: {
        businessName: "Stampies Verification Cafe",
        reward: "Free flat white",
        target: 8,
        brandColor: "#2F2640",
        cover: "espresso",
        barcodeValue: "stampies-selftest-pass-01",
        latitude: -33.8688,
        longitude: 151.2093,
      },
    });
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  const result = await verifyPkpassBuffer(pkpassBuffer, {
    wwdrPem,
    rootPem,
    opensslBin,
  });

  console.log(`PASS: Apple .pkpass self-test succeeded (cert=${APPLE_CERT_ID}, bytes=${pkpassBuffer.length})`);
  for (const check of result.checks) {
    console.log(`  [OK] ${check.name}: ${check.detail}`);
  }
}

async function runExternalVerify(args, opensslBin) {
  let pkpassBuffer;
  if (/^https?:\/\//i.test(args.pkpass)) {
    pkpassBuffer = await fetchBuffer(args.pkpass);
  } else {
    pkpassBuffer = readFileSync(resolve(args.pkpass));
  }

  const wwdrRaw = args.wwdr ? readFileSync(resolve(args.wwdr)) : await fetchBuffer(WWDR_G4_URL);
  const rootRaw = args.root ? readFileSync(resolve(args.root)) : await fetchBuffer(APPLE_ROOT_URL);
  const wwdrPem = normalizeCertToPem(wwdrRaw);
  const rootPem = normalizeCertToPem(rootRaw);

  const result = await verifyPkpassBuffer(pkpassBuffer, {
    wwdrPem,
    rootPem,
    allowAnyPassType: args.allowAnyPassType,
    opensslBin,
  });

  console.log(`PASS: Verified .pkpass (${pkpassBuffer.length} bytes)`);
  for (const check of result.checks) {
    console.log(`  [OK] ${check.name}: ${check.detail}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.selfTest && !args.pkpass) {
    throw new Error("Specify either --self-test or --pkpass <path-or-url>.");
  }
  const opensslBin = locateOpenssl();
  if (args.selfTest) {
    await runSelfTest(opensslBin);
  } else {
    await runExternalVerify(args, opensslBin);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`FAIL: ${err?.message ?? "Verification failed."}`);
    process.exit(1);
  });
}
