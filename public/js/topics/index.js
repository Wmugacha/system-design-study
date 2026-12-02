// Topic registry. The order of this array is the order shown in the site.
// To add a topic: create its folder (npm run new-topic -- <slug> "<Title>"),
// then import it here and add it to the array.

import scaling from './01-scaling/index.js';
import estimation from './02-estimation/index.js';
import framework from './03-framework/index.js';
import rateLimiter from './04-rate-limiter/index.js';
import consistentHashing from './05-consistent-hashing/index.js';
import keyValueStore from './06-key-value-store/index.js';
import uniqueId from './07-unique-id/index.js';
import urlShortener from './08-url-shortener/index.js';
import webCrawler from './09-web-crawler/index.js';
import notificationSystem from './10-notification-system/index.js';
import newsFeed from './11-news-feed/index.js';
import chatSystem from './12-chat-system/index.js';
import searchAutocomplete from './13-search-autocomplete/index.js';
import videoStreaming from './14-video-streaming/index.js';
import cloudStorage from './15-cloud-storage/index.js';

export const topics = [
  scaling,
  estimation,
  framework,
  rateLimiter,
  consistentHashing,
  keyValueStore,
  uniqueId,
  urlShortener,
  webCrawler,
  notificationSystem,
  newsFeed,
  chatSystem,
  searchAutocomplete,
  videoStreaming,
  cloudStorage,
];
