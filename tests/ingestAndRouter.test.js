/**
 * tests/ingestAndRouter.test.js
 *
 * Router (doGet / doPost) および Ingest (センサー受信・書込・書式保証) の単体テストスイート
 */

const { setupGasGlobals, fixedDate } = require('./helpers/mockGasEnvironment');

describe('Router & Ingest Service (doGet / doPost / Sensor Ingestion)', () => {
  let env;
  let originalDate;

  beforeEach(() => {
    originalDate = global.Date;
    env = setupGasGlobals();
  });

  afterEach(() => {
    global.Date = originalDate;
  });

  test('doGet: スプレッドシートおよび設定が揃っていれば ready: true を返す', () => {
    const res = doGet();
    const body = JSON.parse(res.getContent());
    expect(body).toEqual({ ok: true, ready: true });
  });

  test('doGet: 設定不足（API_TOKEN なし）のときは ready: false, error: "not_ready" を返す', () => {
    env.propertiesStore.delete('API_TOKEN');
    const res = doGet();
    const body = JSON.parse(res.getContent());
    expect(body).toEqual({ ok: false, ready: false, error: 'not_ready' });
  });

  test('Router: doGet の例外ハンドリング', () => {
    const envBroken = setupGasGlobals();
    envBroken.globals.SpreadsheetApp.openById = () => { throw new Error('Simulated crash'); };

    const res = suppressConsoleError(() => doGet());
    expect(JSON.parse(res.getContent())).toEqual({ ok: false, ready: false, error: 'not_ready' });
  });

  test('Router: LINE 署名がクエリパラメータまたは destination の場合も LINE Webhook にルーティングされる', () => {
    const reqWithParam = {
      postData: { contents: JSON.stringify({ events: [] }) },
      parameter: { 'X-Line-Signature': 'test' }
    };
    const res1 = doPost(reqWithParam);
    expect(res1.getContent()).toContain('invalid_signature');

    const reqWithDest = {
      postData: { contents: JSON.stringify({ destination: 'U123456', events: [] }) }
    };
    const res2 = doPost(reqWithDest);
    expect(JSON.parse(res2.getContent())).toEqual({ ok: true });
  });

  test('doPost: 正常なセンサーデータを受信し、DATA シートに追記する', () => {
    global.Date = fixedDate('2026-08-10T01:42:09Z');

    const validReq = {
      postData: {
        contents: JSON.stringify({
          api_version: 1,
          token: 'test-token',
          temp: 24.56,
          press: 1012.34,
          hum: 55.87
        })
      }
    };

    const res = doPost(validReq);
    const body = JSON.parse(res.getContent());
    expect(body).toEqual({ ok: true });

    expect(env.dataRows.length).toBe(2); // header + 1 row
    const row = env.dataRows[1];
    expect(row[1]).toBe(24.56);
    expect(row[2]).toBe(1012.34);
    expect(row[3]).toBe(55.87);
    expect(row[4]).toBe(''); // flag
  });

  test('doPost: 180秒以内の同一測定値は重複としてシート追記をスキップする', () => {
    global.Date = fixedDate('2026-08-10T01:42:09Z');
    const req = {
      postData: {
        contents: JSON.stringify({
          api_version: 1,
          token: 'test-token',
          temp: 24.56,
          press: 1012.34,
          hum: 55.87
        })
      }
    };

    doPost(req);
    expect(env.dataRows.length).toBe(2);

    // 180秒ちょうど
    global.Date = fixedDate('2026-08-10T01:45:09Z');
    const dupRes = doPost(req);
    expect(JSON.parse(dupRes.getContent())).toEqual({ ok: true });
    expect(env.dataRows.length).toBe(2); // 追記されない

    // 181秒後 -> 重複ウィンドウ解除により追記される
    global.Date = fixedDate('2026-08-10T01:45:10Z');
    const newRes = doPost(req);
    expect(JSON.parse(newRes.getContent())).toEqual({ ok: true });
    expect(env.dataRows.length).toBe(3);
  });

  test('doPost: 不正なペイロード（形式・トークン・範囲外）を適切に拒絶する', () => {
    const validBase = { api_version: 1, token: 'test-token', temp: 24.5, press: 1012.3, hum: 55.8 };

    const cases = [
      ['invalid JSON', { postData: { contents: '{' } }, 'invalid_json'],
      ['missing request', null, 'invalid_json'],
      ['invalid API version', { postData: { contents: JSON.stringify({ ...validBase, api_version: 2 }) } }, 'invalid_api_version'],
      ['invalid token', { postData: { contents: JSON.stringify({ ...validBase, token: 'wrong-token' }) } }, 'invalid_token'],
      ['out of range humidity', { postData: { contents: JSON.stringify({ ...validBase, hum: 100.1 }) } }, 'invalid_payload'],
      ['string temp type', { postData: { contents: JSON.stringify({ ...validBase, temp: '24.5' }) } }, 'invalid_payload']
    ];

    const currentRows = env.dataRows.length;
    for (const [, req, expectedError] of cases) {
      const res = doPost(req);
      const body = JSON.parse(res.getContent());
      expect(body).toEqual({ ok: false, error: expectedError });
    }
    expect(env.dataRows.length).toBe(currentRows); // 不正リクエストでは行は追加されない
  });

  test('parseSensorRequest_ および authenticateSensorToken_ の単体テスト', () => {
    // secureCompare_ test
    expect(secureCompare_('abc', 'abc')).toBe(true);
    expect(secureCompare_('abc', 'abd')).toBe(false);
    expect(secureCompare_('abc', 'abcd')).toBe(false);
    expect(secureCompare_(123, '123')).toBe(false);

    // parseSensorRequest_: 異常系
    expect(parseSensorRequest_(null)).toEqual({ success: false, error: 'invalid_json' });
    expect(parseSensorRequest_({})).toEqual({ success: false, error: 'invalid_json' });
    expect(parseSensorRequest_({ postData: {} })).toEqual({ success: false, error: 'invalid_json' });
    expect(parseSensorRequest_({ postData: { contents: '{bad_json' } })).toEqual({ success: false, error: 'invalid_json' });

    // parseSensorRequest_: 正常系
    const validContents = JSON.stringify({ api_version: 1, token: 'test-token', temp: 24.0, press: 1012.0, hum: 50.0 });
    const parsed = parseSensorRequest_({ postData: { contents: validContents } });
    expect(parsed.success).toBe(true);
    expect(parsed.payload.temp).toBe(24.0);

    // authenticateSensorToken_: 異常系
    const props = env.globals.PropertiesService.getScriptProperties();
    expect(authenticateSensorToken_(null, props)).toBe(false);
    expect(authenticateSensorToken_({}, props)).toBe(false);
    expect(authenticateSensorToken_({ token: 'wrong-token' }, props)).toBe(false);
    expect(authenticateSensorToken_({ token: 'test-token' }, null)).toBe(false);

    // authenticateSensorToken_: 正常系（Properties インスタンスおよびプレーンオブジェクト）
    expect(authenticateSensorToken_({ token: 'test-token' }, props)).toBe(true);
    expect(authenticateSensorToken_({ token: 'test-token' }, { API_TOKEN: 'test-token' })).toBe(true);
  });

  test('Ingest: handleSensorPost_ の無効JSON・欠損postData・内部例外ハンドリング', () => {
    const resNull = handleSensorPost_(null);
    expect(JSON.parse(resNull.getContent())).toEqual({ ok: false, error: 'invalid_json' });

    const resEmpty = handleSensorPost_({});
    expect(JSON.parse(resEmpty.getContent())).toEqual({ ok: false, error: 'invalid_json' });

    const resBadJson = handleSensorPost_({ postData: { contents: '{bad json' } });
    expect(JSON.parse(resBadJson.getContent())).toEqual({ ok: false, error: 'invalid_json' });

    setupGasGlobals({
      initialProperties: { API_TOKEN: 'valid-token', SPREADSHEET_ID: 'test-id' },
      customSheets: { DATA: null }
    });
    const resInternal = suppressConsoleError(() => handleSensorPost_({
      postData: {
        contents: JSON.stringify({ api_version: 1, token: 'valid-token', temp: 25.0, press: 1010.0, hum: 50.0 })
      }
    }));
    expect(JSON.parse(resInternal.getContent())).toEqual({ ok: false, error: 'internal_error' });
    const errorLogs = getErrorLogEntries_();
    expect(errorLogs.length).toBeGreaterThan(0);
    expect(errorLogs[errorLogs.length - 1].errorCode).toBe('internal_error');
    expect(errorLogs[errorLogs.length - 1].operation).toBe('ingest');

    const origLogError = global.logError_;
    try {
      delete global.logError_;
      const resFallback = suppressConsoleError(() => handleSensorPost_({
        postData: {
          contents: JSON.stringify({ api_version: 1, token: 'valid-token', temp: 25.0, press: 1010.0, hum: 50.0 })
        }
      }));
      expect(JSON.parse(resFallback.getContent())).toEqual({ ok: false, error: 'internal_error' });
    } finally {
      global.logError_ = origLogError;
    }
  });

  test('Ingest: resetWatchdogState_ / updateMonitorState_ / pushMonitorNotification_ の例外捕捉', () => {
    const validPayload = { api_version: 1, token: 'test-token', temp: 25.0, press: 1013.0, hum: 50.0 };

    suppressConsoleError(() => {
      const origReset = global.resetWatchdogState_;
      try {
        global.resetWatchdogState_ = () => { throw new Error('reset_watchdog_simulated_error'); };
        expect(() => checkAndAppendMeasurement_(validPayload, PropertiesService.getScriptProperties())).not.toThrow();
      } finally {
        global.resetWatchdogState_ = origReset;
      }

      const origUpdate = global.updateMonitorState_;
      try {
        global.updateMonitorState_ = () => { throw new Error('update_monitor_simulated_error'); };
        expect(() => checkAndAppendMeasurement_(validPayload, PropertiesService.getScriptProperties())).not.toThrow();
      } finally {
        global.updateMonitorState_ = origUpdate;
      }

      const origPush = global.pushMonitorNotification_;
      try {
        global.updateMonitorState_ = () => ({
          anomaly: false,
          notification: { text: 'Alert!' }
        });
        global.pushMonitorNotification_ = () => { throw new Error('push_simulated_error'); };
        expect(() => checkAndAppendMeasurement_(validPayload, PropertiesService.getScriptProperties())).not.toThrow();
      } finally {
        global.updateMonitorState_ = origUpdate;
        global.pushMonitorNotification_ = origPush;
      }
    });
  });

  test('Ingest: setNumberFormat が例外をスローしても（型付き列など）データ追記と更新が成功する', () => {
    const mockSheet = SpreadsheetApp.openById('test-spreadsheet-id').getSheetByName('DATA');
    const origGetRange = mockSheet.getRange.bind(mockSheet);
    mockSheet.getRange = (row, col, numRows, numCols) => {
      const range = origGetRange(row, col, numRows, numCols);
      range.setNumberFormat = () => {
        throw new Error('型付きの列でセルの数値形式を設定することはできません。');
      };
      return range;
    };

    const initialRowCount = env.dataRows.length;
    const payload = {
      api_version: 1,
      token: 'test-token',
      temp: 23.4,
      press: 1011.2,
      hum: 52.3
    };

    const res = suppressConsoleError(() => handleSensorPost_({
      postData: { contents: JSON.stringify(payload) }
    }));
    expect(JSON.parse(res.getContent())).toEqual({ ok: true });
    expect(env.dataRows.length).toBe(initialRowCount + 1);

    const logEntries = getErrorLogEntries_();
    const formatLog = logEntries.find(e => e.errorCode === 'typed_column_format_skipped');
    expect(formatLog).toBeDefined();
    expect(formatLog.operation).toBe('ingest');

    const origLogError = global.logError_;
    try {
      delete global.logError_;
      const resWithoutLog = handleSensorPost_({
        postData: { contents: JSON.stringify({ ...payload, temp: 23.5 }) }
      });
      expect(JSON.parse(resWithoutLog.getContent())).toEqual({ ok: true });
    } finally {
      global.logError_ = origLogError;
    }
  });

  test('Ingest: setValues 前に setNumberFormat("yyyy-MM-dd HH:mm:ss") が targetRow へ適用され、容量不足時は行拡張される', () => {
    const tightEnv = setupGasGlobals({ initialMaxRows: 1 });

    const payload = {
      api_version: 1,
      token: 'test-token',
      temp: 22.1,
      press: 1013.5,
      hum: 48.2
    };

    const res = handleSensorPost_({
      postData: { contents: JSON.stringify(payload) }
    });
    expect(JSON.parse(res.getContent())).toEqual({ ok: true });
    expect(tightEnv.dataRows.length).toBe(2);

    const ops = tightEnv.sheetOperations.map(o => o.op);
    const insertIdx = ops.indexOf('insertRowsAfter');
    const formatIdx = ops.indexOf('setNumberFormat');
    const setValuesIdx = ops.indexOf('setValues');

    expect(insertIdx).toBeGreaterThanOrEqual(0);
    expect(formatIdx).toBeGreaterThan(insertIdx);
    expect(setValuesIdx).toBeGreaterThan(formatIdx);

    const formatOp = tightEnv.sheetOperations[formatIdx];
    expect(formatOp).toMatchObject({
      op: 'setNumberFormat',
      row: 2,
      col: 1,
      format: 'yyyy-MM-dd HH:mm:ss'
    });
  });

  test('Ingest: 一時的な setNumberFormat エラーはリトライで回復し、連続失敗時は追記せず internal_error を返す', () => {
    const mockSheet = SpreadsheetApp.openById('test-spreadsheet-id').getSheetByName('DATA');
    const origGetRange = mockSheet.getRange.bind(mockSheet);

    let callCount = 0;
    mockSheet.getRange = (row, col, numRows, numCols) => {
      const range = origGetRange(row, col, numRows, numCols);
      const origSetNumberFormat = range.setNumberFormat.bind(range);
      range.setNumberFormat = (fmt) => {
        callCount += 1;
        if (callCount === 1) {
          throw new Error('Service invoked too many times or transient error');
        }
        return origSetNumberFormat(fmt);
      };
      return range;
    };

    const payload1 = { api_version: 1, token: 'test-token', temp: 21.0, press: 1010.0, hum: 45.0 };
    const res1 = handleSensorPost_({ postData: { contents: JSON.stringify(payload1) } });
    expect(JSON.parse(res1.getContent())).toEqual({ ok: true });
    expect(callCount).toBe(2);
    expect(env.sleepCalls).toEqual([200]);
    expect(getErrorLogEntries_().length).toBe(0);
    expect(env.dataRows.length).toBe(2);

    mockSheet.getRange = (row, col, numRows, numCols) => {
      const range = origGetRange(row, col, numRows, numCols);
      range.setNumberFormat = () => {
        throw new Error('Persistent API timeout');
      };
      return range;
    };

    const payload2 = { api_version: 1, token: 'test-token', temp: 21.5, press: 1010.5, hum: 45.5 };
    const res2 = suppressConsoleError(() => handleSensorPost_({
      postData: { contents: JSON.stringify(payload2) }
    }));
    expect(JSON.parse(res2.getContent())).toEqual({ ok: false, error: 'internal_error' });
    expect(env.dataRows.length).toBe(2);

    const logEntries = getErrorLogEntries_();
    expect(logEntries.some(e => e.errorCode === 'timestamp_format_failed')).toBe(true);
    expect(logEntries.some(e => e.errorCode === 'internal_error')).toBe(true);
  });

  test('Ingest: setValues 後の表示形式検証で不一致を検出した場合は再適用で回復し、回復不能時は行をロールバックして internal_error を返す', () => {
    const mockSheet = SpreadsheetApp.openById('test-spreadsheet-id').getSheetByName('DATA');
    const origGetRange = mockSheet.getRange.bind(mockSheet);

    let verifyAttempt = 0;
    mockSheet.getRange = (row, col, numRows, numCols) => {
      const range = origGetRange(row, col, numRows, numCols);
      const origGetNumberFormats = range.getNumberFormats.bind(range);
      range.getNumberFormats = () => {
        verifyAttempt += 1;
        if (verifyAttempt === 1) {
          return [['yyyy/MM/dd HH:mm:ss']];
        }
        return origGetNumberFormats();
      };
      return range;
    };

    const payload1 = { api_version: 1, token: 'test-token', temp: 22.0, press: 1011.0, hum: 50.0 };
    const res1 = handleSensorPost_({ postData: { contents: JSON.stringify(payload1) } });
    expect(JSON.parse(res1.getContent())).toEqual({ ok: true });
    expect(env.dataRows.length).toBe(2);

    mockSheet.getRange = (row, col, numRows, numCols) => {
      const range = origGetRange(row, col, numRows, numCols);
      range.getDisplayValues = () => [['2026/12/17 09:50:00']];
      return range;
    };

    const payload2 = { api_version: 1, token: 'test-token', temp: 22.5, press: 1011.5, hum: 51.0 };
    const res2 = suppressConsoleError(() => handleSensorPost_({
      postData: { contents: JSON.stringify(payload2) }
    }));
    expect(JSON.parse(res2.getContent())).toEqual({ ok: false, error: 'internal_error' });
    expect(env.dataRows.length).toBe(2);
    expect(env.sheetOperations.some(o => o.op === 'deleteRow' && o.rowPosition === 3)).toBe(true);
    expect(getErrorLogEntries_().some(e => e.errorCode === 'timestamp_format_verification_failed')).toBe(true);
  });

  test('Ingest: validateSensorPayload_ のバリデーション網羅', () => {
    expect(validateSensorPayload_(null)).toBe('invalid_payload');
    expect(validateSensorPayload_([])).toBe('invalid_payload');
    expect(validateSensorPayload_('not-an-obj')).toBe('invalid_payload');
    expect(validateSensorPayload_({ api_version: 1, token: '', temp: 20, press: 1000, hum: 50 })).toBe('invalid_token');
    expect(validateSensorPayload_({ api_version: 1, token: 'tok', temp: -50, press: 1000, hum: 50 })).toBe('invalid_payload');
    expect(validateSensorPayload_({ api_version: 2, token: 'tok', temp: 20, press: 1000, hum: 50 })).toBe('invalid_api_version');
    expect(validateSensorPayload_({ api_version: 1, token: 123, temp: 20, press: 1000, hum: 50 })).toBe('invalid_token');
    expect(validateSensorPayload_({ api_version: 1, token: 'tok', temp: 20, press: 200, hum: 50 })).toBe('invalid_payload');
    expect(validateSensorPayload_({ api_version: 1, token: 'tok', temp: 20, press: 1000, hum: 150 })).toBe('invalid_payload');
  });

  test('Ingest: checkAndAppendMeasurement_ の設定不足・シート未検出例外', () => {
    const validPayload = { api_version: 1, token: 'test-token', temp: 25.0, press: 1013.0, hum: 50.0 };

    suppressConsoleError(() => {
      const envNoSheetId = setupGasGlobals();
      envNoSheetId.propertiesStore.delete('SPREADSHEET_ID');
      expect(() => checkAndAppendMeasurement_(validPayload, PropertiesService.getScriptProperties())).toThrow('missing spreadsheet configuration');

      setupGasGlobals({ customSheets: { DATA: null } });
      expect(() => checkAndAppendMeasurement_(validPayload, PropertiesService.getScriptProperties())).toThrow('sheet not found');
    });
  });

  test('Ingest: モニター通知および anomaly フラグが DATA シートに記録される', () => {
    doPost({
      postData: {
        contents: JSON.stringify({ api_version: 1, token: 'test-token', temp: 25.0, press: 1012.0, hum: 50.0 })
      }
    });

    global.Date = fixedDate('2026-08-10T02:00:00Z');
    doPost({
      postData: {
        contents: JSON.stringify({ api_version: 1, token: 'test-token', temp: 35.0, press: 1012.0, hum: 50.0 })
      }
    });

    expect(env.dataRows.length).toBe(3);
    expect(env.dataRows[2][4]).toBe('anomaly');
  });

  test('Ingest: アラート連続判定（K=2）による pushMonitorNotification_ 呼び出し', () => {
    let pushCalled = false;
    const origPush = global.pushMonitorNotification_;
    try {
      global.pushMonitorNotification_ = () => {
        pushCalled = true;
        return true;
      };

      global.Date = fixedDate('2026-08-10T01:00:00Z');
      doPost({
        postData: {
          contents: JSON.stringify({ api_version: 1, token: 'test-token', temp: 31.0, press: 1012.0, hum: 50.0 })
        }
      });
      expect(pushCalled).toBe(false);
      expect(env.dataRows[1][4]).toBe('');

      global.Date = fixedDate('2026-08-10T01:05:00Z');
      doPost({
        postData: {
          contents: JSON.stringify({ api_version: 1, token: 'test-token', temp: 31.5, press: 1012.0, hum: 50.0 })
        }
      });
      expect(pushCalled).toBe(true);
      expect(env.dataRows[2][4]).toBe('alert');
    } finally {
      global.pushMonitorNotification_ = origPush;
    }
  });
});
