const path = require('path');

module.exports = {
  apps: [
    {
      name: 'wewe-rss-server',
      script: 'dist/main.js',
      cwd: path.resolve(__dirname, 'apps/server'),
      instances: 1,
      exec_mode: 'fork',
      watch: false,
      env: {
        NODE_ENV: 'development',
        PORT: 4000,
        DATABASE_TYPE: 'sqlite',
        DATABASE_URL: `file:${path.resolve(__dirname, 'apps/server/data/dev.db')}`,
        AUTH_CODE: '123567',
        MAX_REQUEST_PER_MINUTE: '60',
        SERVER_ORIGIN_URL: 'http://localhost:4000',
      },
      error_file: './logs/server-error.log',
      out_file: './logs/server-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,
      max_memory_restart: '500M',
    },
    {
      name: 'wewe-rss-web',
      script: path.resolve(__dirname, 'apps/web/node_modules/vite/bin/vite.js'),
      cwd: path.resolve(__dirname, 'apps/web'),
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
    {
      name: 'wewe-keeper',
      script: path.resolve(__dirname, 'scripts/wewe-keeper.cjs'),
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      watch: false,
      // 账号守护: 脚本执行完即退出, 由 cron_restart 按时刻表拉起
      // 每天早上 08:30 检查一次账号状态
      autorestart: false,
      cron_restart: '30 8 * * *',
      error_file: './logs/keeper-error.log',
      out_file: './logs/keeper-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,
    },
  ],
};
