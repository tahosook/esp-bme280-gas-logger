function parseSensorRequest_(e) {
  if (!e || !e.postData || typeof e.postData.contents !== 'string') {
    return { success: false, error: 'invalid_json' };
  }
  try {
    const payload = JSON.parse(e.postData.contents);
    return { success: true, payload };
  } catch (error) {
    return { success: false, error: 'invalid_json' };
  }
}

function secureCompare_(given, secret) {
  if (typeof given !== 'string' || typeof secret !== 'string') {
    return false;
  }
  let mismatch = given.length === secret.length ? 0 : 1;
  const a = mismatch === 1 ? secret : given;
  for (let i = 0; i < secret.length; i += 1) {
    mismatch |= a.charCodeAt(i) ^ secret.charCodeAt(i);
  }
  return mismatch === 0;
}

function authenticateSensorToken_(payload, properties) {
  if (!payload || typeof payload.token !== 'string' || !properties) {
    return false;
  }
  const apiTokenKey = (typeof SCRIPT_PROPERTY_KEYS !== 'undefined' && SCRIPT_PROPERTY_KEYS.apiToken) || 'API_TOKEN';
  const apiToken = typeof properties.getProperty === 'function'
    ? properties.getProperty(apiTokenKey)
    : properties[apiTokenKey];
  return typeof apiToken === 'string' && secureCompare_(payload.token, apiToken);
}

function handleSensorPost_(e) {
  const parsed = parseSensorRequest_(e);
  if (!parsed.success) {
    return errorResponse_(parsed.error);
  }

  const payload = parsed.payload;
  const validationError = validateSensorPayload_(payload);
  if (validationError) {
    return errorResponse_(validationError);
  }

  try {
    const properties = PropertiesService.getScriptProperties();
    if (!authenticateSensorToken_(payload, properties)) {
      return errorResponse_('invalid_token');
    }

    checkAndAppendMeasurement_(payload, properties);
    return successResponse_();
  } catch (error) {
    if (typeof logError_ === 'function') {
      logError_('ingest', 'sensor_post', 'internal_error', error);
    } else {
      console.error('internal_error');
    }
    return errorResponse_('internal_error');
  }
}

function validateMeasurementLimits_(payload) {
  const measurementNames = ['temp', 'press', 'hum'];
  for (let i = 0; i < measurementNames.length; i += 1) {
    const name = measurementNames[i];
    const value = payload[name];
    const limit = LIMITS[name];
    if (typeof value !== 'number' || !isFinite(value) ||
        value < limit.min || value > limit.max) {
      return false;
    }
  }
  return true;
}

function validateSensorPayload_(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return 'invalid_payload';
  }

  if (typeof payload.api_version !== 'number' ||
      !isFinite(payload.api_version) || payload.api_version !== 1) {
    return 'invalid_api_version';
  }

  if (typeof payload.token !== 'string' || payload.token.length === 0) {
    return 'invalid_token';
  }

  if (!validateMeasurementLimits_(payload)) {
    return 'invalid_payload';
  }

  return null;
}

function isDuplicateMeasurement_(sheet, payload, dupWindowSec, now) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 1) {
    return false;
  }

  const lastValues = sheet.getRange(lastRow, 1, 1, 5).getValues()[0];
  const lastTimestamp = lastValues[0];
  const lastTemp = lastValues[1];
  const lastPress = lastValues[2];
  const lastHum = lastValues[3];

  const hasValidTimestamp = Object.prototype.toString.call(lastTimestamp) === '[object Date]' &&
      !isNaN(lastTimestamp.getTime());

  if (!hasValidTimestamp) {
    return false;
  }

  const elapsedSec = (now.getTime() - lastTimestamp.getTime()) / 1000;
  return elapsedSec >= 0 &&
      elapsedSec <= dupWindowSec &&
      lastTemp === payload.temp &&
      lastPress === payload.press &&
      lastHum === payload.hum;
}

function applyMonitorStateSafely_(sheet, lastAppendedRow, payload, preloadedConfig) {
  if (typeof updateMonitorState_ !== 'function') {
    return;
  }
  try {
    const monitorResult = updateMonitorState_(payload, preloadedConfig);
    if (!monitorResult) {
      return;
    }

    if (monitorResult.anomaly) {
      sheet.getRange(lastAppendedRow, 5).setValue('anomaly');
    } else if (monitorResult.notification) {
      sheet.getRange(lastAppendedRow, 5).setValue('alert');
    }

    if (monitorResult.notification && typeof pushMonitorNotification_ === 'function') {
      try {
        pushMonitorNotification_(monitorResult.notification.text);
      } catch (err) {
        if (typeof logError_ === 'function') {
          logError_('ingest', 'line_push', 'push_failed', err);
        }
      }
    }
  } catch (error) {
    if (typeof logError_ === 'function') {
      logError_('ingest', 'monitor', 'monitor_update_failed', error);
    } else {
      console.error('monitor_update_failed');
    }
  }
}

function getIngestSheet_(properties) {
  const spreadsheetIdKey = (typeof SCRIPT_PROPERTY_KEYS !== 'undefined' && SCRIPT_PROPERTY_KEYS.spreadsheetId) || 'SPREADSHEET_ID';
  const spreadsheetId = properties.getProperty(spreadsheetIdKey);
  if (!spreadsheetId) {
    throw new Error('missing spreadsheet configuration');
  }

  const spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  const sheet = getRawDataSheet_(spreadsheet, properties);
  if (!sheet) {
    throw new Error('sheet not found');
  }
  return sheet;
}

function isTypedColumnFormatError_(error) {
  const message = error && error.message ? String(error.message) : String(error || '');
  const lower = message.toLowerCase();
  return message.indexOf('型付きの列') !== -1 || lower.indexOf('typed column') !== -1;
}

function logIngestFormatError_(errorCode, formatError) {
  if (typeof logError_ === 'function') {
    logError_('ingest', 'sheet_format', errorCode, formatError);
  }
}

function applyTimestampFormatWithRetry_(sheet, row, maxAttempts) {
  const format = (typeof TIMESTAMP_NUMBER_FORMAT !== 'undefined' && TIMESTAMP_NUMBER_FORMAT) || 'yyyy-MM-dd HH:mm:ss';
  const attempts = (typeof maxAttempts === 'number' && maxAttempts > 0) ? Math.floor(maxAttempts) : 2;
  let lastError = null;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      sheet.getRange(row, 1).setNumberFormat(format);
      return { applied: true, skippedTypedColumn: false };
    } catch (formatError) {
      lastError = formatError;
      if (isTypedColumnFormatError_(formatError)) {
        logIngestFormatError_('typed_column_format_skipped', formatError);
        return { applied: false, skippedTypedColumn: true, error: formatError };
      }
      if (attempt < attempts - 1 && typeof Utilities !== 'undefined' && typeof Utilities.sleep === 'function') {
        Utilities.sleep(200);
      }
    }
  }

  logIngestFormatError_('timestamp_format_failed', lastError);
  return { applied: false, skippedTypedColumn: false, error: lastError };
}

function hasValidTimestampDisplay_(sheet, row, expectedFormat) {
  const range = sheet.getRange(row, 1, 1, 1);
  if (typeof range.getNumberFormats === 'function') {
    const formats = range.getNumberFormats();
    if (formats && formats[0] && formats[0][0] !== expectedFormat) {
      return false;
    }
  }
  if (typeof range.getDisplayValues === 'function') {
    const displays = range.getDisplayValues();
    const displayVal = (displays && displays[0] && displays[0][0] !== undefined) ? String(displays[0][0]) : '';
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(displayVal)) {
      return false;
    }
  }
  return true;
}

function rollbackUnformattedRow_(sheet, row) {
  if (typeof sheet.deleteRow === 'function') {
    sheet.deleteRow(row);
  } else if (typeof sheet.deleteRows === 'function') {
    sheet.deleteRows(row, 1);
  }
}

function verifyAndEnsureTimestampFormat_(sheet, row) {
  const expectedFormat = (typeof TIMESTAMP_NUMBER_FORMAT !== 'undefined' && TIMESTAMP_NUMBER_FORMAT) || 'yyyy-MM-dd HH:mm:ss';
  if (hasValidTimestampDisplay_(sheet, row, expectedFormat)) {
    return;
  }

  const retryResult = applyTimestampFormatWithRetry_(sheet, row, 2);
  if (retryResult.skippedTypedColumn) {
    return;
  }
  if (retryResult.applied && hasValidTimestampDisplay_(sheet, row, expectedFormat)) {
    return;
  }

  const verifyError = retryResult.error || new Error('Timestamp format verification failed after write');
  logIngestFormatError_('timestamp_format_verification_failed', verifyError);
  rollbackUnformattedRow_(sheet, row);
  throw verifyError;
}

function ensureSheetRowCapacity_(sheet, targetRow) {
  if (typeof sheet.getMaxRows !== 'function' || typeof sheet.insertRowsAfter !== 'function') {
    return;
  }
  const maxRows = sheet.getMaxRows();
  if (maxRows > 0 && maxRows < targetRow) {
    sheet.insertRowsAfter(maxRows, targetRow - maxRows);
  }
}

function resetWatchdogSafely_() {
  if (typeof resetWatchdogState_ !== 'function') {
    return;
  }
  try {
    resetWatchdogState_();
  } catch (error) {
    if (typeof logError_ === 'function') {
      logError_('ingest', 'watchdog', 'watchdog_reset_failed', error);
    }
  }
}

function appendMeasurementRowWithFormat_(sheet, targetRow, now, payload) {
  ensureSheetRowCapacity_(sheet, targetRow);
  const formatResult = applyTimestampFormatWithRetry_(sheet, targetRow, 2);
  if (!formatResult.applied && !formatResult.skippedTypedColumn) {
    throw formatResult.error || new Error('Timestamp format application failed');
  }

  sheet.getRange(targetRow, 1, 1, 5).setValues([[now, payload.temp, payload.press, payload.hum, '']]);
  if (!formatResult.skippedTypedColumn) {
    verifyAndEnsureTimestampFormat_(sheet, targetRow);
  }
}

function checkAndAppendMeasurement_(payload, properties) {
  const sheet = getIngestSheet_(properties);
  const config = typeof getMergedConfig_ === 'function' ? getMergedConfig_() : (typeof DEFAULT_CONFIG !== 'undefined' ? DEFAULT_CONFIG : {});
  const lockTimeoutMs = config.INGEST_LOCK_TIMEOUT_MS || 15000;
  const dupWindowSec = typeof config.SENSOR_DUPLICATION_WINDOW_SECONDS === 'number' ? config.SENSOR_DUPLICATION_WINDOW_SECONDS : 180;

  const lock = LockService.getScriptLock();
  lock.waitLock(lockTimeoutMs);

  try {
    const now = new Date();
    if (isDuplicateMeasurement_(sheet, payload, dupWindowSec, now)) {
      return false;
    }

    const targetRow = sheet.getLastRow() + 1;
    appendMeasurementRowWithFormat_(sheet, targetRow, now, payload);
    resetWatchdogSafely_();
    applyMonitorStateSafely_(sheet, targetRow, payload, config);

    return true;
  } finally {
    lock.releaseLock();
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    parseSensorRequest_,
    secureCompare_,
    authenticateSensorToken_,
    handleSensorPost_,
    validateMeasurementLimits_,
    validateSensorPayload_,
    isDuplicateMeasurement_,
    getIngestSheet_,
    applyMonitorStateSafely_,
    isTypedColumnFormatError_,
    applyTimestampFormatWithRetry_,
    hasValidTimestampDisplay_,
    rollbackUnformattedRow_,
    verifyAndEnsureTimestampFormat_,
    ensureSheetRowCapacity_,
    resetWatchdogSafely_,
    appendMeasurementRowWithFormat_,
    checkAndAppendMeasurement_
  };
}
