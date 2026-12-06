const http = require('http');
const cron = require('node-cron');
const config = require('./config');
const logger = require('./logger');
const store = require('./store');
const formatter = require('./formatter');
const igService = require('./igService');
const waService = require('./waService');

let isRunning = false;
let consecutiveFailedCycles = 0;

const healthState = {
  status: 'starting',
  lastSuccessAt: null,
  lastRunAt: null,
  totalSent: 0,
  lastError: null,
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomBetween(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function isWithinQuietHours(date = new Date()) {
  const start = config.quietHoursStart;
  const end = config.quietHoursEnd;
  if (start === end) return false;

  const hour = date.getHours();
  if (start < end) {
    return hour >= start && hour < end;
  }
  return hour >= start || hour < end;
}

function sortAndFilterRecentPosts(posts, maxAgeHours = config.maxPostAgeHours, now = Date.now()) {
  const maxAgeMs = maxAgeHours * 60 * 60 * 1000;
  return [...posts]
    .sort((a, b) => a.takenAt - b.takenAt)
    .filter((post) => now - post.takenAt <= maxAgeMs);
}

async function deliverPost(username, post, targetGroups) {
  const caption = formatter.formatPostMessage(username, post);
  let imageBuffer = null;

  if (post.imageUrl) {
    try {
      imageBuffer = await igService.downloadImageBuffer(post.imageUrl);
    } catch (err) {
      logger.warn({ err, username, shortcode: post.shortcode }, 'Image download failed, falling back to text');
    }
  }

  const payload = imageBuffer
    ? { image: imageBuffer, caption }
    : { text: caption };

  let deliveredCount = 0;
  for (const jid of targetGroups) {
    try {
      await waService.sendToGroup(jid, payload);
      deliveredCount += 1;
    } catch (err) {
      logger.error({ err, jid, username, shortcode: post.shortcode }, 'Failed sending post to group');
    }
  }

  return deliveredCount > 0;
}

async function runCycle() {
  if (isRunning) {
    logger.warn('Previous cycle still running, skipping this trigger (anti-overlap)');
    return;
  }

  if (isWithinQuietHours()) {
    logger.info('Within quiet hours, skipping polling cycle');
    return;
  }

  if (!waService.isWaReady()) {
    logger.warn('WhatsApp is not ready yet, skipping polling cycle');
    return;
  }

  const targetGroups = waService.getValidTargetGroups();
  if (targetGroups.length === 0) {
    logger.warn('No valid target WhatsApp groups available, skipping cycle');
    return;
  }

  isRunning = true;
  healthState.lastRunAt = new Date().toISOString();
  logger.info('Starting IG polling cycle');

  try {
    const targets = store.loadTargets();
    const history = store.loadHistory();

    if (targets.accounts.length === 0) {
      logger.warn('No target IG accounts configured in data/targets.json');
      return;
    }

    const pendingQueue = [];
    let successfulAccountFetches = 0;

    for (let i = 0; i < targets.accounts.length; i += 1) {
      const username = targets.accounts[i];

      if (i > 0) {
        const delay = randomBetween(config.accountDelayMs.min, config.accountDelayMs.max);
        await sleep(delay);
      }

      try {
        const posts = await igService.fetchLatestPosts(username, config.postsPerAccountLimit);
        successfulAccountFetches += 1;

        // FR-04: Baseline first-run — record existing IDs without sending anything
        if (!store.hasAccountHistory(history, username)) {
          const baselineIds = posts.map((p) => p.id);
          store.recordPostIds(history, username, baselineIds);
          logger.info(
            { username, count: baselineIds.length },
            'Baseline recorded for new IG account (no messages sent)'
          );
          continue;
        }

        // Sort oldest-to-newest by takenAt and ignore posts older than maxPostAgeHours (e.g. pinned old posts)
        const orderedPosts = sortAndFilterRecentPosts(posts);
        for (const post of orderedPosts) {
          if (store.hasPostId(history, username, post.id)) {
            continue;
          }

          if (!formatter.matchesKeywords(post.caption, targets.keywords, targets.enableKeywordFilter)) {
            logger.debug({ username, shortcode: post.shortcode }, 'Post filtered out by keywords');
            continue;
          }

          pendingQueue.push({ username, post });
        }
      } catch (err) {
        if (err instanceof igService.IgAuthError) {
          logger.error({ err, username, reason: err.reason }, 'Instagram auth/challenge error');
          await waService.sendAdminNotification(
            `Sesi Instagram bermasalah (${err.reason}) saat cek @${username}: ${err.message}`
          );
          continue;
        }
        logger.error({ err, username }, 'Failed fetching posts from IG account');
      }
    }

    if (successfulAccountFetches === 0) {
      consecutiveFailedCycles += 1;
      healthState.lastError = 'All IG account fetches failed in cycle';
      logger.error({ consecutiveFailedCycles }, 'Cycle failed completely (0 accounts fetched)');

      if (consecutiveFailedCycles >= 3) {
        await waService.sendAdminNotification(
          `3 siklus berturut-turut gagal total mengambil data Instagram. Periksa koneksi atau sessionid.`
        );
      }
      return;
    }

    consecutiveFailedCycles = 0;

    // FR-08: Max 10 messages per cycle, remainder deferred to next cycle
    const batch = pendingQueue.slice(0, config.maxMessagesPerCycle);
    if (pendingQueue.length > config.maxMessagesPerCycle) {
      logger.info(
        { totalPending: pendingQueue.length, batchSize: batch.length },
        'Queue capped at maxMessagesPerCycle; remaining posts deferred'
      );
    }

    for (let i = 0; i < batch.length; i += 1) {
      const { username, post } = batch[i];

      if (i > 0) {
        const delay = randomBetween(config.messageDelayMs.min, config.messageDelayMs.max);
        await sleep(delay);
      }

      const sent = await deliverPost(username, post, targetGroups);
      if (sent) {
        store.clearFailure(history, username, post.id);
        store.recordPostIds(history, username, [post.id]);
        healthState.totalSent += 1;
        logger.info({ username, shortcode: post.shortcode }, 'Post forwarded to target groups');
      } else {
        const failInfo = store.recordFailure(history, username, post.id);
        logger.warn(
          { username, shortcode: post.shortcode, attempts: failInfo.count, exhausted: failInfo.exhausted },
          'Failed delivering post to WhatsApp'
        );
      }
    }

    healthState.lastSuccessAt = new Date().toISOString();
    healthState.lastError = null;
    healthState.status = 'healthy';
    logger.info({ processed: batch.length }, 'Completed IG polling cycle');
  } catch (err) {
    consecutiveFailedCycles += 1;
    healthState.lastError = err.message;
    logger.error({ err, consecutiveFailedCycles }, 'Unexpected error in polling cycle');
  } finally {
    isRunning = false;
  }
}

function startHealthServer() {
  if (!config.enableHealthServer) return null;

  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      const memMb = Math.round((process.memoryUsage().rss / 1024 / 1024) * 100) / 100;
      const body = JSON.stringify({
        status: waService.isWaReady() ? healthState.status : 'wa_disconnected',
        waConnected: waService.isWaReady(),
        validTargetGroups: waService.getValidTargetGroups().length,
        lastRunAt: healthState.lastRunAt,
        lastSuccessAt: healthState.lastSuccessAt,
        totalSent: healthState.totalSent,
        consecutiveFailedCycles,
        lastError: healthState.lastError,
        memoryRssMb: memMb,
        uptimeSeconds: Math.floor(process.uptime()),
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(body);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  server.listen(config.port, () => {
    logger.info({ port: config.port }, 'Health endpoint listening on GET /health');
  });

  return server;
}

function schedulePolling() {
  const cronExpression = `*/${config.pollIntervalMinutes} * * * *`;
  logger.info(
    {
      cronExpression,
      jitterMinutes: config.jitterMinutes,
      quietHours: `${config.quietHoursStart}:00-${config.quietHoursEnd}:00`,
    },
    'Scheduler initialized'
  );

  cron.schedule(cronExpression, () => {
    const maxJitterMs = config.jitterMinutes * 60 * 1000;
    const jitterMs = maxJitterMs > 0 ? randomBetween(0, maxJitterMs) : 0;
    logger.info({ jitterSeconds: Math.round(jitterMs / 1000) }, 'Cron triggered, applying jitter');
    setTimeout(() => {
      runCycle().catch((err) => logger.error({ err }, 'Unhandled error in scheduled cycle'));
    }, jitterMs);
  });
}

async function main() {
  logger.info('Starting Auto-Forwarder Info Lomba IG ke WhatsApp (v2.0)');
  startHealthServer();
  schedulePolling();

  let initialCycleTriggered = false;
  await waService.connectWhatsApp({
    onReady: () => {
      healthState.status = 'ready';
      if (!initialCycleTriggered) {
        initialCycleTriggered = true;
        runCycle().catch((err) => logger.error({ err }, 'Initial cycle error'));
      }
    },
    onLoggedOut: () => {
      healthState.status = 'logged_out';
      healthState.lastError = 'WhatsApp logged out';
      logger.error('Bot stopped sending because WhatsApp logged out. Please re-authenticate.');
    },
  });
}

if (require.main === module) {
  main().catch((err) => {
    logger.fatal({ err }, 'Fatal startup error');
    process.exit(1);
  });
}

module.exports = {
  runCycle,
  isWithinQuietHours,
  sortAndFilterRecentPosts,
};
