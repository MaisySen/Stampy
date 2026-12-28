// PassKit WCAG auto-contrast, pure-Node PNG asset generator (@1x/@2x/@3x),
// and PassKit payload enrichment (10-location cap, back links, changeMessage).
// Zero native dependencies: uses node:zlib deflateSync for valid PNG output.
import { deflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DARK_INK_HEX = '#17171E';
const LIGHT_INK_HEX = '#FFFFFF';
const APPLE_MAX_LOCATIONS = 10;

export const STAMP_ICONS = Object.freeze([
  'coffee', 'star', 'heart', 'croissant', 'scissors',
  'dumbbell', 'burger', 'cocktail', 'paw', 'sparkle',
]);

// Precomputed IEEE 802.3 CRC-32 table for PNG chunks.
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBytes, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crcBuf]);
}

export function parseHexColor(hex) {
  const cleaned = typeof hex === 'string' ? hex.trim() : '';
  if (!/^#[0-9A-Fa-f]{6}$/.test(cleaned)) {
    throw new Error('Color must be a 6-digit hex string like #1F2937.');
  }
  return {
    r: Number.parseInt(cleaned.slice(1, 3), 16),
    g: Number.parseInt(cleaned.slice(3, 5), 16),
    b: Number.parseInt(cleaned.slice(5, 7), 16),
  };
}

export function toRgbString({ r, g, b }) {
  return `rgb(${r}, ${g}, ${b})`;
}

function linearChannel(channel255) {
  const s = channel255 / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(rgb) {
  return (
    0.2126 * linearChannel(rgb.r) +
    0.7152 * linearChannel(rgb.g) +
    0.0722 * linearChannel(rgb.b)
  );
}

export function contrastRatio(hexA, hexB) {
  const lumA = relativeLuminance(parseHexColor(hexA));
  const lumB = relativeLuminance(parseHexColor(hexB));
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

// Auto-compute accessible foregroundColor and labelColor per WCAG 2.1:
// #17171E on light backgrounds, #FFFFFF on dark backgrounds.
export function accessiblePassColors(backgroundHex) {
  const bg = parseHexColor(backgroundHex);
  const darkContrast = contrastRatio(backgroundHex, DARK_INK_HEX);
  const lightContrast = contrastRatio(backgroundHex, LIGHT_INK_HEX);
  const useDarkInk = darkContrast >= lightContrast;
  const fgHex = useDarkInk ? DARK_INK_HEX : LIGHT_INK_HEX;
  const fg = parseHexColor(fgHex);
  return Object.freeze({
    backgroundHex: backgroundHex.trim(),
    backgroundRgb: toRgbString(bg),
    foregroundHex: fgHex,
    foregroundRgb: toRgbString(fg),
    labelHex: fgHex,
    labelRgb: toRgbString(fg),
    contrast: Math.max(darkContrast, lightContrast),
  });
}

// Pure-Node RGBA PNG encoder (color type 6 = RGBA, bit depth 8, filter 0).
export function encodeRgbaPng({ width, height, rgba }) {
  if (!Number.isInteger(width) || width < 1 || width > 2048 ||
      !Number.isInteger(height) || height < 1 || height > 2048) {
    throw new Error('Invalid PNG dimensions.');
  }
  const expectedLength = width * height * 4;
  if (!(rgba instanceof Uint8Array) || rgba.length !== expectedLength) {
    throw new Error('RGBA buffer length does not match dimensions.');
  }
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function stampGlyphInside(nx, ny, icon) {
  // Normalized coordinates nx, ny in [-1, 1] inside a stamp circle.
  switch (icon) {
    case 'star': {
      const a = Math.atan2(ny, nx);
      const r = Math.hypot(nx, ny);
      const starR = 0.42 + 0.24 * Math.cos(5 * (a + Math.PI / 2));
      return r <= starR;
    }
    case 'heart': {
      const x = nx * 1.35;
      const y = -ny * 1.35 + 0.15;
      const eq = (x * x + y * y - 0.55) ** 3 - x * x * y * y * y;
      return eq <= 0;
    }
    case 'sparkle': {
      return Math.pow(Math.abs(nx), 0.65) + Math.pow(Math.abs(ny), 0.65) <= 0.68;
    }
    case 'burger': {
      return Math.abs(nx) <= 0.52 && (
        (ny >= -0.45 && ny <= -0.14) ||
        (ny >= -0.06 && ny <= 0.1) ||
        (ny >= 0.18 && ny <= 0.42)
      );
    }
    case 'dumbbell': {
      return (Math.abs(ny) <= 0.12 && Math.abs(nx) <= 0.55) ||
        (Math.abs(nx) >= 0.34 && Math.abs(nx) <= 0.58 && Math.abs(ny) <= 0.36);
    }
    case 'cocktail': {
      return (ny >= -0.45 && ny <= 0.05 && Math.abs(nx) <= (0.05 - ny) * 1.1) ||
        (Math.abs(nx) <= 0.08 && ny >= 0.05 && ny <= 0.44) ||
        (ny >= 0.38 && ny <= 0.48 && Math.abs(nx) <= 0.3);
    }
    case 'paw': {
      const pad = Math.hypot(nx, ny - 0.16) <= 0.24;
      const t1 = Math.hypot(nx + 0.28, ny + 0.14) <= 0.11;
      const t2 = Math.hypot(nx + 0.1, ny + 0.28) <= 0.11;
      const t3 = Math.hypot(nx - 0.1, ny + 0.28) <= 0.11;
      const t4 = Math.hypot(nx - 0.28, ny + 0.14) <= 0.11;
      return pad || t1 || t2 || t3 || t4;
    }
    case 'scissors': {
      return (Math.abs(nx - ny) <= 0.1 && Math.abs(nx) <= 0.44) ||
        (Math.abs(nx + ny) <= 0.1 && Math.abs(nx) <= 0.44);
    }
    case 'croissant': {
      const d = Math.hypot(nx, ny + 0.08);
      return d <= 0.52 && Math.hypot(nx, ny - 0.28) >= 0.34;
    }
    case 'coffee':
    default: {
      // Cup body + handle
      const cup = nx >= -0.34 && nx <= 0.26 && ny >= -0.22 && ny <= 0.36;
      const handleDist = Math.hypot(nx - 0.28, ny - 0.04);
      const handle = nx >= 0.22 && handleDist <= 0.2 && handleDist >= 0.1;
      return cup || handle;
    }
  }
}

function renderCardAsset({ width, height, bg, accent, variant, stamps = null, target = null, stampIcon = 'coffee', rewardsAvailable = 0 }) {
  const rgba = new Uint8Array(width * height * 4);
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width, height) * 0.28;
  const rewardAccent = { r: 194, g: 65, b: 36 }; // Vermilion #C24124 reward highlight

  // Precompute dynamic stamp circle positions for strip images.
  const stripCircles = [];
  if (variant === 'strip') {
    const total = Number.isInteger(target) && target >= 1 ? Math.min(12, Math.max(1, target)) : 8;
    const filled = Number.isInteger(stamps) && stamps >= 0 ? Math.min(total, stamps) : 0;
    const rows = total > 6 ? 2 : 1;
    const cols = Math.ceil(total / rows);
    const padX = width * 0.1;
    const padY = rows === 2 ? height * 0.14 : height * 0.2;
    const usableW = width - padX * 2;
    const usableH = height - padY * 2;
    const cellW = usableW / cols;
    const cellH = usableH / rows;
    const dotR = Math.max(5, Math.min(cellW * 0.34, cellH * 0.38));
    for (let i = 0; i < total; i++) {
      const r = Math.floor(i / cols);
      const c = i % cols;
      const rowItems = r === rows - 1 ? total - r * cols : cols;
      const rowOffset = ((cols - rowItems) * cellW) / 2;
      stripCircles.push({
        x: padX + rowOffset + cellW * (c + 0.5),
        y: padY + cellH * (r + 0.5),
        r: dotR,
        filled: i < filled,
        isReward: (i === total - 1 && filled >= total) || (rewardsAvailable > 0 && i === total - 1),
      });
    }
  }

  for (let y = 0; y < height; y++) {
    const t = height > 1 ? y / (height - 1) : 0;
    const shade = 1 - t * 0.12;
    for (let x = 0; x < width; x++) {
      let r = Math.round(bg.r * shade);
      let g = Math.round(bg.g * shade);
      let b = Math.round(bg.b * shade);
      const a = 255;

      if (variant === 'icon') {
        const dx = x - cx;
        const dy = y - cy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist <= radius && dist >= radius * 0.58) {
          r = accent.r;
          g = accent.g;
          b = accent.b;
        }
      } else if (variant === 'strip') {
        for (let i = 0; i < stripCircles.length; i++) {
          const c = stripCircles[i];
          const dx = x - c.x;
          const dy = y - c.y;
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist <= c.r) {
            if (c.filled) {
              const fillColor = c.isReward ? rewardAccent : accent;
              const nx = dx / c.r;
              const ny = dy / c.r;
              if (stampGlyphInside(nx, ny, stampIcon)) {
                r = Math.round(bg.r * 0.88);
                g = Math.round(bg.g * 0.88);
                b = Math.round(bg.b * 0.88);
              } else {
                r = fillColor.r;
                g = fillColor.g;
                b = fillColor.b;
              }
            } else if (dist >= c.r * 0.78) {
              r = Math.round(r * 0.55 + accent.r * 0.45);
              g = Math.round(g * 0.55 + accent.g * 0.45);
              b = Math.round(b * 0.55 + accent.b * 0.45);
            }
            break;
          }
        }
      }

      const idx = (y * width + x) * 4;
      rgba[idx] = Math.max(0, Math.min(255, r));
      rgba[idx + 1] = Math.max(0, Math.min(255, g));
      rgba[idx + 2] = Math.max(0, Math.min(255, b));
      rgba[idx + 3] = a;
    }
  }
  return encodeRgbaPng({ width, height, rgba });
}

// Generates valid @1x/@2x/@3x PNG icon, logo, and dynamic stamp strip assets in pure Node.
export function generateDefaultPassAssets({
  brandColor = '#1F2937',
  stamps = null,
  target = null,
  stampIcon = 'coffee',
  rewardsAvailable = 0,
  customLogoPng = null,
} = {}) {
  const colors = accessiblePassColors(brandColor);
  const bg = parseHexColor(colors.backgroundHex);
  const accent = parseHexColor(colors.foregroundHex);
  const hasCustomLogo = Buffer.isBuffer(customLogoPng) && customLogoPng.length >= 32 &&
    PNG_SIGNATURE.equals(customLogoPng.subarray(0, 8));

  return {
    'icon.png': renderCardAsset({ width: 29, height: 29, bg, accent, variant: 'icon' }),
    'icon@2x.png': renderCardAsset({ width: 58, height: 58, bg, accent, variant: 'icon' }),
    'icon@3x.png': renderCardAsset({ width: 87, height: 87, bg, accent, variant: 'icon' }),
    'logo.png': hasCustomLogo ? customLogoPng : renderCardAsset({ width: 160, height: 50, bg, accent, variant: 'logo' }),
    'logo@2x.png': hasCustomLogo ? customLogoPng : renderCardAsset({ width: 320, height: 100, bg, accent, variant: 'logo' }),
    'logo@3x.png': hasCustomLogo ? customLogoPng : renderCardAsset({ width: 480, height: 150, bg, accent, variant: 'logo' }),
    'strip.png': renderCardAsset({ width: 375, height: 123, bg, accent, variant: 'strip', stamps, target, stampIcon, rewardsAvailable }),
    'strip@2x.png': renderCardAsset({ width: 750, height: 246, bg, accent, variant: 'strip', stamps, target, stampIcon, rewardsAvailable }),
    'strip@3x.png': renderCardAsset({ width: 1125, height: 369, bg, accent, variant: 'strip', stamps, target, stampIcon, rewardsAvailable }),
  };
}

function isSafeHttpsUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const u = new URL(value.trim());
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

// Applies WCAG auto-contrast, Apple's 10-location cap, back-of-pass links,
// and changeMessage (%@) on high-value updates to an Apple pass payload.
export function enrichApplePassPayload(payload, trustedRecord = {}) {
  const brandColor = trustedRecord.program?.brandColor ?? '#1F2937';
  const colors = accessiblePassColors(brandColor);
  payload.backgroundColor = colors.backgroundRgb;
  payload.foregroundColor = colors.foregroundRgb;
  payload.labelColor = colors.labelRgb;

  // Enforce Apple PassKit 10-location maximum cap.
  if (Array.isArray(trustedRecord.locations) && trustedRecord.locations.length > 0) {
    const validLocations = trustedRecord.locations
      .filter((loc) =>
        loc &&
        Number.isFinite(loc.latitude) && loc.latitude >= -90 && loc.latitude <= 90 &&
        Number.isFinite(loc.longitude) && loc.longitude >= -180 && loc.longitude <= 180)
      .slice(0, APPLE_MAX_LOCATIONS)
      .map((loc) => ({
        latitude: loc.latitude,
        longitude: loc.longitude,
        relevantText: typeof loc.relevantText === 'string' && loc.relevantText.trim()
          ? loc.relevantText.trim().slice(0, 160)
          : `You are near ${trustedRecord.program?.businessName ?? 'this store'}.`,
      }));
    if (validLocations.length > 0) {
      payload.locations = validLocations;
    }
  } else if (Array.isArray(payload.locations) && payload.locations.length > APPLE_MAX_LOCATIONS) {
    payload.locations = payload.locations.slice(0, APPLE_MAX_LOCATIONS);
  }

  // Attach changeMessage (%@) on primary stamps field for lock-screen update alerts.
  const stampsField = payload.storeCard?.primaryFields?.find((f) => f.key === 'stamps');
  if (stampsField) {
    const customMsg = typeof trustedRecord.changeMessage === 'string' &&
      trustedRecord.changeMessage.includes('%@')
      ? trustedRecord.changeMessage.trim().slice(0, 160)
      : 'Stamps updated: %@';
    stampsField.changeMessage = customMsg;
  }

  // Back-of-pass links (menu, feedback, custom, 1-tap preferences/unsubscribe).
  const links = trustedRecord.backLinks ?? {};
  const backFields = payload.storeCard?.backFields;
  if (Array.isArray(backFields)) {
    if (isSafeHttpsUrl(links.menuUrl)) {
      backFields.push({ key: 'menu', label: 'MENU', value: links.menuUrl.trim() });
    }
    if (isSafeHttpsUrl(links.feedbackUrl)) {
      backFields.push({ key: 'feedback', label: 'FEEDBACK', value: links.feedbackUrl.trim() });
    }
    if (isSafeHttpsUrl(links.customLinkUrl)) {
      const label = typeof links.customLinkLabel === 'string' && links.customLinkLabel.trim()
        ? links.customLinkLabel.trim().toUpperCase().slice(0, 40)
        : 'LINK';
      backFields.push({ key: 'customLink', label, value: links.customLinkUrl.trim() });
    }
    if (typeof links.wifiSsid === 'string' && links.wifiSsid.trim()) {
      const wifiVal = typeof links.wifiPassword === 'string' && links.wifiPassword.trim()
        ? `${links.wifiSsid.trim()} (Password: ${links.wifiPassword.trim()})`
        : links.wifiSsid.trim();
      backFields.push({ key: 'wifi', label: 'GUEST WI-FI', value: wifiVal });
    }
    if (isSafeHttpsUrl(links.preferencesUrl)) {
      backFields.push({
        key: 'preferences',
        label: 'PREFERENCES & UNSUBSCRIBE',
        value: links.preferencesUrl.trim(),
      });
    }
    if (isSafeHttpsUrl(links.referralUrl)) {
      backFields.push({
        key: 'referral',
        label: 'INVITE A FRIEND',
        value: links.referralUrl.trim(),
      });
    }
    if (typeof trustedRecord.memberCode === 'string' && trustedRecord.memberCode.trim()) {
      backFields.push({
        key: 'memberCode',
        label: 'MEMBER CODE',
        value: `#${trustedRecord.memberCode.trim()}`,
      });
    }
    if (typeof trustedRecord.lastMessage === 'string' && trustedRecord.lastMessage.trim()) {
      backFields.push({
        key: 'latestMessage',
        label: 'LATEST UPDATE',
        value: trustedRecord.lastMessage.trim().slice(0, 200),
        changeMessage: '%@',
      });
    }
  }

  // Banked rewards header badge when customer has >0 rewards ready.
  if (Number.isInteger(trustedRecord.rewardsAvailable) && trustedRecord.rewardsAvailable > 0 && payload.storeCard) {
    payload.storeCard.headerFields = [
      {
        key: 'rewards',
        label: 'REWARDS READY',
        value: String(trustedRecord.rewardsAvailable),
        changeMessage: 'Rewards ready: %@',
      },
    ];
  }

  return payload;
}
