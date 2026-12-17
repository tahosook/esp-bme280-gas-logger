/**
 * tests/lineWebhook.test.js
 *
 * LineBot Webhook、コマンド正規化、Postback、Push/Reply API の単体テストスイート
 */

const crypto = require('crypto');
const { setupGasGlobals } = require('./helpers/mockGasEnvironment');

describe('LineBot Webhook & Commands (LINE Bot サービス)', () => {
  let env;
  const channelSecret = 'test-secret';
  const channelToken = 'test-token';

  beforeEach(() => {
    env = setupGasGlobals({
      initialProperties: {
        LINE_CHANNEL_SECRET: channelSecret,
        LINE_CHANNEL_ACCESS_TOKEN: channelToken,
        LINE_USER_ID: 'user-123',
        MONITOR_LAST_VALID_payload: JSON.stringify({ temp: 25.0, hum: 50.0, press: 1013.2 })
      }
    });
  });

  function createSignedLineWebhookRequest(events, secret = channelSecret) {
    const body = JSON.stringify({ events });
    const hmac = crypto.createHmac('sha256', secret).update(body).digest('base64');
    return {
      postData: { contents: body },
      headers: { 'X-Line-Signature': hmac }
    };
  }

  test('正常な HMAC-SHA256 署名のリクエストを受け入れ処理する', () => {
    const req = createSignedLineWebhookRequest([]);
    const res = handleLineWebhook_(req);
    expect(JSON.parse(res.getContent())).toEqual({ ok: true });
  });

  test('不正な署名のリクエストは invalid_signature で拒絶する', () => {
    const req = {
      postData: { contents: JSON.stringify({ events: [] }) },
      headers: { 'X-Line-Signature': 'invalid-signature' }
    };
    const res = handleLineWebhook_(req);
    expect(JSON.parse(res.getContent())).toEqual({ ok: false, error: 'invalid_signature' });
  });

  test('NOW コマンド（およびエイリアス）受信時にステータス Flex Message を返信する', () => {
    const aliases = ['NOW', 'now', '状況', '状態', '現在', 'status', 'ＮＯＷ'];

    for (const cmd of aliases) {
      env.fetchedRequests.length = 0;
      const req = createSignedLineWebhookRequest([
        { type: 'message', replyToken: 'tok-now', message: { type: 'text', text: cmd } }
      ]);
      handleLineWebhook_(req);

      expect(env.fetchedRequests.length).toBe(1);
      expect(env.fetchedRequests[0].url).toBe('https://api.line.me/v2/bot/message/reply');
      const payload = JSON.parse(env.fetchedRequests[0].options.payload);
      expect(payload.messages[0].altText).toBe('現在の監視状態');
    }
  });

  test('SNOOZE コマンド（およびエイリアス）受信時に ALERT_SNOOZE_UNTIL を設定し Push を抑制する', () => {
    const req = createSignedLineWebhookRequest([
      { type: 'message', replyToken: 'tok-snooze', message: { type: 'text', text: 'SNOOZE' } }
    ]);
    handleLineWebhook_(req);

    const snoozeUntil = env.propertiesStore.get('ALERT_SNOOZE_UNTIL');
    expect(snoozeUntil).not.toBeNull();
    expect(Number(snoozeUntil)).toBeGreaterThan(Date.now());

    env.fetchedRequests.length = 0;
    const pushed = pushMonitorNotification_('テスト警告');
    expect(pushed).toBe(false);
    expect(env.fetchedRequests.length).toBe(0);
  });

  test('CLEAR コマンド受信時にスヌーズ解除およびモニター状態リセットを行う', () => {
    env.propertiesStore.set('ALERT_SNOOZE_UNTIL', String(Date.now() + 100000));
    env.propertiesStore.set('MONITOR_STATE_temp', JSON.stringify({ consecutive: 2, alert: true }));

    const req = createSignedLineWebhookRequest([
      { type: 'message', replyToken: 'tok-clear', message: { type: 'text', text: 'CLEAR' } }
    ]);
    handleLineWebhook_(req);

    expect(env.propertiesStore.has('ALERT_SNOOZE_UNTIL')).toBe(false);
    const tempState = JSON.parse(env.propertiesStore.get('MONITOR_STATE_temp'));
    expect(tempState.alert).toBe(false);
  });

  test('TRENDS コマンド受信時にグラフ画像メッセージを返信する', () => {
    for (let i = 0; i < 50; i++) {
      env.dataRows.push([new Date(Date.now() - (50 - i) * 5 * 60 * 1000), 24.0, 1012.0, 55.0, '']);
    }

    const req = createSignedLineWebhookRequest([
      { type: 'message', replyToken: 'tok-trends', message: { type: 'text', text: 'TRENDS' } }
    ]);
    handleLineWebhook_(req);

    expect(env.fetchedRequests.length).toBe(1);
    const payload = JSON.parse(env.fetchedRequests[0].options.payload);
    expect(payload.messages[0].type).toBe('image');
    expect(payload.messages[0].originalContentUrl).toContain('https://quickchart.io/chart?');
  });

  test('不明なコマンド受信時はヘルプテキストを返信する', () => {
    const req = createSignedLineWebhookRequest([
      { type: 'message', replyToken: 'tok-help', message: { type: 'text', text: 'hello' } }
    ]);
    handleLineWebhook_(req);

    expect(env.fetchedRequests.length).toBe(1);
    const payload = JSON.parse(env.fetchedRequests[0].options.payload);
    expect(payload.messages[0].type).toBe('text');
    expect(payload.messages[0].text).toContain('NOW');
    expect(payload.messages[0].text).toContain('SNOOZE');
  });

  describe('calculateNextMorning8Am_ (翌朝8時計算の全時間帯JST検証)', () => {
    function parseJstDate(str) {
      return new Date(str + '+09:00').getTime();
    }

    test('14:00 JST -> 翌日 08:00 JST', () => {
      const noon = parseJstDate('2026-08-30T14:00:00');
      const expected = parseJstDate('2026-08-31T08:00:00');
      expect(calculateNextMorning8Am_(noon, 8)).toBe(expected);
    });

    test('23:30 JST -> 翌日 08:00 JST', () => {
      const night = parseJstDate('2026-08-30T23:30:00');
      const expected = parseJstDate('2026-08-31T08:00:00');
      expect(calculateNextMorning8Am_(night, 8)).toBe(expected);
    });

    test('01:15 JST (深夜) -> 当日 08:00 JST', () => {
      const lateNight = parseJstDate('2026-08-31T01:15:00');
      const expected = parseJstDate('2026-08-31T08:00:00');
      expect(calculateNextMorning8Am_(lateNight, 8)).toBe(expected);
    });

    test('07:59 JST (早朝) -> 当日 08:00 JST', () => {
      const earlyMorning = parseJstDate('2026-08-31T07:59:00');
      const expected = parseJstDate('2026-08-31T08:00:00');
      expect(calculateNextMorning8Am_(earlyMorning, 8)).toBe(expected);
    });

    test('08:00 JST ちょうど -> 翌日 08:00 JST', () => {
      const exact8Am = parseJstDate('2026-08-31T08:00:00');
      const expected = parseJstDate('2026-09-01T08:00:00');
      expect(calculateNextMorning8Am_(exact8Am, 8)).toBe(expected);
    });

    test('月末 2026-08-31 22:00 JST -> 翌月 2026-09-01 08:00 JST', () => {
      const monthEnd = parseJstDate('2026-08-31T22:00:00');
      const expected = parseJstDate('2026-09-01T08:00:00');
      expect(calculateNextMorning8Am_(monthEnd, 8)).toBe(expected);
    });

    test('年末 2026-12-31 23:00 JST -> 翌年 2027-01-01 08:00 JST', () => {
      const yearEnd = parseJstDate('2026-12-31T23:00:00');
      const expected = parseJstDate('2027-01-01T08:00:00');
      expect(calculateNextMorning8Am_(yearEnd, 8)).toBe(expected);
    });
  });

  test('pushMessage_ および pushMessageObjects_ の引数バリデーション', () => {
    suppressConsoleError(() => {
      expect(pushMessage_(null, 'test', 'tok')).toBe(false);
      expect(pushMessageObjects_('', [], 'tok')).toBe(false);
      expect(pushMessage_('user-1', 'test', '')).toBe(false);

      expect(replyMessage_('', 'test')).toBe(false);
      expect(replyMessageObjects_(null, [])).toBe(false);
    });
  });

  test('sendLineApiRequest_ の HTTP エラーハンドリング', () => {
    const origFetch = global.UrlFetchApp.fetch;
    try {
      global.UrlFetchApp.fetch = () => ({
        getResponseCode: () => 500,
        getContentText: () => 'Internal Error'
      });
      const res = suppressConsoleError(() => sendLineApiRequest_('push', {}, 'test-token', 'push'));
      expect(res).toBe(false);
    } finally {
      global.UrlFetchApp.fetch = origFetch;
    }
  });

  test('LineBot: handleLineWebhook_ の不正JSONボディおよび buildGraphMessage_ の例外系', () => {
    const resBadJson = handleLineWebhook_({ postData: { contents: '{invalid-json' } });
    expect(JSON.parse(resBadJson.getContent())).toEqual({ ok: false, error: 'invalid_json' });

    const envNoSheet = setupGasGlobals();
    envNoSheet.propertiesStore.delete('SPREADSHEET_ID');
    const msgNoSheet = buildGraphMessage_();
    expect(msgNoSheet[0].text).toContain('不足しています');

    const envWithData = setupGasGlobals({
      initialProperties: { SPREADSHEET_ID: 'sheet-id' }
    });
    for (let i = 0; i < 10; i++) {
      envWithData.dataRows.push([new Date(), 25.0, 1010.0, 50.0, '']);
    }
    const origUrl = global.buildQuickChartUrl;
    try {
      global.buildQuickChartUrl = () => { throw new Error('QuickChart URL generation failed'); };
      const msgErr = suppressConsoleError(() => buildGraphMessage_());
      expect(msgErr[0].text).toContain('不足しています');
    } finally {
      global.buildQuickChartUrl = origUrl;
    }
  });

  test('LineBot: buildStatusFlexMessage_ の timestamp 欠損時および pushMonitorNotification_ の不正引数ハンドリング', () => {
    expect(pushMonitorNotification_(null)).toBe(false);
    expect(pushMonitorNotification_('')).toBe(false);
    expect(pushMonitorNotification_(12345)).toBe(false);

    env.propertiesStore.set('MONITOR_LAST_VALID_payload', JSON.stringify({
      temp: 25.0,
      hum: 50.0
    }));
    const msg = buildStatusFlexMessage_();
    expect(msg.length).toBe(1);
    expect(JSON.stringify(msg[0])).toContain('データなし');
  });

  test('LineBot: pushMonitorNotification_ のトークン欠損および API エラーハンドリング', () => {
    const testEnv = setupGasGlobals({
      initialProperties: {
        LINE_CHANNEL_SECRET: 'test-secret',
        LINE_CHANNEL_ACCESS_TOKEN: 'test-token',
        LINE_USER_ID: 'user-123'
      }
    });

    suppressConsoleError(() => {
      testEnv.propertiesStore.delete('LINE_CHANNEL_ACCESS_TOKEN');
      expect(pushMonitorNotification_('test')).toBe(false);

      testEnv.propertiesStore.set('LINE_CHANNEL_ACCESS_TOKEN', 'test-token');
      testEnv.globals.UrlFetchApp.fetch = () => ({
        getResponseCode: () => 500,
        getContentText: () => 'Server error'
      });
      expect(pushMonitorNotification_('test')).toBe(false);

      testEnv.globals.UrlFetchApp.fetch = () => { throw new Error('Network failure'); };
      expect(pushMonitorNotification_('test')).toBe(false);
    });
  });

  test('LineBot: buildGraphMessage_ のシートフォールバック（2026 / activeSheet / 例外）', () => {
    const testEnv = setupGasGlobals({
      initialProperties: {
        SPREADSHEET_ID: 'test-spreadsheet-id',
        LINE_CHANNEL_ACCESS_TOKEN: 'test-token'
      }
    });

    testEnv.globals.SpreadsheetApp.openById = () => { throw new Error('Open failed'); };
    let msg = suppressConsoleError(() => buildGraphMessage_());
    expect(msg[0].text).toContain('不足しています');

    const mockSheet2026 = {
      getName: () => '2026',
      getLastRow: () => 10,
      getRange: () => ({ getValues: () => [] })
    };
    setupGasGlobals({
      customSheets: { DATA: null, '2026': mockSheet2026 }
    });
    msg = buildGraphMessage_();
    expect(msg[0].text).toContain('不足しています');
  });

  test('LineBot: handleLineWebhook_ での postback (datetimepicker) イベントの正常および異常系処理', () => {
    const testEnv = setupGasGlobals({
      initialProperties: {
        LINE_CHANNEL_SECRET: 'test-secret',
        LINE_CHANNEL_ACCESS_TOKEN: 'test-token',
        LINE_USER_ID: 'user-123',
        ALERT_SNOOZE_UNTIL: '1000'
      }
    });
    const origDateNow = global.Date.now;
    global.Date.now = () => new Date('2026-08-31T08:00:00Z').getTime();

    try {
      const validPostbackEvent = {
        type: 'postback',
        replyToken: 'tok-ok',
        postback: {
          data: 'action=snooze_custom',
          params: { datetime: '2026-09-01T08:00' }
        }
      };
      handleLineWebhook_({ postData: { contents: JSON.stringify({ events: [validPostbackEvent] }) } });

      const expectedMs = Date.UTC(2026, 8, 1, 8 - 9, 0, 0);
      expect(testEnv.propertiesStore.get('ALERT_SNOOZE_UNTIL')).toBe(String(expectedMs));
      expect(testEnv.fetchedRequests.length).toBeGreaterThan(0);
      expect(testEnv.fetchedRequests[testEnv.fetchedRequests.length - 1].options.payload).toContain('通知を停止しました');

      const pastPostbackEvent = {
        type: 'postback',
        replyToken: 'tok-past',
        postback: {
          data: 'action=snooze_custom',
          params: { datetime: '2026-08-30T08:00' }
        }
      };
      handleLineWebhook_({ postData: { contents: JSON.stringify({ events: [pastPostbackEvent] }) } });
      expect(testEnv.propertiesStore.get('ALERT_SNOOZE_UNTIL')).toBe(String(expectedMs));
      expect(testEnv.fetchedRequests[testEnv.fetchedRequests.length - 1].options.payload).toContain('無効な日時');
    } finally {
      global.Date.now = origDateNow;
    }
  });

  test('LineBot: handleLineWebhook_ の異常系（無効ボディ・例外発生時のエラー返信）', () => {
    const resNull = handleLineWebhook_(null);
    expect(JSON.parse(resNull.getContent())).toEqual({ ok: false, error: 'invalid_payload' });

    const resNoEvents = handleLineWebhook_({ postData: { contents: JSON.stringify({ notEvents: true }) } });
    expect(JSON.parse(resNoEvents.getContent())).toEqual({ ok: true });

    expect(verifyLineSignature_('{', 'sig', null)).toBe(false);

    expect(normalizeText_(null)).toBe('');
    expect(normalizeText_(123)).toBe('');
  });

  test('LineBot: handleTextMessageEvent_ の例外捕捉とエラーメッセージ返信', () => {
    const testEnv = setupGasGlobals({
      initialProperties: {
        LINE_CHANNEL_SECRET: 'test-secret',
        LINE_CHANNEL_ACCESS_TOKEN: 'test-token',
        LINE_USER_ID: 'user-123'
      }
    });
    testEnv.globals.LockService.getScriptLock = () => {
      throw new Error('simulated_lock_failure');
    };

    suppressConsoleError(() => {
      handleTextMessageEvent_({
        replyToken: 'tok-err',
        message: { type: 'text', text: 'SNOOZE' }
      }, 'test-token');
    });

    expect(testEnv.fetchedRequests.length).toBe(1);
    const reqPayload = JSON.parse(testEnv.fetchedRequests[0].options.payload);
    expect(reqPayload.messages[0].text).toContain('GAS処理エラー');
  });

  test('LineBot: handleTextMessageError_ parameter checks and edge cases', () => {
    const testEnv = setupGasGlobals({
      initialProperties: {
        LINE_CHANNEL_SECRET: 'test-secret',
        LINE_CHANNEL_ACCESS_TOKEN: 'test-token',
        LINE_USER_ID: 'user-123'
      }
    });

    const origLogError = global.logError_;
    const origFetch = testEnv.globals.UrlFetchApp.fetch;
    const logs = [];
    global.logError_ = (app, cat, type, err) => {
      logs.push({ app, cat, type, err });
    };

    try {
      suppressConsoleError(() => {
        const errObj = new Error('test error');
        handleTextMessageError_(errObj, 'tok-1');
        expect(logs.length).toBe(1);
        expect(logs[0].err).toBe(errObj);
        expect(testEnv.fetchedRequests.length).toBe(1);
        expect(JSON.parse(testEnv.fetchedRequests[0].options.payload).messages[0].text).toContain('test error');

        handleTextMessageError_('string error', 'tok-2');
        expect(logs.length).toBe(2);
        expect(logs[1].err).toBe('string error');
        expect(testEnv.fetchedRequests.length).toBe(2);
        expect(JSON.parse(testEnv.fetchedRequests[1].options.payload).messages[0].text).toContain('string error');

        handleTextMessageError_(null, 'tok-3');
        expect(logs.length).toBe(3);
        expect(logs[2].err).toBeNull();
        expect(testEnv.fetchedRequests.length).toBe(3);
        expect(JSON.parse(testEnv.fetchedRequests[2].options.payload).messages[0].text).toContain('null');

        const plainObj = {};
        handleTextMessageError_(plainObj, 'tok-4');
        expect(logs.length).toBe(4);
        expect(testEnv.fetchedRequests.length).toBe(4);
        expect(JSON.parse(testEnv.fetchedRequests[3].options.payload).messages[0].text).toContain('[object Object]');

        handleTextMessageError_('no token', null);
        expect(logs.length).toBe(5);
        expect(testEnv.fetchedRequests.length).toBe(4);

        testEnv.globals.UrlFetchApp.fetch = () => {
          throw new Error('fetch failed');
        };
        expect(() => {
          handleTextMessageError_('reply fail', 'tok-err');
        }).not.toThrow();
        expect(logs.length).toBe(7);
        expect(testEnv.fetchedRequests.length).toBe(4);
      });
    } finally {
      global.logError_ = origLogError;
      testEnv.globals.UrlFetchApp.fetch = origFetch;
    }
  });

  test('LineBot: buildStatusFlexMessage_ の Utilities / formatDateTokyo_ 未定義フォールバック', () => {
    const savedUtils = global.Utilities;
    const savedFormat = global.formatDateTokyo_;
    try {
      delete global.Utilities;
      delete global.formatDateTokyo_;

      env.propertiesStore.set('MONITOR_LAST_VALID_payload', JSON.stringify({
        temp: 25.0,
        hum: 50.0,
        timestamp: '2026-08-30T10:00:00Z'
      }));

      const msg = buildStatusFlexMessage_();
      expect(msg.length).toBe(1);
      expect(JSON.stringify(msg[0])).toContain('08/30 19:00 測定');
    } finally {
      global.Utilities = savedUtils;
      global.formatDateTokyo_ = savedFormat;
    }
  });
});
