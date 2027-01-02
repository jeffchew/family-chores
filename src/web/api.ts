// Public barrel for the Worker API client and domain response types. Permanent.
// Why it exists: every view imports from `./api` (or `../api`) while the implementation is split
// by domain under `src/web/api/` so transport, offline caching, and feature contracts stay small
// and easy to navigate.
// Run by: the browser, imported by the views in src/web.

export {
  ApiError,
  SUBMIT_TIMEOUT_MS,
  api,
  avatarUrl,
  deleteRewardImage,
  getCurrentUserId,
  getSessionEpoch,
  isDefiniteRefusal,
  isNetworkError,
  isOutage,
  isServedFromCache,
  onServedFromCacheChange,
  rewardImageUrl,
  setCurrentUser,
  uploadAvatar,
  uploadRewardImage,
  type ApiOptions,
} from './api/client';

export * from './api/core';
export * from './api/chat';
export * from './api/insights';
export * from './api/savings';
export * from './api/achievements';
export * from './api/goals';
export * from './api/profiles';
