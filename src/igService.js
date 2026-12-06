const config = require('./config');
const logger = require('./logger');

const IG_APP_ID = '936619743392459';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

class IgAuthError extends Error {
  constructor(message, reason = 'auth_error') {
    super(message);
    this.name = 'IgAuthError';
    this.reason = reason;
  }
}

function buildHeaders() {
  const headers = {
    'User-Agent': USER_AGENT,
    'X-IG-App-ID': IG_APP_ID,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9,id;q=0.8',
    Referer: 'https://www.instagram.com/',
  };

  if (config.igSessionId) {
    headers.Cookie = `sessionid=${config.igSessionId}`;
  }

  return headers;
}

function extractImageUrl(node) {
  if (!node) return null;

  // GraphQL edge node format
  if (node.display_url) return node.display_url;
  if (node.thumbnail_src) return node.thumbnail_src;

  // v1 feed item format
  if (node.carousel_media && Array.isArray(node.carousel_media) && node.carousel_media.length > 0) {
    const firstSlide = node.carousel_media[0];
    const candidate = firstSlide?.image_versions2?.candidates?.[0]?.url;
    if (candidate) return candidate;
  }
  if (node.image_versions2?.candidates?.[0]?.url) {
    return node.image_versions2.candidates[0].url;
  }
  return null;
}

function detectMediaType(node) {
  if (node.is_video || node.media_type === 2 || node.__typename === 'GraphVideo') {
    return 'video';
  }
  if (
    node.media_type === 8 ||
    node.__typename === 'GraphSidecar' ||
    Array.isArray(node.carousel_media)
  ) {
    return 'carousel';
  }
  return 'image';
}

function normalizeGraphNode(node) {
  const captionEdge = node.edge_media_to_caption?.edges?.[0]?.node?.text;
  return {
    id: String(node.id),
    shortcode: node.shortcode,
    caption: captionEdge || '',
    imageUrl: extractImageUrl(node),
    mediaType: detectMediaType(node),
    takenAt: node.taken_at_timestamp ? Number(node.taken_at_timestamp) * 1000 : Date.now(),
  };
}

function normalizeV1Item(item) {
  return {
    id: String(item.pk || item.id),
    shortcode: item.code,
    caption: item.caption?.text || '',
    imageUrl: extractImageUrl(item),
    mediaType: detectMediaType(item),
    takenAt: item.taken_at ? Number(item.taken_at) * 1000 : Date.now(),
  };
}

/**
 * Adapter interface:
 * fetchLatestPosts(username, limit) -> [{ id, shortcode, caption, imageUrl, mediaType, takenAt }]
 */
async function fetchLatestPosts(username, limit = 3) {
  if (!config.igSessionId) {
    throw new IgAuthError('IG_SESSION_ID is not configured in .env', 'missing_session');
  }

  const url = `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(
    username
  )}`;

  const response = await fetch(url, {
    method: 'GET',
    headers: buildHeaders(),
    redirect: 'manual',
  });

  if (response.status === 302 || response.status === 401 || response.status === 403) {
    const location = response.headers.get('location') || '';
    const isChallenge = location.includes('challenge') || location.includes('login');
    throw new IgAuthError(
      `Instagram session rejected or challenged (HTTP ${response.status})`,
      isChallenge ? 'challenge_or_expired' : 'unauthorized'
    );
  }

  if (response.status === 404) {
    logger.warn({ username }, 'Instagram account not found (404)');
    return [];
  }

  if (response.status === 429) {
    throw new Error(`Instagram rate limit (429) while fetching @${username}`);
  }

  if (!response.ok) {
    throw new Error(`Instagram HTTP ${response.status} while fetching @${username}`);
  }

  const data = await response.json();

  if (data.status === 'fail' && (data.checkpoint_url || data.message === 'login_required')) {
    throw new IgAuthError(
      `Instagram checkpoint/login required: ${data.message || 'challenge'}`,
      'challenge_or_expired'
    );
  }

  const edges = data?.data?.user?.edge_owner_to_timeline_media?.edges;
  if (Array.isArray(edges)) {
    return edges
      .map((edge) => normalizeGraphNode(edge.node))
      .sort((a, b) => b.takenAt - a.takenAt)
      .slice(0, limit);
  }

  const items = data?.items;
  if (Array.isArray(items)) {
    return items
      .map(normalizeV1Item)
      .sort((a, b) => b.takenAt - a.takenAt)
      .slice(0, limit);
  }

  logger.warn({ username }, 'Unexpected Instagram API response shape');
  return [];
}

/**
 * Download Instagram image URL into a Buffer immediately (CDN URLs expire).
 */
async function downloadImageBuffer(imageUrl) {
  if (!imageUrl) return null;

  const response = await fetch(imageUrl, {
    method: 'GET',
    headers: { 'User-Agent': USER_AGENT },
  });

  if (!response.ok) {
    throw new Error(`Failed to download image: HTTP ${response.status}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

module.exports = {
  IgAuthError,
  fetchLatestPosts,
  downloadImageBuffer,
};
