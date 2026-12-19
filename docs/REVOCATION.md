# Revocation

How to revoke Eva's access from another device if this laptop is lost or stolen.

Each account or key gets a step here when it is added (OpenAI and browser allowlist sites still to come).

## Anthropic

1. Sign in at console.anthropic.com, open API keys, and delete the key Eva uses.

## Google

1. On any device, sign in to the connected Google account and open myaccount.google.com/connections (Security > Your connections to third-party apps & services).
2. Select Eva's app (the name of your Google Cloud OAuth client) and choose "Delete all connections". Eva's refresh token stops working immediately.
3. Optional, to stop the client itself: in Google Cloud Console, open the Eva project, APIs & Services > Credentials, and delete the Desktop OAuth client.
4. Changing the Google account password also revokes tokens that hold Gmail scopes.

## OpenAI (ask ChatGPT)

1. On any device, sign in at platform.openai.com, open API keys, and delete Eva's key. Eva's copy stops working immediately.

## Spotify

1. On any device, sign in at spotify.com/account, open "Manage apps" (Apps), and remove Eva's developer app. Eva's refresh token stops working.
2. Optional: in the Spotify developer dashboard, delete the app itself.

## ElevenLabs

1. On the Mac: Settings > Revoke all deletes the stored key.
2. From anywhere: sign in at elevenlabs.io, open Developers > API keys and delete the key Eva used.
