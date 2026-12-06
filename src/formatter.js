const MAX_CAPTION_LENGTH = 900;

/**
 * Remove trailing hashtag blocks and excessive blank lines.
 */
function cleanCaption(rawCaption) {
  if (!rawCaption) return '';

  let text = String(rawCaption).replace(/\r\n/g, '\n').trim();

  // Remove trailing lines that consist mostly/entirely of hashtags
  const lines = text.split('\n');
  while (lines.length > 0) {
    const lastLine = lines[lines.length - 1].trim();
    if (lastLine === '' || /^(#[\w\d_.]+\s*)+$/i.test(lastLine)) {
      lines.pop();
    } else {
      break;
    }
  }

  text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return text;
}

/**
 * Truncate text at a word boundary to maxLength, appending "...".
 */
function truncateAtWordBoundary(text, maxLength = MAX_CAPTION_LENGTH) {
  if (!text || text.length <= maxLength) return text;

  const sliced = text.slice(0, maxLength);
  const lastSpace = Math.max(sliced.lastIndexOf(' '), sliced.lastIndexOf('\n'));
  const cutIndex = lastSpace > Math.floor(maxLength * 0.6) ? lastSpace : maxLength;

  return `${sliced.slice(0, cutIndex).trimEnd()}...`;
}

/**
 * Check if caption matches any keyword (case-insensitive) when filter is enabled.
 */
function matchesKeywords(caption, keywords, enableKeywordFilter) {
  if (!enableKeywordFilter) return true;
  if (!Array.isArray(keywords) || keywords.length === 0) return true;

  const normalized = String(caption || '').toLowerCase();
  return keywords.some((kw) => normalized.includes(kw.toLowerCase()));
}

/**
 * Format post into WhatsApp message per PRD Section 7.
 */
function formatPostMessage(username, post) {
  const cleaned = cleanCaption(post.caption);
  const truncated = truncateAtWordBoundary(cleaned, MAX_CAPTION_LENGTH);
  const postUrl = `https://www.instagram.com/p/${post.shortcode}/`;

  const body = truncated ? `${truncated}\n\n` : '';
  return `📢 *INFO LOMBA TERBARU*\nSumber: @${username}\n\n${body}🔗 ${postUrl}`;
}

module.exports = {
  cleanCaption,
  truncateAtWordBoundary,
  matchesKeywords,
  formatPostMessage,
};
