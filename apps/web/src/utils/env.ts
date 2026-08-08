export const isProd = import.meta.env.PROD;

// In production the server injects the origin via template variable.
// In development prefer a relative URL (empty string) so the dev server can proxy requests.
export const serverOriginUrl = isProd
  ? window.__WEWE_RSS_SERVER_ORIGIN_URL__
  : import.meta.env.VITE_SERVER_ORIGIN_URL || '';

export const appVersion = __APP_VERSION__;

export const enabledAuthCode =
  window.__WEWE_RSS_ENABLED_AUTH_CODE__ === false ? false : true;
