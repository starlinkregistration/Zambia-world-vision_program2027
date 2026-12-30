# WORLD PROGRAM PROMOTION — connected verification portal

## What is connected
- Existing eight-page site retained as the starting design.
- First, second and third evidence submissions are sent to the Telegram administrator.
- Telegram messages include APPROVE and REJECT buttons.
- The administrator's decision replaces the PENDING status in the same Telegram message while retaining the submitted details.
- Applicant page checks the stored decision and advances only after approval.
- PostgreSQL stores applications, evidence and decisions.
- The site rejects evidence text containing common PIN/OTP/password/passcode patterns. Applicants must never submit credentials.

## Required setup before it can go live
1. Create a Telegram bot with BotFather and obtain its token.
2. Obtain the administrator's numeric Telegram user ID. The admin must open the bot and send `/start` first.
3. Create a Render PostgreSQL database and copy its **External Database URL**.
4. Push these files to a GitHub repository.
5. In Render, create a **Web Service** connected to that repository. Build command: `npm install`; Start command: `npm start`.
6. Add `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ADMIN_CHAT_ID`, and `DATABASE_URL` as Render environment variables. Do not put secrets in source code or GitHub.
7. Deploy. Check Render logs for `server listening` and confirm there are no missing-environment or database errors.

## Important operational notes
- This is a real submission and review workflow, not proof that a payment cleared. An administrator must independently verify each transaction using the official receiving provider/account.
- Do not represent a gift as guaranteed or an award as approved before a documented decision. Publish the real organizer identity, program rules, fee basis, official payment destination and refund policy before requesting any payment.
- No PIN, OTP, password, T-PIN or account credential is needed or should be collected.
- Telegram long polling is intended for a single running Render instance. Do not run multiple copies of this service with the same bot token.
- The three-stage workflow is sequential: stage 2 is available only after stage 1 is approved; stage 3 only after stage 2 is approved.
