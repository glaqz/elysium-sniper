# Elysium Sniper

The browser monitors a contract on Montra, an Ascend HYPE pool, or a supported Uniswap v4 pool. An armed run submits at most one buy per eligible browser wallet. It checks minimum output, slippage, gas budget, balance, and expiry. Keep the tab open and the browser running while armed. Encrypted wallet groups persist in browser storage for this site. Unlock them with the backup password after a reload, or use Lock to remove unlocked keys from the current session. Save the encrypted backup before funding accounts. The sniper accepts an optional local start time and an adjustable quote interval. A refresh never rearms a run.

Telegram supports `/snipe CONTRACT HYPE montra`. It opens the browser with the contract, amount per wallet, and venue prefilled. Set the remaining limits and arm the run in the browser. The bot also supports `/quote`, `/buy`, `/sell`, and `/batch`. Telegram does not hold wallet keys.

## Local

Use Node.js 24 and run `npm ci && npm run check && npm start`. The local app listens on port 3000 by default. Set `PORT` to change it. Run `npm run bot` separately after configuring a Telegram token.

## Heroku

Commit the extracted files to a Git repository and push the branch to your Heroku app's Git remote. Heroku deploys the Git source, not the ZIP directly. The Procfile declares `web` and `worker`. Configure the variables below, scale `web=1`, and scale `worker=1` when ready to run Telegram. Set `TRADE_DESK_URL` to the deployed app's HTTPS URL.

## Render

Push the extracted files to a Git repository linked to Render, then create a Blueprint from `render.yaml`. It defines a web service and a Telegram worker on Starter plans. To deploy the website alone, create a Node web service with build command `npm ci && npm run check`, start command `npm start`, and health check path `/healthz`. Create or enable just one Telegram worker per bot token.

## Runtime settings

| Variable | Purpose |
| --- | --- |
| `NODE_ENV=production` | Enables the production password requirement. |
| `DESK_PASSWORD` | At least 12 characters. Web login username is `desk`. |
| `DATABASE_URL` | Optional Neon Postgres URL for shared transaction activity. |
| `ELYSIUM_RPC_URL` | Elysium chain 99901 RPC. The public endpoint is a fallback for reads. |
| `TELEGRAM_BOT_TOKEN` | BotFather token for the bot worker. |
| `TELEGRAM_ALLOWED_USER_IDS` | Comma-separated authorized Telegram user IDs. Send `/start` to the running bot to see your ID. |
| `TRADE_DESK_URL` | HTTPS URL of the browser app. |

Configure secrets in the hosting dashboard. The package contains no credentials. A successful health response confirms the process is up. For RPC verification, request an on-chain quote or run the Telegram `/status` command.

## Vercel

The Node function serves the same authenticated web app. Set the same web environment variables before deployment. Run Telegram as a separate persistent worker.
