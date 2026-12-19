# Connect Spotify

Play, pause and skip work without connecting: Eva controls the Spotify app on your Mac. Connecting adds search ("Eva, play something by …").

## Steps

1. Open [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard), sign in, and **Create app**.
2. Under **Redirect URIs**, add exactly `http://127.0.0.1:8888/callback`.
3. Save, then copy the app's **Client ID**.
4. In Eva: Settings > Connections > Spotify > **Connect**, paste the Client ID, and allow access in the browser.

Spotify limits apps in development mode to users you add in the app's settings. Spotify may also require a Premium account for its developer apps; check their current rules if sign-in fails.
