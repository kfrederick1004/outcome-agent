# Gmail setup

Outcome Agent uses your Gmail for three things:

- **The morning digest**, sent as you, **to you only**: the code refuses any other recipient.
- **The Outbox**: an outreach email or follow-up is sent only when you click **Send** on that draft. Nothing goes to anyone else on a schedule.
- **The inbox watcher** reads replies to your applications. It can only read: it can't delete, label or change your mail.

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
3. Under **Audience**, add your own Gmail address as a **test user**. Leave the app in **Testing**.

That's all the consent screen needs. In Testing, Google ends the sign-in after 7 days, so about once a week you run `pnpm gmail:auth` again (30 seconds). You won't miss it: the review app shows a banner and your Mac shows a notification when it happens.

Optional: on **Audience**, **Publish app** (status **In production**) removes the weekly sign-in. Google sometimes won't let you click it, or sends you back and forth between Audience and Branding; if so, stay in Testing. You don't need Google's verification for an app only you use.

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

A browser window opens. Pick your account. You will see "Google hasn't verified this app": that is expected for an app only you use. Click **Advanced**, then **Go to Outcome Agent**. Allow both permissions:

- **Send email on your behalf**: the digest, and drafts you click Send on.
- **View your email messages and settings**: the inbox watcher, read-only.

The script saves `GMAIL_REFRESH_TOKEN` and `GMAIL_ADDRESS` to `.env`, and warns you if you unticked one of them.

## 6. Check it

```sh
pnpm worker:run
```

The run ends with `Digest sent to you@gmail.com: N of N new matches`, and the email arrives in your inbox. Use `--no-digest` to run without sending.

## If it stops working

- **"The Gmail sign-in has expired or was revoked"** (also a banner in the review app and a Mac notification): run `pnpm gmail:auth` again. In Testing this happens every 7 days; it also happens if you revoke access at <https://myaccount.google.com/permissions> or change your Google password.
- **"Digest off: GMAIL_… not set"**: a variable in `.env` is empty. Repeat step 4 or 5.
- Each attempt is recorded in the `digests` table. A failed send is recorded with its error, and its matches go out in the next digest.
