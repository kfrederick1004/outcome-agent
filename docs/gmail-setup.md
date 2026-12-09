# Gmail setup for the morning digest

The worker emails you one digest of new matches each morning. It sends through the Gmail API as you, **to you only**: the code refuses any other recipient, and it never sends outreach (that is saved as drafts, later, in milestone 3).

This is a one-time setup of about 10 minutes. It's free: you need a Google account, but no billing.

## 1. Create a Google Cloud project

1. Open <https://console.cloud.google.com/projectcreate>.
2. Name it `outcome-agent` and click **Create**. Make sure it is the selected project (top bar) before you go on.

## 2. Turn on the Gmail API

1. Open <https://console.cloud.google.com/apis/library/gmail.googleapis.com>.
2. Click **Enable**.

## 3. Set up the consent screen

1. Open <https://console.cloud.google.com/auth/overview> and click **Get started**.
2. App name `Outcome Agent`; support email: your address. **Audience: External**. Contact email: your address. Agree and **Create**.
3. Under **Audience**, add your own Gmail address as a **test user**.
4. Still under **Audience**, click **Publish app** and confirm, so the status reads **In production**. While an app is in "Testing", Google expires its sign-ins after 7 days and the digest would stop weekly. You don't need Google's verification for an app only you use. When you sign in you will see "Google hasn't verified this app": that is expected. Click **Advanced**, then **Go to Outcome Agent (unsafe)**.

## 4. Create a Desktop OAuth client

1. Open <https://console.cloud.google.com/auth/clients> and click **Create client**.
2. Application type: **Desktop app**. Name: `outcome-agent worker`. Click **Create**.
3. Copy the **Client ID** and **Client secret** into `.env`:

   ```
   GMAIL_CLIENT_ID=…apps.googleusercontent.com
   GMAIL_CLIENT_SECRET=…
   ```

## 5. Sign in once

```sh
pnpm gmail:auth
```

A browser window opens. Pick your account and allow **Send email on your behalf**. That's the only Gmail permission requested: the worker can't read your mail with it. The script saves `GMAIL_REFRESH_TOKEN` and `GMAIL_ADDRESS` to `.env`.

## 6. Check it

```sh
pnpm worker:run
```

The run ends with `Digest sent to you@gmail.com: N of N new matches`, and the email arrives in your inbox. Use `--no-digest` to run without sending.

## If it stops working

- **"The Gmail sign-in has expired or was revoked"**: run `pnpm gmail:auth` again. This happens if you revoke access at <https://myaccount.google.com/permissions>, change your Google password, or left the app in Testing.
- **"Digest off: GMAIL_… not set"**: a variable in `.env` is empty. Repeat step 4 or 5.
- Each attempt is recorded in the `digests` table. A failed send is recorded with its error, and its matches go out in the next digest.
