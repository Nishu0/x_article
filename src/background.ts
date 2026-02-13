interface Author {
  username: string;
  displayName?: string;
  profileImageUrl?: string;
  lastChecked?: number;
}

interface Settings {
  notificationsEnabled: boolean;
}

interface Tweet {
  id: string;
  text: string;
  createdAt: string;
  author?: {
    userName: string;
    name: string;
  };
  entities?: {
    urls?: Array<{ expanded_url: string }>;
  };
}

interface ArticleInfo {
  title: string;
  preview_text: string;
  cover_media_img_url?: string;
  author?: {
    userName: string;
    name: string;
  };
}

// Backend API base URL
const BACKEND_URL = 'https://xarticlebackend-production.up.railway.app';
const CHECK_INTERVAL = 24 * 60 * 60 * 1000; // 24 hours

// API helper functions
async function fetchFromBackend(endpoint: string): Promise<any> {
  const response = await fetch(`${BACKEND_URL}${endpoint}`);
  if (!response.ok) {
    throw new Error(`Backend request failed: ${response.status}`);
  }
  return response.json();
}

// Check for new articles from followed authors
async function checkNewArticles(): Promise<void> {

  const result = await chrome.storage.local.get(['followed_authors', 'settings', 'seen_articles', 'new_articles']);
  const authors: Author[] = result.followed_authors || [];
  const settings: Settings = result.settings || { notificationsEnabled: true };
  const seenArticles: Set<string> = new Set(result.seen_articles || []);
  const existingNewArticles: any[] = result.new_articles || [];


  if (!settings.notificationsEnabled || authors.length === 0) {
    return;
  }

  for (const author of authors) {

    try {
      const tweets = await fetchUserTweets(author.username);

      for (const tweet of tweets) {
        const articleUrl = findArticleUrl(tweet);

        if (articleUrl) {

          // Use author-specific key for seen articles
          const seenKey = `${author.username.toLowerCase()}:${tweet.id}`;
          
          // Also check if this URL is already in new_articles
          const alreadyInDiscover = existingNewArticles.some(a => a.url === articleUrl);

          if (!seenArticles.has(seenKey) && !alreadyInDiscover) {

            const articleInfo = await fetchArticleDetails(tweet.id);

            if (articleInfo) {
              await showNotification(author, articleInfo, articleUrl);
              seenArticles.add(seenKey);
            } else {
            }
          } else {
          }
        }
      }

      author.lastChecked = Date.now();
    } catch (error) {
    }
  }

  await chrome.storage.local.set({
    seen_articles: Array.from(seenArticles),
    followed_authors: authors
  });

}

async function fetchUserTweets(username: string): Promise<Tweet[]> {

  try {
    const data = await fetchFromBackend(`/api/user/${username}/tweets`);
    
    // Response structure: { status, code, msg, data: { pin_tweet, tweets: [...] } }
    let tweets: Tweet[] = [];
    if (data.data?.tweets && Array.isArray(data.data.tweets)) {
      tweets = data.data.tweets;
    } else if (Array.isArray(data.tweets)) {
      tweets = data.tweets;
    } else if (Array.isArray(data.data)) {
      tweets = data.data;
    }

    return tweets;
  } catch (error) {
    return [];
  }
}

async function fetchArticleDetails(tweetId: string): Promise<ArticleInfo | null> {

  try {
    const data = await fetchFromBackend(`/api/article/${tweetId}`);
    return data.article || null;
  } catch (error) {
    return null;
  }
}

// Fetch user profile by username (for adding to inspirations)
async function fetchUserProfile(username: string): Promise<any> {

  try {
    const data = await fetchFromBackend(`/api/user/${username}`);
    return data.data || data;
  } catch (error) {
    return null;
  }
}

function findArticleUrl(tweet: any): string | null {
  // Check if tweet has article field (API provides this)
  if (tweet.article !== null && tweet.article !== undefined) {
    return tweet.url || `https://x.com/${tweet.author?.userName}/status/${tweet.id}`;
  }

  const text = tweet.text || '';

  // Check for article URLs in text
  const articlePatterns = [
    /https:\/\/x\.com\/\w+\/articles\/\d+/,
    /https:\/\/twitter\.com\/\w+\/articles\/\d+/
  ];

  for (const pattern of articlePatterns) {
    const match = text.match(pattern);
    if (match) {
      return match[0];
    }
  }

  // Check entities URLs
  if (tweet.entities?.urls) {
    for (const urlObj of tweet.entities.urls) {
      const url = urlObj.expanded_url || urlObj.url;
      if (url?.includes('/articles/')) {
        return url;
      }
    }
  }

  // Long tweets (500+ chars) might be articles
  if (text.length > 500 && tweet.author?.userName) {
    return `https://x.com/${tweet.author.userName}/status/${tweet.id}`;
  }

  return null;
}

async function showNotification(author: Author, article: ArticleInfo, url: string): Promise<void> {

  const notificationId = `new-article-${Date.now()}`;

  try {
    await chrome.notifications.create(notificationId, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: `New article from @${author.username}`,
      message: article.title || article.preview_text?.substring(0, 100) || 'New article available',
      priority: 2
    });
  } catch (e) {
  }

  // Store the new article for display in popup
  const result = await chrome.storage.local.get('new_articles');
  const newArticles: any[] = result.new_articles || [];

  // Add to beginning of list
  newArticles.unshift({
    id: notificationId,
    url,
    title: article.title,
    preview: article.preview_text?.substring(0, 150),
    image: article.cover_media_img_url,
    author: author.username,
    authorName: article.author?.name || author.displayName,
    timestamp: Date.now()
  });

  // Keep only last 20 articles
  if (newArticles.length > 20) {
    newArticles.pop();
  }

  await chrome.storage.local.set({ new_articles: newArticles });
  
  // Update extension badge to show article count
  chrome.action.setBadgeText({ text: newArticles.length.toString() });
  chrome.action.setBadgeBackgroundColor({ color: '#1DA1F2' });
  
}

// Handle notification clicks
chrome.notifications.onClicked.addListener(async (notificationId) => {
  const result = await chrome.storage.local.get(`notification_${notificationId}`);
  const data = result[`notification_${notificationId}`];

  if (data?.url) {
    chrome.tabs.create({ url: data.url });
  }

  chrome.notifications.clear(notificationId);
  await chrome.storage.local.remove(`notification_${notificationId}`);
});

// Schedule periodic checks
function scheduleCheck(): void {
  chrome.alarms.clear('check-articles');
  chrome.alarms.create('check-articles', {
    delayInMinutes: 1,
    periodInMinutes: 1440 // 24 hours
  });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'check-articles') {
    checkNewArticles();
  }
});

// Update badge based on current Discover article count
async function updateBadge(): Promise<void> {
  const result = await chrome.storage.local.get('new_articles');
  const articles: any[] = result.new_articles || [];
  
  if (articles.length > 0) {
    chrome.action.setBadgeText({ text: articles.length.toString() });
    chrome.action.setBadgeBackgroundColor({ color: '#1DA1F2' });
  } else {
    chrome.action.setBadgeText({ text: '' });
  }
}

// Handle messages from popup
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === 'CHECK_NEW_ARTICLES') {
    // Save the timestamp of this manual check
    chrome.storage.local.set({ last_manual_check: Date.now() });
    checkNewArticles().then(() => {
      sendResponse({ success: true });
    }).catch((error) => {
      sendResponse({ success: false, error: error.message });
    });
    return true;
  }
  
  if (message.type === 'CLEAR_BADGE') {
    chrome.action.setBadgeText({ text: '' });
    sendResponse({ success: true });
    return true;
  }

  if (message.type === 'FETCH_USER_PROFILE') {
    fetchUserProfile(message.username).then((profile) => {
      sendResponse({ success: true, profile });
    }).catch((error) => {
      sendResponse({ success: false, error: error.message });
    });
    return true;
  }
});

// Initialize on install
chrome.runtime.onInstalled.addListener(() => {
  scheduleCheck();
  updateBadge();
});

// Check on startup
chrome.runtime.onStartup.addListener(() => {
  scheduleCheck();
  updateBadge();
});

// Initialize badge on script load
updateBadge();

