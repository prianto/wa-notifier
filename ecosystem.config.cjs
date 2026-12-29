// pm2 process file for WA Notifier.
// Usage (from the project folder):
//   pm2 start ecosystem.config.cjs
//   pm2 save && pm2 startup   (run the printed command once to start pm2 on boot)
module.exports = {
  apps: [
    {
      name: "notifier",
      script: "src/index.js",
      cwd: __dirname,
      instances: 1, // must stay 1: WhatsApp session is single-instance
      exec_mode: "fork",
      autorestart: true,
      max_restarts: 20,
      min_uptime: "10s",
      restart_delay: 5000,
      watch: false,
      max_memory_restart: "600M", // Chromium can grow; restart if it gets too big
      env: {
        NODE_ENV: "production",
      },
      out_file: "logs/out.log",
      error_file: "logs/error.log",
      log_date_format: "YYYY-MM-DD HH:mm:ss",
      merge_logs: true,
    },
  ],
};
