/**
 * 成績計算邏輯（純函式，不呼叫任何 Google 服務，方便測試）
 *
 * 規則：
 *  - 學生列：A 欄是學號（LJ 開頭）。
 *  - 標題列：非學生列中，G 欄以後填最多格的那一列（7 年級在最下面、8 年級在最上面都可以）。
 *  - G 欄以後每一欄：
 *      標題是 Email → 略過
 *      列在「不計算的欄位」→ 略過
 *      列在「當成績計算的欄位」→ 成績（空白不列入平均）
 *      標題空白 / 是日期（例如 9/2）/ 含「加分」→ 加分
 *      列在「其他成績項目」→ 其他成績（例如期末 25%）
 *      其他 → 平時成績
 *  - 成績：空白不列入平均；0 列入平均並提醒補交；超過 100 照算。
 *  - 最終成績 = min(上限, 加權平均 × 縮放比例 + 加分合計)
 */

var GQ_ID_RE = /^LJ\d+$/i;
var GQ_DATE_RE = /^(\d{4}[\/\-.])?\d{1,2}[\/\-.]\d{1,2}$/;
var GQ_FIRST_DATA_COL = 6; // G 欄

function gqTrim_(v) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/[ 　]/g, ' ').trim();
}

function gqList_(v) {
  return gqTrim_(v).split(/[、,，;；\n]+/).map(function (s) { return s.trim(); })
    .filter(function (s) { return s !== ''; });
}

function gqPercent_(v, def) {
  if (v === '' || v === null || v === undefined) return def;
  if (typeof v === 'number') return v > 1 ? v / 100 : v;
  var s = gqTrim_(v);
  if (s === '') return def;
  var hasPct = s.indexOf('%') >= 0 || s.indexOf('％') >= 0;
  var n = parseFloat(s.replace(/[%％\s]/g, ''));
  if (isNaN(n)) return def;
  return (hasPct || n > 1) ? n / 100 : n;
}

function gqNumber_(v, def) {
  if (typeof v === 'number') return v;
  var n = parseFloat(gqTrim_(v));
  return isNaN(n) ? def : n;
}

function gqBool_(v, def) {
  if (v === true || v === false) return v;
  var s = gqTrim_(v).toLowerCase();
  if (s === '') return def;
  if (['true', '是', 'yes', 'y', '開', '開放', 'v', '✓', '✔', '✅', '1'].indexOf(s) >= 0) return true;
  if (['false', '否', 'no', 'n', '關', '關閉', 'x', '0'].indexOf(s) >= 0) return false;
  return def;
}

/** 讀「配分設定」分頁（A 欄=設定項目、B 欄=值） */
function gqParseConfig(values) {
  var map = {};
  (values || []).forEach(function (row) {
    var key = gqTrim_(row[0]);
    if (key) map[key] = row.length > 1 ? row[1] : '';
  });
  var aliases = {};
  gqList_(map['顯示名稱對照']).forEach(function (pair) {
    var m = pair.split(/[=＝]/);
    if (m.length === 2 && m[0].trim() && m[1].trim()) aliases[m[0].trim()] = m[1].trim();
  });
  return {
    gradeName: gqTrim_(map['年級名稱']),
    open: gqBool_(map['開放查詢'], true),
    wRegular: gqPercent_(map['平時成績比例'], 0.75),
    wOther: gqPercent_(map['其他成績比例'], 0.25),
    otherItems: gqList_(map['其他成績項目']),
    scale: gqPercent_(map['縮放比例'], 1),
    cap: gqNumber_(map['最終成績上限'], 100),
    decimals: Math.max(0, Math.min(4, Math.round(gqNumber_(map['小數位數'], 1)))),
    scoreOverride: gqList_(map['當成績計算的欄位']),
    ignoreCols: gqList_(map['不計算的欄位']),
    ignoreSheets: gqList_(map['不讀取的分頁']),
    aliases: aliases,
    teachers: gqList_(map['老師帳號']).map(function (s) { return s.toLowerCase(); }),
    notice: gqTrim_(map['給學生的公告'])
  };
}

function gqColLetter_(i) {
  var s = '';
  i = i + 1;
  while (i > 0) { var m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
  return s;
}

/** 解析一個成績分頁。values 為 getDisplayValues() 的二維陣列 */
function gqParseSheet(sheetName, values, cfg) {
  var studentRows = [];
  var headerRow = null, headerCount = 0;
  var width = 0;
  values.forEach(function (row) {
    width = Math.max(width, row.length);
    if (GQ_ID_RE.test(gqTrim_(row[0]))) { studentRows.push(row); return; }
    var cnt = 0;
    for (var c = GQ_FIRST_DATA_COL; c < row.length; c++) if (gqTrim_(row[c]) !== '') cnt++;
    if (cnt > headerCount) { headerCount = cnt; headerRow = row; }
  });
  headerRow = headerRow || [];

  var columns = [];
  for (var c = GQ_FIRST_DATA_COL; c < width; c++) {
    var h = gqTrim_(headerRow[c]);
    if (/^e-?mail$/i.test(h)) continue;
    if (h && cfg.ignoreCols.indexOf(h) >= 0) continue;
    var hasValue = studentRows.some(function (r) { return gqTrim_(r[c]) !== ''; });
    if (!h && !hasValue) continue;
    var type;
    if (h && cfg.scoreOverride.indexOf(h) >= 0) {
      type = cfg.otherItems.indexOf(h) >= 0 ? 'other' : 'regular';
    } else if (h === '' || GQ_DATE_RE.test(h) || h.indexOf('加分') >= 0) {
      type = 'bonus';
    } else if (cfg.otherItems.indexOf(h) >= 0) {
      type = 'other';
    } else {
      type = 'regular';
    }
    var name;
    if (type === 'bonus' && h === '') name = '課堂加分';
    else if (type === 'bonus' && GQ_DATE_RE.test(h)) name = h + ' 課堂加分';
    else name = cfg.aliases[h] || h;
    columns.push({
      col: gqColLetter_(c), index: c, header: h, name: name, type: type,
      optional: cfg.scoreOverride.indexOf(h) >= 0
    });
  }

  var students = studentRows.map(function (r) {
    return {
      id: gqTrim_(r[0]).toUpperCase(),
      name: gqTrim_(r[1]),
      eng: gqTrim_(r[2]),
      seat: gqTrim_(r[3]),
      cls: gqTrim_(r[4]),
      group: gqTrim_(r[5]) || sheetName,
      cells: columns.map(function (col) { return gqTrim_(r[col.index]); })
    };
  });

  return { sheet: sheetName, headerFound: headerCount > 0, columns: columns, students: students };
}

function gqParseValue_(raw) {
  if (raw === '') return { value: null, invalid: false };
  var s = raw.replace(/,/g, '');
  if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return { value: parseFloat(s), invalid: false };
  return { value: null, invalid: true };
}

function gqRound(x, d) {
  if (x === null || x === undefined) return null;
  var p = Math.pow(10, d);
  return Math.round((x + 1e-9) * p) / p;
}

function gqMean_(arr) {
  if (!arr.length) return null;
  return arr.reduce(function (a, b) { return a + b; }, 0) / arr.length;
}

/** 計算一位學生的成績明細 */
function gqCompute(parsed, student, cfg) {
  var regular = [], other = [], bonuses = [], invalid = [];
  parsed.columns.forEach(function (col, i) {
    var raw = student.cells[i];
    var pv = gqParseValue_(raw);
    if (pv.invalid) invalid.push({ name: col.name, col: col.col, raw: raw });
    if (col.type === 'bonus') {
      if (pv.value !== null && pv.value !== 0) bonuses.push({ name: col.name, value: pv.value });
      return;
    }
    var status;
    if (pv.value === null) status = col.optional ? 'na' : 'blank';
    else if (pv.value === 0) status = 'zero';
    else status = 'ok';
    var item = { name: col.name, value: pv.value, status: status };
    (col.type === 'other' ? other : regular).push(item);
  });

  function counted(list) {
    return list.filter(function (it) { return it.value !== null; }).map(function (it) { return it.value; });
  }
  var regVals = counted(regular), othVals = counted(other);
  var regAvg = gqMean_(regVals), othAvg = gqMean_(othVals);

  var weighted = null, mode;
  if (regAvg !== null && othAvg !== null) {
    var wsum = cfg.wRegular + cfg.wOther;
    weighted = wsum > 0 ? (regAvg * cfg.wRegular + othAvg * cfg.wOther) / wsum : regAvg;
    mode = 'both';
  } else if (regAvg !== null) {
    weighted = regAvg; mode = 'regular';
  } else if (othAvg !== null) {
    weighted = othAvg; mode = 'other';
  } else {
    mode = 'none';
  }

  var bonusTotal = bonuses.reduce(function (a, b) { return a + b.value; }, 0);
  var scaled = weighted === null ? null : weighted * cfg.scale;
  var beforeCap = scaled === null ? null : scaled + bonusTotal;
  var capped = beforeCap !== null && beforeCap > cfg.cap;
  var final = beforeCap === null ? null : gqRound(Math.min(cfg.cap, beforeCap), cfg.decimals);

  var missing = regular.concat(other).filter(function (it) { return it.status === 'zero'; })
    .map(function (it) { return it.name; });

  return {
    student: {
      id: student.id, name: student.name, eng: student.eng, seat: student.seat,
      cls: student.cls, group: student.group
    },
    sheet: parsed.sheet,
    regular: regular, other: other, bonuses: bonuses, invalid: invalid,
    regVals: regVals, othVals: othVals,
    regAvg: regAvg, othAvg: othAvg, weighted: weighted, mode: mode,
    scaled: scaled, bonusTotal: bonusTotal, beforeCap: beforeCap, capped: capped,
    final: final, missing: missing,
    cfg: {
      gradeName: cfg.gradeName, wRegular: cfg.wRegular, wOther: cfg.wOther, scale: cfg.scale,
      cap: cfg.cap, decimals: cfg.decimals, otherItems: cfg.otherItems
    }
  };
}

/** Node 測試用 */
if (typeof module !== 'undefined') {
  module.exports = {
    gqParseConfig: gqParseConfig, gqParseSheet: gqParseSheet, gqCompute: gqCompute, gqRound: gqRound
  };
}
