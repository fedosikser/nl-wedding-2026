/*
 * Pure-JS Zero-Dependency Streaming ZIP (STORE / method 0) Builder
 * Ideal for JPEG archives: 0% CPU recompression overhead, UTF-8 filename support,
 * concurrent fetching with progress & cancellation. 0 external requests.
 */
(function (global) {
  "use strict";

  const CRC_TABLE = (function () {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function dosDateTime(date) {
    const d = date || new Date();
    const year = Math.max(1980, d.getFullYear());
    const dosTime =
      ((d.getHours() & 0x1f) << 11) |
      ((d.getMinutes() & 0x3f) << 5) |
      ((d.getSeconds() >> 1) & 0x1f);
    const dosDate =
      (((year - 1980) & 0x7f) << 9) |
      (((d.getMonth() + 1) & 0x0f) << 5) |
      (d.getDate() & 0x1f);
    return { dosTime, dosDate };
  }

  /**
   * Build and download a ZIP archive from an array of { url, filename } items.
   * @param {Array<{url: string, filename: string}>} items
   * @param {string} zipName
   * @param {Object} opts - { concurrency, signal, onProgress({done, total, bytes}) }
   */
  async function downloadAsZip(items, zipName, opts) {
    const options = opts || {};
    const concurrency = options.concurrency || 6;
    const signal = options.signal || null;
    const onProgress = options.onProgress || function () {};

    const encoder = new TextEncoder();
    const total = items.length;
    const results = new Array(total);
    let nextIdx = 0;
    let done = 0;
    let totalBytes = 0;

    // Deduplicate filenames safely
    const usedNames = new Set();
    const safeNames = items.map((item, idx) => {
      let base = (item.filename || `photo-${idx + 1}.jpg`).replace(/[\\/:*?"<>|]/g, "_");
      if (!usedNames.has(base)) {
        usedNames.add(base);
        return base;
      }
      const dot = base.lastIndexOf(".");
      const stem = dot > 0 ? base.slice(0, dot) : base;
      const ext = dot > 0 ? base.slice(dot) : ".jpg";
      let n = 2;
      while (usedNames.has(`${stem}-${n}${ext}`)) n++;
      const candidate = `${stem}-${n}${ext}`;
      usedNames.add(candidate);
      return candidate;
    });

    async function worker() {
      while (true) {
        if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
        const i = nextIdx++;
        if (i >= total) break;
        const resp = await fetch(items[i].url, { signal });
        if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${items[i].url}`);
        const buf = await resp.arrayBuffer();
        const data = new Uint8Array(buf);
        results[i] = {
          nameBytes: encoder.encode(safeNames[i]),
          data,
          crc: crc32(data),
        };
        done++;
        totalBytes += data.byteLength;
        onProgress({ done, total, bytes: totalBytes });
      }
    }

    const workers = [];
    for (let w = 0; w < Math.min(concurrency, total); w++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");

    // Assemble ZIP chunks (Blob parts avoid allocating one giant contiguous ArrayBuffer!)
    const parts = [];
    const centralParts = [];
    let offset = 0;
    const { dosTime, dosDate } = dosDateTime(new Date());

    for (let i = 0; i < total; i++) {
      const entry = results[i];
      const nameLen = entry.nameBytes.length;
      const size = entry.data.byteLength;

      // Local file header (30 bytes + name)
      const lfh = new ArrayBuffer(30 + nameLen);
      const lv = new DataView(lfh);
      lv.setUint32(0, 0x04034b50, true); // signature
      lv.setUint16(4, 20, true);         // version needed (2.0)
      lv.setUint16(6, 0x0800, true);     // UTF-8 filename flag
      lv.setUint16(8, 0, true);          // method 0 = STORE
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, entry.crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameLen, true);
      lv.setUint16(28, 0, true);
      new Uint8Array(lfh, 30).set(entry.nameBytes);

      parts.push(lfh, entry.data);

      // Central directory header (46 bytes + name)
      const cdh = new ArrayBuffer(46 + nameLen);
      const cv = new DataView(cdh);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);         // version made by
      cv.setUint16(6, 20, true);         // version needed
      cv.setUint16(8, 0x0800, true);     // UTF-8 flag
      cv.setUint16(10, 0, true);         // STORE
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, entry.crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameLen, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      new Uint8Array(cdh, 46).set(entry.nameBytes);

      centralParts.push(cdh);
      offset += 30 + nameLen + size;
      // Release reference early to keep peak memory minimal
      results[i] = null;
    }

    let cdSize = 0;
    for (let i = 0; i < centralParts.length; i++) {
      cdSize += centralParts[i].byteLength;
      parts.push(centralParts[i]);
    }

    // End of Central Directory (22 bytes)
    const eocd = new ArrayBuffer(22);
    const ev = new DataView(eocd);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, total, true);
    ev.setUint16(10, total, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);
    parts.push(eocd);

    const blob = new Blob(parts, { type: "application/zip" });
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = zipName || "photos.zip";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
  }

  global.GalleryZip = { downloadAsZip };
})(window);
