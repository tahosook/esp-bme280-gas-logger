/**
 * tests/configAndErrorLog.test.js
 *
 * Config シート読み込み・マージ、および ErrorLog マスキング・リングバッファの単体テストスイート
 */

const { setupGasGlobals } = require('./helpers/mockGasEnvironment');

describe('ErrorLog & Config Management', () => {
  let env;

  beforeEach(() => {
    env = setupGasGlobals();
  });

  test('ErrorLog: 秘匿情報（token, secret, Authorization）が正しくマスキングされる', () => {
    clearErrorLog_();
    expect(getErrorLogForTest_().length).toBe(0);

    suppressConsoleError(() => {
      logError_('ingest', 'DATA', 'invalid_token', new Error('token mismatch with secret_value'));
      logError_('linebot', 'reply', 'send_failed', new Error('Authorization: Bearer super-secret-token-123'));
    });

    const logs = getErrorLogForTest_();
    expect(logs.length).toBe(2);
    expect(logs[0].message).not.toContain('secret_value');
    expect(logs[1].message).not.toContain('super-secret-token-123');
    expect(logs[1].message).toContain('***');
  });

  test('Config: スプレッドシート Config シートの横持ち設定を正しくマージする', () => {
    env.configRows.length = 0;
    env.configRows.push(
      ['TEMP_HIGH', 'HYSTERESIS_TEMP', 'SMOOTH_K', 'ANOMALY_TEMP'],
      ['29', '1', '1', '1']
    );

    const merged = getMergedConfigForTest_();
    expect(merged.TEMP_HIGH).toBe('29');
    expect(merged.SMOOTH_K).toBe('1');
  });

  test('Config: 縦持ち形式（key / value）の設定も後方互換で読み込める', () => {
    env.configRows.length = 0;
    env.configRows.push(
      ['key', 'value'],
      ['TEMP_HIGH', '28.5'],
      ['HUM_HIGH', '65']
    );

    const sheetConfig = getSheetConfig_();
    expect(sheetConfig.TEMP_HIGH).toBe('28.5');
    expect(sheetConfig.HUM_HIGH).toBe('65');
  });

  test('Config: getSpreadsheetConfig_ および不正JSONプロパティのフォールバック', () => {
    env.propertiesStore.set('TEMP_HIGH', 'invalid_json_string');
    const merged = getMergedConfig_();
    expect(merged.TEMP_HIGH).toBe('invalid_json_string');

    const sheetCfg = getSpreadsheetConfig_();
    expect(sheetCfg.spreadsheetId).toBe('test-spreadsheet-id');
    expect(sheetCfg.sheetName).toBe('DATA');
  });

  test('Config: getSheetConfig_ の空設定シートおよび欠損スプレッドシートIDハンドリング', () => {
    const envNoId = setupGasGlobals();
    envNoId.propertiesStore.delete('SPREADSHEET_ID');
    expect(getSheetConfig_()).toEqual({});

    setupGasGlobals({ customSheets: { Config: null } });
    expect(getSheetConfig_()).toEqual({});

    setupGasGlobals({ configRows: [] });
    expect(getSheetConfig_()).toEqual({});

    setupGasGlobals({
      configRows: [
        ['', 'WATCHDOG_TIMEOUT_MIN'],
        ['', '60']
      ]
    });
    expect(getSheetConfig_()).toEqual({ WATCHDOG_TIMEOUT_MIN: '60' });
  });

  test('ErrorLog: 100件超過時のリングバッファ切り詰めおよびマスク処理', () => {
    clearErrorLog_();
    suppressConsoleError(() => {
      for (let i = 0; i < 105; i++) {
        logError_('test_op', 'target', `code_${i}`, `message ${i}`);
      }
    });
    const logs = getErrorLogForTest_();
    expect(logs.length).toBe(100);
    expect(logs[0].errorCode).toBe('code_5');
    expect(logs[99].errorCode).toBe('code_104');

    expect(maskSecret_(12345)).toBe('12345');
    expect(maskSecret_('secret: secret_val')).toBe('***');
    expect(maskSecret_('password: my_password')).toBe('***');
    expect(maskSecret_('token: secret_tok')).toBe('***');
  });

  test('ErrorLog: 不正JSONプロパティおよび setProperty 例外時の安全なフォールバック', () => {
    suppressConsoleError(() => {
      env.propertiesStore.set('ERROR_LOG_ENTRIES', 'broken_json_string');
      expect(() => logError_('test', 'target', 'code_1', 'msg')).not.toThrow();
      expect(getErrorLogEntries_()).not.toBeNull();

      env.propertiesStore.set('ERROR_LOG_ENTRIES', '{broken');
      expect(getErrorLogEntries_()).toEqual([]);

      const origGetProps = env.globals.PropertiesService.getScriptProperties;
      try {
        env.globals.PropertiesService.getScriptProperties = () => ({
          getProperty: () => null,
          setProperty: () => { throw new Error('Storage failed'); }
        });
        expect(() => logError_('test', 'target', 'code_fail', 'msg')).not.toThrow();
      } finally {
        env.globals.PropertiesService.getScriptProperties = origGetProps;
      }
    });
  });
});
