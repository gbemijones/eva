# Connect Google (Gmail, Calendar, Drive, Docs, Sheets)

Optional. Takes about 20 minutes, once. Eva works without it.

## Why you make your own Google project

Eva has no server and no shared Google app. You create a small Google Cloud project that only you use. Your email and files then travel only between your Mac and Google. The cost is a one-time setup, and the limits below.

## What Eva asks for

| Permission | What Eva does with it |
| --- | --- |
| Gmail: read | Search and read your email. Cannot change or delete anything. |
| Gmail: compose | Create drafts and send. Eva sends only after you approve each email. |
| Calendar: events | Read events; create, change or delete them only after you approve. |
| Drive: read | Search and read your files. Cannot change anything. |
| Docs | Create new documents; edit existing ones only after you approve. |
| Sheets | Read sheets, create new ones; change existing ones only after you approve. |

Google classes Gmail and Drive access as "restricted". Your own project in Testing needs no Google review, but Google's [API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy) still applies.

## The limits of a Testing project

- **Access ends after 7 days.** Google issues 7-day access to Testing projects that ask for more than your basic profile, which Eva does. Click **Reconnect** in Eva when Settings shows the date. ([Google's rules](https://developers.google.com/identity/protocols/oauth2#expiration))
- Access also ends if you change your Google password (because Eva uses Gmail), revoke access, or do not use Eva for 6 months.
- Only the Google accounts you list as test users (up to 100) can sign in.
- Google shows a "Google hasn't verified this app" screen. This is expected for your own project. Click **Continue**.

Google also offers a **Personal** mode for projects only you use: no review and no warning screen. It has not been tested with Eva yet, and Google does not say whether its access also ends after 7 days. Personal mode cannot be changed later. If you are unsure, use Testing.

## Steps

1. Open [console.cloud.google.com](https://console.cloud.google.com) and sign in with the Google account Eva should use.
2. Create a project: project menu (top left) > **New project**, name it "Eva", **Create**. Make sure it is selected.
3. Turn on the APIs: **APIs & Services > Library**. Search for each of these and click **Enable**:
   - Gmail API;
   - Google Calendar API;
   - Google Drive API;
   - Google Docs API;
   - Google Sheets API.
4. Set up the consent screen in **Google Auth Platform** (search for it in the top bar):
   1. **Branding:** app name "Eva", and your email as the support and developer contact. Save.
   2. **Audience:** user type **External**; publishing status **Testing**. Under **Test users**, add your own Google address.
5. Create the client: **Google Auth Platform > Clients > Create client**, application type **Desktop app**, name "Eva", **Create**. Click **Download JSON** and keep the file (`client_secret_….json`).
6. In Eva: Settings > Connections > Google > **Connect**.
   1. Choose the JSON file.
   2. Read the list of permissions and click **Continue**.
   3. Your browser opens: pick your account, click **Continue** on the "hasn't verified" screen, tick **every** box, and allow.
7. Settings > Connections shows your Google address. Try: "Eva, what's on my calendar tomorrow?"

You do not need to register a redirect URI. Desktop clients sign in through a local address on your Mac (`127.0.0.1`) with PKCE, as [Google recommends](https://developers.google.com/identity/protocols/oauth2/native-app).

## What went wrong

| You see | Cause | Fix |
| --- | --- | --- |
| "Access blocked: … has not completed the Google verification process" | Your account is not a test user | Google Auth Platform > Audience > Test users: add the address you signed in with |
| "Google hasn't verified this app" | Normal for your own Testing project | Click Continue |
| Eva: "not a Desktop app client" | You downloaded a Web or other client | Create a **Desktop app** client and choose its JSON |
| `redirect_uri_mismatch` | Wrong client type | Same fix: use a Desktop app client |
| "… API has not been used in project … or it is disabled" | An API is not enabled | Enable it (step 3), wait a minute, try again |
| Settings says Google "is missing" some permissions | A box was left unticked | Click Reconnect and tick every box |
| Eva says Google access ended | 7-day limit, password change, or access revoked | Click Reconnect |

## Disconnect

In Eva, Settings > **Revoke all** deletes every key and token, including Google's. To remove Eva's access on Google's side too, go to [myaccount.google.com/connections](https://myaccount.google.com/connections).
