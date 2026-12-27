/* Pure JS ISO/IEC 18004 QR Code Encoder (Byte Mode, ECC Level M, Versions 1-10)
 * Zero external dependencies. Renders crisp vector SVG with quiet zone.
 */
(function (root) {
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGalois() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) {
      GF_EXP[i] = GF_EXP[i - 255];
    }
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecLen) {
    const gen = rsGenerator(ecLen);
    const rem = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      rem.copyWithin(0, 1);
      rem[ecLen - 1] = 0;
      if (factor !== 0) {
        for (let j = 0; j < ecLen; j++) {
          rem[j] ^= gfMul(gen[j + 1], factor);
        }
      }
    }
    return rem;
  }

  // Level M version table (Versions 1 to 10)
  const VERSIONS = [
    null,
    { ver: 1, size: 21, totalData: 16, ecPerBlock: 10, groups: [[1, 16]], align: [] },
    { ver: 2, size: 25, totalData: 28, ecPerBlock: 16, groups: [[1, 28]], align: [6, 18] },
    { ver: 3, size: 29, totalData: 44, ecPerBlock: 26, groups: [[1, 44]], align: [6, 22] },
    { ver: 4, size: 33, totalData: 64, ecPerBlock: 18, groups: [[2, 32]], align: [6, 26] },
    { ver: 5, size: 37, totalData: 86, ecPerBlock: 24, groups: [[2, 43]], align: [6, 30] },
    { ver: 6, size: 41, totalData: 108, ecPerBlock: 16, groups: [[4, 27]], align: [6, 34] },
    { ver: 7, size: 45, totalData: 124, ecPerBlock: 18, groups: [[4, 31]], align: [6, 22, 38] },
    { ver: 8, size: 49, totalData: 154, ecPerBlock: 22, groups: [[2, 38], [2, 39]], align: [6, 24, 42] },
    { ver: 9, size: 53, totalData: 182, ecPerBlock: 22, groups: [[3, 36], [2, 37]], align: [6, 26, 46] },
    { ver: 10, size: 57, totalData: 216, ecPerBlock: 26, groups: [[4, 43], [1, 44]], align: [6, 28, 50] },
  ];

  // Format info for ECC Level M (00) and masks 0..7
  const FORMAT_M = [0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0];
  const VERSION_INFO = { 7: 0x07c94, 8: 0x085bc, 9: 0x09a99, 10: 0x0a4d3 };

  function toUtf8Bytes(text) {
    if (typeof TextEncoder !== "undefined") {
      return Array.from(new TextEncoder().encode(String(text)));
    }
    const bytes = [];
    const str = String(text);
    for (let i = 0; i < str.length; i++) {
      bytes.push(str.charCodeAt(i) & 0xff);
    }
    return bytes;
  }

  function selectVersion(byteLen) {
    for (let v = 1; v < VERSIONS.length; v++) {
      const countBits = v <= 9 ? 8 : 16;
      const neededBits = 4 + countBits + byteLen * 8;
      if (Math.ceil(neededBits / 8) <= VERSIONS[v].totalData) {
        return VERSIONS[v];
      }
    }
    throw new Error("QR payload exceeds version 10 capacity");
  }

  function buildCodewords(bytes, spec) {
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) {
        bits.push((val >> i) & 1);
      }
    };
    // Byte mode indicator (0100)
    pushBits(0b0100, 4);
    pushBits(bytes.length, spec.ver <= 9 ? 8 : 16);
    for (const b of bytes) pushBits(b, 8);

    const maxBits = spec.totalData * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    pushBits(0, termLen);
    while (bits.length % 8 !== 0) bits.push(0);

    const data = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
      data.push(byte);
    }

    let padIdx = 0;
    const pads = [0xec, 0x11];
    while (data.length < spec.totalData) {
      data.push(pads[padIdx % 2]);
      padIdx++;
    }

    const blocks = [];
    let offset = 0;
    for (const [count, dataLen] of spec.groups) {
      for (let i = 0; i < count; i++) {
        const slice = data.slice(offset, offset + dataLen);
        offset += dataLen;
        blocks.push({ data: slice, ec: rsRemainder(slice, spec.ecPerBlock) });
      }
    }

    const interleaved = [];
    const maxDataLen = Math.max(...blocks.map((b) => b.data.length));
    for (let i = 0; i < maxDataLen; i++) {
      for (const b of blocks) {
        if (i < b.data.length) interleaved.push(b.data[i]);
      }
    }
    for (let i = 0; i < spec.ecPerBlock; i++) {
      for (const b of blocks) {
        interleaved.push(b.ec[i]);
      }
    }
    return interleaved;
  }

  function makeMatrix(size) {
    return Array.from({ length: size }, () => new Int8Array(size));
  }

  function placeFinder(mat, fn, r0, c0) {
    const size = mat.length;
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        const inFinder = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        mat[r][c] = inFinder && (onBorder || inCenter) ? 1 : 0;
        fn[r][c] = 1;
      }
    }
  }

  function placeAlignment(mat, fn, r0, c0) {
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        const dist = Math.max(Math.abs(dr), Math.abs(dc));
        mat[r][c] = dist === 2 || dist === 0 ? 1 : 0;
        fn[r][c] = 1;
      }
    }
  }

  function placeFormat(mat, fn, maskId) {
    const size = mat.length;
    const bits = FORMAT_M[maskId];
    const getBit = (i) => (bits >> i) & 1;

    for (let i = 0; i <= 5; i++) {
      mat[8][i] = getBit(14 - i);
      fn[8][i] = 1;
    }
    mat[8][7] = getBit(8); fn[8][7] = 1;
    mat[8][8] = getBit(7); fn[8][8] = 1;
    mat[7][8] = getBit(6); fn[7][8] = 1;
    for (let i = 0; i <= 5; i++) {
      mat[5 - i][8] = getBit(5 - i);
      fn[5 - i][8] = 1;
    }

    for (let i = 0; i <= 6; i++) {
      mat[size - 1 - i][8] = getBit(14 - i);
      fn[size - 1 - i][8] = 1;
    }
    for (let i = 0; i <= 7; i++) {
      mat[8][size - 8 + i] = getBit(7 - i);
      fn[8][size - 8 + i] = 1;
    }
  }

  function placeVersion(mat, fn, ver) {
    const bits = VERSION_INFO[ver];
    if (!bits) return;
    const size = mat.length;
    for (let i = 0; i < 18; i++) {
      const bit = (bits >> i) & 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      mat[a][b] = bit; fn[a][b] = 1;
      mat[b][a] = bit; fn[b][a] = 1;
    }
  }

  function maskBit(maskId, r, c) {
    switch (maskId) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return false;
    }
  }

  function penaltyScore(mat) {
    const n = mat.length;
    let score = 0;
    for (let r = 0; r < n; r++) {
      let run = 1;
      for (let c = 1; c < n; c++) {
        if (mat[r][c] === mat[r][c - 1]) {
          run++;
        } else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (let c = 0; c < n; c++) {
      let run = 1;
      for (let r = 1; r < n; r++) {
        if (mat[r][c] === mat[r - 1][c]) {
          run++;
        } else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (let r = 0; r < n - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const v = mat[r][c];
        if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) {
          score += 3;
        }
      }
    }
    return score;
  }

  function encodeMatrix(text) {
    const bytes = toUtf8Bytes(text || "stampies");
    const spec = selectVersion(bytes.length);
    const codewords = buildCodewords(bytes, spec);
    const size = spec.size;

    const base = makeMatrix(size);
    const fn = makeMatrix(size);

    placeFinder(base, fn, 0, 0);
    placeFinder(base, fn, 0, size - 7);
    placeFinder(base, fn, size - 7, 0);

    for (let i = 8; i < size - 8; i++) {
      if (!fn[6][i]) { base[6][i] = i % 2 === 0 ? 1 : 0; fn[6][i] = 1; }
      if (!fn[i][6]) { base[i][6] = i % 2 === 0 ? 1 : 0; fn[i][6] = 1; }
    }

    for (const r of spec.align) {
      for (const c of spec.align) {
        if (!fn[r][c]) placeAlignment(base, fn, r, c);
      }
    }

    // Dark module
    base[4 * spec.ver + 9][8] = 1;
    fn[4 * spec.ver + 9][8] = 1;

    // Reserve format & version areas
    placeFormat(base, fn, 0);
    placeVersion(base, fn, spec.ver);

    // Place data bits zigzag
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = right - dx;
          if (fn[r][c]) continue;
          let bit = 0;
          if (bitIdx < totalBits) {
            bit = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
            bitIdx++;
          }
          base[r][c] = bit;
        }
      }
      upward = !upward;
    }

    let bestMask = 0;
    let bestScore = Infinity;
    let bestMat = null;

    for (let m = 0; m < 8; m++) {
      const candidate = base.map((row) => Int8Array.from(row));
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (!fn[r][c] && maskBit(m, r, c)) {
            candidate[r][c] ^= 1;
          }
        }
      }
      placeFormat(candidate, fn, m);
      const sc = penaltyScore(candidate);
      if (sc < bestScore) {
        bestScore = sc;
        bestMask = m;
        bestMat = candidate;
      }
    }

    return { matrix: bestMat, size, version: spec.ver, mask: bestMask };
  }

  function renderSvg(text, options) {
    const opts = options || {};
    const quiet = typeof opts.quietZone === "number" ? opts.quietZone : 4;
    const fg = opts.fg || "#17171E";
    const bg = opts.bg || "#FFFFFF";
    const label = String(opts.label || "QR code").replace(/"/g, "&quot;");
    const { matrix, size } = encodeMatrix(text);
    const total = size + quiet * 2;
    const parts = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (matrix[r][c] === 1) {
          parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="${label}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${bg}"/><path d="${parts.join("")}" fill="${fg}"/></svg>`;
  }

  function mountSvg(container, text, options) {
    if (!container) return;
    container.innerHTML = renderSvg(text, options);
  }

  root.StampiesQR = { encodeMatrix, renderSvg, mountSvg };
})(typeof window !== "undefined" ? window : globalThis);
