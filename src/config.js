const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

function parseIntEnv(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

function parseBoolEnv(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return value.toLowerCase() === 'true';
}

function parseGroupJids(raw) {
  if (!raw) return [];
  return raw
    .split(',')
    .map((jid) => jid.trim())
    .filter((jid) => jid.length > 0);
}

const config = {
  targetGroupJids: parseGroupJids(process.env.TARGET_GROUP_JIDS),
  waPairingNumber: (process.env.WA_PAIRING_NUMBER || '').replace(/\D/g, ''),
  enableAdminNotif: parseBoolEnv(process.env.ENABLE_ADMIN_NOTIF, true),
  adminNumber: (process.env.ADMIN_NUMBER || '').replace(/\D/g, ''),
  igSessionId: (process.env.IG_SESSION_ID || '').trim(),
  pollIntervalMinutes: Math.max(30, parseIntEnv(process.env.POLL_INTERVAL_MINUTES, 45)),
  jitterMinutes: Math.max(0, parseIntEnv(process.env.JITTER_MINUTES, 5)),
  quietHoursStart: parseIntEnv(process.env.QUIET_HOURS_START, 0),
  quietHoursEnd: parseIntEnv(process.env.QUIET_HOURS_END, 5),
  enableHealthServer: parseBoolEnv(process.env.ENABLE_HEALTH_SERVER, true),
  port: parseIntEnv(process.env.PORT, 3000),
  maxHistoryPerAccount: 500,
  maxMessagesPerCycle: 10,
  maxSendRetries: 3,
  postsPerAccountLimit: 3,
  maxPostAgeHours: Math.max(1, parseIntEnv(process.env.MAX_POST_AGE_HOURS, 48)),
  accountDelayMs: { min: 5000, max: 15000 },
  messageDelayMs: { min: 3000, max: 8000 },
  paths: {
    authDir: path.resolve(__dirname, '../auth_info_baileys'),
    targetsFile: path.resolve(__dirname, '../data/targets.json'),
    historyFile: path.resolve(__dirname, '../data/history.json'),
  },
};

module.exports = config;
