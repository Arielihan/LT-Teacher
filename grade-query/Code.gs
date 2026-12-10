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
    { grade: '7', id: '1I580SNzlNUyHBHGOmNEgSJRBkOeYMKk8Ehr3M3s3pv4' },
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
        wRegular: book.cfg.wRegular, wOther: book.cfg.wOther, scale: book.cfg.scale, cap: book.cfg.cap,
        otherItems: book.cfg.otherItems, scoreOverride: book.cfg.scoreOverride, decimals: book.cfg.decimals
      },
      sheets: book.sheets.map(function (sheet) {
        if (!sheet.headerFound) warnings.push(sheet.sheet + '：找不到標題列。');
        var rows = sheet.students.map(function (st) {
          if (seen[st.id]) warnings.push('學號 ' + st.id + ' 同時出現在「' + seen[st.id] + '」和「' + sheet.sheet + '」，學生只會看到第一個。');
          else seen[st.id] = sheet.sheet;
          var r = gqCompute(sheet, st, book.cfg);
          r.invalid.forEach(function (iv) {
            warnings.push(sheet.sheet + ' ' + st.id + ' ' + st.name + '：' + iv.name + '（' + iv.col + ' 欄）的「' + iv.raw + '」不是數字，當作空白。');
          });
          r.regular.concat(r.other).forEach(function (it) {
            if (it.status === 'blank') warnings.push(sheet.sheet + ' ' + st.id + ' ' + st.name + '：' + it.name + ' 是空白（不列入平均）。');
          });
          return r;
        });
        return {
          sheet: sheet.sheet,
          columns: sheet.columns.map(function (c) { return { col: c.col, name: c.name, header: c.header, type: c.type }; }),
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
}

function defaultConfigRows_(grade) {
  var scale = grade === '7' ? '90%' : '95%';
  return [
    ['設定項目', '值', '說明（只改 B 欄；A 欄文字請勿修改）'],
    ['年級名稱', grade + '年級', '顯示在查詢頁上'],
    ['開放查詢', true, '取消勾選 = 學生暫時查不到（老師仍可看總覽）'],
    ['平時成績比例', '75%', '「其他成績項目」以外的成績欄，全部平均後占這個比例'],
    ['其他成績比例', '25%', '下面「其他成績項目」平均後占這個比例；還沒有這類成績時，只用平時成績計算'],
    ['其他成績項目', '', '填成績欄的標題名稱，多個用頓號或逗號分隔，例如：期末報告、期末作品'],
    ['縮放比例', scale, '(加權平均) × 縮放比例 + 加分。7年級 90%、8年級 95%'],
    ['最終成績上限', 100, '最終成績最高只登記到這個分數'],
    ['小數位數', 1, '最終成績顯示到小數第幾位'],
    ['當成績計算的欄位', grade === '8' ? '辯論加分' : '', '標題有「加分」但要當成績平均的欄位（空白不列入平均）'],
    ['不計算的欄位', '', '不想列入計算也不顯示的欄位標題'],
    ['不讀取的分頁', '', '不是成績表的分頁名稱，多個用頓號分隔（「配分設定」本身會自動略過）'],
    ['顯示名稱對照', '', '查詢頁上要改顯示的名稱，格式：原名=新名，多個用頓號分隔'],
    ['老師帳號', '', '可以看老師總覽的其他帳號 Email（部署者本人自動可以看）'],
    ['給學生的公告', '有缺交的作業請盡快補交，補交後老師登記完成就會更新。', '顯示在學生查詢頁最上方，可留白']
  ];
}
