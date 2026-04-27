module.exports = {
  apps: [
    {
      name: 'wewe-rss-server',
      script: 'dist/main.js',
      cwd: './apps/server',
      instances: 1,
      exec_mode: 'fork',
      watch: false,
      env: {
        NODE_ENV: 'development',
        PORT: 4000,
        DATABASE_TYPE: 'sqlite',
        DATABASE_URL:
          'file:/Users/xch/Desktop/yunding/wewe-rss/apps/server/data/dev.db',
        AUTH_CODE: '123567',
        MAX_REQUEST_PER_MINUTE: '60',
      },
      error_file: './logs/server-error.log',
      out_file: './logs/server-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,
      max_memory_restart: '500M',
    },
    {
      name: 'wewe-rss-web',
      script: 'node_modules/vite/bin/vite.js',
      cwd: './apps/web',
      instances: 1,
      exec_mode: 'fork',
      watch: false,
      args: '--host 0.0.0.0 --port 8848',
      env: {
        NODE_ENV: 'development',
        VITE_SERVER_ORIGIN_URL: 'http://localhost:4000',
      },
      error_file: './logs/web-error.log',
      out_file: './logs/web-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,
    },
  ],
};
