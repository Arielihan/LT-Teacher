/**
 * 成績計算邏輯（純函式，不呼叫任何 Google 服務，方便測試）
 *
 * 規則：
 *  - 學生列：A 欄是學號（LJ 開頭）。
 *  - 標題列：非學生列中，G 欄以後填最多格的那一列（7 年級在最下面、8 年級在最上面都可以）。
 *  - G 欄以後每一欄：
 *      標題是 Email → 略過
 *      列在「不計算的欄位」→ 略過
 *      列在「當成績計算的欄位」→ 成績（空白不列入計算）
 *      標題空白 / 是日期（例如 9/2）/ 含「加分」→ 加分
 *      其他 → 成績
 *  - 每個成績項目占總成績的比例，在「配分設定」的「各項目比例」表設定：
 *      該分頁欄有填 → 用該分頁的比例
 *      沒填 → 用「預設比例」欄
 *      都沒填 → 平分剩下的比例（100% 減掉已設定的）
 *  - 成績：空白不列入計算（比例會依有成績的項目重新換算）；0 列入並提醒補交；超過 100 照算。
 *  - 最終成績 = min(上限, 加權平均 × 縮放比例 + 加分合計)
 */

var GQ_ID_RE = /^LJ\d+$/i;
var GQ_DATE_RE = /^(\d{4}[\/\-.])?\d{1,2}[\/\-.]\d{1,2}$/;
var GQ_FIRST_DATA_COL = 6; // G 欄
var GQ_WEIGHT_HEADER = '項目名稱';
var GQ_DEFAULT_COL = ['預設', '預設比例'];

function gqTrim_(v) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/[ 　]/g, ' ').trim();
}

function gqList_(v) {
  return gqTrim_(v).split(/[、,，;；\n]+/).map(function (s) { return s.trim(); })
    .filter(function (s) { return s !== ''; });
}

/** 比例：0.2、20、"20%" 都當 20%；空白或不是數字回傳 def */
function gqPercent_(v, def) {
  if (v === '' || v === null || v === undefined || v === true || v === false) return def;
  if (typeof v === 'number') return v > 1 ? v / 100 : v;
  var s = gqTrim_(v);
  if (s === '') return def;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)\s*[%％]?$/.test(s)) return def;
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

/**
 * 讀「配分設定」分頁。
 *  上半部：A 欄=設定項目、B 欄=值
 *  下半部：A 欄為「項目名稱」的那一列是比例表的標題列，
 *          標題「預設比例」那欄是預設值，其他標題是分頁名稱。
 */
function gqParseConfig(values) {
  values = values || [];
  var map = {};
  var weightRow = -1;
  for (var i = 0; i < values.length; i++) {
    var key = gqTrim_(values[i][0]);
    if (key === GQ_WEIGHT_HEADER) { weightRow = i; break; }
    if (key) map[key] = values[i].length > 1 ? values[i][1] : '';
  }

  // 各項目比例表
  var weights = {}; // weights[項目][分頁或 '*'] = 比例
  if (weightRow >= 0) {
    var head = values[weightRow];
    var cols = [];
    for (var c = 1; c < head.length; c++) {
      var h = gqTrim_(head[c]);
      if (!h) continue;
      cols.push({ c: c, key: GQ_DEFAULT_COL.indexOf(h) >= 0 ? '*' : h });
    }
    for (var r = weightRow + 1; r < values.length; r++) {
      var item = gqTrim_(values[r][0]);
      if (!item || item === '合計' || item.charAt(0) === '※') continue;
      cols.forEach(function (col) {
        var w = gqPercent_(values[r][col.c], null);
        if (w !== null) {
          weights[item] = weights[item] || {};
          weights[item][col.key] = w;
        }
      });
    }
  }

  var aliases = {};
  gqList_(map['顯示名稱對照']).forEach(function (pair) {
    var m = pair.split(/[=＝]/);
    if (m.length === 2 && m[0].trim() && m[1].trim()) aliases[m[0].trim()] = m[1].trim();
  });
  return {
    gradeName: gqTrim_(map['年級名稱']),
    open: gqBool_(map['開放查詢'], true),
    scale: gqPercent_(map['縮放比例'], 1),
    cap: gqNumber_(map['最終成績上限'], 100),
    decimals: Math.max(0, Math.min(4, Math.round(gqNumber_(map['小數位數'], 1)))),
    scoreOverride: gqList_(map['當成績計算的欄位']),
    ignoreCols: gqList_(map['不計算的欄位']),
    ignoreSheets: gqList_(map['不讀取的分頁']),
    aliases: aliases,
    weights: weights,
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

/** 找某項目在某分頁設定的比例（沒設定回傳 null） */
function gqLookupWeight_(cfg, sheetName, header, name) {
  var keys = [header, name];
  for (var k = 0; k < keys.length; k++) {
    var w = cfg.weights[keys[k]];
    if (!w) continue;
    if (w[sheetName] !== undefined) return w[sheetName];
    if (w['*'] !== undefined) return w['*'];
  }
  return null;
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
    var optional = !!h && cfg.scoreOverride.indexOf(h) >= 0;
    var type = (!optional && (h === '' || GQ_DATE_RE.test(h) || h.indexOf('加分') >= 0)) ? 'bonus' : 'score';
    var name;
    if (type === 'bonus' && h === '') name = '課堂加分';
    else if (type === 'bonus' && GQ_DATE_RE.test(h)) name = h + ' 課堂加分';
    else name = cfg.aliases[h] || h;
    columns.push({ col: gqColLetter_(c), index: c, header: h, name: name, type: type, optional: optional, weight: null, weightSet: false });
  }

  // 比例：有設定的用設定，沒設定的平分剩下的
  var notes = [];
  var scoreCols = columns.filter(function (col) { return col.type === 'score'; });
  var setSum = 0, unset = [];
  scoreCols.forEach(function (col) {
    var w = gqLookupWeight_(cfg, sheetName, col.header, col.name);
    if (w === null) unset.push(col);
    else { col.weight = w; col.weightSet = true; setSum += w; }
  });
  var remain = Math.max(0, 1 - setSum);
  unset.forEach(function (col) { col.weight = remain / unset.length; });
  if (scoreCols.length && unset.length && unset.length < scoreCols.length) {
    notes.push(sheetName + '：' + unset.map(function (c) { return c.name; }).join('、') + ' 沒有設定比例，平分剩下的 ' +
      gqRound(remain * 100, 2) + '%。');
  }
  if (setSum > 1.0001) {
    notes.push(sheetName + '：設定的比例加起來是 ' + gqRound(setSum * 100, 2) + '%，超過 100%，系統會按比例換算。');
  } else if (!unset.length && scoreCols.length && Math.abs(setSum - 1) > 0.0001) {
    notes.push(sheetName + '：設定的比例加起來是 ' + gqRound(setSum * 100, 2) + '%，不是 100%，系統會按比例換算。');
  }
  // 換算成加總 100%
  var total = scoreCols.reduce(function (a, col) { return a + col.weight; }, 0);
  if (total > 0) scoreCols.forEach(function (col) { col.weight = col.weight / total; });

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

  return { sheet: sheetName, headerFound: headerCount > 0, columns: columns, students: students, notes: notes };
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

/** 計算一位學生的成績明細 */
function gqCompute(parsed, student, cfg) {
  var items = [], bonuses = [], invalid = [];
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
    items.push({ name: col.name, value: pv.value, status: status, weight: col.weight });
  });

  var counted = items.filter(function (it) { return it.value !== null && it.weight > 0; });
  var wsum = counted.reduce(function (a, it) { return a + it.weight; }, 0);
  var weighted = wsum > 0
    ? counted.reduce(function (a, it) { return a + it.value * it.weight; }, 0) / wsum
    : null;

  var bonusTotal = bonuses.reduce(function (a, b) { return a + b.value; }, 0);
  var scaled = weighted === null ? null : weighted * cfg.scale;
  var beforeCap = scaled === null ? null : scaled + bonusTotal;
  var capped = beforeCap !== null && beforeCap > cfg.cap;
  var final = beforeCap === null ? null : gqRound(Math.min(cfg.cap, beforeCap), cfg.decimals);

  var missing = items.filter(function (it) { return it.status === 'zero'; }).map(function (it) { return it.name; });

  return {
    student: {
      id: student.id, name: student.name, eng: student.eng, seat: student.seat,
      cls: student.cls, group: student.group
    },
    sheet: parsed.sheet,
    items: items, bonuses: bonuses, invalid: invalid,
    terms: counted.map(function (it) { return { value: it.value, weight: it.weight }; }),
    wsum: wsum, weighted: weighted,
    scaled: scaled, bonusTotal: bonusTotal, beforeCap: beforeCap, capped: capped,
    final: final, missing: missing,
    cfg: { gradeName: cfg.gradeName, scale: cfg.scale, cap: cfg.cap, decimals: cfg.decimals }
  };
}

/** Node 測試用 */
if (typeof module !== 'undefined') {
  module.exports = {
    gqParseConfig: gqParseConfig, gqParseSheet: gqParseSheet, gqCompute: gqCompute, gqRound: gqRound
  };
}
