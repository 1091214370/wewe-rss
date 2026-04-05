export const isProd = import.meta.env.PROD;

const browserOrigin =
  typeof window !== 'undefined' ? window.location.origin : '';

export const serverOriginUrl = isProd
  ? window.__WEWE_RSS_SERVER_ORIGIN_URL__ || browserOrigin
  : import.meta.env.VITE_SERVER_ORIGIN_URL || browserOrigin;

export const appVersion = __APP_VERSION__;

export const enabledAuthCode =
  window.__WEWE_RSS_ENABLED_AUTH_CODE__ === false ? false : true;
