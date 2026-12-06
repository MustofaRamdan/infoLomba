const pino = require('pino');

const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  redact: {
    paths: ['sessionid', 'IG_SESSION_ID', 'headers.cookie', 'cookie'],
    censor: '[REDACTED]',
  },
});

module.exports = logger;
