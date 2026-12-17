/**
 * 生データアーカイブ処理を手動または個別トリガーで実行する公開エントリポイント。
 * GAS エディタの関数一覧から直接実行可能です。
 * @return {Object} アーカイブ結果オブジェクト
 */
function archiveOldData() {
  return runDataArchive_();
}

function applyArchiveTimestampFormat_(targetSheet, startRow, numRows, targetSheetName) {
  const timestampFormat = (typeof TIMESTAMP_NUMBER_FORMAT !== 'undefined' && TIMESTAMP_NUMBER_FORMAT) || 'yyyy-MM-dd HH:mm:ss';
  const tsRange = targetSheet.getRange(startRow, 1, numRows, 1);
  if (!tsRange || typeof tsRange.setNumberFormat !== 'function') {
    return;
  }
  try {
    tsRange.setNumberFormat(timestampFormat);
  } catch (formatError) {
    if (typeof logError_ === 'function') {
      logError_('data_archive', targetSheetName, 'timestamp_format_failed', formatError);
    }
    throw formatError;
  }
}

function verifyArchiveTimestampFormat_(verifyRangeObj, targetSheetName) {
  const expectedFormat = (typeof TIMESTAMP_NUMBER_FORMAT !== 'undefined' && TIMESTAMP_NUMBER_FORMAT) || 'yyyy-MM-dd HH:mm:ss';
  if (typeof verifyRangeObj.getNumberFormats === 'function') {
    const formats = verifyRangeObj.getNumberFormats();
    for (let i = 0; i < formats.length; i += 1) {
      if (formats[i][0] !== expectedFormat) {
        const error = new Error(`Timestamp numberFormat verification failed for ${targetSheetName} at offset ${i}: ${formats[i][0]}`);
        if (typeof logError_ === 'function') {
          logError_('data_archive', targetSheetName, 'timestamp_format_verify_failed', error);
        }
        throw error;
      }
    }
  }
  if (typeof verifyRangeObj.getDisplayValues === 'function') {
    const displays = verifyRangeObj.getDisplayValues();
    for (let i = 0; i < displays.length; i += 1) {
      const displayVal = String(displays[i][0] || '');
      if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(displayVal)) {
        const error = new Error(`Timestamp display verification failed for ${targetSheetName} at offset ${i}: ${displayVal}`);
        if (typeof logError_ === 'function') {
          logError_('data_archive', targetSheetName, 'timestamp_format_verify_failed', error);
        }
        throw error;
      }
    }
  }
}

function buildArchiveRowKey_(row) {
  const ts = row[0];
  let tsKey = '';
  if (Object.prototype.toString.call(ts) === '[object Date]' && !isNaN(ts.getTime())) {
    tsKey = String(Math.floor(ts.getTime() / 1000));
  } else {
    const parsed = new Date(ts);
    tsKey = !isNaN(parsed.getTime()) ? String(Math.floor(parsed.getTime() / 1000)) : String(ts);
  }
  return `${tsKey}|${row[1]}|${row[2]}|${row[3]}`;
}

function filterUnarchivedRows_(targetSheet, rows) {
  if (!targetSheet || targetSheet.getLastRow() < 2) {
    return rows;
  }
  const existingCount = targetSheet.getLastRow() - 1;
  const existingValues = targetSheet.getRange(2, 1, existingCount, 4).getValues();
  const existingKeys = new Set();
  for (let i = 0; i < existingValues.length; i += 1) {
    existingKeys.add(buildArchiveRowKey_(existingValues[i]));
  }
  return rows.filter(row => !existingKeys.has(buildArchiveRowKey_(row)));
}

function rollbackSingleArchiveOp_(archiveSpreadsheet, op) {
  try {
    if (op.createdSheet && op.targetSheet && typeof archiveSpreadsheet.deleteSheet === 'function') {
      archiveSpreadsheet.deleteSheet(op.targetSheet);
      return;
    }
    if (op.writtenRows > 0 && op.targetSheet && typeof op.targetSheet.deleteRows === 'function') {
      op.targetSheet.deleteRows(op.startRow, op.writtenRows);
    }
  } catch (rollbackError) {
    if (typeof logError_ === 'function') {
      logError_('data_archive', op.targetSheetName, 'rollback_failed', rollbackError);
    }
  }
}

function rollbackArchiveWrites_(archiveSpreadsheet, sheetsToProcess) {
  for (let i = sheetsToProcess.length - 1; i >= 0; i -= 1) {
    rollbackSingleArchiveOp_(archiveSpreadsheet, sheetsToProcess[i]);
  }
}

function prepareArchiveOperations_(archiveSpreadsheet, groupedData, sortedYearMonths) {
  return sortedYearMonths.map(yearMonth => {
    const targetSheetName = 'Raw_' + yearMonth.replace('-', '');
    const targetSheet = archiveSpreadsheet.getSheetByName(targetSheetName);
    const allRows = groupedData.get(yearMonth);
    const rowsToWrite = targetSheet ? filterUnarchivedRows_(targetSheet, allRows) : allRows;
    return {
      yearMonth,
      rows: allRows,
      rowsToWrite,
      targetSheetName,
      targetSheet,
      isNewSheet: !targetSheet,
      createdSheet: false,
      writtenRows: 0,
      startRow: targetSheet ? targetSheet.getLastRow() + 1 : 2,
      currentMax: (targetSheet && typeof targetSheet.getMaxRows === 'function') ? targetSheet.getMaxRows() : 1000
    };
  });
}

function writeArchiveOperation_(archiveSpreadsheet, op) {
  if (op.rowsToWrite.length === 0) {
    return;
  }
  if (op.isNewSheet) {
    op.targetSheet = archiveSpreadsheet.insertSheet(op.targetSheetName);
    op.createdSheet = true;
    op.targetSheet.appendRow(['timestamp', 'temp', 'press', 'hum', 'flag']);
    op.currentMax = (typeof op.targetSheet.getMaxRows === 'function') ? op.targetSheet.getMaxRows() : 1000;
  }

  const requiredRows = op.startRow + op.rowsToWrite.length - 1;
  if (typeof op.targetSheet.insertRowsAfter === 'function' && op.currentMax < requiredRows) {
    op.targetSheet.insertRowsAfter(op.currentMax, requiredRows - op.currentMax);
  }
  applyArchiveTimestampFormat_(op.targetSheet, op.startRow, op.rowsToWrite.length, op.targetSheetName);
  op.targetSheet.getRange(op.startRow, 1, op.rowsToWrite.length, op.rowsToWrite[0].length).setValues(op.rowsToWrite);
  op.writtenRows = op.rowsToWrite.length;
}

function verifyArchiveOperation_(op) {
  if (op.rowsToWrite.length === 0) {
    return op.rows.length;
  }
  const verifyRangeObj = op.targetSheet.getRange(op.startRow, 1, op.rowsToWrite.length, 1);
  const verifyRange = verifyRangeObj.getValues();
  if (verifyRange.length !== op.rowsToWrite.length) {
    const error = new Error(`Verification failed for ${op.yearMonth}. Expected ${op.rowsToWrite.length} rows, got ${verifyRange.length}`);
    if (typeof logError_ === 'function') {
      logError_('data_archive', op.targetSheetName, 'verify_failed', error);
    }
    throw error;
  }
  verifyArchiveTimestampFormat_(verifyRangeObj, op.targetSheetName);
  return op.rows.length;
}

function writeToArchiveSheets_(archiveSpreadsheet, groupedData, sortedYearMonths) {
  const sheetsToProcess = prepareArchiveOperations_(archiveSpreadsheet, groupedData, sortedYearMonths);

  try {
    // Phase 2: Writes
    for (const op of sheetsToProcess) {
      writeArchiveOperation_(archiveSpreadsheet, op);
    }

    // Phase 3: Verifies (Reads)
    let totalArchived = 0;
    for (const op of sheetsToProcess) {
      totalArchived += verifyArchiveOperation_(op);
    }

    return totalArchived;
  } catch (error) {
    rollbackArchiveWrites_(archiveSpreadsheet, sheetsToProcess);
    throw error;
  }
}

function getArchiveSpreadsheets_(properties) {
  const spreadsheetIdKey = (typeof SCRIPT_PROPERTY_KEYS !== 'undefined' && SCRIPT_PROPERTY_KEYS.spreadsheetId) || 'SPREADSHEET_ID';
  const spreadsheetId = properties.getProperty(spreadsheetIdKey);

  if (!spreadsheetId) {
    const error = new Error('missing spreadsheet configuration for archive');
    if (typeof logError_ === 'function') {
      logError_('data_archive', 'Config', 'missing_spreadsheet_id', error);
    }
    throw error;
  }

  const spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  const sourceSheet = getRawDataSheet_(spreadsheet, properties);

  if (!sourceSheet) {
    const error = new Error('Source raw data sheet not found');
    if (typeof logError_ === 'function') {
      logError_('data_archive', 'SourceSheet', 'sheet_not_found', error);
    }
    throw error;
  }

  const archiveSpreadsheetIdKey = (typeof SCRIPT_PROPERTY_KEYS !== 'undefined' && SCRIPT_PROPERTY_KEYS.archiveSpreadsheetId) || 'ARCHIVE_SPREADSHEET_ID';
  const archiveSpreadsheetId = properties.getProperty(archiveSpreadsheetIdKey) || spreadsheetId;
  const archiveSpreadsheet = SpreadsheetApp.openById(archiveSpreadsheetId);

  return { sourceSheet, archiveSpreadsheet };
}

function updateDailyLastRowAfterPurge_(properties, totalArchived) {
  if (!properties || typeof totalArchived !== 'number' || totalArchived <= 0) {
    return;
  }
  const dailyLastRowKey = (typeof DAILY_AGGREGATION_PROPERTIES !== 'undefined' && DAILY_AGGREGATION_PROPERTIES.lastRow) || 'DAILY_LAST_ROW';
  const currentDailyLastRowStr = properties.getProperty(dailyLastRowKey);
  if (!currentDailyLastRowStr) {
    return;
  }
  const currentDailyLastRow = parseInt(currentDailyLastRowStr, 10);
  if (!isNaN(currentDailyLastRow)) {
    const updatedRow = Math.max(1, currentDailyLastRow - totalArchived);
    properties.setProperty(dailyLastRowKey, String(updatedRow));
  }
}

function runDataArchive_() {
  const properties = PropertiesService.getScriptProperties();
  const config = typeof getMergedConfig_ === 'function' ? getMergedConfig_() : { ARCHIVE_RETENTION_MONTHS: 2 };
  const timeoutMs = (typeof config.INGEST_LOCK_TIMEOUT_MS === 'number') ? config.INGEST_LOCK_TIMEOUT_MS : 15000;

  const lock = LockService.getScriptLock();
  const hasLockAlready = typeof lock.hasLock === 'function' ? lock.hasLock() : false;
  if (!hasLockAlready) {
    lock.waitLock(timeoutMs);
  }

  try {
    const { sourceSheet, archiveSpreadsheet } = getArchiveSpreadsheets_(properties);

    const retentionMonths = typeof config.ARCHIVE_RETENTION_MONTHS === 'number' ? config.ARCHIVE_RETENTION_MONTHS : 2;
    const now = new Date();
    const thresholdDate = getArchiveThresholdDate_(now, retentionMonths);

    const lastRow = sourceSheet.getLastRow();
    if (lastRow < 2) {
      return { status: 'skipped', reason: 'no_data' };
    }

    const maxRowsToRead = lastRow - 1;
    const values = sourceSheet.getRange(2, 1, maxRowsToRead, sourceSheet.getLastColumn()).getValues();

    const groupedData = groupDataForArchive_(values, thresholdDate);

    if (groupedData.size === 0) {
      return { status: 'skipped', reason: 'no_target_data', thresholdDate: thresholdDate.toISOString() };
    }

    const sortedYearMonths = Array.from(groupedData.keys()).sort();
    const totalArchived = writeToArchiveSheets_(archiveSpreadsheet, groupedData, sortedYearMonths);

    // Purge: groupDataForArchive_ により RawData の先頭（Row 2）から連続する
    // 古いデータ行（prefix）のみがアーカイブ対象として抽出されていることが保証されているため、
    // deleteRows(2, totalArchived) により新しいデータを誤って巻き込むことなく安全にパージ可能。
    if (totalArchived > 0) {
      sourceSheet.deleteRows(2, totalArchived);
      updateDailyLastRowAfterPurge_(properties, totalArchived);
    }

    return {
      status: 'success',
      archivedRows: totalArchived,
      monthsArchived: sortedYearMonths,
      thresholdDate: thresholdDate.toISOString()
    };
  } finally {
    if (!hasLockAlready) {
      lock.releaseLock();
    }
  }
}

function getArchiveThresholdDate_(dateInput, retentionMonths) {
  const jstTime = new Date(dateInput.getTime() + 9 * 60 * 60 * 1000);
  let year = jstTime.getUTCFullYear();
  let month = jstTime.getUTCMonth(); // 0-indexed

  month -= (retentionMonths - 1);

  while (month < 0) {
    month += 12;
    year -= 1;
  }

  // Return UTC Date that equals to year-month-01 00:00:00 JST
  return new Date(Date.UTC(year, month, 1, -9, 0, 0, 0));
}

/**
 * RawData シートの先頭（Row 2）から走査し、
 * 閾値日時（thresholdDate）より前の「連続した古いデータ区間（prefix）」のみを月別にグループ化します。
 *
 * 【設計上の不変条件と deleteRows(2, totalArchived) が安全な理由】
 * 1. RawData は Ingest.gs において GAS サーバー時刻（now = new Date()）を LockService 排他制御下で
 *    appendRow するため、設計上「時系列昇順かつ追記専用（chronological append-only）」です。
 * 2. 本関数は先頭（Row 2 = values[0]）から 1 行ずつ走査し、以下のいずれかで即時 break（走査中断）します:
 *    - タイムスタンプの欠損または無効値（先頭からの連続性が保証できないため安全終了）
 *    - 時系列の逆転（万一データ順序が崩れていた場合、新しいデータ以降を巻き込まないよう安全終了）
 *    - 閾値日時に到達（最新データ側に到達したため終了）
 * 3. したがって、抽出される全行数（totalArchived）は「Row 2 から連続して存在する厳密に totalArchived 行」
 *    と完全に一致し、後続の deleteRows(2, totalArchived) で新しいデータが削除されるリスクは構造上排除されます。
 */
function groupDataForArchive_(values, thresholdDate) {
  const grouped = new Map();
  let previousTimestampMs = -Infinity;

  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    const timestamp = row[0];

    // 1. タイムスタンプ欠損ガード: 連続性が保証できないため走査を終了
    if (!timestamp) {
      break;
    }

    let dateObj;
    if (Object.prototype.toString.call(timestamp) === '[object Date]') {
      dateObj = timestamp;
    } else {
      dateObj = new Date(timestamp);
    }

    const timeMs = dateObj.getTime();

    // 2. 不正日付ガード: タイムスタンプが無効な場合は走査を終了
    if (isNaN(timeMs)) {
      break;
    }

    // 3. 時系列逆転ガード: 万一データ順序が崩れている場合、新しいデータを巻き込まないよう安全終了
    if (timeMs < previousTimestampMs) {
      break;
    }
    previousTimestampMs = timeMs;

    // 4. 閾値到達ガード: 保持期間内のデータに達した時点で走査を終了
    if (timeMs >= thresholdDate.getTime()) {
      break;
    }

    let yearMonth = '';
    if (typeof formatYearMonthTokyo_ === 'function') {
      yearMonth = formatYearMonthTokyo_(dateObj);
    } else {
      const tokyoTime = new Date(timeMs + 9 * 60 * 60 * 1000);
      const year = tokyoTime.getUTCFullYear();
      const monthStr = String(tokyoTime.getUTCMonth() + 1).padStart(2, '0');
      yearMonth = `${year}-${monthStr}`;
    }

    if (!grouped.has(yearMonth)) {
      grouped.set(yearMonth, []);
    }
    grouped.get(yearMonth).push(row);
  }

  return grouped;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    archiveOldData,
    updateDailyLastRowAfterPurge_,
    applyArchiveTimestampFormat_,
    verifyArchiveTimestampFormat_,
    buildArchiveRowKey_,
    filterUnarchivedRows_,
    rollbackSingleArchiveOp_,
    rollbackArchiveWrites_,
    prepareArchiveOperations_,
    writeArchiveOperation_,
    verifyArchiveOperation_,
    writeToArchiveSheets_,
    getArchiveSpreadsheets_,
    runDataArchive_,
    getArchiveThresholdDate_,
    groupDataForArchive_
  };
}
