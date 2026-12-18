/*
 * Pure-JS Local Offline QR Code SVG Generator (ISO/IEC 18004, Byte Mode, ECC Level L/M, Versions 1..12)
 * Zero external requests — renders crisp inline <svg> for URLs and vCards completely offline.
 */
(function (global) {
  "use strict";

  // GF(256) tables for Reed-Solomon (primitive polynomial 0x11d)
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const root = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], root);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecLen) {
    const gen = rsGeneratorPoly(ecLen);
    const rem = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      rem.copyWithin(0, 1);
      rem[ecLen - 1] = 0;
      for (let j = 0; j < ecLen; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
    return rem;
  }

  // ECC Level L specs for versions 1..14: [totalDataCodewords, ecCodewordsPerBlock, numBlocksGroup1, dataPerBlock1, numBlocksGroup2, dataPerBlock2]
  const V_SPECS_L = [
    null,
    [19, 7, 1, 19, 0, 0],
    [34, 10, 1, 34, 0, 0],
    [55, 15, 1, 55, 0, 0],
    [80, 20, 1, 80, 0, 0],
    [108, 26, 1, 108, 0, 0],
    [136, 18, 2, 68, 0, 0],
    [156, 20, 2, 78, 0, 0],
    [194, 24, 2, 97, 0, 0],
    [232, 30, 2, 116, 0, 0],
    [274, 18, 2, 68, 2, 69],
    [324, 20, 4, 81, 0, 0],
    [370, 24, 2, 92, 2, 93],
    [428, 26, 4, 107, 0, 0],
    [461, 30, 3, 115, 1, 116],
  ];

  const ALIGN_POS = [
    [],
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50],
    [6, 30, 54],
    [6, 32, 58],
    [6, 34, 62],
    [6, 26, 46, 66],
  ];

  function encodeMatrix(text) {
    const bytes = new TextEncoder().encode(text);
    let ver = 1;
    while (ver < V_SPECS_L.length) {
      const cap = V_SPECS_L[ver][0];
      const headerBits = 4 + (ver <= 9 ? 8 : 16);
      if (Math.ceil((headerBits + bytes.length * 8) / 8) <= cap) break;
      ver++;
    }
    if (ver >= V_SPECS_L.length) throw new Error("QR payload too long");

    const [totalData, ecLen, g1Blocks, g1Data, g2Blocks, g2Data] = V_SPECS_L[ver];
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };

    pushBits(0b0100, 4); // Byte mode
    pushBits(bytes.length, ver <= 9 ? 8 : 16);
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

    const maxBits = totalData * 8;
    pushBits(0, Math.min(4, maxBits - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);

    const codewords = new Uint8Array(totalData);
    for (let i = 0; i < bits.length / 8; i++) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
      codewords[i] = b;
    }
    const pads = [0xec, 0x11];
    for (let i = bits.length / 8, p = 0; i < totalData; i++, p ^= 1) {
      codewords[i] = pads[p];
    }

    // Split into blocks & compute RS ECC
    const dataBlocks = [];
    const ecBlocks = [];
    let ptr = 0;
    for (let b = 0; b < g1Blocks; b++) {
      const blk = codewords.slice(ptr, ptr + g1Data);
      ptr += g1Data;
      dataBlocks.push(blk);
      ecBlocks.push(rsRemainder(blk, ecLen));
    }
    for (let b = 0; b < g2Blocks; b++) {
      const blk = codewords.slice(ptr, ptr + g2Data);
      ptr += g2Data;
      dataBlocks.push(blk);
      ecBlocks.push(rsRemainder(blk, ecLen));
    }

    const interleaved = [];
    const maxDataLen = Math.max(g1Data, g2Data);
    for (let i = 0; i < maxDataLen; i++) {
      for (let b = 0; b < dataBlocks.length; b++) {
        if (i < dataBlocks[b].length) interleaved.push(dataBlocks[b][i]);
      }
    }
    for (let i = 0; i < ecLen; i++) {
      for (let b = 0; b < ecBlocks.length; b++) {
        interleaved.push(ecBlocks[b][i]);
      }
    }

    const size = ver * 4 + 17;
    const mod = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    function setFunc(r, c, dark) {
      if (r < 0 || r >= size || c < 0 || c >= size) return;
      mod[r][c] = dark ? 1 : 0;
      isFunc[r][c] = 1;
    }

    function drawFinder(r, c) {
      for (let dy = -1; dy <= 7; dy++) {
        for (let dx = -1; dx <= 7; dx++) {
          const d = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
          setFunc(r + dy, c + dx, d !== 2 && d !== 4);
        }
      }
    }

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    for (let i = 8; i < size - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    const aligns = ALIGN_POS[ver];
    for (let i = 0; i < aligns.length; i++) {
      for (let j = 0; j < aligns.length; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === aligns.length - 1) || (i === aligns.length - 1 && j === 0)) {
          continue;
        }
        const cr = aligns[i], cc = aligns[j];
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            setFunc(cr + dy, cc + dx, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
          }
        }
      }
    }

    // Reserve format info & dark module
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        setFunc(8, i, false);
        setFunc(i, 8, false);
      }
      if (i < 8) {
        setFunc(8, size - 1 - i, false);
        setFunc(size - 1 - i, 8, false);
      }
    }
    setFunc(size - 8, 8, true);

    if (ver >= 7) {
      let rem = ver;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      const vBits = (ver << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const bit = ((vBits >>> i) & 1) !== 0;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFunc(b, a, bit);
        setFunc(a, b, bit);
      }
    }

    // Place data bits zig-zag
    let bitIdx = 0;
    const totalStreamBits = interleaved.length * 8;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          const upward = ((right + 1) & 2) === 0;
          const r = upward ? size - 1 - vert : vert;
          if (!isFunc[r][c] && bitIdx < totalStreamBits) {
            const b = (interleaved[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
            mod[r][c] = b;
            bitIdx++;
          }
        }
      }
    }

    // Apply Mask 0: (r + c) % 2 === 0
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc[r][c] && (r + c) % 2 === 0) mod[r][c] ^= 1;
      }
    }

    // Format bits for ECC Level L (01) + Mask 0 (000)
    const fmtData = (0b01 << 3) | 0;
    let rem = fmtData;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const fmtBits = ((fmtData << 10) | rem) ^ 0x5412;

    for (let i = 0; i <= 5; i++) setFunc(8, i, ((fmtBits >>> (14 - i)) & 1) !== 0);
    setFunc(8, 7, ((fmtBits >>> 8) & 1) !== 0);
    setFunc(8, 8, ((fmtBits >>> 7) & 1) !== 0);
    setFunc(7, 8, ((fmtBits >>> 6) & 1) !== 0);
    for (let i = 9; i < 15; i++) setFunc(14 - i, 8, ((fmtBits >>> (14 - i)) & 1) !== 0);

    for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, ((fmtBits >>> i) & 1) !== 0);
    for (let i = 8; i < 15; i++) setFunc(size - 15 + i, 8, ((fmtBits >>> i) & 1) !== 0);

    return mod;
  }

  function renderSVG(text, pixelSize) {
    const px = pixelSize || 168;
    const matrix = encodeMatrix(text);
    const n = matrix.length;
    const margin = 2;
    const view = n + margin * 2;
    let path = "";
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (matrix[r][c]) {
          path += `M${c + margin},${r + margin}h1v1h-1z`;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${view} ${view}" shape-rendering="crispEdges" role="img" aria-label="QR"><rect width="${view}" height="${view}" fill="#ffffff"/><path d="${path}" fill="#000000"/></svg>`;
  }

  global.GalleryQR = { renderSVG };
})(window);
