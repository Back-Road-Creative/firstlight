/**
 * Minimal read-only SQLite reader in plain JavaScript.
 * Works in Google Apps Script (V8) and Node. No WebAssembly, no dependencies.
 *
 * Reads rowid tables by full scan. That is all the briefing needs.
 * Input: a byte array (signed or unsigned), or a "binary string" with one character per
 * byte. In Apps Script, use blob.getDataAsString('ISO-8859-1'): far less memory than
 * blob.getBytes(), which builds a JavaScript array of 25 million numbers.
 *
 * Not supported (and not used by the Health Connect export): WITHOUT ROWID tables,
 * WAL files, UTF-16 text.
 */
function byteAt(buf, o) {
  return typeof buf === 'string' ? buf.charCodeAt(o) & 0xFF : buf[o] & 0xFF;
}

function SqliteReader(bytes) {
  this.b = bytes;
  var h = this.str(0, 16);
  if (h !== 'SQLite format 3\u0000') throw new Error('Not a SQLite database');
  var ps = this.u16(16);
  this.pageSize = ps === 1 ? 65536 : ps;
  this.usable = this.pageSize - this.u8(20);
  if (this.u32(56) !== 1) throw new Error('Only UTF-8 databases are supported');
  this.schema = {};
  var self = this;
  this.scanTree(1, function (rowid, rec) {
    // sqlite_master: type, name, tbl_name, rootpage, sql
    if (rec[0] === 'table') self.schema[rec[1]] = { root: rec[3], sql: rec[4] };
  });
}

SqliteReader.prototype.u8 = function (o) { return byteAt(this.b, o); };
SqliteReader.prototype.u16 = function (o) { return (byteAt(this.b, o) << 8) | byteAt(this.b, o + 1); };
SqliteReader.prototype.u32 = function (o) {
  return (byteAt(this.b, o) * 16777216) + ((byteAt(this.b, o + 1) << 16) | (byteAt(this.b, o + 2) << 8) | byteAt(this.b, o + 3));
};
SqliteReader.prototype.str = function (o, n) {
  var s = '';
  for (var i = 0; i < n; i++) s += String.fromCharCode(byteAt(this.b, o + i));
  return s;
};

/** Varint at offset o in buffer buf (defaults to the file). Returns [value, length]. */
SqliteReader.prototype.varint = function (o, buf) {
  buf = buf || this.b;
  var v = 0;
  for (var i = 0; i < 8; i++) {
    var c = byteAt(buf, o + i);
    v = v * 128 + (c & 0x7F);
    if (!(c & 0x80)) return [v, i + 1];
  }
  return [v * 256 + byteAt(buf, o + 8), 9];
};

/** Walk a table b-tree from its root page, calling fn(rowid, values) for every row. */
SqliteReader.prototype.scanTree = function (root, fn) {
  var stack = [root];
  while (stack.length) {
    var page = stack.pop();
    var base = (page - 1) * this.pageSize;
    var hdr = page === 1 ? 100 : 0;
    var p = base + hdr;
    var type = this.u8(p);
    var n = this.u16(p + 3);
    if (type === 0x05) {               // interior table page
      var kids = [];
      for (var i = 0; i < n; i++) {
        var c = base + this.u16(p + 12 + 2 * i);
        kids.push(this.u32(c));
      }
      kids.push(this.u32(p + 8));      // right-most child
      for (var k = kids.length - 1; k >= 0; k--) stack.push(kids[k]); // keep row order
    } else if (type === 0x0D) {        // leaf table page
      for (var j = 0; j < n; j++) {
        var cell = base + this.u16(p + 8 + 2 * j);
        var a = this.varint(cell); var size = a[0]; cell += a[1];
        var r = this.varint(cell); var rowid = r[0]; cell += r[1];
        fn(rowid, this.record(this.payload(cell, size)));
      }
    } else {
      throw new Error('Unexpected b-tree page type ' + type + ' on page ' + page);
    }
  }
};

/** Return {buf, off} for a cell payload, following overflow pages when needed. */
SqliteReader.prototype.payload = function (off, size) {
  var U = this.usable, X = U - 35;
  if (size <= X) return { buf: this.b, off: off };
  var M = Math.floor((U - 12) * 32 / 255) - 23;
  var K = M + ((size - M) % (U - 4));
  var local = K <= X ? K : M;
  var out = new Array(size), w = 0, i;
  for (i = 0; i < local; i++) out[w++] = byteAt(this.b, off + i);
  var next = this.u32(off + local);
  while (w < size && next) {
    var base = (next - 1) * this.pageSize;
    next = this.u32(base);
    var take = Math.min(U - 4, size - w);
    for (i = 0; i < take; i++) out[w++] = byteAt(this.b, base + 4 + i);
  }
  return { buf: out, off: 0 };
};

/** Decode a record into an array of values. */
SqliteReader.prototype.record = function (pl) {
  var buf = pl.buf, o = pl.off;
  var h = this.varint(o, buf); var hdrEnd = o + h[0]; var q = o + h[1];
  var types = [];
  while (q < hdrEnd) { var t = this.varint(q, buf); types.push(t[0]); q += t[1]; }
  var vals = [], d = hdrEnd;
  for (var i = 0; i < types.length; i++) {
    var st = types[i], v = null, len = 0;
    switch (st) {
      case 0: v = null; break;
      case 1: v = this.intN(buf, d, 1); len = 1; break;
      case 2: v = this.intN(buf, d, 2); len = 2; break;
      case 3: v = this.intN(buf, d, 3); len = 3; break;
      case 4: v = this.intN(buf, d, 4); len = 4; break;
      case 5: v = this.intN(buf, d, 6); len = 6; break;
      case 6: v = this.intN(buf, d, 8); len = 8; break;
      case 7: v = this.f64(buf, d); len = 8; break;
      case 8: v = 0; break;
      case 9: v = 1; break;
      default:
        if (st >= 12 && st % 2 === 0) { len = (st - 12) / 2; v = { blob: len }; }   // blobs are skipped
        else if (st >= 13) { len = (st - 13) / 2; v = this.utf8(buf, d, len); }
    }
    vals.push(v); d += len;
  }
  return vals;
};

/** Big-endian signed integer of n bytes. Exact up to 2^53, which covers timestamps. */
SqliteReader.prototype.intN = function (buf, o, n) {
  var v = 0;
  for (var i = 0; i < n; i++) v = v * 256 + byteAt(buf, o + i);
  if ((byteAt(buf, o) & 0x80) !== 0) v -= Math.pow(2, 8 * n);
  return v;
};

SqliteReader.prototype.f64 = function (buf, o) {
  var hi = 0, lo = 0, i;
  for (i = 0; i < 4; i++) hi = hi * 256 + byteAt(buf, o + i);
  for (i = 4; i < 8; i++) lo = lo * 256 + byteAt(buf, o + i);
  var sign = hi >= 0x80000000 ? -1 : 1;
  var exp = Math.floor(hi / 1048576) & 0x7FF;
  var frac = (hi % 1048576) * 4294967296 + lo;
  if (exp === 0) return sign * frac * Math.pow(2, -1074);
  if (exp === 0x7FF) return frac ? NaN : sign * Infinity;
  return sign * (1 + frac / 4503599627370496) * Math.pow(2, exp - 1023);
};

SqliteReader.prototype.utf8 = function (buf, o, n) {
  var s = '', i = o, end = o + n;
  while (i < end) {
    var c = byteAt(buf, i++);
    if (c < 0x80) s += String.fromCharCode(c);
    else if (c < 0xE0) s += String.fromCharCode(((c & 0x1F) << 6) | (byteAt(buf, i++) & 0x3F));
    else if (c < 0xF0) s += String.fromCharCode(((c & 0x0F) << 12) | ((byteAt(buf, i++) & 0x3F) << 6) | (byteAt(buf, i++) & 0x3F));
    else {
      var cp = ((c & 0x07) << 18) | ((byteAt(buf, i++) & 0x3F) << 12) | ((byteAt(buf, i++) & 0x3F) << 6) | (byteAt(buf, i++) & 0x3F);
      cp -= 0x10000; s += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
    }
  }
  return s;
};

/**
 * Stored column names of a table, in record order. Virtual generated columns
 * ("x INTEGER AS (...)") are not stored in the record, so they are left out.
 * Also reports which column (if any) is the INTEGER PRIMARY KEY rowid alias.
 */
SqliteReader.prototype.columns = function (table) {
  var t = this.schema[table];
  if (!t) return null;
  var body = t.sql.slice(t.sql.indexOf('(') + 1, t.sql.lastIndexOf(')'));
  var parts = [], depth = 0, cur = '';
  for (var i = 0; i < body.length; i++) {
    var ch = body.charAt(i);
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
  }
  parts.push(cur);
  var cols = [], alias = -1;
  parts.forEach(function (p) {
    p = p.trim();
    if (/^(CONSTRAINT|PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY)\b/i.test(p)) return;
    var name = p.split(/\s+/)[0].replace(/^["`\[]|["`\]]$/g, '');
    var generated = /\bAS\s*\(/i.test(p) && !/\bSTORED\b/i.test(p);
    if (generated) return;
    if (/^\S+\s+INTEGER\s+PRIMARY\s+KEY/i.test(p)) alias = cols.length;
    cols.push(name);
  });
  return { names: cols, rowidAlias: alias };
};

/**
 * Read selected columns of every row: returns an array of arrays in the order of `want`.
 * Missing tables give an empty array; missing columns give null values.
 */
SqliteReader.prototype.select = function (table, want) {
  var info = this.columns(table);
  if (!info) return [];
  var idx = want.map(function (w) { return info.names.indexOf(w); });
  var alias = info.rowidAlias, out = [];
  this.scanTree(this.schema[table].root, function (rowid, rec) {
    var row = new Array(idx.length);
    for (var i = 0; i < idx.length; i++) {
      var k = idx[i];
      row[i] = k < 0 ? null : (k === alias ? rowid : (k < rec.length ? rec[k] : null));
    }
    out.push(row);
  });
  return out;
};

if (typeof module !== 'undefined') module.exports = { SqliteReader: SqliteReader };
