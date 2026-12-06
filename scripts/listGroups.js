const fs = require('fs');
const qrcode = require('qrcode-terminal');
const {
  default: makeWASocket,
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} = require('@whiskeysockets/baileys');
const config = require('../src/config');
const logger = require('../src/logger');

async function listGroups() {
  fs.mkdirSync(config.paths.authDir, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(config.paths.authDir);
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger: logger.child({ module: 'listGroups' }, { level: 'silent' }),
    printQRInTerminal: false,
    markOnlineOnConnect: false,
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log('\nScan QR code below to authenticate WhatsApp:\n');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'open') {
      try {
        const groups = await sock.groupFetchAllParticipating();
        const entries = Object.values(groups);
        console.log(`\nFound ${entries.length} WhatsApp group(s):\n`);
        for (const group of entries) {
          console.log(`- ${group.subject || '(No Name)'}  -->  ${group.id}`);
        }
        console.log('\nCopy the desired JID(s) into TARGET_GROUP_JIDS in .env\n');
      } catch (err) {
        console.error('Failed to fetch groups:', err.message);
      } finally {
        process.exit(0);
      }
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      if (statusCode === DisconnectReason.loggedOut) {
        console.error('Session logged out. Delete auth_info_baileys/ and try again.');
        process.exit(1);
      }
      setTimeout(() => {
        listGroups().catch((err) => {
          console.error(err);
          process.exit(1);
        });
      }, 2000);
    }
  });
}

listGroups().catch((err) => {
  console.error('Error:', err);
  process.exit(1);
});
