const { createGasMockEnvironment } = require('./helpers/mockGasEnvironment');

describe('Runtime Bug Fixes & I/O Optimizations', () => {
  let env;

  beforeEach(() => {
    env = createGasMockEnvironment();
    Object.assign(global, env.globals);
  });

  test('Metrics: チャート X 軸時刻が実行環境の TZ に依存せず常に JST (UTC+9) でフォーマットされる', () => {
    // 2026-08-30T23:05:00Z = 2026-08-31 08:05 JST
    // 2026-08-31T00:00:00Z = 2026-08-31 09:00 JST (h % 3 === 0)
    const records = [
      [new Date('2026-08-30T23:05:00Z'), 24.5, 1012.0, 55.0],
      [new Date('2026-08-31T00:00:00Z'), 25.0, 1012.5, 54.0]
    ];

    expect(getJstHoursMinutes_(records[0][0])).toEqual({ hours: 8, minutes: 5 });
    expect(getJstHoursMinutes_('2026-08-31T00:00:00Z')).toEqual({ hours: 9, minutes: 0 });

    const legacyConfig = buildQuickChartConfig_(records);
    expect(legacyConfig.chart.data.labels).toEqual(['08:05', '09:00']);

    const sampled = sampleRecordsForChart_(records, 30);
    expect(sampled.labels).toEqual(['08:05', '09:00']);
  });

  test('Config: ARCHIVE_RETENTION_MONTHS を Config シートから設定した際に数値としてパースされる', () => {
    env.configRows.length = 0;
    env.configRows.push(
      ['ARCHIVE_RETENTION_MONTHS'],
      ['4']
    );

    const merged = getMergedConfig_();
    expect(merged.ARCHIVE_RETENTION_MONTHS).toBe(4);
    expect(typeof merged.ARCHIVE_RETENTION_MONTHS).toBe('number');
  });

  test('Aggregation: タイムゾーン付き UTC ISO 文字列が正しく JST 変換されて日次/月次バケット分類される', () => {
    // 2026-08-30 16:00:00Z = 2026-08-31 01:00:00 JST
    expect(formatDateTokyo_('2026-08-30T16:00:00Z')).toBe('2026-08-31');
    expect(formatDateTokyo_('2026-08-30')).toBe('2026-08-30');

    // 2026-08-31 16:00:00Z = 2026-09-01 01:00:00 JST
    expect(formatYearMonthTokyo_('2026-08-31T16:00:00Z')).toBe('2026-09');
    expect(formatYearMonthTokyo_('2026-08-31')).toBe('2026-08');
    expect(formatYearMonthTokyo_('2026-08')).toBe('2026-08');
  });

  test('ErrorLog: maskSecret_ がスペース区切りのトークン値もマスクする', () => {
    expect(maskSecret_('failed with token abcSecret999 in request')).toBe('failed with *** in request');
    expect(maskSecret_('Authorization: Bearer secretJwtToken')).toBe('***');
    expect(maskSecret_('password=myPass!123')).toBe('***');
  });

  test('Monitor: getConfigNumber_ は空文字・null・undefined を 0 に誤変換せず fallback を返し、getAlertDateString_ は JST を維持する', () => {
    const cfg = { TEMP_HIGH: '', HUM_HIGH: null, MONITOR_DI_OVER: undefined, SMOOTH_K: '3' };
    expect(getConfigNumber_(cfg, ['TEMP_HIGH'], 29.0)).toBe(29.0);
    expect(getConfigNumber_(cfg, ['HUM_HIGH'], 100.0)).toBe(100.0);
    expect(getConfigNumber_(cfg, ['MONITOR_DI_OVER'], 79.0)).toBe(79.0);
    expect(getConfigNumber_(cfg, ['SMOOTH_K'], 2)).toBe(3);

    const origGetJst = global.getJstDateString_;
    delete global.getJstDateString_;
    try {
      // 2026-08-30T16:00:00Z = 2026-08-31 01:00 JST
      const utcMs = Date.UTC(2026, 7, 30, 16, 0, 0);
      expect(getAlertDateString_(null, utcMs)).toBe('2026-08-31');
    } finally {
      global.getJstDateString_ = origGetJst;
    }
  });

  test('Ingest & Monitor: 1 回のセンサー POST で Config シートの読み込みが 1 回だけに抑えられる', () => {
    let configOpenCount = 0;
    const origOpenById = SpreadsheetApp.openById;
    SpreadsheetApp.openById = (id) => {
      const ss = origOpenById(id);
      const origGetSheetByName = ss.getSheetByName.bind(ss);
      return {
        ...ss,
        getSheetByName: (name) => {
          if (name === 'Config') {
            configOpenCount += 1;
          }
          return origGetSheetByName(name);
        }
      };
    };

    const res = handleSensorPost_({
      postData: {
        contents: JSON.stringify({
          api_version: 1,
          token: 'test-token',
          temp: 24.5,
          press: 1012.3,
          hum: 55.8
        })
      }
    });
    expect(JSON.parse(res.getContent())).toEqual({ ok: true });
    expect(configOpenCount).toBe(1);
  });

  test('LineBot: SNOOZE / CLEAR / カスタム日時 postback の LINE 返信送信は ScriptLock 解放後に実行される', () => {
    env.propertiesStore.set('LINE_CHANNEL_SECRET', 'test-secret');
    env.propertiesStore.set('LINE_CHANNEL_ACCESS_TOKEN', 'test-token');
    env.propertiesStore.set('LINE_USER_ID', 'user-123');

    const lockEvents = [];
    const origGetScriptLock = LockService.getScriptLock;
    const origFetch = UrlFetchApp.fetch;

    LockService.getScriptLock = () => {
      const lock = origGetScriptLock();
      return {
        waitLock: (ms) => {
          lockEvents.push('waitLock');
          return lock.waitLock(ms);
        },
        releaseLock: () => {
          lockEvents.push('releaseLock');
          return lock.releaseLock();
        },
        hasLock: () => lock.hasLock()
      };
    };
    UrlFetchApp.fetch = (url, options) => {
      lockEvents.push('httpFetch');
      return origFetch(url, options);
    };

    handleSnoozeCommand_('tok-snooze');
    expect(lockEvents).toEqual(['waitLock', 'releaseLock', 'httpFetch']);

    lockEvents.length = 0;
    handleClearCommand_('tok-clear');
    expect(lockEvents).toEqual(['waitLock', 'releaseLock', 'httpFetch']);

    lockEvents.length = 0;
    const origDateNow = Date.now;
    Date.now = () => new Date('2026-08-30T00:00:00Z').getTime();
    try {
      handleSnoozeCustomPostback_({
        replyToken: 'tok-custom',
        postback: { data: 'action=snooze_custom', params: { datetime: '2026-09-01T08:00' } }
      });
      expect(lockEvents).toEqual(['waitLock', 'releaseLock', 'httpFetch']);
    } finally {
      Date.now = origDateNow;
    }
  });

  test('Router: doGet は SHEET_NAME 未設定でもフォールバックシート（DATA 等）を認識して ready: true を返す', () => {
    env.propertiesStore.delete('SHEET_NAME');
    const res = doGet();
    expect(JSON.parse(res.getContent())).toEqual({ ok: true, ready: true });
  });
});
