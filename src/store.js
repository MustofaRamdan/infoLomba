const fs = require('fs');
const path = require('path');
const config = require('./config');
const logger = require('./logger');

const DEFAULT_TARGETS = {
  accounts: [],
  keywords: [],
  enableKeywordFilter: false,
};

function createEmptyHistory() {
  return {
    accounts: {},
    failures: {},
  };
}

/**
 * Load targets.json on every cycle so edits take effect without restart (FR-01).
 */
function loadTargets() {
  try {
    if (!fs.existsSync(config.paths.targetsFile)) {
      logger.warn({ file: config.paths.targetsFile }, 'targets.json not found, using defaults');
      return { ...DEFAULT_TARGETS };
    }
    const raw = fs.readFileSync(config.paths.targetsFile, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      accounts: Array.isArray(parsed.accounts)
        ? parsed.accounts.map((a) => String(a).trim().replace(/^@/, '')).filter(Boolean)
        : [],
      keywords: Array.isArray(parsed.keywords)
        ? parsed.keywords.map((k) => String(k).trim().toLowerCase()).filter(Boolean)
        : [],
      enableKeywordFilter: Boolean(parsed.enableKeywordFilter),
    };
  } catch (err) {
    logger.error({ err }, 'Failed to read targets.json');
    return { ...DEFAULT_TARGETS };
  }
}

function parseHistoryFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || typeof parsed.accounts !== 'object') {
    throw new Error('Invalid history schema');
  }
  return {
    accounts: parsed.accounts || {},
    failures: parsed.failures || {},
  };
}

/**
 * Load history.json; recover from history.json.bak if primary file is corrupt.
 */
function loadHistory() {
  const historyPath = config.paths.historyFile;
  const backupPath = `${historyPath}.bak`;

  if (!fs.existsSync(historyPath)) {
    if (fs.existsSync(backupPath)) {
      try {
        const recovered = parseHistoryFile(backupPath);
        logger.warn('history.json missing, recovered from history.json.bak');
        saveHistory(recovered);
        return recovered;
      } catch (err) {
        logger.error({ err }, 'Failed to recover from history.json.bak');
      }
    }
    return createEmptyHistory();
  }

  try {
    return parseHistoryFile(historyPath);
  } catch (err) {
    logger.error({ err }, 'history.json corrupt, attempting recovery from .bak');
    if (fs.existsSync(backupPath)) {
      try {
        const recovered = parseHistoryFile(backupPath);
        saveHistory(recovered);
        logger.info('Successfully recovered history.json from backup');
        return recovered;
      } catch (bakErr) {
        logger.error({ err: bakErr }, 'Backup history.json.bak is also corrupt');
      }
    }
    return createEmptyHistory();
  }
}

/**
 * Atomic write: write to temp file, copy current file to .bak, then rename temp -> history.json.
 */
function saveHistory(history) {
  const historyPath = config.paths.historyFile;
  const backupPath = `${historyPath}.bak`;
  const tempPath = `${historyPath}.tmp`;

  fs.mkdirSync(path.dirname(historyPath), { recursive: true });
  fs.writeFileSync(tempPath, JSON.stringify(history, null, 2), 'utf8');

  if (fs.existsSync(historyPath)) {
    try {
      fs.copyFileSync(historyPath, backupPath);
    } catch (err) {
      logger.warn({ err }, 'Failed to update history.json.bak');
    }
  }

  fs.renameSync(tempPath, historyPath);
}

function hasAccountHistory(history, username) {
  return Array.isArray(history.accounts[username]);
}

function hasPostId(history, username, postId) {
  const list = history.accounts[username];
  return Array.isArray(list) && list.includes(postId);
}

function recordPostIds(history, username, postIds) {
  if (!Array.isArray(history.accounts[username])) {
    history.accounts[username] = [];
  }
  const existing = history.accounts[username];
  for (const id of postIds) {
    if (!existing.includes(id)) {
      existing.push(id);
    }
  }
  if (existing.length > config.maxHistoryPerAccount) {
    history.accounts[username] = existing.slice(-config.maxHistoryPerAccount);
  }
  saveHistory(history);
}

function getFailureCount(history, username, postId) {
  const key = `${username}:${postId}`;
  return history.failures[key] || 0;
}

function recordFailure(history, username, postId) {
  const key = `${username}:${postId}`;
  const count = (history.failures[key] || 0) + 1;
  history.failures[key] = count;

  if (count >= config.maxSendRetries) {
    delete history.failures[key];
    recordPostIds(history, username, [postId]);
    return { exhausted: true, count };
  }

  saveHistory(history);
  return { exhausted: false, count };
}

function clearFailure(history, username, postId) {
  const key = `${username}:${postId}`;
  if (history.failures[key]) {
    delete history.failures[key];
    saveHistory(history);
  }
}

module.exports = {
  loadTargets,
  loadHistory,
  saveHistory,
  hasAccountHistory,
  hasPostId,
  recordPostIds,
  getFailureCount,
  recordFailure,
  clearFailure,
};
