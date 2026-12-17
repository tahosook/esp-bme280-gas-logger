/**
 * tests/triggersAndDebug.test.js
 *
 * SetupTriggers および DebugTest ハンドラの単体テストスイート
 */

const { setupGasGlobals } = require('./helpers/mockGasEnvironment');

describe('SetupTriggers & DebugTest Handlers', () => {
  let env;

  beforeEach(() => {
    env = setupGasGlobals();
  });

  test('setupAllTriggers: トリガーを正しく登録し重複登録を防止する', () => {
    setupAllTriggers();
    expect(env.triggers.length).toBe(3);

    const dailyTrigger = env.triggers.find(t => t.handlerFunction === 'aggregateDaily');
    const monthlyTrigger = env.triggers.find(t => t.handlerFunction === 'aggregateMonthly');
    const watchdogTrigger = env.triggers.find(t => t.handlerFunction === 'checkWatchdog');

    expect(dailyTrigger).toMatchObject({ everyDays: 1, hour: 2, minute: 0, timezone: 'Asia/Tokyo' });
    expect(monthlyTrigger).toMatchObject({ monthDay: 1, hour: 3, minute: 0, timezone: 'Asia/Tokyo' });
    expect(monthlyTrigger.hour).toBeGreaterThan(dailyTrigger.hour);
    expect(watchdogTrigger).toMatchObject({ everyHours: 1 });

    setupAllTriggers();
    expect(env.triggers.length).toBe(3);
  });

  test('DebugTest: debugTest_checkAlertLogic / buildQuickChartUrl / handleLineWebhook_Trends が正常終了する', () => {
    for (let i = 0; i < 50; i++) {
      env.dataRows.push([new Date(Date.now() - (50 - i) * 5 * 60 * 1000), 24.0, 1012.0, 55.0, '']);
    }

    expect(() => debugTest_checkAlertLogic()).not.toThrow();
    expect(() => debugTest_buildQuickChartUrl()).not.toThrow();
    expect(() => debugTest_handleLineWebhook_Trends()).not.toThrow();
  });

  test('DebugTest: debugTest_inspectRawDataTimestampFormats が文字列・無効なDate・表示形式不一致を検出する', () => {
    const emptyResult = debugTest_inspectRawDataTimestampFormats();
    expect(emptyResult).toEqual({ totalRows: 0, mismatchCount: 0, mismatches: [] });

    const sheet = SpreadsheetApp.openById('test-spreadsheet-id').getSheetByName('DATA');
    sheet.getRange(2, 1).setNumberFormat('yyyy-MM-dd HH:mm:ss');
    env.dataRows.push([new Date('2026-12-03T10:56:00Z'), 19.7, 1006.7, 61.1, '']);
    env.dataRows.push([new Date('2026-12-03T10:57:13Z'), 19.78, 1006.75, 61.13, '']);
    sheet.getRange(4, 1).setNumberFormat('yyyy-MM-dd HH:mm:ss');
    env.dataRows.push(['2026-12-03 19:58:00', 19.8, 1006.8, 61.2, '']);
    sheet.getRange(5, 1).setNumberFormat('yyyy-MM-dd HH:mm:ss');
    env.dataRows.push([new Date('invalid-date'), 19.9, 1006.9, 61.3, '']);

    const result = debugTest_inspectRawDataTimestampFormats();
    expect(result.totalRows).toBe(4);
    expect(result.mismatchCount).toBe(3);
    expect(result.mismatches[0]).toMatchObject({
      row: 3,
      display: '2026/12/03 19:57:13',
      type: 'Date',
      reason: 'format_mismatch'
    });
    expect(result.mismatches[1]).toMatchObject({
      row: 4,
      display: '2026-12-03 19:58:00',
      type: 'string',
      reason: 'invalid_type'
    });
    expect(result.mismatches[2]).toMatchObject({
      row: 5,
      type: 'Date',
      reason: 'invalid_date'
    });
  });

  test('DebugTest: debugTest_showErrorLogs / debugTest_clearErrorLogs / debugTest_simulateSensorPost が正常動作する', () => {
    expect(() => debugTest_showErrorLogs()).not.toThrow();

    suppressConsoleError(() => {
      logError_('test_op', 'test_target', 'test_code', new Error('test error'));
    });
    expect(() => debugTest_showErrorLogs()).not.toThrow();

    expect(() => debugTest_clearErrorLogs()).not.toThrow();
    expect(getErrorLogEntries_().length).toBe(0);

    env.propertiesStore.delete('API_TOKEN');
    expect(() => debugTest_simulateSensorPost()).not.toThrow();

    env.propertiesStore.set('API_TOKEN', 'valid-test-token');
    const logCountBefore = env.logEntries.length;
    expect(() => debugTest_simulateSensorPost()).not.toThrow();

    const newLogs = env.logEntries.slice(logCountBefore);
    const hasRawToken = newLogs.some(log => typeof log === 'string' && log.includes('valid-test-token'));
    const hasRedactedToken = newLogs.some(log => typeof log === 'string' && log.includes('[REDACTED]'));
    expect(hasRawToken).toBe(false);
    expect(hasRedactedToken).toBe(true);

    expect(() => debugTest_simulateSensorPost()).not.toThrow();

    const origOpen = SpreadsheetApp.openById;
    SpreadsheetApp.openById = () => { throw new Error('spreadsheet open failed with token valid-test-token'); };
    const errLogCountBefore = env.logEntries.length;
    suppressConsoleError(() => {
      expect(() => debugTest_simulateSensorPost()).not.toThrow();
    });
    const errLogs = env.logEntries.slice(errLogCountBefore);
    expect(errLogs.some(log => typeof log === 'string' && log.includes('valid-test-token'))).toBe(false);
    SpreadsheetApp.openById = origOpen;
  });

  test('SetupTriggers: testLineBotConnection / authorizeUrlFetch が正常実行される', () => {
    env.propertiesStore.set('LINE_CHANNEL_SECRET', 'test-sec');
    env.propertiesStore.set('LINE_CHANNEL_ACCESS_TOKEN', 'test-tok');
    env.propertiesStore.set('LINE_USER_ID', 'user-123');

    expect(() => testLineBotConnection()).not.toThrow();
    expect(() => authorizeUrlFetch()).not.toThrow();
  });

  test('SetupTriggers: checkTriggerStatus が登録済みトリガー一覧を正しく返却・ログ出力する', () => {
    const emptyStatus = checkTriggerStatus();
    expect(emptyStatus).toEqual([]);
    expect(env.logEntries.some(log => typeof log === 'string' && log.includes('登録されているトリガーはありません'))).toBe(true);

    setupAllTriggers();
    const status = checkTriggerStatus();
    expect(status.length).toBe(3);
    expect(status.map(s => s.handler)).toEqual(
      expect.arrayContaining(['aggregateDaily', 'aggregateMonthly', 'checkWatchdog'])
    );
    expect(status[0]).toHaveProperty('eventType');
    expect(status[0]).toHaveProperty('triggerSource');
  });

  test('DebugTest: debugTest_showDataLifecycleStatus が各シートの行数・期間・プロパティを正しく診断する', () => {
    env.propertiesStore.delete('SPREADSHEET_ID');
    const failRes = debugTest_showDataLifecycleStatus();
    expect(failRes).toBeNull();
    expect(env.logEntries.some(log => typeof log === 'string' && log.includes('SPREADSHEET_ID が未設定'))).toBe(true);

    env.propertiesStore.set('SPREADSHEET_ID', 'test-spreadsheet-id');
    env.propertiesStore.set('DAILY_LAST_ROW', '10');
    env.propertiesStore.set('MONTHLY_LAST_ROW', '2');
    env.dataRows.push(['2026-06-01 10:00:00', 25.0, 1013.0, 50.0, '']);
    env.dataRows.push(['2026-08-01 10:00:00', 28.0, 1010.0, 60.0, '']);

    const res = debugTest_showDataLifecycleStatus();
    expect(res).not.toBeNull();
    expect(res.rawRows).toBe(3);
    expect(res.dailyLastRow).toBe('10');
    expect(res.monthlyLastRow).toBe('2');
    expect(res.thresholdDate).toBeTruthy();
  });

  test('DebugTest: データライフサイクル診断用ヘルパー関数が正しく動作する', () => {
    expect(getRawSheetTimestampRange_(null, 0)).toEqual({ oldest: 'なし', latest: 'なし' });
    const dummySheet = {
      getRange: (r) => ({
        getValues: () => [[r === 2 ? '2026-01-01' : '2026-01-02']],
        getValue: () => (r === 2 ? '2026-01-01' : '2026-01-02')
      })
    };
    expect(getRawSheetTimestampRange_(dummySheet, 1)).toEqual({ oldest: 'なし', latest: 'なし' });
    expect(getRawSheetTimestampRange_(dummySheet, 5)).toEqual({ oldest: '2026-01-01', latest: '2026-01-02' });

    const mockSpreadsheet = {
      getSheetByName: (name) => (name === 'Exists' ? { getLastRow: () => 42 } : null)
    };
    expect(getSheetRowCount_(mockSpreadsheet, 'None')).toBe(0);
    expect(getSheetRowCount_(mockSpreadsheet, 'Exists')).toBe(42);

    const threshold = getLifecycleThresholdDate_();
    expect(threshold).toBeInstanceOf(Date);
    expect(threshold.toISOString()).toMatch(/T15:00:00\.000Z$/);

    expect(() => logLifecycleProperties_(PropertiesService.getScriptProperties(), null)).not.toThrow();
    expect(() => logLifecycleProperties_(PropertiesService.getScriptProperties(), threshold)).not.toThrow();
  });
});
