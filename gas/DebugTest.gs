/**
 * DebugTest.gs
 *
 * GAS エディタの「実行」ボタンからワンクリックで手動動作検証を行えるデバッグ用テスト関数群。
 * Webhook 実行時のエラー原因特定や QuickChart URL の文字長（LINE 2,000文字制限）検証に使用します。
 */

/**
 * アラート通知制御ロジック（evaluateAlertDecision_）の単体手動検証関数。
 * GAS エディタで本関数を選択して「実行」をクリックしてください。
 * スヌーズ中、クールダウン中、正常値、閾値超過時、異常値ガード、1日上限到達の各ケースをシミュレート検証します。
 */
function debugTest_checkAlertLogic() {
  Logger.log('=== [DEBUG TEST] checkAlertLogic 開始 ===');
  try {
    const now = Date.now();
    const todayJst = typeof getJstDateString_ === 'function' ? getJstDateString_(now) : new Date().toISOString().slice(0, 10);

    const testCases = [
      {
        name: 'ケース1: 正常域 (25.0℃ / 50%)',
        params: {
          temp: 25.0,
          hum: 50.0,
          press: 1013.2,
          isOverThreshold: false,
          nowMs: now,
          snoozeUntil: null,
          lastSentTime: null,
          dailyAlertInfo: null
        },
        expectedShouldAlert: false,
        expectedReason: 'normal'
      },
      {
        name: 'ケース2: センサー異常値ガード (60.0℃ / 50%)',
        params: {
          temp: 60.0,
          hum: 50.0,
          press: 1013.2,
          isOverThreshold: true,
          nowMs: now,
          snoozeUntil: null,
          lastSentTime: null,
          dailyAlertInfo: null
        },
        expectedShouldAlert: false,
        expectedReason: 'sensor_anomaly'
      },
      {
        name: 'ケース3: 警戒閾値超過・初回 (31.0℃ / 75%)',
        params: {
          temp: 31.0,
          hum: 75.0,
          press: 1013.2,
          isOverThreshold: true,
          nowMs: now,
          snoozeUntil: null,
          lastSentTime: null,
          dailyAlertInfo: null
        },
        expectedShouldAlert: true,
        expectedReason: 'alert_triggered'
      },
      {
        name: 'ケース4: SNOOZE有効期間中 (31.0℃ / 75%)',
        params: {
          temp: 31.0,
          hum: 75.0,
          press: 1013.2,
          isOverThreshold: true,
          nowMs: now,
          snoozeUntil: now + 3600000,
          lastSentTime: null,
          dailyAlertInfo: null
        },
        expectedShouldAlert: false,
        expectedReason: 'snooze_active'
      },
      {
        name: 'ケース5: 1hクールダウン中 (前回送信から30分後)',
        params: {
          temp: 31.0,
          hum: 75.0,
          press: 1013.2,
          isOverThreshold: true,
          nowMs: now,
          snoozeUntil: null,
          lastSentTime: now - 30 * 60 * 1000,
          dailyAlertInfo: { date: todayJst, count: 1 }
        },
        expectedShouldAlert: false,
        expectedReason: 'cooldown_active'
      },
      {
        name: 'ケース6: 1日上限到達 (当日送信回数5回)',
        params: {
          temp: 31.0,
          hum: 75.0,
          press: 1013.2,
          isOverThreshold: true,
          nowMs: now,
          snoozeUntil: null,
          lastSentTime: now - 70 * 60 * 1000,
          dailyAlertInfo: { date: todayJst, count: 5 }
        },
        expectedShouldAlert: false,
        expectedReason: 'daily_limit_reached'
      }
    ];

    let passedCount = 0;
    for (let i = 0; i < testCases.length; i += 1) {
      const tc = testCases[i];
      const result = evaluateAlertDecision_(tc.params);
      const isPassed = (result.shouldAlert === tc.expectedShouldAlert) && (result.reason === tc.expectedReason);
      if (isPassed) {
        passedCount += 1;
        Logger.log(`✅ [PASS] ${tc.name} => shouldAlert: ${result.shouldAlert}, reason: '${result.reason}'`);
      } else {
        Logger.log(`❌ [FAIL] ${tc.name} => 期待値: { shouldAlert: ${tc.expectedShouldAlert}, reason: '${tc.expectedReason}' }, 実際: { shouldAlert: ${result.shouldAlert}, reason: '${result.reason}' }`);
      }
    }

    Logger.log(`=== checkAlertLogic 完了: ${passedCount}/${testCases.length} ケース合格 ===`);
  } catch (err) {
    Logger.log('❌ checkAlertLogic 実行時エラー: ' + (err && err.message ? err.message : String(err)));
    console.error('debugTest_checkAlertLogic failed:', err);
  }
}

function getTestTargetSheet_(spreadsheet, properties, sheetNameKey) {
  if (typeof getRawDataSheet_ === 'function') {
    return getRawDataSheet_(spreadsheet, properties) || spreadsheet.getActiveSheet();
  }
  const sheetName = properties.getProperty(sheetNameKey) || 'RawData';
  return spreadsheet.getSheetByName(sheetName) ||
    spreadsheet.getSheetByName('2026') ||
    spreadsheet.getSheetByName('DATA') ||
    spreadsheet.getActiveSheet();
}

function logDebugTestError_(funcName, err) {
  const message = err && err.message ? err.message : String(err);
  const stack = err && err.stack ? err.stack : 'スタック情報なし';
  const safeMessage = typeof maskSecret_ === 'function' ? maskSecret_(message) : message;
  const safeStack = typeof maskSecret_ === 'function' ? maskSecret_(stack) : stack;
  Logger.log('❌ エラー発生: ' + safeMessage);
  Logger.log('エラー詳細: ' + safeStack);
  console.error(funcName + ' failed:', safeMessage);
}

function getDebugChartTargetSheet_(properties) {
  const spreadsheetIdKey = (typeof SCRIPT_PROPERTY_KEYS !== 'undefined' && SCRIPT_PROPERTY_KEYS.spreadsheetId) || 'SPREADSHEET_ID';
  const sheetNameKey = (typeof SCRIPT_PROPERTY_KEYS !== 'undefined' && SCRIPT_PROPERTY_KEYS.sheetName) || 'SHEET_NAME';

  const spreadsheetId = properties.getProperty(spreadsheetIdKey);
  if (!spreadsheetId) {
    Logger.log('❌ スクリプトプロパティ SPREADSHEET_ID が設定されていません。');
    return null;
  }

  const spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  const sheet = getTestTargetSheet_(spreadsheet, properties, sheetNameKey);
  if (!sheet) {
    Logger.log('❌ 探索可能なデータシートが見つかりません。');
    return null;
  }
  return sheet;
}

/**
 * QuickChart グラフ URL 生成ロジック（buildQuickChartUrl）の単体手動検証関数。
 * GAS エディタで本関数を選択して「実行」をクリックしてください。
 */
function debugTest_buildQuickChartUrl() {
  Logger.log('=== [DEBUG TEST] buildQuickChartUrl 開始 ===');
  try {
    const properties = PropertiesService.getScriptProperties();
    const sheet = getDebugChartTargetSheet_(properties);
    if (!sheet) {
      return;
    }

    const lastRow = sheet.getLastRow();
    Logger.log('対象シート名: ' + sheet.getName());
    Logger.log('シート最終行番号: ' + lastRow);

    if (lastRow < 2) {
      Logger.log('⚠️ データ行が存在しません（ヘッダーのみまたは空）。');
    }

    const startTime = Date.now();
    const chartUrl = buildQuickChartUrl(sheet);
    const elapsedMs = Date.now() - startTime;

    if (!chartUrl) {
      Logger.log('⚠️ buildQuickChartUrl の結果: null (描画可能なデータが不足しています)');
      return;
    }

    const urlLength = chartUrl.length;
    Logger.log('✅ QuickChart URL 生成成功 (所要時間: ' + elapsedMs + ' ms)');
    Logger.log('生成 URL: ' + chartUrl);
    Logger.log('URL 文字数: ' + urlLength + ' 文字 / 2,000文字制限');

    if (urlLength <= 2000) {
      Logger.log('🎉 判定: LINE Messaging API の 2,000 文字制限をクリアしています (残り許容: ' + (2000 - urlLength) + ' 文字)');
    } else {
      Logger.log('❌ 警告: LINE Messaging API の 2,000 文字制限を超過しています！ (+ ' + (urlLength - 2000) + ' 文字)');
    }
  } catch (err) {
    logDebugTestError_('debugTest_buildQuickChartUrl', err);
  }
}

/**
 * LINE Webhook「TRENDS / グラフ」受信時の擬似シミュレーションテスト関数。
 * 実際の LINE 送信を行わずに応答メッセージオブジェクトの構造を検証します。
 */
function debugTest_handleLineWebhook_Trends() {
  Logger.log('=== [DEBUG TEST] LINE Webhook TRENDS 応答テスト開始 ===');
  try {
    const messages = buildGraphMessage_();
    Logger.log('生成されたメッセージ数: ' + messages.length);
    Logger.log('メッセージ内容:\n' + JSON.stringify(messages, null, 2));

    if (messages.length > 0 && messages[0].type === 'image') {
      const imgMsg = messages[0];
      Logger.log('✅ 正常な image メッセージが生成されました。');
      Logger.log('originalContentUrl 長: ' + (imgMsg.originalContentUrl ? imgMsg.originalContentUrl.length : 0));
      Logger.log('previewImageUrl 長: ' + (imgMsg.previewImageUrl ? imgMsg.previewImageUrl.length : 0));
    } else if (messages.length > 0 && messages[0].type === 'text') {
      Logger.log('ℹ️ フォールバックテキストメッセージが返却されました: ' + messages[0].text);
    } else {
      Logger.log('⚠️ 予期しないメッセージ形式です。');
    }
  } catch (err) {
    logDebugTestError_('debugTest_handleLineWebhook_Trends', err);
  }
}

function getDebugArchiveSourceSheet_(properties) {
  const spreadsheetIdKey = (typeof SCRIPT_PROPERTY_KEYS !== 'undefined' && SCRIPT_PROPERTY_KEYS.spreadsheetId) || 'SPREADSHEET_ID';
  const spreadsheetId = properties.getProperty(spreadsheetIdKey);

  if (!spreadsheetId) {
    Logger.log('❌ スクリプトプロパティ SPREADSHEET_ID が設定されていません。');
    return null;
  }

  const spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  const sourceSheet = getRawDataSheet_(spreadsheet, properties);

  if (!sourceSheet) {
    Logger.log('❌ 探索可能な生データシートが見つかりません。');
    return null;
  }
  return sourceSheet;
}

/**
 * DataArchive（生データアーカイブ）の月次バッチ処理をシミュレートするドライラン関数。
 * 実際の行削除や新規シートへの書き込みは行わず、対象件数と処理内容をログに出力します。
 */
function debugTest_runDataArchiveDryRun() {
  Logger.log('=== [DEBUG TEST] DataArchive Dry-Run 開始 ===');
  try {
    const properties = PropertiesService.getScriptProperties();
    const sourceSheet = getDebugArchiveSourceSheet_(properties);
    if (!sourceSheet) {
      return;
    }

    const lastRow = sourceSheet.getLastRow();
    Logger.log('対象シート名: ' + sourceSheet.getName());
    Logger.log('シート最終行番号: ' + lastRow);

    if (lastRow < 2) {
      Logger.log('⚠️ データ行が存在しません。');
      return;
    }

    const config = typeof getMergedConfig_ === 'function' ? getMergedConfig_() : { ARCHIVE_RETENTION_MONTHS: 2 };
    const retentionMonths = config.ARCHIVE_RETENTION_MONTHS || 2;
    const now = new Date();

    const thresholdDate = getArchiveThresholdDate_(now, retentionMonths);

    Logger.log(`基準日 (現在): ${now.toISOString()} / 退避基準閾値: ${thresholdDate.toISOString()} (左記より前のデータをアーカイブ)`);

    const values = sourceSheet.getRange(2, 1, lastRow - 1, sourceSheet.getLastColumn()).getValues();
    const groupedData = groupDataForArchive_(values, thresholdDate);

    if (groupedData.size === 0) {
      Logger.log('ℹ️ アーカイブ対象となるデータはありませんでした。');
      return;
    }

    let totalArchived = 0;
    const sortedYearMonths = Array.from(groupedData.keys()).sort();
    Logger.log(`\nアーカイブ対象年月: ${sortedYearMonths.join(', ')}`);

    for (let i = 0; i < sortedYearMonths.length; i++) {
      const ym = sortedYearMonths[i];
      const rows = groupedData.get(ym);
      totalArchived += rows.length;
      Logger.log(` - 年月 [${ym}]: ${rows.length} 行をシート [Raw_${ym.replace('-', '')}] に退避予定`);
    }

    Logger.log(`\n✅ ドライラン完了: 合計 ${totalArchived} 行のデータがアーカイブ・削除対象です。 (実際の変更は行っていません)`);
  } catch (err) {
    logDebugTestError_('debugTest_runDataArchiveDryRun', err);
  }
}

/**
 * スクリプトプロパティ（ERROR_LOG_ENTRIES）に記録されたエラーログ一覧を表示するデバッグ関数。
 * GAS エディタで本関数を選択して「実行」をクリックしてください。
 */
function debugTest_showErrorLogs() {
  Logger.log('=== [DEBUG TEST] showErrorLogs 開始 ===');
  try {
    const entries = typeof getErrorLogEntries_ === 'function' ? getErrorLogEntries_() : [];
    if (!entries || entries.length === 0) {
      Logger.log('ℹ️ 記録されているエラーログはありません（正常）。');
      return;
    }

    Logger.log(`合計 ${entries.length} 件のエラーログが記録されています:\n`);
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      Logger.log(`[#${i + 1}] 時刻: ${entry.timestamp} | 操作: ${entry.operation} | 対象: ${entry.target} | エラーコード: ${entry.errorCode}`);
      Logger.log(`     詳細メッセージ: ${entry.message}\n`);
    }
  } catch (err) {
    logDebugTestError_('debugTest_showErrorLogs', err);
  }
}

/**
 * スクリプトプロパティ（ERROR_LOG_ENTRIES）に記録されたエラーログを全消去するデバッグ関数。
 * GAS エディタで本関数を選択して「実行」をクリックしてください。
 */
function debugTest_clearErrorLogs() {
  Logger.log('=== [DEBUG TEST] clearErrorLogs 開始 ===');
  try {
    if (typeof clearErrorLog_ === 'function') {
      clearErrorLog_();
      Logger.log('✅ エラーログをすべて消去しました。');
    } else {
      PropertiesService.getScriptProperties().deleteProperty('ERROR_LOG_ENTRIES');
      Logger.log('✅ エラーログプロパティを消去しました。');
    }
  } catch (err) {
    logDebugTestError_('debugTest_clearErrorLogs', err);
  }
}

/**
 * センサーデータ書き込み（Ingest）を手動シミュレート検証するデバッグ関数。
 * 有効な API トークンとダミー測定値で checkAndAppendMeasurement_ を実行し、
 * シートへの追記および監視更新が正常に行われるか検証します。
 * GAS エディタで本関数を選択して「実行」をクリックしてください。
 */
function debugTest_simulateSensorPost() {
  Logger.log('=== [DEBUG TEST] simulateSensorPost 開始 ===');
  try {
    const properties = PropertiesService.getScriptProperties();
    const tokenKey = (typeof SCRIPT_PROPERTY_KEYS !== 'undefined' && SCRIPT_PROPERTY_KEYS.apiToken) || 'API_TOKEN';
    const apiToken = properties.getProperty(tokenKey);

    if (!apiToken) {
      Logger.log('❌ スクリプトプロパティ API_TOKEN が未設定です。');
      return;
    }

    const testPayload = {
      api_version: 1,
      token: apiToken,
      temp: 24.5,
      press: 1012.3,
      hum: 55.8
    };

    const logPayload = {
      ...testPayload,
      token: '[REDACTED]'
    };

    Logger.log('テスト用ペイロード: ' + JSON.stringify(logPayload));

    const startTime = Date.now();
    const appended = checkAndAppendMeasurement_(testPayload, properties);
    const elapsedMs = Date.now() - startTime;

    if (appended) {
      Logger.log(`✅ センサーデータ書き込み成功 (所要時間: ${elapsedMs} ms)`);
      const spreadsheetIdKey = (typeof SCRIPT_PROPERTY_KEYS !== 'undefined' && SCRIPT_PROPERTY_KEYS.spreadsheetId) || 'SPREADSHEET_ID';
      const spreadsheetId = properties.getProperty(spreadsheetIdKey);
      if (spreadsheetId) {
        const spreadsheet = SpreadsheetApp.openById(spreadsheetId);
        const targetSheet = getTestTargetSheet_(spreadsheet, properties, 'SHEET_NAME');
        if (targetSheet) {
          Logger.log(`シート名 [${targetSheet.getName()}] の最終行番号: ${targetSheet.getLastRow()}`);
        }
      }
    } else {
      Logger.log(`ℹ️ 重複測定値判定によりシート追記はスキップされました（直近180秒以内に同値が存在 / 所要時間: ${elapsedMs} ms）`);
    }
  } catch (err) {
    logDebugTestError_('debugTest_simulateSensorPost', err);
  }
}

/**
 * 生データシートの最古・最新日時を取得する補助関数。
 * @param {GoogleAppsScript.Spreadsheet.Sheet} rawSheet
 * @param {number} rawRows
 * @return {{oldest: string, latest: string}}
 */
function getRawSheetTimestampRange_(rawSheet, rawRows) {
  if (!rawSheet || rawRows < 2) {
    return { oldest: 'なし', latest: 'なし' };
  }
  const firstValues = rawSheet.getRange(2, 1, 1, 1).getValues();
  const lastValues = rawSheet.getRange(rawRows, 1, 1, 1).getValues();
  const firstTs = (firstValues && firstValues[0]) ? firstValues[0][0] : null;
  const lastTs = (lastValues && lastValues[0]) ? lastValues[0][0] : null;
  return {
    oldest: firstTs ? String(firstTs) : 'なし',
    latest: lastTs ? String(lastTs) : 'なし'
  };
}

function getSheetRowCount_(spreadsheet, sheetName) {
  const sheet = spreadsheet.getSheetByName(sheetName);
  return sheet ? sheet.getLastRow() : 0;
}

function getLifecycleThresholdDate_() {
  const config = typeof getMergedConfig_ === 'function' ? getMergedConfig_() : null;
  const retentionMonths = (config && typeof config.ARCHIVE_RETENTION_MONTHS === 'number') ? config.ARCHIVE_RETENTION_MONTHS : 2;
  return typeof getArchiveThresholdDate_ === 'function' ? getArchiveThresholdDate_(new Date(), retentionMonths) : null;
}

function logLifecycleProperties_(properties, thresholdDate) {
  Logger.log('【スクリプトプロパティ】');
  Logger.log(` - DAILY_LAST_ROW: ${properties.getProperty('DAILY_LAST_ROW') || '未設定'}`);
  Logger.log(` - MONTHLY_LAST_ROW: ${properties.getProperty('MONTHLY_LAST_ROW') || '未設定'}`);
  Logger.log(` - ARCHIVE_RETENTION_MONTHS: ${properties.getProperty('ARCHIVE_RETENTION_MONTHS') || '2 (既定)'}`);
  Logger.log(` - ARCHIVE_SPREADSHEET_ID: ${properties.getProperty('ARCHIVE_SPREADSHEET_ID') || 'メインと同一'}`);
  if (thresholdDate) {
    Logger.log(` - 次回アーカイブ対象閾値: ${thresholdDate.toISOString()} 以前のデータ`);
  }
}

/**
 * データライフサイクルの稼働状態（各シートの行数・期間、プロパティ、次回アーカイブ閾値日時）
 * を一括診断・ログ出力するデバッグ関数。
 * GAS エディタで本関数を選択して「実行」をクリックしてください。
 * @return {Object|null}
 */
function debugTest_showDataLifecycleStatus() {
  Logger.log('=== [DEBUG TEST] showDataLifecycleStatus 開始 ===');
  try {
    const properties = PropertiesService.getScriptProperties();
    const spreadsheetIdKey = (typeof SCRIPT_PROPERTY_KEYS !== 'undefined' && SCRIPT_PROPERTY_KEYS.spreadsheetId) || 'SPREADSHEET_ID';
    const spreadsheetId = properties.getProperty(spreadsheetIdKey);
    if (!spreadsheetId) {
      Logger.log('❌ スクリプトプロパティ SPREADSHEET_ID が未設定です。');
      return null;
    }

    const spreadsheet = SpreadsheetApp.openById(spreadsheetId);
    const rawSheet = getRawDataSheet_(spreadsheet, properties);
    const rawRows = rawSheet ? rawSheet.getLastRow() : 0;
    const rawSheetName = rawSheet ? rawSheet.getName() : '未検出';
    const { oldest, latest } = getRawSheetTimestampRange_(rawSheet, rawRows);

    const dailySheetName = (typeof DAILY_SHEET_NAME !== 'undefined') ? DAILY_SHEET_NAME : 'Daily';
    const monthlySheetName = (typeof MONTHLY_TARGET_SHEET_NAME !== 'undefined') ? MONTHLY_TARGET_SHEET_NAME : 'Monthly';

    const dailyRows = getSheetRowCount_(spreadsheet, dailySheetName);
    const monthlyRows = getSheetRowCount_(spreadsheet, monthlySheetName);
    const thresholdDate = getLifecycleThresholdDate_();

    Logger.log(`【生データシート (${rawSheetName})】`);
    Logger.log(` - 総行数: ${rawRows} 行 (データ: ${Math.max(0, rawRows - 1)} 件)`);
    Logger.log(` - 最古データ日時: ${oldest}`);
    Logger.log(` - 最新データ日時: ${latest}`);

    Logger.log(`【日次集計シート (${dailySheetName})】総行数: ${dailyRows} 行 (集計日: ${Math.max(0, dailyRows - 1)} 日分)`);
    Logger.log(`【月次集計シート (${monthlySheetName})】総行数: ${monthlyRows} 行 (集計月: ${Math.max(0, monthlyRows - 1)} ヶ月分)`);

    logLifecycleProperties_(properties, thresholdDate);

    return {
      rawRows,
      dailyRows,
      monthlyRows,
      dailyLastRow: properties.getProperty('DAILY_LAST_ROW'),
      monthlyLastRow: properties.getProperty('MONTHLY_LAST_ROW'),
      thresholdDate: thresholdDate ? thresholdDate.toISOString() : null
    };
  } catch (err) {
    logDebugTestError_('debugTest_showDataLifecycleStatus', err);
    return null;
  }
}

function classifyTimestampCellMismatch_(rawVal, displayVal) {
  if (Object.prototype.toString.call(rawVal) !== '[object Date]') {
    return 'invalid_type';
  }
  if (isNaN(rawVal.getTime())) {
    return 'invalid_date';
  }
  const expectedDisplayRegex = (typeof TIMESTAMP_DISPLAY_REGEX !== 'undefined' && TIMESTAMP_DISPLAY_REGEX) || /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
  if (!expectedDisplayRegex.test(displayVal)) {
    return 'format_mismatch';
  }
  return null;
}

function collectTimestampFormatMismatches_(sheet) {
  const numRows = sheet.getLastRow() - 1;
  const colRange = sheet.getRange(2, 1, numRows, 1);
  const values = colRange.getValues();
  const displayValues = typeof colRange.getDisplayValues === 'function' ? colRange.getDisplayValues() : [];
  const numberFormats = typeof colRange.getNumberFormats === 'function' ? colRange.getNumberFormats() : [];

  const mismatches = [];

  for (let i = 0; i < values.length; i += 1) {
    const rawVal = values[i][0];
    const displayVal = (displayValues[i] && displayValues[i][0] !== undefined) ? String(displayValues[i][0]) : String(rawVal || '');
    const reason = classifyTimestampCellMismatch_(rawVal, displayVal);
    if (!reason) {
      continue;
    }
    const numFmt = (numberFormats[i] && numberFormats[i][0] !== undefined) ? String(numberFormats[i][0]) : '(unknown)';
    const valueType = Object.prototype.toString.call(rawVal) === '[object Date]' ? 'Date' : typeof rawVal;
    mismatches.push({ row: i + 2, display: displayVal, type: valueType, numberFormat: numFmt, reason });
  }

  return { totalRows: numRows, mismatchCount: mismatches.length, mismatches };
}

/**
 * 生データシート A 列（日時）の表示形式・内部型を検査する読み取り専用の診断関数。
 * データや書式の変更は一切行わず、YYYY-MM-DD HH:MM:SS 以外の形式になっている行をログ出力します。
 * GAS エディタで本関数を選択して「実行」をクリックしてください。
 * @return {Object|null}
 */
function debugTest_inspectRawDataTimestampFormats() {
  Logger.log('=== [DEBUG TEST] inspectRawDataTimestampFormats 開始 ===');
  try {
    const properties = PropertiesService.getScriptProperties();
    const sheet = getDebugArchiveSourceSheet_(properties);
    if (!sheet) {
      return null;
    }

    const lastRow = sheet.getLastRow();
    Logger.log(`対象シート名: ${sheet.getName()} (総行数: ${lastRow})`);
    if (lastRow < 2) {
      Logger.log('ℹ️ データ行が存在しません。');
      return { totalRows: 0, mismatchCount: 0, mismatches: [] };
    }

    const summary = collectTimestampFormatMismatches_(sheet);
    Logger.log(`検査行数: ${summary.totalRows} 件 / フォーマット不一致: ${summary.mismatchCount} 件`);
    const previewCount = Math.min(summary.mismatches.length, 50);
    for (let i = 0; i < previewCount; i += 1) {
      const m = summary.mismatches[i];
      Logger.log(` - 行 ${m.row}: 表示="${m.display}" | 内部型=${m.type} | 理由=${m.reason} | numberFormat="${m.numberFormat}"`);
    }
    if (summary.mismatches.length > 50) {
      Logger.log(` ...他 ${summary.mismatches.length - 50} 件（先頭50件のみ表示）`);
    }

    return summary;
  } catch (err) {
    logDebugTestError_('debugTest_inspectRawDataTimestampFormats', err);
    return null;
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    getTestTargetSheet_,
    logDebugTestError_,
    getDebugChartTargetSheet_,
    getDebugArchiveSourceSheet_,
    getRawSheetTimestampRange_,
    getSheetRowCount_,
    getLifecycleThresholdDate_,
    logLifecycleProperties_,
    debugTest_checkAlertLogic,
    debugTest_buildQuickChartUrl,
    debugTest_handleLineWebhook_Trends,
    debugTest_runDataArchiveDryRun,
    debugTest_showErrorLogs,
    debugTest_clearErrorLogs,
    debugTest_simulateSensorPost,
    debugTest_showDataLifecycleStatus,
    classifyTimestampCellMismatch_,
    collectTimestampFormatMismatches_,
    debugTest_inspectRawDataTimestampFormats
  };
}
