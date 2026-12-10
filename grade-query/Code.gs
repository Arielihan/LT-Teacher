/**
 * 學生成績自主查詢系統（伺服器端）
 *
 * 部署方式：網頁應用程式
 *   執行身分：我（老師）
 *   存取權：學校網域內的使用者
 *
 * 學生只能看到自己的成績：系統用「登入的學校帳號」判斷學號，
 * 學生無法輸入或修改要查詢的學號。
 */

var APP = {
  books: [
    { grade: '7', id: '1I580SNzlNUyHBHGOmNEgSJRBkOeYMKk8Ehr3M3s3pv4', aliases: '三視=三試圖' },
    { grade: '8', id: '1vl5TtVEZxP5RhsMisdWWBJhuLcbXuOtw_IA8BlRg_oo' }
  ],
  studentDomain: 'stu.kcislk.ntpc.edu.tw',
  configSheet: '配分設定'
};

/* ---------------- 網頁入口 ---------------- */

function doGet(e) {
  var page = (e && e.parameter && e.parameter.page) || '';
  var file = page === 'teacher' ? 'Teacher' : 'Index';
  var t = HtmlService.createTemplateFromFile(file);
  t.appUrl = ScriptApp.getService().getUrl();
  return t.evaluate()
    .setTitle(page === 'teacher' ? '成績總覽（老師）' : '成績查詢')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

/* ---------------- 身分 ---------------- */

function currentEmail_() {
  return String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
}

function ownerEmail_() {
  return String(Session.getEffectiveUser().getEmail() || '').trim().toLowerCase();
}

function isTeacher_(email, books) {
  if (!email) return false;
  if (email === ownerEmail_()) return true;
  return books.some(function (b) { return b.cfg.teachers.indexOf(email) >= 0; });
}

/* ---------------- 讀取試算表 ---------------- */

function loadBooks_() {
  return APP.books.map(function (book) {
    var ss = SpreadsheetApp.openById(book.id);
    var cfgSheet = ss.getSheetByName(APP.configSheet);
    var cfg = gqParseConfig(cfgSheet ? cfgSheet.getDataRange().getValues() : defaultConfigRows_(book.grade));
    if (!cfg.gradeName) cfg.gradeName = book.grade + '年級';
    var sheets = [];
    ss.getSheets().forEach(function (sh) {
      var name = sh.getName();
      if (name === APP.configSheet || cfg.ignoreSheets.indexOf(name) >= 0) return;
      if (sh.getLastRow() === 0) return;
      var parsed = gqParseSheet(name, sh.getDataRange().getDisplayValues(), cfg);
      if (parsed.students.length) sheets.push(parsed);
    });
    return { grade: book.grade, cfg: cfg, hasConfig: !!cfgSheet, sheets: sheets };
  });
}

function findStudent_(books, id, isTeacherView) {
  for (var b = 0; b < books.length; b++) {
    var book = books[b];
    for (var s = 0; s < book.sheets.length; s++) {
      var sheet = book.sheets[s];
      for (var i = 0; i < sheet.students.length; i++) {
        if (sheet.students[i].id !== id) continue;
        if (!book.cfg.open && !isTeacherView) {
          return { error: '老師目前暫停成績查詢，請稍後再試。' };
        }
        return {
          result: gqCompute(sheet, sheet.students[i], book.cfg),
          notice: book.cfg.notice,
          paused: !book.cfg.open,
          updated: Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/MM/dd HH:mm')
        };
      }
    }
  }
  return { error: '找不到學號 ' + id + ' 的成績資料，請聯絡老師。' };
}

/* ---------------- 學生使用 ---------------- */

/** 學生查詢自己的成績（不接受任何參數，只依登入帳號判斷） */
function getMyGrades() {
  var email = currentEmail_();
  if (!email) {
    return { error: '無法取得你的帳號。請先用學校帳號登入 Google，再重新整理這個頁面。' };
  }
  var books = loadBooks_();
  if (isTeacher_(email, books)) return { teacher: true, email: email };

  var parts = email.split('@');
  if (parts[1] !== APP.studentDomain) {
    return { error: '請用學校學生帳號（…@' + APP.studentDomain + '）登入。目前登入的是：' + email };
  }
  var out = findStudent_(books, parts[0].toUpperCase(), false);
  out.email = email;
  return out;
}

/* ---------------- 老師使用 ---------------- */

function requireTeacher_() {
  var email = currentEmail_();
  var books = loadBooks_();
  if (!isTeacher_(email, books)) throw new Error('只有老師帳號可以使用這個功能。');
  return books;
}

/** 老師預覽某位學生的查詢畫面 */
function teacherLookup(id) {
  var books = requireTeacher_();
  id = String(id || '').trim().toUpperCase();
  if (!id) return { error: '請輸入學號。' };
  return findStudent_(books, id, true);
}

/** 老師總覽：全部學生的計算結果 */
function teacherOverview() {
  var books = requireTeacher_();
  var warnings = [];
  var seen = {};
  var out = books.map(function (book) {
    if (!book.hasConfig) {
      warnings.push(book.cfg.gradeName + '：找不到「' + APP.configSheet + '」分頁，目前使用預設值。請在 Apps Script 執行一次 setupConfigSheets。');
    }
    return {
      grade: book.grade,
      gradeName: book.cfg.gradeName,
      open: book.cfg.open,
      cfg: {
        scale: book.cfg.scale, cap: book.cfg.cap,
        scoreOverride: book.cfg.scoreOverride, decimals: book.cfg.decimals
      },
      sheets: book.sheets.map(function (sheet) {
        if (!sheet.headerFound) warnings.push(sheet.sheet + '：找不到標題列。');
        sheet.notes.forEach(function (n) { warnings.push(n); });
        var rows = sheet.students.map(function (st) {
          if (seen[st.id]) warnings.push('學號 ' + st.id + ' 同時出現在「' + seen[st.id] + '」和「' + sheet.sheet + '」，學生只會看到第一個。');
          else seen[st.id] = sheet.sheet;
          var r = gqCompute(sheet, st, book.cfg);
          r.invalid.forEach(function (iv) {
            warnings.push(sheet.sheet + ' ' + st.id + ' ' + st.name + '：' + iv.name + '（' + iv.col + ' 欄）的「' + iv.raw + '」不是數字，當作空白。');
          });
          r.items.forEach(function (it) {
            if (it.status === 'blank') warnings.push(sheet.sheet + ' ' + st.id + ' ' + st.name + '：' + it.name + ' 是空白（不列入計算）。');
          });
          return r;
        });
        return {
          sheet: sheet.sheet,
          columns: sheet.columns.map(function (c) {
            return { col: c.col, name: c.name, header: c.header, type: c.type, weight: c.weight, weightSet: c.weightSet };
          }),
          rows: rows
        };
      })
    };
  });
  return {
    books: out,
    warnings: warnings,
    updated: Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/MM/dd HH:mm')
  };
}

/* ---------------- 第一次設定（老師在編輯器手動執行一次） ---------------- */

/**
 * 在兩份試算表中建立「配分設定」分頁（已經有的不會覆蓋）。
 * 在 Apps Script 編輯器上方選擇 setupConfigSheets → 按「執行」。
 */
function setupConfigSheets() {
  APP.books.forEach(function (book) {
    var ss = SpreadsheetApp.openById(book.id);
    if (ss.getSheetByName(APP.configSheet)) {
      Logger.log(book.grade + '年級：已有「' + APP.configSheet + '」，略過。');
      return;
    }
    var sh = ss.insertSheet(APP.configSheet, 0);
    var rows = defaultConfigRows_(book.grade);
    sh.getRange(1, 1, rows.length, 3).setValues(rows);
    sh.getRange(1, 1, 1, 3).setFontWeight('bold').setBackground('#ffe5b3');
    sh.getRange(2, 1, rows.length - 1, 1).setFontWeight('bold');
    sh.getRange(2, 2, rows.length - 1, 1).setBackground('#fffbd9');
    sh.getRange(3, 2).insertCheckboxes().check();
    sh.setColumnWidth(1, 160); sh.setColumnWidth(2, 260); sh.setColumnWidth(3, 520);
    sh.setFrozenRows(1);
    sh.setTabColor('#f29a1a');
    Logger.log(book.grade + '年級：已建立「' + APP.configSheet + '」。');
  });
  syncWeightTables_();
}

/* ---------------- 各項目比例表 ---------------- */

/** 老師總覽的「更新比例表」按鈕 */
function teacherSyncWeightTable() {
  requireTeacher_();
  return syncWeightTables_();
}

/**
 * 在每份「配分設定」下方建立或更新「各項目比例」表：
 *  - 列出目前所有成績項目，以及每個分頁的欄位
 *  - 已經填的比例會保留
 *  - 分頁沒有這個項目的格子填「—」
 *  - 移除舊版的「平時成績比例 / 其他成績比例 / 其他成績項目」設定
 */
function syncWeightTables_() {
  var OBSOLETE = ['平時成績比例', '其他成績比例', '其他成績項目'];
  var messages = [];
  APP.books.forEach(function (book) {
    var ss = SpreadsheetApp.openById(book.id);
    var sh = ss.getSheetByName(APP.configSheet);
    if (!sh) { messages.push(book.grade + '年級：沒有「' + APP.configSheet + '」分頁。'); return; }

    // 1. 移除舊設定列；補上預設的名稱對照
    var vals = sh.getDataRange().getValues();
    for (var r = vals.length - 1; r >= 0; r--) {
      if (OBSOLETE.indexOf(String(vals[r][0]).trim()) >= 0) sh.deleteRow(r + 1);
    }
    vals = sh.getDataRange().getValues();
    if (book.aliases) {
      for (r = 0; r < vals.length; r++) {
        if (String(vals[r][0]).trim() === '顯示名稱對照' && String(vals[r][1]).trim() === '') {
          sh.getRange(r + 1, 2).setValue(book.aliases);
        }
      }
    }

    // 2. 讀目前的設定與成績分頁
    vals = sh.getDataRange().getValues();
    var cfg = gqParseConfig(vals);
    var sheets = [];
    ss.getSheets().forEach(function (s) {
      var name = s.getName();
      if (name === APP.configSheet || cfg.ignoreSheets.indexOf(name) >= 0 || s.getLastRow() === 0) return;
      var parsed = gqParseSheet(name, s.getDataRange().getDisplayValues(), cfg);
      if (parsed.students.length) sheets.push(parsed);
    });
    var sheetNames = sheets.map(function (p) { return p.sheet; });

    // 3. 舊的比例表（保留已填的數字）
    var headRow = -1;
    for (r = 0; r < vals.length; r++) if (String(vals[r][0]).trim() === GQ_WEIGHT_HEADER) { headRow = r; break; }
    var old = {}, oldItems = [];
    if (headRow >= 0) {
      var head = vals[headRow];
      for (r = headRow + 1; r < vals.length; r++) {
        var item = String(vals[r][0]).trim();
        if (!item || item === '合計') continue;
        old[item] = {};
        for (var c = 1; c < head.length; c++) {
          var h = String(head[c]).trim();
          var v = vals[r][c];
          if (!h || v === '' || v === null || String(v).trim() === '—') continue;
          old[item][GQ_DEFAULT_COL.indexOf(h) >= 0 ? '*' : h] = v;
        }
        if (Object.keys(old[item]).length) oldItems.push(item);
      }
    }

    // 4. 目前的項目（依出現順序）
    var items = [], where = {};
    sheets.forEach(function (p) {
      p.columns.forEach(function (col) {
        if (col.type !== 'score') return;
        if (items.indexOf(col.name) < 0) { items.push(col.name); where[col.name] = []; }
        if (where[col.name].indexOf(p.sheet) < 0) where[col.name].push(p.sheet + (col.header !== col.name ? '（' + col.header + '）' : ''));
      });
    });
    oldItems.forEach(function (it) { if (items.indexOf(it) < 0) { items.push(it); where[it] = ['（目前沒有分頁有這個項目）']; } });

    // 5. 組出新的表格
    var startRow = headRow >= 0 ? headRow : vals.length + 1; // 0-based，標題列的位置
    var width = 3 + sheetNames.length;
    var rows = [];
    rows.push(['項目名稱', '預設比例', '這個項目出現在哪些分頁'].concat(sheetNames));
    items.forEach(function (it) {
      var o = old[it] || {};
      var row = [it, o['*'] !== undefined ? o['*'] : '', where[it].join('、')];
      sheets.forEach(function (p) {
        var has = p.columns.some(function (col) { return col.type === 'score' && col.name === it; });
        row.push(has ? (o[p.sheet] !== undefined ? o[p.sheet] : '') : '—');
      });
      rows.push(row);
    });
    var first = startRow + 2, last = startRow + 1 + items.length; // 1-based 項目列範圍
    var total = ['合計', '', '每個分頁應為 100%；沒填比例的項目會平分剩下的比例'];
    for (var i = 0; i < sheetNames.length; i++) {
      var L = gqColLetter_(3 + i);
      total.push(items.length ? '=SUM(' + L + first + ':' + L + last + ')' : 0);
    }
    rows.push(total);

    // 6. 清掉舊表、寫入新表
    var maxCols = Math.max(sh.getMaxColumns(), width);
    if (sh.getMaxColumns() < width) sh.insertColumnsAfter(sh.getMaxColumns(), width - sh.getMaxColumns());
    if (headRow >= 0) {
      var clearRows = Math.max(vals.length - headRow, 1);
      sh.getRange(headRow + 1, 1, clearRows, maxCols).clear().clearDataValidations();
    }
    var titleRow = startRow; // 1-based 的標題說明列 = 標題列的上一列
    var titleA = titleRow >= 1 && titleRow <= vals.length ? String(vals[titleRow - 1][0]).trim() : '';
    if (titleRow >= 1 && (titleA === '' || titleA.charAt(0) === '▼')) {
      sh.getRange(titleRow, 1, 1, 3).setValues([['▼ 各項目占總成績的比例', '',
        '只填黃色格子。分頁欄有填就用分頁的比例；沒填就用「預設比例」；都沒填的項目平分剩下的比例。']])
        .setFontWeight('bold');
    }
    var range = sh.getRange(startRow + 1, 1, rows.length, width);
    range.setValues(rows);

    sh.getRange(startRow + 1, 1, 1, width).setFontWeight('bold').setBackground('#ffe5b3');
    if (items.length) {
      var body = sh.getRange(first, 2, items.length, width - 1);
      body.setNumberFormat('0.##%').setHorizontalAlignment('center');
      sh.getRange(first, 1, items.length, 1).setFontWeight('bold');
      sh.getRange(first, 2, items.length, 1).setBackground('#fffbd9');
      sh.getRange(first, 3, items.length, 1).setNumberFormat('@').setHorizontalAlignment('left').setFontColor('#6b7280');
      for (var k = 0; k < items.length; k++) {
        for (var j = 0; j < sheetNames.length; j++) {
          sh.getRange(first + k, 4 + j).setBackground(rows[k + 1][3 + j] === '—' ? '#eeeeee' : '#fffbd9');
        }
      }
    }
    var totalRange = sh.getRange(last + 1, 1, 1, width);
    totalRange.setFontWeight('bold').setBackground('#f3f4f6');
    sh.getRange(last + 1, 4, 1, Math.max(sheetNames.length, 1)).setNumberFormat('0.##%').setHorizontalAlignment('center');
    for (j = 0; j < sheetNames.length; j++) sh.setColumnWidth(4 + j, 90);

    messages.push(cfg.gradeName + '：比例表已更新（' + items.length + ' 個項目、' + sheetNames.length + ' 個分頁）。');
  });
  return messages;
}

function defaultConfigRows_(grade) {
  var scale = grade === '7' ? '90%' : '95%';
  return [
    ['設定項目', '值', '說明（只改 B 欄；A 欄文字請勿修改）'],
    ['年級名稱', grade + '年級', '顯示在查詢頁上'],
    ['開放查詢', true, '取消勾選 = 學生暫時查不到（老師仍可看總覽）'],
    ['縮放比例', scale, '加權平均 × 縮放比例 + 加分。7年級 90%、8年級 95%'],
    ['最終成績上限', 100, '最終成績最高只登記到這個分數'],
    ['小數位數', 1, '最終成績顯示到小數第幾位'],
    ['當成績計算的欄位', grade === '8' ? '辯論加分' : '', '標題有「加分」但要當成績的欄位（空白不列入計算）'],
    ['不計算的欄位', '', '不想列入計算也不顯示的欄位標題'],
    ['不讀取的分頁', '', '不是成績表的分頁名稱，多個用頓號分隔（「配分設定」本身會自動略過）'],
    ['顯示名稱對照', grade === '7' ? '三視=三試圖' : '', '查詢頁上要改顯示的名稱，格式：原名=新名，多個用頓號分隔'],
    ['老師帳號', '', '可以看老師總覽的其他帳號 Email（部署者本人自動可以看）'],
    ['給學生的公告', '有缺交的作業請盡快補交，補交後老師登記完成就會更新。', '顯示在學生查詢頁最上方，可留白']
  ];
}
