const assert = require('assert');
const fs = require('fs');
const path = require('path');

// Set up test env before requiring modules
process.env.TARGET_GROUP_JIDS = '120363012345678901@g.us';

const formatter = require('../src/formatter');
const store = require('../src/store');
const waService = require('../src/waService');
const config = require('../src/config');
const { sortAndFilterRecentPosts } = require('../src/index');

async function runTests() {
  console.log('Running unit tests...');

  // 1. Formatter tests
  const samplePost = {
    shortcode: 'ABC123xyz',
    caption: 'Lomba Karya Tulis Ilmiah Nasional 2026!\n\n\n\nHadiah total jutaan rupiah.\n#lomba #kti #mahasiswa',
  };
  const formatted = formatter.formatPostMessage('infolomba', samplePost);
  assert(formatted.includes('📢 *INFO LOMBA TERBARU*'), 'Should include header');
  assert(formatted.includes('Sumber: @infolomba'), 'Should include source username');
  assert(!formatted.includes('#lomba'), 'Should strip trailing hashtag block');
  assert(formatted.includes('🔗 https://www.instagram.com/p/ABC123xyz/'), 'Should include IG link');

  // Word boundary truncation test
  const longText = 'kata '.repeat(300);
  const truncated = formatter.truncateAtWordBoundary(longText, 900);
  assert(truncated.length <= 903, 'Truncated length should be within limit');
  assert(truncated.endsWith('...'), 'Truncated text should end with ...');

  // Keyword filter test
  assert.strictEqual(formatter.matchesKeywords('Info Lomba Nasional', ['lomba'], true), true);
  assert.strictEqual(formatter.matchesKeywords('Info Beasiswa', ['lomba'], true), false);
  assert.strictEqual(formatter.matchesKeywords('Info Beasiswa', ['lomba'], false), true);

  // 2. Store atomic write & backup recovery tests
  const tempHistoryFile = path.resolve(__dirname, '../data/history.test.json');
  const origHistoryPath = config.paths.historyFile;
  config.paths.historyFile = tempHistoryFile;

  try {
    if (fs.existsSync(tempHistoryFile)) fs.unlinkSync(tempHistoryFile);
    if (fs.existsSync(`${tempHistoryFile}.bak`)) fs.unlinkSync(`${tempHistoryFile}.bak`);

    const history = store.loadHistory();
    store.recordPostIds(history, 'testuser', ['id1', 'id2']);
    store.recordPostIds(history, 'testuser', ['id3']);
    assert(fs.existsSync(tempHistoryFile), 'history file should exist');
    assert(fs.existsSync(`${tempHistoryFile}.bak`), 'backup file should exist');

    // Corrupt primary file and test .bak recovery
    fs.writeFileSync(tempHistoryFile, '{corrupt json', 'utf8');
    const recovered = store.loadHistory();
    assert(store.hasPostId(recovered, 'testuser', 'id1'), 'Should recover id1 from .bak');

    // Test 3-retry exhaustion
    for (let i = 1; i <= 3; i += 1) {
      const res = store.recordFailure(recovered, 'testuser', 'failPost');
      assert.strictEqual(res.exhausted, i === 3);
    }
    assert(store.hasPostId(recovered, 'testuser', 'failPost'), 'Exhausted post should be marked in history');
  } finally {
    config.paths.historyFile = origHistoryPath;
    if (fs.existsSync(tempHistoryFile)) fs.unlinkSync(tempHistoryFile);
    if (fs.existsSync(`${tempHistoryFile}.bak`)) fs.unlinkSync(`${tempHistoryFile}.bak`);
  }

  // 3. Whitelist guard tests (FR-11)
  assert.strictEqual(waService.isWhitelistedGroup('120363012345678901@g.us'), true);
  assert.strictEqual(waService.isWhitelistedGroup('6281234567890@s.whatsapp.net'), false);
  assert.strictEqual(waService.isWhitelistedGroup('999999999@g.us'), false);

  let rejected = false;
  try {
    await waService.sendToGroup('6281234567890@s.whatsapp.net', { text: 'test' });
  } catch (err) {
    rejected = err.message.includes('Rejected non-whitelisted JID');
  }
  assert.strictEqual(rejected, true, 'sendToGroup must reject personal JID');

  // 4. Pinned & maxPostAgeHours (48h) sorting/filtering tests
  const now = Date.now();
  const hourMs = 60 * 60 * 1000;
  const mockPosts = [
    { id: 'pinned-old', takenAt: now - 72 * hourMs },
    { id: 'newest', takenAt: now - 1 * hourMs },
    { id: 'recent-older', takenAt: now - 10 * hourMs },
  ];
  const filtered = sortAndFilterRecentPosts(mockPosts, 48, now);
  assert.deepStrictEqual(
    filtered.map((p) => p.id),
    ['recent-older', 'newest'],
    'Should drop posts older than 48h and sort oldest-to-newest'
  );

  console.log('All unit tests passed!');
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
