const fs = require('fs');
const qrcode = require('qrcode-terminal');
const {
  default: makeWASocket,
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} = require('@whiskeysockets/baileys');
const config = require('./config');
const logger = require('./logger');

let sock = null;
let isConnected = false;
let isLoggedOut = false;
let validTargetGroups = new Set();
let reconnectAttempts = 0;
let pairingCodeRequested = false;

function getSocket() {
  return sock;
}

function isWaReady() {
  return isConnected && sock !== null && !isLoggedOut;
}

function getValidTargetGroups() {
  return Array.from(validTargetGroups);
}

function isWhitelistedGroup(jid) {
  if (!jid || typeof jid !== 'string') return false;
  if (!jid.endsWith('@g.us')) return false;
  return config.targetGroupJids.includes(jid);
}

/**
 * Validate configured TARGET_GROUP_JIDS against joined groups on startup (FR-11).
 */
async function validateWhitelistedGroups() {
  if (!sock || !isConnected) return;

  if (config.targetGroupJids.length === 0) {
    logger.warn('TARGET_GROUP_JIDS is empty. No messages will be sent to any group.');
    validTargetGroups = new Set();
    return;
  }

  try {
    const groups = await sock.groupFetchAllParticipating();
    const joinedJids = new Set(Object.keys(groups));
    const validated = new Set();

    for (const jid of config.targetGroupJids) {
      if (!jid.endsWith('@g.us')) {
        logger.error({ jid }, 'Invalid group JID in TARGET_GROUP_JIDS (must end with @g.us)');
        continue;
      }
      if (!joinedJids.has(jid)) {
        logger.error(
          { jid },
          'Bot is NOT a member of whitelisted group. Skipping this group.'
        );
        continue;
      }
      validated.add(jid);
      logger.info({ jid, subject: groups[jid]?.subject }, 'Validated target WhatsApp group');
    }

    validTargetGroups = validated;
  } catch (err) {
    logger.error({ err }, 'Failed to fetch participating WhatsApp groups');
  }
}

/**
 * FR-11 Guard: The ONLY function allowed to send messages to WhatsApp groups.
 * Rejects any JID not in TARGET_GROUP_JIDS whitelist or not ending in @g.us.
 */
async function sendToGroup(jid, content) {
  if (!isWhitelistedGroup(jid)) {
    logger.warn({ jid }, 'BLOCKED sendToGroup: JID is not in TARGET_GROUP_JIDS whitelist or invalid');
    throw new Error(`Rejected non-whitelisted JID: ${jid}`);
  }

  if (validTargetGroups.size > 0 && !validTargetGroups.has(jid)) {
    logger.warn({ jid }, 'BLOCKED sendToGroup: Bot is not a verified member of target group');
    throw new Error(`Bot is not a member of group: ${jid}`);
  }

  if (!isWaReady()) {
    throw new Error('WhatsApp socket is not connected');
  }

  return sock.sendMessage(jid, content);
}

/**
 * FR-09 Single exception: send operational alert to ADMIN_NUMBER if enabled.
 */
async function sendAdminNotification(messageText) {
  if (!config.enableAdminNotif) {
    logger.info('Admin notification skipped (ENABLE_ADMIN_NOTIF=false)');
    return false;
  }
  if (!config.adminNumber) {
    logger.warn('Admin notification skipped (ADMIN_NUMBER not set)');
    return false;
  }
  if (!isWaReady()) {
    logger.warn('Admin notification skipped (WhatsApp not connected)');
    return false;
  }

  const adminJid = `${config.adminNumber}@s.whatsapp.net`;
  try {
    await sock.sendMessage(adminJid, { text: `⚠️ *[BOT ALERT]*\n${messageText}` });
    logger.info('Sent admin notification');
    return true;
  } catch (err) {
    logger.error({ err }, 'Failed to send admin notification');
    return false;
  }
}

async function connectWhatsApp({ onReady, onLoggedOut } = {}) {
  fs.mkdirSync(config.paths.authDir, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(config.paths.authDir);
  const { version } = await fetchLatestBaileysVersion();

  pairingCodeRequested = false;

  sock = makeWASocket({
    version,
    auth: state,
    logger: logger.child({ module: 'baileys' }, { level: 'warn' }),
    printQRInTerminal: false,
    generateHighQualityLinkPreview: false,
    markOnlineOnConnect: false,
  });

  sock.ev.on('creds.update', saveCreds);

  // FR-11: Do not reply to incoming messages from anyone
  sock.ev.on('messages.upsert', () => {});

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      if (config.waPairingNumber && !pairingCodeRequested && !state.creds.registered) {
        pairingCodeRequested = true;
        try {
          const code = await sock.requestPairingCode(config.waPairingNumber);
          logger.info({ code }, 'WhatsApp Pairing Code generated. Enter this on your phone.');
          console.log(`\n>>> WHATSAPP PAIRING CODE: ${code} <<<\n`);
        } catch (err) {
          logger.error({ err }, 'Failed to request pairing code, falling back to QR');
          qrcode.generate(qr, { small: true });
        }
      } else {
        logger.info('Scan the WhatsApp QR code below:');
        qrcode.generate(qr, { small: true });
      }
    }

    if (connection === 'open') {
      isConnected = true;
      isLoggedOut = false;
      reconnectAttempts = 0;
      logger.info('WhatsApp connected');
      await validateWhitelistedGroups();
      if (typeof onReady === 'function') {
        onReady();
      }
    }

    if (connection === 'close') {
      isConnected = false;
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const reasonLoggedOut = statusCode === DisconnectReason.loggedOut;

      if (reasonLoggedOut) {
        isLoggedOut = true;
        logger.error('WhatsApp session logged out! Stopping reconnect.');
        if (typeof onLoggedOut === 'function') {
          onLoggedOut();
        }
        return;
      }

      reconnectAttempts += 1;
      const backoffMs = Math.min(60000, 3000 * Math.pow(2, Math.min(reconnectAttempts - 1, 4)));
      logger.warn(
        { statusCode, reconnectAttempts, backoffMs },
        'WhatsApp disconnected, reconnecting with backoff...'
      );
      setTimeout(() => {
        connectWhatsApp({ onReady, onLoggedOut }).catch((err) => {
          logger.error({ err }, 'Error during WhatsApp reconnect');
        });
      }, backoffMs);
    }
  });

  return sock;
}

module.exports = {
  connectWhatsApp,
  getSocket,
  isWaReady,
  isWhitelistedGroup,
  getValidTargetGroups,
  validateWhitelistedGroups,
  sendToGroup,
  sendAdminNotification,
};
